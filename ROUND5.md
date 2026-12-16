# KIRU Round 5

Date: 2026-12-02/03. Coordinator round after Adnan said "keep improving
it ok idk how i cant think i am sick." No decisions were asked of him.
Black theme, plain UI, no emojis in UI, no video generation, no rename.
CorridorKey remains external-only, credited, not bundled, not tested
here (no suitable GPU).

## Verdict first

**The above-90 bar was NOT reached.** Fresh judges: Design **83**,
Code Reviewer **87**, Real-User Tester **89**, Performance **74** —
all FAIL (pass is >90). Round 4 was 74 / 91 / 83 / 58, so three
judges improved and Code dropped below its round-4 pass. Scores were
not inflated. Details in `JUDGES5.md`.

## What changed

- **Playback**: two pre-rolled decoder decks. Standby loads, seeks
  back, plays muted into trim-in, parks there; hard cuts/fades swap
  without load/seek on the active path; contiguous split joins stay
  on one decoder; xfade incoming plays underneath. Adaptive Low
  drops preview grade only — pre-roll stays on. Proxy URL tracked per
  deck (fixes same-file corrective-seek skip). Swap holds the
  outgoing frame until the incoming deck presents
  (requestVideoFrameCallback, strict while playing).
- **Render reduction**: exact playhead in refs; timecode/marker/
  scrubber via direct DOM writes; React emits only on visual
  signature change or 100ms heartbeat (~10Hz in plain playback).
- **Pause/seek**: synchronous direct-DOM hold canvas, black captures
  never overwrite the last good frame, hold clears only on presented
  frame, seek-to-presented-frame is a no-op, full ruler band
  clickable/draggable.
- **Timeline integrity**: pure `splitClipAt` clamps/refuses cuts that
  would shrink transition overlaps and grow total duration; status
  reports actual cut/nudge; motion/speed boundary keyframes;
  captions/cues partitioned across the cut. Phantom guards: trim
  handles need >5px movement, invisible handles have no hit area,
  wheel over sliders no longer changes values, Split button blur +
  Space keyup guard.
- **Caption editing**: local draft buffers, ~200ms debounced commit,
  flush on blur/Enter/unmount, identity-keyed inputs. Cue version
  stamp: new cues v2; old cues marked stale with a plain-word
  warning, never silently retimed; regenerate or keep timing.
- **Background UX**: compact grid fitting one inspector viewport at
  1280×720; rembg two-step confirmation with time estimate and
  near-empty/anime risk; ready mask shows thumbnail + estimated
  subject coverage with warnings under 1% / over 99%; crop/mask-
  aware click mapping.
- **Export**: presets 720p30 (default), 1080p30/60 honestly labelled
  "(upscaled)", 720p24; cancel export in menu and status bar;
  partial output removed on cancel. Default graph unchanged.
- **Code quality**: cue migration in TS+Rust, MediaPipe/caption temp
  pruning with path checks, proxy export guard preserved.
- **Post-judge iteration** (after scores above were given, so not
  re-scored): Ctrl+Z/Ctrl+Shift+Z undo/redo + Edit-menu entries
  (clip edits only), export progress percent fixed (ffmpeg truncates
  the progress file and wiped the total header; total now stored on
  the job), ensure-swap no longer hides the hold immediately, split
  refuses NaN offsets and clears the replayed rembg mask/cutout on
  the second half, smallest UI type bumped 10–11px → 11–12px.

## Benchmarks (before/after)

Host: 1.5 shared CPU, no GPU, 8GB RAM, swap in use, loadavg roughly
0.4–1.9 during runs. One KIRU instance at a time. Proxies 480p,
adaptive on, default preset unless stated. Round 4 numbers are the
documented ranges, not single clean numbers. Dense-screenshot runs
are labelled contended because scrot itself stalls compositing.

| Metric | Round 4 baseline | Round 5 measured |
|---|---|---|
| Startup first paint / usable | ~2.5–3.0s / ~3.0–4.5s | UI shell ≤3.2s, timeline ≤4.2s, monitor picture 4.2–6.4s |
| Idle RAM | ~592–660 MB | RSS sum 725–730 MB, PSS 558 MB (two decks cost memory) |
| Playback within/across cuts | 0.36–0.65× under load, ~7s freeze at a cut | ~0.97–1.0× steady, ~0.55–1.0s start lag, first-cut dip 0.81× in one run; no black in sparse shots; one dense-screenshot run froze ~0.8s with black monitor near first cut (contended) |
| Seek latency | ~1.5–2.6s, ruler dead zone | 0.73–1.7s coordinator, 1.3–3.2s Performance judge; no black (old frame held) |
| Split | +0.29s duration bug | Total preserved exactly (13.63s, 5 clips) in GUI tests |
| Caption fast typing | 8/18 chars at 12ms | 18/18 chars at 12ms, preview updated |
| Export 720p30 standard | best 12.6–13.1s | ~13.1s, byte-identical to round 4 |
| Export cancel | did not exist | Works; partial file deleted; progress % fixed post-judge (4% shown at ~4s) |

## Test / export evidence

- `npx tsc --noEmit` clean; math tests **120 passed, 0 failed**
  (baseline 58); `npm run build` passes.
- `cargo test --release --lib`: first run 69/70 — one frame-cap
  off-by-one (`max_frames` epsilon: 13.625s at 24fps allowed 328
  instead of 327). Fixed, single test passes. Full suite was not
  re-run after that one-line fix; the other 69 results stand.
- Standard project re-export (GUI, default preset): H.264
  1280×720, 30fps, **409 frames, 13.633333s, 12,940,102 bytes,
  MD5 `106e5ba529a903a1bb0c46f331c41dff`** — byte-identical to the
  round-4 export. No change from 409 frames / 13.633s.
- 1080p60 (upscaled) export started and cancelled in GUI; partial
  file removed, "Export cancelled" status shown.
- GUI verified: playback across hard cut, contiguous split join,
  dissolve/wipe transitions; pause holds frame; ruler seek; split
  preserves total; stale-caption warning; mask thumbnail ~5%
  coverage; preset menu honesty.
- Release binary built via documented Tauri path
  (`npx tauri build --no-bundle`) with durable sysroot/stub env
  under `.r5-sysroot/` / `.r5-build/` because host swaps wipe
  system WebKitGTK/GStreamer/scrot. Never plain `apt-get update`.

## Screenshots (reviewed before citing)

- `~/workspace/your_files/kiru-r5-playing.png` — playing Sunset tram
  at 00:07:18, picture + playhead correct after cuts.
- `~/workspace/your_files/kiru-r5-dissolve.png` — mid-dissolve blend
  of station and tram, Dissolve/Wipe pills on TR track.
- `~/workspace/your_files/kiru-r5-split.png` — after split: 5 clips,
  13.63s total preserved, status "Split Sakura bike ride at
  00:12:02".
- `~/workspace/your_files/kiru-r5-background.png` — Background
  section fits one inspector viewport; mask thumbnail, "subject
  covers about 5% of the frame", Turn off.
- `~/workspace/your_files/kiru-r5-captions.png` — stale-caption
  warning with Regenerate/Keep timing; typed cue
  ABCDEFGHIJKLMNOPQR live in preview and on V3.
- `~/workspace/your_files/kiru-r5-export-preset.png` — 1080p60
  (upscaled) selected; timeline line repeats "1920×1080 export
  (upscaled from 720p timeline)".
- `~/workspace/your_files/kiru-r5-export-cancelled.png` — Export
  cancelled status after cancelling 1080p60 export.
- `~/workspace/your_files/kiru-r5-paused.png` — paused Sakura frame
  held at 00:12:02, no black monitor.

## Competitor: Dinoctor

Adnan: "Here is whats we are against https://dinoctor.com/?from=youtube".
Supplied facts only: free animated-video maker for Mac/Windows
v0.4.1, local-first, exports 1080p/2K/4K at 24/30/60fps, pitch is
directing animated videos (style/place, characters, camera, light)
rather than editing; optional AI via the user's own Claude Code,
ElevenLabs, Higgsfield accounts; needs 8GB+ RAM, benefits from a
real GPU, no Intel Macs. Full brief: `R5-COMPETITOR-BENCH.md`.
KIRU does not pivot into a Dinoctor clone and does not generate
video.

| Dimension | Verdict |
|---|---|
| Simplicity / directing | KIRU loses: dense Premiere-style NLE vs scene-first directing. Borrow the language (shot presets), not generation. |
| Local-first / accounts | KIRU wins: no-account core, local captions/background removal. |
| Export choices | KIRU loses: 720p native + honest 1080p upscale presets now; no 2K/4K, 9:16 still preview-only. |
| Onboarding / polish | KIRU loses: no guided quick-start, packaging/host-dependency traps remain. |
| Platforms | Split: KIRU wins Linux, loses Mac/Windows. |
| Hardware | KIRU potentially wins modest hardware, but idle RAM grew and seek/startup are slow; do not market it yet. |
| Editing depth | KIRU wins for real footage: timeline, transitions, keyframes, speed ramps, mask/chroma, captions. |

Highest-value next differentiators (no generation): 1) seek/startup/
memory performance work; 2) 9:16 vertical export; 3) director-style
shot presets over existing keyframes/filters (slow push-in, pan
reveal, beat cut, moody/golden light, caption pop); 4) guided
quick-start; 5) packaging + startup self-check naming missing
dependencies in plain words; 6) more templates.

## Honest limits / remaining blockers

- No judge passed. Exact next fixes are listed in `JUDGES5.md`.
- Seek latency 1.3–3.2s (judge) and startup picture 4.2–6.4s are
  the biggest performance gaps; idle memory grew with two decks.
- Code judge found real holes: split under strong speed ramp grows
  duration (+0.45s measured on 0.25→4 smooth), deck pending-swap /
  incoming-xfade state hygiene, load-failure leaks. Mask replay and
  NaN split were fixed post-judge; the rest were not.
- Design: type still small/grey, preview squeezed by two left
  columns, jargon leaks, duplicated status text.
- Real-User: play-start lag ~0.9s, mask not previewed in monitor,
  export dialog taller than 720p. Undo and progress % fixed
  post-judge, not re-scored.
- 9:16 export still does not exist; 1080p is upscale only.
- GPU/VAAPI/NVENC and CorridorKey paths untested on this host.
- Mouse clicks never tested on a real display; check on Adnan's Dell.
