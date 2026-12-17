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
async fn payroll_role_opens_pay_slips_to_a_non_admin() {
    let (app, verifier) = with_apps(RateLimiter::new(100), resolve_apps(Some(SUITE)).unwrap());
    let tenant = Uuid::new_v4();
    let issue = |user: &str, role| {
        let actor = Principal::from_verified(tenant, user.into(), [role]).unwrap();
        verifier.issue_token(&actor, 300).unwrap()
    };
    let admin = issue("owner", Role::Admin);
    let role = json!({"name":"payroll","label":"Kế toán lương","capability_roles":["editor"]});
    request(&app, &admin, Method::POST, "/api/admin/roles", role, StatusCode::OK).await;
    for (user, role) in [("clerk", "payroll"), ("editor", "editor")] {
        let member = json!({"user_id":user,"display_name":user,"roles":[role],"status":"active"});
        request(&app, &admin, Method::PUT, "/api/admin/users", member, StatusCode::OK).await;
    }
    create(&app, &admin, "erp_core/Employee", json!({
        "employee_code":"E01","full_name":"Nhân viên A","employment_type":"full_time","active":true
    })).await;
    let (clerk, editor) = (issue("clerk", Role::Editor), issue("editor", Role::Editor));
    let path = "/api/docs/payroll/PaySlip";
    request(&app, &clerk, Method::GET, path, Value::Null, StatusCode::OK).await;
    let slip = create(&app, &clerk, "payroll/PaySlip", json!({"employee":"E01","period":"2026-12-01",
        "basis":"Ngày","units":"2","rate":"100000","allowance":"0","deduction":"0"})).await;
    for method in [Method::GET, Method::POST] {
        request(&app, &editor, method, path, json!({"data":slip["data"]}), StatusCode::FORBIDDEN).await;
    }
}

async fn approve_trade(app: &Router, author: &str, approver: &str, doc: &Value) {
    let path = format!(
        "/api/docs/{}/{}/{}/workflow",
        doc["app"].as_str().unwrap(),
        doc["doctype"].as_str().unwrap(),
        doc["id"].as_str().unwrap()
    );
    request(
        app,
        author,
        Method::POST,
        &path,
        json!({"expected_version":1,"action":"request_approval"}),
        StatusCode::OK,
    )
    .await;
    request(
        app,
        approver,
        Method::POST,
        &path,
        json!({"expected_version":2,"action":"approve"}),
        StatusCode::OK,
    )
    .await;
}

#[tokio::test]
async fn stock_to_payables_and_sales_revalidates_source_and_prevents_duplicates() {
    let (app, verifier) = with_apps(RateLimiter::new(220), resolve_apps(Some(SUITE)).unwrap());
    let tenant = Uuid::new_v4();
    let issue = |id: &str, role| {
        verifier
            .issue_token(
                &Principal::from_verified(tenant, id.into(), [role]).unwrap(),
                300,
            )
            .unwrap()
    };
    let author = issue("author", Role::Admin);
    let approver = issue("reviewer", Role::Admin);
    let viewer = issue("viewer", Role::Viewer);
    for (code, kind) in [
        ("156", "asset"),
        ("331", "liability"),
        ("131", "asset"),
        ("511", "income"),
        ("632", "expense"),
    ] {
        request(&app,&author,Method::POST,"/api/accounting/accounts",json!({"company_code":"OVF-VN","code":code,"name":format!("Tài khoản {code}"),"account_type":kind,"currency":"VND"}),StatusCode::CREATED).await;
    }
    create(
        &app,
        &author,
        "inventory/Warehouse",
        json!({"code":"WH1","name_vi":"Kho A","location":"A"}),
    )
    .await;
    create(
        &app,
        &author,
        "inventory/Item",
        json!({"code":"V1","description_vi":"Vật tư","uom":"kg","kind":"Nguyên liệu"}),
    )
    .await;
    create(
        &app,
        &author,
        "crm/Customer",
        json!({"code":"KH","customer_name":"Khách hàng A"}),
    )
    .await;
    create(
        &app,
        &author,
        "purchasing/Supplier",
        json!({"code":"NCC","supplier_name":"Nhà cung cấp","contact":"A"}),
    )
    .await;
    let mut sale_id = String::new();
    for (path, party, direction, price, qty, date) in [
        (
            "purchasing/PurchaseOrder",
            "supplier",
            "Nhập",
            "10000",
            "5",
            "2026-12-01",
        ),
        (
            "sales/SalesOrder",
            "customer",
            "Xuất",
            "25000",
            "2",
            "2026-12-02",
        ),
    ] {
        let mut data = json!({"item":"V1","warehouse":"WH1","delivery_date":date,"quantity":qty,"unit_price":price});
        data[party] = json!(if party == "supplier" { "NCC" } else { "KH" });
        let order = create(&app, &author, path, data).await;
        approve_trade(&app, &author, &approver, &order).await;
        let mov=create(&app,&author,"inventory/StockMovement",json!({"warehouse":"WH1","item":"V1","posting_date":date,"direction":direction,"quantity":qty,"unit_price":price,"reference":order["doc_no"],"lot_no":"A"})).await;
        let endpoint = format!(
            "/api/accounting/stock-journals/{}",
            mov["id"].as_str().unwrap()
        );
        let url = format!("{endpoint}?company=OVF-VN");
        request(
            &app,
            &author,
            Method::GET,
            &url,
            Value::Null,
            StatusCode::UNPROCESSABLE_ENTITY,
        )
        .await;
        approve_trade(&app, &author, &approver, &mov).await;
        let preview = request(
            &app,
            &author,
            Method::GET,
            &url,
            Value::Null,
            StatusCode::OK,
        )
        .await;
        assert_eq!(preview["source"]["amount"], "50000");
        let mut body = json!({"company":"OVF-VN","source":preview["source"],"accounts":{"inventory":"156","settlement":if direction=="Nhập"{"331"}else{"131"},"income":"511","cost":"632"}});
        body["source"]["amount"] = json!("1");
        request(
            &app,
            &author,
            Method::POST,
            &endpoint,
            body.clone(),
            StatusCode::CONFLICT,
        )
        .await;
        body["source"]["amount"] = json!("50000");
        request(
            &app,
            &viewer,
            Method::POST,
            &endpoint,
            body.clone(),
            StatusCode::FORBIDDEN,
        )
        .await;
        let entry = request(
            &app,
            &author,
            Method::POST,
            &endpoint,
            body.clone(),
            StatusCode::OK,
        )
        .await;
        let replay = request(&app, &author, Method::POST, &endpoint, body, StatusCode::OK).await;
        assert_eq!(entry["id"], replay["id"]);
        assert_eq!(entry["status"], "draft");
        let id = entry["id"].as_str().unwrap();
        if direction == "Xuất" {
            assert_eq!(entry["lines"][2]["debit"], "20000");
            assert_eq!(entry["lines"][3]["account_code"], "156");
            sale_id = id.into();
        } else {
            assert_eq!(entry["lines"][1]["account_code"], "331");
        }
        request(
            &app,
            &approver,
            Method::POST,
            &format!("/api/accounting/journals/{id}/post"),
            json!({"company_code":"OVF-VN","expected_version":1}),
            StatusCode::OK,
        )
        .await;
        let linked = request(
            &app,
            &author,
            Method::GET,
            &url,
            Value::Null,
            StatusCode::OK,
        )
        .await;
        assert_eq!(linked["journal"]["status"], "posted");
    }
    let report = request(
        &app,
        &author,
        Method::GET,
        "/api/accounting/reports/trial-balance?company=OVF-VN",
        Value::Null,
        StatusCode::OK,
    )
    .await;
    assert_eq!(report["balanced"], true);
    assert_eq!(
        report["rows"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["account_code"] == "156")
            .unwrap()["net_balance"],
        "30000"
    );
    request(&app,&approver,Method::POST,&format!("/api/accounting/journals/{sale_id}/reverse"),json!({"company_code":"OVF-VN","expected_version":2,"reversal_date":"2026-12-03","reason":"Kiểm thử đảo"}),StatusCode::OK).await;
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
    let mut manual = String::new();
    for (direction, quantity) in [("Nhập", "2.7"), ("Xuất", "1.2"), ("Nhập", "100")] {
        let entry=create(&app,&admin,"inventory/StockMovement",json!({"warehouse":"WH1","item":"V1","posting_date":"2026-12-12","direction":direction,"quantity":quantity,"lot_no":"A1","expiry_date":"2027-01-02","unit_price":"50000","reference":"A"})).await;
        if quantity == "100" {
            continue;
        }
        manual = entry["id"].as_str().unwrap().into();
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
    // SPEC 011: an approved movement with a free-text reference is manual, never an order journal.
    let journal = format!("/api/accounting/stock-journals/{manual}");
    let preview = format!("{journal}?company=OVF-VN");
    let source = json!({"movement":manual,"version":3,"number":"STK-2026-00002","order":Uuid::nil(),
        "reference":"A","date":"2026-12-12","inbound":false,"party":"KH","item":"V1","warehouse":"WH1",
        "quantity":"1.2","amount":"60000","cost":"60000"});
    let draft = json!({"company":"OVF-VN","source":source,
        "accounts":{"inventory":"156","settlement":"131","income":"511","cost":"632"}});
    let invalid = StatusCode::UNPROCESSABLE_ENTITY;
    request(&app, &admin, Method::GET, &preview, Value::Null, invalid).await;
    request(&app, &admin, Method::POST, &journal, draft, invalid).await;
    request(&app, &admin, Method::GET, &preview, Value::Null, invalid).await;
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

#[tokio::test]
async fn stock_rejects_shortage_by_lot_and_date_and_protects_consumed_receipts() {
    let (app, verifier) = with_apps(RateLimiter::new(160), resolve_apps(Some(SUITE)).unwrap());
    let tenant = Uuid::new_v4();
    let issue = |user: &str| {
        verifier.issue_token(
            &Principal::from_verified(tenant, user.into(), [Role::Admin]).unwrap(),
            300,
        ).unwrap()
    };
    let author = issue("author");
    let reviewer = issue("reviewer");
    create(&app, &author, "inventory/Warehouse",
        json!({"code":"WH1","name_vi":"Kho A","location":"A"})).await;
    create(&app, &author, "inventory/Item",
        json!({"code":"V1","description_vi":"Vật tư","uom":"kg","kind":"Nguyên liệu"})).await;
    let root = "inventory/StockMovement";
    let mut receipt = String::new();
    for (direction, lot, date, qty, allowed) in [
        ("Nhập", "A", "2026-12-02", "7", true),
        ("Xuất", "B", "2026-12-02", "1", false),
        ("Xuất", "A", "2026-12-01", "1", false),
        ("Xuất", "A", "2026-12-03", "5", true),
        ("Xuất", "A", "2026-12-03", "5", false),
        ("Xuất", "A", "2026-12-02", "2.1", false),
        ("Xuất", "A", "2026-12-03", "2", true),
    ] {
        let doc = create(&app, &author, root, json!({
            "warehouse":"WH1","item":"V1","posting_date":date,"direction":direction,
            "quantity":qty,"unit_price":"100000","lot_no":lot,"reference":"QA"
        })).await;
        let path = format!("/api/docs/{root}/{}/workflow", doc["id"].as_str().unwrap());
        if direction == "Nhập" {
            receipt = path.clone();
        }
        request(&app, &author, Method::POST, &path,
            json!({"expected_version":1,"action":"request_approval"}), StatusCode::OK).await;
        let status = if allowed { StatusCode::OK } else { StatusCode::CONFLICT };
        request(&app, &reviewer, Method::POST, &path,
            json!({"expected_version":2,"action":"approve"}), status).await;
        if !allowed {
            // The failed transition must not bump the version or change the state.
            request(&app, &reviewer, Method::POST, &path,
                json!({"expected_version":2,"action":"reject","comment":"Kiểm tra tồn"}),
                StatusCode::OK).await;
        }
    }
    request(&app, &reviewer, Method::POST, &receipt,
        json!({"expected_version":3,"action":"cancel","comment":"Thử hủy"}),
        StatusCode::CONFLICT).await;
    let balance = request(&app, &author, Method::GET, "/api/erp/inventory/balances",
        Value::Null, StatusCode::OK).await;
    assert_eq!(balance["movements"], 3);
    assert_eq!(balance["rows"][0]["quantity"], "0");
}

#[tokio::test]
async fn leave_and_material_rules_cover_writes_and_approval() {
    let (app, verifier) = with_apps(RateLimiter::new(100), resolve_apps(Some(SUITE)).unwrap());
    let tenant = Uuid::new_v4();
    let issue = |user: &str, role| {
        let actor = Principal::from_verified(tenant, user.into(), [role]).unwrap();
        verifier.issue_token(&actor, 300).unwrap()
    };
    let admin = issue("author", Role::Admin);
    let reviewer = issue("reviewer", Role::Approver);
    create(&app, &admin, "erp_core/Employee", json!({
        "employee_code":"E01","full_name":"Nhân viên A","employment_type":"full_time","active":true
    })).await;
    let leave = |to: &str, days: i64| json!({
        "employee":"E01","leave_type":"annual","from_date":"2028-02-28",
        "to_date":to,"days":days,"reason":"Việc gia đình"
    });
    let doc = create(&app, &admin, "hrm/LeaveRequest", leave("2028-03-01", 3)).await;
    let path = format!("/api/docs/hrm/LeaveRequest/{}", doc["id"].as_str().unwrap());
    request(&app, &reviewer, Method::POST, &format!("{path}/submit"),
        json!({"expected_version":1}), StatusCode::CONFLICT).await;
    for data in [leave("2028-02-27", 1), leave("2028-03-01", 0), leave("2028-03-01", 4)] {
        request(&app, &admin, Method::POST, "/api/docs/hrm/LeaveRequest",
            json!({"data":data}), StatusCode::UNPROCESSABLE_ENTITY).await;
    }
    approve_trade(&app, &admin, &reviewer, &doc).await;
    request(&app, &reviewer, Method::POST, &format!("{path}/cancel"),
        json!({"expected_version":3}), StatusCode::CONFLICT).await;
    for code in ["TP", "NVL"] {
        create(&app, &admin, "inventory/Item",
            json!({"code":code,"description_vi":code,"uom":"kg","kind":"Nguyên liệu"})).await;
    }
    request(&app, &admin, Method::POST, "/api/docs/manufacturing/MaterialRequirement",
        json!({"data":{"product":"TP","material":"TP","consumption":"1"}}),
        StatusCode::UNPROCESSABLE_ENTITY).await;
    create(&app, &admin, "manufacturing/MaterialRequirement",
        json!({"product":"TP","material":"NVL","consumption":"1.5"})).await;
}

mod integrity;

#[tokio::test]
async fn optional_review_preserves_pending_while_new_drafts_follow_policy() {
    let (app, verifier) = with_apps(RateLimiter::new(120), resolve_apps(Some(SUITE)).unwrap());
    let tenant = Uuid::new_v4();
    let issue = |user: &str, role| {
        let actor = Principal::from_verified(tenant, user.into(), [role]).unwrap();
        verifier.issue_token(&actor, 300).unwrap()
    };
    let admin = issue("owner", Role::Admin);
    let maker = issue("editor", Role::Editor);
    let viewer = issue("reader", Role::Viewer);
    let reviewer = issue("lead", Role::Approver);
    let settings = "/api/erp/approval-policy?company=OVF-VN";
    let initial = request(&app, &admin, Method::GET, settings, Value::Null, StatusCode::OK).await;
    assert_eq!(initial["documents"].as_array().unwrap().len(), 12);
    assert_eq!(initial["policy"]["rules"], json!({}));
    request(&app, &maker, Method::GET, settings, Value::Null, StatusCode::FORBIDDEN).await;
    create(&app, &admin, "erp_core/Employee", json!({
        "employee_code":"E45","full_name":"Nhân viên A","employment_type":"full_time","active":true
    })).await;
    let leave = |day: &str| json!({"employee":"E45","leave_type":"annual","from_date":day,
        "to_date":day,"days":1,"reason":"Kiểm thử"});
    let kind = "hrm/LeaveRequest";
    let row = create(&app, &maker, kind, leave("2028-05-01")).await;
    let path = format!("/api/docs/{kind}/{}", row["id"].as_str().unwrap());
    let flow = format!("{path}/workflow");
    let direct = json!({"action":"confirm_direct","expected_version":1});
    let actions = request(&app, &maker, Method::GET, &format!("{path}/actions"), Value::Null, StatusCode::OK).await;
    assert_eq!(actions.as_array().unwrap().len(), 1);
    assert_eq!(actions[0]["action"], "confirm_direct");
    request(&app, &viewer, Method::POST, &flow, direct.clone(), StatusCode::FORBIDDEN).await;
    request(&app, &admin, Method::PUT, settings, json!({"version":0,"rules":{"hrm.LeaveRequest":[]}}), StatusCode::OK).await;
    request(&app, &maker, Method::POST, &flow, direct.clone(), StatusCode::CONFLICT).await;
    let actions = request(&app, &maker, Method::GET, &format!("{path}/actions"), Value::Null, StatusCode::OK).await;
    assert_eq!(actions[0]["action"], "request_approval");
    request(&app, &maker, Method::POST, &flow, json!({"expected_version":1,"action":"request_approval"}), StatusCode::OK).await;
    request(&app, &admin, Method::PUT, settings, json!({"version":1,"rules":{}}), StatusCode::OK).await;
    request(&app, &maker, Method::POST, &flow, json!({"expected_version":2,"action":"confirm_direct"}), StatusCode::CONFLICT).await;
    let approved = request(&app, &reviewer, Method::POST, &flow, json!({"expected_version":2,"action":"approve"}), StatusCode::OK).await;
    assert_eq!(approved["workflow_state"], "approved");
    let next = create(&app, &maker, kind, leave("2028-05-02")).await;
    let path = format!("/api/docs/{kind}/{}/workflow", next["id"].as_str().unwrap());
    let result = request(&app, &maker, Method::POST, &path, direct, StatusCode::OK).await;
    assert_eq!(result["status"], "submitted");
    assert_eq!(result["workflow_state"], "confirmed");
    assert_eq!(result["updated_by"], "editor");
    assert_eq!(result["version"], 2);
    request(&app, &reviewer, Method::POST, &path, json!({"expected_version":2,"action":"cancel","comment":"Sửa ngày"}), StatusCode::OK).await;
}
