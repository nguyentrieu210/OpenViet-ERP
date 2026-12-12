//! Personal handwritten templates are opt-in and separate from signed records.
use super::*;
use axum::http::Method;
use ring::aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Input {
    ink: String,
}

pub(super) async fn profile(
    State((runtime, _)): State<Routes>,
    headers: HeaderMap,
    method: Method,
    body: axum::body::Bytes,
) -> Result<Response> {
    let rt = runtime.ok_or_else(not_configured)?;
    let actor = authenticate_extension(&rt.docs, &headers).await?;
    let tenant = actor.tenant_id();
    let user = actor.user_id().to_string();
    let derived = hmac::sign(
        &rt.master,
        format!("openviet/office/personal/v1/{tenant}/{user}").as_bytes(),
    );
    let key =
        LessSafeKey::new(UnboundKey::new(&AES_256_GCM, derived.as_ref()).map_err(|_| fault())?);
    let new = if method == Method::PUT {
        let input: Input = serde_json::from_slice(&body).map_err(|_| {
            ApiError(
                StatusCode::UNPROCESSABLE_ENTITY,
                json!({"error":"invalid_ink_request"}),
            )
        })?;
        let mut bytes = decode_ink(&input.ink)?;
        let mut nonce = [0u8; 12];
        SystemRandom::new().fill(&mut nonce).map_err(|_| fault())?;
        key.seal_in_place_append_tag(
            Nonce::assume_unique_for_key(nonce),
            Aad::empty(),
            &mut bytes,
        )
        .map_err(|_| fault())?;
        Some([nonce.as_slice(), bytes.as_slice()].concat())
    } else {
        None
    };
    let sealed = match &rt.store {
        Store::Memory(_) => {
            let mut map = rt.personal.lock().await;
            let id = (tenant, user);
            if let Some(value) = new {
                map.insert(id.clone(), value);
            } else if method == Method::DELETE {
                map.remove(&id);
            }
            map.get(&id).cloned()
        }
        Store::Postgres(pool) => {
            let mut tx = pool.begin().await.map_err(|_| fault())?;
            sqlx::query("SELECT set_config('app.tenant_id', $1, true), set_config('app.office_user', $2, true)")
                .bind(tenant.to_string()).bind(&user).execute(&mut *tx).await.map_err(|_| fault())?;
            if let Some(value) = new {
                sqlx::query("INSERT INTO ovf.office_personal_ink (tenant_id,user_id,sealed) VALUES($1,$2,$3)
                        ON CONFLICT (tenant_id,user_id) DO UPDATE SET sealed=excluded.sealed")
                    .bind(tenant).bind(&user).bind(value).execute(&mut *tx).await.map_err(|_| fault())?;
            } else if method == Method::DELETE {
                sqlx::query(
                    "DELETE FROM ovf.office_personal_ink WHERE tenant_id=$1 AND user_id=$2",
                )
                .bind(tenant)
                .bind(&user)
                .execute(&mut *tx)
                .await
                .map_err(|_| fault())?;
            }
            let value = sqlx::query_scalar::<_, Vec<u8>>(
                "SELECT sealed FROM ovf.office_personal_ink WHERE tenant_id=$1 AND user_id=$2",
            )
            .bind(tenant)
            .bind(&user)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|_| fault())?;
            tx.commit().await.map_err(|_| fault())?;
            value
        }
    };
    let ink = if let Some(mut bytes) = sealed {
        if bytes.len() != 97228 {
            return Err(fault());
        }
        let (prefix, encrypted) = bytes.split_at_mut(12);
        let nonce = Nonce::try_assume_unique_for_key(prefix).map_err(|_| fault())?;
        Some(
            STANDARD.encode(
                key.open_in_place(nonce, Aad::empty(), encrypted)
                    .map_err(|_| fault())?,
            ),
        )
    } else {
        None
    };
    Ok((
        [(header::CACHE_CONTROL, "private, no-store")],
        Json(json!({"ink":ink})),
    )
        .into_response())
}
