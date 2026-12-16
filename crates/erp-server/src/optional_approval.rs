//! ERP opts selected draft workflows into direct confirmation. The engine
//! still checks document grants, links, invariants and optimistic versions.
use ovf_core::{AppManifest, DocumentState, WorkflowStateSpec};
use ovf_engine::{DocumentRecord, Result};
use std::{future::Future, pin::Pin};

// An absent amount field means this type supports role-based review only.
pub(crate) const TYPES: &[(&str, &str, &str)] = &[
    ("purchasing", "PurchaseOrder", "amount"),
    ("sales", "SalesOrder", "amount"),
    ("sales", "Quotation", "amount"),
    ("inventory", "StockMovement", "amount"),
    ("payroll", "PaySlip", "net"),
    ("erp_core", "ExpenseClaim", "amount_vnd"),
    ("assets", "AssetTransfer", ""),
    ("manufacturing", "WorkOrder", ""),
    ("manufacturing", "ProductionReceipt", ""),
    ("hrm", "LeaveRequest", ""),
    ("digital_office", "OutgoingDocument", ""),
    ("digital_office", "OfficeTask", ""),
];

pub fn register(manifest: &mut AppManifest) {
    for doc in &mut manifest.doctypes {
        if !TYPES.iter().any(|(app, kind, _)| manifest.id == *app && doc.name == *kind) {
            continue;
        }
        let wf = doc.workflow.as_mut().expect("ERP review type needs a workflow");
        let initial = wf.initial_state().expect("initial state").name.clone();
        let mut direct = wf.transitions_from(&initial).into_iter()
            .find(|t| matches!(t.action.as_str(), "request_approval" | "report_completion"))
            .expect("ERP review request").clone();
        let mut cancel = wf.transitions.iter().find(|t| t.action=="cancel")
            .expect("ERP cancellation").clone();
        if doc.name == "OutgoingDocument" {
            // A separate signer still needs to approve the exact version.
            let mut sign = direct.clone();
            sign.action = "request_signature".into();
            sign.label = "Trình ký".into();
            wf.transitions.push(sign);
        }
        wf.states.push(WorkflowStateSpec {
            name: "confirmed".into(), label: "Đã xác nhận".into(),
            doc_status: DocumentState::Submitted, is_initial: false, is_terminal: false,
        });
        direct.action = "confirm_direct".into();
        direct.label = if doc.name=="OfficeTask" { "Hoàn thành" } else { "Xác nhận" }.into();
        direct.to_state = "confirmed".into();
        cancel.from_state = direct.to_state.clone();
        wf.transitions.extend([direct, cancel]);
    }
}

// Serialize this check with the ERP reference writer on the same document row.
// The optional reference table is absent on ERP-only installations.
pub fn linked_cost<'a>(
    db: &'a mut sqlx::PgConnection,
    record: &'a DocumentRecord,
) -> Pin<Box<dyn Future<Output = Result<bool>> + Send + 'a>> {
    Box::pin(async move {
        if record.app != "erp_core" || record.doctype != "ExpenseClaim" {
            return Ok(false);
        }
        let installed: bool = sqlx::query_scalar(
            "SELECT to_regclass('ovf.expense_gis_reference') IS NOT NULL"
        ).fetch_one(&mut *db).await?;
        if !installed { return Ok(false); }
        Ok(sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM ovf.expense_gis_reference WHERE tenant_id=$1 AND expense_id=$2)"
        ).bind(record.tenant_id).bind(record.id).fetch_one(db).await?)
    })
}
