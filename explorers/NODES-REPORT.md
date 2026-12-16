# KIRU Explorer Team 1 — Node Compositing

Date: 2026-12-16. Prototype: `explorers/nodes/index.html` ·
Screenshot: `~/workspace/your_files/kiru-explorer-nodes.png`
Run: `cd ~/workspace && python3 -m http.server 8791` →
`http://127.0.0.1:8791/kiru/explorers/nodes/index.html`
(file:// also works for the drawn fallback scene; the real bundled clip
frame needs http or the canvas taints.)

## Apps studied

### Natron — the open Nuke
Node-graph compositor, GPL-2.0-or-later (binaries GPL-3.0 as a whole),
OpenFX 1.4 host (free + commercial OFX plugins load), 32-bit float linear
pipeline + OpenColorIO, multi-layer Bézier roto with per-vertex feather,
rotopaint, 2D/planar tracking, keyers (chroma/difference/hue/PIK),
curve + dope-sheet editors, node groups saved as reusable PyPlug gizmos.
Powerful because: every operation is inspectable/reorderable, groups turn
a comp into a shareable preset. Unusable for starters because: blank
canvas, film-VFX vocabulary (Read/Merge/Write), no timeline-first path,
slow release cadence (2.5.0 in 2022; 2.6 in progress).
Sources: https://github.com/NatronGitHub/Natron ·
https://en.wikipedia.org/wiki/Natron_(software)

### Friction (ex-enve) — the open After Effects for 2D
GPL-3.0, C++/Qt + Skia GPU/CPU raster, FFmpeg. NOT node-first: scenes +
timelines, vector/raster objects, graph editor for easing curves,
ECMAScript expressions with autocomplete, text/path effects (per-character
animation, trim-path reveal, follow-path), parenting, blend effects,
custom shader effects (experimental), animated SVG/SMIL export.
Lesson: starters think in layers + keyframes; expressions and shader
effects are the power-user escape hatch, hidden until needed.
Sources: https://friction.graphics/documentation/animation_techniques.html ·
https://www.linuxlinks.com/friction-motion-graphics-software-vector-raster-animations/

### Olive Editor — everything-is-a-node NLE
GPL-3.0, C++/Qt, OpenGL GPU renderer, OCIO. The 0.2 rewrite made clips,
effects, transitions and viewer output all nodes in one DAG, with preview
caching — architecturally the closest to "KIRU with nodes". Warning label:
alpha/unstable for years, development hiatus ("Olive will return…").
Lesson: node-everything is elegant and a rewrite trap. KIRU should add a
graph *view* over its existing clip/effect model, not re-platform.
Sources: https://www.linuxlinks.com/olive-open-source-video-editor/ ·
https://unsubbed.co/tools/olive-editor/

### Blender Compositor (+ VSE) — realtime GPU nodes
GPL-2.0-or-later. Realtime GPU compositor since 3.5 (viewport), typed
sockets (float/vector/colour with implicit conversion), operation domains,
node groups as reusable data-blocks (5.x), OCIO/ACES/AgX colour pipeline,
asset shelf of prebuilt effects. Lesson: typed ports + groups + an asset
shelf make nodes feel like Lego instead of wiring; GPU preview is what
makes tweaking feel alive. VSE shows timeline and nodes can coexist.
Source: https://docs.blender.org/manual/zh-hans/3.5/compositing/realtime_compositor.html

### Gaffer — deferred evaluation done right
BSD-3-Clause, C++/Python, studio lookdev/lighting/comp. Multi-threaded
*deferred* evaluation: only what's viewed gets computed, lazily — the
reason huge graphs stay interactive. Boxes/references package graph
sections for reuse across shots; contexts/variables make variations
without duplicating graphs; Tab-to-add-node by name.
Lesson for KIRU + MCP: lazy evaluation + graph-as-data is exactly how an
AI should edit — request the Output, compute only the dirty subgraph.
Sources: https://www.gafferhq.org/ ·
https://www.linuxlinks.com/gaffer-node-based-vfx-look-development-production-application/

Licence note: Natron/Friction/Olive/Blender are GPL — inspiration and
clean-room reimplementation only, no code reuse in KIRU. Gaffer is
BSD-3 (permissive) but C++/studio-scale; still clean-room for KIRU.
OpenFX is an open plugin API — hosting OFX later is a compatibility
decision, not a code copy.

## Steal list, ranked (impact / effort)

1. **Stack ⇄ graph duality** (S, huge): KIRU's per-clip effects already
   are an ordered list — render that list as a linear node chain, and
   vice-versa. Starters keep the stack; power users/AI get the graph.
   Prototype proves both views over one model. Fits React state as-is.
2. **AI-readable effect graph in MCP** (S): expose `{nodes, wires}` JSON
   (prototype's Graph JSON button) as a compact MCP resource + edit-plan
   ops `add_node / bypass_node / rewire`. Token-cheap, diff-able,
   dry-run friendly — KIRU's moat vs credit-metered editors.
3. **Per-node live thumbnails + bypass toggles** (S): Natron/Blender
   nodes show their own output; bypass (like AE's fx switch) makes
   before/after one click. Prototype does both.
4. **Lazy/dirty-subgraph evaluation + node cache** (M): Gaffer-style —
   cache per node keyed by params+input hash; slider tweaks recompute
   only downstream. Prototype caches; real version belongs in Rust/FFmpeg
   preview path and fixes seek/scrub cost too.
5. **Node groups = shareable looks** (M): select Grade+Glow+Text → save
   as "Neon Sakura look" preset/recipe JSON (Natron PyPlugs, Blender
   groups). Pairs with research team's Edit Recipes idea.
6. **Typed ports** (M): image / mask / value / text sockets with colour
   coding + implicit conversion (Blender). Prevents nonsense wiring;
   mask port unlocks roto/chroma as nodes later.
7. **Tab-to-add + search palette** (S): Gaffer/Blender pattern, plain
   names ("Glow", not "Blur+ScreenMerge") for starters.
8. **Roto/mask + tracker nodes** (L): Natron's crown jewels; KIRU has
   chroma/mask already — reframe as Mask node feeding Grade/Glow.
   Tracking (point/planar) is the After-Effects-level unlock, later.
9. **OCIO colour pipeline** (L): Natron/Olive/Blender all do scene-linear
   + view transform. KIRU should at least name its working space and add
   a view-transform node before HDR/9:16 work. Don't half-do this.
10. **OpenFX hosting** (L, later): instant effect library, but plugin
    sandboxing/perf on Adnan's Dell is unproven. Park it.

Anti-steal: blank-canvas-first UX (Natron), node-everything rewrite
(Olive), film vocabulary, shader/expression walls before basics work.

## Prototype proof

`explorers/nodes/index.html` — standalone, no build step.
- 5 nodes (Clip → Grade → Glow → Text → Output), real bundled clip frame
  (`kiru-app/public/media/clips/clip1.mp4` @1.2s) as source, drawn-scene
  fallback before it loads.
- Draggable nodes, drag-from-port wiring (replaces existing input wire),
  click wire to delete, bypass toggles, +Grade/+Glow/+Text add buttons.
- Live preview + per-node thumbnails re-evaluate the graph on every
  parameter change; inspector sliders (saturation/contrast/hue, glow
  amount/radius, text + size). Verified headless (Playwright): preview
  pixel at (320,120) changed [48,71,62] → [39,74,62] when saturation
  135→220; node drag moved Glow and wires followed; eval order + ms and
  cache counters displayed; no page errors.
- Effect-stack strip (same graph as a starter list, click to select) and
  Graph JSON view for the MCP angle. Apple×lime styling matching Round 9.
- Bugs found + fixed while iterating: crossing wire layout (re-laid as a
  zigzag chain), canvas taint under file:// (documented http run),
  misleading cache stats (now labelled last-eval), half-empty panels.

## Limits

- Canvas2D filters, not KIRU's FFmpeg/Rust pipeline; single frame, no
  playback, keyframes, masks, or multi-input merge node yet.
- Cache clears wholesale on param change in the prototype (dirty-subgraph
  invalidation is the real implementation, steal #4).
- Backdrop-blur/container behaviour on Adnan's Dell (WebKitGTK) unverified.
- No integration into kiru-app — other teams own those files this round;
  integration is a later judged step (stack view first, graph behind a
  mode toggle).

## KIRU bugs spotted (document only)

- None in kiru-app code from this exploration. One observation for the
  bug team: KIRU's effect order is implicit in UI panel order — if the
  graph view lands, effect ordering needs one explicit source of truth
  in the project model or stack/graph views will drift.
