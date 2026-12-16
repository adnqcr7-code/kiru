# KIRU AI/MCP — verification and judges

Pass bar: strictly above 90/100 for every judge. Scores are not inflated.

## What was built

- Local stdio MCP server: `kiru-app/mcp/kiru_mcp.py`
- Edit-plan/path-safety core: `kiru-app/mcp/kiru_ai_core.py`
- Transcript/storyboard/audio/vision analysis:
  `kiru-app/mcp/kiru_ai_analysis.py`
- Tests: `kiru-app/mcp/tests/test_kiru_mcp.py`
- Example client config: `kiru-app/mcp/examples/mcp-client.json`
- Docs: `AI-MCP.md`
- Demo script/artifacts: `ai-demo/run_demos.py`, `ai-demo/demo-results.json`
- Minimal UI affordance: Help → AI / MCP tools.
- Batch export preset flags and an xfade timebase normalisation fix.

## Test evidence

- MCP unit/integration tests: **19 passed** (13 original + 6 judge-blocker regressions).
  - Path allowlist and symlink escape.
  - Tool schemas/annotations.
  - Dry-run vs apply, checkpoint, undo, redo, rollback.
  - Split duration preservation and deterministic ids.
  - Transcript from existing cues and Whisper word timestamps.
  - Storyboard/contact-sheet labels.
  - Audio silence signal.
  - Edit-plan validation errors.
  - Embedded-path bypass, speed-ramp split duration, validation parity,
    strict bool/schema, overwrite refusal, external-change refusal,
    fail-closed roots.
- `npx tsc --noEmit`: passed.
- `npm run build`: passed.
- Math tests: 259 passed, 0 failed.
- Cargo tests: **91 passed, 0 failed** after xfade timebase fix.
- Release build: `npx tauri build --no-bundle` passed.

## Demo evidence

### Text-only simulation

Used only understanding-bundle text, transcript/storyboard signals, and
highlight suggestions. No images were used for the decision.

- Bundle: `ai-demo/text-only-bundle.txt`
- Highlights: `ai-demo/text-only-highlights.json`
- Plan: `ai-demo/text-only-plan.json`
- Dry-run: `ai-demo/text-only-dry-run.json`
- Applied short: hook at 0s through payoff cue ending 7.481s.
- Export: `ai-demo/text-only-export.mp4`
  - 1280×720, 30fps, H.264 + AAC
  - 225 frames, 7.500s

### Vision simulation

Used labelled contact sheet tiles, then rendered before/after sheet.

- Contact sheet: `~/workspace/your_files/kiru-ai-vision-contact-sheet.png`
  - SOURCE-frame subtitle, MM:SS:FF @30fps, 2 frames per shot.
  - A1/A2 train station, B1/B2 + C1/C2 sunset tram, D1/D2 sakura bike.
  - Every tile has separate Caption and Colour/motion lines.
- Crop/zoom proof: `~/workspace/your_files/kiru-ai-crop-zoom.png`
  (green tram front, headlight and P.3 marking fill the frame).
- Before/after: `~/workspace/your_files/kiru-ai-before-after.png`
  - BA-grid BEFORE/AFTER pairs, targeted at changed clips plus fractions.
  - Sunset tram pair is visibly warmer/more orange after the golden look.
  - Timeline shortens from 13.62s to 13.12s because of the dissolve overlap.
- Plan: `ai-demo/vision-plan.json`
- Dry-run: `ai-demo/vision-dry-run.json`
- Export: `ai-demo/vision-export.mp4`
  - 1280×720, 30fps, H.264
  - 394 frames, 13.133s

### Standard export regression

- Export: `ai-demo/standard-export.mp4`
- 1280×720, 30fps, H.264
- **409 frames, 13.633s** — unchanged from the standard project target.

### UI screenshot

- `~/workspace/your_files/kiru-ai-ui.png`
- Black pro-NLE layout preserved; preview picture paints the train-station
  clip with NEON SAKURA caption; timeline shows V3/V2/TR/V1 tracks.
- Screenshot taken after clicking Help → AI / MCP tools: status bar reads
  "AI/MCP: run npm run mcp in kiru-app. Reopen project after MCP edits."

## Performance measurements

On the captions test project, in one MCP session:

- Understanding bundle summary: 3.478s, about 43 MB RSS.
- Repeat storyboard summary: 0.002s from analysis cache.
- Contact sheet: 2.695s, about 50 MB RSS.

Round 7 editor performance limits remain: startup picture, seek/scrub
latency, idle memory, and export speed on the 1.5-CPU host.

## Judge scores

All six judges scored the first build. **None passed** (pass is >90).
Post-judge fixes below were implemented and re-verified by tests/demos,
but **not re-scored**, so no pass is claimed.

| Judge | Score | Pass? | Main blockers |
|---|---:|---|---|
| Design | 89 | FAIL | AI affordance not visually proven; ambiguous timecodes; mixed detail line; before/after change unnamed; grid clash |
| Code Reviewer | 84 | FAIL | Embedded-path bypass; speed-ramp split duration; validation gaps; read-only overwrite; unsafe default roots; stdin inheritance; no external-change check; schema not enforced |
| Real-User Tester | 86 | FAIL | Non-portable setup; no GUI/live sync; slow/token-heavy; diff lacked values; 9:16/OCR limits |
| Performance | 82 | FAIL | Round-7 editor targets still missed; MCP cold cost; cache gaps; long-media unproven |
| AI-Usability text-only | 84 | FAIL | Duplicate boundary cues; fragment highlights; summary bundle dropped audio; thin storyboard; ambiguous timecodes; loose plan schema |
| AI-Usability vision | 82 | FAIL | Source/rendered unlabelled; one frame per shot; mixed detail; untargeted before/after; crop undemonstrated; wrong colour rationale; diff lacked values |

## Post-judge fixes (not re-scored)

- Code 1–8: embedded audio/bgRemoval paths validated; easing-phase
  speed/motion slicing preserves ramp duration; validation parity
  (trim bounds, caption windows, cue/keyframe ranges, types);
  overwrite guards + honest annotations; fail-closed roots;
  `stdin=DEVNULL`/`-nostdin`; external-change hash check before
  commit/undo/redo/rollback; server-side schema + strict booleans.
  Six regression tests added (19 total, all passing).
- Text-only: boundary cues merged; sentence-complete highlights;
  summary bundle includes audio signals; storyboard text adds
  brightness/contrast/saturation/flags/audio kinds + motion scale;
  transcript lines carry cue IDs + seconds; per-op typed schemas;
  duplicate/flash-cue warnings; content-hash cue IDs.
- Vision: SOURCE/RENDERED subtitle; 2 frames per shot by default;
  separate Caption + Colour/motion lines; BA grid; targeted
  before/after samples; crop-zoom proof image; corrected rationale
  citing shot IDs; diff before→after field values.
- Design/real-user: Help → AI/MCP status proven in screenshot;
  requirements.txt + venv setup; portable client-config template.
- Performance: parallel per-clip storyboard analysis; probe cache.
  Editor startup/seek/memory/export targets remain round-8 work.

## Honest limits

- No OCR unless tesseract is installed.
- No object detection or speaker diarisation.
- Person detection is optional MediaPipe selfie segmentation only.
- Shot/camera/beat/music labels are measured estimates with confidence.
- Tighten-pauses refuses unsafe A1/video desync.
- True 9:16 export, Mac/Windows builds, live GUI sync after MCP edits,
  and real-display mouse testing remain open.
- CorridorKey remains external-only, credited, and untested here.
