#!/usr/bin/env python3
"""Core project/edit-plan logic for KIRU's AI/MCP layer.

This module deliberately has no MCP transport code.  It owns the safety
boundary (allowlisted roots), KIRU project timing, validation, deterministic
edit-plan application, checkpoints, diffs, and plain-text timeline summaries.
Only the Python standard library is required here.
"""

from __future__ import annotations

import copy
import difflib
import hashlib
import json
import math
import os
import re
import shutil
import tempfile
import time
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterable

FPS = 30
MAX_CUE_CHARS = 42
PRESETS = ("SHONEN", "CYBER", "SLICE OF LIFE", "DARK")
FILTERS = PRESETS + (
    "VIVID", "MONO", "WARM", "COOL", "VINTAGE", "NOIR", "NEON", "PASTEL"
)
OVERLAYS = ("", "fire", "particles", "explosion", "lightleak")
SFX = ("", "hit", "woosh1", "fastwoosh")
TRANSITIONS = ("fade", "dissolve", "wipe", "zoom", "blur")
CAPTION_ANIMS = ("none", "pop", "slide", "typewriter", "fade")
EASINGS = ("linear", "ease-in", "ease-out", "smooth", "fast-start", "slow-end", "custom")
SPEED_EASINGS = EASINGS[:-1]
SHOT_LOOKS = ("pan", "push", "beat", "moody", "golden", "caption-pop")
TEMPLATES = ("anime-beat-cut", "talking-head", "travel")
EXPORT_PRESETS = {
    "720p30": {"width": 1280, "height": 720, "fps": 30, "label": "720p30"},
    "1080p30": {"width": 1920, "height": 1080, "fps": 30, "label": "1080p30 (upscaled)"},
    "1080p60": {"width": 1920, "height": 1080, "fps": 60, "label": "1080p60 (upscaled)"},
    "720p24": {"width": 1280, "height": 720, "fps": 24, "label": "720p24"},
}
PALETTE = [
    "#FF6B2C", "#FFD23F", "#A3E635", "#4ADE80", "#2DD4BF",
    "#38BDF8", "#5B8CFF", "#B07CFF", "#F472B6", "#FF4D4D",
]


class KiruError(ValueError):
    """An error whose message tells an AI caller how to fix the call."""


def _is_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(float(value))


def require_number(value: Any, field: str, *, minimum: float | None = None,
                   maximum: float | None = None) -> float:
    if not _is_number(value):
        raise KiruError(f"{field} must be a finite number; got {value!r}.")
    out = float(value)
    if minimum is not None and out < minimum:
        raise KiruError(f"{field} must be >= {minimum:g}; got {out:g}.")
    if maximum is not None and out > maximum:
        raise KiruError(f"{field} must be <= {maximum:g}; got {out:g}.")
    return out


def optional_number(value: Any, field: str, default: float, *, minimum: float | None = None,
                    maximum: float | None = None) -> float:
    if value is None:
        return default
    return require_number(value, field, minimum=minimum, maximum=maximum)


def clamp(value: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, value))


def round3(value: float) -> float:
    return round(float(value) + 0.0, 3)


def timecode(seconds: float, fps: int = FPS) -> str:
    fps = max(1, int(fps or FPS))
    total_frames = max(0, int(math.floor(max(0.0, seconds) * fps + 1e-6)))
    ff = total_frames % fps
    total_seconds = total_frames // fps
    return f"{total_seconds // 60:02d}:{total_seconds % 60:02d}:{ff:02d}"


def time_ref(seconds: float, fps: int = FPS) -> dict[str, Any]:
    seconds = max(0.0, float(seconds))
    return {
        "seconds": round3(seconds),
        "timecode": timecode(seconds, fps),
        "frame": int(round(seconds * max(1, fps))),
        "fps": int(fps),
    }


def stable_id(prefix: str, *values: Any) -> str:
    digest = hashlib.sha256(canonical_json(list(values)).encode("utf-8")).hexdigest()[:12]
    return f"{prefix}-{digest}"


@dataclass(frozen=True)
class PathGuard:
    """Allowlist for every path an MCP caller can read or write.

    Roots are canonicalised once.  Candidate paths are resolved (including
    symlinks in existing parents) before the containment check, so a symlink
    inside an allowed root cannot be used to escape it.
    """

    roots: tuple[Path, ...]

    def __post_init__(self) -> None:
        values = self.roots
        if values is None or isinstance(values, (str, Path)):
            values = (values,) if values else ()
        normalised: list[Path] = []
        for value in values:
            if value is None or not str(value).strip():
                continue
            resolved = Path(value).expanduser().resolve(strict=False)
            if resolved not in normalised:
                normalised.append(resolved)
        if not normalised:
            raise KiruError(
                "No MCP root configured. Restart with --root <dir> for each "
                "project/media/output directory the AI may access."
            )
        object.__setattr__(self, "roots", tuple(normalised))

    @classmethod
    def from_values(cls, values: Iterable[str | Path] | None) -> "PathGuard":
        raw = [Path(v).expanduser() for v in (values or []) if str(v).strip()]
        if not raw:
            env = os.environ.get("KIRU_MCP_ROOTS", "")
            raw = [Path(v).expanduser() for v in env.split(os.pathsep) if v.strip()]
        if not raw:
            raise KiruError(
                "No MCP root configured. Restart with --root <dir> for each "
                "project/media/output directory the AI may access."
            )
        roots: list[Path] = []
        for root in raw:
            try:
                resolved = root.resolve(strict=False)
            except OSError:
                continue
            if resolved not in roots:
                roots.append(resolved)
        if not roots:
            raise KiruError("No valid MCP root directory was configured.")
        return cls(tuple(roots))

    def _resolve_candidate(self, value: str | Path, field: str) -> Path:
        if not isinstance(value, (str, Path)) or not str(value).strip():
            raise KiruError(f"{field} must be a non-empty path string.")
        path = Path(value).expanduser()
        if not path.is_absolute():
            path = Path.cwd() / path
        # Resolve the longest existing ancestor, then append the remainder.
        # This catches symlink escapes even for output files not yet created.
        existing = path
        suffix: list[str] = []
        while not existing.exists() and existing.parent != existing:
            suffix.append(existing.name)
            existing = existing.parent
        resolved = existing.resolve(strict=False)
        for part in reversed(suffix):
            resolved /= part
        return resolved

    def check(self, value: str | Path, field: str = "path", *,
              must_exist: bool = False, kind: str | None = None) -> Path:
        resolved = self._resolve_candidate(value, field)
        if not any(resolved == root or root in resolved.parents for root in self.roots):
            roots = ", ".join(str(r) for r in self.roots)
            raise KiruError(
                f"{field} is outside the MCP allowlist: {resolved}. "
                f"Use a path under one of these roots, or restart the server with --root <dir>: {roots}"
            )
        if must_exist and not resolved.exists():
            raise KiruError(f"{field} does not exist: {resolved}. Check the path or list media first.")
        if kind == "file" and resolved.exists() and not resolved.is_file():
            raise KiruError(f"{field} must be a file: {resolved}.")
        if kind == "dir" and resolved.exists() and not resolved.is_dir():
            raise KiruError(f"{field} must be a directory: {resolved}.")
        return resolved

    def resolve(self, value: str | Path, field: str = "path", *,
                must_exist: bool = False, kind: str | None = None) -> Path:
        return self.check(value, field, must_exist=must_exist, kind=kind)

    def describe(self) -> dict[str, Any]:
        return {"roots": [str(r) for r in self.roots], "symlinkEscapeBlocked": True}


# --------------------------------------------------------------------------
# Timing.  These functions mirror src/types.ts closely enough for AI plans:
# speed keyframes live in source seconds; motion keyframes in output seconds;
# xfade transitions overlap neighbours; fade is a fade-in from black.
# --------------------------------------------------------------------------

_EASING_CONTROL = {
    "linear": (0.5, 0.5),
    "ease-in": (0.85, 0.15),
    "ease-out": (0.15, 0.85),
    "fast-start": (0.05, 0.95),
    "slow-end": (0.25, 0.9),
}


def eval_easing(easing: str, u: float, cx: float | None = None, cy: float | None = None) -> float:
    u = clamp(float(u), 0.0, 1.0)
    if u in (0.0, 1.0):
        return u
    if easing == "smooth":
        return u * u * (3.0 - 2.0 * u)
    if easing == "custom":
        px, py = (0.5 if cx is None else cx), (0.5 if cy is None else cy)
    else:
        px, py = _EASING_CONTROL.get(easing, (0.5, 0.5))
    # Invert the quadratic Bezier x(t) by bisection; deterministic and small.
    lo, hi = 0.0, 1.0
    for _ in range(48):
        t = (lo + hi) / 2.0
        x = 2.0 * (1.0 - t) * t * px + t * t
        if x < u:
            lo = t
        else:
            hi = t
    t = (lo + hi) / 2.0
    return 2.0 * (1.0 - t) * t * py + t * t


def _phase(keyframe: dict[str, Any]) -> tuple[float, float]:
    start = keyframe.get("easingPhaseStart", 0.0)
    end = keyframe.get("easingPhaseEnd", 1.0)
    if not _is_number(start) or not _is_number(end):
        return 0.0, 1.0
    start, end = float(start), float(end)
    if start < 0.0 or end > 1.0 or end <= start:
        return 0.0, 1.0
    return start, end


def _segment_progress(keyframe: dict[str, Any], u: float) -> float:
    start, end = _phase(keyframe)
    easing = str(keyframe.get("easing", "smooth"))
    cx = keyframe.get("cx") if _is_number(keyframe.get("cx")) else None
    cy = keyframe.get("cy") if _is_number(keyframe.get("cy")) else None
    e0 = eval_easing(easing, start, cx, cy)
    e1 = eval_easing(easing, end, cx, cy)
    if abs(e1 - e0) < 1e-12:
        return clamp(u, 0.0, 1.0)
    return (eval_easing(easing, start + (end - start) * clamp(u, 0, 1), cx, cy) - e0) / (e1 - e0)


def base_speed(clip: dict[str, Any]) -> float:
    value = clip.get("speed", 1.0)
    return clamp(float(value), 0.25, 4.0) if _is_number(value) else 1.0


def normalized_speed_keyframes(clip: dict[str, Any]) -> list[dict[str, Any]]:
    raw = clip.get("speedKeyframes") or []
    if not isinstance(raw, list):
        return []
    points = [
        dict(k) for k in raw
        if isinstance(k, dict) and _is_number(k.get("t")) and _is_number(k.get("speed"))
    ]
    points.sort(key=lambda k: float(k["t"]))
    out: list[dict[str, Any]] = []
    for point in points:
        if out and abs(float(point["t"]) - float(out[-1]["t"])) < 1e-6:
            out[-1] = point
        else:
            out.append(point)
    return out


def speed_at(clip: dict[str, Any], source_offset: float) -> float:
    points = normalized_speed_keyframes(clip)
    if not points:
        return base_speed(clip)
    x = 0.0 if not _is_number(source_offset) else float(source_offset)
    if x <= float(points[0]["t"]):
        return clamp(float(points[0]["speed"]), 0.25, 4.0)
    if x >= float(points[-1]["t"]):
        return clamp(float(points[-1]["speed"]), 0.25, 4.0)
    for a, b in zip(points, points[1:]):
        if float(a["t"]) <= x <= float(b["t"]):
            span = float(b["t"]) - float(a["t"])
            u = 0.0 if span <= 0 else (x - float(a["t"])) / span
            sa = clamp(float(a["speed"]), 0.25, 4.0)
            sb = clamp(float(b["speed"]), 0.25, 4.0)
            return sa + (sb - sa) * _segment_progress(a, u)
    return clamp(float(points[-1]["speed"]), 0.25, 4.0)


def output_time_for_source(clip: dict[str, Any], source_offset: float) -> float:
    if not _is_number(source_offset) or float(source_offset) <= 0:
        return 0.0
    target = float(source_offset)
    points = normalized_speed_keyframes(clip)
    if not points:
        return target / base_speed(clip)
    cuts = [0.0, target] + [float(k["t"]) for k in points if 0.0 < float(k["t"]) < target]
    cuts = sorted(set(cuts))
    total = 0.0
    for a, b in zip(cuts, cuts[1:]):
        if b <= a:
            continue
        # Simpson with enough subdivisions for smooth/Bezier ramps.  The
        # editor's exact integrator and this agree far below one frame.
        steps = 64
        h = (b - a) / steps
        acc = 1.0 / speed_at(clip, a) + 1.0 / speed_at(clip, b)
        for i in range(1, steps):
            acc += (4.0 if i % 2 else 2.0) / speed_at(clip, a + i * h)
        total += acc * h / 3.0
    return total


def source_time_for_output(clip: dict[str, Any], output_offset: float) -> float:
    raw = float(clip.get("trimOut", 0) or 0) - float(clip.get("trimIn", 0) or 0)
    source_len = max(0.0, raw) if math.isfinite(raw) else 0.0
    if not _is_number(output_offset) or float(output_offset) <= 0 or source_len <= 0:
        return 0.0
    if not normalized_speed_keyframes(clip):
        return min(source_len, float(output_offset) * base_speed(clip))
    lo, hi = 0.0, source_len
    for _ in range(64):
        mid = (lo + hi) / 2.0
        if output_time_for_source(clip, mid) < float(output_offset):
            lo = mid
        else:
            hi = mid
    return (lo + hi) / 2.0


def clip_duration(clip: dict[str, Any]) -> float:
    raw = float(clip.get("trimOut", 0) or 0) - float(clip.get("trimIn", 0) or 0)
    return output_time_for_source(clip, max(0.0, raw) if math.isfinite(raw) else 0.0)


def transition_overlap(clip: dict[str, Any], prev_duration: float, own_duration: float) -> float:
    transition = clip.get("transitionIn") or {}
    if not isinstance(transition, dict) or transition.get("type") not in TRANSITIONS[1:]:
        return 0.0
    duration = transition.get("durationSec", 0.5)
    duration = float(duration) if _is_number(duration) and float(duration) > 0 else 0.5
    return max(0.0, min(duration, prev_duration * 0.9, own_duration * 0.9))


def timeline_geometry(project: dict[str, Any]) -> dict[str, Any]:
    clips = project.get("clips") or []
    durations = [clip_duration(c) for c in clips]
    starts: list[float] = []
    overlaps: list[float] = []
    total = 0.0
    for i, clip in enumerate(clips):
        overlap = transition_overlap(clip, durations[i - 1], durations[i]) if i else 0.0
        overlaps.append(overlap)
        starts.append(total - overlap)
        total += durations[i] - overlap
    return {"starts": starts, "durations": durations, "overlaps": overlaps, "total": total}


def animated_position(clip: dict[str, Any], offset: float) -> dict[str, float]:
    keyframes = sorted(
        [k for k in (clip.get("keyframes") or []) if isinstance(k, dict) and _is_number(k.get("t"))],
        key=lambda k: float(k["t"]),
    )
    if not keyframes:
        return {
            "x": float(clip.get("posX", 0) or 0),
            "y": float(clip.get("posY", 0) or 0),
        }
    if offset <= float(keyframes[0]["t"]):
        return {"x": float(keyframes[0].get("x", 0)), "y": float(keyframes[0].get("y", 0))}
    if offset >= float(keyframes[-1]["t"]):
        return {"x": float(keyframes[-1].get("x", 0)), "y": float(keyframes[-1].get("y", 0))}
    for a, b in zip(keyframes, keyframes[1:]):
        if float(a["t"]) <= offset <= float(b["t"]):
            span = float(b["t"]) - float(a["t"])
            progress = _segment_progress(a, 0.0 if span <= 0 else (offset - float(a["t"])) / span)
            return {
                "x": float(a.get("x", 0)) + (float(b.get("x", 0)) - float(a.get("x", 0))) * progress,
                "y": float(a.get("y", 0)) + (float(b.get("y", 0)) - float(a.get("y", 0))) * progress,
            }
    return {"x": float(keyframes[-1].get("x", 0)), "y": float(keyframes[-1].get("y", 0))}


# --------------------------------------------------------------------------
# Project loading, validation, summaries
# --------------------------------------------------------------------------

def canonical_json(data: Any) -> str:
    return json.dumps(data, ensure_ascii=False, indent=2, sort_keys=True) + "\n"


def project_hash(project: dict[str, Any]) -> str:
    return hashlib.sha256(canonical_json(project).encode("utf-8")).hexdigest()


def load_project(path: Path) -> dict[str, Any]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        raise KiruError(f"Project file does not exist: {path}.")
    except json.JSONDecodeError as exc:
        raise KiruError(f"Project JSON is invalid at line {exc.lineno}, column {exc.colno}: {exc.msg}.")
    if not isinstance(data, dict):
        raise KiruError("Project JSON must be an object with title, bin, and clips.")
    project = copy.deepcopy(data)
    project.setdefault("title", "Untitled KIRU project")
    project.setdefault("fps", FPS)
    project.setdefault("width", 1280)
    project.setdefault("height", 720)
    project.setdefault("aspect", "16:9")
    project.setdefault("bin", [])
    project.setdefault("clips", [])
    project.setdefault("audioClips", [])
    return project


def atomic_write_text(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(text)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp_name, path)
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


def save_project(path: Path, project: dict[str, Any]) -> None:
    # Preserve the loaded key order for readable diffs; canonical_json is
    # only for hashing/cache keys.
    atomic_write_text(
        path,
        json.dumps(project, ensure_ascii=False, indent=2) + "\n",
    )


def _check_range(errors: list[str], obj: dict[str, Any], field: str, lo: float, hi: float,
                 owner: str, *, required: bool = False) -> None:
    if field not in obj or obj.get(field) is None:
        if required:
            errors.append(f"{owner}.{field} is required.")
        return
    value = obj.get(field)
    if not _is_number(value) or not (lo <= float(value) <= hi):
        errors.append(f"{owner}.{field} must be a number from {lo:g} to {hi:g}; got {value!r}.")


def validate_project(project: dict[str, Any], guard: PathGuard | None = None,
                     *, check_media_paths: bool = False) -> dict[str, Any]:
    """Validate the subset an AI plan can affect, with fixable messages.

    This is not a replacement for Rust validate_project during export; it is
    an earlier, model-friendly gate that catches broken IDs/timing/fields.
    """
    errors: list[str] = []
    warnings: list[str] = []
    if not isinstance(project, dict):
        return {"ok": False, "errors": ["Project must be a JSON object."], "warnings": []}
    if project.get("aspect", "16:9") not in ("16:9", "9:16"):
        errors.append("project.aspect must be '16:9' or '9:16' (9:16 is preview-only).")
    if not isinstance(project.get("title", ""), str):
        errors.append("project.title must be a string.")
    for field, lo, hi in (("fps", 1, 240), ("width", 16, 7680), ("height", 16, 4320)):
        _check_range(errors, project, field, lo, hi, "project")
    for field in ("bin", "clips", "audioClips"):
        if not isinstance(project.get(field, []), list):
            errors.append(f"project.{field} must be an array.")

    bin_items = project.get("bin") or []
    clips = project.get("clips") or []
    audio = project.get("audioClips") or []
    seen: dict[str, str] = {}
    for kind, items in (("bin", bin_items), ("clip", clips), ("audio", audio)):
        for index, item in enumerate(items):
            if not isinstance(item, dict):
                errors.append(f"{kind}[{index}] must be an object.")
                continue
            item_id = item.get("id")
            if not isinstance(item_id, str) or not item_id.strip():
                errors.append(f"{kind}[{index}].id must be a non-empty stable string.")
            elif item_id in seen:
                errors.append(f"Duplicate id {item_id!r} on {seen[item_id]} and {kind}[{index}]; ids must be unique.")
            else:
                seen[item_id] = f"{kind}[{index}]"

    bin_ids = {b.get("id") for b in bin_items if isinstance(b, dict)}
    for i, item in enumerate(bin_items):
        if not isinstance(item, dict):
            continue
        owner = f"bin[{i}] {item.get('id', '')}".strip()
        if not isinstance(item.get("path"), str) or not item.get("path"):
            errors.append(f"{owner}.path must be a non-empty media path.")
        elif check_media_paths and guard is not None:
            try:
                guard.check(item["path"], f"{owner}.path", must_exist=True, kind="file")
            except KiruError as exc:
                errors.append(str(exc))
        _check_range(errors, item, "duration", 0, 86400, owner)
        _check_range(errors, item, "fps", 0, 240, owner)
        _check_range(errors, item, "width", 0, 7680, owner)
        _check_range(errors, item, "height", 0, 4320, owner)
        if not isinstance(item.get("label", ""), str):
            errors.append(f"{owner}.label must be a string.")

    for i, clip in enumerate(clips):
        if not isinstance(clip, dict):
            continue
        owner = f"clip {clip.get('id', i)}"
        if clip.get("binId") not in bin_ids:
            warnings.append(f"{owner} references missing binId {clip.get('binId')!r}; add it to bin or fix binId.")
        if not isinstance(clip.get("src"), str) or not clip.get("src"):
            errors.append(f"{owner}.src must be a non-empty media path.")
        elif check_media_paths and guard is not None:
            try:
                guard.check(clip["src"], f"{owner}.src", must_exist=True, kind="file")
            except KiruError as exc:
                errors.append(str(exc))
        trim_in = clip.get("trimIn")
        trim_out = clip.get("trimOut")
        if not _is_number(trim_in) or not _is_number(trim_out) or float(trim_in) < 0 or float(trim_out) <= float(trim_in):
            errors.append(f"{owner} needs 0 <= trimIn < trimOut in source seconds; got {trim_in!r}..{trim_out!r}.")
        bin_item = next((b for b in bin_items if isinstance(b, dict) and b.get("id") == clip.get("binId")), None)
        if bin_item is not None and _is_number(bin_item.get("duration")) and _is_number(trim_out) \
                and float(trim_out) > float(bin_item["duration"]) + 0.05:
            errors.append(
                f"{owner}.trimOut {trim_out}s exceeds source duration {bin_item['duration']}s; "
                "trim inside the source media."
            )
        for field in ("label", "captionText", "color"):
            if not isinstance(clip.get(field, ""), str):
                errors.append(f"{owner}.{field} must be a string.")
        caption_start, caption_end = clip.get("captionStart", 0), clip.get("captionEnd", 0)
        if not _is_number(caption_start) or not _is_number(caption_end) or float(caption_start) < 0 \
                or float(caption_end) < float(caption_start):
            errors.append(f"{owner} caption window needs 0 <= captionStart <= captionEnd.")
        elif str(clip.get("captionText") or "").strip() and float(caption_end) <= float(caption_start):
            errors.append(f"{owner} caption text needs captionEnd > captionStart.")
        source_len = float(trim_out) - float(trim_in) if _is_number(trim_in) and _is_number(trim_out) else 0
        for field, limit in (("speedKeyframes", source_len), ("keyframes", clip_duration(clip) if source_len > 0 else 0)):
            points = clip.get(field) or []
            if not isinstance(points, list):
                errors.append(f"{owner}.{field} must be an array.")
                continue
            for j, point in enumerate(points):
                if not isinstance(point, dict) or not _is_number(point.get("t")):
                    errors.append(f"{owner}.{field}[{j}] needs a numeric t.")
                elif float(point["t"]) < 0 or (limit > 0 and float(point["t"]) > limit + 0.05):
                    errors.append(f"{owner}.{field}[{j}].t must be within 0..{limit:.3f}s.")
        if clip.get("preset", "SHONEN") not in PRESETS:
            errors.append(f"{owner}.preset must be one of {', '.join(PRESETS)}.")
        if clip.get("filter") not in (None, "") and clip.get("filter") not in FILTERS:
            errors.append(f"{owner}.filter must be one of {', '.join(FILTERS)} or empty.")
        if clip.get("overlay", "") not in OVERLAYS:
            errors.append(f"{owner}.overlay must be one of {', '.join(repr(x) for x in OVERLAYS)}.")
        if clip.get("sfx", "") not in SFX:
            errors.append(f"{owner}.sfx must be one of {', '.join(repr(x) for x in SFX)}.")
        if clip.get("captionPosition", "bottom") not in ("top", "bottom"):
            errors.append(f"{owner}.captionPosition must be 'top' or 'bottom'.")
        if clip.get("captionAnim", "none") not in CAPTION_ANIMS:
            errors.append(f"{owner}.captionAnim must be one of {', '.join(CAPTION_ANIMS)}.")
        transition = clip.get("transitionIn")
        if transition is not None:
            if not isinstance(transition, dict) or transition.get("type") not in TRANSITIONS:
                errors.append(f"{owner}.transitionIn.type must be one of {', '.join(TRANSITIONS)}.")
            elif not _is_number(transition.get("durationSec")) or not (0.2 <= float(transition["durationSec"]) <= 1.5):
                errors.append(f"{owner}.transitionIn.durationSec must be from 0.2 to 1.5.")
            if i == 0 and transition:
                warnings.append(f"{owner} is first; transitionIn has no previous clip and will be ignored/removed by some helpers.")
        for field, lo, hi in (
            ("posX", -50, 50), ("posY", -50, 50), ("scaleX", 50, 200), ("scaleY", 50, 200),
            ("rotation", -180, 180), ("anchorX", 0, 100), ("anchorY", 0, 100),
            ("cropL", 0, 50), ("cropR", 0, 50), ("cropT", 0, 50), ("cropB", 0, 50),
            ("colExposure", -100, 100), ("colContrast", -100, 100),
            ("colSaturation", -100, 100), ("colTemp", -100, 100), ("colTint", -100, 100),
            ("speed", 0.25, 4), ("volume", 0, 1),
            ("audioFadeInSec", 0, 30), ("audioFadeOutSec", 0, 30),
        ):
            _check_range(errors, clip, field, lo, hi, owner)
        seen_cues: set[tuple[str, float, float]] = set()
        for j, cue in enumerate(clip.get("autoCaptions") or []):
            if not isinstance(cue, dict) or not _is_number(cue.get("start")) or not _is_number(cue.get("end")) \
                    or float(cue.get("start", -1)) < 0 or float(cue.get("end", 0)) <= float(cue.get("start", 0)):
                errors.append(f"{owner}.autoCaptions[{j}] needs 0 <= start < end in clip-output seconds.")
            elif not isinstance(cue.get("text", ""), str):
                errors.append(f"{owner}.autoCaptions[{j}].text must be a string.")
            elif len(str(cue.get("text", ""))) > MAX_CUE_CHARS:
                errors.append(
                    f"{owner}.autoCaptions[{j}].text is {len(str(cue.get('text', '')))} chars; "
                    f"split it into cues of at most {MAX_CUE_CHARS} chars."
                )
            if isinstance(cue, dict) and _is_number(cue.get("start")) and _is_number(cue.get("end")):
                cue_key = (str(cue.get("text", "")).strip().lower(),
                           round(float(cue["start"]), 3), round(float(cue["end"]), 3))
                if cue_key in seen_cues:
                    warnings.append(f"{owner}.autoCaptions[{j}] duplicates an earlier cue.")
                seen_cues.add(cue_key)
                if 0 < float(cue["end"]) - float(cue["start"]) < 0.35:
                    warnings.append(
                        f"{owner}.autoCaptions[{j}] is only {float(cue['end']) - float(cue['start']):.3f}s; "
                        "it may flash unreadably."
                    )
        mask = clip.get("mask")
        if mask is not None:
            if not isinstance(mask, dict) or mask.get("shape") not in ("rect", "circle"):
                errors.append(f"{owner}.mask.shape must be 'rect' or 'circle'.")
            else:
                for field in ("x", "y", "w", "h"):
                    _check_range(errors, mask, field, 0, 100, f"{owner}.mask", required=True)
                _check_range(errors, mask, "feather", 0, 50, f"{owner}.mask")
        chroma = clip.get("chromaKey")
        if chroma is not None and not isinstance(chroma, dict):
            errors.append(f"{owner}.chromaKey must be an object or null.")
        elif chroma is not None and isinstance(chroma, dict):
            if not re.fullmatch(r"#[0-9a-fA-F]{6}", str(chroma.get("color", "#00FF00"))):
                errors.append(f"{owner}.chromaKey.color must be #RRGGBB.")
            _check_range(errors, chroma, "similarity", 0, 1, f"{owner}.chromaKey")
            _check_range(errors, chroma, "blend", 0, 1, f"{owner}.chromaKey")
            _check_range(errors, chroma, "edgeSoftness", 0, 3, f"{owner}.chromaKey")
        bg = clip.get("bgRemoval")
        if bg is not None and not isinstance(bg, dict):
            errors.append(f"{owner}.bgRemoval must be an object or null.")
        elif bg is not None and isinstance(bg, dict):
            if bg.get("mode", "none") not in ("none", "mediapipe", "rembg"):
                errors.append(f"{owner}.bgRemoval.mode must be none, mediapipe, or rembg.")
            if bg.get("screen", "none") not in ("none", "green", "blue"):
                errors.append(f"{owner}.bgRemoval.screen must be none, green, or blue.")
            background = str(bg.get("background", "transparent"))
            if background != "transparent" and not re.fullmatch(r"#[0-9a-fA-F]{6}", background):
                errors.append(f"{owner}.bgRemoval.background must be 'transparent' or #RRGGBB.")
            for path_field in ("maskPath", "cutoutPath"):
                value = bg.get(path_field, "")
                if value:
                    if not isinstance(value, str):
                        errors.append(f"{owner}.bgRemoval.{path_field} must be a string path.")
                    elif check_media_paths and guard is not None:
                        try:
                            guard.check(value, f"{owner}.bgRemoval.{path_field}", must_exist=True, kind="file")
                        except KiruError as exc:
                            errors.append(str(exc))

    for i, item in enumerate(audio):
        if not isinstance(item, dict):
            continue
        owner = f"audio {item.get('id', i)}"
        if not isinstance(item.get("label", ""), str):
            errors.append(f"{owner}.label must be a string.")
        if not isinstance(item.get("src"), str) or not item.get("src"):
            errors.append(f"{owner}.src must be a non-empty media path.")
        elif check_media_paths and guard is not None:
            try:
                guard.check(item["src"], f"{owner}.src", must_exist=True, kind="file")
            except KiruError as exc:
                errors.append(str(exc))
        for field in ("start", "duration", "trimIn", "trimOut"):
            if not _is_number(item.get(field)):
                errors.append(f"{owner}.{field} must be a finite number.")
        if _is_number(item.get("trimIn")) and _is_number(item.get("trimOut")) \
                and (float(item["trimIn"]) < 0 or float(item["trimOut"]) <= float(item["trimIn"])):
            errors.append(f"{owner} needs 0 <= trimIn < trimOut.")
        audio_bin = next((b for b in bin_items if isinstance(b, dict) and b.get("id") == item.get("binId")), None)
        if audio_bin is not None and _is_number(audio_bin.get("duration")) and _is_number(item.get("trimOut")) \
                and float(item["trimOut"]) > float(audio_bin["duration"]) + 0.05:
            errors.append(f"{owner}.trimOut exceeds source duration {audio_bin['duration']}s.")
        _check_range(errors, item, "volume", 0, 1, owner)
        _check_range(errors, item, "audioFadeInSec", 0, 30, owner)
        _check_range(errors, item, "audioFadeOutSec", 0, 30, owner)

    return {"ok": not errors, "errors": errors, "warnings": warnings}


def ensure_valid(project: dict[str, Any], guard: PathGuard | None = None,
                 *, check_media_paths: bool = False) -> dict[str, Any]:
    result = validate_project(project, guard, check_media_paths=check_media_paths)
    if not result["ok"]:
        raise KiruError("Project validation failed: " + " ".join(result["errors"][:8]))
    return result


def _caption_summary(clip: dict[str, Any], detail: str = "standard") -> dict[str, Any]:
    all_cues = list(clip.get("autoCaptions") or [])
    visible = [] if detail == "summary" else all_cues if detail == "full" else all_cues[:20]
    cues = []
    for i, cue in enumerate(visible):
        cue_hash = hashlib.sha256(
            f"{clip.get('id')}|{cue.get('start')}|{cue.get('end')}|{cue.get('text', '')}".encode()
        ).hexdigest()[:8]
        cues.append({
            "id": f"cue:{clip.get('id')}:{cue_hash}",
            "start": time_ref(float(cue.get("start", 0))),
            "end": time_ref(float(cue.get("end", 0))),
            "text": cue.get("text", ""),
        })
    return {
        "text": clip.get("captionText", ""),
        "startSec": clip.get("captionStart", 0),
        "endSec": clip.get("captionEnd", 0),
        "position": clip.get("captionPosition", "bottom"),
        "animation": clip.get("captionAnim", "none"),
        "autoCueCount": len(all_cues),
        "autoCues": cues,
        "autoCuesTruncated": len(visible) < len(all_cues),
        "autoCaptionsStale": bool(clip.get("autoCaptionsStale", False)),
    }


def timeline_summary(project: dict[str, Any], *, detail: str = "standard",
                     offset: int = 0, limit: int | None = None,
                     include_text: bool = True) -> dict[str, Any]:
    if detail not in {"summary", "standard", "full"}:
        raise KiruError("detail must be summary, standard, or full.")
    geom = timeline_geometry(project)
    clips = project.get("clips") or []
    offset = max(0, int(offset))
    limit = len(clips) if limit is None else max(0, int(limit))
    page = clips[offset:offset + limit]
    summaries: list[dict[str, Any]] = []
    for local_i, clip in enumerate(page):
        i = offset + local_i
        start = geom["starts"][i]
        duration = geom["durations"][i]
        item: dict[str, Any] = {
            "index": i,
            "id": clip.get("id"),
            "binId": clip.get("binId"),
            "label": clip.get("label"),
            "timelineStart": time_ref(start, int(project.get("fps", FPS))),
            "timelineEnd": time_ref(start + duration, int(project.get("fps", FPS))),
            "durationSec": round3(duration),
            "sourceTrimSec": [clip.get("trimIn"), clip.get("trimOut")],
            "transitionIn": clip.get("transitionIn"),
            "transitionOverlapSec": round3(geom["overlaps"][i]),
            "caption": _caption_summary(clip, detail),
        }
        if detail != "summary":
            item.update({
                "preset": clip.get("preset"),
                "filter": clip.get("filter") or clip.get("preset"),
                "overlay": clip.get("overlay", ""),
                "sfx": clip.get("sfx", ""),
                "speed": clip.get("speed", 1),
                "speedKeyframeCount": len(clip.get("speedKeyframes") or []),
                "volume": clip.get("volume", 1),
                "audioFadesSec": [clip.get("audioFadeInSec", 0), clip.get("audioFadeOutSec", 0)],
                "transform": {
                    k: clip.get(k, default) for k, default in (
                        ("posX", 0), ("posY", 0), ("scaleX", 100), ("scaleY", 100),
                        ("rotation", 0), ("anchorX", 50), ("anchorY", 50),
                    )
                },
                "cropPercent": {k: clip.get(k, 0) for k in ("cropL", "cropR", "cropT", "cropB")},
                "color": {k: clip.get(k, 0) for k in (
                    "colExposure", "colContrast", "colSaturation", "colTemp", "colTint")},
                "motionKeyframeCount": len(clip.get("keyframes") or []),
                "hasMask": bool(clip.get("mask")),
                "hasChromaKey": bool(clip.get("chromaKey")),
                "hasBgRemoval": bool(clip.get("bgRemoval")),
            })
        if detail == "full":
            item.update({
                "src": clip.get("src"),
                "speedKeyframes": clip.get("speedKeyframes") or [],
                "motionKeyframes": clip.get("keyframes") or [],
                "mask": clip.get("mask"),
                "chromaKey": clip.get("chromaKey"),
                "bgRemoval": clip.get("bgRemoval"),
            })
        summaries.append(item)

    audio = []
    for item in project.get("audioClips") or []:
        audio.append({
            "id": item.get("id"), "binId": item.get("binId"), "label": item.get("label"),
            "start": time_ref(float(item.get("start", 0)), int(project.get("fps", FPS))),
            "durationSec": item.get("duration"),
            "sourceTrimSec": [item.get("trimIn"), item.get("trimOut")],
            "volume": item.get("volume", 1),
            "fadesSec": [item.get("audioFadeInSec", 0), item.get("audioFadeOutSec", 0)],
            **({"src": item.get("src")} if detail == "full" else {}),
        })

    gaps: list[dict[str, Any]] = []
    overlaps: list[dict[str, Any]] = []
    for i in range(1, len(clips)):
        prev_end = geom["starts"][i - 1] + geom["durations"][i - 1]
        delta = geom["starts"][i] - prev_end
        if delta > 0.001:
            gaps.append({"afterClipId": clips[i - 1].get("id"), "beforeClipId": clips[i].get("id"),
                         "seconds": round3(delta)})
        elif delta < -0.001:
            overlaps.append({"clipIds": [clips[i - 1].get("id"), clips[i].get("id")],
                             "seconds": round3(-delta),
                             "reason": "xfade transition overlap" if geom["overlaps"][i] else "unexpected overlap"})
    audio_overlaps = []
    audio_items = project.get("audioClips") or []
    for i, a in enumerate(audio_items):
        for b in audio_items[i + 1:]:
            start = max(float(a.get("start", 0)), float(b.get("start", 0)))
            end = min(float(a.get("start", 0)) + float(a.get("duration", 0)),
                      float(b.get("start", 0)) + float(b.get("duration", 0)))
            if end > start:
                audio_overlaps.append({"audioIds": [a.get("id"), b.get("id")], "seconds": round3(end - start)})

    text_lines = [
        f"Project: {project.get('title', 'Untitled')} | {len(clips)} video clips | "
        f"{geom['total']:.3f}s ({timecode(geom['total'], int(project.get('fps', FPS)))}) | "
        f"aspect {project.get('aspect', '16:9')} (export canvas 1280x720 unless preset scales it)"
    ]
    for item in summaries:
        cap = item["caption"]["text"] or " | ".join(c["text"] for c in item["caption"]["autoCues"][:3])
        text_lines.append(
            f"{item['index'] + 1}. [{item['id']}] {item['label']} "
            f"{item['timelineStart']['timecode']}–{item['timelineEnd']['timecode']} "
            f"({item['durationSec']:.3f}s), source {item['sourceTrimSec'][0]}–{item['sourceTrimSec'][1]}s"
            + (f", caption: {cap}" if cap else "")
        )
    if audio:
        text_lines.append("Audio: " + "; ".join(
            f"[{a['id']}] {a['label']} at {a['start']['timecode']} for {a['durationSec']}s" for a in audio))
    if gaps:
        text_lines.append(f"Gaps: {gaps}")
    if overlaps:
        text_lines.append(f"Video overlaps: {overlaps}")

    result = {
        "detail": detail,
        "title": project.get("title"),
        "fps": project.get("fps", FPS),
        "canvas": {"width": project.get("width", 1280), "height": project.get("height", 720),
                   "aspect": project.get("aspect", "16:9"), "aspectNote": "9:16 is preview-only; export is 16:9."},
        "duration": time_ref(geom["total"], int(project.get("fps", FPS))),
        "clipCount": len(clips),
        "audioClipCount": len(audio),
        "hiddenTracks": project.get("hiddenTracks") or {},
        "clips": summaries,
        "audioClips": audio,
        "gaps": gaps,
        "overlaps": overlaps,
        "audioOverlaps": audio_overlaps,
        "page": {"offset": offset, "limit": limit, "returned": len(summaries), "total": len(clips),
                 "nextOffset": offset + len(summaries) if offset + len(summaries) < len(clips) else None},
        "projectHash": project_hash(project),
    }
    if include_text:
        result["text"] = "\n".join(text_lines)
    return result


# --------------------------------------------------------------------------
# Deterministic edit plans
# --------------------------------------------------------------------------

def _find_clip(project: dict[str, Any], clip_id: Any) -> tuple[int, dict[str, Any]]:
    if not isinstance(clip_id, str) or not clip_id:
        raise KiruError("clipId must be a non-empty string from kiru_get_timeline.")
    for i, clip in enumerate(project.get("clips") or []):
        if clip.get("id") == clip_id:
            return i, clip
    ids = ", ".join(str(c.get("id")) for c in project.get("clips") or [])
    raise KiruError(f"Unknown clipId {clip_id!r}. Current clip ids: {ids or '(none)'}. Refresh kiru_get_timeline.")


def _find_audio(project: dict[str, Any], audio_id: Any) -> tuple[int, dict[str, Any]]:
    if not isinstance(audio_id, str) or not audio_id:
        raise KiruError("audioId must be a non-empty string from kiru_get_timeline.")
    for i, item in enumerate(project.get("audioClips") or []):
        if item.get("id") == audio_id:
            return i, item
    ids = ", ".join(str(a.get("id")) for a in project.get("audioClips") or [])
    raise KiruError(f"Unknown audioId {audio_id!r}. Current audio ids: {ids or '(none)'}. Refresh kiru_get_timeline.")


def _find_bin(project: dict[str, Any], bin_id: Any) -> dict[str, Any]:
    if not isinstance(bin_id, str) or not bin_id:
        raise KiruError("binId must be a non-empty string from kiru_list_media.")
    for item in project.get("bin") or []:
        if item.get("id") == bin_id:
            return item
    ids = ", ".join(str(b.get("id")) for b in project.get("bin") or [])
    raise KiruError(f"Unknown binId {bin_id!r}. Current bin ids: {ids or '(none)'}. Refresh kiru_list_media.")


def _unique_id(project: dict[str, Any], prefix: str, requested: Any = None) -> str:
    existing = {
        str(item.get("id"))
        for key in ("bin", "clips", "audioClips")
        for item in (project.get(key) or []) if isinstance(item, dict)
    }
    if requested is not None:
        if not isinstance(requested, str) or not re.fullmatch(r"[A-Za-z0-9_.:-]{1,80}", requested):
            raise KiruError("Requested id must be 1-80 chars using letters, numbers, _, ., :, or -.")
        if requested in existing:
            raise KiruError(f"Id {requested!r} already exists; choose a new id or omit it for auto-generation.")
        return requested
    # Deterministic ids make a dry-run diff match the later apply result.
    safe_prefix = re.sub(r"[^A-Za-z0-9_.:-]+", "-", prefix).strip("-") or "item"
    counter = 1
    while True:
        candidate = f"{safe_prefix}-{counter}"
        if candidate not in existing:
            return candidate
        counter += 1


def _next_color(project: dict[str, Any]) -> str:
    used = {
        str(item.get("color", "")).upper()
        for key in ("clips", "audioClips")
        for item in (project.get(key) or []) if isinstance(item, dict)
    }
    for color in PALETTE:
        if color not in used:
            return color
    return PALETTE[len(project.get("clips") or []) % len(PALETTE)]


def _default_clip(project: dict[str, Any], bin_item: dict[str, Any], requested_id: Any = None) -> dict[str, Any]:
    duration = float(bin_item.get("duration") or 0)
    if duration <= 0:
        raise KiruError(f"Bin item {bin_item.get('id')} has no positive duration; probe/add the media again.")
    return {
        "id": _unique_id(project, f"clip-{bin_item.get('id')}", requested_id),
        "binId": bin_item.get("id"),
        "src": bin_item.get("path"),
        "label": bin_item.get("label") or Path(str(bin_item.get("path", "clip"))).stem,
        "preset": "SHONEN",
        "trimIn": 0.0,
        "trimOut": duration,
        "overlay": "",
        "captionText": "",
        "captionStart": 0.0,
        "captionEnd": 0.0,
        "captionPosition": "bottom",
        "sfx": "",
        "color": _next_color(project),
    }


def _clip_patch_from_op(op: dict[str, Any], allowed: dict[str, tuple[float, float]]) -> dict[str, Any]:
    patch: dict[str, Any] = {}
    for field, (lo, hi) in allowed.items():
        if field in op:
            patch[field] = require_number(op[field], field, minimum=lo, maximum=hi)
    return patch


def _validate_keyframes(value: Any, *, speed: bool = False) -> list[dict[str, Any]]:
    if not isinstance(value, list):
        raise KiruError("keyframes must be an array.")
    out: list[dict[str, Any]] = []
    for i, item in enumerate(value):
        if not isinstance(item, dict):
            raise KiruError(f"keyframes[{i}] must be an object.")
        easing = item.get("easing", "smooth")
        allowed = SPEED_EASINGS if speed else EASINGS
        if easing not in allowed:
            raise KiruError(f"keyframes[{i}].easing must be one of {', '.join(allowed)}.")
        clean = dict(item)
        clean["t"] = require_number(item.get("t"), f"keyframes[{i}].t", minimum=0)
        if speed:
            clean["speed"] = require_number(item.get("speed"), f"keyframes[{i}].speed", minimum=0.25, maximum=4)
        else:
            clean["x"] = require_number(item.get("x"), f"keyframes[{i}].x", minimum=-100, maximum=100)
            clean["y"] = require_number(item.get("y"), f"keyframes[{i}].y", minimum=-100, maximum=100)
        out.append(clean)
    return sorted(out, key=lambda k: float(k["t"]))


def apply_shot_look(clip: dict[str, Any], look: str) -> dict[str, Any]:
    if look not in SHOT_LOOKS:
        raise KiruError(f"look must be one of {', '.join(SHOT_LOOKS)}.")
    duration = max(0.1, clip_duration(clip))
    if look == "pan":
        return {"scaleX": 120, "scaleY": 120, "keyframes": [
            {"t": 0, "x": -8, "y": 0, "easing": "smooth"},
            {"t": duration, "x": 8, "y": 0, "easing": "smooth"},
        ]}
    if look == "push":
        return {"scaleX": 135, "scaleY": 135, "keyframes": [
            {"t": 0, "x": 0, "y": 4, "easing": "smooth"},
            {"t": duration, "x": 0, "y": -4, "easing": "smooth"},
        ]}
    if look == "beat":
        start = min(float(clip.get("captionStart") or 0), max(0.0, duration - 0.5))
        end = max(min(float(clip.get("captionEnd") or duration), duration), min(duration, start + 0.5))
        return {"transitionIn": {"type": "zoom", "durationSec": 0.3},
                "captionAnim": "pop", "captionStart": start, "captionEnd": end}
    if look == "moody":
        return {"filter": "DARK", "preset": "DARK", "colExposure": -10,
                "colContrast": 15, "colSaturation": -10, "colTemp": -10}
    if look == "golden":
        return {"filter": "WARM", "colExposure": 5, "colContrast": 5,
                "colSaturation": 10, "colTemp": 20}
    start = min(float(clip.get("captionStart") or 0), max(0.0, duration - 0.5))
    end = max(min(float(clip.get("captionEnd") or duration), duration), min(duration, start + 0.5))
    return {"captionAnim": "pop", "captionStart": start, "captionEnd": end}


def build_template_clips(project: dict[str, Any], template_id: str) -> list[dict[str, Any]]:
    if template_id not in TEMPLATES:
        raise KiruError(f"templateId must be one of {', '.join(TEMPLATES)}.")
    bin_items = [b for b in (project.get("bin") or []) if float(b.get("width") or 0) > 0]
    if not bin_items:
        raise KiruError("Template needs at least one video item in the media bin. Add media first.")
    # Build against a scratch project so generated ids/colors do not collide
    # with the timeline being replaced.
    scratch = copy.deepcopy(project)
    scratch["clips"] = []
    scratch["audioClips"] = []
    clips: list[dict[str, Any]] = []

    def add(bin_item: dict[str, Any], patch: dict[str, Any]) -> None:
        clip = _default_clip(scratch, bin_item)
        clip.update(patch)
        clips.append(clip)
        scratch["clips"].append(clip)

    if template_id == "anime-beat-cut":
        patches = [
            {"preset": "SHONEN", "filter": "SHONEN", "overlay": "fire",
             "captionText": "NEON SAKURA", "captionStart": 0, "captionAnim": "pop"},
            {"preset": "CYBER", "filter": "CYBER", "overlay": "particles",
             "captionText": "Sunset, wet streets, neon coming on.", "captionStart": 0,
             "captionAnim": "slide", "transitionIn": {"type": "fade", "durationSec": 0.5}},
            {"preset": "SLICE OF LIFE", "filter": "VIVID", "overlay": "lightleak",
             "captionText": "Cherry blossoms, slow morning.", "captionStart": 0,
             "captionAnim": "typewriter", "transitionIn": {"type": "dissolve", "durationSec": 0.6}},
        ]
        for item, patch in zip(bin_items[:3], patches):
            patch = dict(patch)
            patch["captionEnd"] = min(3.0, float(item.get("duration") or 3))
            add(item, patch)
    elif template_id == "talking-head":
        item = bin_items[0]
        add(item, {"preset": "SLICE OF LIFE", "filter": "WARM",
                   "captionText": "This is the point — listen close.",
                   "captionStart": 0.3, "captionEnd": min(4.0, float(item.get("duration") or 4)),
                   "captionAnim": "fade", "speed": 1.25})
    else:
        captions = ["Morning in the city", "Golden hour", "Riding home"]
        grades = ["WARM", "VIVID", "COOL"]
        for i, item in enumerate(bin_items[:3]):
            patch: dict[str, Any] = {
                "filter": grades[i], "captionText": captions[i], "captionStart": 0.2,
                "captionEnd": min(2.5, float(item.get("duration") or 2.5)),
                "captionAnim": "slide", "speed": 0.5 if i == 1 else 1,
            }
            if i:
                patch["transitionIn"] = {"type": "wipe", "durationSec": 0.5}
            add(item, patch)
    return clips


def _partition_text_by_time(text: str, cue_start: float, cue_end: float, start: float, end: float) -> str:
    words = text.strip().split()
    if not words or cue_end <= cue_start:
        return ""
    if start <= cue_start and end >= cue_end:
        return text
    weights = [max(1, len(word)) for word in words]
    total = sum(weights)
    cursor = cue_start
    kept: list[str] = []
    for i, word in enumerate(words):
        word_end = cue_end if i == len(words) - 1 else cursor + (cue_end - cue_start) * weights[i] / total
        midpoint = (cursor + word_end) / 2
        if start <= midpoint < end:
            kept.append(word)
        cursor = word_end
    return " ".join(kept)


def _partition_caption(clip: dict[str, Any], start: float, end: float) -> dict[str, Any]:
    """Caption fields for the output-time slice [start,end] of a clip."""
    text = str(clip.get("captionText") or "")
    cap_start = float(clip.get("captionStart") or 0)
    cap_end = float(clip.get("captionEnd") or 0)
    if text.strip() and cap_end > start and cap_start < end:
        partitioned = _partition_text_by_time(text, cap_start, cap_end, start, end)
        if not partitioned:
            return {"captionText": "", "captionStart": 0.0, "captionEnd": 0.0}
        return {
            "captionText": partitioned,
            "captionStart": max(0.0, cap_start - start),
            "captionEnd": min(cap_end, end) - start,
            "captionAnim": "none" if cap_start < start else clip.get("captionAnim", "none"),
        }
    return {"captionText": "", "captionStart": 0.0, "captionEnd": 0.0}


def _partition_cues(clip: dict[str, Any], start: float, end: float) -> list[dict[str, Any]]:
    cues = []
    for cue in clip.get("autoCaptions") or []:
        cue_start, cue_end = float(cue.get("start", 0)), float(cue.get("end", 0))
        lo, hi = max(start, cue_start), min(end, cue_end)
        if hi > lo:
            text = _partition_text_by_time(str(cue.get("text", "")), cue_start, cue_end, start, end)
            if text:
                cues.append({"start": round3(lo - start), "end": round3(hi - start), "text": text})
    return cues


def _slice_speed_keyframes(clip: dict[str, Any], source_start: float, source_end: float) -> list[dict[str, Any]]:
    points = normalized_speed_keyframes(clip)
    if not points:
        return []
    out: list[dict[str, Any]] = []

    def append(point: dict[str, Any]) -> None:
        if out and abs(float(point["t"]) - float(out[-1]["t"])) < 1e-9:
            out[-1] = point
        else:
            out.append(point)

    # Constant region before the first keyframe.
    if source_start < float(points[0]["t"]):
        append({"t": 0.0, "speed": speed_at(clip, source_start), "easing": "linear"})
    for a, b in zip(points, points[1:]):
        seg_start, seg_end = float(a["t"]), float(b["t"])
        lo, hi = max(source_start, seg_start), min(source_end, seg_end)
        if hi <= lo:
            continue
        phase_start, phase_end = _phase(a)
        span = seg_end - seg_start
        mapped_start = phase_start + (lo - seg_start) / span * (phase_end - phase_start)
        mapped_end = phase_start + (hi - seg_start) / span * (phase_end - phase_start)
        point = {
            "t": lo - source_start,
            "speed": speed_at(clip, lo),
            "easing": a.get("easing", "smooth"),
            "easingPhaseStart": mapped_start,
            "easingPhaseEnd": mapped_end,
        }
        for field in ("cx", "cy"):
            if field in a:
                point[field] = a[field]
        append(point)
    append({
        "t": source_end - source_start,
        "speed": speed_at(clip, source_end),
        "easing": "linear",
    })
    return out


def _slice_motion_keyframes(clip: dict[str, Any], start: float, end: float) -> list[dict[str, Any]]:
    points = sorted(
        [dict(k) for k in (clip.get("keyframes") or [])
         if isinstance(k, dict) and _is_number(k.get("t"))],
        key=lambda k: float(k["t"]),
    )
    if not points:
        return []
    out: list[dict[str, Any]] = []

    def append(point: dict[str, Any]) -> None:
        if out and abs(float(point["t"]) - float(out[-1]["t"])) < 1e-9:
            out[-1] = point
        else:
            out.append(point)

    if start < float(points[0]["t"]):
        pos = animated_position(clip, start)
        append({"t": 0.0, "x": pos["x"], "y": pos["y"], "easing": "linear"})
    for a, b in zip(points, points[1:]):
        seg_start, seg_end = float(a["t"]), float(b["t"])
        lo, hi = max(start, seg_start), min(end, seg_end)
        if hi <= lo:
            continue
        phase_start, phase_end = _phase(a)
        span = seg_end - seg_start
        pos = animated_position(clip, lo)
        point = {
            "t": lo - start,
            "x": pos["x"],
            "y": pos["y"],
            "easing": a.get("easing", "smooth"),
            "easingPhaseStart": phase_start + (lo - seg_start) / span * (phase_end - phase_start),
            "easingPhaseEnd": phase_start + (hi - seg_start) / span * (phase_end - phase_start),
        }
        for field in ("cx", "cy"):
            if field in a:
                point[field] = a[field]
        append(point)
    pos = animated_position(clip, end)
    append({"t": end - start, "x": pos["x"], "y": pos["y"], "easing": "linear"})
    return out


def _slice_clip(project: dict[str, Any], clip: dict[str, Any], start_offset: float,
                end_offset: float, requested_id: Any = None,
                id_prefix: str | None = None) -> dict[str, Any]:
    duration = clip_duration(clip)
    if start_offset < -1e-9 or end_offset > duration + 1e-9 or end_offset <= start_offset:
        raise KiruError(
            f"Range {start_offset:.3f}–{end_offset:.3f}s is outside clip {clip.get('id')} "
            f"output duration {duration:.3f}s. Use offsets inside the clip."
        )
    source_start = source_time_for_output(clip, start_offset)
    source_end = source_time_for_output(clip, end_offset)
    out = copy.deepcopy(clip)
    out["id"] = _unique_id(project, id_prefix or f"{clip.get('id')}-slice", requested_id)
    out["trimIn"] = float(clip.get("trimIn") or 0) + source_start
    out["trimOut"] = float(clip.get("trimIn") or 0) + source_end
    out.update(_partition_caption(clip, start_offset, end_offset))
    cues = _partition_cues(clip, start_offset, end_offset)
    out["autoCaptions"] = cues
    if cues:
        out["autoCaptionsVersion"] = clip.get("autoCaptionsVersion", 2)
        out["autoCaptionsStale"] = bool(clip.get("autoCaptionsStale", False))
    else:
        out.pop("autoCaptionsVersion", None)
        out.pop("autoCaptionsStale", None)
    # Motion keyframes are output-time; preserve easing-phase slices so
    # the sliced curve matches the original exactly.
    if clip.get("keyframes"):
        out["keyframes"] = _slice_motion_keyframes(clip, start_offset, end_offset)
    # Speed keyframes are source-time relative to the original trim.
    # Preserve easing-phase slices so split/select-ranges keep duration.
    if normalized_speed_keyframes(clip):
        out["speedKeyframes"] = _slice_speed_keyframes(clip, source_start, source_end)
    if start_offset > 0:
        out.pop("transitionIn", None)
        out["audioFadeInSec"] = 0
    if end_offset < duration:
        out["audioFadeOutSec"] = 0
    if out.get("bgRemoval"):
        # Mask/cutout videos are aligned to the original trim; do not let a
        # slice silently replay them from the wrong frame.
        out["bgRemoval"] = {**out["bgRemoval"], "maskPath": "", "cutoutPath": ""}
    return out


def split_clip(project: dict[str, Any], clip_id: str, offset: float,
               id_a: Any = None, id_b: Any = None) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Split using the same duration-preserving idea as types.ts.

    The MCP implementation preserves total duration and partitions captions,
    cues, motion and speed.  It refuses cuts too close to xfade neighbours
    instead of nudging silently, because an AI caller needs an explicit,
    explainable result.
    """
    index, clip = _find_clip(project, clip_id)
    clips = project.get("clips") or []
    duration = clip_duration(clip)
    if duration < 4.0 / FPS:
        raise KiruError(f"Clip {clip_id} is under 4 frames and cannot be split.")
    prev = clips[index - 1] if index else None
    nxt = clips[index + 1] if index + 1 < len(clips) else None
    overlap_in = transition_overlap(clip, clip_duration(prev), duration) if prev else 0.0
    overlap_next = transition_overlap(nxt, duration, clip_duration(nxt)) if nxt else 0.0
    lower = max(2.0 / FPS, overlap_in / 0.9 if overlap_in else 0.0)
    upper = duration - max(2.0 / FPS, overlap_next / 0.9 if overlap_next else 0.0)
    if lower > upper:
        raise KiruError(
            "Split blocked: transitions on both sides need more room than this clip has. "
            "Shorten a transition or lengthen the clip first."
        )
    if offset < lower or offset > upper:
        raise KiruError(
            f"Split offset {offset:.3f}s is outside the safe window {lower:.3f}–{upper:.3f}s "
            f"for clip {clip_id}; choose an offset inside that window."
        )
    scratch = copy.deepcopy(project)
    scratch["clips"] = [c for c in clips if c.get("id") != clip_id]
    first = _slice_clip(scratch, clip, 0.0, offset, id_a, f"{clip_id}-a")
    scratch["clips"].append(first)
    second = _slice_clip(scratch, clip, offset, duration, id_b, f"{clip_id}-b")
    second.pop("transitionIn", None)
    second["sfx"] = ""
    first["audioFadeOutSec"] = 0
    second["audioFadeInSec"] = 0
    out = [*clips[:index], first, second, *clips[index + 1:]]
    return out, {
        "clipId": clip_id, "newClipIds": [first["id"], second["id"]],
        "offsetSec": round3(offset),
        "totalBeforeSec": round3(timeline_geometry(project)["total"]),
        "totalAfterSec": round3(timeline_geometry({**project, "clips": out})["total"]),
    }


def _apply_operation(project: dict[str, Any], op: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(op, dict):
        raise KiruError("Each edit operation must be an object with an 'op' field.")
    name = op.get("op")
    if not isinstance(name, str) or not name:
        raise KiruError("Each edit operation needs a string 'op'. Call kiru_edit_plan_schema for examples.")
    clips: list[dict[str, Any]] = project.setdefault("clips", [])
    audio: list[dict[str, Any]] = project.setdefault("audioClips", [])

    if name == "add_clip":
        bin_item = _find_bin(project, op.get("binId"))
        clip = _default_clip(project, bin_item, op.get("id"))
        if "trimInSec" in op or "trimOutSec" in op:
            clip["trimIn"] = optional_number(op.get("trimInSec"), "trimInSec", 0, minimum=0)
            clip["trimOut"] = optional_number(
                op.get("trimOutSec"), "trimOutSec", float(bin_item.get("duration") or 0), minimum=0)
            if clip["trimOut"] <= clip["trimIn"]:
                raise KiruError("add_clip needs trimOutSec > trimInSec.")
        if isinstance(op.get("patch"), dict):
            # Reuse the generic patch validation below by applying after insert.
            pass
        index = op.get("index", len(clips))
        if not isinstance(index, int) or isinstance(index, bool) or not (0 <= index <= len(clips)):
            raise KiruError(f"add_clip.index must be an integer from 0 to {len(clips)}.")
        clips.insert(index, clip)
        if isinstance(op.get("patch"), dict):
            _apply_operation(project, {"op": "patch_clip", "clipId": clip["id"], "patch": op["patch"]})
        return {"op": name, "clipId": clip["id"], "index": index}

    if name == "delete_clip":
        index, clip = _find_clip(project, op.get("clipId"))
        clips.pop(index)
        if clips and index == 0:
            clips[0].pop("transitionIn", None)
        return {"op": name, "clipId": clip["id"], "index": index}

    if name == "move_clip":
        index, clip = _find_clip(project, op.get("clipId"))
        to_index = op.get("toIndex")
        if not isinstance(to_index, int) or isinstance(to_index, bool) or not (0 <= to_index < len(clips)):
            raise KiruError(f"move_clip.toIndex must be an integer from 0 to {len(clips) - 1}.")
        clips.pop(index)
        clips.insert(to_index, clip)
        if clips:
            clips[0].pop("transitionIn", None)
        return {"op": name, "clipId": clip["id"], "fromIndex": index, "toIndex": to_index}

    if name == "reorder_clips":
        ids = op.get("clipIds")
        current = [c.get("id") for c in clips]
        if not isinstance(ids, list) or sorted(map(str, ids)) != sorted(map(str, current)):
            raise KiruError(f"reorder_clips.clipIds must contain every current clip id exactly once: {current}.")
        by_id = {c["id"]: c for c in clips}
        project["clips"] = [by_id[item_id] for item_id in ids]
        if project["clips"]:
            project["clips"][0].pop("transitionIn", None)
        return {"op": name, "clipIds": ids}

    if name == "trim_clip":
        _, clip = _find_clip(project, op.get("clipId"))
        trim_in = optional_number(op.get("trimInSec"), "trimInSec", float(clip.get("trimIn") or 0), minimum=0)
        trim_out = optional_number(op.get("trimOutSec"), "trimOutSec", float(clip.get("trimOut") or 0), minimum=0)
        if trim_out <= trim_in:
            raise KiruError("trim_clip needs trimOutSec > trimInSec in source seconds.")
        clip["trimIn"], clip["trimOut"] = trim_in, trim_out
        return {"op": name, "clipId": clip["id"], "trimInSec": trim_in, "trimOutSec": trim_out,
                "durationSec": round3(clip_duration(clip))}

    if name == "split_clip":
        _, clip = _find_clip(project, op.get("clipId"))
        if "offsetSec" in op:
            offset = require_number(op.get("offsetSec"), "offsetSec", minimum=0)
        elif "atTimelineSec" in op:
            geom = timeline_geometry(project)
            index, _ = _find_clip(project, op.get("clipId"))
            offset = require_number(op.get("atTimelineSec"), "atTimelineSec", minimum=0) - geom["starts"][index]
        else:
            raise KiruError("split_clip needs offsetSec (inside clip) or atTimelineSec (absolute timeline).")
        new_clips, info = split_clip(project, clip["id"], offset, op.get("idA"), op.get("idB"))
        project["clips"] = new_clips
        return {"op": name, **info}

    if name == "select_ranges":
        ranges = op.get("ranges")
        if not isinstance(ranges, list) or not ranges:
            raise KiruError("select_ranges.ranges must be a non-empty array of {clipId,startOffsetSec,endOffsetSec}.")
        selected: list[dict[str, Any]] = []
        scratch = copy.deepcopy(project)
        scratch["clips"] = []
        for i, item in enumerate(ranges):
            if not isinstance(item, dict):
                raise KiruError(f"select_ranges.ranges[{i}] must be an object.")
            _, clip = _find_clip(project, item.get("clipId"))
            start = require_number(item.get("startOffsetSec"), f"ranges[{i}].startOffsetSec", minimum=0)
            end = require_number(item.get("endOffsetSec"), f"ranges[{i}].endOffsetSec", minimum=0)
            sliced = _slice_clip(scratch, clip, start, end, item.get("id"), f"{clip.get('id')}-range{i + 1}")
            if selected and isinstance(item.get("transitionIn"), dict):
                sliced["transitionIn"] = copy.deepcopy(item["transitionIn"])
            elif not selected:
                sliced.pop("transitionIn", None)
            selected.append(sliced)
            scratch["clips"].append(sliced)
        project["clips"] = selected
        if op.get("clearAudio"):
            project["audioClips"] = []
        return {"op": name, "clipIds": [c["id"] for c in selected],
                "durationSec": round3(timeline_geometry(project)["total"])}

    if name == "patch_clip":
        _, clip = _find_clip(project, op.get("clipId"))
        patch = op.get("patch")
        if not isinstance(patch, dict) or not patch:
            raise KiruError("patch_clip.patch must be a non-empty object of clip fields.")
        allowed_numbers = {
            "posX": (-50, 50), "posY": (-50, 50), "scaleX": (50, 200), "scaleY": (50, 200),
            "rotation": (-180, 180), "anchorX": (0, 100), "anchorY": (0, 100),
            "cropL": (0, 50), "cropR": (0, 50), "cropT": (0, 50), "cropB": (0, 50),
            "colExposure": (-100, 100), "colContrast": (-100, 100),
            "colSaturation": (-100, 100), "colTemp": (-100, 100), "colTint": (-100, 100),
            "speed": (0.25, 4), "volume": (0, 1),
            "audioFadeInSec": (0, 30), "audioFadeOutSec": (0, 30),
            "captionStart": (0, 86400), "captionEnd": (0, 86400),
        }
        for field, value in patch.items():
            if field in allowed_numbers:
                lo, hi = allowed_numbers[field]
                clip[field] = require_number(value, f"patch.{field}", minimum=lo, maximum=hi)
            elif field in ("label", "captionText", "color"):
                if not isinstance(value, str):
                    raise KiruError(f"patch.{field} must be a string.")
                clip[field] = value
            elif field == "preset":
                if value not in PRESETS:
                    raise KiruError(f"patch.preset must be one of {', '.join(PRESETS)}.")
                clip[field] = value
            elif field == "filter":
                if value not in (None, "") and value not in FILTERS:
                    raise KiruError(f"patch.filter must be one of {', '.join(FILTERS)} or empty.")
                clip[field] = value or ""
            elif field == "overlay":
                if value not in OVERLAYS:
                    raise KiruError(f"patch.overlay must be one of {', '.join(repr(x) for x in OVERLAYS)}.")
                clip[field] = value
            elif field == "sfx":
                if value not in SFX:
                    raise KiruError(f"patch.sfx must be one of {', '.join(repr(x) for x in SFX)}.")
                clip[field] = value
            elif field == "captionPosition":
                if value not in ("top", "bottom"):
                    raise KiruError("patch.captionPosition must be 'top' or 'bottom'.")
                clip[field] = value
            elif field == "captionAnim":
                if value not in CAPTION_ANIMS:
                    raise KiruError(f"patch.captionAnim must be one of {', '.join(CAPTION_ANIMS)}.")
                clip[field] = value
            elif field == "transitionIn":
                if value is None:
                    clip.pop("transitionIn", None)
                elif isinstance(value, dict) and value.get("type") in TRANSITIONS:
                    duration = require_number(value.get("durationSec", 0.5), "patch.transitionIn.durationSec",
                                              minimum=0.2, maximum=1.5)
                    clip[field] = {"type": value["type"], "durationSec": duration}
                else:
                    raise KiruError(f"patch.transitionIn.type must be one of {', '.join(TRANSITIONS)}, or null to clear.")
            elif field == "keyframes":
                clip[field] = _validate_keyframes(value, speed=False)
            elif field == "speedKeyframes":
                clip[field] = _validate_keyframes(value, speed=True)
            elif field == "mask":
                if value is None:
                    clip.pop("mask", None)
                elif isinstance(value, dict):
                    clip[field] = copy.deepcopy(value)
                else:
                    raise KiruError("patch.mask must be an object or null.")
            elif field == "chromaKey":
                if value is None:
                    clip.pop("chromaKey", None)
                elif isinstance(value, dict):
                    clip[field] = copy.deepcopy(value)
                else:
                    raise KiruError("patch.chromaKey must be an object or null.")
            elif field == "bgRemoval":
                if value is None:
                    clip.pop("bgRemoval", None)
                elif isinstance(value, dict):
                    clip[field] = copy.deepcopy(value)
                else:
                    raise KiruError("patch.bgRemoval must be an object or null.")
            elif field == "autoCaptions":
                if not isinstance(value, list):
                    raise KiruError("patch.autoCaptions must be an array of {start,end,text}.")
                clip[field] = copy.deepcopy(value)
                clip["autoCaptionsVersion"] = 2
                clip["autoCaptionsStale"] = False
            else:
                raise KiruError(
                    f"patch_clip does not allow field {field!r}. Use a named operation or one of: "
                    + ", ".join(sorted([*allowed_numbers, "label", "captionText", "preset", "filter",
                                        "overlay", "sfx", "transitionIn", "keyframes", "speedKeyframes",
                                        "mask", "chromaKey", "bgRemoval", "autoCaptions"]))
                )
        return {"op": name, "clipId": clip["id"], "fields": sorted(patch)}

    if name == "set_caption":
        _, clip = _find_clip(project, op.get("clipId"))
        duration = clip_duration(clip)
        start = optional_number(op.get("startSec"), "startSec", 0, minimum=0)
        end = optional_number(op.get("endSec"), "endSec", min(duration, start + 2.5), minimum=0)
        if end <= start or end > duration + 1e-9:
            raise KiruError(f"set_caption needs 0 <= startSec < endSec <= clip duration {duration:.3f}s.")
        text = op.get("text", "")
        if not isinstance(text, str):
            raise KiruError("set_caption.text must be a string.")
        clip.update({"captionText": text, "captionStart": start, "captionEnd": end})
        if "position" in op:
            if op["position"] not in ("top", "bottom"):
                raise KiruError("set_caption.position must be 'top' or 'bottom'.")
            clip["captionPosition"] = op["position"]
        if "animation" in op:
            if op["animation"] not in CAPTION_ANIMS:
                raise KiruError(f"set_caption.animation must be one of {', '.join(CAPTION_ANIMS)}.")
            clip["captionAnim"] = op["animation"]
        if op.get("clearAutoCaptions", True):
            clip["autoCaptions"] = []
            clip.pop("autoCaptionsVersion", None)
            clip.pop("autoCaptionsStale", None)
        return {"op": name, "clipId": clip["id"], "startSec": start, "endSec": end}

    if name == "set_auto_captions":
        _, clip = _find_clip(project, op.get("clipId"))
        cues = op.get("cues")
        if not isinstance(cues, list):
            raise KiruError("set_auto_captions.cues must be an array of {start,end,text} in clip-output seconds.")
        clean = []
        for i, cue in enumerate(cues):
            if not isinstance(cue, dict):
                raise KiruError(f"cues[{i}] must be an object.")
            start = require_number(cue.get("start"), f"cues[{i}].start", minimum=0)
            end = require_number(cue.get("end"), f"cues[{i}].end", minimum=0)
            text = str(cue.get("text", "")).strip()
            if end <= start:
                raise KiruError(f"cues[{i}] needs end > start.")
            if len(text) > MAX_CUE_CHARS:
                raise KiruError(f"cues[{i}].text exceeds {MAX_CUE_CHARS} chars; split the cue.")
            clean.append({"start": round3(start), "end": round3(end), "text": text})
        clip["autoCaptions"] = clean
        clip["autoCaptionsVersion"] = 2
        clip["autoCaptionsStale"] = False
        if clean:
            clip["captionText"] = ""
            clip["captionStart"] = 0
            clip["captionEnd"] = 0
        return {"op": name, "clipId": clip["id"], "cueCount": len(clean)}

    if name == "apply_shot_look":
        _, clip = _find_clip(project, op.get("clipId"))
        patch = apply_shot_look(clip, str(op.get("look", "")))
        clip.update(patch)
        return {"op": name, "clipId": clip["id"], "look": op.get("look"), "fields": sorted(patch)}

    if name == "apply_template":
        template_id = str(op.get("templateId", ""))
        project["clips"] = build_template_clips(project, template_id)
        if op.get("clearAudio", True):
            project["audioClips"] = []
        return {"op": name, "templateId": template_id,
                "clipIds": [c["id"] for c in project["clips"]],
                "warning": "Template replaced the video timeline; checkpoint/undo can restore it."}

    if name == "add_audio":
        bin_item = _find_bin(project, op.get("binId"))
        if not bin_item.get("hasAudio"):
            raise KiruError(f"Bin item {bin_item.get('id')} has no audio stream.")
        duration = float(bin_item.get("duration") or 0)
        trim_in = optional_number(op.get("trimInSec"), "trimInSec", 0, minimum=0)
        trim_out = optional_number(op.get("trimOutSec"), "trimOutSec", duration, minimum=0)
        if trim_out <= trim_in:
            raise KiruError("add_audio needs trimOutSec > trimInSec.")
        item = {
            "id": _unique_id(project, f"audio-{bin_item.get('id')}", op.get("id")),
            "binId": bin_item.get("id"), "src": bin_item.get("path"),
            "label": bin_item.get("label") or Path(str(bin_item.get("path", "audio"))).stem,
            "start": optional_number(op.get("startSec"), "startSec", 0, minimum=0),
            "duration": trim_out - trim_in, "trimIn": trim_in, "trimOut": trim_out,
            "color": _next_color(project),
            "volume": optional_number(op.get("volume"), "volume", 1, minimum=0, maximum=1),
            "audioFadeInSec": optional_number(op.get("fadeInSec"), "fadeInSec", 0, minimum=0, maximum=30),
            "audioFadeOutSec": optional_number(op.get("fadeOutSec"), "fadeOutSec", 0, minimum=0, maximum=30),
        }
        audio.append(item)
        return {"op": name, "audioId": item["id"]}

    if name in ("delete_audio", "move_audio", "trim_audio", "patch_audio"):
        index, item = _find_audio(project, op.get("audioId"))
        if name == "delete_audio":
            audio.pop(index)
            return {"op": name, "audioId": item["id"]}
        if name == "move_audio":
            item["start"] = require_number(op.get("startSec"), "startSec", minimum=0)
        elif name == "trim_audio":
            trim_in = optional_number(op.get("trimInSec"), "trimInSec", float(item.get("trimIn") or 0), minimum=0)
            trim_out = optional_number(op.get("trimOutSec"), "trimOutSec", float(item.get("trimOut") or 0), minimum=0)
            if trim_out <= trim_in:
                raise KiruError("trim_audio needs trimOutSec > trimInSec.")
            item["trimIn"], item["trimOut"] = trim_in, trim_out
            item["duration"] = trim_out - trim_in
        else:
            patch = op.get("patch")
            if not isinstance(patch, dict) or not patch:
                raise KiruError("patch_audio.patch must be a non-empty object.")
            for field, value in patch.items():
                if field == "start":
                    item[field] = require_number(value, "patch.start", minimum=0)
                elif field == "volume":
                    item[field] = require_number(value, "patch.volume", minimum=0, maximum=1)
                elif field in ("audioFadeInSec", "audioFadeOutSec"):
                    item[field] = require_number(value, f"patch.{field}", minimum=0, maximum=30)
                elif field == "label" and isinstance(value, str):
                    item[field] = value
                else:
                    raise KiruError(f"patch_audio does not allow field {field!r}.")
        return {"op": name, "audioId": item["id"]}

    if name == "set_project":
        if "title" in op:
            if not isinstance(op["title"], str) or not op["title"].strip():
                raise KiruError("set_project.title must be a non-empty string.")
            project["title"] = op["title"]
        if "aspect" in op:
            if op["aspect"] not in ("16:9", "9:16"):
                raise KiruError("set_project.aspect must be '16:9' or '9:16' (9:16 preview-only).")
            project["aspect"] = op["aspect"]
        if "hiddenTracks" in op:
            if not isinstance(op["hiddenTracks"], dict):
                raise KiruError("set_project.hiddenTracks must be an object like {\"v2\": true}.")
            project["hiddenTracks"] = {str(k): bool(v) for k, v in op["hiddenTracks"].items()}
        return {"op": name, "title": project.get("title"), "aspect": project.get("aspect")}

    raise KiruError(
        f"Unknown operation {name!r}. Call kiru_edit_plan_schema and use one of its listed ops."
    )


def apply_edit_plan(project: dict[str, Any], plan: dict[str, Any],
                    guard: PathGuard | None = None,
                    response_mode: str = "compact") -> tuple[dict[str, Any], dict[str, Any]]:
    if not isinstance(plan, dict):
        raise KiruError("Edit plan must be an object with operations: [...].")
    operations = plan.get("operations")
    if not isinstance(operations, list) or not operations:
        raise KiruError("Edit plan needs a non-empty operations array. Call kiru_edit_plan_schema for examples.")
    if len(operations) > 200:
        raise KiruError("Edit plan has more than 200 operations; split it into smaller reviewed plans.")
    before = copy.deepcopy(project)
    after = copy.deepcopy(project)
    results = []
    for i, operation in enumerate(operations):
        try:
            results.append(_apply_operation(after, operation))
        except KiruError as exc:
            raise KiruError(f"Operation {i + 1} ({operation.get('op') if isinstance(operation, dict) else 'invalid'}) failed: {exc}")
    validation = ensure_valid(after, guard, check_media_paths=guard is not None)
    diff = project_diff(before, after, response_mode)
    return after, {
        "title": plan.get("title", "AI edit plan"),
        "rationale": plan.get("rationale", ""),
        "operations": results,
        "validation": validation,
        "diff": diff,
        "beforeHash": project_hash(before),
        "afterHash": project_hash(after),
        "beforeDurationSec": round3(timeline_geometry(before)["total"]),
        "afterDurationSec": round3(timeline_geometry(after)["total"]),
    }


def _flatten(value: Any, prefix: str = "") -> dict[str, Any]:
    if isinstance(value, dict):
        out: dict[str, Any] = {}
        for key in sorted(value):
            out.update(_flatten(value[key], f"{prefix}.{key}" if prefix else str(key)))
        return out
    if isinstance(value, list):
        # Lists are compared as whole values at their path; clip-level changes
        # are summarised separately by id below, which is easier for a model.
        return {prefix: value}
    return {prefix: value}


def project_diff(before: dict[str, Any], after: dict[str, Any], response_mode: str = "compact") -> dict[str, Any]:
    before_clips = {c.get("id"): c for c in before.get("clips") or []}
    after_clips = {c.get("id"): c for c in after.get("clips") or []}
    changed_clips = []
    for clip_id in sorted(set(before_clips) & set(after_clips), key=str):
        if before_clips[clip_id] != after_clips[clip_id]:
            fields = sorted(
                key for key in set(before_clips[clip_id]) | set(after_clips[clip_id])
                if before_clips[clip_id].get(key) != after_clips[clip_id].get(key)
            )
            row: dict[str, Any] = {"clipId": clip_id, "fields": fields}
            if response_mode == "full":
                row["before"] = {field: before_clips[clip_id].get(field) for field in fields}
                row["after"] = {field: after_clips[clip_id].get(field) for field in fields}
            changed_clips.append(row)
    before_audio = {a.get("id"): a for a in before.get("audioClips") or []}
    after_audio = {a.get("id"): a for a in after.get("audioClips") or []}
    changed_audio = [
        {"audioId": audio_id,
         "fields": sorted(k for k in set(before_audio[audio_id]) | set(after_audio[audio_id])
                          if before_audio[audio_id].get(k) != after_audio[audio_id].get(k))}
        for audio_id in sorted(set(before_audio) & set(after_audio), key=str)
        if before_audio[audio_id] != after_audio[audio_id]
    ]
    before_flat = _flatten({k: v for k, v in before.items() if k not in ("clips", "audioClips")})
    after_flat = _flatten({k: v for k, v in after.items() if k not in ("clips", "audioClips")})
    project_fields = [
        ({"field": key, "before": before_flat.get(key), "after": after_flat.get(key)}
         if response_mode == "full" else {"field": key})
        for key in sorted(set(before_flat) | set(after_flat))
        if before_flat.get(key) != after_flat.get(key)
    ]
    before_order = [c.get("id") for c in before.get("clips") or []]
    after_order = [c.get("id") for c in after.get("clips") or []]
    diff: dict[str, Any] = {
        "responseMode": response_mode,
        "addedClipIds": [c.get("id") for c in after.get("clips") or [] if c.get("id") not in before_clips],
        "removedClipIds": [c.get("id") for c in before.get("clips") or [] if c.get("id") not in after_clips],
        "changedClips": changed_clips,
        "addedAudioIds": [a.get("id") for a in after.get("audioClips") or [] if a.get("id") not in before_audio],
        "removedAudioIds": [a.get("id") for a in before.get("audioClips") or [] if a.get("id") not in after_audio],
        "changedAudio": changed_audio,
        "projectFields": project_fields,
        "projectHashBefore": project_hash(before),
        "projectHashAfter": project_hash(after),
    }
    if before_order != after_order:
        diff["clipOrderBefore"] = before_order
        diff["clipOrderAfter"] = after_order
    if response_mode == "full":
        before_text = timeline_summary(before, detail="summary")["text"]
        after_text = timeline_summary(after, detail="summary")["text"]
        diff["timelineTextDiff"] = "\n".join(difflib.unified_diff(
            before_text.splitlines(), after_text.splitlines(),
            fromfile="timeline-before", tofile="timeline-after", lineterm="",
        ))
    return diff


def checkpoint_dir(project_path: Path) -> Path:
    return project_path.parent / ".kiru-ai" / "checkpoints"


CHECKPOINT_MAX_COUNT = 50
CHECKPOINT_MAX_BYTES = 25_000_000


def prune_checkpoints(project_path: Path, *, max_count: int = CHECKPOINT_MAX_COUNT,
                      max_bytes: int = CHECKPOINT_MAX_BYTES) -> list[dict[str, Any]]:
    """Keep newest checkpoints within count/byte budgets; never delete newest."""
    rows = list_checkpoints(project_path)
    total = 0
    kept: list[dict[str, Any]] = []
    for index, meta in enumerate(rows):
        path = Path(str(meta.get("path", "")))
        try:
            size = path.stat().st_size
        except OSError:
            size = 0
        if index == 0 or (len(kept) < max_count and total + size <= max_bytes):
            kept.append(meta)
            total += size
        else:
            for candidate in (path, path.with_suffix(".meta.json")):
                try:
                    candidate.unlink()
                except OSError:
                    pass
    return kept


def create_checkpoint(project_path: Path, project: dict[str, Any], label: str) -> dict[str, Any]:
    directory = checkpoint_dir(project_path)
    directory.mkdir(parents=True, exist_ok=True)
    stamp = time.strftime("%Y%m%dT%H%M%S")
    checkpoint_id = f"{stamp}-{uuid.uuid4().hex[:8]}"
    path = directory / f"{project_path.stem}-{checkpoint_id}.json"
    save_project(path, project)
    meta = {
        "checkpointId": checkpoint_id,
        "path": str(path),
        "label": label,
        "createdAt": stamp,
        "projectHash": project_hash(project),
    }
    atomic_write_text(path.with_suffix(".meta.json"), canonical_json(meta))
    prune_checkpoints(project_path)
    return meta


def list_checkpoints(project_path: Path) -> list[dict[str, Any]]:
    directory = checkpoint_dir(project_path)
    if not directory.exists():
        return []
    out = []
    meta_paths = sorted(
        directory.glob(f"{project_path.stem}-*.meta.json"),
        key=lambda path: path.stat().st_mtime_ns if path.exists() else 0,
        reverse=True,
    )
    for meta_path in meta_paths:
        try:
            out.append(json.loads(meta_path.read_text(encoding="utf-8")))
        except (OSError, json.JSONDecodeError):
            continue
    return out[:50]
