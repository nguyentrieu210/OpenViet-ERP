use super::*;
const CONFLICT: StatusCode = StatusCode::CONFLICT;
const INVALID: StatusCode = StatusCode::UNPROCESSABLE_ENTITY;

struct Lab(Router, String, String);
impl Lab {
    async fn start() -> (Self, Value) {
        let (app, verifier) = with_apps(RateLimiter::new(300), resolve_apps(Some(SUITE)).unwrap());
        let tid = Uuid::new_v4();
        let token = |id: &str| {
            verifier
                .issue_token(
                    &Principal::from_verified(tid, id.into(), [Role::Admin]).unwrap(),
                    300,
                )
                .unwrap()
        };
        let lab = Lab(app, token("maker"), token("checker"));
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
