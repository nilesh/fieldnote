import { useEffect, useState, useCallback } from "react";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import { useSettingsStore } from "@/stores/settingsStore";
import { useNotesStore } from "@/stores/notesStore";
import { useThemeStore } from "@/stores/themeStore";
import { useDeviceStore } from "@/stores/deviceStore";
import Layout from "@/components/Layout";
import MeetingsPage, { NoMeetingSelected } from "@/pages/MeetingsPage";
import MeetingDetailPage from "@/pages/MeetingDetailPage";
import DevicePage from "@/pages/DevicePage";
import SettingsWindow from "@/pages/SettingsWindow";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import SearchModal from "@/components/SearchModal";
import ImportWizard from "@/components/ImportWizard";

const IS_SETTINGS_WINDOW = getCurrentWindow().label === "settings";

export default function App() {
  const loadSettings = useSettingsStore((s) => s.load);
  const loadNotes = useNotesStore((s) => s.loadNotes);
  const loadTheme = useThemeStore((s) => s.load);
  const initDevice = useDeviceStore((s) => s.init);
  const t = useThemeStore((s) => s.t);
  const [ready, setReady] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);

  useEffect(() => {
    Promise.all([loadSettings(), loadNotes(), loadTheme(), initDevice()]).finally(() =>
      setReady(true)
    );
  }, []);

  // Keyboard shortcut: Cmd+K to open search
  const handleKeyDown = useCallback(
    (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        setSearchOpen((prev) => !prev);
      }
    },
    []
  );

  // Listen for custom events from sidebar / dashboard
  const handleOpenSearch = useCallback(() => {
    setSearchOpen(true);
  }, []);

  const handleOpenImport = useCallback(() => {
    setImportOpen(true);
  }, []);

  useEffect(() => {
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("open-search", handleOpenSearch);
    window.addEventListener("open-import", handleOpenImport);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("open-search", handleOpenSearch);
      window.removeEventListener("open-import", handleOpenImport);
    };
  }, [handleKeyDown, handleOpenSearch, handleOpenImport]);

  // The Settings window saves on every change; pick those changes up here.
  useEffect(() => {
    const unlisten = listen("settings-changed", () => loadSettings());
    return () => {
      unlisten.then((off) => off());
    };
  }, [loadSettings]);

  if (!ready) {
    return (
      <div
        style={{
          display: "flex",
          height: "100vh",
          alignItems: "center",
          justifyContent: "center",
          background: t.bg,
        }}
      >
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: 12,
          }}
        >
          <div
            className="animate-spin"
            style={{
              width: 32,
              height: 32,
              borderRadius: "50%",
              border: `2px solid ${t.bd}`,
              borderTopColor: t.ac,
            }}
          />
          <p style={{ fontSize: 14, color: t.txM }}>Loading...</p>
        </div>
      </div>
    );
  }

  // The same bundle serves both windows; the Settings window shows only settings.
  if (IS_SETTINGS_WINDOW) {
    return <SettingsWindow />;
  }

  return (
    <BrowserRouter>
      <SearchModal open={searchOpen} onClose={() => setSearchOpen(false)} />
      <ImportWizard open={importOpen} onClose={() => setImportOpen(false)} />
      <Routes>
        <Route element={<Layout />}>
          <Route index element={<Navigate to="/meetings" replace />} />
          <Route path="/meetings" element={<MeetingsPage />}>
            <Route index element={<NoMeetingSelected />} />
            <Route path=":id" element={<MeetingDetailPage />} />
          </Route>
          <Route path="/device" element={<DevicePage />} />
          <Route path="*" element={<Navigate to="/meetings" replace />} />
        </Route>
      </Routes>
    </BrowserRouter>
  );
}
