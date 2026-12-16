# KIRU Round 3 — CapCut level

Adnan's direction (2026-11-28): make KIRU CapCut-level for starters, with the
features Alight Motion is missing, then go After Effects level later.
**No video generation in this round** — he says our generated videos suck
because we have no video vision model (we can see images, not videos), so the
editor is the product. Name stays KIRU for now; he will think of a new name
himself (Capcat was his idea but feels like a CapCut ripoff).

## What was built (CapCut-level starter set)

Research: `RESEARCH3.md` — CapCut's core set + Alight Motion gaps, sourced.
Top 8 must-build, in priority order: transitions, animated/karaoke captions,
speed control + curves, effects/filters library, colour correction, chroma key,
audio fades/volume keyframes, canvas/aspect + 9:16 export.

Built into `kiru-app/` (Tauri 2.12 Rust + React-TS/Vite, FFmpeg 8.1.2):

- **Transitions** — fade (renamed "Fade to black"), dissolve, wipe, zoom,
  blur between clips; duration 0.2–1.5s; timeline TR lane with chips;
  preview renders the blend live; export via xfade. Fixed in fix rounds:
  fps=30 after every concat (xfade timebase blocker), split no longer
  inherits `transitionIn`, split inside a transition overlap is refused
  with a clear message.
- **Animated text** — caption animations Pop / Slide / Typewriter / Fade,
  animated live in preview and burned into export (drawtext). Typewriter
  ghosting fixed (per-step half-open windows).
- **Effects/filters** — 12 filters (4 anime presets + Vivid, Mono, Warm,
  Cool, Vintage, Noir, Neon, Pastel) with real-frame swatches; preview CSS
  filter + export eq/hue/colorbalance. Filters REPLACE the preset, not stack.
- **Speed** — per-clip speed 0.25–4x + speed-ramp keyframes reusing the
  easing graph; timeline durations reflect speed; export via setpts.
  Semantics (single source of truth, `types.ts`): keyframe times are SOURCE
  seconds; the first keyframe's speed holds before it.
- **Colour correction** — Inspector Color sliders (Exposure, Contrast,
  Saturation, Temperature, Tint) wired to preview + export.
- **Masking + chroma key** — rectangular/circle mask (x/y/w/h, feather in
  pixels) + chroma key (colour, similarity, blend); export via geq/matte
  + chromakey. Preview shows the mask region; chroma has no preview effect
  (CSS cannot colour-key — stated in the UI).
- **Audio** — conditional A1 track (appears only when audio is added);
  per-clip volume + fade in/out (incl. A1 fades UI); SFX on clips now mixed
  into export (was not in v1); standalone audio clips mixed with AAC.
- **Templates** — 3 starter templates (Anime beat-cut, Talking-head,
  Travel), two-click confirm to load.
- **Canvas** — 16:9 / 9:16 switcher in the top bar. 9:16 is PREVIEW ONLY
  (tall monitor + blurred fill, captions wrap at word boundaries); export
  is still 1280×720 and the UI says so in three places.
- **Keyframe motion** (round 2, kept) — Position keyframes + easing graph
  with draggable dot; preview + export motion. Position parity DECIDED:
  export flipped to match preview (old exports with non-zero position now
  mirror relative to before — correctly).

## QA rule — image review before delivery

Every screenshot shown to Adnan was READ by the agent that took it first
(layout, text, colours, preview picture actually painting, no black
preview, no clipped labels). This round added a second layer: three judges
who each read screenshots and code themselves.

## Judge scores (out of 100, bar >90 each)

| Judge | Round 1 | After fix 1 | After fix 2 (final judged) |
|---|---|---|---|
| Design | 68 | 69 | 77 |
| Code Reviewer | 61 | 88 | 83 |
| Real-User Tester | 73 | 72 | 88 |

**Verdict: NO judge reached 90.** See `JUDGES3.md` for every round, fail,
and fix. A third micro-fix round (after the final judged round) targeted
the exact blockers the judges named — the one-line `bundled_media_dir`
fix, playhead monotonic guard, immediate pause freeze, no-black-on-seek,
word-boundary 9:16 captions, negative-number inputs, A1 select, Delete
fitting — but those fixes were **not re-scored by the three judges**,
so 90 is unproven, not claimed.

## Test / export results

- `npx tsc --noEmit` clean, `npm run build` passes, `node
  scripts/math-tests.mjs` 40/40, `cargo test` 41/41.
- V1 re-export: 1280×720 30fps, **409 frames / 13.633s** (unchanged
  across all rounds); from `/tmp` and from `kiru-app/` byte-identical
  after the media-dir fix (13,043,176 bytes).
- Judge project export: 510 frames / 17.000s, H.264 + AAC, typewriter
  clean, no ghosting, transitions render.
- Export speed: ~0.28–0.54× real-time on the judge project (host-load
  dependent); per-frame geq replaced by a once-rendered matte (4× faster
  on one measurement); no further cheap win without a quality/size trade.
- Playback: in-clip ~1×; ~1–2s stall at the first cut remains in the
  worst cases; transient black flicker at cuts under Xvfb (starved
  software decoder on 1.5 shared CPUs).

## What is NOT built yet (After Effects level)

Auto captions (needs whisper.cpp STT), motion tracking, AI background
removal, vector shapes/grouping, true Bezier keyframe handles, auto
reframe, cloud sync/template marketplace, 9:16 export, overlays in the
preview monitor, rotation/scale keyframes, real-time 4K on integrated
graphics, CapCut-quality optical-flow slow-mo, AI video generation
(Adnan's own call — not wanted).

## Honest limits

- Preview/export still disagree on extreme Position (export clamps the
  window inside the source; preview can slide the picture out) and on
  caption_end > effective duration (pacing only); rotation is
  preview-only; mask feather is export-only (preview shows a hard edge).
- Preview shows no overlays; video clips' own audio stream is dropped
  (only standalone audio + SFX are mixed); SFX on clips are capped at
  the clip's effective duration.
- Export is slow (~0.3–0.5× real-time on heavy projects); playback
  under Xvfb stalls at cuts; mouse clicks were never tested on a real
  display — check on Adnan's Dell.
- AppImage from the 10:27 rebuild is suspect ("Text file busy" during
  bundling) — binary, deb and rpm are fine.
- Host swaps wipe WebKitGTK/GStreamer dev libs and `scrot` — see
  README for the azure-only apt restore route; `.so` symlinks may need
  recreating.
- Overlays were corrupted once by a parallel agent (fire/particles/
  lightleak overwritten with a clip re-encode); restored from
  `remotion-demo/public/overlays/` and verified by md5. Bundles built
  before the restore contain the corrupted overlays — do not ship them.

## Files

- App: `~/workspace/kiru/kiru-app/` — release binary
  `src-tauri/target/release/kiru-app` (69 MB, built 2026-11-29 11:54)
- Research: `~/workspace/kiru/RESEARCH3.md`
- Judges: `~/workspace/kiru/JUDGES3.md`
- Test renders: `~/workspace/kiru/kiru-r3-v1-test.mp4`,
  `kiru-r3-feature-export.mp4`, `kiru-r3-judge-export.mp4`
- Screenshots: `~/workspace/your_files/kiru-r3-*.png`
