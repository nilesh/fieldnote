"""Speaker diarization for FieldNote.

Usage: diarize.py <segmentation.onnx> <embedding.onnx> <audio-16k-mono.wav> [threshold]
Run by src-tauri/src/local_ai.rs through `uv run --with sherpa-onnx --with numpy`.
Prints "progress <percent>" lines on stderr and a JSON list of
{"start", "end", "speaker"} turns (seconds, speaker index) on stdout.
"""
import json
import sys
import wave

import numpy as np
import sherpa_onnx

segmentation_model, embedding_model, audio_path = sys.argv[1:4]
# Clustering distance: higher merges more voices into one speaker.
threshold = float(sys.argv[4]) if len(sys.argv) > 4 else 0.8

with wave.open(audio_path, "rb") as f:
    if f.getframerate() != 16000 or f.getnchannels() != 1 or f.getsampwidth() != 2:
        sys.exit("audio must be 16 kHz mono 16-bit WAV")
    samples = np.frombuffer(f.readframes(f.getnframes()), dtype=np.int16).astype(np.float32) / 32768.0

config = sherpa_onnx.OfflineSpeakerDiarizationConfig(
    segmentation=sherpa_onnx.OfflineSpeakerSegmentationModelConfig(
        pyannote=sherpa_onnx.OfflineSpeakerSegmentationPyannoteModelConfig(model=segmentation_model),
    ),
    embedding=sherpa_onnx.SpeakerEmbeddingExtractorConfig(model=embedding_model),
    # The number of speakers is not known in advance; clusters closer than the
    # threshold are treated as the same voice.
    clustering=sherpa_onnx.FastClusteringConfig(num_clusters=-1, threshold=threshold),
    min_duration_on=0.3,
    min_duration_off=0.5,
)
if not config.validate():
    sys.exit("invalid diarization configuration (missing model file?)")

diarizer = sherpa_onnx.OfflineSpeakerDiarization(config)


def on_progress(done: int, total: int) -> int:
    print(f"progress {100 * done // max(total, 1)}", file=sys.stderr, flush=True)
    return 0


result = diarizer.process(samples, callback=on_progress).sort_by_start_time()
json.dump([{"start": s.start, "end": s.end, "speaker": s.speaker} for s in result], sys.stdout)
