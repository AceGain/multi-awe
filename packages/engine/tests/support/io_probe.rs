use multi_awe_engine::platform::windows::{io::IoSampler, process};
use std::{
    io::{Read, Write},
    net::{TcpListener, TcpStream, UdpSocket},
    os::windows::fs::OpenOptionsExt,
    time::Duration,
};

pub fn run(elevated_helper: bool) -> serde_json::Value {
    struct Aligned(std::ptr::NonNull<u8>, std::alloc::Layout);
    impl Drop for Aligned {
        fn drop(&mut self) {
            unsafe {
                std::alloc::dealloc(self.0.as_ptr(), self.1);
            }
        }
    }
    let layout = std::alloc::Layout::from_size_align(1024 * 1024, 4096).unwrap();
    let aligned = Aligned(
        std::ptr::NonNull::new(unsafe { std::alloc::alloc_zeroed(layout) }).unwrap(),
        layout,
    );
    let direct_block = unsafe { std::slice::from_raw_parts(aligned.0.as_ptr(), layout.size()) };
    struct TempDir(std::path::PathBuf);
    impl TempDir {
        fn path(&self) -> &std::path::Path {
            &self.0
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_file(self.0.join("write-through.bin"));
            let _ = std::fs::remove_dir(&self.0);
        }
    }
    let temp =
        TempDir(std::env::temp_dir().join(format!("MultiAWE-io-probe-{}", uuid::Uuid::new_v4())));
    std::fs::create_dir(temp.path()).unwrap();
    let sampler = IoSampler::default();
    let mut processes = vec![
        process::scan()
            .unwrap()
            .into_iter()
            .find(|p| p.pid == std::process::id())
            .unwrap(),
    ];
    let mut status = sampler.sample(&mut processes);
    if elevated_helper && status.state == "permissionRequired" {
        sampler.enable(&std::env::current_exe().unwrap()).unwrap();
        status = sampler.sample(&mut processes);
    }
    assert_eq!(status.state, "starting", "{status:?}");
    println!("target pid={}", processes[0].pid);
    std::thread::sleep(Duration::from_millis(500));
    let mut file = std::fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .custom_flags(0xa0000000) // WRITE_THROUGH | NO_BUFFERING, sector-aligned buffer.
        .open(temp.path().join("write-through.bin"))
        .unwrap();
    let block = vec![0x5a; 1024 * 1024];
    for _ in 0..16 {
        file.write_all(direct_block).unwrap();
    }
    file.sync_all().unwrap();
    for ip in ["127.0.0.1", "::1"] {
        let listener = TcpListener::bind((ip, 0)).unwrap();
        let address = listener.local_addr().unwrap();
        let reader = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buffer = Vec::new();
            stream.read_to_end(&mut buffer).unwrap();
            buffer.len()
        });
        let mut client = TcpStream::connect(address).unwrap();
        client.write_all(&block).unwrap();
        drop(client);
        assert_eq!(reader.join().unwrap(), block.len());
        let receiver = UdpSocket::bind((ip, 0)).unwrap();
        receiver
            .set_read_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        let sender = UdpSocket::bind((ip, 0)).unwrap();
        sender
            .send_to(&block[..1024], receiver.local_addr().unwrap())
            .unwrap();
        assert_eq!(receiver.recv(&mut [0u8; 2048]).unwrap(), 1024);
    }
    let mut measured_disk: f64 = 0.0;
    let mut measured_network: f64 = 0.0;
    let mut disk_seen = false;
    let mut network_seen = false;
    for _ in 0..8 {
        std::thread::sleep(Duration::from_secs(1));
        let status = sampler.sample(&mut processes);
        assert_eq!(status.state, "ready", "{status:?}");
        let p = &processes[0];
        println!("disk={:?} B/s, network={:?} B/s", p.disk, p.network);
        measured_disk = measured_disk.max(p.disk.unwrap_or(0.0));
        measured_network = measured_network.max(p.network.unwrap_or(0.0));
        disk_seen |= p.disk.is_some_and(|rate| rate > 0.0);
        network_seen |= p.network.is_some_and(|rate| rate > 0.0);
        if disk_seen && network_seen {
            break;
        }
    }
    assert!(
        disk_seen,
        "No disk events attributed to the issuing process"
    );
    assert!(
        network_seen,
        "No IPv4/IPv6 TCP/UDP events attributed to payload PID"
    );
    std::thread::sleep(Duration::from_secs(2));
    assert_eq!(sampler.sample(&mut processes).state, "ready");
    assert_eq!(processes[0].network, Some(0.0));
    if elevated_helper {
        let children = || {
            process::scan()
                .unwrap()
                .into_iter()
                .filter(|p| p.parent_pid == std::process::id())
                .map(|p| p.pid)
                .collect::<Vec<_>>()
        };
        let before = children();
        sampler.retry(&std::env::current_exe().unwrap()).unwrap();
        assert_eq!(sampler.sample(&mut processes).state, "starting");
        std::thread::sleep(Duration::from_secs(2));
        assert_eq!(sampler.sample(&mut processes).state, "ready");
        assert_eq!(
            before,
            children(),
            "Retry must reuse the same authorized helper"
        );
    }
    // Drop must stop only our session and release ProcessTrace before returning.
    drop(sampler);
    if !elevated_helper {
        let restarted = IoSampler::default();
        assert_eq!(restarted.sample(&mut processes).state, "starting");
        std::thread::sleep(Duration::from_secs(2));
        assert_eq!(restarted.sample(&mut processes).state, "ready");
        assert_eq!(processes[0].network, Some(0.0));
    }
    serde_json::json!({"passed":true,"elevatedHelper":elevated_helper,"retryPreservesHelper":elevated_helper,"diskBytesPerSecond":measured_disk,"networkBytesPerSecond":measured_network,"idleNetwork":0})
}
