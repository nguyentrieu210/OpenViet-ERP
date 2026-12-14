use super::*;
use axum::{extract::Request, middleware::Next};
use ovf_accounting::access::{CompanyRole, Rights};
use ovf_engine::Role;

pub(super) async fn partition(
    State(rt): State<AccountingRuntime>,
    req: Request,
    next: Next,
) -> Result<Response, ApiError> {
    // Only the identity and organization directory operate on the original organization.
    // Ledger and survey routes are merged separately and check the requested ledger code.
    let path = req.uri().path();
    if [
        "/api/auth",
        "/api/identity",
        "/api/organizations",
        "/api/organization",
        "/api/invitations",
        "/api/admin/users",
        "/api/admin/roles",
        "/api/admin/data-scopes",
    ]
    .iter()
    .any(|p| {
        path == *p
            || path
                .strip_prefix(p)
                .is_some_and(|suffix| suffix.starts_with('/'))
    }) {
        return Ok(next.run(req).await);
    }
    let mut headers = req.headers().get_all("x-ovf-company").iter();
    let code = headers
        .next()
        .map(|v| v.to_str().map(str::to_owned))
        .transpose()
        .map_err(|_| map_accounting_error(AccountingError::Denied))?;
    if headers.next().is_some() {
        return Err(map_accounting_error(AccountingError::Denied));
    }
    Ok(ovf_server::with_document_scope(
        move |actor| {
            let service = rt.service.clone();
            let code = code.clone();
            async move {
                let (id, role) = service
                    .document_scope(&actor, code.as_deref())
                    .await
                    .map_err(map_accounting_error)?;
                let ceiling = role.map(|r| match r {
                    CompanyRole::Viewer => Role::Viewer,
                    CompanyRole::Director => Role::Approver,
                    CompanyRole::Accountant => Role::Editor,
                });
                actor.in_document_space(id, ceiling).map_err(ApiError::from)
            }
        },
        next.run(req),
    )
    .await)
}

#[derive(Deserialize)]
pub(super) struct Member {
    user: String,
}

async fn subject(
    rt: &AccountingRuntime,
    headers: &HeaderMap,
    user: &str,
) -> Result<Principal, ApiError> {
    let actor = authenticate_extension(&rt.documents, headers).await?;
    let members = rt.documents.service.list_tenant_users(&actor).await?;
    if !members.iter().any(|m| {
        m.user_id == user
            && m.status == "active"
            && m.user_type == "system"
            && !m.roles.iter().any(|r| r == "admin")
    }) {
        return Err(map_accounting_error(AccountingError::Denied));
    }
    Ok(actor)
}

async fn read(
    State(state): State<AccountingState>,
    headers: HeaderMap,
    Query(member): Query<Member>,
) -> Result<Json<Rights>, ApiError> {
    let rt = require_accounting(&state)?;
    let actor = subject(rt, &headers, &member.user).await?;
    rt.service
        .member_rights(&actor, &member.user)
        .await
        .map(Json)
        .map_err(map_accounting_error)
}
async fn update(
    State(state): State<AccountingState>,
    headers: HeaderMap,
    Query(member): Query<Member>,
    Json(rights): Json<Rights>,
) -> Result<Json<Rights>, ApiError> {
    let rt = require_accounting(&state)?;
    let actor = subject(rt, &headers, &member.user).await?;
    rt.service
        .set_member_rights(&actor, &member.user, rights)
        .await
        .map(Json)
        .map_err(map_accounting_error)
}
pub(super) fn router(state: AccountingState) -> Router {
    Router::new()
        .route(
            "/api/accounting/companies",
            get(list_companies)
                .post(save_company)
                .layer(DefaultBodyLimit::max(VALIDATE_BODY_LIMIT)),
        )
        .route(
            "/api/erp/company-rights",
            get(read)
                .put(update)
                .layer(DefaultBodyLimit::max(VALIDATE_BODY_LIMIT)),
        )
        .with_state(state)
}
