import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { deflateRawSync, inflateRawSync } from "node:zlib";

export type JsonObject = Record<string, any>;

export class KiruError extends Error {}

export const FPS = 30;
export const MAX_CUE_CHARS = 42;
export const PRESETS = ["SHONEN", "CYBER", "SLICE OF LIFE", "DARK"] as const;
export const FILTERS = [...PRESETS, "VIVID", "MONO", "WARM", "COOL", "VINTAGE", "NOIR", "NEON", "PASTEL"] as const;
export const OVERLAYS = ["", "fire", "particles", "explosion", "lightleak"] as const;
export const SFX = ["", "hit", "woosh1", "fastwoosh"] as const;
export const TRANSITIONS = ["fade", "dissolve", "wipe", "zoom", "blur"] as const;
export const CAPTION_ANIMS = ["none", "pop", "slide", "typewriter", "fade"] as const;
export const EASINGS = ["linear", "ease-in", "ease-out", "smooth", "fast-start", "slow-end", "custom"] as const;
export const SPEED_EASINGS = EASINGS.slice(0, -1);
export const SHOT_LOOKS = ["pan", "push", "beat", "moody", "golden", "caption-pop"] as const;
export const TEMPLATES = ["anime-beat-cut", "talking-head", "travel"] as const;
const PALETTE = ["#FF6B2C", "#FFD23F", "#A3E635", "#4ADE80", "#2DD4BF", "#38BDF8", "#5B8CFF", "#B07CFF", "#F472B6", "#FF4D4D"];

export const LIMITS = {
  requestBytes: 1_000_000,
  stateTokenChars: 950_000,
  projectBytes: 500_000,
  operations: 200,
  binItems: 500,
  clips: 500,
  audioClips: 500,
  cues: 2_000,
  shots: 500,
  frames: 12,
  frameBase64Chars: 180_000,
  totalFrameBase64Chars: 700_000,
  historyEntries: 10,
  checkpoints: 10,
  historyProjectBytes: 750_000,
  statePayloadBytes: 2_500_000,
  labelChars: 200,
} as const;

export type ResponseMode = "compact" | "full";
export interface StateResultOptions {
  responseMode?: ResponseMode;
  includeProject?: boolean;
  includeTimeline?: boolean;
}

export function isRecord(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
export function isNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}
export function requireNumber(value: unknown, field: string, min?: number, max?: number): number {
  if (!isNumber(value)) throw new KiruError(`${field} must be a finite number; got ${JSON.stringify(value)}.`);
  if (min !== undefined && value < min) throw new KiruError(`${field} must be >= ${min}; got ${value}.`);
  if (max !== undefined && value > max) throw new KiruError(`${field} must be <= ${max}; got ${value}.`);
  return value;
}
export function optionalNumber(value: unknown, field: string, fallback: number, min?: number, max?: number): number {
  return value === undefined || value === null ? fallback : requireNumber(value, field, min, max);
}
export const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
export const round3 = (v: number) => Math.round((v + Number.EPSILON) * 1000) / 1000;
export const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (isRecord(value)) return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(",")}}`;
  return JSON.stringify(value) ?? "null";
}
export function hashJson(value: unknown): string {
  return createHash("sha256").update(canonical(value)).digest("hex");
}
export function projectHash(project: JsonObject): string { return hashJson(project); }
export function timecode(seconds: number, fps = FPS): string {
  const safeFps = Math.max(1, Math.trunc(fps || FPS));
  const frames = Math.max(0, Math.floor(Math.max(0, seconds) * safeFps + 1e-6));
  const ff = frames % safeFps;
  const totalSeconds = Math.floor(frames / safeFps);
  return `${String(Math.floor(totalSeconds / 60)).padStart(2, "0")}:${String(totalSeconds % 60).padStart(2, "0")}:${String(ff).padStart(2, "0")}`;
}
export function timeRef(seconds: number, fps = FPS) {
  const safe = Math.max(0, seconds);
  return { seconds: round3(safe), timecode: timecode(safe, fps), frame: Math.round(safe * Math.max(1, fps)), fps };
}

export function emptyProject(title = "Untitled KIRU project"): JsonObject {
  return {
    title: title.trim() || "Untitled KIRU project",
    fps: FPS,
    width: 1280,
    height: 720,
    aspect: "16:9",
    bin: [],
    clips: [],
    audioClips: [],
    hiddenTracks: {},
  };
}

export function normalizeProject(input: unknown): JsonObject {
  if (!isRecord(input)) throw new KiruError("Project must be a JSON object. Call kiru_create_project for a clean empty project.");
  const bytes = Buffer.byteLength(JSON.stringify(input), "utf8");
  if (bytes > LIMITS.projectBytes) throw new KiruError(`Project JSON is ${bytes} bytes; remote limit is ${LIMITS.projectBytes}. Split or simplify the project.`);
  const project = clone(input);
  project.title ??= "Untitled KIRU project";
  project.fps ??= FPS;
  project.width ??= 1280;
  project.height ??= 720;
  project.aspect ??= "16:9";
  project.bin ??= [];
  project.clips ??= [];
  project.audioClips ??= [];
  project.hiddenTracks ??= {};
  return project;
}

function unsafeMediaRef(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return "must be a non-empty opaque media reference";
  const v = value.trim();
  if (v.length > 512) return "is too long for a media reference";
  if (/^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(v) || /^(?:file|data|javascript):/i.test(v)) return "must not be a URL; remote KIRU does not fetch media";
  if (v.startsWith("/") || v.startsWith("~") || /^[a-z]:[\\/]/i.test(v) || v.includes("\\") || /(?:^|\/)(?:home|Users|private|tmp|etc)(?:\/|$)/.test(v)) {
    return "must not be a local filesystem path; use an opaque reference such as media/clip-1.mp4 and relink it in local KIRU";
  }
  if (v.split("/").includes("..")) return "must not contain .. path segments";
  return null;
}

function checkRange(errors: string[], obj: JsonObject, field: string, lo: number, hi: number, owner: string, required = false) {
  if (obj[field] === undefined || obj[field] === null) {
    if (required) errors.push(`${owner}.${field} is required.`);
    return;
  }
  if (!isNumber(obj[field]) || obj[field] < lo || obj[field] > hi) errors.push(`${owner}.${field} must be a number from ${lo} to ${hi}; got ${JSON.stringify(obj[field])}.`);
}

export function validateProject(input: unknown): { ok: boolean; errors: string[]; warnings: string[]; project?: JsonObject } {
  let project: JsonObject;
  try { project = normalizeProject(input); } catch (e) {
    return { ok: false, errors: [e instanceof Error ? e.message : String(e)], warnings: [] };
  }
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!["16:9", "9:16"].includes(project.aspect)) errors.push("project.aspect must be '16:9' or '9:16' (9:16 is preview-only in local KIRU).");
  if (typeof project.title !== "string" || !project.title.trim() || project.title.length > 200) errors.push("project.title must be a non-empty string up to 200 chars.");
  checkRange(errors, project, "fps", 1, 240, "project");
  checkRange(errors, project, "width", 16, 7680, "project");
  checkRange(errors, project, "height", 16, 4320, "project");
  for (const [field, limit] of [["bin", LIMITS.binItems], ["clips", LIMITS.clips], ["audioClips", LIMITS.audioClips]] as const) {
    if (!Array.isArray(project[field])) errors.push(`project.${field} must be an array.`);
    else if (project[field].length > limit) errors.push(`project.${field} has ${project[field].length} items; remote limit is ${limit}.`);
  }
  if (!isRecord(project.hiddenTracks)) errors.push("project.hiddenTracks must be an object.");

  const bin = Array.isArray(project.bin) ? project.bin : [];
  const clips = Array.isArray(project.clips) ? project.clips : [];
  const audio = Array.isArray(project.audioClips) ? project.audioClips : [];
  const seen = new Map<string, string>();
  for (const [kind, items] of [["bin", bin], ["clip", clips], ["audio", audio]] as const) {
    items.forEach((item: any, index: number) => {
      if (!isRecord(item)) { errors.push(`${kind}[${index}] must be an object.`); return; }
      if (typeof item.id !== "string" || !/^[A-Za-z0-9_.:-]{1,80}$/.test(item.id)) errors.push(`${kind}[${index}].id must be 1-80 chars using letters, numbers, _, ., :, or -.`);
      else if (seen.has(item.id)) errors.push(`Duplicate id ${JSON.stringify(item.id)} on ${seen.get(item.id)} and ${kind}[${index}]; ids must be unique.`);
      else seen.set(item.id, `${kind}[${index}]`);
    });
  }
  const binIds = new Set(bin.filter(isRecord).map((b: any) => b.id));
  bin.forEach((item: any, i: number) => {
    if (!isRecord(item)) return;
    const owner = `bin[${i}] ${item.id ?? ""}`.trim();
    const refError = unsafeMediaRef(item.path);
    if (refError) errors.push(`${owner}.path ${refError}.`);
    checkRange(errors, item, "duration", 0, 86400, owner);
    checkRange(errors, item, "fps", 0, 240, owner);
    checkRange(errors, item, "width", 0, 7680, owner);
    checkRange(errors, item, "height", 0, 4320, owner);
    if (item.label !== undefined && typeof item.label !== "string") errors.push(`${owner}.label must be a string.`);
    if (item.hasAudio !== undefined && typeof item.hasAudio !== "boolean") errors.push(`${owner}.hasAudio must be true or false.`);
  });

  clips.forEach((clip: any, i: number) => {
    if (!isRecord(clip)) return;
    const owner = `clip ${clip.id ?? i}`;
    if (!binIds.has(clip.binId)) warnings.push(`${owner} references missing binId ${JSON.stringify(clip.binId)}; add it to bin or fix binId.`);
    const refError = unsafeMediaRef(clip.src);
    if (refError) errors.push(`${owner}.src ${refError}.`);
    if (!isNumber(clip.trimIn) || !isNumber(clip.trimOut) || clip.trimIn < 0 || clip.trimOut <= clip.trimIn) {
      errors.push(`${owner} needs 0 <= trimIn < trimOut in source seconds; got ${JSON.stringify(clip.trimIn)}..${JSON.stringify(clip.trimOut)}.`);
    }
    const binItem = bin.find((b: any) => isRecord(b) && b.id === clip.binId);
    if (binItem && isNumber(binItem.duration) && isNumber(clip.trimOut) && clip.trimOut > binItem.duration + 0.05) {
      errors.push(`${owner}.trimOut ${clip.trimOut}s exceeds source duration ${binItem.duration}s; trim inside the source media.`);
    }
    for (const field of ["label", "captionText", "color"]) if (clip[field] !== undefined && typeof clip[field] !== "string") errors.push(`${owner}.${field} must be a string.`);
    const cs = clip.captionStart ?? 0, ce = clip.captionEnd ?? 0;
    if (!isNumber(cs) || !isNumber(ce) || cs < 0 || ce < cs) errors.push(`${owner} caption window needs 0 <= captionStart <= captionEnd.`);
    else if (String(clip.captionText ?? "").trim() && ce <= cs) errors.push(`${owner} caption text needs captionEnd > captionStart.`);
    const sourceLen = isNumber(clip.trimIn) && isNumber(clip.trimOut) ? clip.trimOut - clip.trimIn : 0;
    for (const [field, limit] of [["speedKeyframes", sourceLen], ["keyframes", sourceLen > 0 ? clipDuration(clip) : 0]] as const) {
      const points = clip[field] ?? [];
      if (!Array.isArray(points)) { errors.push(`${owner}.${field} must be an array.`); continue; }
      points.forEach((point: any, j: number) => {
        if (!isRecord(point) || !isNumber(point.t)) errors.push(`${owner}.${field}[${j}] needs a numeric t.`);
        else if (point.t < 0 || (limit > 0 && point.t > limit + 0.05)) errors.push(`${owner}.${field}[${j}].t must be within 0..${limit.toFixed(3)}s.`);
      });
    }
    if (clip.preset !== undefined && !(PRESETS as readonly string[]).includes(clip.preset)) errors.push(`${owner}.preset must be one of ${PRESETS.join(", ")}.`);
    if (clip.filter !== undefined && clip.filter !== null && clip.filter !== "" && !(FILTERS as readonly string[]).includes(clip.filter)) errors.push(`${owner}.filter must be one of ${FILTERS.join(", ")} or empty.`);
    if (clip.overlay !== undefined && !(OVERLAYS as readonly string[]).includes(clip.overlay)) errors.push(`${owner}.overlay must be one of ${OVERLAYS.map((x) => JSON.stringify(x)).join(", ")}.`);
    if (clip.sfx !== undefined && !(SFX as readonly string[]).includes(clip.sfx)) errors.push(`${owner}.sfx must be one of ${SFX.map((x) => JSON.stringify(x)).join(", ")}.`);
    if (clip.captionPosition !== undefined && !["top", "bottom"].includes(clip.captionPosition)) errors.push(`${owner}.captionPosition must be 'top' or 'bottom'.`);
    if (clip.captionAnim !== undefined && !(CAPTION_ANIMS as readonly string[]).includes(clip.captionAnim)) errors.push(`${owner}.captionAnim must be one of ${CAPTION_ANIMS.join(", ")}.`);
    const transition = clip.transitionIn;
    if (transition !== undefined && transition !== null) {
      if (!isRecord(transition) || !(TRANSITIONS as readonly string[]).includes(transition.type)) errors.push(`${owner}.transitionIn.type must be one of ${TRANSITIONS.join(", ")}.`);
      else if (!isNumber(transition.durationSec) || transition.durationSec < 0.2 || transition.durationSec > 1.5) errors.push(`${owner}.transitionIn.durationSec must be from 0.2 to 1.5.`);
      if (i === 0 && transition) warnings.push(`${owner} is first; transitionIn has no previous clip.`);
    }
    const ranges: Record<string, [number, number]> = {
      posX: [-50, 50], posY: [-50, 50], scaleX: [50, 200], scaleY: [50, 200], rotation: [-180, 180],
      anchorX: [0, 100], anchorY: [0, 100], cropL: [0, 50], cropR: [0, 50], cropT: [0, 50], cropB: [0, 50],
      colExposure: [-100, 100], colContrast: [-100, 100], colSaturation: [-100, 100], colTemp: [-100, 100], colTint: [-100, 100],
      speed: [0.25, 4], volume: [0, 1], audioFadeInSec: [0, 30], audioFadeOutSec: [0, 30],
    };
    for (const [field, [lo, hi]] of Object.entries(ranges)) checkRange(errors, clip, field, lo, hi, owner);
    const cues = clip.autoCaptions ?? [];
    if (!Array.isArray(cues)) errors.push(`${owner}.autoCaptions must be an array.`);
    else cues.forEach((cue: any, j: number) => {
      if (!isRecord(cue) || !isNumber(cue.start) || !isNumber(cue.end) || cue.start < 0 || cue.end <= cue.start) errors.push(`${owner}.autoCaptions[${j}] needs 0 <= start < end in clip-output seconds.`);
      else if (typeof cue.text !== "string") errors.push(`${owner}.autoCaptions[${j}].text must be a string.`);
      else if (cue.text.length > MAX_CUE_CHARS) errors.push(`${owner}.autoCaptions[${j}].text is ${cue.text.length} chars; split it into cues of at most ${MAX_CUE_CHARS} chars.`);
    });
    if (clip.mask !== undefined && clip.mask !== null) {
      if (!isRecord(clip.mask) || !["rect", "circle"].includes(clip.mask.shape)) errors.push(`${owner}.mask.shape must be 'rect' or 'circle'.`);
      else {
        for (const f of ["x", "y", "w", "h"]) checkRange(errors, clip.mask, f, 0, 100, `${owner}.mask`, true);
        checkRange(errors, clip.mask, "feather", 0, 50, `${owner}.mask`);
      }
    }
    if (clip.chromaKey !== undefined && clip.chromaKey !== null) {
      if (!isRecord(clip.chromaKey)) errors.push(`${owner}.chromaKey must be an object or null.`);
      else {
        if (!/^#[0-9a-fA-F]{6}$/.test(String(clip.chromaKey.color ?? "#00FF00"))) errors.push(`${owner}.chromaKey.color must be #RRGGBB.`);
        checkRange(errors, clip.chromaKey, "similarity", 0, 1, `${owner}.chromaKey`);
        checkRange(errors, clip.chromaKey, "blend", 0, 1, `${owner}.chromaKey`);
        checkRange(errors, clip.chromaKey, "edgeSoftness", 0, 3, `${owner}.chromaKey`);
      }
    }
    if (clip.bgRemoval !== undefined && clip.bgRemoval !== null) {
      if (!isRecord(clip.bgRemoval)) errors.push(`${owner}.bgRemoval must be an object or null.`);
      else {
        if (!["none", "mediapipe", "rembg"].includes(clip.bgRemoval.mode ?? "none")) errors.push(`${owner}.bgRemoval.mode must be none, mediapipe, or rembg.`);
        if (!["none", "green", "blue"].includes(clip.bgRemoval.screen ?? "none")) errors.push(`${owner}.bgRemoval.screen must be none, green, or blue.`);
        const bg = String(clip.bgRemoval.background ?? "transparent");
        if (bg !== "transparent" && !/^#[0-9a-fA-F]{6}$/.test(bg)) errors.push(`${owner}.bgRemoval.background must be 'transparent' or #RRGGBB.`);
        for (const f of ["maskPath", "cutoutPath"]) {
          const v = clip.bgRemoval[f];
          if (v) {
            const refError = unsafeMediaRef(v);
            if (refError) errors.push(`${owner}.bgRemoval.${f} ${refError}.`);
          }
        }
      }
    }
  });

  audio.forEach((item: any, i: number) => {
    if (!isRecord(item)) return;
    const owner = `audio ${item.id ?? i}`;
    if (item.label !== undefined && typeof item.label !== "string") errors.push(`${owner}.label must be a string.`);
    const refError = unsafeMediaRef(item.src);
    if (refError) errors.push(`${owner}.src ${refError}.`);
    for (const f of ["start", "duration", "trimIn", "trimOut"]) if (!isNumber(item[f])) errors.push(`${owner}.${f} must be a finite number.`);
    if (isNumber(item.trimIn) && isNumber(item.trimOut) && (item.trimIn < 0 || item.trimOut <= item.trimIn)) errors.push(`${owner} needs 0 <= trimIn < trimOut.`);
    checkRange(errors, item, "volume", 0, 1, owner);
    checkRange(errors, item, "audioFadeInSec", 0, 30, owner);
    checkRange(errors, item, "audioFadeOutSec", 0, 30, owner);
  });

  return { ok: errors.length === 0, errors, warnings, project };
}

export function ensureValid(input: unknown): JsonObject {
  const result = validateProject(input);
  if (!result.ok || !result.project) throw new KiruError(`Project validation failed: ${result.errors.slice(0, 8).join(" ")}`);
  return result.project;
}

// Timing mirrors the local MCP core: speed keyframes are source-time,
// motion keyframes are output-time, xfade transitions overlap neighbours.
const EASING_CONTROL: Record<string, [number, number]> = {
  linear: [0.5, 0.5], "ease-in": [0.85, 0.15], "ease-out": [0.15, 0.85],
  "fast-start": [0.05, 0.95], "slow-end": [0.25, 0.9],
};
export function evalEasing(easing: string, u: number, cx?: number, cy?: number): number {
  u = clamp(u, 0, 1);
  if (u === 0 || u === 1) return u;
  if (easing === "smooth") return u * u * (3 - 2 * u);
  const [px, py] = easing === "custom" ? [cx ?? 0.5, cy ?? 0.5] : (EASING_CONTROL[easing] ?? [0.5, 0.5]);
  let lo = 0, hi = 1;
  for (let i = 0; i < 48; i++) {
    const t = (lo + hi) / 2;
    const x = 2 * (1 - t) * t * px + t * t;
    if (x < u) lo = t; else hi = t;
  }
  const t = (lo + hi) / 2;
  return 2 * (1 - t) * t * py + t * t;
}
function phase(k: JsonObject): [number, number] {
  const start = k.easingPhaseStart ?? 0, end = k.easingPhaseEnd ?? 1;
  return isNumber(start) && isNumber(end) && start >= 0 && end <= 1 && end > start ? [start, end] : [0, 1];
}
function segmentProgress(k: JsonObject, u: number): number {
  const [start, end] = phase(k);
  const easing = String(k.easing ?? "smooth");
  const cx = isNumber(k.cx) ? k.cx : undefined, cy = isNumber(k.cy) ? k.cy : undefined;
  const e0 = evalEasing(easing, start, cx, cy), e1 = evalEasing(easing, end, cx, cy);
  return Math.abs(e1 - e0) < 1e-12 ? clamp(u, 0, 1) : (evalEasing(easing, start + (end - start) * clamp(u, 0, 1), cx, cy) - e0) / (e1 - e0);
}
export function baseSpeed(clip: JsonObject): number {
  return isNumber(clip.speed) ? clamp(clip.speed, 0.25, 4) : 1;
}
export function normalizedSpeedKeyframes(clip: JsonObject): JsonObject[] {
  if (!Array.isArray(clip.speedKeyframes)) return [];
  const points = clip.speedKeyframes.filter((k: any) => isRecord(k) && isNumber(k.t) && isNumber(k.speed)).map((k: any) => ({ ...k }));
  points.sort((a: any, b: any) => a.t - b.t);
  const out: JsonObject[] = [];
  for (const p of points) {
    if (out.length && Math.abs(p.t - out[out.length - 1].t) < 1e-6) out[out.length - 1] = p;
    else out.push(p);
  }
  return out;
}
export function speedAt(clip: JsonObject, sourceOffset: number): number {
  const points = normalizedSpeedKeyframes(clip);
  if (!points.length) return baseSpeed(clip);
  const x = isNumber(sourceOffset) ? sourceOffset : 0;
  if (x <= points[0].t) return clamp(points[0].speed, 0.25, 4);
  if (x >= points[points.length - 1].t) return clamp(points[points.length - 1].speed, 0.25, 4);
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i], b = points[i + 1];
    if (a.t <= x && x <= b.t) {
      const u = b.t <= a.t ? 0 : (x - a.t) / (b.t - a.t);
      return clamp(a.speed, 0.25, 4) + (clamp(b.speed, 0.25, 4) - clamp(a.speed, 0.25, 4)) * segmentProgress(a, u);
    }
  }
  return baseSpeed(clip);
}
export function outputTimeForSource(clip: JsonObject, sourceOffset: number): number {
  if (!isNumber(sourceOffset) || sourceOffset <= 0) return 0;
  const points = normalizedSpeedKeyframes(clip);
  if (!points.length) return sourceOffset / baseSpeed(clip);
  const cuts = [...new Set([0, sourceOffset, ...points.map((k) => k.t).filter((t) => t > 0 && t < sourceOffset)])].sort((a, b) => a - b);
  let total = 0;
  for (let i = 0; i < cuts.length - 1; i++) {
    const a = cuts[i], b = cuts[i + 1], steps = 64, h = (b - a) / steps;
    let acc = 1 / speedAt(clip, a) + 1 / speedAt(clip, b);
    for (let j = 1; j < steps; j++) acc += (j % 2 ? 4 : 2) / speedAt(clip, a + j * h);
    total += acc * h / 3;
  }
  return total;
}
export function sourceTimeForOutput(clip: JsonObject, outputOffset: number): number {
  const raw = Number(clip.trimOut ?? 0) - Number(clip.trimIn ?? 0);
  const sourceLen = Number.isFinite(raw) ? Math.max(0, raw) : 0;
  if (!isNumber(outputOffset) || outputOffset <= 0 || sourceLen <= 0) return 0;
  if (!normalizedSpeedKeyframes(clip).length) return Math.min(sourceLen, outputOffset * baseSpeed(clip));
  let lo = 0, hi = sourceLen;
  for (let i = 0; i < 64; i++) {
    const mid = (lo + hi) / 2;
    if (outputTimeForSource(clip, mid) < outputOffset) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}
export function clipDuration(clip: JsonObject): number {
  const raw = Number(clip.trimOut ?? 0) - Number(clip.trimIn ?? 0);
  return outputTimeForSource(clip, Number.isFinite(raw) ? Math.max(0, raw) : 0);
}
export function transitionOverlap(clip: JsonObject, prevDuration: number, ownDuration: number): number {
  const t = clip.transitionIn;
  if (!isRecord(t) || !(TRANSITIONS.slice(1) as readonly string[]).includes(t.type)) return 0;
  const d = isNumber(t.durationSec) && t.durationSec > 0 ? t.durationSec : 0.5;
  return Math.max(0, Math.min(d, prevDuration * 0.9, ownDuration * 0.9));
}
export function timelineGeometry(project: JsonObject) {
  const clips = Array.isArray(project.clips) ? project.clips : [];
  const durations = clips.map(clipDuration);
  const starts: number[] = [], overlaps: number[] = [];
  let total = 0;
  clips.forEach((clip: any, i: number) => {
    const overlap = i ? transitionOverlap(clip, durations[i - 1], durations[i]) : 0;
    overlaps.push(overlap);
    starts.push(total - overlap);
    total += durations[i] - overlap;
  });
  return { starts, durations, overlaps, total };
}
export function animatedPosition(clip: JsonObject, offset: number) {
  const points = (Array.isArray(clip.keyframes) ? clip.keyframes : [])
    .filter((k: any) => isRecord(k) && isNumber(k.t)).sort((a: any, b: any) => a.t - b.t);
  if (!points.length) return { x: Number(clip.posX ?? 0) || 0, y: Number(clip.posY ?? 0) || 0 };
  if (offset <= points[0].t) return { x: Number(points[0].x ?? 0), y: Number(points[0].y ?? 0) };
  const last = points[points.length - 1];
  if (offset >= last.t) return { x: Number(last.x ?? 0), y: Number(last.y ?? 0) };
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i], b = points[i + 1];
    if (a.t <= offset && offset <= b.t) {
      const p = segmentProgress(a, b.t <= a.t ? 0 : (offset - a.t) / (b.t - a.t));
      return { x: Number(a.x ?? 0) + (Number(b.x ?? 0) - Number(a.x ?? 0)) * p, y: Number(a.y ?? 0) + (Number(b.y ?? 0) - Number(a.y ?? 0)) * p };
    }
  }
  return { x: Number(last.x ?? 0), y: Number(last.y ?? 0) };
}

function captionSummary(clip: JsonObject, detail = "standard") {
  const allCues = Array.isArray(clip.autoCaptions) ? clip.autoCaptions : [];
  const visible = detail === "summary" ? [] : detail === "full" ? allCues : allCues.slice(0, 20);
  const cues = visible.map((cue: any) => ({
    id: `cue:${clip.id}:${hashJson([clip.id, cue.start, cue.end, cue.text ?? ""]).slice(0, 8)}`,
    start: timeRef(Number(cue.start ?? 0)), end: timeRef(Number(cue.end ?? 0)), text: cue.text ?? "",
  }));
  return {
    text: clip.captionText ?? "", startSec: clip.captionStart ?? 0, endSec: clip.captionEnd ?? 0,
    position: clip.captionPosition ?? "bottom", animation: clip.captionAnim ?? "none",
    autoCueCount: allCues.length,
    autoCues: cues,
    autoCuesTruncated: visible.length < allCues.length,
    autoCaptionsStale: Boolean(clip.autoCaptionsStale),
  };
}

export function timelineSummary(projectInput: JsonObject, detail = "standard", offset = 0, limit?: number, includeText = true) {
  if (!["summary", "standard", "full"].includes(detail)) throw new KiruError("detail must be summary, standard, or full.");
  const project = ensureValid(projectInput);
  const geom = timelineGeometry(project);
  const clips = project.clips as JsonObject[];
  const safeOffset = Math.max(0, Math.trunc(offset));
  const safeLimit = limit === undefined ? clips.length : Math.max(0, Math.trunc(limit));
  const page = clips.slice(safeOffset, safeOffset + safeLimit);
  const summaries = page.map((clip, localI) => {
    const i = safeOffset + localI;
    const start = geom.starts[i], duration = geom.durations[i];
    const item: JsonObject = {
      index: i, id: clip.id, binId: clip.binId, label: clip.label,
      timelineStart: timeRef(start, project.fps), timelineEnd: timeRef(start + duration, project.fps),
      durationSec: round3(duration), sourceTrimSec: [clip.trimIn, clip.trimOut],
      transitionIn: clip.transitionIn ?? null, transitionOverlapSec: round3(geom.overlaps[i]),
      caption: captionSummary(clip, detail),
    };
    if (detail !== "summary") {
      Object.assign(item, {
        preset: clip.preset ?? "SHONEN", filter: clip.filter || clip.preset || "SHONEN",
        overlay: clip.overlay ?? "", sfx: clip.sfx ?? "", speed: clip.speed ?? 1,
        volume: clip.volume ?? 1,
        audioFadesSec: [clip.audioFadeInSec ?? 0, clip.audioFadeOutSec ?? 0],
        transform: Object.fromEntries([["posX", 0], ["posY", 0], ["scaleX", 100], ["scaleY", 100], ["rotation", 0], ["anchorX", 50], ["anchorY", 50]].map(([k, d]) => [k, clip[k as string] ?? d])),
        cropPercent: Object.fromEntries(["cropL", "cropR", "cropT", "cropB"].map((k) => [k, clip[k] ?? 0])),
        color: Object.fromEntries(["colExposure", "colContrast", "colSaturation", "colTemp", "colTint"].map((k) => [k, clip[k] ?? 0])),
        speedKeyframeCount: Array.isArray(clip.speedKeyframes) ? clip.speedKeyframes.length : 0,
        motionKeyframeCount: Array.isArray(clip.keyframes) ? clip.keyframes.length : 0,
        hasMask: Boolean(clip.mask), hasChromaKey: Boolean(clip.chromaKey), hasBgRemoval: Boolean(clip.bgRemoval),
      });
    }
    if (detail === "full") {
      Object.assign(item, {
        src: clip.src,
        speedKeyframes: clip.speedKeyframes ?? [],
        motionKeyframes: clip.keyframes ?? [], mask: clip.mask ?? null,
        chromaKey: clip.chromaKey ?? null, bgRemoval: clip.bgRemoval ?? null,
      });
    }
    return item;
  });
  const audio = (project.audioClips as JsonObject[]).map((item) => ({
    id: item.id, binId: item.binId, label: item.label, start: timeRef(Number(item.start ?? 0), project.fps),
    durationSec: item.duration, sourceTrimSec: [item.trimIn, item.trimOut], volume: item.volume ?? 1,
    fadesSec: [item.audioFadeInSec ?? 0, item.audioFadeOutSec ?? 0],
    ...(detail === "full" ? { src: item.src } : {}),
  }));
  const gaps: JsonObject[] = [], overlaps: JsonObject[] = [];
  for (let i = 1; i < clips.length; i++) {
    const delta = geom.starts[i] - (geom.starts[i - 1] + geom.durations[i - 1]);
    if (delta > 0.001) gaps.push({ afterClipId: clips[i - 1].id, beforeClipId: clips[i].id, seconds: round3(delta) });
    else if (delta < -0.001) overlaps.push({ clipIds: [clips[i - 1].id, clips[i].id], seconds: round3(-delta), reason: geom.overlaps[i] ? "xfade transition overlap" : "unexpected overlap" });
  }
  const lines = [`Project: ${project.title} | ${clips.length} video clips | ${geom.total.toFixed(3)}s (${timecode(geom.total, project.fps)}) | aspect ${project.aspect} (9:16 is preview-only in local KIRU)`];
  for (const item of summaries) {
    const cap = item.caption.text || item.caption.autoCues.slice(0, 3).map((c: any) => c.text).join(" | ");
    lines.push(`${item.index + 1}. [${item.id}] ${item.label ?? ""} ${item.timelineStart.timecode}–${item.timelineEnd.timecode} (${item.durationSec.toFixed(3)}s), source ${item.sourceTrimSec[0]}–${item.sourceTrimSec[1]}s${cap ? `, caption: ${cap}` : ""}`);
  }
  if (audio.length) lines.push(`Audio: ${audio.map((a) => `[${a.id}] ${a.label ?? ""} at ${a.start.timecode} for ${a.durationSec}s`).join("; ")}`);
  if (!clips.length) lines.push("Timeline is empty. Add media references and clips, or open a supplied project JSON.");
  const result: JsonObject = {
    detail,
    title: project.title, fps: project.fps,
    canvas: { width: project.width, height: project.height, aspect: project.aspect, aspectNote: "9:16 is preview-only; local export is 16:9." },
    duration: timeRef(geom.total, project.fps), clipCount: clips.length, audioClipCount: audio.length,
    hiddenTracks: project.hiddenTracks ?? {}, clips: summaries, audioClips: audio, gaps, overlaps,
    page: { offset: safeOffset, limit: safeLimit, returned: summaries.length, total: clips.length, nextOffset: safeOffset + summaries.length < clips.length ? safeOffset + summaries.length : null },
    projectHash: hashJson(project),
  };
  if (includeText) result.text = lines.join("\n");
  return result;
}

function findClip(project: JsonObject, clipId: unknown): [number, JsonObject] {
  if (typeof clipId !== "string" || !clipId) throw new KiruError("clipId must be a non-empty string from kiru_get_timeline.");
  const index = (project.clips as JsonObject[]).findIndex((c) => c.id === clipId);
  if (index < 0) throw new KiruError(`Unknown clipId ${JSON.stringify(clipId)}. Current clip ids: ${(project.clips as JsonObject[]).map((c) => c.id).join(", ") || "(none)"}. Refresh kiru_get_timeline.`);
  return [index, project.clips[index]];
}
function findAudio(project: JsonObject, audioId: unknown): [number, JsonObject] {
  if (typeof audioId !== "string" || !audioId) throw new KiruError("audioId must be a non-empty string from kiru_get_timeline.");
  const index = (project.audioClips as JsonObject[]).findIndex((a) => a.id === audioId);
  if (index < 0) throw new KiruError(`Unknown audioId ${JSON.stringify(audioId)}. Current audio ids: ${(project.audioClips as JsonObject[]).map((a) => a.id).join(", ") || "(none)"}. Refresh kiru_get_timeline.`);
  return [index, project.audioClips[index]];
}
function findBin(project: JsonObject, binId: unknown): JsonObject {
  if (typeof binId !== "string" || !binId) throw new KiruError("binId must be a non-empty string from kiru_list_media.");
  const item = (project.bin as JsonObject[]).find((b) => b.id === binId);
  if (!item) throw new KiruError(`Unknown binId ${JSON.stringify(binId)}. Current bin ids: ${(project.bin as JsonObject[]).map((b) => b.id).join(", ") || "(none)"}. Refresh kiru_list_media.`);
  return item;
}
function uniqueId(project: JsonObject, prefix: string, requested?: unknown): string {
  const existing = new Set([...project.bin, ...project.clips, ...project.audioClips].filter(isRecord).map((x: any) => String(x.id)));
  if (requested !== undefined && requested !== null) {
    if (typeof requested !== "string" || !/^[A-Za-z0-9_.:-]{1,80}$/.test(requested)) throw new KiruError("Requested id must be 1-80 chars using letters, numbers, _, ., :, or -.");
    if (existing.has(requested)) throw new KiruError(`Id ${JSON.stringify(requested)} already exists; choose a new id or omit it.`);
    return requested;
  }
  const safe = prefix.replace(/[^A-Za-z0-9_.:-]+/g, "-").replace(/^-|-$/g, "") || "item";
  let n = 1;
  while (existing.has(`${safe}-${n}`)) n++;
  return `${safe}-${n}`;
}
function nextColor(project: JsonObject): string {
  const used = new Set([...project.clips, ...project.audioClips].filter(isRecord).map((x: any) => String(x.color ?? "").toUpperCase()));
  return PALETTE.find((c) => !used.has(c)) ?? PALETTE[project.clips.length % PALETTE.length];
}
function defaultClip(project: JsonObject, binItem: JsonObject, requestedId?: unknown): JsonObject {
  const duration = Number(binItem.duration ?? 0);
  if (!(duration > 0)) throw new KiruError(`Bin item ${binItem.id} has no positive duration; supply duration metadata when adding the media reference.`);
  const refName = String(binItem.path ?? "clip").split("/").pop()?.replace(/\.[^.]+$/, "") || "clip";
  return {
    id: uniqueId(project, `clip-${binItem.id}`, requestedId), binId: binItem.id, src: binItem.path,
    label: binItem.label || refName, preset: "SHONEN", trimIn: 0, trimOut: duration,
    overlay: "", captionText: "", captionStart: 0, captionEnd: 0, captionPosition: "bottom",
    sfx: "", color: nextColor(project),
  };
}
function validateKeyframes(value: unknown, speed = false): JsonObject[] {
  if (!Array.isArray(value)) throw new KiruError("keyframes must be an array.");
  const allowed = speed ? SPEED_EASINGS : EASINGS;
  return value.map((item, i) => {
    if (!isRecord(item)) throw new KiruError(`keyframes[${i}] must be an object.`);
    const easing = item.easing ?? "smooth";
    if (!(allowed as readonly string[]).includes(easing)) throw new KiruError(`keyframes[${i}].easing must be one of ${allowed.join(", ")}.`);
    const clean: JsonObject = { ...item, t: requireNumber(item.t, `keyframes[${i}].t`, 0) };
    if (speed) clean.speed = requireNumber(item.speed, `keyframes[${i}].speed`, 0.25, 4);
    else {
      clean.x = requireNumber(item.x, `keyframes[${i}].x`, -100, 100);
      clean.y = requireNumber(item.y, `keyframes[${i}].y`, -100, 100);
    }
    return clean;
  }).sort((a, b) => a.t - b.t);
}
export function shotLookPatch(clip: JsonObject, look: string): JsonObject {
  if (!(SHOT_LOOKS as readonly string[]).includes(look)) throw new KiruError(`look must be one of ${SHOT_LOOKS.join(", ")}.`);
  const duration = Math.max(0.1, clipDuration(clip));
  if (look === "pan") return { scaleX: 120, scaleY: 120, keyframes: [{ t: 0, x: -8, y: 0, easing: "smooth" }, { t: duration, x: 8, y: 0, easing: "smooth" }] };
  if (look === "push") return { scaleX: 135, scaleY: 135, keyframes: [{ t: 0, x: 0, y: 4, easing: "smooth" }, { t: duration, x: 0, y: -4, easing: "smooth" }] };
  if (look === "moody") return { filter: "DARK", preset: "DARK", colExposure: -10, colContrast: 15, colSaturation: -10, colTemp: -10 };
  if (look === "golden") return { filter: "WARM", colExposure: 5, colContrast: 5, colSaturation: 10, colTemp: 20 };
  const start = Math.min(Number(clip.captionStart ?? 0), Math.max(0, duration - 0.5));
  const end = Math.max(Math.min(Number(clip.captionEnd ?? duration), duration), Math.min(duration, start + 0.5));
  return look === "beat"
    ? { transitionIn: { type: "zoom", durationSec: 0.3 }, captionAnim: "pop", captionStart: start, captionEnd: end }
    : { captionAnim: "pop", captionStart: start, captionEnd: end };
}
function buildTemplateClips(project: JsonObject, templateId: string): JsonObject[] {
  if (!(TEMPLATES as readonly string[]).includes(templateId)) throw new KiruError(`templateId must be one of ${TEMPLATES.join(", ")}.`);
  const binItems = (project.bin as JsonObject[]).filter((b) => Number(b.duration ?? 0) > 0 && b.kind !== "audio");
  if (!binItems.length) throw new KiruError("Template needs at least one media reference with duration metadata. Add one first.");
  const scratch = clone(project); scratch.clips = []; scratch.audioClips = [];
  const clips: JsonObject[] = [];
  const add = (binItem: JsonObject, patch: JsonObject) => {
    const clip = { ...defaultClip(scratch, binItem), ...patch };
    clips.push(clip); scratch.clips.push(clip);
  };
  if (templateId === "anime-beat-cut") {
    const patches: JsonObject[] = [
      { preset: "SHONEN", filter: "SHONEN", overlay: "fire", captionText: "NEON SAKURA", captionStart: 0, captionAnim: "pop" },
      { preset: "CYBER", filter: "CYBER", overlay: "particles", captionText: "Sunset, wet streets, neon coming on.", captionStart: 0, captionAnim: "slide", transitionIn: { type: "fade", durationSec: 0.5 } },
      { preset: "SLICE OF LIFE", filter: "VIVID", overlay: "lightleak", captionText: "Cherry blossoms, slow morning.", captionStart: 0, captionAnim: "typewriter", transitionIn: { type: "dissolve", durationSec: 0.6 } },
    ];
    binItems.slice(0, 3).forEach((item, i) => add(item, { ...patches[i], captionEnd: Math.min(3, Number(item.duration ?? 3)) }));
  } else if (templateId === "talking-head") {
    const item = binItems[0];
    add(item, { preset: "SLICE OF LIFE", filter: "WARM", captionText: "This is the point — listen close.", captionStart: 0.3, captionEnd: Math.min(4, Number(item.duration ?? 4)), captionAnim: "fade", speed: 1.25 });
  } else {
    const captions = ["Morning in the city", "Golden hour", "Riding home"], grades = ["WARM", "VIVID", "COOL"];
    binItems.slice(0, 3).forEach((item, i) => add(item, {
      filter: grades[i], captionText: captions[i], captionStart: 0.2,
      captionEnd: Math.min(2.5, Number(item.duration ?? 2.5)), captionAnim: "slide",
      speed: i === 1 ? 0.5 : 1, ...(i ? { transitionIn: { type: "wipe", durationSec: 0.5 } } : {}),
    }));
  }
  return clips;
}
function partitionTextByTime(text: string, cueStart: number, cueEnd: number, start: number, end: number): string {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (!words.length || cueEnd <= cueStart) return "";
  if (start <= cueStart && end >= cueEnd) return text;
  const weights = words.map((word) => Math.max(1, word.length));
  const total = weights.reduce((sum, n) => sum + n, 0);
  let cursor = cueStart;
  const kept: string[] = [];
  words.forEach((word, i) => {
    const wordEnd = i === words.length - 1 ? cueEnd : cursor + (cueEnd - cueStart) * weights[i] / total;
    const midpoint = (cursor + wordEnd) / 2;
    if (midpoint >= start && midpoint < end) kept.push(word);
    cursor = wordEnd;
  });
  return kept.join(" ");
}
function partitionCaption(clip: JsonObject, start: number, end: number): JsonObject {
  const text = String(clip.captionText ?? ""), cs = Number(clip.captionStart ?? 0), ce = Number(clip.captionEnd ?? 0);
  if (text.trim() && ce > start && cs < end) {
    const partitioned = partitionTextByTime(text, cs, ce, start, end);
    if (!partitioned) return { captionText: "", captionStart: 0, captionEnd: 0 };
    return {
      captionText: partitioned,
      captionStart: Math.max(0, cs - start),
      captionEnd: Math.min(ce, end) - start,
      captionAnim: cs < start ? "none" : (clip.captionAnim ?? "none"),
    };
  }
  return { captionText: "", captionStart: 0, captionEnd: 0 };
}
function partitionCues(clip: JsonObject, start: number, end: number) {
  return (Array.isArray(clip.autoCaptions) ? clip.autoCaptions : []).flatMap((cue: any) => {
    const cueStart = Number(cue.start ?? 0), cueEnd = Number(cue.end ?? 0);
    const lo = Math.max(start, cueStart), hi = Math.min(end, cueEnd);
    if (hi <= lo) return [];
    const text = partitionTextByTime(String(cue.text ?? ""), cueStart, cueEnd, start, end);
    return text ? [{ start: round3(lo - start), end: round3(hi - start), text }] : [];
  });
}
function sliceSpeedKeyframes(clip: JsonObject, sourceStart: number, sourceEnd: number): JsonObject[] {
  const points = normalizedSpeedKeyframes(clip);
  if (!points.length) return [];
  const out: JsonObject[] = [];
  const append = (p: JsonObject) => {
    if (out.length && Math.abs(p.t - out[out.length - 1].t) < 1e-9) out[out.length - 1] = p; else out.push(p);
  };
  if (sourceStart < points[0].t) append({ t: 0, speed: speedAt(clip, sourceStart), easing: "linear" });
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i], b = points[i + 1], lo = Math.max(sourceStart, a.t), hi = Math.min(sourceEnd, b.t);
    if (hi <= lo) continue;
    const [ps, pe] = phase(a), span = b.t - a.t;
    append({
      t: lo - sourceStart, speed: speedAt(clip, lo), easing: a.easing ?? "smooth",
      easingPhaseStart: ps + (lo - a.t) / span * (pe - ps),
      easingPhaseEnd: ps + (hi - a.t) / span * (pe - ps),
      ...(a.cx !== undefined ? { cx: a.cx } : {}), ...(a.cy !== undefined ? { cy: a.cy } : {}),
    });
  }
  append({ t: sourceEnd - sourceStart, speed: speedAt(clip, sourceEnd), easing: "linear" });
  return out;
}
function sliceMotionKeyframes(clip: JsonObject, start: number, end: number): JsonObject[] {
  const points = (Array.isArray(clip.keyframes) ? clip.keyframes : []).filter((k: any) => isRecord(k) && isNumber(k.t)).sort((a: any, b: any) => a.t - b.t);
  if (!points.length) return [];
  const out: JsonObject[] = [];
  const append = (p: JsonObject) => {
    if (out.length && Math.abs(p.t - out[out.length - 1].t) < 1e-9) out[out.length - 1] = p; else out.push(p);
  };
  if (start < points[0].t) { const p = animatedPosition(clip, start); append({ t: 0, x: p.x, y: p.y, easing: "linear" }); }
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i], b = points[i + 1], lo = Math.max(start, a.t), hi = Math.min(end, b.t);
    if (hi <= lo) continue;
    const [ps, pe] = phase(a), span = b.t - a.t, pos = animatedPosition(clip, lo);
    append({
      t: lo - start, x: pos.x, y: pos.y, easing: a.easing ?? "smooth",
      easingPhaseStart: ps + (lo - a.t) / span * (pe - ps),
      easingPhaseEnd: ps + (hi - a.t) / span * (pe - ps),
      ...(a.cx !== undefined ? { cx: a.cx } : {}), ...(a.cy !== undefined ? { cy: a.cy } : {}),
    });
  }
  const pos = animatedPosition(clip, end);
  append({ t: end - start, x: pos.x, y: pos.y, easing: "linear" });
  return out;
}
function sliceClip(project: JsonObject, clip: JsonObject, startOffset: number, endOffset: number, requestedId?: unknown, prefix?: string): JsonObject {
  const duration = clipDuration(clip);
  if (startOffset < -1e-9 || endOffset > duration + 1e-9 || endOffset <= startOffset) {
    throw new KiruError(`Range ${startOffset.toFixed(3)}–${endOffset.toFixed(3)}s is outside clip ${clip.id} output duration ${duration.toFixed(3)}s. Use offsets inside the clip.`);
  }
  const sourceStart = sourceTimeForOutput(clip, startOffset), sourceEnd = sourceTimeForOutput(clip, endOffset);
  const out = clone(clip);
  out.id = uniqueId(project, prefix || `${clip.id}-slice`, requestedId);
  out.trimIn = Number(clip.trimIn ?? 0) + sourceStart;
  out.trimOut = Number(clip.trimIn ?? 0) + sourceEnd;
  Object.assign(out, partitionCaption(clip, startOffset, endOffset));
  const cues = partitionCues(clip, startOffset, endOffset);
  out.autoCaptions = cues;
  if (cues.length) { out.autoCaptionsVersion = clip.autoCaptionsVersion ?? 2; out.autoCaptionsStale = Boolean(clip.autoCaptionsStale); }
  else { delete out.autoCaptionsVersion; delete out.autoCaptionsStale; }
  if (Array.isArray(clip.keyframes) && clip.keyframes.length) out.keyframes = sliceMotionKeyframes(clip, startOffset, endOffset);
  if (normalizedSpeedKeyframes(clip).length) out.speedKeyframes = sliceSpeedKeyframes(clip, sourceStart, sourceEnd);
  if (startOffset > 0) { delete out.transitionIn; out.audioFadeInSec = 0; }
  if (endOffset < duration) out.audioFadeOutSec = 0;
  if (isRecord(out.bgRemoval)) out.bgRemoval = { ...out.bgRemoval, maskPath: "", cutoutPath: "" };
  return out;
}
function splitClip(project: JsonObject, clipId: string, offset: number, idA?: unknown, idB?: unknown) {
  const [index, clip] = findClip(project, clipId);
  const clips = project.clips as JsonObject[], duration = clipDuration(clip);
  if (duration < 4 / FPS) throw new KiruError(`Clip ${clipId} is under 4 frames and cannot be split.`);
  const prev = clips[index - 1], next = clips[index + 1];
  const overlapIn = prev ? transitionOverlap(clip, clipDuration(prev), duration) : 0;
  const overlapNext = next ? transitionOverlap(next, duration, clipDuration(next)) : 0;
  const lower = Math.max(2 / FPS, overlapIn ? overlapIn / 0.9 : 0);
  const upper = duration - Math.max(2 / FPS, overlapNext ? overlapNext / 0.9 : 0);
  if (lower > upper) throw new KiruError("Split blocked: transitions on both sides need more room than this clip has. Shorten a transition or lengthen the clip first.");
  if (offset < lower || offset > upper) throw new KiruError(`Split offset ${offset.toFixed(3)}s is outside the safe window ${lower.toFixed(3)}–${upper.toFixed(3)}s for clip ${clipId}.`);
  const scratch = clone(project); scratch.clips = clips.filter((c) => c.id !== clipId);
  const first = sliceClip(scratch, clip, 0, offset, idA, `${clipId}-a`);
  scratch.clips.push(first);
  const second = sliceClip(scratch, clip, offset, duration, idB, `${clipId}-b`);
  delete second.transitionIn; second.sfx = ""; first.audioFadeOutSec = 0; second.audioFadeInSec = 0;
  const out = [...clips.slice(0, index), first, second, ...clips.slice(index + 1)];
  return {
    clips: out,
    info: {
      clipId, newClipIds: [first.id, second.id], offsetSec: round3(offset),
      totalBeforeSec: round3(timelineGeometry(project).total),
      totalAfterSec: round3(timelineGeometry({ ...project, clips: out }).total),
    },
  };
}

function applyOperation(project: JsonObject, op: JsonObject): JsonObject {
  if (!isRecord(op)) throw new KiruError("Each edit operation must be an object with an 'op' field.");
  const name = op.op;
  if (typeof name !== "string" || !name) throw new KiruError("Each edit operation needs a string 'op'. Call kiru_edit_plan_schema for examples.");
  const clips: JsonObject[] = project.clips, audio: JsonObject[] = project.audioClips;

  switch (name) {
    case "add_clip": {
      const binItem = findBin(project, op.binId);
      const clip = defaultClip(project, binItem, op.id);
      if (op.trimInSec !== undefined || op.trimOutSec !== undefined) {
        clip.trimIn = optionalNumber(op.trimInSec, "trimInSec", 0, 0);
        clip.trimOut = optionalNumber(op.trimOutSec, "trimOutSec", Number(binItem.duration ?? 0), 0);
        if (clip.trimOut <= clip.trimIn) throw new KiruError("add_clip needs trimOutSec > trimInSec.");
      }
      const index = op.index ?? clips.length;
      if (!Number.isInteger(index) || index < 0 || index > clips.length) throw new KiruError(`add_clip.index must be an integer from 0 to ${clips.length}.`);
      clips.splice(index, 0, clip);
      if (isRecord(op.patch)) applyOperation(project, { op: "patch_clip", clipId: clip.id, patch: op.patch });
      return { op: name, clipId: clip.id, index };
    }
    case "delete_clip": {
      const [index, clip] = findClip(project, op.clipId);
      clips.splice(index, 1);
      if (clips.length && index === 0) delete clips[0].transitionIn;
      return { op: name, clipId: clip.id, index };
    }
    case "move_clip": {
      const [index, clip] = findClip(project, op.clipId);
      if (!Number.isInteger(op.toIndex) || op.toIndex < 0 || op.toIndex >= clips.length) throw new KiruError(`move_clip.toIndex must be an integer from 0 to ${clips.length - 1}.`);
      clips.splice(index, 1); clips.splice(op.toIndex, 0, clip);
      if (clips.length) delete clips[0].transitionIn;
      return { op: name, clipId: clip.id, fromIndex: index, toIndex: op.toIndex };
    }
    case "reorder_clips": {
      const current = clips.map((c) => c.id);
      if (!Array.isArray(op.clipIds) || [...op.clipIds].map(String).sort().join("\0") !== [...current].map(String).sort().join("\0")) {
        throw new KiruError(`reorder_clips.clipIds must contain every current clip id exactly once: ${current.join(", ")}.`);
      }
      const byId = new Map(clips.map((c) => [c.id, c]));
      project.clips = op.clipIds.map((id: string) => byId.get(id));
      if (project.clips.length) delete project.clips[0].transitionIn;
      return { op: name, clipIds: op.clipIds };
    }
    case "trim_clip": {
      const [, clip] = findClip(project, op.clipId);
      const trimIn = optionalNumber(op.trimInSec, "trimInSec", Number(clip.trimIn ?? 0), 0);
      const trimOut = optionalNumber(op.trimOutSec, "trimOutSec", Number(clip.trimOut ?? 0), 0);
      if (trimOut <= trimIn) throw new KiruError("trim_clip needs trimOutSec > trimInSec in source seconds.");
      clip.trimIn = trimIn; clip.trimOut = trimOut;
      return { op: name, clipId: clip.id, trimInSec: trimIn, trimOutSec: trimOut, durationSec: round3(clipDuration(clip)) };
    }
    case "split_clip": {
      const [index, clip] = findClip(project, op.clipId);
      let offset: number;
      if (op.offsetSec !== undefined) offset = requireNumber(op.offsetSec, "offsetSec", 0);
      else if (op.atTimelineSec !== undefined) offset = requireNumber(op.atTimelineSec, "atTimelineSec", 0) - timelineGeometry(project).starts[index];
      else throw new KiruError("split_clip needs offsetSec (inside clip) or atTimelineSec (absolute timeline).");
      const result = splitClip(project, clip.id, offset, op.idA, op.idB);
      project.clips = result.clips;
      return { op: name, ...result.info };
    }
    case "select_ranges": {
      if (!Array.isArray(op.ranges) || !op.ranges.length) throw new KiruError("select_ranges.ranges must be a non-empty array of {clipId,startOffsetSec,endOffsetSec}.");
      const selected: JsonObject[] = [];
      const scratch = clone(project); scratch.clips = [];
      op.ranges.forEach((item: any, i: number) => {
        if (!isRecord(item)) throw new KiruError(`select_ranges.ranges[${i}] must be an object.`);
        const [, clip] = findClip(project, item.clipId);
        const start = requireNumber(item.startOffsetSec, `ranges[${i}].startOffsetSec`, 0);
        const end = requireNumber(item.endOffsetSec, `ranges[${i}].endOffsetSec`, 0);
        const sliced = sliceClip(scratch, clip, start, end, item.id, `${clip.id}-range${i + 1}`);
        if (selected.length && isRecord(item.transitionIn)) sliced.transitionIn = clone(item.transitionIn);
        else if (!selected.length) delete sliced.transitionIn;
        selected.push(sliced); scratch.clips.push(sliced);
      });
      project.clips = selected;
      if (op.clearAudio === true) project.audioClips = [];
      else if (op.clearAudio !== undefined && typeof op.clearAudio !== "boolean") throw new KiruError("select_ranges.clearAudio must be true or false.");
      return { op: name, clipIds: selected.map((c) => c.id), durationSec: round3(timelineGeometry(project).total) };
    }
    case "patch_clip": {
      const [, clip] = findClip(project, op.clipId);
      if (!isRecord(op.patch) || !Object.keys(op.patch).length) throw new KiruError("patch_clip.patch must be a non-empty object of clip fields.");
      const numbers: Record<string, [number, number]> = {
        posX: [-50, 50], posY: [-50, 50], scaleX: [50, 200], scaleY: [50, 200], rotation: [-180, 180],
        anchorX: [0, 100], anchorY: [0, 100], cropL: [0, 50], cropR: [0, 50], cropT: [0, 50], cropB: [0, 50],
        colExposure: [-100, 100], colContrast: [-100, 100], colSaturation: [-100, 100], colTemp: [-100, 100], colTint: [-100, 100],
        speed: [0.25, 4], volume: [0, 1], audioFadeInSec: [0, 30], audioFadeOutSec: [0, 30],
        captionStart: [0, 86400], captionEnd: [0, 86400],
      };
      for (const [field, value] of Object.entries(op.patch)) {
        if (field in numbers) clip[field] = requireNumber(value, `patch.${field}`, numbers[field][0], numbers[field][1]);
        else if (["label", "captionText", "color"].includes(field)) {
          if (typeof value !== "string") throw new KiruError(`patch.${field} must be a string.`);
          clip[field] = value;
        } else if (field === "preset") {
          if (!(PRESETS as readonly string[]).includes(value as string)) throw new KiruError(`patch.preset must be one of ${PRESETS.join(", ")}.`);
          clip[field] = value;
        } else if (field === "filter") {
          if (value !== null && value !== "" && !(FILTERS as readonly string[]).includes(value as string)) throw new KiruError(`patch.filter must be one of ${FILTERS.join(", ")} or empty.`);
          clip[field] = value || "";
        } else if (field === "overlay") {
          if (!(OVERLAYS as readonly string[]).includes(value as string)) throw new KiruError(`patch.overlay must be one of ${OVERLAYS.map((x) => JSON.stringify(x)).join(", ")}.`);
          clip[field] = value;
        } else if (field === "sfx") {
          if (!(SFX as readonly string[]).includes(value as string)) throw new KiruError(`patch.sfx must be one of ${SFX.map((x) => JSON.stringify(x)).join(", ")}.`);
          clip[field] = value;
        } else if (field === "captionPosition") {
          if (!["top", "bottom"].includes(value as string)) throw new KiruError("patch.captionPosition must be 'top' or 'bottom'.");
          clip[field] = value;
        } else if (field === "captionAnim") {
          if (!(CAPTION_ANIMS as readonly string[]).includes(value as string)) throw new KiruError(`patch.captionAnim must be one of ${CAPTION_ANIMS.join(", ")}.`);
          clip[field] = value;
        } else if (field === "transitionIn") {
          if (value === null) delete clip.transitionIn;
          else if (isRecord(value) && (TRANSITIONS as readonly string[]).includes(value.type)) {
            clip.transitionIn = { type: value.type, durationSec: requireNumber(value.durationSec ?? 0.5, "patch.transitionIn.durationSec", 0.2, 1.5) };
          } else throw new KiruError(`patch.transitionIn.type must be one of ${TRANSITIONS.join(", ")}, or null to clear.`);
        } else if (field === "keyframes") clip[field] = validateKeyframes(value, false);
        else if (field === "speedKeyframes") clip[field] = validateKeyframes(value, true);
        else if (["mask", "chromaKey", "bgRemoval"].includes(field)) {
          if (value === null) delete clip[field];
          else if (isRecord(value)) clip[field] = clone(value);
          else throw new KiruError(`patch.${field} must be an object or null.`);
        } else if (field === "autoCaptions") {
          if (!Array.isArray(value)) throw new KiruError("patch.autoCaptions must be an array of {start,end,text}.");
          clip[field] = clone(value); clip.autoCaptionsVersion = 2; clip.autoCaptionsStale = false;
        } else {
          throw new KiruError(`patch_clip does not allow field ${JSON.stringify(field)}. Call kiru_edit_plan_schema for allowed fields.`);
        }
      }
      return { op: name, clipId: clip.id, fields: Object.keys(op.patch).sort() };
    }
    case "set_caption": {
      const [, clip] = findClip(project, op.clipId);
      const duration = clipDuration(clip);
      const start = optionalNumber(op.startSec, "startSec", 0, 0);
      const end = optionalNumber(op.endSec, "endSec", Math.min(duration, start + 2.5), 0);
      if (end <= start || end > duration + 1e-9) throw new KiruError(`set_caption needs 0 <= startSec < endSec <= clip duration ${duration.toFixed(3)}s.`);
      if (typeof (op.text ?? "") !== "string") throw new KiruError("set_caption.text must be a string.");
      Object.assign(clip, { captionText: op.text ?? "", captionStart: start, captionEnd: end });
      if (op.position !== undefined) {
        if (!["top", "bottom"].includes(op.position)) throw new KiruError("set_caption.position must be 'top' or 'bottom'.");
        clip.captionPosition = op.position;
      }
      if (op.animation !== undefined) {
        if (!(CAPTION_ANIMS as readonly string[]).includes(op.animation)) throw new KiruError(`set_caption.animation must be one of ${CAPTION_ANIMS.join(", ")}.`);
        clip.captionAnim = op.animation;
      }
      if (op.clearAutoCaptions !== false) { clip.autoCaptions = []; delete clip.autoCaptionsVersion; delete clip.autoCaptionsStale; }
      return { op: name, clipId: clip.id, startSec: start, endSec: end };
    }
    case "set_auto_captions": {
      const [, clip] = findClip(project, op.clipId);
      if (!Array.isArray(op.cues)) throw new KiruError("set_auto_captions.cues must be an array of {start,end,text} in clip-output seconds.");
      const cues = op.cues.map((cue: any, i: number) => {
        if (!isRecord(cue)) throw new KiruError(`cues[${i}] must be an object.`);
        const start = requireNumber(cue.start, `cues[${i}].start`, 0);
        const end = requireNumber(cue.end, `cues[${i}].end`, 0);
        const text = String(cue.text ?? "").trim();
        if (end <= start) throw new KiruError(`cues[${i}] needs end > start.`);
        if (text.length > MAX_CUE_CHARS) throw new KiruError(`cues[${i}].text exceeds ${MAX_CUE_CHARS} chars; split the cue.`);
        return { start: round3(start), end: round3(end), text };
      });
      clip.autoCaptions = cues; clip.autoCaptionsVersion = 2; clip.autoCaptionsStale = false;
      if (cues.length) { clip.captionText = ""; clip.captionStart = 0; clip.captionEnd = 0; }
      return { op: name, clipId: clip.id, cueCount: cues.length };
    }
    case "apply_shot_look": {
      const [, clip] = findClip(project, op.clipId);
      const patch = shotLookPatch(clip, String(op.look ?? ""));
      Object.assign(clip, patch);
      return { op: name, clipId: clip.id, look: op.look, fields: Object.keys(patch).sort() };
    }
    case "apply_template": {
      project.clips = buildTemplateClips(project, String(op.templateId ?? ""));
      if (op.clearAudio !== false) project.audioClips = [];
      return { op: name, templateId: op.templateId, clipIds: project.clips.map((c: any) => c.id), warning: "Template replaced the video timeline; checkpoint/undo can restore it." };
    }
    case "add_audio": {
      const binItem = findBin(project, op.binId);
      if (!binItem.hasAudio) throw new KiruError(`Bin item ${binItem.id} is not marked hasAudio=true in its supplied metadata.`);
      const duration = Number(binItem.duration ?? 0);
      const trimIn = optionalNumber(op.trimInSec, "trimInSec", 0, 0);
      const trimOut = optionalNumber(op.trimOutSec, "trimOutSec", duration, 0);
      if (trimOut <= trimIn) throw new KiruError("add_audio needs trimOutSec > trimInSec.");
      const item = {
        id: uniqueId(project, `audio-${binItem.id}`, op.id), binId: binItem.id, src: binItem.path,
        label: binItem.label || String(binItem.path ?? "audio").split("/").pop()?.replace(/\.[^.]+$/, "") || "audio",
        start: optionalNumber(op.startSec, "startSec", 0, 0), duration: trimOut - trimIn,
        trimIn, trimOut, color: nextColor(project),
        volume: optionalNumber(op.volume, "volume", 1, 0, 1),
        audioFadeInSec: optionalNumber(op.fadeInSec, "fadeInSec", 0, 0, 30),
        audioFadeOutSec: optionalNumber(op.fadeOutSec, "fadeOutSec", 0, 0, 30),
      };
      audio.push(item);
      return { op: name, audioId: item.id };
    }
    case "delete_audio":
    case "move_audio":
    case "trim_audio":
    case "patch_audio": {
      const [index, item] = findAudio(project, op.audioId);
      if (name === "delete_audio") { audio.splice(index, 1); return { op: name, audioId: item.id }; }
      if (name === "move_audio") item.start = requireNumber(op.startSec, "startSec", 0);
      else if (name === "trim_audio") {
        const trimIn = optionalNumber(op.trimInSec, "trimInSec", Number(item.trimIn ?? 0), 0);
        const trimOut = optionalNumber(op.trimOutSec, "trimOutSec", Number(item.trimOut ?? 0), 0);
        if (trimOut <= trimIn) throw new KiruError("trim_audio needs trimOutSec > trimInSec.");
        item.trimIn = trimIn; item.trimOut = trimOut; item.duration = trimOut - trimIn;
      } else {
        if (!isRecord(op.patch) || !Object.keys(op.patch).length) throw new KiruError("patch_audio.patch must be a non-empty object.");
        for (const [field, value] of Object.entries(op.patch)) {
          if (field === "start") item.start = requireNumber(value, "patch.start", 0);
          else if (field === "volume") item.volume = requireNumber(value, "patch.volume", 0, 1);
          else if (["audioFadeInSec", "audioFadeOutSec"].includes(field)) item[field] = requireNumber(value, `patch.${field}`, 0, 30);
          else if (field === "label" && typeof value === "string") item.label = value;
          else throw new KiruError(`patch_audio does not allow field ${JSON.stringify(field)}.`);
        }
      }
      return { op: name, audioId: item.id };
    }
    case "set_project": {
      if (op.title !== undefined) {
        if (typeof op.title !== "string" || !op.title.trim()) throw new KiruError("set_project.title must be a non-empty string.");
        project.title = op.title;
      }
      if (op.aspect !== undefined) {
        if (!["16:9", "9:16"].includes(op.aspect)) throw new KiruError("set_project.aspect must be '16:9' or '9:16' (9:16 preview-only).");
        project.aspect = op.aspect;
      }
      if (op.hiddenTracks !== undefined) {
        if (!isRecord(op.hiddenTracks)) throw new KiruError("set_project.hiddenTracks must be an object like {\"v2\": true}.");
        project.hiddenTracks = Object.fromEntries(Object.entries(op.hiddenTracks).map(([k, v]) => [k, Boolean(v)]));
      }
      return { op: name, title: project.title, aspect: project.aspect };
    }
    default:
      throw new KiruError(`Unknown operation ${JSON.stringify(name)}. Call kiru_edit_plan_schema and use one of its listed ops.`);
  }
}

export function projectDiff(beforeInput: JsonObject, afterInput: JsonObject, responseMode: ResponseMode = "compact") {
  const before = ensureValid(beforeInput), after = ensureValid(afterInput);
  const beforeClips = new Map((before.clips as JsonObject[]).map((c) => [c.id, c]));
  const afterClips = new Map((after.clips as JsonObject[]).map((c) => [c.id, c]));
  const changedClips = [...beforeClips.keys()].filter((id) => afterClips.has(id) && canonical(beforeClips.get(id)) !== canonical(afterClips.get(id)))
    .sort().map((clipId) => {
      const b = beforeClips.get(clipId)!, a = afterClips.get(clipId)!;
      const fields = [...new Set([...Object.keys(b), ...Object.keys(a)])].filter((k) => canonical(b[k]) !== canonical(a[k])).sort();
      return responseMode === "full"
        ? { clipId, fields, before: Object.fromEntries(fields.map((f) => [f, b[f] ?? null])), after: Object.fromEntries(fields.map((f) => [f, a[f] ?? null])) }
        : { clipId, fields };
    });
  const beforeAudio = new Map((before.audioClips as JsonObject[]).map((a) => [a.id, a]));
  const afterAudio = new Map((after.audioClips as JsonObject[]).map((a) => [a.id, a]));
  const changedAudio = [...beforeAudio.keys()].filter((id) => afterAudio.has(id) && canonical(beforeAudio.get(id)) !== canonical(afterAudio.get(id)))
    .sort().map((audioId) => {
      const b = beforeAudio.get(audioId)!, a = afterAudio.get(audioId)!;
      const fields = [...new Set([...Object.keys(b), ...Object.keys(a)])].filter((k) => canonical(b[k]) !== canonical(a[k])).sort();
      return responseMode === "full"
        ? { audioId, fields, before: Object.fromEntries(fields.map((f) => [f, b[f] ?? null])), after: Object.fromEntries(fields.map((f) => [f, a[f] ?? null])) }
        : { audioId, fields };
    });
  const projectFields = [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((k) => !["clips", "audioClips"].includes(k) && canonical(before[k]) !== canonical(after[k])).sort()
    .map((field) => responseMode === "full" ? { field, before: before[field] ?? null, after: after[field] ?? null } : { field });
  const beforeOrder = (before.clips as JsonObject[]).map((c) => c.id);
  const afterOrder = (after.clips as JsonObject[]).map((c) => c.id);
  const diff: JsonObject = {
    responseMode,
    addedClipIds: (after.clips as JsonObject[]).filter((c) => !beforeClips.has(c.id)).map((c) => c.id),
    removedClipIds: (before.clips as JsonObject[]).filter((c) => !afterClips.has(c.id)).map((c) => c.id),
    changedClips,
    addedAudioIds: (after.audioClips as JsonObject[]).filter((a) => !beforeAudio.has(a.id)).map((a) => a.id),
    removedAudioIds: (before.audioClips as JsonObject[]).filter((a) => !afterAudio.has(a.id)).map((a) => a.id),
    changedAudio, projectFields,
    projectHashBefore: projectHash(before),
    projectHashAfter: projectHash(after),
  };
  if (beforeOrder.join("\u0000") !== afterOrder.join("\u0000")) {
    diff.clipOrderBefore = beforeOrder;
    diff.clipOrderAfter = afterOrder;
  }
  if (responseMode === "full") {
    diff.timelineBefore = timelineSummary(before, "summary").text;
    diff.timelineAfter = timelineSummary(after, "summary").text;
  }
  return diff;
}

export function applyEditPlan(projectInput: JsonObject, plan: unknown, responseMode: ResponseMode = "compact") {
  const before = ensureValid(projectInput);
  if (!isRecord(plan)) throw new KiruError("Edit plan must be an object with operations: [...]. Call kiru_edit_plan_schema.");
  if (!Array.isArray(plan.operations) || !plan.operations.length) throw new KiruError("Edit plan needs a non-empty operations array. Call kiru_edit_plan_schema for examples.");
  if (plan.operations.length > LIMITS.operations) throw new KiruError(`Edit plan has more than ${LIMITS.operations} operations; split it into smaller reviewed plans.`);
  const after = clone(before);
  const results: JsonObject[] = [];
  plan.operations.forEach((operation: any, i: number) => {
    try { results.push(applyOperation(after, operation)); }
    catch (e) { throw new KiruError(`Operation ${i + 1} (${isRecord(operation) ? operation.op ?? "invalid" : "invalid"}) failed: ${e instanceof Error ? e.message : String(e)}`); }
  });
  const validation = validateProject(after);
  if (!validation.ok) throw new KiruError(`Project validation failed after plan: ${validation.errors.slice(0, 8).join(" ")}`);
  const validAfter = validation.project!;
  return {
    project: validAfter,
    info: {
      title: typeof plan.title === "string" ? plan.title : "AI edit plan",
      rationale: typeof plan.rationale === "string" ? plan.rationale : "",
      operations: results, validation: { ok: true, errors: [], warnings: validation.warnings },
      diff: projectDiff(before, validAfter, responseMode),
      beforeHash: hashJson(before), afterHash: hashJson(validAfter),
      beforeDurationSec: round3(timelineGeometry(before).total),
      afterDurationSec: round3(timelineGeometry(validAfter).total),
    },
  };
}

export interface HistoryEntry { label: string; project: JsonObject }
export interface Checkpoint { checkpointId: string; label: string; projectHash: string; project: JsonObject }
export interface KiruState {
  v: 1;
  revision: number;
  parentHash: string | null;
  project: JsonObject;
  undo: HistoryEntry[];
  redo: HistoryEntry[];
  checkpoints: Checkpoint[];
}

function cleanLabel(value: unknown, fallback: string): string {
  const label = typeof value === "string" && value.trim() ? value.trim() : fallback;
  if (label.length > LIMITS.labelChars) throw new KiruError(`State label exceeds ${LIMITS.labelChars} chars.`);
  return label;
}

export function historyProjectBytes(state: KiruState): number {
  const seen = new Map<string, number>();
  const add = (project: JsonObject) => {
    const hash = projectHash(project);
    if (!seen.has(hash)) seen.set(hash, Buffer.byteLength(canonical(project), "utf8"));
  };
  state.undo.forEach((entry) => add(entry.project));
  state.redo.forEach((entry) => add(entry.project));
  state.checkpoints.forEach((entry) => add(entry.project));
  return [...seen.values()].reduce((sum, bytes) => sum + bytes, 0);
}

export function pruneStateHistory(state: KiruState): KiruState {
  const next: KiruState = {
    ...state,
    undo: state.undo.slice(-LIMITS.historyEntries),
    redo: state.redo.slice(-LIMITS.historyEntries),
    checkpoints: state.checkpoints.slice(-LIMITS.checkpoints),
  };
  // Byte budget over unique stored projects. Redo is least valuable, then
  // oldest undo, then oldest checkpoints; keep the newest checkpoint if at
  // all possible so rollback reliability survives a large project.
  while (historyProjectBytes(next) > LIMITS.historyProjectBytes) {
    if (next.redo.length) next.redo.shift();
    else if (next.undo.length) next.undo.shift();
    else if (next.checkpoints.length > 1) next.checkpoints.shift();
    else break;
  }
  return next;
}

export function newState(projectInput: JsonObject): KiruState {
  return { v: 1, revision: 1, parentHash: null, project: ensureValid(projectInput), undo: [], redo: [], checkpoints: [] };
}

function stateSigningSecret(): string {
  return process.env.KIRU_MCP_STATE_SECRET ?? "";
}

export function encodeState(stateInput: KiruState): string {
  const state = pruneStateHistory(stateInput);
  const projects: Record<string, JsonObject> = {};
  const ref = (project: JsonObject) => {
    const valid = ensureValid(project);
    const hash = projectHash(valid);
    projects[hash] = valid;
    return hash;
  };
  const storage = {
    v: 2,
    revision: state.revision,
    parentHash: state.parentHash,
    current: ref(state.project),
    projects,
    undo: state.undo.map((entry) => ({ label: cleanLabel(entry.label, "undo"), projectHash: ref(entry.project) })),
    redo: state.redo.map((entry) => ({ label: cleanLabel(entry.label, "redo"), projectHash: ref(entry.project) })),
    checkpoints: state.checkpoints.map((entry) => ({
      checkpointId: entry.checkpointId,
      label: cleanLabel(entry.label, "checkpoint"),
      projectHash: ref(entry.project),
    })),
  };
  const envelope = { v: 2, digest: hashJson(storage), storage };
  const payload = Buffer.from(JSON.stringify(envelope), "utf8");
  if (payload.length > LIMITS.statePayloadBytes) throw new KiruError(`State payload would be ${payload.length} bytes; remote limit is ${LIMITS.statePayloadBytes}. Export the project JSON and start a fresh state with less history.`);
  const compressed = deflateRawSync(payload, { level: 9 }).toString("base64url");
  let token = `kiru2.${compressed}`;
  const secret = stateSigningSecret();
  if (secret) {
    const signature = createHmac("sha256", secret).update(token).digest("base64url");
    token = `${token}.${signature}`;
  }
  if (token.length > LIMITS.stateTokenChars) throw new KiruError(`State token would be ${token.length} chars; remote limit is ${LIMITS.stateTokenChars}. Export the project JSON and start a fresh state with less history.`);
  return token;
}

function decodeLegacyState(parsed: JsonObject): KiruState {
  if (stateSigningSecret()) throw new KiruError("Unsigned legacy stateToken rejected because signed state tokens are configured. Open the project JSON again to mint a signed token.");
  if (parsed.v !== 1 || !isRecord(parsed.project)) throw new KiruError("stateToken has an unsupported shape/version. Open the project JSON again to mint a fresh token.");
  const cleanHistory = (value: unknown, name: string): HistoryEntry[] => {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > LIMITS.historyEntries) throw new KiruError(`stateToken ${name} history is invalid or too large.`);
    return value.map((entry) => {
      if (!isRecord(entry) || !isRecord(entry.project)) throw new KiruError(`stateToken ${name} history entry is invalid.`);
      return { label: cleanLabel(entry.label, name), project: ensureValid(entry.project) };
    });
  };
  const checkpointsRaw = parsed.checkpoints ?? [];
  if (!Array.isArray(checkpointsRaw) || checkpointsRaw.length > LIMITS.checkpoints) throw new KiruError("stateToken checkpoints are invalid or too large.");
  const checkpointIds = new Set<string>();
  const checkpoints = checkpointsRaw.map((entry: any) => {
    if (!isRecord(entry) || typeof entry.checkpointId !== "string" || !entry.checkpointId || entry.checkpointId.length > 100 || !isRecord(entry.project)) throw new KiruError("stateToken checkpoint entry is invalid.");
    if (checkpointIds.has(entry.checkpointId)) throw new KiruError("stateToken contains duplicate checkpoint IDs.");
    checkpointIds.add(entry.checkpointId);
    const project = ensureValid(entry.project);
    const hash = projectHash(project);
    if (entry.projectHash !== undefined && entry.projectHash !== hash) throw new KiruError("stateToken checkpoint hash does not match its project; token may be corrupted or altered.");
    return { checkpointId: entry.checkpointId, label: cleanLabel(entry.label, "checkpoint"), projectHash: hash, project };
  });
  if (!Number.isInteger(parsed.revision) || parsed.revision <= 0) throw new KiruError("stateToken revision is invalid.");
  return pruneStateHistory({
    v: 1,
    revision: parsed.revision,
    parentHash: typeof parsed.parentHash === "string" ? parsed.parentHash : null,
    project: ensureValid(parsed.project),
    undo: cleanHistory(parsed.undo, "undo"),
    redo: cleanHistory(parsed.redo, "redo"),
    checkpoints,
  });
}

function decodeV2State(token: string): KiruState {
  const parts = token.split(".");
  if (parts.length !== 2 && parts.length !== 3) throw new KiruError("stateToken is not valid KIRU state.");
  const secret = stateSigningSecret();
  if (secret && parts.length !== 3) throw new KiruError("Unsigned stateToken rejected because signed state tokens are configured.");
  if (!secret && parts.length === 3) throw new KiruError("Signed stateToken cannot be verified because KIRU_MCP_STATE_SECRET is not configured on this server.");
  if (secret) {
    const expected = createHmac("sha256", secret).update(`kiru2.${parts[1]}`).digest();
    let supplied: Buffer;
    try { supplied = Buffer.from(parts[2], "base64url"); } catch { throw new KiruError("stateToken signature is invalid."); }
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) throw new KiruError("stateToken signature is invalid; token may be corrupted or altered.");
  }
  let payload: Buffer;
  try {
    payload = inflateRawSync(Buffer.from(parts[1], "base64url"), { maxOutputLength: LIMITS.statePayloadBytes });
  } catch {
    throw new KiruError("stateToken is not valid compressed KIRU state, or exceeds the decoded size limit.");
  }
  let parsed: unknown;
  try { parsed = JSON.parse(payload.toString("utf8")); }
  catch { throw new KiruError("stateToken payload is not valid JSON."); }
  if (!isRecord(parsed) || parsed.v !== 2 || !isRecord(parsed.storage) || typeof parsed.digest !== "string") {
    throw new KiruError("stateToken has an unsupported shape/version. Open the project JSON again to mint a fresh token.");
  }
  if (hashJson(parsed.storage) !== parsed.digest) throw new KiruError("stateToken digest does not match its payload; token may be corrupted or altered.");
  const storage = parsed.storage;
  if (!Number.isInteger(storage.revision) || storage.revision <= 0 || !isRecord(storage.projects) || typeof storage.current !== "string") {
    throw new KiruError("stateToken storage is invalid.");
  }
  const projectByHash = new Map<string, JsonObject>();
  for (const [hash, project] of Object.entries(storage.projects)) {
    if (!/^[a-f0-9]{64}$/.test(hash) || !isRecord(project)) throw new KiruError("stateToken stored project entry is invalid.");
    const valid = ensureValid(project);
    if (projectHash(valid) !== hash) throw new KiruError("stateToken stored project hash mismatch; token may be corrupted or altered.");
    projectByHash.set(hash, valid);
  }
  const lookup = (hash: unknown): JsonObject => {
    if (typeof hash !== "string" || !projectByHash.has(hash)) throw new KiruError("stateToken references a missing stored project.");
    return clone(projectByHash.get(hash)!);
  };
  const cleanRefs = (value: unknown, name: string): HistoryEntry[] => {
    if (!Array.isArray(value) || value.length > LIMITS.historyEntries) throw new KiruError(`stateToken ${name} history is invalid or too large.`);
    return value.map((entry) => {
      if (!isRecord(entry)) throw new KiruError(`stateToken ${name} history entry is invalid.`);
      return { label: cleanLabel(entry.label, name), project: lookup(entry.projectHash) };
    });
  };
  if (!Array.isArray(storage.checkpoints) || storage.checkpoints.length > LIMITS.checkpoints) throw new KiruError("stateToken checkpoints are invalid or too large.");
  const checkpointIds = new Set<string>();
  const checkpoints = storage.checkpoints.map((entry: any) => {
    if (!isRecord(entry) || typeof entry.checkpointId !== "string" || !entry.checkpointId || entry.checkpointId.length > 100) throw new KiruError("stateToken checkpoint entry is invalid.");
    if (checkpointIds.has(entry.checkpointId)) throw new KiruError("stateToken contains duplicate checkpoint IDs.");
    checkpointIds.add(entry.checkpointId);
    const project = lookup(entry.projectHash);
    return { checkpointId: entry.checkpointId, label: cleanLabel(entry.label, "checkpoint"), projectHash: entry.projectHash, project };
  });
  return pruneStateHistory({
    v: 1,
    revision: storage.revision,
    parentHash: typeof storage.parentHash === "string" && /^[a-f0-9]{64}$/.test(storage.parentHash) ? storage.parentHash : null,
    project: lookup(storage.current),
    undo: cleanRefs(storage.undo, "undo"),
    redo: cleanRefs(storage.redo, "redo"),
    checkpoints,
  });
}

export function decodeState(token: unknown): KiruState {
  if (typeof token !== "string" || !token) throw new KiruError("stateToken must be the string returned by kiru_create_project, kiru_open_project, or an edit tool.");
  if (token.length > LIMITS.stateTokenChars) throw new KiruError(`stateToken is too large (${token.length} chars; limit ${LIMITS.stateTokenChars}).`);
  if (token.startsWith("kiru2.")) return decodeV2State(token);
  let parsed: unknown;
  try { parsed = JSON.parse(Buffer.from(token, "base64url").toString("utf8")); }
  catch { throw new KiruError("stateToken is not valid KIRU state. Pass the exact token returned by the previous tool, or open the project JSON again."); }
  if (!isRecord(parsed)) throw new KiruError("stateToken has an unsupported shape/version. Open the project JSON again to mint a fresh token.");
  return decodeLegacyState(parsed);
}

export function resolveState(args: JsonObject): KiruState {
  let state: KiruState;
  if (args.stateToken !== undefined) state = decodeState(args.stateToken);
  else if (args.project !== undefined) state = newState(args.project);
  else throw new KiruError("Pass stateToken from kiru_create_project/kiru_open_project, or pass project JSON directly. Remote KIRU is stateless and starts empty.");
  if (args.expectedRevision !== undefined && args.expectedRevision !== state.revision) {
    throw new KiruError(`Stale state: expected revision ${args.expectedRevision}, but stateToken is revision ${state.revision}. Re-read the latest stateToken before editing.`);
  }
  if (args.expectedProjectHash !== undefined && args.expectedProjectHash !== projectHash(state.project)) {
    throw new KiruError("Stale state: expectedProjectHash does not match this stateToken. Re-read the latest stateToken before editing.");
  }
  return state;
}

export function transitionState(
  state: KiruState,
  project: JsonObject,
  undo: HistoryEntry[],
  redo: HistoryEntry[],
  checkpoints: Checkpoint[],
): KiruState {
  return pruneStateHistory({
    v: 1,
    revision: state.revision + 1,
    parentHash: projectHash(state.project),
    project: ensureValid(project),
    undo,
    redo,
    checkpoints,
  });
}

export function commitState(state: KiruState, project: JsonObject, label: string, checkpointLabel?: string) {
  const priorHash = projectHash(state.project);
  const checkpoint: Checkpoint = {
    checkpointId: `cp-${priorHash.slice(0, 10)}-${state.revision}`,
    label: cleanLabel(checkpointLabel || `Before ${label}`, "checkpoint"),
    projectHash: priorHash,
    project: clone(state.project),
  };
  const next = transitionState(
    state,
    project,
    [...state.undo, { label: cleanLabel(label, "edit"), project: clone(state.project) }],
    [],
    [...state.checkpoints.filter((c) => c.checkpointId !== checkpoint.checkpointId), checkpoint],
  );
  return { state: next, checkpoint: { checkpointId: checkpoint.checkpointId, label: checkpoint.label, projectHash: checkpoint.projectHash } };
}

export function stateResult(stateInput: KiruState, extra: JsonObject = {}, options: StateResultOptions = {}) {
  const state = pruneStateHistory(stateInput);
  const responseMode = options.responseMode ?? "compact";
  const includeProject = options.includeProject ?? responseMode === "full";
  const includeTimeline = options.includeTimeline ?? responseMode === "full";
  const timeline = timelineSummary(state.project, "summary");
  const result: JsonObject = {
    ...extra,
    responseMode,
    stateToken: encodeState(state),
    revision: state.revision,
    parentHash: state.parentHash,
    projectHash: projectHash(state.project),
    projectSummary: {
      title: state.project.title,
      clipCount: timeline.clipCount,
      audioClipCount: timeline.audioClipCount,
      durationSec: timeline.duration.seconds,
    },
    history: {
      undoDepth: state.undo.length, redoDepth: state.redo.length,
      historyProjectBytes: historyProjectBytes(state),
      historyByteBudget: LIMITS.historyProjectBytes,
      checkpoints: state.checkpoints.map(({ checkpointId, label, projectHash: hash }) => ({ checkpointId, label, projectHash: hash })),
    },
  };
  if (includeTimeline) result.timeline = timeline;
  else result.timelineText = timeline.text;
  if (includeProject) result.project = state.project;
  if (responseMode === "full") {
    result.stateNote = "Remote KIRU is stateless: keep this stateToken and pass it to the next tool. Nothing was saved on the server.";
  }
  return result;
}
export function makeCheckpointId() { return `cp-${randomUUID().slice(0, 8)}`; }

export const EDIT_PLAN_SCHEMA: JsonObject = {
  type: "object",
  required: ["operations"],
  properties: {
    title: { type: "string" },
    rationale: { type: "string" },
    operations: {
      type: "array", minItems: 1, maxItems: LIMITS.operations,
      items: {
        type: "object", required: ["op"],
        properties: {
          op: { type: "string", enum: ["add_clip", "delete_clip", "move_clip", "reorder_clips", "trim_clip", "split_clip", "select_ranges", "patch_clip", "set_caption", "set_auto_captions", "apply_shot_look", "apply_template", "add_audio", "delete_audio", "move_audio", "trim_audio", "patch_audio", "set_project"] },
          reason: { type: "string" },
        },
      },
    },
  },
  examples: [{
    title: "Tighten opening",
    rationale: "Storyboard shows a long first shot; transcript hook starts at 1.2s.",
    operations: [
      { op: "trim_clip", clipId: "t1", trimInSec: 1.0, trimOutSec: 4.0, reason: "Remove slow lead-in before the hook." },
      { op: "patch_clip", clipId: "t2", patch: { transitionIn: { type: "dissolve", durationSec: 0.5 } }, reason: "Soften the scene change." },
    ],
  }],
  operationFields: {
    add_clip: "binId, optional id/index/trimInSec/trimOutSec/patch",
    delete_clip: "clipId",
    move_clip: "clipId, toIndex",
    reorder_clips: "clipIds (every current id exactly once)",
    trim_clip: "clipId, trimInSec/trimOutSec in source seconds",
    split_clip: "clipId plus offsetSec inside clip OR atTimelineSec",
    select_ranges: "ranges[{clipId,startOffsetSec,endOffsetSec,id?,transitionIn?}], optional clearAudio",
    patch_clip: "clipId, patch{preset,filter,overlay,sfx,transitionIn,speed,volume,fades,transform,crop,colour,keyframes,speedKeyframes,mask,chromaKey,bgRemoval,autoCaptions,...}",
    set_caption: "clipId, text, startSec, endSec, position, animation",
    set_auto_captions: "clipId, cues[{start,end,text}] in clip-output seconds, max 42 chars/cue",
    apply_shot_look: "clipId, look: pan|push|beat|moody|golden|caption-pop",
    apply_template: "templateId: anime-beat-cut|talking-head|travel (replaces timeline; checkpointed)",
    add_audio: "binId (metadata must include hasAudio=true), startSec, trimInSec, trimOutSec, volume, fadeInSec, fadeOutSec",
    "delete_audio/move_audio/trim_audio/patch_audio": "audioId plus start/trim/patch fields",
    set_project: "title, aspect (16:9|9:16 preview-only), hiddenTracks",
  },
  remoteNote: "Media references are opaque strings such as media/clip-1.mp4. Remote KIRU never fetches URLs or reads local paths.",
};
