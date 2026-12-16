# KIRU Round 10 — AI-power team A: LOCAL MCP 1.3.0 (NOT pushed/deployed)

Answer to Adnan's question: the Round 9 / explorer teams *found* the ways to
make the AI powerful and proved prototypes; this round **built them into the
local MCP** as real tools. Local MCP: 29 → **41 tools**, version 1.2.0 →
**1.3.0**. New module `kiru-app/mcp/kiru_ai_power.py` (pure deterministic plan
builders), wired in `kiru_mcp.py` with the existing dry-run diff / checkpoint /
undo machinery (plan-first, `apply=true` to commit). No video generation,
measured vs heuristic labelled, unknowns stay unknown.

## Built + proven (all 8 items)

1. **Beat-Locked Velocity Presets** — `kiru_beat_velocity`
   Shapes whip-in / impact-freeze / slow-mo-glide / s-curve-exit as speed
   keyframes between supplied/measured beats. Profile designed in output
   time, normalised so duration is preserved, beat keyframes Newton-adjusted
   against the engine integrator. Fixture (8s clip, beats 2/4/6):
   max beat error **1.2–3.9 ms** (bar: 1 frame = 33 ms), duration after
   7.999–8.002 s, verified through `apply_edit_plan` + `clip_duration`.
   Plan ≈2.2 KB. Scale punch not included (static field; labelled).
2. **Honest Extend** — `kiru_honest_extend`
   borrow-frames (real unused source, exact trim), speed-ease-tail
   (labelled TIME-STRETCH, tail speed bisected against engine integrator,
   achieved duration exact in test), freeze+zoom (**plan-only**, no freeze
   field in model — refused apply, not faked). `generatedFrames: 0` always.
3. **Shot-Match Colour** — `kiru_shot_match`
   Deterministic patch from measured `meanRgb` (storyboard stats), coordinate
   search minimising simulated ΔE76 under the preview CSS mapping
   (brightness/contrast/saturate/hue-rotate from types.ts); 0-patch is a
   candidate so it can never make ΔE worse. Fixture: ΔE **7.941 → 0.178**.
   Contrast held at 0 unless measured contrast stats supplied (unknown ≠
   guessed). Export eq may differ slightly — labelled.
4. **Caption Beat-Highlight** — `kiru_caption_beat_highlight`
   Word timings snapped to measured beats (snap window 120 ms; snapped words
   land exactly on the beat, error 0 ms in fixture, asserted ≤40 ms),
   unsnapped words labelled. Style presets lime-pop / white-bold /
   amber-pulse. **Model limit labelled:** per-word highlight keyframes don't
   exist in the caption model yet; applyable part today = word cues +
   captionAnim, highlight timings returned as plan for the animator tier.
5. **Edit Recipes** — `kiru_edit_recipe` export/import
   Curve + look + caption + beatShapes as shareable JSON, hard cap 5 KB
   (fixture **369 B**). Round-trip test: export → import onto a wiped clip →
   re-export **identical JSON** (number normalisation included).
6. **Effect schema tools** — `kiru_list_effects` (1.8 KB) /
   `kiru_effect_schema` (~1.2 KB) / `kiru_apply_effects`
   10-effect catalogue (7 clip-model applyable: colour-grade, overlay,
   transform, transition-in, caption-style, speed, volume; 3 shader-prototype:
   glitch, rgb-split, glow). Out-of-range values rejected with the legal
   range in the error (asserted: `amount=9 … legal range 0..0.12uv`).
   Shader effects validate but refuse apply honestly until preview/export
   parity is proven — no faking.
7. **Motion presets** — `kiru_list_motion_presets` /
   `kiru_apply_easing_preset`
   Named feels with true cubic-bezier values (Overshoot [0.34,1.56,0.64,1],
   Anticipation [0.55,-0.45,0.75,0.9], Fast-Out Snap, S-Curve, Smooth,
   Linear). Checked types.ts: GUI keyframe is still one quadratic point,
   cy 0..1 — so Overshoot/Anticipation **cannot render exactly yet**;
   applying writes the closest quadratic (grid-fit) and reports max curve
   error + honest label. Cubic values are the preset for the model tier.
8. **Effect graph** — `kiru_get_effect_graph` (~1.0 KB) /
   `kiru_plan_effect_graph`
   Stack ⇄ graph duality: clip → grade → overlay → transform → caption →
   transition → output as nodes/edges JSON. Validated plan ops: bypass,
   setParam (schema-checked, legal range in errors), addNode.
   **Reorder honestly refused** — pipeline order is fixed by the clip model.

## Tests (only what ran)
- `npm run test:mcp` — **49 tests OK, 1 skipped** (35 existing +
  14 new `test_round10_ai_power.py` covering every item above, incl.
  tool-surface registration + dry-run through the real handler).
- Measured: velocity beat error ≤3.9 ms, duration preserved ±2 ms;
  recipe 369 B; list_effects 1,795 B; schema 1,191 B; graph 996 B;
  shot-match ΔE 7.941 → 0.178 on fixture.

## Limits / what remains
- Beats are supplied/measured by caller (bundle `audio.beatMarkersSec`);
  velocity tool does not run audio analysis itself.
- Caption per-word highlight, freeze-frame, cubic-bezier easing,
  per-property (Scale/Opacity) keyframes, graph reorder, and shader-effect
  apply are all **model/engine tier** — plans and schemas are ready and
  labelled, rendering support is the next build (GUI/engine team).
- Shot-match matches mean colour only; not a semantic grade.
- Remote MCP (`vercel-mcp/`) not touched by this team; live remote is still
  1.1.0, local is now 1.3.0. Nothing pushed/deployed — Adnan's go needed.
