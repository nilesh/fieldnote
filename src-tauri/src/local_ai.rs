//! Local AI tools run as subprocesses: no API keys involved.
//!
//!   - Transcription: whisper.cpp (`whisper-cli`). Model files are downloaded
//!     to the app data dir on first use.
//!   - Summaries: the `claude` CLI (Claude Code) in print mode, which uses the
//!     login already stored on this machine.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use tauri::{Emitter, Manager};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

/// Directories where Homebrew and user-level installers put CLI tools. Apps
/// launched from Finder do not inherit the shell PATH, so these are searched
/// explicitly and passed on to child processes.
fn tool_dirs() -> Vec<PathBuf> {
    let mut dirs = vec![
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
    ];
    if let Some(home) = std::env::var_os("HOME") {
        let home = PathBuf::from(home);
        dirs.push(home.join(".local/bin"));
        dirs.push(home.join(".claude/local"));
    }
    if let Some(path) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&path));
    }
    dirs
}

fn find_tool(name: &str) -> Option<PathBuf> {
    tool_dirs().into_iter().map(|d| d.join(name)).find(|p| p.is_file())
}

fn child_path() -> std::ffi::OsString {
    std::env::join_paths(tool_dirs()).unwrap_or_default()
}

/// Last few lines of a tool's stderr, for error messages.
fn stderr_tail(stderr: &[u8]) -> String {
    let text = String::from_utf8_lossy(stderr);
    let lines: Vec<&str> = text.lines().filter(|l| !l.trim().is_empty()).collect();
    lines[lines.len().saturating_sub(4)..].join(" | ")
}

// ─── Transcription ────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LocalSegment {
    pub id: u32,
    pub start: f64,
    pub end: f64,
    pub text: String,
}

#[derive(Deserialize)]
struct WhisperCppOutput {
    #[serde(default)]
    transcription: Vec<WhisperCppSegment>,
}

#[derive(Deserialize)]
struct WhisperCppSegment {
    offsets: WhisperCppOffsets,
    text: String,
}

/// Segment start and end in milliseconds.
#[derive(Deserialize)]
struct WhisperCppOffsets {
    from: u64,
    to: u64,
}

const MODEL_BASE_URL: &str = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main";

/// GGML file for a model option ("base", "small", "turbo").
fn model_file_name(model: &str) -> Result<&'static str, String> {
    match model {
        "base" => Ok("ggml-base.bin"),
        "small" => Ok("ggml-small.bin"),
        "turbo" => Ok("ggml-large-v3-turbo-q5_0.bin"),
        other => Err(format!("Unknown local Whisper model: {other}")),
    }
}

/// Run a tool to completion, returning an error with its stderr tail on failure.
async fn run_tool(mut cmd: tokio::process::Command, name: &str) -> Result<(), String> {
    let out = cmd
        .env("PATH", child_path())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .output()
        .await
        .map_err(|e| format!("Failed to run {name}: {e}"))?;
    if out.status.success() {
        Ok(())
    } else {
        Err(format!(
            "{name} exited with code {}: {}",
            out.status.code().unwrap_or(-1),
            stderr_tail(&out.stderr)
        ))
    }
}

/// A step of local transcription, reported while it runs.
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum TranscriptionStage {
    /// Downloading the Whisper model (first use only).
    DownloadingModel,
    /// Converting the recording to the audio format Whisper needs.
    PreparingAudio,
    /// Whisper is running; `percent` is reported for this stage.
    Transcribing,
    /// Working out who speaks when; `percent` is reported for this stage.
    DetectingSpeakers,
}

/// Called with each stage change and, while transcribing, each percentage.
pub type ProgressFn<'a> = &'a (dyn Fn(TranscriptionStage, Option<u8>) + Send + Sync);

/// "whisper_print_progress_callback: progress =  11%" to 11.
fn parse_whisper_progress(line: &str) -> Option<u8> {
    let rest = line.split("progress =").nth(1)?;
    rest.trim().trim_end_matches('%').trim().parse().ok()
}

/// Run whisper-cli, reporting the percentages it prints on stderr.
async fn run_whisper(mut cmd: tokio::process::Command, progress: ProgressFn<'_>) -> Result<(), String> {
    let mut child = cmd
        .env("PATH", child_path())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed to run whisper-cli: {e}"))?;

    let stderr = child.stderr.take().ok_or("whisper-cli stderr unavailable")?;
    let mut lines = BufReader::new(stderr).lines();
    let mut tail: Vec<String> = Vec::new();
    while let Ok(Some(line)) = lines.next_line().await {
        if let Some(percent) = parse_whisper_progress(&line) {
            progress(TranscriptionStage::Transcribing, Some(percent.min(100)));
        } else if !line.trim().is_empty() {
            // Keep the last few lines for the error message.
            if tail.len() == 4 {
                tail.remove(0);
            }
            tail.push(line);
        }
    }

    let status = child.wait().await.map_err(|e| format!("Failed to run whisper-cli: {e}"))?;
    if status.success() {
        Ok(())
    } else {
        Err(format!(
            "whisper-cli exited with code {}: {}",
            status.code().unwrap_or(-1),
            tail.join(" | ")
        ))
    }
}

/// Return the path of the model file, downloading it on first use.
async fn ensure_model(
    models_dir: &Path,
    model: &str,
    progress: ProgressFn<'_>,
) -> Result<PathBuf, String> {
    let file_name = model_file_name(model)?;
    let path = models_dir.join(file_name);
    if path.is_file() {
        return Ok(path);
    }
    progress(TranscriptionStage::DownloadingModel, None);

    download_file(&format!("{MODEL_BASE_URL}/{file_name}"), &path)
        .await
        .map_err(|e| {
            format!(
                "Could not download the Whisper model {file_name}. Check your internet \
                 connection and free disk space (models are 150 to 600 MB). Details: {e}"
            )
        })?;
    Ok(path)
}

/// Download `url` to `dest`, through a `.part` file so a failed download
/// never leaves a truncated file in place.
async fn download_file(url: &str, dest: &Path) -> Result<(), String> {
    if let Some(dir) = dest.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let mut partial = dest.as_os_str().to_owned();
    partial.push(".part");
    let partial = PathBuf::from(partial);

    let mut curl = tokio::process::Command::new("/usr/bin/curl");
    curl.args(["--fail", "--location", "--silent", "--show-error", "--output"])
        .arg(&partial)
        .arg(url);
    if let Err(e) = run_tool(curl, "curl").await {
        let _ = std::fs::remove_file(&partial);
        return Err(e);
    }
    std::fs::rename(&partial, dest).map_err(|e| e.to_string())
}

/// Transcribe an audio file with whisper.cpp (`whisper-cli`) and return its
/// timestamped segments. `model` is "base", "small" or "turbo"; the model file
/// is kept in `models_dir` and downloaded there the first time it is used.
pub async fn transcribe_with_whisper_cpp(
    models_dir: &Path,
    file_path: &str,
    model: &str,
    language: Option<String>,
    progress: ProgressFn<'_>,
) -> Result<Vec<LocalSegment>, String> {
    let whisper = find_tool("whisper-cli").ok_or_else(|| {
        "Local Whisper is not installed. Install it with: brew install whisper-cpp".to_string()
    })?;
    let ffmpeg = find_tool("ffmpeg")
        .ok_or_else(|| "ffmpeg is not installed. Install it with: brew install ffmpeg".to_string())?;

    // Only an existing local file is accepted: ffmpeg would otherwise treat
    // a URL or protocol string as something to fetch.
    let audio = std::fs::canonicalize(file_path)
        .ok()
        .filter(|p| p.is_file())
        .ok_or_else(|| format!("Audio file not found: {file_path}"))?;
    let mut ffmpeg_input = std::ffi::OsString::from("file:");
    ffmpeg_input.push(&audio);

    let model_path = ensure_model(models_dir, model, progress).await?;

    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let work_dir = std::env::temp_dir().join(format!("fieldnote-whisper-{nanos}"));
    std::fs::create_dir_all(&work_dir).map_err(|e| e.to_string())?;

    let result = async {
        // whisper.cpp expects 16 kHz mono WAV.
        progress(TranscriptionStage::PreparingAudio, None);
        let wav = work_dir.join("audio.wav");
        let mut convert = tokio::process::Command::new(ffmpeg);
        convert
            .args(["-y", "-protocol_whitelist", "file", "-i"])
            .arg(&ffmpeg_input)
            .args(["-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le"])
            .arg(&wav);
        run_tool(convert, "ffmpeg").await?;

        let out_prefix = work_dir.join("transcript");
        let lang = language
            .filter(|l| !l.is_empty())
            .unwrap_or_else(|| "auto".to_string());
        let mut transcribe = tokio::process::Command::new(whisper);
        transcribe
            .arg("-m")
            .arg(&model_path)
            .arg("-f")
            .arg(&wav)
            // -mc 0: do not feed earlier text back in as context. With context,
            // one repeated phrase in a quiet stretch can lock the decoder into
            // repeating it for the rest of the recording.
            .args(["-mc", "0"])
            // -pp prints a percentage on stderr as the audio is processed.
            .args(["-l", &lang, "-oj", "-np", "-pp", "-of"])
            .arg(&out_prefix);
        progress(TranscriptionStage::Transcribing, Some(0));
        run_whisper(transcribe, progress).await?;

        let json = std::fs::read_to_string(out_prefix.with_extension("json"))
            .map_err(|e| format!("whisper-cli produced no transcript: {e}"))?;
        let parsed: WhisperCppOutput = serde_json::from_str(&json)
            .map_err(|e| format!("Unreadable whisper-cli output: {e}"))?;

        Ok(parsed
            .transcription
            .into_iter()
            .filter(|s| !s.text.trim().is_empty())
            .enumerate()
            .map(|(i, s)| LocalSegment {
                id: i as u32,
                start: s.offsets.from as f64 / 1000.0,
                end: s.offsets.to as f64 / 1000.0,
                text: s.text,
            })
            .collect())
    }
    .await;

    let _ = std::fs::remove_dir_all(&work_dir);
    result
}

/// Tauri command: local transcription with models stored in the app data dir.
#[tauri::command]
pub async fn transcribe_local(
    app: tauri::AppHandle,
    file_path: String,
    model: String,
    language: Option<String>,
) -> Result<Vec<LocalSegment>, String> {
    let models_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("models");

    // Progress goes to the frontend as "transcription-progress" events.
    let emitter = app.clone();
    let path_for_events = file_path.clone();
    let report = move |stage: TranscriptionStage, percent: Option<u8>| {
        let _ = emitter.emit(
            "transcription-progress",
            serde_json::json!({ "filePath": path_for_events, "stage": stage, "percent": percent }),
        );
    };
    transcribe_with_whisper_cpp(&models_dir, &file_path, &model, language, &report).await
}

// ─── Speaker detection ────────────────────────────────────────────────────────

/// A stretch of audio attributed to one speaker.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpeakerTurn {
    /// Seconds from the start of the recording.
    pub start: f64,
    pub end: f64,
    /// Zero-based index of the voice; the same index is the same person.
    pub speaker: u32,
}

const DIARIZE_SCRIPT: &str = include_str!("../resources/diarize.py");

const SHERPA_RELEASES: &str = "https://github.com/k2-fsa/sherpa-onnx/releases/download";
const SEGMENTATION_ARCHIVE: &str = "sherpa-onnx-pyannote-segmentation-3-0";
const SEGMENTATION_FILE: &str = "speaker-segmentation.onnx";
const EMBEDDING_FILE: &str = "nemo_en_titanet_small.onnx";

/// Return the two speaker-detection models, downloading them on first use
/// (about 45 MB together).
async fn ensure_speaker_models(
    models_dir: &Path,
    progress: ProgressFn<'_>,
) -> Result<(PathBuf, PathBuf), String> {
    let segmentation = models_dir.join(SEGMENTATION_FILE);
    let embedding = models_dir.join(EMBEDDING_FILE);
    let explain = |e: String| {
        format!(
            "Could not download the speaker-detection models. Check your internet connection. \
             Details: {e}"
        )
    };

    if !embedding.is_file() {
        progress(TranscriptionStage::DownloadingModel, None);
        let url = format!("{SHERPA_RELEASES}/speaker-recongition-models/{EMBEDDING_FILE}");
        download_file(&url, &embedding).await.map_err(explain)?;
    }

    if !segmentation.is_file() {
        progress(TranscriptionStage::DownloadingModel, None);
        // Published as an archive; only the model file inside it is kept.
        let archive = models_dir.join(format!("{SEGMENTATION_ARCHIVE}.tar.bz2"));
        let url = format!("{SHERPA_RELEASES}/speaker-segmentation-models/{SEGMENTATION_ARCHIVE}.tar.bz2");
        download_file(&url, &archive).await.map_err(explain)?;

        let mut tar = tokio::process::Command::new("/usr/bin/tar");
        tar.arg("-xjf")
            .arg(&archive)
            .arg("-C")
            .arg(models_dir)
            .arg(format!("{SEGMENTATION_ARCHIVE}/model.onnx"));
        let extracted = run_tool(tar, "tar").await;
        let _ = std::fs::remove_file(&archive);
        extracted?;

        let unpacked_dir = models_dir.join(SEGMENTATION_ARCHIVE);
        std::fs::rename(unpacked_dir.join("model.onnx"), &segmentation).map_err(|e| e.to_string())?;
        let _ = std::fs::remove_dir(&unpacked_dir);
    }

    Ok((segmentation, embedding))
}

/// Work out who speaks when, using sherpa-onnx run through `uv`. The first
/// run also lets `uv` fetch the Python packages it needs.
pub async fn detect_speakers(
    models_dir: &Path,
    file_path: &str,
    progress: ProgressFn<'_>,
) -> Result<Vec<SpeakerTurn>, String> {
    let uv = find_tool("uv").ok_or_else(|| {
        "Speaker detection needs uv. Install it with: brew install uv".to_string()
    })?;
    let ffmpeg = find_tool("ffmpeg")
        .ok_or_else(|| "ffmpeg is not installed. Install it with: brew install ffmpeg".to_string())?;

    let audio = std::fs::canonicalize(file_path)
        .ok()
        .filter(|p| p.is_file())
        .ok_or_else(|| format!("Audio file not found: {file_path}"))?;
    let mut ffmpeg_input = std::ffi::OsString::from("file:");
    ffmpeg_input.push(&audio);

    let (segmentation, embedding) = ensure_speaker_models(models_dir, progress).await?;

    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let work_dir = std::env::temp_dir().join(format!("fieldnote-speakers-{nanos}"));
    std::fs::create_dir_all(&work_dir).map_err(|e| e.to_string())?;

    let result = async {
        progress(TranscriptionStage::PreparingAudio, None);
        let wav = work_dir.join("audio.wav");
        let mut convert = tokio::process::Command::new(ffmpeg);
        convert
            .args(["-y", "-protocol_whitelist", "file", "-i"])
            .arg(&ffmpeg_input)
            .args(["-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le"])
            .arg(&wav);
        run_tool(convert, "ffmpeg").await?;

        let script = work_dir.join("diarize.py");
        std::fs::write(&script, DIARIZE_SCRIPT).map_err(|e| e.to_string())?;

        progress(TranscriptionStage::DetectingSpeakers, Some(0));
        let mut child = tokio::process::Command::new(uv)
            .args(["run", "--no-project", "--quiet"])
            .args(["--with", "sherpa-onnx", "--with", "numpy", "python"])
            .arg(&script)
            .arg(&segmentation)
            .arg(&embedding)
            .arg(&wav)
            .current_dir(&work_dir)
            .env("PATH", child_path())
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("Failed to run uv: {e}"))?;

        // Progress arrives on stderr while the turns are collected from stdout.
        let stderr = child.stderr.take().ok_or("uv stderr unavailable")?;
        let mut stdout = child.stdout.take().ok_or("uv stdout unavailable")?;
        let reader = tokio::spawn(async move {
            let mut out = Vec::new();
            let _ = tokio::io::AsyncReadExt::read_to_end(&mut stdout, &mut out).await;
            out
        });

        let mut lines = BufReader::new(stderr).lines();
        let mut tail: Vec<String> = Vec::new();
        while let Ok(Some(line)) = lines.next_line().await {
            if let Some(percent) = line.strip_prefix("progress ").and_then(|p| p.trim().parse::<u8>().ok()) {
                progress(TranscriptionStage::DetectingSpeakers, Some(percent.min(100)));
            } else if !line.trim().is_empty() {
                if tail.len() == 4 {
                    tail.remove(0);
                }
                tail.push(line);
            }
        }

        let status = child.wait().await.map_err(|e| format!("Failed to run uv: {e}"))?;
        let output = reader.await.map_err(|e| e.to_string())?;
        if !status.success() {
            return Err(format!(
                "Speaker detection failed (exit code {}): {}",
                status.code().unwrap_or(-1),
                tail.join(" | ")
            ));
        }
        serde_json::from_slice::<Vec<SpeakerTurn>>(&output)
            .map_err(|e| format!("Unreadable speaker-detection output: {e}"))
    }
    .await;

    let _ = std::fs::remove_dir_all(&work_dir);
    result
}

/// Tauri command: local speaker detection for an audio file.
#[tauri::command]
pub async fn detect_speakers_local(
    app: tauri::AppHandle,
    file_path: String,
) -> Result<Vec<SpeakerTurn>, String> {
    let models_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("models");
    let emitter = app.clone();
    let path_for_events = file_path.clone();
    let report = move |stage: TranscriptionStage, percent: Option<u8>| {
        let _ = emitter.emit(
            "transcription-progress",
            serde_json::json!({ "filePath": path_for_events, "stage": stage, "percent": percent }),
        );
    };
    detect_speakers(&models_dir, &file_path, &report).await
}

// ─── Summaries ────────────────────────────────────────────────────────────────

#[derive(Deserialize)]
struct ClaudeResult {
    #[serde(default)]
    is_error: bool,
    #[serde(default)]
    result: String,
}

/// Generate text with the local `claude` CLI using the machine's Claude login.
/// Runs with no tools and none of the user's Claude Code customisations, so
/// it behaves as a plain text model.
#[tauri::command]
pub async fn summarize_with_claude_cli(
    model: String,
    system_prompt: String,
    prompt: String,
) -> Result<String, String> {
    let claude = find_tool("claude").ok_or_else(|| {
        "Claude Code is not installed. Install it and sign in, or choose another summary provider."
            .to_string()
    })?;

    let mut child = tokio::process::Command::new(claude)
        .args(["-p", "--safe-mode", "--no-session-persistence"])
        .args(["--tools", ""])
        .args(["--model", &model])
        .args(["--system-prompt", &system_prompt])
        .args(["--output-format", "json"])
        // A neutral directory, so no project instructions are picked up.
        .current_dir(std::env::temp_dir())
        .env("PATH", child_path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed to run claude: {e}"))?;

    // Write the prompt while the output is being collected, so a long
    // transcript cannot stall on a full pipe.
    let mut stdin = child.stdin.take().ok_or("claude stdin unavailable")?;
    let writer = tokio::spawn(async move {
        let _ = stdin.write_all(prompt.as_bytes()).await;
        let _ = stdin.shutdown().await;
    });

    let out = child
        .wait_with_output()
        .await
        .map_err(|e| format!("Failed to run claude: {e}"))?;
    let _ = writer.await;

    // Print mode reports failures (such as not being signed in) in the JSON
    // result as well as through the exit code.
    let parsed: Option<ClaudeResult> = serde_json::from_slice(&out.stdout).ok();
    match parsed {
        Some(r) if !r.is_error && out.status.success() => Ok(r.result),
        Some(r) => Err(format!("Claude Code error: {}", r.result)),
        None => Err(format!(
            "claude exited with code {}: {}",
            out.status.code().unwrap_or(-1),
            stderr_tail(&out.stderr)
        )),
    }
}
