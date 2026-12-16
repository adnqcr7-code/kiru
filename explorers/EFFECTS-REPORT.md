# KIRU Explorer Team 3 — Effects Engines & Plugins

Date: 2026-12-16. Prototype: `explorers/effects/index.html` (serve over http — file:// taints WebGL textures).
Screenshot: `~/workspace/your_files/kiru-explorer-effects.png`. No kiru-app files edited, nothing pushed/deployed.
All shaders are clean-room, written for this prototype; ecosystems below are inspiration + licence-checked reuse candidates only.

## 1. Ecosystems studied

### Kdenlive + MLT (GPL-3.0 app / LGPL-2.1 framework)
Kdenlive deliberately does not write a video engine: MLT owns decoding, track composition, effects, encoding; Kdenlive owns UI + editing model. MLT services: producers (pull-based frames), filters (= effects), transitions (two-input compositors), consumers. Effects are described by metadata MLT provides plus a small XML layer for custom UI — "Kdenlive owns the description, MLT owns the behavior." Preview and render share the pull model; render runs in a separate `melt` process; proxies/waveforms run on a thread-pool task manager. GPU path is historically movit (OpenGL); MLT 7.38 (2026) added basic OpenFX filter support (no GPU rendering, no generators/transitions/retimers yet) and hwaccel scaling with a pixels-per-second cap because CPU↔GPU transfers are expensive.
Sources: https://www.sabaoon.dev/research/kdenlive-architecture-mlt-model-view-undo-case-study · https://packagehub.suse.com/packages/libmlt/7_38_0-bp161_1_2/

### Shotcut (GPL-3.0, MLT-based)
Same MLT core, huge filter catalogue surfaced as first-class UI: Glitch, Glow, RGB Shift, Halftone, Old Film grain/dust/scratches, chroma key advanced, corner pin, masks, stabilise, 360 filters, wipe transitions, blend modes, keyframable filter parameters, presets for most filters. Lesson: catalogue breadth comes from the framework (frei0r + MLT + FFmpeg), the app's job is naming/grouping/presets a starter can browse. OpenFX support listed as work-in-progress.
Source: https://shotcut.org/features/

### frei0r (GPL-2.0)
Minimal C plugin API + 100+ portable plugins (source/filter/mixer2/mixer3). Host loads `.so` at runtime, plugin self-describes, host generates sliders/colour pickers/keyframes from just five parameter types (bool, double 0–1, colour, position, string). No UI, timeline or events in the API — hosts (FFmpeg, MLT→Kdenlive/Shotcut/Flowblade, GStreamer) supply everything else. One binary works in every host; that's why it won. CPU-only, 8-bit RGBA.
Sources: https://dyne.org/frei0r/ · http://github.com:443/dyne/frei0r

### OpenFX / OFX (BSD-3 standard)
The pro standard (Nuke, Resolve/Fusion, Natron, Vegas, Flame). Plugin declares typed parameters (Double/2D/3D, Integer, Boolean, Choice, RGBA, String, Group/Page…) with defaults, ranges, animatable flags and semantic hints; the host builds the UI, stores values, interpolates keyframes, and hands the plugin values *at a time* — the plugin never knows the animation system. Host owns graph, cache (keyed on params + frame-varying flag), scheduler, undo. GPU via OpenGL/OpenCL/Metal/CUDA suites. Heavyweight C ABI, but its parameter model is the best-designed in the industry.
Sources: https://en.wikipedia.org/wiki/OpenFX_(API) · https://natron.readthedocs.io/en/rb-2.6/devel/openfx.html

### G'MIC (CeCILL-C / CeCILL, LGPL-like/GPL-compatible)
640+ filters, 1000+ pipelines, scriptable language; G'MIC-Qt auto-generates parameter sliders from each filter definition inside GIMP/Krita/etc. Natron wraps it as openfx-gmic. Lesson: a filter *definition language* + generated UI scales to hundreds of effects with a tiny team — exactly KIRU's MCP situation.
Source: https://github.com/GreycLab/gmic/

### FFmpeg filtergraphs (LGPL/GPL depending on build)
KIRU's existing export engine. `xfade` transitions (fade/wipe/slide/circlecrop/radial…) with `offset = clipA_duration − transition_duration`; timeline `enable='between(t,a,b)'` expressions gate any filter; `sendcmd`/expressions over `t` fake keyframes. Powerful and already paid for, but stringly-typed, offset maths is the classic bug source, and there's no parameter schema an AI can discover — KIRU must generate filtergraphs from its own schema, never let an AI write raw filtergraph strings.
Sources: https://man.archlinux.org/man/ffmpeg-all.1.raw

### gl-transitions (MIT, two BSD)
100+ community GLSL transitions under one spec: `vec4 transition(vec2 uv)`, host provides `progress` 0→1, `ratio`, `getFromColor/getToColor`; parameters are uniforms with defaults in comments plus `@range`/`@color`/`@param` UI hints; catalogue ships as JSON with typed params, defaults, ranges, tags, preview progress — and now transpiles to GLSL ES 3.0, WGSL, Metal, SkSL, with a Rust crate (`gl_transitions`) exposing typed params + uniform layouts. This is the closest existing thing to "effects an AI can browse": a JSON catalogue where every entry is self-describing.
Sources: https://github.com/gl-transitions/gl-transitions · https://docs.rs/gl-transitions/latest/gl_transitions/

### Olive (GPL-3.0, alpha/paused since ~2024)
Everything is a node in a DAG — timeline, clips, effects, viewer. Effect nodes emit ShaderJobs; a RenderProcessor traverses the graph, a Renderer abstraction (OpenGL/Vulkan/software) executes, with decoder + shader caches and disk caching. Node inputs are typed, named, keyframable-or-not flagged. Most modern architecture of the set; also a warning — node-graph purity stalled shipping. KIRU should steal the job/cache model, not the graph UX (starters first).
Source: https://github.com/mhadifilms/swifteditor/blob/HEAD/research/15-olive-mlt-kdenlive-architecture.md

## 2. Steal list, ranked (KIRU fit · effort · proof)

1. **Effect catalogue as JSON schema** (gl-transitions + OFX + frei0r lesson) — one schema drives GUI sliders, MCP discovery, validation, presets. Fits Tauri/React + MCP perfectly. Effort M. Proof: this prototype — 7 effects, zero hand-built parameter UI.
2. **gl-transitions catalogue (MIT)** for transition breadth — import the JSON catalogue, render GLSL in preview (WebGL), compile the same transition to FFmpeg `xfade`/custom for export or render transition frames via the shader at export. Effort M. Proof: 10 transitions preview↔export frame-diff < threshold.
3. **Schema → FFmpeg filtergraph compiler** — AI/GUI set typed params; KIRU compiles `eq`, `rgbashift`, `noise`, `gblur`, `xfade` etc. with offset maths done once, correctly. Effort M. Proof: golden filtergraph tests per effect.
4. **Preset format = schema instance JSON** (Shotcut presets + gl-transitions params) — shareable, readable, AI-writable; "Anime Punch-In" = stack JSON. Effort S. Proof: save/load round-trip + MCP apply.
5. **Preview at proxy resolution, export full** (MLT hwaccel PPS cap lesson) — shader stack at 640×360 preview, full-res export; measured below. Effort S. Proof: fps at 3 resolutions on Adnan's Dell.
6. **Effect cache keyed on (clip, params hash, time)** (OFX/Olive) — scrubbing a static effect stack reuses frames. Effort M. Proof: cache hit rate during scrub test.
7. **frei0r via FFmpeg** (`-vf frei0r=...`) for instant catalogue breadth at export, only if the bundled FFmpeg build enables it; GPL-2.0 plugins = licence review before bundling. Effort S–M. Proof: `ffmpeg -filters | grep frei0r` on target build.
8. **Node graph later, job model now** (Olive) — internal render jobs (shader/filter/encode) with cache, timeline UX stays CapCut-simple. Effort L. Proof: seek latency before/after.
9. **G'MIC-style definition language** for community effects — only after schema v1 proves out; CeCILL licence makes bundling a legal question, clean-room definitions safer. Effort L.

## 3. Effect-schema design for KIRU + MCP

```jsonc
{
  "id": "glitch", "name": "Glitch", "category": "distort", "version": 1,
  "kind": "effect" | "transition" | "generator",
  "tags": ["anime", "beat", "rgb"],
  "params": [
    {"key":"amount","label":"Slice shift","type":"float","min":0,"max":0.12,
     "step":0.002,"default":0.018,"unit":"uv","animatable":true,
     "hint":"0.01 subtle, 0.04 heavy — anime edits usually 0.015–0.03"}
  ],
  "preview": {"progress": 0.5},              // gl-transitions lesson
  "backends": {                               // same params, two renderers
    "preview": {"shader": "glitch.frag"},
    "export":  {"ffmpeg": "rgbashift=rh={amount_px}:bh=-{amount_px}"}
  },
  "cost": {"taps": 3, "temporal": true}       // AI + scheduler can budget
}
```

MCP surface this enables (token-efficient, no guessing):
- `kiru_list_effects(category?, tag?)` → ids + one-line descriptions only (compact).
- `kiru_effect_schema(id)` → full param schema above (the AI reads ranges/hints, ~200–400 B/effect).
- `kiru_apply_effects({clipId, stack:[{effect, ...params, keyframes?}], transition?})` → validated against schema server-side; out-of-range = teaching error naming the legal range (fixes the research team's "errors don't teach" friction).
- Dry-run returns before/after contact sheet (existing MCP strength) so the AI *sees* the effect before applying.

Rules carried from OFX/frei0r: params are typed + ranged + defaulted; host (KIRU) owns keyframe interpolation and hands renderers values-at-time; effects are pure functions of (frame, params, time) so caching and AI reasoning stay deterministic; measured vs heuristic labelling unchanged.

## 4. Prototype proof

`explorers/effects/index.html` — WebGL, 7 schema-described effects in one stack, all sliders auto-generated from the JSON schema, live MCP-call preview that updates as you drag:
RGB Split, Glitch, Glow, Zoom Blur, Film Grain + vignette, Anime Grade, Whip-Zoom Transition (A→B between two KIRU bundled-clip frames, progress slider + animated play).
Apple×lime styling, effect chips (tap = edit, double-tap = toggle), FPS badge.

Measured on this host (headless Chromium, **software GL / SwiftShader, 1.5 shared CPU — no GPU**):
- 640×360 internal render: rAF median 16.7 ms (60 fps badge) with 6 effects stacked; earlier full-window backdrop-blur version ran ~1 fps — see bug note below.
- 960×540 collapsed to ~2 fps in software GL → proxy-resolution preview is mandatory, exactly the MLT PPS-cap lesson. On Adnan's Dell (real GPU) this shader stack is trivial; that claim needs his hardware to verify, not this sandbox.

Bugs found + fixed in the prototype while iterating: file:// texture CORS (serve over http); whip-zoom sampling outside the frame (edge-clamp streaks — zoom must scale UV *down*); glow taps re-running the full transition (sample base textures); per-frame `getUniformLocation` (cache locations); FPS badge poisoned by compile/screenshot stalls (median of frame intervals, stall-filtered); lime overuse on chips (Apple restraint: lime = selected only).

## 5. KIRU bugs / risks spotted (document only, for bug team)

1. **Backdrop-blur perf cliff**: frosted-glass `backdrop-filter: blur()` over large panels took this prototype from ~1 fps to 18+ fps when removed (software GL). Round 9 UI uses frosted panels — on WebKitGTK/Dell this must be measured; if it costs frames, blur only small floating pills, solid panels elsewhere. Repro: toggle backdrop-filter in effects/index.html history / any large blurred panel over a playing preview.
2. **Effect defaults that mush**: stacking 6 effects at "reasonable" defaults destroyed the picture (zoom blur + whip smear + glow). KIRU presets need *combined-stack* defaults tested together, not per-effect defaults — judge presets as stacks.
3. No kiru-app code was read deeply this pass; no other KIRU bugs claimed.

## 6. Limits

Single-pass fragment shader (no multi-pass bloom, no temporal feedback, glow is a 4-tap approximation); still frames, not decoded video; export parity (shader preview vs FFmpeg export) not yet proven — that's steal-list #2/#3's proof test; fps numbers are software-GL sandbox numbers, not Dell numbers; licence notes are engineering summaries, not legal advice (GPL frei0r/Kdenlive/Shotcut/Olive code must not be copied into KIRU without a deliberate licence decision — gl-transitions MIT is the safe import).
