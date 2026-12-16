# Round 10 GUI — Circle-It + beat markers + velocity shapes (Team C)

Files touched: `kiru-app/src/App.tsx`, `kiru-app/src/App.css` only.
Build passes (`npm run build`), math tests 259/259. Not pushed/deployed.

## 1. Circle-It Edit
- Entry: "Circle it" in the contextual clip-actions pill (top-right of
  preview) and in the AI panel actions. Entering pauses playback
  (`pauseNow`) and selects the clip under the playhead.
- Draw layer over the paused frame: pointer + mouse paths (WebKitGTK
  fallback, paired-event deduped), lime strokes in frame % (resolution
  free), dashed white bbox of all strokes, hint pill when empty.
- Floating prompt pill (frosted, small — R9 blur budget): one-line
  input, Undo stroke, Clear, Copy packet, Done. Enter copies, Esc exits.
- Packet (clipboard, verified by Playwright reading it back): plain
  English + JSON `{kind:"kiru-circle-it", prompt, timecode,
  timelineSec, clip{id,label}, sourceSec, circleFramePct{x,y,width,
  height}, strokes}` plus the exact fetch instruction
  `kiru_get_frame { timeSec, crop:{x,y,width,height} }` (normalised
  crop — verified against `mcp/kiru_mcp.py` get_frame, which accepts
  crop/cropPoint). No in-app generation, same honest pattern as the
  AI panel send. No frame-crop export hook exists in the GUI, so the
  AI fetches the crop via MCP as instructed.

## 2. Beat markers + snap
- No beat data existed in the GUI model. Added additive project-JSON
  field `beats: number[]` (timeline seconds, measured — written by
  MCP beat analysis). Read via local `ProjectWithBeats` type in
  App.tsx (types.ts untouched); save round-trips it untouched
  (`JSON.stringify(project)`), old projects load unchanged.
- Sanitised on read (finite, in-range, sorted, deduped). Absent/empty
  = no markers, no chip, snap is identity — beats are never faked.
- Render: lime diamonds on the ruler + faint vertical lines through
  the lanes; timeline-head chip "N beats · snap on/off" toggles snap
  (markers grey out when off).
- Snap (toggleable, ~10px threshold): ruler click/drag, program
  scrub (click + drag), clip-edge trim drag (edge timeline position
  snapped, converted back to source seconds; exact at constant
  speed, approximate inside a speed ramp). Frame-step and
  programmatic seeks stay exact.
- Browser-demo test beats: `?beats=0.63,1.89,...` seeds supplied
  beats and the chip labels them "test". Screenshot uses 12 supplied
  beats; snap proof: ruler click 6px right of the 3.15s beat landed
  playhead at 00:03:04 (3.13s, frame-quantised).

## 3. Velocity shape picker
- In the Speed section (inspector): 2×2 cards — Whip-In, Impact
  Freeze, Slow-Mo Glide, S-Curve Exit — mini speed-curve previews
  (dashed 1x line), plain desc. One tap writes REAL speed keyframes
  across the clip's source length via the existing model
  (`speedKeyframes`, SPEED CONTRACT easings), replacing any ramp;
  undo restores. Active card highlighted; locked track disables.
- Proof: Impact Freeze on Neon Sakura wrote 5 keyframes, clip
  5.1s → 9.6s ramp, timeline total 15.18s → 19.7s, header reads
  "Speed (1.8x, 5 ramp keyframes)".

## Also fixed (judge-visible)
- Sticky inspector tabs had a transparent backing after R9d removed
  blur for FPS — scrolled text bled through. Solid backing + shadow.
- Speed-constant preset row wrapped "4x" alone; scoped nowrap.

## Screenshots (1600×1000, all read, iterated)
- `your_files/kiru-r10-editor.png` — no beats, no regression vs 93 UI
  (only addition: "Circle it" beside Auto captions).
- `your_files/kiru-r10-circle.png` — circle + arrow drawn, prompt
  filled, bbox dashed.
- `your_files/kiru-r10-beats.png` — 12 supplied test beats, labelled.
- `your_files/kiru-r10-velocity.png` — Impact Freeze applied/active.

## Limits
- Browser demo seed, not Tauri on Adnan's Dell; pointer draw on
  WebKitGTK unproven (mouse fallback included).
- Circle bbox is in preview-frame %; under clip transform/crop or
  9:16 it approximates the source region — packet also carries
  timecode + clip so the AI can verify against the fetched crop.
- Beat writing is MCP-side (analysis already exists there); GUI only
  reads `beats`. Trim snap approximate inside speed ramps.
- Velocity shapes replace the whole ramp (no per-beat segment
  application yet — that needs beats + segment UI, next tier).

## R10b margin fix (91 barely=fail → re-judge)
Files: `kiru-app/src/App.tsx`, `App.css` only. Build passes, math 259/259. Not pushed/deployed.
1. Speed-keyframe rows fit whole: `.speed-kf-row` compact (time `0.00s`, 46px input, 86px select) — "Ease Out" whole in crop, row right edge 1573 < inspector 1588, 4 rows whole above fold after velocity cards compacted.
2. Orphan footnote: summary now carries context ("Motion note: at 100% scale…") + scrolled content fades under sticky tabs (`.insp-tabs.scrolled::after` gradient, only when scrollTop>4 so unscrolled clip name stays full strength); sections get scroll-margin-top.
3. Circle hint leak dead: entering Circle-It clears status (no footer below mode bar); hint is the preview chip + pill placeholder "Type one line for your AI…". "Copy packet" → "Copy for AI".
4. Velocity note ≤2 lines: "5 keyframes written. Undo restores your ramp." (measured 35px = 2 lines; was 6-line wall).
5. Circle pill narrowed 700→560px, lifted bottom 14→62px — NEON SAKURA title fully visible below it, text-to-buttons gap closed.
6. Timeline title ellipsis: title/overlay blocks 11px + tighter padding — "Sunset, wet streets, neon coming on." whole after Impact Freeze rescale.
Screenshots (1600×1000, all read, 3 iterations): `your_files/kiru-r10b-{editor,circle,velocity}.png` (+beats regenerated). Packet copy re-verified via clipboard; beat snap still 3.15s; no page errors.
Limits: browser demo seed, not Tauri/Dell.
