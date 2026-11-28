import { useState } from "react";
import { Outlet, Link, useLocation } from "react-router-dom";
import { AudioLines, Clock, Download, PanelLeft, Search, Smartphone } from "lucide-react";
import { useThemeStore } from "@/stores/themeStore";
import { useDeviceStore } from "@/stores/deviceStore";
import { useNotesStore } from "@/stores/notesStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { getProvider, TRANSCRIPTION_MODELS } from "@/lib/models";
import { Button } from "@/components/ui/button";
import { ToolbarContext } from "@/components/Toolbar";

// Height of the toolbar, which doubles as the window's title bar.
const TOOLBAR_HEIGHT = 52;
// Room the macOS window controls need when the sidebar is hidden.
const WINDOW_CONTROLS_WIDTH = 78;

export function deviceLabel(model: string | null): string {
  switch (model) {
    case "hidock-p1": return "HiDock P1";
    case "hidock-p1:mini": return "HiDock P1 Mini";
    case "hidock-h1": return "HiDock H1";
    case "hidock-h1e": return "HiDock H1E";
    default: return "HiDock";
  }
}

function SidebarLink({
  to,
  active,
  icon: Icon,
  label,
  trailing,
}: {
  to: string;
  active: boolean;
  icon: React.ElementType;
  label: string;
  trailing?: React.ReactNode;
}) {
  const { t, dark } = useThemeStore();
  return (
    <Link
      to={to}
      aria-current={active ? "page" : undefined}
      className="flex h-7 items-center gap-2 rounded-md px-2 text-[13px] no-underline"
      style={{
        color: t.tx,
        fontWeight: active ? 500 : 400,
        background: active ? (dark ? "rgba(255,255,255,0.10)" : "rgba(31,40,46,0.12)") : "transparent",
      }}
    >
      <Icon size={16} style={{ color: t.ac, flexShrink: 0 }} />
      <span className="flex-1 truncate">{label}</span>
      {trailing}
    </Link>
  );
}

function SidebarHeading({ children }: { children: React.ReactNode }) {
  const t = useThemeStore((s) => s.t);
  return (
    <div className="px-2 pb-1 text-[11px] font-semibold" style={{ color: t.tx2 }}>
      {children}
    </div>
  );
}

export default function Layout() {
  const { t } = useThemeStore();
  const deviceConnected = useDeviceStore((s) => s.connected);
  const deviceModel = useDeviceStore((s) => s.model);
  const notes = useNotesStore((s) => s.notes);
  const settings = useSettingsStore((s) => s.settings);
  const location = useLocation();

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [titleEl, setTitleEl] = useState<HTMLElement | null>(null);
  const [actionsEl, setActionsEl] = useState<HTMLElement | null>(null);
  const [statusEl, setStatusEl] = useState<HTMLElement | null>(null);

  const onMeetings = location.pathname.startsWith("/meetings");
  const needsTranscriptFilter =
    new URLSearchParams(location.search).get("filter") === "needs-transcript";
  const needsTranscriptCount = notes.filter((n) => n.state === "imported").length;

  const transcriptionLabel =
    TRANSCRIPTION_MODELS.find((m) => m.value === settings.transcriptionModel)?.label ??
    settings.transcriptionModel;
  const summaryLabel = getProvider(settings.defaultSummaryProvider).label;

  const hairline = `1px solid ${t.cLn}`;

  return (
    <ToolbarContext.Provider value={{ titleEl, actionsEl, statusEl }}>
      <div
        className="flex h-screen select-none overflow-hidden text-[13px]"
        style={{ background: t.cCt, color: t.tx }}
      >
        {/* Sidebar: runs to the top of the window, under the window controls */}
        {sidebarOpen && (
          <nav
            aria-label="Sidebar"
            className="flex w-[216px] shrink-0 flex-col px-2.5 pb-2.5"
            style={{ background: t.cSb, borderRight: hairline }}
          >
            <div data-tauri-drag-region className="shrink-0" style={{ height: TOOLBAR_HEIGHT }} />

            <SidebarHeading>Library</SidebarHeading>
            <SidebarLink
              to="/meetings"
              active={onMeetings && !needsTranscriptFilter}
              icon={AudioLines}
              label="All Meetings"
              trailing={<span style={{ color: t.tx2 }}>{notes.length}</span>}
            />
            <SidebarLink
              to="/meetings?filter=needs-transcript"
              active={onMeetings && needsTranscriptFilter}
              icon={Clock}
              label="Needs Transcript"
              trailing={<span style={{ color: t.tx2 }}>{needsTranscriptCount}</span>}
            />

            <div className="h-4" />
            <SidebarHeading>Devices</SidebarHeading>
            <SidebarLink
              to="/device"
              active={location.pathname.startsWith("/device")}
              icon={Smartphone}
              label={deviceConnected ? deviceLabel(deviceModel) : "No Device"}
              trailing={
                <span
                  role="img"
                  aria-label={deviceConnected ? "Connected" : "Not connected"}
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{ background: deviceConnected ? t.ok : t.txM }}
                />
              }
            />
          </nav>
        )}

        <div className="flex min-w-0 flex-1 flex-col">
          {/* Toolbar: also the title bar, so empty areas drag the window */}
          <header
            data-tauri-drag-region
            className="flex shrink-0 items-center gap-1.5 pr-3"
            style={{
              height: TOOLBAR_HEIGHT,
              paddingLeft: sidebarOpen ? 8 : WINDOW_CONTROLS_WIDTH,
              background: t.cTb,
              borderBottom: hairline,
            }}
          >
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-8"
              aria-label={sidebarOpen ? "Hide sidebar" : "Show sidebar"}
              onClick={() => setSidebarOpen((v) => !v)}
              style={{ color: t.tx2 }}
            >
              <PanelLeft />
            </Button>
            <div
              ref={setTitleEl}
              className="pointer-events-none ml-1 flex min-w-0 flex-1 flex-col"
              style={{ color: t.tx }}
            />
            <div ref={setActionsEl} className="flex items-center gap-1.5" />
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-8"
              aria-label="Import recordings"
              title="Import recordings"
              onClick={() => window.dispatchEvent(new CustomEvent("open-import"))}
              style={{ color: t.tx2 }}
            >
              <Download />
            </Button>
            <Button
              variant="outline"
              className="ml-1.5 h-7 w-[200px] justify-start gap-1.5 px-2 text-[13px] font-normal"
              onClick={() => window.dispatchEvent(new CustomEvent("open-search"))}
              style={{ color: t.tx2, background: t.bgI, borderColor: t.cLn }}
            >
              <Search />
              <span className="flex-1 text-left">Search</span>
              <span className="text-[11px]">{"⌘"}K</span>
            </Button>
          </header>

          <div className="flex min-h-0 flex-1">
            <Outlet />
          </div>

          {/* Status bar */}
          <footer
            className="flex h-6 shrink-0 items-center gap-4 px-3 text-[11px]"
            style={{ background: t.cTb, borderTop: hairline, color: t.tx2 }}
          >
            <span ref={setStatusEl} className="flex-1 truncate" />
            <span>Transcription: {transcriptionLabel}</span>
            <span>Summaries: {summaryLabel}</span>
          </footer>
        </div>
      </div>
    </ToolbarContext.Provider>
  );
}
