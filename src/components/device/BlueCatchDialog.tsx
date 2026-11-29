import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Headphones, Loader2, MonitorSmartphone } from "lucide-react";
import { useThemeStore } from "@/stores/themeStore";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { DeviceStatus } from "@/components/DeviceStatusBar";

interface NearbyDevice {
  name: string;
  mac: string;
  rssi: number;
  audio: boolean;
}

interface PairedDevice {
  name: string;
  mac: string;
}

// A nearby device stays listed this long after the scan last saw it.
const NEARBY_KEEP_MS = 15_000;

interface Props {
  open: boolean;
  onClose: () => void;
  status: DeviceStatus | null;
  onChanged: () => Promise<void>;
}

/**
 * Scan for Bluetooth earphones through the HiDock, connect to one, and
 * manage the devices it remembers. Scanning repeats while the dialog is open.
 */
export default function BlueCatchDialog({ open, onClose, status, onChanged }: Props) {
  const t = useThemeStore((s) => s.t);
  const [nearby, setNearby] = useState<(NearbyDevice & { seenAt: number })[]>([]);
  const [connectingMac, setConnectingMac] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Scanning yields to a connect or clear, which need the device to themselves.
  const pausedRef = useRef(false);

  const paired: PairedDevice[] = status?.pairedDevices ?? [];
  const pairedMacs = new Set(paired.map((d) => d.mac));
  const bluetooth = status?.bluetooth;
  const connectedMac = bluetooth?.state === "connected" ? bluetooth.mac : null;
  // The device refuses to scan while earphones are connected, so scanning
  // waits until they are disconnected.
  const isConnected = connectedMac !== null;
  const connectedRef = useRef(isConnected);
  connectedRef.current = isConnected;

  useEffect(() => {
    if (isConnected) {
      setNearby([]);
      setError(null);
    }
  }, [isConnected]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setNearby([]);
    setError(null);

    (async () => {
      while (!cancelled) {
        if (pausedRef.current || connectedRef.current) {
          await new Promise((r) => setTimeout(r, 500));
          continue;
        }
        try {
          const found = await invoke<NearbyDevice[]>("usb_bluetooth_scan");
          if (cancelled) break;
          const now = Date.now();
          setNearby((prev) => {
            const merged = new Map(
              prev.filter((d) => now - d.seenAt < NEARBY_KEEP_MS).map((d) => [d.mac, d])
            );
            for (const d of found) merged.set(d.mac, { ...d, seenAt: now });
            return [...merged.values()];
          });
        } catch (err) {
          // A scan that fails because earphones have just connected is expected.
          if (!cancelled && !connectedRef.current) setError(String(err));
          await new Promise((r) => setTimeout(r, 2000));
        }
      }
    })();

    return () => {
      cancelled = true;
      invoke("usb_bluetooth_stop_scan").catch(() => {});
    };
  }, [open]);

  /** Run an action that needs the device to itself, then refresh status. */
  const exclusive = async (action: () => Promise<unknown>) => {
    pausedRef.current = true;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(String(err));
    } finally {
      await onChanged();
      setBusy(false);
      setConnectingMac(null);
      pausedRef.current = false;
    }
  };

  const connect = (mac: string, isPaired: boolean) => {
    setConnectingMac(mac);
    return exclusive(() => invoke("usb_bluetooth_connect", { mac, paired: isPaired }));
  };

  const rowClass =
    "group flex h-11 items-center gap-3 rounded-md px-2 text-[13px] hover:bg-black/5 dark:hover:bg-white/5";

  const row = (device: PairedDevice, isPaired: boolean, audio: boolean) => {
    const isThisConnected = connectedMac === device.mac;
    return (
      <li key={device.mac} className={rowClass}>
        {audio ? (
          <Headphones size={16} style={{ color: t.tx2 }} />
        ) : (
          <MonitorSmartphone size={16} style={{ color: t.tx2 }} />
        )}
        <span className="flex-1 truncate font-medium">{device.name}</span>
        {connectingMac === device.mac ? (
          <span className="flex items-center gap-1.5 text-[12px]" style={{ color: t.tx2 }}>
            <Loader2 size={13} className="animate-spin" />
            Connecting…
          </span>
        ) : isThisConnected ? (
          <>
            <span className="text-[12px] group-hover:hidden" style={{ color: t.ok }}>
              Connected
            </span>
            <Button
              variant="outline"
              className="hidden h-7 text-[12px] group-hover:inline-flex"
              disabled={busy}
              onClick={() => exclusive(() => invoke("usb_bluetooth_disconnect"))}
            >
              Disconnect
            </Button>
          </>
        ) : (
          <Button
            variant="outline"
            className="h-7 text-[12px] opacity-0 focus-visible:opacity-100 group-hover:opacity-100"
            disabled={busy}
            onClick={() => connect(device.mac, isPaired)}
          >
            Connect
          </Button>
        )}
      </li>
    );
  };

  const visibleNearby = nearby.filter((d) => !pairedMacs.has(d.mac));

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-w-[460px]">
        <DialogHeader>
          <DialogTitle>BlueCatch</DialogTitle>
          <DialogDescription>
            Connect the Bluetooth earphones the HiDock should record from.
          </DialogDescription>
        </DialogHeader>

        <div className="flex items-center justify-between text-[12px]" style={{ color: t.tx2 }}>
          <span className="font-semibold">Nearby Devices</span>
          {!isConnected && (
            <span className="flex items-center gap-1.5">
              <Loader2 size={12} className="animate-spin" />
              Searching…
            </span>
          )}
        </div>
        <ul className="m-0 min-h-[96px] list-none p-0">
          {isConnected ? (
            <li className="px-2 py-3 text-[12px]" style={{ color: t.tx2 }}>
              Disconnect the current earphones to search for other devices.
            </li>
          ) : visibleNearby.length === 0 ? (
            <li className="px-2 py-3 text-[12px]" style={{ color: t.tx2 }}>
              Put your earphones in pairing mode. They will appear here.
            </li>
          ) : (
            visibleNearby.map((d) => row(d, false, d.audio))
          )}
        </ul>

        <div className="flex items-center justify-between text-[12px]" style={{ color: t.tx2 }}>
          <span className="font-semibold">Paired Devices</span>
          {paired.length > 0 && (
            <Button
              variant="ghost"
              className="h-6 px-2 text-[12px]"
              disabled={busy}
              onClick={() => exclusive(() => invoke("usb_bluetooth_clear_paired"))}
            >
              Clear
            </Button>
          )}
        </div>
        <ul className="m-0 min-h-[48px] list-none p-0">
          {paired.length === 0 ? (
            <li className="px-2 py-3 text-[12px]" style={{ color: t.tx2 }}>
              No paired devices.
            </li>
          ) : (
            paired.map((d) => row(d, true, true))
          )}
        </ul>

        {error && (
          <p role="alert" className="select-text text-[12px]" style={{ color: t.err }}>
            {error}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}
