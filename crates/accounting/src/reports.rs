//! SPEC 009 RFC 4180 CSV formatting with spreadsheet formula-injection neutralization.
use crate::model::{AccountLedgerReport, TrialBalanceReport};

fn escape_text_cell(raw: &str) -> String {
    let neutralized = if raw
        .chars()
        .next()
        .is_some_and(|c| matches!(c, '=' | '+' | '-' | '@' | '\t' | '\r'))
    {
        format!("'{raw}")
    } else {
        raw.to_string()
    };
    if neutralized.contains([',', '"', '\n', '\r']) {
        format!("\"{}\"", neutralized.replace('"', "\"\""))
    } else {
        neutralized
    }
}

pub fn trial_balance_to_csv(report: &TrialBalanceReport) -> String {
    let mut out = String::from(
        "account_code,account_name,account_type,currency,total_debit,total_credit,net_balance\r\n",
    );
    for row in &report.rows {
        out.push_str(&format!(
            "{},{},{},{},{},{},{}\r\n",
            escape_text_cell(&row.account_code),
            escape_text_cell(&row.account_name),
            row.account_type.as_str(),
            escape_text_cell(&row.currency),
            row.total_debit,
            row.total_credit,
            row.net_balance,
        ));
    }
    if report.currency_totals.is_empty() {
        out.push_str("TOTAL,,,,0,0,0\r\n");
    }
    for total in &report.currency_totals {
        out.push_str(&format!(
            "TOTAL,,,{},{},{},{}\r\n",
            escape_text_cell(&total.currency),
            total.total_debit,
            total.total_credit,
            total.net_balance,
        ));
    }
    out
}

pub fn account_ledger_to_csv(report: &AccountLedgerReport) -> String {
    let mut out =
        String::from("posting_date,entry_no,line_no,description,debit,credit,running_balance\r\n");
    out.push_str(&format!(",OPENING,,,0,0,{}\r\n", report.opening_balance));
    for row in &report.rows {
        out.push_str(&format!(
            "{},{},{},{},{},{},{}\r\n",
            row.posting_date,
            escape_text_cell(&row.entry_no),
            row.line_no,
            escape_text_cell(row.description.as_deref().unwrap_or("")),
            row.debit,
            row.credit,
            row.running_balance,
        ));
    }
    out.push_str(&format!(
        ",CLOSING,,,{},{},{}\r\n",
        report.total_debit, report.total_credit, report.closing_balance,
    ));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn neutralize_csv_formula_injection_and_quote_commas() {
        assert_eq!(escape_text_cell("=CMD|'/C calc'!A0"), "'=CMD|'/C calc'!A0");
        assert_eq!(escape_text_cell("+1+1"), "'+1+1");
        assert_eq!(escape_text_cell("Cash, \"Main\""), "\"Cash, \"\"Main\"\"\"");
    }
}
