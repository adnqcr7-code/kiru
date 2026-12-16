# KIRU Round 10 — AI-power techniques, remote MCP mirror (1.3.0, NOT deployed/pushed)

Surface: `vercel-mcp/` only (stateless, bearer-locked, no media/render;
plans/evidence from supplied measurements + project JSON). New module
`lib/techniques.ts`; 8 new tools (25 → **33**); version 1.2.0 → **1.3.0**.
All plan tools follow the existing pattern: dry-run diff by default,
`apply=true` commits into a new stateToken, checkpoint/undo unchanged.

## Built + proven

### 1. Beat-Locked Velocity Presets — `kiru_beat_plan {mode:"velocity"}`
Named shapes (whip-in / impact-freeze / slow-mo-glide / s-curve-exit,
per-segment `shapes` cycled, `intensity` 0.25–1.5) between supplied beats
inside a clip. Source allocated per segment ∝ output duration; a scale
factor per segment is bisection-solved against the real speed-integration
model (`outputTimeForSource`), so segment boundaries land back on beats
with total duration + source consumption preserved. Boundary speed
discontinuities use 2ms-offset points so segments don't overwrite each
other (first version had 1619ms beat error from exactly that; fixed).
Response: segments, achieved boundaries, `maxBeatErrorMs`, skipped beats,
speech-overlap warning when transcript supplied. No beats inside = tiny
honest no-plan. Speed only — scale keyframes don't exist in the model.
Proof: 4 segments on beats 2.5/5/7.5, error ≤34ms asserted (5ms in MCP
smoke), applied total duration preserved, speeds actually ramp.

### 2. Honest Extend — `kiru_beat_plan {mode:"extend"}`
Target by `extendBySec` / `targetEndSec` / next supplied beat.
- **borrow**: extends `trimOut` into real source frames (verified against
  bin duration metadata; refuses with available-seconds when short).
- **speed-ease**: tail speed eased down, end-speed bisection-solved to hit
  the target duration; labelled time-stretch with stretch %; refuses past
  the 0.25x floor with `maxExtendBySec`, and refuses to overwrite existing
  speed keyframes.
- **freeze-zoom**: **infeasible remotely** — no freeze field in the project
  model; returns labelled no-plan, never faked.
Proof: borrow 5.0→5.8s exact; speed-ease 5.0→5.4s within 0.02s; freeze and
too-far cases refused with reasons.

### 3. Shot-Match Colour — `kiru_shot_match`
Supplied measured stats only (`brightness/contrast/saturation` 0..1,
`meanRgb`/`dominantColor`). Deterministic `col*` patch (exposure/contrast/
saturation from unit deltas, temp/tint from mean-colour warmth/green
balance), relative to the clip's current values, clamped ±100 with
clamped fields reported, `strength` 0..1. ΔE = CIE76 on supplied mean
colours; predicted ΔE from an explicitly-labelled approximate col* model
(positive temp assumed warmer) — not a render. No comparable stats = no
invented match. Proof: patch direction/values asserted; synthetic pair
ΔE 45.2 → 31.2 predicted (smoke) and predicted < before in tests.

### 4. Caption Beat-Highlight — `kiru_caption_beat_highlight`
Word timings + supplied beats → word-at-a-time pop cues per clip
(clip-output seconds), highlight starts snapped to nearest beat within
`toleranceMs` (default 80), otherwise measured word starts kept.
Compact response: counts/snapped %/skipped; per-word highlights only in
`responseMode:"full"`. No word timings = refused, never estimated.
Limit labelled: per-word highlight colour is not a clip-model field, so
this uses kinetic word cues the existing renderer can show.
Proof: "pop" at 1.96 snapped to beat 2.0 (Δ40ms), applied cues exact.

### 5. Edit Recipes — `kiru_recipe {action: validate|export|apply-plan}`
Shareable JSON `{kiruRecipe:1, name, look?, motion?, caption?,
beatShape?}` (<5KB warned). Validate: strict ranges/choices with teaching
errors, unknown fields stripped + warned (forward-compat), exact bézier
kept with approximation warning. Export: extract look+caption from a clip
(motion/beat not extracted — clip-specific, labelled). Apply-plan:
look/caption patch per clip (transition skipped on first clip), easing
preset via motion keyframes, beat shape via velocity plan only when beats
supplied (skipped + noted otherwise). Dry-run diff included.
Proof: export → validate → apply round-trip reproduces filter/grade/
caption on another clip; invalid recipes rejected.

### 6. Effect schema — `kiru_list_effects` / `kiru_effect_schema` / `kiru_apply_effects`
One catalogue drives discovery, validation, presets (gl-transitions/OFX
lesson). 15 effects: filter, grade, anime-grade (labelled approximation),
overlay, transform, speed, caption-style, chroma-key, mask, transition —
all applyable onto real clip fields — plus glitch / rgb-split / glow /
zoom-blur / film-grain listed `applyable:false` (Effects Lab shader
prototype, no clip-model field; applying one returns a teaching error
naming nearest applyable options). Params typed/ranged/defaulted with
hints; out-of-range/unknown-param errors name the legal range/params.
Stack ≤20, later entries overwriting fields are warned. List response
2,299B wire; single schema 586B.
Proof: stack+transition applies; contrast 500, glitch, and bogus param
all rejected with teaching errors (also verified over MCP surface).

### 7. Motion easing presets — `kiru_motion_easing {action: catalogue|apply-plan}`
Catalogue: linear/smooth/ease-in/ease-out/fast-out-snap/s-curve/overshoot
[0.34,1.56,0.64,1]/anticipation [0.36,-0.28,0.64,1], each with use-case,
exact cubic points, eased samples at 10/25/50/75%, nearest model easing,
`representableExactly` flag. Apply-plan eases motion or speed keyframes
(all or one segment) by preset name: `mode:"model"` stores nearest
built-in easing; `mode:"custom-quadratic"` stores cx,cy approximation
(motion only). Overshoot/anticipation labelled: model cannot store cubic
y outside [0,1] exactly yet; exact points stay in response/recipe.
No keyframes = honest no-plan. Proof: overshoot samples >1, anticipation
<0 at 15% time, applied easing + model-limit note asserted.

### Token diet (offsets the new tools)
- **Response dedupe mirrored from local Round 9:** compact responses send
  payload once in `structuredContent`; `content[0].text` is a ≤~190B
  summary line. Full JSON text only with `responseMode:"full"`.
  ⚠️ Text-only clients must read `structuredContent` (same flag as local).
- Shared arg descriptions shortened (repeated in every tool schema).
- Measured wire bytes (JSON-RPC over `handleRequest`, before → after):

  | Call | Before (1.2.0) | After (1.3.0) |
  |---|---:|---:|
  | tools/list | 34,428B / 25 tools | 43,128B / 33 tools (+8,700B ≈ 1.1KB/tool) |
  | kiru_status | 4,051B (1,890B ×2 duplicated) | 2,359B (56B text + 2,186B structured) |
  | kiru_create_project | 2,088B | 1,126B |
  | kiru_get_timeline (empty) | 1,598B | 869B |
  | kiru_list_effects | — | 2,299B |
  | kiru_effect_schema | — | 586B |
  | kiru_motion_easing catalogue | — | 1,835B |

  tools/list grows once per session; every compact response roughly
  halves, so a typical multi-call session nets smaller despite 8 tools.

## Tests (only what ran)
- `npm run typecheck` — clean.
- `npm test` — **29/29 pass** (20 existing + 9 new
  `tests/round10-techniques.test.ts`; existing tool-count asserts updated
  25 → 33).
- MCP-surface smoke via `handleRequest`: open → velocity apply
  (maxBeatErrorMs 5) → shot-match ΔE → teaching error → recipe validate →
  easing apply-plan → caption snap. All behaved as reported above.
- **Not deployed, not pushed.** Live remote is still 1.1.0 until Adnan's go
  (1.2.0 also undeployed).

## Limits / infeasible, not faked
- Freeze-zoom extend, shader effects (glitch/glow/…), per-word caption
  highlight colour, exact cubic-bézier overshoot/anticipation, and
  scale/opacity keyframes are **not representable in the clip model**;
  each returns a labelled refusal/approximation instead of a fake plan.
- Shot-match ΔE prediction is a model approximation; temp sign convention
  assumed. Verify with local before/after sheets.
- Beat/word/colour inputs are supplied measurements; remote measures
  nothing. Velocity over speech distorts voice (warned when transcript
  supplied).
- Dedupe: text-only MCP clients get a summary line and must read
  `structuredContent` in compact mode.

## Next, ranked
1. Model tier (local+remote together): cubic-bézier segment easing +
   per-property scale/opacity/rotation keyframes — unlocks exact
   overshoot, punch-in ramps, velocity scale pairing.
2. Shader-effect clip fields + schema→filtergraph compiler so
   glitch/glow/rgb-split become applyable with export parity proof.
3. Freeze field in clip model → honest-extend freeze-zoom becomes real.
4. tools/list diet round 2: per-op schema / help tool (research friction).
