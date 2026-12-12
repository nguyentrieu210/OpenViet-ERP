use super::*;

#[tokio::test]
async fn personal_ink_is_scoped_to_current_user_and_tenant() {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let (app, verifier) = authenticated_erp_app(RateLimiter::new(100));
    let tenant = Uuid::new_v4();
    let issue = |tenant, user: &str| {
        let actor = Principal::from_verified(tenant, user.into(), [Role::Admin]).unwrap();
        verifier.issue_token(&actor, 300).unwrap()
    };
    let owner = issue(tenant, "owner");
    let path = "/api/erp/digital-office/me/signature";
    let mut pixels = vec![0u8; 540 * 180];
    pixels[10..900].fill(255);
    let ink = json!({"ink":STANDARD.encode(pixels)});
    document_request(
        &app,
        &owner,
        Method::PUT,
        path,
        json!({"user_id":"other","ink":ink["ink"]}),
        StatusCode::UNPROCESSABLE_ENTITY,
    )
    .await;
    assert_eq!(
        document_request(&app, &owner, Method::PUT, path, ink.clone(), StatusCode::OK).await,
        ink
    );
    for other in [issue(tenant, "other"), issue(Uuid::new_v4(), "owner")] {
        for method in [Method::GET, Method::DELETE] {
            assert_eq!(
                document_request(&app, &other, method, path, Value::Null, StatusCode::OK).await,
                json!({"ink":null})
            );
        }
    }
    assert_eq!(
        document_request(&app, &owner, Method::GET, path, Value::Null, StatusCode::OK).await,
        ink
    );
    document_request(
        &app,
        &owner,
        Method::DELETE,
        path,
        Value::Null,
        StatusCode::OK,
    )
    .await;
    assert_eq!(
        document_request(&app, &owner, Method::GET, path, Value::Null, StatusCode::OK).await,
        json!({"ink":null})
    );
}

pub(super) async fn document_request(
    app: &Router,
    token: &str,
    method: Method,
    path: &str,
    body: Value,
    expected: StatusCode,
) -> Value {
    let request = Request::builder()
        .method(method)
        .uri(path)
        .header(header::AUTHORIZATION, format!("Bearer {token}"))
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.to_string()))
        .unwrap();
    let response = app.clone().oneshot(request).await.unwrap();
    let status = response.status();
    let result = json_body(response).await;
    assert_eq!(status, expected, "{path}: {result}");
    result
}

#[tokio::test]
async fn digital_office_isolates_drafts_and_requires_another_authorized_approver() {
    let (app, verifier) = authenticated_erp_app(RateLimiter::new(100));
    let tenant = Uuid::new_v4();
    let issue = |tenant, user: &str, role| {
        let actor = Principal::from_verified(tenant, user.into(), [role]).unwrap();
        verifier.issue_token(&actor, 300).unwrap()
    };
    // An admin has both create and approve rights, but cannot approve their own draft.
    let author = issue(tenant, "author", Role::Admin);
    let reviewer = issue(tenant, "reviewer", Role::Approver);
    let viewer = issue(tenant, "viewer", Role::Viewer);
    let outsider = issue(Uuid::new_v4(), "outsider", Role::Admin);
    let path = "/api/docs/digital_office/OutgoingDocument";
    let mut data = json!({
        "document_no": "14/CV-2026", "subject": "Phản hồi", "recipient": "Đơn vị A",
        "issue_date": "2026-12-13", "content": "Thống nhất"
    });
    document_request(
        &app,
        &viewer,
        Method::POST,
        path,
        json!({"data": data}),
        StatusCode::FORBIDDEN,
    )
    .await;
    document_request(
        &app,
        &author,
        Method::POST,
        path,
        json!({"data": {}}),
        StatusCode::UNPROCESSABLE_ENTITY,
    )
    .await;
    let draft = document_request(
        &app,
        &author,
        Method::POST,
        path,
        json!({"data": data}),
        StatusCode::CREATED,
    )
    .await;
    assert_eq!(draft["workflow_state"], "draft");
    let record = format!("{path}/{}", draft["id"].as_str().unwrap());
    let signing = |version: &Value| {
        format!(
            "/api/erp/digital-office/outgoing/{}/versions/{version}/signing-source",
            draft["id"].as_str().unwrap()
        )
    };
    document_request(
        &app,
        &reviewer,
        Method::GET,
        &signing(&draft["version"]),
        Value::Null,
        StatusCode::CONFLICT,
    )
    .await;
    let blocked = document_request(
        &app,
        &author,
        Method::POST,
        &format!("{record}/submit"),
        json!({"expected_version": draft["version"]}),
        StatusCode::CONFLICT,
    )
    .await;
    assert_eq!(blocked["error"], "workflow_required");
    document_request(
        &app,
        &outsider,
        Method::GET,
        &record,
        Value::Null,
        StatusCode::NOT_FOUND,
    )
    .await;

    data["subject"] = json!("Phản hồi đề nghị");
    let edit = json!({"expected_version": draft["version"], "data": data});
    let revised = document_request(
        &app,
        &author,
        Method::PATCH,
        &record,
        edit.clone(),
        StatusCode::OK,
    )
    .await;
    document_request(
        &app,
        &author,
        Method::PATCH,
        &record,
        edit,
        StatusCode::CONFLICT,
    )
    .await;
    let workflow = format!("{record}/workflow");
    let pending = document_request(
        &app,
        &author,
        Method::POST,
        &workflow,
        json!({"expected_version": revised["version"], "action": "request_approval"}),
        StatusCode::OK,
    )
    .await;
    assert_eq!(pending["workflow_state"], "pending_approval");
    let approve = json!({"expected_version": pending["version"], "action": "approve"});
    document_request(
        &app,
        &author,
        Method::POST,
        &workflow,
        approve.clone(),
        StatusCode::FORBIDDEN,
    )
    .await;
    document_request(
        &app,
        &reviewer,
        Method::POST,
        &workflow,
        approve,
        StatusCode::OK,
    )
    .await;
    let saved = document_request(
        &app,
        &author,
        Method::GET,
        &record,
        Value::Null,
        StatusCode::OK,
    )
    .await;
    assert_eq!(saved["workflow_state"], "approved");
    let source = signing(&saved["version"]);
    let prepared = document_request(
        &app,
        &reviewer,
        Method::GET,
        &source,
        Value::Null,
        StatusCode::OK,
    )
    .await;
    assert_eq!(prepared["snapshot"].as_str().unwrap().len(), 64);
    assert!(prepared["proof"].is_null());
    use base64::{engine::general_purpose::STANDARD, Engine};
    let mut pixels = vec![0u8; 540 * 180];
    for (i, pixel) in pixels.iter_mut().enumerate() {
        if (i / 540).abs_diff(i % 540 / 3) < 3 {
            *pixel = 255;
        }
    }
    let placement = json!({"page":1,"x":0.55,"y":0.45,"width":0.31});
    let confirm = json!({"snapshot":prepared["snapshot"],"ink":STANDARD.encode(pixels),"placement":placement});
    for bad in [
        json!({"page":2,"x":0.55,"y":0.45,"width":0.31}),
        json!({"page":1,"x":0.92,"y":0.45,"width":0.31}),
        json!({"page":1,"x":0.2,"y":0.92,"width":0.3}),
    ] {
        document_request(
            &app,
            &reviewer,
            Method::POST,
            &source,
            json!({"snapshot":prepared["snapshot"], "ink":confirm["ink"],"placement":bad}),
            StatusCode::UNPROCESSABLE_ENTITY,
        )
        .await;
    }
    for bad in [
        "malformed".to_string(),
        STANDARD.encode(vec![0u8; 540 * 180]),
    ] {
        document_request(
            &app,
            &reviewer,
            Method::POST,
            &source,
            json!({"snapshot":prepared["snapshot"], "ink":bad,"placement":placement}),
            StatusCode::UNPROCESSABLE_ENTITY,
        )
        .await;
    }
    for (token, status) in [
        (&viewer, StatusCode::FORBIDDEN),
        (&author, StatusCode::FORBIDDEN),
        (&outsider, StatusCode::NOT_FOUND),
    ] {
        document_request(&app, token, Method::POST, &source, confirm.clone(), status).await;
    }
    document_request(
        &app,
        &reviewer,
        Method::POST,
        &source,
        json!({"snapshot":"stale","ink":confirm["ink"],"placement":placement}),
        StatusCode::CONFLICT,
    )
    .await;
    let signed = document_request(
        &app,
        &reviewer,
        Method::POST,
        &source,
        confirm.clone(),
        StatusCode::OK,
    )
    .await;
    assert_eq!(signed["proof"]["signature"].as_str().unwrap().len(), 128);
    let retry = document_request(
        &app,
        &reviewer,
        Method::POST,
        &source,
        confirm,
        StatusCode::OK,
    )
    .await;
    assert_eq!(signed, retry);
    let read = document_request(
        &app,
        &author,
        Method::GET,
        &source,
        Value::Null,
        StatusCode::OK,
    )
    .await;
    assert_eq!(read["proof"], signed["proof"]);
    assert_eq!(read["can_sign"], false);
    document_request(
        &app,
        &reviewer,
        Method::GET,
        &signing(&pending["version"]),
        Value::Null,
        StatusCode::CONFLICT,
    )
    .await;
    assert_eq!(saved["data"]["subject"], data["subject"]);
    let blocked = document_request(
        &app,
        &reviewer,
        Method::POST,
        &format!("{record}/cancel"),
        json!({"expected_version": saved["version"]}),
        StatusCode::CONFLICT,
    )
    .await;
    assert_eq!(blocked["error"], "workflow_required");
    let cancelled = document_request(
        &app,
        &reviewer,
        Method::POST,
        &workflow,
        json!({"expected_version": saved["version"], "action": "cancel", "comment": "Đính chính"}),
        StatusCode::OK,
    )
    .await;
    assert_eq!(cancelled["workflow_state"], "cancelled");
    document_request(
        &app,
        &reviewer,
        Method::GET,
        &source,
        Value::Null,
        StatusCode::CONFLICT,
    )
    .await;
}

#[tokio::test]
async fn incoming_documents_keep_standard_submission() {
    let (app, verifier) = authenticated_erp_app(RateLimiter::new(100));
    let actor = Principal::from_verified(Uuid::new_v4(), "clerk".into(), [Role::Admin]).unwrap();
    let token = verifier.issue_token(&actor, 300).unwrap();
    let path = "/api/docs/digital_office/IncomingDocument";
    let draft = document_request(
        &app,
        &token,
        Method::POST,
        path,
        json!({"data": {
            "document_no": "12/CV-2026", "subject": "Mời họp",
            "sender": "Đơn vị A", "received_date": "2026-12-12"
        }}),
        StatusCode::CREATED,
    )
    .await;
    let submitted = document_request(
        &app,
        &token,
        Method::POST,
        &format!("{path}/{}/submit", draft["id"].as_str().unwrap()),
        json!({"expected_version": draft["version"]}),
        StatusCode::OK,
    )
    .await;
    assert_eq!(submitted["status"], "submitted");
}

#[tokio::test]
async fn office_task_links_a_meeting_and_employee_and_tracks_completion() {
    let (app, verifier) = authenticated_erp_app(RateLimiter::new(100));
    let tenant = Uuid::new_v4();
    let actor = Principal::from_verified(tenant, "clerk".into(), [Role::Editor]).unwrap();
    let approver = Principal::from_verified(tenant, "lead".into(), [Role::Approver]).unwrap();
    let token = verifier.issue_token(&actor, 300).unwrap();
    let reviewer = verifier.issue_token(&approver, 300).unwrap();
    let employee = document_request(
            &app, &token, Method::POST, "/api/docs/erp_core/Employee",
            json!({"data": {"employee_code":"OFF-1", "full_name":"Nhân viên thử nghiệm", "employment_type":"full_time"}}),
            StatusCode::CREATED,
        ).await;
    let minutes = document_request(
        &app,
        &token,
        Method::POST,
        "/api/docs/digital_office/MeetingMinute",
        json!({"data": {
            "subject":"Họp tuần", "meeting_date":"2026-12-12",
            "chair":"Trưởng phòng", "conclusions":"Bổ sung báo cáo"
        }}),
        StatusCode::CREATED,
    )
    .await;
    let path = "/api/docs/digital_office/OfficeTask";
    let task = document_request(
        &app,
        &token,
        Method::POST,
        path,
        json!({"data": {
            "subject":"Bổ sung báo cáo", "assignee":employee["id"],
            "due_date":"2026-12-14", "meeting_minute":minutes["id"]
        }}),
        StatusCode::CREATED,
    )
    .await;
    assert_eq!(task["workflow_state"], "in_progress");
    let workflow = format!("{path}/{}/workflow", task["id"].as_str().unwrap());
    let report = document_request(
            &app, &token, Method::POST, &workflow,
            json!({"expected_version":task["version"], "action":"report_completion", "comment":"Đã bổ sung"}),
            StatusCode::OK,
        ).await;
    assert_eq!(report["workflow_state"], "pending_confirmation");
    let confirmed = document_request(
        &app,
        &reviewer,
        Method::POST,
        &workflow,
        json!({"expected_version":report["version"], "action":"confirm"}),
        StatusCode::OK,
    )
    .await;
    assert_eq!(confirmed["workflow_state"], "completed");
    assert_eq!(confirmed["status"], "submitted");
}
