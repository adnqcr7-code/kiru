# KIRU v1 — Judges

Independent judges, run by the overnight coordinator. Each judge worked read-only
(no app code modified), verified claims itself, and scored 1–10 with concrete,
evidenced fails. Mouse clicks were never testable headless (bare xvfb, no window
manager) — that limit applies to every round and must be checked on Adnan's Dell.

## Round 1 — before fixes

| Judge | Score | Main fail |
|---|---|---|
| Cut | 7/10 | Preview did not show the frame the timecode claimed — 0.3s seek deadband, up to 9 frames of lie; playhead driven by wall-clock RAF, not the video |
| Look | 5/10 | Preset accents (cyan/pink/purple) in UI chrome broke the black-only rule; 1400×900 default window overflowed 1280×720; white/unreadable native controls; preview blacked out in playback |
| Speed | 4/10 | Preview 0.74–0.80× real-time with black at cuts; export 0.54× real-time; frame-step broken (stale closure reset playhead to 0); no release build |

### Cut judge (7/10) — verified itself
- Re-ran ffprobe on `kiru-v1-test.mp4`: H.264 1280×720, 30fps, 409 frames, 13.633s — matches the builder. Trim proven by duration alone (13.625s expected vs 15.19s if the 0.5s trim had been ignored).
- Frames read at 1s / 4.5s / 7s / 10s / 13s: all correct — fire overlay + "NEON SAKURA", tram + caption, tram split part 2 with no caption and no black frame/jump at the split, sakura DARK (mean luma 92.9 vs 143.2 ungraded) + top caption, caption gone at 13s.
- Code trace: trim/split/delete/reorder are real state ops (`App.tsx` splitAtPlayhead, deleteSelected, moveSelected, patchSelected) feeding the same `project.clips` serialized to JSON and exported; Rust `run_export` builds the filter graph per clip with trim/setpts/fps=30/grade, concats in order, drawtext with timeline offsets. Timecode math correct.
- Own second cut via batch mode (clip3 first trimmed 1–3s with top caption, clip1 split SHONEN/CYBER): exactly 6.000s / 180 frames as specified; frames confirmed reorder, trim, split, per-segment grade.
- Fails: (1) 0.3s seek deadband — frame-step/scrub changed timecode but not the picture for up to ~9 frames; playback playhead driven by wall-clock RAF dt, not `video.currentTime`. (2) 16fps sources vs 30fps stepping undisclosed (same source frame on ~every second step). (3) Trim sliders imply sub-frame precision (`step={0.01}`); split edge guard needlessly coarse (0.05s). (4) Caption shows one frame past its stated end (preview and export agree — cosmetic).

### Look judge (5/10) — live screenshots under xvfb at 1280×720, read itself
- Core genuinely clean black (pure black panels, one orange in CSS, no gradients, no emoji, plain labels, contrast ~7:1). Export look good: captions legible, letterbox correct, grades tasteful.
- Fails: (1) Palette rule broken — `src/types.ts:49–64` preset accents CYBER `#00e5ff`, SLICE OF LIFE `#ff7eb6`, DARK `#9d4edd` (purple) wired into UI chrome (`App.tsx:660` timeline `borderTopColor`, preset-button active style). (2) Default window 1400×900 — Export MP4, timeline, status bar off-screen at 1280×720; inspector clipped mid-control. (3) Title input rendered white; Overlay `<select>` white-on-white ("fire" barely legible); number spinners white boxes — native-control painting in WebKitGTK. (4) Preview blacked out during playback in 2 of 3 screenshots (playhead effect re-seeking constantly). (5) Caption overlay positioned relative to the whole preview wrap, not the `<video>` — captions sat in the letterbox black bars (export correct); inspector did not follow the playhead. (6) Debug line `video: readyState 4, … t=0.00s` shipped in the UI with a stale value.
- README called "the best part of the product surface" — honest, exact commands, plain "not built yet" section.

### Speed judge (4/10) — measured on this VM (4 vCPU but 1.5 shared CPUs, 7.7 GB RAM, software WebKitGTK, no GPU)
- Launch good as a raw binary (window 0.27–0.52s, usable UI 2.86s; Vite ready 514ms) but no release build existed (243 MB debug binary, 5.1 GB `target/`, 144 MB `node_modules`). Warm dev launch ~25–35s, cold ~5 min (builder's log: first build 4m48s).
- Export ~2× slower than real-time: 13.633s project took 25.18s ffmpeg = 0.54×; 1-clip 2.0s export 3.90s = 0.51×. ffmpeg peaks 172–180% CPU, 304–559 MB RSS; app stable ~178 MB. Export is async and UI stays alive, but playback during export collapsed to ~0.3×.
- Preview 0.74–0.80× real-time, black ~0.5–1s after every cut/seek (readyState drops to 2). Mechanism: RAF + `setPlayhead` every tick re-rendering the whole tree, `dt` clamped to 0.1s — at ~8fps effective RAF the clamp discards 20–25% of wall time; each cut swaps `<video>.src`, calls `load()`, seeks on `loadedmetadata` over the localhost media server (thread per connection, `Connection: close`, no keep-alive).
- Frame-step broken: pressing `.` at 5.83s reset the playhead to 00:00:00; further presses did nothing. Root cause: keyboard `useEffect(..., [])` captured the first render's `frameStep`/`seek` when `total` was still 0.
- `cargo test` 3/3 pass in 28.6s, `tsc --noEmit` pass in 4.7s.

## Fixes applied (fix round — all 10 done, none reverted)

1. Playback clock + seek deadband: `<video>` is the single source of truth (RAF maps `video.currentTime` back through `clipAt`), no dt accumulation, no 0.1s clamp, no re-seek while playing (only on source change), 1-frame (1/60s) deadband only while paused/scrubbing, timecode throttled ~10Hz.
2. Stale-closure frame-step: `totalRef` + functional `setPlayhead`, keyboard handler via `frameStepRef`.
3. One accent only: all four `PRESETS[].accent` = `#ff6b2c`; grades/ffmpeg filters untouched.
4. Fit a laptop: window 1280×720; `.bin`/`.inspector` flexible (220px/280px, `min-width: 0`).
5. Dark native controls: `color-scheme: dark` on `:root`/`html`; `appearance: none` + dark backgrounds on `select`/`input`; number spinners hidden.
6. Caption position: video wrapped in `.video-box` sized to the picture; overlay relative to it (`line-height: 1.3` on `.caption-overlay` — fixed a follow-up bug the fixer caught: `line-height: 0` collapsed wrapped caption lines).
7. Trim snapping: sliders `step={1/30}`, frame counts `Math.floor`, split guard 1/30s, inspector shows source-frame number (`src 8f` @ 16fps).
8. Debug line removed (`video-debug` div + state/handlers/CSS).
9. Inspector follows playhead while playing only.
10. Export cheap wins: `gbrp` already conditional on overlay clips (no change needed); media-server keep-alive done; overlay pre-render / double-buffering skipped. Release build done: `target/release/kiru-app` (69 MB) + deb 62.10 MiB, rpm 62.11 MiB, AppImage 137.18 MiB.

Two follow-up bugs the fixer's own verification caught and fixed in-session: the first playback-clock rewrite never called `video.play()` on Space (fixed by calling `play()` on playback start + retrying in the RAF loop); the caption `line-height` collapse above.

## Round 2 — re-judge (short, independent)

| Judge | Before | After | Why |
|---|---|---|---|
| Cut | 7/10 | **8/10** | Frame-step exact ±1 frame with no reset, trim frame-accurate with source-frame counts, playback crosses cuts without black frames; held back by a ~2s stall at clip cuts |
| Look | 5/10 | **8/10** | 1280×720 fits with everything visible, controls dark and readable, timeline orange-only, captions sit on the picture; export frames confirm grades/overlays/captions render correctly |
| Speed | 4/10 | **6/10** | In-clip playback now ~0.97× real-time (was 0.74–0.80×), a real fix; but export still ~0.6× real-time (unchanged) and cuts stall playback |

Fix-by-fix verdicts (all evidence seen by the re-judge itself):
1. Playback clock — PASS. Code: RAF reads `video.currentTime`, maps back via `clipAt`, no dt/clamp, no re-seek while playing, 1/60s deadband only while paused, ~10Hz throttle (App.tsx:190–278). Observed: 2.9s of timeline in 3s wall (0.97×) inside a clip; sunset-tram frame visible immediately after the 3.5s cut, no black frame.
2. Frame-step — PASS. Code: `totalRef` + functional `setPlayhead` + `frameStepRef` (App.tsx:316–331, 472–473). Observed via xdotool: `00:02:27` → `.` → `00:02:28` → `.` → `00:02:29` → `,` → `00:02:28` — exact ±1 frame, no reset.
3. Orange-only accents — PASS. All four accents `#ff6b2c` (types.ts:49–64); screenshots show orange-only timeline/preset highlights.
4. 1280×720 window — PASS. tauri.conf.json 1280×720; screenshot shows header (Save/Load/Export MP4), media bin, preview, CLIP inspector, transport, 4-clip timeline and status bar all on screen.
5. Dark controls — PASS. `color-scheme: dark`, `appearance: none` + dark backgrounds (App.css:7–8, 44–58); all controls dark and readable.
6. Caption on picture — PASS. `.caption-overlay` inside relative `.video-box`, `line-height: 1.3` (App.css:112–129). "NEON SAKURA" on the picture at 00:00:00; pixel analysis confirms it is present at 0s and correctly gone at 2.97s (past Cap end 2.5s). (The re-judge first misread a screenshot as a lingering caption; pixel-level checks proved that wrong — no caption-timing bug exists.)
7. Frame-accurate trim — PASS. `step={1/FPS}`, `Math.floor`, split guard `1/FPS`, inspector shows "Trim in — 0.50s (15f · src 8f)", "Trim out — 4.00s (120f · src 64f)".
8. video-debug removed — PASS. `grep` finds no `video-debug` in `src/`.
9. Inspector follows playhead — PASS. Gated on `playing` (App.tsx:283–293); observed switching to "Sunset tram / CYBER / particles" after the 3.5s cut.
10. Export cheap wins + release build — PASS (with caveat). `gbrp` conditional (lib.rs:524), keep-alive header (lib.rs:831), release binary exists at `src-tauri/target/release/kiru-app` (69,001,296 bytes — fixer wrote `target/release/`, actual path is under `src-tauri/`), deb/rpm/AppImage sizes match claims. Re-judge's own batch re-export via the release binary is MD5-identical to `kiru-v1-test.mp4` (032ea7e6…, 9,497,857 bytes, 409 frames, 13.633s), done 27s after launch. Caveat: export speed unchanged (~0.6× real-time); overlay pre-render/double-buffering skipped.

Re-judge also independently confirmed: `npx tsc --noEmit` clean (exit 0); `cargo test` 3/3 pass. Export frames read at 1s (train + fire + title), 2.9s (caption correctly absent), 10s (sakura + top caption), 13s (bike, no caption) — correct, no black frames (frame means 94–105, black ≤7%).

## Top 3 remaining issues (re-judge)

1. **Export still ~0.6× real-time** (~22s ffmpeg for 13.6s of video; 27s launch-to-done). The cheap wins didn't move it. Needs the skipped work (overlay pre-render / double-buffering) or another approach — now the main SPEED blocker.
2. **Playback stalls ~2s at clip cuts.** 0.97× within a clip but only 0.57× over a 5s window containing one cut (2.87s of timeline in 5s of wall) — the clip1→clip2 source swap costs ~2s of frozen/stalled playback even though the post-cut frame itself is fine.
3. **Overlay loss depends on launch directory (fixer's gotcha, not re-tested by the re-judge).** Launching the binary from outside `kiru-app/` silently drops all overlays (6,916,604-byte overlay-less export). Silent wrong output is worse than an error — worth a fix (resolve media dir relative to the binary, not CWD) or at least a loud warning.

Minor extra: the batch-mode binary never exits after exporting — it stays open as a GUI window (the re-judge's timed run never returned; it had to be killed), which is awkward for scripting/CI.

## Still not tested by anyone (all rounds)

- Mouse clicks: dragging trim sliders, clicking timeline/preset buttons, Save/Load dialogs, Export file picker — untestable headless; must be checked on Adnan's Dell.
- Audio: test clips have no audio.
- The CWD overlay-drop gotcha was found by the fixer and recorded, but not independently re-verified by the re-judge.
- One XTEST Space press appeared lost once headless during the fix round (pause didn't register until the next key) — likely headless input flakiness, flagged not fixed.
