// Manager and package-launch helpers are GUI processes in both debug and release builds.
#![cfg_attr(target_os = "windows", windows_subsystem = "windows")]

fn main() {
    if let Some(result) = multi_awe_engine::helpers::dispatch(&std::env::args().collect::<Vec<_>>())
    {
        if let Err(error) = result {
            eprintln!("{error}");
            std::process::exit(1);
        }
        return;
    }
    multi_awe_lib::run();
}
