use crate::{
    badge::TrayState,
    control,
    instance::{self, Instance},
};
use serde_json::Value;
use std::{
    env,
    ffi::{c_void, CString},
    fs,
    hash::{DefaultHasher, Hash, Hasher},
    io,
    os::unix::fs::OpenOptionsExt,
    process::{Command, Stdio},
    sync::{mpsc, OnceLock},
    thread,
    time::Duration,
};
use tauri::{
    menu::{CheckMenuItem, MenuBuilder},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    ActivationPolicy, AppHandle, Manager, WebviewUrl, WebviewWindowBuilder,
};

extern "C" {
    fn uuid_generate_random(out: *mut u8);
    fn runner_install(
        open: extern "C" fn(),
        wake: extern "C" fn(),
        quit: extern "C" fn(),
        instance: u64,
    );
    fn runner_koi(tray: *const c_void, animate: bool);
    fn runner_position(window: *mut c_void, item: *const c_void);
    fn runner_alert(body: *const std::ffi::c_char);
    fn runner_quit(active: i32, app_only: i32) -> i32;
}
static APP: OnceLock<AppHandle> = OnceLock::new();
#[derive(Clone, Copy)]
enum Action {
    Open,
    Start,
    Wake,
    Pause,
    Resume,
    Quit,
    Stop,
    CancelStop,
    QuitAll,
}
fn send(app: &AppHandle, action: Action) {
    let _ = app.state::<mpsc::Sender<Action>>().send(action);
}
fn dispatch(app: &AppHandle, event: &str) {
    for w in app.webview_windows().values() {
        let _ = w.eval(format!("window.dispatchEvent(new CustomEvent('{event}'))"));
    }
}
extern "C" fn wake() {
    if let Some(app) = APP.get() {
        send(app, Action::Wake);
        dispatch(app, "runner-wake");
    }
}
extern "C" fn quit() {
    if let Some(app) = APP.get() {
        send(app, Action::Quit);
    }
}
extern "C" fn notification_clicked() {
    if let Some(app) = APP.get() {
        let _ = show(app, false, Some("pending"));
    }
}

fn request(method: &str) -> io::Result<Value> {
    exchange(method, Value::Null)
}
fn exchange(method: &str, input: Value) -> io::Result<Value> {
    let mut bytes = [0u8; 16];
    unsafe { uuid_generate_random(bytes.as_mut_ptr()) };
    let hex = format!("{:032x}", u128::from_be_bytes(bytes));
    let id = format!(
        "{}-{}-{}-{}-{}",
        &hex[..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..]
    );
    control::exchange(method, &id, input)
}
fn service(action: &str) -> io::Result<()> {
    let exe = env::current_exe()?;
    let contents = exe
        .parent()
        .and_then(|p| p.parent())
        .ok_or(io::ErrorKind::NotFound)?;
    let result = Command::new(contents.join("Resources/koi-runner"))
        .arg(action)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()?;
    if result.success() {
        Ok(())
    } else {
        Err(io::Error::other("service command failed"))
    }
}
fn on_main(app: &AppHandle, page: Option<&'static str>) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let _ = show(&handle, false, page);
    });
}
fn monitor(app: AppHandle, rx: mpsc::Receiver<Action>) {
    let mut previous = None;
    let mut stopping = None;
    let mut action = Some(Action::Open);
    loop {
        let mut result = match action {
            Some(Action::Start) => {
                if service("start").is_err() {
                    on_main(&app, Some("logs"));
                }
                request("status")
            }
            Some(Action::Pause) => request("pause"),
            Some(Action::Resume) => request("resume"),
            Some(stop @ (Action::QuitAll | Action::Stop)) => {
                let result = exchange("drain", Value::Bool(true));
                if result.is_ok() {
                    stopping = result
                        .as_ref()
                        .ok()
                        .and_then(|s| s["pid"].as_u64())
                        .map(|pid| (stop, pid));
                } else {
                    on_main(&app, Some("logs"));
                }
                result
            }
            Some(Action::CancelStop) if stopping.is_some() => {
                let result = exchange("drain", Value::Bool(false));
                if result.is_ok() {
                    stopping = None;
                } else {
                    on_main(&app, Some("logs"));
                }
                result
            }
            _ => request("status"),
        };
        if matches!(action, Some(Action::Open))
            && env::var_os("KOI_PREVIEW_HOME").is_none()
            && result.as_ref().is_err_and(|e| {
                matches!(
                    e.kind(),
                    io::ErrorKind::NotFound | io::ErrorKind::ConnectionRefused
                )
            })
        {
            if service("start").is_ok() {
                result = request("status");
            }
        }
        if matches!(action, Some(Action::Resume | Action::Pause)) && result.is_err() {
            on_main(&app, Some("pending"));
            result = request("status");
        }
        let app_only = result
            .as_ref()
            .is_ok_and(|s| s["lifecycle"]["appOnly"] == true);
        let mut current = TrayState::from_status(&result.unwrap_or(Value::Null));
        if let Some((stop, pid)) = stopping {
            // Abandon our pending stop if the observed service changed or its state is unknown.
            if current.pid != Some(pid) || !current.draining || current.active.is_none() {
                stopping = None;
                on_main(&app, Some("logs"));
            } else if current.active == Some(0) {
                stopping = None;
                if service("stop").is_err() {
                    on_main(&app, Some("logs"));
                } else if matches!(stop, Action::QuitAll) {
                    app.exit(0);
                    return;
                }
                current = TrayState::from_status(&request("status").unwrap_or(Value::Null));
            }
        }
        if matches!(action, Some(Action::Quit)) {
            let handle = app.clone();
            let count = current.active.unwrap_or(-1);
            let _ = app.run_on_main_thread(move || {
                match unsafe { runner_quit(count, app_only as i32) } {
                    1 => handle.exit(0),
                    2 => send(&handle, Action::QuitAll),
                    _ => {}
                }
            });
        }
        let badge = current.badge;
        if previous != Some(current) {
            let (symbol, text) = badge.label();
            if let Some(tray) = app.tray_by_id("runner") {
                if current.flick(previous) {
                    let _ = tray.with_inner_tray_icon(move |icon| {
                        if let Some(item) = icon.ns_status_item() {
                            unsafe { runner_koi(&*item as *const _ as *const c_void, true) }
                        }
                    });
                }
                let _ = tray.set_title(Some(symbol));
                let _ = tray.set_tooltip(Some(format!("koi Runner · {text}")));
            }
            if previous.map(TrayState::notification) != Some(current.notification()) {
                let _ = app.run_on_main_thread(move || {
                    let body = current.notification().map(|_| CString::new(text).unwrap());
                    unsafe { runner_alert(body.as_ref().map_or(std::ptr::null(), |v| v.as_ptr())) };
                });
            }
        }
        if action.is_some() || previous != Some(current) {
            dispatch(&app, "runner-refresh");
        }
        previous = Some(current);
        action = match rx.recv_timeout(Duration::from_secs(3)) {
            Ok(a) => Some(a),
            Err(mpsc::RecvTimeoutError::Timeout) => None,
            Err(_) => return,
        };
    }
}

#[tauri::command]
async fn open_view(app: AppHandle, label: String, page: Option<String>) -> Result<(), ()> {
    if !matches!(label.as_str(), "main" | "panel") {
        return Err(());
    }
    let destination = match page {
        Some(p) => Some(instance::page(&p).ok_or(())?),
        None => None,
    };
    let (tx, mut rx) = tauri::async_runtime::channel(1);
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let _ = tx.try_send(show(&handle, label == "panel", destination).map_err(|_| ()));
    })
    .map_err(|_| ())?;
    rx.recv().await.ok_or(())?
}
// All creation and positioning is serialized by AppKit's main queue.
fn show(app: &AppHandle, panel: bool, page: Option<&'static str>) -> tauri::Result<()> {
    let label = if panel { "panel" } else { "main" };
    if !panel {
        if let Some(p) = app.get_webview_window("panel") {
            let _ = p.hide();
        }
    }
    let w = if let Some(w) = app.get_webview_window(label) {
        if let Some(p) = page {
            w.eval(format!("window.runnerPage='{p}';window.dispatchEvent(new CustomEvent('runner-page',{{detail:window.runnerPage}}))"))?;
        }
        w
    } else {
        let p = page.unwrap_or("overview");
        let (width, height) = if panel { (410., 540.) } else { (1060., 720.) };
        let w = WebviewWindowBuilder::new(app, label, WebviewUrl::App("index.html".into()))
            .data_store_identifier(u128::from(*app.state::<u64>()).to_be_bytes())
            .title("koi Runner · Development")
            .initialization_script(format!("window.d0View='{label}';window.runnerPage='{p}'"))
            .inner_size(width, height)
            .visible(false)
            .decorations(!panel)
            .resizable(!panel)
            .always_on_top(panel)
            .build()?;
        if !panel
            && env::var_os("KOI_PREVIEW_HOME").is_some()
            && env::var_os("KOI_PREVIEW_SMOKE").is_some()
        {
            w.eval(r#"const probe=setInterval(()=>{const button=document.querySelector('[data-state=ready] + div button.rd-primary:not(:disabled)');if(button && ['暂停接单','Pause intake'].includes(button.textContent.trim())){clearInterval(probe);button.click()}},100);setTimeout(()=>clearInterval(probe),30000)"#)?;
        }
        w
    };
    w.unminimize()?;
    let ptr = w.ns_window()?;
    if panel {
        if let Some(tray) = app.tray_by_id("runner") {
            let addr = ptr as usize;
            tray.with_inner_tray_icon(move |icon| {
                if let Some(item) = icon.ns_status_item() {
                    unsafe { runner_position(addr as *mut _, &*item as *const _ as *const c_void) }
                }
            })?;
        }
    } else {
        unsafe { runner_position(ptr, std::ptr::null()) }
    }
    w.show()?;
    w.set_focus()
}
fn policy(visible: bool) -> ActivationPolicy {
    if visible {
        ActivationPolicy::Regular
    } else {
        ActivationPolicy::Accessory
    }
}

#[tauri::command]
async fn offline_report() -> Result<Value, ()> {
    tauri::async_runtime::spawn_blocking(|| {
        let contents = env::current_exe()
            .map_err(|_| ())?
            .parent()
            .and_then(|p| p.parent())
            .ok_or(())?
            .to_owned();
        let out = Command::new(contents.join("Resources/koi-runner"))
            .args(["doctor", "--offline", "--json"])
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output()
            .map_err(|_| ())?;
        if !out.status.success() || out.stdout.len() > 4096 {
            return Err(());
        }
        serde_json::from_slice(&out.stdout).map_err(|_| ())
    })
    .await
    .map_err(|_| ())?
}

pub fn run() -> Result<(), Box<dyn std::error::Error>> {
    let home = instance::home()?;
    let page = env::var("KOI_RUNNER_PAGE")
        .ok()
        .and_then(|v| instance::page(&v));
    let Some(owner) = Instance::claim(&home, page)? else {
        return Ok(());
    };
    let mut hasher = DefaultHasher::new();
    home.hash(&mut hasher);
    let identifier = hasher.finish();
    let dock = home.join("show-dock");
    let (tx, rx) = mpsc::channel::<Action>();
    let app = tauri::Builder::default()
        .manage(tx)
        .manage(identifier)
        .invoke_handler(tauri::generate_handler![
            open_view,
            control::control,
            offline_report
        ])
        .on_window_event(|w, e| match e {
            tauri::WindowEvent::CloseRequested { api, .. } => {
                api.prevent_close();
                let _ = w.hide();
            }
            tauri::WindowEvent::Focused(false) if w.label() == "panel" => {
                let _ = w.hide();
            }
            _ => {}
        })
        .setup(move |app| {
            let visible = dock.is_file();
            app.set_activation_policy(policy(visible));
            let _ = APP.set(app.handle().clone());
            unsafe { runner_install(notification_clicked, wake, quit, identifier) };
            let toggle = CheckMenuItem::with_id(
                app,
                "dock",
                "显示 Dock 图标 / Show in Dock",
                true,
                visible,
                None::<&str>,
            )?;
            let menu = MenuBuilder::new(app)
                .text("main", "打开 / Open koi Runner")
                .text("pending", "待处理 / Needs attention")
                .text("running", "正在执行 / Running")
                .separator()
                .text("pause", "暂停接单 / Pause intake")
                .text("resume", "恢复接单 / Resume intake")
                .text("logs", "日志与诊断 / Logs")
                .item(&toggle)
                .separator()
                .text("start", "启动服务 / Start service")
                .text("stop", "等待并停止服务 / Drain and stop")
                .text("cancel-stop", "取消等待 / Cancel pending stop")
                .text("quit", "退出… / Quit…")
                .build()?;
            let tray = TrayIconBuilder::with_id("runner")
                .tooltip("koi Runner")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(move |app, event| match event.id.as_ref() {
                    "dock" => {
                        let Ok(on) = toggle.is_checked() else { return };
                        let saved = if on {
                            fs::File::options()
                                .write(true)
                                .create_new(true)
                                .mode(0o600)
                                .open(&dock)
                                .map(drop)
                        } else {
                            fs::remove_file(&dock)
                        };
                        if saved.is_ok() {
                            let _ = app.set_activation_policy(policy(on));
                        } else {
                            let _ = toggle.set_checked(!on);
                        }
                    }
                    "pause" => send(app, Action::Pause),
                    "resume" => send(app, Action::Resume),
                    "quit" => send(app, Action::Quit),
                    "cancel-stop" => send(app, Action::CancelStop),
                    "stop" => send(app, Action::Stop),
                    "start" => send(app, Action::Start),
                    "main" => {
                        let _ = show(app, false, None);
                    }
                    name => {
                        if let Some(p) = instance::page(name) {
                            let _ = show(app, false, Some(p));
                        }
                    }
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        let app = tray.app_handle();
                        if let Some(w) = app.get_webview_window("panel") {
                            if w.is_visible().unwrap_or(false) {
                                let _ = w.hide();
                                return;
                            }
                        }
                        let _ = show(app, true, None);
                    }
                })
                .build(app)?;
            tray.with_inner_tray_icon(|icon| {
                if let Some(item) = icon.ns_status_item() {
                    unsafe { runner_koi(&*item as *const _ as *const c_void, false) }
                }
            })?;
            let handle = app.handle().clone();
            thread::spawn(move || monitor(handle, rx));
            let handle = app.handle().clone();
            thread::spawn(move || {
                owner.listen(|p| {
                    send(&handle, Action::Open);
                    on_main(&handle, p);
                })
            });
            if !env::args_os().any(|a| a == "--login") || page.is_some() {
                show(app.handle(), false, page)?;
            }
            Ok(())
        })
        .build(tauri::generate_context!())?;
    app.run(|app, event| match event {
        tauri::RunEvent::Reopen { .. } => {
            send(app, Action::Open);
            let _ = show(app, false, None);
        }
        tauri::RunEvent::ExitRequested {
            code: None, api, ..
        } => {
            api.prevent_exit();
            send(app, Action::Quit);
        }
        _ => {}
    });
    Ok(())
}
