/**
 * Export a meeting (summary, action items, decisions and transcript) as
 * Markdown, HTML or PDF.
 */

import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import { writeFile } from "@tauri-apps/plugin-fs";
import { formatDateTime, formatDuration } from "@/lib/utils";
import { groupSegments } from "@/lib/transcript";
import type { ActionItem, KeyDecision, Note, Summary, TranscriptionSegment } from "@/types";

export interface MeetingExport {
  note: Note;
  summary: Summary | null;
  actions: ActionItem[];
  decisions: KeyDecision[];
  segments: TranscriptionSegment[];
}

// How long the print-only copy of the document stays in the page if the
// webview never reports that printing finished.
const PRINT_CLEANUP_MS = 5 * 60_000;

function titleOf(note: Note): string {
  return note.title || note.filename;
}

function metaLine(note: Note): string {
  const parts = [formatDateTime(note.recordedAt ?? note.createdAt)];
  if (note.durationMs) parts.push(formatDuration(note.durationMs));
  return parts.join(" · ");
}

function timestamp(ms: number): string {
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mmss = `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return h > 0 ? `${h}:${mmss}` : mmss;
}

/** The sentences of one transcript block as a single paragraph. */
function blockText(segments: TranscriptionSegment[]): string {
  return segments.map((s) => s.sentence.trim()).join(" ");
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** A file name without characters that file systems reject. */
function safeFileName(name: string): string {
  return name.replace(/[\/\\:*?"<>|]/g, "-").trim() || "meeting";
}

// ─── Markdown ─────────────────────────────────────────────────────────────────

export function buildMarkdown({ note, summary, actions, decisions, segments }: MeetingExport): string {
  const out: string[] = [`# ${titleOf(note)}`, "", metaLine(note), ""];

  if (summary) {
    out.push("## Summary", "", summary.content.trim(), "");
  }
  if (actions.length > 0) {
    out.push("## Action Items", "");
    for (const item of actions) {
      const owner = item.assignee ? ` (${item.assignee})` : "";
      out.push(`- [${item.done ? "x" : " "}] ${item.text}${owner}`);
    }
    out.push("");
  }
  if (decisions.length > 0) {
    out.push("## Decisions", "");
    decisions.forEach((d, i) => out.push(`${i + 1}. ${d.text}`));
    out.push("");
  }
  if (segments.length > 0) {
    out.push("## Transcript", "");
    for (const block of groupSegments(segments)) {
      const speaker = block.speaker ? `**${block.speaker}** ` : "";
      out.push(`${speaker}\`${timestamp(block.beginMs)}\``, "", blockText(block.segments), "");
    }
  }
  return out.join("\n").trimEnd() + "\n";
}

// ─── HTML ─────────────────────────────────────────────────────────────────────

const DOCUMENT_CSS = `
  .fn-doc { font: 15px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #1F282E; }
  .fn-doc h1 { font-size: 26px; margin: 0 0 4px; }
  .fn-doc h2 { font-size: 18px; margin: 28px 0 8px; padding-bottom: 4px; border-bottom: 1px solid #d1cfc6; }
  .fn-doc h3 { font-size: 15px; margin: 18px 0 6px; }
  .fn-doc .fn-meta { color: #414E58; margin: 0 0 8px; }
  .fn-doc ul, .fn-doc ol { padding-left: 22px; }
  .fn-doc li { margin: 3px 0; }
  .fn-doc .fn-done { color: #414E58; text-decoration: line-through; }
  .fn-doc .fn-turn { margin: 14px 0 2px; }
  .fn-doc .fn-said { margin: 0; }
  .fn-doc .fn-time { color: #414E58; font-size: 13px; font-variant-numeric: tabular-nums; }
  .fn-doc .fn-speaker { font-weight: 600; }
`;

/** The document body, shared by the HTML file and the PDF print view. */
function buildBodyHtml({ note, summary, actions, decisions, segments }: MeetingExport): string {
  const out: string[] = [
    `<h1>${escapeHtml(titleOf(note))}</h1>`,
    `<p class="fn-meta">${escapeHtml(metaLine(note))}</p>`,
  ];

  if (summary) {
    out.push("<h2>Summary</h2>", renderToStaticMarkup(<ReactMarkdown>{summary.content}</ReactMarkdown>));
  }
  if (actions.length > 0) {
    out.push("<h2>Action Items</h2>", "<ul>");
    for (const item of actions) {
      const owner = item.assignee ? ` (${escapeHtml(item.assignee)})` : "";
      const cls = item.done ? ' class="fn-done"' : "";
      out.push(`<li${cls}>${escapeHtml(item.text)}${owner}</li>`);
    }
    out.push("</ul>");
  }
  if (decisions.length > 0) {
    out.push("<h2>Decisions</h2>", "<ol>");
    for (const d of decisions) out.push(`<li>${escapeHtml(d.text)}</li>`);
    out.push("</ol>");
  }
  if (segments.length > 0) {
    out.push("<h2>Transcript</h2>");
    for (const block of groupSegments(segments)) {
      const speaker = block.speaker ? `<span class="fn-speaker">${escapeHtml(block.speaker)}</span> ` : "";
      out.push(
        `<p class="fn-turn">${speaker}<span class="fn-time">${timestamp(block.beginMs)}</span></p>`,
        `<p class="fn-said">${escapeHtml(blockText(block.segments))}</p>`
      );
    }
  }
  return out.join("\n");
}

export function buildHtml(data: MeetingExport): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(titleOf(data.note))}</title>
<style>
  body { margin: 0; background: #ffffff; }
  .fn-doc { max-width: 760px; margin: 0 auto; padding: 40px 24px; }
${DOCUMENT_CSS}
</style>
</head>
<body>
<main class="fn-doc">
${buildBodyHtml(data)}
</main>
</body>
</html>
`;
}

// ─── Saving and printing ──────────────────────────────────────────────────────

/** Ask where to save, then write the file. Returns false if cancelled. */
async function saveText(defaultName: string, extension: string, label: string, content: string) {
  const path = await save({
    defaultPath: `${safeFileName(defaultName)}.${extension}`,
    filters: [{ name: label, extensions: [extension] }],
  });
  if (!path) return false;
  await writeFile(path, new TextEncoder().encode(content));
  return true;
}

export function exportMarkdown(data: MeetingExport) {
  return saveText(titleOf(data.note), "md", "Markdown", buildMarkdown(data));
}

export function exportHtml(data: MeetingExport) {
  return saveText(titleOf(data.note), "html", "HTML", buildHtml(data));
}

/**
 * Open the system print panel on a print-only copy of the document; its PDF
 * menu saves a PDF. The copy is hidden on screen and replaces the app's own
 * content on paper.
 */
export async function exportPdf(data: MeetingExport) {
  document.getElementById("fn-print-root")?.remove();
  document.getElementById("fn-print-style")?.remove();

  const style = document.createElement("style");
  style.id = "fn-print-style";
  style.textContent = `
    #fn-print-root { display: none; }
    @media print {
      body > *:not(#fn-print-root) { display: none !important; }
      html, body { overflow: visible !important; height: auto !important; background: #ffffff !important; }
      #fn-print-root { display: block; }
      @page { margin: 18mm; }
    }
    ${DOCUMENT_CSS}
  `;
  const root = document.createElement("div");
  root.id = "fn-print-root";
  root.className = "fn-doc";
  root.innerHTML = buildBodyHtml(data);
  document.head.appendChild(style);
  document.body.appendChild(root);

  const cleanup = () => {
    root.remove();
    style.remove();
    window.removeEventListener("afterprint", cleanup);
  };
  window.addEventListener("afterprint", cleanup);
  setTimeout(cleanup, PRINT_CLEANUP_MS);

  const previousTitle = document.title;
  document.title = safeFileName(titleOf(data.note)); // suggested PDF file name
  try {
    await invoke("print_window");
  } finally {
    document.title = previousTitle;
  }
}
