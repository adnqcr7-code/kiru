# KIRU Judges — Round 6

Pass is **above 90/100** from every judge. Scores are not inflated.
Fresh judging ran 2026-12-03 UTC on the round 6 release build.
Post-judge fixes (listed at the end) were made after scoring and
were **not re-scored**.

## Scores by round

| Judge | Round 3 | Round 4 | Round 5 | Round 6 | Round 6 verdict |
|---|---|---|---|---|---|
| Design | 77 | 74 | 83 | **88** | FAIL |
| Code Reviewer | 83 | 91 | 87 | **91** | PASS |
| Real-User Tester | 88 | 83 | 89 | **90** | FAIL (pass is above 90) |
| Performance | — | 58 | 74 | **73** | FAIL |

**Only Code passed round 6.** The above-90 bar was not reached.

## Design — 88 FAIL

Viewed home/playing/effects/export-dialog/mask/boot/split
screenshots and inspected `App.tsx`/`App.css`.

Improved: base type 13px, labels 12–12.5px, readable at 1280×720;
boot shows "KIRU / Loading editor…" instead of a black void;
Quick Start ("1 Add clips → 2 Pick a starter edit → 3 Export") and
plain-word Shot Looks (Pan reveal, Push-in feel, Beat cut, Moody
light, Golden light, Caption pop); export dialog fits 720p,
centred, plain words; mask composites over checkerboard in the
monitor with coverage label; 96×80 checkerboard mask thumbnail;
plain words mostly ("Remove background", "Fast / Better accuracy"
caption models, "low-res preview copies"); honest 9:16-preview-only
and 1080p-upscaled warnings; black theme, one orange accent, no
emojis; timeline labels on dark chips.

Exact blockers, ranked:
1. Preview still not dominant: left panel 284px + inspector 268px
   eat 43% of 1280px width; Project tree not collapsed to a rail;
   Quick Start + Templates + search + Add buttons push the bin down
   so only two media cards show, third clipped, card text truncates.
2. Inspector still overflows: Transform alone ~half the inspector
   (8 numeric fields + preview-only rotation cell + note); Motion's
   "+ Add keyframe" button clipped; Cropping/Color/Background
   (incl. mask thumbnail) below the fold in every screenshot.
3. Duplicated status/controls remain: low-res status + chip on the
   same screen; "Program: KIRU v1 test" duplicates timeline title;
   Quick Start Export/Add/Starter duplicate top Export, "+ Add
   video…", Templates; permanent Lock/Hide explainer in timeline
   header; 720p30 in top bar repeated in export dialog.
4. Hover preview thumbnail covers scrub bar, play/pause, ±1
   buttons and timeline header in effects/split/mask shots.
5. Density/jargon still far from Dinoctor simplicity: 7 menus, 5
   tool tabs, 4 inspector tabs (incl. "Perf"), tree + bin +
   inspector + 4-track timeline at once; Program, Sequences, Smart
   Bins, V3/V2/TR/V1, Anchor X/Y, keyframes, "1024×576 @ 16fps",
   720p30, Fit/Full, "Proxy quality", CorridorKey labels. Quick
   Start is a strip in the bin, not a guided first run; Shot Looks
   buried in Effects; Effects says filters apply to selected clip
   while monitor shows playhead clip.
6. Mask result looks broken: floating face + phone on checkerboard,
   ~6% coverage; honest label helps but reads as failed cutout.
7. Small-type tail: ruler/Lock/Hide 11px, transition markers 10px
   ("cut cut" pills), bin meta small grey; blue timecode, yellow
   chip, multicolour labels dilute single-accent discipline; boot
   progress bar shows no fill.
8. Export/platform gap unchanged: raw path in dialog, closed
   720p30 dropdown, no vertical export (9:16 preview-only), 1080p
   is upscale, no 2K/4K, Linux-only vs Dinoctor Mac/Windows.

Fastest route past 90 (judge): collapse Project tree to a rail and
give width to preview/bin; compact Transform, collapse
Cropping/Color by default so Motion + Background fit at 720p;
delete duplicated low-res/programme/Export text; keep hover
thumbnail off the transport.

## Code Reviewer — 91 PASS (narrow)

Verified: math tests 177 passed, 0 failed. Cargo not re-run by
judge (coordinator ran full suite: 79 passed, 0 failed). TS by
inspection (coordinator: `npx tsc --noEmit` clean).

Fixed and tested: split speed-ramp phase fidelity in TS+Rust
(`easingPhaseStart/End`, complementary slices, compose on repeated
splits, all easings <1ms); deck hygiene (identity = deck+clip+key,
cancelPendingSwap/clearIncoming/failDeck, loadDeck onReady/onFail
contract with supersede handling, failed-key retry guard); stale
projectRef fixed via applyProject; proxy loadedUrl vs srcUrl;
play fallback/volume/bound; export cancel terminal semantics
(`cancelling` until child dead + partial removed, done if ffmpeg
exited successfully, total = effective durations − overlaps,
one-export-per-output guard); prune symlink safety (canonical
non-symlink direct-child checks, exact-path protect set);
parallel startup, deferred sidecar/GPU checks, boot HTML,
preview_frame async spawn_blocking; media-server allowlist, proxy
export guard, drawtext escaping, CorridorKey external-only.

Remaining defects, ranked:
1. **Major — mask monitor wrong mask time when trimIn > 0:** mask
   frame fetched at absolute source time, but mask video starts at
   trim-in. Fix: `srcT - trimIn` (speed in export also unhandled).
2. Moderate — `loadDeck` no timeout: hung metadata/seek leaves
   preparing/pendingSwap forever; settleFail doesn't clear
   hold/stale itself.
3. Moderate — caption draft conflict guard bypassable via debounced
   commit / unmount dispose within 200ms window.
4. Moderate — shot-preset arm not bound to a clip: arm on clip A,
   select B, click replaces B's keyframes unconfirmed; status
   claims "applied" when locked-track patch bailed; non-motion
   presets overwrite with no confirm.
5. Moderate — export dialog silently overwrites (`-y`, no confirm);
   double-click race can show misleading "failed to start".
6. Moderate — incoming xfade deck can play from wrong position
   instead of seeking; drifted incoming falls into fallback swap
   and freezes the cut.
7. Minor — undo/redo bypass deck hygiene helpers; phantom undo
   after cancelled trim drag; O(timeline) JSON diff per edit.
8. Minor — motion-keyframe split still restarts easing (same class
   as the speed bug fixed this round).
9. Minor — preview_frame cache key has no file identity; no
   in-flight dedup; arbitrary path, no allowlist.
10. Minor — prune TOCTOU / symlinked-ancestor gaps; claim stronger
    than code.
11. Minor — truthfulness slips: tick writes proxy key while
    loadedUrl is original; export progress can show 100% while
    running; pruned-job error treated as failure; tick trusts
    active deck clock without identity check.

Judge bottom line: fix mask-monitor time base and add loadDeck
timeout before calling round 6 done in user-facing terms.

## Real-User Tester — 90 FAIL (pass is above 90)

Actually opened and operated the app via Xvfb :99 1280×720 +
xdotool/scrot, viewed every screenshot, killed KIRU after. Host:
4 cores, load 2.5–3.6 during boot/playback, ~1.6–2.4 later,
7.7 GiB RAM, ~2.2 GiB available, swap partly used.

Evidence:
- Boot: 0.4–1.8s pure black, no words; 2.5s "KIRU / Loading
  editor…"; 3.5s shell, empty timeline; 5s timeline loaded but
  monitor black; 7s full picture. ~7s to usable picture.
- Home/Quick Start readable; Starter edits plain templates, third
  template cut off at panel bottom, no visible scrollbar.
- Play: picture moves within 0.3s, ~0.92–0.96× real time,
  ~0.2–0.4s lag, no black cuts in samples. Flaw: caption from
  previous segment still showing at 00:06:07.
- Pause holds frame, no black. Pass.
- Seek ruler/scrub: timecode/playhead jump but monitor shows
  previous shot for ~0.35–1.15s; caption missing after seek.
  Biggest trust problem left.
- Split preserves 13.63s total, 4→5 clips. Pass.
- Undo/redo work (Ctrl+Z / Ctrl+Shift+Z). Pass.
- Export dialog fits 720p; progress 0%→29%; cancel immediate,
  "Export cancelled", partial removed. Pass. Progress % small.
- Shot Looks plain words; Moody light applied, undo worked.
  Filter thumbnails nearly identical; tooltip clipped.
- Mask monitor: checkerboard + "subject covers about 6%", but
  cutout is floating face + phone; pressing play shows full
  original video — mask view vanishes in playback.

Blockers ranked: (1) seek stale/wrong frame ~0.35–1.15s + caption
missing/lingering; (2) boot ~7s to picture, ~2s black; (3) mask
6% fragment, disappears in playback; (4) playback 0.92–0.96×,
0.2–0.4s lag; (5) clipped template list/tooltip, identical filter
thumbnails, tiny export progress, truncated split labels, dense
first screen vs Dinoctor simplicity.

## Performance — 73 FAIL

Single KIRU instance per run, Xvfb 1280×720, standard project
(4 clips, 13.63s). Three launches; scrot calibrated 0.16–0.20s.
Host 4 CPUs, ~7.9GB RAM, load 0.47 clean run to 1.87 export run,
swap 336–404MB used. Cleanest run still missed every target, so
misses are app costs, not only host strain. No source edited.

| Metric | Target | Round 5 | Round 6 judge | Coordinator | Verdict |
|---|---|---|---|---|---|
| Startup picture | <2s | 4.2–6.4s | 4.6–5.2s app-only clean (5.3–5.9 incl. Xvfb); 6.1–7.0 contended | 7.15s incl. Xvfb | Miss ~2.5× |
| Idle PSS | <400MB | 558MB | 558/583/602MB (WebKitWeb 438–480MB) | 591–631MB | Miss ~1.5× |
| PSS after session | — | — | 689MB playback, 731–745MB seeks/export | 749MB | Grows |
| Idle CPU | — | — | 0.02 cores / 5s | — | Good |
| Playback rate | ~0.97–1.0× | 0.97–1.0× | ~0.96–0.97× | near realtime after start | Flat/slight dip |
| Playback black frames | none | none | 1 captured at TC 00:03:14 before first cut (clean run) | none seen | Regression observed |
| Play-start lag | <200ms | 0.55–1.0s | frozen at 0.75s shot, moving by 1.14s; steady ~0.4–0.9s corrected | ~0.8s under load | Miss ~3× |
| Seek perceived | <300ms | 1.3–3.2s | paused seek landed 0.4–0.9s corrected; others 1.4–2.1s | stale frame then correct | Miss |
| Tab/clip response | — | — | tabs by 0.35s; V1 clip click 0.72–1.44s | — | Clip click slow |
| Playback CPU | — | WebKitWeb ~0.9 core | 0.80 cores total | — | Same |
| Export 13.63s | ≤8s | ~13.1s | 13.8s file-stable; 14.1–14.6 screenshot polling | 11.41s | Miss |
| Export correctness | byte-identical | 409f | MD5 106e5ba5…, 409f, 1280×720@30, 13.633s | same | Correct |

Blockers: startup picture ~5s vs <2s (first frame waits on
proxy/deck); idle PSS 560–600MB vs <400MB (WebKitWeb dominates,
deck buffers not capped/released paused); seek 0.4–2.1s vs <300ms
(no instant cached frame/timecode jump); play-start 0.4–0.9s vs
<200ms; black monitor frame at first cut; export 11.4–13.8s vs
≤8s, ~1.5s before first bytes.

## Post-judge fixes (not re-scored)

Made after the scores above, verified by tsc + math tests only:
- Mask monitor fetches mask frame at `srcT - trimIn` (Code #1).
- `loadDeck` 8s hang timeout → settleFail (Code #2, partial:
  hold/stale clearing unchanged).
- Shot-preset arm bound to clip id (Code #4, partial).
- Hover preview moved below ruler (`top: 30px`) so it no longer
  covers transport (Design #4).
- Monitor head no longer duplicates project title (Design #3,
  partial).

These do not change the recorded scores. Performance blockers
(startup, PSS, seek, play-start, export speed, black frame at
cut) remain open and are the main reason round 6 is not a pass.
