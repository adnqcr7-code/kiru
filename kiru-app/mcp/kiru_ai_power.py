#!/usr/bin/env python3
"""Round 10 AI-power techniques for KIRU local MCP.

Pure, deterministic plan builders: measured/supplied signals in, validated
edit plans out. No video generation, no semantic claims — every heuristic is
labelled, unknowns stay unknown. Plans use the existing edit-plan ops so the
dry-run diff / checkpoint / undo machinery applies unchanged.
"""

from __future__ import annotations

import copy
import json
import math
from typing import Any

from kiru_ai_core import (
    CAPTION_ANIMS, FILTERS, KiruError, OVERLAYS, TRANSITIONS,
    clip_duration, clamp, output_time_for_source, round3, speed_at,
    timeline_geometry,
)

# ---------------------------------------------------------------------------
# helpers
# ---------------------------------------------------------------------------

def _num(value: Any, field: str) -> float:
    if not isinstance(value, (int, float)) or isinstance(value, bool) \
            or not math.isfinite(float(value)):
        raise KiruError(f"{field} must be a finite number; got {value!r}.")
    return float(value)


def _clip(project: dict[str, Any], clip_id: Any) -> tuple[int, dict[str, Any]]:
    clips = project.get("clips") or []
    for i, clip in enumerate(clips):
        if clip.get("id") == clip_id:
            return i, clip
    ids = ", ".join(str(c.get("id")) for c in clips) or "(none)"
    raise KiruError(f"Unknown clipId {clip_id!r}. Current clip ids: {ids}.")


def _source_len(clip: dict[str, Any]) -> float:
    return max(0.0, float(clip.get("trimOut", 0) or 0) - float(clip.get("trimIn", 0) or 0))


def _plan(title: str, rationale: str, ops: list[dict[str, Any]]) -> dict[str, Any]:
    return {"title": title, "rationale": rationale, "operations": ops}


# ---------------------------------------------------------------------------
# 1. Beat-Locked Velocity Presets
# ---------------------------------------------------------------------------
# Speed profile is designed in OUTPUT time (what the viewer feels, beats live
# there), normalised so total source consumed == clip source length (duration
# preserved), then sampled into source-time speedKeyframes (the clip model).
# Beat keyframe source positions are Newton-adjusted against the engine's own
# output_time_for_source so they land on the beat, not near it.

VELOCITY_SHAPES = ("whip-in", "impact-freeze", "slow-mo-glide", "s-curve-exit")


def _shape_speed(shape: str, u: float) -> float:
    """Relative speed at normalised segment position u in [0,1]."""
    if shape == "whip-in":          # burst in, settle on the beat
        return 0.7 + 2.6 * (1.0 - u) ** 2
    if shape == "impact-freeze":    # drive, then hold ~2 frames before beat
        return 0.25 if u >= 0.88 else 1.9
    if shape == "slow-mo-glide":    # sustained slow glide, gentle dip
        return 0.55 - 0.2 * math.sin(math.pi * u)
    if shape == "s-curve-exit":     # slow start, accelerate out
        return 0.6 + 2.6 * u * u
    raise KiruError(f"shape must be one of {', '.join(VELOCITY_SHAPES)}; got {shape!r}.")


def beat_velocity_plan(project: dict[str, Any], clip_id: Any, shape: str,
                       beat_offsets: list[float], fps: int = 30) -> dict[str, Any]:
    if shape not in VELOCITY_SHAPES:
        raise KiruError(f"shape must be one of {', '.join(VELOCITY_SHAPES)}; got {shape!r}.")
    _idx, clip = _clip(project, clip_id)
    duration = clip_duration(clip)
    source_len = _source_len(clip)
    if duration <= 0 or source_len <= 0:
        raise KiruError(f"Clip {clip_id!r} has no positive duration to velocity-shape.")
    beats = sorted({round(float(b), 4) for b in beat_offsets
                    if 0.05 < float(b) < duration - 0.05})
    if not beats:
        raise KiruError(
            "No usable beats inside the clip. Supply beatOffsetsSec (seconds from "
            f"clip start, 0.05..{duration - 0.05:.2f}) or beatsSec on the timeline; "
            "measured beats come from kiru_get_understanding_bundle audio.beatMarkersSec.")
    bounds = [0.0, *beats, duration]
    segments = list(zip(bounds, bounds[1:]))

    def raw_speed(t: float) -> float:
        for a, b in segments:
            if a <= t <= b:
                return _shape_speed(shape, (t - a) / (b - a) if b > a else 0.0)
        return 1.0

    # Normalise: integral of speed over output time must equal source_len,
    # with engine clamp 0.25..4 respected (iterate scale+clamp).
    dt = 1.0 / 480.0
    samples = [raw_speed(i * dt) for i in range(int(duration / dt) + 1)]
    scale = source_len / (sum(samples) * dt)
    for _ in range(24):
        speeds = [clamp(s * scale, 0.25, 4.0) for s in samples]
        total = sum(speeds) * dt
        if abs(total - source_len) < 1e-4:
            break
        scale *= source_len / total
    speeds = [clamp(s * scale, 0.25, 4.0) for s in samples]

    # Source position at each output sample; keyframes at beats + dense grid.
    source_at: list[float] = []
    acc = 0.0
    for s in speeds:
        source_at.append(acc)
        acc += s * dt

    def source_for_output(t: float) -> float:
        i = min(len(source_at) - 1, max(0, int(round(t / dt))))
        return min(source_len, source_at[i])

    def speed_for_output(t: float) -> float:
        i = min(len(speeds) - 1, max(0, int(round(t / dt))))
        return speeds[i]

    key_times = {0.0, duration, *beats}
    for b in beats:  # model the speed jump across the beat, don't smear it
        key_times.add(round(max(0.0, b - 0.02), 4))
        key_times.add(round(min(duration, b + 0.02), 4))
    t = 0.0
    while t < duration:  # ~8 keyframes/sec keeps linear-in-source error tiny
        key_times.add(round(t, 4))
        t += 0.25
    keyframes = []
    for kt in sorted(key_times):
        keyframes.append({
            "t": round3(source_for_output(kt)),
            "speed": round3(clamp(speed_for_output(kt), 0.25, 4.0)),
            "easing": "linear",
            "_beat": kt in beats,
        })
    keyframes[-1]["t"] = round3(source_len)
    # Dedupe identical source times (keep beat keyframes).
    deduped: list[dict[str, Any]] = []
    for kf in keyframes:
        if deduped and abs(kf["t"] - deduped[-1]["t"]) < 1e-4:
            if kf["_beat"] and not deduped[-1]["_beat"]:
                deduped[-1] = kf
            continue
        deduped.append(kf)
    keyframes = deduped

    def out_time(kfs, source_pos):
        # Analytic integral for linear-in-source speed segments.
        total = 0.0
        pts = [(0.0, kfs[0]["speed"])] + [(k["t"], k["speed"]) for k in kfs if k["t"] > 0]
        for (t0, s0), (t1, s1) in zip(pts, pts[1:]):
            if source_pos <= t0:
                break
            end = min(source_pos, t1)
            if end <= t0:
                continue
            slope = (s1 - s0) / (t1 - t0) if t1 > t0 else 0.0
            if abs(slope) < 1e-9:
                total += (end - t0) / s0
            else:
                total += math.log((s0 + slope * (end - t0)) / s0) / slope
            if source_pos <= t1:
                return total
        if source_pos > pts[-1][0]:
            total += (source_pos - pts[-1][0]) / pts[-1][1]
        return total

    for _round in range(30):
        actual_duration = out_time(keyframes, source_len)
        # Global speed rescale so total duration is preserved exactly.
        if abs(actual_duration - duration) > 0.002:
            factor = actual_duration / duration
            for k in keyframes:
                k["speed"] = round3(clamp(k["speed"] * factor, 0.25, 4.0))
            continue
        # Newton-adjust each beat keyframe's source position onto its beat.
        moved = False
        beat_iter = iter(beats)
        for pos, k in enumerate(keyframes):
            if not k["_beat"]:
                continue
            beat = next(beat_iter)
            out = out_time(keyframes, k["t"])
            err = beat - out
            if abs(err) > 0.002:
                step = clamp(err * k["speed"] * 0.5, -0.06, 0.06)
                k["t"] = round3(clamp(k["t"] + step, 0.01, source_len - 0.01))
                moved = True
        keyframes.sort(key=lambda k: k["t"])
        if not moved:
            break
    beat_rows = []
    beat_iter = iter(beats)
    for k in keyframes:
        if k["_beat"]:
            beat = next(beat_iter)
            out = out_time(keyframes, k["t"])
            beat_rows.append({
                "beatOffsetSec": round3(beat),
                "keyframeOutputSec": round3(out),
                "errorMs": round3(abs(out - beat) * 1000),
                "withinOneFrame": abs(out - beat) <= 1.0 / max(1, fps),
            })
    final_duration = out_time(keyframes, source_len)
    clean = [{"t": k["t"], "speed": k["speed"], "easing": "linear"} for k in keyframes]
    return {
        "shape": shape, "clipId": clip_id,
        "beatSource": "supplied/measured beat offsets (caller-provided)",
        "beats": beat_rows,
        "durationBeforeSec": round3(duration),
        "durationAfterSec": round3(final_duration),
        "durationPreserved": abs(final_duration - duration) <= 1.0 / max(1, fps),
        "speedRange": [min(k["speed"] for k in clean), max(k["speed"] for k in clean)],
        "keyframeCount": len(clean),
        "note": "Speed keyframes only; scale punch is a separate static field "
                "(per-property keyframes are model work, not faked).",
        "plan": _plan(
            f"Beat velocity: {shape}",
            f"{shape} speed shape locked to {len(beats)} beat(s) on {clip_id}; "
            "duration preserved by construction.",
            [{"op": "patch_clip", "clipId": clip_id,
              "patch": {"speedKeyframes": clean},
              "reason": f"{shape} between measured beats."}]),
    }


# ---------------------------------------------------------------------------
# 2. Honest Extend — stretch, never fake frames
# ---------------------------------------------------------------------------

def honest_extend(project: dict[str, Any], clip_id: Any,
                  target_duration: float, option: str | None = None) -> dict[str, Any]:
    idx, clip = _clip(project, clip_id)
    duration = clip_duration(clip)
    source_len = _source_len(clip)
    target = _num(target_duration, "targetDurationSec")
    if target <= duration + 0.01:
        raise KiruError(
            f"targetDurationSec {target:g} is not longer than current clip "
            f"duration {duration:.3f}s; Honest Extend only stretches.")
    short_by = target - duration
    options: list[dict[str, Any]] = []

    # (a) Borrow real frames from the same shot in the bin.
    bin_item = next((b for b in project.get("bin") or []
                     if b.get("id") == clip.get("binId")), None)
    bin_duration = float(bin_item.get("duration") or 0) if bin_item else 0.0
    trim_out = float(clip.get("trimOut", 0) or 0)
    base = float(clip.get("speed", 1) or 1)
    borrowable = max(0.0, bin_duration - trim_out)
    need_source = short_by * clamp(base, 0.25, 4.0)
    borrow_ok = borrowable >= need_source - 1e-6 and not clip.get("speedKeyframes")
    options.append({
        "option": "borrow-frames", "kind": "real-frames", "applyable": bool(borrow_ok),
        "label": "Extend trim into unused footage from the same shot. No stretch.",
        "borrowableSourceSec": round3(borrowable),
        "neededSourceSec": round3(need_source),
        "plan": _plan("Honest Extend: borrow frames",
                      f"Use {need_source:.2f}s more real source from the same shot.",
                      [{"op": "trim_clip", "clipId": clip_id,
                        "trimOutSec": round3(trim_out + need_source),
                        "reason": "Borrow real frames to reach the beat."}])
        if borrow_ok else None,
        "unavailableReason": None if borrow_ok else
            ("clip has speed keyframes; borrow maths would not be exact"
             if clip.get("speedKeyframes") else
             f"only {borrowable:.2f}s unused source after trimOut, need {need_source:.2f}s"),
    })

    # (b) Speed-ease tail: first 60% of source at current pace, tail eases
    # down. Solve tail speed against the engine integrator by bisection.
    split = round3(source_len * 0.6)
    head_speed = clamp(base, 0.25, 4.0)

    def duration_with_tail(tail_speed: float) -> float:
        probe = dict(clip)
        probe["speedKeyframes"] = [
            {"t": 0, "speed": head_speed, "easing": "linear"},
            {"t": split, "speed": head_speed, "easing": "linear"},
            {"t": round3(source_len), "speed": tail_speed, "easing": "linear"},
        ]
        return output_time_for_source(probe, source_len)

    lo, hi = 0.25, head_speed
    tail_ok = duration_with_tail(lo) >= target - 0.005
    tail_speed = lo
    if tail_ok:
        for _ in range(48):
            mid = (lo + hi) / 2
            if duration_with_tail(mid) > target:
                lo = mid
            else:
                hi = mid
        tail_speed = round3((lo + hi) / 2)
    achieved = duration_with_tail(tail_speed)
    options.append({
        "option": "speed-ease-tail", "kind": "time-stretch", "applyable": bool(tail_ok),
        "label": "TIME-STRETCH: last 40% of the clip eases slower. "
                 "Real frames played slower; nothing generated.",
        "tailSpeed": tail_speed, "achievedDurationSec": round3(achieved),
        "plan": _plan("Honest Extend: speed-ease tail",
                      f"Ease tail to {tail_speed}x to reach {target:.2f}s.",
                      [{"op": "patch_clip", "clipId": clip_id,
                        "patch": {"speedKeyframes": [
                            {"t": 0, "speed": head_speed, "easing": "linear"},
                            {"t": split, "speed": head_speed, "easing": "linear"},
                            {"t": round3(source_len), "speed": tail_speed,
                             "easing": "linear"}]},
                        "reason": "Time-stretch tail to the beat; labelled, not generated."}])
        if tail_ok else None,
        "unavailableReason": None if tail_ok else
            f"even 0.25x tail only reaches {achieved:.2f}s of {target:.2f}s",
    })

    # (c) Freeze + slow zoom: honest plan-only (no freeze field in model).
    options.append({
        "option": "freeze-zoom", "kind": "time-stretch", "applyable": False,
        "label": "TIME-STRETCH: hold last frame + slow zoom for "
                 f"{short_by:.2f}s. Plan only — the clip model has no freeze "
                 "field yet, so KIRU will not fake-apply it.",
        "freezeSec": round3(short_by),
        "suggestedScale": {"from": 100, "to": 112},
        "plan": None,
        "unavailableReason": "needs engine freeze-frame support (model work)",
    })

    chosen_name = option or ("borrow-frames" if borrow_ok else "speed-ease-tail")
    chosen = next((o for o in options if o["option"] == chosen_name), None)
    if chosen is None:
        raise KiruError("option must be one of borrow-frames, speed-ease-tail, "
                        f"freeze-zoom; got {option!r}.")
    return {
        "clipId": clip_id, "durationSec": round3(duration),
        "targetDurationSec": round3(target), "shortBySec": round3(short_by),
        "generatedFrames": 0,
        "note": "Every option is real frames or labelled time-stretch. "
                "KIRU never generates frames.",
        "options": options, "chosen": chosen_name,
        "plan": chosen["plan"],
    }


# ---------------------------------------------------------------------------
# 3. Shot-Match Colour — deterministic eq patch from measured stats
# ---------------------------------------------------------------------------
# Preview mapping (types.ts clipColorFilter): brightness 1+ex*0.003,
# contrast 1+co*0.005, saturate 1+sa*0.01, temp hue-rotate te*0.2deg.
# We simulate that mapping on the measured mean colour and report ΔE76.

def _rgb(stats: dict[str, Any], field: str) -> list[float]:
    raw = stats.get("meanRgb") if isinstance(stats, dict) else None
    if not isinstance(raw, list) or len(raw) != 3:
        raise KiruError(f"{field}.meanRgb must be [r,g,b] measured stats "
                        "(storyboard shots carry meanRgb).")
    vals = [_num(v, f"{field}.meanRgb") for v in raw]
    if max(vals) <= 1.0:
        vals = [v * 255.0 for v in vals]
    return [clamp(v, 0.0, 255.0) for v in vals]


def _luma(rgb: list[float]) -> float:
    return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]


def _lab(rgb: list[float]) -> list[float]:
    def f(v: float) -> float:
        v = v / 255.0
        v = ((v + 0.055) / 1.055) ** 2.4 if v > 0.04045 else v / 12.92
        return v
    r, g, b = f(rgb[0]), f(rgb[1]), f(rgb[2])
    x = (0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047
    y = 0.2126 * r + 0.7152 * g + 0.0722 * b
    z = (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883

    def g_(v: float) -> float:
        return v ** (1 / 3) if v > 0.008856 else 7.787 * v + 16 / 116
    fx, fy, fz = g_(x), g_(y), g_(z)
    return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)]


def _delta_e(a: list[float], b: list[float]) -> float:
    la, lb = _lab(a), _lab(b)
    return math.sqrt(sum((x - y) ** 2 for x, y in zip(la, lb)))


def _simulate(rgb: list[float], patch: dict[str, float]) -> list[float]:
    bright = 1 + patch.get("colExposure", 0) * 0.003
    contrast = 1 + patch.get("colContrast", 0) * 0.005
    saturate = 1 + patch.get("colSaturation", 0) * 0.01
    out = []
    for v in rgb:
        v = v * bright
        v = (v - 127.5) * contrast + 127.5
        out.append(v)
    luma = _luma(out)
    out = [luma + (v - luma) * saturate for v in out]
    # hue-rotate approximation (temp): rotate chroma plane by te*0.2deg.
    ang = math.radians(patch.get("colTemp", 0) * 0.2)
    if ang:
        cos_a, sin_a = math.cos(ang), math.sin(ang)
        m = [
            [0.213 + cos_a * 0.787 - sin_a * 0.213,
             0.715 - cos_a * 0.715 - sin_a * 0.715,
             0.072 - cos_a * 0.072 + sin_a * 0.928],
            [0.213 - cos_a * 0.213 + sin_a * 0.143,
             0.715 + cos_a * 0.285 + sin_a * 0.140,
             0.072 - cos_a * 0.072 - sin_a * 0.283],
            [0.213 - cos_a * 0.213 - sin_a * 0.787,
             0.715 - cos_a * 0.715 + sin_a * 0.715,
             0.072 + cos_a * 0.928 + sin_a * 0.072],
        ]
        out = [sum(m[i][j] * out[j] for j in range(3)) for i in range(3)]
    return [clamp(v, 0.0, 255.0) for v in out]


def shot_match(reference: dict[str, Any], target: dict[str, Any],
               clip_id: Any = None) -> dict[str, Any]:
    ref = _rgb(reference, "referenceStats")
    tgt = _rgb(target, "targetStats")
    # Coordinate search minimising simulated ΔE (0-patch is a candidate,
    # so the result can never be worse than doing nothing).
    patch = {"colExposure": 0, "colContrast": 0, "colSaturation": 0,
             "colTemp": 0, "colTint": 0}
    contrast_note = "contrast held at 0: mean colour alone cannot measure it"
    if _is_stat(reference.get("contrast")) and _is_stat(target.get("contrast")):
        diff = float(reference["contrast"]) - float(target["contrast"])
        patch["colContrast"] = int(clamp(round(diff / 0.005 * 0.5), -100, 100))
        contrast_note = "contrast from supplied measured contrast stats"
    best = _delta_e(ref, _simulate(tgt, patch))
    for key, lo, hi in (("colExposure", -100, 100), ("colSaturation", -100, 100),
                        ("colTemp", -60, 60)):
        for step in (40, 20, 10, 5, 2, 1):
            improved = True
            while improved:
                improved = False
                for delta in (step, -step):
                    trial = dict(patch)
                    trial[key] = int(clamp(patch[key] + delta, lo, hi))
                    score = _delta_e(ref, _simulate(tgt, trial))
                    if score < best - 1e-9:
                        patch, best, improved = trial, score, True
    exposure, saturation, temp = patch["colExposure"], patch["colSaturation"], patch["colTemp"]
    contrast = patch["colContrast"]
    after = _simulate(tgt, patch)
    result: dict[str, Any] = {
        "referenceMeanRgb": [round3(v) for v in ref],
        "targetMeanRgb": [round3(v) for v in tgt],
        "simulatedAfterMeanRgb": [round3(v) for v in after],
        "deltaEBefore": round3(_delta_e(ref, tgt)),
        "deltaEAfterSimulated": round3(_delta_e(ref, after)),
        "patch": patch,
        "plainEnglish": (
            f"brightness {'+' if exposure >= 0 else ''}{exposure}, "
            f"saturation {'+' if saturation >= 0 else ''}{saturation}, "
            f"temperature {'+' if temp >= 0 else ''}{temp}"),
        "notes": [contrast_note,
                  "ΔE after is simulated with the preview CSS mapping on the "
                  "measured mean colour; export eq may differ slightly. "
                  "Mean-colour match only — not a semantic grade."],
        "plan": None,
    }
    if clip_id:
        result["plan"] = _plan(
            "Shot-match colour",
            f"Match {clip_id} mean colour to reference "
            f"(ΔE {result['deltaEBefore']} → {result['deltaEAfterSimulated']} simulated).",
            [{"op": "patch_clip", "clipId": clip_id, "patch": patch,
              "reason": "Deterministic shot-match from measured meanRgb."}])
    return result


def _is_stat(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) \
        and math.isfinite(float(value))


# ---------------------------------------------------------------------------
# 4. Caption Beat-Highlight — karaoke emphasis on the measured beat grid
# ---------------------------------------------------------------------------

CAPTION_STYLES = {
    "lime-pop": {"highlight": "#c6f24e", "stroke": "thick-black", "anim": "pop",
                 "fontWeight": 800, "scalePop": 1.18},
    "white-bold": {"highlight": "#ffffff", "stroke": "thick-black", "anim": "pop",
                   "fontWeight": 800, "scalePop": 1.12},
    "amber-pulse": {"highlight": "#ffb020", "stroke": "thick-black", "anim": "fade",
                    "fontWeight": 700, "scalePop": 1.10},
}


def caption_beat_highlight(words: list[dict[str, Any]], beats: list[float],
                           style: str = "lime-pop",
                           snap_window_sec: float = 0.12) -> dict[str, Any]:
    if style not in CAPTION_STYLES:
        raise KiruError(f"style must be one of {', '.join(CAPTION_STYLES)}; got {style!r}.")
    if not isinstance(words, list) or not words:
        raise KiruError("words must be a non-empty array of {text,startSec,endSec} "
                        "(word timestamps from the transcript).")
    beat_list = sorted(_num(b, "beatsSec[]") for b in (beats or []))
    rows = []
    snapped = 0
    for i, word in enumerate(words):
        if not isinstance(word, dict) or not str(word.get("text", "")).strip():
            raise KiruError(f"words[{i}] must be {{text,startSec,endSec}}.")
        start = _num(word.get("startSec"), f"words[{i}].startSec")
        end = _num(word.get("endSec"), f"words[{i}].endSec")
        nearest = min(beat_list, key=lambda b: abs(b - start), default=None)
        if nearest is not None and abs(nearest - start) <= snap_window_sec:
            highlight_at, is_snapped = nearest, True
            snapped += 1
        else:
            highlight_at, is_snapped = start, False
        rows.append({
            "text": str(word["text"]).strip(),
            "startSec": round3(start), "endSec": round3(end),
            "highlightAtSec": round3(highlight_at),
            "snappedToBeat": is_snapped,
            "beatErrorMs": round3(abs(highlight_at - nearest) * 1000)
            if is_snapped and nearest is not None else None,
        })
    return {
        "style": style, "stylePreset": CAPTION_STYLES[style],
        "wordCount": len(rows), "snappedCount": snapped,
        "unsnappedCount": len(rows) - snapped,
        "words": rows,
        "modelLimit": "Highlight timings are a plan: the caption model stores "
                      "cues + one animation (pop), not per-word highlight "
                      "keyframes yet. Applying sets cues + captionAnim; the "
                      "per-word beat timings above are for the future "
                      "caption-animator tier, labelled not faked.",
    }


# ---------------------------------------------------------------------------
# 5. Edit Recipes — shareable JSON (curve + look + caption + beat shapes)
# ---------------------------------------------------------------------------

RECIPE_MAX_BYTES = 5120


def _normalize_numbers(value: Any) -> Any:
    if isinstance(value, dict):
        return {k: _normalize_numbers(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_normalize_numbers(v) for v in value]
    if isinstance(value, float):
        return int(value) if value == int(value) else round3(value)
    return value


def recipe_from_clip(project: dict[str, Any], clip_id: Any,
                     name: str = "KIRU recipe") -> dict[str, Any]:
    _idx, clip = _clip(project, clip_id)
    recipe = {
        "kiruRecipe": 1,
        "name": str(name)[:80],
        "curve": {
            "speedKeyframes": copy.deepcopy(clip.get("speedKeyframes") or []),
            "motionKeyframes": copy.deepcopy(clip.get("keyframes") or []),
        },
        "look": {
            "filter": clip.get("filter") or clip.get("preset") or "",
            "overlay": clip.get("overlay") or "",
            **{k: clip.get(k, 0) for k in
               ("colExposure", "colContrast", "colSaturation", "colTemp", "colTint")},
            "scaleX": clip.get("scaleX", 100), "scaleY": clip.get("scaleY", 100),
        },
        "caption": {
            "anim": clip.get("captionAnim") or "none",
            "position": clip.get("captionPosition") or "bottom",
        },
        "beatShapes": copy.deepcopy(clip.get("beatShapes") or []),
    }
    recipe = _normalize_numbers(recipe)
    size = len(json.dumps(recipe, separators=(",", ":")).encode("utf-8"))
    if size > RECIPE_MAX_BYTES:
        raise KiruError(f"Recipe is {size}B, over the {RECIPE_MAX_BYTES}B shareable "
                        "limit; trim keyframes before exporting.")
    return {"recipe": recipe, "bytes": size}


def recipe_import_plan(recipe: Any, clip_id: Any) -> dict[str, Any]:
    if not isinstance(recipe, dict) or recipe.get("kiruRecipe") != 1:
        raise KiruError("recipe must be an object with kiruRecipe:1 "
                        "(export one with kiru_edit_recipe action=export).")
    size = len(json.dumps(recipe, separators=(",", ":")).encode("utf-8"))
    if size > RECIPE_MAX_BYTES:
        raise KiruError(f"Recipe is {size}B, over the {RECIPE_MAX_BYTES}B limit.")
    curve = recipe.get("curve") or {}
    look = recipe.get("look") or {}
    caption = recipe.get("caption") or {}
    patch: dict[str, Any] = {}
    if curve.get("speedKeyframes"):
        patch["speedKeyframes"] = copy.deepcopy(curve["speedKeyframes"])
    if curve.get("motionKeyframes"):
        patch["keyframes"] = copy.deepcopy(curve["motionKeyframes"])
    if look.get("filter"):
        if look["filter"] not in FILTERS:
            raise KiruError(f"recipe look.filter must be one of {', '.join(FILTERS)}.")
        patch["filter"] = look["filter"]
    if "overlay" in look:
        if look["overlay"] not in OVERLAYS:
            raise KiruError(f"recipe look.overlay must be one of {OVERLAYS}.")
        patch["overlay"] = look["overlay"]
    for key in ("colExposure", "colContrast", "colSaturation", "colTemp", "colTint",
                "scaleX", "scaleY"):
        if key in look:
            patch[key] = _num(look[key], f"recipe.look.{key}")
    if caption.get("anim"):
        if caption["anim"] not in CAPTION_ANIMS:
            raise KiruError(f"recipe caption.anim must be one of {CAPTION_ANIMS}.")
        patch["captionAnim"] = caption["anim"]
    if caption.get("position"):
        if caption["position"] not in ("top", "bottom"):
            raise KiruError("recipe caption.position must be 'top' or 'bottom'.")
        patch["captionPosition"] = caption["position"]
    if not patch:
        raise KiruError("Recipe contains nothing applyable (empty curve/look/caption).")
    return {
        "bytes": size, "name": recipe.get("name"),
        "beatShapesNote": "beatShapes are carried in the recipe for the "
                          "velocity tool; they are not clip fields yet."
        if recipe.get("beatShapes") else None,
        "plan": _plan(f"Apply recipe: {recipe.get('name', 'unnamed')}",
                      "Shareable curve+look+caption recipe applied as one patch.",
                      [{"op": "patch_clip", "clipId": clip_id, "patch": patch,
                        "reason": "Imported edit recipe."}]),
    }


# ---------------------------------------------------------------------------
# 6. Effect schema catalogue — AI discovers legal ranges, never guesses
# ---------------------------------------------------------------------------
# Clip-model effects compile to existing patch fields (applyable today).
# Shader-prototype effects (Effects Lab) validate against schema but are
# labelled applyable:false until preview/export parity exists — no faking.

def _p(key, label, lo, hi, default, unit="", hint=""):
    return {"key": key, "label": label, "type": "float", "min": lo, "max": hi,
            "default": default, "unit": unit, "animatable": False, "hint": hint}


def _e(key, label, choices, default):
    return {"key": key, "label": label, "type": "choice", "choices": list(choices),
            "default": default, "animatable": False}


EFFECT_CATALOGUE: dict[str, dict[str, Any]] = {
    "colour-grade": {
        "name": "Colour grade", "category": "colour", "kind": "effect",
        "tags": ["grade", "look"], "applyable": True, "backend": "clip-model",
        "description": "Filter grade + exposure/contrast/saturation/temp/tint.",
        "params": [
            _e("filter", "Filter", FILTERS, "VIVID"),
            _p("colExposure", "Exposure", -100, 100, 0),
            _p("colContrast", "Contrast", -100, 100, 0),
            _p("colSaturation", "Saturation", -100, 100, 0),
            _p("colTemp", "Temperature", -100, 100, 0),
            _p("colTint", "Tint", -100, 100, 0),
        ],
    },
    "overlay": {
        "name": "Overlay", "category": "overlay", "kind": "effect",
        "tags": ["anime", "fire", "particles"], "applyable": True,
        "backend": "clip-model",
        "description": "Bundled animated overlay composited over the clip.",
        "params": [_e("overlay", "Overlay", [o for o in OVERLAYS if o], "fire")],
    },
    "transform": {
        "name": "Transform", "category": "transform", "kind": "effect",
        "tags": ["scale", "punch-in", "rotate"], "applyable": True,
        "backend": "clip-model",
        "description": "Static scale/position/rotation (keyframed scale is model work).",
        "params": [
            _p("scaleX", "Scale X", 50, 200, 100, "%", "118 = punch-in"),
            _p("scaleY", "Scale Y", 50, 200, 100, "%"),
            _p("posX", "Position X", -50, 50, 0, "%"),
            _p("posY", "Position Y", -50, 50, 0, "%"),
            _p("rotation", "Rotation", -180, 180, 0, "deg"),
        ],
    },
    "transition-in": {
        "name": "Transition in", "category": "transition", "kind": "transition",
        "tags": ["cut", "dissolve", "zoom"], "applyable": True,
        "backend": "clip-model",
        "description": "Transition into this clip from the previous one.",
        "params": [
            _e("type", "Type", TRANSITIONS, "dissolve"),
            _p("durationSec", "Duration", 0.2, 1.5, 0.5, "s"),
        ],
    },
    "caption-style": {
        "name": "Caption style", "category": "caption", "kind": "effect",
        "tags": ["captions", "kinetic"], "applyable": True, "backend": "clip-model",
        "description": "Caption animation + position.",
        "params": [
            _e("captionAnim", "Animation", CAPTION_ANIMS, "pop"),
            _e("captionPosition", "Position", ["top", "bottom"], "bottom"),
        ],
    },
    "speed": {
        "name": "Speed", "category": "time", "kind": "effect",
        "tags": ["slow-mo", "ramp"], "applyable": True, "backend": "clip-model",
        "description": "Constant clip speed (beat shapes: kiru_beat_velocity).",
        "params": [_p("speed", "Speed", 0.25, 4, 1, "x")],
    },
    "volume": {
        "name": "Volume", "category": "audio", "kind": "effect",
        "tags": ["audio"], "applyable": True, "backend": "clip-model",
        "description": "Clip audio volume + fades.",
        "params": [
            _p("volume", "Volume", 0, 1, 1),
            _p("audioFadeInSec", "Fade in", 0, 30, 0, "s"),
            _p("audioFadeOutSec", "Fade out", 0, 30, 0, "s"),
        ],
    },
    "glitch": {
        "name": "Glitch", "category": "distort", "kind": "effect",
        "tags": ["anime", "beat", "rgb"], "applyable": False,
        "backend": "shader-prototype (Effects Lab; preview/export parity unproven)",
        "description": "Slice-shift glitch shader. Schema-validated only for now.",
        "params": [
            _p("amount", "Slice shift", 0, 0.12, 0.018, "uv",
               "0.01 subtle, 0.04 heavy; anime edits 0.015-0.03"),
            _p("density", "Slice density", 2, 40, 14, "rows"),
            _p("flickerHz", "Flicker rate", 0, 24, 8, "Hz"),
        ],
    },
    "rgb-split": {
        "name": "RGB split", "category": "distort", "kind": "effect",
        "tags": ["anime", "rgb"], "applyable": False,
        "backend": "shader-prototype (Effects Lab; preview/export parity unproven)",
        "description": "Chromatic aberration split. Schema-validated only for now.",
        "params": [
            _p("amount", "Split amount", 0, 0.05, 0.008, "uv"),
            _p("angle", "Angle", 0, 360, 0, "deg"),
        ],
    },
    "glow": {
        "name": "Glow", "category": "light", "kind": "effect",
        "tags": ["anime", "bloom"], "applyable": False,
        "backend": "shader-prototype (Effects Lab; preview/export parity unproven)",
        "description": "Soft glow/bloom approximation. Schema-validated only for now.",
        "params": [
            _p("amount", "Glow amount", 0, 1, 0.55),
            _p("radius", "Blur radius", 0, 64, 18, "px"),
        ],
    },
}


def list_effects(category: str | None = None, tag: str | None = None) -> dict[str, Any]:
    rows = []
    for effect_id, spec in EFFECT_CATALOGUE.items():
        if category and spec["category"] != category:
            continue
        if tag and tag not in spec["tags"]:
            continue
        rows.append({"id": effect_id, "name": spec["name"],
                     "category": spec["category"], "kind": spec["kind"],
                     "applyable": spec["applyable"],
                     "description": spec["description"]})
    return {"effects": rows, "count": len(rows),
            "note": "Call kiru_effect_schema(id) for legal parameter ranges."}


def effect_schema(effect_id: Any) -> dict[str, Any]:
    spec = EFFECT_CATALOGUE.get(str(effect_id))
    if spec is None:
        raise KiruError(f"Unknown effect {effect_id!r}. Legal ids: "
                        f"{', '.join(EFFECT_CATALOGUE)}.")
    return {"id": effect_id, **copy.deepcopy(spec)}


def validate_effect_stack(stack: Any) -> list[dict[str, Any]]:
    if not isinstance(stack, list) or not stack:
        raise KiruError("stack must be a non-empty array like "
                        "[{\"effect\":\"colour-grade\",\"colSaturation\":20}]. "
                        "Discover ids with kiru_list_effects.")
    clean = []
    for i, item in enumerate(stack):
        if not isinstance(item, dict) or "effect" not in item:
            raise KiruError(f"stack[{i}] must be an object with an 'effect' id.")
        spec = EFFECT_CATALOGUE.get(str(item["effect"]))
        if spec is None:
            raise KiruError(f"stack[{i}].effect {item['effect']!r} is unknown. "
                            f"Legal ids: {', '.join(EFFECT_CATALOGUE)}.")
        params = {p["key"]: p for p in spec["params"]}
        values: dict[str, Any] = {}
        for key, value in item.items():
            if key == "effect":
                continue
            param = params.get(key)
            if param is None:
                raise KiruError(
                    f"stack[{i}] ({item['effect']}) has no param {key!r}. "
                    f"Legal params: {', '.join(params)}. "
                    f"See kiru_effect_schema('{item['effect']}').")
            if param["type"] == "choice":
                if value not in param["choices"]:
                    raise KiruError(
                        f"stack[{i}].{key} must be one of "
                        f"{', '.join(map(str, param['choices']))}; got {value!r}.")
                values[key] = value
            else:
                number = _num(value, f"stack[{i}].{key}")
                if number < param["min"] or number > param["max"]:
                    raise KiruError(
                        f"stack[{i}].{key}={number:g} is outside the legal range "
                        f"{param['min']:g}..{param['max']:g}{param.get('unit', '')} "
                        f"for {item['effect']} (default {param['default']:g}).")
                values[key] = number
        clean.append({"effect": item["effect"], "params": values,
                      "applyable": spec["applyable"]})
    return clean


def apply_effects_plan(clip_id: Any, stack: Any) -> dict[str, Any]:
    clean = validate_effect_stack(stack)
    patch: dict[str, Any] = {}
    for item in clean:
        if not item["applyable"]:
            raise KiruError(
                f"Effect {item['effect']!r} validated against its schema but is "
                "not applyable yet (shader prototype; preview/export parity "
                "unproven). Applyable today: "
                + ", ".join(k for k, v in EFFECT_CATALOGUE.items() if v["applyable"])
                + ". Nothing was changed.")
        for key, value in item["params"].items():
            if key in patch:
                raise KiruError(f"Effect stack sets {key!r} twice; keep one value.")
            patch[key] = value
        if item["effect"] == "transition-in":
            patch["transitionIn"] = {
                "type": item["params"].get("type", "dissolve"),
                "durationSec": item["params"].get("durationSec", 0.5)}
            patch.pop("type", None)
            patch.pop("durationSec", None)
    if not patch:
        raise KiruError("Effect stack produced an empty patch; set at least one param.")
    return {
        "validatedStack": clean,
        "plan": _plan("Apply effects",
                      f"{len(clean)} schema-validated effect(s) on {clip_id}.",
                      [{"op": "patch_clip", "clipId": clip_id, "patch": patch,
                        "reason": "Schema-validated effect stack."}]),
    }


# ---------------------------------------------------------------------------
# 7. Motion presets — named feels; cubic values honest about GUI model
# ---------------------------------------------------------------------------

EASING_PRESETS: dict[str, dict[str, Any]] = {
    "fast-out-snap": {"name": "Fast-Out Snap", "use": "zoom reveals, text pop",
                      "cubicBezier": [0.16, 1.0, 0.3, 1.0]},
    "overshoot": {"name": "Overshoot", "use": "bouncy text, icons",
                  "cubicBezier": [0.34, 1.56, 0.64, 1.0]},
    "anticipation": {"name": "Anticipation", "use": "pull-back, then exit",
                     "cubicBezier": [0.55, -0.45, 0.75, 0.9]},
    "s-curve": {"name": "S-Curve", "use": "pans, velocity ramps",
                "cubicBezier": [0.65, 0.0, 0.35, 1.0]},
    "smooth": {"name": "Smooth", "use": "gentle ease both ways",
               "cubicBezier": [0.42, 0.0, 0.58, 1.0]},
    "linear": {"name": "Linear", "use": "constant speed",
               "cubicBezier": [0.0, 0.0, 1.0, 1.0]},
}


def _cubic_y(points: list[float], x: float) -> float:
    x1, y1, x2, y2 = points
    lo, hi = 0.0, 1.0
    for _ in range(48):
        t = (lo + hi) / 2
        bx = 3 * (1 - t) ** 2 * t * x1 + 3 * (1 - t) * t * t * x2 + t ** 3
        if bx < x:
            lo = t
        else:
            hi = t
    t = (lo + hi) / 2
    return 3 * (1 - t) ** 2 * t * y1 + 3 * (1 - t) * t * t * y2 + t ** 3


def list_motion_presets() -> dict[str, Any]:
    rows = []
    for preset_id, spec in EASING_PRESETS.items():
        y_values = [_cubic_y(spec["cubicBezier"], i / 20) for i in range(21)]
        rows.append({
            "id": preset_id, "name": spec["name"], "use": spec["use"],
            "cubicBezier": spec["cubicBezier"],
            "exceedsUnitRange": min(y_values) < -0.001 or max(y_values) > 1.001,
            "guiRenderableExactly": not (min(y_values) < -0.001
                                         or max(y_values) > 1.001),
        })
    return {"presets": rows,
            "modelNote": "GUI keyframes are one quadratic control point with "
                         "cy in 0..1 (types.ts Keyframe), so Overshoot/"
                         "Anticipation cannot render exactly yet; applying "
                         "writes the closest quadratic and labels it."}


def apply_easing_preset_plan(project: dict[str, Any], clip_id: Any,
                             preset: str, segment: int = 0) -> dict[str, Any]:
    spec = EASING_PRESETS.get(str(preset))
    if spec is None:
        raise KiruError(f"preset must be one of {', '.join(EASING_PRESETS)}; "
                        f"got {preset!r}.")
    _idx, clip = _clip(project, clip_id)
    keyframes = copy.deepcopy(clip.get("keyframes") or [])
    if len(keyframes) < 2:
        raise KiruError(f"Clip {clip_id!r} needs at least 2 motion keyframes "
                        "before an easing preset can apply to a segment.")
    if not isinstance(segment, int) or isinstance(segment, bool) \
            or segment < 0 or segment >= len(keyframes) - 1:
        raise KiruError(f"segment must be 0..{len(keyframes) - 2} "
                        f"(keyframe pair index); got {segment!r}.")
    cubic = spec["cubicBezier"]
    # Closest single quadratic control point: fit cx,cy by grid search on
    # sampled curve error, cy clamped to the GUI model's 0..1.
    best: tuple[float, float, float] | None = None
    for cx_i in range(0, 21):
        for cy_i in range(0, 21):
            cx, cy = cx_i / 20, cy_i / 20
            err = 0.0
            for i in range(1, 20):
                x = i / 20
                # quadratic bezier y at x via bisection on x(t)
                lo, hi = 0.0, 1.0
                for _ in range(32):
                    t = (lo + hi) / 2
                    bx = 2 * (1 - t) * t * cx + t * t
                    if bx < x:
                        lo = t
                    else:
                        hi = t
                t = (lo + hi) / 2
                qy = 2 * (1 - t) * t * cy + t * t
                err += (qy - _cubic_y(cubic, x)) ** 2
            if best is None or err < best[0]:
                best = (err, cx, cy)
    assert best is not None
    _err, cx, cy = best
    max_err = max(abs(_cubic_y(cubic, i / 20) -
                      _quad_y(cx, cy, i / 20)) for i in range(21))
    exact = max_err < 0.01
    keyframes[segment] = {**keyframes[segment], "easing": "custom",
                          "cx": round3(cx), "cy": round3(cy)}
    return {
        "preset": preset, "cubicBezier": cubic, "segment": segment,
        "appliedQuadratic": {"cx": round3(cx), "cy": round3(cy)},
        "maxCurveError": round3(max_err),
        "exactInGuiModel": exact,
        "honestLabel": ("Exact enough in the current GUI model." if exact else
                        f"{spec['name']} exceeds the GUI model's quadratic "
                        "cy 0..1 range; applied value is the closest "
                        f"approximation (max curve error {max_err:.3f}). "
                        "Cubic values above are the true preset for the "
                        "future cubic-bezier model tier."),
        "plan": _plan(f"Easing preset: {spec['name']}",
                      f"{spec['name']} on {clip_id} segment {segment}.",
                      [{"op": "patch_clip", "clipId": clip_id,
                        "patch": {"keyframes": keyframes},
                        "reason": f"Named easing preset {preset}."}]),
    }


def _quad_y(cx: float, cy: float, x: float) -> float:
    lo, hi = 0.0, 1.0
    for _ in range(40):
        t = (lo + hi) / 2
        bx = 2 * (1 - t) * t * cx + t * t
        if bx < x:
            lo = t
        else:
            hi = t
    t = (lo + hi) / 2
    return 2 * (1 - t) * t * cy + t * t


# ---------------------------------------------------------------------------
# 8. Effect graph — stack ⇄ graph duality, read + validated plan ops
# ---------------------------------------------------------------------------

def effect_graph(project: dict[str, Any], clip_id: Any) -> dict[str, Any]:
    _idx, clip = _clip(project, clip_id)
    nodes: list[dict[str, Any]] = [
        {"id": "clip", "type": "source", "label": clip.get("label") or clip_id,
         "params": {"trimIn": clip.get("trimIn"), "trimOut": clip.get("trimOut")}}]
    if clip.get("filter") or clip.get("preset"):
        nodes.append({"id": "grade", "type": "colour-grade", "label": "Grade",
                      "params": {"filter": clip.get("filter") or clip.get("preset"),
                                 **{k: clip.get(k, 0) for k in
                                    ("colExposure", "colContrast", "colSaturation",
                                     "colTemp", "colTint")}}})
    if clip.get("overlay"):
        nodes.append({"id": "overlay", "type": "overlay", "label": "Overlay",
                      "params": {"overlay": clip["overlay"]}})
    if clip.get("scaleX", 100) != 100 or clip.get("scaleY", 100) != 100 \
            or clip.get("rotation"):
        nodes.append({"id": "transform", "type": "transform", "label": "Transform",
                      "params": {"scaleX": clip.get("scaleX", 100),
                                 "scaleY": clip.get("scaleY", 100),
                                 "rotation": clip.get("rotation", 0)}})
    if clip.get("captionText") or clip.get("autoCaptions"):
        nodes.append({"id": "caption", "type": "caption-style", "label": "Caption",
                      "params": {"captionAnim": clip.get("captionAnim") or "none",
                                 "captionPosition": clip.get("captionPosition")
                                 or "bottom",
                                 "cueCount": len(clip.get("autoCaptions") or [])}})
    if clip.get("transitionIn"):
        nodes.append({"id": "transition", "type": "transition-in",
                      "label": "Transition in",
                      "params": dict(clip["transitionIn"])})
    nodes.append({"id": "output", "type": "output", "label": "Output",
                  "params": {}})
    edges = [{"from": a["id"], "to": b["id"]}
             for a, b in zip(nodes, nodes[1:])]
    return {
        "clipId": clip_id, "nodes": nodes, "edges": edges,
        "stack": [n["id"] for n in nodes],
        "note": "Same data as the starter effect stack, as a linear graph. "
                "Pipeline order is fixed by the clip model; reorder is not "
                "supported yet and plan ops will say so instead of faking it.",
    }


def effect_graph_plan(project: dict[str, Any], clip_id: Any,
                      ops: Any) -> dict[str, Any]:
    graph = effect_graph(project, clip_id)
    node_ids = {n["id"] for n in graph["nodes"]}
    if not isinstance(ops, list) or not ops:
        raise KiruError("ops must be a non-empty array like "
                        "[{\"op\":\"bypass\",\"node\":\"overlay\"}] or "
                        "[{\"op\":\"setParam\",\"node\":\"grade\","
                        "\"param\":\"colSaturation\",\"value\":20}].")
    patch: dict[str, Any] = {}
    applied = []
    for i, op in enumerate(ops):
        if not isinstance(op, dict):
            raise KiruError(f"ops[{i}] must be an object.")
        kind = op.get("op")
        node = op.get("node")
        if kind == "reorder":
            raise KiruError(
                "reorder is not supported: pipeline order is fixed by the "
                "clip model (grade → overlay → transform → caption). "
                "Nothing was changed.")
        if kind == "bypass":
            if node not in node_ids:
                raise KiruError(f"ops[{i}].node {node!r} not in graph; "
                                f"nodes: {', '.join(sorted(node_ids))}.")
            if node == "overlay":
                patch["overlay"] = ""
            elif node == "grade":
                patch.update({"filter": "", "colExposure": 0, "colContrast": 0,
                              "colSaturation": 0, "colTemp": 0, "colTint": 0})
            elif node == "transition":
                patch["transitionIn"] = None
            elif node == "transform":
                patch.update({"scaleX": 100, "scaleY": 100, "rotation": 0})
            else:
                raise KiruError(f"Node {node!r} cannot be bypassed "
                                "(source/caption/output).")
            applied.append({"op": "bypass", "node": node})
        elif kind == "setParam":
            node_type = next((n["type"] for n in graph["nodes"]
                              if n["id"] == node), None)
            if node_type is None or node_type not in EFFECT_CATALOGUE:
                raise KiruError(f"ops[{i}].node {node!r} has no schema params; "
                                f"nodes: {', '.join(sorted(node_ids))}.")
            param, value = op.get("param"), op.get("value")
            validated = validate_effect_stack(
                [{"effect": node_type, param: value}])[0]["params"]
            if node_type == "transition-in":
                current = next(n["params"] for n in graph["nodes"]
                               if n["id"] == node)
                merged = {**current, **validated}
                patch["transitionIn"] = {
                    "type": merged.get("type", "dissolve"),
                    "durationSec": merged.get("durationSec", 0.5)}
            else:
                patch.update(validated)
            applied.append({"op": "setParam", "node": node, "param": param,
                            "value": value})
        elif kind == "addNode":
            effect = op.get("effect")
            params = op.get("params") or {}
            if not isinstance(params, dict):
                raise KiruError(f"ops[{i}].params must be an object.")
            result = apply_effects_plan(clip_id, [{"effect": effect, **params}])
            patch.update(result["plan"]["operations"][0]["patch"])
            applied.append({"op": "addNode", "effect": effect})
        else:
            raise KiruError(f"ops[{i}].op must be bypass, setParam, addNode "
                            f"(reorder unsupported); got {kind!r}.")
    return {
        "graphBefore": graph, "validatedOps": applied,
        "plan": _plan("Effect graph edit",
                      f"{len(applied)} validated graph op(s) on {clip_id}.",
                      [{"op": "patch_clip", "clipId": clip_id, "patch": patch,
                        "reason": "Validated effect-graph plan ops."}]),
    }
