import { useMemo } from "react";
import { Link, Outlet, useParams, useSearchParams } from "react-router-dom";
import { useThemeStore } from "@/stores/themeStore";
import { useNotesStore } from "@/stores/notesStore";
import { useDeviceStore } from "@/stores/deviceStore";
import { ToolbarTitle, StatusText } from "@/components/Toolbar";
import { deviceLabel } from "@/components/Layout";
import type { Note } from "@/types";

const DAY_MS = 86_400_000;

function stateLabel(state: Note["state"]): string {
  switch (state) {
    case "imported": return "Not transcribed";
    case "transcribing": return "Transcribing…";
    case "transcribed": return "Transcribed";
    case "summarizing": return "Summarizing…";
    case "done": return "Summarized";
    case "error": return "Error";
    default: return "";
  }
}

function durationLabel(ms: number | null | undefined): string | null {
  if (!ms) return null;
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return "Under 1 min";
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

function noteTime(note: Note): number {
  return note.recordedAt ?? note.createdAt;
}

/** Group heading for a note: Today, Yesterday or Earlier. */
function groupOf(ms: number, startOfToday: number): string {
  if (ms >= startOfToday) return "Today";
  if (ms >= startOfToday - DAY_MS) return "Yesterday";
  return "Earlier";
}

function rowTimeLabel(ms: number, startOfToday: number): string {
  const date = new Date(ms);
  if (ms >= startOfToday - DAY_MS) {
    return date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  }
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}

/** Shown in the detail pane when no meeting is selected. */
export function NoMeetingSelected() {
  const t = useThemeStore((s) => s.t);
  return (
    <div className="flex flex-1 items-center justify-center text-[13px]" style={{ color: t.tx2 }}>
      No meeting selected
    </div>
  );
}

export default function MeetingsPage() {
  const t = useThemeStore((s) => s.t);
  const notes = useNotesStore((s) => s.notes);
  const deviceConnected = useDeviceStore((s) => s.connected);
  const deviceModel = useDeviceStore((s) => s.model);
  const { id: selectedId } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  const needsTranscript = searchParams.get("filter") === "needs-transcript";

  const groups = useMemo(() => {
    const visible = notes
      .filter((n) => !needsTranscript || n.state === "imported")
      .sort((a, b) => noteTime(b) - noteTime(a));
    const startOfToday = new Date().setHours(0, 0, 0, 0);
    const out: { heading: string; notes: Note[] }[] = [];
    for (const note of visible) {
      const heading = groupOf(noteTime(note), startOfToday);
      const last = out[out.length - 1];
      if (last?.heading === heading) last.notes.push(note);
      else out.push({ heading, notes: [note] });
    }
    return { out, count: visible.length, startOfToday };
  }, [notes, needsTranscript]);

  const query = searchParams.toString();

  return (
    <>
      <ToolbarTitle
        title={needsTranscript ? "Needs Transcript" : "All Meetings"}
        subtitle={`${groups.count} recording${groups.count === 1 ? "" : "s"}`}
      />
      <StatusText>
        {deviceConnected ? `${deviceLabel(deviceModel)} connected` : "No device connected"}
      </StatusText>

      {/* Meeting list */}
      <section
        aria-label="Meetings"
        className="flex w-[300px] shrink-0 flex-col overflow-y-auto pb-2"
        style={{ background: t.cLs, borderRight: `1px solid ${t.cLn}` }}
      >
        {groups.count === 0 && (
          <p className="px-4 pt-4 text-[13px]" style={{ color: t.tx2 }}>
            {needsTranscript
              ? "Every recording has a transcript."
              : "No recordings yet. Import from your HiDock to get started."}
          </p>
        )}
        {groups.out.map((group) => (
          <div key={group.heading}>
            <div className="px-4 pb-1 pt-2.5 text-[11px] font-semibold" style={{ color: t.tx2 }}>
              {group.heading}
            </div>
            {group.notes.map((note) => {
              const selected = note.id === selectedId;
              const secondary = selected ? t.acT : t.tx2;
              const meta = [durationLabel(note.durationMs), stateLabel(note.state)]
                .filter(Boolean)
                .join(" · ");
              return (
                <Link
                  key={note.id}
                  to={{ pathname: `/meetings/${note.id}`, search: query }}
                  aria-current={selected ? "true" : undefined}
                  className="mx-2 flex flex-col gap-0.5 rounded-lg px-2.5 py-2 no-underline"
                  style={{
                    background: selected ? t.ac : "transparent",
                    color: selected ? t.acT : t.tx,
                    borderBottom: selected ? "1px solid transparent" : `1px solid ${t.bdL}`,
                  }}
                >
                  <div className="flex gap-2">
                    <span className="flex-1 truncate font-semibold">
                      {note.title || note.filename}
                    </span>
                    <span className="shrink-0 tabular-nums" style={{ color: secondary }}>
                      {rowTimeLabel(noteTime(note), groups.startOfToday)}
                    </span>
                  </div>
                  <div className="truncate text-[12px]" style={{ color: secondary }}>
                    {meta}
                  </div>
                </Link>
              );
            })}
          </div>
        ))}
      </section>

      {/* Detail pane */}
      <main className="flex min-w-0 flex-1 select-text flex-col" style={{ background: t.cCt }}>
        <Outlet />
      </main>
    </>
  );
}
