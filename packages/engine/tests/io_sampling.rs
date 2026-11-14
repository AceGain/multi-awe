#[path = "support/io_probe.rs"]
mod io_probe;

#[test]
#[ignore = "Requires Windows system-trace rights; generates isolated disk and loopback traffic"]
fn real_disk_and_tcp_udp_rates_and_session_cleanup() {
    println!("{}", io_probe::run(false));
}

#[test]
#[ignore = "Shows Windows UAC to verify the ordinary user to elevated collector pipe"]
fn ordinary_parent_with_elevated_helper() {
    let child = multi_awe_engine::platform::windows::launcher::hidden(std::path::Path::new(env!(
        "CARGO_BIN_EXE_engine-test-host"
    )))
    .arg("--io-probe")
    .stdout(std::process::Stdio::piped())
    .stderr(std::process::Stdio::piped())
    .spawn()
    .unwrap();
    let pid = child.id();
    let output = child.wait_with_output().unwrap();
    let stdout = String::from_utf8_lossy(&output.stdout);
    assert!(
        output.status.success(),
        "stdout={stdout}, stderr={}",
        String::from_utf8_lossy(&output.stderr)
    );
    let result: serde_json::Value = serde_json::from_str(stdout.lines().last().unwrap()).unwrap();
    assert_eq!(result["passed"], true);
    assert_eq!(result["elevatedHelper"], true);
    println!("{result}");
    for _ in 0..50 {
        let helpers = multi_awe_engine::platform::windows::process::scan().unwrap();
        if !helpers.iter().any(|p| {
            p.command.contains("--io-sampling-helper")
                && p.command.contains(&format!("--parent-pid {pid} "))
        }) {
            return;
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    panic!("Elevated helper survived its parent and retained a trace session");
}

#[test]
#[ignore = "Requires Windows system-trace rights; deliberately abandons only a fixture trace"]
fn reclaims_abandoned_own_trace_and_preserves_live_trace() {
    use multi_awe_engine::platform::windows::io::IoSampler;
    fn sessions(pid: u32) -> Vec<String> {
        let output = multi_awe_engine::platform::windows::launcher::hidden(std::path::Path::new(
            "logman.exe",
        ))
        .args(["query", "-ets"])
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .output()
        .unwrap();
        assert!(output.status.success());
        String::from_utf8_lossy(&output.stdout)
            .replace('\0', "")
            .lines()
            .filter_map(|line| {
                let name = line.split_whitespace().next()?;
                name.starts_with(&format!("MultiAWE-IO-{pid}-"))
                    .then(|| name.to_string())
            })
            .collect()
    }
    let pid = std::process::id();
    let live = IoSampler::default();
    assert_eq!(live.sample(&mut []).state, "ready");
    let live_names = sessions(pid);
    assert_eq!(live_names.len(), 1);
    let mut child = multi_awe_engine::platform::windows::launcher::hidden(std::path::Path::new(
        env!("CARGO_BIN_EXE_engine-test-host"),
    ))
    .arg("--io-orphan-probe")
    .spawn()
    .unwrap();
    let child_pid = child.id();
    assert!(child.wait().unwrap().success());
    assert_eq!(
        sessions(child_pid).len(),
        1,
        "Fixture must leave an orphan to reproduce the failure"
    );
    let recovered = IoSampler::default();
    assert_eq!(recovered.sample(&mut []).state, "ready");
    assert!(
        sessions(child_pid).is_empty(),
        "New collector must reclaim the dead owner's trace"
    );
    assert!(
        sessions(pid).contains(&live_names[0]),
        "Cleanup must preserve a live collector"
    );
    drop(recovered);
    drop(live);
    assert!(
        sessions(pid).is_empty(),
        "Normal teardown must remove both live sessions"
    );
}
