//! Company module allowlist and private, ordered shortcuts. Version zero means
//! that the company follows the set of installed modules.
use crate::{access::is_admin, company, AccountingError as Error, AccountingService, Result};
use ovf_engine::Principal;
use serde::Serialize;
use std::collections::BTreeSet;

#[derive(Default, Clone, Debug, Serialize)]
pub struct Modules {
    pub company: String,
    pub version: i64,
    pub enabled: Vec<String>,
    pub pin_version: i64,
    pub pins: Vec<String>,
}

pub enum Update {
    Enabled(i64, Vec<String>),
    Pins(i64, Vec<String>),
}

impl Modules {
    // Both storage engines call this with an exclusive lock on the company.
    pub(crate) fn apply(&mut self, change: Update) -> Result<()> {
        match change {
            Update::Enabled(version, ids) => {
                if version != self.version {
                    return Err(company::stale());
                }
                self.version += 1;
                self.enabled = ids;
            }
            Update::Pins(version, ids) => {
                if version != self.pin_version {
                    return Err(company::stale());
                }
                if self.version != 0 && ids.iter().any(|id| !self.enabled.contains(id)) {
                    return Err(Error::Validation("Không thể ghim phân hệ đã tắt.".into()));
                }
                self.pin_version += 1;
                self.pins = ids;
            }
        }
        Ok(())
    }
}

impl AccountingService {
    pub async fn enabled_modules(
        &self,
        actor: &Principal,
        company: Option<&str>,
    ) -> Result<Option<Vec<String>>> {
        let ctx = self.document_context(actor, company.map(str::trim)).await?;
        let row = self
            .store
            .modules(actor.tenant_id(), &ctx.company, actor.user_id(), None)
            .await?;
        Ok((row.version > 0).then_some(row.enabled))
    }

    pub async fn module_settings(
        &self,
        actor: &Principal,
        company: &str,
        installed: &[String],
        update: Option<Update>,
    ) -> Result<Modules> {
        if matches!(&update, Some(Update::Enabled(..))) && !is_admin(actor) {
            return Err(Error::Denied);
        }
        let code = crate::service::validate_code(company, "company")?;
        let company = code.as_str();
        self.document_scope(actor, Some(company)).await?;
        if let Some(Update::Enabled(_, ids) | Update::Pins(_, ids)) = &update {
            let mut seen = BTreeSet::new();
            if ids
                .iter()
                .any(|id| !installed.contains(id) || !seen.insert(id))
            {
                return Err(Error::Validation(
                    "Phân hệ chưa cài đặt hoặc bị trùng.".into(),
                ));
            }
        }
        let mut result = self
            .store
            .modules(actor.tenant_id(), company, actor.user_id(), update)
            .await?;
        if result.version == 0 {
            result.enabled = installed.to_vec();
        } else {
            result.enabled.retain(|id| installed.contains(id));
        }
        result.pins.retain(|id| result.enabled.contains(id));
        Ok(result)
    }
}
