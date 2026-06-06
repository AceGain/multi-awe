// Manager and package-launch helpers are GUI processes in both debug and release builds.
#![cfg_attr(target_os = "windows", windows_subsystem = "windows")]

fn main() {
    let mut args = std::env::args_os().skip(1);
    if args.next().is_some_and(|arg| arg == "--instance-trays") {
        if let Some(data) = args.next()
            && let Err(error) = multi_awe_lib::run_instance_trays(data.into())
        {
            eprintln!("{error}");
            std::process::exit(1);
        }
        return;
    }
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
