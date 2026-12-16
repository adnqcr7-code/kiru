# KIRU Round 9 — AI-editor techniques (local + remote MCP 1.2.0, NOT deployed/pushed)

Surfaces: `kiru-app/mcp/` (Python, now **29 tools**) + `vercel-mcp/` (TS, 25 tools,
stateless/bearer unchanged). Shared logic mirrored in both languages.
Research folded in: `ROUND9-RESEARCH.md` §2 friction + §3 inventions;
Descript shorten-word-gaps/filler review, Opus hook/flow ranking honesty,
CapCut beat/punch-in patterns. No copied code/branding, no video generation.

## Built + proven

### 1. Token-Budgeted Editing (research invention #2, friction #3/#5/#10)
- **Response dedupe (local):** payload sent once in `structuredContent`;
  `content[0].text` is a one-line summary. Was full JSON duplicated (~2× wire).
  Test asserts wire < 1.25× payload and summary text < 200B.
- **Summary-by-default bundle (both):** default detail `standard`→`summary`.
  Measured on 60-cue/60s fixture: **11,797B vs 50,290B = 77% smaller**.
- **Compact highlights evidence (both):** hook/pacing/opening/ending only;
  `responseMode:"full"` restores everything. Measured **8,933B vs 37,903B = 76% smaller**.
- **Tiny empty results:** tighten with <2 cues / no qualifying pause returns
  <300B note instead of an error/5KB payload (asserted).
- Not done: plain-seconds time objects, per-op schema, tools/list diet
  (ranked below).

### 2. kiru_create_project (local; research friction #1)
Outside AI can now start blank: creates+opens empty project JSON inside a
root, refuses overwrite without `overwrite=true`, aspect validated.
Remote already had it. Local tool count 28→29.

### 3. Hook audit — first 3 seconds (both, in editingEvidence + summary)
Measured components, each traceable: startsFast (dead-air lead-in),
speechDensity, hookLanguage (question/hook-word/number), energyPeak,
visualChange → transparent 0–100 heuristic, labelled *not a view/quality
prediction*. Emits concrete fixes (trim-lead-in with suggested start,
tighten-opening). Fixture: 1.2s dead-air opening scores 61 with trim fix;
strong opening ≥85.

### 4. Pacing audit (both, in editingEvidence + summary)
Words/min overall + per-10s windows, speech/pause ratio, longest pause,
cuts/min, caption readability violations (>20 chars/sec or <0.8s cue,
broadcast guidance). All measured, no semantic claims.

### 5. Dead-air removal v2 — kiru_tighten_pauses (both)
Descript-style: `targetGapSec` shortens gaps *to* a breath (0.2s) instead
of deleting; `removeFillers` cuts um/uh only from word timestamps or
whole-cue fillers (embedded fillers without timings are never guessed —
asserted); supplied/measured silence gaps confirm transcript gaps
(`audioSilenceConfirmed`). Fixture: 1.9s gap → 1.7s removed keeping 0.2s
breath + 0.3s filler = 2.0s removed, keep-ranges verified. A1-desync
refusal preserved.

### 6. Beat-locked cut plan (both, kiru_suggest_beat_cuts mode=cuts/both)
Old code returned individual suggestions (offsets shift after each split).
Now `cutPlan` chains speech-checked splits with explicit idA/idB so each
next split targets the right-hand piece at a recalculated offset; beats
<0.4s from a previous cut are skipped+reported. Dry-run included.
Proven: beats 2/2.2/5/7.5 on 10s clip → 3 cuts applied, clip starts
exactly [0, 2, 5, 7.5], total duration preserved.

### 7. Punch-in zoom plan (both, in kiru_suggest_highlights)
Top highlight gets `punchInPlan`: split at highlight start + scale 118%
patch on the emphasis piece (pattern-interrupt). Refused (null) within
0.8s of a clip edge. Proven applied: 2 clips, second scaleX=118.
Note: keyframes only carry x/y, so this is a hard punch, not animated zoom.

## Tests (only what ran)
- Local: `npm run test:mcp` — **35 tests OK** (27 existing + 8 new
  `test_round9_techniques.py`), 1 skipped (pre-existing opt-in).
- Remote: `npm test` — **20/20 pass** (13 existing + 7 new
  `round9-techniques.test.ts`); typecheck clean. One existing test updated
  to request `detail:"standard"` explicitly (it relied on the fat default).
- Version bumped 1.1.0→1.2.0 both packages. **Not deployed, not pushed.**

## Limits / honest notes
- Hook/pacing scores are deterministic heuristics on supplied/measured
  signals; no view prediction, no semantic judgment, unknowns stay labelled.
- Filler cutting needs word timestamps (local Whisper) or whole-cue fillers.
- Punch-in is split+static scale; animated scale keyframes don't exist in
  the clip model yet (GUI/engine change, other team).
- Beat plan trusts supplied/measured beat markers; speech check is
  transcript-based only.
- Dedupe: clients that only read `content[0].text` now get a summary line
  and must read `structuredContent` (standard MCP). Flagged for Adnan.

## Next builds, ranked
1. **Beat-Locked Velocity Presets** (research #1): speed-keyframe shapes
   between beats (Whip-In/Impact Freeze/Glide) on top of the new cutPlan;
   needs speed-keyframe slicing proof at beat boundaries.
2. **Plain-seconds compact mode + per-op schema + tools/list diet**
   (friction #4/#6/#8): remaining ~half of the 45KB session tax.
3. **Caption Beat-Highlight** (research #5): word-highlight timing snapped
   to measured beats; needs caption anim model support.
4. **Honest Extend** (research #4): speed-ease/freeze tail to reach next
   beat, labelled time-stretch.
5. **Shot-Match Colour** (research #6): deterministic eq patch from
   storyboard colour measurements, ΔE-reported.
