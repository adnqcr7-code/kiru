# KIRU remote MCP on Vercel

Live clean endpoint:

```text
https://kiru-remote-mcp.vercel.app/api/mcp
```

Alternate path: `https://kiru-remote-mcp.vercel.app/mcp`
Health: `https://kiru-remote-mcp.vercel.app/api/mcp?health=1`

Vercel project: `kiru-remote-mcp`
Deployable package: `workspace/kiru/vercel-mcp/`
Live version: **1.1.0 locked** (deployed 2026-12-07). MCP requests require
bearer auth; the health response remains public and contains no project or
media data.

## Clean-environment model

The remote server starts empty and stores nothing between requests:

- No bundled user projects, media, personal files, or secrets.
- No local filesystem paths and no URL fetching.
- Media is represented only by opaque references such as
  `media/clip-1.mp4` plus caller-supplied duration/dimension metadata.
- Project state travels in a client-held `stateToken` (or supplied project
  JSON). Undo/redo/checkpoints are carried inside that token history.
- Transcript, storyboard, audio signals, and frame thumbnails must be
  supplied by the caller. Null means not measured/supplied.

This is deliberate: Vercel Functions have an ephemeral/read-only filesystem
except temporary scratch space, and the desktop KIRU binary, FFmpeg media
pipeline, Whisper sidecar, and user media are not present in the clean
remote package.

## Architecture

- `api/mcp.ts` — Vercel Function route for `GET`/`POST`/`DELETE`/`OPTIONS`.
- `lib/server.ts` — `mcp-handler` 2.5.0 registration, resources/prompts,
  health response, optional bearer auth, payload limit, best-effort rate
  limit, CORS/no-store headers.
- `lib/core.ts` — project validation, timeline timing, edit-plan engine,
  diffs, state-token encode/decode, checkpoints/history.
- `lib/analysis.ts` — supplied transcript/storyboard/audio normalization,
  understanding bundle, highlights/beat/pause/caption/short helpers, and
  labelled SVG contact sheets from supplied thumbnails/metadata.
- `public/index.html` — minimal clean status page / Vercel output directory.
- `vercel.json` — no-framework project, `npm install`, `npm run build`,
  output directory `public`, `/mcp` and `/` rewrites, 30s function duration.

Protocol support comes from `mcp-handler` 2.x with
`@modelcontextprotocol/server` 2.4.0 and Zod 4:

- Stateless 2026-07-28 MCP with `server/discover`.
- 2025-era Streamable HTTP compatibility, including `initialize`.
- No Redis/session storage and no legacy HTTP+SSE transport.

## Remote tools (25)

Status/project:

- `kiru_status`
- `kiru_create_project`
- `kiru_open_project`
- `kiru_add_media_reference`
- `kiru_list_media`
- `kiru_get_timeline`
- `kiru_validate_project`
- `kiru_export_project_json`

Understanding:

- `kiru_get_transcript`
- `kiru_get_storyboard`
- `kiru_get_understanding_bundle`
- `kiru_vision_contact_sheet`

Editing:

- `kiru_edit_plan_schema`
- `kiru_validate_edit_plan`
- `kiru_apply_edit_plan`
- `kiru_suggest_highlights`
- `kiru_suggest_beat_cuts`
- `kiru_tighten_pauses`
- `kiru_add_captions`
- `kiru_make_short`

History:

- `kiru_create_checkpoint`
- `kiru_list_checkpoints`
- `kiru_rollback`
- `kiru_undo`
- `kiru_redo`

Resources: AI guide, edit-plan schema, empty project, remote-vs-local guide.
Prompts: `kiru_text_only_edit`, `kiru_vision_edit`, `kiru_review_edit`.

## Local vs remote capability

| Capability | Remote Vercel | Local KIRU MCP |
|---|---:|---:|
| Empty project / supplied project JSON | Yes | Yes |
| Timeline, validation, edit-plan dry-run/apply | Yes | Yes |
| Undo/redo/checkpoints | State token | Session + checkpoint files |
| Transcript from supplied cues/project captions | Yes | Yes |
| Whisper transcription | No | Yes |
| Storyboard from supplied shots/clip boundaries | Yes | Yes |
| Scene/colour/motion analysis from media | No | Yes |
| Audio silence/beat/loudness from supplied signals | Yes | Yes |
| Audio analysis from media | No | Yes |
| Contact sheet from supplied thumbnails/metadata | Yes, SVG | Yes, from real frames |
| Frame extraction / crop from media | No | Yes |
| OCR/object/person detection | No | Limited/optional locally |
| Background removal | No | Yes, local limits apply |
| Preview rendering | No | Yes |
| Video export | No | Yes |
| Project JSON export | Yes | Yes |
| Media storage | No | Local allowlisted roots |

Full media/export parity is not possible in this clean Vercel package
without adding persistent media storage, FFmpeg/KIRU rendering workers,
transcription models, and a different security/cost model. The remote
server therefore does not list fake analyze/render/export tools.

## Security

- No arbitrary shell, filesystem path, or URL-fetch tool.
- Opaque media references only; local paths, `..`, `file:`, `data:`, and
  URLs are rejected.
- Strict top-level tool schemas; unknown arguments are rejected.
- Request body limit: 1,000,000 bytes.
- Project/state/history/cue/shot/frame limits are enforced in code.
- Frame thumbnails are size-limited and checked by PNG/JPEG/GIF/WebP magic
  bytes; SVG labels are XML-escaped.
- Best-effort per-IP rate limit: 120 requests/minute per function instance.
- Bearer auth is enabled live: `KIRU_MCP_BEARER_TOKEN` is set in Vercel for
  production and preview. MCP requests must send
  `Authorization: Bearer <value>`. The bearer variable uses Vercel's
  encrypted/config type so the project owner can retrieve it from Vercel
  environment-variable settings for a trusted client; never commit or paste
  the value into docs/chat.
- Signed state tokens are enabled live: `KIRU_MCP_STATE_SECRET` is set in
  Vercel for production and preview as a sensitive/write-only secret.
  Unsigned and legacy state tokens are rejected.
- CORS remains `*` unless `KIRU_MCP_CORS_ORIGIN` is configured separately.
  The built-in rate limiter remains per-instance only; use shared/edge rate
  limiting for stronger production protection.

## Deploy settings

- Vercel project name: `kiru-remote-mcp`
- Root directory: `workspace/kiru/vercel-mcp/`
- Framework preset: Other / no framework
- Install command: `npm install`
- Build command: `npm run build`
- Output directory: `public`
- Node.js: 24.x deployment setting; package requires Node 20+
- Environment variables set live for production/preview (names only here):
  `KIRU_MCP_BEARER_TOKEN`, `KIRU_MCP_STATE_SECRET`

Deployments were made through the Vercel connector. For 1.1.0, the large
`lib/core.ts`, `lib/analysis.ts`, and `lib/server.ts` files were uploaded
first and referenced by SHA1/size; smaller files were inlined. No Git
repository was connected. Production deployment
`dpl_HE43TzbSHsGr3ruHMCdbsMje8grH`
(`kiru-remote-bky4zhlv5-lol-7097.vercel.app`) reached `READY` with aliases
`kiru-remote-mcp.vercel.app` and `kiru-remote-mcp-lol-7097.vercel.app`.

## Verification

Local package:

- `npm run typecheck` passed.
- Original `npm test` passed 4/4 outside-client tests: health, legacy
  initialize, modern discover, tools/resources/prompts, clean state-token
  text edit flow, vision sheet, and security/auth checks.
- Targeted-pass package (1.1.0): `npm test` passed 13/13, including a
  clean-copy `npm ci` run before deployment.
- Clean-copy build from only deploy files passed; health returned 25 tools
  and a created project had 0 clips / 0 bin items.
- Forbidden scan found no personal paths, media files, or secrets in the
  deploy package.

Live deployment:

- First deployment failed honestly with `STATIC_BUILD_NO_OUT_DIR` because
  Vercel expected a `public` output directory. A minimal status page and
  `outputDirectory: "public"` fixed it.
- Production deployment reached `READY` with alias
  `kiru-remote-mcp.vercel.app`.
- Outside-client live checks passed:
  - `GET /` returned the clean status page.
  - `GET /api/mcp?health=1` and `GET /mcp?health=1` returned health JSON.
  - Legacy `initialize` returned protocol `2025-06-18`.
  - Modern `server/discover` returned `2026-07-28`.
  - `tools/list` returned 25 tools on both `/api/mcp` and `/mcp`.
  - `resources/list` returned 4 resources; `prompts/list` returned 3.
  - `kiru_status`, clean `kiru_create_project`, media-reference add,
    edit-plan apply, understanding bundle, and vision contact sheet calls
    succeeded with synthetic clean data.
- Locked 1.1.0 live checks on 2026-12-07:
  - Health returned `kiru-ai-remote` version `1.1.0` with 25 tools.
  - Unauthenticated and wrong-token `tools/list` requests returned 401.
  - Authenticated `initialize` returned version `1.1.0`; authenticated
    `tools/list` returned 25 tools; `kiru_status` reported bearer auth
    required.
  - `kiru_create_project` returned a three-part signed `kiru2.` state token;
    signed-token timeline read succeeded.
  - The same token with its signature stripped was rejected as unsigned,
    and a constructed legacy token was rejected as unsigned legacy state.
  - ChatGPT tool exposure and bearer-token support remain unverified until
    KIRU tools are actually exposed in Adnan's ChatGPT session.

## Paste-ready MCP config

```json
{
  "mcpServers": {
    "kiru-remote": {
      "url": "https://kiru-remote-mcp.vercel.app/api/mcp",
      "headers": {
        "Authorization": "Bearer <KIRU_MCP_BEARER_TOKEN from Vercel>"
      }
    }
  }
}
```

## Paste-ready text-only prompt

> You have remote KIRU MCP tools at https://kiru-remote-mcp.vercel.app/api/mcp.
> Call kiru_status first. Create a clean empty project or open the project
> JSON I supply, and keep the returned stateToken for every later call.
> Use kiru_get_understanding_bundle with any timed transcript, storyboard,
> and audio signals I supply. Do not invent media details; null means not
> measured. Build one small edit plan with reasons, dry-run it with
> kiru_validate_edit_plan, show me the diff, and only apply after I say go.
> Remote KIRU is stateless and cannot transcribe, analyze media, render, or
> export video.

## Paste-ready vision prompt

> You have remote KIRU MCP tools at https://kiru-remote-mcp.vercel.app/api/mcp.
> Call kiru_status first. Create a clean empty project or open the project
> JSON I supply, and keep the returned stateToken. If I supply frame
> thumbnails/metadata, use kiru_vision_contact_sheet and cite grid
> coordinate, shot id, and timecode. Do not claim to see media that was not
> supplied. Build one small edit plan, dry-run it, show me the diff, and
> only apply after I say go. Remote KIRU cannot extract frames, render, or
> export video.

## Honest limits

- No persistent project/media storage.
- No transcription, media analysis, frame extraction, OCR/object/person
  detection, background removal, preview rendering, or video export.
- Storyboard derived without supplied shots is clip boundaries only, not
  scene detection.
- Contact sheets are SVG generated from supplied thumbnails/metadata;
  metadata-only tiles are placeholders.
- State tokens can become large with history/checkpoints; export project
  JSON and start fresh if the token limit is hit.
- Live MCP endpoint is bearer-locked, but health is public metadata only.
- Built-in rate limiting is per-instance; CORS is `*` unless separately
  restricted.

## Targeted engineering pass (2026-12-06; deployed locked 2026-12-07)

- Compact responses are default. Use `responseMode:"full"`, `includeProject`,
  `includeTimeline`, and explicit text/signals/words flags only when needed.
- Transcript pagination is page-scoped for cues, text, signals, and words.
- Caption assignment partitions across clip boundaries using word timestamps
  when supplied; estimated/unassigned words are reported.
- `kiru_suggest_beat_cuts` defaults to beat **accents** (timing preserved).
  `mode:"cuts"` or `"both"` returns genuine speech-checked split suggestions.
- Understanding bundle `summary` / `standard` / `full` are distinct tiers.
- State tokens are `kiru2.` compressed, deduplicated by project hash, digest
  checked, byte-budgeted, and optionally HMAC-signed with
  `KIRU_MCP_STATE_SECRET`. Legacy unsigned tokens are rejected when signing
  is configured.
- Stateless concurrency cannot be detected without shared state;
  `expectedRevision` / `expectedProjectHash` are stale-state guards only.
- Production now sets `KIRU_MCP_BEARER_TOKEN` and
  `KIRU_MCP_STATE_SECRET`. Remaining optional hardening: restrict
  `KIRU_MCP_CORS_ORIGIN` and add shared/edge rate limiting; the built-in
  limiter is per-instance only.
