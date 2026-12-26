fn main() {
    let out = std::env::var("OUT_DIR").unwrap();
    let obj = format!("{out}/probe.o");
    let preview = std::env::var_os("CARGO_FEATURE_PREVIEW").is_some();
    let mut clang = std::process::Command::new("xcrun");
    clang.arg("clang");
    if preview {
        clang.arg("-DKOI_PREVIEW");
    }
    assert!(clang
        .args(["-fobjc-arc", "-c", "probe.m", "-o", &obj])
        .status()
        .unwrap()
        .success());
    println!("cargo:rerun-if-changed=probe.m");
    println!("cargo:rustc-link-arg={obj}");
    if !preview {
        println!("cargo:rustc-link-lib=framework=LocalAuthentication");
        println!("cargo:rustc-link-lib=framework=Security");
    }
    for name in ["UserNotifications", "AppKit"] {
        println!("cargo:rustc-link-lib=framework={name}");
    }
    tauri_build::build()
}
