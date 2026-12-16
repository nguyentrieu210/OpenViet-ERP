//! Gate business mutations before entering the company document scope. The
//! document engine still applies its normal permissions, workflow and limits.
use super::*;
use axum::{
    body::{to_bytes, Body},
    extract::{MatchedPath, Request},
    http::Method,
    middleware::Next,
    RequestExt,
};
use ovf_engine::data_operations::DataOperationKind;

pub(super) async fn check(
    rt: &AccountingRuntime,
    actor: &Principal,
    company: Option<&str>,
    required: &[&str],
) -> Result<(), ApiError> {
    if required.is_empty() {
        return Ok(());
    }
    let Some(enabled) = rt
        .service
        .enabled_modules(actor, company)
        .await
        .map_err(map_accounting_error)?
    else {
        return Ok(());
    };
    if required
        .iter()
        .any(|id| !enabled.iter().any(|name| name == *id))
    {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            json!({"error":"module_disabled","message":"Công ty đã tắt phân hệ này. Bạn chỉ có thể xem dữ liệu đã lưu."}),
        ));
    }
    Ok(())
}

// The storage namespace is not always the module ID. Expense claims share
// erp_core with People. References to another module never require write access.
fn owner(app: &str, doctype: &str) -> Option<&'static str> {
    Some(match (app, doctype) {
        ("erp_core", "ExpenseClaim" | "ExpenseClaimItem") => "expenses",
        ("erp_core", _) => "people",
        ("hrm", _) => "attendance",
        ("digital_office", _) => "digital-office",
        ("inventory", _) => "inventory",
        ("purchasing", _) => "purchasing",
        ("sales", _) => "sales",
        ("manufacturing", _) => "manufacturing",
        ("assets", _) => "assets",
        ("crm", _) => "crm",
        ("payroll", _) => "payroll",
        _ => return None,
    })
}

#[derive(Deserialize)]
struct DocumentPath {
    app: String,
    doctype: String,
}

fn body_modules(route: &str, input: &Value) -> Vec<&'static str> {
    let document = |value: &Value| owner(value["app"].as_str()?, value["doctype"].as_str()?);
    if route == "/api/document-batches" {
        return input
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(document)
            .collect();
    }
    if input["method"] == "tools/call"
        && matches!(
            input["params"]["name"].as_str(),
            Some("create_document" | "execute_workflow")
        )
    {
        return document(&input["params"]["arguments"])
            .into_iter()
            .collect();
    }
    vec![]
}

fn company(headers: &HeaderMap) -> Result<Option<String>, ApiError> {
    let mut values = headers.get_all("x-ovf-company").iter();
    let code = values
        .next()
        .map(|v| v.to_str().map(str::to_owned))
        .transpose()
        .map_err(|_| map_accounting_error(AccountingError::Denied))?;
    if values.next().is_some() {
        return Err(map_accounting_error(AccountingError::Denied));
    }
    Ok(code)
}

pub(super) async fn authorize(
    State(rt): State<AccountingRuntime>,
    route: MatchedPath,
    mut req: Request,
    next: Next,
) -> Result<Response, ApiError> {
    if matches!(*req.method(), Method::GET | Method::HEAD | Method::OPTIONS) {
        return Ok(next.run(req).await);
    }
    let required = match route.as_str() {
        "/api/docs/{app}/{doctype}/{id}/print.pdf"
        | "/api/docs/{app}/{doctype}/export/page"
        | "/api/docs/{app}/{doctype}/import/parse"
        | "/api/docs/{app}/{doctype}/import/preview" => return Ok(next.run(req).await),
        path if path.starts_with("/api/docs/{app}/{doctype}") => {
            let Path(doc) = match req.extract_parts::<Path<DocumentPath>>().await {
                Ok(doc) => doc,
                Err(err) => return Ok(err.into_response()),
            };
            owner(&doc.app, &doc.doctype).into_iter().collect()
        }
        "/api/erp/digital-office/me/signature"
        | "/api/erp/digital-office/outgoing/{id}/versions/{version}/signing-source" => {
            vec!["digital-office"]
        }
        "/api/erp/expense-claims/{id}/gis-reference" => vec!["gis-expenses"],
        "/api/document-batches" | "/api/mcp" => {
            let bytes = to_bytes(std::mem::take(req.body_mut()), WRITE_BODY_LIMIT)
                .await
                .map_err(|_| {
                    ApiError(
                        StatusCode::PAYLOAD_TOO_LARGE,
                        json!({"error":"payload_too_large"}),
                    )
                })?;
            let input: Value = serde_json::from_slice(&bytes)
                .map_err(|_| ApiError(StatusCode::BAD_REQUEST, json!({"error":"invalid_json"})))?;
            *req.body_mut() = Body::from(bytes);
            body_modules(route.as_str(), &input)
        }
        "/api/data-operations/{id}/start" | "/api/data-operations/{id}/resume" => {
            let Path(id) = match req.extract_parts::<Path<Uuid>>().await {
                Ok(id) => id,
                Err(err) => return Ok(err.into_response()),
            };
            let actor = authenticate_extension(&rt.documents, req.headers()).await?;
            let code = company(req.headers())?;
            let scoped = company_scope::units::scoped(rt.clone(), actor.clone(), code).await?;
            let job = rt
                .documents
                .service
                .read_data_operation(&scoped, id)
                .await?;
            if job.kind != DataOperationKind::Import {
                return Ok(next.run(req).await);
            }
            owner(&job.app, &job.doctype).into_iter().collect()
        }
        _ => return Ok(next.run(req).await),
    };
    if !required.is_empty() {
        let actor = authenticate_extension(&rt.documents, req.headers()).await?;
        let code = company(req.headers())?;
        check(&rt, &actor, code.as_deref(), &required).await?;
    }
    Ok(next.run(req).await)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn storage_names_and_batch_writes_use_the_owning_module() {
        let docs = json!([
            {"app":"erp_core","doctype":"Employee"},
            {"app":"erp_core","doctype":"ExpenseClaim"},
            {"app":"hrm","doctype":"LeaveRequest"},
            {"app":"digital_office","doctype":"MeetingMinute"}
        ]);
        assert_eq!(
            body_modules("/api/document-batches", &docs),
            ["people", "expenses", "attendance", "digital-office"]
        );
        let mut tool =
            json!({"method":"tools/call","params":{"name":"execute_workflow","arguments":docs[1]}});
        assert_eq!(body_modules("/api/mcp", &tool), ["expenses"]);
        tool["params"]["name"] = json!("read_document");
        assert!(body_modules("/api/mcp", &tool).is_empty());
    }
}
