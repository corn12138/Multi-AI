use super::{Core, CoreHost};
use serde_json::{json, Value};
use std::{sync::Arc, time::Duration};
use tauri::{ipc::Channel, AppHandle, Manager, State};
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio::sync::Mutex;

/// The checked release and, once downloaded and signature-verified, its bytes. Download and
/// install are separate steps so the user confirms the restart while no task is running.
#[derive(Default)]
pub struct Pending(Mutex<Option<(Update, Option<Vec<u8>>)>>);

#[tauri::command]
pub async fn check_update(app: AppHandle, pending: State<'_, Pending>) -> Result<Value, String> {
    let mut pending = pending.0.try_lock().map_err(|_| "busy")?;
    // Windows calls this hook before asking the OS to launch the installer. Keep the
    // window and tray available in case launching fails and the user needs to retry.
    let updater = app
        .updater_builder()
        .on_before_exit(|| {})
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|_| "config")?;
    let candidate = updater
        .check()
        .await
        .map_err(|_| "network")?;
    let info = json!({
        "current": app.package_info().version.to_string(),
        "version": candidate.as_ref().map(|u| &u.version),
        "notes": candidate.as_ref().and_then(|u| u.body.as_ref()),
    });
    let kept = pending
        .take()
        .filter(|(u, _)| candidate.as_ref().is_some_and(|c| c.version == u.version))
        .and_then(|(_, b)| b);
    let ready = kept.is_some();
    *pending = candidate.map(|u| (u, kept));
    let mut info = info;
    info["ready"] = json!(ready);
    Ok(info)
}

#[tauri::command]
pub async fn download_update(
    pending: State<'_, Pending>,
    version: String,
    progress: Channel<Value>,
) -> Result<(), String> {
    let mut slot = pending.0.try_lock().map_err(|_| "busy")?;
    let (update, bytes) = slot
        .as_mut()
        .filter(|(u, _)| u.version == version)
        .ok_or("changed")?;
    if bytes.is_some() {
        return Ok(());
    }
    let mut update = update.clone();
    update.timeout = Some(Duration::from_secs(300));
    let mut received = 0;
    let mut previous = None;
    let data = update
        .download(
            |n, size| {
                received += n as u64;
                let total = size.filter(|s| *s > 0);
                let percent = total.map(|s| (100 * received / s).min(100));
                if percent != previous || total.is_none() {
                    let _ = progress.send(json!({"phase": "download", "percent": percent, "received": received, "total": total}));
                    previous = percent;
                }
            },
            || {},
        )
        .await
        // The updater verifies the minisign signature inside download; name that case so the
        // interface can say nothing was installed.
        .map_err(|e| if e.to_string().to_lowercase().contains("signature") { "signature" } else { "network" })?;
    *bytes = Some(data);
    Ok(())
}

#[tauri::command]
pub async fn install_update(
    app: AppHandle,
    pending: State<'_, Pending>,
    version: String,
) -> Result<(), String> {
    if cfg!(debug_assertions) {
        return Err("debug".into());
    }
    let mut slot = pending.0.try_lock().map_err(|_| "busy")?;
    let (update, bytes) = slot
        .as_ref()
        .filter(|(u, b)| u.version == version && b.is_some())
        .ok_or("changed")?
        .clone();
    let bytes = bytes.unwrap();
    let core = app.state::<CoreHost>().current();
    core.request(json!({"type":"update.prepare"})).await?;
    let installer = app.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        // The Windows installer replaces the running sidecar. EOF lets it flush SQLite
        // and release the executable before installation; restore it on any install error.
        core.stop();
        if update.install(bytes).is_err() {
            let restored = Core::start(&installer).map_err(|_| "install")?;
            *installer.state::<CoreHost>().0.lock().unwrap() = Arc::new(restored);
            return Err("install".into());
        }
        Ok(())
    })
    .await
    .map_err(|_| "install")??;
    *slot = None;
    app.request_restart();
    Ok(())
}
