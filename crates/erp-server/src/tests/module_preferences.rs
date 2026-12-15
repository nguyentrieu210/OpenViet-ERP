use super::*;

async fn call(
    app: &Router,
    token: &str,
    route: &str,
    body: Option<Value>,
    status: StatusCode,
) -> Value {
    let mut req = Request::builder()
        .uri(format!("/api/erp/{route}?company=OVF-VN"))
        .header(header::AUTHORIZATION, format!("Bearer {token}"));
    let payload = if let Some(data) = body {
        req = req
            .method(Method::PUT)
            .header(header::CONTENT_TYPE, "application/json");
        Body::from(data.to_string())
    } else {
        Body::empty()
    };
    let response = app
        .clone()
        .oneshot(req.body(payload).unwrap())
        .await
        .unwrap();
    assert_eq!(response.status(), status, "{route}");
    if status == StatusCode::OK {
        json_body(response).await
    } else {
        Value::Null
    }
}

#[tokio::test]
async fn company_modules_and_private_shortcuts_are_versioned_and_scoped() {
    let (app, verifier) = with_apps(
        RateLimiter::new(100),
        resolve_apps(Some("inventory,accounting")).unwrap(),
    );
    let tenant = Uuid::new_v4();
    let token = |org, name: &str, role| {
        let actor = Principal::from_verified(org, name.into(), [role]).unwrap();
        verifier.issue_token(&actor, 300).unwrap()
    };
    let admin = token(tenant, "manager", Role::Admin);
    let reader = token(tenant, "user", Role::Viewer);
    let outsider = token(Uuid::new_v4(), "user", Role::Admin);
    let initial = call(&app, &reader, "modules", None, StatusCode::OK).await;
    assert_eq!(
        initial,
        json!({"company":"OVF-VN","enabled":["accounting","people","inventory"],"pins":[],"version":0,"pin_version":0})
    );
    let warehouse = Some(json!({"enabled":["inventory"],"version":0}));
    call(
        &app,
        &reader,
        "modules",
        warehouse.clone(),
        StatusCode::FORBIDDEN,
    )
    .await;
    for invalid in [
        json!(["inventory", "inventory"]),
        json!(["sales"]),
        json!(["unknown"]),
    ] {
        call(
            &app,
            &admin,
            "modules",
            Some(json!({"version":0,"enabled":invalid})),
            StatusCode::UNPROCESSABLE_ENTITY,
        )
        .await;
    }
    let saved = call(&app, &admin, "modules", warehouse.clone(), StatusCode::OK).await;
    assert_eq!(saved["version"], 1);
    assert_eq!(saved["enabled"], json!(["inventory"]));
    call(&app, &admin, "modules", warehouse, StatusCode::CONFLICT).await;
    let pin = Some(json!({"pins":["inventory"],"version":0}));
    let pinned = call(&app, &reader, "module-pins", pin.clone(), StatusCode::OK).await;
    assert_eq!(pinned["pin_version"], 1);
    assert_eq!(pinned["pins"], json!(["inventory"]));
    call(&app, &reader, "module-pins", pin, StatusCode::CONFLICT).await;
    call(
        &app,
        &reader,
        "module-pins",
        Some(json!({"version":1,"pins":["people"]})),
        StatusCode::UNPROCESSABLE_ENTITY,
    )
    .await;
    assert_eq!(
        call(&app, &admin, "modules", None, StatusCode::OK).await["pins"],
        json!([])
    );
    assert_eq!(
        call(&app, &outsider, "modules", None, StatusCode::OK).await,
        initial
    );
    call(
        &app,
        &admin,
        "modules",
        Some(json!({"version":1,"enabled":[]})),
        StatusCode::OK,
    )
    .await;
    let disabled = call(&app, &reader, "modules", None, StatusCode::OK).await;
    assert_eq!(disabled["enabled"], json!([]));
    assert_eq!(disabled["pins"], json!([]));
    for (path, body) in [
        ("/api/docs/inventory/Item", json!({"data":{}})),
        (
            "/api/accounting/accounts",
            json!({"company_code":"OVF-VN","code":"111","name":"Tiền mặt","account_type":"asset","currency":"VND"}),
        ),
    ] {
        let res = app
            .clone()
            .oneshot(
                Request::post(path)
                    .header(header::AUTHORIZATION, format!("Bearer {admin}"))
                    .header(header::CONTENT_TYPE, "application/json")
                    .header("x-ovf-company", "OVF-VN")
                    .body(Body::from(body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::FORBIDDEN, "{path}");
        assert_eq!(json_body(res).await["error"], "module_disabled");
    }
    call(
        &app,
        &admin,
        "modules",
        Some(json!({"version":2,"enabled":["inventory"]})),
        StatusCode::OK,
    )
    .await;
}
