# KIRU — Research (v1 stack decision)

Date: 2026-11-26/27. Research only — nothing built. All environment facts below were
verified live on this VM unless marked "web-only".

## 1. Chosen stack (3 lines)

- **Tauri 2.12.x** (Rust backend + React-TS/Vite web UI, system WebKitGTK) — real desktop app, tiny binary, Rust core.
- **Rust owns the project model only**: `serde`/`serde_json` timeline JSON + timeline math + `std::process::Command` calls to the **system ffmpeg 8.1.2** binary for probe / thumbnails / export. No libav linking in v1.
- **Preview = native `<video>`** playing the original files via Tauri `convertFileSrc` (`asset://`), no render for preview; export once at the end with one ffmpeg `filter_complex` graph.

## 2. Environment — verified on this VM

| Item | Verified value |
|---|---|
| OS | Ubuntu 24.04.5 LTS (noble), x86_64, 4 CPUs, 7.7 GB RAM, 127 GB free |
| Node | 24.22.1, npm present |
| ffmpeg / ffprobe | **8.1.2** (Ubuntu build, `--enable-gpl --enable-libx264 --enable-libfontconfig --enable-libfreetype`), `/usr/bin/ffmpeg` |
| Rust / cargo | **NOT installed** (`rustc: command not found`) |
| `~/workspace/azure-ubuntu.sources` | **Exists** — `azure.archive.ubuntu.com`, suites `noble noble-updates`, components main/restricted/universe/multiverse |
| Tauri system deps | **None installed**: no `libwebkit2gtk*`, no `libayatana*`, no `libsoup-*-dev`, no `gst-inspect-1.0`, no `gstreamer1.0-libav` |
| Already present | `libgtk-3-0` 3.24.41, `librsvg2-2` 2.58.0, `libssl-dev` 3.0.13, `build-essential` toolchain bits (gcc 13, libstdc++-13-dev) |
| Shell user | runs as `root`, passwordless sudo works (`sudo -n true` OK) |
| Existing assets | `~/workspace/remotion-demo/`: clips `clip1/2/3.mp4` (see §4), overlays `fire/particles/explosion/lightleak.mp4`, `public/sfx/`; `~/workspace/kiru/` (62 MB Remotion attempt — **do not delete**) |
| Network | `sh.rustup.rs` **200** (29,915-byte installer downloads), `static.rust-lang.org` 200, `registry.npmjs.org` 200. Note: `crates.io` returned **403 on a HEAD probe** — probably bot-protection on HEAD; cargo uses GET, expect it to work, but if `cargo build` fails on registry access, that is the first thing to re-check. |

## 3. Tauri 2 on Linux

- **Current version (checked 2026-11-27): Tauri `2.12.7`** (released 2026-11-18), CLI `2.12.6`, `@tauri-apps/api` 2.12.5. Tauri 2.0 stable was Oct 2024. Tauri 3.0.0-alpha exists (incl. `tauri-runtime-cef`) — **not for v1**.
- **Official Debian/Ubuntu prerequisites** (https://tauri.app/start/prerequisites/, read live):
  `libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev`
  Gotcha: on 24.04 it is **`4.1`, not `4.0`** — `libwebkit2gtk-4.0-dev` does not exist; v1 guides are wrong here.
- All four `-dev` packages are **available from the azure mirror** (apt-cache policy, no install done):
  `libwebkit2gtk-4.1-dev` candidate 2.52.6-0ubuntu0.24.04.2, `libayatana-appindicator3-dev` 0.5.93-1build3,
  `librsvg2-dev` 2.58.0, `libsoup-3.0-dev` 3.4.4-5ubuntu0.11. Also add `pkg-config` and the
  GStreamer codec packages (§7 risk): `gstreamer1.0-libav` 1.24.1, `gstreamer1.0-plugins-good` 1.24.2, `gstreamer1.0-plugins-bad` 1.24.2.
- **Install command (azure-only apt route — plain `apt-get update` hangs on this host, per AGENTS.md):**
  ```bash
  sudo apt-get update -o Dir::Etc::sourcelist=~/workspace/azure-ubuntu.sources -o Dir::Etc::sourceparts=-
  sudo apt-get install -y -o Dir::Etc::sourcelist=~/workspace/azure-ubuntu.sources -o Dir::Etc::sourceparts=- \
    libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev libssl-dev \
    libayatana-appindicator3-dev librsvg2-dev pkg-config \
    gstreamer1.0-libav gstreamer1.0-plugins-good gstreamer1.0-plugins-bad
  ```
  The `.sources` file already lists `noble` **and** `noble-updates` together, satisfying the
  "update both suites together" rule. Expect this to be slow (webkit2gtk is large; apt here runs ~150–430 kB/s).
- **Scaffold (use the npm CLI — no `cargo install tauri-cli` compile needed):**
  ```bash
  npm create tauri-app@latest kiru-app -- --template react-ts
  cd kiru-app && npm install && npm run tauri dev
  cargo tauri build        # or: npm run tauri build
  ```
  `create-tauri-app` latest is 4.7.x. `npm run tauri dev` needs a display; this VM is headless —
  precedent from VILE work: run GUI apps under `xvfb-run` (verify `xvfb` is installed, else add it to the apt line).
  `cargo tauri` works once rustup + the CLI crate are present; the npm `@tauri-apps/cli` path is preferred for v1 because it avoids a long `cargo install tauri-cli` build.

## 4. Source clips — probed live

```
clip1/2/3.mp4: h264, 1024x576, r_frame_rate 16/1, 5.0625 s each, NO audio stream (video only)
fire.mp4 (overlay): h264, 1920x1080, 30 fps, 60.0 s
```

Consequences: the export graph must be **audio-conditional** (see §6 — mapping `0:a` fails on these
clips); waveform display must be skipped/guarded for audio-less clips (§5).

## 5. Rust video crates — recommendation

**Recommendation: no video crates in v1.** Rust owns the project JSON + timeline math; all media
work is the ffmpeg CLI via `std::process::Command` (optionally the thin `ffmpeg-sidecar` crate,
which is just a nicer `Command` wrapper — same subprocess model, no new capability).

Why subprocess beats linking for v1:

- Every ffmpeg recipe on the internet applies as-is; the export graph in §6 was verified by literally pasting it into a shell.
- No `libavcodec-dev`/`libavfilter-dev` headers, no version pinning against system ffmpeg 8.1.2, no `build.rs`/pkg-config fights, no unsafe FFI in our code.
- ffmpeg is already installed on this VM and is a documented runtime dependency (bundle it as a Tauri sidecar / require system ffmpeg for v1; decide at packaging time).

Crates evaluated (web, July–Nov 2026 sources):

| Crate | Verdict for KIRU v1 |
|---|---|
| `ffmpeg-next` (1.28M dl/mo) | Maintenance-only mode; thin libav wrapper, ~40 lines of hand-written decode loop before the first frame. Full control, but linking + header + version pain for zero v1 benefit. **Revisit only if in-process frame decode is needed (AI features).** |
| `ffmpeg-the-third` / `ffmpeg-sys-next` | Active fork of ffmpeg-next / raw FFI. Same linking cost, plus `unsafe`. No. |
| `ez-ffmpeg` | High-level, mirrors the CLI, async — attractive, but still links libav; v1 does not need it. Possible v2. |
| `avio` + `ff-*` (0.18.x, MSRV Rust 1.93) | The only crate with a real timeline/clip/effect editing model — genuinely interesting for v2 — but young, small ecosystem, and it imposes its editing model. **Do not bet v1 on it; watch it.** |
| `video-rs` | High-level frame toolkit, **no audio API**. No. |
| `rsmpeg` | Safe wrapper tracking FFmpeg 6/7/8, but slow cadence (~11 months without major movement). No. |
| `symphonia` | Audio-only (decode/resample), no video. Only relevant later for waveform/audio analysis. |
| `ffmpeg-sidecar` (~131K dl/mo) | Subprocess wrapper, no libav linking. Acceptable, optional — plain `Command` is fine and has one less dependency. |

Timeline model (recommended): plain Rust structs + `serde`/`serde_json`, e.g.
`Project { clips: Vec<Clip>, tracks… }`, `Clip { src: PathBuf, in_point: f64, out_point: f64, speed, grade: Grade, caption: Option<Caption>, overlay: Option<Overlay> }`.
Timeline math (seconds ↔ frames at 30 fps, trims, gaps) is trivial arithmetic — no crate needed.
Crates to actually depend on in v1: `tauri` 2.12, `serde`, `serde_json`, `tokio` (Tauri async runtime is already there), `anyhow`/`thiserror`. That is all.

## 6. FFmpeg integration — verified live on ffmpeg 8.1.2

### Filters / encoders present (ran `ffmpeg -filters` / `-encoders`, 2026-11-27)

Present and usable: `drawtext`, `overlay`, `eq`, `hue`, `huesaturation`, `scale`, `scale2ref`,
`trim`, `concat`, `fps`, `format`, `fade`, `colorbalance`, `colorcorrect`, `lut3d`, `lutrgb`,
`xfade`, `vignette`, `unsharp`, `gblur`, `select`, `setpts`, `thumbnail`, `amix`, `volume`,
`atempo`, `atrim`, `afade`, `showwavespic`, `aformat`. Encoders: **`libx264`**, `libx265`,
`aac`, `libmp3lame`, `libopus`. Decoders: h264, hevc, vp9, av1 (dav1d). `drawtext` uses
libfreetype + fontconfig (`fontfile`/`fontsize`/`fontcolor`/`box` options confirmed).

### Fonts for drawtext — verified

`/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf` exists; `NotoSans-Bold.ttf` exists;
`Inter` and `JetBrains Mono` also installed via fc-list. **Use DejaVuSans-Bold as the v1
caption font** (always present on Ubuntu); ship a bundled display font later for anime-style captions.
Note: no Anton/Bebas/Montserrat found — do not reference them in v1.

### (a) Probe

```bash
ffprobe -v error -show_entries format=duration \
  -show_entries stream=codec_name,width,height,r_frame_rate,avg_frame_rate,codec_type \
  -of json <clip>
```
Returns duration + per-stream codec/size/fps. Run once per clip on import; cache in the project JSON.
Always check `codec_type` — clips may have no audio stream (ours do not).

### (b) Thumbnails / filmstrip — both verified working

```bash
# single frame at 2 s
ffmpeg -y -v error -ss 2 -i clip1.mp4 -frames:v 1 -q:v 3 thumb.jpg        # 186 KB, OK
# filmstrip: 2 fps, 160x90 tiles, 5x3 grid (15 thumbs per sheet)
ffmpeg -y -v error -i clip1.mp4 -vf "fps=2,scale=160:90,tile=5x3" -frames:v 1 strip.jpg  # 44 KB, OK
```
Waveform: `ffmpeg -i <clip> -vn -filter_complex "aformat=channel_layouts=mono,showwavespic=s=640x80:colors=white" -frames:v 1 wave.png`
**failed on our clips** (`Cannot find an unused audio input stream`) because they have no audio.
Guard: only generate a waveform when ffprobe reports an audio stream.

### (c) Export — VERIFIED end-to-end

Test run (2026-11-27, `/tmp/kiru-export-test.mp4`): 2 clips trimmed, scaled/cropped to
1280x720, `eq` + `hue` grades, 60 s fire overlay blended on top, `drawtext` caption —
**output 5.0 s, 1280x720, 30 fps, H.264, 3.2 MB, ~6 s wall clock** (preset veryfast, crf 20).
First attempt failed only because it mapped `0:a` on audio-less clips — the template below omits audio
when no clip has audio; when audio exists, add `-map "[aout]" -c:a aac` with an `amix`/`atrim` chain.

Export command template (v1, video-only path; Rust builds the filter graph from the timeline):

```bash
ffmpeg -y -i clip1.mp4 -i clip2.mp4 -i fire.mp4 -filter_complex "
[0:v]trim=0:2.5,setpts=PTS-STARTPTS,scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720,eq=brightness=0.05:saturation=1.3[v0];
[1:v]trim=1:3.5,setpts=PTS-STARTPTS,scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720,hue=s=1.5[v1];
[2:v]trim=0:5,setpts=PTS-STARTPTS,scale=1280:720,format=rgba[v2];
[v0][v1]concat=n=2:v=1:a=0[vc];
[vc][v2]overlay=0:0:shortest=1,format=yuv420p,
drawtext=fontfile=/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf:text='TITLE':fontsize=64:fontcolor=white:x=(w-text_w)/2:y=h-120[vout]
" -map "[vout]" -c:v libx264 -preset veryfast -crf 20 -r 30 -an out.mp4
```

Mapping from presets (Remotion `src/anime/presets.ts`) to ffmpeg, for the builder:

| Preset | ffmpeg equivalent |
|---|---|
| Shonen (punchy, warm) | `eq=saturation=1.3:contrast=1.1:brightness=0.03` + `vignette` |
| Cyber (cool, neon) | `hue=s=1.5` + `colorbalance=bs=-0.1:bm=-0.05` / `eq` cool shift |
| Slice of Life (soft, warm) | `eq=saturation=1.1:brightness=0.05` + `gblur=sigma=0.4` (subtle) |
| Dark (moody) | `eq=brightness=-0.08:contrast=1.15:saturation=0.8` + `vignette=angle=...` |
| Fire/particles overlay | `[vc][ov]overlay=0:0:shortest=1` (overlay mp4s are opaque video, not alpha — plain `overlay`, **not** `blend=screen`, unless overlays are re-rendered with alpha; `format=rgba` on the overlay input is harmless but does not create transparency) |
| Captions | `drawtext` with `fontfile`, `enable='between(t,START,END)'` per caption |
| Beat-cut flash | `xfade`/`fade` or a 2–3-frame white `drawbox`/`eq=brightness` spike at the cut — do in the graph, not in preview |

Audio (when present): trim each clip's audio with `atrim`/`asetpts`, `amix=inputs=N:normalize=0`, mix SFX with `volume` + `adelay`, encode `aac -b:a 192k`.

## 7. Preview approach — recommendation

**Native `<video>` element, one element, `src` = `convertFileSrc(clipPath)`, no render for preview.**

- Tauri 2 serves local files through the **`asset://` protocol**: frontend
  `import { convertFileSrc } from '@tauri-apps/api/core'` → `convertFileSrc('/abs/path/clip.mp4')`
  gives `asset://localhost/...` usable directly as `<video src>`. Requires in `tauri.conf.json`:
  `app.security.assetProtocol: { enable: true, scope: ["$HOME/**"] }` (scope narrowly in the real
  app — e.g. the user's media folder + app data dir; the asset scope is a filesystem read grant),
  plus CSP `media-src 'self' asset: http://asset.localhost` (and `img-src` likewise for thumbnails).
  Rust equivalent: `webview.convert_file_src(&path, None)`. (Sources: docs.rs `tauri::webview`, Tauri 2 frontend-API reference.)
- **Scrub/frame-step:** `video.currentTime = frame / fps`; `requestVideoFrameCallback` for exact
  frame presentation; keyboard `,`/`.` or arrows step ±1 frame. Seek on a 5 s 720p H.264 file is
  effectively instant (keyframes every ~2 s in our clips; seeking lands on the nearest keyframe then
  decodes forward — fine at this length).
- **Timeline scrub strip:** pre-generate the ffmpeg filmstrip (`fps=2,scale=160:90,tile=5x3`, §6b) per
  clip on import and show it under the playhead; the `<video>` itself only seeks on scrub-end or
  throttled during drag. This is the Final Phase Lite feel (preview straight from files, no render)
  without decoding the whole timeline.
- **Multi-clip preview:** keep ONE `<video>` element; on crossing a cut boundary, swap `src` to the
  next clip and set `currentTime` to the clip-relative offset. Do not stack N video elements.
  Do not apply grades/captions/overlays in preview for v1 (show a "preview is ungraded" note);
  an accurate preview render is a v2 feature (single-clip `filter_complex` preview transcode is the
  fallback if Adnan demands WYSIWYG).
- **Why not canvas/WebCodecs/MediaBunny:** WebCodecs availability in WebKitGTK is uncertain and
  unproven here; canvas decode of H.264 in JS is slower than the native element and burns the
  integrated GPU/CPU for nothing. Native `<video>` uses the platform decoder and is the fastest
  path at 720p on this hardware.
- **Why not ffmpeg-generated preview video:** re-encoding on every edit kills the "no render"
  workflow; only use it for the export step.

### ⚠️ Top risk — WebKitGTK may not play H.264 on this VM (must verify first)

WebKitGTK decodes `<video>` through **GStreamer**, and this VM currently has **no GStreamer codec
packages at all** (no `gstreamer1.0-libav`, no `gst-inspect-1.0`). H.264/AAC in `<video>` will
most likely fail (black video / spinner) until `gstreamer1.0-libav gstreamer1.0-plugins-good
gstreamer1.0-plugins-bad` are installed (included in the §3 apt line; all available on azure).
Other Tauri video apps hit exactly this and either declare the GStreamer plugins as `.deb`
dependencies or bundle them in the AppImage (Flow Desktop, splashhound — see Sources).
**Builder's first verification:** after installing deps + Rust, scaffold the app, put one clip in a
`<video>` via `convertFileSrc`, and confirm it plays under `xvfb-run`. If H.264 still does not play:
fallback is a localhost HTTP range-request server in Rust serving the file (the splashhound pattern:
`127.0.0.1` server + `<video src="http://127.0.0.1:PORT/...">`) or on-import transcode to VP9/WebM
(which WebKitGTK usually decodes without libav). Do **not** switch frameworks over this — it is a
codec-packaging problem, not a Tauri problem.

## 8. Rust install route — verified reachable

```bash
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y
source "$HOME/.cargo/env"     # or restart the shell
rustc --version && cargo --version
```

- `https://sh.rustup.rs` returns **200** through the egress proxy (installer downloaded, 29,915 bytes, first 200 bytes inspected — genuine rustup shell script). This is also the exact command on the official Tauri prerequisites page.
- Installs stable Rust to `~/.cargo` (survives VM replacement only if home survives — it does; `/usr` does not, but rustup lives in `$HOME`, so a host swap costs a re-run of the system-deps apt line, not necessarily a Rust reinstall — still, keep this command in the build runbook).
- **Do NOT install Rust via apt** (`apt install rustc/cargo`): Ubuntu noble's rustc is stale relative to what Tauri 2.12 + current crates expect. rustup stable only.
- Full install was **not** performed (per task: reachability check only). Expect a few minutes + ~1 GB for toolchain + registry.

## 9. Rejected alternatives (1–2 lines each)

- **Remotion-only:** proven for scripted renders, but it is a render pipeline, not an editor — no live scrub/frame-step UI, no interactive timeline; the task explicitly rules it out. Keep Remotion assets (presets, clips, overlays) as the grade/overlay reference, not the app.
- **Electron:** ships a whole Chromium (~150–200 MB, heavy on 16 GB integrated graphics), Node runtime in the app; Tauri does the same UI job with the system webview at a fraction of the size.
- **Pure native Rust GUI (egui/iced/Slint/Dioxus):** no webview, so no codec problem — but building a timeline UI, captions, and drag interactions from scratch in immediate-mode GUI is far slower than the React UI Adnan already knows; egui/iced are still 0.x with churning APIs.
- **Qt (C++) / GTK (C) app:** proven desktop stacks, but no existing UI code, slower iteration, and the team has no Qt editor UI — Tauri reuses web skills.
- **Tauri 3 / `tauri-runtime-cef` (alpha):** CEF runtime would fix Linux WebRTC/codec quirks, but it is 3.0.0-alpha (Sep 2026), stock Chromium omits H.264/AAC, and it balloons the app to ~200 MB — reinventing Electron. Revisit if WebKitGTK proves unfixable.
- **Linking libav (`ffmpeg-next`/`ez-ffmpeg`) in v1:** see §5 — all cost, no v1 benefit.
- **Cloud/API video processing:** needs network, per-job cost/latency, and Adnan's files stay local by preference. No.
- **GStreamer as the editor backend:** powerful, but the Rust bindings + pipeline model are a second framework to learn; ffmpeg CLI already does every v1 operation.

## 10. Risks / blockers

1. **WebKitGTK H.264 playback (top risk, §7):** no GStreamer codecs installed today. Mitigation: install the three GStreamer packages, verify with a one-clip `<video>` test before building the timeline. Fallback: Rust localhost range server or VP9 transcode-on-import.
2. **VM replacement wipes `/usr`:** system deps + ffmpeg reinstall needed after every host swap. Mitigation: everything reproducible from §3 + §8 commands; keep all project work under `~/workspace` (survives swaps); never hand-install into `/usr` outside apt.
3. **Rust toolchain install time + crates.io 403 on HEAD probe (§2):** if `cargo build` cannot reach the registry, check proxy/crates.io before debugging code. First `cargo build` of Tauri will download a large dependency tree — allow 10–20 min on this host.
4. **Headless VM:** `npm run tauri dev` needs a display; use `xvfb-run` (verify installed) for dev/testing here. Final testing on Adnan's Dell (real display) is still required.
5. **Clips are 16 fps, export is 30 fps:** `fps`/`setpts` handling in the export graph must duplicate frames cleanly (`-r 30` + `fps=30` filter if needed); verify motion looks right, don't assume. Also clips have no audio — any audio feature must be tested with an audio-bearing file, not these clips.
6. **WebKitGTK on Linux is the weakest Tauri webview** (no WebRTC, codec gaps, occasional DMABUF renderer issues — known workarounds: `WEBKIT_DISABLE_COMPOSITING_MODE=1`, `GDK_BACKEND=x11`). If the app shows a blank window, try those env vars before assuming a code bug.

## 11. Builder checklist (in order)

1. Azure apt line (§3) — system deps + GStreamer codecs.
2. Rustup install (§8) — `rustc --version` to confirm.
3. Scaffold: `npm create tauri-app@latest kiru-app -- --template react-ts`, `npm install`.
4. **Smoke test first:** one `<video>` + `convertFileSrc` playing `clip1.mp4` under `xvfb-run npm run tauri dev`. If black → fix codecs (§7) before writing editor code.
5. Rust commands: `probe_clip` (ffprobe JSON), `make_thumbnails` (filmstrip), `export_timeline` (build filter graph, spawn ffmpeg, stream progress via stderr `-progress`).
6. Frontend: timeline state in React, project JSON saved via a `save_project` command, black theme only.

## Sources (actually checked 2026-11-27)

- https://tauri.app/start/prerequisites/ — official prerequisites (Debian list + rustup command), read live.
- https://tauri.app/release/core/ — Tauri 2.12.7 (2026-11-18), CLI 2.12.6; 2.12.x line current.
- https://docs.rs/tauri/2.12.3/tauri/webview/struct.Webview.html — `convert_file_src`, `protocol-asset` feature, `assetProtocol` scope, CSP note.
- https://github.com/Impertio-Studio/Tauri-2-Claude-Skill-Package/blob/HEAD/docs/research/fragments/tauri-frontend-api.md — `convertFileSrc` import from `@tauri-apps/api/core`, asset-protocol config.
- https://github.com/Flow-Tube/Flow-Desktop/blob/HEAD/README.md — Linux media codecs: WebKitGTK + GStreamer, `gstreamer1.0-libav` requirement, AppImage bundling, DMABUF workarounds.
- https://git.hibas.dev/Buddy/splashhound/src/commit/c894ea9033c4dc853bc3b8eb41812b4ef2857296/README.md — Tauri 2 + ffmpeg sidecar pattern, 127.0.0.1 range-request video server, playback cache for undecodable formats.
- https://blogs.lupyd.com/blog/tauri-webrtc-video-calls-linux-cef/ — WebKitGTK limits on Linux, Tauri CEF runtime alpha, stock Chromium lacking H.264/AAC.
- https://dev.to/yeauty/the-state-of-media-processing-in-rust-2026-what-each-crate-actually-covers-2k2c — 2026 Rust media landscape: subprocess vs ffmpeg-next (maintenance-only) vs ffmpeg-sidecar vs rsmpeg vs ez-ffmpeg.
- https://docs.rs/crate/avio/latest — `avio` editing engine (timeline/clips/effects), MSRV Rust 1.93, `ff-*` primitives.
- https://www.skillhub.club/skills/lynricsy-hyperskills-tauri-e70dfc36b6 — asset-protocol scope warnings (keep scope narrow).
- https://www.ithub.directory/web-frameworks/tauri — Tauri 2.12.6 core, `tauri-cli` 2.12.5 latest, `create-tauri-app` scaffolding.
- https://spareilleux.github.io/learn/rust-for-csharp-java/16-desktop-ui-and-tauri/ — Tauri 2.11.5 pin, `create-tauri-app` 4.7.4, vanilla template layout.
- Inspiration (given in task, not re-opened): Final Phase Lite, https://youtu.be/4jILWH-BiIc — preview from files with no render, scrub/frame-step, render once at end.
- Live VM checks (no URL): `ffmpeg -filters`, `ffmpeg -encoders`, `ffprobe` on clip1–3/fire.mp4, thumbnail + filmstrip + export test renders, `fc-list`, `apt-cache policy` for all §3 packages, rustup reachability (`curl -sSf https://sh.rustup.rs` → 200).
