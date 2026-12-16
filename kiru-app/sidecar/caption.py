#!/usr/bin/env python3
"""KIRU round 4 — auto captions sidecar.

Transcribes speech with faster-whisper (local, free, MIT) and emits
caption cues as JSON.

Why the ffmpeg-pipe route: faster-whisper 1.2.1 + current PyAV is broken
for file paths (`transcribe(path)` crashes with
`TypeError: open() got an unexpected keyword argument 'metadata_errors'`).
Decoding with ffmpeg to 16 kHz mono float32 and passing a NumPy array
is the verified workaround (RESEARCH4.md §2.1) — and ffmpeg is already a
KIRU dependency.

Usage:
  caption.py --audio <file> --model tiny.en --out cues.json
             [--start 0.0] [--duration 0] [--progress progress.json]
             

Output cues.json:
  {"cues": [{"start": 0.0, "end": 1.2, "text": "..."}], "language": "en",
   "model": "tiny.en", "audio_seconds": 50.5,
   "word_timestamps": [{"start": 0.0, "end": 0.4, "text": "...",
                        "probability": 0.98}],
   "segments": [{"start": 0.0, "end": 1.2, "text": "..."}]}
The word/segment rows are additive for the AI/MCP transcript bundle;
older callers can keep reading cues and the word count.
Cue times are relative to the decoded audio start (i.e. --start into the
source file). The caller maps them onto the timeline.
"""
import argparse
import json
import os
import subprocess
import sys


def write_progress(path, status, percent, message):
    if not path:
        return
    try:
        with open(path, "w", encoding="utf-8") as f:
            json.dump({"status": status, "percent": percent, "message": message}, f)
    except OSError:
        pass


def decode_audio(path, start, duration, ffmpeg="ffmpeg"):
    """ffmpeg -> 16 kHz mono float32 raw samples as a numpy array."""
    import numpy as np

    cmd = [ffmpeg, "-v", "error"]
    if start and start > 0:
        cmd += ["-ss", str(start)]
    cmd += ["-i", path]
    if duration and duration > 0:
        cmd += ["-t", str(duration)]
    cmd += ["-f", "f32le", "-ac", "1", "-ar", "16000", "-"]
    proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if proc.returncode != 0:
        raise RuntimeError(
            "ffmpeg audio decode failed: "
            + proc.stderr.decode("utf-8", "replace")[-500:]
        )
    audio = np.frombuffer(proc.stdout, dtype=np.float32)
    if audio.size == 0:
        raise RuntimeError("no audio samples decoded (silent or empty file?)")
    return audio


def group_words(words, max_chars=42, min_dur=0.8, gap_split=0.6):
    """Group word-level timestamps into caption cues.

    One line per cue (ffmpeg drawtext does not word-wrap; escape_drawtext
    turns newlines into spaces), <= max_chars, at least min_dur long,
    split on sentence-ending punctuation and on long pauses.
    """
    cues = []
    cur = None  # {"start": float, "end": float, "words": [str]}

    def flush():
        nonlocal cur
        if cur is None or not cur["words"]:
            cur = None
            return
        text = " ".join(cur["words"]).strip()
        end = max(cur["end"], cur["start"] + min_dur)
        cues.append({"start": round(cur["start"], 3), "end": round(end, 3), "text": text})
        cur = None

    for w in words:
        text = (w.get("word") or "").strip()
        if not text:
            continue
        ws, we = float(w["start"]), float(w["end"])
        # Round 9: sanitize corrupt word timings (negative, NaN,
        # end before start) — they produced cues validate_project
        # rejects at export, failing the whole export for one cue.
        if ws != ws or we != we:  # NaN
            continue
        ws = max(0.0, ws)
        we = max(ws, we)
        # Round 9: a single word longer than max_chars (URL, long
        # compound) made a cue over the 42-char export cap. Split
        # it into <=max_chars chunks over its own time span.
        if len(text) > max_chars:
            flush()
            chunks = [text[i:i + max_chars] for i in range(0, len(text), max_chars)]
            span = max(we - ws, 0.1 * len(chunks))
            for j, chunk in enumerate(chunks):
                cs = ws + span * j / len(chunks)
                ce = ws + span * (j + 1) / len(chunks)
                cues.append({
                    "start": round(cs, 3),
                    "end": round(max(ce, cs + 0.1), 3),
                    "text": chunk,
                })
            continue
        if cur is None:
            cur = {"start": ws, "end": we, "words": [text]}
            continue
        gap = ws - cur["end"]
        joined = " ".join(cur["words"] + [text])
        if gap > gap_split or len(joined) > max_chars:
            flush()
            cur = {"start": ws, "end": we, "words": [text]}
        else:
            cur["words"].append(text)
            cur["end"] = we
        # Sentence end: close the cue here so cues break on sentences.
        if text and text[-1] in ".?!":
            flush()
    flush()
    # Round 9: sort (whisper words can arrive slightly out of
    # order) and clamp overlaps without ever making end <= start
    # or leaving an overlap when the next cue starts inside this
    # cue's minimum duration.
    cues.sort(key=lambda c: c["start"])
    for a, b in zip(cues, cues[1:]):
        if a["end"] > b["start"]:
            a["end"] = round(max(a["start"] + 0.05, min(b["start"], a["end"])), 3)
            if a["end"] > b["start"] and b["start"] > a["start"]:
                a["end"] = round(b["start"], 3)
    return [c for c in cues if c["end"] > c["start"] and c["text"]]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--audio", required=True)
    ap.add_argument("--model", default="tiny.en")
    ap.add_argument("--start", type=float, default=0.0)
    ap.add_argument("--duration", type=float, default=0.0)
    ap.add_argument("--out", required=True)
    ap.add_argument("--progress", default="")
    ap.add_argument("--hf-home", default="")
    args = ap.parse_args()

    # Cache dir comes in as an arg (not env) because the Tauri side
    # spawns through the perf AI manager, which does not set env vars.
    if args.hf_home:
        os.environ["HF_HOME"] = args.hf_home

    write_progress(args.progress, "running", 5, "Decoding audio with ffmpeg…")
    audio = decode_audio(args.audio, args.start, args.duration)
    audio_seconds = len(audio) / 16000.0

    write_progress(
        args.progress, "running", 15,
        f"Loading Whisper model {args.model} (first use downloads it)…",
    )
    from faster_whisper import WhisperModel

    model = WhisperModel(args.model, device="cpu", compute_type="int8")
    write_progress(args.progress, "running", 30, "Transcribing speech…")
    segments, info = model.transcribe(
        audio, beam_size=5, word_timestamps=True, language="en"
    )
    words = []
    word_timestamps = []
    segment_rows = []
    for seg in segments:
        segment_rows.append({
            "start": round(float(seg.start), 3),
            "end": round(float(seg.end), 3),
            "text": seg.text.strip(),
        })
        for w in seg.words or []:
            words.append({"word": w.word, "start": w.start, "end": w.end})
            word_timestamps.append({
                "start": round(float(w.start), 3),
                "end": round(float(w.end), 3),
                "text": w.word.strip(),
                "probability": round(float(getattr(w, "probability", 0.0)), 4),
            })
    write_progress(args.progress, "running", 90, f"Grouping {len(words)} words into cues…")
    cues = group_words(words)
    result = {
        "cues": cues,
        "language": getattr(info, "language", "en"),
        "language_probability": round(
            float(getattr(info, "language_probability", 0.0)), 4
        ),
        "model": args.model,
        "audio_seconds": round(audio_seconds, 3),
        "words": len(words),
        "word_timestamps": word_timestamps,
        "segments": segment_rows,
    }
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False, indent=1)
    write_progress(
        args.progress, "done", 100,
        f"Done — {len(cues)} captions, {len(words)} words, {audio_seconds:.1f}s of audio",
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
