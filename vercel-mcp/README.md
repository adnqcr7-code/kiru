# KIRU remote MCP for Vercel

Clean, stateless Streamable HTTP MCP server for KIRU project-JSON editing.

- Starts empty. No projects, media, personal files, or secrets are bundled.
- Stores nothing between requests. The client keeps the returned
  `stateToken` (or project JSON) and passes it back.
- Text-only models can use supplied timed transcript cues, storyboard shots,
  and audio signals, plus timeline/caption data derived from project JSON.
- Vision models can request a labelled SVG contact sheet from supplied
  thumbnails/metadata.
- Edit plans support dry-run diffs, apply, undo/redo, checkpoints, rollback,
  and project-JSON export.

Remote KIRU does **not** read local paths, fetch URLs, upload/store media,
transcribe, analyze media, extract frames, detect objects/people, remove
backgrounds, render previews, or export video. Use local KIRU MCP for those
capabilities on the machine that has the media.

## Endpoint

Live endpoint:

```text
https://kiru-remote-mcp.vercel.app/api/mcp
```

`/mcp` rewrites to the same endpoint. Browser `GET /` or
`GET /api/mcp?health=1` returns a small health JSON document. The live
1.1.0 deployment is bearer-locked for MCP requests; health is public
metadata only and contains no project/media data.

The server uses `mcp-handler` 2.x: stateless 2026-07-28 MCP with
`server/discover`, plus 2025-era Streamable HTTP compatibility including
`initialize`.

## Tools

33 tools:

- Status/project: `kiru_status`, `kiru_create_project`,
  `kiru_open_project`, `kiru_add_media_reference`, `kiru_list_media`,
  `kiru_get_timeline`, `kiru_validate_project`, `kiru_export_project_json`
- Understanding: `kiru_get_transcript`, `kiru_get_storyboard`,
  `kiru_get_understanding_bundle`, `kiru_vision_contact_sheet`
- Editing: `kiru_edit_plan_schema`, `kiru_validate_edit_plan`,
  `kiru_apply_edit_plan`, `kiru_suggest_highlights`,
  `kiru_suggest_beat_cuts`, `kiru_tighten_pauses`, `kiru_add_captions`,
  `kiru_make_short`
- AI-power plans (supplied measurements only): `kiru_beat_plan`
  (velocity shapes + honest extend), `kiru_shot_match`,
  `kiru_caption_beat_highlight`, `kiru_list_effects`,
  `kiru_effect_schema`, `kiru_apply_effects`, `kiru_motion_easing`,
  `kiru_recipe`
- History: `kiru_create_checkpoint`, `kiru_list_checkpoints`,
  `kiru_rollback`, `kiru_undo`, `kiru_redo`

Resources: AI guide, edit-plan schema, empty project, remote-vs-local guide.
Prompts: text-only edit, vision edit, review edit.

## Local test

```bash
npm install
npm run typecheck
npm test
```

Tests start the function behind a local HTTP server and act as an outside
MCP client: health, legacy initialize, modern discover, tools/resources/
prompts, clean state-token editing, vision sheet, and security checks.

## Deploy on Vercel

Project settings:

- Root directory: this `vercel-mcp/` folder
- Framework preset: Other / no framework
- Install command: `npm install`
- Build command: `npm run build`
- Output directory: `public`
- Node.js: 20+ (24.x recommended)

Production environment variables:

```text
KIRU_MCP_BEARER_TOKEN
KIRU_MCP_STATE_SECRET
```

When the bearer token is set, MCP requests must send
`Authorization: Bearer <value>`. When the state secret is set, state tokens
are HMAC-signed and unsigned/legacy tokens are rejected. If unset, the
endpoint/token flow is open; that is acceptable only for a clean stateless
demo. Never commit either value. In the live Vercel project, the bearer
variable is encrypted/config so the owner can retrieve it for trusted
clients, while the state secret is sensitive/write-only.

## Client config

Live config:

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

See `examples/PROMPTS.md` for paste-ready text-only and vision prompts.

## Token efficiency and state

Compact mode is default. State tokens are compressed and deduplicated;
set `KIRU_MCP_STATE_SECRET` for HMAC-signed tokens and
`KIRU_MCP_BEARER_TOKEN` for bearer auth in production. The in-memory rate
limiter is per-instance only.
