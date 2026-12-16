// Round 10 AI-power techniques, remote/stateless mirror.
// Everything here works from supplied measurements + project JSON only:
// no media, no rendering, no generated frames. Plans are dry-run/apply
// through the same edit-plan machinery as the rest of remote KIRU.
// Deterministic signals stay labelled as measurements; anything the
// project model cannot represent is labelled, never faked.
import {
  CAPTION_ANIMS, FILTERS, JsonObject, KiruError, OVERLAYS, PRESETS, TRANSITIONS,
  applyEditPlan, baseSpeed, clamp, clipDuration, evalEasing, isNumber, isRecord,
  outputTimeForSource, requireNumber, round3, timelineGeometry,
} from "./core.js";
import { normalizeAudioSignals, normalizeTranscript } from "./analysis.js";

const r2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;

function findClip(project: JsonObject, clipId: unknown): [number, JsonObject] {
  if (typeof clipId !== "string" || !clipId) throw new KiruError("clipId must be a non-empty string from kiru_get_timeline.");
  const index = (project.clips as JsonObject[]).findIndex((c) => c.id === clipId);
  if (index < 0) throw new KiruError(`Unknown clipId ${JSON.stringify(clipId)}. Current clip ids: ${(project.clips as JsonObject[]).map((c) => c.id).join(", ") || "(none)"}. Refresh kiru_get_timeline.`);
  return [index, project.clips[index]];
}

function planResult(project: JsonObject, args: JsonObject, built: JsonObject): JsonObject {
  if (built.plan) built.dryRun = applyEditPlan(project, built.plan, args.responseMode ?? "compact").info;
  return built;
}

// ---------------------------------------------------------------------------
// 1. Beat-Locked Velocity Presets + 2. Honest Extend (kiru_beat_plan)
// ---------------------------------------------------------------------------

export const VELOCITY_SHAPES = {
  "whip-in": {
    use: "burst into the beat, settle after",
    points: [[0, 2.5, "fast-start"], [0.45, 0.7, "smooth"], [1, 1, "linear"]],
  },
  "impact-freeze": {
    use: "fast approach, near-hold on the hit, release",
    points: [[0, 2, "fast-start"], [0.35, 0.25, "smooth"], [0.8, 0.25, "ease-in"], [1, 1, "linear"]],
  },
  "slow-mo-glide": {
    use: "dip into slow motion between beats",
    points: [[0, 1, "smooth"], [0.25, 0.4, "smooth"], [0.75, 0.4, "smooth"], [1, 1, "linear"]],
  },
  "s-curve-exit": {
    use: "ease out slow, accelerate into the next cut",
    points: [[0, 0.6, "ease-in"], [0.6, 1, "ease-in"], [1, 2.5, "linear"]],
  },
} as const;
export type VelocityShape = keyof typeof VELOCITY_SHAPES;

// Speed profile of one shape segment at source-fraction u, multipliers only.
function shapeMultiplier(shape: VelocityShape, u: number, intensity: number): number {
  const pts = VELOCITY_SHAPES[shape].points;
  let m = pts[pts.length - 1][1];
  for (let i = 0; i < pts.length - 1; i++) {
    const [u0, m0, easing] = pts[i];
    const [u1, m1] = pts[i + 1];
    if (u >= u0 && u <= u1) {
      const p = evalEasing(easing, u1 <= u0 ? 0 : (u - u0) / (u1 - u0));
      m = m0 + (m1 - m0) * p;
      break;
    }
  }
  return 1 + (m - 1) * intensity;
}

export function beatVelocityPlan(args: JsonObject, project: JsonObject): JsonObject {
  const [index, clip] = findClip(project, args.clipId);
  const shapeArg = args.shape ?? "whip-in";
  const shapes: string[] = Array.isArray(args.shapes) && args.shapes.length ? args.shapes.map(String) : [String(shapeArg)];
  for (const s of shapes) {
    if (!(s in VELOCITY_SHAPES)) throw new KiruError(`shape must be one of ${Object.keys(VELOCITY_SHAPES).join(", ")}; got ${JSON.stringify(s)}.`);
  }
  const intensity = args.intensity === undefined ? 1 : requireNumber(args.intensity, "intensity", 0.25, 1.5);
  const audio = normalizeAudioSignals(args.audioSignals);
  const geom = timelineGeometry(project);
  const clipStart = geom.starts[index];
  const duration = geom.durations[index];
  const clipEnd = clipStart + duration;
  const minSegment = 0.25;
  const inside = [...new Set(audio.beatMarkersSec)]
    .filter((b) => b > clipStart + minSegment && b < clipEnd - minSegment)
    .sort((a, b) => a - b);
  const boundaries: number[] = [clipStart];
  const skippedBeats: JsonObject[] = [];
  for (const beat of inside) {
    if (beat - boundaries[boundaries.length - 1] < minSegment) {
      skippedBeats.push({ timeSec: beat, reason: `within ${minSegment}s of previous boundary` });
    } else boundaries.push(beat);
  }
  if (clipEnd - boundaries[boundaries.length - 1] < minSegment) boundaries.pop();
  boundaries.push(clipEnd);
  if (boundaries.length < 3) {
    return {
      mode: "velocity", plan: null, safe: true, segments: [],
      note: "No supplied beat falls inside this clip with room for a velocity segment, so no plan was invented. Supply audioSignals.beatMarkersSec (timeline seconds) or use local KIRU beat analysis.",
    };
  }

  const sourceLen = Number(clip.trimOut) - Number(clip.trimIn);
  const base = baseSpeed(clip);
  // Source is allocated per segment in proportion to output duration at the
  // clip's base speed, so total source consumption is unchanged. Within a
  // segment, a scale factor k on the shape multipliers is solved by
  // bisection against the real speed-integration model, so each segment's
  // output duration lands back on its beat boundary (clamps included).
  const keyframes: JsonObject[] = [];
  const segments: JsonObject[] = [];
  let sourceCursor = 0;
  for (let s = 0; s < boundaries.length - 1; s++) {
    const outDur = boundaries[s + 1] - boundaries[s];
    const shape = shapes[s % shapes.length] as VelocityShape;
    const segSource = s === boundaries.length - 2 ? sourceLen - sourceCursor : outDur * base;
    const isLastSegment = s === boundaries.length - 2;
    const build = (k: number): JsonObject[] => VELOCITY_SHAPES[shape].points.map(([u, , easing]) => ({
      // Boundary speed discontinuity: end point sits 2ms before the next
      // segment's start point so neither overwrites the other.
      t: round3(sourceCursor + u * segSource - (u === 1 && !isLastSegment ? 0.002 : 0)),
      speed: round3(clamp(k * shapeMultiplier(shape, u, intensity), 0.25, 4)),
      easing,
    }));
    const segOutput = (k: number) => {
      const probe = { ...clip, speedKeyframes: build(k).map((p) => ({ ...p, t: p.t - sourceCursor })) };
      return outputTimeForSource(probe, segSource);
    };
    let lo = 0.05, hi = 8;
    for (let i = 0; i < 48; i++) {
      const mid = (lo + hi) / 2;
      // Higher k = faster = shorter output.
      if (segOutput(mid) > outDur) lo = mid; else hi = mid;
    }
    const k = (lo + hi) / 2;
    const points = build(k);
    keyframes.push(...points);
    segments.push({
      shape, startSec: round3(boundaries[s]), endSec: round3(boundaries[s + 1]),
      sourceStartSec: round3(sourceCursor), sourceEndSec: round3(sourceCursor + segSource),
      speedRange: [Math.min(...points.map((p) => p.speed)), Math.max(...points.map((p) => p.speed))],
    });
    sourceCursor += segSource;
  }

  // Verify achieved boundaries with the real model on the patched clip.
  const patched = { ...clip, speedKeyframes: keyframes };
  const achieved = segments.map((seg) => round3(clipStart + outputTimeForSource(patched, seg.sourceEndSec)));
  const maxBeatErrorMs = Math.max(...achieved.map((t, i) => Math.abs(t - segments[i].endSec) * 1000));

  const warnings: string[] = [];
  if (Array.isArray(clip.speedKeyframes) && clip.speedKeyframes.length) {
    warnings.push("Clip already has speed keyframes; this plan replaces them.");
  }
  if (args.transcript !== undefined) {
    const { cues } = normalizeTranscript(args.transcript, project);
    const speech = cues.filter((c) => c.endSec > clipStart && c.startSec < clipEnd);
    if (speech.length) warnings.push(`Transcript speech overlaps this clip (${speech.map((c) => c.cueId).join(", ")}); speed ramps will distort voice pitch/pace.`);
  }
  const plan = {
    title: "Beat-locked velocity",
    rationale: `${segments.length} velocity segment(s) (${shapes.join("/")}) locked to supplied beats inside clip ${clip.id}; total duration and source consumption preserved. Speed only — scale keyframes do not exist in the clip model yet.`,
    operations: [{
      op: "patch_clip", clipId: clip.id, patch: { speedKeyframes: keyframes },
      reason: "Named velocity shapes between supplied beats.",
    }],
  };
  return planResult(project, args, {
    mode: "velocity", plan, safe: true, clipId: clip.id, segments, skippedBeats,
    achievedBoundarySec: achieved, maxBeatErrorMs: Math.round(maxBeatErrorMs),
    keyframeCount: keyframes.length, warnings,
    note: "Beats are supplied measurements. Segment output durations are solved against KIRU's speed-integration model; verify feel in local preview.",
  });
}

export function honestExtendPlan(args: JsonObject, project: JsonObject): JsonObject {
  const [index, clip] = findClip(project, args.clipId);
  const geom = timelineGeometry(project);
  const clipStart = geom.starts[index];
  const duration = geom.durations[index];
  const clipEnd = clipStart + duration;
  let extendBy: number | null = null;
  let targetLabel = "";
  if (args.extendBySec !== undefined) {
    extendBy = requireNumber(args.extendBySec, "extendBySec", 0.05, 10);
    targetLabel = `+${extendBy}s`;
  } else if (args.targetEndSec !== undefined) {
    const target = requireNumber(args.targetEndSec, "targetEndSec", 0);
    extendBy = round3(target - clipEnd);
    targetLabel = `end at ${target}s`;
  } else if (args.audioSignals !== undefined) {
    const audio = normalizeAudioSignals(args.audioSignals);
    const next = audio.beatMarkersSec.find((b) => b > clipEnd + 0.05);
    if (next === undefined) {
      return { mode: "extend", plan: null, safe: true, note: "No supplied beat after this clip's end, so no extend target was invented." };
    }
    extendBy = round3(next - clipEnd);
    targetLabel = `next supplied beat at ${next}s`;
  }
  if (extendBy === null || extendBy <= 0.02) {
    throw new KiruError("Honest extend needs extendBySec (>0.02), targetEndSec after the clip end, or audioSignals with a beat after the clip end.");
  }
  const method = String(args.method ?? "auto");
  if (!["auto", "borrow", "speed-ease", "freeze-zoom"].includes(method)) {
    throw new KiruError("method must be auto, borrow, speed-ease, or freeze-zoom.");
  }
  if (method === "freeze-zoom") {
    return {
      mode: "extend", plan: null, safe: true, method, extendBySec: extendBy,
      note: "Freeze-frame + slow zoom is not representable in the KIRU project model yet (no freeze field), so no plan was faked. Use method speed-ease or borrow, or render the freeze locally.",
    };
  }
  const sourceLen = Number(clip.trimOut) - Number(clip.trimIn);
  const base = baseSpeed(clip);
  const binItem = (project.bin as JsonObject[]).find((b) => b.id === clip.binId);
  const sourceAvailable = binItem && isNumber(binItem.duration)
    ? Math.max(0, binItem.duration - Number(clip.trimOut)) : null;

  // Borrow: real frames past trimOut. Best option when they exist.
  const borrowSourceNeeded = extendBy * base;
  if (method === "borrow" || (method === "auto" && sourceAvailable !== null && sourceAvailable >= borrowSourceNeeded)) {
    if (sourceAvailable === null) {
      return { mode: "extend", plan: null, safe: true, method: "borrow", extendBySec: extendBy, note: "Source duration metadata unknown, so available frames past trimOut cannot be verified remotely. Supply bin duration or use speed-ease." };
    }
    if (sourceAvailable < borrowSourceNeeded) {
      return { mode: "extend", plan: null, safe: true, method: "borrow", extendBySec: extendBy, sourceAvailableSec: round3(sourceAvailable), note: `Only ${round3(sourceAvailable)}s of source remains past trimOut; borrowing ${round3(borrowSourceNeeded)}s would run past the media. Use speed-ease for the rest.` };
    }
    const plan = {
      title: "Honest extend (borrow frames)",
      rationale: `Extend clip ${clip.id} by ${extendBy}s (${targetLabel}) using real source frames past trimOut. No stretch, no generated frames.`,
      operations: [{
        op: "trim_clip", clipId: clip.id, trimOutSec: round3(Number(clip.trimOut) + borrowSourceNeeded),
        reason: "Borrow real frames to reach the target.",
      }],
    };
    return planResult(project, args, {
      mode: "extend", plan, safe: true, method: "borrow", clipId: clip.id,
      extendBySec: extendBy, achievedDurationSec: round3(duration + extendBy),
      label: "real frames, no time-stretch",
      ...(Array.isArray(clip.speedKeyframes) && clip.speedKeyframes.length
        ? { warning: "Clip has speed keyframes; achieved duration may differ from the estimate." } : {}),
    });
  }

  // Speed-ease tail: ease speed down over the tail, solved by bisection.
  if (Array.isArray(clip.speedKeyframes) && clip.speedKeyframes.length) {
    return { mode: "extend", plan: null, safe: true, method: "speed-ease", extendBySec: extendBy, note: "Clip already has speed keyframes; speed-ease would overwrite them, so no plan was built. Clear them first or extend manually." };
  }
  const tailOut = Math.min(0.5, duration / 2);
  const tailSourceStart = Math.max(0, sourceLen - tailOut * base);
  const build = (endSpeed: number): JsonObject[] => [
    { t: 0, speed: base, easing: "linear" },
    { t: round3(tailSourceStart), speed: base, easing: "smooth" },
    { t: round3(sourceLen), speed: round3(endSpeed), easing: "linear" },
  ];
  const outFor = (endSpeed: number) => outputTimeForSource({ ...clip, speedKeyframes: build(endSpeed) }, sourceLen);
  const maxOut = outFor(0.25);
  if (maxOut < duration + extendBy - 0.005) {
    return {
      mode: "extend", plan: null, safe: true, method: "speed-ease", extendBySec: extendBy,
      maxExtendBySec: round3(maxOut - duration),
      note: `Even easing the tail to 0.25x only adds ${round3(maxOut - duration)}s. Borrow frames or accept a shorter extend.`,
    };
  }
  let lo = 0.25, hi = base;
  for (let i = 0; i < 48; i++) {
    const mid = (lo + hi) / 2;
    if (outFor(mid) > duration + extendBy) lo = mid; else hi = mid;
  }
  const endSpeed = (lo + hi) / 2;
  const keyframes = build(endSpeed);
  const achieved = outputTimeForSource({ ...clip, speedKeyframes: keyframes }, sourceLen);
  const plan = {
    title: "Honest extend (speed-ease tail)",
    rationale: `Extend clip ${clip.id} by ${extendBy}s (${targetLabel}) by easing tail speed ${base}x → ${round3(endSpeed)}x. Labelled time-stretch; no generated frames.`,
    operations: [{
      op: "patch_clip", clipId: clip.id, patch: { speedKeyframes: keyframes },
      reason: "Speed-ease tail to reach the target honestly.",
    }],
  };
  return planResult(project, args, {
    mode: "extend", plan, safe: true, method: "speed-ease", clipId: clip.id,
    extendBySec: extendBy, achievedDurationSec: round3(achieved),
    tailEndSpeed: round3(endSpeed), stretchPercent: Math.round((1 - endSpeed / base) * 100),
    label: "time-stretch, no generated frames",
    note: "Tail motion slows visibly; that is the honest trade vs generating frames.",
  });
}

export function beatPlan(args: JsonObject, project: JsonObject): JsonObject {
  const mode = String(args.mode ?? "");
  if (mode === "velocity") return beatVelocityPlan(args, project);
  if (mode === "extend") return honestExtendPlan(args, project);
  throw new KiruError("mode must be velocity or extend. velocity: {clipId, shape, audioSignals:{beatMarkersSec}}. extend: {clipId, extendBySec|targetEndSec|audioSignals, method?}.");
}

// ---------------------------------------------------------------------------
// 3. Shot-Match Colour (kiru_shot_match)
// ---------------------------------------------------------------------------

type Rgb = [number, number, number];

function parseRgb(value: unknown, field: string): Rgb | null {
  if (value === undefined || value === null) return null;
  if (typeof value === "string") {
    const m = value.trim().match(/^#?([0-9a-fA-F]{6})$/);
    if (!m) throw new KiruError(`${field} hex colour must look like #RRGGBB; got ${JSON.stringify(value)}.`);
    const n = parseInt(m[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  if (Array.isArray(value) && value.length === 3 && value.every((v) => isNumber(v) && v >= 0 && v <= 255)) {
    return [value[0], value[1], value[2]];
  }
  throw new KiruError(`${field} must be [r,g,b] with each 0..255, or a #RRGGBB string.`);
}

function srgbToLab([r, g, b]: Rgb): [number, number, number] {
  const lin = (v: number) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  const R = lin(r), G = lin(g), B = lin(b);
  const x = (R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047;
  const y = R * 0.2126 + G * 0.7152 + B * 0.0722;
  const z = (R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883;
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(x), fy = f(y), fz = f(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

export function deltaE76(a: Rgb, b: Rgb): number {
  const la = srgbToLab(a), lb = srgbToLab(b);
  return Math.sqrt((la[0] - lb[0]) ** 2 + (la[1] - lb[1]) ** 2 + (la[2] - lb[2]) ** 2);
}

interface ShotStats {
  brightness?: number; contrast?: number; saturation?: number; meanRgb: Rgb | null;
}

function parseStats(value: unknown, field: string): ShotStats {
  if (!isRecord(value)) throw new KiruError(`${field} must be supplied measured stats: {brightness,contrast,saturation (0..1), meanRgb:[r,g,b] or dominantColor:"#RRGGBB"}. Remote KIRU cannot measure media.`);
  const unit = (key: string): number | undefined => {
    const v = value[key];
    if (v === undefined || v === null) return undefined;
    if (!isNumber(v) || v < 0 || v > 1) throw new KiruError(`${field}.${key} must be a measured number from 0 to 1; got ${JSON.stringify(v)}.`);
    return v;
  };
  return {
    brightness: unit("brightness"), contrast: unit("contrast"), saturation: unit("saturation"),
    meanRgb: parseRgb(value.meanRgb ?? value.dominantColor ?? value.dominantColour, `${field}.meanRgb`),
  };
}

// Approximate engine model for prediction only: col* units are -100..100.
// Positive colTemp assumed warmer (more red, less blue). Labelled as a
// model prediction in every response; local measurement decides truth.
function predictRgb(rgb: Rgb, patch: Record<string, number>): Rgb {
  let [r, g, b] = rgb.map((v) => v / 255) as unknown as Rgb;
  const contrastF = 1 + (patch.colContrast ?? 0) / 100;
  const exposureAdd = (patch.colExposure ?? 0) / 200;
  r = (r - 0.5) * contrastF + 0.5 + exposureAdd;
  g = (g - 0.5) * contrastF + 0.5 + exposureAdd;
  b = (b - 0.5) * contrastF + 0.5 + exposureAdd;
  const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const satF = 1 + (patch.colSaturation ?? 0) / 100;
  r = luma + (r - luma) * satF;
  g = luma + (g - luma) * satF;
  b = luma + (b - luma) * satF;
  r *= 1 + (patch.colTemp ?? 0) / 400;
  b *= 1 - (patch.colTemp ?? 0) / 400;
  g *= 1 + (patch.colTint ?? 0) / 400;
  return [r, g, b].map((v) => clamp(v, 0, 1) * 255) as unknown as Rgb;
}

export function shotMatchPlan(args: JsonObject, project: JsonObject): JsonObject {
  const [, clip] = findClip(project, args.clipId);
  const reference = parseStats(args.reference, "reference");
  const target = parseStats(args.target, "target");
  const strength = args.strength === undefined ? 1 : requireNumber(args.strength, "strength", 0, 1);
  const deltas: Record<string, number> = {};
  const reasons: string[] = [];
  const unitDelta = (key: "brightness" | "contrast" | "saturation", field: string, label: string) => {
    if (reference[key] === undefined || target[key] === undefined) return;
    const d = Math.round((reference[key]! - target[key]!) * 100 * strength);
    if (d !== 0) { deltas[field] = d; reasons.push(`${label} ${d > 0 ? "+" : ""}${d} (measured ${target[key]} → reference ${reference[key]})`); }
  };
  unitDelta("brightness", "colExposure", "exposure");
  unitDelta("contrast", "colContrast", "contrast");
  unitDelta("saturation", "colSaturation", "saturation");
  if (reference.meanRgb && target.meanRgb) {
    const warmth = ([r, , b]: Rgb) => (r - b) / 255;
    const greenness = ([r, g, b]: Rgb) => (g - (r + b) / 2) / 255;
    const temp = Math.round((warmth(reference.meanRgb) - warmth(target.meanRgb)) * 100 * strength);
    const tint = Math.round((greenness(reference.meanRgb) - greenness(target.meanRgb)) * 100 * strength);
    if (temp !== 0) { deltas.colTemp = temp; reasons.push(`temp ${temp > 0 ? "+" : ""}${temp} (mean-colour warmth)`); }
    if (tint !== 0) { deltas.colTint = tint; reasons.push(`tint ${tint > 0 ? "+" : ""}${tint} (mean-colour green balance)`); }
  }
  if (!Object.keys(deltas).length) {
    const measured = [reference.brightness, reference.contrast, reference.saturation, reference.meanRgb,
      target.brightness, target.contrast, target.saturation, target.meanRgb].some((v) => v !== undefined && v !== null);
    return {
      plan: null, safe: true, clipId: clip.id,
      note: measured
        ? "Supplied stats already match within rounding (or strength=0); no colour patch needed."
        : "No comparable measured stats supplied for both shots, so no match was invented. Supply brightness/contrast/saturation (0..1) and/or meanRgb for reference and target.",
    };
  }
  const patch: Record<string, number> = {};
  const clampedFields: string[] = [];
  for (const [field, delta] of Object.entries(deltas)) {
    const current = isNumber(clip[field]) ? clip[field] : 0;
    const next = clamp(current + delta, -100, 100);
    if (next !== current + delta) clampedFields.push(field);
    patch[field] = Math.round(next);
  }
  const deltaEBefore = reference.meanRgb && target.meanRgb ? r2(deltaE76(target.meanRgb, reference.meanRgb)) : null;
  const deltaEPredicted = reference.meanRgb && target.meanRgb
    ? r2(deltaE76(predictRgb(target.meanRgb, deltas), reference.meanRgb)) : null;
  const plan = {
    title: "Shot-match colour",
    rationale: `Match clip ${clip.id} toward the reference shot from supplied measurements: ${reasons.join("; ")}. Deterministic eq patch, filter unchanged.`,
    operations: [{ op: "patch_clip", clipId: clip.id, patch, reason: "Shot-match colour from supplied measured stats." }],
  };
  return planResult(project, args, {
    plan, safe: true, clipId: clip.id, patch, deltas, reasons,
    deltaEBefore, deltaEPredicted,
    deltaENote: deltaEBefore === null
      ? "ΔE unknown: meanRgb/dominantColor not supplied for both shots."
      : "ΔE is CIE76 on supplied mean colours; predicted value uses an approximate col* model, not a render. Verify with a local before/after sheet.",
    ...(clampedFields.length ? { clampedFields, warning: `Patch clamped at ±100 for: ${clampedFields.join(", ")}; full match may not be reachable with col* alone.` } : {}),
  });
}

// ---------------------------------------------------------------------------
// 4. Caption Beat-Highlight (kiru_caption_beat_highlight)
// ---------------------------------------------------------------------------

export function captionBeatHighlightPlan(args: JsonObject, project: JsonObject): JsonObject {
  const toleranceMs = args.toleranceMs === undefined ? 80 : requireNumber(args.toleranceMs, "toleranceMs", 0, 500);
  const audio = normalizeAudioSignals(args.audioSignals);
  const beats = [...new Set(audio.beatMarkersSec)].sort((a, b) => a - b);
  const { cues, source } = normalizeTranscript(args.transcript, project);
  const words = cues.flatMap((cue) => (cue.words ?? []).map((w) => ({ ...w, cueId: cue.cueId })));
  if (!words.length) {
    return {
      plan: null, safe: true, transcriptSource: source,
      note: "No word timestamps supplied, so highlight times were not estimated. Supply transcript cues with words:[{text,startSec,endSec}] (local Whisper word timings) plus audioSignals.beatMarkersSec.",
    };
  }
  if (words.length > 500) throw new KiruError(`Caption beat-highlight supports at most 500 words per call; got ${words.length}. Split the range.`);
  const geom = timelineGeometry(project);
  const onlyClip = args.clipId === undefined ? null : findClip(project, args.clipId)[1];
  const highlights = words.map((word) => {
    let nearest: number | null = null;
    for (const beat of beats) {
      if (nearest === null || Math.abs(beat - word.startSec) < Math.abs(nearest - word.startSec)) nearest = beat;
    }
    const deltaMs = nearest === null ? null : Math.round((nearest - word.startSec) * 1000);
    const snapped = deltaMs !== null && Math.abs(deltaMs) <= toleranceMs;
    return {
      text: word.text, wordStartSec: word.startSec, wordEndSec: word.endSec,
      highlightAtSec: snapped ? nearest! : word.startSec,
      beatSec: snapped ? nearest : null, deltaMs: snapped ? deltaMs : null, snapped,
    };
  });
  // Build per-clip word cues in clip-output seconds.
  const perClip = new Map<string, { clip: JsonObject; start: number; cues: JsonObject[] }>();
  const skipped: JsonObject[] = [];
  highlights.forEach((h, i) => {
    const index = (project.clips as JsonObject[]).findIndex((clip, ci) =>
      h.highlightAtSec >= geom.starts[ci] && h.highlightAtSec < geom.starts[ci] + geom.durations[ci]);
    if (index < 0) { skipped.push({ text: h.text, highlightAtSec: h.highlightAtSec, reason: "outside timeline" }); return; }
    const clip = (project.clips as JsonObject[])[index];
    if (onlyClip && clip.id !== onlyClip.id) { skipped.push({ text: h.text, highlightAtSec: h.highlightAtSec, reason: `not in clip ${onlyClip.id}` }); return; }
    const clipStart = geom.starts[index];
    const nextStart = i + 1 < highlights.length ? highlights[i + 1].highlightAtSec : h.wordEndSec;
    const start = round3(h.highlightAtSec - clipStart);
    const end = round3(Math.min(geom.durations[index],
      Math.min(Math.max(h.wordEndSec, h.highlightAtSec + 0.25), nextStart, h.highlightAtSec + 0.6) - clipStart));
    if (end <= start) { skipped.push({ text: h.text, highlightAtSec: h.highlightAtSec, reason: "no room before next word/clip end" }); return; }
    if (h.text.length > 42) { skipped.push({ text: h.text, highlightAtSec: h.highlightAtSec, reason: "word exceeds 42-char cue limit" }); return; }
    const entry = perClip.get(clip.id) ?? { clip, start: clipStart, cues: [] };
    entry.cues.push({ start, end, text: h.text });
    perClip.set(clip.id, entry);
  });
  if (!perClip.size) {
    return { plan: null, safe: true, wordCount: words.length, skipped, note: "No word highlights landed inside the timeline clips, so no caption plan was built." };
  }
  const operations: JsonObject[] = [];
  for (const { clip, cues: wordCues } of perClip.values()) {
    operations.push({
      op: "patch_clip", clipId: clip.id,
      patch: { autoCaptions: wordCues, captionAnim: "pop", captionText: "", captionStart: 0, captionEnd: 0 },
      reason: "Word-at-a-time kinetic captions, highlight starts snapped to supplied beats where within tolerance.",
    });
  }
  const snappedCount = highlights.filter((h) => h.snapped).length;
  const plan = {
    title: "Caption beat-highlight",
    rationale: `${words.length} word highlights; ${snappedCount} snapped to supplied beats within ${toleranceMs}ms, the rest keep measured word starts. Word-at-a-time pop captions replace existing auto captions on touched clips.`,
    operations,
  };
  const full = args.responseMode === "full";
  return planResult(project, args, {
    plan, safe: true, wordCount: words.length, snappedCount,
    snappedPercent: Math.round((snappedCount / words.length) * 100),
    toleranceMs, clipsTouched: [...perClip.keys()], skipped,
    ...(full ? { highlights } : {}),
    note: beats.length
      ? "Beats and word timings are supplied measurements. Per-word highlight colour is not a clip-model field; this uses word-at-a-time pop cues, which the existing caption renderer can show."
      : "No beats supplied: highlights keep measured word starts (no snapping invented).",
  });
}

// ---------------------------------------------------------------------------
// 6. Effect schema catalogue (kiru_list_effects / kiru_effect_schema /
//    kiru_apply_effects). One schema drives discovery, validation, presets.
//    Only effects the project model can store are applyable; shader-only
//    effects from the Effects Lab prototype are listed and labelled.
// ---------------------------------------------------------------------------

export interface EffectParam {
  key: string; label: string; type: "float" | "choice" | "color" | "bool";
  min?: number; max?: number; step?: number; default?: unknown; unit?: string;
  choices?: string[]; animatable: boolean; hint?: string;
}
export interface EffectDef {
  id: string; name: string; category: string; kind: "effect" | "transition";
  tags: string[]; applyable: boolean; backend: string; params: EffectParam[];
  // Maps validated params to a patch_clip patch. Absent = not applyable.
  toPatch?: (params: Record<string, any>) => JsonObject;
}

const num = (key: string, label: string, min: number, max: number, def: number, unit?: string, hint?: string): EffectParam =>
  ({ key, label, type: "float", min, max, step: 1, default: def, ...(unit ? { unit } : {}), animatable: false, ...(hint ? { hint } : {}) });
const choice = (key: string, label: string, choices: readonly string[], def: string): EffectParam =>
  ({ key, label, type: "choice", choices: [...choices], default: def, animatable: false });

export const EFFECTS: EffectDef[] = [
  {
    id: "filter", name: "Filter look", category: "colour", kind: "effect",
    tags: ["anime", "look", "grade"], applyable: true, backend: "clip.filter",
    params: [choice("filter", "Filter", FILTERS, "VIVID")],
    toPatch: (p) => ({ filter: p.filter }),
  },
  {
    id: "grade", name: "Colour grade", category: "colour", kind: "effect",
    tags: ["eq", "exposure", "contrast"], applyable: true, backend: "clip.col*",
    params: [
      num("exposure", "Exposure", -100, 100, 0), num("contrast", "Contrast", -100, 100, 0),
      num("saturation", "Saturation", -100, 100, 0), num("temp", "Temperature", -100, 100, 0, undefined, "positive = warmer (assumed)"),
      num("tint", "Tint", -100, 100, 0),
    ],
    toPatch: (p) => ({
      colExposure: p.exposure, colContrast: p.contrast, colSaturation: p.saturation,
      colTemp: p.temp, colTint: p.tint,
    }),
  },
  {
    id: "anime-grade", name: "Anime grade (approx)", category: "colour", kind: "effect",
    tags: ["anime", "vivid", "punch"], applyable: true,
    backend: "approximation of the Effects Lab shader via filter+grade; not the shader itself",
    params: [num("amount", "Amount", 0, 100, 60, "%", "scales saturation/contrast lift")],
    toPatch: (p) => ({
      filter: "VIVID",
      colSaturation: Math.round(25 * p.amount / 100),
      colContrast: Math.round(15 * p.amount / 100),
      colExposure: Math.round(5 * p.amount / 100),
    }),
  },
  {
    id: "overlay", name: "Overlay", category: "overlay", kind: "effect",
    tags: ["fire", "particles", "lightleak"], applyable: true, backend: "clip.overlay",
    params: [choice("overlay", "Overlay", OVERLAYS.filter(Boolean), "particles")],
    toPatch: (p) => ({ overlay: p.overlay }),
  },
  {
    id: "transform", name: "Transform", category: "transform", kind: "effect",
    tags: ["scale", "punch-in", "rotation"], applyable: true,
    backend: "clip scale/rotation/position (static; scale/opacity keyframes do not exist yet)",
    params: [
      num("scale", "Scale", 50, 200, 100, "%", "118 = classic punch-in"),
      num("rotation", "Rotation", -180, 180, 0, "deg"),
      num("posX", "Position X", -50, 50, 0, "%"), num("posY", "Position Y", -50, 50, 0, "%"),
    ],
    toPatch: (p) => ({ scaleX: p.scale, scaleY: p.scale, rotation: p.rotation, posX: p.posX, posY: p.posY }),
  },
  {
    id: "speed", name: "Speed", category: "time", kind: "effect",
    tags: ["slow-mo", "fast"], applyable: true, backend: "clip.speed (constant; use kiru_beat_plan for ramps)",
    params: [{ key: "speed", label: "Speed", type: "float", min: 0.25, max: 4, step: 0.05, default: 1, unit: "x", animatable: false }],
    toPatch: (p) => ({ speed: p.speed }),
  },
  {
    id: "caption-style", name: "Caption style", category: "captions", kind: "effect",
    tags: ["kinetic", "pop"], applyable: true, backend: "clip.captionAnim/captionPosition",
    params: [
      choice("anim", "Animation", CAPTION_ANIMS, "pop"),
      choice("position", "Position", ["top", "bottom"], "bottom"),
    ],
    toPatch: (p) => ({ captionAnim: p.anim, captionPosition: p.position }),
  },
  {
    id: "chroma-key", name: "Chroma key", category: "keying", kind: "effect",
    tags: ["green-screen"], applyable: true, backend: "clip.chromaKey",
    params: [
      { key: "color", label: "Key colour", type: "color", default: "#00FF00", animatable: false },
      { key: "similarity", label: "Similarity", type: "float", min: 0, max: 1, step: 0.01, default: 0.3, animatable: false },
      { key: "blend", label: "Blend", type: "float", min: 0, max: 1, step: 0.01, default: 0.1, animatable: false },
      { key: "edgeSoftness", label: "Edge softness", type: "float", min: 0, max: 3, step: 0.1, default: 0.5, animatable: false },
    ],
    toPatch: (p) => ({ chromaKey: { color: p.color, similarity: p.similarity, blend: p.blend, edgeSoftness: p.edgeSoftness } }),
  },
  {
    id: "mask", name: "Mask", category: "keying", kind: "effect",
    tags: ["rect", "circle"], applyable: true, backend: "clip.mask",
    params: [
      choice("shape", "Shape", ["rect", "circle"], "rect"),
      num("x", "X", 0, 100, 10, "%"), num("y", "Y", 0, 100, 10, "%"),
      num("w", "Width", 0, 100, 80, "%"), num("h", "Height", 0, 100, 80, "%"),
      num("feather", "Feather", 0, 50, 5, "%"),
    ],
    toPatch: (p) => ({ mask: { shape: p.shape, x: p.x, y: p.y, w: p.w, h: p.h, feather: p.feather } }),
  },
  {
    id: "transition", name: "Transition in", category: "transition", kind: "transition",
    tags: ["fade", "dissolve", "wipe", "zoom", "blur"], applyable: true, backend: "clip.transitionIn",
    params: [
      choice("type", "Type", TRANSITIONS, "dissolve"),
      { key: "durationSec", label: "Duration", type: "float", min: 0.2, max: 1.5, step: 0.05, default: 0.5, unit: "s", animatable: false },
    ],
    toPatch: (p) => ({ transitionIn: { type: p.type, durationSec: p.durationSec } }),
  },
  // Shader effects proven in explorers/effects — no project-model field yet.
  ...([
    ["glitch", "Glitch", "distort", ["anime", "beat", "rgb"],
      [{ key: "amount", label: "Slice shift", type: "float", min: 0, max: 0.12, step: 0.002, default: 0.018, unit: "uv", animatable: true, hint: "0.01 subtle, 0.04 heavy" }]],
    ["rgb-split", "RGB split", "distort", ["anime", "beat"],
      [{ key: "amount", label: "Split", type: "float", min: 0, max: 0.05, step: 0.001, default: 0.008, unit: "uv", animatable: true }]],
    ["glow", "Glow", "light", ["bloom", "anime"],
      [{ key: "amount", label: "Glow amount", type: "float", min: 0, max: 1, step: 0.05, default: 0.55, animatable: true }]],
    ["zoom-blur", "Zoom blur", "blur", ["punch", "transition"],
      [{ key: "amount", label: "Blur amount", type: "float", min: 0, max: 1, step: 0.05, default: 0.4, animatable: true }]],
    ["film-grain", "Film grain", "texture", ["vintage"],
      [{ key: "amount", label: "Grain amount", type: "float", min: 0, max: 1, step: 0.05, default: 0.3, animatable: true }]],
  ] as const).map(([id, name, category, tags, params]): EffectDef => ({
    id, name, category, kind: "effect", tags: [...tags], applyable: false,
    backend: "Effects Lab WebGL prototype only; no clip-model field yet — local renderer work, cannot apply remotely",
    params: params as unknown as EffectParam[],
  })),
];

export function listEffects(args: JsonObject): JsonObject {
  const category = typeof args.category === "string" ? args.category : null;
  const tag = typeof args.tag === "string" ? args.tag : null;
  const applyableOnly = args.applyableOnly === true;
  const rows = EFFECTS
    .filter((e) => !category || e.category === category)
    .filter((e) => !tag || e.tags.includes(tag))
    .filter((e) => !applyableOnly || e.applyable)
    .map((e) => ({ id: e.id, name: e.name, category: e.category, kind: e.kind, applyable: e.applyable, tags: e.tags }));
  return {
    effects: rows, count: rows.length,
    note: "Call kiru_effect_schema {id} for legal params/ranges before kiru_apply_effects. applyable:false = prototype/local only, labelled not faked.",
  };
}

export function effectSchema(args: JsonObject): JsonObject {
  const id = String(args.id ?? "");
  const def = EFFECTS.find((e) => e.id === id);
  if (!def) throw new KiruError(`Unknown effect id ${JSON.stringify(id)}. Legal ids: ${EFFECTS.map((e) => e.id).join(", ")}.`);
  const { toPatch, ...schema } = def;
  return { ...schema, version: 1 };
}

function validateEffectParams(def: EffectDef, raw: unknown): Record<string, any> {
  const input = raw === undefined ? {} : raw;
  if (!isRecord(input)) throw new KiruError(`Effect ${def.id}: params must be an object. Call kiru_effect_schema {id:"${def.id}"}.`);
  const known = new Map(def.params.map((p) => [p.key, p]));
  for (const key of Object.keys(input)) {
    if (!known.has(key)) throw new KiruError(`Effect ${def.id} has no param ${JSON.stringify(key)}. Legal params: ${[...known.keys()].join(", ")}.`);
  }
  const out: Record<string, any> = {};
  for (const param of def.params) {
    const value = input[param.key] === undefined ? param.default : input[param.key];
    if (param.type === "float") {
      if (!isNumber(value) || value < (param.min ?? -Infinity) || value > (param.max ?? Infinity)) {
        throw new KiruError(`Effect ${def.id} param ${param.key} must be a number from ${param.min} to ${param.max}${param.unit ? ` ${param.unit}` : ""}; got ${JSON.stringify(value)}.`);
      }
      out[param.key] = value;
    } else if (param.type === "choice") {
      if (typeof value !== "string" || !param.choices!.includes(value)) {
        throw new KiruError(`Effect ${def.id} param ${param.key} must be one of ${param.choices!.join(", ")}; got ${JSON.stringify(value)}.`);
      }
      out[param.key] = value;
    } else if (param.type === "color") {
      if (typeof value !== "string" || !/^#[0-9a-fA-F]{6}$/.test(value)) {
        throw new KiruError(`Effect ${def.id} param ${param.key} must be #RRGGBB; got ${JSON.stringify(value)}.`);
      }
      out[param.key] = value;
    } else {
      if (typeof value !== "boolean") throw new KiruError(`Effect ${def.id} param ${param.key} must be true or false.`);
      out[param.key] = value;
    }
  }
  return out;
}

export function applyEffectsPlan(args: JsonObject, project: JsonObject): JsonObject {
  const [index, clip] = findClip(project, args.clipId);
  const stackRaw = args.stack;
  if (!Array.isArray(stackRaw) || !stackRaw.length || stackRaw.length > 20) {
    throw new KiruError("stack must be an array of 1..20 {effect, params?}. Call kiru_list_effects first.");
  }
  const patch: JsonObject = {};
  const applied: JsonObject[] = [];
  const overwritten: string[] = [];
  for (const [i, item] of stackRaw.entries()) {
    if (!isRecord(item) || typeof item.effect !== "string") {
      throw new KiruError(`stack[${i}] must be {effect:"grade", params:{...}}. Call kiru_list_effects.`);
    }
    const def = EFFECTS.find((e) => e.id === item.effect);
    if (!def) throw new KiruError(`Unknown effect id ${JSON.stringify(item.effect)}. Legal ids: ${EFFECTS.map((e) => e.id).join(", ")}.`);
    if (!def.applyable || !def.toPatch) {
      throw new KiruError(`Effect ${def.id} is not applyable remotely: ${def.backend}. Nearest applyable options: filter, grade, anime-grade, overlay, transform.`);
    }
    if (def.kind === "transition" && index === 0) {
      throw new KiruError("Transition cannot apply to the first clip (no previous clip). Pick a later clipId.");
    }
    const params = validateEffectParams(def, item.params);
    const piece = def.toPatch(params);
    for (const field of Object.keys(piece)) if (field in patch) overwritten.push(field);
    Object.assign(patch, piece);
    applied.push({ effect: def.id, params });
  }
  if (args.transition !== undefined) {
    if (!isRecord(args.transition)) throw new KiruError("transition must be {type, durationSec} or use stack effect \"transition\".");
    const def = EFFECTS.find((e) => e.id === "transition")!;
    if (index === 0) throw new KiruError("Transition cannot apply to the first clip (no previous clip).");
    Object.assign(patch, def.toPatch!(validateEffectParams(def, args.transition)));
    applied.push({ effect: "transition", params: args.transition });
  }
  const plan = {
    title: "Apply effects",
    rationale: `Apply ${applied.map((a) => a.effect).join(" + ")} to clip ${clip.id}, validated against the effect schema.`,
    operations: [{ op: "patch_clip", clipId: clip.id, patch, reason: "Schema-validated effect stack." }],
  };
  return planResult(project, args, {
    plan, safe: true, clipId: clip.id, applied, patch,
    ...(overwritten.length ? { warning: `Later stack entries overwrote fields: ${[...new Set(overwritten)].join(", ")}.` } : {}),
  });
}

// ---------------------------------------------------------------------------
// 7. Motion easing presets (kiru_motion_easing)
// ---------------------------------------------------------------------------

export const EASING_PRESETS = {
  linear: { bezier: [0, 0, 1, 1], use: "constant speed", modelEasing: "linear" },
  smooth: { bezier: [0.42, 0, 0.58, 1], use: "gentle ease both ways", modelEasing: "smooth" },
  "ease-in": { bezier: [0.42, 0, 1, 1], use: "accelerate out", modelEasing: "ease-in" },
  "ease-out": { bezier: [0, 0, 0.58, 1], use: "decelerate in", modelEasing: "ease-out" },
  "fast-out-snap": { bezier: [0.16, 1, 0.3, 1], use: "zoom reveals, text pop", modelEasing: "fast-start" },
  "s-curve": { bezier: [0.65, 0, 0.35, 1], use: "pans, velocity ramps", modelEasing: "smooth" },
  overshoot: { bezier: [0.34, 1.56, 0.64, 1], use: "bouncy text, icons (y>1)", modelEasing: "fast-start" },
  anticipation: { bezier: [0.36, -0.28, 0.64, 1], use: "pull-back, then exit (y<0)", modelEasing: "ease-in" },
} as const;
export type EasingPreset = keyof typeof EASING_PRESETS;

export function evalCubicBezier(bezier: readonly number[], u: number): number {
  const [x1, y1, x2, y2] = bezier;
  const x = clamp(u, 0, 1);
  let lo = 0, hi = 1;
  for (let i = 0; i < 48; i++) {
    const t = (lo + hi) / 2;
    const bx = 3 * (1 - t) ** 2 * t * x1 + 3 * (1 - t) * t * t * x2 + t ** 3;
    if (bx < x) lo = t; else hi = t;
  }
  const t = (lo + hi) / 2;
  return 3 * (1 - t) ** 2 * t * y1 + 3 * (1 - t) * t * t * y2 + t ** 3;
}

// Quadratic control point approximating a cubic (0,0)-(1,1) bézier.
function quadraticApprox(bezier: readonly number[]): { cx: number; cy: number } {
  const [x1, y1, x2, y2] = bezier;
  return {
    cx: round3(clamp((3 * (x1 + x2) - 1) / 4, 0, 1)),
    cy: round3((3 * (y1 + y2) - 1) / 4),
  };
}

export function easingCatalogue(): JsonObject {
  return {
    presets: Object.entries(EASING_PRESETS).map(([id, p]) => ({
      id, bezier: p.bezier, use: p.use, modelEasing: p.modelEasing,
      representableExactly: p.bezier[1] >= 0 && p.bezier[1] <= 1 && p.bezier[3] >= 0 && p.bezier[3] <= 1,
      samples: [0.1, 0.25, 0.5, 0.75].map((u) => round3(evalCubicBezier(p.bezier, u))),
    })),
    note: "samples = eased progress at 10/25/50/75% time. Overshoot exceeds 1 and anticipation dips below 0; the clip model stores quadratic easing (cx,cy documented 0..1), so those two apply as labelled approximations until cubic-bézier lands in the model.",
  };
}

export function easingApplyPlan(args: JsonObject, project: JsonObject): JsonObject {
  const [, clip] = findClip(project, args.clipId);
  const presetId = String(args.preset ?? "");
  if (!(presetId in EASING_PRESETS)) {
    throw new KiruError(`preset must be one of ${Object.keys(EASING_PRESETS).join(", ")}; got ${JSON.stringify(presetId)}. Call kiru_motion_easing {action:"catalogue"}.`);
  }
  const preset = EASING_PRESETS[presetId as EasingPreset];
  const target = String(args.target ?? "motion");
  if (!["motion", "speed"].includes(target)) throw new KiruError("target must be motion (x/y keyframes) or speed (speed keyframes).");
  const field = target === "motion" ? "keyframes" : "speedKeyframes";
  const existing = Array.isArray(clip[field]) ? clip[field] : [];
  if (!existing.length) {
    return {
      plan: null, safe: true, clipId: clip.id, preset: presetId,
      note: `Clip has no ${target} keyframes to ease, so no plan was built. Add keyframes first (patch_clip ${field}), then apply a preset.`,
    };
  }
  const mode = String(args.mode ?? "model");
  if (!["model", "custom-quadratic"].includes(mode)) throw new KiruError("mode must be model (nearest built-in easing) or custom-quadratic (cx,cy approximation, motion only).");
  if (mode === "custom-quadratic" && target === "speed") {
    throw new KiruError("Speed keyframes do not accept custom easing in the model; use mode model for target speed.");
  }
  const approx = quadraticApprox(preset.bezier);
  const segment = args.segmentIndex === undefined ? null : requireNumber(args.segmentIndex, "segmentIndex", 0);
  if (segment !== null && (!Number.isInteger(segment) || segment >= existing.length)) {
    throw new KiruError(`segmentIndex must be an integer from 0 to ${existing.length - 1} (keyframe whose outgoing segment is eased).`);
  }
  const keyframes = existing.map((k: JsonObject, i: number) => {
    if (segment !== null && i !== segment) return { ...k };
    if (mode === "custom-quadratic") return { ...k, easing: "custom", cx: approx.cx, cy: approx.cy };
    const { cx, cy, ...rest } = k;
    return { ...rest, easing: preset.modelEasing };
  });
  const exact = preset.bezier[1] >= 0 && preset.bezier[1] <= 1 && preset.bezier[3] >= 0 && preset.bezier[3] <= 1;
  const plan = {
    title: `Easing preset: ${presetId}`,
    rationale: `Apply ${presetId} (${preset.use}) to ${segment === null ? "all" : `segment ${segment}`} ${target} keyframes on clip ${clip.id}.`,
    operations: [{ op: "patch_clip", clipId: clip.id, patch: { [field]: keyframes }, reason: `Named easing preset ${presetId}.` }],
  };
  return planResult(project, args, {
    plan, safe: true, clipId: clip.id, preset: presetId, bezier: preset.bezier,
    appliedAs: mode === "custom-quadratic" ? { easing: "custom", ...approx } : { easing: preset.modelEasing },
    modelLimit: exact
      ? "Preset is within the model's easing range; stored easing is the nearest built-in, exact cubic points kept in this response/recipe."
      : `${presetId} needs cubic-bézier y outside [0,1], which the clip model cannot store exactly yet. Applied as a labelled approximation; exact points: [${preset.bezier.join(", ")}]. Local GUI may clamp cy to 0..1 — verify in preview.`,
  });
}

// ---------------------------------------------------------------------------
// 5. Edit Recipes (kiru_recipe): shareable look+motion+caption+beat JSON.
//    Stateless: validate / apply-plan (dry-run diff) / export from a clip.
// ---------------------------------------------------------------------------

const RECIPE_LOOK_FIELDS: Record<string, [number, number]> = {
  colExposure: [-100, 100], colContrast: [-100, 100], colSaturation: [-100, 100],
  colTemp: [-100, 100], colTint: [-100, 100],
  scaleX: [50, 200], scaleY: [50, 200], rotation: [-180, 180], posX: [-50, 50], posY: [-50, 50],
  speed: [0.25, 4],
};

export function validateRecipe(input: unknown): { recipe: JsonObject; warnings: string[]; bytes: number } {
  if (!isRecord(input)) throw new KiruError("recipe must be an object: {kiruRecipe:1, name, look?, motion?, caption?, beatShape?}.");
  if (input.kiruRecipe !== 1) throw new KiruError(`recipe.kiruRecipe must be 1; got ${JSON.stringify(input.kiruRecipe)}.`);
  if (typeof input.name !== "string" || !input.name.trim() || input.name.length > 80) {
    throw new KiruError("recipe.name must be a non-empty string up to 80 chars.");
  }
  const warnings: string[] = [];
  const recipe: JsonObject = { kiruRecipe: 1, name: input.name.trim() };
  for (const key of Object.keys(input)) {
    if (!["kiruRecipe", "name", "look", "motion", "caption", "beatShape"].includes(key)) {
      warnings.push(`Unknown field ${JSON.stringify(key)} stripped (forward-compat).`);
    }
  }
  if (input.look !== undefined) {
    if (!isRecord(input.look)) throw new KiruError("recipe.look must be an object of clip look fields.");
    const look: JsonObject = {};
    for (const [field, value] of Object.entries(input.look)) {
      if (field in RECIPE_LOOK_FIELDS) {
        const [lo, hi] = RECIPE_LOOK_FIELDS[field];
        look[field] = requireNumber(value, `recipe.look.${field}`, lo, hi);
      } else if (field === "filter") {
        if (value !== "" && !(FILTERS as readonly string[]).includes(value as string)) throw new KiruError(`recipe.look.filter must be one of ${FILTERS.join(", ")} or empty.`);
        look.filter = value;
      } else if (field === "preset") {
        if (!(PRESETS as readonly string[]).includes(value as string)) throw new KiruError(`recipe.look.preset must be one of ${PRESETS.join(", ")}.`);
        look.preset = value;
      } else if (field === "overlay") {
        if (!(OVERLAYS as readonly string[]).includes(value as string)) throw new KiruError(`recipe.look.overlay must be one of ${OVERLAYS.map((x) => JSON.stringify(x)).join(", ")}.`);
        look.overlay = value;
      } else if (field === "transitionIn") {
        if (value === null) look.transitionIn = null;
        else if (isRecord(value) && (TRANSITIONS as readonly string[]).includes(value.type)) {
          look.transitionIn = { type: value.type, durationSec: requireNumber(value.durationSec ?? 0.5, "recipe.look.transitionIn.durationSec", 0.2, 1.5) };
        } else throw new KiruError(`recipe.look.transitionIn.type must be one of ${TRANSITIONS.join(", ")}, or null.`);
      } else {
        warnings.push(`Unknown look field ${JSON.stringify(field)} stripped.`);
      }
    }
    if (Object.keys(look).length) recipe.look = look;
  }
  if (input.motion !== undefined) {
    if (!isRecord(input.motion)) throw new KiruError("recipe.motion must be {easingPreset} or {bezier:[x1,y1,x2,y2]}.");
    const motion: JsonObject = {};
    if (input.motion.easingPreset !== undefined) {
      if (!(String(input.motion.easingPreset) in EASING_PRESETS)) {
        throw new KiruError(`recipe.motion.easingPreset must be one of ${Object.keys(EASING_PRESETS).join(", ")}.`);
      }
      motion.easingPreset = input.motion.easingPreset;
    }
    if (input.motion.bezier !== undefined) {
      const b = input.motion.bezier;
      if (!Array.isArray(b) || b.length !== 4 || !b.every((v) => isNumber(v))) {
        throw new KiruError("recipe.motion.bezier must be [x1,y1,x2,y2] numbers (x in 0..1, y may overshoot).");
      }
      if (b[0] < 0 || b[0] > 1 || b[2] < 0 || b[2] > 1) throw new KiruError("recipe.motion.bezier x1/x2 must be from 0 to 1 (y may exceed).");
      motion.bezier = b;
      if (b[1] < 0 || b[1] > 1 || b[3] < 0 || b[3] > 1) {
        warnings.push("Bezier y outside [0,1]: exact curve kept in recipe; applying uses a labelled approximation until the clip model stores cubic-bézier.");
      }
    }
    if (!Object.keys(motion).length) warnings.push("recipe.motion had no easingPreset/bezier; dropped.");
    else recipe.motion = motion;
  }
  if (input.caption !== undefined) {
    if (!isRecord(input.caption)) throw new KiruError("recipe.caption must be {anim, position}.");
    const caption: JsonObject = {};
    if (input.caption.anim !== undefined) {
      if (!(CAPTION_ANIMS as readonly string[]).includes(input.caption.anim as string)) throw new KiruError(`recipe.caption.anim must be one of ${CAPTION_ANIMS.join(", ")}.`);
      caption.anim = input.caption.anim;
    }
    if (input.caption.position !== undefined) {
      if (!["top", "bottom"].includes(input.caption.position as string)) throw new KiruError("recipe.caption.position must be top or bottom.");
      caption.position = input.caption.position;
    }
    if (Object.keys(caption).length) recipe.caption = caption;
  }
  if (input.beatShape !== undefined) {
    if (!(String(input.beatShape) in VELOCITY_SHAPES)) {
      throw new KiruError(`recipe.beatShape must be one of ${Object.keys(VELOCITY_SHAPES).join(", ")}.`);
    }
    recipe.beatShape = input.beatShape;
  }
  if (!recipe.look && !recipe.motion && !recipe.caption && !recipe.beatShape) {
    throw new KiruError("Recipe is empty: include at least one of look, motion, caption, beatShape.");
  }
  const bytes = Buffer.byteLength(JSON.stringify(recipe), "utf8");
  if (bytes > 5120) warnings.push(`Recipe is ${bytes} bytes; shareable recipes should stay under 5120.`);
  return { recipe, warnings, bytes };
}

export function recipeExport(args: JsonObject, project: JsonObject): JsonObject {
  const [, clip] = findClip(project, args.clipId);
  const look: JsonObject = {};
  for (const field of [...Object.keys(RECIPE_LOOK_FIELDS), "filter", "preset", "overlay"]) {
    if (clip[field] !== undefined) look[field] = clip[field];
  }
  if (clip.transitionIn) look.transitionIn = clip.transitionIn;
  const raw: JsonObject = {
    kiruRecipe: 1,
    name: typeof args.name === "string" && args.name.trim() ? args.name.trim() : `${clip.label ?? clip.id} look`,
    look,
    caption: { anim: clip.captionAnim ?? "none", position: clip.captionPosition ?? "bottom" },
  };
  const { recipe, warnings, bytes } = validateRecipe(raw);
  return {
    recipe, bytes, warnings, exportedFromClipId: clip.id,
    note: "Motion/beat shape are not extracted (keyframes are clip-specific); add motion.easingPreset/beatShape by name to make the recipe portable.",
  };
}

export function recipeApplyPlan(args: JsonObject, project: JsonObject): JsonObject {
  const { recipe, warnings } = validateRecipe(args.recipe);
  const clipIds: string[] = Array.isArray(args.clipIds) && args.clipIds.length
    ? args.clipIds.map(String)
    : (project.clips as JsonObject[]).map((c) => String(c.id));
  if (!clipIds.length) return { plan: null, safe: true, recipe, warnings, note: "No clips to apply the recipe to." };
  const operations: JsonObject[] = [];
  const notes: string[] = [...warnings];
  for (const clipId of clipIds) {
    const [index, clip] = findClip(project, clipId);
    const patch: JsonObject = { ...(recipe.look ?? {}) };
    if (index === 0 && patch.transitionIn) {
      delete patch.transitionIn;
      notes.push(`transitionIn skipped on first clip ${clipId}.`);
    }
    if (recipe.caption?.anim) patch.captionAnim = recipe.caption.anim;
    if (recipe.caption?.position) patch.captionPosition = recipe.caption.position;
    if (Object.keys(patch).length) {
      operations.push({ op: "patch_clip", clipId, patch, reason: `Recipe "${recipe.name}" look/caption.` });
    }
    if (recipe.motion?.easingPreset) {
      const eased = easingApplyPlan({ clipId, preset: recipe.motion.easingPreset, target: "motion" }, project);
      if (eased.plan) operations.push(...eased.plan.operations);
      else notes.push(`Motion easing skipped on ${clipId}: no motion keyframes.`);
    } else if (recipe.motion?.bezier) {
      notes.push(`Exact bezier on ${clipId} kept in recipe only; apply via easingPreset name for a model approximation.`);
    }
    if (recipe.beatShape) {
      if (args.audioSignals !== undefined) {
        const velocity = beatVelocityPlan({ clipId, shape: recipe.beatShape, audioSignals: args.audioSignals }, project);
        if (velocity.plan) operations.push(...velocity.plan.operations);
        else notes.push(`Beat shape skipped on ${clipId}: no supplied beat inside clip.`);
      } else {
        notes.push(`Beat shape ${recipe.beatShape} on ${clipId} needs audioSignals.beatMarkersSec; skipped, not invented.`);
      }
    }
    void clip;
  }
  if (!operations.length) return { plan: null, safe: true, recipe, warnings: notes, note: "Recipe produced no operations for these clips." };
  const plan = {
    title: `Recipe: ${recipe.name}`,
    rationale: `Apply recipe "${recipe.name}" to ${clipIds.length} clip(s): look/caption patch${recipe.motion ? " + easing" : ""}${recipe.beatShape ? " + beat shape" : ""}.`,
    operations,
  };
  return planResult(project, args, {
    plan, safe: true, recipe, clipIds, warnings: notes,
    note: "Dry-run diff included; apply=true commits into a new stateToken.",
  });
}
