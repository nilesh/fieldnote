//! Diagnostic: send read-only status queries to the HiDock and print the raw
//! replies. Run: cargo run --example usb_query
use fieldnote_lib::usb::UsbSession;

/// Commands that only read state (names from the HiNotes device script).
const READS: &[(u16, &str)] = &[
    (1, "device info"),
    (2, "device time"),
    (11, "settings"),
    (16, "card info"),
    (18, "recording file"),
    (4100, "battery status"),
    (4099, "bluetooth status"),
    (4103, "paired bluetooth devices"),
    (32, "realtime settings"),
];

fn main() {
    let mut s = match UsbSession::open() {
        Ok(s) => s,
        Err(e) => { println!("OPEN ERR: {e}"); std::process::exit(1); }
    };
    // Typed status snapshot, as the app's Device page uses it.
    match s.get_status() {
        Ok(status) => println!("status: {status:#?}"),
        Err(e) => println!("STATUS ERR: {e}"),
    }
    // Total size of the recordings, to compare with the storage figures.
    if let Ok(files) = s.list_files() {
        let bytes: u64 = files.iter().map(|f| f.size as u64).sum();
        println!("files: {} totalling {} MiB", files.len(), bytes / (1024 * 1024));
    }

    for (cmd, name) in READS {
        let t = std::time::Instant::now();
        match s.query(*cmd, &[], 3_000) {
            Ok((id, body)) => {
                let hex: String = body.iter().map(|b| format!("{b:02x}")).collect();
                let text: String = body.iter().map(|&b| if (32..127).contains(&b) { b as char } else { '.' }).collect();
                println!("{cmd:>5} {name:<26} -> reply cmd {id}, {} bytes in {} ms\n      hex  {hex}\n      text {text}", body.len(), t.elapsed().as_millis());
            }
            Err(e) => println!("{cmd:>5} {name:<26} -> ERR {e}"),
        }
    }
}
