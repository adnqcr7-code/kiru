# KIRU round 2 — Adnan's redesign feedback (2026-11-28/29)

Adnan liked the redesign ("good work, not bad at all") and asked for 4 changes.
All 4 are built, verified live, and in the release binary. Work was split:
frontend (App.tsx / types.ts / App.css) and Rust export (lib.rs), sharing one
contract for colours, keyframes, easing, audio clips and hidden tracks.

## 1. No pre-added audio tracks

The timeline used to always show A1 Audio 1 / A2 Music / A3 SFX with "No
audio" empty states, as if Adnan had already added audio. That is gone.

- The timeline now starts with V3 Titles, V2 Overlays, V1 Video only.
- A single **A1 Audio** track appears only when there is audio content:
  an audio clip added from the media bin (new **"+ Add audio…"** button,
  mp3/wav/m4a, probed with ffprobe) or an SFX assigned to a clip in the
  Audio tab. It shows audio-clip blocks (positioned by start/duration)
  and SFX blocks (positioned at their clip's start).
- Delete the last audio clip / clear the last SFX and the A1 row disappears
  again (verified). No "No audio" text anywhere on the timeline.
- `kiru-v1-test.json` has no audio clips and no audio tracks.

## 2. Distinct colour per clip — even for duplicates

Every timeline item gets its own colour, assigned **when it is added**,
never by its source file. Adding the same audio twice gives two different
colours — verified live: two woosh1.mp3 blocks, teal `#2DD4BF` at 0.5s and
blue `#38BDF8` at 6.0s.

- Palette, first 10 items (10 very different hues, readable on black):
  `#FF6B2C` orange, `#FFD23F` yellow, `#A3E635` lime, `#4ADE80` green,
  `#2DD4BF` teal, `#38BDF8` cyan, `#5B8CFF` blue, `#B07CFF` violet,
  `#F472B6` magenta, `#FF4D4D` red.
- After 10, the palette cycles with a light change: the same hues mixed
  40% toward white (items 11–20), lighter again after that.
- Assignment: first palette slot not currently used by any timeline clip
  or audio clip; the colour is stored on the clip object in the project
  JSON (`color` field, optional — old projects load with colours
  auto-assigned in order).
- The colour is applied to the timeline block (top border + label),
  the media-bin item (colour dots — Sunset tram shows two dots, one per
  timeline clip from that source), and a colour chip next to the clip
  name in the Inspector. V2 overlay and V3 title blocks use their parent
  clip's colour instead of one shared purple.

## 3. Hide and Lock — now obvious

Adnan did not know what Hide and Lock were for, so they are explained in
the UI instead of removed (they are standard in every pro NLE).

- Every track-head button has a hover tooltip, word for word:
  Lock — "Lock: can't move or edit this track by accident";
  Hide — "Hide: hides this track in preview and export".
- State is visible: locked shows **Locked** in orange and the lane is
  greyed/dimmed; hidden shows **Hidden** and the lane is dimmed.
- They work: Lock blocks selecting, trimming, splitting, deleting and
  moving clips on that track (clicking a clip on locked V1 leaves the
  Inspector unselected with the status "V1 is locked — unlock it to
  select clips"). Hide hides the track in preview AND export (V1 video,
  V2 overlays, V3 captions, A1 audio) — the export reads
  `hiddenTracks` from the project JSON. V1 hidden renders black frames
  of the same duration; V2 hidden skips overlay blending; V3 hidden
  skips the captions; A1 hidden skips audio mixing.
- A one-line explanation sits in the timeline header and in Help >
  Keyboard shortcuts: "Lock = can't edit by accident · Hide = hidden in
  preview and export".

## 4. Keyframe motion + graph editor

Adnan's example: a car on the right at the start — put a dot
(keyframe), go to the end, move the car to the left — it moves across,
and the graph controls how fast/smooth.

- **Inspector > Motion section** (new, open when a clip has keyframes):
  "+ Add keyframe at playhead" adds a keyframe at the current offset
  inside the clip with the current Position X/Y (clicking near an
  existing keyframe selects it instead of duplicating). The keyframe
  list shows time, x/y, an easing dropdown and Delete; clicking a row
  selects that keyframe, and the Position X/Y fields then edit THAT
  keyframe ("Keyframe Position"). With no keyframe selected, Position
  X/Y edit the clip's static position as before — the section says so.
- **Timeline:** keyframe dots are drawn on the selected clip's V1
  block; clicking a dot selects that keyframe.
- **Graph editor:** a panel under the Motion section shows the easing
  curve for the segment from the selected keyframe to the next one
  (time →, progress ↑), with preset buttons **Linear / Ease In /
  Ease Out / Smooth / Fast Start / Slow End** and a draggable white
  dot on the curve. Dragging the dot switches the keyframe to Custom
  and sets its Bezier control point from the dot's position.
- **Easing model (preview and export use the same numbers):** each
  preset is a quadratic Bezier (P0=(0,0), P1=(1,1)) — Linear (0.5,0.5),
  Ease In (0.85,0.15), Ease Out (0.15,0.85), Fast Start (0.05,0.95),
  Slow End (0.25,0.9), Custom uses the dragged cx,cy; Smooth is
  smoothstep `u²(3−2u)`. Bezier evaluation samples the curve at 64
  points and inverts x→y by lookup.
- **Preview:** the Program monitor interpolates Position between
  keyframes with the chosen easing, live (`animatedPos` in types.ts).
- **Export:** the Rust backend bakes each segment's easing into the
  ffmpeg crop expression as a 10-step piecewise-linear sum
  (`E(u)=Σ dⱼ·clip((u−j/10)·10,0,1)`, `u=clip((t−a)/(b−a),0,1)`,
  position = start + Σ Δ·E). `t` is the per-clip local time after
  trim+setpts, which matches keyframe `t`. No `if`s are needed — the
  clamp gives 0 before a segment and 1 after it.
- **Scope:** Position X/Y keyframes only. No Rotation/Scale keyframes.

### The zoom catch (found by the Rust side, fixed in this round)

Position keyframes move the **crop window** in export. At Scale 100%
the window fills the whole frame, so there is nowhere to move — the
first demo export came out byte-identical to the no-keyframe render.
Preview still shows the move (CSS translate can push the picture off
the frame), so this was a trap: motion in preview, nothing in export.

- The Motion section now warns when a clip has keyframes but Scale is
  100% and there is no crop: "Tip: at Scale 100% the picture fills
  the frame, so position keyframes have nowhere to move in export —
  set Scale X/Y above 100% (or add a crop) to see the move. Preview
  still shows it."
- The demo project now sets clip1 Scale X/Y to 150%, so its
  +30% → −30% Smooth pan is visible in the export too (see
  Verification). This changed the demo render — old MD5 `032ea7e6…`
  (no-motion) is preserved at `kiru-r2-base-export.mp4`.

## Audio in export

Standalone audio clips (the A1 track) are mixed into the export:
each gets `atrim → asetpts → adelay=<start> → aresample → apad`,
mixed with `amix`, encoded AAC 192k. With no audio clips the export
is exactly video-only (`-an`) as before. SFX assigned to a video clip
(the old `sfx` field) are still **not** mixed — documented limit.

## What is wired vs display-only (honest)

- **Wired:** colours (assign, store, display), conditional A1 track,
  audio import/add/delete, Lock/Hide guards + `hiddenTracks` in
  export, keyframes + graph + drag, preview motion, export motion,
  audio mixing.
- **Preview has no audio playback yet** — A1 Hide mutes nothing
  audible; the Audio tab says so.
- **SFX on video clips not mixed** (only standalone audio clips are).
- Rotation is still preview-only; Scale/Position keyframes are the
  only animated properties.
- Images are not timeline items yet (bin shows Images 0); the colour
  system covers video clips, audio clips, overlay and title blocks.

## Verification (2026-11-29)

- `npx tsc --noEmit` clean, `npm run build` passes, `cargo test`
  **8/8 pass** (3 original + 5 new: easing values, static vs
  animated crop filter, keyframed export picture moves, audio mixed
  + v1-hidden is black, hidden v2/v3 removal).
- **Base export (no motion, old demo):** `kiru-r2-base-export.mp4`
  MD5-identical to the original test mp4 (`032ea7e6…`), ffprobe
  1280×720 30fps, 409 frames, 13.633s, 9,497,857 bytes.
- **Motion export (demo project, clip1 Scale 150%, +30 → −30 Smooth):**
  `kiru-v1-test.mp4` re-rendered — 1280×720 30fps, 409 frames,
  13.633s, 9,795,780 bytes, MD5 `57355cf8…`. Frames read by hand:
  0.3s shows the dark wooden station building + ivy and the girl,
  fire overlay, NEON SAKURA caption (window at the source's right
  side, mean luma 68.8); 2.8s shows the bright blue train on tracks
  under a blue sky with cherry blossom at left, caption ended (window
  panned to the source's left side, mean luma 115.0). Mean abs pixel
  diff 71.16/255. The pan follows the keyframes exactly.
  Frame files: `kiru-r2-demo-f0.3.png`, `kiru-r2-demo-f2.8.png` in
  `~/workspace/kiru/`. A separate zoomed motion proof
  (`kiru-r2-motion-test.mp4`, 9,822,328 bytes) is also in
  `~/workspace/kiru/` with frames `kiru-r2-motion-frame-0.3s.png`
  / `-2.8s.png`.
- **Screenshots (read, in `~/workspace/your_files/`):**
  `kiru-r2-main-0s.png` — no audio tracks, no "No audio" text, V1
  blocks orange/yellow/lime/green, keyframe dot on clip 1, media-bin
  colour dots, Motion (2 keyframes) open, preview picture shifted
  right at 00:00:00.
  `kiru-r2-motion-tip.png` — rebuilt binary, Motion section with the
  yellow Scale tip visible ("at Scale 100% the picture fills the
  frame…"), keyframe rows below it. The release binary was rebuilt
  after the tip was added (`npm run tauri build` BUILD_EXIT 0, binary
  03:54, 66 MB + deb/rpm/AppImage); `cargo test` re-run by me: 8/8
  pass. Note: `scrot` had been wiped by a host swap again — screenshots
  here used ImageMagick `import -window root`.
  `kiru-r2-motion-left.png` — 00:02:24, picture shifted hard left
  with black on the right, caption gone.
  `kiru-r2-graph.png` — keyframe row 3.00s selected, S-shaped smooth
  curve, draggable white dot, preset buttons; the dot was dragged
  live and the easing switched to Custom.
  `kiru-r2-audio.png` — A1 Audio row with two woosh1.mp3 blocks in
  teal and blue; bin shows "Audio file" + both colour dots.
  `kiru-r2-audio-ui.png` — "+ Add audio…" → chooser → fastwoosh.mp3
  imported, clicked in the bin → third A1 block; Audio tab lists all
  3 with colour chips + Delete. Deleting the last audio clip removes
  the A1 row again.
  `kiru-r2-hidden.png` — V1 "Locked" + "Hidden" in orange, lane
  dimmed, preview video gone (only the caption remains).
- Host-swap fallout again: WebKitGTK + the GStreamer H.264 decoder
  had been wiped; reinstalled via the azure-only apt route (libzstd
  downgrade first, per README).

## Honest limits / nits

- Keyframe dots are 8px — small but clickable with a mouse; headless
  xdotool clicks missed by ~4px twice.
- A native tooltip from hovering a timeline block can stick as a white
  box in bare xvfb with no window manager; it clears on the next
  click. Not seen in normal use.
- The status bar can show a stale "V1 is locked…" message after
  unlocking until the next action — cosmetic only.
- Overlapping audio clips on A1 overlap their labels — real timeline
  behaviour, not a bug.
- First screenshot at 0s was black because the `<video>` was still
  loading; it painted a few seconds later.
- Mouse clicks still never tested on a real display (bare xvfb) —
  keyboard paths verified; Adnan should click the menus/buttons on
  his Dell.
- Earlier limits unchanged: export ~0.6× real-time, ~2s stall at clip
  cuts, launch from `kiru-app/` or overlays silently drop, preview
  shows no overlays, AI layer not built.

## Files

- App: `~/workspace/kiru/kiru-app/src/App.tsx`, `src/types.ts`,
  `src/App.css`; backend `src-tauri/src/lib.rs`.
- Demo project: `~/workspace/kiru/kiru-v1-test.json` (clip1 now
  Scale 150% + Smooth keyframes); demo render
  `~/workspace/kiru/kiru-v1-test.mp4` (motion version).
- This note: `~/workspace/kiru/REDESIGN2.md`
- Screenshots: `~/workspace/your_files/kiru-r2-*.png`
