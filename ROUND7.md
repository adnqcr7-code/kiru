# KIRU Round 7 — Performance-focused improvement

Adnan (sick, 2026-12-02): "keep improving it ok idk how i cant think i am sick",
competitor Dinoctor (https://dinoctor.com/?from=youtube). No decisions asked.
Bar unchanged: above 90/100 from all four judges. **Bar NOT reached.**
Design and Code pass; Real-User and Performance fail. Scores not inflated.

## Scores (pass = strictly above 90)

| Judge | Round 6 | Round 7 | Verdict |
|---|---:|---:|---|
| Design | 88 | **91** | PASS |
| Code Reviewer | 91 | **91** | PASS |
| Real-User Tester | 90 | **88** | FAIL |
| Performance | 73 | **78** | FAIL |

Design/Code first scored 90/90 FAIL; concrete blockers were fixed and both
were re-judged on the final build (91/91). Real-User first scored 87 on a
build with a paused black-monitor regression; after the fix it re-scored 88.
Details in JUDGES7.md.

## Profiling evidence (what actually caused round-6 numbers)

Frontend investigator (code-traced):
- Startup double-load: project applied and clip 1 loaded from original source
  before proxy map resolved; proxy arrival then swapped the paused deck;
  standby pre-rolled clip 2 immediately; thumbnails, sidecar/FFmpeg/GPU
  checks (900ms) and proxy generation (+700ms) all competed with first paint.
  ~2s of pure black is pre-HTML Tauri/WebKit spawn — no HTML fix reaches it.
- Playback renders: keyframed position in the playhead signature forced
  full-app React re-render at ~60Hz on the standard project; zero memoization;
  100ms heartbeat forced 10 renders/s even without keyframes; CSS filter on
  both video decks each render.
- Seek: hold capture + full render + double ensureDeck per mousemove, no
  coalescing; preview_frame re-invoked with no frontend cache; hover warmed a
  different cache key (original path) than seek (proxy path).
- Play-start: ensureDeck + standby pre-roll before play(); pre-roll competed
  with active decoder even when the cut was seconds away.
- Black frame: hold hidden on presented-frame callback that could fire before
  the React opacity commit revealed the incoming deck.

Rust/export investigator (measured, load-confounded, directional):
- Cleanest ffmpeg-only reference ~11.47s. gbrp-before-fps and overlay-chain
  micro-skip are byte-identical. Grade-before-scale ~11.20s, PSNR 40.58dB.
  Combined quality-preserving best ~10.5s. Ultrafast 9.61s but +94% size,
  PSNR 39 — rejected as default. Naive input seeking breaks frame count —
  rejected. Threads 4 inconsistent on the 1.5-CPU share — kept threads 2.
  Captions <=~0.6s, not the problem. Decode+filter ~half, encode ~half.
- Conclusion: cold export <=8s at current quality is not plausible
  single-pass on this host. Segment cache is the <=8s path for repeat/partial
  exports; not attempted this round (correctness risk), documented below.

## Changes

Frontend (App.tsx / types.ts / App.css / math-tests.mjs):
- Startup: proxy map resolved before first deck load (1s timeout fallback,
  late map does not swap the paused startup deck); standby pre-roll deferred
  until monitor ready and (playing or boundary <4s); thumbnails, background
  checks and proxy generation deferred to first presented frame/idle;
  loadDeck skips seek when already at target.
- Playback: direct-DOM deck sync (opacity/z-index/transform/filter/clip-path,
  write-cached); signature excludes keyframed position/transition progress;
  heartbeat 100->250ms; timeline geometry cached per project; BinItem/
  ThumbBg/FilterSwatch/AspectBackdrop memoized. Keyframed playback emits
  ~4Hz in math tests (was ~60Hz).
- Seek: RAF-coalesced drag deck moves (latest target, clock immediate),
  hold capture deduped, seek/effect double-ensure deduped, frontend
  preview_frame LRU (48, resolved path+quantized time+width) shared by
  seek/hover/mask, no 8ms delay, hover uses proxy-resolved path.
- Play-start: synchronous startPlayback; standby pre-roll cancelled/paused
  when boundary >=4s and not re-prepared until tick is inside 4s.
- Black-frame: hold/cover drops only after opacity commit + presented
  non-black sample while paused; keep-outgoing cover bound to deck+clip+key,
  superseded on swap/seek/undo/redo/project; waitPresented arms
  rvfc+seeked/loadeddata+poll together (paused rvfc may never fire in
  WebKitGTK); idle standby release (~8s paused) never touches active/cover/
  pending/incoming deck, captures hold first, idle clock starts at first
  presented frame. Trade-off: legit fade-to-black paused frame can keep the
  previous hold frame until play/seek.
- Idle: standby decoder releases after ~8s paused (src cleared), re-prepares
  on play/seek/hover; thumbnail promise cache bounded at 64.
- Correctness: export overwrite confirm (exists: contract, double-click
  guard, CLI --export still overwrites); caption draft guard in the single
  commit path; incomingDeckAction play/seek/load/wait with corrective-seek
  re-arm; motion easingPhaseStart/End renormalised slices; mask paused-only
  labelling + 1-10% coverage caution; shot-preset locked/overwrite status
  honesty; proxy refresh guarded by quality + clip identity, generation
  deduped; undo/redo shared deck cleanup; hover popup intent token.
- Layout: program-head deleted (Fit beside Full), timeline 196->184px, left
  284->260px, inspector 268->256px, fake Project tree -> All/Video/Audio
  chips, Quick Start one line, duplicated controls removed (top-bar preset
  select, inspector Color/Preset/Overlay/Split rows, Lock/Hide explainer),
  inspector defaults (Transform open, Cropping/Color closed, Background
  relevance-gated opening), compact Transform, templates capped, panel
  tooltips, split original/graded filter swatches 48px with visible labels,
  status basename, Motion/effects text shortened.

Rust (lib.rs / perf.rs):
- Export graph: format=gbrp before fps; overlay scale/setsar/fps skipped when
  probe confirms 720p30 SAR 1:1; grade before scale (eq/hue/colorchannelmixer
  pre-scale; vignette and gblur stay post-scale). Bytes intentionally change.
- start_export overwrite guard (exists: error before job registration,
  broken symlinks block); batch CLI still overwrites.
- Rembg mask chain shares clip speed mapping; 1x graph unchanged.
- Keyframe easing phase parity + validation; aspect preserved through
  save/load with validation.
- preview_frame: identity-aware cache key (canonical path+mtime+size),
  allowlist, in-flight dedup, 2-ffmpeg permit cap; mask/cutout paths
  registered on load. Thumbnail identity + temp-rename; ensure_thumbnails
  dedupes paths.
- Proxy/overlay-proxy publication atomic (.part temp + rename), generation
  claim/dedup, stale-temp sweep — partial files never at final path.
- Prune/delete recheck direct non-symlink child via canonical base
  immediately before delete; ancestor symlinks followed by design (honest
  comments).
- Startup: heavy commands async + spawn_blocking; gpu_status cached;
  sidecar compute + overlay-proxy generation deferred ~6s; overlay proxy
  filename versioned -720p-v2 (10s cap now applies).
- Media server: Host must be loopback; unsatisfiable Range -> 416.

Not attempted: true 9:16 export, Mac/Windows builds, pause-circle-prompt AI
layer, segment cache. CorridorKey remains external-only, credited, untested.

## Benchmarks (before/after, methodology + load recorded)

Host: 4 vCPUs visible, 1.5-CPU cgroup share, ~7.9GB RAM, load variable.
Coordinator harness (bench-r6.py, includes Xvfb start + scrot overhead):
- Startup picture: baseline 7.20s -> 6.52s / 6.71s harness time.
  Boot shell 3.92 -> 3.54-3.71s; editor shell 4.54 -> 4.13-4.31s.
- PSS: baseline 552.0MB (WebKitWeb 440.0); after idle release 484.8MB
  (WebKitWeb 383.4) in one run; session home 561-578MB; after session
  708-713MB. Performance judge did not reproduce the 484.8MB release
  (573-576MB settled idle, 728-730MB after seeks) — release benefit is
  inconsistent and not claimed as proven.
- Batch export total incl. startup: 14.67s first run (overlay v2 generation
  competing + 1080p originals), 12.23s second run. Performance judge:
  11.44/12.32/13.49s, median 12.32s — no measurable improvement vs round 6.

Performance judge app-only measurements (x11grab/scrot, load 0.5-2.7):
- Startup picture ~2.8-3.9s, median ~3.5s (r6 4.6-5.2s; target <2s) improved.
- Idle PSS 573-576MB (target <400MB) no improvement; WebKitWeb 451-467MB.
- Playback 0.97-1.0x steady (target met); black monitor ~0.1s at first cut
  in 1 of 2 sessions plus freeze around cut.
- Play-start 0.45/0.59s first play (r6 0.4-0.9s; target <200ms) improved.
- Seek perceived median 0.50s, range 0.28-0.68s (r6 0.4-2.1s; target
  <300ms) improved; settle 1.3-1.8s.
- Export median 12.32s (target <=8s) no improvement.

Real-User judge (final build, load 1.83->0.48): startup picture ~4.6s,
caption by ~6.4s, paused picture+caption byte-identical through 18s;
play across cuts clean; seek click correct frame by ~2.6s with stale
picture meanwhile; drag-scrub picture ~3s after release; one black
caption-on-black transient in a seek sequence; frame-step drops clicks.

## Test / export evidence

- npx tsc --noEmit: clean.
- node scripts/math-tests.mjs: 259 passed, 0 failed (round 6: 177).
- npm run build: passes, 391KB JS / 119KB gzip.
- cargo test (full, before final fix round): 89 passed, 0 failed.
  Targeted after fixes: r7 12 passed + 6 passed. Linking needed recreated
  .so symlinks after host swap wiped dev libs (LIBRARY_PATH workaround).
- Standard export: 1280x720, 30fps, 409 frames, 13.633333s (ffprobe).
  Size 12,910,689 bytes vs round-6 12,940,102 (-0.23%); MD5 changed
  intentionally (grade-before-scale). PSNR vs round-6 reference:
  average 40.83dB. Performance judge: identical MD5 across 3 runs.
- Release build via npx tauri build --no-bundle (custom-protocol path).
- Host swaps wiped scrot/xdotool and WebKit runtime helpers mid-round;
  reinstalled via azure-only apt route. Plain apt-get update hangs and was
  not used (a hanging system apt-get update was killed to free the lock).

## Dinoctor comparison update

Unchanged in substance: KIRU wins editing depth, no-account local AI
(captions/background), Linux; loses simplicity/onboarding, export choice
(no true 9:16, no 2K/4K), Mac/Windows availability. Round 7 narrowed the
simplicity gap slightly (deletions, chips, one-line Quick Start, plain
labels) and startup/seek/play-start improved, but preview dominance
(~53% width), seek/scrub feel, idle memory and export speed remain the
visible gaps. No Dinoctor cloning, no video generation.

## Honest limits / remaining blockers

Architectural on this host/stack (evidence above, bar not lowered):
- Idle PSS <400MB: WebKitWeb alone 451-467MB idle + ~122MB main/network.
  Needs engine change or radically smaller WebKit footprint; standby
  release did not reproducibly move settled PSS.
- Export <=8s cold single-pass at current quality on 1.5-CPU share:
  ffmpeg-only floor ~10.5s quality-preserving. Needs segment/render cache
  (repeat exports), hardware encode, or explicit quality/size-traded fast
  preset. Untested on Adnan's Dell (real cores, possible HW encode).
- Startup picture <2s: WebKitGTK spawn + React boot ~2s before chrome.
  Cached first-frame in boot shell + lazy panels is the next lever.

Fixable blockers:
- Seek/scrub picture latency (Real-User #1): target frame visible <~300ms,
  scrub picture following drag, zero black transients, frame-step 1:1.
- Black frame at first cut intermittent (Performance 1/2 sessions).
- Preview dominance: collapsible/rail panels or slimmer timeline.
- Keyframe row delete button hidden behind horizontal scroll; Motion graph
  below fold; filter swatches near-identical; DARK descriptor truncation;
  unconditional Background/Chroma/Mask headers; small type/jargon.
- Code minors: stuck cover on seek-without-hold path; legit-black hold
  trade-off; waitPresented proof/rvfc cancel; proxy follower jobId window;
  aspect validation only at save/load.
- True 9:16 export, Mac/Windows builds, pause-circle-prompt AI layer:
  still unbuilt. Mask preview paused-only; rembg quality is a model limit.
  Mouse tested only under Xvfb, not a real display.

Screenshots (reviewed): ~/workspace/your_files/kiru-r7-home.png,
kiru-r7-effects.png, kiru-r7-export-dialog.png.
