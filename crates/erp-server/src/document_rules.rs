//! Cross-field checks after Framework validation, shared by both stores.
use chrono::NaiveDate;
use ovf_core::ValidationError;
use ovf_engine::{
    controller::{Before, Change, DocTypeController},
    service::DocumentService,
    EngineError, Result,
};
use std::sync::Arc;

pub(crate) fn configure(service: DocumentService) -> DocumentService {
    service
        .with_required_workflows(crate::business_apps::REQUIRE_WORKFLOW)
        .with_controller("erp_core", "ExpenseClaim", Arc::new(Validate))
        .with_controller("inventory", "StockMovement", Arc::new(Validate))
        .with_controller("digital_office", "IncomingDocument", Arc::new(Validate))
        .with_controller("hrm", "LeaveRequest", Arc::new(Leave))
        .with_controller("manufacturing", "MaterialRequirement", Arc::new(Material))
}

pub(crate) fn invalid(field: &str, message: &str) -> EngineError {
    EngineError::Validation(vec![ValidationError {
        field: Some(field.into()),
        code: "invalid_value".into(),
        message: message.into(),
    }])
}

struct Leave;
impl DocTypeController for Leave {
    fn before(&self, phase: Before, change: &Change<'_>) -> Result<()> {
        if phase != Before::Validated {
            return Ok(());
        }
        let date = |field: &str| {
            change.data[field]
                .as_str()
                .and_then(|value| value.parse::<NaiveDate>().ok())
                .ok_or_else(|| invalid(field, "Ngày nghỉ không hợp lệ."))
        };
        let from = date("from_date")?;
        let to = date("to_date")?;
        if to < from {
            return Err(invalid(
                "to_date",
                "Ngày kết thúc phải từ ngày bắt đầu trở đi.",
            ));
        }
        let days = change.data["days"].as_i64().unwrap_or_default();
        if !(1..=(to - from).num_days() + 1).contains(&days) {
            return Err(invalid(
                "days",
                "Số ngày nghỉ phải dương và nằm trong khoảng ngày đã chọn.",
            ));
        }
        Ok(())
    }
}

struct Material;
impl DocTypeController for Material {
    fn before(&self, phase: Before, change: &Change<'_>) -> Result<()> {
        if phase == Before::Validated && change.data["product"] == change.data["material"] {
            return Err(invalid(
                "material",
                "Nguyên liệu không thể là chính thành phẩm.",
            ));
        }
        Ok(())
    }
}

struct Validate;
impl DocTypeController for Validate {
    fn before(&self, phase: Before, change: &Change<'_>) -> Result<()> {
        if phase != Before::Validated {
            return Ok(());
        }
        let d = change.data;
        let before = |a: &str, b: &str| matches!((d[a].as_str(),d[b].as_str()),(Some(a),Some(b)) if !a.is_empty() && a<b);
        match change.doctype {
            "IncomingDocument" if before("due_date", "received_date") => {
                Err(invalid("due_date", "Hạn xử lý không thể trước ngày nhận."))
            }
            "StockMovement"
                if d["direction"] == "Nhập" && before("expiry_date", "posting_date") =>
            {
                Err(invalid("expiry_date", "Hạn dùng trước ngày nhập kho."))
            }
            "ExpenseClaim" => {
                let positive = |v: &serde_json::Value| {
                    v.as_str()
                        .filter(|s| s.bytes().all(|c| c.is_ascii_digit()))
                        .and_then(|s| s.parse::<u128>().ok())
                        .filter(|n| *n > 0)
                };
                let err = || {
                    invalid(
                        "items",
                        "Mỗi dòng phải có số lượng và thành tiền nguyên dương bằng VND.",
                    )
                };
                let rows = d["items"]
                    .as_array()
                    .filter(|a| !a.is_empty())
                    .ok_or_else(err)?;
                let mut total = 0u128;
                for row in rows {
                    if row["qty"].as_i64().unwrap_or_default() <= 0 {
                        return Err(err());
                    }
                    total = total
                        .checked_add(positive(&row["amount_vnd"]).ok_or_else(err)?)
                        .ok_or_else(err)?;
                }
                if d["currency"] != "VND" || Some(total) != positive(&d["amount_vnd"]) {
                    return Err(invalid(
                        "amount_vnd",
                        "Tổng tiền VND phải bằng tổng thành tiền các dòng chi.",
                    ));
                }
                Ok(())
            }
            _ => Ok(()),
        }
    }
}
