import { useEffect, useRef, useState, useMemo } from "react";
import { useParams } from "react-router-dom";
import {
  Play,
  Pause,
  Loader2,
  Wand2,
  Sparkles,
  Upload,
  AlertCircle,
  Check,
  Folder,
  UserRound,
} from "lucide-react";
import { useNotesStore } from "@/stores/notesStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { listen } from "@tauri-apps/api/event";
import ActivityProgress, { type Activity } from "@/components/ActivityProgress";

const EXPORT_FORMATS: { label: string; run: (data: MeetingExport) => Promise<unknown> }[] = [
  { label: "PDF", run: exportPdf },
  { label: "Markdown", run: exportMarkdown },
  { label: "HTML", run: exportHtml },
];

/** Payload of the backend's "transcription-progress" event. */
interface TranscriptionProgress {
  stage: "downloadingModel" | "preparingAudio" | "transcribing" | "detectingSpeakers";
  percent: number | null;
}
import { Button } from "@/components/ui/button";
import { useThemeStore } from "@/stores/themeStore";
import { formatDuration, formatDateTime } from "@/lib/utils";
import {
  detectSpeakers,
  transcribeFile,
  transcriptionBlocker,
  toTranscriptionSegments,
} from "@/lib/api/transcribe";
import { summarize } from "@/lib/api/summarize";
import { getProvider, getProviderApiKey, isProviderReady, isLocalTranscription } from "@/lib/models";
import { readFile } from "@tauri-apps/plugin-fs";
import { invoke } from "@tauri-apps/api/core";
import ReactMarkdown from "react-markdown";
import { exportHtml, exportMarkdown, exportPdf, type MeetingExport } from "@/lib/export";
import { groupSegments } from "@/lib/transcript";
import type { TranscriptionSegment, ActionItem, KeyDecision } from "@/types";
import { VOICE_COLORS } from "@/lib/theme";
import type { Theme } from "@/lib/theme";

type Tab = "transcript" | "summary" | "actions" | "decisions";

export default function MeetingDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { t, dark: dk } = useThemeStore();
  const {
    notes,
    transcriptions,
    summaries,
    actionItems,
    keyDecisions,
    updateNote,
    loadTranscriptions,
    setTranscriptions,
    loadSummary,
    setSummary,
    loadActionItems,
    toggleActionItem,
    loadKeyDecisions,
  } = useNotesStore();
  const settings = useSettingsStore((s) => s.settings);

  const note = notes.find((n) => n.id === id);
  const segments = id ? (transcriptions[id] ?? []) : [];
  const summary = id ? (summaries[id] ?? null) : null;
  const actions = id ? (actionItems[id] ?? []) : [];
  const decisions = id ? (keyDecisions[id] ?? []) : [];

  const [activeTab, setActiveTab] = useState<Tab>("transcript");
  const [processing, setProcessing] = useState<"transcribing" | "summarizing" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [activity, setActivity] = useState<Activity | null>(null);
  const [activeSegmentIdx, setActiveSegmentIdx] = useState<number>(-1);

  // Audio player
  const audioRef = useRef<HTMLAudioElement>(null);
  const scrubberRef = useRef<HTMLDivElement>(null);
  const [playing, setPlaying] = useState(false);
  const [currentMs, setCurrentMs] = useState(0);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [audioDurationMs, setAudioDurationMs] = useState(0);

  // Notes imported before durations were computed correctly hold an estimate
  // that can be several times off. Once the audio reports its real length,
  // store that instead.
  useEffect(() => {
    if (!note || audioDurationMs <= 0) return;
    const stored = note.durationMs ?? 0;
    if (Math.abs(stored - audioDurationMs) > Math.max(2000, audioDurationMs * 0.02)) {
      updateNote(note.id, { durationMs: Math.round(audioDurationMs) });
    }
  }, [note?.id, note?.durationMs, audioDurationMs]); // eslint-disable-line react-hooks/exhaustive-deps

  // Speaker color map
  const speakerColors = useMemo(() => {
    const map: Record<string, string> = {};
    let ci = 0;
    for (const seg of segments) {
      if (seg.speaker && !(seg.speaker in map)) {
        map[seg.speaker] = VOICE_COLORS[ci % VOICE_COLORS.length];
        ci++;
      }
    }
    return map;
  }, [segments]);

  // Load data on mount
  useEffect(() => {
    if (!id) return;
    loadTranscriptions(id);
    loadSummary(id);
    loadActionItems(id);
    loadKeyDecisions(id);
  }, [id]);

  // Load audio from local file
  useEffect(() => {
    if (!note?.filePath) return;
    let url: string | null = null;
    readFile(note.filePath)
      .then((data) => {
        const blob = new Blob([data], { type: "audio/mpeg" });
        url = URL.createObjectURL(blob);
        setAudioUrl(url);
      })
      .catch(() => setAudioUrl(null));
    return () => {
      if (url) URL.revokeObjectURL(url);
    };
  }, [note?.filePath]);

  // Sync audio position to active segment
  useEffect(() => {
    if (!audioRef.current) return;
    const handler = () => {
      const ms = audioRef.current!.currentTime * 1000;
      setCurrentMs(ms);
      const idx = segments.findLastIndex((s) => ms >= s.beginMs);
      setActiveSegmentIdx(idx);
    };
    const durationHandler = () => {
      if (audioRef.current && audioRef.current.duration && isFinite(audioRef.current.duration)) {
        setAudioDurationMs(audioRef.current.duration * 1000);
      }
    };
    audioRef.current.addEventListener("timeupdate", handler);
    audioRef.current.addEventListener("loadedmetadata", durationHandler);
    audioRef.current.addEventListener("durationchange", durationHandler);
    return () => {
      audioRef.current?.removeEventListener("timeupdate", handler);
      audioRef.current?.removeEventListener("loadedmetadata", durationHandler);
      audioRef.current?.removeEventListener("durationchange", durationHandler);
    };
  }, [segments]);

  const togglePlay = () => {
    if (!audioRef.current) return;
    if (playing) {
      audioRef.current.pause();
      setPlaying(false);
    } else {
      audioRef.current.play();
      setPlaying(true);
    }
  };

  const seekToSegment = (seg: TranscriptionSegment) => {
    if (!audioRef.current) return;
    audioRef.current.currentTime = seg.beginMs / 1000;
    audioRef.current.play();
    setPlaying(true);
  };

  const seekToPosition = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!audioRef.current || !scrubberRef.current) return;
    const rect = scrubberRef.current.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const totalMs = note?.durationMs || audioDurationMs;
    if (totalMs > 0) {
      audioRef.current.currentTime = (frac * totalMs) / 1000;
    }
  };

  const runTranscription = async () => {
    if (!note || !id) return;
    const blocker = transcriptionBlocker(settings);
    if (blocker) {
      setError(blocker);
      return;
    }
    setError(null);
    setProcessing("transcribing");
    const startedAt = Date.now();
    let speakerError: string | null = null;
    const show = (label: string, percent: number | null = null) =>
      setActivity({ label, percent, startedAt });
    show("Preparing audio");
    await updateNote(id, { state: "transcribing" });

    // Local Whisper reports its stage and percentage as it runs.
    const stopListening = await listen<TranscriptionProgress>("transcription-progress", (event) => {
      const { stage, percent } = event.payload;
      if (stage === "downloadingModel") show("Downloading a model (first use only)");
      else if (stage === "preparingAudio") show("Preparing audio");
      else if (stage === "detectingSpeakers") show("Detecting speakers", percent ?? 0);
      else show("Transcribing", percent ?? 0);
    });
    try {
      let audioPath = note.filePath;
      let audioFilename = note.filename;
      if (note.filename.endsWith(".hda")) {
        audioPath = await invoke<string>("convert_hda_to_mp3", { filePath: note.filePath });
        audioFilename = note.filename.replace(/\.hda$/i, ".mp3");
      }
      if (!isLocalTranscription(settings.transcriptionModel)) {
        // The OpenAI API gives no progress while it works.
        show("Transcribing with OpenAI");
      }
      let whisperSegments = await transcribeFile(settings, audioPath, audioFilename);
      if (settings.speakerDetection && whisperSegments.length > 0) {
        // A failure here must not cost the transcript that was just made.
        try {
          whisperSegments = await detectSpeakers(audioPath, whisperSegments);
        } catch (e) {
          speakerError = `The transcript was saved, but speaker detection failed: ${e}`;
        }
      }
      const segs = toTranscriptionSegments(id, whisperSegments, settings.transcriptionModel);
      await setTranscriptions(id, segs);
      await updateNote(id, { state: "transcribed" });
      if (speakerError) setError(speakerError);
    } catch (e) {
      setError(String(e));
      await updateNote(id, { state: "error" });
    } finally {
      stopListening();
      setActivity(null);
      setProcessing(null);
    }
  };

  /** Label the speakers of the existing transcript without transcribing again. */
  const runSpeakerDetection = async () => {
    if (!note || !id || segments.length === 0) return;
    setError(null);
    setProcessing("transcribing");
    const startedAt = Date.now();
    const show = (label: string, percent: number | null = null) =>
      setActivity({ label, percent, startedAt });
    show("Preparing audio");
    const stopListening = await listen<TranscriptionProgress>("transcription-progress", (event) => {
      const { stage, percent } = event.payload;
      if (stage === "downloadingModel") show("Downloading a model (first use only)");
      else if (stage === "detectingSpeakers") show("Detecting speakers", percent ?? 0);
      else show("Preparing audio");
    });
    try {
      const labelled = await detectSpeakers(
        note.filePath,
        segments.map((seg, i) => ({
          id: i,
          start: seg.beginMs / 1000,
          end: seg.endMs / 1000,
          text: seg.sentence,
        }))
      );
      await setTranscriptions(
        id,
        segments.map(({ id: _id, ...seg }, i) => ({ ...seg, speaker: labelled[i].speaker ?? null }))
      );
    } catch (e) {
      setError(String(e));
    } finally {
      stopListening();
      setActivity(null);
      setProcessing(null);
    }
  };

  const runSummary = async () => {
    if (!note || !id || segments.length === 0) return;
    const apiKey = getProviderApiKey(settings, settings.defaultSummaryProvider);
    if (!isProviderReady(settings, settings.defaultSummaryProvider)) {
      setError(`${getProvider(settings.defaultSummaryProvider).label} API key not set in Settings`);
      return;
    }
    setError(null);
    setProcessing("summarizing");
    // No provider reports progress for a summary, so this shows elapsed time.
    setActivity({
      label: `Summarizing with ${getProvider(settings.defaultSummaryProvider).label}`,
      percent: null,
      startedAt: Date.now(),
    });
    await updateNote(id, { state: "summarizing" });
    try {
      const content = await summarize(
        settings.defaultSummaryProvider,
        apiKey,
        segments,
        settings.defaultSummaryModel,
        settings.summarySystemPrompt
      );
      await setSummary({
        noteId: id,
        content,
        model: settings.defaultSummaryModel,
        prompt: settings.summarySystemPrompt,
        createdAt: Date.now(),
      });
      await updateNote(id, { state: "done" });
    } catch (e) {
      setError(String(e));
      await updateNote(id, { state: "error" });
    } finally {
      setActivity(null);
      setProcessing(null);
    }
  };

  if (!note) {
    return (
      <div
        style={{
          display: "flex",
          flex: 1,
          alignItems: "center",
          justifyContent: "center",
          background: t.bg,
          color: t.txM,
          fontSize: 15,
        }}
      >
        Meeting not found
      </div>
    );
  }

  const totalDurationMs = note.durationMs || audioDurationMs;
  const scrubFraction = totalDurationMs > 0 ? currentMs / totalDurationMs : 0;

  const hasSentiment =
    note.sentimentPositive != null &&
    note.sentimentNeutral != null &&
    note.sentimentNegative != null;

  const hasExportContent = segments.length > 0 || summary !== null;

  const tabs: { key: Tab; label: string }[] = [
    { key: "transcript", label: "Transcript" },
    { key: "summary", label: "Summary" },
    { key: "actions", label: "Action Items" },
    { key: "decisions", label: "Decisions" },
  ];

  return (
    <div style={{ display: "flex", flex: 1, flexDirection: "column", overflow: "hidden" }}>
      {/* ─── Header Section ────────────────────────────────────────────── */}
      <div style={{ padding: "18px 28px 0 28px" }}>
        {/* Title + processing buttons row */}
        <div style={{ display: "flex", alignItems: "flex-start", gap: 12 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <h1
              style={{
                fontSize: 20,
                fontWeight: 700,
                color: t.tx,
                margin: 0,
                lineHeight: 1.3,
              }}
            >
              {note.title || note.filename}
            </h1>

            {/* Metadata row */}
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 10,
                marginTop: 8,
                flexWrap: "wrap",
              }}
            >
              <span style={{ fontSize: 13, color: t.tx2 }}>
                {formatDateTime(note.recordedAt ?? note.createdAt)}
              </span>
              {note.durationMs && (
                <span style={{ fontSize: 13, color: t.tx2 }}>
                  {formatDuration(note.durationMs)}
                </span>
              )}
              {note.folderId && (
                <span
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                    fontSize: 12,
                    fontWeight: 500,
                    color: t.tx2,
                    background: t.tanL,
                    borderRadius: 9999,
                    padding: "2px 10px",
                  }}
                >
                  <Folder size={12} />
                  {note.folderId}
                </span>
              )}
              {note.tags.map((tag) => (
                <span
                  key={tag}
                  style={{
                    fontSize: 12,
                    fontWeight: 500,
                    color: t.tx2,
                    background: t.tanL,
                    borderRadius: 9999,
                    padding: "2px 10px",
                  }}
                >
                  {tag}
                </span>
              ))}
            </div>
          </div>

          {/* Processing buttons */}
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
            {segments.length === 0 && (
              <button
                onClick={runTranscription}
                disabled={!!processing}
                className="btn-gradient"
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  fontSize: 13,
                  fontWeight: 600,
                  color: "#fff",
                  border: "none",
                  borderRadius: 8,
                  padding: "7px 14px",
                  cursor: processing ? "not-allowed" : "pointer",
                  opacity: processing ? 0.5 : 1,
                }}
              >
                {processing === "transcribing" ? (
                  <Loader2 size={15} style={{ animation: "spin 1s linear infinite" }} />
                ) : (
                  <Wand2 size={15} />
                )}
                Transcribe
              </button>
            )}
            {segments.length > 0 && !summary && (
              <button
                onClick={runSummary}
                disabled={!!processing}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  fontSize: 13,
                  fontWeight: 600,
                  color: t.acT,
                  background: t.lk,
                  border: "none",
                  borderRadius: 8,
                  padding: "7px 14px",
                  cursor: processing ? "not-allowed" : "pointer",
                  opacity: processing ? 0.5 : 1,
                }}
              >
                {processing === "summarizing" ? (
                  <Loader2 size={15} style={{ animation: "spin 1s linear infinite" }} />
                ) : (
                  <Sparkles size={15} />
                )}
                Summarize
              </button>
            )}
            {segments.length > 0 && (
              <Button
                variant="outline"
                size="sm"
                className="h-8 text-[13px]"
                onClick={runTranscription}
                disabled={!!processing}
              >
                {processing === "transcribing" ? "Transcribing\u2026" : "Transcribe Again"}
              </Button>
            )}
            {segments.length > 0 && (
              <Button
                variant="outline"
                size="sm"
                className="h-8 text-[13px]"
                onClick={runSpeakerDetection}
                disabled={!!processing}
                title="Work out who is speaking, keeping the current transcript"
              >
                Detect Speakers
              </Button>
            )}
            {summary && (
              <Button
                variant="outline"
                size="sm"
                className="h-8 text-[13px]"
                onClick={runSummary}
                disabled={!!processing}
              >
                {processing === "summarizing" ? "Summarizing\u2026" : "Summarize Again"}
              </Button>
            )}
          </div>
        </div>

        {/* Sentiment bar */}
        {hasSentiment && (
          <div style={{ marginTop: 14 }}>
            <div
              style={{
                display: "flex",
                height: 8,
                borderRadius: 4,
                overflow: "hidden",
              }}
            >
              <div
                style={{
                  width: `${note.sentimentPositive}%`,
                  background: t.ok,
                }}
              />
              <div
                style={{
                  width: `${note.sentimentNeutral}%`,
                  background: t.tan,
                }}
              />
              <div
                style={{
                  width: `${note.sentimentNegative}%`,
                  background: t.err,
                }}
              />
            </div>
            <div
              style={{
                display: "flex",
                gap: 16,
                marginTop: 4,
                fontSize: 11,
                color: t.txM,
              }}
            >
              <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
                <span style={{ width: 8, height: 8, borderRadius: 2, background: t.ok, display: "inline-block" }} />
                Positive {note.sentimentPositive}%
              </span>
              <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
                <span style={{ width: 8, height: 8, borderRadius: 2, background: t.tan, display: "inline-block" }} />
                Neutral {note.sentimentNeutral}%
              </span>
              <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
                <span style={{ width: 8, height: 8, borderRadius: 2, background: t.err, display: "inline-block" }} />
                Negative {note.sentimentNegative}%
              </span>
            </div>
          </div>
        )}

        {/* Export buttons row */}
        <div style={{ display: "flex", gap: 8, marginTop: 16 }}>
          {EXPORT_FORMATS.map(({ label, run }) => (
            <Button
              key={label}
              variant="outline"
              size="sm"
              className="h-7 gap-1.5 px-3 text-[12px]"
              disabled={!hasExportContent}
              title={hasExportContent ? `Export as ${label}` : "Nothing to export yet"}
              onClick={() =>
                run({ note, summary, actions, decisions, segments }).catch((e) => setError(String(e)))
              }
            >
              <Upload />
              {label}
            </Button>
          ))}
        </div>

        {/* Progress of the running transcription or summary */}
        {activity && (
          <div style={{ marginTop: 16 }}>
            <ActivityProgress activity={activity} />
          </div>
        )}

        {/* Error banner */}
        {error && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              marginTop: 12,
              padding: "8px 12px",
              background: t.errL,
              borderRadius: 8,
              fontSize: 13,
              color: t.err,
            }}
          >
            <AlertCircle size={15} style={{ flexShrink: 0 }} />
            <span style={{ flex: 1 }}>{error}</span>
            <button
              onClick={() => setError(null)}
              style={{
                background: "none",
                border: "none",
                color: t.err,
                cursor: "pointer",
                fontSize: 12,
                textDecoration: "underline",
              }}
            >
              Dismiss
            </button>
          </div>
        )}

        {/* ─── View switcher (segmented control) ────────────────────────── */}
        <div style={{ display: "flex", justifyContent: "center", margin: "16px 0 10px" }}>
          <div
            role="group"
            aria-label="View"
            style={{ display: "flex", padding: 2, borderRadius: 7, background: t.bgA }}
          >
            {tabs.map((tab) => {
              const active = activeTab === tab.key;
              return (
                <button
                  key={tab.key}
                  aria-pressed={active}
                  onClick={() => setActiveTab(tab.key)}
                  style={{
                    height: 24,
                    padding: "0 16px",
                    border: "none",
                    borderRadius: 5,
                    fontSize: 13,
                    fontWeight: active ? 600 : 400,
                    color: t.tx,
                    background: active ? t.bgC : "transparent",
                    boxShadow: active ? t.sh : "none",
                    cursor: "default",
                  }}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* ─── Tab Content ─────────────────────────────────────────────── */}
      <div style={{ flex: 1, overflow: "hidden", display: "flex", flexDirection: "column" }}>
        {activeTab === "transcript" && (
          <TranscriptTab
            segments={segments}
            noteId={id!}
            activeSegmentIdx={activeSegmentIdx}
            speakerColors={speakerColors}
            processing={processing}
            onSeek={seekToSegment}
            t={t}
          />
        )}

        {activeTab === "summary" && (
          <SummaryTab summary={summary} processing={processing} segments={segments} t={t} dk={dk} />
        )}

        {activeTab === "actions" && (
          <ActionItemsTab
            items={actions}
            noteId={id!}
            toggleActionItem={toggleActionItem}
            t={t}
          />
        )}

        {activeTab === "decisions" && <KeyDecisionsTab decisions={decisions} t={t} />}
      </div>

      {/* ─── Audio Player (always visible when audio loaded) ─────────── */}
      {audioUrl && activeTab === "transcript" && (
        <div
          style={{
            borderTop: `1px solid ${t.bd}`,
            padding: "12px 28px",
            display: "flex",
            alignItems: "center",
            gap: 12,
            background: t.bgC,
          }}
        >
          <audio ref={audioRef} src={audioUrl} onEnded={() => setPlaying(false)} />

          {/* Play/Pause button */}
          <button
            onClick={togglePlay}
            className="btn-gradient"
            style={{
              width: 36,
              height: 36,
              borderRadius: "50%",
              color: "#fff",
              border: "none",
              cursor: "pointer",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
            }}
          >
            {playing ? <Pause size={16} /> : <Play size={16} style={{ marginLeft: 2 }} />}
          </button>

          {/* Current time */}
          <span
            style={{
              fontSize: 12,
              fontVariantNumeric: "tabular-nums",
              color: t.tx2,
              minWidth: 42,
              textAlign: "right",
            }}
          >
            {formatDuration(currentMs)}
          </span>

          {/* Scrubber */}
          <div
            ref={scrubberRef}
            onClick={seekToPosition}
            style={{
              flex: 1,
              height: 6,
              borderRadius: 3,
              background: t.bdL,
              cursor: "pointer",
              position: "relative",
            }}
          >
            <div
              className="gradient-storage"
              style={{
                height: "100%",
                borderRadius: 3,
                width: `${Math.min(scrubFraction * 100, 100)}%`,
                transition: "width 0.1s linear",
              }}
            />
            {/* Thumb */}
            <div
              style={{
                position: "absolute",
                top: "50%",
                left: `${Math.min(scrubFraction * 100, 100)}%`,
                transform: "translate(-50%, -50%)",
                width: 14,
                height: 14,
                borderRadius: "50%",
                background: t.ac,
                border: `2px solid ${t.bgC}`,
                boxShadow: t.sh,
              }}
            />
          </div>

          {/* Duration */}
          <span
            style={{
              fontSize: 12,
              fontVariantNumeric: "tabular-nums",
              color: t.txM,
              minWidth: 42,
            }}
          >
            {totalDurationMs > 0 ? formatDuration(totalDurationMs) : "--:--"}
          </span>
        </div>
      )}

      {/* Spin animation keyframes */}
      <style>{`@keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }`}</style>
    </div>
  );
}

// ─── Transcript Tab ────────────────────────────────────────────────────────────

function TranscriptTab({
  segments,
  noteId,
  activeSegmentIdx,
  speakerColors,
  processing,
  onSeek,
  t,
}: {
  segments: TranscriptionSegment[];
  noteId: string;
  activeSegmentIdx: number;
  speakerColors: Record<string, string>;
  processing: "transcribing" | "summarizing" | null;
  onSeek: (seg: TranscriptionSegment) => void;
  t: Theme;
}) {
  const updateSegmentSpeaker = useNotesStore((s) => s.updateSegmentSpeaker);
  const renameSpeaker = useNotesStore((s) => s.renameSpeaker);
  // Index of the block whose speaker is being edited, or -1.
  const [editingBlock, setEditingBlock] = useState(-1);
  const [speakerInput, setSpeakerInput] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  const blocks = useMemo(() => groupSegments(segments), [segments]);
  const activeId = segments[activeSegmentIdx]?.id;

  const existingSpeakers = useMemo(() => {
    const set = new Set<string>();
    for (const seg of segments) {
      if (seg.speaker) set.add(seg.speaker);
    }
    return Array.from(set).sort();
  }, [segments]);

  const openEditor = (blockIdx: number) => {
    setEditingBlock(blockIdx);
    setSpeakerInput(blocks[blockIdx]?.speaker || "");
    setTimeout(() => inputRef.current?.select(), 0);
  };

  const closeEditor = () => {
    setEditingBlock(-1);
    setSpeakerInput("");
  };

  /** Put one block's segments under a speaker (or none), leaving others as they are. */
  const assignBlock = async (blockIdx: number, speaker: string | null) => {
    const block = blocks[blockIdx];
    closeEditor();
    if (!block || speaker === block.speaker) return;
    for (const seg of block.segments) {
      await updateSegmentSpeaker(noteId, seg.id, speaker);
    }
  };

  /**
   * Typed name: for a labelled block this renames that speaker throughout the
   * meeting ("Speaker 1" becomes a real name everywhere); for an unlabelled
   * block it labels just that block.
   */
  const commitTypedName = async (blockIdx: number) => {
    const block = blocks[blockIdx];
    const name = speakerInput.trim() || null;
    if (!block || name === block.speaker) return closeEditor();
    if (block.speaker) {
      closeEditor();
      await renameSpeaker(noteId, block.speaker, name);
    } else {
      await assignBlock(blockIdx, name);
    }
  };

  if (segments.length === 0) {
    return (
      <div
        style={{
          flex: 1,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          color: t.tx2,
          fontSize: 14,
        }}
      >
        {processing === "transcribing" ? (
          <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Loader2 size={16} style={{ animation: "spin 1s linear infinite" }} />
            Transcribing...
          </span>
        ) : (
          "No transcript yet. Click Transcribe to start."
        )}
      </div>
    );
  }

  return (
    <div style={{ flex: 1, overflowY: "auto", padding: "12px 28px 20px" }}>
      {blocks.map((block, blockIdx) => {
        const color = block.speaker ? speakerColors[block.speaker] || t.lk : t.lk;
        const isEditing = blockIdx === editingBlock;
        const first = block.segments[0];

        return (
          <section key={first.id} style={{ marginBottom: 14 }}>
            {/* Block header: who, when */}
            <div style={{ display: "flex", alignItems: "center", gap: 8, minHeight: 26, marginBottom: 4 }}>
              <span
                aria-hidden="true"
                style={{
                  width: 22,
                  height: 22,
                  borderRadius: "50%",
                  background: color,
                  color: "#ffffff",
                  fontSize: 10,
                  fontWeight: 700,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  flexShrink: 0,
                }}
              >
                {block.speaker ? speakerInitials(block.speaker) : <UserRound size={12} />}
              </span>

              {isEditing ? (
                <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                  <input
                    ref={inputRef}
                    value={speakerInput}
                    onChange={(e) => setSpeakerInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        commitTypedName(blockIdx);
                      } else if (e.key === "Escape") {
                        closeEditor();
                      }
                    }}
                    onBlur={() => commitTypedName(blockIdx)}
                    aria-label="Speaker name"
                    placeholder="Speaker name"
                    style={{
                      fontSize: 13,
                      fontWeight: 600,
                      color: t.tx,
                      background: t.bgI,
                      border: `1px solid ${t.bd}`,
                      borderRadius: 5,
                      padding: "2px 6px",
                      outline: "none",
                      width: 150,
                      fontFamily: "inherit",
                    }}
                  />
                  {/* Move just this block to another speaker already in the meeting */}
                  {existingSpeakers
                    .filter((name) => name !== block.speaker)
                    .map((name) => (
                      <button
                        key={name}
                        onMouseDown={(e) => {
                          e.preventDefault();
                          assignBlock(blockIdx, name);
                        }}
                        title={`Move this block to ${name}`}
                        style={{
                          fontSize: 11,
                          fontWeight: 600,
                          padding: "2px 7px",
                          borderRadius: 5,
                          border: `1px solid ${t.bd}`,
                          background: t.bgC,
                          color: t.tx,
                        }}
                      >
                        {name}
                      </button>
                    ))}
                </div>
              ) : (
                <button
                  onClick={() => openEditor(blockIdx)}
                  title={
                    block.speaker
                      ? "Rename this speaker throughout the meeting"
                      : "Name the speaker of this block"
                  }
                  style={{
                    fontSize: 13,
                    fontWeight: 600,
                    color: block.speaker ? t.tx : t.tx2,
                    background: "transparent",
                    border: "none",
                    padding: 0,
                    fontFamily: "inherit",
                  }}
                >
                  {block.speaker ?? "Add speaker"}
                </button>
              )}

              <button
                onClick={() => onSeek(first)}
                title="Play from here"
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 4,
                  fontSize: 12,
                  fontVariantNumeric: "tabular-nums",
                  color: t.tx2,
                  background: "transparent",
                  border: "none",
                  padding: 0,
                  fontFamily: "inherit",
                }}
              >
                {formatDuration(block.beginMs)}
                <Play size={11} fill="currentColor" />
              </button>
            </div>

            {/* What was said; each sentence seeks the audio */}
            <p
              style={{
                margin: "0 0 0 30px",
                padding: "10px 14px",
                borderRadius: 8,
                background: t.bgC,
                fontSize: 14,
                lineHeight: 1.6,
                color: t.tx,
              }}
            >
              {block.segments.map((seg) => (
                <span
                  key={seg.id}
                  onClick={() => onSeek(seg)}
                  title={formatDuration(seg.beginMs)}
                  style={{
                    borderRadius: 3,
                    background: seg.id === activeId ? t.acL : "transparent",
                    boxDecorationBreak: "clone",
                    WebkitBoxDecorationBreak: "clone",
                  }}
                >
                  {seg.sentence.trim()}{" "}
                </span>
              ))}
            </p>
          </section>
        );
      })}
    </div>
  );
}

/** "Speaker 2" to "S2"; a real name to its initials. */
function speakerInitials(name: string): string {
  const numbered = name.match(/^Speaker (\d+)$/);
  if (numbered) return `S${numbered[1]}`;
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0]!.toUpperCase())
    .join("");
}

// ─── Summary Tab ───────────────────────────────────────────────────────────────

function SummaryTab({
  summary,
  processing,
  segments,
  t,
  dk,
}: {
  summary: { content: string; model: string } | null;
  processing: "transcribing" | "summarizing" | null;
  segments: TranscriptionSegment[];
  t: Theme;
  dk: boolean;
}) {
  if (!summary) {
    return (
      <div
        style={{
          flex: 1,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          color: t.txM,
          fontSize: 14,
        }}
      >
        {processing === "summarizing" ? (
          <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Loader2 size={16} style={{ animation: "spin 1s linear infinite" }} />
            Generating summary...
          </span>
        ) : segments.length > 0 ? (
          "Transcript ready. Click Summarize to generate."
        ) : (
          "Transcribe the recording first."
        )}
      </div>
    );
  }

  return (
    <div style={{ flex: 1, overflowY: "auto", padding: "20px 28px" }}>
      <div
        style={{
          background: t.bgC,
          border: `1px solid ${t.bd}`,
          borderRadius: 12,
          padding: "20px 24px",
          boxShadow: t.sh,
        }}
      >
        {/* Card header */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            marginBottom: 16,
            paddingBottom: 12,
            borderBottom: `1px solid ${t.bdL}`,
          }}
        >
          <Sparkles size={16} style={{ color: t.ac }} />
          <span style={{ fontSize: 13, fontWeight: 600, color: t.tx }}>AI Summary</span>
          <span style={{ fontSize: 11, color: t.txM, marginLeft: "auto" }}>{summary.model}</span>
        </div>

        {/* Markdown content */}
        <div
          className={dk ? "prose prose-invert" : "prose"}
          style={{
            fontSize: 14,
            lineHeight: 1.65,
            color: t.tx,
            maxWidth: "none",
          }}
        >
          <ReactMarkdown>{summary.content}</ReactMarkdown>
        </div>
      </div>
    </div>
  );
}

// ─── Action Items Tab ──────────────────────────────────────────────────────────

function ActionItemsTab({
  items,
  noteId,
  toggleActionItem,
  t,
}: {
  items: ActionItem[];
  noteId: string;
  toggleActionItem: (id: string, noteId: string, done: boolean) => Promise<void>;
  t: Theme;
}) {
  if (items.length === 0) {
    return (
      <div
        style={{
          flex: 1,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          color: t.txM,
          fontSize: 14,
        }}
      >
        No action items yet.
      </div>
    );
  }

  return (
    <div style={{ flex: 1, overflowY: "auto", padding: "20px 28px" }}>
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        {items.map((item) => (
          <div
            key={item.id}
            style={{
              display: "flex",
              alignItems: "flex-start",
              gap: 12,
              padding: "10px 12px",
              borderRadius: 8,
              background: t.bgC,
              border: `1px solid ${t.bdL}`,
              opacity: item.done ? 0.5 : 1,
              transition: "opacity 0.2s",
            }}
          >
            {/* Checkbox */}
            <button
              onClick={() => toggleActionItem(item.id, noteId, !item.done)}
              style={{
                width: 20,
                height: 20,
                borderRadius: 4,
                border: `2px solid ${item.done ? t.ok : t.ok}`,
                background: item.done ? t.ok : "transparent",
                cursor: "pointer",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
                marginTop: 1,
              }}
            >
              {item.done && <Check size={13} style={{ color: "#ffffff" }} />}
            </button>

            {/* Text + assignee */}
            <div style={{ flex: 1, minWidth: 0 }}>
              <span
                style={{
                  fontSize: 14,
                  color: t.tx,
                  textDecoration: item.done ? "line-through" : "none",
                  lineHeight: 1.5,
                }}
              >
                {item.text}
              </span>
              {item.assignee && (
                <span
                  style={{
                    display: "inline-block",
                    marginLeft: 8,
                    fontSize: 11,
                    fontWeight: 500,
                    color: t.lk,
                    background: t.lkL,
                    borderRadius: 9999,
                    padding: "1px 8px",
                  }}
                >
                  {item.assignee}
                </span>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ─── Key Decisions Tab ─────────────────────────────────────────────────────────

function KeyDecisionsTab({
  decisions,
  t,
}: {
  decisions: KeyDecision[];
  t: Theme;
}) {
  if (decisions.length === 0) {
    return (
      <div
        style={{
          flex: 1,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          color: t.txM,
          fontSize: 14,
        }}
      >
        No key decisions yet.
      </div>
    );
  }

  return (
    <div style={{ flex: 1, overflowY: "auto", padding: "20px 28px" }}>
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        {decisions.map((dec, i) => (
          <div
            key={dec.id}
            style={{
              display: "flex",
              alignItems: "flex-start",
              gap: 14,
              padding: "12px 14px",
              borderRadius: 8,
              background: t.bgC,
              border: `1px solid ${t.bdL}`,
            }}
          >
            {/* Numbered circle */}
            <div
              style={{
                width: 28,
                height: 28,
                borderRadius: "50%",
                background: t.lk,
                color: "#ffffff",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                fontSize: 13,
                fontWeight: 700,
                flexShrink: 0,
              }}
            >
              {i + 1}
            </div>

            {/* Decision text */}
            <span style={{ fontSize: 14, color: t.tx, lineHeight: 1.55, paddingTop: 3 }}>
              {dec.text}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
