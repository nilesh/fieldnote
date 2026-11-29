//! Diagnostic for commands that change the device. Every change made here is
//! put back before the program exits. Run from src-tauri/:
//!   cargo run --example usb_control -- time      sync the clock to this Mac
//!   cargo run --example usb_control -- switches  toggle each switch and restore it
//!   cargo run --example usb_control -- quality   toggle recording quality and restore it
//!   cargo run --example usb_control -- scan      one Bluetooth scan cycle
use fieldnote_lib::usb::{DeviceSwitch, UsbSession};

fn local_digits() -> String {
    let out = std::process::Command::new("date").arg("+%Y%m%d%H%M%S").output().expect("date");
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

fn main() {
    let mode = std::env::args().nth(1).unwrap_or_default();
    let mut s = UsbSession::open().unwrap_or_else(|e| { println!("OPEN ERR: {e}"); std::process::exit(1) });
    let info = s.get_device_info().expect("device info");
    let before = s.get_status().expect("status");

    match mode.as_str() {
        "time" => {
            println!("before: {:?}", before.device_time);
            println!("set_time: {:?}", s.set_time(&local_digits()));
            println!("after:  {:?}", s.get_status().map(|st| st.device_time));
        }
        "switches" => {
            let settings = before.settings.expect("settings");
            for (switch, name, was) in [
                (DeviceSwitch::AutoRecord, "auto_record", settings.auto_record),
                (DeviceSwitch::RecordOnVibe, "record_on_vibe", settings.record_on_vibe),
            ] {
                let Some(was) = was else { println!("{name}: not reported, skipped"); continue };
                let flip = s.set_switch(switch, !was);
                let mid = s.get_status().ok().and_then(|st| st.settings);
                let restore = s.set_switch(switch, was);
                let end = s.get_status().ok().and_then(|st| st.settings);
                let read = |d: &Option<fieldnote_lib::usb::DeviceSettings>| d.as_ref().map(|d| match switch {
                    DeviceSwitch::AutoRecord => d.auto_record,
                    DeviceSwitch::RecordOnVibe => d.record_on_vibe,
                });
                println!("{name}: was {was}, flip {flip:?} -> {:?}, restore {restore:?} -> {:?}", read(&mid), read(&end));
            }
        }
        "quality" => {
            let was_high = before.recording_quality.as_deref() == Some("high");
            let flip = s.set_recording_quality(!was_high, info.version_number);
            let mid = s.get_status().ok().and_then(|st| st.recording_quality);
            let restore = s.set_recording_quality(was_high, info.version_number);
            let end = s.get_status().ok().and_then(|st| st.recording_quality);
            println!("quality: was_high {was_high}, flip {flip:?} -> {mid:?}, restore {restore:?} -> {end:?}");
        }
        // Raw look at how the device answers quality changes; ends on "high".
        "quality-raw" => {
            let show = |s: &mut UsbSession, label: &str| {
                println!("{label}: get -> {:02x?}", s.query(31, &[], 2_000).map(|r| r.1));
            };
            show(&mut s, "start");
            for value in [0u8, 2, 1] {
                println!("set {value} -> {:02x?}", s.query(30, &[0, 0, 0, value], 5_000).map(|r| r.1));
                show(&mut s, "  immediately");
                std::thread::sleep(std::time::Duration::from_secs(2));
                show(&mut s, "  after 2 s");
            }
        }
        // Set the raw quality value given as the next argument, or just read it.
        "quality-set" => {
            if let Some(v) = std::env::args().nth(2).and_then(|v| v.parse::<u8>().ok()) {
                println!("set {v} -> {:02x?}", s.query(30, &[0, 0, 0, v], 5_000).map(|r| r.1));
            }
            println!("get -> {:02x?}", s.query(31, &[], 2_000).map(|r| r.1));
        }
        "scan" => match s.bluetooth_scan() {
            Ok(found) => {
                println!("scan OK: {} devices", found.len());
                for d in found { println!("  rssi {:>3} audio {:<5} {}", d.rssi, d.audio, d.name); }
                println!("bluetooth after scan: {:?}", s.get_status().ok().and_then(|st| st.bluetooth).map(|b| b.state));
            }
            Err(e) => println!("SCAN ERR: {e}"),
        },
        _ => println!("usage: usb_control time | switches | quality | scan"),
    }
}
