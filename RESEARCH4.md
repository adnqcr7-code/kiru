# KIRU Round 4 — Research: Auto Captions + Background Remover

**Date:** 2026-11-29 · **Status:** research only, nothing built.
**Scope:** (a) auto captions, local + free; (b) green-screen keying via CorridorKey;
(c) no-green-screen background removal on CPU. Host: Linux VM, **no GPU**,
4 vCPU, 7.7 GiB RAM in this VM (the Dell Latitude 7400 target has 16 GB —
this VM is the weaker box, so numbers here are a floor, not a ceiling).
No `nvidia-smi`, no `/dev/dri`.

**Headline verdict:** captions and no-green-screen removal both work on this
host, verified by running them. CorridorKey does **not** belong on this host —
it needs a real NVIDIA GPU, and its licence forbids bundling/reselling it, so
KIRU must treat it as an optional external tool the user installs themselves.
Details + exact commands in §4.

---

## 0. What the test media actually contains (ffprobe, 2026-11-29)

| File | Streams | Duration |
|---|---|---|
| `kiru-app/public/media/clips/clip1.mp4` | video only (H.264, 1024×576) | 5.06 s |
| `kiru-app/public/media/clips/clip2.mp4` | video only (H.264) | 5.06 s |
| `kiru-app/public/media/clips/clip3.mp4` | video only (H.264) | 5.06 s |
| `kiru-app/public/media/sfx/fastwoosh.mp3` | audio (MP3, non-speech) | 1.07 s |
| `kiru-app/public/media/sfx/hit.mp3` | audio (MP3, non-speech) | 6.24 s |
| `kiru-app/public/media/sfx/woosh1.mp3` | audio (MP3, non-speech) | 4.94 s |

**Consequence: the bundled test clips have no speech at all, so auto-captions
has nothing to transcribe on them.** Captions only make sense for
user-imported clips with a voice track. All caption timings below were
measured on real speech instead: `remotion-demo/public/narration/neural-narration.mp3`
(50.5 s of English TTS narration, 423 KB). The clips are also anime
landscapes with no person and no green screen, which matters for §3: the
removers ran fine, but on a landscape they (correctly) find no subject.

Side note for the build: `/tmp` on this host is a **512 MB tmpfs**
(78% full during this test). Any round-4 sidecar must put models, temp
frames and caches under the app data dir / workspace, never `/tmp`.

---

## 1. CorridorKey (Corridor Crew / Niko Pueringer)

Sources read 2026-11-29 (page text, not the live browser):
`github.com/nikopueringer/CorridorKey` (v1 repo) and
`github.com/nikopueringer/CorridorKey2.0` (v2 repo), plus
`notes.nicolasdeville.com/github/corridorkey/` as a cross-check.

### 1.1 What it is

A neural green/blue-screen keyer. Unlike a chroma keyer it does *physical
unmixing*: for every pixel it predicts the true straight (un-multiplied)
foreground colour **and** a clean linear alpha channel, so hair, motion blur
and translucent edges survive. Inputs: the RGB plate + a **coarse alpha hint**
(a rough black/white mask — a rough chroma key or AI roto is enough; the
model was trained on coarse, blurry, eroded masks). Outputs: raw linear
alpha matte (EXR), straight foreground colour, premultiplied RGBA, and a
checkerboard comp preview. Input colour contract: sRGB / Rec.709
display-coded footage (linear EXR sequences also supported via frame dirs).

Author: Niko Pueringer, co-founder of Corridor Digital (Corridor Crew).
Built for season 3 of *Son of a Dungeon*, released free March 2026.
v1 repo last commit 28 May 2026 (per the notes page); the action has since
moved to v2.0 and the paid plugin at corridorkey.com.

### 1.2 Two different repos — do not confuse them

| | CorridorKey v1 (`nikopueringer/CorridorKey`) | CorridorKey 2.0 (`nikopueringer/CorridorKey2.0`) |
|---|---|---|
| Model | CorridorKey v1.0 (green) + CorridorKeyBlue 1.0 (blue), ~300 MB each | CorridorKey 2.0, **~5 GB** weights |
| Designed/trained by | Niko Pueringer | Zachary Harris, with Niko / Corridor Digital |
| Hint | **Required** — coarse alpha hint (own chroma key, GVM, or VideoMaMa) | **Optional** — no-hint, first-frame-hint, or full-hint-video modes |
| No-green-screen? | No — needs a green/blue plate + hint | **Yes, in no-hint mode** — the model itself decides what the foreground subject is |
| Min GPU | 6–8 GB VRAM (README: "most recent build should work on computers with 6-8 gig of VRAM"); built on an RTX Pro 6000 96 GB | **RTX 30-series or newer, 4 GB VRAM up to 1440p, 6 GB for 4K** (torch 2.9.1 / torchvision 0.24.1, CUDA) |
| Setup | `uv` (astral); `uv sync` (CPU/MPS default), `uv sync --extra cuda`, `--extra mlx` (Apple Silicon), `--extra rocm` (RX 7000/9000 Linux) | plain venv + pip; `pip install torch==2.9.1 torchvision==0.24.1 --index-url https://download.pytorch.org/whl/cu128`, then `pip install -r requirements.txt`, `python scripts/download_weights.py` |
| Models hosted | Hugging Face, auto-download on first run into `CorridorKeyModule/checkpoints/` (`CorridorKey_v1.0.safetensors`, `CorridorKeyBlue_1.0.safetensors`) | Hugging Face into `weights/` + three frozen foundation models into `vfms/`: C-RADIOv4-SO400M (NVIDIA), MoGe-2 ViT-B (Microsoft), RVM small (Google DeepMind) |
| Screen colour | `--screen-color auto` (samples first frame) / `green` / `blue` | green + blue (no separate blue checkpoint mentioned) |
| CLI | `clip_manager.py` wizard / `run_inference`, drag-and-drop launchers, Docker profiles `gpu` and `cpu` | `python infer.py --input shot.mp4 --output_dir out`, `--hint_first_frame`, `--hint_video`, `--hint_quality 0.95`, `--hann_chunk/--hann_stride`, `--low_vram`, `--outputs alpha fg checker cutout` (`cutout` = ProRes 4444 with alpha) |
| Licence | CC BY-NC-SA 4.0 **variation** + Corridor terms (see §1.3) | CC BY-NC-SA 4.0 **variation** + Corridor terms, **different details** (see §1.3) |
| Repo state | Public, ~5 commits in v2.0 repo, 2,296 stars, created 2026-07-15; v1 last commit May 2026 | Same repo facts (v2.0 repo); 0 releases/tags; `LICENSE` file present, GitHub shows "Other (NOASSERTION)" |

v2.0 VRAM table (from its README, measured on synthetic clips; smaller
windows = less temporal consistency):

| GPU mem | 720p | 1080p | 1440p | 4K |
|---|---|---|---|---|
| 4 GB | 4/2 low-VRAM | 2/1 low-VRAM | 1/1 low-VRAM | not enough |
| 6 GB | 24/12 low-VRAM | 8/4 low-VRAM | 4/2 low-VRAM | 2/1 low-VRAM |
| 8 GB | 24/12 low-VRAM | 8/4 low-VRAM | 8/4 low-VRAM | 4/2 low-VRAM |
| 12 GB | 80/40 low-VRAM | 24/12 low-VRAM | 8/4 | 8/4 low-VRAM |
| 16 GB | 80/40 | 48/24 low-VRAM | 24/12 low-VRAM | 8/4 low-VRAM |

(Hann window shown as chunk/stride; 80/40 = max context, 1/1 = per-frame.)

### 1.3 Licence — read this before writing any code

**Both versions are CC BY-NC-SA 4.0 *variations* with extra Corridor terms,
NOT OSI open source. Neither may be repackaged and sold, and neither may be
offered as a paid API/inference service. KIRU must NOT bundle CorridorKey,
ship its weights, or sell/rent access to it.**

v1 README, "CorridorKey Licensing and Permissions" (verbatim substance):

> "Use this tool for whatever you'd like, including for processing images as
> part of a commercial project! You MAY NOT repackage this tool and sell it,
> and any variations or improvements of this tool that are released must
> remain under the same license, and must include the name Corridor Key. You
> MAY NOT offer inference with this model as a paid API service. If you run a
> commercial software package or inference service and wish to incorporate
> this tool into your software, shoot us an email to work out an agreement!
> … contact@corridordigital.com. Outside of the stipulations listed above,
> this license is effectively a variation of [CC BY-NC-SA 4.0]. Please keep
> the Corridor Key name in any future forks or releases!"

v2.0 README, "Licensing and Permissions" (verbatim substance):

> "Use CorridorKey for whatever you'd like, including processing footage for
> commercial projects. What you make with it is yours. You may not sell this
> tool, or charge for access to its code or model, and you may not offer it as
> a paid API or inference service, unless given permission by Corridor Digital.
> You may build on the code and model, but what you release must be freely
> accessible, stay under this same license, and keep the CorridorKey name.
> Donationware and pay-what-you-want are fine. **Organizations with more than
> US $20 million in annual revenue need to purchase a seat of the CorridorKey
> plugin for each person using this tool.** … If you run a commercial software
> package and want to integrate CorridorKey, email contact@corridordigital.com.
> The full terms are in LICENSE. The license is a variation of CC BY-NC-SA 4.0
> with additional terms."

v2.0 foundation-model licences (THIRD_PARTY_NOTICES.md): C-RADIO by NVIDIA
(NVIDIA Open Model License), MoGe by Microsoft (MIT), RVM by Google DeepMind
(code Apache 2.0, weights CC-BY 4.0).

**Implication for KIRU:** KIRU is a free, personal editor, not a commercial
package — but "incorporate this tool into your software" is exactly what
bundling it would be, and the licence demands an agreement for that. The
safe integration is **external + optional**: KIRU detects a user-installed
CorridorKey (v1 or v2.0) on disk, shells out to it, and never ships its code
or weights. The user downloads it themselves from GitHub under its own
licence. Credit + link in the UI (§1.6). If Adnan ever sells KIRU, email
contact@corridordigital.com first — do not ship this feature in a paid build
without that agreement.

### 1.4 CPU fallback — does it run without a GPU?

**Documented: yes, it starts; measured speed on CPU: NOT verified in this
round (see §5).** Evidence:

- v1 auto-detects devices in priority **CUDA > MPS > CPU**; explicit
  `--device cpu` flag and `CORRIDORKEY_DEVICE=cpu` env var exist
  (`uv run python clip_manager.py --action run_inference --device cpu`).
  Docker Compose ships a `cpu` profile:
  `docker compose --profile cpu run --rm corridorkey-cpu run_inference --device cpu`.
- `uv sync` with no extras is the CPU/MPS build ("works everywhere").
- BUT: the backbone predicts at a native **2048×2048** resolution, and the
  README's own numbers assume a 96 GB workstation card; the community is
  "actively optimizing it for consumer GPUs". On CPU the same 2048² inference
  is reasonably expected to take **tens of seconds to minutes per frame**
  (estimate, not a measurement — the live CPU install test was blocked by
  an execution-risk check, see §5.1).
- v2.0 is stricter: its setup section says outright "You need an NVIDIA GPU
  (currently RTX 30-series or newer)". No CPU mode is documented for v2.0,
  and its failure behaviour is explicit: "The runtime intentionally does not
  silently switch modes. Missing weights, missing foundation assets, missing
  ffmpeg, unsupported inputs, and load mismatches raise errors."

**Plain conclusion: on this no-GPU host, CorridorKey is not usable in
practice.** A 5 s clip is 150 frames; even at an optimistic 10 s/frame on CPU
that is 25 minutes for 5 seconds of footage, before the ~300 MB (v1) /
~5 GB (v2.0) downloads and a multi-GB PyTorch install. The honest UI
behaviour on a GPU-less machine is to show the feature as unavailable with
the reason and the requirements — not to attempt a CPU run that will look
hung. On a GPU machine (≥6 GB VRAM, NVIDIA, CUDA 12.8+ for v1;
RTX 30+ / ≥4 GB for v2.0) it is the best-quality green-screen option KIRU
can offer.

### 1.5 CorridorKey 2.0 / "Hint Frame" for no-green-screen removal

**Released and usable.** The v2.0 repo (created 2026-07-15, 2,296 stars,
5 commits) is the release: `infer.py` + drag-and-drop launchers, and its
**no-hint mode** is precisely "remove background without a green screen and
without a hint" — `python infer.py --input shot.mp4 --output_dir out_no_hint`
lets the model decide the foreground subject itself. Trade-off stated in the
README: fastest setup, but less controlled when several plausible subjects
are present, and the model may pick a different subject than intended.
First-frame-hint mode (`--hint_first_frame matte.png --hint_quality 0.95`,
optionally a single painted frame from KIRU's own mask tool) is the
recommended practical mode — it pins the subject identity and the model's
Hann-window carry tracks it through the shot. Full-hint-video mode takes a
matte for every frame. **Caveat:** no-hint mode needs the v2.0 GPU
(RTX 30+, 4 GB VRAM); it does not solve the no-GPU problem. For CPU-only
machines the no-green-screen answer is §3 (rembg / MediaPipe), not v2.0.
The paid plugin/standalone app at corridorkey.com is the artist-friendly
route for users who don't want the Python setup.

Note: v1's "Hint Frame" idea (GVM / VideoMaMa as optional AlphaHint
generators) is different — those are heavy optional modules (GVM ~80 GB
VRAM natively, VideoMaMa ~24 GB+ even optimised) and are **not**
recommended for KIRU. KIRU already has a chroma keyer: its own rough
chroma-key mask is the right AlphaHint source for v1 (the model was trained
on exactly that kind of coarse mask).

### 1.6 UI wording (copy-paste)

GPU machine, CorridorKey found:

> "AI Key (CorridorKey) — neural green/blue-screen keying by Corridor
> Digital. Your clip is processed locally by CorridorKey (installed
> separately on this machine)."

GPU machine, CorridorKey NOT found:

> "AI Key needs CorridorKey (free from Corridor Digital) + an NVIDIA GPU
> with 6 GB VRAM (RTX 30-series or newer for v2.0). [Get CorridorKey]
> KIRU's built-in chroma key still works without it."

No-GPU machine (this host):

> "AI Key (CorridorKey) needs an NVIDIA GPU — this machine has none, so the
> button is off. Built-in chroma key and background removal below still work.
> CorridorKey is free from github.com/nikopueringer/CorridorKey — if you run
> KIRU on a GPU machine later, it will light up."

About / credits screen (required by the licence — keep the name):

> "Background keying powered by CorridorKey, © Corridor Digital —
> github.com/nikopueringer/CorridorKey — licensed under a CC BY-NC-SA 4.0
> variation (not open source). CorridorKey is not bundled with KIRU; it runs
> from your own separate install. Commercial embedding needs an agreement:
> contact@corridordigital.com."

---

## 2. Auto captions, local + free

### 2.1 Verdict: faster-whisper — VERIFIED WORKING on this host

**Tested 2026-11-29 on this VM** (4 vCPU, no GPU): venv at
`~/workspace/kiru/.r4venv`, models cached at
`~/workspace/kiru/.r4cache/hf`. Speech: 50.5 s English narration.

| Model | Size | Cached load | Transcribe 50.5 s audio | Speed | Words |
|---|---|---|---|---|---|
| `tiny.en` | ~75 MB (Systran `faster-whisper-tiny.en`) | 2.7 s | **6.5 s** | **7.8× realtime** | 21 segments, word timestamps on |
| `base.en` | ~145 MB (Systran `faster-whisper-base.en`) | 21.8 s* | **9.5 s** | **5.3× realtime** | 9 segments (longer cues), same text |

\* First run of `tiny.en` took 171.7 s wall, almost all of it the one-time
model download over this host's slow egress; cached loads are the 2.7 s
figure. The base.en first run completed inside its 33 s wall time.
Transcription quality on clean narration: essentially perfect for both —
tiny.en reproduced the script word-for-word in the segments checked
("Imagine a machine that learns the way you do…"). tiny.en splits into
shorter segments (nicer for caption cues); base.en merges into longer cues.
Published independent test (Oct 2026, 4 CPU threads, 125 s audio):
tiny 2.3 s, base 2.6 s, small 7.1 s — same shape as our numbers.

Install (verified): `pip install faster-whisper` → faster-whisper **1.2.1**,
CTranslate2 **4.9.1**. No PyTorch needed (this is the big win over
`openai/whisper`: the venv stays hundreds of MB, not GB).

```python
from faster_whisper import WhisperModel
model = WhisperModel("tiny.en", device="cpu", compute_type="int8")
segments, info = model.transcribe(audio, beam_size=5, word_timestamps=True)
# segments carry .start / .end / .text and per-word .words with .start/.end
```

**Gotcha found by testing — do not skip this.** faster-whisper 1.2.1 +
current PyAV is broken: `transcribe(path)` crashes with
`TypeError: open() got an unexpected keyword argument 'metadata_errors'`
(PyAV ≥15 removed that kwarg). **Workaround verified in this round:**
decode the audio with FFmpeg to 16 kHz mono float32 and pass a NumPy array
instead of a path —

```bash
ffmpeg -v error -i clip.mp4 -f f32le -ac 1 -ar 16000 -
```

— or pin `av<15`. The array path is the better choice for KIRU anyway:
FFmpeg is already a dependency, and it also handles "extract the audio
track from the clip" in the same step. Also note: faster-whisper's own
published CPU benchmark (13 min audio, small model, 8 threads i7-12700K):
faster-whisper int8 1m42s / 1,477 MB RAM; whisper.cpp fp32 2m05s / 1,049 MB.
Our 4-vCPU box is slower than that i7, and still hit 5–8× realtime on
tiny/base — a 60 s talking-head clip captions in ~10 s.

**Licences:** faster-whisper is **MIT**. OpenAI Whisper model weights are
**MIT**. No attribution UI needed; a one-line credit in About is polite
("Captions by OpenAI Whisper, run locally via faster-whisper (MIT)").

### 2.2 whisper.cpp — not run here, viable second choice

Published numbers only (faster-whisper PyPI README benchmark, same 13 min
audio / i7-12700K / 8 threads): whisper.cpp small fp32 2m05s, 1,049 MB RAM;
with OpenVINO 1m45s. whisper.cpp is C/C++ on ggml, no Python runtime, models
75 MB (tiny) to 2.9 GB (large) as ggml files, quantised variants (e.g. Q5_0)
available. It is the better pick **only** if KIRU wants a single native
binary with no Python sidecar (e.g. shipped as a bundled `whisper-cli`
binary + ggml model file). Cost: building/shipping a C++ binary per OS and
a separate model-download path. **Recommendation: faster-whisper first**
(Python sidecar, already proven on this exact host); revisit whisper.cpp if
the Python sidecar ever becomes a packaging problem. Not executed on this
host — see §5.

### 2.3 Vosk — not needed, not verified

Vosk (Apache-2.0, small models ~40–50 MB) is the usual lightweight
alternative, but it is strictly worse than Whisper on accuracy and there is
no reason to use it now that faster-whisper is proven on this host. Not
installed or tested in this round. Keep as a named fallback only.

### 2.4 What captions need from KIRU

1. Extract audio: `ffmpeg -i clip -vn -ac 1 -ar 16000 out.wav` (skip clips
   with no audio stream — the bundled test clips have none; detect with
   ffprobe first and say "No audio in this clip" instead of failing).
2. Transcribe with tiny.en (default) / base.en (quality toggle) /
   small.en (~484 MB, best accuracy, still ~5× realtime per published tests).
3. Word timestamps → caption cues: group words into ≤42-char lines,
   max 2 lines, split on sentence/pauses, min cue ~0.8 s. tiny.en's short
   segments are already close to cue-shaped; base.en needs re-splitting.
4. Language: auto-detect (`info.language`, prob 1.00 on our test) with a
   manual override; `.en` models are English-only and smaller — use
   `tiny`/`base` (multilingual, ~same size) if non-English matters.
5. Sidecar process, cancellable, model lazy-loaded on first use with a
   download progress bar; unload (exit the sidecar) when done so the
   ~1–1.5 GB peak RSS is released. Never block the UI thread.

---

## 3. No-green-screen background removal on CPU

### 3.1 rembg (U²-Net) — VERIFIED WORKING on this host

**Tested 2026-11-29 on this VM:** `pip install "rembg[cpu]"` → rembg
**2.0.88**, ONNX Runtime 1.32.0. Model `u2net.onnx` **176 MB**, auto-downloaded
from GitHub releases in ~15 s to `~/.u2net` (set `U2NET_HOME` under the app
data dir instead). One 1024×576 frame from clip1:

| Run | Time |
|---|---|
| Session create (incl. 176 MB download, first run) | 18.4 s |
| Inference, warm, per frame | **1.87 s / 1.79 s** |

Honest quality note: the test frame is an anime landscape with no person
or object, and u2net returned **99.9% transparent** — it correctly found no
foreground subject and removed the whole scene. That is the model behaving
as designed (it is a salient-object segmenter), not a bug — but it shows
u2net is the wrong tool for "remove the sky from a landscape". On a person /
product shot it cuts a usable matte (published IoU 0.872 on a ground-truth
set; IS-Net scores 0.987 at ~0.7 s/frame on a desktop CPU per the same
benchmark — see below).

Video math at 1.8 s/frame: a 5 s clip at 30 fps = 150 frames ≈ **4.5 min**;
at 10 fps sampling ≈ 50 s + mask interpolation between keyframes. So rembg
is a **"process in background, show progress"** feature, not a live preview
effect. Practical design: segment every Nth frame (e.g. every 3rd frame at
30 fps = 10 fps masks), interpolate/blur masks in between, cache masks per
clip. At 540p-ish working resolution it is roughly 2× faster than 1024×576.

**Licence trap — read this.** rembg itself is **MIT**, but **since 2.0.86 the
default model is `bria-rmbg` (BRIA RMBG-2.0, ~1.02 GB), whose licence
requires a paid agreement for commercial use and is CC BY-NC 4.0 in
independent measurements.** KIRU must **always name the model explicitly**
(`new_session("u2net")`) and never call bare `remove()` / the default.
Safe models + licences: `u2net` (~176 MB, **Apache-2.0**), `isnet-general-use`
(~178 MB, **Apache-2.0**), `u2netp` (~4 MB, fastest, lower quality),
`silueta` (~43 MB), `birefnet-general` (~374 MB, MIT, best quality but
~10 s/frame CPU and up to 12 GB RAM in one benchmark — avoid on CPU).
Pin both the rembg version and the model name. Load the session once and
reuse it (recreating it per frame costs ~4.6 s vs ~2.1 s in published tests).

```python
from rembg import new_session, remove
session = new_session("u2net")          # NEVER the default bria-rmbg
out = remove(frame_pil, session=session) # RGBA PIL image
```

### 3.2 MediaPipe selfie segmentation — VERIFIED WORKING on this host

**Tested 2026-11-29 on this VM, two ways:** npm package
`@mediapipe/tasks-vision` **1.2.3** installs cleanly (5 s), and the Python
`mediapipe` **1.2.3** package runs the same model on CPU.

Model: `selfie_segmenter.tflite`, float16, **249,537 bytes** (matches the
published size), from
`storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite`.
Input 256×256, person-vs-background only. CPU delegate (XNNPACK):

| Run | Time per 1024×576 frame |
|---|---|
| 1st (warmup) | 56 ms |
| Warm | **17–20 ms** |

That is effectively real-time (~50 fps) on this 4-vCPU box, with a 0.6 s
segmenter setup. Published Google numbers agree (Pixel 6, whole pipeline:
~33 ms CPU for the square selfie model; hair model ~58 ms; multiclass
~218 ms CPU / 71 ms GPU). On the landscape test frame it found 0.4% of
pixels above 0.5 confidence — again correct behaviour: **it only sees
people**, and there is no person in the frame.

**Licence:** MediaPipe Tasks + selfie model are **Apache-2.0**. The
`@mediapipe/tasks-vision` npm package is the natural fit for KIRU's
React frontend: WASM runtime self-hosted from the npm package
(`FilesetResolver.forVisionTasks(wasmBasePath)`), GPU delegate = WebGL,
CPU fallback = WASM. In Tauri's webview the WebGL delegate may or may not
be available — always implement the CPU-delegate fallback and check the
mask is non-empty (a GPU delegate can silently return empty masks; see the
published Android debugging report). Note the model input is 256×256, so
edges are soft — fine for a live preview / webcam-style cutout, not for a
final-quality composite. For final export, prefer rembg masks.

### 3.3 rembg vs MediaPipe — which for KIRU

| | rembg + u2net | MediaPipe selfie |
|---|---|---|
| What it segments | Any salient object (people, products, animals) | **People only** |
| Model size | 176 MB (u2net) / 178 MB (isnet) | **0.25 MB** |
| Per 1024×576 frame, this CPU | **~1.8 s** | **~0.02 s** |
| Video use | Background job, sampled frames + interpolation | Live preview + export at reduced res |
| Edge quality | Good, hair OK-ish; IS-Net better | Soft (256×256 input), hair weak |
| Licence | MIT code; **u2net/isnet Apache-2.0** (avoid default bria-rmbg) | **Apache-2.0** (code + model) |
| Integration | Python sidecar (ONNX Runtime) | **JS/WASM in the Tauri frontend** (npm) or Python |
| Verified here | Yes — install, download, 2 timed runs | Yes — npm install, model download, 3 timed runs |

**Use both, for different jobs:** MediaPipe for the live "does this clip
have a person I can cut out?" preview (instant, tiny download), rembg
u2net/isnet for the export-quality matte (slow background job). Neither
replaces CorridorKey for green-screen work — they solve the *other* problem
(no green screen at all).

---

## 4. Recommendation — the exact stack

### (a) Auto captions — faster-whisper (tiny.en default)

- **Install (sidecar, lazy):** `python -m venv <app-data>/sidecar/whisper && <venv>/bin/pip install "faster-whisper==1.2.1"`; model auto-downloads on first use from Hugging Face (`Systran/faster-whisper-tiny.en`, ~75 MB; `base.en` ~145 MB; `small.en` ~484 MB). Cache under the app data dir (`HF_HOME`), never `/tmp`.
- **Run:** `ffmpeg -i <clip> -vn -ac 1 -ar 16000 -f f32le -` → NumPy array → `WhisperModel("tiny.en", device="cpu", compute_type="int8")` → `transcribe(audio, beam_size=5, word_timestamps=True)`. **Do not pass a file path** (PyAV `metadata_errors` crash in 1.2.1) — the ffmpeg-pipe route is verified.
- **Licence:** MIT (faster-whisper + Whisper weights). Free, local, no account.
- **Expected UX:** ~7× realtime on this weak VM (50 s of speech ≈ 7 s), ~2.7 s cached model load; first use adds a one-time ~75 MB download with a progress bar. Cancel = kill the sidecar process. Release = sidecar exits after the job (frees ~1–1.5 GB peak RSS).
- **UI copy:** "Auto Captions — transcribes speech on this machine (Whisper, local, no upload). First use downloads a 75 MB model."

### (b) Green-screen keying — CorridorKey (external, GPU-gated) + FFmpeg chroma key (CPU fallback)

- **GPU present (detect via `nvidia-smi` / torch CUDA):** offer **CorridorKey
  2.0** first (no-hint mode also covers §c), **v1** as the fallback for
  pre-RTX-30 cards. KIRU shells out to the user's own install; it never
  bundles code or weights.
  - v2.0: `python infer.py --input shot.mp4 --output_dir out --outputs alpha fg checker cutout` (weights ~5 GB, torch 2.9.1, CUDA, RTX 30+, 4 GB VRAM ≤1440p / 6 GB 4K).
  - v1: `uv run python clip_manager.py --action run_inference --device cuda` with an AlphaHint — generate the hint from **KIRU's own chroma keyer** (the model is trained for exactly that kind of coarse mask). Models ~300 MB each from Hugging Face (`CorridorKey_v1.0.safetensors`, `CorridorKeyBlue_1.0.safetensors`), CUDA 12.8+, 6–8 GB VRAM.
  - **Licence:** CC BY-NC-SA 4.0 variation + Corridor terms for both (see §1.3). Credit in UI + About (§1.6). Commercial embedding needs an agreement: contact@corridordigital.com. Never sell, never paid-API.
- **No GPU (this host):** feature shown disabled with the §1.6 wording.
  **CPU fallback = KIRU's existing FFmpeg chroma key** (already shipped:
  mask + chroma key in round 3), optionally refined with a rembg/MediaPipe
  mask as the hint. Do **not** attempt CorridorKey on CPU in the app —
  documented to start, but at a 2048² backbone it is minutes-per-frame
  territory and will look hung. If Adnan insists on a CPU attempt, gate it
  behind "process 10 test frames first" and a cancel button.
- **Hint-frame flow for v1 (worth building):** user clicks a person/object
  in the preview → KIRU builds a rough mask (chroma key or MediaPipe) →
  that mask is the AlphaHint CorridorKey consumes. This is the "made easy"
  part of the brief, and it reuses tools already in the app.

### (c) No-green-screen removal — MediaPipe live + rembg export

- **Live preview / person cutout:** `@mediapipe/tasks-vision` (npm, Apache-2.0),
  `FilesetResolver.forVisionTasks(<bundled wasm>)`,
  `ImageSegmenter` with `selfie_segmenter.tflite` (249 KB, Apache-2.0),
  delegate GPU (WebGL) with CPU (WASM) fallback; verify masks are non-empty.
  ~20 ms/frame on this CPU — genuinely live. People only, soft edges.
- **Export-quality matte:** rembg sidecar, `pip install "rembg[cpu]==2.0.88"`,
  `new_session("u2net")` (~176 MB, Apache-2.0) or `isnet-general-use`
  (~178 MB, Apache-2.0, better edges, ~2–5× slower). **Never the default
  model** (bria-rmbg, commercial licence). Background job: sample every 3rd
  frame, interpolate masks, cache per clip, progress bar + cancel (kill
  sidecar). ~1.8 s/frame at 1024×576 on this VM → a 5 s clip ≈ 1–4.5 min
  depending on sampling.
- **Object click/highlight (the brief's "click an object or person"):** for
  people, MediaPipe gives the mask for free; for arbitrary objects, rembg's
  salient-object mask is the first pass, and a click point can pick between
  connected components of that mask. True click-anything segmentation (SAM)
  is out of scope for CPU — SAM needs GPU or ~10 s+/frame. Say so in the UI
  if the user clicks a non-salient area ("no clear subject here").

### Cross-cutting: lazy-load + cancel + release (applies to all three)

- **Lazy-load:** no model downloads at app install. Each AI feature
  downloads its model on first use, with progress + size shown up front,
  into `<app-data>/models/<tool>/`. If the download fails or the user
  cancels, the feature stays off — never a half-installed state.
- **Cancel:** every AI job runs in a **separate sidecar process** (Python
  for Whisper/rembg, the CorridorKey CLI as a child process). Cancel = kill
  the process + delete its partial outputs. The Tauri UI never blocks.
- **Release:** sidecars are short-lived — they exit when the job finishes
  or is cancelled, which frees the model RAM (Whisper ~1–1.5 GB peak,
  rembg u2net ~1.5 GB peak, CorridorKey GPU VRAM per §1.2 table).
  Long-running jobs stream progress (frames done / total, ETA) over stdout
  or a socket; the UI polls, never waits synchronously.
- **GPU detection (Rust/Tauri):** check `nvidia-smi` on PATH and/or
  `torch.cuda.is_available()` in the sidecar; cache the result at startup.
  Three states: `gpu-ok` (CorridorKey enabled), `gpu-low-vram` (enabled
  with `--low_vram` / small Hann windows for v2.0), `no-gpu` (disabled with
  explanation). Re-check on demand from Settings, not on every launch.

---

## 5. What was NOT verified (honest gaps)

1. **CorridorKey CPU speed — NOT verified, attempt blocked.** v1 has a
   `--device cpu` path and a Docker CPU profile, so it starts on CPU, but no
   frame was timed on CPU in this round. A live install test (`git clone` +
   `uv sync`) was started and then **stopped by the runtime's execution-risk
   check** on the cloned repo content, and the clone was removed; the check
   means the CPU install/run test cannot be completed this way without the
   user explicitly approving running that repo's code. Expectation, labelled
   as such: tens of seconds to minutes per frame at its native 2048²
   backbone. v2.0 documents no CPU mode at all and requires an RTX 30+ GPU.
2. **CorridorKey end-to-end quality.** No GPU on this host, so no real key
   was ever produced here. All quality claims are the README's and the
   community's, not measurements.
3. **whisper.cpp on this host.** Not built or run; numbers are the
   faster-whisper project's published benchmark. It remains a viable
   second choice, not a verified one.
4. **Vosk.** Not installed or tested; named fallback only.
5. **MediaPipe in the Tauri webview (JS/WASM path).** Verified as an npm
   install + the same model running under Python/TFLite on CPU (17–20 ms).
   The in-webview WASM/WebGL path was not executed — WebGL delegate
   availability inside Tauri's webview on the Dell is untested and must be
   checked in the build round (with the CPU-delegate fallback already coded).
6. **rembg `isnet-general-use` and `birefnet-general` timings on this host.**
   Only `u2net` was timed. Published figures are quoted for the others.
7. **CorridorKey v1 LICENSE file text.** The README's licensing section was
   read in full (quoted §1.3); the standalone LICENSE file was not fetched.
   The README text is what the project itself presents as the terms.
8. **First-download times** depend on this host's egress (observed
   ~0.5–3 MB/s early, bursting to ~40 MB/s on GitHub releases). On Adnan's
   Dell with normal broadband they will be much faster; the sizes (75 MB /
   145 MB / 176 MB / 249 KB / 300 MB / ~5 GB) are the stable facts.

---

## Appendix — test log (all commands run 2026-11-29 on this VM)

- Host: `nproc` → 4; `free` → 7.7 Gi total; `nvidia-smi` → not found;
  `/dev/dri` → absent; `ffmpeg` 8.1.2; Python 3.12.3; Node v24.22.1.
- ffprobe of all 6 files in `kiru-app/public/media/{clips,sfx}/` (§0).
- Test venv: `python3 -m venv ~/workspace/kiru/.r4venv`
  (kept for the build round; 1.4 GB). Model cache:
  `~/workspace/kiru/.r4cache` (384 MB: tiny.en, base.en, u2net.onnx).
  `/tmp` is a 512 MB tmpfs — venv/cache deliberately placed in the workspace.
- faster-whisper: `pip install faster-whisper` → 1.2.1, CTranslate2 4.9.1.
  `WhisperModel("tiny.en", device="cpu", compute_type="int8")`, audio via
  `ffmpeg -f f32le -ac 1 -ar 16000 -` → NumPy array (PyAV path crashes, §2.1).
  Results §2.1. Speech file:
  `~/workspace/remotion-demo/public/narration/neural-narration.mp3` (50.5 s).
- rembg: `pip install "rembg[cpu]"` → 2.0.88, onnxruntime 1.32.0.
  Frame: `ffmpeg -ss 2 -i clip1.mp4 -frames:v 1 clip1-f2s.png` (1024×576).
  `new_session("u2net")` → 18.4 s incl. 176 MB download; `remove()` 1.87 s /
  1.79 s; output 99.9% transparent (no subject in a landscape — §3.1).
- MediaPipe: `npm install @mediapipe/tasks-vision` → 1.2.3 (5 s);
  `pip install mediapipe` → 1.2.3; model `selfie_segmenter.tflite`
  249,537 bytes from Google's model bucket; CPU delegate, XNNPACK:
  56 ms first, 17–20 ms warm, mask mean confidence 0.009 on the landscape
  frame (no person — §3.2).
- CorridorKey: READMEs of both repos read in full (licence sections quoted
  §1.3). A CPU install test (`git clone` + `uv sync`) was started, then
  stopped by the runtime's execution-risk check on the cloned repo content
  and the clone removed — see §5.1. No CorridorKey code was executed.
