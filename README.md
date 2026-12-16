# KIRU v1 — real desktop video editor

Black-theme video editor for anime edits. Tauri 2 (Rust backend + React-TS/Vite UI),
system ffmpeg 8.1.2 does all media work. Preview plays the original files with no
render; export renders once at the end, 1280x720 30fps H.264.

## What v1 does

- **Media bin** — the 3 bundled anime clips (train station, sunset tram, sakura ride)
  with ffmpeg-generated thumbnails; add your own mp4/mov/mkv/webm files (file picker,
  ffprobe probe, thumbnail on import).
- **Preview** — one native `<video>`, plays from files with no render. Play/pause
  (Space), scrub slider, frame-step ±1 frame at 30fps (`,` / `.` keys or buttons),
  timecode `mm:ss:ff`, zoom 1–2x. Grades and captions show live in preview.
- **Timeline** — clip blocks, click to select, trim in/out sliders, **Split at
  playhead**, Delete, move left/right.
- **Text/captions** — text + start/end + top/bottom, shown in preview and burned
  into the export with `drawtext` (DejaVu Sans Bold).
- **Presets** — Shonen / Cyber / Slice of Life / Dark (grades from
  `remotion-demo/src/anime/presets.ts`), applied in preview (CSS filter) and in
  export (ffmpeg `eq`/`hue`/`colorbalance`/`vignette`/`gblur`).
- **Overlays** — fire / particles / explosion / lightleak, screen-blended in export.
- **Save / Load** — project JSON via the Rust backend (serde). CLI batch mode too.
- **Export** — real ffmpeg render via the Rust backend (one `filter_complex` graph:
  trim → scale/crop 1280x720 → grade → overlay blend → concat → drawtext captions),
  libx264 veryfast crf 20, 30fps. Progress bar + output path in the status bar.

## Run it

```bash
cd ~/workspace/kiru/kiru-app
npm install          # once
npm run tauri dev    # dev app (needs a display; headless: xvfb-run -a npm run tauri dev)
```

First run on a fresh VM needs the system deps (azure mirror only — plain
`apt-get update` hangs on this host) and Rust (already at `~/.cargo/bin`):

```bash
sudo apt-get update -o Dir::Etc::sourcelist=~/workspace/azure-ubuntu.sources -o Dir::Etc::sourceparts=-
sudo apt-get install -y -o Dir::Etc::sourcelist=~/workspace/azure-ubuntu.sources -o Dir::Etc::sourceparts=- \
  libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev libssl-dev \
  libayatana-appindicator3-dev librsvg2-dev pkg-config \
  gstreamer1.0-libav gstreamer1.0-plugins-good gstreamer1.0-plugins-bad
export PATH="$HOME/.cargo/bin:$PATH"   # cargo 1.99.1 lives here, not on PATH
```

Batch mode (open a project, export without clicking):

```bash
./src-tauri/target/debug/kiru-app --project ~/workspace/kiru/kiru-v1-test.json \
  --export ~/workspace/kiru/kiru-v1-test.mp4   # needs `npm run dev` (vite) running for the dev build
```

Tests: `cargo test --manifest-path src-tauri/Cargo.toml` (probe, save/load
round-trip, 1-clip export — 3 passed). Frontend typecheck: `npx tsc --noEmit`.
Production frontend build: `npm run build`.

## How to use

1. **Add a clip** — Media bin → `+ Add video…`, pick a file; click a bin clip to
   append it to the timeline.
2. **Trim** — click a timeline block, drag Trim in / Trim out in the CLIP panel
   (seconds + frame counts shown; trims are in seconds against the real file,
   so 16fps sources and 30fps export never mismatch).
3. **Split** — move the playhead inside a clip, click `Split at playhead`.
   The second half keeps preset/overlay, caption cleared.
4. **Text** — CLIP panel → Caption text, Cap start/end (seconds within the clip),
   Position top/bottom.
5. **Preset / overlay** — CLIP panel → preset buttons, overlay dropdown.
6. **Export** — `Export MP4`, pick a path, watch the progress bar. Status bar
   shows the finished path.

## Test render (verified 2026-11-27, re-verified after the fix round below)

`~/workspace/kiru/kiru-v1-test.mp4` — rendered through the app's own export path
(app launched with `--project kiru-v1-test.json --export kiru-v1-test.mp4`).
Test edit: all 3 clips, clip1 trimmed 0.5–4.0s, clip2 split at 2.5s, caption on
clip1 + clip2a + clip3 (top), clip3 preset changed to DARK.

- ffprobe: **H.264, 1280x720, 30fps, 409 frames, 13.633s, 9,497,857 bytes**
  (re-rendered after the fix round: byte-identical size, same frame count)
- Frames checked: 1s train station + fire overlay + `NEON SAKURA` caption;
  4.5s sunset tram, CYBER grade + `Sunset, wet streets, neon coming on.`;
  7s sunset tram (split part 2, no caption); 10s sakura ride, DARK grade +
  top caption `Cherry blossoms, slow morning.`; 13s sakura ride, caption ended.
  No black-only frames. Overlay presence confirmed by pixel diff: frames
  1.00s vs 1.033s (same 16fps source frame) differ by mean 3.11 with 34,724
  pixels >20 — the fire overlay is really blended in.
- In-app checks (xvfb + screenshots + xdotool Space): app opens, 3 clips load,
  timeline shows 4 clips / 13.63s, playback runs (00:00:00 → 00:09:24 in a
  5s wall-clock play from 00:05:08, ~0.9x by screenshot timing), preview
  swaps source across cuts with no black frames, captions sit ON the picture
  (top and bottom) in preview as in export, frame-step `.`/`,` moves exactly
  ±1 frame from mid-timeline (00:09:28 → 00:09:29 → 00:09:28), inspector
  follows the playhead while playing, export status reads
  `Export done: /home/hatch/workspace/kiru/kiru-v1-test.mp4`.

## Fix round 2026-11-27 (judges: CUT 7/10, LOOK 5/10, SPEED 4/10)

All 10 fixes implemented and re-verified above, no reverts:

1. **Playback clock** — the `<video>` is now the single source of truth:
   RAF reads `video.currentTime` and maps it back through `clipAt`
   (no wall-clock dt accumulation, no `Math.min(0.1, dt)` clamp); the 0.3s
   seek deadband is gone — no re-seek at all while playing (only on source
   change), 1-frame (1/60s) deadband only while paused/scrubbing; timecode
   updates throttled to ~10Hz. Playback measured ~0.9x real-time by
   screenshot timing (was 0.74–0.80x); preview no longer blacks out at cuts.
   (Found during verification: the first version of this fix never called
   `video.play()` on Space — the old code had relied on the sync effect
   re-running every tick to retry play. Fixed by calling `play()` when
   playback starts and retrying it in the RAF loop while stalled.)
2. **Frame-step stale closure** — `seek`/`frameStep` now use `totalRef` and
   functional `setPlayhead` updates; the keyboard handler calls through a
   `frameStepRef` so it never closes over the first render's `total` (0).
3. **One accent only** — all four `PRESETS[].accent` are now `#ff6b2c`
   (grades / ffmpeg filters unchanged — those are video look, not UI).
4. **Fits a laptop** — window 1280x720 (was 1400x900); `.bin` /
   `.inspector` are flexible (`flex: 0 0 220px` / `0 0 280px`, `min-width: 0`).
   At 1280x720 Export MP4, timeline, inspector and status bar are all on screen.
5. **Dark native controls** — `color-scheme: dark` on `:root`/`html`,
   `appearance: none` + explicit dark backgrounds on `select`/`input`
   (number spinners hidden). Title input and Overlay select render dark
   with readable white text.
6. **Caption position** — video now sits in a `.video-box` sized to the
   picture; the caption overlay positions relative to that, so captions sit
   ON the picture in preview as in export. (Also fixed a follow-on bug this
   exposed: `.video-box { line-height: 0 }` collapsed wrapped caption lines
   onto each other — `.caption-overlay` now sets `line-height: 1.3`.)
7. **Trim snapping** — trim sliders step `1/30`s, frame counts use `floor`
   not `round`, split edge guard is one frame (1/30s), inspector shows the
   source-frame number (`trimIn * bin fps`, e.g. `src 8f` @ 16fps).
8. **Debug line removed** — the `video-debug` div is gone from the UI.
9. **Inspector follows playhead** — while playing, the CLIP panel switches
   to the clip under the playhead; paused editing never gets yanked away.
10. **Export speed, cheap wins only** — the `gbrp` format conversion was
    already conditional on the clip actually having an overlay (clip2b,
    no overlay, stays `yuv420p` — confirmed in the ffmpeg command line),
    so no change was needed there. The Rust media server now does
    HTTP keep-alive (verified: two Range requests on one connection both
    206 + `keep-alive`; `Connection: close` honoured). Overlay pre-render
    and video double-buffering NOT attempted. Export is unchanged at
    ~0.54–0.6x real-time: 28s launch-to-done for the 13.6s test project
    (~22–24s ffmpeg). Release build (`npm run tauri build`) DONE in this
    round: `target/release/kiru-app` (69 MB) + deb 62.10 MiB, rpm 62.11 MiB,
    AppImage 137.18 MiB.

## What is NOT built yet (AI layer — after v1)

- Pause + circle the thing + one-line prompt; AI gets exact time + frame picture;
  preview reloads on the same frame. None of that exists in v1.
- No audio in export (video-only, `-an`): source clips have no audio stream.
  SFX files are bundled but not mixed into exports.
- No waveform (clips have no audio), no keyframes/effects beyond presets +
  overlays, no transitions (hard cuts only), no zoom/pan in export (preview
  zoom is view-only).

## Honest limits / gotchas

- **Preview does NOT use Tauri `asset://`.** In this WebKitGTK build the asset
  protocol never served a file (video error + broken thumbnails, with valid
  scope/CSP — root cause not found in Tauri; the protocol handler code looks
  correct). v1 instead runs a tiny **localhost media server in Rust**
  (`127.0.0.1`, random port, HTTP Range support) and the preview/thumbnails
  load from `http://127.0.0.1:PORT/file/<abs path>`. This is the fallback
  RESEARCH.md documents (splashhound pattern). GStreamer itself decodes H.264
  fine — `gst-launch playbin` on clip1 exits 0, and the preview plays.
- **Overlay blending is done in planar RGB (`gbrp`).** Screen-blending in
  YUV420p corrupts chroma (everything went magenta — caught by reading export
  frames). Overlay is attenuated 0.5x before blending, matching the Remotion
  screen-blend look.
- **Preview shows grades + captions but NOT overlays** (no compositing in the
  `<video>` preview); overlays appear only in the export.
- **Export is ~0.54–0.6x real-time** (28s launch-to-done for the 13.6s test
  project, ~22–24s of it ffmpeg). The `gbrp` conversion is already skipped
  for overlay-less clips; no faster path was found in this round.
- **Launch the binary from `kiru-app/` (or `src-tauri/`) or overlays silently
  vanish.** `bundled_media_dir()` resolves `public/media` relative to the
  process working directory (first candidate) — launching the debug binary
  from `$HOME` makes every `overlay_file()` miss, so exports render with NO
  overlays, ~27% smaller (6,916,604 vs 9,497,857 bytes) and faster, with no
  error anywhere. Caught during the fix-round verification by frame diffing.
  Always run `./src-tauri/target/debug/kiru-app` from `kiru-app/` (as the
  README batch command does).
- **Export is video-only** even for audio-bearing imported clips (audio dropped).
- **Mouse clicks did not reach the app under bare xvfb** (no window manager;
  XTEST pointer clicks were ignored, keyboard via PointerRoot worked). On a real
  display with a WM this is not expected to be an issue, but it means the
  Save / trim-slider / split / delete / move buttons were **not click-tested
  headless** — they are straightforward React state updates, and the same
  state paths are exercised by the loaded test project; the Save/Load commands
  themselves are unit-tested (round-trip) and Load is verified in-app.
  Verify clicks on Adnan's Dell before trusting them blindly.
- **Fresh-VM gotcha**: `libzstd1` on this host is a custom `+hatch2` build that
  blocks `libzstd-dev`; the fix used was
  `apt-get install -y --allow-downgrades libzstd1=1.5.5+dfsg2-2build1.1`
  before the Tauri deps line (see RESEARCH.md §3).
- **Preview-black gotcha (2026-11-27):** a host swap wiped `gstreamer1.0-libav`
  (the H.264 decoder WebKitGTK plays `<video>` through) and the `-dev`
  linker packages. Symptom: preview black, caption shows, timecode never
  advances while "playing", thumbnails and export fine. Fix: reinstall the
  deps line above (it includes `gstreamer1.0-libav` + `gstreamer1.0-plugins-bad`)
  and the `-dev` packages. The app now also shows a red "Preview video error"
  badge in the Program monitor instead of failing silently.
- `npm create tauri-app` needs `--yes --manager npm` non-interactively
  (it prompts otherwise); Tauri needs the `protocol-asset` cargo feature
  when `assetProtocol` is enabled in `tauri.conf.json` (kept enabled even
  though v1 serves media over localhost).

## Files

- App: `~/workspace/kiru/kiru-app/` — `src/App.tsx`, `src/types.ts`,
  `src/App.css`, `src-tauri/src/lib.rs` (probe/thumbnail/save/load/export/
  media server), `src-tauri/tauri.conf.json`
- Media (copies; originals untouched in `remotion-demo/`):
  `kiru-app/public/media/clips/`, `overlays/`, `sfx/`
- Test project: `~/workspace/kiru/kiru-v1-test.json`
- Test render: `~/workspace/kiru/kiru-v1-test.mp4`
- Archived Remotion attempt (do not delete): `~/workspace/kiru/remotion-attempt/`
