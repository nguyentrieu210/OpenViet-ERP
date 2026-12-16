use super::*;
use ovf_accounting::access::{is_admin, Policy, UnitGrant};
use ovf_engine::{approval::ApprovalRule, platform::RecordScope, ListQuery};
use serde::Serialize;
use std::collections::BTreeSet;

use crate::optional_approval::TYPES;

fn invalid(message: &str) -> ApiError {
    map_accounting_error(AccountingError::Validation(message.into()))
}

#[derive(Deserialize)]
pub(super) struct CompanyQuery {
    company: String,
}
#[derive(Serialize)]
struct Unit {
    id: Uuid,
    code: String,
    name: String,
    branch: Option<String>,
}
#[derive(Serialize)]
pub(super) struct Units {
    branches: Vec<Unit>,
    departments: Vec<Unit>,
}

async fn active_units(
    rt: &AccountingRuntime,
    actor: &Principal,
    kind: &str,
    prefix: &str,
) -> Result<Vec<Unit>, ApiError> {
    let mut all = vec![];
    let mut offset = 0;
    loop {
        let list = rt
            .documents
            .service
            .list(
                actor,
                "erp_core",
                kind,
                ListQuery::bounded(None, Some(100), Some(offset)),
            )
            .await?;
        let n = list.items.len() as u32;
        for row in list.items {
            if row.data["active"] == false {
                continue;
            }
            let Some(code) = row.data[format!("{prefix}_code")].as_str() else {
                continue;
            };
            let name = row.data[format!("{prefix}_name")].as_str().unwrap_or(code);
            all.push(Unit {
                id: row.id,
                code: code.to_owned(),
                name: name.to_owned(),
                branch: row.data["branch"].as_str().map(str::to_owned),
            });
        }
        offset += n;
        if n == 0 || u64::from(offset) >= list.total {
            break;
        }
        if offset >= 10_000 {
            return Err(invalid("Danh mục đơn vị vượt giới hạn."));
        }
    }
    Ok(all)
}

async fn directory(rt: &AccountingRuntime, actor: &Principal) -> Result<Units, ApiError> {
    Ok(Units {
        branches: active_units(rt, actor, "Branch", "branch").await?,
        departments: active_units(rt, actor, "Department", "department").await?,
    })
}
fn scope(app: &str, doc: &str, field: &str, values: &[String]) -> RecordScope {
    RecordScope {
        app: app.into(),
        doctype: doc.into(),
        field: field.into(),
        allowed_values: values.to_vec(),
    }
}

async fn restrict(
    rt: &AccountingRuntime,
    actor: &Principal,
    grant: UnitGrant,
) -> Result<Vec<RecordScope>, ApiError> {
    let units = directory(rt, actor).await?;
    let all_branches: BTreeSet<_> = units
        .branches
        .iter()
        .filter(|r| grant.branches.contains(&r.id))
        .map(|r| r.code.clone())
        .collect();
    let mut visible = all_branches.clone();
    let mut codes = vec![];
    for d in units.departments {
        if grant.departments.contains(&d.id)
            || d.branch.as_ref().is_some_and(|b| all_branches.contains(b))
        {
            if let Some(branch) = d.branch {
                visible.insert(branch);
            }
            codes.push(d.code);
        }
    }
    if codes.len() > 100 || visible.len() > 100 {
        return Err(invalid(
            "Phạm vi vượt 100 đơn vị. Hãy chọn ít chi nhánh hơn.",
        ));
    }
    let mut scopes = vec![
        scope(
            "erp_core",
            "Branch",
            "branch_code",
            &visible.into_iter().collect::<Vec<_>>(),
        ),
        scope("erp_core", "Department", "department_code", &codes),
    ];
    for doc in rt
        .documents
        .service
        .enabled_doctypes(actor.tenant_id())
        .await?
    {
        if doc.metadata.fields.iter().any(|f| {
            f.name == "department"
                && matches!(
                    f.target_doctype.as_deref(),
                    Some("Department" | "erp_core.Department")
                )
        }) {
            scopes.push(scope(&doc.app, &doc.metadata.name, "department", &codes));
        }
    }
    Ok(scopes)
}

fn rules(policy: Policy) -> Vec<ApprovalRule> {
    TYPES
        .iter()
        .filter_map(|(app, doctype, amount)| {
            // Missing key: no review. Present empty list: require the original
            // role workflow. Nonempty lists preserve the existing amount policy.
            let levels = match policy.rules.get(&format!("{app}.{doctype}")) {
                None => vec![],
                Some(levels) if levels.is_empty() => return None,
                Some(levels) => levels.clone(),
            };
            Some(ApprovalRule {
                app: app.to_string(),
                doctype: doctype.to_string(),
                amount_field: amount.to_string(),
                version: policy.version,
                levels,
            })
        })
        .collect()
}

pub(crate) async fn scoped(
    rt: AccountingRuntime,
    actor: Principal,
    code: Option<String>,
) -> Result<Principal, ApiError> {
    let ctx = rt
        .service
        .document_context(&actor, code.as_deref())
        .await
        .map_err(map_accounting_error)?;
    let ceiling = ctx.role.map(|r| match r {
        CompanyRole::Viewer => Role::Viewer,
        CompanyRole::Director => Role::Approver,
        CompanyRole::Accountant => Role::Editor,
    });
    let actor = actor.in_document_space(ctx.space, ceiling)?;
    let scopes = match ctx.units {
        None => vec![],
        Some(grant) => restrict(&rt, &actor, grant).await?,
    };
    Ok(actor.with_product_rules(scopes, rules(ctx.policy)))
}

async fn admin(rt: &AccountingRuntime, headers: &HeaderMap) -> Result<Principal, ApiError> {
    let actor = authenticate_extension(&rt.documents, headers).await?;
    if !is_admin(&actor) {
        return Err(map_accounting_error(AccountingError::Denied));
    }
    Ok(actor)
}
async fn load(rt: &AccountingRuntime, actor: &Principal, company: &str) -> Result<Units, ApiError> {
    let (space, _) = rt
        .service
        .document_scope(actor, Some(company))
        .await
        .map_err(map_accounting_error)?;
    directory(rt, &actor.clone().in_document_space(space, None)?).await
}

pub(super) async fn validate_units(
    rt: &AccountingRuntime,
    actor: &Principal,
    rights: &Rights,
) -> Result<(), ApiError> {
    if !is_admin(actor) {
        return Err(map_accounting_error(AccountingError::Denied));
    }
    for (company, grant) in &rights.units {
        let units = load(rt, actor, company).await?;
        if grant
            .branches
            .iter()
            .any(|id| !units.branches.iter().any(|r| r.id == *id))
            || grant
                .departments
                .iter()
                .any(|id| !units.departments.iter().any(|r| r.id == *id))
        {
            return Err(invalid(
                "Đơn vị không còn hoạt động hoặc không thuộc công ty.",
            ));
        }
    }
    Ok(())
}
pub(super) async fn units(
    State(state): State<AccountingState>,
    headers: HeaderMap,
    Query(q): Query<CompanyQuery>,
) -> Result<Json<Units>, ApiError> {
    let rt = require_accounting(&state)?;
    let actor = admin(rt, &headers).await?;
    Ok(Json(load(rt, &actor, &q.company).await?))
}
pub(super) async fn read_policy(
    State(state): State<AccountingState>,
    headers: HeaderMap,
    Query(q): Query<CompanyQuery>,
) -> Result<Json<Value>, ApiError> {
    let rt = require_accounting(&state)?;
    let actor = admin(rt, &headers).await?;
    let ctx = rt
        .service
        .document_context(&actor, Some(&q.company))
        .await
        .map_err(map_accounting_error)?;
    let mut documents = vec![];
    for doc in rt.documents.service.enabled_doctypes(ctx.space).await? {
        if let Some((_, _, field)) = TYPES
            .iter()
            .find(|(app, kind, _)| doc.app == *app && doc.metadata.name == *kind)
        {
            documents.push(
                json!({"id":format!("{}.{}",doc.app,doc.metadata.name),"name":doc.metadata.label,"amount":!field.is_empty()}),
            );
        }
    }
    Ok(Json(json!({"policy":ctx.policy,"documents":documents})))
}
pub(super) async fn save_policy(
    State(state): State<AccountingState>,
    headers: HeaderMap,
    Query(q): Query<CompanyQuery>,
    Json(policy): Json<Policy>,
) -> Result<Json<Policy>, ApiError> {
    let rt = require_accounting(&state)?;
    let actor = admin(rt, &headers).await?;
    let members = rt.documents.service.list_tenant_users(&actor).await?;
    for (doc, levels) in &policy.rules {
        if !TYPES
            .iter()
            .any(|(app, kind, field)| *doc == format!("{app}.{kind}") && (levels.is_empty() || !field.is_empty()))
        {
            return Err(invalid("Loại chứng từ chưa hỗ trợ phân cấp."));
        }
        for level in levels {
            let Some(member) = members.iter().find(|u| {
                u.user_id == level.reviewer && u.status == "active" && u.user_type == "system"
            }) else {
                return Err(invalid("Người duyệt không hợp lệ."));
            };
            if member.roles.iter().any(|r| r == "admin") {
                continue;
            }
            if !member.roles.iter().any(|r| r == "approver") {
                return Err(invalid("Thành viên chưa có quyền duyệt."));
            }
            let rights = rt
                .service
                .member_rights(&actor, &member.user_id)
                .await
                .map_err(map_accounting_error)?;
            if rights.companies.get(&q.company) != Some(&CompanyRole::Director)
                && !(rights.version == 0
                    && rt
                        .service
                        .companies(&actor)
                        .await
                        .map_err(map_accounting_error)?
                        .len()
                        == 1)
            {
                return Err(invalid(
                    "Người duyệt chưa có quyền phê duyệt tại công ty này.",
                ));
            }
        }
    }
    Ok(Json(
        rt.service
            .set_approval_policy(&actor, &q.company, policy)
            .await
            .map_err(map_accounting_error)?,
    ))
}
