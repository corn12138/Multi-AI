use super::{Core, CoreHost};
use serde_json::{json, Value};
use std::{sync::Arc, time::Duration};
use tauri::{ipc::Channel, AppHandle, Manager, State};
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio::sync::Mutex;

#[derive(Default)]
pub struct Pending(Mutex<Option<Update>>);

#[tauri::command]
pub async fn check_update(app: AppHandle, pending: State<'_, Pending>) -> Result<Value, String> {
    let mut pending = pending.0.try_lock().map_err(|_| "正在处理更新")?;
    // Windows calls this hook before asking the OS to launch the installer. Keep the
    // window and tray available in case launching fails and the user needs to retry.
    let updater = app
        .updater_builder()
        .on_before_exit(|| {})
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|_| "无法加载更新配置")?;
    let candidate = updater
        .check()
        .await
        .map_err(|_| "无法获取更新，请检查网络后重试")?;
    let info = json!({
        "current": app.package_info().version.to_string(),
        "version": candidate.as_ref().map(|u| &u.version),
        "notes": candidate.as_ref().and_then(|u| u.body.as_ref()),
    });
    *pending = candidate;
    Ok(info)
}

#[tauri::command]
pub async fn install_update(
    app: AppHandle,
    pending: State<'_, Pending>,
    version: String,
    progress: Channel<Value>,
) -> Result<(), String> {
    if cfg!(debug_assertions) {
        return Err("请在已安装的发行版中更新".into());
    }
    let mut slot = pending.0.try_lock().map_err(|_| "正在处理更新")?;
    let mut update = slot
        .as_ref()
        .filter(|u| u.version == version)
        .ok_or("版本信息已变更，请重新检查")?
        .clone();
    update.timeout = Some(Duration::from_secs(300));
    let mut received = 0;
    let mut previous = None;
    let bytes = update
        .download(
            |n, size| {
                received += n as u64;
                let percent = size
                    .filter(|s| *s > 0)
                    .map(|s| (100 * received / s).min(100));
                if percent != previous {
                    let _ = progress.send(json!({"phase": "download", "percent": percent}));
                    previous = percent;
                }
            },
            || {},
        )
        .await
        .map_err(|_| "更新包下载或签名校验失败，请重新检查更新")?;

    let core = app.state::<CoreHost>().current();
    core.request(json!({"type":"update.prepare"})).await?;
    let _ = progress.send(json!({"phase":"install"}));
    let installer = app.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        // The Windows installer replaces the running sidecar. EOF lets it flush SQLite
        // and release the executable before installation; restore it on any install error.
        core.stop();
        if update.install(bytes).is_err() {
            let restored = Core::start(&installer).map_err(|_| "安装失败，请重新打开工作台")?;
            *installer.state::<CoreHost>().0.lock().unwrap() = Arc::new(restored);
            return Err("安装失败，请确认应用目录可写后重试".into());
        }
        Ok(())
    })
    .await
    .map_err(|_| "安装中断，请重新打开工作台")??;
    *slot = None;
    app.request_restart();
    Ok(())
}
