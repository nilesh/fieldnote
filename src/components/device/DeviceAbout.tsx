import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Button } from "@/components/ui/button";
import type { DeviceStatus } from "@/components/DeviceStatusBar";
import { ErrorLine, SectionBody, SettingRow } from "./SettingRow";

/** This Mac's local time as the `YYYYMMDDhhmmss` digits the device expects. */
function localTimeDigits(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
    `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  );
}

interface Props {
  serial: string;
  firmware: string;
  status: DeviceStatus | null;
  onChanged: () => Promise<void>;
}

/** Facts about the connected device, plus clock sync. */
export default function DeviceAbout({ serial, firmware, status, onChanged }: Props) {
  const [copied, setCopied] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const copySerial = async () => {
    await navigator.clipboard.writeText(serial);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const syncClock = async () => {
    setSyncing(true);
    setError(null);
    try {
      await invoke("usb_set_time", { digits: localTimeDigits(new Date()) });
    } catch (err) {
      setError(String(err));
    } finally {
      await onChanged();
      setSyncing(false);
    }
  };

  const storage = status?.storage;

  return (
    <SectionBody>
      <SettingRow label="Serial Number" description={serial}>
        <Button variant="outline" className="h-7 w-[150px] text-[13px]" onClick={copySerial}>
          {copied ? "Copied" : "Copy"}
        </Button>
      </SettingRow>

      <SettingRow label="Firmware" description={firmware}>
        <span />
      </SettingRow>

      {storage && (
        <SettingRow
          label="Storage"
          description={`${(storage.usedMib / 1024).toFixed(1)} of ${(storage.capacityMib / 1024).toFixed(1)} GB used`}
        >
          <span />
        </SettingRow>
      )}

      <SettingRow label="Device Time" description={status?.deviceTime ?? "Not set"}>
        <Button
          variant="outline"
          className="h-7 w-[150px] text-[13px]"
          disabled={syncing}
          onClick={syncClock}
        >
          {syncing ? "Syncing…" : "Sync with This Mac"}
        </Button>
      </SettingRow>

      <ErrorLine message={error} />
    </SectionBody>
  );
}
