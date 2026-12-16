# KIRU AI tools / MCP

KIRU now has a local AI-facing layer for models that cannot truly watch
video, and for vision models that can inspect frames.

- **Text-only models** get a transcript, a textual storyboard, audio
  signals, timeline state, and deterministic edit helpers.
- **Vision models** additionally get labelled contact sheets, frames,
  crop/zoom, and rendered before/after sheets.
- **Both** edit through validated plans with dry-run diffs, checkpoints,
  undo/redo, rollback, preview rendering, and real KIRU export.

No video generation. No paid API. No arbitrary shell tool.

## Run it

From `kiru-app/`:

```bash
npm run mcp
```

That starts a local stdio MCP server with roots:

- `~/workspace/kiru`
- `~/workspace/your_files`

Direct command:

```bash
python3 ~/workspace/kiru/kiru-app/mcp/kiru_mcp.py \
  --root ~/workspace/kiru \
  --root ~/workspace/your_files
```

Example MCP client config:
`kiru-app/mcp/examples/mcp-client.json`.

Optional flags:

```bash
--project /path/to/project.json   # open at startup
--state-dir /path/to/state        # cache/previews, inside a root
--kiru-bin /path/to/kiru-app      # export binary override
```

Environment alternatives: `KIRU_MCP_ROOTS` (path-separated),
`KIRU_BIN`, `KIRU_SIDECAR_PYTHON`, `KIRU_SIDECAR_DIR`.

Python 3.10+ needs NumPy and Pillow for analysis/contact sheets:

```bash
python3 -m venv .venv-mcp
.venv-mcp/bin/pip install -r kiru-app/mcp/requirements.txt
.venv-mcp/bin/python kiru-app/mcp/kiru_mcp.py --root ~/workspace/kiru --root ~/workspace/your_files
```

FFmpeg/ffprobe must be on PATH. Transcription reuses KIRU's
faster-whisper sidecar and its venv/cache when present; without it,
existing project captions still work and Whisper calls explain the fix.
Roots are fail-closed: with no `--root` (and no `KIRU_MCP_ROOTS`) the
server refuses to start rather than allowlisting your home directory.

## How an AI should edit

1. `kiru_status`
2. `kiru_open_project`
3. Text-only: `kiru_get_understanding_bundle`
4. Vision: also `kiru_get_contact_sheet`; cite grid coordinates such as
   `A1`, shot ids, and timecodes.
5. Build one small plan with reasons.
6. `kiru_validate_edit_plan` and read the diff.
7. `kiru_apply_edit_plan`
8. Verify with `kiru_get_timeline`, `kiru_render_preview` or
   `kiru_export`; vision models should use `kiru_before_after_sheet`.

The same guidance is available as MCP resource
`kiru://guide/ai-editing` and prompts `kiru_text_only_edit`,
`kiru_vision_edit`, and `kiru_review_edit`.

## Video understanding without video understanding

### Transcript

- Existing project auto-captions and caption text, aligned to timeline
  seconds.
- Optional local faster-whisper `tiny.en` / `base.en` transcription.
- Cue ids, start/end in seconds + timecode + frame, word timestamps and
  probabilities when Whisper runs.
- Pause, filler, repeated-phrase, keyword, and hook-candidate signals.
- Speaker labels are `null`: no diarisation model is installed, so
  speakers are not guessed.

### Textual storyboard

For each detected shot:

- stable shot id, clip/media id, start/end/duration;
- transcript text and cue ids overlapping the shot;
- dominant colour and mean RGB;
- brightness, contrast, saturation, sharpness;
- motion amount, residual motion, camera-move estimate and confidence;
- blur/dark/bright/low-contrast/high-motion/black/freeze flags;
- audio kinds overlapping the shot;
- suggested cut points from scene boundaries, silence, and beat onsets;
- duplicate/near-duplicate shot candidates.

Colour/motion/camera fields are measurements, not semantic scene
understanding. OCR runs only if `tesseract` is installed. Person presence
runs only when requested and MediaPipe selfie segmentation is available.
Object detection is not installed; object fields stay `null`.

### Audio

- Silence gaps with adaptive dBFS threshold.
- Loud peaks and mean/peak dBFS. This is not LUFS.
- Onset/beat markers, estimated BPM, and beat confidence.
- Coarse silence/speech/music-like/sound segments. Speech requires
  transcript evidence; music-like is a low-confidence heuristic.

### Vision aids

- Contact sheets with grid coordinate, shot id, timecode, and transcript
  or colour/camera detail on every tile.
- Frame at timeline or media time.
- Crop region or crop-point zoom for a circled area.
- Source frames for speed, or `rendered=true` frames that include
  captions, filters, overlays, and transitions.
- Before/after sheets from rendered previews.
- Images return as MCP image content plus file path/URI, dimensions, and
  timestamp metadata.

## Tool catalog

Read/understand:

- `kiru_status`
- `kiru_open_project`
- `kiru_list_media`
- `kiru_get_timeline`
- `kiru_validate_project`
- `kiru_get_transcript`
- `kiru_get_storyboard`
- `kiru_analyze_media`
- `kiru_get_understanding_bundle`
- `kiru_get_frame`
- `kiru_get_contact_sheet`
- `kiru_before_after_sheet`
- `kiru_edit_plan_schema`
- `kiru_validate_edit_plan`
- `kiru_suggest_highlights`
- `kiru_suggest_beat_cuts`
- `kiru_list_checkpoints`

Edit:

- `kiru_add_media`
- `kiru_apply_edit_plan`
- `kiru_tighten_pauses`
- `kiru_add_captions`
- `kiru_make_short`
- `kiru_undo`
- `kiru_redo`
- `kiru_rollback`
- `kiru_save_project`
- `kiru_render_preview`
- `kiru_export`

Edit-plan operations cover add/delete/move/reorder/trim/split/select
ranges, captions and auto-captions, transitions, presets/filters,
overlays/SFX, speed and speed keyframes, volume/fades, transform/crop/
colour, motion keyframes, mask/chroma/background-removal settings, shot
looks, templates, audio add/delete/move/trim/patch, title/aspect/hidden
tracks.

Resources:

- `kiru://guide/ai-editing`
- `kiru://schema/edit-plan`
- `kiru://project/timeline`
- `kiru://project/transcript`
- `kiru://project/storyboard`

## Safety model

- Local stdio only.
- Every caller path must resolve inside an allowlisted `--root`.
  Symlink escapes are blocked.
- No arbitrary shell execution. The server runs only fixed-argv FFmpeg,
  ffprobe, the existing caption/MediaPipe sidecars, optional tesseract,
  and the KIRU binary for preview/export.
- Tool annotations mark read-only vs destructive operations.
- Edit plans validate before writing. Apply is atomic at the project-file
  level and creates a checkpoint first.
- Dry-run returns a timeline text diff, changed/added/removed ids,
  before→after field values, hashes, and before/after durations.
- Undo/redo are session stacks; checkpoints persist beside the project in
  `.kiru-ai/checkpoints/`.
- Export, preview, frame, and contact-sheet outputs refuse to overwrite
  an existing caller path unless `overwrite=true`.
- Arguments are validated server-side against each tool schema; a string
  `"false"` is rejected, never treated as true.
- If the project file changes outside MCP (for example in the GUI),
  apply/undo/redo/rollback refuse to clobber it and ask you to reopen.
- If the GUI is open, reopen the project there after MCP edits; live sync
  is not built.

## Example text-only workflow

```json
{"name":"kiru_open_project","arguments":{"projectPath":"/home/hatch/workspace/kiru/r4-test-media/r4-captions-project.json"}}
{"name":"kiru_get_understanding_bundle","arguments":{"detail":"summary"}}
{"name":"kiru_suggest_highlights","arguments":{"maxItems":5}}
{"name":"kiru_make_short","arguments":{"ranges":[{"startSec":0,"endSec":7.481,"reason":"Hook through payoff cue."}],"apply":false}}
{"name":"kiru_make_short","arguments":{"ranges":[{"startSec":0,"endSec":7.481,"reason":"Hook through payoff cue."}],"apply":true}}
{"name":"kiru_export","arguments":{"outputPath":"/home/hatch/workspace/kiru/ai-demo/text-only-export.mp4","overwrite":true}}
```

## Example vision workflow

```json
{"name":"kiru_open_project","arguments":{"projectPath":"/home/hatch/workspace/kiru/kiru-v1-test.json"}}
{"name":"kiru_get_contact_sheet","arguments":{"maxTiles":9,"columns":2}}
{"name":"kiru_validate_edit_plan","arguments":{"plan":{"title":"Warm sunset","operations":[{"op":"apply_shot_look","clipId":"t2a","look":"golden","reason":"Sunset tile reads cool."}]}}}
{"name":"kiru_before_after_sheet","arguments":{"plan":{"title":"Warm sunset","operations":[{"op":"apply_shot_look","clipId":"t2a","look":"golden","reason":"Sunset tile reads cool."}]}}}
{"name":"kiru_apply_edit_plan","arguments":{"plan":{"title":"Warm sunset","operations":[{"op":"apply_shot_look","clipId":"t2a","look":"golden","reason":"Sunset tile reads cool."}]}}}
```

## Honest limits

- Shot detection samples frames and uses frame differences; dissolves and
  very gradual changes can merge shots.
- Camera-move labels are block-matching estimates with confidence.
- Beat/BPM and music-like labels are heuristics, especially on speech.
- OCR is unavailable unless tesseract is installed.
- Person detection is optional MediaPipe selfie segmentation, people only.
- No object detection, speaker diarisation, or semantic scene labels.
- Tighten-pauses refuses to remove internal pauses when speech is on
  separate A1 audio over video, because that would desync picture/voice.
- Clip-owned audio is not mixed into KIRU export; A1 audio clips are.
- True 9:16 export is not built; 9:16 remains preview-only.
- 1080p export presets upscale the 720p timeline.
- CorridorKey remains external-only, credited, and untested here; it is
  not bundled or invoked by MCP.
- Mac/Windows builds and real-display mouse testing remain open.

## Verification

See `JUDGES-AI.md` for test evidence, demo exports, judge scores, and
blockers. Demo artifacts live in `ai-demo/`; reviewed contact sheets are
saved as `~/workspace/your_files/kiru-ai-*.png`.

## Targeted engineering pass (2026-12-06)

- Compact responses are default; `responseMode:"full"` and explicit
  include flags restore verbose text/timeline/diffs.
- Transcript pagination bounds cues, text, signals, and words for both
  project and media scopes.
- Auto captions partition across clip boundaries using Whisper word
  timestamps when available; uncertain/unassigned words are reported.
- Beat accents preserve timing by default; `mode:"cuts"`/`"both"` returns
  genuine speech-checked split suggestions.
- Understanding bundle summary/standard/full are distinct token tiers and
  include deterministic editing evidence labelled as non-semantic.
- Contact-sheet selection is adaptive by default, deduplicates candidates,
  covers the timeline, and links tiles to shot/timecode evidence.
- Local undo/redo and checkpoint files have count/byte budgets.
- Tests use portable synthetic fixtures; Whisper speech test is opt-in via
  `KIRU_TEST_SPEECH`.
