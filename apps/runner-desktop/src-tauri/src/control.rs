use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader, Read, Write},
    os::unix::net::UnixStream,
    time::Duration,
};
#[tauri::command]
pub async fn control(method: String, id: String) -> Result<Value, ()> {
    if !matches!(
        method.as_str(),
        "emergency-stop" | "recover" | "pause" | "resume" | "status" | "tools" | "doctor" | "logs"
    ) || id.len() != 36
    {
        return Err(());
    }
    tauri::async_runtime::spawn_blocking(move || exchange(&method, &id))
        .await
        .map_err(|_| ())?
        .map_err(|_| ())
}
fn exchange(method: &str, id: &str) -> std::io::Result<Value> {
    let root = std::env::var_os("KOI_PREVIEW_HOME").ok_or(std::io::ErrorKind::NotFound)?;
    let mut socket = UnixStream::connect(std::path::PathBuf::from(root).join("control.sock"))?;
    socket.set_read_timeout(Some(Duration::from_secs(if method == "recover" {
        30
    } else {
        5
    })))?;
    socket.set_write_timeout(Some(Duration::from_secs(2)))?;
    writeln!(socket, "{}", json!({"id":id,"command":method,"version":1}))?;
    let mut line = String::new();
    BufReader::new(socket.take(131072)).read_line(&mut line)?;
    let result: Value = serde_json::from_str(&line)?;
    if !line.ends_with('\n')
        || result["version"] != 1
        || result["id"] != id
        || !result["result"].is_object()
    {
        return Err(std::io::ErrorKind::InvalidData.into());
    }
    Ok(result["result"].clone())
}
