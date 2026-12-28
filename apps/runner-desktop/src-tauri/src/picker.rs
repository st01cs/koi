use std::ffi::{c_char, c_void, CStr};

type Id = *mut c_void;
type Sel = *const c_void;

#[link(name = "objc")]
extern "C" {
    fn objc_getClass(name: *const c_char) -> Id;
    fn sel_registerName(name: *const c_char) -> Sel;
    fn objc_msgSend();
}

#[tauri::command]
pub async fn pick(window: tauri::WebviewWindow, directory: bool) -> Result<Option<String>, ()> {
    if window.label() != "main" {
        return Err(());
    }
    let (tx, mut rx) = tauri::async_runtime::channel(1);
    window
        .run_on_main_thread(move || {
            let _ = tx.try_send(open_panel(directory));
        })
        .map_err(|_| ())?;
    rx.recv().await.ok_or(())?
}

fn open_panel(directory: bool) -> Result<Option<String>, ()> {
    // AppKit runs on the main thread. Match objc_msgSend to each method's ABI
    // and copy the autoreleased path before returning to the event loop.
    unsafe {
        let send = objc_msgSend as *const ();
        let object: unsafe extern "C" fn(Id, Sel) -> Id = std::mem::transmute(send);
        let set: unsafe extern "C" fn(Id, Sel, bool) = std::mem::transmute(send);
        let modal: unsafe extern "C" fn(Id, Sel) -> isize = std::mem::transmute(send);
        let utf8: unsafe extern "C" fn(Id, Sel) -> *const c_char = std::mem::transmute(send);
        let sel = |name: &CStr| sel_registerName(name.as_ptr());
        let panel = object(objc_getClass(c"NSOpenPanel".as_ptr()), sel(c"openPanel"));
        if panel.is_null() {
            return Err(());
        }
        set(panel, sel(c"setCanChooseDirectories:"), directory);
        set(panel, sel(c"setCanChooseFiles:"), !directory);
        set(panel, sel(c"setAllowsMultipleSelection:"), false);
        const NS_MODAL_RESPONSE_OK: isize = 1;
        if modal(panel, sel(c"runModal")) != NS_MODAL_RESPONSE_OK {
            return Ok(None);
        }
        let url = object(panel, sel(c"URL"));
        let path = utf8(object(url, sel(c"path")), sel(c"UTF8String"));
        if path.is_null() {
            return Err(());
        }
        Ok(Some(
            CStr::from_ptr(path).to_str().map_err(|_| ())?.to_owned(),
        ))
    }
}
