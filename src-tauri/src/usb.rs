//! Jensen USB protocol implementation for HiDock devices.
//!
//! Wire format (both directions):
//!   [0x12, 0x34]          2 bytes  magic
//!   [cmd_hi, cmd_lo]      2 bytes  command/message ID  (big-endian u16)
//!   [s3,s2,s1,s0]         4 bytes  sequence number     (big-endian u32)
//!   [l3,l2,l1,l0]         4 bytes  where high byte = padding, low 3 = body len
//!   [...body]             N bytes  payload
//!   [...padding]          P bytes  padding (P = high byte above)
//!
//! USB setup:
//!   - claimInterface(0)
//!   - Bulk OUT endpoint address: 0x01
//!   - Bulk IN  endpoint address: 0x82
//!
//! Why rusb (libusb) instead of nusb:
//!   On macOS, nusb calls IOUSBDeviceOpen() which requires exclusive access.
//!   libusb calls IOUSBDeviceOpenSeize() which forcefully takes the device
//!   from accessoryd (the MFi authenticator daemon that holds the P1 on
//!   plug-in). This is also how Chrome's WebUSB opens the device.

use serde::{Deserialize, Serialize};
use std::time::{Duration, Instant};

/// Query ioreg to find which process holds the USB interface exclusively.
/// Returns e.g. Some("Arc") if another app has the device claimed.
#[cfg(target_os = "macos")]
fn find_usb_exclusive_owner(vid: u16, pid: u16) -> Option<String> {
    let output = std::process::Command::new("ioreg")
        .args(["-r", "-c", "IOUSBHostInterface", "-l"])
        .output()
        .ok()?;
    let text = String::from_utf8_lossy(&output.stdout);

    // Find interface blocks belonging to our device (by idVendor/idProduct)
    let vid_needle = format!("\"idVendor\" = {}", vid);
    let pid_needle = format!("\"idProduct\" = {}", pid);
    let exe = std::env::current_exe().ok()?;
    let self_name = exe.file_name()?.to_str()?;

    for block in text.split("+-o ") {
        if !block.contains(&vid_needle) || !block.contains(&pid_needle) {
            continue;
        }
        // Look for UsbExclusiveOwner
        for line in block.lines() {
            if let Some(rest) = line.strip_suffix("\"") {
                if let Some(idx) = rest.find("\"UsbExclusiveOwner\" = \"") {
                    let val = &rest[idx + "\"UsbExclusiveOwner\" = \"".len()..];
                    // Format: "pid NNNNN, ProcessName"
                    if let Some(comma_pos) = val.find(", ") {
                        let proc_name = &val[comma_pos + 2..];
                        if proc_name != self_name && proc_name != "accessoryd" {
                            return Some(proc_name.to_string());
                        }
                    }
                }
            }
        }
    }
    None
}

#[cfg(not(target_os = "macos"))]
fn find_usb_exclusive_owner(_vid: u16, _pid: u16) -> Option<String> {
    None
}

// ─── Endpoint addresses ───────────────────────────────────────────────────────
const EP_OUT: u8 = 0x01;
const EP_IN:  u8 = 0x82;

// ─── Command IDs ──────────────────────────────────────────────────────────────
const CMD_QUERY_DEVICE_INFO: u16 = 1;
const CMD_QUERY_FILE_COUNT:  u16 = 6;
const CMD_QUERY_FILE_LIST:   u16 = 4;
const CMD_TRANSFER_FILE:     u16 = 5;
const CMD_DELETE_FILE:       u16 = 7;
// Read-only status queries
const CMD_QUERY_DEVICE_TIME:      u16 = 2;
const CMD_GET_SETTINGS:           u16 = 11;
const CMD_READ_CARD_INFO:         u16 = 16;
const CMD_GET_RECORDING_STATUS:   u16 = 29;
const CMD_GET_RECORDING_QUALITY:  u16 = 31;
const CMD_BLUETOOTH_STATUS:       u16 = 4099;
const CMD_GET_BATTERY_STATUS:     u16 = 4100;
const CMD_BT_GET_PAIRED_DEV_LIST: u16 = 4103;
const CMD_GET_AUDIO_INPUT_DEV:    u16 = 4106;

// Commands that change the device
const CMD_SET_DEVICE_TIME:        u16 = 3;
const CMD_SET_SETTINGS:           u16 = 12;
const CMD_RESTORE_FACTORY:        u16 = 19;
const CMD_SET_RECORDING_QUALITY:  u16 = 30;
const CMD_BLUETOOTH_CMD:          u16 = 4098;
const CMD_BT_SCAN:                u16 = 4101;
const CMD_BT_DEV_LIST:            u16 = 4102;
const CMD_BT_REMOVE_PAIRED_DEV:   u16 = 4104;

/// P1 firmware 1.4.6: from here "normal" recording quality is sent as 0, before as 2.
const P1_QUALITY_V2_FIRMWARE: u32 = 66566;

/// How long to wait for the reply to a command that changes something.
const COMMAND_TIMEOUT_MS: u64 = 5_000;
/// Scan duration requested from the device, as HiNotes does.
const BT_SCAN_SECONDS: u8 = 10;

/// How long to wait for the reply to a status query.
const STATUS_TIMEOUT_MS: u64 = 1_500;

// ─── Known VIDs / PIDs ────────────────────────────────────────────────────────
const VID_HIDOCK:  u16 = 0x10D6;
const VID_HIDOCK2: u16 = 0x388F;

fn is_hidock(vid: u16, pid: u16) -> bool {
    if vid == VID_HIDOCK {
        matches!(pid, 0xB00C | 0xB00D | 0xB00E | 0xB00F)
    } else if vid == VID_HIDOCK2 {
        matches!(pid, 0x0100 | 0x0101 | 0x0102 | 0x0103 | 0x0240)
    } else {
        false
    }
}

/// Check if any HiDock device is currently attached to the USB bus.
/// Returns Some((model, vid, pid)) if found, None otherwise.
/// This is a lightweight check that does NOT open the device.
pub fn find_hidock_device() -> Option<(String, u16, u16)> {
    let devices = rusb::devices().ok()?;
    for device in devices.iter() {
        if let Ok(desc) = device.device_descriptor() {
            let vid = desc.vendor_id();
            let pid = desc.product_id();
            if is_hidock(vid, pid) {
                return Some((pid_to_model(pid).to_string(), vid, pid));
            }
        }
    }
    None
}

fn pid_to_model(pid: u16) -> &'static str {
    match pid {
        0xB00C | 0x0100 | 0x0102 => "hidock-h1",
        0xB00D | 0x0101 | 0x0103 => "hidock-h1e",
        0xB00E | 0x0240           => "hidock-p1",
        0xB00F | 0x0241           => "hidock-p1:mini",
        _                         => "unknown",
    }
}

// ─── Public types ─────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsbDeviceInfo {
    pub sn: String,
    pub model: String,
    pub version_code: String,
    pub version_number: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileEntry {
    pub name: String,
    pub size: u32,
    pub signature: String,
    /// Recording length, worked out from the file's size and format version.
    pub duration_ms: u64,
}

/// Recording length in milliseconds. The device does not send a duration;
/// like HiNotes, it is derived from the size, using the byte rate that the
/// entry's format version implies (48 kHz WAV, 16 kHz WAV, MP3 and so on).
fn recording_duration_ms(version: u8, size: u32, name: &str) -> u64 {
    let size = size as u64;
    let lower = name.to_ascii_lowercase();
    // Older naming ("20250101120000REC1.wav") is 32 bytes per millisecond;
    // dated names ("2025Sep10-140630-Rec19.hda") hold four times as much time.
    let old_style = lower.len() > 17
        && lower.as_bytes()[..14].iter().all(u8::is_ascii_digit)
        && lower[14..].starts_with("rec")
        && lower.ends_with(".wav");
    let base = if old_style {
        size / 32
    } else if lower.ends_with(".hda") || lower.ends_with(".wav") {
        size / 32 * 4
    } else {
        0
    };
    let pcm = size.saturating_sub(44); // WAV data after its 44-byte header
    match version {
        1 => base * 2,
        2 => pcm / 96,
        3 => pcm / 192,
        5 => size / 12,
        6 => size / 16,
        7 => size / 10,
        8 => pcm / 32,
        9 => pcm / 64,
        10 => size.saturating_sub(126) * 1000 / 2077,
        _ => base,
    }
}

// ─── Device status types ──────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatteryStatus {
    /// "idle" (on battery), "charging" or "full".
    pub state: String,
    pub percent: u8,
    pub voltage_microvolts: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageInfo {
    pub used_mib: u32,
    pub capacity_mib: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingStatus {
    pub recording: bool,
    /// "recording" or "whisper" while recording.
    pub kind: Option<String>,
    pub file_name: Option<String>,
    pub duration_seconds: u16,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BluetoothStatus {
    /// "disconnected", "scanning", "connecting" or "connected".
    pub state: String,
    pub name: Option<String>,
    pub mac: Option<String>,
}

/// A device found by a Bluetooth scan.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NearbyDevice {
    pub name: String,
    pub mac: String,
    pub rssi: u8,
    /// True when the Bluetooth class says headset or microphone.
    pub audio: bool,
}

/// A device switch that can be turned on or off.
#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DeviceSwitch {
    AutoRecord,
    RecordOnVibe,
}

impl DeviceSwitch {
    /// Index of the switch's byte in the settings message.
    fn byte_index(self) -> usize {
        match self {
            DeviceSwitch::AutoRecord => 3,
            DeviceSwitch::RecordOnVibe => 19,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PairedDevice {
    pub name: String,
    pub mac: String,
}

/// The device's on/off switches. `None` where the firmware's reply is too
/// short to include that switch.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceSettings {
    pub auto_record: Option<bool>,
    pub auto_play: Option<bool>,
    pub notification: Option<bool>,
    pub bluetooth_tone: Option<bool>,
    pub record_on_vibe: Option<bool>,
}

/// Snapshot of everything the device reports about itself. Each field is
/// `None` when the device did not answer that query (older firmware, or a
/// model without the feature).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceStatus {
    pub battery: Option<BatteryStatus>,
    pub storage: Option<StorageInfo>,
    /// Device clock as "YYYY-MM-DD hh:mm:ss", in the device's local time.
    pub device_time: Option<String>,
    pub recording: Option<RecordingStatus>,
    /// "normal" or "high".
    pub recording_quality: Option<String>,
    pub bluetooth: Option<BluetoothStatus>,
    pub paired_devices: Option<Vec<PairedDevice>>,
    /// "bluetooth" (earphone mic) or "built-in".
    pub audio_input: Option<String>,
    pub settings: Option<DeviceSettings>,
}

fn be_u32(b: &[u8]) -> Option<u32> {
    Some(u32::from_be_bytes(b.get(..4)?.try_into().ok()?))
}

fn format_mac(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02X}")).collect::<Vec<_>>().join("-")
}

fn parse_battery(b: &[u8]) -> Option<BatteryStatus> {
    let state = match *b.first()? {
        0 => "idle",
        1 => "charging",
        _ => "full",
    };
    Some(BatteryStatus {
        state: state.to_string(),
        percent: *b.get(1)?,
        voltage_microvolts: be_u32(b.get(2..)?).unwrap_or(0),
    })
}

fn parse_storage(b: &[u8]) -> Option<StorageInfo> {
    // The first field is the free space, despite HiNotes naming it "used".
    let free_mib = be_u32(b)?;
    let capacity_mib = be_u32(b.get(4..)?)?;
    Some(StorageInfo { used_mib: capacity_mib.saturating_sub(free_mib), capacity_mib })
}

/// Seven BCD bytes `YYYYMMDDhhmmss`; all zero means the clock is not set.
fn parse_device_time(b: &[u8]) -> Option<String> {
    let d: String = b.get(..7)?.iter().map(|x| format!("{x:02x}")).collect();
    if d.chars().all(|c| c == '0') || !d.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    Some(format!(
        "{}-{}-{} {}:{}:{}",
        &d[0..4], &d[4..6], &d[6..8], &d[8..10], &d[10..12], &d[12..14]
    ))
}

fn parse_recording_status(b: &[u8]) -> RecordingStatus {
    let idle = RecordingStatus { recording: false, kind: None, file_name: None, duration_seconds: 0 };
    let (Some(&kind), Some(&name_len)) = (b.first(), b.get(1)) else { return idle };
    let name_end = 2 + name_len as usize;
    let Some(name) = b.get(2..name_end) else { return idle };
    let duration = b
        .get(name_end..name_end + 2)
        .map(|d| u16::from_be_bytes([d[0], d[1]]))
        .unwrap_or(0);
    RecordingStatus {
        recording: true,
        kind: Some(if kind == 0 { "recording" } else { "whisper" }.to_string()),
        file_name: Some(String::from_utf8_lossy(name).trim_end_matches('\0').to_string()),
        duration_seconds: duration,
    }
}

fn parse_bluetooth_status(b: &[u8]) -> BluetoothStatus {
    let simple = |state: &str| BluetoothStatus { state: state.to_string(), name: None, mac: None };
    match b.first() {
        None | Some(1) => simple("disconnected"),
        Some(2) => simple("scanning"),
        Some(3) => simple("connecting"),
        Some(_) => {
            let name_len = b.get(1..3).map(|l| u16::from_be_bytes([l[0], l[1]]) as usize).unwrap_or(0);
            let name = b.get(3..3 + name_len).map(|n| String::from_utf8_lossy(n).to_string());
            let mac = b.get(3 + name_len..9 + name_len).map(format_mac);
            BluetoothStatus { state: "connected".to_string(), name, mac }
        }
    }
}

/// One switch per 4-byte slot, in the slot's last byte: 1 = on, 2 = off.
/// The Bluetooth tone is the exception: 1 means off.
fn parse_settings(b: &[u8]) -> DeviceSettings {
    let on = |i: usize| b.get(i).map(|&v| v == 1);
    DeviceSettings {
        auto_record: on(3),
        auto_play: on(7),
        notification: on(11),
        bluetooth_tone: b.get(15).map(|&v| v != 1),
        record_on_vibe: on(19),
    }
}

/// "DA-20-17-A6-FD-60" to its six bytes.
fn parse_mac(mac: &str) -> Result<[u8; 6], String> {
    let parts: Vec<&str> = mac.split('-').collect();
    let bytes: Option<Vec<u8>> = parts.iter().map(|p| u8::from_str_radix(p, 16).ok()).collect();
    bytes
        .and_then(|b| <[u8; 6]>::try_from(b).ok())
        .ok_or_else(|| format!("Invalid Bluetooth address: {mac}"))
}

/// u16 count, then per device: u16 name length, name, 6-byte MAC, 1-byte
/// RSSI, 3-byte class of device.
fn parse_scan_results(b: &[u8]) -> Vec<NearbyDevice> {
    let mut out = Vec::new();
    let Some(count) = b.get(..2).map(|c| u16::from_be_bytes([c[0], c[1]])) else { return out };
    let mut pos = 2;
    for _ in 0..count {
        let Some(len) = b.get(pos..pos + 2).map(|l| u16::from_be_bytes([l[0], l[1]]) as usize) else { break };
        pos += 2;
        let (Some(name), Some(rest)) = (b.get(pos..pos + len), b.get(pos + len..pos + len + 10)) else { break };
        pos += len + 10;
        let class = u32::from_be_bytes([0, rest[7], rest[8], rest[9]]);
        let name = String::from_utf8_lossy(name).trim().to_string();
        if !name.is_empty() {
            out.push(NearbyDevice {
                name,
                mac: format_mac(&rest[..6]),
                rssi: rest[6],
                // Major device class 4 is audio/video.
                audio: (class & 0x1F00) >> 8 == 4,
            });
        }
    }
    out
}

/// A local date and time as the seven BCD bytes `YYYYMMDDhhmmss`.
fn bcd_time(digits: &str) -> Result<Vec<u8>, String> {
    if digits.len() != 14 || !digits.chars().all(|c| c.is_ascii_digit()) {
        return Err(format!("Invalid time: {digits}"));
    }
    Ok(digits
        .as_bytes()
        .chunks(2)
        .map(|pair| ((pair[0] - b'0') << 4) | (pair[1] - b'0'))
        .collect())
}

/// u16 count, then per device: u16 name length, name, 6-byte MAC, 1-byte sequence.
fn parse_paired_devices(b: &[u8]) -> Vec<PairedDevice> {
    let mut out = Vec::new();
    let Some(count) = b.get(..2).map(|c| u16::from_be_bytes([c[0], c[1]])) else { return out };
    let mut pos = 2;
    for _ in 0..count {
        let Some(len) = b.get(pos..pos + 2).map(|l| u16::from_be_bytes([l[0], l[1]]) as usize) else { break };
        pos += 2;
        let (Some(name), Some(mac)) = (b.get(pos..pos + len), b.get(pos + len..pos + len + 6)) else { break };
        pos += len + 7;
        let name = String::from_utf8_lossy(name).to_string();
        // Empty slots are padded with 'U' (0x55).
        if !name.is_empty() && !name.chars().all(|c| c == 'U') {
            out.push(PairedDevice { name, mac: format_mac(mac) });
        }
    }
    out
}

// ─── Packet encoding ──────────────────────────────────────────────────────────

fn encode_packet(cmd: u16, seq: u32, body: &[u8]) -> Vec<u8> {
    let mut pkt = Vec::with_capacity(12 + body.len());
    pkt.push(0x12);
    pkt.push(0x34);
    pkt.push((cmd >> 8) as u8);
    pkt.push(cmd as u8);
    pkt.push((seq >> 24) as u8);
    pkt.push((seq >> 16) as u8);
    pkt.push((seq >> 8) as u8);
    pkt.push(seq as u8);
    let len = body.len() as u32;
    pkt.push((len >> 24) as u8);
    pkt.push((len >> 16) as u8);
    pkt.push((len >> 8) as u8);
    pkt.push(len as u8);
    pkt.extend_from_slice(body);
    pkt
}

// ─── Packet decoding ──────────────────────────────────────────────────────────

struct Packet {
    id: u16,
    body: Vec<u8>,
}

fn try_parse(buf: &[u8]) -> Option<(Packet, usize)> {
    if buf.len() < 12 {
        return None;
    }
    if buf[0] != 0x12 || buf[1] != 0x34 {
        return None;
    }
    let id = ((buf[2] as u16) << 8) | buf[3] as u16;
    let raw = ((buf[8]  as u32) << 24)
            | ((buf[9]  as u32) << 16)
            | ((buf[10] as u32) << 8)
            |  (buf[11] as u32);
    let padding  = ((raw >> 24) & 0xFF) as usize;
    let body_len = (raw & 0x00FF_FFFF) as usize;
    let total    = 12 + body_len + padding;
    if buf.len() < total {
        return None;
    }
    Some((Packet { id, body: buf[12..12 + body_len].to_vec() }, total))
}

// ─── USB session ──────────────────────────────────────────────────────────────

pub struct UsbSession {
    handle: rusb::DeviceHandle<rusb::GlobalContext>,
    seq:    u32,
    rx_buf: Vec<u8>,
    pub model: String,
}

impl UsbSession {
    /// Find and open a HiDock device.
    ///
    /// Uses a patched libusb that calls IOUSBInterfaceOpenSeize on macOS,
    /// which forcefully takes the interface from accessoryd (MFi daemon).
    pub fn open() -> Result<Self, String> {
        let devices = rusb::devices().map_err(|e| e.to_string())?;

        for device in devices.iter() {
            let desc = match device.device_descriptor() {
                Ok(d)  => d,
                Err(_) => continue,
            };
            let vid = desc.vendor_id();
            let pid = desc.product_id();
            if !is_hidock(vid, pid) {
                continue;
            }

            let model = pid_to_model(pid).to_string();

            let handle = device
                .open()
                .map_err(|e| format!("USB_OPEN_FAILED: device.open() returned: {e}"))?;

            // Enumerate interfaces to find the one with bulk IN+OUT endpoints.
            let config_desc = device.active_config_descriptor()
                .map_err(|e| format!("USB_CONFIG_FAILED: {e}"))?;

            let mut data_iface: Option<u8> = None;
            let mut iface_debug = Vec::new();

            for iface in config_desc.interfaces() {
                for idesc in iface.descriptors() {
                    let num = idesc.interface_number();
                    let eps: Vec<String> = idesc.endpoint_descriptors()
                        .map(|ep| format!("0x{:02x}({:?})", ep.address(), ep.transfer_type()))
                        .collect();
                    iface_debug.push(format!(
                        "iface{}:class={},sub={},proto={},eps=[{}]",
                        num, idesc.class_code(), idesc.sub_class_code(),
                        idesc.protocol_code(), eps.join(",")
                    ));

                    let has_bulk_in = idesc.endpoint_descriptors()
                        .any(|ep| ep.address() == EP_IN && matches!(ep.transfer_type(), rusb::TransferType::Bulk));
                    let has_bulk_out = idesc.endpoint_descriptors()
                        .any(|ep| ep.address() == EP_OUT && matches!(ep.transfer_type(), rusb::TransferType::Bulk));

                    if has_bulk_in && has_bulk_out && data_iface.is_none() {
                        data_iface = Some(num);
                    }
                }
            }

            let target_iface = data_iface.unwrap_or(0);

            // On Linux, detach any kernel driver first
            #[cfg(not(target_os = "macos"))]
            let _ = handle.detach_kernel_driver(target_iface);

            // On macOS, our patched libusb uses USBInterfaceOpenSeize
            // which forcefully takes the interface from accessoryd.
            handle.claim_interface(target_iface).map_err(|e| {
                // Check ioreg for the process holding the interface
                let owner = find_usb_exclusive_owner(vid, pid);
                let hint = if let Some(ref proc) = owner {
                    format!(" The USB interface is held by \"{proc}\". Close that app and retry.")
                } else {
                    String::new()
                };
                format!(
                    "USB_CLAIM_FAILED: claim_interface({target_iface}) returned: {e}.{hint} \
                     Device interfaces: [{}]",
                    iface_debug.join("; ")
                )
            })?;

            let _ = handle.set_alternate_setting(target_iface, 0);

            return Ok(Self { handle, seq: 0, rx_buf: Vec::new(), model });
        }

        Err("HiDock device not found. Make sure it is connected via USB.".to_string())
    }

    fn next_seq(&mut self) -> u32 {
        let s = self.seq;
        self.seq = self.seq.wrapping_add(1);
        s
    }

    fn write_packet(&mut self, cmd: u16, seq: u32, body: &[u8]) -> Result<(), String> {
        let pkt = encode_packet(cmd, seq, body);
        self.handle
            .write_bulk(EP_OUT, &pkt, Duration::from_secs(10))
            .map_err(|e| format!("USB write error: {e}"))?;
        Ok(())
    }

    /// Single bulk IN read appending to rx_buf. Returns true if bytes arrived.
    fn read_chunk(&mut self, timeout_ms: u64) -> Result<bool, String> {
        let mut tmp = vec![0u8; 65536];
        match self.handle.read_bulk(EP_IN, &mut tmp, Duration::from_millis(timeout_ms)) {
            Ok(n) if n > 0 => {
                self.rx_buf.extend_from_slice(&tmp[..n]);
                Ok(true)
            }
            Ok(_)                     => Ok(false),
            Err(rusb::Error::Timeout) => Ok(false),
            Err(e)                    => Err(format!("USB read error: {e}")),
        }
    }

    fn recv_packet(&mut self, timeout_ms: u64) -> Result<Packet, String> {
        let deadline = Instant::now() + Duration::from_millis(timeout_ms);
        loop {
            if let Some((pkt, consumed)) = try_parse(&self.rx_buf) {
                self.rx_buf.drain(..consumed);
                return Ok(pkt);
            }
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Err("USB receive timeout".to_string());
            }
            self.read_chunk(left.as_millis().min(200) as u64)?;
        }
    }

    fn transact(&mut self, cmd: u16, body: &[u8], timeout_ms: u64) -> Result<Packet, String> {
        let seq = self.next_seq();
        self.write_packet(cmd, seq, body)?;
        self.recv_packet(timeout_ms)
    }

    /// Send a command and wait for the reply that carries the same command
    /// ID, discarding any other packet that arrives first (for example a
    /// late reply to an earlier query that timed out).
    fn request(&mut self, cmd: u16, body: &[u8], timeout_ms: u64) -> Result<Vec<u8>, String> {
        let seq = self.next_seq();
        self.write_packet(cmd, seq, body)?;
        let deadline = Instant::now() + Duration::from_millis(timeout_ms);
        loop {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Err(format!("No reply to command {cmd}"));
            }
            let pkt = self.recv_packet(left.as_millis() as u64)?;
            if pkt.id == cmd {
                return Ok(pkt.body);
            }
        }
    }

    /// Send a command whose reply is a single result byte (0 = success).
    fn command(&mut self, cmd: u16, body: &[u8], timeout_ms: u64, what: &str) -> Result<(), String> {
        let reply = self.request(cmd, body, timeout_ms)?;
        match reply.first() {
            Some(0) => Ok(()),
            _ => Err(format!("The device refused to {what}")),
        }
    }

    // ── Commands that change the device ──────────────────────────────────────

    /// Set the device clock. `digits` is local time as `YYYYMMDDhhmmss`.
    pub fn set_time(&mut self, digits: &str) -> Result<(), String> {
        let body = bcd_time(digits)?;
        self.command(CMD_SET_DEVICE_TIME, &body, COMMAND_TIMEOUT_MS, "set the clock")
    }

    /// Turn one of the device's switches on or off.
    pub fn set_switch(&mut self, switch: DeviceSwitch, on: bool) -> Result<(), String> {
        let mut body = vec![0u8; switch.byte_index() + 1];
        body[switch.byte_index()] = if on { 1 } else { 2 };
        self.command(CMD_SET_SETTINGS, &body, COMMAND_TIMEOUT_MS, "change the setting")
    }

    /// Switch between high and normal recording quality. `firmware` is the
    /// device's version number, which decides how "normal" is encoded.
    pub fn set_recording_quality(&mut self, high: bool, firmware: u32) -> Result<(), String> {
        let value = if high {
            1
        } else if self.model == "hidock-p1" && firmware < P1_QUALITY_V2_FIRMWARE {
            2
        } else {
            0
        };
        self.command(
            CMD_SET_RECORDING_QUALITY,
            &[0, 0, 0, value],
            COMMAND_TIMEOUT_MS,
            "change the recording quality",
        )
    }

    /// Run one Bluetooth scan cycle (about six seconds) and return what the
    /// device found. Mirrors the cycle HiNotes runs: scan, stop, read results.
    pub fn bluetooth_scan(&mut self) -> Result<Vec<NearbyDevice>, String> {
        self.command(CMD_BT_SCAN, &[1, BT_SCAN_SECONDS], COMMAND_TIMEOUT_MS, "start a Bluetooth scan")?;
        std::thread::sleep(Duration::from_secs(5));
        // A failed stop is not fatal: the scan also ends by itself.
        let _ = self.command(CMD_BT_SCAN, &[0, 0], COMMAND_TIMEOUT_MS, "stop the Bluetooth scan");
        std::thread::sleep(Duration::from_millis(500));
        let reply = self.request(CMD_BT_DEV_LIST, &[], COMMAND_TIMEOUT_MS)?;
        Ok(parse_scan_results(&reply))
    }

    /// Stop a Bluetooth scan that may still be running.
    pub fn bluetooth_stop_scan(&mut self) -> Result<(), String> {
        self.command(CMD_BT_SCAN, &[0, 0], COMMAND_TIMEOUT_MS, "stop the Bluetooth scan")
    }

    /// Connect to a Bluetooth device and wait (up to 30 s) for the link.
    /// `paired` selects a reconnect to a remembered device.
    pub fn bluetooth_connect(&mut self, mac: &str, paired: bool) -> Result<BluetoothStatus, String> {
        let mut body = vec![if paired { 3 } else { 0 }];
        body.extend_from_slice(&parse_mac(mac)?);
        self.command(CMD_BLUETOOTH_CMD, &body, COMMAND_TIMEOUT_MS, "connect")?;

        let deadline = Instant::now() + Duration::from_secs(30);
        loop {
            std::thread::sleep(Duration::from_secs(1));
            let status = self
                .request(CMD_BLUETOOTH_STATUS, &[], STATUS_TIMEOUT_MS)
                .map(|b| parse_bluetooth_status(&b))?;
            if status.state == "connected" {
                return Ok(status);
            }
            if Instant::now() >= deadline {
                return Err("The device did not connect within 30 seconds".to_string());
            }
        }
    }

    pub fn bluetooth_disconnect(&mut self) -> Result<(), String> {
        self.command(CMD_BLUETOOTH_CMD, &[1], COMMAND_TIMEOUT_MS, "disconnect")
    }

    /// Forget every paired Bluetooth device.
    pub fn bluetooth_clear_paired(&mut self) -> Result<(), String> {
        self.command(CMD_BT_REMOVE_PAIRED_DEV, &[0], COMMAND_TIMEOUT_MS, "clear the paired devices")
    }

    /// Erase all recordings and restore the device's default settings.
    pub fn factory_reset(&mut self) -> Result<(), String> {
        self.command(CMD_RESTORE_FACTORY, &[1, 2, 3, 4], 60_000, "reset")
    }

    // ── Protocol commands ────────────────────────────────────────────────────

    /// Read the device's status: battery, storage, clock, recording state,
    /// recording quality, Bluetooth and audio input. Read-only. Fails only
    /// when the device answers none of the queries.
    pub fn get_status(&mut self) -> Result<DeviceStatus, String> {
        let mut ask = |cmd: u16| self.request(cmd, &[], STATUS_TIMEOUT_MS).ok();

        let status = DeviceStatus {
            battery: ask(CMD_GET_BATTERY_STATUS).and_then(|b| parse_battery(&b)),
            storage: ask(CMD_READ_CARD_INFO).and_then(|b| parse_storage(&b)),
            device_time: ask(CMD_QUERY_DEVICE_TIME).and_then(|b| parse_device_time(&b)),
            recording: ask(CMD_GET_RECORDING_STATUS).map(|b| parse_recording_status(&b)),
            recording_quality: ask(CMD_GET_RECORDING_QUALITY)
                .and_then(|b| be_u32(&b))
                .map(|q| if q == 0 || q == 2 { "normal" } else { "high" }.to_string()),
            bluetooth: ask(CMD_BLUETOOTH_STATUS).map(|b| parse_bluetooth_status(&b)),
            paired_devices: ask(CMD_BT_GET_PAIRED_DEV_LIST).map(|b| parse_paired_devices(&b)),
            audio_input: ask(CMD_GET_AUDIO_INPUT_DEV)
                .and_then(|b| be_u32(&b))
                .map(|d| if d == 0 { "bluetooth" } else { "built-in" }.to_string()),
            settings: ask(CMD_GET_SETTINGS).filter(|b| b.len() >= 4).map(|b| parse_settings(&b)),
        };

        let answered = status.battery.is_some()
            || status.storage.is_some()
            || status.device_time.is_some()
            || status.recording.is_some()
            || status.bluetooth.is_some();
        if answered {
            Ok(status)
        } else {
            Err("The device did not answer any status query".to_string())
        }
    }

    /// Send one command and return the reply's command ID and body. For
    /// exploring device commands that do not have a typed wrapper yet.
    pub fn query(&mut self, cmd: u16, body: &[u8], timeout_ms: u64) -> Result<(u16, Vec<u8>), String> {
        // Matched on command ID, so a stale reply left over from an earlier
        // session is not mistaken for this one.
        let reply = self.request(cmd, body, timeout_ms)?;
        Ok((cmd, reply))
    }

    pub fn get_device_info(&mut self) -> Result<UsbDeviceInfo, String> {
        let pkt = self.transact(CMD_QUERY_DEVICE_INFO, &[], 5_000)?;
        eprintln!("[USB DEBUG] device_info: cmd={}, body_len={}, hex={:02x?}",
            pkt.id, pkt.body.len(), &pkt.body[..pkt.body.len().min(40)]);
        if pkt.body.len() < 4 {
            return Err(format!("device info response too short: {} bytes", pkt.body.len()));
        }
        let version_number = ((pkt.body[0] as u32) << 24)
            | ((pkt.body[1] as u32) << 16)
            | ((pkt.body[2] as u32) << 8)
            |  (pkt.body[3] as u32);
        let version_code = format!("{}.{}.{}", pkt.body[1], pkt.body[2], pkt.body[3]);
        let sn = if pkt.body.len() > 4 {
            String::from_utf8_lossy(&pkt.body[4..])
                .trim_end_matches('\0')
                .to_string()
        } else {
            String::new()
        };
        eprintln!("[USB DEBUG] device_info parsed: sn={:?}, version={}", sn, version_code);
        Ok(UsbDeviceInfo { sn, model: self.model.clone(), version_code, version_number })
    }

    pub fn list_files(&mut self) -> Result<Vec<FileEntry>, String> {
        let count_pkt = self.transact(CMD_QUERY_FILE_COUNT, &[], 5_000)?;
        eprintln!("[USB DEBUG] file_count: cmd={}, body_len={}, hex={:02x?}",
            count_pkt.id, count_pkt.body.len(), &count_pkt.body[..count_pkt.body.len().min(20)]);
        let max_count = if count_pkt.body.len() >= 4 {
            ((count_pkt.body[0] as usize) << 24)
                | ((count_pkt.body[1] as usize) << 16)
                | ((count_pkt.body[2] as usize) << 8)
                |  (count_pkt.body[3] as usize)
        } else {
            usize::MAX
        };
        eprintln!("[USB DEBUG] file_count parsed: max_count={}", max_count);

        if max_count == 0 {
            return Ok(Vec::new());
        }

        let seq = self.next_seq();
        self.write_packet(CMD_QUERY_FILE_LIST, seq, &[])?;
        let mut raw: Vec<u8> = Vec::new();
        let mut got_data = false;
        loop {
            // Use a short timeout after receiving data — the device may not
            // send an empty terminator packet after the last chunk.
            let timeout = if got_data { 1_000 } else { 10_000 };
            match self.recv_packet(timeout) {
                Ok(pkt) => {
                    eprintln!("[USB DEBUG] file_list pkt: cmd={}, body_len={}", pkt.id, pkt.body.len());
                    if pkt.id != CMD_QUERY_FILE_LIST { continue; }
                    if pkt.body.is_empty() { break; }
                    raw.extend_from_slice(&pkt.body);
                    got_data = true;
                }
                Err(_) if got_data => {
                    eprintln!("[USB DEBUG] file_list: no terminator, using {} bytes received", raw.len());
                    break;
                }
                Err(e) => return Err(e),
            }
        }
        eprintln!("[USB DEBUG] file_list total raw bytes: {}", raw.len());

        parse_file_list(&raw, max_count)
    }

    pub fn get_file(&mut self, name: &str, length: u32) -> Result<Vec<u8>, String> {
        eprintln!("[USB DEBUG] get_file: name={:?} length={}", name, length);

        // Step 1: Send TRANSFER_FILE (cmd 5) with just the filename.
        let ack = self.transact(CMD_TRANSFER_FILE, name.as_bytes(), 10_000)?;
        eprintln!(
            "[USB DEBUG] get_file ack: cmd={}, body_len={}",
            ack.id, ack.body.len()
        );

        let mut data: Vec<u8> = Vec::with_capacity(length as usize);
        // Include ack body if it contains data (first chunk)
        if !ack.body.is_empty() {
            data.extend_from_slice(&ack.body);
        }

        // Step 2: The device streams the rest of the file as CMD 5 packets on
        // its own. Do NOT send GET_FILE_BLOCK here: the stream does not need
        // it, and the stray command leaves the device unresponsive to the
        // first command of the next session (5 s receive timeout).
        let mut req_count: u32 = 0;
        while data.len() < length as usize {
            let pkt = self.recv_packet(10_000).map_err(|e| {
                format!("{e} after {} of {} bytes of {name}", data.len(), length)
            })?;
            req_count += 1;
            if pkt.id != CMD_TRANSFER_FILE {
                eprintln!("[USB DEBUG] get_file: skipping cmd={} len={}", pkt.id, pkt.body.len());
                continue;
            }
            data.extend_from_slice(&pkt.body);
        }

        eprintln!(
            "[USB DEBUG] get_file done: {} batches, {} bytes (expected {})",
            req_count, data.len(), length
        );
        Ok(data)
    }

    pub fn delete_file(&mut self, name: &str) -> Result<String, String> {
        self.transact(CMD_DELETE_FILE, name.as_bytes(), 10_000)?;
        Ok("ok".to_string())
    }
}

// ─── File list parser ─────────────────────────────────────────────────────────

fn parse_file_list(data: &[u8], max_count: usize) -> Result<Vec<FileEntry>, String> {
    let mut pos = 0;

    // Optional 0xFF FF header + 4-byte total count
    if data.len() >= 6 && data[0] == 0xFF && data[1] == 0xFF {
        pos += 6;
    }

    let mut files = Vec::new();
    while pos < data.len() && files.len() < max_count {
        if pos + 4 > data.len() { break; }
        let version = data[pos];
        let name_len = ((data[pos + 1] as usize) << 16)
                     | ((data[pos + 2] as usize) << 8)
                     |  (data[pos + 3] as usize);
        pos += 4;

        if name_len == 0 || pos + name_len > data.len() { break; }
        let name = String::from_utf8_lossy(&data[pos..pos + name_len]).to_string();
        pos += name_len;

        if pos + 4 > data.len() { break; }
        let size = ((data[pos]     as u32) << 24)
                 | ((data[pos + 1] as u32) << 16)
                 | ((data[pos + 2] as u32) << 8)
                 |  (data[pos + 3] as u32);
        pos += 4;

        pos += 6; // 6 unknown bytes
        if pos > data.len() { break; }

        if pos + 16 > data.len() { break; }
        let signature = data[pos..pos + 16]
            .iter()
            .map(|b| format!("{:02x}", b))
            .collect::<String>();
        pos += 16;

        // Strip trailing null bytes from device filenames
        let name = name.trim_end_matches('\0').to_string();

        if files.len() < 3 {
            eprintln!("[USB DEBUG] file[{}]: name={:?} size={} sig={}", files.len(), name, size, signature);
        }
        let duration_ms = recording_duration_ms(version, size, &name);
        files.push(FileEntry { name, size, signature, duration_ms });
    }

    Ok(files)
}
