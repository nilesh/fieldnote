//! Diagnostic for the local AI tools (no API keys).
//! Run from src-tauri/:
//!   cargo run --example local_ai_probe -- transcribe <audio_file> [base|small|turbo] [language]
//! Transcription uses the same models folder as the app.
//!   cargo run --example local_ai_probe -- speakers <audio_file>
//!   cargo run --example local_ai_probe -- summarize [model]
use fieldnote_lib::local_ai::{summarize_with_claude_cli, transcribe_with_whisper_cpp};

#[tokio::main]
async fn main() {
    let args: Vec<String> = std::env::args().collect();
    let arg = |i: usize| args.get(i).cloned();
    let started = std::time::Instant::now();

    match arg(1).as_deref() {
        Some("transcribe") => {
            let file = arg(2).expect("audio file path");
            let model = arg(3).unwrap_or_else(|| "base".to_string());
            let models_dir = std::path::PathBuf::from(std::env::var("HOME").expect("HOME"))
                .join("Library/Application Support/com.fieldnote.app/models");
            let report = |stage, percent: Option<u8>| match percent {
                Some(p) => println!("  progress: {stage:?} {p}%"),
                None => println!("  progress: {stage:?}"),
            };
            match transcribe_with_whisper_cpp(&models_dir, &file, &model, arg(4), &report).await {
                Ok(segs) => {
                    println!("transcribe OK: {} segments in {:.1}s", segs.len(), started.elapsed().as_secs_f32());
                    for s in segs.iter().take(5) {
                        println!("  [{:.1}-{:.1}] {}", s.start, s.end, s.text.trim());
                    }
                }
                Err(e) => { println!("TRANSCRIBE ERR: {e}"); std::process::exit(1); }
            }
        }
        Some("speakers") => {
            let file = arg(2).expect("audio file path");
            let models_dir = std::path::PathBuf::from(std::env::var("HOME").expect("HOME"))
                .join("Library/Application Support/com.fieldnote.app/models");
            let report = |stage, percent: Option<u8>| {
                if percent.map_or(true, |p| p % 20 == 0) {
                    println!("  progress: {stage:?} {percent:?}");
                }
            };
            match fieldnote_lib::local_ai::detect_speakers(&models_dir, &file, &report).await {
                Ok(turns) => {
                    let voices: std::collections::BTreeSet<u32> = turns.iter().map(|t| t.speaker).collect();
                    println!("speakers OK: {} turns, {} voices in {:.1}s", turns.len(), voices.len(), started.elapsed().as_secs_f32());
                    for t in turns.iter().take(8) {
                        println!("  [{:.1}-{:.1}] speaker {}", t.start, t.end, t.speaker);
                    }
                }
                Err(e) => { println!("SPEAKERS ERR: {e}"); std::process::exit(1); }
            }
        }
        Some("summarize") => {
            let model = arg(2).unwrap_or_else(|| "claude-haiku-5-5".to_string());
            let system = "You are a meeting notes assistant. Reply with a two-bullet summary only.".to_string();
            let prompt = "Please summarize this transcript:\n\n[00:00] A: We agreed to ship the USB fix on Friday.\n[00:10] B: I will write the release notes.".to_string();
            match summarize_with_claude_cli(model, system, prompt).await {
                Ok(text) => println!("summarize OK in {:.1}s:\n{text}", started.elapsed().as_secs_f32()),
                Err(e) => { println!("SUMMARIZE ERR: {e}"); std::process::exit(1); }
            }
        }
        _ => println!("usage: local_ai_probe transcribe <audio_file> [model] [language] | speakers <audio_file> | summarize [model]"),
    }
}
