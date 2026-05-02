#![windows_subsystem = "windows"]
use std::{
    io::{Read, Write},
    path::PathBuf,
    time::Duration,
};
mod io_probe;
fn main() {
    let args: Vec<String> = std::env::args().collect();
    if let Some(result) = multi_awe_engine::helpers::dispatch(&args) {
        if let Err(e) = result {
            eprintln!("{e}");
            std::process::exit(1)
        }
        return;
    }
    if args.iter().any(|arg| arg == "--io-probe") {
        println!("{}", io_probe::run(true));
        return;
    }
    if args.iter().any(|arg| arg == "--io-orphan-probe") {
        let sampler = multi_awe_engine::platform::windows::io::IoSampler::default();
        let status = sampler.sample(&mut []);
        assert!(
            matches!(status.state.as_str(), "ready" | "starting"),
            "{status:?}"
        );
        // Deliberately simulate forced process exit without running the collector's destructor.
        std::process::exit(0);
    }
    let exe = std::env::current_exe().unwrap();
    let name = exe.file_name().unwrap().to_string_lossy().to_lowercase();
    if name == "chatgpt.exe" || name == "codex.exe" {
        if name == "chatgpt.exe" {
            let mut child = multi_awe_engine::platform::windows::launcher::hidden(
                &exe.with_file_name("codex.exe"),
            )
            .spawn()
            .unwrap();
            if let Some(file) = args.iter().find_map(|a| a.strip_prefix("--pid-file=")) {
                std::fs::write(file, child.id().to_string()).unwrap();
            }
            std::thread::spawn(move || {
                let _ = child.wait();
            });
        }
        loop {
            if args
                .iter()
                .filter_map(|a| a.strip_prefix("--exit-when="))
                .any(|path| std::path::Path::new(path).exists())
            {
                return;
            }
            std::thread::sleep(Duration::from_secs(1));
        }
    }
    let data = args
        .windows(2)
        .find(|p| p[0] == "--data-dir")
        .map(|p| PathBuf::from(&p[1]))
        .expect("test data directory");
    let mut input = String::new();
    std::io::stdin().read_to_string(&mut input).unwrap();
    let engine = multi_awe_engine::Engine::new(data, exe).unwrap();
    let result = serde_json::from_str::<multi_awe_engine::Request>(&input)
        .map_err(|e| multi_awe_engine::error::Error::new(e.to_string()))
        .and_then(|r| engine.execute(r));
    let output = match result {
        Ok(data) => serde_json::json!({"ok":true,"data":data}),
        Err(error) => serde_json::json!({"ok":false,"error":error}),
    };
    std::io::stdout()
        .write_all(output.to_string().as_bytes())
        .unwrap();
}
