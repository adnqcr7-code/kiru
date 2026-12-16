# KIRU Explorer Team 2 — Keyframes & Motion Graphics

Date: 2026-12-16. Prototype: `explorers/motion/index.html` (standalone, no build).
Screenshot: `~/workspace/your_files/kiru-explorer-motion.png` (read + iterated, see §4).
No kiru-app files edited, nothing pushed/deployed. Clean-room inspiration only —
no code/branding/assets copied from any app below.

## 1. Apps studied

| App | What it is | Licence | Motion model worth studying |
|---|---|---|---|
| **Friction** (enve fork, v1.0 Nov 2026) | Closest open AE alternative for 2D motion graphics; C++/Qt/Skia/FFmpeg | GPL-3.0-only | Graph editor for curves/easing; ECMAScript **expressions** on parameters+effects with editor/autocomplete/reusable functions; shape+text animation, path effects, shader effects; animated SVG/SMIL export instead of Lottie [F1][F2][F3] |
| **Synfig Studio** | 2D vector tweening, bones, 50+ layer types | GPL-3.0 (headers GPL-2.0-or-later) | **Waypoints** per parameter + interpolation types (TCB/ease/linear/constant); Graphs panel with editable curves since 1.4; **converters** = math nodes driving values (procedural rigs without code); parameters linkable to each other [S1][S2] |
| **OpenToonz** | Studio 2D animation (Ghibli lineage), xsheet + timeline | BSD-3-Clause (permissive!) | **Function Editor**: spreadsheet AND graph view of every animated value; per-segment interpolation Linear / Speed In-Out (draggable slope handles) / Ease In-Out (accel–constant–decel sections in frames) / **Expression** (formula) / **Step** (hold N frames — anime "on twos") [O1][O2] |
| **Glaxnimate** (KDE, 0.6.0 Mar 2026) | Vector animation centred on Lottie | GPL-3.0-or-later | Property keyframes (pos/rot/scale/opacity/shape) with configurable easing; precompositions, time stretching, motion along path, shape modifiers, scripting; exports Lottie/animated SVG/WebP/GIF, even reads .aep shape/text/precomp (effects/expressions don't carry) [G1][G2][G3] |
| **Lottie / dotLottie** | Open JSON animation format + spec (Linux Foundation community) | Open spec; players vary | Keyframe = `{t, s, h(hold), o/i easing handles}`; easing is **cubic-bézier (0,0)→(1,1)**, x=time clamped 0–1, **y may overshoot**; per-dimension easing; spatial tangents for position paths [L1][L2]. dotLottie packages animations+assets+themes+state machines in one zip [L3] |
| **Rive** | Interactive animation platform | Runtimes MIT; **editor proprietary SaaS**, .riv proprietary binary | State machines + data binding (animation reacts to app data), bones/IK/meshes, nested artboards; lesson = motion as a *system with inputs*, not a clip. Don't adopt format; steal the input-driven idea for beat/data-driven edits [R1][R2] |
| **Cavalry** (closed, Canva) | Procedural motion design | Proprietary — UX study only | **Duplicator** (one shape → grid/linear/radial/path copies, index stagger), **Falloffs** (spatial field modulates scale/opacity/colour), behaviours: Oscillator/Stagger/Noise/Random/Frame/Modulate, Rig/Value/Null controls driving whole scenes [C1][C2] |
| **Alight Motion** (closed) | Mobile AE; the anime-edit language | Proprietary — UX study only | Named easing feels (Fast-Out Snap, Anticipation, S-Curve, Overshoot), copy/paste curve separately from values, velocity 250–400% bursts / 25–50% glides / 1–2f impact freeze, parenting+nulls+pivot points, XML preset economy [A1][A2][A3] (also ROUND9-RESEARCH §Alight) |

Licence takeaway: everything except OpenToonz (BSD) and Rive runtimes (MIT) is
GPL — **inspiration + clean-room reimplementation only** for KIRU. The Lottie
*format spec* is the one safely adoptable standard (it's a spec, and Glaxnimate/
Synfig both export it).

## 2. Steal list, ranked (KIRU should steal X because Y, fits stack by Z, effort, proof)

1. **Cubic-bézier segment easing with y outside [0,1]** (Lottie/Alight/Friction).
   Because Overshoot + Anticipation — the two most anime feels — are literally
   impossible in KIRU today (see bug B1). Fits: replace/augment `cx,cy` quadratic
   with `bezier:[x1,y1,x2,y2]` on the segment-start keyframe, same phase-slice
   contract, Rust export mirrors the solver. Effort **M**. Proof: prototype §4
   (ease(0.7, overshoot)>1, ease(0.25, anticipation)<0 asserted); integration
   proof = preview/export frame match at overshoot peak.
2. **Per-property keyframe lanes: Scale, Opacity, Rotation** (ref1, Glaxnimate,
   Friction). Because KIRU keyframes are x/y-only; scale is a static clip field,
   so punch-ins/zoom ramps can't be keyframed (bug B2) — the #1 anime move.
   Fits: `Keyframe` gains optional `scale/opacity/rotation`, absent = static
   field (back-compat like phase fields). Effort **M**. Proof: punch-in fixture
   exports exact frames; old projects load unchanged.
3. **Named easing presets with mini-curve previews + copy-curve** (Alight/CapCut).
   Because starters pick feels, not maths; KIRU's Linear/Ease In/Fast Start names
   teach nothing. Fits: preset table = name + cubic points + use-case line;
   copy easing separately from values. Effort **S**. Proof: prototype preset
   cards; usability = starter applies Overshoot in ≤2 clicks.
4. **Beat-locked velocity shapes on the graph** (Alight + research invention #1).
   Because velocity editing IS anime editing and KIRU already detects beats in
   MCP but shows none in GUI. Fits: beat markers on ruler + snap; per-beat-segment
   shape strip (Whip-In/Impact Freeze/Slow-Mo Glide/S-Curve Exit) writing
   speed+scale keyframes with paired easing across cuts + mirror-pad. Effort **L**.
   Proof: keyframes within 1 frame of detected beats on fixture song.
5. **Safe expression subset, not a JS engine** (Friction ECMAScript, Synfig
   converters, OpenToonz Expression). Because full expressions = security +
   determinism risk in an MCP-driven editor; a *closed vocabulary* —
   `wiggle(freq,amp,seed)`, `beatPulse(strength)`, `loopOut()`, `stagger(index,delay)`,
   `follow(clipId,prop,delay)` — is deterministic, serialisable, AI-authorable.
   Fits: expression = `{fn, args}` JSON on a property, evaluated identically in
   TS preview + Rust export; seed required (no unseeded random). Effort **M**.
   Proof: same project renders identical frames twice; expression round-trips JSON.
6. **Parenting + nulls + pivot points** (Alight/AE/Friction). Because coordinated
   motion (caption+overlay+clip move together, head-bop rigs) currently means
   duplicating keyframes. Fits: `parentId` on clip/title/overlay + null track
   type; transform compose parent∘child in preview/export; pivot = anchor %.
   Effort **M/L**. Proof: parent scale keyframe moves child exactly; cycle rejected.
7. **Procedural stagger/falloff for titles & overlays** (Cavalry). Because
   kinetic captions/word pops are per-word manual labour today. Fits: text
   animator = per-word/letter stagger delay + falloff curve over index, driven
   by one easing preset; deterministic from caption word timings. Effort **M**.
   Proof: prototype stagger strip (one curve, 12 copies); caption fixture pops
   land within 40ms of beats.
8. **Shareable motion presets as readable JSON** (Alight XML economy, dotLottie
   packaging, research invention #7). Because presets are how motion communities
   spread; KIRU project JSON already fits. Preset = `{name, easing, keyframes[],
   property, beatShape?}` <5KB, import/export, AI-authorable. Effort **S**.
   Proof: prototype Copy-preset-JSON; round-trip test export→wipe→import→same diff.
9. **Step/hold interpolation + "on twos"** (OpenToonz Step, Lottie `h`). Because
   anime timing is stepped, not smooth; impact freeze = hold. Fits: `hold:true`
   on keyframe / step N frames. Effort **S**. Proof: stepped export frame-diff.
10. **Function-editor spreadsheet view** (OpenToonz). Because precise numeric
    editing + AI diffs need a table, not only curves. Fits: toggle lanes⇄table
    (t, property, value, easing) — also the exact shape MCP returns. Effort **S/M**.
    Proof: edit cell → curve + preview update; table JSON = MCP payload.
11. **Shape layers + text animators** (Friction/Glaxnimate/AE). Because titles
    today are caption text; shape+trim-path+per-letter animators are the AE
    starter expectation. Effort **L** — later, after 1–3. Proof: animated
    lower-third fixture, no footage needed.
12. **Lottie import/export for motion presets** (Glaxnimate/Synfig). Because it's
    the open interchange format; KIRU presets become usable everywhere and the
    community's Lottie icons/logos drop into edits. Effort **M**. Proof: export
    Overshoot preset → plays in a Lottie player; import a Glaxnimate file as overlay.

## 3. Expressions & presets as MCP tools (AI-authorable motion)

The MCP angle is KIRU's unfair advantage — no app above lets an AI author motion
by name. Proposed tools (dry-run diff + checkpoint like existing plans):

- `kiru_apply_easing_preset {clipId, property, preset:"overshoot"|"anticipation"|"fast-out-snap"|"s-curve", segment?}`
  → writes cubic points; response = 1-line summary + diff. (~200B, token-cheap.)
- `kiru_set_keyframes {clipId, property:"scale|opacity|position|rotation", keyframes:[{t,v,easing?}]}`
  → validated ranges, phase-slice preserved on split.
- `kiru_beat_velocity {clipId, shape:"whip-in|impact-freeze|slow-mo-glide|s-curve-exit", beats:"auto"}`
  → measured beats in, speed+scale keyframes out, reasons printed (beat times).
- `kiru_add_expression {target, fn:"wiggle|beatPulse|loopOut|stagger|follow", args:{...seed required}}`
  → closed vocabulary only; unknown fn = teaching error listing allowed fns.
- `kiru_motion_preset {action:"export|import|list", preset:{...}}` → <5KB JSON
  recipes; AI can author a preset once, user reuses forever.
- `kiru_parent {childId, parentId|null}` + `kiru_add_null {}` for rigs.
- `kiru_text_animator {captionTrack, unit:"word|letter", staggerMs, preset, falloff}`
  → kinetic captions from word timings + measured beats.

Design rules: every tool deterministic (seeded), summary-by-default responses,
preset names are the API (cheap models pick "overshoot", not bézier maths),
measured beats labelled as measurements, heuristics never sold as quality.

## 4. Prototype proof — `explorers/motion/index.html`

Standalone HTML/canvas, Apple×lime (frosted panels, SF stack, lime #c6f24e,
rounded pills). Open the file in any browser; no build, no assets.

Working, verified by Playwright (Chromium) + screenshot read:
- **Named presets** Fast-Out Snap / Overshoot / Anticipation / S-Curve / Smooth /
  Linear, each with a live mini-curve preview; click applies to the segment.
- **Graph editor**: lime easing curve + faint property-value curve, two draggable
  cubic handles (y range −0.45…1.75 so overshoot/anticipation handles stay
  on-canvas), playhead dot. Drag verified: handle moved → "Custom 0.25, 1.25, 0.64, 1.00".
- **Keyframe lanes** Scale / Opacity / Position X with lime diamonds + playhead;
  click lane selects property shown in graph.
- **Live preview**: clip card transforms (scale/opacity/position) from the same
  easing solver; transport play + scrub; readouts at playhead (0.62s → Scale 123%,
  Opacity 100%, PosX 10.2% under Overshoot).
- **Procedural layer**: beat-pulse toggle (measured-beat idea, deterministic
  decay) + stagger/falloff strip (one curve, 12 copies) with the expression shown.
- **Preset JSON** export/copy — the exact shape proposed for MCP in §3.
- **Self-test** (`?test=1`): asserts ease endpoints, overshoot>1, anticipation<0,
  opacity endpoint — **TEST-PASS**, zero page errors.

Bugs found in my own prototype by reading the first screenshot, fixed + re-shot:
canvas CSS aspect squashed handles into ellipses; Overshoot handle (y=1.56) was
off-canvas; beat strip showed 8 cells for 4 beats; JSON block clipped. Final
screenshot is the fixed version.

Limits: CSS-drawn placeholder clip (not real footage/Tauri), one shared easing
per segment across properties (real KIRU needs per-segment-per-property), lanes
select but diamonds don't drag yet, no export — proves interaction + maths,
not FFmpeg parity or Dell/WebKitGTK performance.

## 5. KIRU bugs/gaps spotted (document only — bug team owns fixes)

- **B1 (capability bug): Overshoot/Anticipation impossible.**
  `kiru-app/src/types.ts:27-31` Keyframe easing is one quadratic control point
  `cx,cy` with cy documented 0..1; `evalEasing` (types.ts:456) therefore can't
  exceed [0,1] progress. Repro: set custom cy=1.56 in project JSON → curve still
  can't overshoot like Alight/Lottie (y unclamped there [L1]). Fix = steal #1.
- **B2 (capability bug): Scale/Opacity/Rotation not keyframeable.**
  Keyframe = `{t,x,y}` only (types.ts:27); scaleX/scaleY/rotation are static
  clip fields (types.ts:304-306), rotation preview-only. Punch-in zooms and
  fade ramps can't be keyframed; MCP punch-in plan (round 9 AI team) had to use
  hard split+scale for the same reason. Fix = steal #2.
- **B3: Speed keyframes have no custom easing** (`SPEED_EASING_PRESETS` reuses
  the six, types.ts:449) — velocity curves, the core anime technique, are the
  least expressive curves in the app. Fix with #1+#4.
- **B4: Preset names teach nothing** — Linear/Ease In/Ease Out/Smooth/Fast
  Start/Slow End (types.ts:439) vs Alight's feel-names with use-cases. Fix = #3.
- No crash/regression bugs found in motion code by inspection; phase-slice
  split contract (types.ts:34-46) is well documented — keep it when adding cubic.

## Sources
[F1] https://friction.graphics/documentation/faq.html
[F2] https://www.linuxlinks.com/friction-motion-graphics-software-vector-raster-animations/
[F3] https://pullthisrepo.com/repos/free-after-effects-alternatives
[S1] https://keenverdict.com/review/synfig-studio
[S2] https://www.animux.org/guide/software/synfig
[O1] https://www.numberanalytics.com/blog/opentoonz-tutorial-for-animation
[O2] https://opentoonz.github.io/e/
[G1] https://www.linuxlinks.com/glaxnimate-simple-fast-vector-graphics-animation/
[G2] https://en.wikipedia.org/wiki/Glaxnimate
[G3] https://stoprenting.dev/alternatives/glaxnimate/
[L1] https://lottie.github.io/lottie-spec/1.0/specs/properties/
[L2] https://fileformats.org/image/vector/lottie/animation/
[L3] https://www.dotlottie.io/llms-full.txt
[R1] https://charmotion.app/guides/what-is-rive
[R2] https://rive.app/use-cases/character-animation
[C1] https://www.usefulusability.com/tools/cavalry/
[C2] https://zuhuri.com/learn/stories/cavalry-guide/
[A1] https://alightmotionsapp.org/alight-motion-keyframe-animation/
[A2] https://alightmotionsapp.com/how-to-do-speed-ramping-velocity-curves-alight-motion/
[A3] https://alightmotionsapp.com/how-to-tween-in-alight-motion-rigging-head-bop-guide/
