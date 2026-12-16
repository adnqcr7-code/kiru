# KIRU Round 9 — Research + Real-User Testing

Date: 2026-12-16. Team: research + real-user testing. No code edited.
Context read: kiru_ai_techniques + kiru_ui_judge skills, README.md, ROUND7.md,
JUDGES7.md, TRY-AI-MCP.md, refs-round9/ (all 5 refs; ref1/ref3 viewed full-size,
others from the round-9 brief). KIRU state going in: Design 91 / Code 91 pass,
Real-User 88 / Performance 78 fail (round 7); preview ~53% width, seek/scrub
latency and black transients are the known real-user blockers; NO video
generation, ever; token efficiency + deterministic-vs-semantic honesty are
defining principles.

---

## 1. What the best editors do in 2026 — what KIRU should steal

### The pattern across all of them
Every serious 2026 editor converged on the same three moves:
1. **An agent/co-editor inside the timeline** (CapCut Edit Pilot, Descript
   Underlord, Premiere AI Assistant, Runway Agent) — plain language in,
   timeline operations out, with a plan/preview before committing.
2. **Transcript as an editing surface** (Descript, Premiere text-based
   editing + Paper Edit) — delete words, delete footage.
3. **One-click cleanup passes** (silence/filler/retake removal, captions,
   reframe, loudness/ducking) presented as reviewable suggestions, not
   silent destruction.
KIRU already has the skeleton of all three via MCP (understanding bundle,
tighten_pauses, add_captions, dry-run diff + checkpoint). The gap is not
capability count — it is **surface**: none of it is visible/one-click in the
GUI, responses are too fat for cheap models, and there is no true 9:16.

### CapCut — steal the starter UX, not the generation
- AI Editor tab appears contextually when a clip is selected: smart scene
  cut, auto reframe, auto enhance, chroma key as toggles in the right panel
  [1]. Lesson: **AI features live where the clip is**, not in a separate
  "AI" menu a starter never opens.
- Auto Beat Sync drops yellow beat markers on the waveform; cuts snap to
  them [1]. KIRU has beat analysis in MCP but no visible beat markers +
  snap in the GUI timeline. This is the single most "anime edit" feature
  CapCut has and KIRU lacks on screen.
- Speed Graph / Value Graph in the keyframe menu: steep-then-flat curve =
  punch-in zoom, overshoot curve = bouncy text [2]. Named curve shapes,
  not raw bézier maths, is how starters learn easing.
- Auto-captions treated as kinetic typography: bold font, thick stroke,
  per-caption animation synced to speech [2]. Captions are a design
  element, not subtitles.
- 2026 CapCut added Edit Pilot (conversational assistant inside the
  multi-track editor) and generation (Seedance) [3]. Steal Edit Pilot's
  placement; skip generation (Adnan's rule, and KIRU's differentiator).

### Premiere Pro — steal search + paper edit, skip credits
- Media Intelligence: on-device natural-language search over footage
  ("woman on a bike at sunset"), visual + audio search, search-similar-
  frames from the program monitor [4][5]. KIRU version: local embeddings
  are too heavy for now, but a **measured-signals search** ("shots with
  fast motion + loud peak + caption containing X") is buildable from the
  existing storyboard/audio analysis and stays honest.
- Text-based editing + Paper Edit: rough cut assembled from transcript
  selections before touching the timeline [4][6]. KIRU's
  suggest_highlights + make_short is 70% of this; it needs a GUI
  transcript panel where clicking a sentence seeks, selecting sentences
  builds a short.
- Generative Extend (≤2s picture / ≤10s ambience) exists because clips are
  "a second too short for the music" [5][6]. KIRU must NOT generate frames,
  but the *problem* is real for beat edits: solve with speed-ramp-to-fit
  (stretch last 0.5s by easing speed down) + freeze-frame-with-motion-blur
  options, labelled honestly. See invention #4.
- Assistive tools included, generative tools metered [4] — KIRU's pitch
  writes itself: everything local, nothing metered.

### Descript — steal plan-first agent + transcript timeline
- Underlord (v2, Jan 2026): plain-language co-editor; since Oct 2026 it
  **describes the finished video in plain language before editing** and
  only asks about undecided decisions [7]. That is exactly KIRU's dry-run
  diff, but in words a starter understands. KIRU should render every edit
  plan as a plain-English summary card ("Cut 3 pauses, saving 4.2s. Add
  captions. Nothing else changes.") above the technical diff.
- Delete-a-word-delete-the-footage, filler removal, shorten word gaps,
  hide jump cuts with zooms [7][8]. KIRU tighten_pauses exists; the GUI
  needs the transcript view to make it feel like Descript.
- Descript shipped an official MCP connector (June 2026) for Claude/
  ChatGPT [8] — validation that KIRU's MCP-first AI is the right bet, and
  a warning: MCP alone is no longer a differentiator. Token efficiency
  and anime-specific tools are.

### Runway — steal frame-anchor + preview-before-spend, skip the model
- Aleph 2.0 Edit Studio: edit ONE frame, preview as a still, then
  propagate through the clip; change-this/keep-that prompt shape [9][10].
  KIRU translation (no generation): **grade/look anchoring** — set the look
  on one frame (preset + colour + overlay), preview still, apply to shot/
  scene/all-similar-shots with one click. KIRU already has shot looks and
  before/after sheets in MCP; the GUI flow is missing.
- Preview the cheap still before the expensive render [9]. KIRU: every AI
  plan shows before/after contact sheet before apply/export — already
  possible via kiru_before_after_sheet, not wired into a starter flow.

### Opus Clip / AutoCut — steal ranking honesty + review queues
- ClipAnything scores clips multimodal (visual, audio sentiment, facial,
  emotional peaks) and every clip gets a Virality Score with an
  explanation [11][12]. Reviewers consistently warn the score ranks, it
  does not predict — lower-scored clips sometimes win [11]. KIRU already
  refuses to call heuristics "quality"; keep that, but steal the
  **ranked review queue**: highlights as cards sorted by measured signals
  with the reasons printed on the card, accept/reject per card.
- AutoCut/Gling/Auto-Editor: silence, filler, retake, bad-take cutting
  with review before removal; Opus Speech Cleanup highlights filler/
  pauses/retakes for approval [13]. Pattern: **detect → highlight →
  approve in bulk**. KIRU tighten_pauses should surface the same queue in
  GUI + MCP (it currently returns a plan, not a reviewable list — see §2).
- Auto-reframe follows the active speaker with no manual keyframes [11].
  KIRU has no true 9:16 export at all — this is the biggest single
  capability hole for shorts/anime edits. Even a centre-crop + subject-
  aware pan (MediaPipe selfie segmentation already optional in status)
  beats "preview-only 9:16".

### Alight Motion — steal the graph, name the curves
- Velocity editing is the anime-edit language: 250–400% acceleration
  bursts, 25–50% slow-mo glides, impact freeze 1–2 frames on the kick,
  S-curve exit ramps, motion blur shutter ~1.0–1.2 [14].
- Graph editor with named feels: Fast-Out Snap (zoom reveals, text pop),
  Anticipation (pull-back before a cut), S-Curve (pans/ramps), Overshoot
  (bouncy text); copy/paste easing curve separately from values [15].
- Seamless transitions = paired curves across the cut (sharp ease-in on
  outgoing + sharp ease-out on incoming) + mirror tiles so zooms never
  show black edges [16]. KIRU zooms/pans must mirror-pad or starters will
  hit black borders instantly.
- XML preset sharing is how the Alight community spreads looks [14][16].
  KIRU equivalent: shareable JSON "curve + look" presets — trivially
  fits the project-JSON architecture.

### (a) Starter-friendly UX — concrete steal list
1. Contextual AI panel on clip selection (CapCut), plain words, toggles.
2. Beat markers on waveform + snap-to-beat toggle (CapCut).
3. Transcript panel: click word = seek, select text = build short,
   filler/pause highlights with bulk approve (Descript/Opus).
4. Named easing presets with tiny curve previews, not bézier handles
   first (Alight/CapCut graph).
5. Caption styles as one-tap kinetic presets with word-highlight (CapCut).
6. Plan-in-plain-English card before any AI apply (Descript Underlord).
7. Ranked highlight cards with printed reasons (Opus, minus fake score).

### (b) AI editing power — concrete steal list
1. Measured-signals media search (Premiere Media Intelligence, honest
   local version).
2. Look-anchoring: one frame → shot/scene/similar shots (Runway Aleph
   flow, deterministic grade instead of generation).
3. Review-queue cleanup: silence/filler/retake detection with per-item
   approve (AutoCut/Opus Speech Cleanup).
4. Auto-reframe to true 9:16 with subject tracking (CapCut/Opus) — also
   fixes KIRU's known 9:16 hole.
5. Paper-edit rough cut from transcript + highlights (Premiere/Descript).

### (c) Timeline/keyframe UX vs the round-9 refs
Refs decoded: lime (#B6F09C-ish / chartreuse) accent on near-black, rounded
floating panels with soft shadow, pill-shaped timeline clips with thumbnail
filmstrip inside, floating pill transport (timecode + play + "Start
animating"), left vertical tool rail, media grid cards with duration badges
(ref2/ref5), keyframe lanes under the clip labelled by property ("Scale X",
"Opacity") with diamond keyframes (ref1), crop frame with rule-of-thirds +
lime handles on the preview (ref1), glass prompt panel over preview (ref3),
bottom mode bar Cut/Edit/Color/Sound + History (ref2/ref5), purple/teal
track colours + orange playhead (ref4 — the one ref that fights the lime
system; treat ref4 as layout reference only, not colour).
Steal specifically:
- **Keyframe lanes as first-class timeline rows** (ref1), property-named,
  diamonds draggable, curve popover on click — this is Alight's graph
  made visible without opening a panel. Round 7 judge: keyframe delete
  hidden behind horizontal scroll, graph below fold. Lanes fix both.
- **Pill clips with filmstrip + track header chip** (ref1/ref3): track
  name, mute/lock/eye in the chip; selected clip = lime fill.
- **Floating transport pill** under preview (ref1/ref3) instead of a
  toolbar row — frees vertical space, preview gets bigger (round-7
  preview was ~53% width; refs are 65–75%).
- **Media grid cards** (ref2/ref5): thumbnail, duration badge, filename
  under, hover = preview scrub. KIRU bin is a list; grid is the starter
  expectation.
- **Crop/transform handles directly on preview** with thirds grid (ref1)
  — starters drag the picture, they don't type transform numbers.
- **Mode bar** Cut/Edit/Color/Sound (ref2) maps cleanly to KIRU panels
  and hides inspector sprawl (round-7: unconditional Background/Chroma/
  Mask headers). One mode = one panel set.
- Keep ONE accent (lime). Ref4's purple/orange/blue tracks are exactly
  the AI-slop multi-accent look Adnan rejects; track identity via label
  + icon, selection via lime.

---

## 2. Real-user / outside-AI test of the local MCP

Method: raw stdio JSON-RPC client (no KIRU code imported), server started
exactly as mcp-client-ready.json does, project kiru-v1-test.json
(4 clips, 13.625s). Every response measured. Full log kept in session;
numbers below are wire bytes of the JSON-RPC line.

| Call | Bytes | Time | Note |
|---|---:|---:|---|
| initialize | 2,007 | 0.24s | instructions field is genuinely good |
| tools/list | 32,289 | — | 28 tools; ~8k tokens before any work |
| kiru_status | 1,532 | 0.00s | honest capabilities, no OCR/9:16 stated |
| kiru_open_project | 7,495 | 0.02s | returns full timeline summary unasked |
| kiru_get_timeline | 10,931 | 0.00s | for a 4-clip project |
| kiru_list_media | 2,282 | 0.00s | fine |
| kiru_get_understanding_bundle (detail=summary) | 14,257 | 3.43s | first call pays analysis |
| kiru_get_understanding_bundle (default) | 33,449 | 0.01s | cached; default is NOT summary |
| kiru_suggest_highlights | 9,496 | 0.02s | big for 13s of video |
| kiru_suggest_beat_cuts | 678 | 0.01s | model citizen |
| kiru_edit_plan_schema | 13,300 | 0.00s | needed before first plan |
| kiru_make_short dry-run | 3,228 | 0.00s | diff is clear, ids readable |
| kiru_get_transcript | 2,751 | 0.00s | 3 cues; per-cue time objects bloat it |
| kiru_tighten_pauses dry-run | 5,078 | 0.00s | no speech project, still 5KB |
| kiru_add_captions dry-run | 5,205 | 0.00s | same |

### Friction list (in the order a new AI client hits them)
1. **No kiru_create_project.** An outside AI cannot start from nothing:
   it must open an existing project JSON or add media to one. "Create a
   synthetic project" (this task) is impossible via tools alone — I had
   to reuse kiru-v1-test.json. Every competitor agent starts from a blank
   project. This is the #1 missing capability.
2. **Argument-name traps.** `path` → error, must be `projectPath`;
   make_short wants `ranges:[{startSec,endSec}]`, not start/end. Errors
   say "Call tools/list" instead of naming the correct argument. A cheap
   model burns a 32KB tools/list re-read per mistake. Fix: error messages
   include the expected example (descriptions already contain examples —
   echo them in errors).
3. **Every response is sent twice**: `content[0].text` (JSON string) +
   `structuredContent` (same object). Wire bytes ≈ 2× payload. For a
   token-efficiency-defining product this is the biggest silent tax:
   bundle default 33.4KB ≈ 16.7KB real ≈ still ~4k tokens for 13 seconds
   of video. If MCP clients need both, make text a one-line summary and
   keep structuredContent as the payload.
4. **tools/list is 32KB** — descriptions carry examples (good) but schemas
   repeat projectPath/offset/limit/responseMode boilerplate 28 times.
   A `kiru_help(topic)` tool + leaner schemas could halve it; at minimum
   the initialize instructions should warn "tools/list is large, call once".
5. **Default bundle is the fat one.** detail=summary = 14.3KB, default =
   33.4KB. Default should be summary; full should be opt-in (the skill
   says detail modes exist — defaults point the wrong way).
6. **Time objects everywhere.** Every timestamp expands to
   {seconds,timecode,frame,fps}. In a 3-cue transcript that's most of the
   2.7KB. Compact mode should emit plain seconds and one fps at top level.
7. **kiru_open_project returns the timeline** (7.5KB) whether you asked or
   not; then get_timeline re-sends 10.9KB. Open should return title +
   duration + clip count + hash only.
8. **edit_plan_schema is 13.3KB** and effectively mandatory before the
   first plan (unknown op `add_caption` → error pointing back to it).
   Split: `kiru_edit_plan_schema(op)` per-operation, or embed a minimal
   example in validate errors. Also op naming: `set_caption` vs the
   `add_caption` every model will guess first — accept aliases.
9. **Dry-run plans return plan + dryRun echo + diff + hashes** (make_short
   3.2KB for a 2-range select). Compact diff only; echo is redundant.
10. **tighten_pauses / add_captions on a no-speech project return 5KB**
    instead of a 200-byte "no speech detected, nothing to do". Empty
    results must be tiny.
11. **No GUI sync** (already documented in TRY-AI-MCP.md): MCP edits land
    in the JSON; the open GUI doesn't see them. For a starter product
    this reads as "the AI did nothing". Needs file-watch reload at minimum.
12. **Highlights 9.5KB with no ranking card format** — reasons exist but
    buried; an AI (or GUI) must re-parse to build the Opus-style queue.
13. What worked well: initialize instructions (best-in-class honesty:
    measurements ≠ semantics, null OCR), status capability honesty,
    beat_cuts compactness, dry-run diff readability, checkpoint/undo
    model, error for unknown tool, make_short range→clip mapping with
    readable new ids (t1-range1-1).

Net: the MCP is capable and honest, but a fresh AI spends ~45KB
(tools/list + schema) before its first edit and ~2× on every response.
Token efficiency is claimed as defining — currently it's aspirational at
the wire level. Fixes 3+5+6 alone would cut a typical session by >60%.

---

## 3. Inventions — original to KIRU, ranked impact/effort

### 1. Beat-Locked Velocity Presets ("one tap, on-beat anime edit")
Detect beats (already in MCP), then offer named velocity shapes per clip
segment between beats: Whip-In, Impact Freeze, Slow-Mo Glide, S-Curve
Exit (Alight's language [14]) applied as speed+scale keyframes with paired
easing across cuts and mirror-padding. Starter picks a shape per beat from
a strip under the timeline; AI can propose the whole strip from measured
motion/energy. Nobody ships beat-grid + named velocity shapes as a
starter surface — Alight makes you hand-build every curve.
Prove: fixture song + 4 clips; assert keyframes land within 1 frame of
detected beats, export frame count exact, before/after contact sheet;
measure clicks-to-finished-edit vs manual (target <10).

### 2. Token-Budgeted Editing ("edit on a $0.01 model")
Make token cost a product feature: every MCP response carries
`_bytes`/`_estTokens`, a session budget the client can set, summary-by-
default everywhere, per-op schema, alias-tolerant ops, errors that teach
in <200 bytes. Publish the number: "full edit session on a 60s project
< 15k tokens" vs Descript/Opus credit meters. This is KIRU's moat and
currently its biggest measured weakness (§2).
Prove: scripted session (open → bundle → highlights → plan → dry-run →
apply → timeline) on a 60s fixture; byte total before/after; CI gate.

### 3. Circle-It Edit (pause, circle, one line — finally built, GUI+MCP)
Adnan's original v1-next idea, still unbuilt: pause preview, draw a
circle/arrow on the frame, type one line ("make this pop on the beat").
GUI sends frame + crop + timecode to the AI (kiru_get_frame cropPoint
already exists); AI returns a plan; plain-English card + before/after
sheet; apply on approval. Runway anchors on a frame [9]; KIRU anchors on
a *gesture* and edits deterministically.
Prove: 5 scripted circle prompts on fixture project; plan validates,
diff touches only intended clip/property, undo restores hash.

### 4. Honest Extend ("clip too short for the beat? stretch, don't fake")
When a clip ends before the next beat/cut point, offer measured fixes:
speed-ease the tail (100%→60%), freeze last frame + motion blur + slow
zoom, or borrow frames from the same shot elsewhere in the bin. Labelled
as time-stretch, never generated. Direct answer to Premiere Generative
Extend's use case [5] without generation.
Prove: fixture clip 0.8s short of beat; each option exports exact target
duration/frames; contact sheet shows no black/magenta frames.

### 5. Caption Beat-Highlight (karaoke captions from measured beats)
Word-timed captions (Whisper) where the highlighted word pops on the
*measured audio beat*, not just speech timing; style presets (bold stroke,
lime highlight — refs' accent) one-tap. CapCut does kinetic captions [2];
nobody syncs caption emphasis to the music grid for anime edits.
Prove: fixture with known beat times; assert highlight keyframes within
40ms of beats; export frames checked at 3 timestamps.

### 6. Shot-Match Colour ("make clip 3 look like clip 1")
Pick a reference frame; KIRU measures colour/brightness/contrast of both
shots (storyboard already measures these) and computes a deterministic
eq/colorbalance patch to match, previewed as before/after stills.
Deterministic, explainable ("+12% brightness, warmer mids"), no model.
Prove: synthetic pair with known grade difference; matched output's
measured stats within tolerance of reference; PSNR/ΔE reported.

### 7. Edit Recipes as Shareable JSON ("XML presets, but readable")
Curve + look + caption style + beat-shape strip exported as one small
JSON recipe with a name and preview thumbnail; import applies to any
project, AI can author recipes via MCP. Alight's XML economy [14][16]
without the opaque format; fits KIRU's JSON architecture and public repo.
Prove: recipe round-trip test (export → wipe → import → identical plan
diff); recipe file < 5KB for a full look.

---

## Sources
[1] https://github.com/tashisleepy/capcut-ai-director/blob/HEAD/knowledge-base/KF-07-audio-music-intelligence.md
[2] https://smarttoolgo.com/blog/capcut-editing-tricks/
[3] https://www.reel-stack.com/tools/capcut
[4] https://ai-fieldnotes.com/workflows/ai-in-the-edit-bay/
[5] https://shotkit.com/adobe-premiere-ai-tools-for-creatives/
[6] https://freakyjolly.com/premiere-pro-ai-features/
[7] https://www.yuzoki.com/tools/descript
[8] https://www.reel-stack.com/tools/descript
[9] https://aibirdview.com/blog/runway-review
[10] https://ivipid.com/runway-ai-video-editor/
[11] https://techiexpert.com/opus-clip-review/
[12] https://www.datastudios.org/post/opus-clip-clipanything-video-repurposing-virality-scoring-and-pricing
[13] https://www.opus.pro/blog/best-auto-video-editors
[14] https://alightmotionsapp.com/how-to-do-speed-ramping-velocity-curves-alight-motion/
[15] https://alightmotionsapp.org/alight-motion-keyframe-animation/
[16] https://alightmotionsapp.com/how-to-do-smooth-transitions-in-alight-motion/

Note on sources: several are 2026 review/guide sites summarising vendor
docs, not vendor pages themselves; feature existence is corroborated
across ≥2 sources for every steal-list item, pricing/credit details were
not relied on.
