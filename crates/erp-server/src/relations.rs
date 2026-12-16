//! Cross-record invariants checked under the same write lock as the change.
use crate::document_rules::invalid;
use bigdecimal::BigDecimal;
use ovf_core::DocumentState::{self, Submitted};
use ovf_engine::{
    store::{RelatedRule, RelatedTarget},
    DocumentRecord, EngineError, Result,
};
use serde_json::Value;
type Link = (&'static str, &'static str, &'static str);
type Check = fn(&Value, DocumentState, &[RelatedTarget], &[DocumentRecord]) -> Result<()>;

const fn rule(
    source: (&'static str, &'static str),
    links: &'static [Link],
    validate: Check,
) -> RelatedRule {
    RelatedRule {
        source,
        links,
        validate,
        accepts: |_| true,
        peers: true,
        protect_parent: false,
    }
}
const EMP: Link = ("employee", "erp_core", "Employee");
const ITEM: Link = ("item", "inventory", "Item");
const WH: Link = ("warehouse", "inventory", "Warehouse");
const MOV: (&str, &str) = ("inventory", "StockMovement");
pub(crate) const RULES: &[RelatedRule] = &[
    rule(("hrm", "AttendanceLog"), &[EMP], attendance),
    rule(("payroll", "PaySlip"), &[EMP], payroll),
    RelatedRule {
        peers: false,
        ..rule(
            ("assets", "AssetTransfer"),
            &[("asset", "assets", "FixedAsset"), EMP],
            handover,
        )
    },
    rule(
        ("manufacturing", "MaterialRequirement"),
        &[
            ("product", "inventory", "Item"),
            ("material", "inventory", "Item"),
        ],
        material,
    ),
    RelatedRule {
        protect_parent: true,
        ..rule(
            ("manufacturing", "ProductionReceipt"),
            &[("work_order", "manufacturing", "WorkOrder")],
            receipt,
        )
    },
    RelatedRule {
        protect_parent: true,
        peers: false,
        accepts: |d| {
            d["quotation"]
                .as_str()
                .is_some_and(|s| !s.trim().is_empty())
        },
        ..rule(
            ("sales", "SalesOrder"),
            &[
                ("quotation", "sales", "Quotation"),
                ("customer", "crm", "Customer"),
                ITEM,
            ],
            quote,
        )
    },
    RelatedRule {
        protect_parent: true,
        accepts: |d| numbered(d, "PO-"),
        ..rule(
            MOV,
            &[("reference", "purchasing", "PurchaseOrder")],
            movement,
        )
    },
    RelatedRule {
        protect_parent: true,
        accepts: |d| numbered(d, "SO-"),
        ..rule(MOV, &[("reference", "sales", "SalesOrder")], movement)
    },
    RelatedRule {
        peers: false,
        ..rule(MOV, &[ITEM, WH], stock_codes)
    },
];
fn numbered(d: &Value, prefix: &str) -> bool {
    d["reference"]
        .as_str()
        .and_then(|s| s.trim().strip_prefix(prefix))
        .and_then(|s| s.split_once('-'))
        .is_some_and(|(year, n)| {
            year.len() == 4
                && n.len() >= 5
                && year.bytes().chain(n.bytes()).all(|c| c.is_ascii_digit())
        })
}
fn conflict(message: &str) -> EngineError {
    EngineError::Conflict(message.into())
}
fn num(d: &Value, key: &str) -> Result<BigDecimal> {
    d[key]
        .as_str()
        .and_then(|s| s.parse().ok())
        .ok_or_else(|| invalid(key, "Giá trị không hợp lệ."))
}
fn check_start(d: &Value, field: &str, e: &RelatedTarget) -> Result<()> {
    if let (Some(day), Some(start)) = (d[field].as_str(), e.record.data["joined_date"].as_str()) {
        if !start.is_empty() && day < start {
            return Err(invalid(
                field,
                "Ngày ghi nhận trước ngày nhân viên vào làm.",
            ));
        }
    }
    Ok(())
}
fn attendance(
    d: &Value,
    _: DocumentState,
    t: &[RelatedTarget],
    peers: &[DocumentRecord],
) -> Result<()> {
    check_start(d, "work_date", &t[0])?;
    if peers.iter().any(|p| p.data["work_date"] == d["work_date"]) {
        return Err(conflict("Đã chấm công ngày này. Hãy sửa bản ghi hiện có."));
    }
    Ok(())
}
fn payroll(
    d: &Value,
    _: DocumentState,
    _: &[RelatedTarget],
    peers: &[DocumentRecord],
) -> Result<()> {
    if peers.iter().any(|p| p.data["period"] == d["period"]) {
        return Err(conflict("Nhân viên đã có phiếu lương trong kỳ này."));
    }
    Ok(())
}
fn handover(d: &Value, _: DocumentState, t: &[RelatedTarget], _: &[DocumentRecord]) -> Result<()> {
    let asset = &t[0].record.data;
    check_start(d, "handover_date", &t[1])?;
    if d["handover_date"].as_str() < asset["acquired_on"].as_str() {
        return Err(invalid(
            "handover_date",
            "Ngày bàn giao trước ngày ghi tăng tài sản.",
        ));
    }
    if asset["status_asset"] == "Thanh lý" {
        return Err(invalid("asset", "Tài sản đã thanh lý."));
    }
    Ok(())
}
fn material(
    _: &Value,
    _: DocumentState,
    t: &[RelatedTarget],
    peers: &[DocumentRecord],
) -> Result<()> {
    if t[0].record.id == t[1].record.id {
        return Err(invalid(
            "material",
            "Nguyên liệu không thể là chính thành phẩm.",
        ));
    }
    if peers.iter().any(|p| t[1].matches(&p.data["material"])) {
        return Err(conflict(
            "Đã có định mức cho cặp thành phẩm và nguyên liệu này.",
        ));
    }
    Ok(())
}
fn receipt(
    d: &Value,
    next: DocumentState,
    t: &[RelatedTarget],
    peers: &[DocumentRecord],
) -> Result<()> {
    let work = &t[0].record;
    if next == Submitted && work.status != Submitted {
        return Err(conflict("Cần duyệt lệnh sản xuất trước."));
    }
    let mut total = num(d, "output_qty")?;
    if next == Submitted {
        for p in peers.iter().filter(|p| p.status == Submitted) {
            total += num(&p.data, "output_qty")?;
        }
    }
    if total > num(&work.data, "planned")? {
        return Err(conflict("Sản lượng đạt vượt kế hoạch của lệnh sản xuất."));
    }
    Ok(())
}
fn quote(d: &Value, next: DocumentState, t: &[RelatedTarget], _: &[DocumentRecord]) -> Result<()> {
    let q = &t[0].record;
    if next == Submitted && q.status != Submitted {
        return Err(conflict("Cần duyệt báo giá trước."));
    }
    if !t[1].matches(&q.data["customer"])
        || !t[2].matches(&q.data["item"])
        || num(d, "unit_price")? != num(&q.data, "unit_price")?
        || num(d, "quantity")? > num(&q.data, "quantity")?
    {
        return Err(invalid(
            "quotation",
            "Khách, hàng, giá hoặc số lượng không khớp báo giá.",
        ));
    }
    Ok(())
}
fn movement(
    d: &Value,
    next: DocumentState,
    t: &[RelatedTarget],
    peers: &[DocumentRecord],
) -> Result<()> {
    let order = &t[0].record;
    let kind = if order.app == "purchasing" {
        "Nhập"
    } else {
        "Xuất"
    };
    if next == Submitted && order.status != Submitted {
        return Err(conflict("Cần duyệt đơn hàng trước."));
    }
    if d["reference"].as_str() != order.doc_no.as_deref()
        || d["direction"] != kind
        || d["item"] != order.data["item"]
        || d["warehouse"] != order.data["warehouse"]
        || num(d, "unit_price")? != num(&order.data, "unit_price")?
    {
        return Err(invalid("reference", "Phiếu kho không khớp đơn hàng."));
    }
    let mut total = num(d, "quantity")?;
    if next == Submitted {
        for p in peers.iter().filter(|p| p.status == Submitted) {
            total += num(&p.data, "quantity")?;
        }
    }
    if total > num(&order.data, "quantity")? {
        return Err(conflict("Tổng lượng nhập hoặc xuất vượt số lượng đặt."));
    }
    Ok(())
}
fn stock_codes(
    d: &Value,
    _: DocumentState,
    t: &[RelatedTarget],
    _: &[DocumentRecord],
) -> Result<()> {
    for (i, k) in ["item", "warehouse"].iter().enumerate() {
        if d[*k] != t[i].record.data["code"] {
            return Err(invalid(
                k,
                "Dùng mã danh mục trên phiếu kho để đối chiếu tồn.",
            ));
        }
    }
    Ok(())
}
