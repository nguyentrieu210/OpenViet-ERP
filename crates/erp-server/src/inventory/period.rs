use super::*;
use axum::extract::Query;
use bigdecimal::RoundingMode;
use chrono::NaiveDate;
use serde::Deserialize;

#[derive(Deserialize)]
pub(super) struct Period {
    from: NaiveDate,
    to: NaiveDate,
}

#[derive(Default)]
struct Lot {
    expiry: Option<NaiveDate>,
    mixed_expiry: bool,
    opening: BigDecimal,
    opening_value: Option<BigDecimal>,
    received: BigDecimal,
    receipts: BigDecimal,
    issued: BigDecimal,
    cost: BigDecimal,
    quantity: BigDecimal,
    value: BigDecimal,
    shortage: bool,
}

fn plain(n: &BigDecimal) -> String {
    n.normalized().to_plain_string()
}

fn field<'a>(data: &'a Value, key: &str) -> Result<&'a str, EngineError> {
    data[key].as_str().ok_or(EngineError::Denied)
}

fn decimal(data: &Value, key: &str) -> Result<BigDecimal, EngineError> {
    field(data, key)?.parse().map_err(|_| EngineError::Denied)
}

fn date(s: &str) -> Result<NaiveDate, EngineError> {
    s.parse().map_err(|_| EngineError::Denied)
}

impl Lot {
    fn apply(&mut self, d: &Value, in_period: bool) -> Result<(), EngineError> {
        if let Some(s) = d["expiry_date"].as_str().filter(|s| !s.is_empty()) {
            let expiry = date(s)?;
            self.mixed_expiry |= self.expiry.is_some_and(|old| old != expiry);
            self.expiry = Some(expiry);
        }
        let q = decimal(d, "quantity")?;
        if q <= BigDecimal::default() {
            return Err(EngineError::Denied);
        }
        match field(d, "direction")? {
            "Nhập" => {
                let price = decimal(d, "unit_price")?;
                if price < BigDecimal::default() {
                    return Err(EngineError::Denied);
                }
                let amount = &q * price;
                self.quantity += &q;
                self.value += &amount;
                if in_period {
                    self.received += q;
                    self.receipts += amount;
                }
            }
            "Xuất" => {
                // Never substitute the issue price for the acquisition cost.
                self.shortage |= q > self.quantity;
                if !self.shortage {
                    let amount = if q == self.quantity {
                        self.value.clone()
                    } else {
                        ((&self.value * &q) / &self.quantity)
                            .with_scale_round(6, RoundingMode::HalfUp)
                            .min(self.value.clone())
                    };
                    self.value -= &amount;
                    if in_period {
                        self.cost += amount;
                    }
                }
                self.quantity -= &q;
                if in_period {
                    self.issued += q;
                }
            }
            _ => return Err(EngineError::Denied),
        }
        if !in_period {
            self.opening = self.quantity.clone();
            self.opening_value = (!self.shortage).then(|| self.value.clone());
        }
        Ok(())
    }
}

/// Check the entire affected lot in the report's posting order. A later receipt
/// cannot cover an earlier issue, even if the closing quantity is positive.
pub(crate) const STOCK_RULE: ovf_engine::store::SubmittedSetRule = ovf_engine::store::SubmittedSetRule {
    app: "inventory",
    doctype: "StockMovement",
    group_by: &["warehouse", "item"],
    validate: validate_movement,
};

fn validate_movement(
    current: &ovf_engine::DocumentRecord,
    next: DocumentState,
    mut other: Vec<ovf_engine::DocumentRecord>,
) -> Result<(), EngineError> {
    let lot_no = |d: &Value| d["lot_no"].as_str().unwrap_or_default().trim().to_owned();
    let target = lot_no(&current.data);
    other.retain(|d| lot_no(&d.data) == target);
    if next == DocumentState::Submitted {
        other.push(current.clone());
    }
    sort_movements(&mut other);
    let mut lot = Lot::default();
    for doc in other {
        lot.apply(&doc.data, true)?;
        if next == DocumentState::Submitted && !target.is_empty() && lot.mixed_expiry {
            return Err(EngineError::Conflict("Cùng lô nhưng khác hạn dùng.".into()));
        }
        if lot.shortage {
            return Err(EngineError::Conflict(
                "Không đủ tồn của lô tại thời điểm xuất. Hãy kiểm tra ngày và số lượng nhập xuất.".into(),
            ));
        }
    }
    Ok(())
}

pub(super) fn sort_movements(docs: &mut [ovf_engine::DocumentRecord]) {
    docs.sort_unstable_by(|a, b| {
        let key = |d: &ovf_engine::DocumentRecord| (d.created_at, d.id);
        a.data["posting_date"]
            .as_str()
            .cmp(&b.data["posting_date"].as_str())
            .then_with(|| key(a).cmp(&key(b)))
    });
}

// Reuse the exact same running lot value as the period report.
pub(super) fn issue_cost(
    docs: &[ovf_engine::DocumentRecord],
    target: &ovf_engine::DocumentRecord,
) -> Result<BigDecimal, EngineError> {
    let lot_no = |d: &Value| d["lot_no"].as_str().unwrap_or_default().trim().to_owned();
    let mut lot = Lot::default();
    for doc in docs {
        if doc.data["warehouse"] != target.data["warehouse"]
            || doc.data["item"] != target.data["item"]
            || lot_no(&doc.data) != lot_no(&target.data)
        {
            continue;
        }
        lot.apply(&doc.data, doc.id == target.id)?;
        if doc.id == target.id && !lot.shortage && !lot.mixed_expiry {
            return Ok(lot.cost);
        }
        if lot.shortage || lot.mixed_expiry {
            break;
        }
    }
    Err(EngineError::Conflict("stock cost unavailable".into()))
}

fn summarize(data: impl Iterator<Item = Value>, period: Period) -> Result<Value, EngineError> {
    let mut lots = BTreeMap::<(String, String, String), Lot>::new();
    let mut movements = 0;
    for d in data {
        let day = date(field(&d, "posting_date")?)?;
        if day > period.to {
            continue;
        }
        let key = (
            field(&d, "warehouse")?.into(),
            field(&d, "item")?.into(),
            d["lot_no"].as_str().unwrap_or_default().trim().into(),
        );
        let lot = lots.entry(key).or_insert_with(|| Lot {
            opening_value: Some(BigDecimal::default()),
            ..Lot::default()
        });
        lot.apply(&d, day >= period.from)?;
        if day >= period.from {
            movements += 1;
        }
    }
    let mut total = BigDecimal::default();
    let mut incomplete = false;
    let mut rows = Vec::new();
    for ((warehouse, item, lot_no), l) in lots {
        if !l.shortage
            && l.opening == BigDecimal::default()
            && l.received == BigDecimal::default()
            && l.issued == BigDecimal::default()
        {
            continue;
        }
        incomplete |= l.shortage;
        total += &l.value;
        rows.push(json!({
            "warehouse":warehouse,"item":item,"lot_no":lot_no,
            "expiry_date":if l.mixed_expiry {None} else {l.expiry},"mixed_expiry":l.mixed_expiry,
            "opening":plain(&l.opening),"opening_value":l.opening_value.as_ref().map(plain),
            "received":plain(&l.received),"receipts":plain(&l.receipts),
            "issued":plain(&l.issued),"cost":(!l.shortage).then(||plain(&l.cost)),
            "quantity":plain(&l.quantity),"value":(!l.shortage).then(||plain(&l.value)),"shortage":l.shortage
        }));
    }
    Ok(
        json!({"from":period.from,"to":period.to,"movements":movements,"rows":rows,"value":(!incomplete).then(||plain(&total))}),
    )
}

pub(super) async fn report(
    State(runtime): State<Option<DocumentRuntime>>,
    headers: HeaderMap,
    Query(period): Query<Period>,
) -> Result<Json<Value>, ApiError> {
    if period.from > period.to {
        return Err(EngineError::BadRequest("invalid stock period".into()).into());
    }
    let mut docs = approved(runtime, &headers).await?;
    sort_movements(&mut docs);
    Ok(Json(summarize(docs.into_iter().map(|d| d.data), period)?))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn summary(docs: Vec<Value>) -> Value {
        summarize(
            docs.into_iter(),
            Period {
                from: date("2026-12-01").unwrap(),
                to: date("2026-12-31").unwrap(),
            },
        )
        .unwrap()
    }
    fn movement(day: &str, direction: &str, q: &str, price: &str, lot: &str) -> Value {
        json!({"warehouse":"W","item":"I","lot_no":lot,"posting_date":day,"direction":direction,"quantity":q,"unit_price":price})
    }
    #[test]
    fn opening_weighted_issues_and_cutoff() {
        let report = summary(vec![
            movement("2026-11-15", "Nhập", "2", "10", "A"),
            movement("2026-12-01", "Nhập", "1", "20", "A"),
            movement("2026-12-31", "Xuất", "1", "99", "A"),
            movement("2027-01-01", "Xuất", "2", "99", "A"),
        ]);
        let r = &report["rows"][0];
        assert_eq!(report["movements"], 2);
        assert_eq!(r["opening_value"], "20");
        assert_eq!(r["cost"], "13.333333");
        assert_eq!(report["value"], "26.666667");
    }
    #[test]
    fn never_offset_shortages_against_other_lots() {
        let mut first = movement("2026-12-01", "Nhập", "3", "10", "A");
        first["expiry_date"] = json!("2027-01-01");
        let mut other = first.clone();
        other["expiry_date"] = json!("2027-02-01");
        let r = summary(vec![
            first,
            other,
            movement("2026-12-01", "Xuất", "1", "5", "B"),
            movement("2026-12-02", "Nhập", "2", "4", "B"),
        ]);
        assert_eq!(r["rows"][0]["mixed_expiry"], true);
        assert_eq!(r["rows"][1]["quantity"], "1");
        assert!(r["rows"][1]["cost"].is_null() && r["value"].is_null());
    }
}
