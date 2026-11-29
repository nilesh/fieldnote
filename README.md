# FieldNote

Desktop companion app for the **HiDock P1** voice recorder. Import recordings over USB, transcribe them, generate meeting summaries, and manage the device itself, without the HiNotes web app. It can run with no API keys at all: transcription on your Mac with Whisper, summaries through your local Claude login.

![FieldNote showing the recordings on a connected HiDock P1, with device status on the right](docs/screenshots/device-files.png)

## Features

### Recordings
- **USB import**: detects a connected HiDock and transfers recordings directly, using the device's own USB protocol
- **Three-pane library**: sidebar, meeting list grouped by day, and the selected meeting with its player, transcript, summary, action items and decisions
- **Search**: full-text search across transcripts and summaries (⌘K)

### Transcription and summaries
- **Local Whisper**: transcribe on your Mac with [whisper.cpp](https://github.com/ggml-org/whisper.cpp) (Base, Small or Turbo), with timestamps and no API key. Models download on first use.
- **Speaker detection**: works out who is speaking, on your Mac, and shows the transcript as speaker turns. Rename "Speaker 1" once and it changes throughout the meeting.
- **OpenAI transcription**: Whisper 1 or GPT Transcribe with an API key
- **Summaries from five providers**: Claude through your local Claude Code login (no key), or the Anthropic, OpenAI, xAI (Grok) and Moonshot (Kimi) APIs

### Device management
- **Status at a glance**: battery, storage, recording state, recording quality, connected earphones, microphone source and clock
- **Configuration**: recording quality, Auto Record, Save Vibe-mic Recordings, and Factory Reset
- **BlueCatch**: scan for Bluetooth earphones through the device, connect, disconnect and clear pairings
- **About**: serial number, firmware, storage, and syncing the device clock to your Mac
- **Guide**: the device's physical controls, labelled

### Desktop app
- **Native macOS layout**: toolbar in the title bar, source-list sidebar, status bar, and Settings in its own window (⌘,)
- **Follows the system appearance**: light and dark
- **Local-first**: everything is stored in a local SQLite database. Audio leaves your Mac only if you choose a cloud transcription or summary provider.

## Screenshots

| | |
|---|---|
| ![Meetings: the list of recordings beside the selected meeting](docs/screenshots/meetings.png) **Meetings** | ![Device configuration: recording quality, BlueCatch, Auto Record and Factory Reset](docs/screenshots/device-configuration.png) **Device configuration** |
| ![Settings window, AI Models tab: Local Whisper and Claude local login](docs/screenshots/settings-ai-models.png) **Settings: AI Models** | ![Settings window, General tab](docs/screenshots/settings-general.png) **Settings: General** |

## Good to know

The device can talk to only one app at a time. Close or disconnect HiNotes in your browser before connecting from FieldNote.

## Tech Stack

| Layer | Tech |
|---|---|
| Desktop shell | [Tauri v2](https://tauri.app) (Rust) |
| Frontend | React 18 + TypeScript + Vite |
| Styling | Tailwind CSS + shadcn/ui |
| State | Zustand |
| Local DB | SQLite via `tauri-plugin-sql` |
| USB | rusb / libusb (Jensen protocol) |
| Local AI | whisper.cpp, sherpa-onnx (speaker detection) and the Claude Code CLI, run as subprocesses |

## Getting Started

### Prerequisites

- Node.js 18+
- Rust toolchain via [rustup](https://rustup.rs)
- `xcode-select --install` (macOS)
- `brew install libusb ffmpeg`
- Optional, for local transcription: `brew install whisper-cpp`
- Optional, for speaker detection: [uv](https://docs.astral.sh/uv/) (`brew install uv`); it fetches sherpa-onnx on first use
- Optional, for summaries without an API key: [Claude Code](https://claude.com/claude-code), signed in

### Development

```bash
git clone git@github.com:nilesh/fieldnote.git
cd fieldnote
npm install
npm run tauri dev
```

### Build

```bash
npm run tauri build
```

### Type checking

```bash
npx tsc --noEmit            # frontend
cd src-tauri && cargo check  # backend
```

## Configuration

Open **Settings** from the app menu or with ⌘, to configure:

- **General**: transcription language, what happens after import, notifications
- **AI Models**: transcription model, summary provider and model, and the summary prompt
- **API Keys**: OpenAI, Anthropic, xAI and Moonshot. None is needed for Local Whisper or Claude (local login).
- **Device**: device-related app options

Changes are saved immediately, in a local file managed by `tauri-plugin-store`. Settings stored on the HiDock itself are under **Devices → Configuration**.

### Diagnostics

Command-line tools for the USB and local AI code, run from `src-tauri/`:

```bash
cargo run --example usb_probe       # connect, list recordings, optionally download one
cargo run --example usb_query       # read-only device status queries
cargo run --example usb_control     # reversible tests of device settings
cargo run --example local_ai_probe  # local transcription and summary
```

## License

Private — all rights reserved.
