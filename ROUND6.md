# KIRU Round 6

Date: 2026-12-02/03. Coordinator round after Adnan said "keep
improving it ok idk how i cant think i am sick" and named Dinoctor
(https://dinoctor.com/?from=youtube) as the competitor. No
decisions were asked of him. Black theme, plain UI, no emojis in
UI, no video generation, no rename, no Dinoctor clone. CorridorKey
remains external-only, credited, not bundled, not tested here
(no suitable GPU).

## Verdict first

**The above-90 bar was NOT reached.** Fresh judges: Design **88**
FAIL, Code Reviewer **91** PASS, Real-User Tester **90** FAIL
(pass is above 90), Performance **73** FAIL. Round 5 was
83 / 87 / 89 / 74, so Design, Code and Real-User improved and
Performance was flat. Only Code passed. Scores were not inflated.
Details in `JUDGES6.md`.

## What changed

- **Split speed-ramp fidelity (round 5 Code major, +0.45s error)**:
  `SpeedKeyframe.easingPhaseStart/End` in TS and Rust; splitting
  inside a ramp writes complementary phase slices so neither half
  restarts easing; repeated splits compose; exact integration
  (analytic log integral, adaptive Simpson for smoothstep,
  safeguarded-Newton inverse). Judge case 8s, 0.25→4 smooth:
  halves/speed curve/source mapping all <1ms in tests; sweep
  6 easings × 4 ranges × 2/8/60s × 3 cuts all <1ms. Old JSON
  without phase fields unchanged.
- **Deck hygiene**: incoming xfade and pending swap carry full
  identity (deck + clip + resolved key); cancelled on
  seek/project/standby change; `loadDeck` settles exactly once
  with onReady only after an error-free presented frame, onFail
  for load/seek errors, same-target callback queueing, superseded
  callbacks silent; failed keys remembered briefly; requested
  `srcUrl` separated from actual `loadedUrl`; mid-play proxy
  arrival no longer rewrites active key; play never resumes
  outgoing deck during pending fallback; xfade audio fade exact.
  Pure deck-machine helpers in `types.ts` with math tests.
- **Project/history/trim/caption**: `applyProject` syncs refs,
  cancels pending/incoming, clamps playhead, validates selection;
  undo/redo sync refs and reselect clip under playhead; audio
  edits undoable; trim drag single-gesture history, pointercancel,
  rAF coalescing; caption draft conflict handling.
- **Export**: Rust `cancelling` status until child dead + partial
  removed; cancel after successful exit keeps output as `done`;
  pre-spawn cancel deletes nothing; progress total = effective
  durations − xfade overlaps; in-app export dialog fits 1280×720
  (preset, editable path, Choose file, Cancel, Start export,
  9:16 and upscale warnings); default path from Rust
  `default_export_path`; second export blocked while
  running/cancelling.
- **Prune/path safety**: canonical non-symlink direct-child checks
  for proxy/rembg/AI-temp deletion, exact-path protection, no
  basename matching, symlink tests.
- **Design**: base type 13px, labels 12–12.5px; left panel
  284px, inspector 268px, preview picture ~649×365px; mask
  thumbnail 96×80 checkerboard; timeline label chips; orange
  focus outlines; boot shell "KIRU / Loading editor…" (no black
  void); monitor poster while first frame loads; plain-word pass
  ("Remove background", "Green-screen key (external)",
  "Fast / Better accuracy", "local AI helper", "person finder",
  "Low-res preview"); duplicated status reduced.
- **Mask in monitor**: paused/seek-settled composite of source +
  mask over checkerboard in Program monitor, coverage label with
  <1% / >99% warnings, show/hide toggle. Honestly exposes poor
  masks (test clip ~6% coverage, face + phone only).
- **Quick Start**: "1 Add clips → 2 Pick a starter edit →
  3 Export" in Media column, dismissible, reopen from Help.
- **Shot Looks**: director-style presets over existing footage —
  Pan reveal, Push-in feel, Beat cut, Moody light, Golden light,
  Caption pop — pure patches in `types.ts`, motion overwrite needs
  second click, undo restores. No generation.
- **Performance code**: shared thumbnail cache, parallel startup
  reads, deferred FFmpeg/GPU/sidecar checks, proxy generation
  skips existing, seek/hover frames via proxy at width 320,
  smaller hold-frame capture, standby pre-roll skipped when
  boundary ≥4s away, scrub click seeks immediately, 60s idle
  cache/standby release, `preview_frame` async via spawn_blocking.
  Export graph/threads/seek unchanged (risky without benchmark).
- **True 9:16 export: not implemented.** Canvas is hardcoded
  1280×720 through the Rust graph (black source, clip scale/crop,
  overlay, mask, pad, caption layout). A final crop would cut
  captions/sides and misrepresent preview. 9:16 stays preview-only
  and labelled. Needs canvas parameterisation + caption layout +
  cover/contain decision + tests.
- **Post-judge fixes (not re-scored)**: mask frame time
  `srcT - trimIn`; `loadDeck` 8s hang timeout; shot-preset arm
  bound to clip; hover preview moved off transport; monitor head
  de-duplicated.

## Dinoctor comparison update

Dinoctor (supplied facts): free animated-video maker, Mac/Windows
v0.4.1, local-first, 1080p/2K/4K at 24/30/60fps, directing flow
(style/place, characters, camera, light), optional AI via user's
own Claude Code/ElevenLabs/Higgsfield, 8GB+ RAM, benefits from
GPU, no Intel Macs, no Linux mentioned.

- KIRU still loses: beginner simplicity/directing flow, export
  resolution/fps choice and true vertical export, Mac/Windows
  availability, onboarding polish. Quick Start + Shot Looks borrow
  the plain language without generation, but first screen is still
  dense (Design 88, Real-User 90).
- KIRU still wins: editing real footage/timeline depth,
  no-account local core, local captions/background removal, Linux
  presence.
- Modest-hardware claim still not marketable: idle PSS
  558–631MB, startup picture ~5–7s, seek/play-start lag.
- Do not claim native 2K/4K, hide upscaling, or promise
  Mac/Windows until builds exist and are tested there.

## Benchmarks (before/after, host noted)

Host: 4 CPUs, ~7.9GB RAM, swap 336–404MB used, load 0.47 clean
to 3.6 contended. Xvfb 1280×720, single KIRU instance, standard
project 4 clips / 13.63s. Screenshot harness times include Xvfb +
scrot (~0.18s) overhead; judge ranges bracketed, not exact.

| Metric | Target | Round 5 | Round 6 | Verdict |
|---|---|---|---|---|
| Startup picture | <2s | 4.2–6.4s | 4.6–5.2s app-only clean; 7.15s coordinator incl. Xvfb | Miss |
| Boot screen | no black void | black | "KIRU / Loading editor…" by ~2.5–3.85s; ~2s black first (real-user) | Partial |
| Idle PSS | <400MB | 558MB | 558–631MB (WebKitWeb 438–480MB) | Miss |
| Playback across cuts | ~0.97–1.0× | 0.97–1.0× | 0.92–0.97×; 1 black frame at cut captured by perf judge | Flat, regression observed |
| Play-start lag | <200ms | 0.55–1.0s | ~0.4–0.9s | Miss |
| Seek perceived | <300ms | 1.3–3.2s | 0.4–2.1s, stale frame first | Miss |
| Export standard | ≤8s | ~13.1s | 11.41s coordinator, 13.8s perf judge | Miss |
| Split total | preserved | 13.63s | 13.63s GUI + judge | Pass |
| Caption typing | no loss | 18/18 | draft conflict guard (bypass noted by Code) | Partial |

## Test / export evidence

- `npx tsc --noEmit`: clean (multiple runs incl. post-judge fixes).
- `node scripts/math-tests.mjs`: **177 passed, 0 failed**
  (round 5: 120).
- `npm run build`: passed (~384 kB JS, ~116 kB gzip).
- Full `cargo test`: **79 passed, 0 failed** (round 5 full suite
  had not been re-run after its frame-cap fix; now done).
- Release build via documented Tauri path
  (`npx tauri build --no-bundle`, custom-protocol): succeeded.
- Standard export: 1280×720, 30fps, **409 frames, 13.633333s,
  12,940,102 bytes, MD5 `106e5ba529a903a1bb0c46f331c41dff`** —
  byte-identical to round 5. No change to explain.
- GUI verified: home picture, play across cut, pause hold, seek,
  split/undo/redo, effects/shot looks, export dialog/progress/
  cancel, mask monitor. Screenshots reviewed before saving to
  `~/workspace/your_files/kiru-r6-*.png`.

## Honest limits / next scope

- Performance is the blocker: startup picture, idle PSS, seek
  stale frame, play-start lag, export speed, one black frame at a
  cut. WebKitWeb dominates PSS/CPU; first frame waits on
  proxy/deck; no instant cached seek frame.
- Design: preview dominance (collapse tree to rail), compact
  Transform, inspector overflow, duplicated controls, jargon.
- Real-user: seek trust, boot black ~2s, mask vanishes in
  playback and cutout quality poor on test clip.
- Code minors: caption draft bypass, export overwrite confirm,
  xfade incoming position, motion-split easing restart,
  preview_frame cache identity, prune TOCTOU.
- True 9:16 export, native higher-res export, Mac/Windows builds:
  not done, scoped above. Original pause-circle-prompt AI layer:
  still not built. Mouse clicks untested on a real display;
  Xvfb/xdotool may differ from Adnan's Dell Latitude 7400.
- Preview shows grades/captions, not overlays (export-only).
  Video clips' own audio dropped in export. H.264 no alpha.
  MediaPipe people-only, no anime characters.
