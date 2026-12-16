import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { GET, POST } from "../api/mcp.js";

let baseUrl = "";
let server: ReturnType<typeof createServer>;

test.before(async () => {
  server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const body = Buffer.concat(chunks);
    const request = new Request(`http://127.0.0.1${req.url ?? "/api/mcp"}`, {
      method: req.method,
      headers: req.headers as HeadersInit,
      body: req.method === "GET" || req.method === "HEAD" ? undefined : body,
    });
    const response = req.method === "GET" ? await GET(request) : await POST(request);
    res.writeHead(response.status, Object.fromEntries([...(response.headers as any).entries()]));
    res.end(Buffer.from(await response.arrayBuffer()));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert(address && typeof address === "object");
  baseUrl = `http://127.0.0.1:${address.port}/api/mcp`;
});

test.after(async () => {
  await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
});

function parseRpc(text: string): any {
  const dataLines = text.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim());
  return JSON.parse(dataLines.length ? dataLines[dataLines.length - 1] : text);
}

let nextId = 1;
async function rpc(method: string, params: any = {}, modern = false): Promise<any> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  };
  let bodyParams = params;
  if (modern) {
    headers["mcp-protocol-version"] = "2026-07-28";
    headers["mcp-method"] = method;
    bodyParams = {
      ...params,
      _meta: {
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientInfo": { name: "outside-test-client", version: "1.0.0" },
        "io.modelcontextprotocol/clientCapabilities": {},
      },
    };
  }
  const response = await fetch(baseUrl, {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params: bodyParams }),
  });
  const text = await response.text();
  assert.equal(response.status, 200, text);
  const parsed = parseRpc(text);
  assert.equal(parsed.error, undefined, JSON.stringify(parsed.error));
  return parsed.result;
}

async function callTool(name: string, args: any = {}): Promise<any> {
  const result = await rpc("tools/call", { name, arguments: args });
  assert.notEqual(result.isError, true, JSON.stringify(result));
  return result.structuredContent;
}

test("health, legacy initialize, modern discover, tools/resources/prompts", async () => {
  const health = await fetch(`${baseUrl}?health=1`).then((r) => r.json()) as any;
  assert.equal(health.ok, true);
  assert.equal(health.startsEmpty, true);
  assert.equal(health.tools.length, 33);

  const init = await rpc("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "outside-test-client", version: "1.0.0" },
  });
  assert.equal(init.serverInfo.name, "kiru-ai-remote");
  assert.equal(init.protocolVersion, "2025-06-18");

  const discover = await rpc("server/discover", {}, true);
  assert.deepEqual(discover.supportedVersions, ["2026-07-28"]);

  const tools = await rpc("tools/list");
  assert.equal(tools.tools.length, 33);
  assert(tools.tools.some((tool: any) => tool.name === "kiru_get_understanding_bundle"));
  assert(!tools.tools.some((tool: any) => tool.name === "kiru_export"));

  const resources = await rpc("resources/list");
  assert.equal(resources.resources.length, 4);
  const guide = await rpc("resources/read", { uri: "kiru://guide/ai-editing" });
  assert.match(guide.contents[0].text, /stateless/);

  const prompts = await rpc("prompts/list");
  assert.equal(prompts.prompts.length, 3);
  const prompt = await rpc("prompts/get", { name: "kiru_text_only_edit", arguments: { goal: "make a hook" } });
  assert.match(prompt.messages[0].content.text, /make a hook/);
});

test("clean state-token text-only edit flow with undo/checkpoint/export", async () => {
  const status = await callTool("kiru_status");
  assert.equal(status.storesProjectsOrMedia, false);
  assert(status.unavailableRemote.includes("video export"));

  const created = await callTool("kiru_create_project", { title: "Clean remote test" });
  assert.equal(created.responseMode, "compact");
  assert.equal(created.project, undefined);
  assert.equal(created.projectSummary.clipCount, 0);
  assert.match(created.stateToken, /^kiru2\./);
  let stateToken = created.stateToken;

  const added = await callTool("kiru_add_media_reference", {
    stateToken,
    mediaRef: "media/opening.mp4",
    id: "opening",
    label: "Opening",
    durationSec: 8,
    width: 1920,
    height: 1080,
    fps: 30,
    hasAudio: true,
  });
  stateToken = added.stateToken;

  const applied = await callTool("kiru_apply_edit_plan", {
    stateToken,
    plan: {
      title: "Add opening",
      operations: [
        { op: "add_clip", binId: "opening", id: "clip-opening", trimInSec: 0, trimOutSec: 6, reason: "Start clean timeline." },
        { op: "set_caption", clipId: "clip-opening", text: "Why does this work?", startSec: 0, endSec: 2, reason: "Hook caption." },
      ],
    },
  });
  stateToken = applied.stateToken;
  assert.equal(applied.project, undefined);
  assert.equal(applied.projectSummary.clipCount, 1);
  assert.equal(applied.projectSummary.durationSec, 6);

  const transcript = {
    cues: [
      { startSec: 0, endSec: 2, text: "Why does this work?" },
      { startSec: 3.2, endSec: 5.8, text: "Because the cut lands on the payoff." },
    ],
  };
  const bundle = await callTool("kiru_get_understanding_bundle", {
    stateToken, detail: "standard",
    transcript,
    storyboard: { shots: [{ shotId: "shot:opening:001", clipId: "clip-opening", startSec: 0, endSec: 6, dominantColor: "teal", motionAmount: 0.2 }] },
    audioSignals: { silenceGaps: [{ startSec: 2, endSec: 3.2 }], loudPeaks: [{ timeSec: 4 }], beatMarkersSec: [0, 3.2] },
  });
  assert.equal(bundle.transcript.cueCount, 2);
  assert.equal(bundle.storyboard.shots[0].dominantColor, "teal");
  assert.equal(bundle.audio.beatMarkersSec.length, 2);

  const highlights = await callTool("kiru_suggest_highlights", { stateToken, transcript });
  assert(highlights.highlights.length >= 1);
  assert.match(highlights.highlights[0].text, /Why|payoff/);

  const dry = await callTool("kiru_validate_edit_plan", {
    stateToken,
    plan: { operations: [{ op: "apply_shot_look", clipId: "clip-opening", look: "golden", reason: "Warm the supplied teal shot." }] },
  });
  assert.equal(dry.dryRun, true);
  assert.equal(dry.diff.changedClips[0].clipId, "clip-opening");

  const checkpoint = await callTool("kiru_create_checkpoint", { stateToken, label: "Before grade" });
  stateToken = checkpoint.stateToken;
  const checkpointId = checkpoint.checkpoint.checkpointId;

  const graded = await callTool("kiru_apply_edit_plan", {
    stateToken,
    responseMode: "full",
    plan: { operations: [{ op: "apply_shot_look", clipId: "clip-opening", look: "golden", reason: "Warm the supplied teal shot." }] },
  });
  stateToken = graded.stateToken;
  assert.equal(graded.project.clips[0].filter, "WARM");

  const undone = await callTool("kiru_undo", { stateToken, responseMode: "full" });
  assert.notEqual(undone.project.clips[0].filter, "WARM");
  const redone = await callTool("kiru_redo", { stateToken: undone.stateToken, responseMode: "full" });
  assert.equal(redone.project.clips[0].filter, "WARM");

  const rolledBack = await callTool("kiru_rollback", { stateToken: redone.stateToken, checkpointId, responseMode: "full" });
  assert.notEqual(rolledBack.project.clips[0].filter, "WARM");

  const exported = await callTool("kiru_export_project_json", { stateToken: rolledBack.stateToken });
  assert.match(exported.filename, /clean-remote-test\.json/);
  assert.equal(JSON.parse(exported.json).clips[0].src, "media/opening.mp4");
});

test("vision sheet uses only supplied frames and labels placeholders honestly", async () => {
  const onePixelPng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";
  const result = await rpc("tools/call", {
    name: "kiru_vision_contact_sheet",
    arguments: {
      columns: 2,
      frames: [
        { shotId: "shot:a", timeSec: 0.5, caption: "Opening", detail: "supplied thumbnail", imageBase64: onePixelPng, mimeType: "image/png" },
        { shotId: "shot:b", timeSec: 3, caption: "Payoff", detail: "metadata only" },
      ],
    },
  });
  assert.notEqual(result.isError, true, JSON.stringify(result));
  assert.equal(result.structuredContent.tiles[0].grid, "A1");
  assert.equal(result.structuredContent.tiles[1].hasImage, false);
  assert.equal(result.structuredContent.svg, undefined);
  assert.equal(result.structuredContent.svgBase64, undefined);
  assert.match(Buffer.from(result.content[1].data, "base64").toString("utf8"), /Metadata only/);
  assert.equal(result.content[1].type, "image");
  assert.equal(result.content[1].mimeType, "image/svg+xml");
});

test("security: local paths, URLs, unknown args, and optional bearer auth", async () => {
  const created = await callTool("kiru_create_project", { title: "Security test" });
  for (const mediaRef of ["/etc/passwd", "https://example.com/clip.mp4", "../secret.mp4"]) {
    const result = await rpc("tools/call", {
      name: "kiru_add_media_reference",
      arguments: { stateToken: created.stateToken, mediaRef, durationSec: 5 },
    });
    assert.equal(result.isError, true, mediaRef);
  }
  const unknown = await rpc("tools/call", { name: "kiru_status", arguments: { nope: true } });
  assert.equal(unknown.isError, true);

  process.env.KIRU_MCP_BEARER_TOKEN = "test-only-token";
  try {
    const denied = await fetch(baseUrl, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 999, method: "tools/list", params: {} }),
    });
    assert.equal(denied.status, 401);
    const allowed = await fetch(baseUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: "Bearer test-only-token",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1000, method: "tools/list", params: {} }),
    });
    assert.equal(allowed.status, 200);
  } finally {
    delete process.env.KIRU_MCP_BEARER_TOKEN;
  }
});
