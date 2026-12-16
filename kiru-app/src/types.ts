// KIRU v1 — shared types + preset definitions (grades mirror
// remotion-demo/src/anime/presets.ts; the ffmpeg equivalents live in
// the Rust backend's preset_filter()).
// Round 2: clip colours, keyframe motion, audio clips, hidden tracks.

export interface BinClip {
  id: string;
  path: string;
  label: string;
  duration: number; // seconds, from ffprobe
  fps: number;
  width: number;
  height: number;
  hasAudio: boolean;
  thumbPath: string;
}

export type Easing =
  | "linear"
  | "ease-in"
  | "ease-out"
  | "smooth"
  | "fast-start"
  | "slow-end"
  | "custom";

export interface Keyframe {
  t: number; // seconds relative to clip start
  x: number; // Position X %
  y: number; // Position Y %
  easing: Easing;
  cx?: number; // custom Bezier control point x, 0..1
  cy?: number; // custom Bezier control point y, 0..1
  /** Round 7: easing-curve slice this segment plays, exactly like
   *  SpeedKeyframe.easingPhaseStart/End (see SPEED CONTRACT).
   *  Optional — absent = full phase [0, 1], so projects saved
   *  before round 7 load and play exactly as before. Only
   *  meaningful on a keyframe that starts a segment (not the
   *  last). Splitting inside a motion segment writes complementary
   *  slices on both halves so neither restarts the easing.
   *  CONTRACT for the Rust export: animated position must apply
   *  the same renormalised slice (motionEasingPhase validation +
   *  (E(start+(end-start)*v)-E(start))/(E(end)-E(start))) or a
   *  split motion clip will preview one curve and export another. */
  easingPhaseStart?: number;
  easingPhaseEnd?: number;
}

export interface AudioClip {
  id: string;
  binId: string;
  src: string;
  label: string;
  start: number; // timeline seconds
  duration: number;
  trimIn: number;
  trimOut: number;
  color: string;
  volume?: number; // 0..1, default 1 (round 3)
  // Round 3 fix (frontend #19): fades for A1 clips (seconds, local time).
  // Rust already honours these (AudioClip.audio_fade_in/out_sec, serde
  // camelCase, #[serde(default)]) — the UI just never exposed them.
  audioFadeInSec?: number; // default 0
  audioFadeOutSec?: number; // default 0
}

// ---- Round 3: transitions, speed, captions, masks, chroma, audio, filters ----

/** Transition INTO a clip from the previous one. First clip has none. */
export type TransitionType = "fade" | "dissolve" | "wipe" | "zoom" | "blur";
export interface ClipTransition {
  type: TransitionType;
  durationSec: number; // 0.2..1.5; xfade types overlap the previous clip by this much (clamped, see transitionOverlap); "fade" fades in from black over this long at the clip start
}
export const TRANSITION_TYPES: { id: TransitionType; label: string }[] = [
  { id: "fade", label: "Fade to black" },
  { id: "dissolve", label: "Dissolve" },
  { id: "wipe", label: "Wipe" },
  { id: "zoom", label: "Zoom" },
  { id: "blur", label: "Blur" },
];

/** Caption animation, played once when the caption appears in preview. */
export type CaptionAnim = "none" | "pop" | "slide" | "typewriter" | "fade";
export const CAPTION_ANIMS: { id: CaptionAnim; label: string }[] = [
  { id: "none", label: "None" },
  { id: "pop", label: "Pop" },
  { id: "slide", label: "Slide up" },
  { id: "typewriter", label: "Typewriter" },
  { id: "fade", label: "Fade in" },
];

/**
 * Speed keyframe. `t` is seconds into the SOURCE segment (trimIn-relative),
 * i.e. where in the source footage the speed applies — NOT timeline time,
 * because the timeline duration itself depends on the speed curve.
 * `speed` 0.25..4. Easing interpolates to the NEXT keyframe.
 *
 * SPEED CONTRACT (single source of truth — the Rust export must
 * implement the same rule in lib.rs `speed_at`, including the phase
 * fields below):
 * - With NO keyframes, the constant `speed` (base) applies.
 * - With keyframes, the keyframes ARE the curve: before the first
 *   keyframe the FIRST keyframe's speed holds, between two keyframes the
 *   earlier keyframe's easing interpolates, after the last keyframe the
 *   LAST keyframe's speed holds. The first keyframe does NOT ramp from
 *   the base speed before it — a keyframe at t=0 with speed 2 means the
 *   clip plays at 2x from the first frame, even if base speed is 1.
 * - Round 6 phase fields: a segment-start keyframe may carry
 *   `easingPhaseStart`/`easingPhaseEnd` (each 0..1, start < end; absent
 *   means 0/1, so old project JSON is unchanged). They name the slice
 *   [start, end] of the easing curve that this segment plays, RENORMALISED
 *   to the segment's current endpoint speeds: at local progress v the
 *   eased progress is
 *     (E(start + (end-start)*v) - E(start)) / (E(end) - E(start)).
 *   Splitting inside a ramp writes the first half's segment as phase
 *   [start, phaseAtCut] and the second half's as [phaseAtCut, end], so
 *   neither half restarts the easing from phase 0 — the round-5 bug that
 *   grew a 0.25x->4x smooth 8s clip by +0.45s when split at its midpoint.
 *   Because the slice is renormalised to the CURRENT endpoint speeds,
 *   later editing either endpoint speed keeps the curve continuous at
 *   both ends. An invalid phase (non-finite handled as absent, out of
 *   range, or end <= start) falls back to the full [0, 1] phase.
 */
export type SpeedEasing =
  | "linear"
  | "ease-in"
  | "ease-out"
  | "smooth"
  | "fast-start"
  | "slow-end";
export interface SpeedKeyframe {
  t: number;
  speed: number;
  easing: SpeedEasing;
  /** Round 6: easing-curve slice this segment plays (see SPEED
   *  CONTRACT). Optional — absent = full phase [0, 1], so projects
   *  saved before round 6 load and play exactly as before. Only
   *  meaningful on a keyframe that starts a segment (not the last). */
  easingPhaseStart?: number;
  easingPhaseEnd?: number;
}

/** Mask region, percentages 0..100 of the frame. Feather is export-only. */
export interface ClipMask {
  shape: "rect" | "circle";
  x: number; // left %
  y: number; // top %
  w: number; // width %
  h: number; // height %
  feather: number; // 0..50 (px-ish softness in export; preview shows a hard edge)
}

/** Chroma key. Preview CANNOT show real chroma removal (pure CSS has no
 *  colour-keying) — the fields are stored for the Rust/ffmpeg export, and
 *  the UI says so. Do not pretend a hue-rotate is a key.
 *  Round 4: `edgeSoftness` (0..3 px, default 1.5) blurs the keyed alpha
 *  edge in export (denoise + alpha blur); 0 = the round-3 path. */
export interface ChromaKey {
  enabled: boolean;
  color: string; // hex, default "#00FF00"
  similarity: number; // 0..1
  blend: number; // 0..1
  edgeSoftness?: number; // 0..3 px, default 1.5
}

// ---- Round 4: auto captions + background removal ----

/** One auto-caption cue from faster-whisper. start/end are seconds
 *  relative to the clip's timeline start; text is a single line
 *  (<=42 chars — ffmpeg drawtext does not word-wrap). Cues REPLACE the
 *  clip's single caption when generated. */
export interface CaptionCue {
  start: number;
  end: number;
  text: string;
}

/** Screen type for keying: no screen (background removal), green or
 *  blue screen (chroma key / CorridorKey). */
export type BgScreen = "none" | "green" | "blue";

/** No-green-screen background removal on a clip.
 *  mode: "none" | "mediapipe" (preview cutout only — people-only,
 *  soft edges, never drives the export) | "rembg" (export-quality
 *  matte from the rembg sidecar job, u2net, Apache-2.0).
 *  background: "transparent" or a hex colour. H.264 has no alpha, so
 *  "transparent" composites over black in the MP4 export and the RGBA
 *  ProRes cutout the job saved (cutoutPath) is the transparent
 *  deliverable. maskPath is the grayscale mask video the job wrote. */
export interface BgRemoval {
  mode: "none" | "mediapipe" | "rembg";
  background: string; // "transparent" | "#RRGGBB"
  maskPath?: string;
  cutoutPath?: string;
  screen?: BgScreen;
}

/** Map word-level transcription cues onto the video clips they
 *  overlap. Cues are returned per clip as {clipId, cues} with times
 *  relative to each clip's timeline start — the storage contract
 *  for CaptionCue (preview + export both read timeline seconds).
 *
 *  Two cue time-bases, one function:
 *  - `sourceClipId` set (auto captions from a clip's OWN audio):
 *    Whisper cues are SOURCE seconds into the clip's trimmed
 *    segment (caption.py decodes from trimIn), so each cue is
 *    converted through the clip's speed curve with
 *    outputTimeForSource. A 2x clip turns source 1.0-1.5s into
 *    timeline 0.5-0.75s, and a cue at source 4.0-4.5s lands at
 *    2.0-2.25s instead of being dropped as "past the 2.5s clip
 *    end" — the old code compared source seconds against the
 *    speed-aware clipDuration, so the second cue vanished.
 *  - `sourceClipId` unset (A1 audio / picked file): cues are
 *    already timeline seconds from `audioStart`, so they are
 *    mapped (and split at clip boundaries, which are output
 *    time) unchanged.
 *  Conversion happens exactly once, here — preview (activeAutoCue)
 *  and export both consume the stored timeline seconds, so
 *  converting there too would halve them a second time. */
export function mapCuesToClips(
  clips: TimelineClip[],
  audioStart: number,
  cues: CaptionCue[],
  sourceClipId?: string | null
): { clipId: string; cues: CaptionCue[] }[] {
  if (sourceClipId) {
    const clip = clips.find((c) => c.id === sourceClipId);
    if (!clip) return [];
    const dur = clipDuration(clip);
    const list: CaptionCue[] = [];
    for (const cue of cues) {
      const s = outputTimeForSource(clip, Math.max(0, cue.start));
      const e = Math.min(dur, outputTimeForSource(clip, Math.max(0, cue.end)));
      if (e > s + 0.05) {
        list.push({ start: +s.toFixed(3), end: +e.toFixed(3), text: cue.text });
      }
    }
    return list.length > 0 ? [{ clipId: clip.id, cues: list }] : [];
  }
  const starts = clipStarts(clips);
  const out = new Map<string, CaptionCue[]>();
  for (const cue of cues) {
    const gs = audioStart + cue.start;
    const ge = audioStart + cue.end;
    for (let i = 0; i < clips.length; i++) {
      const cs = starts[i] ?? 0;
      const ce = cs + clipDuration(clips[i]);
      const s = Math.max(gs, cs);
      const e = Math.min(ge, ce);
      if (e > s + 0.05) {
        const list = out.get(clips[i].id) ?? [];
        list.push({ start: +(s - cs).toFixed(3), end: +(e - cs).toFixed(3), text: cue.text });
        out.set(clips[i].id, list);
      }
    }
  }
  return [...out.entries()].map(([clipId, c]) => ({ clipId, cues: c }));
}

/** The auto-caption cue active at playhead time `t` (absolute timeline
 *  seconds), if any — same shape as the single-caption check in App.
 *  Stored cues are timeline seconds (mapCuesToClips converts Whisper
 *  source seconds once, at mapping time), so this compares directly
 *  against timeline time — no speed conversion here. */
export function activeAutoCue(
  clips: TimelineClip[],
  t: number,
  geom?: TimelineGeometry
): { clip: TimelineClip; cue: CaptionCue } | null {
  const starts = geom?.starts ?? clipStarts(clips);
  for (let i = 0; i < clips.length; i++) {
    const cs = starts[i] ?? 0;
    for (const cue of clips[i].autoCaptions ?? []) {
      if (t >= cs + cue.start && t <= cs + cue.end && cue.text.trim() !== "") {
        return { clip: clips[i], cue };
      }
    }
  }
  return null;
}

export interface TimelineClip {
  id: string;
  binId: string;
  src: string;
  label: string;
  preset: string; // SHONEN | CYBER | SLICE OF LIFE | DARK
  trimIn: number; // seconds into the source file
  trimOut: number; // seconds into the source file
  overlay: string; // "" | fire | particles | explosion | lightleak
  captionText: string;
  captionStart: number; // seconds, relative to this clip's timeline start
  captionEnd: number;
  captionPosition: "top" | "bottom";
  sfx: string;
  color?: string;
  keyframes?: Keyframe[];
  // Inspector: Transform / Cropping / Color (all optional — old JSON loads
  // with identity defaults). Transform is preview-only in export except
  // scale/position, which the export applies via its crop window.
  posX?: number; // % of frame, -50..50, default 0
  posY?: number; // % of frame, -50..50, default 0
  scaleX?: number; // %, 50..200, default 100
  scaleY?: number; // %, 50..200, default 100
  rotation?: number; // degrees, -180..180, default 0 (preview only)
  anchorX?: number; // %, 0..100, default 50
  anchorY?: number; // %, 0..100, default 50
  cropL?: number; // %, 0..50, default 0
  cropR?: number; // %, 0..50, default 0
  cropT?: number; // %, 0..50, default 0
  cropB?: number; // %, 0..50, default 0
  colExposure?: number; // -100..100, default 0
  colContrast?: number; // -100..100, default 0
  colSaturation?: number; // -100..100, default 0
  colTemp?: number; // -100..100, default 0
  colTint?: number; // -100..100, default 0
  // ---- Round 3 (all optional — old JSON loads with defaults) ----
  transitionIn?: ClipTransition; // into this clip from the previous one
  speed?: number; // constant playback speed, 0.25..4, default 1
  speedKeyframes?: SpeedKeyframe[]; // empty = constant speed
  captionAnim?: CaptionAnim; // default "none"
  mask?: ClipMask; // undefined = no mask
  chromaKey?: ChromaKey; // undefined = off
  volume?: number; // 0..1, default 1
  audioFadeInSec?: number; // default 0
  audioFadeOutSec?: number; // default 0
  filter?: string; // extended grade name (see FILTERS); falls back to preset
  // ---- Round 4 (all optional — old JSON loads with defaults) ----
  autoCaptions?: CaptionCue[]; // faster-whisper cues; replace captionText
  // Round 5 cue-version contract (shared with the Rust builder):
  // version 2 = cue times are timeline seconds converted through the
  // speed curve exactly once. Cues loaded with version missing/<2 may
  // carry the old source-seconds timing, so loading marks them stale
  // (never silently retimes them); the UI offers regenerate / keep.
  autoCaptionsVersion?: number;
  autoCaptionsStale?: boolean;
  bgRemoval?: BgRemoval; // undefined = off
}

/** Clip colour palette — 10 distinct hues, first 10 items. */
export const PALETTE: string[] = [
  "#FF6B2C",
  "#FFD23F",
  "#A3E635",
  "#4ADE80",
  "#2DD4BF",
  "#38BDF8",
  "#5B8CFF",
  "#B07CFF",
  "#F472B6",
  "#FF4D4D",
];

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace("#", "");
  const v = parseInt(h.length === 3 ? h.split("").map((c) => c + c).join("") : h, 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

function rgbToHex(r: number, g: number, b: number): string {
  const p = (n: number) => Math.round(Math.max(0, Math.min(255, n))).toString(16).padStart(2, "0");
  return `#${p(r)}${p(g)}${p(b)}`.toUpperCase();
}

/** Mix a hex colour toward white by amt (0..1). */
export function lighten(hex: string, amt: number): string {
  const [r, g, b] = hexToRgb(hex);
  return rgbToHex(r + (255 - r) * amt, g + (255 - g) * amt, b + (255 - b) * amt);
}

/** Mix a hex colour toward black by amt (0..1) — for dimmed V2 blocks. */
export function dimColor(hex: string, amt = 0.55): string {
  const [r, g, b] = hexToRgb(hex);
  return rgbToHex(r * (1 - amt), g * (1 - amt), b * (1 - amt));
}

/**
 * Next colour for a new clip/audio clip: first palette slot not currently
 * used by any timeline clip or audio clip; after all 10 are used, the same
 * hues lightened (40% white) for items 11-20, more lightened after that.
 */
export function nextColor(
  clips: TimelineClip[],
  audioClips: AudioClip[] = []
): string {
  const used = new Set<string>();
  for (const c of clips) if (c.color) used.add(c.color.toUpperCase());
  for (const a of audioClips) if (a.color) used.add(a.color.toUpperCase());
  const levels = [0, 0.4, 0.6, 0.75, 0.85, 0.92];
  for (const lvl of levels) {
    for (const base of PALETTE) {
      const cand = lvl === 0 ? base : lighten(base, lvl);
      if (!used.has(cand.toUpperCase())) return cand;
    }
  }
  return lighten(PALETTE[0], 0.92);
}

/** Assign colours (in order) to any clip/audio clip missing one. */
export function normalizeColors<T extends { clips: TimelineClip[]; audioClips?: AudioClip[] }>(
  project: T
): T {
  const clips: TimelineClip[] = [];
  const audio: AudioClip[] = [...(project.audioClips ?? [])];
  for (const raw of project.clips) {
    // Round 5: old auto-cues (version missing/<2) may be timed in
    // source seconds from before the speed-conversion fix. Mark them
    // stale on load — do NOT retime them here; the user chooses
    // regenerate or keep-timing in the Titles panel.
    const c = normalizeAutoCaptionVersion(raw);
    if (c.color) {
      clips.push(c);
    } else {
      clips.push({ ...c, color: nextColor(clips, audio.filter((a) => a.color)) });
    }
  }
  const audioOut: AudioClip[] = [];
  for (const a of audio) {
    if (a.color) audioOut.push(a);
    else audioOut.push({ ...a, color: nextColor(clips, audioOut) });
  }
  // Old projects have no aspect — default 16:9 (9:16 is preview-only).
  const rawAspect = (project as { aspect?: string }).aspect;
  const aspect: Aspect = rawAspect === "9:16" ? "9:16" : "16:9";
  return { ...project, aspect, clips, audioClips: audioOut };
}

// ---- Keyframe easing ----

/** Quadratic-Bezier control point (P0=(0,0), P1=(cx,cy), P2=(1,1)). */
export const EASING_CONTROL: Record<Exclude<Easing, "smooth" | "custom">, { cx: number; cy: number }> = {
  linear: { cx: 0.5, cy: 0.5 },
  "ease-in": { cx: 0.85, cy: 0.15 },
  "ease-out": { cx: 0.15, cy: 0.85 },
  "fast-start": { cx: 0.05, cy: 0.95 },
  "slow-end": { cx: 0.25, cy: 0.9 },
};

export const EASING_PRESETS: { id: Easing; label: string }[] = [
  { id: "linear", label: "Linear" },
  { id: "ease-in", label: "Ease In" },
  { id: "ease-out", label: "Ease Out" },
  { id: "smooth", label: "Smooth" },
  { id: "fast-start", label: "Fast Start" },
  { id: "slow-end", label: "Slow End" },
];

/** Same six easings typed for speed keyframes (no "custom" there). */
export const SPEED_EASING_PRESETS: { id: SpeedEasing; label: string }[] =
  EASING_PRESETS as { id: SpeedEasing; label: string }[];

/**
 * Eased progress for input u in [0,1]. Bezier easings use a 64-sample
 * lookup and invert x -> y; "smooth" is smoothstep u*u*(3-2u).
 */
export function evalEasing(easing: Easing, cx: number | undefined, cy: number | undefined, u: number): number {
  const clamped = Math.max(0, Math.min(1, u));
  if (clamped === 0) return 0;
  if (clamped === 1) return 1;
  if (easing === "smooth") return clamped * clamped * (3 - 2 * clamped);
  let px: number;
  let py: number;
  if (easing === "custom") {
    px = cx ?? 0.5;
    py = cy ?? 0.5;
  } else {
    const c = EASING_CONTROL[easing as keyof typeof EASING_CONTROL] ?? { cx: 0.5, cy: 0.5 };
    px = c.cx;
    py = c.cy;
  }
  // Quadratic Bezier P0=(0,0), P1=(px,py), P2=(1,1), 64 samples.
  const N = 64;
  let prevX = 0;
  let prevY = 0;
  for (let i = 1; i <= N; i++) {
    const t = i / N;
    const mt = 1 - t;
    const x = 2 * mt * t * px + t * t;
    const y = 2 * mt * t * py + t * t;
    if (clamped <= x) {
      const span = x - prevX;
      const f = span > 0 ? (clamped - prevX) / span : 0;
      return prevY + (y - prevY) * f;
    }
    prevX = x;
    prevY = y;
  }
  return 1;
}

/** Round to 2 decimals (displayed keyframe / speed values, CSS transforms). */
export function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

/** Round to 1 decimal (displayed keyframe values). */
export function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

/** Validated easing phase for a motion segment-start keyframe:
 *  absent/non-finite fields default to 0/1; an out-of-range or
 *  empty interval falls back to the full phase [0, 1]. Mirrors
 *  speedEasingPhase; the Rust export must apply exactly this. */
export function motionEasingPhase(k: Keyframe): { start: number; end: number } {
  const start =
    typeof k.easingPhaseStart === "number" && Number.isFinite(k.easingPhaseStart)
      ? k.easingPhaseStart
      : 0;
  const end =
    typeof k.easingPhaseEnd === "number" && Number.isFinite(k.easingPhaseEnd)
      ? k.easingPhaseEnd
      : 1;
  if (start < 0 || end > 1 || end <= start) return { start: 0, end: 1 };
  return { start, end };
}

/** Eased progress for one motion segment at local progress v,
 *  honouring the segment-start keyframe's phase slice. */
export function motionSegmentProgress(a: Keyframe, v: number): number {
  const phase = motionEasingPhase(a);
  if (phase.start === 0 && phase.end === 1) return evalEasing(a.easing, a.cx, a.cy, v);
  const eStart = evalEasing(a.easing, a.cx, a.cy, phase.start);
  const eEnd = evalEasing(a.easing, a.cx, a.cy, phase.end);
  if (eEnd <= eStart) return Math.max(0, Math.min(1, v));
  const e = (evalEasing(a.easing, a.cx, a.cy, phase.start + (phase.end - phase.start) * v) - eStart) / (eEnd - eStart);
  return Math.max(0, Math.min(1, e));
}

/** Animated Position {x, y} % for a clip at offset seconds into the clip.
 *  Values are rounded to 2 decimals so the Inspector never shows
 *  unrounded interpolated numbers (e.g. 12.345678%). */
export function animatedPos(clip: TimelineClip, offset: number): { x: number; y: number } {
  const kfs = [...(clip.keyframes ?? [])].sort((a, b) => a.t - b.t);
  if (kfs.length === 0) return { x: round2(num(clip, "posX", 0)), y: round2(num(clip, "posY", 0)) };
  if (kfs.length === 1) return { x: round2(kfs[0].x), y: round2(kfs[0].y) };
  if (offset <= kfs[0].t) return { x: round2(kfs[0].x), y: round2(kfs[0].y) };
  const last = kfs[kfs.length - 1];
  if (offset >= last.t) return { x: round2(last.x), y: round2(last.y) };
  for (let i = 0; i < kfs.length - 1; i++) {
    const a = kfs[i];
    const b = kfs[i + 1];
    if (offset >= a.t && offset <= b.t) {
      const span = b.t - a.t;
      const u = span > 0 ? (offset - a.t) / span : 0;
      const e = motionSegmentProgress(a, u);
      return { x: round2(a.x + (b.x - a.x) * e), y: round2(a.y + (b.y - a.y) * e) };
    }
  }
  return { x: round2(last.x), y: round2(last.y) };
}

export const SFX = ["", "hit", "woosh1", "fastwoosh"];

/** Numeric clip field with its identity default. */
export function num(c: TimelineClip, k: keyof TimelineClip, dflt: number): number {
  const v = c[k];
  return typeof v === "number" && Number.isFinite(v) ? v : dflt;
}

/** Max auto-caption cue length (chars). ffmpeg drawtext does not
 *  word-wrap and its auto-fit floors at 30px, so a longer line
 *  overflows the 1280px frame — the editor and validation both cap
 *  at this. Whisper's sidecar already groups at 42 (caption.py). */
export const MAX_CUE_CHARS = 42;

/** Where the video content sits inside its element under
 *  object-fit (`contain` letterboxes, `cover` crops), as fractions
 *  of the element box. */
export function videoContentRect(
  boxW: number,
  boxH: number,
  vidW: number,
  vidH: number,
  fit: "contain" | "cover" = "contain"
): { x: number; y: number; w: number; h: number } {
  if (boxW <= 0 || boxH <= 0 || vidW <= 0 || vidH <= 0) return { x: 0, y: 0, w: 1, h: 1 };
  const s = fit === "cover" ? Math.max(boxW / vidW, boxH / vidH) : Math.min(boxW / vidW, boxH / vidH);
  const w = (vidW * s) / boxW;
  const h = (vidH * s) / boxH;
  return { x: (1 - w) / 2, y: (1 - h) / 2, w, h };
}

/**
 * Map a click in monitor-box fractions (0..1 across the .video-box)
 * to source-frame fractions, through the clip's program-monitor
 * transform — the inverse of clipTransformAt + transform-origin +
 * object-fit. The monitor shows the frame transformed (translate /
 * rotate / scale about the anchor, e.g. 150% scale + pan
 * keyframes); the MediaPipe mask lives in raw-frame coordinates,
 * so sampling the mask at the raw click point misses the subject
 * (round-4 fix #9: girl at x≈880 on screen, x≈665 in the raw
 * frame). Returns null when the click lands outside the frame
 * (letterbox bars, or transformed out of view).
 *
 * Inverse of p' = O + T + R·S·(p − O): p = O + S⁻¹·R⁻¹·(p' − O − T).
 */
export function monitorClickToSource(
  clip: TimelineClip,
  offset: number,
  boxX: number,
  boxY: number,
  content: { x: number; y: number; w: number; h: number }
): { x: number; y: number } | null {
  // Click -> element-local fraction, then into the letterboxed
  // content rect -> frame fraction BEFORE the CSS transform.
  const fx = (boxX - content.x) / content.w;
  const fy = (boxY - content.y) / content.h;
  if (fx < 0 || fx > 1 || fy < 0 || fy > 1) return null;
  const pos = animatedPos(clip, offset);
  const ax = num(clip, "anchorX", 50) / 100;
  const ay = num(clip, "anchorY", 50) / 100;
  const sx = num(clip, "scaleX", 100) / 100;
  const sy = num(clip, "scaleY", 100) / 100;
  const rad = (num(clip, "rotation", 0) * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const dx = fx - ax - pos.x / 100;
  const dy = fy - ay - pos.y / 100;
  // R⁻¹·(dx,dy) = (cos·dx + sin·dy, −sin·dx + cos·dy); then S⁻¹.
  const rx = cos * dx + sin * dy;
  const ry = -sin * dx + cos * dy;
  const px = ax + rx / sx;
  const py = ay + ry / sy;
  if (px < 0 || px > 1 || py < 0 || py > 1) return null;
  // Round 5: the visible picture is also clipped by Cropping and by
  // the clip Mask — a click whose source point falls in a cropped-away
  // or masked-out region is not on the visible subject, so it maps to
  // null exactly like a letterbox click.
  const cropL = num(clip, "cropL", 0) / 100;
  const cropR = num(clip, "cropR", 0) / 100;
  const cropT = num(clip, "cropT", 0) / 100;
  const cropB = num(clip, "cropB", 0) / 100;
  if (px < cropL || px > 1 - cropR || py < cropT || py > 1 - cropB) return null;
  const m = clip.mask;
  if (m) {
    const mx = m.x / 100;
    const my = m.y / 100;
    const mw = m.w / 100;
    const mh = m.h / 100;
    if (mw <= 0 || mh <= 0) return null;
    if (m.shape === "circle") {
      const ex = (px - (mx + mw / 2)) / (mw / 2);
      const ey = (py - (my + mh / 2)) / (mh / 2);
      if (ex * ex + ey * ey > 1) return null;
    } else if (px < mx || px > mx + mw || py < my || py > my + mh) {
      return null;
    }
  }
  return { x: px, y: py };
}

/** CSS transform for the preview <video> from the clip's Transform. */
export function clipTransform(c: TimelineClip): string {
  return clipTransformAt(c, num(c, "posX", 0), num(c, "posY", 0));
}

/** CSS transform with an explicit Position (used for keyframe animation). */
export function clipTransformAt(c: TimelineClip, x: number, y: number): string {
  const sx = num(c, "scaleX", 100) / 100;
  const sy = num(c, "scaleY", 100) / 100;
  const r = num(c, "rotation", 0);
  return `translate(${x}%, ${y}%) rotate(${r}deg) scale(${sx}, ${sy})`;
}

/** CSS clip-path for the preview from the clip's Cropping (percent). */
export function clipCrop(c: TimelineClip): string {
  const t = num(c, "cropT", 0);
  const r = num(c, "cropR", 0);
  const b = num(c, "cropB", 0);
  const l = num(c, "cropL", 0);
  return t || r || b || l ? `inset(${t}% ${r}% ${b}% ${l}%)` : "";
}

/** CSS filter for the preview: preset grade + Color sliders.
 *  Round 3: `filter` (extended FILTERS name) wins; old projects only have
 *  `preset`, which still works. */
export function clipColorFilter(c: TimelineClip): string {
  const base = FILTERS[c.filter ?? c.preset]?.grade ?? PRESETS[c.preset]?.grade ?? "";
  const ex = num(c, "colExposure", 0);
  const co = num(c, "colContrast", 0);
  const sa = num(c, "colSaturation", 0);
  const te = num(c, "colTemp", 0);
  const ti = num(c, "colTint", 0);
  const extra = [
    ex ? `brightness(${(1 + ex * 0.003).toFixed(3)})` : "",
    co ? `contrast(${(1 + co * 0.005).toFixed(3)})` : "",
    sa ? `saturate(${(1 + sa * 0.01).toFixed(3)})` : "",
    te ? `hue-rotate(${(te * 0.2).toFixed(1)}deg)` : "",
    ti > 0 ? `sepia(${(ti * 0.004).toFixed(3)})` : "",
    ti < 0 ? `hue-rotate(${(-ti * 0.2).toFixed(1)}deg)` : "",
  ]
    .filter(Boolean)
    .join(" ");
  return [base, extra].filter(Boolean).join(" ");
}

/** Canvas aspect. "16:9" is the shipped export; "9:16" is PREVIEW-ONLY
 *  for now — the Rust export still renders 1280x720 and ignores this
 *  field (serde ignores unknown fields), so the UI must never claim a
 *  9:16 export works until the backend implements it. */
export type Aspect = "16:9" | "9:16";

export interface Project {
  title: string;
  fps: number;
  width: number;
  height: number;
  aspect?: Aspect; // default "16:9"; "9:16" changes the preview only (see above)
  bin: BinClip[];
  clips: TimelineClip[];
  audioClips?: AudioClip[];
  hiddenTracks?: Record<string, boolean>;
}

export const FPS = 30;

export const PRESETS: Record<
  string,
  { accent: string; grade: string; label: string }
> = {
  SHONEN: {
    accent: "#ff6b2c",
    grade: "saturate(1.3) contrast(1.12)",
    label: "Shonen — punchy, warm",
  },
  CYBER: {
    accent: "#ff6b2c",
    grade: "saturate(1.4) contrast(1.15) hue-rotate(-8deg)",
    label: "Cyber — cool, neon",
  },
  "SLICE OF LIFE": {
    accent: "#ff6b2c",
    grade: "saturate(1.2) contrast(1.05) brightness(1.05)",
    label: "Slice of Life — soft, warm",
  },
  DARK: {
    accent: "#ff6b2c",
    grade: "saturate(1.25) contrast(1.2) brightness(0.95)",
    label: "Dark — moody, vignette",
  },
};

/**
 * Round 3 — full filter library. The 4 original presets plus 8 more grades.
 * `grade` is the CSS filter string used in preview; the Rust export maps
 * the NAME to its ffmpeg equivalent (same as it already does for presets).
 * `swatch` is only the fallback tint when no clip frame is available —
 * the Effects tab renders each card from a real frame of the selected
 * clip with the grade applied. The 4 presets used to share one identical
 * generic gradient; each now has its own tint matching its look.
 */
const PRESET_SWATCHES: Record<string, string> = {
  SHONEN: "linear-gradient(135deg,#ffd23f,#ff6b2c 55%,#b3261e)",
  CYBER: "linear-gradient(135deg,#00e5ff,#2563eb 55%,#7a2bff)",
  "SLICE OF LIFE": "linear-gradient(135deg,#ffe9f3,#ffb3d9 50%,#a3e635)",
  DARK: "linear-gradient(135deg,#4b5563,#111827 60%,#000000)",
};
export const FILTERS: Record<
  string,
  { accent: string; grade: string; label: string; swatch: string }
> = {
  ...Object.fromEntries(
    Object.entries(PRESETS).map(([k, v]) => [
      k,
      { ...v, swatch: PRESET_SWATCHES[k] ?? "linear-gradient(135deg,#888888,#222222)" },
    ])
  ),
  VIVID: {
    accent: "#ff6b2c",
    grade: "saturate(1.8) contrast(1.2)",
    label: "Vivid — colour, maxed",
    swatch: "linear-gradient(135deg,#ff3d00,#ffd23f 50%,#00e5ff)",
  },
  MONO: {
    accent: "#e8e8e8",
    grade: "grayscale(1) contrast(1.1)",
    label: "Mono — black and white",
    swatch: "linear-gradient(135deg,#ffffff,#9a9a9a 50%,#111111)",
  },
  WARM: {
    accent: "#ffb347",
    grade: "sepia(0.35) saturate(1.3) brightness(1.05)",
    label: "Warm — golden hour",
    swatch: "linear-gradient(135deg,#ffe9a8,#ffb347 50%,#c96f1e)",
  },
  COOL: {
    accent: "#38bdf8",
    grade: "saturate(1.2) hue-rotate(15deg) brightness(1.02)",
    label: "Cool — blue shadows",
    swatch: "linear-gradient(135deg,#a8e6ff,#38bdf8 50%,#1e3a8a)",
  },
  VINTAGE: {
    accent: "#d9a05b",
    grade: "sepia(0.5) contrast(0.95) brightness(1.05)",
    label: "Vintage — faded film",
    swatch: "linear-gradient(135deg,#f3e2c7,#d9a05b 50%,#8a6d3b)",
  },
  NOIR: {
    accent: "#9a9a9a",
    grade: "grayscale(1) contrast(1.4) brightness(0.9)",
    label: "Noir — hard monochrome",
    swatch: "linear-gradient(135deg,#eeeeee,#555555 55%,#000000)",
  },
  NEON: {
    accent: "#ff2fb3",
    grade: "saturate(2) contrast(1.25) hue-rotate(-15deg)",
    label: "Neon — electric colour",
    swatch: "linear-gradient(135deg,#ff2fb3,#7a2bff 50%,#00e5ff)",
  },
  PASTEL: {
    accent: "#ffb3d9",
    grade: "saturate(0.8) contrast(0.9) brightness(1.1)",
    label: "Pastel — soft and light",
    swatch: "linear-gradient(135deg,#ffd9ec,#ffb3d9 50%,#b3e5ff)",
  },
};
export const FILTER_NAMES = Object.keys(FILTERS);

export const OVERLAYS = ["", "fire", "particles", "explosion", "lightleak"];

/** Round 6 director-style shot presets: plain-language looks that
 *  edit EXISTING footage through fields KIRU already exports
 *  (motion keyframes, filters, colour, transition, caption anim).
 *  No generation. Pure patch — caller confirms overwrite + undo. */
export type ShotPresetId = "pan" | "push" | "beat" | "moody" | "golden" | "caption-pop";
export const SHOT_PRESETS: { id: ShotPresetId; label: string; desc: string }[] = [
  { id: "pan", label: "Pan reveal", desc: "Slow sideways move across the shot" },
  { id: "push", label: "Push-in feel", desc: "Closer framing with a slow drift" },
  { id: "beat", label: "Beat cut", desc: "Zoom cut in + caption pop" },
  { id: "moody", label: "Moody light", desc: "Dark, cooler, more contrast" },
  { id: "golden", label: "Golden light", desc: "Warm sunset colour" },
  { id: "caption-pop", label: "Caption pop", desc: "Caption pops in" },
];
export function applyShotPreset(clip: TimelineClip, id: ShotPresetId): Partial<TimelineClip> {
  const dur = Math.max(0.1, clipDuration(clip));
  switch (id) {
    case "pan":
      return { scaleX: 120, scaleY: 120, keyframes: [
        { t: 0, x: -8, y: 0, easing: "smooth" },
        { t: dur, x: 8, y: 0, easing: "smooth" },
      ] };
    case "push":
      return { scaleX: 135, scaleY: 135, keyframes: [
        { t: 0, x: 0, y: 4, easing: "smooth" },
        { t: dur, x: 0, y: -4, easing: "smooth" },
      ] };
    case "beat":
      return {
        transitionIn: { type: "zoom", durationSec: 0.3 },
        captionAnim: "pop",
        captionStart: Math.min(clip.captionStart || 0, Math.max(0, dur - 0.5)),
        captionEnd: Math.max(Math.min(clip.captionEnd || dur, dur), Math.min(dur, (clip.captionStart || 0) + 0.5)),
      };
    case "moody":
      return { filter: "DARK", preset: "DARK", colExposure: -10, colContrast: 15, colSaturation: -10, colTemp: -10 };
    case "golden":
      return { filter: "WARM", colExposure: 5, colContrast: 5, colSaturation: 10, colTemp: 20 };
    case "caption-pop":
      return {
        captionAnim: "pop",
        captionStart: Math.min(clip.captionStart || 0, Math.max(0, dur - 0.5)),
        captionEnd: Math.max(Math.min(clip.captionEnd || dur, dur), Math.min(dur, (clip.captionStart || 0) + 0.5)),
      };
  }
}

export function clipDuration(c: TimelineClip): number {
  // Round 3: timeline duration is OUTPUT time — source length divided by
  // speed. Constant speed: exact. Speed keyframes: integral of 1/speed
  // over the source segment (round 6: segment-aware exact/adaptive
  // integration, replacing the fixed 128-step midpoint rule whose grid
  // changed when a clip was split), so the timeline stays honest
  // instead of pretending ramps cost nothing. A non-finite trim has
  // no duration (0), rather
  // than poisoning every timeline total with NaN.
  const raw = c.trimOut - c.trimIn;
  const src = Number.isFinite(raw) ? Math.max(0, raw) : 0;
  return outputTimeForSource(c, src);
}

/** Base (constant) speed of a clip, clamped 0.25..4. */
export function baseSpeed(c: TimelineClip): number {
  const s = typeof c.speed === "number" && Number.isFinite(c.speed) ? c.speed : 1;
  return Math.max(0.25, Math.min(4, s));
}

function clampSpeedValue(s: number): number {
  return Math.max(0.25, Math.min(4, s));
}

/** Validated easing phase for a segment-start keyframe (see SPEED
 *  CONTRACT): absent/non-finite fields default to 0/1; an out-of-range
 *  or empty interval falls back to the full phase [0, 1]. The Rust
 *  export must apply exactly this validation. */
export function speedEasingPhase(k: SpeedKeyframe): { start: number; end: number } {
  const start =
    typeof k.easingPhaseStart === "number" && Number.isFinite(k.easingPhaseStart)
      ? k.easingPhaseStart
      : 0;
  const end =
    typeof k.easingPhaseEnd === "number" && Number.isFinite(k.easingPhaseEnd)
      ? k.easingPhaseEnd
      : 1;
  if (start < 0 || end > 1 || end <= start) return { start: 0, end: 1 };
  return { start, end };
}

/** Speed keyframes as the curve actually reads them: finite t/speed
 *  only, sorted by t, duplicate t (within 1us) collapsed to the LAST
 *  one — mirroring Rust `speed_points`, so preview and export read the
 *  same point list. */
function normalizedSpeedKeyframes(c: TimelineClip): SpeedKeyframe[] {
  const sorted = [...(c.speedKeyframes ?? [])]
    .filter((k) => Number.isFinite(k.t) && Number.isFinite(k.speed))
    .sort((a, b) => a.t - b.t);
  const out: SpeedKeyframe[] = [];
  for (const k of sorted) {
    const prev = out[out.length - 1];
    if (prev && Math.abs(k.t - prev.t) < 1e-6) out[out.length - 1] = k;
    else out.push(k);
  }
  return out;
}

/** One ramp segment with its phase slice pre-evaluated, so integrating
 *  it does not re-evaluate E(phaseStart)/E(phaseEnd) at every sample. */
interface SpeedSegment {
  a: SpeedKeyframe;
  b: SpeedKeyframe;
  sa: number; // clamped endpoint speeds
  sb: number;
  phaseStart: number;
  phaseSpan: number;
  eStart: number; // E(phaseStart)
  eSpan: number; // E(phaseEnd) - E(phaseStart)
}

function makeSpeedSegment(a: SpeedKeyframe, b: SpeedKeyframe): SpeedSegment {
  const phase = speedEasingPhase(a);
  const eStart = evalEasing(a.easing, undefined, undefined, phase.start);
  const eEnd = evalEasing(a.easing, undefined, undefined, phase.end);
  return {
    a,
    b,
    sa: clampSpeedValue(a.speed),
    sb: clampSpeedValue(b.speed),
    phaseStart: phase.start,
    phaseSpan: phase.end - phase.start,
    eStart,
    eSpan: eEnd - eStart,
  };
}

function speedOnSegment(seg: SpeedSegment, x: number): number {
  const span = seg.b.t - seg.a.t;
  const v = span > 0 ? Math.max(0, Math.min(1, (x - seg.a.t) / span)) : 0;
  let e: number;
  if (seg.phaseStart === 0 && seg.phaseSpan === 1) {
    e = evalEasing(seg.a.easing, undefined, undefined, v);
  } else if (seg.eSpan > 0) {
    // Renormalised phase slice (SPEED CONTRACT): the segment plays
    // E over [phaseStart, phaseEnd] only, stretched to its endpoints.
    e =
      (evalEasing(seg.a.easing, undefined, undefined, seg.phaseStart + seg.phaseSpan * v) -
        seg.eStart) /
      seg.eSpan;
  } else {
    e = v;
  }
  e = Math.max(0, Math.min(1, e));
  return clampSpeedValue(seg.sa + (seg.sb - seg.sa) * e);
}

/** Speed at a source offset (seconds into the trimmed source segment).
 *  Single source of truth — see the SPEED CONTRACT on SpeedKeyframe.
 *  With keyframes, the first keyframe's speed holds before it and the
 *  last keyframe's speed holds after it; there is NO ramp from the base
 *  speed into the first keyframe. A NaN offset reads as offset 0. */
export function speedAt(c: TimelineClip, srcOffset: number): number {
  const base = baseSpeed(c);
  const kfs = normalizedSpeedKeyframes(c);
  if (kfs.length === 0) return base;
  const x = Number.isNaN(srcOffset) ? 0 : srcOffset;
  if (x <= kfs[0].t) return clampSpeedValue(kfs[0].speed);
  const last = kfs[kfs.length - 1];
  if (x >= last.t) return clampSpeedValue(last.speed);
  for (let i = 0; i < kfs.length - 1; i++) {
    const a = kfs[i];
    const b = kfs[i + 1];
    if (x >= a.t && x <= b.t) return speedOnSegment(makeSpeedSegment(a, b), x);
  }
  return clampSpeedValue(last.speed);
}

/** A maximal source interval over which speed is either constant
 *  (before the first / after the last keyframe, or equal endpoint
 *  speeds) or one ramp segment. Splitting the integral at keyframe
 *  times means each piece integrates on its own (exactly for
 *  linear/Bezier easings, adaptive Simpson for smooth) to well under
 *  1ms instead of depending on a fixed grid. */
interface SpeedInterval {
  x0: number;
  x1: number;
  constantSpeed: number | null;
  segment: SpeedSegment | null;
}

function speedIntervals(kfs: SpeedKeyframe[], lo: number, hi: number): SpeedInterval[] {
  const cuts = [lo, hi];
  for (const k of kfs) {
    if (k.t > lo && k.t < hi) cuts.push(k.t);
  }
  cuts.sort((a, b) => a - b);
  const first = kfs[0];
  const last = kfs[kfs.length - 1];
  const intervals: SpeedInterval[] = [];
  for (let i = 0; i < cuts.length - 1; i++) {
    const x0 = cuts[i];
    const x1 = cuts[i + 1];
    if (x1 <= x0) continue;
    const mid = (x0 + x1) / 2;
    if (mid <= first.t) {
      intervals.push({ x0, x1, constantSpeed: clampSpeedValue(first.speed), segment: null });
    } else if (mid >= last.t) {
      intervals.push({ x0, x1, constantSpeed: clampSpeedValue(last.speed), segment: null });
    } else {
      let segment: SpeedSegment | null = null;
      for (let j = 0; j < kfs.length - 1; j++) {
        if (mid >= kfs[j].t && mid <= kfs[j + 1].t) {
          segment = makeSpeedSegment(kfs[j], kfs[j + 1]);
          break;
        }
      }
      intervals.push({
        x0,
        x1,
        constantSpeed: segment && segment.sa === segment.sb ? segment.sa : null,
        segment,
      });
    }
  }
  return intervals;
}

function adaptiveSimpson(
  f: (x: number) => number,
  a: number,
  b: number,
  eps: number,
  maxDepth: number
): number {
  const c = (a + b) / 2;
  const fa = f(a);
  const fb = f(b);
  const fc = f(c);
  const whole = ((b - a) / 6) * (fa + 4 * fc + fb);
  function recurse(
    a: number,
    b: number,
    eps: number,
    whole: number,
    fa: number,
    fb: number,
    fc: number,
    depth: number
  ): number {
    const c = (a + b) / 2;
    const d = (a + c) / 2;
    const e = (c + b) / 2;
    const fd = f(d);
    const fe = f(e);
    const left = ((c - a) / 6) * (fa + 4 * fd + fc);
    const right = ((b - c) / 6) * (fc + 4 * fe + fb);
    const delta = left + right - whole;
    if (depth <= 0 || Math.abs(delta) <= 15 * eps) return left + right + delta / 15;
    return (
      recurse(a, c, eps / 2, left, fa, fc, fd, depth - 1) +
      recurse(c, b, eps / 2, right, fc, fb, fe, depth - 1)
    );
  }
  return recurse(a, b, eps, whole, fa, fb, fc, maxDepth);
}

/** Integral of 1/speed over a piece where speed moves linearly from
 *  s0 to s1: len * ln(s1/s0) / (s1-s0), written with log1p so it stays
 *  accurate when s1 is close to s0. */
function linearSpeedOutput(len: number, s0: number, s1: number): number {
  if (len <= 0) return 0;
  const d = s1 - s0;
  if (d === 0) return len / s0;
  return (len * Math.log1p(d / s0)) / d;
}

/** Output seconds for source [x0, x1] inside one speed interval. */
function speedIntervalOutput(iv: SpeedInterval, x0 = iv.x0, x1 = iv.x1): number {
  if (x1 <= x0) return 0;
  if (iv.constantSpeed !== null) return (x1 - x0) / iv.constantSpeed;
  const seg = iv.segment;
  if (!seg) return 0;
  if (seg.a.easing === "smooth") {
    // Smoothstep speed is a cubic — no elementary integral — but it
    // is analytic, so adaptive Simpson converges reliably. Tolerance
    // scales with interval length (~1e-9s per source second), far
    // under the 1ms split-fidelity budget even for hour-long ramps.
    const eps = 1e-9 * Math.max(1, x1 - x0);
    return adaptiveSimpson((x) => 1 / speedOnSegment(seg, x), x0, x1, eps, 18);
  }
  // Linear and Bezier easings: evalEasing's Bezier is a 64-sample
  // piecewise-linear lookup, so speed is piecewise LINEAR in source
  // time between lookup breakpoints and each piece integrates
  // exactly (linearSpeedOutput). A fixed/adaptive grid over the
  // kinked lookup integrand is both slower and less accurate — it
  // mis-integrated a 60s ease-out ramp by 0.08ms in testing.
  const control = EASING_CONTROL[seg.a.easing as keyof typeof EASING_CONTROL];
  const points: { x: number; speed: number }[] = [
    { x: x0, speed: speedOnSegment(seg, x0) },
  ];
  if (control && seg.a.easing !== "linear" && seg.eSpan > 0) {
    const span = seg.b.t - seg.a.t;
    for (let i = 1; i < 64; i++) {
      const t = i / 64;
      const mt = 1 - t;
      const u = 2 * mt * t * control.cx + t * t;
      if (u <= seg.phaseStart || u >= seg.phaseStart + seg.phaseSpan) continue;
      const x = seg.a.t + ((u - seg.phaseStart) / seg.phaseSpan) * span;
      if (x <= x0 || x >= x1) continue;
      const y = 2 * mt * t * control.cy + t * t;
      const e = Math.max(0, Math.min(1, (y - seg.eStart) / seg.eSpan));
      points.push({ x, speed: clampSpeedValue(seg.sa + (seg.sb - seg.sa) * e) });
    }
  }
  points.push({ x: x1, speed: speedOnSegment(seg, x1) });
  let total = 0;
  for (let i = 0; i < points.length - 1; i++) {
    total += linearSpeedOutput(
      points[i + 1].x - points[i].x,
      points[i].speed,
      points[i + 1].speed
    );
  }
  return total;
}

/** Output (timeline) seconds consumed by `srcOffset` source seconds:
 *  integral of 1/speed over [0, srcOffset]. Exact for constant speed
 *  (srcOffset / speed); segment-aware exact/adaptive integration
 *  for ramps (see speedIntervalOutput).
 *  NaN/negative offsets consume 0; +Infinity consumes Infinity. */
export function outputTimeForSource(c: TimelineClip, srcOffset: number): number {
  if (Number.isNaN(srcOffset) || srcOffset <= 0) return 0;
  const kfs = normalizedSpeedKeyframes(c);
  if (kfs.length === 0) return srcOffset / baseSpeed(c);
  if (!Number.isFinite(srcOffset)) return Infinity;
  let total = 0;
  for (const iv of speedIntervals(kfs, 0, srcOffset)) total += speedIntervalOutput(iv);
  return total;
}

/** Inverse of outputTimeForSource: source seconds for `outOffset` output
 *  seconds, clamped to the trimmed source length. Exact for constant
 *  speed (outOffset * speed); for ramps, walks the same segment
 *  intervals the integral uses and solves inside the containing
 *  segment with safeguarded Newton (derivative 1/speed), so the two
 *  directions agree to well under 1ms. NaN/negative offsets map to 0. */
export function sourceTimeForOutput(c: TimelineClip, outOffset: number): number {
  if (Number.isNaN(outOffset) || outOffset <= 0) return 0;
  const raw = c.trimOut - c.trimIn;
  const srcLen = Number.isFinite(raw) ? Math.max(0, raw) : 0;
  if (srcLen <= 0) return 0;
  const kfs = normalizedSpeedKeyframes(c);
  if (kfs.length === 0) return Math.min(srcLen, outOffset * baseSpeed(c));
  let acc = 0;
  for (const iv of speedIntervals(kfs, 0, srcLen)) {
    const ivOut = speedIntervalOutput(iv);
    if (acc + ivOut >= outOffset) {
      const remaining = outOffset - acc;
      if (iv.constantSpeed !== null) {
        return Math.min(srcLen, iv.x0 + remaining * iv.constantSpeed);
      }
      const seg = iv.segment;
      if (!seg) return iv.x1;
      let lo = iv.x0;
      let hi = iv.x1;
      let x = Math.max(
        lo,
        Math.min(hi, iv.x0 + remaining * speedOnSegment(seg, (iv.x0 + iv.x1) / 2))
      );
      for (let iter = 0; iter < 60; iter++) {
        const err = speedIntervalOutput(iv, iv.x0, x) - remaining;
        if (Math.abs(err) <= 1e-10) return x;
        if (err > 0) hi = x;
        else lo = x;
        if (hi - lo <= 1e-12) return (lo + hi) / 2;
        const newton = x - err * speedOnSegment(seg, x);
        x = Number.isFinite(newton) && newton > lo && newton < hi ? newton : (lo + hi) / 2;
      }
      return x;
    }
    acc += ivOut;
  }
  return srcLen;
}

/** CSS clip-path for a mask (percent of frame). Rect = inset; circle =
 *  ellipse centred on the mask rect. Feather is NOT applied here — CSS
 *  clip-path has no feathered edge; feather is export-only (see ChromaKey
 *  comment). Returns "" for no mask. */
export function maskClipPath(c: TimelineClip): string {
  const m = c.mask;
  if (!m) return "";
  const x = Math.max(0, Math.min(100, m.x));
  const y = Math.max(0, Math.min(100, m.y));
  const w = Math.max(0, Math.min(100 - x, m.w));
  const h = Math.max(0, Math.min(100 - y, m.h));
  if (w <= 0 || h <= 0) return "";
  if (m.shape === "circle") {
    return `ellipse(${w / 2}% ${h / 2}% at ${x + w / 2}% ${y + h / 2}%)`;
  }
  return `inset(${y}% ${100 - x - w}% ${100 - y - h}% ${x}%)`;
}

/** Effective volume at an output offset within the clip, with fades. */
export function volumeAt(c: TimelineClip, outOffset: number): number {
  const base = typeof c.volume === "number" && Number.isFinite(c.volume) ? c.volume : 1;
  const dur = clipDuration(c);
  const fi = c.audioFadeInSec ?? 0;
  const fo = c.audioFadeOutSec ?? 0;
  let f = 1;
  if (fi > 0) f = Math.min(f, Math.max(0, outOffset / fi));
  if (fo > 0) f = Math.min(f, Math.max(0, (dur - outOffset) / fo));
  return Math.max(0, Math.min(1, base * f));
}

/** True for transition types that are xfade joins (they overlap the
 *  previous clip). "fade" is a fade-in from black on the clip itself —
 *  no overlap. Mirrors Rust lib.rs `xfade_name`. */
export function isXfadeTransition(type: TransitionType): boolean {
  return type === "dissolve" || type === "wipe" || type === "zoom" || type === "blur";
}

/** Overlap in seconds this clip's transition takes from the previous
 *  clip (0 for fade/none). Mirrors Rust lib.rs `transition_overlap`:
 *  the configured duration, clamped to 90% of both neighbours. */
export function transitionOverlap(c: TimelineClip, prevEff: number, ownEff: number): number {
  const tr = c.transitionIn;
  if (!tr || !isXfadeTransition(tr.type)) return 0;
  const d = tr.durationSec > 0 ? tr.durationSec : 0.5;
  return Math.max(0, Math.min(d, prevEff * 0.9, ownEff * 0.9));
}

/** Fade-in duration (seconds) for a "fade" transition, else 0.
 *  Mirrors Rust lib.rs `fade_in_duration`. */
export function fadeInDuration(c: TimelineClip): number {
  const tr = c.transitionIn;
  if (tr && tr.type === "fade") return tr.durationSec > 0 ? tr.durationSec : 0.5;
  return 0;
}

/**
 * Transition window for a playhead time t (overlap-aware, mirrors the
 * Rust export). An xfade transition plays across [start, start+overlap],
 * where start is the incoming clip's (overlap-shifted) timeline start —
 * the window ends exactly at the previous clip's end. A "fade" plays
 * across [start, start+fadeDur] as a fade-in from black at the start of
 * the incoming clip (no overlap). p runs 0 -> 1 across the window.
 * Returns null outside any window.
 */
export function transitionProgress(
  clips: TimelineClip[],
  t: number,
  geom?: TimelineGeometry
): { incoming: number; p: number; type: TransitionType; durationSec: number } | null {
  if (clips.length < 2) return null;
  const g = geom ?? timelineGeometry(clips);
  const starts = g.starts;
  for (let j = 1; j < clips.length; j++) {
    const tr = clips[j].transitionIn;
    if (!tr) continue;
    const prevDur = g.durations[j - 1];
    const nextDur = g.durations[j];
    const lo = starts[j];
    let win: number;
    if (isXfadeTransition(tr.type)) {
      win = transitionOverlap(clips[j], prevDur, nextDur);
      if (win <= 0) continue;
    } else if (tr.type === "fade") {
      win = fadeInDuration(clips[j]);
    } else {
      continue;
    }
    const hi = lo + win;
    if (t >= lo && t <= hi && hi > lo) {
      return { incoming: j, p: (t - lo) / (hi - lo), type: tr.type, durationSec: win };
    }
  }
  return null;
}

/** Round 7: cached timeline geometry. clipDuration() integrates
 *  speed ramps, so recomputing starts/total/transition windows on
 *  every playback tick (clipAt + totalDuration + clipStarts +
 *  transitionProgress + signature each re-integrated every clip)
 *  was pure allocation/CPU churn. Compute once per project object
 *  and pass it to the hot-path helpers. */
export interface TimelineGeometry {
  starts: number[];
  durations: number[];
  total: number;
}
export function timelineGeometry(clips: TimelineClip[]): TimelineGeometry {
  const starts: number[] = [];
  const durations: number[] = [];
  let t = 0;
  for (let i = 0; i < clips.length; i++) {
    const d = clipDuration(clips[i]);
    durations.push(d);
    const ov = i > 0 ? transitionOverlap(clips[i], durations[i - 1], d) : 0;
    starts.push(t - ov);
    t += d - ov;
  }
  return { starts, durations, total: t };
}

/** Total timeline length, OVERLAP-AWARE: each xfade transition shortens
 *  the timeline by its overlap (the incoming clip starts that much
 *  earlier). Mirrors Rust run_export's starts/total computation. */
export function totalDuration(clips: TimelineClip[]): number {
  return timelineGeometry(clips).total;
}

/** Timeline position (seconds) where each clip starts, OVERLAP-AWARE:
 *  clip i starts overlap_i seconds before the running total. */
export function clipStarts(clips: TimelineClip[]): number[] {
  return timelineGeometry(clips).starts;
}

/** Which clip the playhead is in, and the offset inside it.
 *  During an xfade overlap window both neighbours contain t; the FIRST
 *  match wins, i.e. the OUTGOING clip — that is the clip the main
 *  <video> shows while the incoming clip sits frozen underneath. */
export function clipAt(
  clips: TimelineClip[],
  t: number,
  geom?: TimelineGeometry
): { index: number; start: number; offset: number } | null {
  const g = geom ?? timelineGeometry(clips);
  const starts = g.starts;
  for (let i = 0; i < clips.length; i++) {
    const d = g.durations[i];
    if (t < starts[i] + d || i === clips.length - 1) {
      return { index: i, start: starts[i], offset: Math.max(0, t - starts[i]) };
    }
  }
  return null;
}

/** Suffix for a clip that is one part of a split: consecutive clips with
 *  the same label + binId form a group, and each member reads " 1/2",
 *  " 2/2", … — so split halves stop colliding on the timeline
 *  ("Sunset tram" / "Sunset tram"). "" when the clip is not part of a
 *  same-label run. (Round 3 fix, frontend #4.) */
export function splitPartLabel(clips: TimelineClip[], i: number): string {
  const c = clips[i];
  if (!c) return "";
  let start = i;
  while (start > 0 && clips[start - 1].label === c.label && clips[start - 1].binId === c.binId) start--;
  let end = i;
  while (end + 1 < clips.length && clips[end + 1].label === c.label && clips[end + 1].binId === c.binId) end++;
  const n = end - start + 1;
  if (n < 2) return "";
  return ` ${i - start + 1}/${n}`;
}

/** For one audio clip: the other A1 clips it overlaps in time, in
 *  timeline order. Empty = no overlap. (Round 3 fix, frontend #16 —
 *  overlapping A1 clips get a ×N badge + staggered labels.) */
export function audioOverlaps(audioClips: AudioClip[], id: string): AudioClip[] {
  const a = audioClips.find((x) => x.id === id);
  if (!a) return [];
  return audioClips
    .filter((b) => a.start < b.start + b.duration && b.start < a.start + a.duration)
    .sort((x, y) => x.start - y.start || x.id.localeCompare(y.id));
}

export function timecode(t: number): string {
  const totalFrames = Math.floor(t * FPS + 1e-6);
  const ff = totalFrames % FPS;
  const s = Math.floor(totalFrames / FPS) % 60;
  const m = Math.floor(totalFrames / (FPS * 60));
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(m)}:${p(s)}:${p(ff)}`;
}

export function uid(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`;
}

// ---- Round 3: starter templates ----
// Each template builds a timeline from whatever bin clips exist (the 3
// bundled anime clips when run fresh). They showcase the round-3 features:
// transitions between clips, caption animations, extra filters, speed.

export interface TemplateDef {
  id: string;
  label: string;
  desc: string;
  build: (bin: BinClip[]) => TimelineClip[];
}

function tplClip(
  b: BinClip,
  patch: Partial<TimelineClip>,
  color: string
): TimelineClip {
  return {
    id: uid("c"),
    binId: b.id,
    src: b.path,
    label: b.label,
    preset: "SHONEN",
    trimIn: 0,
    trimOut: b.duration,
    overlay: "",
    captionText: "",
    captionStart: 0,
    captionEnd: 0,
    captionPosition: "bottom",
    sfx: "",
    color,
    ...patch,
  };
}

export const TEMPLATES: TemplateDef[] = [
  {
    id: "anime-beat-cut",
    label: "Anime beat-cut",
    desc: "3 clips, hard captions, fire + particles, fade to black between cuts.",
    build: (bin) => {
      const out: TimelineClip[] = [];
      const cols = ["#FF6B2C", "#38BDF8", "#F472B6"];
      bin.slice(0, 3).forEach((b, i) => {
        const base: Partial<TimelineClip> =
          i === 0
            ? {
                preset: "SHONEN",
                filter: "SHONEN",
                overlay: "fire",
                captionText: "NEON SAKURA",
                captionStart: 0,
                captionEnd: Math.min(2.5, b.duration),
                captionAnim: "pop",
              }
            : i === 1
              ? {
                  preset: "CYBER",
                  filter: "CYBER",
                  overlay: "particles",
                  captionText: "Sunset, wet streets, neon coming on.",
                  captionStart: 0,
                  captionEnd: Math.min(3, b.duration),
                  captionAnim: "slide",
                  transitionIn: { type: "fade", durationSec: 0.5 },
                }
              : {
                  preset: "SLICE OF LIFE",
                  filter: "VIVID",
                  overlay: "lightleak",
                  captionText: "Cherry blossoms, slow morning.",
                  captionStart: 0,
                  captionEnd: Math.min(3, b.duration),
                  captionAnim: "typewriter",
                  transitionIn: { type: "dissolve", durationSec: 0.6 },
                };
        out.push(tplClip(b, base, cols[i % cols.length]));
      });
      return out;
    },
  },
  {
    id: "talking-head",
    label: "Talking-head",
    desc: "One clip, big caption, gentle 1.25x speed, fade in from black.",
    build: (bin) => {
      if (bin.length === 0) return [];
      const b = bin[0];
      return [
        tplClip(
          b,
          {
            preset: "SLICE OF LIFE",
            filter: "WARM",
            captionText: "This is the point — listen close.",
            captionStart: 0.3,
            captionEnd: Math.min(4, b.duration),
            captionPosition: "bottom",
            captionAnim: "fade",
            speed: 1.25,
          },
          "#A3E635"
        ),
      ];
    },
  },
  {
    id: "travel",
    label: "Travel",
    desc: "3 clips, wipe cuts, warm + vivid grades, slow-mo middle clip.",
    build: (bin) => {
      const out: TimelineClip[] = [];
      const cols = ["#FFD23F", "#2DD4BF", "#5B8CFF"];
      const grades = ["WARM", "VIVID", "COOL"];
      bin.slice(0, 3).forEach((b, i) => {
        out.push(
          tplClip(
            b,
            {
              preset: "SHONEN",
              filter: grades[i % grades.length],
              captionText:
                i === 0
                  ? "Morning in the city"
                  : i === 1
                    ? "Golden hour"
                    : "Riding home",
              captionStart: 0.2,
              captionEnd: Math.min(2.5, b.duration),
              captionAnim: "slide",
              transitionIn:
                i > 0 ? { type: "wipe", durationSec: 0.5 } : undefined,
              speed: i === 1 ? 0.5 : 1,
            },
            cols[i % cols.length]
          )
        );
      });
      return out;
    },
  },
];

/** Build a full Project from a template id + the current bin. */
export function buildTemplateProject(
  templateId: string,
  bin: BinClip[],
  title: string
): Project | null {
  const tpl = TEMPLATES.find((t) => t.id === templateId);
  if (!tpl) return null;
  const clips = tpl.build(bin);
  if (clips.length === 0) return null;
  return {
    title,
    fps: FPS,
    width: 1280,
    height: 720,
    aspect: "16:9",
    bin,
    clips,
    audioClips: [],
  };
}

// ------------------------------------------------------------ Round 4 Part B — performance (VANTAGE phases 2-7)

export interface PerfSettings {
  cacheMaxMb: number;
  cacheMaxFrames: number;
  proxyQuality: "off" | "480p" | "720p";
  adaptiveEnabled: boolean;
  exportThreads: number;
  hwaccel: "auto" | "software" | "vaapi" | "nvenc";
  aiMaxConcurrent: number;
  aiMemoryBudgetMb: number;
}

export const DEFAULT_PERF_SETTINGS: PerfSettings = {
  cacheMaxMb: 64,
  cacheMaxFrames: 128,
  proxyQuality: "480p",
  adaptiveEnabled: true,
  exportThreads: 2,
  hwaccel: "auto",
  aiMaxConcurrent: 1,
  aiMemoryBudgetMb: 1536,
};

export interface HwAccelInfo {
  available: boolean;
  kind: string;
  encoders: string[];
  reason: string;
}

export interface FrameCacheStats {
  entries: number;
  bytes: number;
  maxBytes: number;
  maxFrames: number;
  hits: number;
  misses: number;
  evicted: number;
}

export interface PerfStats {
  appRssMb: number;
  sysTotalMb: number;
  sysAvailableMb: number;
  frameCache: FrameCacheStats;
  probeCacheEntries: number;
  probeHits: number;
  probeMisses: number;
  proxies: number;
  proxyMb: number;
  mediaConns: number;
  hwaccel: string;
}

export interface ProxyInfo {
  srcHash: string;
  quality: string;
  path: string;
  sizeMb: number;
}

export interface JobStatus {
  id: string;
  kind: string;
  label: string;
  status: string;
  progress: number;
  output?: string | null;
  error?: string | null;
}

export interface AiModelStatus {
  model: string;
  kind: string;
  loaded: boolean;
  refcount: number;
  estMb: number;
}

export interface AiStatus {
  models: AiModelStatus[];
  runningJobs: number;
  maxConcurrent: number;
  budgetMb: number;
  usedMb: number;
}

export type AdaptiveMode = "full" | "balanced" | "low";

/**
 * Phase 4 — RAF playhead throttle. The tick used to call setPlayhead
 * every video frame (~60fps), re-rendering the whole 3,135-line App
 * on every frame (audit bottleneck #3). The video itself is 30fps,
 * so emitting at most once per video frame (30Hz) loses nothing
 * visible — fades and the typewriter advance per video frame, not
 * per RAF — while cutting React re-renders ~in half. The per-frame
 * timecode + scrubber marker still update every frame via direct
 * DOM writes (syncClockDom). Always emits on a clip change, so a
 * cut never waits for the next 33ms bucket.
 */
export function shouldEmitPlayhead(
  prevEmitted: number,
  next: number,
  prevClipId: string,
  clipId: string
): boolean {
  if (clipId !== prevClipId) return true;
  return Math.floor(next * 30) !== Math.floor(prevEmitted * 30);
}

// ------------------------------------------------------------ Round 5

/** Current auto-caption timing version. Version 2 cues are timeline
 *  seconds (converted through the speed curve once, in
 *  mapCuesToClips). Anything older may be source seconds. */
export const AUTO_CAPTIONS_VERSION = 2;

/** Loading/normalizing rule for the cue-version contract: cues with
 *  version missing/<2 are marked stale (timing untouched — never
 *  silently retimed); current cues keep their stale flag as stored;
 *  a clip with no cues carries no version/stale state. */
export function normalizeAutoCaptionVersion(clip: TimelineClip): TimelineClip {
  const cues = clip.autoCaptions ?? [];
  if (cues.length === 0) {
    if (clip.autoCaptionsVersion === undefined && !clip.autoCaptionsStale) return clip;
    return { ...clip, autoCaptionsVersion: undefined, autoCaptionsStale: undefined };
  }
  const v = clip.autoCaptionsVersion;
  if (v === undefined || v < AUTO_CAPTIONS_VERSION) {
    return clip.autoCaptionsStale ? clip : { ...clip, autoCaptionsStale: true };
  }
  return clip;
}

/** ONE adaptive-state text, shared by the status bar, the status
 *  message and the Performance panel (including on pause, which
 *  resets to Full). Round 5: Low drops the preview GRADE only —
 *  pre-roll (the standby decoder) stays on at every level, because
 *  turning it off is what made cuts stall. */
export function adaptiveModeText(m: AdaptiveMode): string {
  return m === "full"
    ? "Full quality — playback is keeping up."
    : m === "balanced"
      ? "Balanced — preview grade off, playback was running slow."
      : "Low — preview grade off, pre-roll stays on, playback was running slow.";
}

/** Export presets (Rust contract: start_export accepts optional
 *  exportWidth/exportHeight/exportFps; cancel_export({jobId}) exists
 *  and progress status can be "cancelled"). The timeline is 720p, so
 *  1080p presets upscale — the UI labels them that way. */
export interface ExportPreset {
  id: string;
  label: string;
  width: number;
  height: number;
  fps: number;
}
export const EXPORT_PRESETS: ExportPreset[] = [
  { id: "720p30", label: "720p30", width: 1280, height: 720, fps: 30 },
  { id: "1080p30", label: "1080p30 (upscaled)", width: 1920, height: 1080, fps: 30 },
  { id: "1080p60", label: "1080p60 (upscaled)", width: 1920, height: 1080, fps: 60 },
  { id: "720p24", label: "720p24", width: 1280, height: 720, fps: 24 },
];

/** Identity of a decoder deck's loaded target. Ready state is only
 *  trusted when clip id, source path, RESOLVED preview URL (proxy or
 *  original — comparing a proxy URL against the original path was
 *  the round-4 active-source bug) and trim all match. */
export function deckReadyKey(clip: TimelineClip, resolvedSrc: string): string {
  return `${clip.id}|${clip.src}|${resolvedSrc}|${clip.trimIn}|${clip.trimOut}`;
}

/** True when `next` continues exactly where `prev` ends in the same
 *  source (a split point): one decoder can play straight through a
 *  hard cut / fade with no load or seek. */
export function isContiguousJoin(prev: TimelineClip, next: TimelineClip): boolean {
  return (
    prev.src === next.src &&
    prev.binId === next.binId &&
    Math.abs(prev.trimOut - next.trimIn) < 1e-6
  );
}

/** Round 6 deck-machine identity: a pending swap / xfade incoming
 *  deck is only trusted when deck index, clip id AND resolved key
 *  all still match. A bare clip id was not enough — a repurposed
 *  standby deck could be swapped in with the wrong picture. */
export interface DeckIdentity { deck: number; clipId: string; key: string }
export function deckIdentityMatches(
  identity: DeckIdentity | null | undefined,
  deck: number,
  clipId: string,
  key: string
): boolean {
  return !!identity && identity.deck === deck && identity.clipId === clipId && identity.key === key;
}
export function incomingDeckReady(args: {
  incoming: DeckIdentity | null;
  deck: number;
  clipId: string;
  key: string;
  ready: boolean;
  currentTime: number;
  wantTime: number;
}): boolean {
  return deckIdentityMatches(args.incoming, args.deck, args.clipId, args.key)
    && args.ready
    && Number.isFinite(args.currentTime)
    && Math.abs(args.currentTime - args.wantTime) <= 1 / 30;
}
export type IncomingDeckAction = "play" | "seek" | "load" | "wait";
/** What to do with the xfade incoming deck this tick. Ready and
 *  on-position: play. Ready but drifted >1 frame: one corrective
 *  seek (via loadDeck, once per identity — caller guards).
 *  Preparing/seeking: wait, do not re-call loadDeck every tick
 *  (the target moves with the playhead, so re-calling superseded
 *  the load forever). Anything else (wrong identity, not loaded):
 *  load. */
export function incomingDeckAction(args: {
  identityMatches: boolean;
  ready: boolean;
  loaded: boolean;
  preparing: boolean;
  seeking: boolean;
  currentTime: number;
  wantTime: number;
}): IncomingDeckAction {
  if (args.identityMatches && args.ready && args.loaded
    && Number.isFinite(args.currentTime)) {
    return Math.abs(args.currentTime - args.wantTime) <= 1 / 30 ? "play" : "seek";
  }
  if (args.identityMatches && (args.preparing || args.seeking)) return "wait";
  return "load";
}
export function pendingSwapIsCurrent(
  pending: (DeckIdentity & { token: number }) | null,
  token: number,
  clipId: string,
  key: string
): boolean {
  return !!pending && pending.token === token && pending.clipId === clipId && pending.key === key;
}
export function pendingSwapStaleForTarget(
  pending: DeckIdentity | null,
  targetClipId: string,
  targetKey: string
): boolean {
  return !!pending && (pending.clipId !== targetClipId || pending.key !== targetKey);
}

export type DeckAction = "continue" | "swap" | "fallback";
/** How to cross into the target clip: keep the active decoder
 *  (contiguous split, or it already holds the target), swap to the
 *  pre-rolled standby (ready for exactly this target), or fall back
 *  to a held-frame load/seek. Xfade joins never pass contiguous=true
 *  (both sides must play at once, so they need both decks). */
export function decideDeckAction(args: {
  targetKey: string;
  activeKey: string;
  standbyKey: string;
  standbyReady: boolean;
  contiguous: boolean;
}): DeckAction {
  if (args.contiguous) return "continue";
  if (args.activeKey === args.targetKey) return "continue";
  if (args.standbyReady && args.standbyKey === args.targetKey) return "swap";
  return "fallback";
}

/**
 * Everything about the playhead that React actually has to re-render
 * for: which clip is showing, which caption/cue (and how many
 * typewriter characters), and which transition window (identity
 * only). Round 7: keyframed position and transition PROGRESS are
 * deliberately NOT in the signature — the tick writes deck
 * transform/opacity/clip-path directly to the DOM every frame
 * (syncDeckDom in App.tsx), so including them forced a full App
 * render at ~60Hz during any keyframed pan or fade for values
 * React no longer needs to paint. Plain playback, keyframed
 * playback and fades all have a constant signature inside one
 * clip/window; React emits on signature change plus a coarse
 * heartbeat for clocks/inspector follow.
 */
export function playheadVisualSignature(clips: TimelineClip[], t: number, geom?: TimelineGeometry): string {
  if (clips.length === 0) return "empty";
  const g = geom ?? timelineGeometry(clips);
  const starts = g.starts;
  const at = clipAt(clips, t, g);
  if (!at) return "none";
  const clip = clips[at.index];
  const start = starts[at.index] ?? 0;
  let cap = "";
  if (
    clip.captionText.trim() !== "" &&
    t >= start + clip.captionStart &&
    t <= start + clip.captionEnd
  ) {
    let shown = clip.captionText.length;
    if (clip.captionAnim === "typewriter" && clip.captionText.length <= 80) {
      const span = Math.max(0.01, clip.captionEnd - clip.captionStart);
      shown = Math.min(
        clip.captionText.length,
        Math.floor((t - (start + clip.captionStart)) / (span / Math.max(1, clip.captionText.length))) + 1
      );
    }
    cap = `${clip.id}:${clip.captionStart}:${shown}`;
  }
  const cue = activeAutoCue(clips, t, g);
  const cueSig = cue ? `${cue.clip.id}:${cue.cue.start}:${cue.cue.text}` : "";
  const trans = transitionProgress(clips, t, g);
  const transSig = trans ? `${trans.incoming}:${trans.type}` : "";
  return [clip.id, cap, cueSig, transSig].join("|");
}

/** Offset of a deck's clip at timeline time t, clamped to the clip.
 *  For an xfade INCOMING clip this is t - starts[incoming], which
 *  runs 0 -> overlap across the window (the incoming clip starts
 *  at its trimIn when the window opens) — not t - boundary, which
 *  would park it at 0 for the whole fade. */
export function deckOffsetAt(clipStart: number, duration: number, t: number): number {
  return Math.max(0, Math.min(Math.max(0, duration), t - clipStart));
}

/** Opacity for one deck wrapper. Incoming xfade deck plays fully
 *  visible UNDER the outgoing deck; dissolve fades the outgoing
 *  deck out over it; fade-to-black fades the incoming (active)
 *  deck in. Standby (pre-rolled, not incoming) is invisible. */
export function deckOpacityFor(args: {
  hasClip: boolean;
  isActive: boolean;
  isIncoming: boolean;
  isTransIncoming: boolean;
  transType: TransitionType | null;
  transP: number;
}): number {
  if (!args.hasClip) return 0;
  if (args.isIncoming) return 1;
  if (!args.isActive) return 0;
  if (args.transType === "fade" && args.isTransIncoming) return Math.max(0, Math.min(1, args.transP));
  if (args.transType === "dissolve" && args.transType !== null) {
    // Outgoing deck during a dissolve (active, not the incoming clip).
    return args.isTransIncoming ? 1 : Math.max(0, Math.min(1, 1 - args.transP));
  }
  return 1;
}

/** How a deck swap covers the incoming deck's first frame:
 *  already-visible xfade incoming needs nothing; a captured hold
 *  frame covers the opacity commit; with no hold (capture
 *  rejected / no prior frame) the outgoing deck must stay visible
 *  until the incoming frame is presented — never reveal black. */
export function swapHoldDecision(args: { wasIncoming: boolean; hasHold: boolean }): "none" | "hold" | "keep-outgoing" {
  if (args.wasIncoming) return "none";
  return args.hasHold ? "hold" : "keep-outgoing";
}

/** A keep-outgoing cover: the outgoing deck stays visible over a
 *  swap until the incoming frame presents. It is bound to the
 *  exact deck + clip + resolved key it was created for, so
 *  repurposing that deck (standby pre-roll, fallback load, idle
 *  release) or swapping back onto it can never leave a stale
 *  cover forcing opacity/z-index over the monitor. */
export interface KeepOutgoingCover {
  deck: number;
  token: number;
  clipId: string;
  key: string;
}
/** The cover after a swap: every swap supersedes any previous
 *  cover — only a fresh keep-outgoing decision creates one. */
export function nextKeepOutgoingCover(
  decision: "none" | "hold" | "keep-outgoing",
  oldDeck: number,
  token: number,
  clipId: string,
  key: string
): KeepOutgoingCover | null {
  return decision === "keep-outgoing" ? { deck: oldDeck, token, clipId, key } : null;
}
/** Whether a cover still applies to a deck right now: same deck,
 *  not the active deck, and the deck still holds the exact clip
 *  and resolved key the cover was created for. */
export function keepOutgoingApplies(
  keep: KeepOutgoingCover | null,
  deckIdx: number,
  activeDeckIdx: number,
  clipId: string | null,
  key: string
): boolean {
  return !!keep
    && keep.deck === deckIdx
    && deckIdx !== activeDeckIdx
    && keep.clipId === clipId
    && keep.key === key;
}

/** Standby pre-roll window: prepare only inside 4s of the cut.
 *  Play-start far from a cut must not re-prepare a standby it just
 *  cancelled; the playback tick re-prepares inside the window. */
export function standbyWithinPrepareWindow(boundary: number, t: number): boolean {
  return boundary - t < 4;
}

/** Which deck the idle standby release may touch, or null to defer.
 *  The release must NEVER touch the active deck, a keep-outgoing
 *  cover deck (it is the picture on screen over a swap whose
 *  incoming frame has not proven itself), a pending fallback swap
 *  deck, or an xfade incoming deck. Any of those identities being
 *  live defers the release to a later idle tick instead of
 *  clearing the cover / repurposing the deck under the monitor. */
export function standbyReleaseTarget(args: {
  activeDeck: number;
  keepOutgoingDeck: number | null;
  pendingDeck: number | null;
  incomingDeck: number | null;
}): number | null {
  if (args.activeDeck !== 0 && args.activeDeck !== 1) return null;
  if (args.keepOutgoingDeck !== null) return null;
  if (args.pendingDeck !== null) return null;
  if (args.incomingDeck !== null) return null;
  return 1 - args.activeDeck;
}

/** Whether a hold frame / keep-outgoing cover may clear. It may
 *  clear only once the underlying deck has actually presented a
 *  frame AND that frame sampled non-black — or while playing,
 *  when frames are flowing and a black sample may be a legit
 *  fade. A paused deck that presented black (WebKitGTK can paint
 *  black for a paused reveal) or whose frame cannot be sampled
 *  keeps the hold up at the same position indefinitely; play or
 *  a seek supersedes it. A timeout alone never clears the hold. */
export function holdClearDecision(args: {
  presented: boolean;
  nonBlack: boolean | null;
  playing: boolean;
}): "clear" | "keep" {
  if (!args.presented) return "keep";
  if (args.playing) return "clear";
  return args.nonBlack === true ? "clear" : "keep";
}

/** Whether a late-arriving startup proxy map must NOT swap the
 *  paused startup deck to the proxy. The deck counts as showing
 *  the clip while it is ready, still preparing its first load, or
 *  has a loaded URL — requiring `ready` alone let a proxy map
 *  that landed during the first load force a fallback swap onto
 *  an unproven paused deck. Playing decks never swap here (the
 *  proxy applies at the next cut); an empty deck loads the proxy
 *  directly, so there is nothing to suppress. */
export function suppressProxySwapApplies(args: {
  suppressClipId: string | null;
  clipId: string;
  playing: boolean;
  ready: boolean;
  preparing: boolean;
  loadedUrl: string;
}): boolean {
  return args.suppressClipId === args.clipId
    && !args.playing
    && (args.ready || args.preparing || args.loadedUrl !== "");
}

/** Whether an async ruler hover fetch may show its popup: only
 *  for the latest hover intent and never while a ruler drag is
 *  in progress. Drag start/end and leaving the ruler bump the
 *  token, so a fetch that resolves after the gesture cannot
 *  resurrect a stuck popup over the timeline. */
export function hoverPreviewShouldShow(args: {
  token: number;
  currentToken: number;
  dragging: boolean;
}): boolean {
  return args.token === args.currentToken && !args.dragging;
}

/** Corrective-seek guard state after a transition identity ends
 *  (or its load fails / is superseded): the spent key clears so
 *  replaying the same transition may seek again. A different
 *  transition ending leaves the guard untouched. */
export function correctiveSeekKeyAfter(current: string, endedKey: string | null): string {
  return endedKey && current === endedKey ? "" : current;
}

/** Whether a proxy refresh captured earlier may still apply: the
 *  selected quality is unchanged and the current project still
 *  holds the same clips (id + source set — caption/trim edits
 *  keep identity, a replaced project does not). A null current
 *  clip list means startup, before the project is applied. */
export function proxyRefreshStillCurrent(
  captured: readonly { id: string; src: string }[],
  current: readonly { id: string; src: string }[] | null,
  capturedQuality: string,
  currentQuality: string
): boolean {
  if (capturedQuality !== currentQuality) return false;
  if (!current) return true;
  if (captured.length !== current.length) return false;
  const ids = new Set(current.map((c) => `${c.id}|${c.src}`));
  return captured.every((c) => ids.has(`${c.id}|${c.src}`));
}

/** Last path segment for status text (never show a full project
 *  path in the status bar). Handles / and \ separators. */
export function pathBasename(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const idx = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return idx >= 0 ? trimmed.slice(idx + 1) : trimmed;
}

/** Frontend preview_frame cache key: RESOLVED path (proxy or
 *  original — hover and seek must warm the same entry), frame-
 *  quantized time (1/30s, matching the timeline frame rate) and
 *  width. Quantizing means a hover at 1.001s and a seek to 1.000s
 *  share one extract instead of decoding twice. */
export function previewFrameKey(resolvedPath: string, t: number, width: number): string {
  return `${resolvedPath}|${Math.round(t * 30) / 30}|${width}`;
}
export function previewFrameTime(t: number): number {
  return Math.round(Math.max(0, t) * 30) / 30;
}

/** Emit to React when the visual signature changes, or on a coarse
 *  heartbeat (default 250ms = 4Hz) so clocks/inspector follow stay
 *  alive during plain playback. Round 7 raised this from 100ms:
 * the exact timecode/marker/scrubber and deck transform/opacity
 * are direct-DOM, captions/transitions/clip changes are
 * signature-driven, so the heartbeat only refreshes coarse React
 * mirrors (inspector clock, selection follow). Zero lost visual
 * steps: anything that would look different changes the
 * signature first. */
export function shouldEmitPlayheadVisual(
  prevSig: string,
  nextSig: string,
  lastEmitMs: number,
  nowMs: number,
  coarseMs = 250
): boolean {
  if (nextSig !== prevSig) return true;
  return nowMs - lastEmitMs >= coarseMs;
}

/** Ruler x -> timeline seconds. The ruler element itself starts
 *  after the 110px track head (margin-left in CSS), so its rect is
 *  already head-aligned with the lanes and the playhead marker
 *  (left: calc(110px + (100% - 110px) * frac)) — fraction of the
 *  ruler's own width is the whole mapping, clamped to the band. */
export function rulerTimeAt(clientX: number, rectLeft: number, rectWidth: number, total: number): number {
  if (rectWidth <= 0 || total <= 0) return 0;
  const frac = Math.max(0, Math.min(1, (clientX - rectLeft) / rectWidth));
  return frac * total;
}

/** Trim handles only arm after an intentional drag (>5px), so an
 *  ordinary click on a clip edge can never mutate the trim. */
export function trimDragArmed(dxPx: number): boolean {
  return Math.abs(dxPx) > 5;
}

/** Fraction of mask samples above the luminance threshold — the
 *  estimated subject coverage of a rembg mask frame. */
export function maskCoverageFromLuminance(values: ArrayLike<number>, threshold = 128): number {
  if (values.length === 0) return 0;
  let on = 0;
  for (let i = 0; i < values.length; i++) if (values[i] > threshold) on++;
  return on / values.length;
}

/** Prominent warning for a mask that is almost certainly wrong:
 *  near-empty (subject vanished) or near-full (nothing removed). */
/** Caution band: subject kept but suspiciously little of it
 *  (1%..10%) — likely partly missing. Null outside the band
 *  (near-empty/near-full are maskCoverageWarning's job). */
export function maskCoverageCaution(coverage: number): string | null {
  if (coverage >= 0.01 && coverage < 0.1) {
    return `Only about ${Math.round(coverage * 100)}% kept — check the subject isn't partly missing; re-run or turn off if it looks wrong`;
  }
  return null;
}
export function maskCoverageWarning(coverage: number): string | null {
  if (coverage < 0.01)
    return "Warning: this mask is near-empty (under 1% subject) — the subject may vanish in export. Re-run background removal or turn it off.";
  if (coverage > 0.99)
    return "Warning: this mask covers over 99% of the frame — almost nothing was removed. Re-run background removal or turn it off.";
  return null;
}

/**
 * Draft-text buffer for caption inputs: keystrokes update only the
 * local draft; the project commit is debounced (~200ms after the
 * last keystroke) and flushed explicitly on blur/Enter/unmount.
 * This is the exact logic the caption inputs run, factored pure so
 * rapid typing can be simulated in tests with a fake scheduler:
 * no commit fires mid-burst, no character is dropped, and a flush
 * always commits the full final text exactly once.
 */
export interface DraftBuffer {
  value(): string;
  set(v: string): void;
  flush(): void;
  dispose(): void;
  reset(v: string): void;
  dirty(): boolean;
}
export function createDraftBuffer(
  initial: string,
  onCommit: (v: string) => void,
  delayMs = 200,
  timers: {
    setTimeout: (fn: () => void, ms: number) => unknown;
    clearTimeout: (h: unknown) => void;
  } = {
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  },
  opts?: {
    /** Guard checked in the ONE commit path (debounce timer,
     *  blur/Enter flush and unmount dispose all share it).
     *  Round 7 caption-draft bypass fix: previously only the
     *  explicit blur-flush checked for an external-change
     *  conflict, so the 200ms debounce committed straight over
     *  an external edit that landed mid-typing. */
    shouldCommit?: () => boolean;
    /** Called when the guard blocks a flush: the draft has been
     *  dropped; resync the visible text from the external value. */
    onBlocked?: () => void;
  }
): DraftBuffer {
  let current = initial;
  let committed = initial;
  let timer: unknown = null;
  const clear = () => {
    if (timer !== null) {
      timers.clearTimeout(timer);
      timer = null;
    }
  };
  const flush = () => {
    clear();
    if (current === committed) return;
    if (opts?.shouldCommit && !opts.shouldCommit()) {
      current = committed;
      opts.onBlocked?.();
      return;
    }
    committed = current;
    onCommit(current);
  };
  return {
    value: () => current,
    dirty: () => current !== committed,
    set(v: string) {
      current = v;
      clear();
      timer = timers.setTimeout(flush, delayMs);
    },
    flush,
    dispose: flush,
    reset(v: string) {
      clear();
      current = v;
      committed = v;
    },
  };
}

export type SplitResult =
  | {
      ok: true;
      clips: TimelineClip[];
      a: TimelineClip;
      b: TimelineClip;
      actualOffset: number;
      requestedOffset: number;
      nudged: boolean;
      totalBefore: number;
      totalAfter: number;
    }
  | { ok: false; reason: string };

/**
 * Split clips[index] at `requestedOffset` output seconds into it,
 * preserving total timeline duration. The cut is clamped far enough
 * inside the clip that both neighbours' xfade overlaps survive
 * unchanged: an overlap ov needs the half next to it to be at least
 * ov/0.9 long (transitionOverlap clamps to 90% of each neighbour),
 * so the legal window is
 *   [max(2 frames, ovIn/0.9), dur - max(2 frames, ovNext/0.9)].
 * Outside that window the cut nudges to the nearest legal point
 * (reported via nudged/actualOffset); if the window is empty the
 * split refuses instead of growing the timeline.
 *
 * Partitioning: motion keyframes (output time) get a boundary
 * keyframe at the cut carrying the interpolated value/easing.
 * Speed keyframes (source time) get a boundary keyframe plus, when
 * the cut lands inside a ramp segment, easing-phase slices on both
 * halves (see SPEED CONTRACT) so neither half restarts the easing
 * and the halves keep the original speed curve — total duration
 * and source-time mapping are preserved to well under 1ms. The
 * single caption and auto cues are clipped/shifted
 * across the cut (a spanning caption/cue appears in both halves);
 * transitionIn stays on the first half only; SFX and audio fades
 * stay with the half they belong to.
 */
export function splitClipAt(
  clips: TimelineClip[],
  index: number,
  requestedOffset: number,
  idA: string,
  idB: string
): SplitResult {
  const clip = clips[index];
  if (!clip) return { ok: false, reason: "Split: no clip at the playhead" };
  if (!Number.isFinite(requestedOffset)) return { ok: false, reason: "Split: invalid playhead position" };
  const dur = clipDuration(clip);
  if (dur < 4 / FPS) {
    return { ok: false, reason: "Split: this clip is too short to split (under 4 frames)" };
  }
  const prev = clips[index - 1];
  const next = clips[index + 1];
  const ovIn = prev ? transitionOverlap(clip, clipDuration(prev), dur) : 0;
  const ovNext = next ? transitionOverlap(next, dur, clipDuration(next)) : 0;
  const minHalf = 2 / FPS;
  const lower = Math.max(minHalf, ovIn > 0 ? ovIn / 0.9 : 0);
  const upper = dur - Math.max(minHalf, ovNext > 0 ? ovNext / 0.9 : 0);
  if (lower > upper + 1e-9) {
    return {
      ok: false,
      reason:
        "Split blocked: the transitions on both sides of this clip need more room than the clip has — splitting anywhere would shrink an overlap and grow the timeline. Shorten a transition or lengthen the clip first.",
    };
  }
  const actualOffset = Math.max(lower, Math.min(upper, requestedOffset));
  const nudged = Math.abs(actualOffset - requestedOffset) > 1e-9;
  const srcOff = sourceTimeForOutput(clip, actualOffset);
  const eps = 1e-9;

  // Motion keyframes (output time), with a boundary keyframe.
  // Round 7: when the cut lands inside a motion segment, both
  // halves carry easing-phase slices of that segment (like the
  // round-6 speed fix) instead of restarting the easing at phase
  // 0 — restarting made the second half re-accelerate from the
  // cut, so the joined halves no longer matched the original
  // pan. Repeated splits compose inside whatever slice the
  // crossing segment already plays.
  const kfs = [...(clip.keyframes ?? [])].sort((x, y) => x.t - y.t);
  let aKfs: Keyframe[] | undefined;
  let bKfs: Keyframe[] | undefined;
  if (kfs.length > 0) {
    const pos = animatedPos(clip, actualOffset);
    const exact = kfs.find((k) => Math.abs(k.t - actualOffset) <= eps);
    const crossing = [...kfs].reverse().find((k) => k.t < actualOffset - eps);
    const nextKf = kfs.find((k) => k.t > actualOffset + eps);
    if (exact) {
      // Cut on a keyframe: no phase needed. The first half's
      // terminal copy drops the phase (it described the segment
      // into the second half); the second half keeps it verbatim.
      aKfs = [
        ...kfs.filter((k) => k.t < actualOffset - eps),
        { ...exact, easingPhaseStart: undefined, easingPhaseEnd: undefined },
      ];
      bKfs = [
        { ...exact, t: 0 },
        ...kfs.filter((k) => k.t > actualOffset + eps).map((k) => ({ ...k, t: k.t - actualOffset })),
      ];
    } else if (crossing && nextKf) {
      const phase = motionEasingPhase(crossing);
      const u = (actualOffset - crossing.t) / (nextKf.t - crossing.t);
      const phaseAtCut = phase.start + (phase.end - phase.start) * u;
      // A linear slice renormalises to linear, and a segment whose
      // endpoints coincide does not move — neither needs phase.
      const needsPhase =
        crossing.easing !== "linear" &&
        (crossing.x !== nextKf.x || crossing.y !== nextKf.y);
      const aStart: Keyframe = {
        ...crossing,
        easingPhaseStart: needsPhase ? phase.start : undefined,
        easingPhaseEnd: needsPhase ? phaseAtCut : undefined,
      };
      aKfs = [
        ...kfs.filter((k) => k.t < crossing.t - eps),
        aStart,
        { t: actualOffset, x: pos.x, y: pos.y, easing: crossing.easing, cx: crossing.cx, cy: crossing.cy },
      ];
      bKfs = [
        {
          t: 0,
          x: pos.x,
          y: pos.y,
          easing: crossing.easing,
          cx: crossing.cx,
          cy: crossing.cy,
          easingPhaseStart: needsPhase ? phaseAtCut : undefined,
          easingPhaseEnd: needsPhase ? phase.end : undefined,
        },
        ...kfs.filter((k) => k.t > actualOffset + eps).map((k) => ({ ...k, t: k.t - actualOffset })),
      ];
    } else {
      // Cut before the first / after the last keyframe: position
      // is held constant there, so both halves are already exact.
      const boundary: Keyframe = {
        t: actualOffset,
        x: pos.x,
        y: pos.y,
        easing: crossing?.easing ?? "smooth",
        cx: crossing?.cx,
        cy: crossing?.cy,
      };
      aKfs = [...kfs.filter((k) => k.t < actualOffset - eps), boundary];
      bKfs = [
        { ...boundary, t: 0 },
        ...kfs.filter((k) => k.t > actualOffset + eps).map((k) => ({ ...k, t: k.t - actualOffset })),
      ];
    }
  }

  // Speed keyframes (source time), with a boundary keyframe. Round 6:
  // when the cut lands inside a ramp segment, both halves carry
  // easing-phase slices of that segment (SPEED CONTRACT) instead of
  // restarting the easing at phase 0 — restarting is what grew the
  // round-5 judge's 0.25x->4x smooth split by +0.45s. Repeated splits
  // compose: the phase at the cut is interpolated inside whatever
  // slice the crossing segment already plays.
  const skfs = normalizedSpeedKeyframes(clip);
  let aSkfs: SpeedKeyframe[] | undefined;
  let bSkfs: SpeedKeyframe[] | undefined;
  if (skfs.length === 0 && (clip.speedKeyframes?.length ?? 0) > 0) {
    // Every stored keyframe was invalid (non-finite) and already
    // ignored by speedAt; do not carry the dead list into the halves.
    aSkfs = [];
    bSkfs = [];
  }
  if (skfs.length > 0) {
    const exact = skfs.find((k) => Math.abs(k.t - srcOff) <= eps);
    const before = skfs.filter((k) => k.t < srcOff - eps);
    const after = skfs
      .filter((k) => k.t > srcOff + eps)
      .map((k) => ({ ...k, t: k.t - srcOff }));
    const crossing = before[before.length - 1];
    const nextKf = skfs.find((k) => k.t > srcOff + eps);
    const boundarySpeed = speedAt(clip, srcOff);
    if (exact) {
      // Cut on a keyframe: no phase needed. The first half's terminal
      // copy drops the phase (it described the segment into the
      // second half); the second half keeps it verbatim.
      aSkfs = [
        ...before,
        { ...exact, t: srcOff, easingPhaseStart: undefined, easingPhaseEnd: undefined },
      ];
      bSkfs = [{ ...exact, t: 0 }, ...after];
    } else if (crossing && nextKf) {
      const phase = speedEasingPhase(crossing);
      const u = (srcOff - crossing.t) / (nextKf.t - crossing.t);
      const phaseAtCut = phase.start + (phase.end - phase.start) * u;
      // Linear slices renormalise to linear and equal endpoint speeds
      // are constant, so those segments need no phase fields.
      const needsPhase =
        crossing.easing !== "linear" &&
        clampSpeedValue(crossing.speed) !== clampSpeedValue(nextKf.speed);
      const aStart: SpeedKeyframe = {
        ...crossing,
        easingPhaseStart: needsPhase ? phase.start : undefined,
        easingPhaseEnd: needsPhase ? phaseAtCut : undefined,
      };
      aSkfs = [
        ...before.slice(0, -1),
        aStart,
        { t: srcOff, speed: boundarySpeed, easing: crossing.easing },
      ];
      bSkfs = [
        {
          t: 0,
          speed: boundarySpeed,
          easing: crossing.easing,
          easingPhaseStart: needsPhase ? phaseAtCut : undefined,
          easingPhaseEnd: needsPhase ? phase.end : undefined,
        },
        ...after,
      ];
    } else {
      // Cut in a constant region (before the first keyframe, after
      // the last, or a single keyframe): the boundary speed equals
      // the held speed, so both halves are already exact.
      const boundary: SpeedKeyframe = {
        t: srcOff,
        speed: boundarySpeed,
        easing: crossing?.easing ?? "smooth",
      };
      aSkfs = [...before, boundary];
      bSkfs = [{ ...boundary, t: 0 }, ...after];
    }
  }

  // Single caption: clip it to each half; a caption that starts
  // after the cut moves wholly to the second half (shifted).
  const capStart = clip.captionStart;
  const capEnd = clip.captionEnd;
  const hasCap = clip.captionText.trim() !== "" && capEnd > capStart;
  const aCap =
    hasCap && capStart < actualOffset
      ? { captionText: clip.captionText, captionStart: capStart, captionEnd: Math.min(capEnd, actualOffset) }
      : { captionText: "", captionStart: 0, captionEnd: 0 };
  const bCap =
    hasCap && capEnd > actualOffset
      ? {
          captionText: clip.captionText,
          captionStart: Math.max(0, capStart - actualOffset),
          captionEnd: capEnd - actualOffset,
        }
      : { captionText: "", captionStart: 0, captionEnd: 0 };

  // Auto cues: clipped to the first half, shifted in the second; a
  // spanning cue appears in both, clipped at the cut.
  const cues = clip.autoCaptions ?? [];
  const aCues: CaptionCue[] = [];
  const bCues: CaptionCue[] = [];
  for (const cue of cues) {
    if (cue.start < actualOffset && cue.end > cue.start) {
      const end = Math.min(cue.end, actualOffset);
      if (end > cue.start) aCues.push({ start: cue.start, end, text: cue.text });
    }
    if (cue.end > actualOffset) {
      const start = Math.max(0, cue.start - actualOffset);
      const end = cue.end - actualOffset;
      if (end > start) bCues.push({ start, end, text: cue.text });
    }
  }
  const cueMeta = (list: CaptionCue[]) =>
    list.length > 0
      ? { autoCaptions: list, autoCaptionsVersion: clip.autoCaptionsVersion, autoCaptionsStale: clip.autoCaptionsStale }
      : { autoCaptions: list, autoCaptionsVersion: undefined, autoCaptionsStale: undefined };

  const a: TimelineClip = {
    ...clip,
    id: idA,
    trimOut: clip.trimIn + srcOff,
    keyframes: aKfs ?? clip.keyframes,
    speedKeyframes: aSkfs ?? clip.speedKeyframes,
    ...aCap,
    ...cueMeta(aCues),
    audioFadeOutSec: 0,
  };
  const b: TimelineClip = {
    ...clip,
    id: idB,
    trimIn: clip.trimIn + srcOff,
    transitionIn: undefined,
    keyframes: bKfs ?? clip.keyframes,
    speedKeyframes: bSkfs ?? clip.speedKeyframes,
    ...bCap,
    // A caption already on screen at the cut must not replay its
    // entrance animation in the second half.
    captionAnim: hasCap && capStart < actualOffset && capEnd > actualOffset ? "none" : clip.captionAnim,
    ...cueMeta(bCues),
    // The rembg mask/cutout videos start at the original trim-in;
    // half B must not silently replay them from frame 0. Clear
    // them so the user re-runs removal for the second half.
    bgRemoval: clip.bgRemoval ? { ...clip.bgRemoval, maskPath: undefined, cutoutPath: undefined } : clip.bgRemoval,
    sfx: "",
    audioFadeInSec: 0,
  };
  const out = [...clips.slice(0, index), a, b, ...clips.slice(index + 1)];
  return {
    ok: true,
    clips: out,
    a,
    b,
    actualOffset,
    requestedOffset,
    nudged,
    totalBefore: totalDuration(clips),
    totalAfter: totalDuration(out),
  };
}
