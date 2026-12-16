# KIRU Round 7 — Judges

Pass = strictly above 90/100. Scores not inflated. **Bar NOT reached:
Design and Code pass, Real-User and Performance fail.**

| Judge | Round 6 | Round 7 final | Verdict |
|---|---:|---:|---|
| Design | 88 | **91** | PASS |
| Code Reviewer | 91 | **91** | PASS |
| Real-User Tester | 90 | **88** | FAIL |
| Performance | 73 | **78** | FAIL |

Judging sequence: Design 90 FAIL and Code 90 FAIL on the first round-7
build; concrete blockers fixed; both re-judged on final build (91/91).
Real-User 87 FAIL on a build with paused black-monitor regression; fixed;
re-judged 88 FAIL. Performance judged once on final build, 78 FAIL.

## Design — 91 PASS (re-judge; first 90 FAIL)

Verified: Quick Start one line, Motion explainer shortened with keyframe
rows visible, Effects one-line intro with 4 filter cards fitting, status
basename, templates toggle unclipped, filter descriptors inside panel,
export dialog strength, fake tree -> chips, duplication deletions,
inspector defaults.
Remaining: preview ~53% width / panels ~40%; keyframed inspector graph
below fold and keyframe delete button hidden behind horizontal scroll;
filter swatches near-identical (labels do the work); DARK descriptor
truncates mid-word; Background/Chroma/Mask headers unconditional; small
type/jargon (Perf, TR, V1-V3); raw path in export field/status; TR row
mostly empty. Pass by a point, not comfortable.

## Code Reviewer — 91 PASS (re-judge; first 90 FAIL)

First-round majors fixed and verified: stale keep-outgoing cover (now
bound to deck+clip+key, superseded/cleared on swap/seek/undo/redo/project)
and partial proxy files (atomic .part+rename, claim/dedup). Moderates
fixed: startPlayback standby gate, standby-release re-arm, corrective-seek
re-arm, proxy refresh guard, paused strict presentation, undo/redo deck
cleanup, aspect round-trip, gblur post-scale. Real-User black-monitor
fixes verified in code (waitPresented callback arming, verified non-black
hold/cover clearing, idle release target/clock). Math tests rerun by judge:
259 passed.
Remaining: stuck cover on seek-without-hold path (moderate); legit-black
paused frame keeps previous hold frame (deliberate trade-off); waitPresented
proof weaker than claimed + rvfc not cancelled; proxy follower jobId:null
window; aspect validation only at save/load; standby gate bypass via
ensure on edit while playing.

## Real-User Tester — 88 FAIL (re-judge; first 87 FAIL)

Operated the app under Xvfb (not a real display), 55 screenshots read,
load 1.83->0.48. Verified fixed: startup picture+caption stay paused
through 18s (byte-identical shots, no 8s blackout), templates readable,
hover popup clears, caption fast typing 24/24, split/undo/redo clean,
export overwrite confirm with dummy file untouched, play across cuts
without stale picture.
Blockers: seek click stale picture 1.4-2.6s; drag-scrub picture does not
follow (~3s after release); one black caption-on-black transient in a
seek sequence; frame-step drops clicks and caption flickers; DARK filter
click no visible paused-preview change, thumbnails near-identical;
startup picture ~4.6s, caption ~6.4s; playback slightly under real-time
under load.

## Performance — 78 FAIL (round 6: 73)

Measured by judge, one instance, load 0.5-2.7, ranges/medians:
- Startup picture app-only ~2.8-3.9s median ~3.5s (target <2s, r6
  4.6-5.2s) improved ~30%.
- Idle PSS 573-576MB settled (target <400MB, r6 558-602MB) no improvement;
  WebKitWeb 451-467MB; after seeks 728-730MB, no release reproduced.
- Playback 0.97-1.0x steady (target met); black monitor ~0.1s at first
  cut in 1/2 sessions plus freeze.
- Play-start 0.45/0.59s (target <200ms, r6 0.4-0.9s) improved.
- Seek median 0.50s range 0.28-0.68s (target <300ms, r6 0.4-2.1s)
  improved; settle 1.3-1.8s.
- Export median 12.32s batch incl. start (target <=8s, r6 11.4-13.8s)
  no improvement; correctness 409f/13.633s, identical MD5 x3.
Architectural assessment by judge: PSS <400MB, export <=8s single-pass,
and startup <2s are implausible on WebKitGTK + 1.5-CPU share without
engine change / segment cache / hardware encode / cached first frame.
Scored against the bar as set regardless.

## What would exceed 90 overall

- Seek/scrub picture <~300ms following playhead/drag, zero black
  transients, frame-step 1:1 (Real-User + Performance).
- Memory: demonstrable settled PSS fall after seeks/idle; realistically
  revised target for WebKitGTK or monitor off WebKit.
- Export: segment/render cache or hardware encode; single-pass software
  will not reach 8s on this host.
- Startup: cached first-frame image in boot shell, lazy panels.
- Design comfort: preview >60% width, keyframe rows fit, swatch
  differentiation, plain-language pass.
