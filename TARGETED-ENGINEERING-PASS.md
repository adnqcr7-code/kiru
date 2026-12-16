# KIRU — Targeted Engineering Improvement Pass

Date: 2026-12-06  
Scope: remote MCP (`vercel-mcp`, 25 tools) and local MCP (`kiru-app/mcp`, 28 tools).  
No deployment, push, or publication was performed.

## 1. Problems discovered

### Correctness

- Remote transcript pagination sliced cues but still returned full transcript
  text and full-transcript signals.
- Local project transcript rebuilt page text but kept full signals; local media
  transcript had no pagination.
- Remote and local caption assignment used cue midpoint, clamped timing to one
  clip, and could silently truncate crossing cues. Local captions also truncated
  text to 42 chars, potentially dropping words.
- Clip slicing duplicated full caption/cue text into each slice.
- Beat “cuts” were actually beat-look accents on existing clip starts.
- Understanding bundle `full` was effectively `standard` remotely; local
  summary still carried full combined text/transcript/storyboard text.
- Local clip-audio Whisper word timestamps were not collected, so boundary
  partitioning could not use them.
- A last-clip caption assignment condition could assign earlier words to the
  last clip; fixed during regression testing.

### Token efficiency

- State results repeated project JSON, timeline, history metadata, and a state
  token containing the same project/history again.
- Dry runs repeated unchanged state tokens.
- Project export returned both project object and pretty JSON string.
- Diffs included before/after values and full timeline text.
- Contact sheets duplicated SVG, SVG base64, and MCP image content.
- Undo/checkpoint history stored repeated full project snapshots with only
  entry-count limits remotely and unbounded local session stacks/files.
- Timeline/storyboard/transcript text duplicated structured data.

### Evidence and visual intelligence

- Highlight scores were deterministic but not labelled clearly enough as
  non-semantic ranking signals.
- No structured hook/payoff, repetition, pause, continuity, dialogue/shot, or
  opening/ending evidence separate from semantic judgment.
- Contact sheets took early shots/fixed fractions, could omit later timeline,
  and did not deduplicate or prefer scene-change/representative frames.
- Local representative frame was shot midpoint rather than a quality-aware
  sampled frame.

### State and security

- Remote state tokens were uncompressed, unsigned, and duplicated snapshots.
- No decoded payload limit separate from token length, no digest, duplicate
  checkpoint IDs were not rejected, and checkpoint hash mismatches were
  silently recomputed for legacy tokens.
- Revision existed but no stale-state guard arguments.
- Bearer auth was optional; rate limiting was per-instance and undocumented as
  non-production. CORS was fixed to `*`.

### Tests

- Existing tests did not cover the targeted regressions.
- Local tests depended on machine-specific project/media paths.
- Local `unittest.main()` appeared before a later test class, so direct file
  execution would miss that class.

## 2. Changes implemented

### Phase 1 — correctness

- Transcript pagination now bounds cues, page-scoped text, page-scoped signals,
  and words. Controls: `includeText`, `includeSignals`, `includeWords`.
- Word timestamps are normalized/validated remotely and attached to local cues.
- Caption assignment partitions across clips by word midpoint/timing, chunks to
  42 chars using word timing, and reports `partitionedCues`,
  `uncertainCues`, and `unassignedCues`.
- Estimated boundary placement without word timestamps is explicitly uncertain.
- Clip slicing partitions caption/cue text proportionally instead of duplicating
  full text.
- Beat tool defaults to **accents** preserving timing. `mode:"cuts"` and
  `mode:"both"` return genuine beat-aligned split suggestions, blocked when a
  beat falls inside speech or too close to a clip boundary.
- Understanding bundles have distinct summary/standard/full tiers for timeline,
  transcript, storyboard, audio, evidence, text, signals, and words.

### Phase 2 — token efficiency

- Compact response mode is default; `responseMode:"full"` is opt-in.
- `includeProject` and `includeTimeline` configure state responses.
- Dry runs omit unchanged state token unless requested/full.
- Export format is configurable: `json`, `project`, or `both`.
- Compact diffs contain IDs/fields/hashes only; full diffs retain values and
  timeline text diff.
- Remote state tokens are `kiru2.` compressed and deduplicated by project hash.
- Remote history has a 750,000-byte unique-project budget plus entry limits.
- Local session history has 25-entry and 25 MB budgets; checkpoint files prune
  to 50 files / 25 MB while keeping newest.
- Contact-sheet structured content omits SVG/base64 duplication unless
  requested; MCP image content carries the sheet.
- MCP text content is compact JSON unless full mode is requested.

### Phase 3 — AI editing evidence

Added deterministic `editingEvidence` remotely and locally:

- opening/ending lexical signals;
- hook-to-possible-payoff lexical-overlap links;
- exact repeated information;
- measured unnecessary-pause candidates;
- narrative lexical continuity;
- dialogue/shot synchronization;
- visual continuity from supplied/measured shot metadata;
- audio evidence counts;
- explicit unknowns.

Semantic payoff/continuity/necessity fields are `null`. Highlight results now
include `heuristicScore`, `evidence`, and `scoreMeaning` stating the score is
not measured human editing quality.

### Phase 4 — visual intelligence

- Adaptive contact-sheet selection keeps first/last, prefers scene-change and
  quality evidence, then fills largest timeline gaps.
- Duplicate candidates are removed by signature/image hash locally/remotely.
- Tiles link grid, shot ID, timecode, scene-change score, quality flags, and
  crop evidence.
- Remote targeted crop metadata is drawn on the sheet; local crop is passed to
  frame extraction.
- Local representative frame selection prefers sharp, non-black, mid-brightness
  sampled frames near shot centre and records evidence.

### Phase 5 — state and security

- Remote token envelope has digest integrity, decoded payload limit
  (2,500,000 bytes), stored-project hash verification, duplicate checkpoint ID
  rejection, label limits, and strict revision validation.
- Optional HMAC signing via `KIRU_MCP_STATE_SECRET`; unsigned/legacy tokens are
  rejected when signing is configured, and signed tokens fail closed if the
  secret is missing.
- `expectedRevision` and `expectedProjectHash` provide stale-state guards.
- Parent hash and revision are returned in compact state results.
- Bearer auth remains optional for the open demo but is documented for
  production. Rate limit is configurable via
  `KIRU_MCP_RATE_LIMIT_PER_MINUTE`, returns `Retry-After`, and is explicitly
  per-instance only. CORS origin is configurable via `KIRU_MCP_CORS_ORIGIN`.
- Stateless architecture still cannot detect concurrent branches without
  shared state; this is stated in status/docs rather than hidden.

### Phase 6 — testing and portability

- Added remote regression tests for pagination, caption boundaries, beat
  accents/cuts, bundle tiers, compact/compressed state, invalid/altered/stale/
  signed tokens, contact-sheet selection/size, and large-project history.
- Added local regression tests for pagination, caption partitioning, evidence,
  contact selection, timeline tiers, compact diff, checkpoint pruning, and
  session history budget.
- Local fixtures are generated synthetically with FFmpeg in a temp directory.
  Whisper speech test is opt-in via `KIRU_TEST_SPEECH`.
- Moved local `unittest.main()` to the end of the test file.

## 3. Files modified

Remote:

- `vercel-mcp/lib/core.ts`
- `vercel-mcp/lib/analysis.ts`
- `vercel-mcp/lib/server.ts`
- `vercel-mcp/tests/kiru-vercel-mcp.test.ts`
- `vercel-mcp/tests/targeted-improvements.test.ts` (new)
- `vercel-mcp/package.json` (version 1.1.0)
- `vercel-mcp/README.md`
- `VERCEL-MCP.md`

Local:

- `kiru-app/mcp/kiru_ai_core.py`
- `kiru-app/mcp/kiru_ai_analysis.py`
- `kiru-app/mcp/kiru_mcp.py`
- `kiru-app/mcp/tests/test_kiru_mcp.py`
- `kiru-app/mcp/tests/test_targeted_improvements.py` (new)
- `AI-MCP.md`

Report:

- `TARGETED-ENGINEERING-PASS.md`

## 4. Tests executed

All commands below were actually run on 2026-12-06.

- Remote: `cd vercel-mcp && npm test`
  - **13 passed, 0 failed.**
- Remote clean-copy: copied deploy/test files without `node_modules`/`dist` to a
  temp directory, ran `npm ci --ignore-scripts`, then `npm test`.
  - **13 passed, 0 failed.**
- Local: `cd kiru-app && npm run test:mcp`
  - **27 ran, OK, 1 skipped** (opt-in Whisper speech fixture not set).
- Local clean-copy: copied only `kiru-app/mcp` to a temp directory and ran
  `python3 -m unittest discover -s mcp/tests`.
  - **27 ran, OK, 1 skipped.**
- TypeScript: remote build/typecheck passed as part of `npm test`.
- Python compile checks passed for modified local MCP modules.

Not run: live Vercel deployment, ChatGPT connector session, GUI mouse testing,
Mac/Windows builds, CorridorKey, or a real Whisper speech fixture in the final
portable suite.

## 5. Before/after response sizes

Baseline was measured before changes on a synthetic 20-clip project with 200
transcript cues. After measurements use a comparable synthetic project; exact
cue text differs slightly, so treat percentages as directional, not laboratory
identical. Sizes are JSON bytes unless labelled chars.

| Item | Before | After | Change |
|---|---:|---:|---:|
| Transcript page, limit 10 | 31,176 | 2,637 | -91.5% |
| Understanding bundle summary | 109,094 | 22,551 | -79.3% |
| Understanding bundle standard | 118,114 | 91,661 | -22.4% |
| Understanding bundle full | 118,114 | 214,229 | +81.4% intentional full tier |
| Initial state result | 29,537 | 2,736 compact | -90.7% |
| Initial state token | 8,648 chars | 908 chars | -89.5% |
| State result after 10 commits | 204,556 | 5,960 compact | -97.1% |
| State token after 10 commits | 182,259 chars | 2,657 chars | -98.5% |
| One-caption edit diff | 4,550 | 389 compact | -91.5% |
| Apply info | 4,925 | 771 compact | -84.3% |
| Timeline summary | 14,156 | 11,151 | -21.2% |
| Contact-sheet structured result, 4 tiny tiles | 6,935 | 1,817 | -73.8% |

Full mode is deliberately larger because it now actually includes full text,
signals, words, timeline/storyboard detail, and editing evidence instead of
pretending to be full while returning standard.

## 6. Remaining limitations

- Remote MCP still cannot transcribe, analyze media, extract frames, render, or
  export video. Local MCP remains the full-media route.
- Remote endpoint is not redeployed by this pass; production still needs
  Adnan's approval plus bearer/state secrets.
- Stateless remote state cannot detect concurrent branches without shared
  state. Expected revision/hash only guards stale use of a known token.
- Built-in rate limiting is per-instance, not distributed production limiting.
- Caption boundary placement without word timestamps is estimated and marked
  uncertain; it is not exact speech alignment.
- Editing evidence is deterministic/lexical, not semantic understanding.
- OCR/object/speaker labels remain null unless local tools/models measure them.
- No live GUI sync after local MCP edits; reopen the project in the GUI.
- True 9:16 export, Mac/Windows builds, and pause-circle-prompt AI remain
  unbuilt.
- CorridorKey remains external-only, credited, and untested here.
- Local portable tests skip Whisper speech unless `KIRU_TEST_SPEECH` is set.

## 7. Updated development roadmap

1. **Approve and deploy remote 1.1.0** with `KIRU_MCP_BEARER_TOKEN` and
   `KIRU_MCP_STATE_SECRET`; verify health, tools/list = 25, signed token flow,
   and ChatGPT tool exposure separately.
2. **Real-media local verification**: run Whisper speech fixture, contact sheet
   on real clips, caption boundary apply/export, and GUI reopen check.
3. **Seek/scrub round 8** only if Adnan says “go”: scrub picture latency, black
   transients, frame-step 1:1, first-cut black frame.
4. **Production hardening**: shared/edge rate limiting, restricted CORS,
   monitoring, and token-size telemetry without storing project content.
5. **Editor completeness**: true 9:16 export, Mac/Windows packaging, live GUI
   sync, pause-circle-prompt layer.
6. **Evidence quality**: optional local OCR/object/speaker models only when
   measured and labelled; keep deterministic signals separate from semantics.
