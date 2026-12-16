# KIRU Round 4 — Judges (JUDGES4.md)

Bar: every judge above **90/100**. Four judges: Design, Code Reviewer,
Real-User Tester, Performance. Two rounds: first judging, then a fix
round, then a re-judge. No scores were inflated.

## Final scores

| Judge | Round 1 | Re-judge (after fixes) | Verdict |
|---|---|---|---|
| Design | 75 | 74 | FAIL |
| Code Reviewer | 72 | **91** | **PASS** |
| Real-User Tester | 78 | 83 | FAIL |
| Performance | 73 | 58 | FAIL |

Only the Code Reviewer cleared 90. The re-judge did not reach 90 for
three judges, and Performance went backwards in measurement (see the
host-strain caveat below — it does not explain the whole gap).

## Round 1 — Design: 75/100 FAIL

Breakdown: Layout 18/25, Readability 18/25, Consistency 21/25,
New-feature integration 18/25.

Fails (with evidence, screenshots `kiru-r4-jdesign-*.png`):
1. Perf Adaptive dropdown text cut off mid-word ("On — lower preview
   quality under p…").
2. Background section collapsed by default (`bg: false`) and ~600px
   tall — bottom half below the 720px fold.
3. Perf Hardware section is a log dump ("/dev/dri render node",
   `nvidia-smi` jargon).
4. Contradictory adaptive state: status bar "Adaptive: preview grade
   off — playback was running slow" while the panel said "Full quality
   — playback is keeping up." The panel sentence was also backwards.
5. Preview sat fully black while paused (00:11:29, recovered ~2s later
   with no input).
6. Disabled "Key it (CorridorKey)" button very low contrast.
7. Proxy state self-contradictory ("Off — preview uses originals"
   above "3 proxies · 1.4 MB").
8. Minor: timeline labels truncate after splits; "Trim in — 0.00s
   (0f · src 0f)" is jargon.

What worked: Auto Captions panel (plain description, model sizes,
honest no-audio warning, editable cue fields), preview captions
legible, Background top half well-labelled, Perf bottom (caches, AI
resources, live stats) in plain words.

Caveat: the judge's own launch aborted (GTK init failure — a sibling
judge's instance was already running on :99), so it judged the live
sibling instance; a sibling was also editing during the session
(timeline 4 → 7 clips).

## Round 1 — Code Reviewer: 72/100 FAIL

Tests run by the judge: `tsc` clean, `npm run build` passes,
`cargo test --release --lib` 60 passed, `math-tests.mjs` 45 passed.
`cargo-clippy` not installed (not counted as a failure).

Breakdown: feature correctness 25/35, concurrency/resources 13/20,
safety/guards/validation 15/20, error handling 8/10, tests/maintainability
11/15.

Problems (severity-ordered):
1. HIGH — Auto-caption cues mistimed/dropped on any clip with speed ≠ 1
   (proven by repro against real `types.ts`: 2× clip, cue at source
   1.0–1.5s placed at timeline 1.0–1.5 instead of 0.5–0.75; cue at
   4.0–4.5s dropped entirely). `mapCuesToClips` treated Whisper
   source-seconds as timeline seconds.
2. HIGH — AI manager TOCTOU race: check under one lock, insert under
   another; two concurrent invokes could both spawn (max-1 / 1536 MB
   guarantee defeated).
3. MEDIUM — Managed jobs pipe stdout/stderr and never drain them (64 KB
   pipe can block forever); no timeout on any sidecar job.
4. MEDIUM — Proxy guard not airtight: only rejects paths under
   `proxies/`; `overlay-720p/fire-720p.mp4` and `bg_removal.mask_path`
   unchecked.
5. MEDIUM — `segment_frame` still a synchronous blocking command
   (~2s UI freeze per click).
6. MEDIUM — rembg output grows unboundedly on disk (no quota/expiry/
   delete).
7. MEDIUM — Caption hash excludes duration and file identity; "done"
   reported whenever the result file merely exists.
8. LOW–MED — `run_export` silently drops a missing rembg mask while
   `validate_project` rejects it (contradiction).
9. LOW–MED — `ai_start_job` exposed as a Tauri command taking an
   arbitrary program + args, though only called from Rust.
10. LOW — CorridorKey VRAM never checked (UI states 6 GB, code checks
    only `hasGpu`).
11. LOW — Cancel reported as failure ("Auto captions failed: Cancelled").
12. LOW — Edited cue text unbounded; cues over ~62 chars overflow the
    frame.
13. LOW — Small leaks/duplication; hardcoded `/home/hatch/...` dev paths
    in production code.

Genuinely good (verified by reading): licence compliance correct
(rembg allowlists `u2net`/`isnet-general-use`, refuses `bria-rmbg`;
CorridorKey never bundled, credited, GPU-gated); no shell injection
anywhere (`Command::new` + argv); startup fix real; caches bounded.

## Round 1 — Real-User Tester: 78/100 FAIL

Used the app live under xvfb ~35 min: play/pause, frame-step, scrub,
add, split, trim, caption, Auto Captions on real narration, click-a-
person twice, transition change, export — every screenshot read.

Breakdown: Startup 13/15, Playback 15/20, Editing 23/30, New features
13/20, Export 14/15.

What worked: startup, playback (~real-time in-clip), frame-step, scrub
seek, add clip, split (7 clips), slider trim, captions, transition
change (Cut 1 → Dissolve 0.50s), Auto Captions end-to-end (28 cues in
~35s, in sync in export), Perf panel, export (665 frames, 22.17s,
22.7 MB, matching the 22.15s timeline; frames checked).

Fails:
1. **Background click-a-person failed on the bundled anime footage** —
   0% twice, no cutout; status bar still said "Cutout preview ready"
   for an empty result (the Inspector does explain honestly below the
   fold).
2. Cutout preview reframes vs the program monitor (program shows clip
   at 150% scale + pan keyframes, girl at x≈880; cutout shows raw
   frame, girl at x≈665) — aiming at the person you see misses.
3. × close on the cutout preview didn't dismiss it (only toggling the
   mode button off closed it).
4. Timeline edge-drag trim did nothing; ruler-click doesn't seek;
   caption field dropped fast keystrokes ("JUDGE TEST CAPTION" →
   "JUDGE TES"); a single bin click appends (2 clicks = 2 copies, no
   select-only click); Space did nothing until a mouse click focused
   the window; split success appeared seconds late.
5. Export ~0.4× real-time; mid-dissolve frame very speckly from the
   particles overlay.

Caveat: another agent was running `npm run build` during the session
and the UI switched panels twice without input; some timing observations
could be partly environmental. rembg export path not tested (1.5–4 min
+ 176 MB model download); 9:16 export not tested.

## Round 1 — Performance: 73/100 FAIL

Breakdown: Startup 17/20, Playback 14/25, Export 18/25, Memory 12/15,
Adaptive + proxies 12/15.

Own measurements (same methodology as PERF-AUDIT.md): cold startup
first paint ~2.5–3.0s, project usable ~3.0s (13–15s sidecar blocker
gone — verified); idle 660 MB / 0.0% CPU (better than audit 694 MB);
playback 0.85×, WebKit ~99% CPU (three independent measurements agree:
0.84× / 0.83× / 0.85×); export best 13.11s = 1.04×, typical
0.77–0.87× (median of 7 runs 0.77×), deterministic (8/8 identical
MD5 `106e5ba5…`); split <0.7s; seek target frame >1s after ruler seek
(monitor black); adaptive step-down verified live twice + recovery to
Full on pause; proxy guard verified live; HW accel correctly detected
as absent with honest UI text; caches bounded (12/12 perf unit tests);
RAF throttle cut WebKit CPU ~120% → ~99% but changed no speed.

Top fixes named: (1) pre-rolled decoder / frame ring buffer — the
admitted missing piece; (2) find why the video element starves instead
of saturating (WebKit 21–25% CPU while playing at 0.6× in the re-judge
— see below); (3) fix the per-frame full re-render (audit #3, still
untouched: `setPlayhead(next)` every RAF tick, zero `React.memo`/
`useMemo` in App.tsx); (4) export: re-test on a quiet host, then
attack the real cost; (5) flaky play-start.

Caveat: sibling judges ran concurrently throughout (second KIRU GUI on
:99, cargo tests, parallel ffmpeg exports; load avg hit 14.8).

## Fix round (between rounds)

Two fix agents, all items from the round-1 fail lists:

- **Correctness agent** — all 10 items fixed and verified: caption
  timing via `outputTimeForSource` (TS + Rust tests, speed-2 repro);
  one `AI_START_LOCK` + pipe drainers + timeouts (2h AI, 1800s proxies);
  export guard extended (proxies/, overlay-720p/, ai/, progress/ +
  mask/cutout paths), missing mask is an error, `ai_start_job`/
  `cancel_job` removed from the Tauri handler; caption hash includes
  duration + mtime + size with stale delete; cancel is its own terminal
  state; cue cap 42; CorridorKey VRAM gate; rembg pruning (newest 3,
  1 GiB) + delete control; click mapping inverts the clip transform,
  cutout framed identically, honest "No person found" + rembg fallback,
  × close fixed; `segment_frame` async. Tests: `tsc` clean, build
  passes, math-tests 58 passed, `cargo test --release --lib` 64 passed.
  Re-export 409 frames / 13.633s, 12,940,102 B. Limits admitted: × close
  not GUI-verified (no cutout appears on anime); click mapping
  unit-tested only; CorridorKey VRAM gate untested on a real GPU; old
  saved projects with buggy cues stay wrong (no migration); rembg
  fallback is a button, not auto-run.
- **UX + performance agent** — all 11 items fixed and verified: Background
  open by default (~380px claimed), Perf copy plain words, one adaptive
  state, hold frame on pause/seek, Key-it contrast, proxy line clarified,
  trim labels simplified; proxies ON by default (480p), adaptive trigger
  0.8 → 0.9, seek fetches target frame (target visible by +1.5s claimed,
  monitor never black); edge-drag trim, split-with-nudge, ruler-click
  seek, caption local-state input, Space on fresh launch. Measured
  playback ~0.93× (windows 1.03× / 0.74× / 1.02×); export 12,720 ms,
  409 frames, byte-identical MD5 `106e5ba5…`. Also fixed a real build
  trap: plain `cargo build --release` produces a broken dev-URL binary
  (loads localhost:1420) — `custom-protocol` feature added to
  Cargo.toml; production binary must be built with `npx tauri build`.
  Limits admitted: playback ~0.90–0.93×, not 1.0× (ring buffer not
  built); clip-change dip (0.74×) remains; split-nudge status says
  "1 frame" while the cut moved 2 frames.

## Re-judge — Design: 74/100 FAIL (was 75)

Breakdown: Layout 17/20, Legibility 17/20, Background 13/15, Preview
hold & transport trust 9/20, Timeline integrity 10/15, Perf/status
coherence 8/10.

Fixed and verified: Background open by default; "Background in export"
directly under the action buttons; CorridorKey credit → tooltip + one
visible line; Key-it button readable; Perf copy plain words; proxy
contradiction clarified; trim labels simplified; Auto Captions panel
clear.

Still broken:
1. **Paused preview goes BLACK — the claimed fix does not hold.**
   Paused at 00:06:00, screenshot 0.5s later shows the entire monitor
   black; frame back ~5s later with no input. (Screenshots
   `kiru-r4-jdesign2-06f-black-paused.png` vs `06g-recovered.png`.)
   This alone blocks 90.
2. Caption overlay flickers at identical paused timecodes (absent in
   one shot, present 0.5s later, absent again at 00:06:00).
3. **Timeline mutated with no intentional edit gesture (twice):**
   4 clips / 13.63s → 4 clips / 14.05s ("Trimmed Sunset tram: 2.99s"),
   then 4 → 5 clips with a split at the playhead. Inputs in those
   windows were tab clicks, wheel scrolls, one Auto Captions click.
   Trigger unidentified; project file on disk untouched (in-memory
   mutations). Weighted as a real observed defect with uncertain
   mechanism.
4. Background section is ~600px tall, not ~380px — never fully visible
   at 720p (2–3 scroll slices).
5. Status bar and Perf panel don't literally share one string (pause
   path uses its own sentence, not `adaptiveModeText()`).
6. Playback ~0.6× under Xvfb; playhead/state inconsistent in early
   shots.

Top fixes named: paint the hold frame synchronously inside the pause
handler (+10); reproduce/fix the phantom trim/split — drag threshold
>4px before edge-drag trim arms, audit what fires `splitAtPlayhead`
(+5); shrink Background toward ~380px (+3); use `adaptiveModeText()`
literally in the pause status (+2); brighten the Auto Captions button
(+1).

## Re-judge — Code Reviewer: 91/100 PASS (was 72)

Breakdown: Caption timing 12/15, AI job safety 19/20, Export integrity
14/15, Caption hash + cue cap 10/10, VRAM gate + rembg pruning 9/10,
Click-a-person + async segment 12/15, Tests & verification 15/15.

Tests run by the judge: `tsc` clean, `npm run build` passes,
`math-tests.mjs` 58 passed (includes the speed-2 repro), `cargo test
--release --lib` **65 passed, 0 failed** (201.6s — one more than
claimed). Re-export verified with `ffprobe -count_frames`: both
`kiru-r4fix-v1-export.mp4` and `kiru-r4fix2-export.mp4` are 409 frames
/ 13.633s / 12,940,102 B.

All 10 fixes verified real in code (file + line references in the
judge's report). Remaining gaps: (1) old projects with buggy cues are
never migrated — no version stamp or normalisation on load (−3,
biggest gap); (2) click mapping ignores crop and mask (−2); (3) new
cache leak: `start_segment_frame` creates a fresh `ai/mediapipe/<hash>/`
dir per click, nothing prunes them, nor `captions-*.json`/`.progress`
(−1); (4) exports still cannot be cancelled (−1, pre-existing);
(5) GPU-dependent paths still untested on this host (−1); (6) minor:
stale-delete/hash outside `AI_START_LOCK`, symlink/canonicalize edge
(−1).

Top fixes named: version-stamp auto-caption cues and invalidate/flag
unversioned cues on load (+3); feed crop (+ mask rect) into
`monitorClickToSource` (+2); prune `ai/mediapipe/` per-click dirs and
stale caption files (+1); add export cancel + a GPU-host run (+2).

## Re-judge — Real-User Tester: 83/100 FAIL (was 78)

Used the app live under Xvfb 1280×720 in two sessions (first killed
mid-test by another agent's `pkill` — relaunched on :96 and re-verified).
50 screenshots in `kiru-r4-juser2-*.png`.

Breakdown: Launch & stability 10/10, Space play fresh launch 8/8,
Playback 5/10, Pause holds frame/timecode 8/8, Frame-step +1 7/8,
Ruler-click seek 6/8, Edge-drag trim 7/8, Split near boundary 4/8,
Caption fast typing 4/8, Click-a-person + honesty 8/8, rembg fallback
10/10, GUI export 9/10, General polish −3.

Fixed and verified: click-a-person honesty + rembg fallback end-to-end
(3% extracting → 34% frame 13/35 → done 100%, 35 masks; `cutout.mov`
30.7 MB + `mask.mp4` verified on disk; "mask ready for export" + Turn
off; UI never froze); Space without prior click; frame-step (mostly);
ruler seek (thin strip); edge trim (after hover); split applies
immediately; export (409 frames, 13.633s, 9,860,778 B — rembg mask
active, hence smaller than the 12.94 MB plain baseline).

Still broken:
1. **Split grows the timeline (+0.29s at a boundary)** — biggest defect;
   downstream clips/titles shift. Message says "nudged 1 frame" while
   the cut moved 2 frames (00:06:00 → 00:06:02).
2. **Caption drops fast keystrokes** (12ms delay: 8/18 chars landed,
   "JUDGE TE") — fix claim did not reproduce; 40ms: 18/18. Plus a stale
   "J" V3 title block that never updated; Cap start/end stayed 0/0.
3. Playback stall at clip boundaries (~0.15× across 6.0s; fix doc
   admitted 0.74× — measured worse) and 1s black monitor at play-start
   once.
4. Ruler dead zone (y=517) + 1.5–3s seek landing delay; frame-step 4s
   jump after a seek.
5. rembg export quality gap: the 1s export frame is nearly black —
   u2net kept almost nothing of the anime scene (faint girl ghost only).
   No mask preview to warn the user before export. 5s frame is perfect.
6. Inspector re-scrolls/switches tabs by itself (cosmetic).

Environment notes: `/tmp` was 100% full (512 MB tmpfs, 88 stale round-1
judge screenshots) — judge deleted only those stale files, freeing
376 MB. A parallel agent's CLI export ran during the first session.

Top fixes named: duration-preserving split (+4); caption input
keystroke loss + stale V3 block (+4); clip-change decode stall (+3);
full ruler band clickable + seeks <1s (+2); mask thumbnail preview in
the Background panel (+1–2).

## Re-judge — Performance: 58/100 FAIL (was 73)

Breakdown: Cold startup 7/10, Idle RAM/CPU 9/10, Playback speed 10/30,
Playback CPU/efficiency 5/10, Export speed 11/20, Seek latency 7/10,
Adaptive engine 4/5, Proxies 5/5.

Own measurements: cold start first paint ~2.5–3.0s, full UI ~4.5s;
idle 592 MB / ~0% CPU (better than baseline 694 MB); playback Run 1:
10.5s of video in 29.2s wall = **0.36×**, incl. a **~7s freeze at the
cut at 10.12s** (timecode stuck at 00:10:02 across three shots); Run 3:
14.4s in 23.7s = **0.61×** (0.65× excluding ~1.5s play-start lag);
within-clip windows 0.35×–0.98×; both cut windows worst (0.35–0.55×).
WebKit averaged only 21–25% CPU during playback — stalling on waits,
not saturating decode. Export: 17.0s / 16.1s / 19.3s = **0.80× / 0.85×
/ 0.71×** (fix agents claimed 12.7s = 1.07× — not reproduced in 3 runs).
Seek: target frame visible by +2.6s (claimed ~1.5s), monitor never
black in any of 6 seek shots or any playback shot (hold frame works).
Adaptive trigger `ratio < 0.9` confirmed in code and live (Full →
Balanced → Low in run 1); stepping to Low turns pre-roll off, which
makes the next cut stall worse — self-defeating. Proxies default 480p
confirmed in code + files + UI; split <1.2s verified; export
deterministic (3/3 identical MD5 `106e5ba5…`); RAF per-frame
`setPlayhead` still present (audit #3 untouched).

Host-strain caveat (stated honestly by the judge): load avg
1.37/3.23/2.58, 395 MB swap in use, swap-in activity, and a second KIRU
instance (the parent's, PID 40291) also running with a ~570 MB WebKit
process. That confound cuts both ways: it may depress the numbers, but
a 7s freeze and 0.36× are not explainable by screenshot overhead alone
(the freeze persisted across a 3.9s gap with no screenshot in between),
and the fix agents' own best numbers (0.93× playback, 0.74× cut window,
no ring buffer) still miss the bar.

Top fixes named: (1) build the pre-rolled decoder / frame ring buffer
— the single biggest blocker; never disable pre-roll as an adaptive
step-down; (2) find why the video element starves instead of saturating
(profile the wait); (3) fix the per-frame full re-render (audit #3);
(4) export: re-test on a quiet host, then attack the real cost
(threads matched to the 1.5-CPU share, profile the filter graph);
(5) investigate flaky play-start.

## What would unblock 90 (summary)

- **Design (74 → 90+):** synchronous hold-frame paint inside the pause
  handler; fix the phantom trim/split (drag threshold + audit
  `splitAtPlayhead`); shrink Background toward ~380px; share one
  adaptive string literally.
- **Code (91 — passed):** cue version-stamp + migration flag; crop/mask
  into click mapping; prune per-click mediapipe dirs; export cancel.
- **Real-User (83 → 90+):** duration-preserving split; caption input
  that keeps fast keystrokes; clip-change decode stall; full ruler band
  + sub-1s seeks; mask preview before export.
- **Performance (58 → 90+):** pre-rolled decoder / frame ring buffer;
  profile the video-element starvation; fix the per-frame full
  re-render; clean-host export re-test.
