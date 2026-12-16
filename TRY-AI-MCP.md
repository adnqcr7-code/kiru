# Try KIRU's AI/MCP tools

Start the server from `kiru-app/` with `npm run mcp`, or point your MCP
client at `mcp-client-ready.json` in this folder — its paths are already
filled in for this machine and it was verified to start and list all
28 tools (2026-12-03). `kiru-app/mcp/examples/mcp-client.json` is the
portable template with placeholder paths for other machines. Then paste
one of these prompts to the AI.

## Text-only model (no vision)

> You have KIRU MCP tools. Call kiru_status, then open
> /home/hatch/workspace/kiru/r4-test-media/r4-captions-project.json.
> Use only kiru_get_understanding_bundle and kiru_suggest_highlights —
> no images. Pick the strongest hook-to-payoff range, explain your pick
> from the transcript/storyboard text alone, dry-run it with
> kiru_make_short (apply=false), show me the diff, and only apply and
> export after I say go.

## Vision model

> You have KIRU MCP tools. Call kiru_status, then open
> /home/hatch/workspace/kiru/kiru-v1-test.json. Get the labelled contact
> sheet and cite tiles by grid coordinate (A1, B1…) and timecode.
> Propose one small look/cut change with a reason tied to a tile,
> dry-run it, show me the before/after sheet, and only apply after I
> say go. Reopen the project in the KIRU GUI afterwards — there is no
> live sync yet.

Honest limits: OCR/object/speaker labels are missing, true 9:16 export
is not built, and judges scored the first build 82–89 (fixes retested,
not re-judged). Details in AI-MCP.md and JUDGES-AI.md.
