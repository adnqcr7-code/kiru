# KIRU Judges — Round 5

Pass is **above 90/100** from every judge. Scores are not inflated.

## Scores by round

| Judge | Round 3 | Round 4 | Round 5 | Round 5 verdict |
|---|---|---|---|---|
| Design | 77 | 74 | **83** | FAIL |
| Code Reviewer | 83 | 91 | **87** | FAIL |
| Real-User Tester | 88 | 83 | **89** | FAIL |
| Performance | — | 58 | **74** | FAIL |

**No judge passed round 5.** Three improved; Code fell below its
round-4 pass because the new deck/split code has correctness holes
the round-4 code did not.

## Design — 83 FAIL

Strengths: Background fits one inspector viewport with mask
thumbnail/coverage; honest "(upscaled)" preset labelling; stale-
caption warning in plain words; no black preview in any screenshot;
black theme, single orange accent, no emojis.

Defects: type too small/grey (~10–11px labels); preview squeezed by
project tree + bin + inspector; Inspector still overflows (Motion
clipped); mask thumbnail nearly illegible; jargon ("Remove bg
(rembg)", "AI KEY — CORRIDORKEY", "tiny.en"); duplicated resolution/
status/proxy text; bin cards wrap badly; timeline label contrast;
flat audio line instead of waveform.

Exact fixes to exceed 90: base type 12–13px with higher-contrast
labels; merge project tree into a collapsible rail so preview gains
~100px; compact Transform so Motion is visible at 720p; enlarge
mask thumbnail (~96px, checkerboard); plain-word pass; de-duplicate
status text; timeline label chips, real waveform, consistent radii.
Post-judge iteration bumped only the smallest type (10–11px →
11–12px); not re-scored.

## Code Reviewer — 87 FAIL

Verified: tsc clean, math tests 120/120. Credit: default export
graph exact, preset validation strict, cancel kills/drains ffmpeg,
cue migration consistent and never retimes, proxy guard untouched,
CorridorKey honestly external-only.

Major findings:
1. Split under strong speed ramp grows duration (8s clip, 0.25→4
   smooth, split at midpoint: 7.818s → 8.270s, +0.45s); NaN offset
   returned ok. **NaN fixed post-judge; ramp fidelity not fixed.**
2. Split second half replays rembg mask from frame 0.
   **Fixed post-judge** (mask/cutout cleared on half B).
3. Stale pending-swap hijack / tick freeze; seek after setProject
   runs against old projectRef.
4. `incomingClipRef` never cleared when leaving an xfade; tick swap
   trusts it as readiness without key/position check.
5. Load failure leaks pending/stale/hold; error retry loop.
6. Hold-until-presented defeated in ensure-swap (immediate
   hideHold). **Fixed post-judge.**

Moderate: proxy srcUrl rewritten before element loads it; play
resumes outgoing deck during fallback; ensure overrides xfade audio
fade; continue-branch bound wrong; export cancel reports cancelled
before cleanup and can delete a just-completed output; prune symlink
path safety; mask coverage from one frame; caption draft resync;
playhead signature units; trim-drag cleanup copy-paste.

Exact fixes to exceed 90: easing phase fields or densified split
segment with <1ms duration error + tests; mask source-offset;
central cancelPendingSwap/clearIncoming with ready+key+position
checks; loadDeck onFail contract; proxy/play/volume/bound fixes;
cancel semantics (cancelled only when actually killed); prune exact
path check; deck-machine tests. Items 1, 3, 4, 5 are the gate.

## Real-User Tester — 89 FAIL

Actually opened and operated the app. All round-4 blockers verified
fixed: play across cuts ~1.0× after ~0.9s start lag, no black/
frozen monitor in clean env; pause holds frame; ruler seek works;
split preserves 13.63s total; stale warning shown; 18/18 chars at
12ms; mask thumbnail ~5% coverage; preset honesty; cancel deletes
partial file.

Defects: Ctrl+Z undo did nothing after split (major); ~0.9s
play-start lag; export progress stuck at 0% while megabytes written;
mask not previewed in Program monitor; export dialog taller than
720p; ~5s black screen on launch.

Exact fixes to exceed 90: wire undo/redo; play-start lag <0.2s;
progress from frames written; mask cutout composited in monitor;
dialog constrained to screen; loading state instead of black boot.
**Post-judge iteration implemented undo/redo (clip edits only) and
fixed progress percent (4% shown at ~4s in GUI retest); not
re-scored.** Play lag, monitor mask preview, dialog height, and
boot black remain.

## Performance — 74 FAIL

Measured (single instance, sparse screenshots, host loadavg
0.73–1.11, swap ~330–387MB, mildly contended): startup UI ≤3.18s,
timeline ≤4.15s, picture 4.15–5.35s; playback run 1 ~0.97× with
~1.0s lag and 0.81× first-cut interval, run 2 0.998× with ~0.55s
lag, no black frames; seek 1.3–3.2s (refutes coordinator
0.73–1.7s), scrub-bar click-seek inert/slow; idle RSS 726MB / PSS
558MB; WebKitWeb ~0.9 core during playback; default export ~13.1s,
byte-identical MD5, 409 frames.

Exact fixes to exceed 90: seek <300ms perceived (instant cached
frame + timecode, async refine, parallel deck seek, working scrub
click); startup picture <2s (first frame before proxy generation);
idle PSS <400MB (cap deck buffers, release pre-roll when paused);
play-start lag <200ms with no first-cut dip under load; export ≤8s
for this timeline.

## Final verdict

Round 5 fixed the round-4 blockers as user-visible behavior —
playback across cuts, pause hold, split duration, caption typing,
mask warning, Background fit — and added honest export presets and
cancel. It did **not** reach above 90 from any judge. The exact
next round should be: seek/startup/memory performance, deck-state
hygiene + split curve fidelity with tests, design type/preview/
jargon pass, and monitor mask preview + play-start lag. Do not
claim success until fresh judges all score above 90.
