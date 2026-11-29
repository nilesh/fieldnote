import { useEffect, useState } from "react";
import { emit } from "@tauri-apps/api/event";
import { Eye, EyeOff, KeyRound, Settings2, Smartphone, Sparkles } from "lucide-react";
import { useSettingsStore } from "@/stores/settingsStore";
import { useThemeStore } from "@/stores/themeStore";
import type { AppSettings } from "@/types";
import {
  PROVIDERS,
  TRANSCRIPTION_MODELS,
  getProvider,
  isLocalTranscription,
} from "@/lib/models";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@/components/ui/select";

type Pane = "general" | "models" | "keys" | "device";

const PANES: { id: Pane; label: string; icon: React.ElementType }[] = [
  { id: "general", label: "General", icon: Settings2 },
  { id: "models", label: "AI Models", icon: Sparkles },
  { id: "keys", label: "API Keys", icon: KeyRound },
  { id: "device", label: "Device", icon: Smartphone },
];

// ─── Form building blocks ─────────────────────────────────────────────────────

/** One form row: right-aligned label on the left, control on the right. */
function Row({
  label,
  htmlFor,
  hint,
  children,
}: {
  label?: string;
  htmlFor?: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <>
      <Label htmlFor={htmlFor} className="pt-1.5 text-right text-[13px] font-normal">
        {label ? `${label}:` : ""}
      </Label>
      <div className="flex min-w-0 flex-col gap-1">
        {children}
        {hint && <p className="text-[11px] text-muted-foreground">{hint}</p>}
      </div>
    </>
  );
}

function Divider() {
  return <Separator className="col-span-2 my-2" />;
}

function CheckRow({
  id,
  label,
  checked,
  onChange,
}: {
  id: string;
  label: string;
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <div className="flex h-7 items-center gap-2">
      <Checkbox id={id} checked={checked} onCheckedChange={(v) => onChange(v === true)} />
      <Label htmlFor={id} className="text-[13px] font-normal">
        {label}
      </Label>
    </div>
  );
}

function ApiKeyInput({
  id,
  value,
  onChange,
  placeholder,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="flex items-center gap-1.5">
      <Input
        id={id}
        type={visible ? "text" : "password"}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="h-7 w-[300px] font-mono text-xs"
      />
      <Button
        variant="ghost"
        size="icon"
        className="h-7 w-7"
        aria-label={visible ? "Hide key" : "Show key"}
        onClick={() => setVisible(!visible)}
      >
        {visible ? <EyeOff /> : <Eye />}
      </Button>
    </div>
  );
}

const SELECT_CLASS = "h-7 w-[260px] text-[13px]";

// ─── Settings window ──────────────────────────────────────────────────────────

/**
 * Contents of the separate Settings window (opened with Command-comma).
 * Every change is saved immediately and broadcast to the main window.
 */
export default function SettingsWindow() {
  const { settings, save } = useSettingsStore();
  const t = useThemeStore((s) => s.t);
  const [pane, setPane] = useState<Pane>("general");
  const [form, setForm] = useState({ ...settings });

  useEffect(() => {
    setForm({ ...settings });
  }, [settings]);

  const apply = async (next: AppSettings) => {
    setForm(next);
    await save(next);
    await emit("settings-changed");
  };

  const set = <K extends keyof AppSettings>(key: K, value: AppSettings[K]) =>
    apply({ ...form, [key]: value });

  const provider = getProvider(form.defaultSummaryProvider);

  return (
    <div
      className="flex h-screen select-none flex-col text-[13px]"
      style={{ background: t.cCt, color: t.tx }}
    >
      {/* Preference tabs */}
      <div
        role="tablist"
        aria-label="Settings sections"
        className="flex shrink-0 justify-center gap-1 pb-2 pt-1.5"
        style={{ background: t.cTb, borderBottom: `1px solid ${t.cLn}` }}
      >
        {PANES.map(({ id, label, icon: Icon }) => {
          const active = pane === id;
          return (
            <Button
              key={id}
              role="tab"
              aria-selected={active}
              variant="ghost"
              onClick={() => setPane(id)}
              className="h-[52px] w-[84px] flex-col gap-1 text-[11px] [&_svg]:size-[22px]"
              style={{
                color: active ? t.ac : t.tx2,
                fontWeight: active ? 600 : 400,
                background: active ? t.bgA : "transparent",
              }}
            >
              <Icon strokeWidth={1.7} />
              {label}
            </Button>
          );
        })}
      </div>

      <div className="flex-1 overflow-y-auto px-10 py-7">
        <div className="grid grid-cols-[190px_minmax(0,1fr)] items-start gap-x-3 gap-y-2.5">
          {pane === "general" && (
            <>
              <Row label="Language" htmlFor="language" hint="Primary language for transcription.">
                <Select
                  value={form.defaultLanguage || "auto"}
                  onValueChange={(v) => set("defaultLanguage", v === "auto" ? "" : v)}
                >
                  <SelectTrigger id="language" className={SELECT_CLASS}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="en">English</SelectItem>
                    <SelectItem value="hi">Hindi</SelectItem>
                    <SelectItem value="es">Spanish</SelectItem>
                    <SelectItem value="auto">Auto-detect</SelectItem>
                  </SelectContent>
                </Select>
              </Row>
              <Divider />
              <Row label="After import">
                <CheckRow
                  id="auto-transcribe"
                  label="Transcribe automatically"
                  checked={form.autoTranscribeOnImport}
                  onChange={(v) => set("autoTranscribeOnImport", v)}
                />
                <CheckRow
                  id="auto-summarize"
                  label="Summarize after transcription"
                  checked={form.autoSummarizeAfterTranscript}
                  onChange={(v) => set("autoSummarizeAfterTranscript", v)}
                />
                <CheckRow
                  id="speakers"
                  label="Detect speakers when transcribing"
                  checked={form.speakerDetection}
                  onChange={(v) => set("speakerDetection", v)}
                />
              </Row>
              <Divider />
              <Row label="Notifications">
                <CheckRow
                  id="notifications"
                  label="Notify when imports and transcriptions finish"
                  checked={form.desktopNotifications}
                  onChange={(v) => set("desktopNotifications", v)}
                />
              </Row>
            </>
          )}

          {pane === "models" && (
            <>
              <Row
                label="Transcription"
                htmlFor="transcription"
                hint={
                  isLocalTranscription(form.transcriptionModel)
                    ? "Runs on this Mac. No API key needed."
                    : "Uses your OpenAI API key."
                }
              >
                <Select
                  value={form.transcriptionModel}
                  onValueChange={(v) =>
                    set("transcriptionModel", v as AppSettings["transcriptionModel"])
                  }
                >
                  <SelectTrigger id="transcription" className={SELECT_CLASS}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {TRANSCRIPTION_MODELS.map((m) => (
                      <SelectItem key={m.value} value={m.value}>
                        {m.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Row>
              <Divider />
              <Row label="Summary provider" htmlFor="provider">
                <Select
                  value={form.defaultSummaryProvider}
                  onValueChange={(v) => {
                    const next = v as AppSettings["defaultSummaryProvider"];
                    apply({
                      ...form,
                      defaultSummaryProvider: next,
                      defaultSummaryModel: getProvider(next).defaultModel,
                    });
                  }}
                >
                  <SelectTrigger id="provider" className={SELECT_CLASS}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {PROVIDERS.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        {p.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Row>
              <Row
                label="Summary model"
                htmlFor="model"
                hint={
                  provider.keyField === null
                    ? "Uses the Claude login already on this Mac."
                    : `Uses your ${provider.label} API key.`
                }
              >
                <Select
                  value={form.defaultSummaryModel}
                  onValueChange={(v) =>
                    set("defaultSummaryModel", v as AppSettings["defaultSummaryModel"])
                  }
                >
                  <SelectTrigger id="model" className={SELECT_CLASS}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {provider.models.map((m) => (
                      <SelectItem key={m.value} value={m.value}>
                        {m.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Row>
              <Divider />
              <Row
                label="Summary prompt"
                htmlFor="prompt"
                hint="Instructions sent to the model when it writes a summary."
              >
                <Textarea
                  id="prompt"
                  value={form.summarySystemPrompt}
                  onChange={(e) => set("summarySystemPrompt", e.target.value)}
                  rows={5}
                  className="select-text text-[13px]"
                />
              </Row>
            </>
          )}

          {pane === "keys" && (
            <>
              <Row label="OpenAI" htmlFor="key-openai" hint="For OpenAI transcription and GPT models.">
                <ApiKeyInput
                  id="key-openai"
                  value={form.openaiApiKey}
                  onChange={(v) => set("openaiApiKey", v)}
                  placeholder="sk-..."
                />
              </Row>
              <Row label="Anthropic" htmlFor="key-anthropic" hint="For Claude models through the API.">
                <ApiKeyInput
                  id="key-anthropic"
                  value={form.anthropicApiKey}
                  onChange={(v) => set("anthropicApiKey", v)}
                  placeholder="sk-ant-..."
                />
              </Row>
              <Row label="xAI" htmlFor="key-xai" hint="For Grok models.">
                <ApiKeyInput
                  id="key-xai"
                  value={form.xaiApiKey}
                  onChange={(v) => set("xaiApiKey", v)}
                  placeholder="xai-..."
                />
              </Row>
              <Row label="Moonshot" htmlFor="key-moonshot" hint="For Kimi models.">
                <ApiKeyInput
                  id="key-moonshot"
                  value={form.moonshotApiKey}
                  onChange={(v) => set("moonshotApiKey", v)}
                  placeholder="sk-..."
                />
              </Row>
              <Divider />
              <Row>
                <p className="text-[11px] text-muted-foreground">
                  Local Whisper and Claude (local login) need no key.
                </p>
              </Row>
            </>
          )}

          {pane === "device" && (
            <>
              <Row label="When connected">
                <CheckRow
                  id="auto-transfer"
                  label="Import new recordings automatically"
                  checked={form.autoTransferOnConnect}
                  onChange={(v) => set("autoTransferOnConnect", v)}
                />
              </Row>
              <Divider />
              <Row>
                <p className="text-[11px] text-muted-foreground">
                  Accepted audio formats: .hda, .wav, .mp3, .m4a, .ogg
                </p>
              </Row>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
