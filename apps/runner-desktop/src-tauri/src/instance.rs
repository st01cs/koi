use std::{
    env,
    fs::{self, DirBuilder, File, TryLockError},
    io,
    os::unix::{
        fs::{DirBuilderExt, FileTypeExt, MetadataExt, OpenOptionsExt},
        net::UnixDatagram,
    },
    path::{Path, PathBuf},
    thread,
    time::Duration,
};
extern "C" {
    fn geteuid() -> u32;
}

const PAGES: [&str; 13] = [
    "overview",
    "pending",
    "running",
    "history",
    "tools",
    "workspace",
    "storage",
    "spaces",
    "agents",
    "permissions",
    "resources",
    "logs",
    "settings",
];
pub fn page(name: &str) -> Option<&'static str> {
    PAGES.into_iter().find(|p| *p == name)
}

pub fn home() -> io::Result<PathBuf> {
    env::var_os("KOI_PREVIEW_HOME")
        .map(PathBuf::from)
        .or_else(|| env::var_os("HOME").map(|h| PathBuf::from(h).join(".koi-development")))
        .ok_or(io::ErrorKind::NotFound.into())
}

// The kernel releases this lock on crash. Only its holder may replace a stale endpoint.
pub struct Instance {
    _lock: File,
    socket: UnixDatagram,
}
impl Instance {
    pub fn claim(root: &Path, destination: Option<&str>) -> io::Result<Option<Self>> {
        if !root.is_absolute() {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        match DirBuilder::new().mode(0o700).create(root) {
            Err(e) if e.kind() != io::ErrorKind::AlreadyExists => return Err(e),
            _ => {}
        }
        let meta = root.symlink_metadata()?;
        if !meta.is_dir() || meta.uid() != unsafe { geteuid() } || meta.mode() & 0o077 != 0 {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        let path = root.join("gui.sock");
        let lock = File::options()
            .create(true)
            .read(true)
            .write(true)
            .truncate(false)
            .mode(0o600)
            .custom_flags(0x100 /* Darwin O_NOFOLLOW */)
            .open(root.join("gui.lock"))?;
        let sender = UnixDatagram::unbound()?;
        sender.set_nonblocking(true)?;
        for _ in 0..50 {
            match lock.try_lock() {
                Ok(()) => {
                    if let Ok(old) = path.symlink_metadata() {
                        if !old.file_type().is_socket() {
                            return Err(io::ErrorKind::AlreadyExists.into());
                        }
                        fs::remove_file(&path)?;
                    }
                    return Ok(Some(Self {
                        _lock: lock,
                        socket: UnixDatagram::bind(path)?,
                    }));
                }
                Err(TryLockError::Error(e)) => return Err(e),
                Err(TryLockError::WouldBlock) => {
                    if sender
                        .send_to(destination.unwrap_or("open").as_bytes(), &path)
                        .is_ok()
                    {
                        return Ok(None);
                    }
                    thread::sleep(Duration::from_millis(20));
                }
            }
        }
        Err(io::ErrorKind::TimedOut.into())
    }
    pub fn listen(self, open: impl Fn(Option<&'static str>)) {
        let mut buf = [0; 32];
        loop {
            let n = match self.socket.recv(&mut buf) {
                Ok(n) => n,
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                Err(_) => {
                    thread::sleep(Duration::from_secs(1));
                    continue;
                }
            };
            if let Ok(name) = std::str::from_utf8(&buf[..n]) {
                if name == "open" {
                    open(None)
                } else if let Some(p) = page(name) {
                    open(Some(p))
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn forwards_then_recovers_stale_socket() {
        if let Some(dir) = env::var_os("KOI_GUI_TEST_CHILD") {
            assert!(Instance::claim(Path::new(&dir), page("logs"))
                .unwrap()
                .is_none());
            return;
        }
        let dir = PathBuf::from(format!("/tmp/koi-gui-test-{}", std::process::id()));
        DirBuilder::new().mode(0o700).create(&dir).unwrap();
        let first = Instance::claim(&dir, None).unwrap().unwrap();
        assert!(std::process::Command::new(env::current_exe().unwrap())
            .arg("forwards_then_recovers_stale_socket")
            .env("KOI_GUI_TEST_CHILD", &dir)
            .status()
            .unwrap()
            .success());
        let mut buf = [0; 32];
        first.socket.set_nonblocking(true).unwrap();
        let n = first.socket.recv(&mut buf).unwrap();
        assert_eq!(&buf[..n], b"logs");
        assert!(page("logs';alert(1)").is_none());
        drop(first);
        assert!(Instance::claim(&dir, None).unwrap().is_some());
        fs::remove_dir_all(dir).unwrap();
    }
}
