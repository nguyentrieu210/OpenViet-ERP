use super::*;
const CONFLICT: StatusCode = StatusCode::CONFLICT;
const INVALID: StatusCode = StatusCode::UNPROCESSABLE_ENTITY;

/// Router, maker and checker (both admins), and a viewer of the same tenant.
struct Lab(Router, String, String, String);
impl Lab {
    async fn start() -> (Self, Value) {
        let (app, verifier) = with_apps(RateLimiter::new(300), resolve_apps(Some(SUITE)).unwrap());
        let tid = Uuid::new_v4();
        let token = |id: &str, role| {
            verifier
                .issue_token(
                    &Principal::from_verified(tid, id.into(), [role]).unwrap(),
                    300,
                )
                .unwrap()
        };
        let lab = Lab(
            app,
            token("maker", Role::Admin),
            token("checker", Role::Admin),
            token("viewer", Role::Viewer),
        );
        let emp=lab.create_doc("erp_core/Employee",json!({"employee_code":"E01","full_name":"A","employment_type":"full_time","joined_date":"2026-03-01","active":true})).await;
        (lab, emp)
    }
    async fn create_doc(&self, t: &str, v: Value) -> Value {
        create(&self.0, &self.1, t, v).await
    }
    async fn fail(&self, t: &str, v: Value, s: StatusCode) {
        request(
            &self.0,
            &self.1,
            Method::POST,
            &format!("/api/docs/{t}"),
            json!({"data":v}),
            s,
        )
        .await;
    }
    async fn stock(&self) -> Value {
        self.create_doc(
            "inventory/Warehouse",
            json!({"code":"WH","location":"A","name_vi":"Kho"}),
        )
        .await;
        self.create_doc(
            "inventory/Item",
            json!({"code":"TP","description_vi":"A","uom":"kg","kind":"Thành phẩm"}),
        )
        .await
    }
    async fn approve(&self, v: &Value) {
        approve_trade(&self.0, &self.1, &self.2, v).await
    }
    /// The maker requests approval at version 1; the checker approves at version 2.
    async fn step(&self, v: &Value, action: &str, status: StatusCode) {
        let (token, version) = if action == "approve" { (&self.2, 2) } else { (&self.1, 1) };
        let path = format!(
            "/api/docs/{}/{}/{}/workflow",
            v["app"].as_str().unwrap(),
            v["doctype"].as_str().unwrap(),
            v["id"].as_str().unwrap()
        );
        let body = json!({"expected_version":version,"action":action});
        request(&self.0, token, Method::POST, &path, body, status).await;
    }
}
#[tokio::test]
async fn claim_total() {
    let (l, _) = Lab::start().await;
    let t = "erp_core/ExpenseClaim";
    let mut v = json!({"requester":"E01","claim_date":"2026-12-01","category":"travel","currency":"VND","amount_vnd":"10","items":[{"expense_type":"travel","description":"Xe","qty":2,"amount_vnd":"10000000"}],"justification":"Đi lại"});
    l.fail(t, v.clone(), INVALID).await;
    v["amount_vnd"] = json!("10000000");
    l.create_doc(t, v.clone()).await;
    v["items"][0]["qty"] = json!(0);
    l.fail(t, v, INVALID).await;
}
#[tokio::test]
async fn attendance_duplicate() {
    let (l, e) = Lab::start().await;
    let t = "hrm/AttendanceLog";
    l.create_doc(
        t,
        json!({"employee":"E01","work_date":"2026-03-01","status":"present"}),
    )
    .await;
    l.fail(
        t,
        json!({"employee":e["id"],"work_date":"2026-03-01","status":"remote"}),
        CONFLICT,
    )
    .await;
    l.fail(
        t,
        json!({"employee":"E01","work_date":"2026-02-28","status":"present"}),
        INVALID,
    )
    .await;
}
#[tokio::test]
async fn salary_alias() {
    let (l, e) = Lab::start().await;
    let mut v = json!({"employee":"E01","period":"2026-03-01","basis":"Ngày","units":"1","rate":"150000","allowance":"0","deduction":"0"});
    l.create_doc("payroll/PaySlip", v.clone()).await;
    v["employee"] = e["id"].clone();
    l.fail("payroll/PaySlip", v, CONFLICT).await;
}
#[tokio::test]
async fn incoming_deadline() {
    let (l, _) = Lab::start().await;
    l.fail("digital_office/IncomingDocument",json!({"document_no":"A1","subject":"A","sender":"B","received_date":"2026-03-02","due_date":"2026-03-01"}),INVALID).await;
}
#[tokio::test]
async fn asset_date() {
    let (l, _) = Lab::start().await;
    l.create_doc("assets/FixedAsset",json!({"code":"TS","asset_name":"Máy","acquired_on":"2026-03-10","cost":"1000","depreciated":"0","status_asset":"Đang dùng"})).await;
    l.fail(
        "assets/AssetTransfer",
        json!({"asset":"TS","employee":"E01","handover_date":"2026-03-09","location":"A"}),
        INVALID,
    )
    .await;
}
#[tokio::test]
async fn lot_expiry() {
    let (l, _) = Lab::start().await;
    l.stock().await;
    l.fail("inventory/StockMovement",json!({"item":"TP","warehouse":"WH","posting_date":"2026-05-01","expiry_date":"2026-04-30","direction":"Nhập","quantity":"2","unit_price":"40","reference":"PO1"}),INVALID).await;
}
#[tokio::test]
async fn same_material_alias() {
    let (l, _) = Lab::start().await;
    let item = l.stock().await;
    l.fail(
        "manufacturing/MaterialRequirement",
        json!({"product":"TP","material":item["id"],"consumption":"1"}),
        INVALID,
    )
    .await;
}
#[tokio::test]
async fn quote_customer() {
    let (l, _) = Lab::start().await;
    l.stock().await;
    for name in ["KH1", "KH2"] {
        l.create_doc("crm/Customer", json!({"code":name,"customer_name":name}))
            .await;
    }
    let q=l.create_doc("sales/Quotation",json!({"customer":"KH1","item":"TP","quantity":"2","unit_price":"25","valid_until":"2026-06-01"})).await;
    l.approve(&q).await;
    l.fail("sales/SalesOrder",json!({"quotation":q["doc_no"],"customer":"KH2","item":"TP","warehouse":"WH","delivery_date":"2026-05-01","quantity":"2","unit_price":"25"}),INVALID).await;
}

impl Lab {
    async fn edit(&self, row: &Value, patch: Value, status: StatusCode) -> Value {
        let mut data = row["data"].clone();
        for (key, value) in patch.as_object().unwrap() {
            data[key] = value.clone();
        }
        let path = format!(
            "/api/docs/{}/{}/{}",
            row["app"].as_str().unwrap(),
            row["doctype"].as_str().unwrap(),
            row["id"].as_str().unwrap()
        );
        request(
            &self.0,
            &self.1,
            Method::PATCH,
            &path,
            json!({"expected_version":row["version"],"data":data}),
            status,
        )
        .await
    }
}
#[tokio::test]
async fn master_edits_preserve_attendance_and_still_allow_corrections() {
    let (l, e) = Lab::start().await;
    let e = l
        .edit(&e, json!({"employee_code":"E2"}), StatusCode::OK)
        .await;
    l.create_doc(
        "hrm/AttendanceLog",
        json!({"employee":e["doc_no"],"work_date":"2026-04-01","status":"present"}),
    )
    .await;
    l.edit(&e, json!({"employee_code":"E3"}), CONFLICT).await;
    l.edit(&e, json!({"joined_date":"2026-04-02"}), CONFLICT)
        .await;
    let ok = l
        .edit(
            &e,
            json!({"joined_date":"2026-04-01","full_name":"An"}),
            StatusCode::OK,
        )
        .await;
    assert_eq!(ok["version"], 3);
    assert_eq!(ok["data"]["employee_code"], "E2");
}
#[tokio::test]
async fn department_link_added_at_runtime_and_uuid_handover() {
    let (l, e) = Lab::start().await;
    let dep = l
        .create_doc(
            "erp_core/Department",
            json!({"department_code":"OPS","department_name":"Điều hành"}),
        )
        .await;
    let asset=l.create_doc("assets/FixedAsset",json!({"department":"OPS","code":"TS","asset_name":"Xe","acquired_on":"2026-03-01","cost":"100000","depreciated":"0","status_asset":"Đang dùng"})).await;
    l.edit(&dep, json!({"department_code":"B"}), CONFLICT).await;
    l.create_doc(
        "assets/AssetTransfer",
        json!({"employee":e["id"],"asset":asset["id"],"handover_date":"2026-03-02","location":"A"}),
    )
    .await;
    l.edit(&asset, json!({"acquired_on":"2026-04-01"}), CONFLICT)
        .await;
    l.edit(&asset, json!({"code":"TS2"}), CONFLICT).await;
    l.edit(&e, json!({"joined_date":"2026-04-01"}), CONFLICT)
        .await;
    l.edit(&asset, json!({"acquired_on":"2026-03-02"}), StatusCode::OK)
        .await;
}
fn merged(base: &Value, patch: Value) -> Value {
    let mut v = base.clone();
    v.as_object_mut().unwrap().extend(patch.as_object().unwrap().clone());
    v
}
#[tokio::test]
async fn stock_codes_reject_uuid_and_document_number() {
    let (l, _) = Lab::start().await;
    let item = l.stock().await;
    let wh = l.create_doc("inventory/Warehouse", json!({"code":"WH2","location":"B","name_vi":"Kho 2"})).await;
    let t = "inventory/StockMovement";
    let base = json!({"item":"TP","warehouse":"WH2","posting_date":"2026-05-01","direction":"Nhập","quantity":"1","unit_price":"40","reference":"QA"});
    // Items and warehouses have no naming series, so the UUID is their only non-code alias.
    for (field, row) in [("item", &item), ("warehouse", &wh)] {
        assert!(row["doc_no"].is_null(), "{row}");
        l.fail(t, merged(&base, json!({ field: row["id"] })), INVALID).await;
    }
    l.create_doc(t, base).await;
}
#[tokio::test]
async fn trade_links_wait_for_approved_sources_and_match_orders() {
    let (l, _) = Lab::start().await;
    l.stock().await;
    l.create_doc("inventory/Warehouse", json!({"code":"WH2","location":"B","name_vi":"Kho 2"})).await;
    l.create_doc("inventory/Item", json!({"code":"NL","description_vi":"B","uom":"kg","kind":"Nguyên liệu"})).await;
    l.create_doc("crm/Customer", json!({"code":"KH","customer_name":"KH"})).await;
    l.create_doc("purchasing/Supplier", json!({"code":"NCC","supplier_name":"N","contact":"A"})).await;
    let q = l.create_doc("sales/Quotation", json!({"customer":"KH","item":"TP","quantity":"2","unit_price":"25","valid_until":"2026-06-01"})).await;
    let line = json!({"item":"TP","warehouse":"WH","delivery_date":"2026-05-01","quantity":"2","unit_price":"25"});
    let so = l.create_doc("sales/SalesOrder", merged(&line, json!({"quotation":q["doc_no"],"customer":"KH"}))).await;
    l.step(&so, "request_approval", StatusCode::OK).await;
    l.step(&so, "approve", CONFLICT).await;
    l.approve(&q).await;
    l.step(&so, "approve", StatusCode::OK).await;
    let po = l.create_doc("purchasing/PurchaseOrder", merged(&line, json!({"supplier":"NCC"}))).await;
    let issue = json!({"item":"TP","warehouse":"WH","posting_date":"2026-05-02","direction":"Xuất","quantity":"1","unit_price":"25","reference":so["doc_no"]});
    for patch in [
        json!({"direction":"Nhập"}),
        json!({"item":"NL"}),
        json!({"warehouse":"WH2"}),
        json!({"reference":po["doc_no"]}),
    ] {
        l.fail("inventory/StockMovement", merged(&issue, patch), INVALID).await;
    }
}
#[tokio::test]
async fn production_receipt_waits_for_order_and_caps_accepted_output() {
    let (l, _) = Lab::start().await;
    l.stock().await;
    let work = l.create_doc("manufacturing/WorkOrder", json!({"item":"TP","warehouse":"WH","due_date":"2026-06-01","planned":"10"})).await;
    let t = "manufacturing/ProductionReceipt";
    let out = |output: &str, reject: &str| json!({"work_order":work["doc_no"],"posting_date":"2026-05-02","output_qty":output,"reject_qty":reject});
    let first = l.create_doc(t, out("6", "100")).await;
    l.step(&first, "request_approval", StatusCode::OK).await;
    l.step(&first, "approve", CONFLICT).await;
    l.approve(&work).await;
    l.step(&first, "approve", StatusCode::OK).await;
    let over = l.create_doc(t, out("5", "0")).await;
    l.step(&over, "request_approval", StatusCode::OK).await;
    l.step(&over, "approve", CONFLICT).await;
    // Rejects of the first receipt do not count: 6 + 4 reaches the plan exactly.
    l.approve(&l.create_doc(t, out("4", "0")).await).await;
    l.fail(t, out("0", "0"), INVALID).await;
    l.fail(t, out("1", "-1"), INVALID).await;
}
#[tokio::test]
async fn crm_rejects_unknown_choices_customers_and_viewers() {
    let (l, _) = Lab::start().await;
    l.create_doc("crm/Customer", json!({"code":"KH","customer_name":"KH"})).await;
    let deal = |customer: &str, stage: &str| json!({"customer":customer,"subject":"Đơn","stage":stage,"estimate":"10","next_contact":"2026-06-01"});
    let call = |customer: &str, channel: &str| json!({"customer":customer,"contact_date":"2026-05-01","channel":channel,"summary":"Gọi"});
    for (t, bad, good) in [
        ("crm/Opportunity", [deal("KH", "?"), deal("KH0", "Tư vấn")], deal("KH", "Tư vấn")),
        ("crm/ContactLog", [call("KH", "Fax"), call("KH0", "Email")], call("KH", "Email")),
    ] {
        for v in bad {
            l.fail(t, v, INVALID).await;
        }
        let path = format!("/api/docs/{t}");
        request(&l.0, &l.3, Method::POST, &path, json!({"data":good}), StatusCode::FORBIDDEN).await;
        l.create_doc(t, good).await;
    }
}
#[tokio::test]
async fn asset_values_start_date_and_disposal_are_checked() {
    let (l, _) = Lab::start().await;
    let t = "assets/FixedAsset";
    let asset = |cost: &str, depreciated: &str| json!({"code":"TS","asset_name":"Máy","acquired_on":"2026-01-10","cost":cost,"depreciated":depreciated,"status_asset":"Đang dùng"});
    for (cost, depreciated) in [("0", "0"), ("1000", "-1"), ("1000", "1001")] {
        l.fail(t, asset(cost, depreciated), INVALID).await;
    }
    let row = l.create_doc(t, asset("1000", "1000")).await;
    let handover = |day: &str| json!({"asset":"TS","employee":"E01","handover_date":day,"location":"A"});
    // The asset predates the handover, but the employee only starts on 2026-03-01.
    l.fail("assets/AssetTransfer", handover("2026-02-28"), INVALID).await;
    let transfer = l.create_doc("assets/AssetTransfer", handover("2026-03-01")).await;
    l.step(&transfer, "request_approval", StatusCode::OK).await;
    l.edit(&row, json!({"status_asset":"Thanh lý"}), StatusCode::OK).await;
    l.step(&transfer, "approve", INVALID).await;
}
