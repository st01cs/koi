use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader, Read, Write},
    os::unix::net::UnixStream,
    time::Duration,
};
#[tauri::command]
pub async fn control(method: String, id: String, input: Option<Value>) -> Result<Value, ()> {
    if !matches!(
        method.as_str(),
        "navigate"
            | "workspace"
            | "runtime"
            | "resources"
            | "distribution"
            | "pair"
            | "lifecycle"
            | "emergency-stop"
            | "recover"
            | "pause"
            | "resume"
            | "status"
            | "tools"
            | "doctor"
            | "logs"
    ) || id.len() != 36
    {
        return Err(());
    }
    tauri::async_runtime::spawn_blocking(move || {
        exchange(&method, &id, input.unwrap_or(Value::Null))
    })
    .await
    .map_err(|_| ())?
    .map_err(|_| ())
}
pub fn exchange(method: &str, id: &str, input: Value) -> std::io::Result<Value> {
    let root = std::env::var_os("KOI_PREVIEW_HOME")
        .map(std::path::PathBuf::from)
        .or_else(|| {
            std::env::var_os("HOME").map(|h| std::path::PathBuf::from(h).join(".koi-development"))
        })
        .ok_or(std::io::ErrorKind::NotFound)?;
    let mut socket = UnixStream::connect(root.join("control.sock"))?;
    socket.set_read_timeout(Some(Duration::from_secs(
        if matches!(
            method,
            "recover"
                | "workspace"
                | "runtime"
                | "distribution"
                | "pair"
                | "resources"
                | "lifecycle"
        ) {
            36
        } else {
            5
        },
    )))?;
    socket.set_write_timeout(Some(Duration::from_secs(2)))?;
    writeln!(
        socket,
        "{}",
        json!({"id":id,"command":method,"version":1,"input":input})
    )?;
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
