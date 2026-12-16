# KIRU round 3 — FIX ROUND, RUST/EXPORT (lib.rs only)

Date: 2026-11-29. Owner: Rust/export side only — `kiru-app/src-tauri/src/lib.rs`
(+ tests in the same file). No changes to `src/App.tsx`, `src/types.ts`,
`src/App.css`, or `~/workspace/remotion-demo/`.

## Test results
- `cargo test`: **31 passed, 0 failed** (was 17; 14 new tests), 284s.
  Log: `/tmp/kiru-r3fix-test2.log`.
- New tests: `export_concat_join_then_xfade`, `export_judge_project_regression`,
  `export_slowmo_overlay_survives`, `speed_points_mirror_typescript`,
  `typewriter_delay_fits_window`, `export_typewriter_tail_reveals`,
  `color_filter_matches_preview`, `crop_anchor_and_pad`,
  `export_scale_below_100_pads`, `export_hidden_a1_mutes_audio`,
  `export_audio_clips_capped_at_timeline_end`,
  `validate_project_rejects_trim_beyond_source`, `media_server_allowlist`,
  `batch_args_parse`. Updated: `named_filter_mapping_and_presets_unchanged`
  (new aligned values), `speed_constant_and_keyframed` (still passes).

## Exports (release binary, batch mode)
- v1 test (`kiru-v1-test.json`): **409 frames, 13.633s, 1280x720 30fps,
  9,690,794 bytes**, ~9s wall, exit 0. File: `/tmp/kiru-r3fix-v1.mp4`.
- Judge project (`kiru-r3-judge-edits.json`): **510 frames, 17.000s,
  1280x720 30fps H.264 + AAC, 13,900,853 bytes**, 177s wall, exit 0.
  File: `/tmp/kiru-r3fix-judge.mp4`. Expected total 16.991s.
- Debug `cargo test` judge export: 510 frames, 17.000s, audio, 17,737,513
  bytes (size differs from release run — x264 threading variance, same
  frames/duration).

## Per-item status
1. **Export blocker (concat->xfade timebase) — FIXED.** `fps=30` after every
   `concat=n=2` in the join chain (concat emits AVTB 1/1000000; xfade needs
   1/30). Reproduced first (exact tester error + 0-byte file), then fixed.
   Regression test `export_concat_join_then_xfade` (165 frames / 5.5s) +
   judge-project test pass.
2. **Speed-keyframe semantics — FIXED.** Rust now builds the same point list
   as `types.ts speedAt()`: base speed at t=0, keyframe at t=0 replaces it,
   ramp before the first keyframe. Golden test: 4s clip, base 1x,
   kfs (2s,2x),(4s,2x) linear -> duration 2.386s (2ln2+1), speed_at(1s)=1.5.
   Doc comment fixed: keyframe `t` is SOURCE seconds.
3. **Transition model — FIXED (Rust side) + VERIFIED converged.** Overlap rule
   documented in lib.rs (`start_i = total_{i-1} - overlap_i`,
   total = sum(eff) - sum(overlaps)). Frontend fixer already changed
   `types.ts` to match: `totalDuration`/`clipStarts` now subtract overlaps
   via `transitionOverlap` (same types, 0.5s default, 90% clamps). Feature
   example converges: both sides 2.5s (was preview 3.0s vs export 2.5s).
   Judge project: both sides 16.991s.
4. **Filters stack vs replace — FIXED (REPLACE).** Named filter now replaces
   the preset grade (`clip_grade()`); mapping table in lib.rs comments.
   DARK fixed: saturation 0.8 (wrong direction) -> 1.25, contrast 1.2.
   CYBER/SLICE/SHONEN numbers aligned to CSS; WARM/VINTAGE use the exact CSS
   sepia matrix; COOL/NEON use `hue` for hue-rotate. Remaining known gaps
   (documented in the table): eq brightness is additive vs CSS multiplicative
   (approximations 0.05~=1.05x etc.); vignette (SHONEN/DARK/VINTAGE) and
   gblur (SLICE) are export-only, preview cannot show them.
5. **Slow-mo overlay loss — FIXED.** Overlay trimmed to the clip's effective
   (speed-adjusted) duration, not raw. Test: 2s @ 0.5x + fire -> 120 frames,
   overlay still visible at 3s.
6. **Anchor/scale — FIXED.** Anchor implemented in the crop math
   (`base = crop + slack * anchor`, 50% = old centred behaviour). Scale
   <100% now pads (`scale`+`pad` to 1280x720, black) instead of silently
   doing nothing; unit + export tests (50% -> 640x360 centred, corners black).
   Rotation stays preview-only. KNOWN pre-existing divergence (NOT changed,
   out of scope): export `pos` moves the picture the opposite way from the
   CSS preview's `translate()` (and unscaled by 1/scale) — pinned by the
   round-2 motion test; flipping it would change all existing motion exports.
7. **Mask feather units — FIXED (Rust side: percent) + PENDING frontend.**
   Rust contract is percent 0..100, clamped in `mask_filter`, formula
   documented for the frontend (`feather_pct = px*200/min(mask_w_px,
   mask_h_px)`). UI still sends px 0..50 (`App.tsx:1688`, `types.ts:111`) —
   frontend fixer has NOT converted yet, so current UI values read as %
   (over-soften) until they do.
8. **Typewriter never finishes — FIXED.** `cd = span/n`, no 0.02 floor
   (helper `typewriter_delay()`). Unit + export test: 30 chars in 0.5s
   fully revealed by 0.45s.
9. **AudioClip fades + overrun — FIXED (overrun) / PARTIAL (fades).**
   `atrim=0:total_dur` after `apad` on audio + SFX chains (NOT `-shortest`,
   which would cut video when audio is shorter). Test: tone to 3.5s on a 2s
   timeline -> export stays 2.0s with audio. Fades: Rust already honours
   `AudioClip.audio_fade_in/out_sec`, but `types.ts` AudioClip still has no
   such fields and no UI — frontend fixer did not add them.
10. **Hide/Lock export — VERIFIED.** v1/v2/v3 covered by existing tests;
    new test: hidden A1 -> export has no audio stream. Export reads
    `hiddenTracks` from project JSON as stored.
11. **Media server allowlist — FIXED.** `/file/` now serves only (a) files
    under bundled media + thumbs dirs, (b) files registered when probed /
    project loaded / thumbnail made / export target chosen (canonicalised,
    so symlinks can't escape). Anything else -> 403. `Access-Control-Allow-
    Origin: *` kept (loopback-only, random port; Vite dev origin needs it);
    documented in the comment. Unit test covers allow/deny/register/404.
12. **Error handling — FIXED.** All 3 `lock().unwrap()` replaced with
    poison-recovering `lock_jobs()`. `validate_project()` in `start_export`
    and batch mode: missing file, empty/negative trim, trim_out past source
    duration (+0.05s epsilon). Concurrent exports to the same output path
    rejected.
13. **Batch mode exit — FIXED.** `run()` parses `--project` + `--export`
    first and runs headless `run_batch_export()`, exiting 0/1 before any
    window is created. Verified: release binary batch exports exit 0 with
    no window (v1 ~9s, judge 177s). `--project` alone still opens the GUI.
14. **Rebuild after overlay restore — DONE + VERIFIED.**
    - Overlays verified pristine before rebuild: `public/media/overlays/`
      md5s == `remotion-demo/public/overlays/` (fire 01603a76…, particles
      9b5b1411…, explosion ddff7a40…, lightleak 8643b974…); none is the
      corrupt 1b6d078c… hash.
    - `npm run tauri build` 07:28–07:30: deb 62.18 MiB, rpm 62.18 MiB,
      AppImage 136.87 MiB (vs 18.98 MiB for the corrupted build).
    - Bundle contents verified: Tauri brotli-compresses embedded assets, so
      the blobs in `target/release/build/kiru-app-*/out/tauri-codegen-assets/`
      were decompressed and md5-matched to the pristine overlays
      (fire/particles/explosion/lightleak all match). The .deb itself holds
      only the binary + desktop + icons — media lives brotli-compressed
      inside the binary, as designed.
    - True numbers on real overlays (release, batch mode): v1 test 9s wall,
      9,690,794 bytes (vs 9,795,780-byte file on disk from the superfast era
      and 9,497,857 bytes veryfast era in JUDGES.md); judge 177s wall,
      13,900,853 bytes. The "~28% CPU saving" figure is NOT in the repo —
      the code documents ~12% (fps-after-grade) + ~14% (superfast) measured
      on the v1 project; no clean old-vs-new A/B on real overlays was
      recorded, so no such claim is repeated here.
    - Host note: mid-task the VM/service restarted and wiped /usr dev
      symlinks + WebKitGTK runtime libs (link failed on `-lgdk_pixbuf-2.0`,
      then `-lsoup-3.0` etc.). The host's own os-intent replay restored the
      runtime libs; missing `.so` link symlinks were recreated manually
      (and the -dev debs are in `/var/cache/apt/archives` if a reinstall is
      wanted — plain apt install is blocked by a libzstd version skew:
      libzstd-dev wants libzstd1 = 1.5.5+dfsg2-2build1.1, hatch2 is installed).
15. **Temperature/Tint — FIXED.** Rust now matches `types.ts clipColorFilter`
    exactly: temp -> `hue=h=te*0.2`; tint<0 -> `hue=h=-ti*0.2` (sign bug
    fixed — old code gave the opposite rotation); tint>0 -> exact CSS sepia
    matrix via colorchannelmixer; exposure -> multiplicative brightness via
    colorchannelmixer (was additive eq); contrast/saturation unchanged (were
    already exact). Documented order note: the RGB step does brightness+
    sepia together before eq/hue, while CSS does sepia last (second-order).

## Known issues / follow-ups (not fixed here)
- **Packaged-app disk media gap (pre-existing, out of scope):** the .deb /
  .rpm / .AppImage contain media only as brotli-compressed embedded assets
  inside the binary; `bundled_media_dir()` looks on disk, so an installed
  app launched outside `kiru-app/` finds no bundled clips/overlays/SFX
  (same family as the launch-directory gotcha in JUDGES.md). Fix would be
  extracting embedded media to the app-data dir on first run, or adding a
  `resources` bundle entry — needs a product decision.
- **Preview vs export position direction (pre-existing, round 2):** see #6.
- **Frontend pending:** feather px->% conversion (#7); AudioClip fade fields
  + UI (#9). Both are documented in lib.rs comments with exact formulas.
- **Media server:** `Access-Control-Allow-Origin: *` kept by design (see #11).
