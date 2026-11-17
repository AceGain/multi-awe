fn main() {
    if std::env::var("PROFILE").as_deref() == Ok("release") && tauri_build::is_dev() {
        panic!(
            "Release builds must embed frontend assets. Use `pnpm desktop:build` or enable `--features custom-protocol`."
        );
    }
    tauri_build::build()
}
