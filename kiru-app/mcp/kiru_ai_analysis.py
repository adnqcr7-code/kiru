#!/usr/bin/env python3
"""Video-understanding signals for KIRU's AI/MCP layer.

The design rule is honesty: every field is either measured locally with
FFmpeg/Whisper/Pillow/NumPy, copied from the project, or explicitly marked
unavailable.  In particular this module does not invent OCR text, object
labels, speaker identities, or semantic scene descriptions.  A text-only
model gets timings, transcript, colour/motion/audio measurements and
confidence-labelled suggestions; a vision model additionally gets real
frames and labelled contact sheets.
"""

from __future__ import annotations

import base64
import copy
import hashlib
import json
import math
import os
import re
import shutil
import copy
import subprocess
from concurrent.futures import ThreadPoolExecutor
import tempfile
import textwrap
import time
from pathlib import Path
from typing import Any

from kiru_ai_core import (
    FPS,
    KiruError,
    PathGuard,
    atomic_write_text,
    canonical_json,
    clip_duration,
    output_time_for_source,
    project_hash,
    round3,
    source_time_for_output,
    stable_id,
    time_ref,
    timecode,
    timeline_geometry,
    timeline_summary,
)

try:
    import numpy as np
except Exception:  # pragma: no cover - exercised only on bare hosts
    np = None  # type: ignore[assignment]

try:
    from PIL import Image, ImageDraw, ImageFont
except Exception:  # pragma: no cover
    Image = ImageDraw = ImageFont = None  # type: ignore[assignment]


FILLERS = {"um", "uh", "er", "erm", "like", "you know", "sort of", "kind of"}
HOOK_WORDS = {
    "why", "how", "never", "always", "secret", "mistake", "wrong", "stop",
    "wait", "look", "listen", "imagine", "but", "because", "finally",
    "first", "best", "worst", "free", "new", "real", "truth",
}
_ANALYSIS_CACHE: dict[str, Any] = {}


def _cached_analysis(key: str, producer: Any) -> Any:
    if key in _ANALYSIS_CACHE:
        return copy.deepcopy(_ANALYSIS_CACHE[key])
    result = producer()
    if len(_ANALYSIS_CACHE) >= 32:
        _ANALYSIS_CACHE.pop(next(iter(_ANALYSIS_CACHE)))
    _ANALYSIS_CACHE[key] = copy.deepcopy(result)
    return result


STOPWORDS = {
    "the", "and", "for", "that", "with", "this", "from", "have", "are",
    "was", "were", "you", "your", "but", "not", "just", "into", "than",
    "then", "them", "they", "what", "when", "where", "which", "will",
}


def _require_numpy() -> Any:
    if np is None:
        raise KiruError(
            "NumPy is not available to the MCP Python. Run the server with the "
            "KIRU sidecar venv or install numpy+pillow; see AI-MCP.md setup."
        )
    return np


def _require_pillow() -> Any:
    if Image is None:
        raise KiruError(
            "Pillow is not available to the MCP Python. Run the server with the "
            "KIRU sidecar venv or install pillow; see AI-MCP.md setup."
        )
    return Image


def run_fixed(argv: list[str], *, timeout: float = 120, binary: bool = False) -> Any:
    """Run one fixed-argv local tool.  No shell, ever."""
    if argv and Path(argv[0]).name == "ffmpeg" and "-nostdin" not in argv:
        argv = [argv[0], "-nostdin", *argv[1:]]
    try:
        proc = subprocess.run(
            argv,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=timeout,
            check=False,
        )
    except FileNotFoundError as exc:
        raise KiruError(f"Required local tool not found: {argv[0]}. Install FFmpeg or fix PATH.") from exc
    except subprocess.TimeoutExpired as exc:
        raise KiruError(f"{argv[0]} timed out after {timeout:.0f}s; try a shorter range.") from exc
    if proc.returncode != 0:
        tail = proc.stderr.decode("utf-8", "replace")[-1200:].strip()
        raise KiruError(f"{Path(argv[0]).name} failed: {tail or 'no stderr'}")
    return proc.stdout if binary else proc.stdout.decode("utf-8", "replace")


def _parse_rate(value: Any) -> float:
    if isinstance(value, (int, float)):
        return float(value)
    text = str(value or "")
    if "/" in text:
        num, den = text.split("/", 1)
        try:
            return float(num) / float(den) if float(den) else 0.0
        except ValueError:
            return 0.0
    try:
        return float(text)
    except ValueError:
        return 0.0


_PROBE_CACHE: dict[tuple[str, int, int], dict[str, Any]] = {}


def probe_media(path: Path) -> dict[str, Any]:
    try:
        stat = path.stat()
        cache_key = (str(path), stat.st_mtime_ns, stat.st_size)
    except OSError:
        cache_key = None
    if cache_key is not None and cache_key in _PROBE_CACHE:
        return copy.deepcopy(_PROBE_CACHE[cache_key])
    raw = run_fixed([
        "ffprobe", "-v", "error", "-show_format", "-show_streams",
        "-of", "json", str(path),
    ], timeout=30)
    try:
        data = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise KiruError(f"ffprobe returned invalid JSON for {path}.") from exc
    streams = data.get("streams") or []
    video = next((s for s in streams if s.get("codec_type") == "video"), None)
    audio = next((s for s in streams if s.get("codec_type") == "audio"), None)
    fmt = data.get("format") or {}
    duration = float(fmt.get("duration") or (video or {}).get("duration") or (audio or {}).get("duration") or 0)
    result: dict[str, Any] = {
        "path": str(path),
        "durationSec": round3(duration),
        "duration": time_ref(duration),
        "sizeBytes": path.stat().st_size if path.exists() else None,
        "format": fmt.get("format_name"),
        "hasVideo": video is not None,
        "hasAudio": audio is not None,
    }
    if video:
        width, height = int(video.get("width") or 0), int(video.get("height") or 0)
        result.update({
            "width": width,
            "height": height,
            "aspect": round(width / height, 4) if height else None,
            "fps": round3(_parse_rate(video.get("avg_frame_rate") or video.get("r_frame_rate"))),
            "videoCodec": video.get("codec_name"),
            "pixelFormat": video.get("pix_fmt"),
        })
    if audio:
        result.update({
            "audioCodec": audio.get("codec_name"),
            "sampleRate": int(audio.get("sample_rate") or 0),
            "channels": int(audio.get("channels") or 0),
        })
    if cache_key is not None:
        if len(_PROBE_CACHE) >= 64:
            _PROBE_CACHE.clear()
        _PROBE_CACHE[cache_key] = copy.deepcopy(result)
    return result


def media_rows(project: dict[str, Any], guard: PathGuard, *, probe: bool = False) -> list[dict[str, Any]]:
    rows = []
    for item in project.get("bin") or []:
        row = {
            "mediaId": item.get("id"),
            "label": item.get("label"),
            "path": item.get("path"),
            "durationSec": round3(float(item.get("duration") or 0)),
            "duration": time_ref(float(item.get("duration") or 0)),
            "fps": item.get("fps"),
            "width": item.get("width"),
            "height": item.get("height"),
            "hasAudio": bool(item.get("hasAudio")),
            "hasVideo": bool(float(item.get("width") or 0) > 0),
            "thumbPath": item.get("thumbPath"),
        }
        if probe:
            try:
                path = guard.resolve(item.get("path"), must_exist=True, kind="file")
                row["probe"] = probe_media(path)
            except KiruError as exc:
                row["probeError"] = str(exc)
        rows.append(row)
    return rows


def sidecar_python() -> str:
    env = os.environ.get("KIRU_SIDECAR_PYTHON")
    if env:
        return env
    candidates = [
        Path.home() / "workspace" / "kiru" / ".r4venv" / "bin" / "python",
        Path(__file__).resolve().parents[2] / ".r4venv" / "bin" / "python",
    ]
    for candidate in candidates:
        if candidate.exists():
            return str(candidate)
    return shutil.which("python3") or "python3"


def sidecar_dir() -> Path:
    env = os.environ.get("KIRU_SIDECAR_DIR")
    if env:
        return Path(env)
    here = Path(__file__).resolve()
    candidates = [here.parent.parent / "sidecar", Path.home() / "workspace" / "kiru" / "kiru-app" / "sidecar"]
    for candidate in candidates:
        if (candidate / "caption.py").exists():
            return candidate
    return candidates[0]


def _cache_key(*parts: Any) -> str:
    return hashlib.sha256(canonical_json(list(parts)).encode("utf-8")).hexdigest()[:24]


def transcribe_media(
    path: Path,
    *,
    start_sec: float = 0.0,
    duration_sec: float = 0.0,
    model: str = "tiny.en",
    cache_dir: Path | None = None,
) -> dict[str, Any]:
    """Run the existing faster-whisper sidecar; times stay range-relative."""
    if model not in ("tiny.en", "base.en"):
        raise KiruError("model must be 'tiny.en' (fast) or 'base.en' (slower, usually cleaner).")
    stat = path.stat()
    cache_path = None
    if cache_dir is not None:
        cache_dir.mkdir(parents=True, exist_ok=True)
        cache_path = cache_dir / f"transcript-{_cache_key(str(path), stat.st_mtime_ns, stat.st_size, start_sec, duration_sec, model)}.json"
        if cache_path.exists():
            return json.loads(cache_path.read_text(encoding="utf-8"))
    caption_py = sidecar_dir() / "caption.py"
    if not caption_py.exists():
        raise KiruError(f"Caption sidecar not found at {caption_py}; set KIRU_SIDECAR_DIR.")
    with tempfile.TemporaryDirectory(prefix="kiru-mcp-transcribe-") as tmp:
        out = Path(tmp) / "cues.json"
        argv = [
            sidecar_python(), str(caption_py),
            "--audio", str(path), "--model", model,
            "--start", str(start_sec), "--duration", str(duration_sec),
            "--out", str(out),
        ]
        hf_home = Path.home() / "workspace" / "kiru" / ".r4cache" / "hf"
        if hf_home.exists():
            argv += ["--hf-home", str(hf_home)]
        run_fixed(argv, timeout=900)
        result = json.loads(out.read_text(encoding="utf-8"))
    result["sourcePath"] = str(path)
    result["rangeStartSec"] = round3(start_sec)
    result["rangeDurationSec"] = round3(duration_sec)
    if cache_path is not None:
        atomic_write_text(cache_path, canonical_json(result))
    return result


def _clean_word(text: str) -> str:
    return re.sub(r"[^a-z0-9']", "", text.lower())


def _transcript_signals(cues: list[dict[str, Any]], words: list[dict[str, Any]]) -> dict[str, Any]:
    pauses = []
    for a, b in zip(words, words[1:]):
        gap = float(b["start"]) - float(a["end"])
        if gap >= 0.45:
            pauses.append({
                "startSec": round3(float(a["end"])),
                "endSec": round3(float(b["start"])),
                "durationSec": round3(gap),
                "after": a.get("text"),
                "before": b.get("text"),
            })
    fillers = [
        {"startSec": round3(float(w["start"])), "endSec": round3(float(w["end"])), "text": w.get("text")}
        for w in words if _clean_word(str(w.get("text", ""))) in FILLERS
    ]
    phrases: dict[str, list[float]] = {}
    cleaned = [_clean_word(str(w.get("text", ""))) for w in words]
    for size in (3, 4, 5):
        for i in range(max(0, len(cleaned) - size + 1)):
            phrase = " ".join(cleaned[i:i + size]).strip()
            if phrase and len(phrase) > 10:
                phrases.setdefault(phrase, []).append(float(words[i]["start"]))
    repeated = [
        {"phrase": phrase, "count": len(times), "timesSec": [round3(t) for t in times]}
        for phrase, times in phrases.items() if len(times) > 1
    ]
    repeated.sort(key=lambda row: (-row["count"], -len(row["phrase"])))
    keywords: dict[str, int] = {}
    for word in cleaned:
        if len(word) >= 4 and word not in STOPWORDS:
            keywords[word] = keywords.get(word, 0) + 1
    hooks = []
    for cue in cues:
        text = str(cue.get("text", ""))
        words_in_cue = {_clean_word(w) for w in text.split()}
        reasons = []
        if words_in_cue & HOOK_WORDS:
            reasons.append("hook word: " + ", ".join(sorted(words_in_cue & HOOK_WORDS)))
        if "?" in text:
            reasons.append("question")
        if any(ch.isdigit() for ch in text):
            reasons.append("specific number")
        if reasons:
            hooks.append({
                "startSec": round3(float(cue["start"])),
                "endSec": round3(float(cue["end"])),
                "text": text,
                "reasons": reasons,
            })
    return {
        "pauses": pauses[:100],
        "fillers": fillers[:100],
        "repeatedPhrases": repeated[:20],
        "keywords": [
            {"word": word, "count": count}
            for word, count in sorted(keywords.items(), key=lambda kv: (-kv[1], kv[0]))[:25]
        ],
        "hookCandidates": hooks[:30],
    }


def transcript_text(cues: list[dict[str, Any]], words: list[dict[str, Any]] | None = None) -> str:
    lines = ["Timecodes are MM:SS:FF @30fps; seconds and cue IDs are authoritative."]
    if cues:
        for cue in cues:
            start = float(cue.get("startSec", cue.get("start", 0)))
            end = float(cue.get("endSec", cue.get("end", 0)))
            lines.append(
                f"[{cue.get('cueId', 'cue')} {start:.3f}–{end:.3f}s "
                f"{timecode(start)}–{timecode(end)}] {cue.get('text', '')}"
            )
    elif words:
        lines.append(" ".join(str(w.get("text", "")) for w in words))
    else:
        lines.append("(no transcript cues)")
    return "\n".join(lines)


def _attach_words_to_cues(cues: list[dict[str, Any]], words: list[dict[str, Any]]) -> None:
    for cue in cues:
        cue_words = [
            {
                "text": word.get("text", ""),
                "startSec": word.get("startSec"),
                "endSec": word.get("endSec"),
                **({"confidence": word.get("probability"), "probability": word.get("probability")} if word.get("probability") is not None else {}),
            }
            for word in words
            if float(word.get("endSec", 0)) > float(cue["startSec"])
            and float(word.get("startSec", 0)) < float(cue["endSec"])
        ]
        cue["wordCount"] = len(cue_words)
        if cue_words:
            cue["words"] = cue_words


def paginate_transcript_result(
    result: dict[str, Any],
    *,
    offset: int = 0,
    limit: int | None = None,
    include_text: bool = False,
    include_signals: bool = False,
    include_words: bool = False,
) -> dict[str, Any]:
    cues = list(result.get("cues") or [])
    safe_offset = max(0, int(offset))
    safe_limit = len(cues) if limit is None else max(0, int(limit))
    page = []
    page_words_all: list[dict[str, Any]] = []
    for cue in cues[safe_offset:safe_offset + safe_limit]:
        row = dict(cue)
        words = row.pop("words", None)
        if words:
            page_words_all.extend(words)
        if words is not None:
            row["wordCount"] = len(words)
            if include_words:
                row["words"] = words
        page.append(row)
    out = {k: v for k, v in result.items() if k not in {"cues", "text", "signals", "words", "segments"}}
    out["cueCount"] = len(cues)
    out["page"] = {
        "offset": safe_offset,
        "limit": safe_limit,
        "returned": len(page),
        "total": len(cues),
        "nextOffset": safe_offset + len(page) if safe_offset + len(page) < len(cues) else None,
    }
    out["cues"] = page
    if include_text:
        out["text"] = transcript_text(page)
        out["textScope"] = "page"
    if include_signals:
        # Signals are page-scoped so pagination actually bounds response size.
        if safe_offset == 0 and len(page) == len(cues) and result.get("signals") is not None:
            out["signals"] = result["signals"]
        else:
            out["signals"] = _transcript_signals(
                [{"start": c["startSec"], "end": c["endSec"], "text": c["text"]} for c in page],
                [{"start": w["startSec"], "end": w["endSec"], "text": w["text"]} for w in page_words_all],
            )
        out["signalsScope"] = "page"
    if include_words:
        out["words"] = page_words_all
    elif result.get("wordCount") is not None:
        out["wordCount"] = result["wordCount"]
    return out


def project_transcript(
    project: dict[str, Any],
    guard: PathGuard,
    *,
    transcribe_missing: bool = False,
    model: str = "tiny.en",
    cache_dir: Path | None = None,
    detail: str = "standard",
    force_transcribe: bool = False,
    offset: int = 0,
    limit: int | None = None,
    include_text: bool | None = None,
    include_signals: bool | None = None,
    include_words: bool | None = None,
) -> dict[str, Any]:
    """Transcript aligned to timeline seconds.

    Existing auto-caption cues are preferred because they already match the
    editor.  Optional Whisper transcription covers A1 audio clips (the audio
    that actually exports) and, when a project has no A1, clip-owned audio.
    Speaker labels are not invented: faster-whisper here has no diarisation.
    """
    geom = timeline_geometry(project)
    cues: list[dict[str, Any]] = []
    words: list[dict[str, Any]] = []
    sources: list[dict[str, Any]] = []

    for index, clip in enumerate(project.get("clips") or []):
        start = geom["starts"][index]
        for cue_index, cue in enumerate(clip.get("autoCaptions") or []):
            row = {
                "cueId": stable_id("cue", clip.get("id"), cue.get("start"), cue.get("end"), cue.get("text")),
                "clipId": clip.get("id"),
                "startSec": round3(start + float(cue.get("start", 0))),
                "endSec": round3(start + float(cue.get("end", 0))),
                "text": cue.get("text", ""),
                "source": "project-auto-captions",
            }
            row["start"] = time_ref(row["startSec"])
            row["end"] = time_ref(row["endSec"])
            cues.append(row)
        caption = str(clip.get("captionText") or "").strip()
        if caption:
            row = {
                "cueId": f"caption:{clip.get('id')}",
                "clipId": clip.get("id"),
                "startSec": round3(start + float(clip.get("captionStart") or 0)),
                "endSec": round3(start + float(clip.get("captionEnd") or 0)),
                "text": caption,
                "source": "project-caption-text",
            }
            row["start"] = time_ref(row["startSec"])
            row["end"] = time_ref(row["endSec"])
            cues.append(row)
    if cues:
        sources.append({"kind": "project-captions", "cueCount": len(cues)})

    if transcribe_missing and (force_transcribe or not cues):
        audio_items = list(project.get("audioClips") or [])
        if audio_items:
            for item in audio_items:
                path = guard.resolve(item.get("src"), must_exist=True, kind="file")
                trim_in = float(item.get("trimIn") or 0)
                duration = float(item.get("trimOut") or 0) - trim_in
                result = transcribe_media(
                    path, start_sec=trim_in, duration_sec=duration,
                    model=model, cache_dir=cache_dir,
                )
                offset = float(item.get("start") or 0)
                for cue in result.get("cues") or []:
                    row = {
                        "cueId": stable_id("cue", item.get("id"), cue.get("start"), cue.get("text")),
                        "audioId": item.get("id"),
                        "startSec": round3(offset + float(cue["start"])),
                        "endSec": round3(offset + float(cue["end"])),
                        "text": cue.get("text", ""),
                        "source": f"faster-whisper:{model}",
                    }
                    row["start"] = time_ref(row["startSec"])
                    row["end"] = time_ref(row["endSec"])
                    cues.append(row)
                for word in result.get("word_timestamps") or []:
                    words.append({
                        "startSec": round3(offset + float(word["start"])),
                        "endSec": round3(offset + float(word["end"])),
                        "text": word.get("text", ""),
                        "probability": word.get("probability"),
                        "audioId": item.get("id"),
                    })
                sources.append({"kind": "audio-clip", "audioId": item.get("id"),
                                "path": str(path), "model": model})
        else:
            for index, clip in enumerate(project.get("clips") or []):
                bin_item = next((b for b in project.get("bin") or [] if b.get("id") == clip.get("binId")), None)
                if not bin_item or not bin_item.get("hasAudio"):
                    continue
                path = guard.resolve(clip.get("src"), must_exist=True, kind="file")
                trim_in = float(clip.get("trimIn") or 0)
                duration = float(clip.get("trimOut") or 0) - trim_in
                result = transcribe_media(
                    path, start_sec=trim_in, duration_sec=duration,
                    model=model, cache_dir=cache_dir,
                )
                for cue in result.get("cues") or []:
                    # Source seconds -> clip-output seconds through speed curve.
                    out_start = geom["starts"][index] + output_time_for_source(clip, float(cue["start"]))
                    out_end = geom["starts"][index] + output_time_for_source(clip, float(cue["end"]))
                    row = {
                        "cueId": stable_id("cue", clip.get("id"), cue.get("start"), cue.get("text")),
                        "clipId": clip.get("id"),
                        "startSec": round3(out_start), "endSec": round3(out_end),
                        "text": cue.get("text", ""), "source": f"faster-whisper:{model}",
                    }
                    row["start"] = time_ref(row["startSec"])
                    row["end"] = time_ref(row["endSec"])
                    cues.append(row)
                for word in result.get("word_timestamps") or []:
                    words.append({
                        "startSec": round3(geom["starts"][index] + output_time_for_source(clip, float(word["start"]))),
                        "endSec": round3(geom["starts"][index] + output_time_for_source(clip, float(word["end"]))),
                        "text": word.get("text", ""),
                        "probability": word.get("probability"),
                        "clipId": clip.get("id"),
                    })
                sources.append({"kind": "clip-audio", "clipId": clip.get("id"),
                                "path": str(path), "model": model,
                                "note": "Clip-owned audio is not mixed into KIRU export; A1 audio is."})

    cues.sort(key=lambda row: (row["startSec"], row["endSec"], str(row["cueId"])))
    # Merge identical text split across clip boundaries (per-clip caption
    # copies) and exact duplicates, so speech is not reported twice.
    merged: list[dict[str, Any]] = []
    for cue in cues:
        text_key = " ".join(str(cue["text"]).strip().lower().split())
        match = next((
            row for row in merged
            if " ".join(str(row["text"]).strip().lower().split()) == text_key
            and float(cue["startSec"]) <= float(row["endSec"]) + 0.30
            and float(row["startSec"]) <= float(cue["endSec"]) + 0.30
        ), None)
        if match is None:
            merged.append(cue)
        else:
            match["startSec"] = round3(min(float(match["startSec"]), float(cue["startSec"])))
            match["endSec"] = round3(max(float(match["endSec"]), float(cue["endSec"])))
            match["start"] = time_ref(match["startSec"])
            match["end"] = time_ref(match["endSec"])
            match.setdefault("mergedClipIds", [match.get("clipId")])
            if cue.get("clipId") not in match["mergedClipIds"]:
                match["mergedClipIds"].append(cue.get("clipId"))
    cues = sorted(merged, key=lambda row: (row["startSec"], row["endSec"]))
    if not words:
        # Word timings are unavailable from stored cues; derive only pause
        # signals from cue gaps and label that honestly.
        words = []
    signals = _transcript_signals(
        [{"start": c["startSec"], "end": c["endSec"], "text": c["text"]} for c in cues],
        [{"start": w["startSec"], "end": w["endSec"], "text": w["text"]} for w in words],
    )
    if not words and len(cues) > 1:
        signals["pauses"] = [
            {
                "startSec": cues[i]["endSec"], "endSec": cues[i + 1]["startSec"],
                "durationSec": round3(cues[i + 1]["startSec"] - cues[i]["endSec"]),
                "after": cues[i]["text"], "before": cues[i + 1]["text"],
                "source": "caption-cue-gap",
            }
            for i in range(len(cues) - 1)
            if cues[i + 1]["startSec"] - cues[i]["endSec"] >= 0.45
        ]
    _attach_words_to_cues(cues, words)
    result: dict[str, Any] = {
        "text": transcript_text(cues),
        "cues": cues,
        "sources": sources,
        "speakerLabels": None,
        "speakerNote": "No diarisation model is installed; speakers are not guessed.",
        "wordTimestampsAvailable": bool(words),
        "signals": signals,
        "words": words,
        "wordCount": len(words),
    }
    # Internal callers historically expect full text/signals. Tool wrappers
    # pass explicit compact options; direct full detail also gets words.
    return paginate_transcript_result(
        result,
        offset=offset,
        limit=limit,
        include_text=True if include_text is None else include_text,
        include_signals=True if include_signals is None else include_signals,
        include_words=(detail == "full") if include_words is None else include_words,
    )


def media_transcript(
    path: Path,
    *,
    start_sec: float = 0.0,
    duration_sec: float = 0.0,
    model: str = "tiny.en",
    cache_dir: Path | None = None,
    detail: str = "standard",
    offset: int = 0,
    limit: int | None = None,
    include_text: bool | None = None,
    include_signals: bool | None = None,
    include_words: bool | None = None,
) -> dict[str, Any]:
    result = transcribe_media(
        path, start_sec=start_sec, duration_sec=duration_sec,
        model=model, cache_dir=cache_dir,
    )
    cues = []
    for i, cue in enumerate(result.get("cues") or []):
        row = {
            "cueId": stable_id("cue", "media", cue.get("start"), cue.get("end"), cue.get("text")),
            "startSec": round3(start_sec + float(cue["start"])),
            "endSec": round3(start_sec + float(cue["end"])),
            "text": cue.get("text", ""),
            "source": f"faster-whisper:{model}",
        }
        row["start"] = time_ref(row["startSec"])
        row["end"] = time_ref(row["endSec"])
        cues.append(row)
    words = [
        {
            "startSec": round3(start_sec + float(w["start"])),
            "endSec": round3(start_sec + float(w["end"])),
            "text": w.get("text", ""),
            "probability": w.get("probability"),
        }
        for w in result.get("word_timestamps") or []
    ]
    _attach_words_to_cues(cues, words)
    out: dict[str, Any] = {
        "path": str(path),
        "model": model,
        "language": result.get("language"),
        "languageProbability": result.get("language_probability"),
        "text": transcript_text(cues),
        "cues": cues,
        "speakerLabels": None,
        "speakerNote": "No diarisation model is installed; speakers are not guessed.",
        "wordTimestampsAvailable": bool(words),
        "signals": _transcript_signals(
            [{"start": c["startSec"], "end": c["endSec"], "text": c["text"]} for c in cues],
            [{"start": w["startSec"], "end": w["endSec"], "text": w["text"]} for w in words],
        ),
        "words": words,
        "wordCount": len(words),
    }
    if detail == "full":
        out["segments"] = result.get("segments") or []
    paged = paginate_transcript_result(
        out,
        offset=offset,
        limit=limit,
        include_text=True if include_text is None else include_text,
        include_signals=True if include_signals is None else include_signals,
        include_words=(detail == "full") if include_words is None else include_words,
    )
    if detail == "full":
        paged["segments"] = out["segments"]
    return paged


def editing_evidence(
    cues: list[dict[str, Any]],
    storyboard: dict[str, Any] | None = None,
    audio: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Deterministic measurements/lexical overlaps, not semantic judgment."""
    def norm(text: str) -> str:
        return " ".join(re.sub(r"[^a-z0-9 ]", " ", text.lower()).split())

    def content_words(text: str) -> set[str]:
        return {w for w in norm(text).split() if len(w) >= 4 and w not in STOPWORDS}

    def is_hook(cue: dict[str, Any]) -> bool:
        text = str(cue.get("text", ""))
        return "?" in text or bool({_clean_word(w) for w in text.split()} & HOOK_WORDS) or any(ch.isdigit() for ch in text)

    hooks = [cue for cue in cues if is_hook(cue)]
    opening = [cue for cue in cues if float(cue["startSec"]) < 3]
    hook_links = []
    for hook in hooks[:12]:
        hook_words = content_words(str(hook.get("text", "")))
        later = []
        for cue in cues:
            if float(cue["startSec"]) <= float(hook["endSec"]):
                continue
            overlap = sorted(content_words(str(cue.get("text", ""))) & hook_words)
            if overlap:
                later.append((len(overlap), cue, overlap))
        later.sort(key=lambda item: (-item[0], float(item[1]["startSec"])))
        hook_links.append({
            "hookCueId": hook.get("cueId"),
            "hookStartSec": hook.get("startSec"),
            "hookText": hook.get("text"),
            "possiblePayoffCues": [
                {
                    "cueId": cue.get("cueId"), "startSec": cue.get("startSec"),
                    "endSec": cue.get("endSec"), "text": cue.get("text"),
                    "sharedContentWords": overlap,
                }
                for _, cue, overlap in later[:3]
            ],
            "evidenceType": "lexical-overlap-only",
            "semanticPayoff": None,
        })

    counts: dict[str, list[dict[str, Any]]] = {}
    for cue in cues:
        key = norm(str(cue.get("text", "")))
        if len(key) >= 12:
            counts.setdefault(key, []).append(cue)
    repeated = [
        {"text": text, "count": len(rows), "cueIds": [row.get("cueId") for row in rows],
         "evidenceType": "exact-normalized-repeat"}
        for text, rows in counts.items() if len(rows) > 1
    ]
    pauses = [
        {
            "afterCueId": cues[i].get("cueId"), "beforeCueId": cues[i + 1].get("cueId"),
            "startSec": cues[i]["endSec"], "endSec": cues[i + 1]["startSec"],
            "durationSec": round3(float(cues[i + 1]["startSec"]) - float(cues[i]["endSec"])),
            "suggestedKeepPaddingSec": 0.18,
            "evidenceType": "measured-transcript-gap",
            "semanticNecessity": None,
        }
        for i in range(len(cues) - 1)
        if float(cues[i + 1]["startSec"]) - float(cues[i]["endSec"]) >= 0.7
    ]
    shots = list((storyboard or {}).get("shots") or [])
    dialogue_sync = None
    visual_continuity = None
    if storyboard is not None:
        dialogue_sync = []
        for cue in cues[:200]:
            overlapping = [
                shot for shot in shots
                if float(shot["endSec"]) > float(cue["startSec"]) and float(shot["startSec"]) < float(cue["endSec"])
            ]
            dialogue_sync.append({
                "cueId": cue.get("cueId"), "startSec": cue.get("startSec"), "endSec": cue.get("endSec"),
                "shotIds": [shot.get("shotId") for shot in overlapping],
                "crossesShotBoundary": len(overlapping) > 1,
                "startsNearShotBoundary": any(abs(float(shot["startSec"]) - float(cue["startSec"])) <= 0.25 for shot in shots),
            })
        visual_continuity = []
        for previous, shot in zip(shots, shots[1:]):
            visual_continuity.append({
                "fromShotId": previous.get("shotId"), "toShotId": shot.get("shotId"),
                "atSec": shot.get("startSec"),
                "dominantColorBefore": previous.get("dominantColor"),
                "dominantColorAfter": shot.get("dominantColor"),
                "colorChanged": (
                    previous.get("dominantColor") != shot.get("dominantColor")
                    if previous.get("dominantColor") is not None and shot.get("dominantColor") is not None else None
                ),
                "motionBefore": previous.get("motionAmount"),
                "motionAfter": shot.get("motionAmount"),
                "motionDelta": (
                    round3(float(shot["motionAmount"]) - float(previous["motionAmount"]))
                    if previous.get("motionAmount") is not None and shot.get("motionAmount") is not None else None
                ),
                "evidenceType": "measured-shot-metadata",
            })
    first = cues[0] if cues else None
    last = cues[-1] if cues else None
    return {
        "kind": "deterministic-evidence-not-semantic-judgment",
        "opening": {
            "firstCueStartSec": first.get("startSec") if first else None,
            "firstHookStartSec": hooks[0].get("startSec") if hooks else None,
            "hookWithinFirst3Sec": bool(hooks and float(hooks[0]["startSec"]) < 3),
            "openingCueIds": [cue.get("cueId") for cue in opening],
            "weakOpeningSignal": (not any(is_hook(cue) for cue in opening)) if cues else None,
            "note": "Lexical hook signal only; a strong visual opening may have no hook words.",
        },
        "ending": {
            "lastCueEndSec": last.get("endSec") if last else None,
            "lastCueText": last.get("text") if last else None,
            "endsWithSentencePunctuation": bool(last and str(last.get("text", "")).strip().endswith((".", "!", "?"))),
            "weakEndingSignal": (not str(last.get("text", "")).strip().endswith((".", "!", "?"))) if last else None,
            "note": "Punctuation/completeness signal only; not payoff quality.",
        },
        "hookPayoffLinks": hook_links,
        "repeatedInformation": repeated,
        "unnecessaryPauseCandidates": pauses,
        "narrativeContinuity": [
            {
                "fromCueId": cues[i].get("cueId"), "toCueId": cues[i + 1].get("cueId"),
                "gapSec": round3(float(cues[i + 1]["startSec"]) - float(cues[i]["endSec"])),
                "sharedContentWords": sorted(content_words(str(cues[i].get("text", ""))) & content_words(str(cues[i + 1].get("text", "")))),
                "evidenceType": "lexical-overlap-and-gap-only",
                "semanticContinuity": None,
            }
            for i in range(min(len(cues) - 1, 200)) if len(cues) > 1
        ],
        "dialogueShotSync": dialogue_sync,
        "visualContinuity": visual_continuity,
        "hookAudit": hook_audit(cues, audio, storyboard),
        "pacing": pacing_audit(
            cues,
            max([float(c["endSec"]) for c in cues] + [float(sh["endSec"]) for sh in shots] + [0.0]),
            storyboard,
        ),
        "audioEvidence": {
            "silenceGapCount": len(audio.get("silenceGaps") or []),
            "loudPeakCount": len(audio.get("loudPeaks") or []),
            "beatMarkerCount": len(audio.get("beatMarkersSec") or []),
        } if audio is not None else None,
        "unknowns": [
            "semantic hook-to-payoff quality",
            "whether repetition is intentional emphasis",
            "whether a pause is dramatically necessary",
            "visual continuity beyond measured shot metadata",
        ],
    }


def _decode_audio(path: Path, start_sec: float, duration_sec: float) -> Any:
    numpy = _require_numpy()
    argv = ["ffmpeg", "-v", "error"]
    if start_sec > 0:
        argv += ["-ss", str(start_sec)]
    argv += ["-i", str(path)]
    if duration_sec > 0:
        argv += ["-t", str(duration_sec)]
    argv += ["-vn", "-f", "f32le", "-ac", "1", "-ar", "16000", "-"]
    raw = run_fixed(argv, timeout=300, binary=True)
    return numpy.frombuffer(raw, dtype=numpy.float32).copy()


def _analyze_audio_uncached(
    path: Path,
    *,
    start_sec: float = 0.0,
    duration_sec: float = 0.0,
    transcript_cues: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    numpy = _require_numpy()
    probe = probe_media(path)
    if not probe["hasAudio"]:
        return {
            "path": str(path), "hasAudio": False,
            "note": "No audio stream; silence/beat/loudness signals are unavailable.",
            "segments": [], "silenceGaps": [], "loudPeaks": [], "beatMarkersSec": [],
        }
    samples = _decode_audio(path, start_sec, duration_sec)
    if samples.size == 0:
        raise KiruError(f"No audio samples decoded from {path} in the requested range.")
    sample_rate = 16000
    window = int(sample_rate * 0.1)
    count = max(1, int(math.ceil(len(samples) / window)))
    rms = []
    peaks = []
    zcr = []
    centroid = []
    for i in range(count):
        chunk = samples[i * window:(i + 1) * window]
        if chunk.size == 0:
            continue
        rms.append(float(numpy.sqrt(numpy.mean(numpy.square(chunk)))))
        peaks.append(float(numpy.max(numpy.abs(chunk))))
        zcr.append(float(numpy.mean(numpy.abs(numpy.diff(numpy.signbit(chunk))))))
        spectrum = numpy.abs(numpy.fft.rfft(chunk * numpy.hanning(len(chunk))))
        freqs = numpy.fft.rfftfreq(len(chunk), 1 / sample_rate)
        centroid.append(float(numpy.sum(freqs * spectrum) / max(1e-12, numpy.sum(spectrum))))
    rms_arr = numpy.asarray(rms)
    db = 20 * numpy.log10(numpy.maximum(rms_arr, 1e-9))
    # Adaptive silence threshold, bounded so quiet speech is not erased.
    threshold_db = float(numpy.clip(numpy.percentile(db, 20) + 12, -55, -35))
    silent = db < threshold_db
    silence_gaps = []
    i = 0
    while i < len(silent):
        if silent[i]:
            j = i
            while j + 1 < len(silent) and silent[j + 1]:
                j += 1
            duration = (j - i + 1) * 0.1
            if duration >= 0.35:
                silence_gaps.append({
                    "startSec": round3(start_sec + i * 0.1),
                    "endSec": round3(start_sec + (j + 1) * 0.1),
                    "durationSec": round3(duration),
                    "meanDbfs": round3(float(numpy.mean(db[i:j + 1]))),
                })
            i = j + 1
        else:
            i += 1
    loud_peaks = []
    for i in range(1, len(db) - 1):
        if db[i] >= db[i - 1] and db[i] >= db[i + 1] and db[i] >= numpy.percentile(db, 92):
            if loud_peaks and i * 0.1 - loud_peaks[-1]["timeSec"] + start_sec < 0.5:
                if db[i] > loud_peaks[-1]["dbfs"]:
                    loud_peaks[-1] = {"timeSec": round3(start_sec + i * 0.1), "dbfs": round3(float(db[i]))}
            else:
                loud_peaks.append({"timeSec": round3(start_sec + i * 0.1), "dbfs": round3(float(db[i]))})
    # Onset envelope from positive RMS jumps; beat period by autocorrelation.
    onset = numpy.maximum(0, numpy.diff(rms_arr, prepend=rms_arr[0]))
    onset = onset / max(1e-12, float(numpy.max(onset)))
    beat_markers: list[float] = []
    estimated_bpm = None
    beat_confidence = 0.0
    if len(onset) > 30 and float(numpy.max(onset)) > 0:
        centred = onset - onset.mean()
        corr = numpy.correlate(centred, centred, mode="full")[len(onset) - 1:]
        # 0.3–1.2s period at 0.1s windows = 50–200 BPM.
        lo, hi = 3, min(12, len(corr) - 1)
        if hi > lo and corr[0] > 0:
            lag = lo + int(numpy.argmax(corr[lo:hi + 1]))
            estimated_bpm = round3(60.0 / (lag * 0.1))
            beat_confidence = round3(float(numpy.clip(corr[lag] / corr[0], 0, 0.9)))
        threshold = max(0.35, float(numpy.percentile(onset, 90)))
        last = -10.0
        for i, value in enumerate(onset):
            t = start_sec + i * 0.1
            if value >= threshold and t - last >= 0.28:
                beat_markers.append(round3(t))
                last = t
    transcript_coverage = 0.0
    total_duration = len(samples) / sample_rate
    if transcript_cues:
        covered = sum(
            max(0.0, min(float(c["endSec"]), start_sec + total_duration) - max(float(c["startSec"]), start_sec))
            for c in transcript_cues
        )
        transcript_coverage = covered / max(0.001, total_duration)
    segments = []
    # Coarse 1s classification.  Speech requires transcript evidence; music
    # is only a heuristic label with confidence, never a semantic claim.
    for sec in range(int(math.ceil(total_duration))):
        lo, hi = sec * 10, min(len(db), (sec + 1) * 10)
        if lo >= hi:
            continue
        mean_db = float(numpy.mean(db[lo:hi]))
        cue_overlap = 0.0
        if transcript_cues:
            cue_overlap = sum(
                max(0.0, min(float(c["endSec"]), start_sec + sec + 1) - max(float(c["startSec"]), start_sec + sec))
                for c in transcript_cues
            )
        if mean_db < threshold_db:
            kind, confidence = "silence", 0.9
        elif cue_overlap >= 0.35:
            kind, confidence = "speech", 0.9
        elif estimated_bpm and len(beat_markers) >= 8 and beat_confidence >= 0.35:
            kind, confidence = "music-like", min(0.75, 0.45 + beat_confidence / 2)
        else:
            kind, confidence = "sound", 0.5
        if segments and segments[-1]["kind"] == kind:
            segments[-1]["endSec"] = round3(start_sec + sec + 1)
            segments[-1]["durationSec"] = round3(segments[-1]["endSec"] - segments[-1]["startSec"])
        else:
            segments.append({
                "kind": kind, "confidence": confidence,
                "startSec": round3(start_sec + sec),
                "endSec": round3(start_sec + sec + 1),
                "durationSec": 1.0,
                "meanDbfs": round3(mean_db),
            })
    return {
        "path": str(path),
        "hasAudio": True,
        "rangeStartSec": round3(start_sec),
        "durationSec": round3(total_duration),
        "meanDbfs": round3(float(numpy.mean(db))),
        "peakDbfs": round3(20 * math.log10(max(1e-9, float(numpy.max(peaks))))),
        "silenceThresholdDbfs": round3(threshold_db),
        "silenceGaps": silence_gaps,
        "loudPeaks": loud_peaks[:100],
        "beatMarkersSec": beat_markers[:200],
        "estimatedBpm": estimated_bpm,
        "beatConfidence": beat_confidence,
        "transcriptCoverage": round3(transcript_coverage),
        "segments": segments,
        "spectralCentroidHzMean": round3(float(numpy.mean(centroid))) if centroid else None,
        "zeroCrossingRateMean": round3(float(numpy.mean(zcr))) if zcr else None,
        "note": "dBFS is measured from decoded samples; it is not a LUFS loudness measurement.",
    }


def _sample_frames(
    path: Path,
    start_sec: float,
    duration_sec: float,
    sample_fps: float,
    width: int = 160,
    height: int = 90,
) -> tuple[list[float], Any]:
    numpy = _require_numpy()
    argv = ["ffmpeg", "-v", "error"]
    if start_sec > 0:
        argv += ["-ss", str(start_sec)]
    argv += ["-i", str(path)]
    if duration_sec > 0:
        argv += ["-t", str(duration_sec)]
    argv += [
        "-an", "-vf", f"fps={sample_fps},scale={width}:{height}:force_original_aspect_ratio=decrease,pad={width}:{height}:(ow-iw)/2:(oh-ih)/2",
        "-f", "rawvideo", "-pix_fmt", "rgb24", "-",
    ]
    raw = run_fixed(argv, timeout=300, binary=True)
    frame_bytes = width * height * 3
    count = len(raw) // frame_bytes
    if count == 0:
        raise KiruError(f"No video frames decoded from {path} in the requested range.")
    frames = numpy.frombuffer(raw[:count * frame_bytes], dtype=numpy.uint8).reshape(count, height, width, 3).copy()
    times = [start_sec + i / sample_fps for i in range(count)]
    return times, frames


def _color_name(rgb: list[float]) -> str:
    r, g, b = [value / 255.0 for value in rgb]
    mx, mn = max(r, g, b), min(r, g, b)
    if mx < 0.12:
        return "near-black"
    if mn > 0.88:
        return "near-white"
    if mx - mn < 0.08:
        return "grey"
    if r >= g and r >= b:
        return "warm orange/red" if g > b + 0.12 else "red/pink"
    if g >= r and g >= b:
        return "green"
    return "blue/teal" if g > r + 0.08 else "blue/violet"


def _frame_stats(frames: Any) -> list[dict[str, Any]]:
    numpy = _require_numpy()
    stats = []
    previous_gray = None
    for frame in frames:
        arr = frame.astype(numpy.float32)
        gray = arr.mean(axis=2)
        mean_rgb = arr.reshape(-1, 3).mean(axis=0)
        # Dominant colour by coarse 4x4x4 histogram.  Weight saturated
        # pixels when there are enough of them, otherwise a sunset shot
        # can be labelled "grey" because roads/trams win by area.
        saturation_px = arr.max(axis=2) - arr.min(axis=2)
        saturated = (saturation_px > 45) & (gray > 25) & (gray < 245)
        pixels = frame[saturated] if saturated.mean() > 0.10 else frame.reshape(-1, 3)
        quantised = (pixels // 64).astype(numpy.int16)
        codes = quantised[:, 0] * 16 + quantised[:, 1] * 4 + quantised[:, 2]
        code = int(numpy.bincount(codes.ravel(), minlength=64).argmax())
        dominant = [
            ((code // 16) % 4) * 64 + 32,
            ((code // 4) % 4) * 64 + 32,
            (code % 4) * 64 + 32,
        ]
        grad_x = numpy.abs(numpy.diff(gray, axis=1)).mean()
        grad_y = numpy.abs(numpy.diff(gray, axis=0)).mean()
        diff = 0.0 if previous_gray is None else float(numpy.abs(gray - previous_gray).mean() / 255.0)
        stats.append({
            "meanRgb": [round3(float(v)) for v in mean_rgb],
            "dominantRgb": dominant,
            "dominantColor": _color_name([float(v) for v in dominant]),
            "brightness": round3(float(gray.mean() / 255.0)),
            "contrast": round3(float(gray.std() / 255.0)),
            "saturation": round3(float((arr.max(axis=2) - arr.min(axis=2)).mean() / 255.0)),
            "sharpness": round3(float((grad_x + grad_y) / 2 / 255.0)),
            "frameDiff": round3(diff),
            "black": bool(gray.mean() < 12),
        })
        previous_gray = gray
    return stats


def _estimate_motion(previous: Any, current: Any) -> dict[str, Any]:
    """Block-matching camera translation estimate on downsampled grey frames."""
    numpy = _require_numpy()
    a = previous[::4, ::4].astype(numpy.float32).mean(axis=2)
    b = current[::4, ::4].astype(numpy.float32).mean(axis=2)
    height, width = a.shape
    best = (float("inf"), 0, 0)
    # Search ±3 downsampled pixels = ±12 sampled-frame pixels.
    for dy in range(-3, 4):
        for dx in range(-3, 4):
            a_y0, a_y1 = max(0, dy), min(height, height + dy)
            b_y0, b_y1 = max(0, -dy), min(height, height - dy)
            a_x0, a_x1 = max(0, dx), min(width, width + dx)
            b_x0, b_x1 = max(0, -dx), min(width, width - dx)
            if a_y1 - a_y0 < 8 or a_x1 - a_x0 < 8:
                continue
            error = float(numpy.abs(a[a_y0:a_y1, a_x0:a_x1] - b[b_y0:b_y1, b_x0:b_x1]).mean())
            if error < best[0]:
                best = (error, dx, dy)
    _, dx, dy = best
    raw_diff = float(numpy.abs(a - b).mean() / 255.0)
    residual = float(best[0] / 255.0)
    magnitude = math.hypot(dx, dy)
    if magnitude < 0.5:
        camera = "static or subject-only motion"
    elif abs(dx) >= abs(dy) * 1.5:
        camera = "pan right" if dx > 0 else "pan left"
    elif abs(dy) >= abs(dx) * 1.5:
        camera = "tilt down" if dy > 0 else "tilt up"
    else:
        camera = "diagonal camera move"
    return {
        "cameraMove": camera,
        "cameraDx": dx,
        "cameraDy": dy,
        "motionAmount": round3(raw_diff),
        "residualMotion": round3(residual),
        "confidence": round3(max(0.25, min(0.85, 1.0 - residual * 3))),
    }


def _analyze_video_uncached(
    path: Path,
    *,
    start_sec: float = 0.0,
    duration_sec: float = 0.0,
    sample_fps: float = 2.0,
) -> dict[str, Any]:
    numpy = _require_numpy()
    probe = probe_media(path)
    if not probe["hasVideo"]:
        return {
            "path": str(path), "hasVideo": False, "probe": probe,
            "shots": [], "note": "No video stream; storyboard frames are unavailable.",
        }
    total = duration_sec if duration_sec > 0 else max(0.0, float(probe["durationSec"]) - start_sec)
    # Bound work for long media while keeping cut timing useful.
    effective_fps = sample_fps
    if total * effective_fps > 1200:
        effective_fps = max(0.25, 1200 / total)
    times, frames = _sample_frames(path, start_sec, total, effective_fps)
    stats = _frame_stats(frames)
    diffs = numpy.asarray([row["frameDiff"] for row in stats], dtype=float)
    median = float(numpy.median(diffs[1:])) if len(diffs) > 1 else 0.0
    mad = float(numpy.median(numpy.abs(diffs[1:] - median))) if len(diffs) > 1 else 0.0
    threshold = max(0.16, median + max(0.08, 6 * mad))
    boundaries = [0]
    last_boundary_time = times[0]
    for i in range(1, len(times)):
        if diffs[i] >= threshold and times[i] - last_boundary_time >= 0.7:
            boundaries.append(i)
            last_boundary_time = times[i]
    boundaries.append(len(times))
    shots = []
    signatures = []
    for shot_index in range(len(boundaries) - 1):
        lo, hi = boundaries[shot_index], boundaries[shot_index + 1]
        shot_start = times[lo]
        shot_end = start_sec + total if shot_index == len(boundaries) - 2 else times[hi]
        shot_stats = stats[lo:hi]
        motions = [
            _estimate_motion(frames[i - 1], frames[i])
            for i in range(max(lo + 1, 1), hi)
        ]
        mean_motion = float(numpy.mean([m["motionAmount"] for m in motions])) if motions else 0.0
        mean_residual = float(numpy.mean([m["residualMotion"] for m in motions])) if motions else 0.0
        camera_moves = [m["cameraMove"] for m in motions if not m["cameraMove"].startswith("static")]
        camera = max(set(camera_moves), key=camera_moves.count) if camera_moves else "static or subject-only motion"
        brightness = float(numpy.mean([s["brightness"] for s in shot_stats]))
        contrast = float(numpy.mean([s["contrast"] for s in shot_stats]))
        sharpness = float(numpy.mean([s["sharpness"] for s in shot_stats]))
        dominant = shot_stats[len(shot_stats) // 2]["dominantColor"]
        flags = []
        if brightness < 0.08:
            flags.append("very dark")
        if brightness > 0.92:
            flags.append("very bright")
        if contrast < 0.08:
            flags.append("low contrast")
        if sharpness < 0.025:
            flags.append("possibly blurry/soft")
        if mean_motion > 0.16 and mean_residual > 0.10:
            flags.append("high motion or shake")
        if all(s["black"] for s in shot_stats):
            flags.append("black frames")
        if len(shot_stats) > 2 and max(s["frameDiff"] for s in shot_stats[1:]) < 0.002:
            flags.append("freeze/static frames")
        # Representative frame: prefer sharp, non-black, mid-brightness frame
        # near the shot centre instead of blindly taking the midpoint.
        centre = lo + (hi - lo) // 2
        representative_index = max(
            range(lo, hi),
            key=lambda idx: (
                -10 if stats[idx]["black"] else 0
                + stats[idx]["sharpness"] * 2
                - abs(stats[idx]["brightness"] - 0.5) * 0.25
                - abs(idx - centre) / max(1, hi - lo) * 0.05
            ),
        )
        signature = frames[representative_index][::12, ::16].astype(float).mean(axis=2).ravel()
        signature = signature / max(1e-9, float(numpy.linalg.norm(signature)))
        signatures.append(signature)
        shots.append({
            "shotIndex": shot_index + 1,
            "startSec": round3(shot_start),
            "endSec": round3(shot_end),
            "durationSec": round3(shot_end - shot_start),
            "start": time_ref(shot_start),
            "end": time_ref(shot_end),
            "representativeTimeSec": round3(times[representative_index]),
            "representativeFrameEvidence": {
                "selection": "sharpness/brightness/centre-weighted sampled frame",
                "sharpness": stats[representative_index]["sharpness"],
                "brightness": stats[representative_index]["brightness"],
                "black": stats[representative_index]["black"],
            },
            "dominantColor": dominant,
            "meanRgb": [round3(float(numpy.mean([s["meanRgb"][c] for s in shot_stats]))) for c in range(3)],
            "brightness": round3(brightness),
            "contrast": round3(contrast),
            "saturation": round3(float(numpy.mean([s["saturation"] for s in shot_stats]))),
            "sharpness": round3(sharpness),
            "motionAmount": round3(mean_motion),
            "residualMotion": round3(mean_residual),
            "cameraMoveEstimate": camera,
            "cameraConfidence": round3(float(numpy.mean([m["confidence"] for m in motions]))) if motions else 0.4,
            "qualityFlags": flags,
            "cutScoreAtStart": round3(float(diffs[lo])) if lo else None,
            "sceneChangeScore": round3(float(diffs[lo])) if lo else 0,
        })
    duplicates = []
    for i in range(len(signatures)):
        for j in range(i + 1, len(signatures)):
            similarity = float(numpy.dot(signatures[i], signatures[j]))
            if similarity >= 0.985:
                duplicates.append({
                    "shotA": i + 1, "shotB": j + 1,
                    "similarity": round3(similarity),
                    "note": "Near-duplicate representative frames; verify before deleting either shot.",
                })
    black_ranges = []
    freeze_ranges = []
    for kind, predicate, target in (
        ("black", lambda s: s["black"], black_ranges),
        ("freeze", lambda s: s["frameDiff"] < 0.002, freeze_ranges),
    ):
        i = 0
        while i < len(stats):
            if predicate(stats[i]):
                j = i
                while j + 1 < len(stats) and predicate(stats[j + 1]):
                    j += 1
                if times[j] - times[i] >= 0.5:
                    target.append({
                        "kind": kind, "startSec": round3(times[i]),
                        "endSec": round3(min(start_sec + total, times[j] + 1 / effective_fps)),
                        "durationSec": round3(min(start_sec + total, times[j] + 1 / effective_fps) - times[i]),
                    })
                i = j + 1
            else:
                i += 1
    return {
        "path": str(path),
        "hasVideo": True,
        "probe": probe,
        "rangeStartSec": round3(start_sec),
        "durationSec": round3(total),
        "sampleFps": round3(effective_fps),
        "sceneThreshold": round3(threshold),
        "shots": shots,
        "duplicateShotCandidates": duplicates,
        "blackRanges": black_ranges,
        "freezeRanges": freeze_ranges,
        "method": "2fps sampled frames; adaptive frame-difference shot detection; block-matching camera estimate.",
        "limits": "Colour/motion/quality are measurements, not semantic scene understanding.",
    }


def _ocr_frame(path: Path, time_sec: float) -> dict[str, Any]:
    tesseract = shutil.which("tesseract")
    if not tesseract:
        return {"text": None, "available": False,
                "note": "OCR unavailable: tesseract is not installed; text in frame was not guessed."}
    with tempfile.TemporaryDirectory(prefix="kiru-mcp-ocr-") as tmp:
        frame = Path(tmp) / "frame.png"
        extract_frame(path, time_sec, frame, width=960)
        text = run_fixed([tesseract, str(frame), "stdout", "--psm", "11"], timeout=60)
    return {"text": text.strip() or "", "available": True, "engine": "tesseract"}


def _person_frame(path: Path, time_sec: float) -> dict[str, Any]:
    model_candidates = [
        Path.home() / "workspace" / "kiru" / ".r4tmp" / "selfie_segmenter.tflite",
        Path(__file__).resolve().parents[2] / ".r4tmp" / "selfie_segmenter.tflite",
    ]
    model = next((p for p in model_candidates if p.exists()), None)
    script = sidecar_dir() / "mediapipe_frame.py"
    if model is None or not script.exists():
        return {"personPresent": None, "available": False,
                "note": "Person detection unavailable: MediaPipe selfie model/sidecar not found."}
    with tempfile.TemporaryDirectory(prefix="kiru-mcp-person-") as tmp:
        frame = Path(tmp) / "frame.png"
        mask = Path(tmp) / "mask.png"
        result = Path(tmp) / "result.json"
        extract_frame(path, time_sec, frame, width=640)
        try:
            run_fixed([
                sidecar_python(), str(script), "--image", str(frame),
                "--model", str(model), "--out", str(mask), "--result", str(result),
            ], timeout=120)
            data = json.loads(result.read_text(encoding="utf-8"))
        except Exception as exc:
            return {"personPresent": None, "available": False,
                    "note": f"Person detection failed and was not guessed: {exc}"}
    coverage = float(data.get("coverage") or 0)
    return {
        "personPresent": coverage >= 0.02,
        "coverage": coverage,
        "meanConfidence": data.get("mean_conf"),
        "available": True,
        "engine": "MediaPipe selfie segmentation (people only)",
    }


def storyboard_media(
    path: Path,
    *,
    media_id: str,
    start_sec: float = 0.0,
    duration_sec: float = 0.0,
    transcript: dict[str, Any] | None = None,
    include_audio: bool = True,
    include_ocr: bool = False,
    include_person: bool = False,
) -> dict[str, Any]:
    video = analyze_video(path, start_sec=start_sec, duration_sec=duration_sec)
    audio = analyze_audio(
        path, start_sec=start_sec, duration_sec=duration_sec,
        transcript_cues=(transcript or {}).get("cues"),
    ) if include_audio else None
    cues = (transcript or {}).get("cues") or []
    shots = []
    for shot in video.get("shots") or []:
        shot_id = f"shot:{media_id}:{shot['shotIndex']:03d}"
        overlapping = [
            cue for cue in cues
            if float(cue["endSec"]) > shot["startSec"] + 1e-6
            and float(cue["startSec"]) < shot["endSec"] - 1e-6
        ]
        audio_segments = []
        if audio:
            audio_segments = [
                segment for segment in audio.get("segments") or []
                if segment["endSec"] > shot["startSec"] and segment["startSec"] < shot["endSec"]
            ]
        row = {
            "shotId": shot_id,
            **shot,
            "transcript": " ".join(str(c.get("text", "")) for c in overlapping).strip(),
            "cueIds": [c.get("cueId") for c in overlapping],
            "audioKinds": sorted({s["kind"] for s in audio_segments}),
            "ocr": _ocr_frame(path, shot["representativeTimeSec"]) if include_ocr else {
                "text": None, "available": bool(shutil.which("tesseract")),
                "note": "OCR not requested." if shutil.which("tesseract") else
                        "OCR unavailable: tesseract is not installed; text in frame was not guessed.",
            },
            "person": _person_frame(path, shot["representativeTimeSec"]) if include_person else {
                "personPresent": None, "available": False,
                "note": "Person detection not requested; presence was not guessed.",
            },
            "objects": None,
            "objectsNote": "No object-detection model is installed; objects were not guessed.",
        }
        shots.append(row)
    suggested = []
    for shot in shots[1:]:
        suggested.append({
            "timeSec": shot["startSec"],
            "time": time_ref(shot["startSec"]),
            "reason": f"Detected shot boundary into {shot['shotId']} (cut score {shot.get('cutScoreAtStart')}).",
            "confidence": 0.8,
            "kind": "scene-cut",
        })
    if audio:
        for gap in audio.get("silenceGaps") or []:
            if gap["durationSec"] >= 0.7:
                suggested.append({
                    "timeSec": gap["startSec"], "time": time_ref(gap["startSec"]),
                    "reason": f"Silence gap of {gap['durationSec']:.2f}s starts here; candidate pause trim.",
                    "confidence": 0.85, "kind": "silence",
                })
        for beat in audio.get("beatMarkersSec") or []:
            suggested.append({
                "timeSec": beat, "time": time_ref(beat),
                "reason": "Audio onset/beat marker; candidate beat cut.",
                "confidence": audio.get("beatConfidence", 0.5), "kind": "beat",
            })
    suggested.sort(key=lambda row: row["timeSec"])
    lines = [
        f"Storyboard for {path.name} ({video['probe'].get('width')}x{video['probe'].get('height')}, "
        f"{video['probe'].get('fps')}fps, {video['durationSec']:.2f}s)"
    ]
    for shot in shots:
        transcript_bit = f" Transcript: {shot['transcript']}" if shot["transcript"] else ""
        flags = f" Flags: {', '.join(shot['qualityFlags'])}." if shot["qualityFlags"] else ""
        lines.append(
            f"{shot['shotId']} [{timecode(shot['startSec'])}–{timecode(shot['endSec'])}] "
            f"{shot['durationSec']:.2f}s, {shot['dominantColor']}, brightness {shot['brightness']:.2f}, "
            f"contrast {shot['contrast']:.2f}, motion {shot['motionAmount']:.3f}, "
            f"camera: {shot['cameraMoveEstimate']}.{flags}{transcript_bit}"
        )
    return {
        "mediaId": media_id,
        "path": str(path),
        "probe": video["probe"],
        "text": "\n".join(lines),
        "shots": shots,
        "audio": audio,
        "suggestedCutPoints": suggested[:200],
        "duplicateShotCandidates": video.get("duplicateShotCandidates") or [],
        "blackRanges": video.get("blackRanges") or [],
        "freezeRanges": video.get("freezeRanges") or [],
        "capabilities": {
            "ocr": bool(shutil.which("tesseract")),
            "personDetection": "optional MediaPipe selfie segmentation",
            "objectDetection": False,
        },
    }


def storyboard_project(
    project: dict[str, Any],
    guard: PathGuard,
    *,
    transcript: dict[str, Any] | None = None,
    include_audio: bool = True,
    include_ocr: bool = False,
    include_person: bool = False,
    cache_dir: Path | None = None,
) -> dict[str, Any]:
    """Timeline storyboard: source shots mapped into timeline seconds."""
    geom = timeline_geometry(project)
    timeline_shots = []
    clips = list(project.get("clips") or [])

    def board_for(clip: dict[str, Any]) -> dict[str, Any]:
        path = guard.resolve(clip.get("src"), must_exist=True, kind="file")
        trim_in = float(clip.get("trimIn") or 0)
        trim_out = float(clip.get("trimOut") or 0)
        return storyboard_media(
            path,
            media_id=str(clip.get("binId") or clip.get("id")),
            start_sec=trim_in,
            duration_sec=max(0.0, trim_out - trim_in),
            transcript=None,
            include_audio=False,
            include_ocr=include_ocr,
            include_person=include_person,
        )

    if len(clips) > 1:
        with ThreadPoolExecutor(max_workers=min(4, len(clips))) as pool:
            media_boards = list(pool.map(board_for, clips))
    else:
        media_boards = [board_for(clip) for clip in clips]
    for index, clip in enumerate(clips):
        trim_in = float(clip.get("trimIn") or 0)
        board = media_boards[index]
        for shot in board["shots"]:
            source_start = shot["startSec"] - trim_in
            source_end = shot["endSec"] - trim_in
            timeline_start = geom["starts"][index] + output_time_for_source(clip, source_start)
            timeline_end = geom["starts"][index] + output_time_for_source(clip, source_end)
            cues = [
                cue for cue in (transcript or {}).get("cues") or []
                if float(cue["endSec"]) > timeline_start + 1e-6
                and float(cue["startSec"]) < timeline_end - 1e-6
            ]
            timeline_shots.append({
                **shot,
                "shotId": f"shot:{clip.get('id')}:{shot['shotIndex']:03d}",
                "stableShotId": stable_id("shot", clip.get("id"), shot["startSec"], shot["endSec"]),
                "clipId": clip.get("id"),
                "binId": clip.get("binId"),
                "sourceStartSec": round3(shot["startSec"]),
                "sourceEndSec": round3(shot["endSec"]),
                "startSec": round3(timeline_start),
                "endSec": round3(timeline_end),
                "durationSec": round3(timeline_end - timeline_start),
                "start": time_ref(timeline_start),
                "end": time_ref(timeline_end),
                "representativeTimeSec": round3(
                    geom["starts"][index]
                    + output_time_for_source(clip, float(shot.get("representativeTimeSec", (shot["startSec"] + shot["endSec"]) / 2)) - trim_in)
                ),
                "transcript": " ".join(str(c.get("text", "")) for c in cues).strip(),
                "cueIds": [c.get("cueId") for c in cues],
            })
    audio_rows = []
    if include_audio:
        for item in project.get("audioClips") or []:
            path = guard.resolve(item.get("src"), must_exist=True, kind="file")
            trim_in = float(item.get("trimIn") or 0)
            analysis = analyze_audio(
                path, start_sec=trim_in,
                duration_sec=max(0.0, float(item.get("trimOut") or 0) - trim_in),
                transcript_cues=[
                    {**cue,
                     "startSec": float(cue["startSec"]) - float(item.get("start") or 0) + trim_in,
                     "endSec": float(cue["endSec"]) - float(item.get("start") or 0) + trim_in}
                    for cue in (transcript or {}).get("cues") or []
                ],
            )
            # Shift source-range markers onto the timeline for the caller.
            offset = float(item.get("start") or 0) - trim_in
            for key in ("silenceGaps", "loudPeaks", "segments"):
                for row in analysis.get(key) or []:
                    for field in ("startSec", "endSec", "timeSec"):
                        if field in row:
                            row[field] = round3(float(row[field]) + offset)
            analysis["beatMarkersSec"] = [round3(t + offset) for t in analysis.get("beatMarkersSec") or []]
            analysis["audioId"] = item.get("id")
            audio_rows.append(analysis)
    for shot in timeline_shots:
        kinds = []
        for row in audio_rows:
            for segment in row.get("segments") or []:
                if float(segment["endSec"]) > shot["startSec"] and float(segment["startSec"]) < shot["endSec"]:
                    if segment.get("kind") not in kinds:
                        kinds.append(segment.get("kind"))
        shot["audioKinds"] = kinds
    lines = [
        f"Timeline storyboard: {project.get('title')} ({geom['total']:.2f}s). "
        "Timecodes MM:SS:FF @30fps. Motion is mean absolute frame difference "
        "0..1 (0=still, ~0.05=visible movement, >0.15=fast/cut-like)."
    ]
    for shot in timeline_shots:
        transcript_bit = f" Transcript: {shot['transcript']}" if shot["transcript"] else ""
        flags = f" Flags: {', '.join(shot['qualityFlags'])}." if shot.get("qualityFlags") else ""
        audio_bit = f" Audio: {', '.join(shot['audioKinds'])}." if shot.get("audioKinds") else ""
        lines.append(
            f"{shot['shotId']} clip={shot['clipId']} {shot['startSec']:.3f}–{shot['endSec']:.3f}s "
            f"[{timecode(shot['startSec'])}–{timecode(shot['endSec'])}] "
            f"{shot['durationSec']:.2f}s, {shot['dominantColor']}, brightness {shot['brightness']:.2f}, "
            f"contrast {shot['contrast']:.2f}, saturation {shot.get('saturation', 0):.2f}, "
            f"motion {shot['motionAmount']:.3f}, camera: {shot['cameraMoveEstimate']}."
            f"{flags}{audio_bit}{transcript_bit}"
        )
    return {
        "text": "\n".join(lines),
        "shots": timeline_shots,
        "audio": audio_rows,
        "durationSec": round3(geom["total"]),
        "capabilities": {
            "ocr": bool(shutil.which("tesseract")),
            "personDetection": "optional MediaPipe selfie segmentation",
            "objectDetection": False,
        },
    }


def extract_frame(
    path: Path,
    time_sec: float,
    output: Path,
    *,
    width: int = 960,
    crop: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Extract one real frame.  Crop coordinates are normalised 0–1."""
    output.parent.mkdir(parents=True, exist_ok=True)
    argv = [
        "ffmpeg", "-v", "error", "-y",
        "-ss", str(max(0.0, time_sec)), "-i", str(path),
        "-frames:v", "1",
    ]
    filters = []
    if crop:
        # Crop in source pixels after probing, then scale to requested width.
        probe = probe_media(path)
        source_w, source_h = int(probe.get("width") or 0), int(probe.get("height") or 0)
        if not source_w or not source_h:
            raise KiruError("Crop needs a video stream with known dimensions.")
        x = float(crop.get("x", 0))
        y = float(crop.get("y", 0))
        w = float(crop.get("width", 1))
        h = float(crop.get("height", 1))
        if not (0 <= x < 1 and 0 <= y < 1 and 0 < w <= 1 and 0 < h <= 1 and x + w <= 1.001 and y + h <= 1.001):
            raise KiruError("crop x/y/width/height must be normalised 0–1 and stay inside the frame.")
        filters.append(
            f"crop={max(2, int(source_w * w))}:{max(2, int(source_h * h))}:"
            f"{int(source_w * x)}:{int(source_h * y)}"
        )
    filters.append(f"scale={width}:-2")
    argv += ["-vf", ",".join(filters), str(output)]
    run_fixed(argv, timeout=120)
    if not output.exists() or output.stat().st_size == 0:
        raise KiruError(f"Frame extraction produced no image at {time_sec:.3f}s; check the time is inside the media.")
    with _require_pillow().open(output) as image:
        width_px, height_px = image.width, image.height
    return {
        "path": str(output),
        "uri": output.as_uri(),
        "timeSec": round3(time_sec),
        "time": time_ref(time_sec),
        "width": width_px,
        "height": height_px,
        "crop": crop,
    }


def _font(size: int) -> Any:
    candidates = [
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
    ]
    for candidate in candidates:
        if Path(candidate).exists():
            return ImageFont.truetype(candidate, size=size)
    return ImageFont.load_default()


def _grid_label(index: int, columns: int) -> str:
    row = index // columns
    col = index % columns
    letters = ""
    value = row
    while True:
        letters = chr(ord("A") + value % 26) + letters
        value = value // 26 - 1
        if value < 0:
            break
    return f"{letters}{col + 1}"


def contact_sheet(
    items: list[dict[str, Any]],
    output: Path,
    *,
    title: str,
    columns: int = 3,
    tile_width: int = 420,
    subtitle: str = "Timecode MM:SS:FF @ 30fps · cite grid + shot ID",
    grid_prefix: str = "",
) -> dict[str, Any]:
    """Labelled contact sheet from real frame files.

    Each item: {framePath, label, timeSec, detail}.  Labels include grid
    coordinate, shot/clip label, timecode and transcript/detail text, so a
    vision model can refer to a tile unambiguously in its next tool call.
    """
    image_module = _require_pillow()
    if not items:
        raise KiruError("Contact sheet needs at least one frame.")
    columns = max(1, min(6, columns))
    rows = math.ceil(len(items) / columns)
    label_height = 152
    subtitle_lines = textwrap.wrap(subtitle, width=max(40, int((columns * tile_width) / 13)))[:3] if subtitle else []
    title_height = 54 + 28 * len(subtitle_lines)
    tiles = []
    tile_height = 0
    for item in items:
        frame = image_module.open(item["framePath"]).convert("RGB")
        scale = tile_width / frame.width
        resized = frame.resize((tile_width, max(1, int(frame.height * scale))))
        tiles.append(resized)
        tile_height = max(tile_height, resized.height)
    sheet = image_module.new(
        "RGB",
        (columns * tile_width + (columns + 1) * 12,
         title_height + rows * (tile_height + label_height) + (rows + 1) * 12),
        (12, 12, 14),
    )
    draw = ImageDraw.Draw(sheet)
    draw.text((16, 12), title[:110], fill=(246, 238, 222), font=_font(26))
    for line_index, line in enumerate(subtitle_lines):
        draw.text((16, 46 + line_index * 28), line, fill=(190, 190, 190), font=_font(19))
    metadata = []
    for index, (item, tile) in enumerate(zip(items, tiles)):
        col, row = index % columns, index // columns
        x = 12 + col * (tile_width + 12)
        y = title_height + 12 + row * (tile_height + label_height + 12)
        sheet.paste(tile, (x, y + (tile_height - tile.height) // 2))
        grid = grid_prefix + _grid_label(index, columns)
        label_y = y + tile_height + 8
        heading = f"{grid}  {item.get('label', '')}  {timecode(float(item.get('timeSec', 0)))}"
        draw.text((x, label_y), heading[:52], fill=(255, 194, 75),
                  font=_font(21 if len(heading) <= 38 else 18))
        detail = str(item.get("detail") or "")
        wrapped = []
        for part in detail.split("\n"):
            wrapped.extend(textwrap.wrap(part, width=max(24, int(tile_width / 11))) or [""])
        wrapped = wrapped[:4]
        for line_index, line in enumerate(wrapped):
            draw.text((x, label_y + 30 + line_index * 24), line,
                      fill=(235, 235, 235), font=_font(19))
        draw.rectangle([x, y, x + tile_width - 1, y + tile_height - 1],
                       outline=(90, 90, 100), width=2)
        metadata.append({
            "grid": grid,
            "label": item.get("label"),
            "timeSec": round3(float(item.get("timeSec", 0))),
            "time": time_ref(float(item.get("timeSec", 0))),
            "detail": detail,
            "framePath": item.get("framePath"),
        })
    output.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(output)
    return {
        "path": str(output),
        "uri": output.as_uri(),
        "width": sheet.width,
        "height": sheet.height,
        "columns": columns,
        "rows": rows,
        "tiles": metadata,
    }


def image_content(path: Path) -> dict[str, Any]:
    mime = "image/png" if path.suffix.lower() == ".png" else "image/jpeg"
    return {
        "type": "image",
        "data": base64.b64encode(path.read_bytes()).decode("ascii"),
        "mimeType": mime,
    }


def analyze_audio(path: Path, *, start_sec: float = 0.0, duration_sec: float = 0.0,
                  transcript_cues: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    stat = path.stat()
    key = _cache_key("audio", str(path), stat.st_mtime_ns, stat.st_size,
                     start_sec, duration_sec, transcript_cues or [])
    return _cached_analysis(key, lambda: _analyze_audio_uncached(
        path, start_sec=start_sec, duration_sec=duration_sec,
        transcript_cues=transcript_cues,
    ))


def analyze_video(path: Path, *, start_sec: float = 0.0, duration_sec: float = 0.0,
                  sample_fps: float = 2.0) -> dict[str, Any]:
    stat = path.stat()
    key = _cache_key("video", str(path), stat.st_mtime_ns, stat.st_size,
                     start_sec, duration_sec, sample_fps)
    return _cached_analysis(key, lambda: _analyze_video_uncached(
        path, start_sec=start_sec, duration_sec=duration_sec,
        sample_fps=sample_fps,
    ))


# ---------------------------------------------------------------------------
# Round 9 techniques (deterministic, measured-signal only)
# ---------------------------------------------------------------------------

PURE_FILLERS = {"um", "uh", "er", "erm", "hmm", "mm", "uhh", "umm"}


def hook_audit(cues: list[dict[str, Any]], audio: dict[str, Any] | None = None,
               storyboard: dict[str, Any] | None = None) -> dict[str, Any]:
    """First-3-seconds audit from measured signals only.

    Score components are a transparent heuristic ranking signal (Opus-style
    hook/flow split, but every point is traceable to a measurement) — never
    a prediction of views or human quality.
    """
    window = 3.0
    opening = [c for c in cues if float(c["startSec"]) < window]
    first_start = float(cues[0]["startSec"]) if cues else None
    speech_sec = sum(
        max(0.0, min(float(c["endSec"]), window) - max(float(c["startSec"]), 0.0))
        for c in opening
    )
    words = sum(len(str(c.get("text", "")).split()) for c in opening)
    text = " ".join(str(c.get("text", "")) for c in opening)
    clean = {_clean_word(w) for w in text.split()}
    has_question = "?" in text
    has_number = any(ch.isdigit() for ch in text)
    hook_words = sorted(clean & HOOK_WORDS)
    peaks = [p for p in (audio or {}).get("loudPeaks") or []
             if float(p.get("timeSec", 99)) < window]
    shots = list((storyboard or {}).get("shots") or [])
    cut_in_window = any(0.1 < float(s["startSec"]) < window for s in shots)
    motion = [float(s["motionAmount"]) for s in shots
              if float(s["startSec"]) < window and s.get("motionAmount") is not None]
    components = {
        # Dead-air lead-in is the #1 measured hook killer.
        "startsFast": 25 if first_start is not None and first_start <= 0.5
                      else 12 if first_start is not None and first_start <= 1.5 else 0,
        "speechDensity": round(20 * min(1.0, speech_sec / window)) if cues else 0,
        "hookLanguage": (15 if has_question else 0) + (10 if hook_words else 0)
                        + (10 if has_number else 0),
        "energyPeak": 10 if peaks else 0,
        "visualChange": 10 if cut_in_window else 5 if motion and max(motion) >= 0.05 else 0,
    }
    score = min(100, sum(components.values()))
    fixes = []
    if first_start is not None and first_start > 0.5:
        fixes.append({
            "fix": "trim-lead-in", "deadAirSec": round3(first_start),
            "suggestedStartSec": round3(max(0.0, first_start - 0.1)),
            "reason": f"First speech at {first_start:.2f}s; viewers decide before it starts.",
        })
    if cues and not (has_question or hook_words or has_number):
        fixes.append({"fix": "hook-language",
                      "reason": "No question/number/hook word in first 3s (lexical signal only)."})
    if cues and speech_sec / window < 0.4:
        fixes.append({"fix": "tighten-opening",
                      "reason": f"Only {speech_sec:.1f}s of speech in first 3s."})
    return {
        "windowSec": window,
        "firstSpeechSec": round3(first_start) if first_start is not None else None,
        "wordsInWindow": words,
        "speechCoverage": round3(speech_sec / window) if cues else None,
        "hasQuestion": has_question, "hasNumber": has_number, "hookWords": hook_words,
        "loudPeaksInWindow": len(peaks), "shotCutInWindow": cut_in_window,
        "maxMotionInWindow": round3(max(motion)) if motion else None,
        "scoreComponents": components,
        "heuristicScore": score,
        "scoreMeaning": "transparent measured-signal ranking only; not a view/quality prediction",
        "fixes": fixes,
    }


def pacing_audit(cues: list[dict[str, Any]], duration_sec: float,
                 storyboard: dict[str, Any] | None = None) -> dict[str, Any]:
    """Words/min, pause ratio, cut rate, caption readability (CPS)."""
    total_words = sum(len(str(c.get("text", "")).split()) for c in cues)
    speech_sec = sum(float(c["endSec"]) - float(c["startSec"]) for c in cues)
    gaps = [float(cues[i + 1]["startSec"]) - float(cues[i]["endSec"])
            for i in range(len(cues) - 1)]
    pause_sec = sum(g for g in gaps if g > 0)
    windows = []
    if duration_sec > 0 and cues:
        for start in range(0, int(duration_sec), 10):
            w = sum(len(str(c.get("text", "")).split()) for c in cues
                    if start <= float(c["startSec"]) < start + 10)
            windows.append({"startSec": start, "wordsPerMin": round3(w * 6)})
    cps_violations = []
    for cue in cues:
        dur = max(0.01, float(cue["endSec"]) - float(cue["startSec"]))
        cps = len(str(cue.get("text", ""))) / dur
        if cps > 20 or dur < 0.8:
            cps_violations.append({
                "cueId": cue.get("cueId"), "startSec": cue.get("startSec"),
                "charsPerSec": round3(cps), "durationSec": round3(dur),
                "issue": "too-fast-to-read" if cps > 20 else "flashes-by",
            })
    shots = list((storyboard or {}).get("shots") or [])
    return {
        "durationSec": round3(duration_sec),
        "wordsPerMin": round3(total_words / duration_sec * 60) if duration_sec else None,
        "speechRatio": round3(speech_sec / duration_sec) if duration_sec else None,
        "pauseRatio": round3(pause_sec / duration_sec) if duration_sec else None,
        "longestPauseSec": round3(max(gaps)) if gaps else None,
        "pausesOver0_7s": sum(1 for g in gaps if g >= 0.7),
        "wordsPerMinBy10s": windows[:36],
        "cutsPerMin": round3(max(0, len(shots) - 1) / duration_sec * 60)
                      if duration_sec and shots else None,
        "captionReadability": {
            "violations": cps_violations[:20], "violationCount": len(cps_violations),
            "standard": "20 chars/sec max, 0.8s min cue (broadcast caption guidance)",
        },
        "evidenceType": "measured-transcript-and-shot-metadata",
    }


def dead_air_ranges(
    cues: list[dict[str, Any]], *, total_sec: float, min_pause: float = 0.7,
    padding: float = 0.18, target_gap: float | None = None,
    remove_fillers: bool = False,
    silence_gaps: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Descript-style shorten-word-gaps + filler removal as keep-ranges.

    target_gap: shorten qualifying gaps TO this length (keeps a breath)
    instead of padding-based removal. Fillers are only cut when word
    timings exist or the whole cue is a pure filler — never guessed.
    Silence gaps (measured audio) confirm transcript gaps when supplied.
    """
    removals: list[dict[str, Any]] = []
    for prev, cue in zip(cues, cues[1:]):
        gap = float(cue["startSec"]) - float(prev["endSec"])
        if gap < min_pause:
            continue
        if target_gap is not None:
            keep_each = target_gap / 2
            start, end = float(prev["endSec"]) + keep_each, float(cue["startSec"]) - keep_each
        else:
            start, end = float(prev["endSec"]) + padding, float(cue["startSec"]) - padding
        if end <= start:
            continue
        confirmed = None
        if silence_gaps is not None:
            confirmed = any(
                float(g["startSec"]) < end and float(g["endSec"]) > start
                for g in silence_gaps
            )
        removals.append({
            "startSec": round3(start), "endSec": round3(end),
            "durationSec": round3(end - start), "kind": "pause",
            "gapSec": round3(gap), "after": prev.get("text"), "before": cue.get("text"),
            "audioSilenceConfirmed": confirmed,
        })
    filler_cuts = []
    if remove_fillers:
        for cue in cues:
            words = cue.get("words") or []
            if words:
                for word in words:
                    if _clean_word(str(word.get("text", ""))) in PURE_FILLERS:
                        filler_cuts.append({
                            "startSec": round3(float(word["startSec"])),
                            "endSec": round3(float(word["endSec"])),
                            "durationSec": round3(float(word["endSec"]) - float(word["startSec"])),
                            "kind": "filler", "word": word.get("text"),
                            "timingSource": "word-timestamps",
                        })
            elif _clean_word(str(cue.get("text", ""))) in PURE_FILLERS:
                filler_cuts.append({
                    "startSec": round3(float(cue["startSec"])),
                    "endSec": round3(float(cue["endSec"])),
                    "durationSec": round3(float(cue["endSec"]) - float(cue["startSec"])),
                    "kind": "filler", "word": cue.get("text"),
                    "timingSource": "whole-cue",
                })
    all_cuts = sorted([*removals, *filler_cuts], key=lambda r: r["startSec"])
    # Merge overlaps, then invert into keep-ranges over [firstSpeech-pad, total].
    merged: list[list[float]] = []
    for cut in all_cuts:
        if merged and cut["startSec"] <= merged[-1][1]:
            merged[-1][1] = max(merged[-1][1], cut["endSec"])
        else:
            merged.append([cut["startSec"], cut["endSec"]])
    span_start = max(0.0, float(cues[0]["startSec"]) - padding) if cues else 0.0
    keep: list[tuple[float, float]] = []
    cursor = span_start
    for start, end in merged:
        if start > cursor:
            keep.append((cursor, min(start, total_sec)))
        cursor = max(cursor, end)
    if cursor < total_sec:
        keep.append((cursor, total_sec))
    keep = [(round3(a), round3(b)) for a, b in keep
            if b - a >= 0.25 or any(float(c["endSec"]) > a and float(c["startSec"]) < b for c in cues)]
    return {
        "removed": all_cuts,
        "keepRangesSec": [{"startSec": a, "endSec": b} for a, b in keep],
        "removedSec": round3(sum(b - a for a, b in merged)),
        "fillerTimingNote": (
            "Fillers cut only from word timestamps or whole-cue fillers; "
            "embedded fillers without word timings are reported by signals, not cut."
            if remove_fillers else None
        ),
    }


def beat_cut_plan_ops(
    project: dict[str, Any], safe_beats: list[dict[str, Any]],
    *, min_fragment_sec: float = 0.4,
) -> dict[str, Any]:
    """Chain speech-safe beat splits into ONE applyable plan.

    Each split names idA/idB explicitly, so the next split targets the
    right-hand piece with a recalculated offset — the old code returned
    individual suggestions because offsets shift after each split.
    Beats closer than min_fragment to a previous cut are skipped+reported.
    """
    geom = timeline_geometry(project)
    by_clip: dict[str, list[float]] = {}
    for row in safe_beats:
        by_clip.setdefault(str(row["clipId"]), []).append(float(row["timeSec"]))
    operations: list[dict[str, Any]] = []
    skipped: list[dict[str, Any]] = []
    for clip in project.get("clips") or []:
        beats = sorted(by_clip.get(str(clip.get("id")), []))
        if not beats:
            continue
        index = (project.get("clips") or []).index(clip)
        clip_start = geom["starts"][index]
        current_id = str(clip.get("id"))
        current_start = clip_start
        for n, beat in enumerate(beats):
            offset = beat - current_start
            if offset < min_fragment_sec:
                skipped.append({"timeSec": round3(beat), "clipId": clip.get("id"),
                                "reason": f"within {min_fragment_sec}s of previous cut/edge"})
                continue
            id_a, id_b = f"{clip.get('id')}-beat{n}a", f"{clip.get('id')}-beat{n}b"
            operations.append({
                "op": "split_clip", "clipId": current_id,
                "offsetSec": round3(offset), "idA": id_a, "idB": id_b,
                "reason": f"Beat-aligned cut at {beat:.2f}s (speech-checked).",
            })
            current_id, current_start = id_b, beat
    return {"operations": operations, "skippedBeats": skipped}


def punch_in_plan(
    project: dict[str, Any], at_sec: float, *, scale: float = 118,
    reason: str = "Emphasis punch-in",
) -> dict[str, Any] | None:
    """Split at the emphasis moment and scale the second piece up.

    Classic talking-head pattern-interrupt. Returns None (with no plan
    invented) when the moment is too close to a clip edge to split safely.
    """
    geom = timeline_geometry(project)
    for index, clip in enumerate(project.get("clips") or []):
        start, dur = geom["starts"][index], geom["durations"][index]
        offset = at_sec - start
        if 0.8 <= offset <= dur - 0.8:
            id_b = f"{clip.get('id')}-punch"
            return {
                "title": "Punch-in zoom",
                "rationale": f"{reason} at {at_sec:.2f}s: split + scale to {scale:g}%.",
                "operations": [
                    {"op": "split_clip", "clipId": clip.get("id"),
                     "offsetSec": round3(offset), "idA": f"{clip.get('id')}-pre",
                     "idB": id_b, "reason": reason},
                    {"op": "patch_clip", "clipId": id_b,
                     "patch": {"scaleX": scale, "scaleY": scale},
                     "reason": "Punch-in scale on emphasis piece."},
                ],
            }
    return None
