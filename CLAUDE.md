# Dock Notes — Development Context

## What This Is
Local-first Tauri v2 + React desktop app for the **HiDock P1** voice recorder. Imports recordings from the device via USB, stores them locally, and manages transcription/summarization.

## Architecture
- **Frontend**: React + TypeScript + Tailwind + shadcn/ui, Vite bundler
- **Backend**: Tauri v2, Rust, SQLite (via tauri-plugin-sql)
- **USB**: Custom binary protocol ("Jensen protocol") reverse-engineered from HiNotes web app

## UI Guidelines
- **Use shadcn/ui components only** for all UI elements (Button, Card, Dialog, Switch, Select, Input, Badge, etc.). Do not use custom/hand-rolled UI primitives.
- Theme: MP020 palette (Bright Sandstone, Red Gravy, Web Cobblestone, Dusty Cotton, Otan Red, Midnight Smoke)
- Gradient accents: Red Gravy -> Otan Red for buttons/accents. Use `btn-gradient` CSS class or `variant="gradient"` on Button.
- Dark mode: CSS class strategy (`darkMode: "class"`), toggled via `themeStore`
- Reference mockup: `docs/mockup-fieldnote-app.jsx`

## Jensen USB Protocol
Reverse-engineered from `https://hinotes.hidock.com/chunks/jensen.0f31d61a.js` (3.9MB JS bundle). Internal name is "Jensen".

### Wire Format
Both directions use the same packet structure:
```
[0x12, 0x34]          2 bytes  magic
[cmd_hi, cmd_lo]      2 bytes  command ID (big-endian u16)
[s3,s2,s1,s0]         4 bytes  sequence number (big-endian u32)
[l3,l2,l1,l0]         4 bytes  high byte = padding count, low 3 bytes = body length
[...body]             N bytes  payload
[...padding]          P bytes  (P = high byte of length field)
```

### USB Setup (from WebUSB JS)
1. `selectConfiguration(1)`
2. `claimInterface(0)`
3. `selectAlternateInterface(0, 0)`
- Bulk OUT endpoint: 0x01
- Bulk IN endpoint: 0x82

### Command IDs
Implemented in `usb.rs`: QUERY_DEVICE_INFO = 1, QUERY_FILE_LIST = 4, TRANSFER_FILE = 5, QUERY_FILE_COUNT = 6, DELETE_FILE = 7, plus the read-only status queries 2, 11, 16, 29, 31, 4099, 4100, 4103 and 4106 (`UsbSession::get_status`). Also implemented and tested on a P1: 3 (set time), 12 (auto-record and record-on-vibe switches), 30 (quality), 4101/4102 (scan). 4098 reconnect to a paired device also works (connected to earphones from the BlueCatch dialog). Implemented but not yet run on a device: 4098 disconnect, 4104 clear paired, 19 factory reset. Diagnostic: `cargo run --example usb_control`.
GET_FILE_BLOCK = 13 is not used: after TRANSFER_FILE the device streams the whole file as CMD 5 packets; sending 13 mid-download makes the next session's first command time out.

### Commands not yet implemented
From the HiNotes web app script (`/assets/js/index-*.js`, 29 Nov 2026) and a live WebUSB capture on a P1 with firmware 1.4.7. All integers big-endian; an empty request body unless noted. "ok/fail" replies are one byte, 0 = success.

| ID | Name | Request body | Reply body |
|---|---|---|---|
| 2 | QUERY_DEVICE_TIME | | 7 bytes BCD `YYYYMMDDhhmmss` (all zero = unknown) |
| 3 | SET_DEVICE_TIME | 7 bytes BCD | ok/fail. HiNotes sets the clock on every connect |
| 11 | GET_SETTINGS | | byte 3 autoRecord (1 = on), 7 autoPlay, 11 notification, 15 bluetoothTone (1 = off), 19 recordOnVibe. Seen on the P1: 20 bytes, every slot `02` (injecting it into a live HiNotes session got no reply) |
| 12 | SET_SETTINGS | zero-filled up to the same byte index, then 1 = on / 2 = off (bluetoothTone: 2 = on / 1 = off) | ok/fail |
| 16 | READ_CARD_INFO | | u32 free, u32 capacity (MiB), u32 status. Seen: 51136 / 59648 / 0x900. HiNotes names the first field "used", but capacity minus it matched the total size of the recordings |
| 17 | FORMAT_CARD | `01 02 03 04` | ok/fail. Destructive |
| 18 | GET_RECORDING_FILE | | file name being recorded, empty when idle |
| 19 | RESTORE_FACTORY_SETTINGS | `01 02 03 04` | ok/fail. Destructive |
| 20 | SCHEDULE_INFO | per meeting: 8-byte start, 8-byte end, 2 zero bytes, 34 bytes of shortcut key codes | ok/fail |
| 28 | SEND_KEY_CODE | 2 bytes. `02 03` = stop recording; `01 04` used around live sessions (meaning unconfirmed) | ok/fail |
| 29 | GET_RECORDING_STATUS | | empty when idle; else type (0 recording, else whisper), name length + name, u16 duration, sample count + level samples |
| 30 | SET_RECORDING_QUALITY | `00 00 00 q`: 1 = high, 0 = normal (2 on P1 firmware below 1.4.6) | ok/fail. The P1 applies it several seconds later; until then command 31 still returns the old value. Normal reads back as 2 |
| 31 | GET_RECORDING_QUALITY | | u32: 0 or 2 = normal, else high. Seen: 1 |
| 32 / 33 / 34 | REALTIME read setting / control / transfer | control: `00 00 00 op 00 00 00 arg`, op 1 start, 2 pause, 0 stop | transfer: u32 rest, u32 muted, audio data |
| 4097 | BLUETOOTH_SCAN | | u16 count, then per device u16 name length, name, 6-byte MAC |
| 4098 | BLUETOOTH_CMD | `00` + MAC connect, `01` disconnect, `03` + MAC reconnect | ok/fail |
| 4099 | BLUETOOTH_STATUS | | byte 0: 1 disconnected, 2 scanning, 3 connecting, else connected + u16 name length, name, MAC |
| 4100 | GET_BATTERY_STATUS | | status (0 idle, 1 charging, 2 full), percent, u32 voltage in microvolts. Seen: `02 64 00403198` |
| 4101 | BT_SCAN | `01 n` start, `00 00` stop | ok/fail. The P1 refuses to start a scan while earphones are connected |
| 4102 | BT_DEV_LIST | | scan results with RSSI and class of device |
| 4103 | BT_GET_PAIRED_DEV_LIST | | u16 count, then u16 name length, name, 6-byte MAC, 1-byte sequence |
| 4104 | BT_REMOVE_PAIRED_DEV | `00` | ok/fail |
| 4105 / 4106 | SET / GET_AUDIO_INPUT_DEV | set: `00 00 00 d` | get: u32, 0 = Bluetooth mic, else built-in mic |
| 8, 9, 22-25 | Firmware, tone and UAC updates | | Leave to HiNotes |
| 61451 | FACTORY_RESET | | Destructive |

HiNotes polls once a second while connected: 29, 6, 4099, 4106; battery (4100) about every 10 s; card info every 5 min.
Diagnostic for read-only queries: `cargo run --example usb_query` from `src-tauri/`.

### Device Info Response
- Bytes 0-3: u32 BE version number (display as bytes[1].bytes[2].bytes[3])
- Bytes 4-19: serial number ASCII (null-terminated)

### File List Response
Multi-packet: device sends multiple packets for CMD 4; empty body = end.
Optional 0xFF 0xFF header + 4-byte count at start.
Per file: 1 byte version + 3 bytes name_len + N bytes filename + 4 bytes size + 6 bytes unknown + 16 bytes MD5.

### Known VIDs/PIDs
- VID 0x10D6: PIDs 0xB00C (H1), 0xB00D (H1E), 0xB00E (P1), 0xB00F (P1 Mini)
- VID 0x388F: PIDs 0x0100-0x0103, 0x0240

## USB Access on macOS (resolved)
Native connect works on macOS 15 (verified 28 Nov 2026: open, device info, 141-file list).
- The vendored `libusb1-sys` patch (`USBInterfaceOpenSeize`) takes interface 0 from `accessoryd`, which attaches to the P1 as `iAPAuthenticator` but is not an exclusive owner.
- The device is single-owner. If HiNotes in Chrome (or any other app) has claimed it, `claim_interface(0)` fails with `USB_CLAIM_FAILED … held by "Google Chrome"` and the seize is refused. Disconnect in HiNotes or close that tab; HiNotes fails the same way when Fieldnote holds the device.
- Check the owner via `UsbExclusiveOwner` in the `ioreg` output below.
- Diagnostic: `cargo run --example usb_probe` from `src-tauri/` (set `LIBUSB_DEBUG=3` for libusb logs).

### Useful debug command
```bash
ioreg -p IOUSB -l -n "HiDock*"
system_profiler SPUSBDataType | grep -A20 "HiDock"
```

## Key Files
- `src-tauri/src/usb.rs` — Jensen protocol implementation (rusb-based, synchronous)
- `src-tauri/src/commands.rs` — Tauri commands (USB ops wrapped in spawn_blocking)
- `src-tauri/src/lib.rs` — Tauri app setup, command registration
- `src-tauri/entitlements.plist` — macOS USB entitlement
- `src/pages/DevicePage.tsx` — Device connection UI, file listing, import flow
- `src/pages/SettingsPage.tsx` — App settings
- `src/lib/db.ts` — SQLite database operations
- `src/stores/notesStore.ts` — Zustand store for notes

## Build
```bash
npm run tauri dev     # development
npm run tauri build   # production
npx tsc --noEmit      # typecheck frontend
cargo check           # typecheck backend (run from src-tauri/)
```

## Dependencies
- Rust: rusb 0.9, md5 0.7, serde, tokio, tauri 2
- System: `brew install libusb` (for rusb)
- Node: React 18, Tailwind, Vite
