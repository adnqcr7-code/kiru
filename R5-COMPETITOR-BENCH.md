# KIRU Round 5 — Competitor / Benchmark Brief: Dinoctor

Date: 2026-12-02. Researcher note only; no app source edited, no web browsing.
Dinoctor facts are **only** those supplied by the parent (checked at
https://dinoctor.com/?from=youtube). Anything not supplied is marked
**unknown**, not assumed absent. KIRU facts are from `ROUND3.md`,
`ROUND4.md`, `JUDGES4.md`, `PERF-AUDIT.md` in this folder.

**One-line read:** Dinoctor and KIRU are not the same product. Dinoctor
sells *directing* an animated video (style/place → characters → camera →
light) with optional account-based AI. KIRU is a *timeline editor* for
footage you already have, with no video generation — by Adnan's rule, and
that rule stands. Dinoctor is a benchmark for **simplicity, polish, and
export choice**, not a feature list to clone. Round 5's stated fixes
(playback / timeline / caption / background / design) matter more than
any Dinoctor-inspired feature: R4 judges were Design 74, Code 91,
Real-User 83, Performance 58.

## Comparison

| Dimension | Dinoctor (supplied facts) | KIRU (documented) | Verdict |
|---|---|---|---|
| Simplicity / directing workflow | Pitch is directing, not editing: choose style/place, add characters, camera move, light. Scene-first, presumably few decisions per shot. | Premiere-style dense NLE: media bin, Program monitor, Inspector, V1–V3/A1–A3 timeline. 3 starter templates (Anime beat-cut, Talking-head, Travel). Background section alone ~600px tall at 720p (R4 Design). | **KIRU loses** on first-5-minutes simplicity. This is the main lesson to borrow (guided/shot presets), not the generation. |
| Local-first / accounts | Local-first; optional AI uses the user's **own** Claude Code, ElevenLabs, Higgsfield accounts. | Local; core editing needs no account at all. Auto captions (faster-whisper) and background removal (MediaPipe preview / rembg u2net export) run locally; models download lazily on first use. CorridorKey is external-only, GPU-gated, never bundled. | **KIRU wins** on no-account core + local AI. Dinoctor wins only if the user already pays for those AI accounts and wants generated material — which KIRU must not chase. |
| Export choices | 1080p / 2K / 4K at 24 / 30 / 60 fps. | Standard export is **1280×720 @ 30fps** H.264. 9:16 is preview-only (UI says so). R5 may add honest 1080p upscale + 24/60 presets. | **KIRU loses clearly.** Even with R5 presets, label 1080p-from-720p as *upscale* — it adds compatibility, not detail. Never imply native 2K/4K. |
| Onboarding / polish | v0.4.1, free, Mac/Windows download; polish/onboarding detail beyond the pitch is **unknown** (not supplied). | No real onboarding; launch-from-wrong-directory and host-dependency traps are documented (WebKitGTK/GStreamer wiped by host swaps → black preview; overlays historically cwd-sensitive). Paused preview going black and phantom timeline mutations were R4 Design blockers. | **KIRU loses** on perceived polish until R5 fixes land and packaging is one-click. Do not claim Dinoctor onboarding specifics we were not given. |
| Platform availability | Mac + Windows; **no Intel Macs**. No Linux mentioned. | Linux only in practice (Tauri/Rust/FFmpeg, verified under Xvfb on this VM; real-display clicks still to check on Adnan's Dell). | Split: **KIRU wins Linux** (Dinoctor absent there, per supplied facts); **loses Mac/Windows**, where most beginners are. Tauri portability is potential, not a shipped claim. |
| Hardware | Needs 8GB+ RAM, benefits from a real GPU. | Runs on this 1.5-shared-CPU, no-GPU VM; idle ~592–660 MB RAM in R4 re-judge. But playback was 0.36–0.65× under load (0.83–0.93× best claimed) with cut stalls — "runs" ≠ "smooth". | **KIRU potentially wins** modest/integrated hardware *if* R5 playback fixes hold; today that claim is unproven. Do not market it until the clean benchmark below passes. |
| Editing depth | Timeline editing depth **unknown**; pitch is scene directing, not trimming/keyframing existing footage. | Real timeline depth: trim/split/delete, transitions (fade/dissolve/wipe/zoom/blur), 12 filters, colour sliders, keyframe motion + easing graph, speed 0.25–4× + ramps, mask + chroma key, animated text, per-clip volume/fades, SFX mixed into export, proxies + adaptive preview. | **KIRU wins** for editing your own clips (anime edits, talking-head). This is the product; protect it. |
| AI / captions / background | Optional AI via own accounts (Claude Code / ElevenLabs / Higgsfield). Captions/background-removal features **unknown** — not supplied. | Local auto captions (editable cues on V3, burned into export; 50.5s narration → 28 cues in 6.5s on this host) and background removal (click-a-person MediaPipe preview, people-only; rembg export ~1.8s/frame CPU; improved chroma key). Limits: bundled anime clips have no audio/person; rembg can keep almost nothing on some frames with no mask preview warning (R4 Real-User). | **KIRU wins** on local, no-account captions/background *as far as supplied facts go*. R5 must fix caption keystroke loss + add mask preview, or this win is theoretical. |

## Where KIRU wins / loses (summary)

- **Wins:** editing real footage with timeline depth; no-account,
  local-first core; local captions/background removal; Linux presence;
  lower hardware floor (conditional on R5 playback).
- **Loses:** beginner simplicity/directing flow; export resolution/fps
  choice and vertical export; Mac/Windows availability; onboarding and
  perceived polish (black paused preview, phantom edits, tall panels);
  proven smooth playback.

## Highest-value differentiators / next features (no generation)

Prioritised by value ÷ effort, with risk. All reuse existing
keyframes/filters/templates — none generate video, characters, or scenes.

| # | Move | Value | Effort | Risk / honesty note |
|---|---|---|---|---|
| 1 | **Finish R5 trust fixes first** (playback across cuts, duration-preserving split, caption typing, mask preview, synchronous hold-frame, shrink Background panel) | Highest — unblocks every judge and every claim below | Already scoped | Low. Shipping presets on a stalling editor repeats R4. |
| 2 | **Export presets, honestly labelled:** 720p30 (native), 1080p30/60 *upscale*, 720p24, and **9:16 vertical export** (720×1280) since preview already exists | High — closes the most visible Dinoctor gap; vertical is where Shorts/TikTok edits go | Medium (filter graph already scales/crops; vertical fit + caption wrap need export parity tests) | Medium: slower exports at 1080p/60; must say "upscale" in UI, verify frame counts with ffprobe per preset. |
| 3 | **Director-style shot presets** (borrow the *language*, not generation): one click applies existing machinery — e.g. "Slow push-in" (position/scale keyframes + easing), "Pan reveal", "Beat cut" (split + flash/zoom transition), "Moody light" / "Golden light" (colour sliders + filter + vignette), "Caption pop" (animated text preset). Show before/after stills. | High — gives Dinoctor-like few-decision directing inside a real editor; anime-edit native | Low–medium (presets are data over shipped keyframes/filters/transitions) | Low if presets are editable after applying and never overwrite user keyframes silently (confirm/undo). |
| 4 | **Guided quick-start:** first-run 3-step path (Add clips → pick template/shot preset → Export) with the bundled clips as a 60-second demo project; collapse Inspector sections by default except the relevant one | High for beginners; directly attacks Design 74 | Low–medium (UI state + copy; no engine change) | Low. Keep the full NLE one click away; do not hide pro controls permanently. |
| 5 | **Packaging/onboarding:** single launchable build that resolves media relative to the executable, startup self-check that names missing WebKitGTK/GStreamer/ffmpeg in plain words, version + "what's new" line | High — removes the documented silent-failure traps | Medium (bundling/deps vary by distro) | Medium: AppImage was suspect in R3; verify the actual artefact, don't claim Mac/Windows. |
| 6 | **Modest-hardware performance as the headline** (proxies on by default already; adaptive preview; pre-rolled next-clip decode if R5 builds it) + publish the benchmark table below | High differentiator vs 8GB+/GPU positioning | Medium–high (decoder work is the known hard part) | High if claimed before measured clean. Claim only the measured row, with host stated. |
| 7 | **Template pack expansion** using shot presets (more anime/talking-head/travel variants, two-click load as today) | Medium | Low | Low. Templates must not destroy the current project without confirm. |

### What NOT to copy

- **No video/character/scene generation**, no Higgsfield-style account
  pipeline, no ElevenLabs voice cloning dependency — violates Adnan's
  no-generation rule and KIRU's no-account win.
- **No 2K/4K marketing** and no silent upscale; export labels must match
  the actual pixels/fps (ffprobe-verified).
- **No GPU/8GB floor** as a requirement; CorridorKey stays optional and
  external-only with its credit/licence line.
- **No pivot away from the timeline** into a scene-director clone, and no
  Mac/Windows promise until a build is actually produced and tested there.
- **No account/cloud/template marketplace** scope creep in R5.

## Clean benchmark methodology (for the coordinator)

Goal: R5 numbers that survive the R4 dispute (fix agents claimed 0.93×
playback / 12.7s export; Performance re-measured 0.36–0.65× / 0.71–0.85×
under host strain). No fabricated numbers: every cell is measured in the
run or left blank.

### Controls (apply to every row)

1. **One KIRU instance only.** Kill/verify no sibling GUI, cargo test,
   ffmpeg export, or build is running. Record `pgrep` evidence.
2. **Record host state per run:** load average (1/5/15), available RAM,
   swap used + swap-in/out during the run, CPU share (this VM: 1.5),
   GPU presence, binary build time/commit, project file + media hashes.
3. **Pre-declared discard rule:** a run with a second KIRU/ffmpeg/cargo
   process, or load average above the CPU share sustained through the
   run, is labelled **contended** and reported separately — never silently
   dropped, never averaged into the clean median. (R4 already did this
   well for two export runs; make it a rule, not a judgement call.)
4. **Same fixtures:** `kiru-v1-test.json` (4 clips, 13.633s, 409 frames
   @720p30) for export/playback comparability with R4; plus one
   narration project for captions and one person clip for background.
   State proxy quality (off/480p/720p), adaptive mode, export preset,
   and threads for every run — changing any of them is a different row.
5. **Repeat 3–5×, report median + range**, not the best run. Cold vs warm
   cache (thumbnails/probes/proxies/models) are separate rows.
6. **Verify output, not just time:** ffprobe frames/duration/resolution/
   fps/audio on every export; MD5 for determinism at identical settings
   (note: thread-count or preset changes legitimately change bytes).
   Read every screenshot before citing it (black-preview check).
7. **No Dinoctor speed comparison.** Different OS, task, and output
   (directed/generated scene vs edited footage) make wall-clock
   head-to-head meaningless. If a task comparison is wanted, time
   "minutes to first exportable 15s clip" separately for each product
   and report it as workflow time, not performance.

### Table to fill (R4 baseline = documented ranges, not single numbers)

| Metric | How measured | R4 baseline (documented) | R5 clean median (range) | Contended runs |
|---|---|---|---|---|
| Cold startup: first paint / project usable | Launch → screenshot poll 0.5s; usable = timeline + monitor frame painted, tabs respond | ~2.5–3.0s / ~3.0–4.5s | | |
| Idle RAM / CPU | After 30s settle, sum RSS of app + WebKit processes; CPU % over 10s via `/proc` deltas | ~592–660 MB / ~0% | | |
| Playback speed, within clip | Video-time advance ÷ wall time over ≥10s, excluding cut windows | 0.83–0.93× claimed best | | |
| Playback across cuts | Same ratio in ±1s windows around each cut; longest freeze (timecode stuck) noted separately | 0.35–0.74× cut windows; one ~7s freeze under load | | |
| Seek latency | Click ruler → correct target frame painted (not merely non-black); 5 seeks, median | ~1.5–2.6s claimed/measured; ruler dead zone existed | | |
| Timeline responsiveness | Split / edge-trim / caption typing (fast, ~12ms/char) → visible correct state; split must preserve total duration | Split <0.7–1.2s but +0.29s duration bug; caption 8/18 chars at 12ms | | |
| Export 720p30 (v1 project) | Batch export wall time; ×real-time = 13.633 ÷ wall; ffprobe + MD5 | Best 12.6–13.1s (1.04–1.08×); 16.1–19.3s under load (0.71–0.85×) | | |
| Export per new preset (1080p upscale, 24/60, 9:16) | Same, per preset; label upscale in the row | Did not exist | | |
| Auto captions | 50.5s narration → cues ready; cue count; typing/edit after | 6.5s (tiny.en), 28 cues | | |
| Background removal | Click → cutout preview; rembg export s/frame; mask preview shown before export? Y/N | Preview ~2s; rembg ~1.8s/frame; no mask preview | | |

**Pass reading:** R5 claims "smooth on modest hardware" only if the
*clean median* playback (including cut windows) is ≥0.95× with no freeze
>0.5s, seeks land <1s, and export median beats or matches R4's clean
best at the same preset — on this stated host. Anything less is reported
as the measured range with the host-strain note attached, exactly as R4's
honest reading did.
