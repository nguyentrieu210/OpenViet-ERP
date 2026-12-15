use super::digital_office::document_request as request;
use super::*;

const SUITE: &str = "accounting,people,attendance,expenses,gis-expenses,digital-office,payroll,inventory,crm,purchasing,sales,manufacturing,assets";

async fn create(app: &Router, token: &str, path: &str, data: Value) -> Value {
    request(
        app,
        token,
        Method::POST,
        &format!("/api/docs/{path}"),
        json!({"data":data}),
        StatusCode::CREATED,
    )
    .await
}

#[tokio::test]
async fn payroll_is_restricted_and_recomputes_exact_decimals() {
    let (app, verifier) = with_apps(RateLimiter::new(100), resolve_apps(Some(SUITE)).unwrap());
    let tenant = Uuid::new_v4();
    let issue = |role| {
        verifier
            .issue_token(
                &Principal::from_verified(tenant, "tester".into(), [role]).unwrap(),
                300,
            )
            .unwrap()
    };
    let admin = issue(Role::Admin);
    let editor = issue(Role::Editor);
    let path = "/api/docs/payroll/PaySlip";
    request(
        &app,
        &editor,
        Method::GET,
        path,
        Value::Null,
        StatusCode::FORBIDDEN,
    )
    .await;
    create(&app,&admin,"erp_core/Employee",json!({"employee_code":"E01","full_name":"Nhân viên A","employment_type":"full_time","active":true})).await;
    let input = json!({"employee":"E01","period":"2026-12-01","basis":"Ngày","units":"22.5","rate":"300000","allowance":"500000","deduction":"200000"});
    request(
        &app,
        &editor,
        Method::POST,
        path,
        json!({"data":input}),
        StatusCode::FORBIDDEN,
    )
    .await;
    let slip = create(&app, &admin, "payroll/PaySlip", input.clone()).await;
    assert_eq!(slip["data"]["base"], "6750000");
    assert_eq!(slip["data"]["gross"], "7250000");
    assert_eq!(slip["data"]["net"], "7050000");
    request(
        &app,
        &admin,
        Method::POST,
        path,
        json!({"data":input}),
        StatusCode::CONFLICT,
    )
    .await;
    let mut invalid = input;
    invalid["period"] = json!("2027-01-01");
    invalid["deduction"] = json!("9000000");
    request(
        &app,
        &admin,
        Method::POST,
        path,
        json!({"data":invalid}),
        StatusCode::UNPROCESSABLE_ENTITY,
    )
    .await;
}

#[tokio::test]
async fn inventory_uses_approved_movements_and_shared_masters() {
    let (app, verifier) = with_apps(RateLimiter::new(150), resolve_apps(Some(SUITE)).unwrap());
    let tenant = Uuid::new_v4();
    let issue = |t, user: &str| {
        verifier
            .issue_token(
                &Principal::from_verified(t, user.into(), [Role::Admin]).unwrap(),
                300,
            )
            .unwrap()
    };
    let admin = issue(tenant, "author");
    let reviewer = issue(tenant, "reviewer");
    let outsider = issue(Uuid::new_v4(), "reviewer");
    create(
        &app,
        &admin,
        "inventory/Warehouse",
        json!({"code":"WH1","name_vi":"Kho A","location":"A"}),
    )
    .await;
    create(
        &app,
        &admin,
        "inventory/Item",
        json!({"code":"V1","description_vi":"Vật tư","uom":"kg","kind":"Nguyên liệu"}),
    )
    .await;
    create(
        &app,
        &admin,
        "crm/Customer",
        json!({"code":"KH","customer_name":"Khách hàng A"}),
    )
    .await;
    create(
        &app,
        &admin,
        "purchasing/Supplier",
        json!({"code":"NCC","supplier_name":"Nhà cung cấp","contact":"A"}),
    )
    .await;
    for (path, field) in [
        ("sales/SalesOrder", json!({"customer":"KH"})),
        ("purchasing/PurchaseOrder", json!({"supplier":"NCC"})),
    ] {
        let mut data = json!({"item":"V1","warehouse":"WH1","delivery_date":"2026-12-12","quantity":"1.2","unit_price":"50000"});
        data.as_object_mut()
            .unwrap()
            .extend(field.as_object().unwrap().clone());
        let order = create(&app, &admin, path, data).await;
        assert_eq!(order["data"]["amount"], "60000");
    }
    create(
        &app,
        &admin,
        "manufacturing/WorkOrder",
        json!({"item":"V1","warehouse":"WH1","due_date":"2026-12-15","planned":"50"}),
    )
    .await;
    let asset=create(&app,&admin,"assets/FixedAsset",json!({"code":"TS1","asset_name":"Máy bơm","acquired_on":"2026-12-01","cost":"9000000","depreciated":"1500000","status_asset":"Đang dùng"})).await;
    assert_eq!(asset["data"]["book_value"], "7500000");
    let report = "/api/erp/inventory/balances";
    for (direction, quantity) in [("Nhập", "2.7"), ("Xuất", "1.2"), ("Nhập", "100")] {
        let entry=create(&app,&admin,"inventory/StockMovement",json!({"warehouse":"WH1","item":"V1","posting_date":"2026-12-12","direction":direction,"quantity":quantity,"lot_no":"A1","expiry_date":"2027-01-02","unit_price":"50000","reference":"A"})).await;
        if quantity == "100" {
            continue;
        }
        let record = format!(
            "/api/docs/inventory/StockMovement/{}",
            entry["id"].as_str().unwrap()
        );
        request(
            &app,
            &reviewer,
            Method::POST,
            &format!("{record}/submit"),
            json!({"expected_version":1}),
            StatusCode::CONFLICT,
        )
        .await;
        let workflow = format!("{record}/workflow");
        request(
            &app,
            &admin,
            Method::POST,
            &workflow,
            json!({"expected_version":1,"action":"request_approval"}),
            StatusCode::OK,
        )
        .await;
        let approve = json!({"expected_version":2,"action":"approve"});
        request(
            &app,
            &admin,
            Method::POST,
            &workflow,
            approve.clone(),
            StatusCode::FORBIDDEN,
        )
        .await;
        request(
            &app,
            &reviewer,
            Method::POST,
            &workflow,
            approve,
            StatusCode::OK,
        )
        .await;
    }
    let period = "/api/erp/inventory/period?from=2026-12-01&to=2026-12-31";
    let result = request(
        &app,
        &admin,
        Method::GET,
        period,
        Value::Null,
        StatusCode::OK,
    )
    .await;
    assert_eq!(result["movements"], 2);
    assert_eq!(result["rows"][0]["lot_no"], "A1");
    assert_eq!(result["rows"][0]["expiry_date"], "2027-01-02");
    assert_eq!(result["value"], "75000");
    let other = request(
        &app,
        &outsider,
        Method::GET,
        period,
        Value::Null,
        StatusCode::OK,
    )
    .await;
    assert_eq!(other["rows"], json!([]));
    let balance = request(
        &app,
        &admin,
        Method::GET,
        report,
        Value::Null,
        StatusCode::OK,
    )
    .await;
    assert_eq!(
        balance,
        json!({"movements":2,"rows":[{"warehouse":"WH1","item":"V1","quantity":"1.5"}]})
    );
    let elsewhere = request(
        &app,
        &outsider,
        Method::GET,
        report,
        Value::Null,
        StatusCode::OK,
    )
    .await;
    assert_eq!(elsewhere["rows"], json!([]));
}
