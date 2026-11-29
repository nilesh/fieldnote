import { useThemeStore } from "@/stores/themeStore";

// Mirrors `DeviceStatus` in src-tauri/src/usb.rs. A field is null when the
// device did not answer that query.
export interface DeviceStatus {
  battery: { state: "idle" | "charging" | "full"; percent: number } | null;
  storage: { usedMib: number; capacityMib: number } | null;
  deviceTime: string | null;
  recording: {
    recording: boolean;
    kind: "recording" | "whisper" | null;
    fileName: string | null;
    durationSeconds: number;
  } | null;
  recordingQuality: "normal" | "high" | null;
  bluetooth: {
    state: "disconnected" | "scanning" | "connecting" | "connected";
    name: string | null;
  } | null;
  pairedDevices: { name: string; mac: string }[] | null;
  audioInput: "bluetooth" | "built-in" | null;
  settings: {
    autoRecord: boolean | null;
    autoPlay: boolean | null;
    notification: boolean | null;
    bluetoothTone: boolean | null;
    recordOnVibe: boolean | null;
  } | null;
}

function formatGb(mib: number): string {
  return `${(mib / 1024).toFixed(1)} GB`;
}

function formatClock(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

/** How far the device clock is from this Mac's, in words. */
function clockDrift(deviceTime: string): string {
  const device = new Date(deviceTime.replace(" ", "T")).getTime();
  const seconds = Math.round(Math.abs(device - Date.now()) / 1000);
  if (Number.isNaN(seconds)) return "Unknown";
  if (seconds < 60) return "In sync";
  if (seconds < 3600) return `Off by ${Math.round(seconds / 60)} min`;
  if (seconds < 86_400) return `Off by ${Math.round(seconds / 3600)} h`;
  return `Off by ${Math.round(seconds / 86_400)} days`;
}

function batteryText(b: NonNullable<DeviceStatus["battery"]>): string {
  const state = b.state === "charging" ? "Charging" : b.state === "full" ? "Full" : "On battery";
  return `${b.percent}% · ${state}`;
}

function recordingText(r: NonNullable<DeviceStatus["recording"]>): string {
  if (!r.recording) return "Idle";
  const kind = r.kind === "whisper" ? "Whisper" : "Recording";
  return `${kind} ${formatClock(r.durationSeconds)}`;
}

function earphonesText(status: DeviceStatus): string | null {
  const bt = status.bluetooth;
  if (!bt) return null;
  if (bt.state === "connected") return bt.name ?? "Connected";
  if (bt.state === "scanning") return "Scanning…";
  if (bt.state === "connecting") return "Connecting…";
  const paired = status.pairedDevices ?? [];
  if (paired.length === 0) return "Not connected";
  if (paired.length === 1) return `Not connected · ${paired[0].name} paired`;
  return `Not connected · ${paired.length} paired`;
}

function onOff(value: boolean | null | undefined): string | null {
  return value == null ? null : value ? "On" : "Off";
}

/**
 * Read-only list of what the device reports about itself, shown in the
 * Device page inspector. Items the device did not report are left out.
 */
export default function DeviceStatusBar({ status }: { status: DeviceStatus }) {
  const t = useThemeStore((s) => s.t);
  const s = status.settings;

  const items: { label: string; value: string | null; alert?: boolean }[] = [
    { label: "Battery", value: status.battery ? batteryText(status.battery) : null },
    {
      label: "Storage",
      value: status.storage
        ? `${formatGb(status.storage.usedMib)} of ${formatGb(status.storage.capacityMib)} used`
        : null,
    },
    {
      label: "Status",
      value: status.recording ? recordingText(status.recording) : null,
      alert: status.recording?.recording,
    },
    {
      label: "Quality",
      value:
        status.recordingQuality == null
          ? null
          : status.recordingQuality === "high"
            ? "High"
            : "Standard",
    },
    { label: "Earphones", value: earphonesText(status) },
    {
      label: "Microphone",
      value:
        status.audioInput == null
          ? null
          : status.audioInput === "bluetooth"
            ? "Earphone mic"
            : "Built-in",
    },
    { label: "Clock", value: status.deviceTime ? clockDrift(status.deviceTime) : "Not set" },
    { label: "Auto-record", value: onOff(s?.autoRecord) },
    { label: "Auto-play", value: onOff(s?.autoPlay) },
    { label: "Recording prompt", value: onOff(s?.notification) },
    { label: "Bluetooth tone", value: onOff(s?.bluetoothTone) },
    { label: "Save vibe-mic recordings", value: onOff(s?.recordOnVibe) },
  ];

  return (
    <dl
      aria-label="Device status"
      className="m-0 flex flex-col px-4 pb-4 text-[12px]"
      style={{ borderTop: `1px solid ${t.cLn}` }}
    >
      {items
        .filter((item) => item.value !== null)
        .map((item) => (
          <div
            key={item.label}
            className="flex items-baseline justify-between gap-3 py-1.5"
            style={{ borderBottom: `1px solid ${t.bdL}` }}
          >
            <dt className="shrink-0" style={{ color: t.tx2 }}>
              {item.label}
            </dt>
            <dd
              className="m-0 text-right font-medium tabular-nums"
              style={{ color: item.alert ? t.ac : t.tx }}
            >
              {item.value}
            </dd>
          </div>
        ))}
    </dl>
  );
}
