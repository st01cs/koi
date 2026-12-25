mod control;
const PREVIEW: bool = cfg!(feature = "preview");
use std::{
    io::{BufRead, BufReader, Read, Write},
    os::unix::net::UnixStream,
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};
use tauri::{
    menu::MenuBuilder,
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};
extern "C" {
    fn native_probe();
    fn test_tray(item: *const std::ffi::c_void);
    fn picker();
    fn auth_test();
    fn notification_test(callback: extern "C" fn());
}
static APP: std::sync::OnceLock<tauri::AppHandle> = std::sync::OnceLock::new();
extern "C" fn notification_clicked() {
    if let Some(app) = APP.get() {
        eprintln!("notificationOpened={}", show(app, "detail").is_ok());
    }
}
static STARTED: AtomicBool = AtomicBool::new(false);
fn emit(app: &tauri::AppHandle, value: &serde_json::Value) {
    for w in app.webview_windows().values() {
        let _ = w.eval(format!(
            "window.dispatchEvent(new CustomEvent('frame',{{detail:{value}}}))"
        ));
    }
}
fn stream(app: &tauri::AppHandle) -> std::io::Result<()> {
    let socket = std::env::var_os("D0_SOCKET").ok_or(std::io::ErrorKind::NotFound)?;
    let mut conn = UnixStream::connect(socket)?;
    conn.set_read_timeout(Some(Duration::from_secs(2)))?;
    conn.write_all(b"{\"version\":1,\"method\":\"status\"}\n")?;
    let mut reader = BufReader::new(conn);
    let mut first = true;
    loop {
        let mut line = String::new();
        if reader.by_ref().take(2048).read_line(&mut line)? == 0 || !line.ends_with('\n') {
            break;
        }
        let v: serde_json::Value = serde_json::from_str(&line)?;
        if first && v["version"] != 1 {
            break;
        }
        first = false;
        let Some(seq) = v["seq"].as_u64() else { break };
        // Only numeric synthetic counters cross into the prototype webview.
        let mut data = serde_json::json!({"seq":seq,"line":format!("sample {seq}")});
        if let Some(tail) = v["tail"].as_array() {
            data["tail"] = serde_json::json!(tail
                .iter()
                .filter_map(|s| s.as_str()?.strip_prefix("sample ")?.parse::<u64>().ok())
                .map(|n| format!("sample {n}"))
                .collect::<Vec<_>>())
        }
        emit(app, &data);
    }
    Ok(())
}
#[tauri::command]
fn ready(window: WebviewWindow) {
    let app = window.app_handle().clone();
    eprintln!("ready={}", window.label());
    if window.label() == "main" && std::env::var_os("D0_TEST").is_some() {
        let _=window.eval(r#"(async()=>{
      const el=document.querySelector('article');
      const color=()=>getComputedStyle(el).backgroundColor;
      const initial=color();
      for(const token of ['Synthetic','合成任务']){
        document.querySelector('#lang').click();
        document.querySelector('#theme').click();
        await new Promise(resolve=>setTimeout(resolve,80));
        if(!document.querySelector('small').textContent.includes(token) || (color()===initial)!==(token==='合成任务'))return;
      }
      window.__TAURI__.core.invoke('report',{stage:'theme-ok',seq:0})
    })()"#);
    }
    if !STARTED.swap(true, Ordering::SeqCst) {
        std::thread::spawn(move || loop {
            let _ = stream(&app);
            emit(&app, &serde_json::json!({"offline":true,"seq":0}));
            std::thread::sleep(Duration::from_secs(1));
        });
    }
}
#[tauri::command]
fn report(window: WebviewWindow, stage: String, seq: u64) {
    if matches!(
        stage.as_str(),
        "snapshot" | "offline" | "theme-ok" | "stream-ok" | "bulk-ok"
    ) {
        eprintln!("{} {stage} {seq}", window.label());
    }
}
#[tauri::command]
fn pick(app: tauri::AppHandle) {
    let _ = app.run_on_main_thread(|| unsafe { picker() });
}
#[tauri::command]
async fn open_view(app: tauri::AppHandle, label: String) -> Result<(), String> {
    show(&app, &label).map_err(|e| e.to_string())
}
fn show(app: &tauri::AppHandle, label: &str) -> tauri::Result<()> {
    if !matches!(label, "main" | "detail" | "panel") {
        return Ok(());
    }
    if let Some(w) = app.get_webview_window(label) {
        w.show()?;
        return w.set_focus();
    }
    let panel = label == "panel";
    let (width, height) = match (PREVIEW, panel) {
        (true, true) => (390., 460.),
        (true, false) => (1060., 720.),
        (false, true) => (370., 290.),
        (false, false) => (640., 560.),
    };
    let w = WebviewWindowBuilder::new(app, label, WebviewUrl::App("index.html".into()))
        .title(if PREVIEW {
            "koi Runner · Development".to_owned()
        } else {
            format!("koi Runner D0 · {label}")
        })
        .initialization_script(format!("window.d0View='{label}'"))
        .inner_size(width, height)
        .decorations(!panel)
        .always_on_top(panel)
        .build()?;
    if PREVIEW && label == "main" && std::env::var_os("KOI_PREVIEW_SMOKE").is_some() {
        w.eval(r#"const probe=setInterval(()=>{const button=document.querySelector('[data-state=ready] + div button:not(:disabled)');if(button){clearInterval(probe);button.click()}},100)"#)?;
    }
    w.on_window_event(|event| {
        if let tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) = event {
            eprintln!("dropCount={}", paths.len())
        }
    });
    Ok(())
}
fn main() {
    let app = tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            ready,
            report,
            pick,
            open_view,
            control::control
        ])
        .setup(|app| {
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            let _ = APP.set(app.handle().clone());
            let menu = if PREVIEW {
                show(app.handle(), "main")?;
                MenuBuilder::new(app)
                    .text("main", "koi Runner")
                    .text("quit", "退出界面 / Quit UI")
                    .build()?
            } else {
                MenuBuilder::new(app)
                    .text("main", "Open D0")
                    .text("notify", "Test notification (requests permission)…")
                    .text("auth", "Test system authentication…")
                    .text("quit", "Quit D0")
                    .build()?
            };
            let tray = TrayIconBuilder::new()
                .icon(app.default_window_icon().unwrap().clone())
                .icon_as_template(true)
                .tooltip(if PREVIEW {
                    "koi Runner · Development"
                } else {
                    "koi Runner D0"
                })
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "quit" => app.exit(0),
                    "notify" => unsafe { notification_test(notification_clicked) },
                    "auth" => unsafe { auth_test() },
                    _ => {
                        let _ = show(app, "main");
                    }
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        rect,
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
                        let _ = show(app, "panel");
                        if let Some(w) = app.get_webview_window("panel") {
                            let scale = w.scale_factor().unwrap_or(1.0);
                            let pos = rect.position.to_logical::<f64>(scale);
                            let _ = w.set_position(tauri::LogicalPosition::new(
                                pos.x - 170.,
                                pos.y + rect.size.to_logical::<f64>(scale).height,
                            ));
                        }
                    }
                })
                .build(app)?;
            eprintln!("tray={}", tray.rect()?.is_some());
            if !PREVIEW && std::env::var_os("D0_TEST").is_some() {
                unsafe { native_probe() };
                show(app.handle(), "main")?;
                show(app.handle(), "detail")?;
                tray.with_inner_tray_icon(|icon| {
                    if let Some(item) = icon.ns_status_item() {
                        unsafe {
                            test_tray((&*item as *const _ as *const std::ffi::c_void).cast())
                        };
                    }
                })?;
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("D0 startup");
    app.run(|_, event| {
        if let tauri::RunEvent::ExitRequested {
            code: None, api, ..
        } = event
        {
            api.prevent_exit()
        }
    });
}
