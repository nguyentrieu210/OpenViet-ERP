//! Internal organization seal. Only the API renders the PDF and selects the
//! authenticated actor. Clients never supply PDF bytes or a signing identity.
use crate::authenticate_extension;
use axum::{
    body::{to_bytes, Body},
    extract::{DefaultBodyLimit, Path, State},
    http::{header, HeaderMap, Request, StatusCode},
    response::{IntoResponse, Response},
    routing::get,
    Json, Router,
};
use ovf_core::DocumentState;
use ovf_engine::{DocumentRecord, EngineError};
use ovf_server::{ApiError, DocumentRuntime};
use ring::{
    hmac,
    rand::{SecureRandom, SystemRandom},
    signature::{Ed25519KeyPair, KeyPair, UnparsedPublicKey, ED25519},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use sqlx::PgPool;
use std::{collections::HashMap, env, sync::Arc};
use tokio::sync::Mutex;
use tower::ServiceExt;
use uuid::Uuid;

type Id = (Uuid, Uuid, i64);
type Routes = (Option<Arc<Runtime>>, Router);
type Result<T> = std::result::Result<T, ApiError>;
// The native renderer has one slot. Wait for an in-flight signature before
// reading the receipt so that a double click returns the first committed copy.
static SIGNING: Mutex<()> = Mutex::const_new(());

#[derive(Clone)]
struct Signed {
    proof: Proof,
    pdf: Vec<u8>,
}

#[derive(Clone, Deserialize, Serialize)]
struct Proof {
    signed_at: String,
    pdf_sha256: String,
    public_key: String,
    signature: String,
}

enum Store {
    Memory(Mutex<HashMap<Id, Signed>>),
    Postgres(PgPool),
}

pub(super) struct Runtime {
    docs: DocumentRuntime,
    master: hmac::Key,
    store: Store,
}

fn fault() -> ApiError {
    ApiError(
        StatusCode::INTERNAL_SERVER_ERROR,
        json!({"error":"office_signature_unavailable"}),
    )
}

fn stale() -> ApiError {
    EngineError::Conflict("Reload the approved outgoing document".into()).into()
}

fn hash(input: &[u8]) -> String {
    hex::encode(Sha256::digest(input))
}

impl Runtime {
    pub(super) fn memory(docs: DocumentRuntime) -> std::result::Result<Arc<Self>, &'static str> {
        let mut seed = [0; 32];
        SystemRandom::new()
            .fill(&mut seed)
            .map_err(|_| "Cannot initialize test key")?;
        Ok(Arc::new(Self {
            docs,
            master: hmac::Key::new(hmac::HMAC_SHA256, &seed),
            store: Store::Memory(Mutex::default()),
        }))
    }

    pub(super) async fn postgres(
        docs: DocumentRuntime,
        pool: PgPool,
        migrate: bool,
    ) -> std::result::Result<Option<Arc<Self>>, Box<dyn std::error::Error>> {
        let Some(file) = env::var_os("ERP_OFFICE_SIGNING_KEY_FILE").filter(|v| !v.is_empty())
        else {
            return Ok(None);
        };
        let seed = std::fs::read(file)?;
        if seed.len() != 32 || seed.iter().all(|b| *b == seed[0]) {
            return Err("Office signing requires a 32-byte random binary key".into());
        }
        if migrate {
            let mut migrator = sqlx::migrate!("./office-migrations");
            migrator.set_ignore_missing(true);
            migrator.run(&pool).await?;
        }
        Ok(Some(Arc::new(Self {
            docs,
            master: hmac::Key::new(hmac::HMAC_SHA256, &seed),
            store: Store::Postgres(pool),
        })))
    }

    fn key(&self, tenant: Uuid) -> Result<Ed25519KeyPair> {
        let seed = hmac::sign(
            &self.master,
            format!("openviet/office/ed25519/v1/{tenant}").as_bytes(),
        );
        Ed25519KeyPair::from_seed_unchecked(seed.as_ref()).map_err(|_| fault())
    }

    // The version key is the idempotency key. Concurrent retries receive the
    // first committed PDF, including its original timestamp and document ID.
    async fn receipt(&self, id: Id, candidate: Option<Signed>) -> Result<Option<Signed>> {
        let (tenant, document, version) = id;
        let pool = match &self.store {
            Store::Memory(rows) => {
                let mut rows = rows.lock().await;
                if let Some(row) = candidate {
                    rows.entry(id).or_insert(row);
                }
                return Ok(rows.get(&id).cloned());
            }
            Store::Postgres(pool) => pool,
        };
        let mut tx = pool.begin().await.map_err(|_| fault())?;
        sqlx::query("SELECT set_config('app.tenant_id', $1, true)")
            .bind(tenant.to_string())
            .execute(&mut *tx)
            .await
            .map_err(|_| fault())?;
        // Serialize the append with cancellation and recheck after rendering.
        let current = sqlx::query_scalar::<_, i64>(
            "SELECT version FROM ovf.document WHERE tenant_id=$1 AND id=$2
             AND app='digital_office' AND doctype='OutgoingDocument'
             AND status='submitted' AND workflow_state='approved' FOR SHARE",
        )
        .bind(tenant)
        .bind(document)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|_| fault())?;
        if current != Some(version) {
            return Err(stale());
        }
        if let Some(row) = candidate {
            sqlx::query(
                "INSERT INTO ovf.office_signature (tenant_id,document_id,version,proof,pdf)
                         VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING",
            )
            .bind(tenant)
            .bind(document)
            .bind(version)
            .bind(json!(row.proof))
            .bind(row.pdf)
            .execute(&mut *tx)
            .await
            .map_err(|_| fault())?;
        }
        let row = sqlx::query_as::<_, (Value,Vec<u8>)>(
            "SELECT proof,pdf FROM ovf.office_signature WHERE tenant_id=$1 AND document_id=$2 AND version=$3")
            .bind(tenant).bind(document).bind(version).fetch_optional(&mut *tx).await.map_err(|_| fault())?;
        tx.commit().await.map_err(|_| fault())?;
        row.map(|(value, pdf)| {
            Ok(Signed {
                proof: serde_json::from_value(value).map_err(|_| fault())?,
                pdf,
            })
        })
        .transpose()
    }
}

pub(super) fn router(runtime: Option<Arc<Runtime>>, print: Router) -> Router {
    Router::new()
        .route(
            "/api/erp/digital-office/outgoing/{id}/versions/{version}/signing-source",
            get(status).post(sign).layer(DefaultBodyLimit::max(1024)),
        )
        .route(
            "/api/erp/digital-office/outgoing/{id}/versions/{version}/signed.pdf",
            get(download),
        )
        .with_state((runtime, print))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Confirmation {
    snapshot: String,
}

type Version = (Uuid, i64);
async fn status(
    State(state): State<Routes>,
    headers: HeaderMap,
    Path(path): Path<Version>,
) -> Result<Response> {
    handle(state, headers, path, None, false).await
}
async fn sign(
    State(state): State<Routes>,
    headers: HeaderMap,
    Path(path): Path<Version>,
    Json(confirm): Json<Confirmation>,
) -> Result<Response> {
    handle(state, headers, path, Some(confirm), false).await
}
async fn download(
    State(state): State<Routes>,
    headers: HeaderMap,
    Path(path): Path<Version>,
) -> Result<Response> {
    handle(state, headers, path, None, true).await
}

fn message(doc: &DocumentRecord, snapshot: &str, proof: &Proof) -> String {
    json!([
        "OpenViet.Office.v1",
        doc.tenant_id,
        doc.id,
        doc.version,
        doc.updated_by,
        proof.signed_at,
        snapshot,
        proof.pdf_sha256
    ])
    .to_string()
}

async fn render(
    print: Router,
    headers: &HeaderMap,
    doc: &DocumentRecord,
    at: &str,
) -> Result<Vec<u8>> {
    let body = json!({
        "expected_version":doc.version,
        "title":"Văn bản đi",
        "page_size":"A4",
        "footer":format!("Ký nội bộ bởi {} · {} UTC\nOpenViet ERP · {} · v{}",
            doc.updated_by, at.trim_end_matches('Z').replace('T', " "), doc.id, doc.version)
    });
    let request = Request::post(format!(
        "/api/docs/digital_office/OutgoingDocument/{}/print.pdf",
        doc.id
    ))
    .header(header::AUTHORIZATION, &headers[header::AUTHORIZATION])
    .header(header::CONTENT_TYPE, "application/json")
    .body(Body::from(body.to_string()))
    .map_err(|_| fault())?;
    let result = print.oneshot(request).await.map_err(|_| fault())?;
    if !result.status().is_success() {
        return Err(ApiError(
            result.status(),
            json!({"error":"signature_print_failed"}),
        ));
    }
    let bytes = to_bytes(result.into_body(), 8 * 1024 * 1024)
        .await
        .map_err(|_| fault())?;
    if !bytes.starts_with(b"%PDF-") {
        return Err(fault());
    }
    Ok(bytes.to_vec())
}

async fn handle(
    (runtime, print): Routes,
    headers: HeaderMap,
    (id, version): Version,
    confirm: Option<Confirmation>,
    download: bool,
) -> Result<Response> {
    let rt = runtime.ok_or_else(|| {
        ApiError(
            StatusCode::SERVICE_UNAVAILABLE,
            json!({"error":"office_signing_not_configured"}),
        )
    })?;
    let actor = authenticate_extension(&rt.docs, &headers).await?;
    let _render_guard = if confirm.is_some() {
        Some(
            tokio::time::timeout(std::time::Duration::from_secs(20), SIGNING.lock())
                .await
                .map_err(|_| {
                    ApiError(
                        StatusCode::TOO_MANY_REQUESTS,
                        json!({"error":"signing_busy"}),
                    )
                })?,
        )
    } else {
        None
    };
    let doc = rt
        .docs
        .service
        .read_print_source(&actor, "digital_office", "OutgoingDocument", id)
        .await?;
    if doc.version != version
        || doc.status != DocumentState::Submitted
        || doc.workflow_state.as_deref() != Some("approved")
    {
        return Err(stale());
    }
    let can_sign = actor
        .capability_role_names()
        .iter()
        .any(|r| matches!(*r, "admin" | "approver"))
        && doc.updated_by == actor.user_id()
        && doc.created_by != actor.user_id();
    if confirm.is_some() && !can_sign {
        return Err(EngineError::Denied.into());
    }
    if [
        "document_no",
        "subject",
        "recipient",
        "issue_date",
        "content",
    ]
    .iter()
    .any(|field| {
        doc.data[*field]
            .as_str()
            .is_none_or(|s| s.trim().is_empty())
    }) {
        return Err(EngineError::Denied.into());
    }
    let snapshot = hash(
        json!([doc.tenant_id, doc.id, doc.version, doc.updated_by, doc.data])
            .to_string()
            .as_bytes(),
    );
    let key = rt.key(doc.tenant_id)?;
    let identity = (doc.tenant_id, id, version);
    let mut stored = rt.receipt(identity, None).await?;
    if let Some(confirm) = confirm {
        if snapshot != confirm.snapshot {
            return Err(stale());
        }
        if stored.is_none() {
            let signed_at = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
            let pdf = render(print, &headers, &doc, &signed_at).await?;
            let latest = rt
                .docs
                .service
                .read_print_source(&actor, "digital_office", "OutgoingDocument", id)
                .await?;
            if latest.version != version || latest.data != doc.data {
                return Err(stale());
            }
            let mut proof = Proof {
                signed_at,
                pdf_sha256: hash(&pdf),
                public_key: hex::encode(key.public_key().as_ref()),
                signature: String::new(),
            };
            proof.signature = hex::encode(
                key.sign(message(&doc, &snapshot, &proof).as_bytes())
                    .as_ref(),
            );
            stored = rt.receipt(identity, Some(Signed { proof, pdf })).await?;
        }
    }
    let mut response = json!({"snapshot":snapshot,"can_sign":can_sign,"version":version});
    if let Some(Signed { proof, pdf }) = stored {
        let payload = message(&doc, &snapshot, &proof);
        let signature = hex::decode(&proof.signature).map_err(|_| fault())?;
        if proof.pdf_sha256 != hash(&pdf)
            || proof.public_key != hex::encode(key.public_key().as_ref())
            || UnparsedPublicKey::new(&ED25519, key.public_key().as_ref())
                .verify(payload.as_bytes(), &signature)
                .is_err()
        {
            return Err(ApiError(
                StatusCode::CONFLICT,
                json!({"error":"signature_mismatch"}),
            ));
        }
        if download {
            return Ok((
                [
                    (header::CACHE_CONTROL, "private, no-store"),
                    (header::CONTENT_TYPE, "application/pdf"),
                    (
                        header::CONTENT_DISPOSITION,
                        "attachment; filename=\"OpenViet-internal.pdf\"",
                    ),
                ],
                pdf,
            )
                .into_response());
        }
        response["proof"] = json!(proof);
        response["payload"] = json!(payload);
    } else if download {
        return Err(EngineError::NotFound.into());
    }
    Ok((
        [(header::CACHE_CONTROL, "private, no-store")],
        Json(response),
    )
        .into_response())
}
