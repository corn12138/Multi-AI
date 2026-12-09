#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod updates;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Write},
    path::PathBuf,
    process::{Child, ChildStdin, Command, Stdio},
    sync::{
        atomic::{AtomicU64, AtomicU8, Ordering},
        Arc, Mutex,
    },
};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, State,
};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_notification::NotificationExt;
use tokio::sync::oneshot;

type Reply = Result<Value, String>;
type Waiters = Arc<Mutex<HashMap<u64, oneshot::Sender<Reply>>>>;
struct CoreHost(Mutex<Arc<Core>>);
impl CoreHost {
    fn current(&self) -> Arc<Core> {
        self.0.lock().unwrap().clone()
    }
}
struct Core {
    input: Mutex<Option<ChildStdin>>,
    child: Mutex<Child>,
    waiters: Waiters,
    seq: AtomicU64,
}
fn core_path() -> Result<PathBuf, std::io::Error> {
    let exe = std::env::current_exe()?;
    let name = format!("multi-ai-core{}", std::env::consts::EXE_SUFFIX);
    let next = exe.with_file_name(name);
    if next.is_file() {
        return Ok(next);
    }
    #[cfg(debug_assertions)]
    {
        return Ok(PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("binaries")
            .join(format!(
                "multi-ai-core-{}{}",
                env!("MULTI_AI_TARGET"),
                std::env::consts::EXE_SUFFIX
            )));
    }
    #[cfg(not(debug_assertions))]
    {
        Ok(next)
    }
}
impl Core {
    fn start(app: &AppHandle) -> std::io::Result<Self> {
        let mut cmd = Command::new(core_path()?);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        let mut child = cmd
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()?;
        let input = child.stdin.take();
        let output = child.stdout.take().unwrap();
        let waiters: Waiters = Default::default();
        let pending = Arc::clone(&waiters);
        let handle = app.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(output).lines().map_while(Result::ok) {
                let Ok(msg) = serde_json::from_str::<Value>(&line) else {
                    continue;
                };
                if let Some(id) = msg["id"].as_u64() {
                    if let Some(reply) = pending.lock().unwrap().remove(&id) {
                        let value = match msg["error"].as_str() {
                            Some(err) => Err(err.to_owned()),
                            None => Ok(msg["result"].clone()),
                        };
                        let _ = reply.send(value);
                    }
                } else if msg["event"] == "changed" {
                    let _ = handle.emit("workbench-changed", ());
                } else if msg["event"] == "notification" {
                    notify(&handle, &msg);
                }
            }
            pending.lock().unwrap().clear();
            let _ = handle.emit("workbench-changed", ());
        });
        Ok(Self {
            input: Mutex::new(input),
            child: Mutex::new(child),
            waiters,
            seq: AtomicU64::new(1),
        })
    }
    async fn request(&self, action: Value) -> Reply {
        let id = self.seq.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        {
            let mut guard = self.input.lock().unwrap();
            let input = guard.as_mut().ok_or("本地调度器已经关闭")?;
            self.waiters.lock().unwrap().insert(id, tx);
            if writeln!(input, "{}", json!({"id":id,"action":action})).is_err() {
                self.waiters.lock().unwrap().remove(&id);
                return Err("本地调度器连接已关闭".into());
            }
        }
        rx.await
            .map_err(|_| "本地调度器意外退出，请重新打开工作台".to_owned())?
    }
    fn stop(&self) {
        self.input.lock().unwrap().take();
        let _ = self.child.lock().unwrap().wait();
    }
}
#[tauri::command]
async fn workbench(
    window: tauri::WebviewWindow,
    app: AppHandle,
    core: State<'_, CoreHost>,
    mut action: Value,
) -> Reply {
    if window.label() != "main" {
        return Err("未知窗口".into());
    }
    let kind = action["type"].as_str().ok_or("无效操作")?;
    if kind == "update.prepare" {
        return Err("请通过软件更新入口安装".into());
    }
    if kind == "attachment.pick" {
        let picked = tauri::async_runtime::spawn_blocking(move || {
            app.dialog()
                .file()
                .set_parent(&window)
                .set_title("选择图片或文件")
                .blocking_pick_files()
        })
        .await
        .map_err(|e| e.to_string())?;
        let Some(files) = picked else {
            return Ok(json!([]));
        };
        let mut paths = Vec::with_capacity(files.len());
        for f in files {
            paths.push(f.into_path().map_err(|e| e.to_string())?);
        }
        action["paths"] = json!(paths);
        return core.current().request(action).await;
    }
    if matches!(
        kind,
        "project.open" | "account.profile" | "account.executable" | "plugin.import"
    ) {
        let file = kind == "account.executable";
        let title = if file {
            "选择官方执行器"
        } else if kind == "plugin.import" {
            "选择插件或技能目录"
        } else {
            "选择目录"
        };
        let picked = tauri::async_runtime::spawn_blocking(move || {
            let dialog = app.dialog().file().set_parent(&window).set_title(title);
            if file {
                dialog.blocking_pick_file()
            } else {
                dialog.blocking_pick_folder()
            }
        })
        .await
        .map_err(|e| e.to_string())?;
        let Some(path) = picked else {
            return Ok(Value::Null);
        };
        action["path"] = json!(path.into_path().map_err(|e| e.to_string())?);
    }
    core.current().request(action).await
}
fn show(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        // React puts focus back on the last focused control (the composer by default).
        let _ = w.emit("window:restored", ());
    }
}
/// Closing the window only hides it; tasks keep running until the app quits from a menu.
#[tauri::command]
fn window_hide(window: tauri::WebviewWindow) {
    let _ = window.hide();
}
#[tauri::command]
fn app_quit(app: AppHandle) {
    app.exit(0);
}
/// Interface words in the language the webview chose; the core and the shell don't know it.
#[derive(Default)]
struct Labels(Mutex<Value>);

fn notify(app: &AppHandle, msg: &Value) {
    let labels = app.state::<Labels>().0.lock().unwrap().clone();
    let text = |k: &str, d: &str| labels[k].as_str().unwrap_or(d).to_owned();
    let s = |k: &str| msg[k].as_str().unwrap_or_default();
    let state = if s("state") == "review" { text("review", "Ready for review") } else { text("attention", "Needs your check") };
    let mut body = s("title").to_owned();
    if !s("project").is_empty() {
        body = format!("{body} · {}", s("project"));
    }
    if !s("reason").is_empty() {
        body = format!("{body}. {}", s("reason"));
    }
    let _ = app
        .notification()
        .builder()
        .title(format!("Multi-AI · {state}"))
        .body(body)
        .extra("taskId", s("taskId"))
        .extra("projectId", s("projectId"))
        .show();
}

/// The tray icon, with a dot in its top-right corner while a task runs. On macOS it stays a
/// template image, so the dot is drawn in the glyph's colour and the menu bar tints both.
fn tray_icon(app: &AppHandle, running: bool) -> Option<tauri::image::Image<'static>> {
    #[cfg(target_os = "macos")]
    let base = tauri::image::Image::from_bytes(include_bytes!("../icons/tray.png")).ok()?;
    #[cfg(not(target_os = "macos"))]
    let base = app.default_window_icon()?.clone();
    let _ = app;
    let (w, h) = (base.width(), base.height());
    let mut px = base.rgba().to_vec();
    if running {
        let r = w as f32 * 0.17;
        let (cx, cy) = (w as f32 - r - 0.5, r + 0.5);
        // A transparent ring keeps the dot apart from the glyph it overlaps.
        let ring = r + w as f32 * 0.07;
        #[cfg(target_os = "macos")]
        let dot = [0u8, 0, 0, 255];
        #[cfg(not(target_os = "macos"))]
        let dot = [0x2f, 0x9a, 0x62, 255];
        for y in 0..h {
            for x in 0..w {
                let d = ((x as f32 + 0.5 - cx).powi(2) + (y as f32 + 0.5 - cy).powi(2)).sqrt();
                let i = ((y * w + x) * 4) as usize;
                if d <= r {
                    px[i..i + 4].copy_from_slice(&dot);
                } else if d <= ring {
                    px[i + 3] = 0;
                }
            }
        }
    }
    Some(tauri::image::Image::new_owned(px, w, h))
}

/// The tray mirrors the workbench: its status line and whether Pause task applies.
#[tauri::command]
fn tray_status(app: AppHandle, labels: Value, status: String, running: bool) {
    *app.state::<Labels>().0.lock().unwrap() = labels.clone();
    let Some(tray) = app.tray_by_id("main") else {
        return;
    };
    let _ = tray.set_tooltip(Some(format!("Multi-AI · {status}")));
    static BADGE: AtomicU8 = AtomicU8::new(2);
    if BADGE.swap(running as u8, Ordering::Relaxed) != running as u8 {
        #[cfg(target_os = "macos")]
        let _ = tray.set_icon_templated(tray_icon(&app, running));
        #[cfg(not(target_os = "macos"))]
        let _ = tray.set_icon(tray_icon(&app, running));
    }
    let text = |k: &str, d: &str| labels[k].as_str().unwrap_or(d).to_owned();
    let items = (|| -> tauri::Result<Menu<tauri::Wry>> {
        let head = MenuItem::with_id(&app, "status", &status, false, None::<&str>)?;
        let open = MenuItem::with_id(&app, "open", text("open", "Open workbench"), true, None::<&str>)?;
        let pause = MenuItem::with_id(&app, "pause", text("pause", "Pause task"), running, None::<&str>)?;
        let check = MenuItem::with_id(&app, "updates", text("updates", "Check for updates"), true, None::<&str>)?;
        let quit = MenuItem::with_id(&app, "quit", text("quit", "Quit Multi-AI"), true, None::<&str>)?;
        let sep = || tauri::menu::PredefinedMenuItem::separator(&app);
        Menu::with_items(&app, &[&head, &sep()?, &open, &pause, &check, &sep()?, &quit])
    })();
    if let Ok(menu) = items {
        let _ = tray.set_menu(Some(menu));
    }
}
fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| show(app)))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(updates::Pending::default())
        .manage(Labels::default())
        .invoke_handler(tauri::generate_handler![
            workbench,
            updates::check_update,
            updates::download_update,
            updates::install_update,
            window_hide,
            app_quit,
            tray_status
        ])
        .setup(|app| {
            // Registered before the core starts: notifications shown before a handler exists
            // report no clicks.
            let handle = app.handle().clone();
            app.notification().on_action(move |p| {
                if p.action_id() != "tap" {
                    return;
                }
                let extra = p.notification().map(|n| n.extra().clone()).unwrap_or_default();
                show(&handle);
                let _ = handle.emit(
                    "notification:open",
                    json!({"taskId": extra.get("taskId"), "projectId": extra.get("projectId")}),
                );
            })?;
            app.manage(CoreHost(Mutex::new(Arc::new(Core::start(app.handle())?))));
            let open = MenuItem::with_id(app, "open", "Open workbench", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit Multi-AI", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &quit])?;
            #[cfg(target_os = "macos")]
            let tray = TrayIconBuilder::with_id("main").icon_templated(tauri::image::Image::from_bytes(
                include_bytes!("../icons/tray.png"),
            )?);
            #[cfg(not(target_os = "macos"))]
            let tray = TrayIconBuilder::with_id("main").icon(app.default_window_icon().unwrap().clone());
            tray.menu(&menu)
                .tooltip("Multi-AI")
                .show_menu_on_left_click(false)
                .on_tray_icon_event(|tray, event| {
                    if matches!(
                        event,
                        TrayIconEvent::Click {
                            button: MouseButton::Left,
                            button_state: MouseButtonState::Up,
                            ..
                        }
                    ) {
                        show(tray.app_handle());
                    }
                })
                .on_menu_event(|app, e| match e.id().as_ref() {
                    "open" => show(app),
                    "pause" => {
                        let _ = app.emit("tray:pause", ());
                    }
                    "updates" => {
                        show(app);
                        let _ = app.emit("tray:check-updates", ());
                    }
                    // The window asks before quitting while a task runs; it calls app_quit itself.
                    "quit" => {
                        show(app);
                        let _ = app.emit("app:quit-requested", ());
                    }
                    _ => (),
                })
                .build(app)?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                // The window decides: hide at once when idle, or ask first while a task runs.
                api.prevent_close();
                let _ = window.emit("window:close-requested", ());
            }
        })
        .build(tauri::generate_context!())
        .expect("无法启动 Multi-AI")
        .run(|app, event| match event {
            tauri::RunEvent::Exit => app.state::<CoreHost>().current().stop(),
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen { .. } => show(app),
            _ => (),
        });
}
