# KIRU Round 3 — Judges

Bar: **each of the three main judges must score above 90/100**.
Three judge rounds ran. None cleared 90. Scores are honest; nothing
was inflated. A micro-fix round after the final judged round targeted
the exact blockers named, but was not re-scored — see "After the final
judged round" below.

## Round 1 (initial build)

| Judge | Score | Top fails |
|---|---|---|
| Design | **68/100** | Preview blacks out + stalls through wipe+ramp junction; speed-keyframe Delete unreachable (cut off); panels act on selected clip, not playhead clip; timeline labels clipped, chips overlap; no 9:16 canvas; caption anim + chroma preview-only |
| Code Reviewer | **61/100** | Speed-keyframe semantics diverge (11.6 frames); transition window 2× preview vs 1× export; filters stack in export but replace in preview (DARK saturation flips sign); slow-mo clips lose overlay halfway; stale SFX/caption copy; mask-feather units; typewriter never finishes; Temperature/Tint mappings diverge |
| Real-User Tester | **73/100** | App Export fails with 0 bytes when an xfade follows a concat join (timebase mismatch — fix verified by the tester: one `fps=30` insertion); split inherits `transitionIn`; playback stalls at start/seek; keyframe values unrounded; audio-tab copy stale |

Integration (same round): release binary rebuilt (25 min), export 409
frames / 13.633s, playback mostly smooth. Found + fixed corrupted
overlays (fire/particles/lightleak overwritten with a clip re-encode by
a parallel agent) — restored from `remotion-demo`; the 06:12 bundles
contain the corrupted overlays and must not ship. Rust export CPU
"28% saving" was measured on corrupted inputs — on real overlays it is
roughly a wash.

## Fix round 1 (frontend + Rust)

Frontend (14 items): preview stall watchdog + no re-seek on ramp steps;
keyframe rows wrap; panels follow playhead; labels/chips/Templates
fixed; split clears `transitionIn`; values rounded; copy fixed; 9:16
switcher (preview only, labelled); real-frame filter swatches; "Fade"
→ "Fade to black"; dark tooltips; template armed reset; speed semantics
documented; Hide/Lock centralised. `tsc` clean, math tests 31/31.

Rust (15 items): fps=30 after every concat + regression test; speed
semantics corrected (first keyframe holds — the brief's premise was
backwards, TS is the source of truth); overlap model shared; filters
REPLACE with aligned mappings; overlay trimmed to effective duration;
anchor in crop math + scale<100% pads; feather in pixels; typewriter
delay = span/n; audio fades + caps; hiddenTracks; media-server
allowlist; mutex unwraps removed; batch mode exits; bundles rebuilt
with real overlays. `cargo test` 31/31.

## Round 2 (re-judge after fix 1)

| Judge | Score | Top remaining fails |
|---|---|---|
| Design | **69/100** | Fade-in cut still black + frozen timecode; 9:16 captions overflow, back-switch broken; timeline labels still collide; "Fade to black" rename incomplete; mask outline always on; no easing graph visible in Motion |
| Code Reviewer | **88/100** | Preview/export Position divergence (needs a product decision); A1 fades have no UI; small items (volume clamp, symlink guard, jobs map, 3-digit hex, dead code). Said the small fixes would lift it to ~91–92 |
| Real-User Tester | **72/100** | Playback rate uneven (0.37×–2.2×); seeks go black 1–3s; export dialog never closes; typewriter ghosts in export; Delete key unbound; scrub clicks flaky |

## Fix round 2 (frontend + Rust)

Frontend (20 items): gradual fade ramp + one clock; 9:16 captions wrap;
back-switch works; label ellipsis + 1/2 suffixes; full rename; global
Space handler; no stale frames; mask outline only while editing; Motion
graph restored; Delete key; scrub audit; inspector clip/scroll fixes;
speed preset edits t=0 keyframe; preset/filter reconciled; typewriter
animates in preview; A1 ×2 badges; split-in-overlap refused; A1 fades
UI; dead code removed. Export dialog close was PARTIAL — native GTK
dialog cannot be closed from JS (needs Rust side). Math tests 40/40.

Rust (11 items): typewriter ghosting fixed (per-step half-open
windows, band diff 3.2 → 0.32); volume clamped; symlink-proof guard;
jobs pruned; 3-digit hex; v1-hidden+speed test; validation gaps;
**Position parity DECIDED — export flipped to match preview**; export
4× faster (per-frame geq → once-rendered matte); +2 frames fixed.
`cargo test` 38/38. AppImage from this rebuild is suspect ("Text file
busy").

## Round 3 (final re-judge after fix 2)

| Judge | Score | Top remaining fails |
|---|---|---|
| Design | **77/100** | Playhead jumps BACKWARD on resume (worst fail, up to −4.3s); pause overshoot ~0.7–1.0s; brief black flash after seeks; keyframe Delete still clipped; "NEON SAKURA" breaks as SAKUR/A in 9:16 |
| Code Reviewer | **83/100** | `bundled_media_dir` off by one `..` — launching from any folder other than `kiru-app/` silently drops overlays (9.5 MB vs 13.0 MB, same frames). Said fixing that line + a CWD test + loud warnings should clear 90 |
| Real-User Tester | **88/100** | All 10 tasks pass. Remaining: negative numbers can't be typed into fields; export 0.28× real-time; A1 blocks not selectable; one unexplained webview reload; GTK dialogs taller than 720px; slider drag scrolls inspector |

## After the final judged round — micro-fix round (NOT re-scored)

Frontend (12 items, all fixed + verified): monotonic playhead guard
(never decreases while playing); pause freezes immediately; last-frame
hold on seek (3000ms backstop + brightness guard); compact × Delete
buttons; 9:16 captions wrap at word boundaries ("NEON / SAKURA");
split labels show 1/2; graph axis "progress"; NumInput holds raw text
("-20" works); A1 blocks selectable; slider drag doesn't scroll;
overlapping audio offset on add; timecode/playhead from one clock.
Screenshots: `kiru-r3-fix3-fe-*.png`.

Rust (5 items): `bundled_media_dir` walks ancestors for
`public/media/clips/clip1.mp4`; missing overlays/SFX are now a hard
error naming the clip (never silent); validation numerics; chroma hex
rejected; timed-test wall bound (120s). Export speed re-measured — no
further cheap win (ultrafast −10% time for +93% size, rejected).
`cargo test` 41/41. Re-export from `/tmp` and `kiru-app/` byte-identical
(13,043,176 bytes, 409 frames) — the silent overlay drop is fixed.

Remaining known issues after micro-fix: transient black flicker at the
3.33s cut while playing under Xvfb (starved software decoder, ~1.5s
playhead stall at the cut); playback ~0.2–0.5× around cuts under Xvfb;
pre-existing stacked audio pair unchanged (×2 badge only).

## What would unblock 90

- **Code (83 → 90):** the micro-fix addressed its one HIGH bug
  (media-dir `..`) + validation + hex. Needs a re-score to confirm.
- **Real-User (88 → 90):** the micro-fix addressed negative-number
  inputs, A1 select, slider drag, overlap offset. Export speed (0.28×)
  and the webview reload remain. Needs a re-score to confirm.
- **Design (77 → 90):** the micro-fix addressed the backward playhead
  jumps, pause overshoot, seek black flash, Delete clipping, and the
  SAKUR/A break. Needs a re-score to confirm — this is the furthest
  from 90 and the most dependent on playback behaviour under Xvfb.
