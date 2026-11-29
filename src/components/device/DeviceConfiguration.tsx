import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useThemeStore } from "@/stores/themeStore";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { DeviceStatus } from "@/components/DeviceStatusBar";
import { ErrorLine, SectionBody, SettingRow } from "./SettingRow";

// The device applies a quality change several seconds after accepting it, so
// the chosen value is shown until the device reports it, or this long at most.
const QUALITY_SETTLE_MS = 20_000;

// The word the user must type before a factory reset is sent.
const RESET_CONFIRM_WORD = "RESET";

interface Props {
  status: DeviceStatus | null;
  /** Device firmware version number; decides how recording quality is encoded. */
  firmware: number;
  onChanged: () => Promise<void>;
  onOpenBlueCatch: () => void;
  onReset: () => void;
}

/** Device settings that are stored on the HiDock itself. */
export default function DeviceConfiguration({
  status,
  firmware,
  onChanged,
  onOpenBlueCatch,
  onReset,
}: Props) {
  const t = useThemeStore((s) => s.t);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resetOpen, setResetOpen] = useState(false);
  const [resetText, setResetText] = useState("");
  const [pendingQuality, setPendingQuality] = useState<"normal" | "high" | null>(null);

  useEffect(() => {
    if (pendingQuality === null) return;
    if (status?.recordingQuality === pendingQuality) {
      setPendingQuality(null);
      return;
    }
    const timer = setTimeout(() => setPendingQuality(null), QUALITY_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [pendingQuality, status?.recordingQuality]);

  /** Send one change to the device, then re-read its status. */
  const change = async (command: string, args: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await invoke(command, args);
    } catch (err) {
      setError(String(err));
    } finally {
      await onChanged();
      setBusy(false);
    }
  };

  const reset = async () => {
    setBusy(true);
    setError(null);
    try {
      await invoke("usb_factory_reset");
      setResetOpen(false);
      onReset();
    } catch (err) {
      setError(String(err));
      setResetOpen(false);
    } finally {
      setResetText("");
      setBusy(false);
    }
  };

  const settings = status?.settings;

  return (
    <SectionBody>
      {status?.recordingQuality != null && (
        <SettingRow
          label="Recording quality"
          description="Standard makes smaller files that transfer faster."
        >
          <Select
            value={pendingQuality ?? status.recordingQuality}
            disabled={busy || pendingQuality !== null}
            onValueChange={(v) => {
              setPendingQuality(v as "normal" | "high");
              change("usb_set_recording_quality", { high: v === "high", firmware });
            }}
          >
            <SelectTrigger className="h-7 w-[180px] text-[13px]" aria-label="Recording quality">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="normal">Standard</SelectItem>
              <SelectItem value="high">High (768 kbps)</SelectItem>
            </SelectContent>
          </Select>
        </SettingRow>
      )}

      <SettingRow label="BlueCatch" description="Scan for and connect Bluetooth earphones.">
        <Button variant="outline" className="h-7 text-[13px]" onClick={onOpenBlueCatch}>
          View Devices…
        </Button>
      </SettingRow>

      {settings?.autoRecord != null && (
        <SettingRow label="Auto Record" description="Record all phone calls automatically.">
          <Switch
            aria-label="Auto Record"
            checked={settings.autoRecord}
            disabled={busy}
            onCheckedChange={(on) => change("usb_set_switch", { switch: "autoRecord", on })}
          />
        </SettingRow>
      )}

      {settings?.recordOnVibe != null && (
        <SettingRow
          label="Save Vibe-mic Recordings"
          description="Keep the voice notes made by holding the dial."
        >
          <Switch
            aria-label="Save Vibe-mic Recordings"
            checked={settings.recordOnVibe}
            disabled={busy}
            onCheckedChange={(on) => change("usb_set_switch", { switch: "recordOnVibe", on })}
          />
        </SettingRow>
      )}

      <SettingRow
        label="Factory Reset"
        description="Erase all recordings on the device and restore its default settings."
      >
        <Button
          variant="outline"
          className="h-7 text-[13px]"
          style={{ color: t.err, borderColor: t.err }}
          disabled={busy}
          onClick={() => setResetOpen(true)}
        >
          Reset…
        </Button>
      </SettingRow>

      <ErrorLine message={error} />

      <Dialog
        open={resetOpen}
        onOpenChange={(open) => {
          setResetOpen(open);
          if (!open) setResetText("");
        }}
      >
        <DialogContent className="max-w-[420px]">
          <DialogHeader>
            <DialogTitle>Erase this HiDock?</DialogTitle>
            <DialogDescription>
              This deletes every recording on the device and restores its default settings.
              Recordings already imported into FieldNote are kept. This cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <Input
            aria-label={`Type ${RESET_CONFIRM_WORD} to confirm`}
            placeholder={`Type ${RESET_CONFIRM_WORD} to confirm`}
            value={resetText}
            onChange={(e) => setResetText(e.target.value)}
            className="h-8 text-[13px]"
          />
          <DialogFooter>
            <Button variant="outline" className="h-8" onClick={() => setResetOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              className="h-8"
              disabled={busy || resetText !== RESET_CONFIRM_WORD}
              onClick={reset}
            >
              {busy ? "Erasing…" : "Erase Device"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </SectionBody>
  );
}
