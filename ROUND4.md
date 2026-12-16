# KIRU Round 4 — Auto Captions + Background Remover + Performance

Date: 2026-11-29. Two parallel parts sharing one tree (`kiru-app/`).

- **Part A — Auto captions + background remover** (faster-whisper sidecar,
  MediaPipe preview, rembg export, CorridorKey external/GPU-gated):
  _Part A builder owns this section — see RESEARCH4.md for the research._
- **Part B — VANTAGE performance mission, phases 2–7** (this section):
  audit baseline in PERF-AUDIT.md; implementation in
  `kiru-app/src-tauri/src/perf.rs` (+ small lib.rs/App.tsx integration).

## Part A — auto captions + background remover

Built 2026-11-29. All of v1 + redesign + round 2 + round 3 still works;
nothing was removed or renamed. No video generation. Full research,
licence notes and credit wording: `RESEARCH4.md`.

### Auto captions — which path is active and why

- **Engine: faster-whisper, local, free.** `tiny.en` by default (75 MB,
  6.5 s per 50.5 s of speech on this host, 7.8x realtime), `base.en`
  toggle (145 MB, 9.5 s). Models download lazily on first use into
  app-data `models/` (never `/tmp` — 512 MB tmpfs), with size shown and
  progress; the model is released after the job.
- **Sidecar: `kiru-app/sidecar/caption.py`.** Runs in a short-lived
  Python process spawned through Part B's AI resource manager
  (`perf::ai_start_job` — max 1 concurrent AI job, ~1.5 GiB budget,
  cancel kills the process). FFmpeg decodes the audio to 16 kHz mono
  float32 and passes a NumPy array — faster-whisper 1.2.1 + current
  PyAV crashes on file paths, so paths are never passed.
- **Source:** the selected clip's own audio, an A1 audio clip, or a
  picked audio file. If the selected clip has no audio the panel says
  so plainly ("This clip has no audio stream — the bundled clips have
  none. Pick an A1 audio clip or choose a file.") instead of failing.
  The 3 bundled anime clips have NO audio — captions were tested on
  real TTS narration (`r4-test-media/neural-narration.mp3`, 50.5 s →
  28 cues, 135 words).
- **Timeline:** words become editable caption blocks on V3
  (`autoCaptions` on the clip, split at clip boundaries), editable
  after generation (per-cue edit + delete, Clear), and burned into
  export with the same style/position as single captions. The single
  `captionText` is cleared when auto captions land, so they never
  double up. The preview shows the active auto cue over the single
  caption when one is live.
- **Verified:** batch export of a 3-clip + narration project,
  1280x720 30fps 15.2 s, 456 frames, narration mixed in; frames at
  0.5 s / 2.5 s / 7 s / 11 s show the cues burned in and in sync.

### Background remover — which path is active and why

Two paths, picked by the **Screen** dropdown in the Inspector's
Background section (No screen / Green / Blue):

- **No screen — MediaPipe preview + rembg export.**
  - *Preview (click the subject):* MediaPipe selfie segmentation
    (Apache-2.0, 249 KB model) — people only, soft edges, ~17–20 ms
    inference, ~2 s wall per one-shot call including process spawn.
    Click a person in the Program monitor and the cutout appears over
    a checkerboard with a click marker and coverage/confidence label.
  - *Export:* rembg `u2net` (Apache-2.0, 176 MB) — any salient
    object, ~1.8 s/frame at 1024x576, frames sampled at 10 fps and
    stepped to 30 fps in export. Background job with progress +
    cancel; output is a grayscale `mask.mp4` plus an RGBA ProRes 4444
    `cutout.mov` (the transparent deliverable). The export composites
    the subject over the chosen background (Transparent / Black /
    White / Green / Blue).
  - **Licence trap, handled:** rembg's default model since 2.0.86 is
    `bria-rmbg` (commercial, CC BY-NC). KIRU ALWAYS names the model
    explicitly (`new_session("u2net")`); the sidecar refuses
    `bria-rmbg` outright. The UI says "rembg u2net (Apache-2.0)".
- **Green / Blue screen — improved FFmpeg chroma key + CorridorKey.**
  - The built-in chroma key is improved over round 3: `hqdn3d`
    denoise before keying plus an alpha blur when Edge softness > 0
    (new slider, 0–3 px, default 1.5). Old behaviour is preserved at
    0. The Screen dropdown sets the key colour for you
    (green #00FF00, blue #0000FF).
  - **CorridorKey is an OPTIONAL external tool, never bundled.**
    The "Key it (CorridorKey)" button is disabled unless an NVIDIA
    GPU is detected AND CorridorKey is installed. On this host (no
    GPU) it shows: "AI Key (CorridorKey) needs an NVIDIA GPU — this
    machine has none, so the button is off. Built-in chroma key and
    background removal above still work. CorridorKey is free from
    github.com/nikopueringer/CorridorKey — if you run KIRU on a GPU
    machine later, it will light up." Credit line in the panel:
    "Background keying powered by CorridorKey, © Corridor Digital —
    github.com/nikopueringer/CorridorKey — licensed under a CC
    BY-NC-SA 4.0 variation (not open source). CorridorKey is not
    bundled with KIRU; it runs from your own separate install.
    Commercial embedding needs an agreement:
    contact@corridordigital.com." CorridorKey needs a GPU (v1 6–8 GB
    VRAM, v2 RTX 30-series+ / 4 GB VRAM) and was NOT tested here —
    there is no GPU and no install on this host.
- **Verified live in the app (xvfb, 1280x720):** click on the man in
  the HotDrama person clip → cutout over checkerboard, "person 58%
  of frame · clicked point 100%", status "Cutout preview ready".
  Batch export of the rembg project: 1280x720 30fps 5.03 s, 151
  frames — the man, phone and hand over solid blue, red room gone.
  u2net mask checked frame by frame: head, torso, arm, hand and
  phone kept; background black.

### Bugs found by live verification (all fixed in this round)

1. **Apostrophes broke every caption export.** Whisper writes
   "That's", "it's", "don't" — and ffmpeg's filter parser does NOT
   honour `\'` inside a quoted drawtext value, so the quote ended
   early and the comma in `enable='between(t,6.401,…)'` was read as
   a filter separator ("No such filter: '6.401'"). Fix:
   `escape_drawtext` now rewrites `'` to the typographic apostrophe
   U+2019, which renders identically and needs no escaping. This
   also fixed single captions with apostrophes. The r4 captions test
   now uses "That's a neural network." as a cue on purpose.
2. **Long cues overflowed the frame.** A 41-char cue at 56px is
   ~1380px wide — "Imagine a machine that learns the way you" lost
   its first and last letters in export. Fix: `drawtext_spec`
   auto-fits the font (56px down to 30px, ~1160px target) for every
   caption, including typewriter prefixes; short text is unchanged.
3. **Click-subject cutout failed with a SecurityError.** The preview
   video comes from KIRU's localhost media server; without
   `crossOrigin="anonymous"` on the `<video>` the canvas is tainted
   and `toDataURL()` throws "The operation is insecure". Fix: the
   attribute on the main monitor video (the server already sent
   `Access-Control-Allow-Origin: *`). Same root cause had silently
   disabled the seek-hold frame since round 3 (its snapshot threw
   too) — holds now work as designed.
4. **`/tmp` filled up and killed the first full test run** (12
   failures, all "No space left on device"). The 333 MB rembg job
   output lived in `/tmp`; test media now lives in
   `workspace/kiru/r4-test-media/` (workspace disk, not tmpfs).

### Tests

- `tsc --noEmit` clean; `npm run build` passes; `cargo test
  --release`: **58 passed, 2 failed → fixed → 60/60 pass** (see
  below for what the 2 failures were).
- New tests: `r4_auto_captions_export` (2 cues burn in; frame luma
  differs from plain export), `r4_rembg_export_composites_over_
  background` (red background lands — corner VAVG 255 vs 154 for the
  original), `r4_improved_chroma_exports` (pure green keys out),
  `r4_validation_rejects_bad_cues_and_masks`,
  `r4_old_project_json_still_loads` (old JSON loads with empty cues,
  no bgRemoval, edge_softness 1.5), plus auto-fit assertions in
  `caption_anim_specs` (41 chars → 45px, "do." stays 56px).
- The 2 failures found by the full run were both test bugs, not
  product bugs: (a) the chroma threshold assumed full-range black
  (Y=0) but limited-range YUV black is Y=16 — the frame was pure
  black, the threshold was wrong (now <20); (b) the red-channel
  helper used `extractplanes=r + signalstats`, which ffmpeg 8.1.2
  refuses (EINVAL) — replaced by corner-crop VAVG. The rembg frame
  count (151 vs 150) is an exact-boundary ffmpeg frame, accepted
  as 150–151.
- `run_corridorkey` is untested (no GPU, no install). `segment_frame`
  (MediaPipe one-shot) is exercised live in the app, not by a Rust
  test.

### Honest limits

- Bundled anime clips have no audio and no person — captions and
  background removal need the user's own media.
- MediaPipe preview is people-only with soft edges (256x256 model);
  hair edges bleed a little and a held phone comes along with the
  person. It is click-triggered (~2 s), not live per-frame video.
- rembg is slow on CPU: ~1.8 s/frame, a 5 s clip takes ~1.5–4 min
  (8.3 min wall under load in testing) as a background job; masks
  are sampled at 10 fps and stepped to 30 fps, so fast motion
  smears slightly.
- H.264 has no alpha: "Transparent" in the MP4 means black. The
  RGBA ProRes 4444 cutout is the transparent deliverable.
- A vertical (9:16) clip in a 16:9 project is cropped to fill, so
  the top of the head is cut in the bg-removal demo export — that
  is the existing aspect fit, not a mask error.
- CorridorKey is GPU-gated and untested here; the v1/v2
  `run_corridorkey` command paths have never run.
- Mouse clicks were never tested on a real display — the xvfb
  clicks in this round DID reach the app (buttons, tabs, monitor),
  but check on the Dell.
- AI jobs run one at a time (Part B manager, default 1) — a rembg
  job blocks a caption job until it finishes or is cancelled.

## Part B — what changed, per phase

### Phase 2 — biggest RAM bottlenecks
- **Bounded LRU frame cache** (`perf.rs::FrameCache`): decoded preview
  frames as JPEG bytes, bounded by BOTH bytes (default 64 MiB) and entry
  count (default 128), LRU eviction, hit/miss/evicted stats. Command
  `preview_frame(path, t, width)` (fast `-ss` keyframe seek, `-q:v 5`);
  the timeline ruler hover preview is its real consumer — a second hover
  at the same time costs no decode.
- **Probe cache**: ffprobe results cached in memory + disk JSON
  (`probe-cache.json`, 256 entries), keyed by path+mtime+size so an
  edited file is never served stale. ffprobe was ~90–160 ms per clip
  and ran on every import, start and export validation; warm starts now
  do ~0 ffprobe calls.
- **Configurable cache limits**: `PerfSettings` (`cacheMaxMb`,
  `cacheMaxFrames`) in the Performance panel + persisted to
  `perf-settings.json`; lowering the limits prunes the cache at once.
- **Lazy media loading**: `default_clips_fast` (probes in parallel via
  `thread::scope`, no thumbnails) → first paint; `ensure_thumbnails`
  runs after first paint and patches bin thumbs in as they land. Bin
  `<img>`s are `loading="lazy"`.
- **Release unused decoded frames**: `release_caches` drops the frame
  cache + in-memory probe cache (disk cache kept — it is the warm-start
  cache). Runs from the panel button and automatically after 60 s idle.
- **No duplicate buffers / no unbounded caches**: export jobs map was
  already bounded (32); the new managed-jobs registry prunes finished
  jobs past 64→32; the media-server allowlist is a set of paths (tiny);
  the probe cache is capped at 256 entries.
- **Media server**: `Cache-Control: public, max-age=86400` for immutable
  content (bundled media / thumbs / proxies / overlay pre-scales — all
  under the allowed dirs); `no-cache` stays for user files and export
  targets, which can be re-rendered at the same path. Connections
  capped at 32 (was: unbounded thread per connection).

### Phase 3 — decode / render / cache
- **Hardware-accel detection with software fallback** (`detect_hwaccel`,
  `encoder_for`): ffmpeg's encoder list alone is NOT proof — vaapi
  needs a `/dev/dri/renderD*` node, NVENC needs working `nvidia-smi`.
  On this host neither exists, so detection returns `none` and exports
  use libx264 (verified by test). When a GPU is detected, `auto`
  selects `h264_vaapi` (+ `format=nv12,hwupload` before `[vout]`) or
  `h264_nvenc`; explicit `vaapi`/`nvenc` with no device falls back to
  software instead of failing. **The vaapi/nvenc export branches are
  untested on this host (no GPU) — they need a run on Adnan's Dell.**
- **Export threads pinned to the CPU share**: `-threads 2` by default
  (setting `exportThreads`, 1–8). The audit found ffmpeg's default
  (4 visible cores) oversubscribes the 1.5-CPU cell share.
- **Overlay 720p pre-scale**: 1080p overlays are re-encoded once to
  720p in a background thread at startup (`-threads 1`, capped at
  10 s of source because the export loops overlays — fire's full 60 s
  costs ~240 s, 10 s costs ~40 s, measured) and cached under
  `overlay-720p/`. The export uses the pre-scale when ready and the
  1080p original otherwise — generation never stalls an export.
  lightleak is already 1280×720 and is left alone. Note: the
  fire-720p.mp4 on disk at sign-off (27.8 MB) is still the full
  60 s proxy generated by the pre-cap build; the 10 s cap only
  applies when it is regenerated (delete it and it comes back
  ~5 MB).
- **Async decode / fewer copies**: thumbnail + probe work moved off
  the first-paint path and parallelised; the export graph itself is
  unchanged (same filters, same 409-frame output).

### Phase 4 — timeline + UI responsiveness
- **RAF full re-render fixed**: the tick called `setPlayhead` every
  video frame (~60 fps), re-rendering the whole 3,135-line App.
  `shouldEmitPlayhead` (types.ts, unit-tested in math-tests.mjs)
  now emits at most once per VIDEO frame (30 Hz) — the video itself
  is 30 fps, so fades and the typewriter still advance per video
  frame with no visible stepping (unlike the old 100 ms throttle the
  code deliberately reverted). Per-frame timecode + scrubber marker
  still update every frame via direct DOM writes (`syncClockDom`).
  Always emits on a clip change, so a cut never waits for the next
  33 ms bucket.
- **No expensive work on the UI thread**: exports, proxy generation,
  overlay pre-scales and AI sidecars all run on Rust worker threads
  or child processes; the UI only polls status.
- **Lazy thumbnails** (see Phase 2) and **no blocking file ops** on
  the first-paint path (save/load were already async `invoke` calls).

### Phase 5 — AI inference resources (coordination with Part A)
- **One manager, no duplication**: `perf::ai_start_job` /
  `perf::ai_status` / `perf::ai_release_all` / `perf::cancel_job` is
  the coordination surface Part A plugs into — Part A's sidecar
  launchers (`start_caption_job`, `start_rembg_job`,
  `run_corridorkey` in lib.rs) spawn through it; there is no second
  job system. Part A owns the sidecar scripts, model downloads and
  progress mapping; this module enforces the budgets around them.
- **Lazy load**: a model counts as loaded only while a job for it
  runs; nothing loads at startup.
- **Session reuse**: refcounted models — two jobs for the same model
  share one loaded session, and the memory budget counts distinct
  loaded models once.
- **Budgets**: max concurrent jobs (default 1) + advisory memory
  budget (default 1536 MiB). Estimates are the RESEARCH4 peaks:
  Whisper tiny/base/small 1500 MiB (small int8 is 1,477 MiB in the
  faster-whisper benchmark), rembg u2net/isnet 1500 MiB, u2netp 500,
  MediaPipe 100, CorridorKey 2000 MiB host RAM (its ~6 GB is VRAM,
  gated separately by Part A's GPU check).
- **Async + cancelable**: every job is a sidecar child process in the
  managed-jobs registry; cancel kills it (verified by test with a
  dummy `sleep` sidecar). **Release after use**: the refcount drops
  when the job ends; at zero the session is gone (sidecar exits, RAM
  freed).
- **ONNX / quantized**: no ONNX Runtime is embedded in the Rust core
  — inference runs in Part A's Python sidecar, which uses ONNX
  Runtime int8 (faster-whisper) and u2net ONNX (rembg). This module
  does not pick models.

### Phase 6 — proxy system
- **Background low-res proxies**: `ensure_proxy(path, quality)`
  spawns an ffmpeg job (`libx264 veryfast crf 28`, AAC audio kept so
  preview sound works) on a worker thread with progress + cancel.
  Content-addressed filenames (`<hash>-<quality>.mp4`, hash covers
  path+mtime+size+quality) — re-generating is a no-op, no duplicates;
  a running job for the same output is reused, not doubled.
- **User picks quality**: Performance panel — Off / 480p / 720p.
  Sources already at/below the proxy width need no proxy.
- **Editing only, originals for export**: preview (`previewUrl`) uses
  the proxy when one exists; `assert_no_proxy_sources` rejects any
  proxy path in `validate_project` (GUI + batch) AND in `run_export`
  (direct callers) — a proxy can never leak into an export. Tested.
- **Regenerate / delete**: deleting removes all proxy files (frees
  disk, preview falls back to originals); re-generating after a
  source edit produces a new hash, so stale proxies are never used.
  `list_proxies` shows count + size.

### Phase 7 — adaptive performance engine
- **Monitor** (no constant hardware polling): the RAF tick measures
  video-time advance vs wall clock in 1 s windows while playing;
  `perf_stats` (RSS, system free RAM, cache/proxy/media-conn stats)
  is polled at 2 s ONLY while the Performance panel is open.
- **Lower preview resolution under pressure**: <0.8× real-time for 3
  windows steps Full → Balanced (CSS grade off the preview) →
  Low (grade + preload pre-roll off). >0.95× for 10 windows steps
  back up; pausing resets to Full at once. Mode is always visible
  in the status bar; proxy use is shown too.
- **Release resources when idle**: 60 s idle (not playing, no input)
  → `release_caches` (see Phase 2).
- **Schedule AI tasks**: max-concurrent + memory budget (Phase 5)
  is the scheduler — an AI job that would exceed either is refused
  with a plain error instead of starting and OOMing.

## Verification (Part B)

- `tsc` clean (re-checked 2026-11-29 22:39); `npm run build` passes
  (dist JS 342.7 KB, was 308 KiB — Part A + Part B UI);
  `node scripts/math-tests.mjs`: 45 passed, 0 failed (incl. 5 new
  `shouldEmitPlayhead` cases).
- `cargo test --release --lib`: **60 passed, 0 failed** (150 s,
  final run 2026-11-29 22:40, current source). All 12 `perf::`
  tests pass; all 5 `r4_` tests pass.
- Part A test-helper fix (applied by Part B, test-only):
  `frame_mean_luma`/`frame_mean_red` parsed stderr for `YAVG=`,
  but ffmpeg 8.1.2 only exposes signalstats via frame metadata —
  fixed to `metadata=print:key=lavfi.signalstats.YAVG`, verified by
  hand: `lavfi.signalstats.YAVG=104.011`. This fixed
  `r4_auto_captions_export`.
- Two Part A tests failed mid-session and were investigated by
  Part B, then fixed by Part A in their later edits (both green
  in the final run): `r4_improved_chroma_exports` — keyed green
  frame mean luma 16 vs threshold <12, identical at export
  threads 2 and 4, so not a Part B regression (Part A's key
  leaves residue / threshold too tight);
  `r4_rembg_export_composites_over_background` — 151 frames vs 150
  expected on a 24 fps source, where the round-3 frame cap
  explicitly allows 151 (ceil(5.0×30+ε)).
- Re-export of `kiru-v1-test.json` via the app (batch mode) + ffprobe:
  see benchmark table. Any frame/size change vs the audit baseline
  (409 frames / 13.633 s / 13,043,176 bytes / MD5 `13ac8927…`) is
  explained there.
- GUI verified live under Xvfb 1280×800 (screenshots in
  `~/workspace/your_files/kiru-r4-perf-*.png`, each read by the
  agent): Performance panel top (Adaptive + Hardware, incl. the
  "No usable GPU — software libx264" detection text), panel
  scrolled to Editing Proxies + Caches (480p, 64 MB / 128 entries,
  27 probe entries) and to AI Resources + Live Stats (0/1 jobs,
  0/1536 MB, App RAM 161 MB), proxy generation end-to-end (button
  → "3 proxies · 1.4 MB" + status "Proxies ready (480p)" + orange
  "Proxies: 480p" chip), playback at 0.83× with the cut to clip 2
  showing the right frame, ruler hover preview (floating 320 px
  frame), split to 4 clips ("Split Train station — cherry blossom
  at 00:02:26").

## Benchmarks — before (PERF-AUDIT.md) vs after (measured 2026-11-29)

Same methodology as the audit (Xvfb 1280×800, screenshot poll every
0.5 s, `/proc` sampling, batch export of `kiru-v1-test.json`). The
after-numbers were measured on the release binary built 2026-11-29
22:28 (Part B code + Part A's latest). Two export runs were discarded
as contended (18.7 s with a concurrent LTO link, 51.4 s with Part A's
full test suite running) — host contention, not code.

| # | Measurement | Before (audit) | After (Part B) | Notes |
|---|---|---|---|---|
| B1 | Cold startup, first paint / full UI | ~2.9 s / ~4.1 s | UI shell painted ~2.0 s; project usable ~13–15 s | Shell is faster (probes/thumbs no longer block first paint). Usable-with-project is SLOWER — see "Startup blocker" below: Part A's `sidecar_status` blocks the invoke queue for ~10 s with sequential `python -c "import …"` checks. Not Part B code. |
| B2 | Idle RAM / CPU | ~694 MB / ~0.2% | ~709–719 MB / 0% over 10 s when settled | Settled: main 157 MB + WebKit 497 MB + Network 55 MB. (12% WebKit CPU in the first ~30 s while thumbs/preview settle — gone by 30 s.) Essentially unchanged. |
| B3 | Playback RAM / CPU / speed | ~700–730 MB / WebKit 113–126% / 0.84× | ~820 MB / WebKit 92% / 0.83× | Speed unchanged (still CPU-bound GStreamer decode). WebKit CPU lower (92% vs ~120% — fewer React re-renders at 30 Hz). RAM higher during playback (WebKit 609 MB vs 516 MB idle — video buffers). Cut at 5.06 s showed the correct next-clip frame, no black frame. |
| B4 | Split responsiveness | <0.7 s | <1.5 s observed (4 clips + status msg in the screenshot 1 s after the click) | Consistent with <0.7 s; no regression. Split at a clip boundary is correctly refused with "move the playhead inside a clip first". |
| B5 | Preview latency (seek → frame) | Not precisely measured; monitor black 0.7 s after a seek once | Ruler hover preview works (320 px frame floats under the cursor within ~2 s of hover). Playback cuts show the correct frame immediately. | Ruler-click seek latency not re-measured (audit B4 noted ruler-click seek failing; not a Part B change). |
| B6 | True in-app export (409 f, 13.633 s) | 14.5–15.1 s, 0.91–0.94×, 13,043,176 B, MD5 `13ac8927…` | **12.61 s and 12.79 s, 1.06–1.08×, 12,940,102 B, MD5 `106e5ba5…`** | Deterministic — 4 identical MD5s (incl. Part A's test baseline). Control run at threads=4: 15.80 s (0.86×) — threads=2 is the right default on this 1.5-CPU host. Size/MD5 change vs baseline explained below. |
| B11 | ffprobe per clip | ~90–160 ms, sequential, every start | 0 on a warm start (disk probe cache; panel showed 27 entries); parallel on a cold start | Probe cache is keyed by path+mtime+size, so edited files are never served stale. |
| B12 | Thumbnail per clip | ~335 ms, sequential, before first paint | Parallel, after first paint; bin thumbs present by ~15 s | First paint no longer waits for thumbnails. |

### Export byte change, explained
- Frames/duration are identical (409 / 13.633 s). Size 13,043,176 →
  12,940,102 B (−0.8%), MD5 changed.
- Pixel-diff of the new output vs the audit baseline file:
  @1 s (fire overlay) mean abs diff 2.96/255, @5 s (particles)
  7.86/255, @10 s (lightleak — already 720p in both) 1.02/255.
  So the visible difference is the 720p fire/particles overlays plus
  x264 thread-count variation (threads 2 vs 4); the lightleak scene
  differs only by encoder noise.
- A 22:03 build of the same tree produced 12,932,983 B
  (MD5 `5f9280f4…`) with identical threads/proxy inputs; the 7 KB
  (0.05%) difference to the 22:28 build is unattributed — Part A
  edited lib.rs in between, and there is no git history to diff.
  It is not a Part B effect (threads and overlay proxy were the
  same in both runs), and the current binary is deterministic.

### Startup blocker (found while benchmarking — Part A code, not Part B)
- Symptom: the GUI paints its shell at ~2 s but the default project
  does not load and the status bar stays on "Starting KIRU…" until
  ~13–15 s; clicks on tabs do nothing before that (the window is
  offset (10,10) under Xvfb, so xdotool clicks also need +10,+10).
- Root cause (measured): the mount effect fires Part A's
  `sidecar_status` (fire-and-forget, App.tsx:868). It is a
  synchronous Tauri command, and sync commands serialize on the
  main thread: it spawns `.r4venv/bin/python -c "import
  faster_whisper"`, then `import rembg`, then `import mediapipe`,
  each taking seconds (observed one `import rembg` child living
  ~8 s). While the main thread sits in `wait4` for python, no
  other invoke completes — `media_server_url`, `ffmpeg_version`
  and `default_clips_fast` all queue behind it. Thread states
  confirmed: main thread `do_wait` at 7/10/13 s, WebKit process
  idle (1 jiffy / 3 s). Once the imports finish, the project
  loads normally (3 clips, thumbs, preview frame).
- Fix (for Part A, not applied here — it is their command):
  make `sidecar_status` async (or run the imports on a worker
  thread), or defer it until after first paint, or cache the
  module check on disk. The `gpu_status` call beside it is fast.
- Impact on the table: B1 "usable" regressed 4.1 s → ~14 s
  because of this, while B1 "first paint" improved 2.9 s → 2.0 s
  from the Part B startup changes. Do not read the B1 row as a
  Part B regression.

## Honest limits (Part B)

- Export is still a full CPU re-encode (~1× real-time on this host):
  proxies help preview/scrub, not export; there is no selective
  re-render of unchanged clips and no usable GPU/VA-API device here.
- The vaapi/nvenc export branches are written but UNVERIFIED (no GPU
  on this host) — they need a run on Adnan's Dell before trusting them.
- Playback is still software GStreamer decode in WebKit; the 30 Hz
  throttle halves React re-renders but the decoder still burns >1
  core on this 1.5-CPU share. 1080p timelines were not re-tested.
- The frame cache holds decoded JPEGs for hover/scrub previews only —
  there is still no decoded-frame ring buffer feeding the `<video>`
  element, so a cut is still a source swap + re-seek (the preload
  element + hold frame are the mitigation, as before).
- The overlay 720p pre-scale saves decode/scale per export frame but
  costs a one-time ~40 s background job for fire (10 s cap); the
  per-export saving on the v1 project is small (see table).
- `npm run build` / `cargo test` / `tsc` were all green at sign-off
  (60/60 Rust tests, 45/45 math tests, tsc clean); Part A owns its
  own UI gaps (e.g. CorridorKey untested, no GPU).

## Fix round + re-judge (2026-11-29/30)

First judging: Design 75, Code 72, Real-User 78, Performance 73 —
none above 90. Two fix agents addressed every fail item, then all four
judges re-judged. Full record: `JUDGES4.md`.

### What the fix round changed

- **Correctness:** caption timing on sped clips fixed via
  `outputTimeForSource` (TS + Rust tests, speed-2 repro); one
  `AI_START_LOCK` + pipe drainers + job timeouts; export guard extended
  to `proxies/`/`overlay-720p/`/`ai/`/`progress/` + mask/cutout paths,
  missing mask is an error, `ai_start_job`/`cancel_job` removed from the
  Tauri handler; caption hash includes duration + mtime + size with stale
  delete; cancel is its own terminal state; cue cap 42; CorridorKey VRAM
  gate (≥6144 MB); rembg pruning (newest 3, 1 GiB) + delete control;
  click-a-person maps clicks through the clip transform, cutout framed
  identically, honest "No person found" + rembg fallback, × close fixed;
  `segment_frame` async. Tests after fixes: cargo 64 passed, math 58.
- **UX + performance:** Background open by default, Perf copy in plain
  words, one adaptive state, hold frame on pause/seek, Key-it contrast,
  proxy line clarified, trim labels simplified; proxies ON by default
  (480p), adaptive trigger 0.8 → 0.9, seek fetches the target frame;
  edge-drag trim, split-with-nudge, ruler-click seek, caption local-state
  input, Space on fresh launch. Measured playback ~0.93× (windows
  1.03× / 0.74× / 1.02×); export 12,720 ms, 409 frames, byte-identical
  MD5 `106e5ba5…`. Also fixed a real build trap: plain
  `cargo build --release` produces a broken dev-URL binary — the
  `custom-protocol` Tauri feature was added to Cargo.toml; production
  binaries must be built with `npx tauri build`.
- **Startup fix (before judging):** `sidecar_status` is now a cached
  background check (parallel Python import probes); project usable in
  ~3.5s instead of ~9s warm (~13–15s cold). Tests 60 passed; re-export
  409 frames / 13.633s, 12,940,102 B.

### Re-judge scores

| Judge | Round 1 | Re-judge | Verdict |
|---|---|---|---|
| Design | 75 | 74 | FAIL |
| Code Reviewer | 72 | **91** | **PASS** |
| Real-User Tester | 78 | 83 | FAIL |
| Performance | 73 | 58 | FAIL |

Only the Code Reviewer cleared 90. Honest reading:

- **Design 74:** copy/Background fixes are real, but the black paused
  preview still fails (monitor black 0.5s after pause, frame back ~5s
  later), the timeline mutated twice with no edit gesture (phantom trim
  + split, trigger unidentified), and Background is ~600px tall, not
  ~380px.
- **Code 91 (pass, marginal):** all 10 fixes verified in code; tests
  65 passed. Remaining: old projects with buggy cues never migrated;
  click mapping ignores crop/mask; per-click mediapipe dirs never
  pruned; exports still cannot be cancelled; GPU paths untested here.
- **Real-User 83:** click-a-person honesty + rembg fallback end-to-end
  work, Space without prior click works, export 409 frames. Still
  broken: split grows the timeline +0.29s at a boundary; caption drops
  fast keystrokes (8/18 at 12ms); playback stalls ~0.15× across the
  6.0s clip boundary; ruler dead zone + 1.5–3s seeks; rembg export
  frame at 1s is nearly black (no mask preview to warn the user).
- **Performance 58:** re-measured playback 0.36× (run 1, ~7s freeze at
  the cut at 10.12s) and 0.61–0.65× (run 3); export 0.71–0.85×. The
  fix agents' 0.93× / 12.7s did not reproduce — host strain is a real
  confound (load avg up to 3.23, swap in use, a second KIRU instance
  running), but a 7s freeze is not explained by it, and the fix agents'
  own best numbers still miss the bar. Mechanisms verified shipped:
  proxies on by default, adaptive engaging, monitor never black,
  deterministic export. The root fix — a pre-rolled decoder / frame
  ring buffer — was explicitly not built, and the per-frame full
  re-render (audit #3) is still untouched.

### Benchmarks before → after (round 4)

| Metric | Audit baseline | After (best measured) |
|---|---|---|
| Cold startup (first paint / usable) | ~2.9s / ~4.1s | ~2.5–3.0s / ~3.0s |
| Idle RAM / CPU | ~694 MB / 0.2% | ~592–660 MB / ~0% |
| Playback speed | 0.84× | 0.83–0.93× claimed; 0.36–0.65× re-measured under load |
| Export (409f / 13.633s) | 14.5–15.1s (0.91–0.94×) | 12.6–13.1s best (1.04–1.08×); 16.1–19.3s under load (0.71–0.85×) |
| Export determinism | MD5-identical | MD5 `106e5ba5…`, 12,940,102 B, identical across runs |

### What would unblock 90

Design: synchronous hold-frame paint inside the pause handler; fix the
phantom trim/split; shrink Background toward ~380px. Code (passed):
cue version-stamp + migration flag; crop/mask into click mapping;
prune per-click mediapipe dirs; export cancel. Real-User:
duration-preserving split; caption input that keeps fast keystrokes;
clip-change decode stall; full ruler band + sub-1s seeks; mask preview
before export. Performance: pre-rolled decoder / frame ring buffer;
profile the video-element starvation; fix the per-frame full re-render;
clean-host export re-test.
