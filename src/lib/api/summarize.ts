/**
 * Summarization via Anthropic Claude (API key or local Claude Code login)
 * or an OpenAI-compatible API (OpenAI, xAI, Moonshot)
 */

import { fetch } from "@tauri-apps/plugin-http";
import { invoke } from "@tauri-apps/api/core";
import type { TranscriptionSegment, LLMProvider, SummaryModel } from "@/types";
import { resolveModel } from "@/lib/models";

const DEFAULT_SYSTEM_PROMPT = `You are a meeting notes assistant. Given a transcript, produce a structured markdown summary with:

## Overview
A 2-3 sentence summary of the conversation.

## Key Points
The most important topics discussed.

## Decisions
Any decisions made.

## Action Items
Concrete next steps with owners if mentioned.

## Notes
Any other relevant details.

Be concise. Use bullet points. Do not pad with filler.`;

function buildTranscriptText(segments: TranscriptionSegment[]): string {
  return segments
    .map((s) => {
      const minutes = Math.floor(s.beginMs / 60000);
      const seconds = Math.floor((s.beginMs % 60000) / 1000);
      const ts = `[${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}]`;
      const speaker = s.speaker ? `${s.speaker}: ` : "";
      return `${ts} ${speaker}${s.sentence}`;
    })
    .join("\n");
}

// ─── Anthropic ────────────────────────────────────────────────────────────────

export async function summarizeWithClaude(
  apiKey: string,
  segments: TranscriptionSegment[],
  model: SummaryModel = "claude-sonnet-5-5",
  systemPrompt: string = DEFAULT_SYSTEM_PROMPT
): Promise<string> {
  const transcript = buildTranscriptText(segments);

  // If a safety classifier declines the request, let the API re-run it on a
  // fallback model. Haiku has no server-side fallback, so it is left out there.
  const useFallbacks = !model.startsWith("claude-haiku");

  const resp = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
      ...(useFallbacks ? { "anthropic-beta": "server-side-fallback-2026-07-01" } : {}),
    },
    body: JSON.stringify({
      model,
      // Thinking is always on for current models and counts towards this cap.
      max_tokens: 16000,
      ...(useFallbacks ? { fallbacks: "default" } : {}),
      system: systemPrompt,
      messages: [
        {
          role: "user",
          content: `Please summarize this transcript:\n\n${transcript}`,
        },
      ],
    }),
  });

  if (!resp.ok) {
    const err = await resp.text();
    throw new Error(`Anthropic API error ${resp.status}: ${err}`);
  }

  const result = await resp.json() as {
    content: { type: string; text?: string }[];
    stop_reason: string | null;
  };

  if (result.stop_reason === "refusal") {
    throw new Error("Claude declined to summarize this transcript.");
  }

  const text = result.content
    .filter((c) => c.type === "text")
    .map((c) => c.text ?? "")
    .join("");

  if (!text && result.stop_reason === "max_tokens") {
    throw new Error("Claude ran out of output tokens before writing a summary.");
  }

  return text;
}

// ─── Claude Code (local login) ────────────────────────────────────────────────

/** Summarize through the local `claude` CLI, using this Mac's Claude login. */
export async function summarizeWithClaudeCode(
  segments: TranscriptionSegment[],
  model: SummaryModel,
  systemPrompt: string = DEFAULT_SYSTEM_PROMPT
): Promise<string> {
  return invoke<string>("summarize_with_claude_cli", {
    model,
    systemPrompt,
    prompt: `Please summarize this transcript:\n\n${buildTranscriptText(segments)}`,
  });
}

// ─── OpenAI-compatible (OpenAI, xAI, Moonshot) ────────────────────────────────

type ChatCompletionsProvider = Exclude<LLMProvider, "anthropic" | "claude-code">;

const CHAT_COMPLETIONS: Record<ChatCompletionsProvider, { label: string; url: string }> = {
  openai: { label: "OpenAI", url: "https://api.openai.com/v1/chat/completions" },
  xai: { label: "xAI", url: "https://api.x.ai/v1/chat/completions" },
  moonshot: { label: "Moonshot", url: "https://api.moonshot.ai/v1/chat/completions" },
};

export async function summarizeWithChatCompletions(
  provider: ChatCompletionsProvider,
  apiKey: string,
  segments: TranscriptionSegment[],
  model: SummaryModel,
  systemPrompt: string = DEFAULT_SYSTEM_PROMPT
): Promise<string> {
  const transcript = buildTranscriptText(segments);
  const { label, url } = CHAT_COMPLETIONS[provider];

  const resp = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    // No output-token cap: the parameter name differs between these providers,
    // and reasoning tokens would count against it.
    body: JSON.stringify({
      model,
      messages: [
        { role: "system", content: systemPrompt },
        {
          role: "user",
          content: `Please summarize this transcript:\n\n${transcript}`,
        },
      ],
    }),
  });

  if (!resp.ok) {
    const err = await resp.text();
    throw new Error(`${label} API error ${resp.status}: ${err}`);
  }

  const result = await resp.json() as {
    choices: { message: { content: string | null } }[];
  };

  return result.choices[0]?.message?.content ?? "";
}

// ─── Unified ──────────────────────────────────────────────────────────────────

export async function summarize(
  provider: LLMProvider,
  apiKey: string,
  segments: TranscriptionSegment[],
  model: SummaryModel,
  systemPrompt: string
): Promise<string> {
  // Fall back to the provider's default if the model belongs to another provider
  const m = resolveModel(provider, model);
  if (provider === "anthropic") {
    return summarizeWithClaude(apiKey, segments, m, systemPrompt);
  }
  if (provider === "claude-code") {
    return summarizeWithClaudeCode(segments, m, systemPrompt);
  }
  return summarizeWithChatCompletions(provider, apiKey, segments, m, systemPrompt);
}
