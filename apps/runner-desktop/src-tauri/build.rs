fn main() {
    let out = std::env::var("OUT_DIR").unwrap();
    let obj = format!("{out}/probe.o");
    assert!(std::process::Command::new("xcrun")
        .args(["clang", "-fobjc-arc", "-c", "probe.m", "-o", &obj])
        .status()
        .unwrap()
        .success());
    println!("cargo:rerun-if-changed=probe.m");
    println!("cargo:rustc-link-arg={obj}");
    for name in [
        "LocalAuthentication",
        "Security",
        "UserNotifications",
        "AppKit",
    ] {
        println!("cargo:rustc-link-lib=framework={name}");
    }
    tauri_build::build()
}
