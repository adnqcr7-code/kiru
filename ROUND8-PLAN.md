# KIRU Round 8 — prepared plan (not started)

Prepared 2026-12-03 while Adnan rests. Round 7 ended Design 91 / Code 91 /
Real-User 88 / Performance 78, and automatic rounds were paused pending a
choice: fix seek/scrub trust first, or make a larger performance-architecture
change. This plan removes that decision burden: the judges' own notes show a
full round of fixable work that needs no architecture call.

## Recommendation: seek/scrub trust first

- It is the Real-User judge's #1 blocker (88): seek click shows a stale
  picture 1.4–2.6s, drag-scrub picture does not follow (~3s after release),
  one black caption-on-black transient, frame-step drops clicks.
- The architecture targets (idle PSS <400MB, export ≤8s, startup <2s) were
  judged implausible on WebKitGTK + this 1.5-CPU host — and they are
  untested on Adnan's Dell Latitude 7400, which has real cores and possible
  hardware encode. Deciding an engine change from host numbers alone would
  be deciding on the wrong machine.

## Scope (in order)

1. **Seek/scrub picture follows the playhead**
   - Target frame visible in <~300ms after a seek click (round 7 median
     0.50s, Real-User stale picture up to 2.6s).
   - Drag-scrub picture updates during the drag, not ~3s after release.
   - Zero black transients in seek sequences, including caption-on-black.
   - Frame-step is 1:1 — no dropped clicks, no caption flicker.
   - Fix the intermittent black frame at the first cut (seen in 1 of 2
     Performance sessions).
2. **Code minors from the round 7 review**
   - Stuck cover on the seek-without-hold path.
   - waitPresented proof strength + rvfc cancellation.
   - Proxy follower `jobId: null` window; aspect validation at edit time,
     not only save/load.
   - Keep the legit-black hold trade-off explicit; do not regress the
     paused non-black hold.
3. **Design comfort quick wins (Design passed at 91, not comfortably)**
   - Preview dominance: collapsible/rail panels so preview exceeds ~53%
     width toward >60%.
   - Keyframe delete button visible without horizontal scroll; Motion
     graph not below the fold.
   - Filter swatches visibly different (labels currently do the work);
     DARK descriptor no longer truncates mid-word.
   - Plain-language pass on small type/jargon; conditional
     Background/Chroma/Mask headers.

## Explicitly out of scope for round 8

Engine change / monitor off WebKit, export segment cache or hardware
encode, true 9:16 export, Mac/Windows builds, pause-circle-prompt AI
layer, CorridorKey bundling (stays external-only/credited), video
generation. Each stays a separate decision for Adnan.

## Acceptance

- Same four judges, pass = strictly above 90, scores not inflated.
- Standard export invariant holds: 1280x720, 30fps, 409 frames, 13.633s.
- tsc clean; math and cargo test suites pass with no regressions.
- Screenshots reviewed before sending, with concrete visible differences
  spelled out in words.
- Honest limits stated plainly if Real-User or Performance still miss 90.

## The one reply needed

"Go" starts this round as scoped. Anything else — architecture change,
9:16 export, AI layer — replaces it only if Adnan names it.
