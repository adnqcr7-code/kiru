# KIRU v1 — Premiere-style redesign (2026-11-27)

Adnan's reference: a Premiere-style pro NLE screenshot (black theme). He is lead
editor — this design is good, so it was built as specified. Layout now matches
the reference panel by panel; all v1 function is kept, no feature was cut.

## What changed, panel by panel

- **Menu bar (new):** KIRU logo, File / Edit / Timeline / Clip / Mark / View /
  Window / Help, right side `1280×720 · 30fps` (real project size, not a fake
  dropdown) + orange Export button. Every menu item does something real —
  File: Save / Load / Export; Edit: Split / Delete / Move; Timeline: Split /
  Go to start / Go to end; Clip: Split / Delete / Move; Mark: set caption
  start / end to the playhead (on the selected clip); View: Fit / Zoom 1.5x /
  2x / Fullscreen preview; Window: toggle status bar; Help: keyboard
  shortcuts (shown in the status bar).
- **Tool tabs (new):** Media / Effects / Transitions / Titles / Audio switch
  the left panel. Media = Project tree + media grid (was the old media bin).
  Effects = preset buttons + overlay select for the selected clip.
  Transitions = the real cut list (click a cut to jump to it) + the honest
  note "Hard cuts only in v1". Titles = every caption in the project, click
  to jump, edit text inline. Audio = SFX select for the selected clip +
  the honest note that v1 exports video-only.
- **Left panel:** Project tree with real counts (All Media 3, Video 3, Audio
  0, Images 0, Sequences 1; Folders: Bundled 3; Smart Bins: Favorites 0,
  Recent 3) — clicking a row filters the grid. Search box filters by name.
  Media grid: 2 columns, real ffmpeg thumbnails, label + `mm:ss` duration
  (was `5.06s · 1024x576` text). Click adds to the timeline, as before.
- **Program monitor (was Preview):** header `Program: <title>` + Fit / Full
  buttons (Fit = zoom 1x, Full = real fullscreen). Scrub slider above the
  transport, transport = go-to-start / −1 frame / Play-Pause / +1 frame /
  go-to-end, current timecode in blue mono on the left, total on the right,
  Muted / Full buttons. The video picture now paints (see the bug fix below).
- **Inspector (was CLIP panel):** tabs Inspector / Color / Audio.
  Inspector: clip name + playhead timecode + source line, then collapsible
  Transform (Position X/Y %, Scale X/Y %, Rotation °, Anchor X/Y %),
  Cropping (Left / Right / Top / Bottom sliders 0–50%), Color (Exposure /
  Contrast / Saturation / Temperature / Tint sliders), then the existing
  Trim in/out, Preset buttons, Overlay dropdown, Caption text/start/end/
  position, Split / Delete / Move buttons. Color tab = the same 5 sliders.
  Audio tab = SFX select + the no-audio note.
- **Timeline:** header `Timeline: <title>` + clip count / total / Split at
  playhead. Ruler with time labels (click it to seek) + blue playhead line
  with an orange marker. Tracks V3 Titles (purple in the reference — here
  dark blocks with an orange edge, black theme only), V2 Overlays (fire /
  particles / lightleak blocks), V1 Video 1 (filmstrip thumbnails — real
  clip thumbnails tiled behind the label), A1 Audio 1 / A2 Music / A3 SFX.
  Each track head has Lock and Hide buttons that work: Lock stops clips on
  that track being selected, Hide hides that layer in the preview (V1 hides
  the video, V3 hides captions). V1 clips keep click-to-select + seek,
  trim/split/delete/move all still work.

## What is wired vs display-only (honest)

- **Wired, preview + export:** Trim in/out, presets, overlays, captions,
  Cropping, Color sliders (Exposure/Contrast/Saturation via `eq`,
  Temperature via `colorbalance`, Tint via `hue`), Position + Scale (export
  applies them through the crop window). Save/Load, Export, Split/Delete/
  Move, Mark caption start/end, Fit/zoom/fullscreen, mute toggle, ruler
  seek, track Lock/Hide, tree filter, search, Titles inline edit.
- **Wired, preview only:** Rotation (labelled "Rotation is preview only" in
  the Inspector — the export has no rotate filter), Anchor Point (preview
  transform-origin; export zooms about the frame centre).
- **Display-only / honest gaps:** the `1280×720 · 30fps` label is a readout,
  not a sequence-settings dropdown (export is 720p/30fps in v1). Audio
  tracks have no real waveforms — the bundled clips have no audio stream,
  so A1/A2 show "No audio" and A3 only shows SFX blocks assigned to clips.
  SFX are stored on the clip but not mixed into the export (video-only).
  Transitions tab lists cuts; there are no transition effects in v1.

## The preview-black bug — diagnosis + fix + proof

**Symptoms (2026-11-27, 08:44 run):** release binary under xvfb, project
loaded, caption NEON SAKURA showed, frame-step moved the timecode
00:00:00 → 00:01:00, Play toggled to Pause, but the preview stayed black
and the timecode never advanced while "playing". Media-bin thumbnails
showed pictures. The export video showed the picture (verified frames).

**Diagnosis:** the app was fine. This host had **no H.264 decoder for
GStreamer**: `ls /usr/lib/x86_64-linux-gnu/gstreamer-1.0/` had no
`libgstlibav.so`, no openh264, and `gst-inspect-1.0` was not installed at
all — a host swap had wiped `gstreamer1.0-libav` (and the `-dev` packages,
which later broke the Rust link with `-lgtk-3` missing). WebKitGTK plays
`<video>` through GStreamer, so an H.264 clip could never produce a frame:
`readyState` stayed below 2, `play()` was a no-op, the RAF clock never
advanced. Thumbnails are JPEGs made by ffmpeg, and export is ffmpeg CLI —
neither touches GStreamer, which is exactly why they worked.

**Fix:** installed the missing decoder on this host (azure mirror only,
never plain `apt-get update`):
`sudo apt-get install -y -o Dir::Etc::sourcelist=~/workspace/azure-ubuntu.sources -o Dir::Etc::sourceparts=- gstreamer1.0-libav gstreamer1.0-plugins-bad gstreamer1.0-tools`
— `gst-inspect-1.0 avdec_h264` now reports the libav H.264 decoder.
The same swap had also removed the `-dev` linker symlinks, fixed with the
README's libzstd downgrade + `libwebkit2gtk-4.1-dev libgtk-3-dev
libsoup-3.0-dev` etc. Both fixes are needed again on a fresh host swap —
see README's fresh-VM section (now also lists `gstreamer1.0-libav`).

**Proof:** relaunched the *old* build after only the decoder install and
screenshotted at 1s — the train station painted (blue train, cherry
blossom, girl on the platform, NEON SAKURA caption on the picture). The
`<video>` itself paints; no thumbnail was faked into the preview.

**Defence added in the app:** the `<video>` now has an `onError` handler
that shows a red badge in the Program monitor ("Preview video error
(code …)") and writes to the status bar, so a missing decoder is visible
instead of a silent black preview. The video element also has explicit
`width/height: 100%; object-fit: contain` sizing.

## Still different from the reference

- No real audio waveforms (no audio in the source clips; v1 exports
  video-only). A1/A2/A3 are honest empty states, not fake waveforms.
- No Source monitor (reference has only the Program monitor in the shot;
  ours is Program-only too, by design).
- Track headers are text (Lock / Hide) rather than icons, and title blocks
  are dark with an orange edge instead of purple — black theme only.
- Window is fixed 1280×720 (min 900×600); the reference is denser at
  1200×675 but the same panels are all on screen at 1280×720.
- The sequence label is a readout, not an editable sequence-settings menu.
- Mouse clicks were still not tested headless (bare xvfb, no window
  manager) — keyboard paths (Space, `,`/`.`, menus via keyboard focus)
  and all state paths were verified; click the menus/buttons on the Dell.

## Verification (2026-11-27)

- `npx tsc --noEmit` clean; `npm run build` passes; `cargo test` 3/3 pass
  (probe, save/load round-trip, 1-clip export with overlay + caption).
- `npm run tauri build`: release binary rebuilt (66 MB) + deb/rpm/AppImage.
- xvfb launch with `--project kiru-v1-test.json`, screenshots read:
  0s train station + NEON SAKURA caption, timecode 00:00:00; 1s same
  picture, timecode 00:01:00, playhead moved; after Space, 00:03:15,
  Program shows the sunset tram (CYBER grade) with its caption, Inspector
  followed the playhead to "Sunset tram", Pause icon showing. Preview
  paints and advances across the cut.
- Export re-run after the redesign: batch export of `kiru-v1-test.json`
  through the rebuilt release binary is **MD5-identical** to the original
  test mp4 (`032ea7e6…`, 1280x720 30fps, 409 frames, 13.633s, 9,497,857
  bytes) — identity Transform/Crop/Color values add no filters, as designed.
- Adjustment wiring proved live, not dead code: a 1-clip export with
  Exposure +100, Crop Left 10%, Scale X 150% came out 60 frames / 2.0s,
  mean luma 160.0 vs 98.8 for the same frame unadjusted, visibly brighter
  and tighter-framed, fire overlay + caption intact.
- Two layout bugs found in the first redesigned screenshots and fixed:
  track-head Lock/Hide buttons were cut off at 92px (widened to 110px,
  buttons stacked under the track name, ruler + playhead offset updated)
  and the last ruler label was clipped at the right edge (now right-aligned).

## Files

- App: `~/workspace/kiru/kiru-app/` — `src/App.tsx`, `src/App.css`,
  `src/types.ts` (new Transform/Crop/Color fields + preview helpers),
  `src-tauri/src/lib.rs` (same fields, export crop/color wiring).
- This note: `~/workspace/kiru/REDESIGN.md`
- Screenshots: `~/workspace/your_files/kiru-redesign-0s.png`,
  `kiru-redesign-1s.png`, `kiru-redesign-playing.png`
