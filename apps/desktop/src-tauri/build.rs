fn main() {
    if std::env::var("PROFILE").as_deref() == Ok("release") && tauri_build::is_dev() {
        panic!(
            "Release builds must embed frontend assets. Use `pnpm run desktop:build` or enable `--features custom-protocol`."
        );
    }
    println!("cargo:rerun-if-changed=icons");
    std::fs::create_dir_all("cli-resources").expect("CLI staging directory");
    tauri_build::build();
    // Tauri links its Common Controls v6 manifest only into application binaries.
    // Integration tests also load TaskDialogIndirect through the desktop runtime.
    if std::env::var("TARGET").is_ok_and(|t| t.ends_with("-windows-msvc")) {
        let out = std::env::var("OUT_DIR").unwrap();
        println!("cargo:rustc-link-arg-tests={out}/resource.lib");
    }
}
