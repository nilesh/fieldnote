/**
 * Transcription via the OpenAI audio transcription API or local Whisper
 * Sends an audio file and returns timestamped segments.
 */

import { fetch } from "@tauri-apps/plugin-http";
import { invoke } from "@tauri-apps/api/core";
import { readFile } from "@tauri-apps/plugin-fs";
import type { AppSettings, TranscriptionSegment, TranscriptionModel } from "@/types";
import { isLocalTranscription, localWhisperModel } from "@/lib/models";
import { assignSpeakers, type SpeakerTurn } from "@/lib/transcript";

const WHISPER_URL = "https://api.openai.com/v1/audio/transcriptions";

export interface WhisperSegment {
  id: number;
  start: number;
  end: number;
  text: string;
  /** Set by speaker detection; absent or null when it has not run. */
  speaker?: string | null;
}

export async function transcribeAudio(
  apiKey: string,
  audioData: Uint8Array,
  filename: string,
  language?: string,
  model: TranscriptionModel = "whisper-1"
): Promise<WhisperSegment[]> {
  const blob = new Blob([audioData.buffer as ArrayBuffer], { type: "audio/mpeg" });
  const form = new FormData();
  form.append("file", blob, filename);
  form.append("model", model);
  // Only whisper-1 returns segment timestamps; gpt-transcribe returns plain text.
  if (model === "whisper-1") {
    form.append("response_format", "verbose_json");
    form.append("timestamp_granularities[]", "segment");
  }
  if (language) {
    form.append("language", language);
  }

  const resp = await fetch(WHISPER_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
    },
    body: form,
  });

  if (!resp.ok) {
    const err = await resp.text();
    throw new Error(`Transcription API error ${resp.status}: ${err}`);
  }

  const result = await resp.json() as { segments?: WhisperSegment[]; text?: string };
  if (result.segments?.length) return result.segments;
  // No timestamps available: keep the whole transcript as one segment.
  const text = result.text?.trim();
  return text ? [{ id: 0, start: 0, end: 0, text }] : [];
}

/**
 * Transcribe an audio file with the model chosen in Settings: on this Mac for
 * the local Whisper options, otherwise through the OpenAI API.
 */
export async function transcribeFile(
  settings: AppSettings,
  audioPath: string,
  filename: string
): Promise<WhisperSegment[]> {
  const model = settings.transcriptionModel;
  const language = settings.defaultLanguage || undefined;

  if (isLocalTranscription(model)) {
    return invoke<WhisperSegment[]>("transcribe_local", {
      filePath: audioPath,
      model: localWhisperModel(model),
      language,
    });
  }

  const audioData = await readFile(audioPath);
  return transcribeAudio(settings.openaiApiKey, audioData, filename, language, model);
}

/**
 * Work out who speaks when (locally, whichever transcription model was used)
 * and attach a speaker to each segment.
 */
export async function detectSpeakers(
  audioPath: string,
  segments: WhisperSegment[]
): Promise<WhisperSegment[]> {
  const turns = await invoke<SpeakerTurn[]>("detect_speakers_local", { filePath: audioPath });
  return assignSpeakers(segments, turns);
}

/** Why transcription cannot run with the current settings, or null if it can. */
export function transcriptionBlocker(settings: AppSettings): string | null {
  if (isLocalTranscription(settings.transcriptionModel) || settings.openaiApiKey) return null;
  return "OpenAI API key not set. Add it in Settings, or choose a Local Whisper transcription model.";
}

/** Convert Whisper segments to our TranscriptionSegment format */
export function toTranscriptionSegments(
  noteId: string,
  segments: WhisperSegment[],
  model: string
): Omit<TranscriptionSegment, "id">[] {
  return segments.map((s) => ({
    noteId,
    beginMs: Math.round(s.start * 1000),
    endMs: Math.round(s.end * 1000),
    sentence: s.text.trim(),
    speaker: s.speaker ?? null,
    model,
    createdAt: Date.now(),
  }));
}
