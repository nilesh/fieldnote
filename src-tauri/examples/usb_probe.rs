//! Diagnostic: open the HiDock, query device info and file list.
//! Run: cargo run --example usb_probe
//! Add `download <out_dir> [file_name]` to also fetch a recording (default: the
//! smallest one of 200 KB or more) and check
//! its size against the device's file list. The list's 16-byte signature is
//! not a plain MD5 of the file content, so it is printed but not compared.
use fieldnote_lib::usb::{find_hidock_device, UsbSession};

fn main() {
    println!("find_hidock_device: {:?}", find_hidock_device());
    let mut s = match UsbSession::open() {
        Ok(s) => s,
        Err(e) => { println!("OPEN ERR: {e}"); std::process::exit(1); }
    };
    println!("open OK, model={}", s.model);
    match s.get_device_info() {
        Ok(i) => println!("info OK: {:?}", i),
        Err(e) => { println!("INFO ERR: {e}"); std::process::exit(2); }
    }
    let files = match s.list_files() {
        Ok(f) => {
            println!("list OK: {} files", f.len());
            let mut newest: Vec<_> = f.iter().collect();
            newest.sort_by(|a, b| b.name.cmp(&a.name));
            for e in newest.iter().take(8) {
                let secs = e.duration_ms / 1000;
                println!("  {:<30} {:>10} bytes  {}:{:02}:{:02}", e.name, e.size, secs / 3600, secs / 60 % 60, secs % 60);
            }
            f
        }
        Err(e) => { println!("LIST ERR: {e}"); std::process::exit(3); }
    };

    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(String::as_str) != Some("download") {
        return;
    }
    let out_dir = args.get(2).cloned().unwrap_or_else(|| ".".to_string());
    let pick = match args.get(3) {
        Some(name) => files.iter().find(|f| &f.name == name),
        None => files.iter().filter(|f| f.size >= 200_000).min_by_key(|f| f.size),
    };
    let Some(f) = pick else {
        println!("DOWNLOAD ERR: no matching recording on device");
        std::process::exit(4);
    };
    println!("downloading: {:?}", f);
    let t = std::time::Instant::now();
    let data = match s.get_file(&f.name, f.size) {
        Ok(d) => d,
        Err(e) => { println!("DOWNLOAD ERR: {e}"); std::process::exit(5); }
    };
    let md5 = format!("{:x}", md5::compute(&data));
    let path = std::path::Path::new(&out_dir).join(&f.name);
    std::fs::write(&path, &data).expect("write downloaded file");
    println!(
        "download: {} bytes in {:.1}s (expected {}), size_match={}, content_md5={}, device_sig={}, saved={}",
        data.len(), t.elapsed().as_secs_f32(), f.size, data.len() == f.size as usize,
        md5, f.signature, path.display()
    );
    if data.len() != f.size as usize {
        std::process::exit(6);
    }
}
