# Paste-ready KIRU remote MCP prompts

Live endpoint: `https://kiru-remote-mcp.vercel.app/api/mcp` (1.1.0,
bearer-locked; retrieve the token from Vercel environment-variable settings
and give it only to trusted clients).

## MCP config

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

## Text-only model

> You have remote KIRU MCP tools at https://kiru-remote-mcp.vercel.app/api/mcp.
> Call kiru_status first. Create a clean empty project or open the project
> JSON I supply, and keep the returned stateToken for every later call.
> Use kiru_get_understanding_bundle with any timed transcript, storyboard,
> and audio signals I supply. Do not invent media details; null means not
> measured. Build one small edit plan with reasons, dry-run it with
> kiru_validate_edit_plan, show me the diff, and only apply after I say go.
> Remote KIRU is stateless and cannot transcribe, analyze media, render, or
> export video.

## Vision model

> You have remote KIRU MCP tools at https://kiru-remote-mcp.vercel.app/api/mcp.
> Call kiru_status first. Create a clean empty project or open the project
> JSON I supply, and keep the returned stateToken. If I supply frame
> thumbnails/metadata, use kiru_vision_contact_sheet and cite grid
> coordinate, shot id, and timecode. Do not claim to see media that was not
> supplied. Build one small edit plan, dry-run it, show me the diff, and
> only apply after I say go. Remote KIRU cannot extract frames, render, or
> export video.
