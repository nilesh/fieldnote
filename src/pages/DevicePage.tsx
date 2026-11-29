import { useState, useCallback, useEffect } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { invoke } from "@tauri-apps/api/core";
import {
  Usb, RefreshCw, Download, CheckCircle2, AlertCircle,
  Plug, ArrowUp, ArrowDown, FileText,
} from "lucide-react";
import { useNotesStore } from "@/stores/notesStore";
import { useThemeStore } from "@/stores/themeStore";
import { getNoteBySignature } from "@/lib/db";
import { formatDuration, cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { ToolbarTitle, ToolbarActions, StatusText } from "@/components/Toolbar";
import { deviceLabel } from "@/components/Layout";
import DeviceStatusBar, { type DeviceStatus } from "@/components/DeviceStatusBar";
import hidockP1Image from "@/assets/hidock-p1.png";
import DeviceConfiguration from "@/components/device/DeviceConfiguration";
import DeviceAbout from "@/components/device/DeviceAbout";
import DeviceGuide from "@/components/device/DeviceGuide";
import BlueCatchDialog from "@/components/device/BlueCatchDialog";
import type { NoteState } from "@/types";

// How often the device status is refreshed while connected.
const STATUS_REFRESH_MS = 5_000;

type Section = "files" | "configuration" | "about" | "guide";

const SECTIONS: { id: Section; label: string }[] = [
  { id: "files", label: "Files" },
  { id: "configuration", label: "Configuration" },
  { id: "about", label: "About" },
  { id: "guide", label: "Guide" },
];

// ─── Types ────────────────────────────────────────────────────────────────────

interface UsbDeviceInfo {
  sn: string;
  model: string;
  versionCode: string;
  versionNumber: number;
}

interface UsbFileEntry {
  name: string;
  size: number;
  signature: string;
}

interface DisplayFile extends UsbFileEntry {
  durationMs: number;
  recordedAt: number;
  alreadyImported: boolean;
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const MONTH_MAP: Record<string, string> = {
  Jan: "01", Feb: "02", Mar: "03", Apr: "04", May: "05", Jun: "06",
  Jul: "07", Aug: "08", Sep: "09", Oct: "10", Nov: "11", Dec: "12",
};

function parseRecordedAt(filename: string): number {
  const tm = filename.match(/^(\d{4})([A-Z][a-z]{2})(\d{2})-(\d{2})(\d{2})(\d{2})/);
  if (tm) {
    const [, y, mon, d, h, mi, s] = tm;
    const mo = MONTH_MAP[mon] ?? "01";
    return new Date(`${y}-${mo}-${d}T${h}:${mi}:${s}`).getTime();
  }
  const nm = filename.match(/^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})/);
  if (nm) {
    const [, y, mo, d, h, mi, s] = nm;
    return new Date(`${y}-${mo}-${d}T${h}:${mi}:${s}`).getTime();
  }
  return Date.now();
}

function estimateDuration(size: number, filename: string): number {
  if (filename.toLowerCase().endsWith(".hda")) return Math.round((size / 32) * 4);
  if (filename.toLowerCase().endsWith(".wav")) return Math.round(size / 32);
  return 0;
}

type ImportStatus = "idle" | "importing" | "done" | "error";
type SortKey = "name" | "recordedAt" | "size" | "durationMs";
type SortDir = "asc" | "desc";

// ─── Component ────────────────────────────────────────────────────────────────

export default function DevicePage() {
  const { addNote } = useNotesStore();
  const { t } = useThemeStore();
  const location = useLocation();
  const navigate = useNavigate();

  const [deviceInfo, setDeviceInfo] = useState<UsbDeviceInfo | null>(null);
  const [status, setStatus] = useState<DeviceStatus | null>(null);
  const [section, setSection] = useState<Section>("files");
  const [blueCatchOpen, setBlueCatchOpen] = useState(false);
  const [files, setFiles] = useState<DisplayFile[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [scanning, setScanning] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importResults, setImportResults] = useState<Record<string, ImportStatus>>({});
  const [error, setError] = useState<string | null>(null);
  const [sortKey, setSortKey] = useState<SortKey>("recordedAt");
  const [sortDir, setSortDir] = useState<SortDir>("desc");

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir(key === "recordedAt" ? "desc" : "asc");
    }
  };

  const sortedFiles = [...files].sort((a, b) => {
    const mul = sortDir === "asc" ? 1 : -1;
    if (sortKey === "name") return mul * a.name.localeCompare(b.name);
    return mul * ((a[sortKey] ?? 0) - (b[sortKey] ?? 0));
  });

  // ── Connect & scan ──────────────────────────────────────────────────────────
  const handleConnect = useCallback(async () => {
    setError(null);
    setScanning(true);
    setFiles([]);
    setSelected(new Set());
    setImportResults({});
    setDeviceInfo(null);
    setStatus(null);

    try {
      const [info, rawFiles] = await invoke<[UsbDeviceInfo, UsbFileEntry[]]>("usb_connect_and_scan");
      setDeviceInfo(info);

      const displayFiles: DisplayFile[] = await Promise.all(
        rawFiles.map(async (f) => {
          const existing = await getNoteBySignature(f.signature).catch(() => null);
          return {
            ...f,
            durationMs: estimateDuration(f.size, f.name),
            recordedAt: parseRecordedAt(f.name),
            alreadyImported: !!existing,
          };
        })
      );

      setFiles(displayFiles);
      setError(null);
      setSelected(new Set());
    } catch (err) {
      setError(String(err));
    } finally {
      setScanning(false);
    }
  }, []);

  useEffect(() => {
    if ((location.state as any)?.autoConnect && !deviceInfo && !scanning) {
      handleConnect();
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const handleRefresh = () => handleConnect();

  // ── Device status ───────────────────────────────────────────────────────────
  // Read-only snapshot (battery, storage, recording state...), refreshed while
  // the device is connected. Paused during a transfer, which needs the link.
  // Also paused while the BlueCatch dialog scans, so queries do not queue up
  // behind each six-second scan cycle.
  const statusActive = deviceInfo !== null && !scanning && !importing && !blueCatchOpen;

  /** Re-read the status now, for use right after a setting is changed. */
  const refreshStatus = useCallback(async () => {
    try {
      setStatus(await invoke<DeviceStatus>("usb_get_status"));
    } catch {
      // Keep the last snapshot; the next refresh may succeed.
    }
  }, []);

  useEffect(() => {
    if (!statusActive) return;
    refreshStatus();
    const timer = setInterval(refreshStatus, STATUS_REFRESH_MS);
    return () => clearInterval(timer);
  }, [statusActive, refreshStatus]);

  // ── Selection helpers ───────────────────────────────────────────────────────
  const toggleFile = (name: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      next.has(name) ? next.delete(name) : next.add(name);
      return next;
    });

  const selectNew = () =>
    setSelected(new Set(files.filter((f) => !f.alreadyImported).map((f) => f.name)));
  const selectAll = () => setSelected(new Set(files.map((f) => f.name)));
  const clearAll = () => setSelected(new Set());

  // ── Import ──────────────────────────────────────────────────────────────────
  const handleImport = async () => {
    if (selected.size === 0) return;
    setImporting(true);

    const toImport = files.filter((f) => selected.has(f.name));

    for (const file of toImport) {
      setImportResults((prev) => ({ ...prev, [file.name]: "importing" }));
      try {
        const existing = await getNoteBySignature(file.signature).catch(() => null);
        if (existing) {
          setImportResults((prev) => ({ ...prev, [file.name]: "done" }));
          continue;
        }

        const savedPath: string = await invoke("usb_download_and_save", {
          name: file.name,
          length: file.size,
        });

        await addNote({
          filename: file.name,
          filePath: savedPath,
          signature: file.signature,
          title: file.name.replace(/\.(hda|wav)$/i, ""),
          durationMs: file.durationMs,
          createdAt: Date.now(),
          recordedAt: file.recordedAt,
          language: null,
          state: "imported" as NoteState,
          hinotesId: null,
          folderId: null,
          tags: [],
          sentimentPositive: null,
          sentimentNeutral: null,
          sentimentNegative: null,
        });

        setImportResults((prev) => ({ ...prev, [file.name]: "done" }));
      } catch (err) {
        console.error("Import failed for", file.name, err);
        setImportResults((prev) => ({ ...prev, [file.name]: "error" }));
      }
    }

    setImporting(false);
    navigate("/meetings");
  };

  // ── Render ──────────────────────────────────────────────────────────────────
  const selectedCount = selected.size;
  const newCount = files.filter((f) => !f.alreadyImported).length;
  const connected = deviceInfo !== null;

  const selectedBytes = files
    .filter((f) => selected.has(f.name))
    .reduce((sum, f) => sum + f.size, 0);

  const SortIcon = ({ col }: { col: SortKey }) => {
    if (sortKey !== col) return null;
    return sortDir === "asc"
      ? <ArrowUp className="h-3 w-3" style={{ color: t.tx2 }} />
      : <ArrowDown className="h-3 w-3" style={{ color: t.tx2 }} />;
  };

  return (
    <div className="flex min-w-0 flex-1 overflow-hidden" style={{ color: t.tx, background: t.cCt }}>
    <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
      <ToolbarTitle
        title={connected ? deviceLabel(deviceInfo.model) : "HiDock"}
        subtitle={
          connected
            ? `Connected \u00b7 Firmware ${deviceInfo.versionCode} \u00b7 ${files.length} recording${files.length !== 1 ? "s" : ""}`
            : scanning
              ? "Connecting\u2026"
              : "Not connected"
        }
      />
      <ToolbarActions>
        {connected && (
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-8"
            aria-label="Refresh file list"
            title="Refresh file list"
            onClick={handleRefresh}
            disabled={scanning}
            style={{ color: t.tx2 }}
          >
            <RefreshCw className={cn(scanning && "animate-spin")} />
          </Button>
        )}
        {selectedCount > 0 && (
          <Button
            size="sm"
            className="h-7 text-[13px] font-semibold"
            onClick={handleImport}
            disabled={importing}
          >
            {importing ? "Importing\u2026" : `Import ${selectedCount} Selected`}
          </Button>
        )}
      </ToolbarActions>
      <StatusText>
        {!connected
          ? "No device connected"
          : selectedCount > 0
            ? `${selectedCount} of ${files.length} selected \u00b7 ${(selectedBytes / (1024 * 1024)).toFixed(1)} MB`
            : `${files.length} recording${files.length !== 1 ? "s" : ""} \u00b7 ${newCount} new`}
      </StatusText>

      {/* Error banner */}
      {error && (
        <div
          className="mx-6 mb-4 mt-3 flex items-start gap-3 rounded-xl px-4 py-3"
          style={{ background: t.errL, border: `1px solid ${t.err}30` }}
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" style={{ color: t.err }} />
          <div>
            <p className="text-sm font-medium" style={{ color: t.err }}>Connection failed</p>
            <p className="mt-0.5 font-mono text-xs" style={{ color: t.err, opacity: 0.8 }}>{error}</p>
            <p className="mt-1 text-xs" style={{ color: t.tx2 }}>
              Make sure HiDock P1 is connected via USB and the HiNotes app is closed.
            </p>
          </div>
        </div>
      )}

      {/* Not connected state */}
      {!connected && !scanning && !error && (
        <div className="flex flex-1 flex-col items-center justify-center gap-5 text-center px-6">
          <div
            className="flex h-20 w-20 items-center justify-center rounded-full"
            style={{ background: t.bgA }}
          >
            <Usb className="h-9 w-9" style={{ color: t.txM }} />
          </div>
          <div>
            <p className="text-lg font-semibold" style={{ color: t.tx }}>No device connected</p>
            <p className="mt-1.5 text-sm leading-relaxed" style={{ color: t.tx2 }}>
              Connect your HiDock P1 via USB, then click the button below.
              <br />
              Make sure the HiNotes app is closed first.
            </p>
          </div>
          <button
            onClick={handleConnect}
            className="btn-gradient flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-semibold text-white"
          >
            <Plug className="h-4 w-4" />
            Connect device
          </button>
        </div>
      )}

      {/* Scanning spinner */}
      {scanning && !connected && (
        <div className="flex flex-1 flex-col items-center justify-center gap-3">
          <RefreshCw className="h-6 w-6 animate-spin" style={{ color: t.ac }} />
          <p className="text-sm" style={{ color: t.tx2 }}>Connecting to device...</p>
        </div>
      )}

      {/* Connected view */}
      {connected && (
        <div className="flex flex-1 flex-col overflow-hidden">
          {/* Section switcher */}
          <div
            className="flex shrink-0 justify-center py-2"
            style={{ borderBottom: `1px solid ${t.cLn}` }}
          >
            <div
              role="group"
              aria-label="Device section"
              className="flex rounded-[7px] p-0.5"
              style={{ background: t.bgA }}
            >
              {SECTIONS.map(({ id, label }) => {
                const active = section === id;
                return (
                  <Button
                    key={id}
                    variant="ghost"
                    aria-pressed={active}
                    onClick={() => setSection(id)}
                    className="h-6 rounded-[5px] px-4 text-[13px] hover:bg-transparent"
                    style={{
                      fontWeight: active ? 600 : 400,
                      color: t.tx,
                      background: active ? t.bgC : "transparent",
                      boxShadow: active ? t.sh : "none",
                    }}
                  >
                    {label}
                  </Button>
                );
              })}
            </div>
          </div>

          {section === "configuration" && (
            <DeviceConfiguration
              status={status}
              firmware={deviceInfo.versionNumber}
              onChanged={refreshStatus}
              onOpenBlueCatch={() => setBlueCatchOpen(true)}
              onReset={handleConnect}
            />
          )}
          {section === "about" && (
            <DeviceAbout
              serial={deviceInfo.sn}
              firmware={deviceInfo.versionCode}
              status={status}
              onChanged={refreshStatus}
            />
          )}
          {section === "guide" && <DeviceGuide />}
          <BlueCatchDialog
            open={blueCatchOpen}
            onClose={() => setBlueCatchOpen(false)}
            status={status}
            onChanged={refreshStatus}
          />

          {section === "files" && (
            <>
          {/* Selection bar */}
          {files.length > 0 && (
            <div
              className="flex items-center gap-3 px-4 py-1"
              style={{ background: t.cLs, borderBottom: `1px solid ${t.cLn}` }}
            >
              <span className="text-sm" style={{ color: t.tx2 }}>
                {files.length} recording{files.length !== 1 ? "s" : ""} &middot; {newCount} new
              </span>
              <div className="ml-auto flex items-center gap-1">
                {[
                  { label: "Select new", action: selectNew },
                  { label: "All", action: selectAll },
                  { label: "None", action: clearAll },
                ].map((btn) => (
                  <button
                    key={btn.label}
                    onClick={btn.action}
                    className="rounded-md px-2 py-1 text-xs font-medium transition-colors"
                    style={{ color: t.lk }}
                    onMouseEnter={(e) => (e.currentTarget.style.background = t.lkL)}
                    onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
                  >
                    {btn.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* File table */}
          <div className="flex flex-1 flex-col overflow-hidden">
            {scanning ? (
              <div className="flex flex-1 items-center justify-center">
                <RefreshCw className="h-5 w-5 animate-spin" style={{ color: t.ac }} />
              </div>
            ) : files.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center p-8">
                <p className="font-medium" style={{ color: t.tx }}>No recordings found</p>
                <p className="text-sm" style={{ color: t.tx2 }}>
                  The device is connected but has no recordings.
                </p>
              </div>
            ) : (
              <div className="flex-1 overflow-y-auto">
                <table className="w-full text-[13px]">
                  <thead className="sticky top-0" style={{ background: t.cLs }}>
                    <tr style={{ borderBottom: `1px solid ${t.bd}` }}>
                      <th className="w-10 px-4 py-1.5 text-left">
                        <input
                          type="checkbox"
                          checked={selectedCount === files.length && files.length > 0}
                          onChange={(e) => (e.target.checked ? selectAll() : clearAll())}
                          style={{ accentColor: t.ac }}
                        />
                      </th>
                      {([
                        { key: "name" as SortKey, label: "Name" },
                        { key: "size" as SortKey, label: "Size" },
                        { key: "recordedAt" as SortKey, label: "Recorded" },
                        { key: "durationMs" as SortKey, label: "Duration" },
                      ]).map(({ key, label }) => (
                        <th key={key} className="py-1.5 pr-4 text-left">
                          <button
                            onClick={() => toggleSort(key)}
                            className="inline-flex items-center gap-1 text-[11px] font-semibold"
                            style={{ color: t.txM }}
                          >
                            {label}
                            <SortIcon col={key} />
                          </button>
                        </th>
                      ))}
                      <th
                        className="py-1.5 pr-4 text-left text-[11px] font-semibold"
                        style={{ color: t.txM }}
                      >
                        Status
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {sortedFiles.map((file) => {
                      const importStatus = importResults[file.name];
                      const isDone = importStatus === "done" || file.alreadyImported;
                      const isImporting = importStatus === "importing";
                      const isError = importStatus === "error";
                      const isSelected = selected.has(file.name);

                      return (
                        <tr
                          key={file.name}
                          className="transition-colors cursor-pointer"
                          style={{
                            borderBottom: `1px solid ${t.bdL}`,
                            background: isSelected ? t.acL : "transparent",
                          }}
                          onClick={() => !isDone && toggleFile(file.name)}
                          onMouseEnter={(e) => {
                            if (!isSelected) e.currentTarget.style.background = t.bgH;
                          }}
                          onMouseLeave={(e) => {
                            e.currentTarget.style.background = isSelected ? t.acL : "transparent";
                          }}
                        >
                          <td className="px-4 py-1.5">
                            <input
                              type="checkbox"
                              checked={isSelected}
                              disabled={isDone}
                              onChange={() => toggleFile(file.name)}
                              onClick={(e) => e.stopPropagation()}
                              style={{ accentColor: t.ac }}
                            />
                          </td>
                          <td className="py-1.5 pr-4">
                            <div className="flex items-center gap-2">
                              <FileText className="h-4 w-4 shrink-0" style={{ color: t.txM }} />
                              <span className="font-mono text-xs" style={{ color: t.tx }}>
                                {file.name}
                              </span>
                            </div>
                          </td>
                          <td className="py-1.5 pr-4 tabular-nums text-xs" style={{ color: t.tx2 }}>
                            {file.size ? formatFileSize(file.size) : "\u2014"}
                          </td>
                          <td className="py-1.5 pr-4 text-xs" style={{ color: t.tx2 }}>
                            {new Date(file.recordedAt).toLocaleDateString("en-GB", {
                              day: "numeric", month: "short", year: "numeric",
                            })}
                          </td>
                          <td className="py-1.5 pr-4 tabular-nums text-xs" style={{ color: t.tx2 }}>
                            {file.durationMs ? formatDuration(file.durationMs) : "\u2014"}
                          </td>
                          <td className="py-1.5 pr-4">
                            {isImporting ? (
                              <span
                                className="inline-flex items-center gap-1.5 text-xs font-medium"
                                style={{ color: t.ac }}
                              >
                                <RefreshCw className="h-3 w-3 animate-spin" />
                                Transferring...
                              </span>
                            ) : isDone ? (
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  navigate("/meetings");
                                }}
                                className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium transition-colors"
                                style={{ background: t.okL, color: t.ok }}
                                onMouseEnter={(e) => (e.currentTarget.style.opacity = "0.8")}
                                onMouseLeave={(e) => (e.currentTarget.style.opacity = "1")}
                              >
                                <CheckCircle2 className="h-3 w-3" />
                                Processed
                              </button>
                            ) : isError ? (
                              <span
                                className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium"
                                style={{ background: t.errL, color: t.err }}
                              >
                                <AlertCircle className="h-3 w-3" />
                                Error
                              </span>
                            ) : (
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setSelected(new Set([file.name]));
                                  // Trigger import for this single file
                                  (async () => {
                                    setImportResults((prev) => ({ ...prev, [file.name]: "importing" }));
                                    try {
                                      const existing = await getNoteBySignature(file.signature).catch(() => null);
                                      if (existing) {
                                        setImportResults((prev) => ({ ...prev, [file.name]: "done" }));
                                        return;
                                      }
                                      const savedPath: string = await invoke("usb_download_and_save", {
                                        name: file.name,
                                        length: file.size,
                                      });
                                      await addNote({
                                        filename: file.name,
                                        filePath: savedPath,
                                        signature: file.signature,
                                        title: file.name.replace(/\.(hda|wav)$/i, ""),
                                        durationMs: file.durationMs,
                                        createdAt: Date.now(),
                                        recordedAt: file.recordedAt,
                                        language: null,
                                        state: "imported" as NoteState,
                                        hinotesId: null,
                                        folderId: null,
                                        tags: [],
                                        sentimentPositive: null,
                                        sentimentNeutral: null,
                                        sentimentNegative: null,
                                      });
                                      setImportResults((prev) => ({ ...prev, [file.name]: "done" }));
                                    } catch (err) {
                                      console.error("Import failed for", file.name, err);
                                      setImportResults((prev) => ({ ...prev, [file.name]: "error" }));
                                    }
                                  })();
                                }}
                                className="btn-gradient-subtle inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold"
                                style={{ color: t.ac }}
                              >
                                <Download className="h-3 w-3" />
                                Transfer
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
            </>
          )}
        </div>
      )}
    </div>

      {/* Inspector: the device itself, with what it reports */}
      <aside
        aria-label="Device details"
        className="flex w-[264px] shrink-0 flex-col overflow-y-auto"
        style={{ background: t.cLs, borderLeft: `1px solid ${t.cLn}` }}
      >
        <div className="flex flex-col items-center gap-3 px-5 pb-4 pt-6">
          <img
            src={hidockP1Image}
            alt="HiDock P1"
            draggable={false}
            className="h-[260px] w-auto"
            style={{ opacity: connected ? 1 : 0.45, filter: `drop-shadow(${t.shL.split(",")[0]})` }}
          />
          <div className="text-center">
            <div className="text-[15px] font-bold">
              {connected ? deviceLabel(deviceInfo.model) : "HiDock P1"}
            </div>
            <div className="mt-0.5 text-[12px]" style={{ color: t.tx2 }}>
              {connected ? `Firmware ${deviceInfo.versionCode}` : "Not connected"}
            </div>
            {connected && (
              <div className="mt-0.5 select-text font-mono text-[11px]" style={{ color: t.tx2 }}>
                {deviceInfo.sn}
              </div>
            )}
          </div>
        </div>
        {connected && status && <DeviceStatusBar status={status} />}
      </aside>
    </div>
  );
}
