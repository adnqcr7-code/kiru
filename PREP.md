# KIRU — Prep Report (2026-11-26, ~22:55 EST)

Scout/prep only. No app built. Remotion attempt archived, environment checked.

## 1. What was archived

Moved (not deleted) from `~/workspace/kiru/` into `~/workspace/kiru/remotion-attempt/`:

- `src/` — `project.json`, `KiruComposition.tsx`, `Root.tsx`, `index.ts`, `anime/presets.ts`, `anime/components.tsx`
- `editor/` — was EMPTY (package.json referenced `node editor/server.mjs`, which never existed)
- `public/` — `clips/` (clip1–3.mp4, independent copies, not symlinks), `overlays/` (fire/particles/explosion/lightleak.mp4), `sfx/` (woosh1/fastwoosh/hit.mp3)
- `package.json`, `tsconfig.json`, `remotion.config.ts`
- `node_modules` — moved as the SYMLINK itself (`-> /home/hatch/workspace/remotion-demo/node_modules`); the linked target was NOT copied or followed

Verified after move: `~/workspace/kiru/` contains only `remotion-attempt/` (no RESEARCH.md existed). `~/workspace/remotion-demo/` untouched (1.0 GB, all files present, `public/clips/` still lists clip1/2/3.mp4).

## 2. What the Remotion attempt already did (worth keeping)

- **Timeline-as-JSON idea (the main keeper):** `src/project.json` is the whole project; `KiruComposition.tsx` reads it and renders — nothing hardcoded. Clips are sequential `Sequence`s, `durationFrames = trimOut - trimIn`, start frames cumulative. Each clip: trim, preset (colour grade), overlay (screen-blend, 0.45 opacity), caption (top/bottom, timed), SFX. Plus a slow zoom (1 → 1.12 over the clip), letterbox, and a progress bar.
- `src/anime/presets.ts`: 4 presets — SHONEN (#ff6b2c), CYBER (#00e5ff), SLICE OF LIFE (#ff7eb6), DARK (#9d4edd) — each with bg/accent/accent2/text + a CSS grade string (saturate/contrast/brightness/hue-rotate). These grade values map directly to FFmpeg `eq` filter params in the Rust build.
- `src/anime/components.tsx`: AnimeTitle (spring scale-in, shake on beat), CaptionBar, Flash, Letterbox — design reference for drawtext/caption rendering.
- `package.json` scripts: `render` / `render:test` / `studio` (Remotion 4.0.547, React 18.3.1, TS 5.6.3).

### ⚠️ Gotcha found: fps mismatch
The project JSON assumes **30 fps** (`fps: 30`, trimOut up to 150 frames), but the actual clips are **16 fps** (see §3). A 5.06 s clip at 16 fps has only ~81 frames, so `trimOut: 135/150` overshoots the real clip length. The Rust build must either re-time trims to real clip fps/duration or re-encode clips to 30 fps. Also: **clips have no audio track** — all sound in the old edit came from the SFX mp3s.

## 3. Clip specs (ffprobe, from ~/workspace/remotion-demo/public/clips/)

| Clip | Content | Duration | FPS | Resolution | Codec | Audio |
|------|---------|----------|-----|------------|-------|-------|
| clip1.mp4 | train station / cherry blossom | 5.0625 s | 16 | 1024×576 | h264 | none |
| clip2.mp4 | sunset green tram | 5.0625 s | 16 | 1024×576 | h264 | none |
| clip3.mp4 | sakura bike ride | 5.0625 s | 16 | 1024×576 | h264 | none |

All three identical specs. Overlays in remotion-demo: 52 MB total; SFX: 440 KB total.

## 4. Disk

`df -h ~/workspace`: 150 GB disk, 22 GB used, **127 GB free** (15% used). Plenty of room.

## 5. FFmpeg

- ffmpeg **8.1.2** (built with gcc 13, Ubuntu 24.04.1), ffprobe present.
- Encoders: **libx264** (+ libx264rgb) and **aac** both present.
- Filters present (all needed ones): `drawtext`, `overlay`, `eq`, `scale`, `trim`, `concat`, `xfade` (plus `atrim`, `scale2ref`, `histeq`, `geq`).

## 6. Fonts (for drawtext)

`fc-list`: **1998 fonts**. Includes Noto Sans / Noto Serif families (many weights/scripts), DejaVu Serif, and JetBrains Mono (`~/.local/share/fonts/JetBrainsMono.ttf`). No shortage of caption fonts; pick a bold sans (e.g. Noto Sans Bold / DejaVu Sans Bold) for captions.

## 7. Tauri system deps

**Present:** `libgtk-3-0` 3.24.41 (+ `-common`), `librsvg2-2` 2.58.0 (runtime only), `libssl-dev` 3.0.13, `pkg-config` 1.8.1.
**MISSING (must install before Tauri build):** `libwebkit2gtk-4.1-dev` (no webkit2gtk at all), `libayatana-appindicator3-dev` (none), `libgtk-3-dev`, `librsvg2-dev`, `libsoup`, `javascriptcoregtk`. `~/workspace/azure-ubuntu.sources` exists (azure-only apt route — plain `apt-get update` hangs on this host, per AGENTS.md).

## 8. Rust toolchain

- **rustup reachable:** `curl -sI https://sh.rustup.rs` → HTTP 200 OK; `https://static.rust-lang.org` → HTTP 200 OK.
- **Rust already installed but NOT on PATH:** `~/.cargo/bin/rustc` = **1.99.1**, `cargo` = 1.99.1 (plus rust-analyzer, clippy, rustfmt in `~/.cargo/bin/`). Add `~/.cargo/bin` to PATH or the build agent will think Rust is missing.
- python3 **3.12.3**, gcc **13.3.0**, node **v24.22.1**.

## 9. Timeline JSON schema (exact, from archived src/project.json)

```json
{"clips":[{"captionEnd":90,"captionPosition":"bottom","captionStart":0,"captionText":"NEON SAKURA — KIRU v1","id":"a1","label":"Train station","overlay":"fire","preset":"SHONEN","sfx":"","src":"clips/clip1.mp4","trimIn":15,"trimOut":135},{"captionEnd":0,"captionPosition":"bottom","captionStart":0,"captionText":"","id":"a2","label":"Sunset tram (part 1)","overlay":"particles","preset":"CYBER","sfx":"sfx/woosh1.mp3","src":"clips/clip2.mp4","trimIn":0,"trimOut":75},{"captionEnd":75,"captionPosition":"bottom","captionStart":0,"captionText":"Sunset, wet streets, neon coming on.","id":"a3","label":"Sunset tram (part 2)","overlay":"explosion","preset":"DARK","sfx":"","src":"clips/clip2.mp4","trimIn":75,"trimOut":150},{"captionEnd":120,"captionPosition":"top","captionStart":0,"captionText":"Cherry blossoms, slow morning.","id":"a4","label":"Sakura ride","overlay":"lightleak","preset":"SLICE OF LIFE","sfx":"","src":"clips/clip3.mp4","trimIn":0,"trimOut":120}],"fps":30,"height":720,"title":"KIRU v1 test","width":1280}
```

Pretty-printed, the schema is:

```json
{
  "title": "KIRU v1 test",
  "fps": 30,
  "width": 1280,
  "height": 720,
  "clips": [
    {
      "id": "a1",
      "src": "clips/clip1.mp4",
      "label": "Train station",
      "preset": "SHONEN",
      "trimIn": 15,
      "trimOut": 135,
      "overlay": "fire",
      "captionText": "NEON SAKURA — KIRU v1",
      "captionStart": 0,
      "captionEnd": 90,
      "captionPosition": "bottom",
      "sfx": ""
    }
  ]
}
```

Field notes: `trimIn`/`trimOut` are in frames at project `fps`; `durationFrames = trimOut - trimIn`; clips play back-to-back in array order. `preset` ∈ SHONEN | CYBER | SLICE OF LIFE | DARK. `overlay` ∈ fire | particles | explosion | lightleak | "" (none). `captionPosition` ∈ top | bottom; empty `captionText` = no caption. `sfx` is a path relative to `public/` or "" for none. Overlay name → file mapping (from KiruComposition.tsx): fire→`overlays/fire.mp4`, particles→`overlays/particles.mp4`, explosion→`overlays/explosion.mp4`, lightleak→`overlays/lightleak.mp4`; explosion overlay shows only for the first 60 frames of its clip.
