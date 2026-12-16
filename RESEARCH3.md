# KIRU Round 3 — Research: CapCut-level starter set

Research only. No video generation, no app build. Researched 2026-11-28.
KIRU today: Tauri 2.12 Rust + React-TS + FFmpeg 8.1.2 (`~/workspace/kiru/kiru-app/`,
`lib.rs` ~1800 lines, `App.tsx` ~1790 lines). Already has: media bin, no-render
preview (scrub/frame-step), timeline trim/split/delete, captions, 4 anime presets,
overlays, keyframe motion + easing graph, distinct colours per clip, conditional
audio tracks, Hide/Lock, real export 1280×720 30fps. Feasibility notes below were
checked against the FFmpeg 8.1.2 filter list on this host — every filter named
in §3/§4 was verified present.

## 1. CapCut's core starter feature set

What makes CapCut the default for short-form editors. Sources are the CapCut
Google Play listing and independent 2026 reviews/guides.

### Core editing
- **Trim / split / merge, drag-and-drop multi-track timeline** — video, audio,
  overlay, text and sticker tracks. [Play listing](https://play.google.com/web/store/apps/details?id=com.lemon.lvoverseas&hl=en_US), [Filmora CapCut PC review](https://filmora.wondershare.com/video-editor-review/capcut-for-pc.html)
- **Transitions between clips** — fades, wipes, zooms, glitch cuts.
  [Play listing](https://play.google.com/web/store/apps/details?id=com.lemon.lvoverseas&hl=en_US)
- **Speed control 0.1×–100× + speed curves** — constant speed plus curve
  presets (Montage, Hero, Bullet, Flash in/out) for velocity edits; smooth
  slow-mo via optical-flow-style frame interpolation.
  [Play listing](https://play.google.com/web/store/apps/details?id=com.lemon.lvoverseas&hl=en_US), [ccapcutapk features](https://ccapcutapk.com/features/)
- **Reverse, freeze frame, mirror/rotate.** [ccapcutapk features](https://ccapcutapk.com/features/)

### Text & captions — the short-form signature
- **Auto captions** — speech recognition → timed subtitles, editable wording,
  styling, and caption templates (big animated word-by-word captions).
  [Play listing](https://play.google.com/web/store/apps/details?id=com.lemon.lvoverseas&hl=en_US), [work-management review](https://work-management.org/marketing/creators/capcut-review/)
- **Animated text templates** — titles, lower thirds, kinetic type in one tap;
  custom fonts can be imported. [Play listing](https://play.google.com/web/store/apps/details?id=com.lemon.lvoverseas&hl=en_US)
- **Text-to-speech** — dozens of voices, multiple languages.
  [Play listing](https://play.google.com/web/store/apps/details?id=com.lemon.lvoverseas&hl=en_US)

### Effects, filters & colour
- **Effects library (600+ in CapCut)** — glitch, blur, 3D, retro, light leaks,
  shake, dreamy/comic styles; filters updated weekly with trends.
  [thealightmotion.com comparison](https://thealightmotion.com/alight-motion-vs-capcut/),
  [Play listing](https://play.google.com/web/store/apps/details?id=com.lemon.lvoverseas&hl=en_US)
- **Colour correction** — brightness/contrast/temperature/saturation basics,
  plus Pro colour wheels (lift/gamma/gain), HSL and RGB curves, LUT import.
  [Filmora CapCut PC review](https://filmora.wondershare.com/video-editor-review/capcut-for-pc.html),
  [videowizardtools guide](https://videowizardtools.com/best-features-of-capcut/)

### Advanced (still "starter" in CapCut, because it's one tap)
- **Keyframe animation** for position, scale, opacity, rotation, effects —
  desktop adds a graph editor with Bezier curves.
  [Filmora CapCut PC review](https://filmora.wondershare.com/video-editor-review/capcut-for-pc.html)
- **Chroma key (green screen)** — pick a colour, adjust intensity/shadow.
  [Play listing](https://play.google.com/web/store/apps/details?id=com.lemon.lvoverseas&hl=en_US)
- **Masking + blend modes** — rectangle/circle/custom masks with feathering;
  blend modes layer clips visually.
  [Filmora CapCut PC review](https://filmora.wondershare.com/video-editor-review/capcut-for-pc.html)
- **Video stabilisation** for shaky handheld footage.
  [Play listing](https://play.google.com/web/store/apps/details?id=com.lemon.lvoverseas&hl=en_US)
- **Background removal (no green screen)** — AI cutout of people/objects.
  [Play listing](https://play.google.com/web/store/apps/details?id=com.lemon.lvoverseas&hl=en_US)
- **Motion tracking** — pin text/stickers to a moving subject.
  [techsith guide](https://techsith.com/how-do-i-use-capcut/)

### Audio & workflow
- **Music + SFX library** — millions of royalty-free music clips and sound
  effects; noise reduction; voice recording; vocal isolation.
  [Play listing](https://play.google.com/web/store/apps/details?id=com.lemon.lvoverseas&hl=en_US),
  [totalaitools CapCut page](https://totalaitools.net/ai-tools/CapCut/CapCut.html)
- **Beat sync / auto beat sync + markers** — clips snap to music beats
  (Match Cut dots on the audio timeline).
  [totalaitools CapCut page](https://totalaitools.net/ai-tools/CapCut/CapCut.html),
  [appdances](https://www.appdances.com/photo-video/CapCut-Photo-Video-Editor/)
- **Templates** — thousands of trending one-tap templates; swap in your media,
  timing/transitions/music come with it. Central to the CapCut experience.
  [work-management review](https://work-management.org/marketing/creators/capcut-review/),
  [appdances](https://www.appdances.com/photo-video/CapCut-Photo-Video-Editor/)
- **Canvas / aspect ratios** — 9:16, 1:1, 16:9 with blurred/colour background;
  auto reframe keeps the subject centred. [ccapcutapk features](https://ccapcutapk.com/features/)
- **Export up to 4K 60fps** (4K/60fps now Pro-gated; auto-captions and some
  effects were also moved behind Pro in the 2025 price restructure, $19.99/mo).
  [Filmora CapCut PC review](https://filmora.wondershare.com/video-editor-review/capcut-for-pc.html)

## 2. What Alight Motion lacks vs CapCut

Alight Motion is a motion-design app (vector shapes, keyframes on all settings,
160+ effect building blocks, grouping, frame-by-frame animation) — stronger
than CapCut at animation depth. Its gaps are workflow and platform gaps:

1. **No desktop version.** Android and iOS only; Windows/macOS listed as not
   compatible. CapCut has desktop + web. This is the single biggest gap for a
   desktop editor like KIRU — KIRU already wins it by existing.
   [alightmotionapkis comparison](https://alightmotionapkis.com/alight-motion-vs-capcut/),
   [capecutapks comparison](https://capecutapks.com/capcut-vs-alight-motion-which-is-better-in-2026/)
2. **No auto captions.** Subtitles need manual text layers or pre-rendered
   transparent video imported from an external transcription tool — a
   deal-breaker for two-uploads-a-day short-form workflows.
   [capecutapks comparison](https://capecutapks.com/capcut-vs-alight-motion-which-is-better-in-2026/),
   [postlabs comparison](https://postlabs.ai/blog/tiktok-growth/capcut-vs-alight-motion-tiktok-growth)
3. **No template library like CapCut's.** Only preset sharing via QR codes /
   XML files and community presets — no one-tap trending templates.
   [capecutapks comparison](https://capecutapks.com/capcut-vs-alight-motion-which-is-better-in-2026/)
4. **Free exports are watermarked; many effects locked behind Pro**
   (~$4.99/mo or ~$29.99/yr). CapCut's free tier is far more usable.
   [capecutapks comparison](https://capecutapks.com/capcut-vs-alight-motion-which-is-better-in-2026/),
   [thealightmotionsapk KineMaster comparison](https://thealightmotionsapk.com/alight-motion-vs-kinemaster/)
5. **No built-in trending music / SFX library or beat sync.** It has
   per-track volume and fade curves, but no CapCut-scale audio catalogue and
   no auto beat detection. [postlabs comparison](https://postlabs.ai/blog/tiktok-growth/capcut-vs-alight-motion-tiktok-growth)
6. **Heavy projects lag / export-fail on weaker phones** — multi-layer
   compositions with heavy effects slow down and fail on modest RAM.
   [alight-motion.en.download.it review](https://alight-motion.en.download.it/android/download)
7. **Steep learning curve** — dense interface, beginners need real time to
   learn it, where CapCut is walk-up usable.
   [alightmotionhq comparison](https://www.alightmotionhq.com/is-alight-motion-better-than-capcut/)

Where Alight Motion is *ahead* (KIRU should steal these at the After Effects
level, not the starter level): vector shapes + drawing, keyframe curves with
true Bezier handles (CapCut only has ease toggles), grouping layers, 160+
combinable effect building blocks, frame-by-frame animation.
[postlabs comparison](https://postlabs.ai/blog/tiktok-growth/capcut-vs-alight-motion-tiktok-growth)

## 3. Scoped CapCut-level STARTER set for KIRU

Ranking by value for Adnan (anime/short-form editor) × buildability in
Rust + FFmpeg + React. "FFmpeg filter" notes are verified against FFmpeg 8.1.2
on this host.

### Must-build (Round 3 core)
1. **Transitions between clips** — cross-dissolve, fade to black/white,
   wipe, zoom cut. FFmpeg `xfade` + `fade` already exist; needs a transition
   picker in the timeline and filter-graph work in `lib.rs`. Highest value:
   every edit needs cuts that aren't hard jumps.
2. **Animated captions (word-by-word / karaoke style)** — the single most
   recognisable short-form look. KIRU already has plain captions; add
   per-word timing, pop/scale animation on the active word, and caption
   style presets. Render via `drawtext`/`ass` filter. Build on the existing
   caption track.
3. **Speed control + speed curves** — constant 0.1×–4× plus curve presets
   (ramp up / ramp down / flash in-out, the velocity-edit base) and smooth
   slow-mo. FFmpeg `setpts` + `atempo` (constant), `minterpolate` (smooth
   slow-mo). Curve UI can reuse the existing keyframe/easing graph.
4. **Effects & filters library** — named, one-click presets built from
   FFmpeg filters KIRU can already call: glitch (`geq`/`noise`/`tblend`),
   blur (`gblur`/`boxblur`), shake, flash, vignette, film grain, RGB split.
   This is mostly a preset catalogue + UI on top of the existing overlay/
   filter plumbing, not new engine work.
5. **Colour correction panel** — brightness/contrast/saturation/gamma
   sliders + temperature + LUT import. FFmpeg `eq`, `hue`, `colorbalance`,
   `curves`, `lut3d` all present. Extends the existing Inspector sliders.
6. **Chroma key** — FFmpeg `chromakey`/`colorkey` filters exist; needs a
   colour picker + intensity/similarity sliders in the Inspector. One
   filter, big creative unlock (green-screen anime clips).
7. **Audio: fades, volume keyframes, noise reduction, beat markers** —
   `afade`, `volume` (keyframe-able, reuses existing keyframe system),
   `afftdn`/`arnndn` noise reduction; waveform-based beat markers for
   snapping cuts to music. KIRU already has audio tracks + waveforms.
8. **Canvas / aspect ratio + 9:16 export** — 1080×1920 vertical export with
   blurred-background fill for landscape clips. Export is currently
   1280×720-only; this is a project-setting + `scale`/pad filter change.
   Without it KIRU can't ship a Short/Reel/TikTok natively.

### Nice-to-have (same round if time, else first in next round)
- **Project templates** — saved project JSON with placeholder media slots
  (KIRU already saves project JSON; a template = a preset project file +
  "replace media" flow). Cheap, high CapCut-parity value.
- **Freeze frame + reverse clip** — freeze = export one frame as a still
  clip; reverse = `reverse` filter. Both trivial FFmpeg ops.
- **Video stabilisation** — `vidstabdetect` + `vidstabtransform` (two-pass,
  present in FFmpeg 8.1.2). Slow, but a checkbox + two-pass export.
- **Text-to-speech voiceover** — KIRU's past videos already used TTS
  narration; wire a local TTS voice into the timeline as an audio clip.
- **Masking (rectangle/circle) + blend modes** — `maskedmerge`/`alphamerge`
  + `blend` filters all present; rectangle/circle masks are straightforward,
  freehand pen masks are not. Ship shape masks only.

### Defer to After Effects level
- **Auto captions (speech-to-text)** — needs a local STT model (e.g.
  whisper.cpp); no such dependency exists in KIRU today and it is a heavy
  new subsystem, not a filter. *One line: big win, but a whole new engine
  dependency — do it as its own round, after the starter set lands.*
- **Motion tracking (pin text to a moving subject)** — needs computer
  vision / feature tracking; FFmpeg has no tracker. *One line: no CV stack
  in KIRU, needs OpenCV or similar — AE level.*
- **Background removal without green screen (AI cutout)** — needs a
  segmentation model (e.g. Rembg/ONNX); heavy model dependency, slow on
  integrated graphics. *One line: model download + inference runtime is a
  new subsystem, not a filter — AE level.*
- **Vector shapes + drawing + grouping layers** — Alight Motion's home
  turf; needs a vector layer type and a shape editor in the canvas.
  *One line: new layer type and canvas tooling, not an incremental add.*
- **True Bezier keyframe curve editing** — KIRU has easing presets + a
  draggable-dot graph; full Bezier handles per keyframe is a UI + data
  model upgrade. *One line: upgrade the existing graph, don't rebuild it.*
- **Auto reframe (16:9 → 9:16 keeping subject centred)** — needs subject
  detection; same CV problem as motion tracking. *One line: needs a
  detector, same blocker as motion tracking.*
- **Cloud sync / template marketplace / stock music library** — needs a
  server, accounts, and licensed assets. *One line: product/infra work, not
  editor work — out of scope for a local desktop app.*

### NOT feasible here (say so honestly)
- **AI video generation / AI avatars / script-to-video** — out of scope
  by Adnan's own call (no video vision model, generated video looks bad),
  and KIRU has no model runtime. Not a gap to close.
- **Real-time GPU effects preview at 4K** — Dell Latitude 7400, integrated
  graphics, CPU FFmpeg filters; 4K 60fps export/preview will be slow.
  CapCut-level *features* are feasible; CapCut-level *4K speed* is not on
  this hardware. Target 1080p (720p/1080p + 9:16) and be honest about it.
- **Optical-flow slow-mo matching CapCut quality** — `minterpolate` exists
  but is CPU-slow and artifact-prone vs CapCut's tuned implementation;
  usable, not equal.

## Sources (all accessed 2026-11-28)
- CapCut Google Play listing — https://play.google.com/web/store/apps/details?id=com.lemon.lvoverseas&hl=en_US
- Filmora, "CapCut on PC" — https://filmora.wondershare.com/video-editor-review/capcut-for-pc.html
- VideoWizardTools, "10 Best CapCut Features" — https://videowizardtools.com/best-features-of-capcut/
- Work-Management.org, "CapCut Review 2026" — https://work-management.org/marketing/creators/capcut-review/
- ccapcutapk, "CapCut APK Features 2026" — https://ccapcutapk.com/features/
- TechSith, "How Do I Use CapCut?" — https://techsith.com/how-do-i-use-capcut/
- TotalAITools, CapCut page — https://totalaitools.net/ai-tools/CapCut/CapCut.html
- AppDances, CapCut review — https://www.appdances.com/photo-video/CapCut-Photo-Video-Editor/
- thealightmotion.com comparison — https://thealightmotion.com/alight-motion-vs-capcut/
- alightmotionapkis comparison — https://alightmotionapkis.com/alight-motion-vs-capcut/
- capecutapks comparison — https://capecutapks.com/capcut-vs-alight-motion-which-is-better-in-2026/
- Postlabs comparison — https://postlabs.ai/blog/tiktok-growth/capcut-vs-alight-motion-tiktok-growth
- alightmotionhq comparison — https://www.alightmotionhq.com/is-alight-motion-better-than-capcut/
- Filmora, Alight Motion review — https://filmora.wondershare.com/more-tips/alight-motion-app-review.html
- thealightmotionsapk, Alight Motion vs KineMaster — https://thealightmotionsapk.com/alight-motion-vs-kinemaster/
- FFmpeg 8.1.2 filter availability verified locally on this host
  (`chromakey`, `xfade`, `setpts`, `atempo`, `minterpolate`, `eq`, `hue`,
  `colorbalance`, `curves`, `lut3d`, `gblur`, `geq`, `vignette`, `afade`,
  `afftdn`, `arnndn`, `vidstabdetect`, `vidstabtransform`, `blend`,
  `maskedmerge`, `alphamerge`, `drawtext`, `ass` — all present).
