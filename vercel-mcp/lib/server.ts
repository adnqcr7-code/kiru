import { timingSafeEqual } from "node:crypto";
import { createMcpHandler } from "mcp-handler";
import { z } from "zod";
import {
  EDIT_PLAN_SCHEMA, JsonObject, KiruError, LIMITS, applyEditPlan, commitState, decodeState,
  emptyProject, encodeState, ensureValid, hashJson, isRecord, makeCheckpointId, newState,
  pruneStateHistory, resolveState, stateResult, timelineSummary, transitionState, validateProject,
} from "./core.js";
import {
  addCaptionsPlan, makeShortPlan, normalizeAudioSignals, normalizeStoryboard,
  normalizeTranscript, suggestBeatCuts, suggestHighlights, tightenPausesPlan,
  transcriptResult, understandingBundle, visionContactSheet,
} from "./analysis.js";
import {
  applyEffectsPlan, beatPlan, captionBeatHighlightPlan, easingApplyPlan,
  easingCatalogue, effectSchema, listEffects, recipeApplyPlan, recipeExport,
  shotMatchPlan, validateRecipe,
} from "./techniques.js";

export const SERVER_NAME = "kiru-ai-remote";
export const SERVER_VERSION = "1.3.0";

export const GUIDE = `# How an AI should edit with remote KIRU

Remote KIRU is a clean, stateless editing brain. It starts empty, stores no
projects or media, and cannot see files on your computer.

1. Call kiru_status. Then kiru_create_project for an empty project, or
   kiru_open_project with supplied KIRU project JSON.
2. Keep the returned stateToken. Pass it to every later stateful tool.
   Nothing is saved on Vercel between requests.
3. Text-only model: supply timed transcript cues, storyboard shots, and
   audio signals when you have them, then call kiru_get_understanding_bundle.
   If you do not supply them, KIRU can only derive captions/clip boundaries
   from the project JSON. Null fields mean not measured — do not invent them.
4. Vision model: supply frame thumbnails/metadata to
   kiru_vision_contact_sheet and cite grid coordinate, shot id, and timecode.
   Remote KIRU cannot extract frames from media.
5. Build one small edit plan with reasons. Call kiru_validate_edit_plan and
   read the diff before kiru_apply_edit_plan.
6. After applying, keep the new stateToken. Use kiru_undo, kiru_redo,
   checkpoints, and kiru_export_project_json as needed.
7. Responses are compact by default. Use responseMode:"full",
   includeProject:true, or includeTimeline:true only when you need the extra
   bytes. Beat accents preserve timing; beat-cut suggestions are separate
   and speech-checked.
8. AI-power plans from supplied measurements: kiru_beat_plan (velocity
   shapes between beats, honest extend), kiru_shot_match (colour patch +
   ΔE), kiru_caption_beat_highlight (word timings snapped to beats),
   kiru_list_effects/kiru_effect_schema/kiru_apply_effects (schema-validated
   effects), kiru_motion_easing (named cubic-bézier presets, model limits
   labelled), kiru_recipe (shareable look+motion JSON). All dry-run first.
9. For transcription, media analysis, frame extraction, preview rendering,
   background removal, or video export, use local KIRU MCP on the machine
   that has the media. Remote KIRU will not fake those capabilities.
`;

const looseObject = z.looseObject({});
const stateArgs = {
  stateToken: z.string().max(LIMITS.stateTokenChars).optional().describe("State token from create/open/edit (preferred)."),
  project: looseObject.optional().describe("Project JSON, only without a stateToken."),
  expectedRevision: z.number().int().positive().optional().describe("Stale-state guard: expected revision."),
  expectedProjectHash: z.string().regex(/^[a-f0-9]{64}$/).optional().describe("Stale-state guard: expected project hash."),
};
const responseArgs = {
  responseMode: z.enum(["compact", "full"]).optional().describe("Compact default; full = verbose."),
  includeProject: z.boolean().optional(),
  includeTimeline: z.boolean().optional(),
};
function responseOptions(args: JsonObject) {
  return {
    responseMode: args.responseMode ?? "compact",
    includeProject: args.includeProject,
    includeTimeline: args.includeTimeline,
  } as const;
}
const transcriptArg = z.union([z.array(looseObject), looseObject]).optional()
  .describe("Supplied timed transcript: {cues:[{startSec,endSec,text}]}. Omit to derive from project captions.");
const storyboardArg = z.union([z.array(looseObject), looseObject]).optional()
  .describe("Supplied storyboard: {shots:[{startSec,endSec,...}]}. Omit to derive clip boundaries only.");
const audioArg = looseObject.optional()
  .describe("Supplied audio signals: {silenceGaps,loudPeaks,beatMarkersSec,bpm}. Remote KIRU does not analyze media.");
const planArg = looseObject.describe("Edit plan object. Call kiru_edit_plan_schema first.");

function result(value: JsonObject) {
  // Token diet: payload once in structuredContent; text is a one-line
  // summary (full JSON text only when responseMode:"full" opts in).
  if (value.responseMode === "full") {
    return { content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }], structuredContent: value };
  }
  const hint = [value.title, value.note, value.server].find((v) => typeof v === "string" && v) as string | undefined;
  const summary = `KIRU: ${(hint ?? "result").slice(0, 140)} (full payload in structuredContent)`;
  return { content: [{ type: "text" as const, text: summary }], structuredContent: value };
}
function annotations(readOnly: boolean, destructive = false, idempotent = false) {
  return { readOnlyHint: readOnly, destructiveHint: destructive, idempotentHint: idempotent, openWorldHint: false };
}
function boolArg(value: unknown, name: string, fallback = false): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== "boolean") throw new KiruError(`${name} must be true or false.`);
  return value;
}

export const TOOL_NAMES = [
  "kiru_status", "kiru_create_project", "kiru_open_project", "kiru_add_media_reference",
  "kiru_list_media", "kiru_get_timeline", "kiru_validate_project", "kiru_get_transcript",
  "kiru_get_storyboard", "kiru_get_understanding_bundle", "kiru_vision_contact_sheet",
  "kiru_edit_plan_schema", "kiru_validate_edit_plan", "kiru_apply_edit_plan",
  "kiru_suggest_highlights", "kiru_suggest_beat_cuts", "kiru_tighten_pauses",
  "kiru_add_captions", "kiru_make_short", "kiru_beat_plan", "kiru_shot_match",
  "kiru_caption_beat_highlight", "kiru_list_effects", "kiru_effect_schema",
  "kiru_apply_effects", "kiru_motion_easing", "kiru_recipe",
  "kiru_create_checkpoint", "kiru_list_checkpoints",
  "kiru_rollback", "kiru_undo", "kiru_redo", "kiru_export_project_json",
] as const;

function registerTools(server: any) {
  server.registerTool("kiru_status", {
    title: "Remote KIRU status",
    description: "Show clean stateless environment, working remote tools, and honest unavailable local-only capabilities. Example: {}",
    inputSchema: z.strictObject({}),
    annotations: annotations(true, false, true),
  }, async () => result({
    server: SERVER_NAME, version: SERVER_VERSION,
    environment: "clean-remote-stateless",
    startsEmpty: true,
    storesProjectsOrMedia: false,
    stateModel: "Client keeps stateToken/project JSON and passes it back each call.",
    tools: TOOL_NAMES,
    working: [
      "empty/supplied project JSON", "timeline and validation", "supplied transcript/storyboard/audio understanding",
      "edit-plan dry-run/apply with diff", "state-token undo/redo/checkpoints",
      "highlight/beat/pause/caption/short helpers from supplied signals",
      "beat velocity + honest extend, shot-match colour, caption beat-highlight, schema effects, easing presets, edit recipes (plans only)",
      "labelled SVG contact sheets from supplied thumbnails/metadata",
      "project JSON export",
    ],
    unavailableRemote: [
      "reading local files or URLs", "media upload/storage", "transcription/Whisper",
      "scene/audio analysis from media", "frame extraction", "OCR/object/person detection",
      "background removal", "preview rendering", "video export",
    ],
    localMcpNote: "Use local KIRU MCP for full media analysis and export on the machine that has the files.",
    limits: LIMITS,
    auth: process.env.KIRU_MCP_BEARER_TOKEN ? "bearer token required" : "open demo endpoint; set KIRU_MCP_BEARER_TOKEN in Vercel for production",
  }));

  server.registerTool("kiru_create_project", {
    title: "Create clean empty KIRU project",
    description: "Create an empty project with no media and return a stateToken. Example: {\"title\":\"My edit\"}",
    inputSchema: z.strictObject({
      title: z.string().max(200).optional(),
      aspect: z.enum(["16:9", "9:16"]).optional().describe("9:16 is preview-only in local KIRU."),
      ...responseArgs,
    }),
    annotations: annotations(false, false, true),
  }, async (args: JsonObject) => {
    const project = emptyProject(typeof args.title === "string" ? args.title : undefined);
    if (args.aspect) project.aspect = args.aspect;
    return result(stateResult(newState(project), { created: true, cleanEnvironment: true }, responseOptions(args)));
  });

  server.registerTool("kiru_open_project", {
    title: "Open supplied KIRU project JSON",
    description: "Validate supplied project JSON and return a stateToken. No file path or URL is read. Example: {\"project\":{...}}",
    inputSchema: z.strictObject({ project: looseObject, ...responseArgs }),
    annotations: annotations(false, false, true),
  }, async (args: JsonObject) => result(stateResult(newState(args.project), { opened: true }, responseOptions(args))));

  server.registerTool("kiru_add_media_reference", {
    title: "Add media reference metadata",
    description: "Add an opaque media reference plus duration/dimension metadata to the bin. This does not upload or fetch media. Example: {\"stateToken\":\"...\",\"mediaRef\":\"media/clip-1.mp4\",\"durationSec\":5,\"width\":1920,\"height\":1080,\"hasAudio\":true}",
    inputSchema: z.strictObject({
      ...stateArgs,
      mediaRef: z.string().max(512).describe("Opaque reference such as media/clip-1.mp4. No local paths or URLs."),
      id: z.string().max(80).optional(),
      label: z.string().max(200).optional(),
      durationSec: z.number().positive().max(86400),
      width: z.number().int().min(0).max(7680).optional(),
      height: z.number().int().min(0).max(4320).optional(),
      fps: z.number().min(0).max(240).optional(),
      hasAudio: z.boolean().optional(),
      kind: z.enum(["video", "audio", "image"]).optional(),
      ...responseArgs,
    }),
    annotations: annotations(false),
  }, async (args: JsonObject) => {
    const state = resolveState(args);
    const project = ensureValid(state.project);
    const item: JsonObject = {
      id: args.id || `media-${project.bin.length + 1}`,
      path: args.mediaRef,
      label: args.label || String(args.mediaRef).split("/").pop()?.replace(/\.[^.]+$/, "") || "media",
      duration: args.durationSec,
      width: args.width ?? 0,
      height: args.height ?? 0,
      fps: args.fps ?? 0,
      hasAudio: args.hasAudio ?? false,
      ...(args.kind ? { kind: args.kind } : {}),
    };
    if ((project.bin as JsonObject[]).some((b) => b.id === item.id)) throw new KiruError(`Media id ${JSON.stringify(item.id)} already exists; choose another id.`);
    project.bin.push(item);
    const valid = ensureValid(project);
    const committed = commitState(state, valid, "add media reference");
    return result(stateResult(committed.state, { addedMedia: item, checkpoint: committed.checkpoint }, responseOptions(args)));
  });

  server.registerTool("kiru_list_media", {
    title: "List media references",
    description: "List bin media references and supplied metadata from state/project JSON.",
    inputSchema: z.strictObject({
      ...stateArgs,
      offset: z.number().int().min(0).optional(),
      limit: z.number().int().min(0).max(500).optional(),
    }),
    annotations: annotations(true, false, true),
  }, async (args: JsonObject) => {
    const state = resolveState(args);
    const offset = args.offset ?? 0;
    const limit = args.limit ?? state.project.bin.length;
    return result({
      media: state.project.bin.slice(offset, offset + limit),
      page: { offset, limit, returned: Math.min(limit, Math.max(0, state.project.bin.length - offset)), total: state.project.bin.length },
      note: "References/metadata only. Remote KIRU has not probed or stored the media files.",
    });
  });

  server.registerTool("kiru_get_timeline", {
    title: "Get timeline",
    description: "Plain-text + JSON timeline with clip ids, seconds/timecode/frames, captions, effects, gaps and overlaps.",
    inputSchema: z.strictObject({
      ...stateArgs,
      detail: z.enum(["summary", "standard", "full"]).optional(),
      offset: z.number().int().min(0).optional(),
      limit: z.number().int().min(0).max(500).optional(),
      includeText: z.boolean().optional(),
      responseMode: z.enum(["compact", "full"]).optional(),
    }),
    annotations: annotations(true, false, true),
  }, async (args: JsonObject) => {
    const state = resolveState(args);
    const timeline: JsonObject = timelineSummary(state.project, args.detail ?? "standard", args.offset ?? 0, args.limit);
    timeline.responseMode = args.responseMode ?? "compact";
    if (args.includeText === false) delete timeline.text;
    return result(timeline);
  });

  server.registerTool("kiru_validate_project", {
    title: "Validate project",
    description: "Validate supplied/state project JSON, timing, ids, effects, captions, and opaque media references.",
    inputSchema: z.strictObject({ ...stateArgs }),
    annotations: annotations(true, false, true),
  }, async (args: JsonObject) => {
    const project = args.project !== undefined && args.stateToken === undefined ? args.project : resolveState(args).project;
    const validation = validateProject(project);
    return result({ ok: validation.ok, errors: validation.errors, warnings: validation.warnings, projectHash: validation.project ? hashJson(validation.project) : null });
  });

  server.registerTool("kiru_get_transcript", {
    title: "Get supplied/project transcript",
    description: "Normalize supplied timed cues, or derive cues from project captions. Does not transcribe media.",
    inputSchema: z.strictObject({
      ...stateArgs, transcript: transcriptArg,
      offset: z.number().int().min(0).optional(),
      limit: z.number().int().min(0).max(2000).optional(),
      includeText: z.boolean().optional(),
      includeSignals: z.boolean().optional(),
      includeWords: z.boolean().optional(),
      responseMode: z.enum(["compact", "full"]).optional(),
    }),
    annotations: annotations(true, false, true),
  }, async (args: JsonObject) => {
    const state = args.stateToken !== undefined || args.project !== undefined ? resolveState(args) : null;
    const full = args.responseMode === "full";
    return result({
      responseMode: args.responseMode ?? "compact",
      ...transcriptResult(args.transcript, state?.project, {
        offset: args.offset ?? 0,
        limit: args.limit,
        includeText: args.includeText ?? full,
        includeSignals: args.includeSignals ?? full,
        includeWords: args.includeWords ?? full,
      }),
    });
  });

  server.registerTool("kiru_get_storyboard", {
    title: "Get supplied/clip storyboard",
    description: "Normalize supplied shots, or derive clip-boundary storyboard from timeline. Does not detect scenes from media.",
    inputSchema: z.strictObject({
      ...stateArgs, storyboard: storyboardArg, transcript: transcriptArg,
      detail: z.enum(["summary", "standard", "full"]).optional(),
      offset: z.number().int().min(0).optional(),
      limit: z.number().int().min(0).max(500).optional(),
      includeText: z.boolean().optional(),
      responseMode: z.enum(["compact", "full"]).optional(),
    }),
    annotations: annotations(true, false, true),
  }, async (args: JsonObject) => {
    const state = resolveState(args);
    const { cues } = normalizeTranscript(args.transcript, state.project);
    return result({
      responseMode: args.responseMode ?? "compact",
      ...normalizeStoryboard(args.storyboard, state.project, cues, {
        detail: args.detail ?? "standard",
        offset: args.offset ?? 0,
        limit: args.limit,
        includeText: args.includeText ?? args.responseMode === "full",
      }),
    });
  });

  server.registerTool("kiru_get_understanding_bundle", {
    title: "Get video-understanding bundle",
    description: "Best first call for text-only models: timeline + supplied/project transcript + supplied/clip storyboard + supplied audio signals + limits.",
    inputSchema: z.strictObject({
      ...stateArgs, transcript: transcriptArg, storyboard: storyboardArg, audioSignals: audioArg,
      detail: z.enum(["summary", "standard", "full"]).optional(),
      responseMode: z.enum(["compact", "full"]).optional(),
      transcriptOffset: z.number().int().min(0).optional(),
      transcriptLimit: z.number().int().min(0).max(2000).optional(),
      storyboardOffset: z.number().int().min(0).optional(),
      storyboardLimit: z.number().int().min(0).max(500).optional(),
      includeTranscriptText: z.boolean().optional(),
      includeStoryboardText: z.boolean().optional(),
      includeTimelineText: z.boolean().optional(),
      includeSignals: z.boolean().optional(),
      includeWords: z.boolean().optional(),
    }),
    annotations: annotations(true, false, true),
  }, async (args: JsonObject) => {
    const state = resolveState(args);
    return result(understandingBundle(args, state.project));
  });

  server.registerTool("kiru_vision_contact_sheet", {
    title: "Make labelled contact sheet from supplied frames",
    description: "Generate a labelled SVG contact sheet from caller-supplied thumbnails/metadata. Remote KIRU cannot extract frames from media.",
    inputSchema: z.strictObject({
      title: z.string().max(120).optional(),
      columns: z.number().int().min(1).max(4).optional(),
      maxTiles: z.number().int().min(1).max(LIMITS.frames).optional(),
      selection: z.enum(["adaptive", "provided-order", "scene-change"]).optional(),
      includeSvg: z.boolean().optional(),
      includeSvgBase64: z.boolean().optional(),
      responseMode: z.enum(["compact", "full"]).optional(),
      frames: z.array(looseObject).min(1).max(100)
        .describe("Candidate frames: {shotId,timeSec,caption,detail,imageBase64?,mimeType?,sceneChangeScore?,qualityScore?,signature?,crop?}. Thumbnails only."),
    }),
    annotations: annotations(true, false, true),
  }, async (args: JsonObject) => {
    const sheet = visionContactSheet({
      ...args,
      includeSvg: args.includeSvg ?? args.responseMode === "full",
      includeSvgBase64: args.includeSvgBase64 ?? args.responseMode === "full",
    });
    const { imageBase64, ...structured } = sheet;
    return {
      content: [
        { type: "text" as const, text: JSON.stringify(structured) },
        { type: "image" as const, data: imageBase64, mimeType: sheet.mimeType },
      ],
      structuredContent: structured,
    };
  });

  server.registerTool("kiru_edit_plan_schema", {
    title: "Edit plan schema",
    description: "Return edit-plan JSON schema, operation fields and an example.",
    inputSchema: z.strictObject({}),
    annotations: annotations(true, false, true),
  }, async () => result(EDIT_PLAN_SCHEMA));

  server.registerTool("kiru_validate_edit_plan", {
    title: "Validate/dry-run edit plan",
    description: "Apply a plan to a copy and return validation + before/after diff without committing state.",
    inputSchema: z.strictObject({ ...stateArgs, plan: planArg, ...responseArgs, includeStateToken: z.boolean().optional() }),
    annotations: annotations(true),
  }, async (args: JsonObject) => {
    const state = resolveState(args);
    const mode = args.responseMode ?? "compact";
    const applied = applyEditPlan(state.project, args.plan, mode);
    const out: JsonObject = {
      dryRun: true, responseMode: mode, ...applied.info,
      revision: state.revision,
      projectHash: hashJson(state.project),
      note: "Nothing was committed. Call kiru_apply_edit_plan with the same plan to commit and receive a new stateToken.",
    };
    if (args.includeTimeline ?? mode === "full") out.previewTimeline = timelineSummary(applied.project, "summary");
    if (args.includeStateToken ?? mode === "full") out.stateToken = encodeState(state);
    return result(out);
  });

  server.registerTool("kiru_apply_edit_plan", {
    title: "Apply edit plan",
    description: "Commit a validated plan into a new stateToken after checkpointing the prior state inside the token history. dryRun=true previews only.",
    inputSchema: z.strictObject({ ...stateArgs, plan: planArg, dryRun: z.boolean().optional(), ...responseArgs, includeStateToken: z.boolean().optional() }),
    annotations: annotations(false, true),
  }, async (args: JsonObject) => {
    const state = resolveState(args);
    const mode = args.responseMode ?? "compact";
    const applied = applyEditPlan(state.project, args.plan, mode);
    if (boolArg(args.dryRun, "dryRun")) {
      const out: JsonObject = { dryRun: true, responseMode: mode, ...applied.info, revision: state.revision, projectHash: hashJson(state.project) };
      if (args.includeTimeline ?? mode === "full") out.previewTimeline = timelineSummary(applied.project, "summary");
      if (args.includeStateToken ?? mode === "full") out.stateToken = encodeState(state);
      return result(out);
    }
    const committed = commitState(state, applied.project, applied.info.title);
    return result(stateResult(committed.state, { dryRun: false, ...applied.info, checkpoint: committed.checkpoint }, responseOptions(args)));
  });

  server.registerTool("kiru_suggest_highlights", {
    title: "Suggest highlights",
    description: "Deterministic highlights from supplied/project transcript, supplied loud peaks, and shot/clip boundaries.",
    inputSchema: z.strictObject({
      ...stateArgs, transcript: transcriptArg, storyboard: storyboardArg, audioSignals: audioArg,
      maxItems: z.number().int().min(1).max(50).optional(),
      responseMode: z.enum(["compact", "full"]).optional(),
    }),
    annotations: annotations(true, false, true),
  }, async (args: JsonObject) => result(suggestHighlights(args, resolveState(args).project)));

  const helper = (
    name: string, title: string, description: string,
    extraSchema: Record<string, any>,
    build: (args: JsonObject, project: JsonObject) => JsonObject,
  ) => {
    server.registerTool(name, {
      title, description,
      inputSchema: z.strictObject({ ...stateArgs, ...extraSchema, ...responseArgs, includeStateToken: z.boolean().optional(), apply: z.boolean().optional().describe("Apply plan, return new stateToken.") }),
      annotations: annotations(false, true),
    }, async (args: JsonObject) => {
      const state = resolveState(args);
      const built = build(args, state.project);
      if (!boolArg(args.apply, "apply") || !built.plan) {
        const out: JsonObject = { ...built, applied: false, responseMode: args.responseMode ?? "compact", revision: state.revision, projectHash: hashJson(state.project) };
        if (args.includeStateToken ?? args.responseMode === "full") out.stateToken = encodeState(state);
        return result(out);
      }
      const applied = applyEditPlan(state.project, built.plan, args.responseMode ?? "compact");
      const committed = commitState(state, applied.project, applied.info.title);
      return result(stateResult(committed.state, { ...built, applied: true, applyInfo: applied.info, checkpoint: committed.checkpoint }, responseOptions(args)));
    });
  };

  helper("kiru_suggest_beat_cuts", "Suggest beat accents/cuts",
    "Mode accents (default) applies beat looks where clip starts already align and preserves timing. Mode cuts/both also returns genuine speech-checked beat-aligned split suggestions. No beats supplied means no invented plan.",
    { audioSignals: audioArg, transcript: transcriptArg, mode: z.enum(["accents", "cuts", "both"]).optional() },
    (args, project) => suggestBeatCuts(args, project));

  helper("kiru_tighten_pauses", "Tighten pauses",
    "Shorten dead air (targetGapSec keeps a breath) and optionally cut fillers with word timings; audioSignals silence confirms gaps. Dry-run unless apply=true.",
    {
      transcript: transcriptArg, audioSignals: audioArg,
      minPauseSec: z.number().min(0.2).max(10).optional(),
      paddingSec: z.number().min(0).max(2).optional(),
      targetGapSec: z.number().min(0).max(2).optional(),
      removeFillers: z.boolean().optional(),
    },
    (args, project) => tightenPausesPlan(args, project));

  helper("kiru_add_captions", "Add captions from supplied transcript",
    "Map supplied timed transcript cues onto clips. Does not run Whisper. Dry-run unless apply=true.",
    { transcript: transcriptArg },
    (args, project) => addCaptionsPlan(args, project));

  helper("kiru_make_short", "Make short from ranges",
    "Build a short from selected timeline ranges. Dry-run unless apply=true. 9:16 is preview-only locally.",
    {
      ranges: z.array(looseObject).min(1).describe("[{startSec,endSec,reason?}] timeline ranges."),
      title: z.string().max(200).optional(),
      aspect: z.enum(["16:9", "9:16"]).optional(),
      clearAudio: z.boolean().optional(),
    },
    (args, project) => makeShortPlan(args, project));

  // --- Round 10 AI-power techniques (plans/evidence only, stateless) ---
  helper("kiru_beat_plan", "Beat velocity / honest extend plan",
    "velocity: named speed shapes between supplied beats, duration preserved. extend: borrow real frames or speed-ease tail to extendBySec/targetEndSec/next beat, labelled, never generated. Dry-run unless apply=true.",
    {
      mode: z.enum(["velocity", "extend"]),
      clipId: z.string().max(80),
      shape: z.enum(["whip-in", "impact-freeze", "slow-mo-glide", "s-curve-exit"]).optional(),
      shapes: z.array(z.enum(["whip-in", "impact-freeze", "slow-mo-glide", "s-curve-exit"])).max(16).optional(),
      intensity: z.number().min(0.25).max(1.5).optional(),
      audioSignals: audioArg, transcript: transcriptArg,
      extendBySec: z.number().min(0.05).max(10).optional(),
      targetEndSec: z.number().min(0).optional(),
      method: z.enum(["auto", "borrow", "speed-ease", "freeze-zoom"]).optional(),
    },
    (args, project) => beatPlan(args, project));

  helper("kiru_shot_match", "Shot-match colour plan",
    "Col* patch matching clip to reference from supplied measured stats {brightness,contrast,saturation 0..1, meanRgb|dominantColor}; ΔE reported. Dry-run unless apply=true.",
    {
      clipId: z.string().max(80),
      reference: looseObject,
      target: looseObject,
      strength: z.number().min(0).max(1).optional(),
    },
    (args, project) => shotMatchPlan(args, project));

  helper("kiru_caption_beat_highlight", "Caption beat-highlight plan",
    "Word-at-a-time pop captions snapped to supplied beats (toleranceMs default 80). Needs word timings; never estimates. Dry-run unless apply=true.",
    {
      transcript: transcriptArg, audioSignals: audioArg,
      clipId: z.string().max(80).optional(),
      toleranceMs: z.number().min(0).max(500).optional(),
    },
    (args, project) => captionBeatHighlightPlan(args, project));

  server.registerTool("kiru_list_effects", {
    title: "List effects",
    description: "Effect catalogue ids/categories/applyable; filter category/tag.",
    inputSchema: z.strictObject({
      category: z.string().max(40).optional(),
      tag: z.string().max(40).optional(),
      applyableOnly: z.boolean().optional(),
    }),
    annotations: annotations(true, false, true),
  }, async (args: JsonObject) => result(listEffects(args)));

  server.registerTool("kiru_effect_schema", {
    title: "Effect schema",
    description: "Param schema (ranges/defaults/hints) for one effect id.",
    inputSchema: z.strictObject({ id: z.string().max(60) }),
    annotations: annotations(true, false, true),
  }, async (args: JsonObject) => result(effectSchema(args)));

  helper("kiru_apply_effects", "Apply schema-validated effects",
    "Schema-validated effect stack patch; errors name legal ranges. Dry-run unless apply=true.",
    {
      clipId: z.string().max(80),
      stack: z.array(looseObject).min(1).max(20),
      transition: looseObject.optional(),
    },
    (args, project) => applyEffectsPlan(args, project));

  server.registerTool("kiru_motion_easing", {
    title: "Motion easing presets",
    description: "catalogue: named cubic-bézier presets + model limits. apply-plan: ease clip keyframes by preset. Dry-run unless apply=true.",
    inputSchema: z.strictObject({
      action: z.enum(["catalogue", "apply-plan"]),
      ...stateArgs,
      clipId: z.string().max(80).optional(),
      preset: z.string().max(40).optional(),
      target: z.enum(["motion", "speed"]).optional(),
      mode: z.enum(["model", "custom-quadratic"]).optional(),
      segmentIndex: z.number().int().min(0).optional(),
      apply: z.boolean().optional(),
      ...responseArgs,
    }),
    annotations: annotations(false, true),
  }, async (args: JsonObject) => {
    if (args.action === "catalogue") return result(easingCatalogue());
    const state = resolveState(args);
    const built = easingApplyPlan(args, state.project);
    if (!boolArg(args.apply, "apply") || !built.plan) {
      return result({ ...built, applied: false, responseMode: args.responseMode ?? "compact", revision: state.revision, projectHash: hashJson(state.project) });
    }
    const applied = applyEditPlan(state.project, built.plan, args.responseMode ?? "compact");
    const committed = commitState(state, applied.project, applied.info.title);
    return result(stateResult(committed.state, { ...built, applied: true, applyInfo: applied.info, checkpoint: committed.checkpoint }, responseOptions(args)));
  });

  server.registerTool("kiru_recipe", {
    title: "Edit recipes",
    description: "Shareable look+motion+caption+beat JSON: validate / export from clip / apply-plan onto clipIds (default all). Dry-run unless apply=true.",
    inputSchema: z.strictObject({
      action: z.enum(["validate", "export", "apply-plan"]),
      ...stateArgs,
      recipe: looseObject.optional(),
      clipId: z.string().max(80).optional(),
      clipIds: z.array(z.string().max(80)).max(100).optional(),
      name: z.string().max(80).optional(),
      audioSignals: audioArg,
      apply: z.boolean().optional(),
      ...responseArgs,
    }),
    annotations: annotations(false, true),
  }, async (args: JsonObject) => {
    if (args.action === "validate") {
      const { recipe, warnings, bytes } = validateRecipe(args.recipe);
      return result({ ok: true, recipe, warnings, bytes });
    }
    const state = resolveState(args);
    if (args.action === "export") return result(recipeExport(args, state.project));
    const built = recipeApplyPlan(args, state.project);
    if (!boolArg(args.apply, "apply") || !built.plan) {
      return result({ ...built, applied: false, responseMode: args.responseMode ?? "compact", revision: state.revision, projectHash: hashJson(state.project) });
    }
    const applied = applyEditPlan(state.project, built.plan, args.responseMode ?? "compact");
    const committed = commitState(state, applied.project, applied.info.title);
    return result(stateResult(committed.state, { ...built, applied: true, applyInfo: applied.info, checkpoint: committed.checkpoint }, responseOptions(args)));
  });

  server.registerTool("kiru_create_checkpoint", {
    title: "Create state checkpoint",
    description: "Add a named checkpoint inside the returned stateToken. Nothing is stored server-side.",
    inputSchema: z.strictObject({ ...stateArgs, label: z.string().max(120).optional(), ...responseArgs }),
    annotations: annotations(false),
  }, async (args: JsonObject) => {
    const state = resolveState(args);
    const checkpoint = {
      checkpointId: makeCheckpointId(),
      label: typeof args.label === "string" && args.label.trim() ? args.label.trim() : "Manual checkpoint",
      projectHash: hashJson(state.project),
      project: state.project,
    };
    const next = transitionState(state, state.project, state.undo, state.redo, [...state.checkpoints, checkpoint]);
    return result(stateResult(next, { checkpoint: { checkpointId: checkpoint.checkpointId, label: checkpoint.label, projectHash: checkpoint.projectHash } }, responseOptions(args)));
  });

  server.registerTool("kiru_list_checkpoints", {
    title: "List state checkpoints",
    description: "List checkpoints carried inside the stateToken.",
    inputSchema: z.strictObject({ ...stateArgs }),
    annotations: annotations(true, false, true),
  }, async (args: JsonObject) => {
    const state = resolveState(args);
    return result({ checkpoints: state.checkpoints.map(({ checkpointId, label, projectHash }) => ({ checkpointId, label, projectHash })) });
  });

  server.registerTool("kiru_rollback", {
    title: "Rollback to checkpoint",
    description: "Restore a checkpoint from the stateToken after checkpointing current state.",
    inputSchema: z.strictObject({ ...stateArgs, checkpointId: z.string().min(1).max(120), ...responseArgs }),
    annotations: annotations(false, true),
  }, async (args: JsonObject) => {
    const state = resolveState(args);
    const match = state.checkpoints.find((c) => c.checkpointId === args.checkpointId);
    if (!match) throw new KiruError(`Unknown checkpointId ${JSON.stringify(args.checkpointId)}. Call kiru_list_checkpoints with the same stateToken.`);
    const committed = commitState(state, match.project, `rollback to ${match.label}`, "Before rollback");
    // Preserve the restored checkpoint list plus the safety checkpoint.
    committed.state = pruneStateHistory({
      ...committed.state,
      checkpoints: [...state.checkpoints, ...committed.state.checkpoints.filter((c) => !state.checkpoints.some((old) => old.checkpointId === c.checkpointId))],
    });
    return result(stateResult(committed.state, {
      restoredCheckpoint: { checkpointId: match.checkpointId, label: match.label, projectHash: match.projectHash },
      safetyCheckpoint: committed.checkpoint,
    }, responseOptions(args)));
  });

  server.registerTool("kiru_undo", {
    title: "Undo edit",
    description: "Undo using history carried in the stateToken and return a new stateToken.",
    inputSchema: z.strictObject({ ...stateArgs, ...responseArgs }),
    annotations: annotations(false, true),
  }, async (args: JsonObject) => {
    const state = resolveState(args);
    const entry = state.undo[state.undo.length - 1];
    if (!entry) throw new KiruError("Nothing to undo in this stateToken. Use checkpoints if you created one.");
    const next = transitionState(
      state, entry.project, state.undo.slice(0, -1),
      [...state.redo, { label: entry.label, project: state.project }],
      state.checkpoints,
    );
    return result(stateResult(next, { undone: entry.label }, responseOptions(args)));
  });

  server.registerTool("kiru_redo", {
    title: "Redo edit",
    description: "Redo using history carried in the stateToken and return a new stateToken.",
    inputSchema: z.strictObject({ ...stateArgs, ...responseArgs }),
    annotations: annotations(false, true),
  }, async (args: JsonObject) => {
    const state = resolveState(args);
    const entry = state.redo[state.redo.length - 1];
    if (!entry) throw new KiruError("Nothing to redo in this stateToken.");
    const next = transitionState(
      state, entry.project,
      [...state.undo, { label: entry.label, project: state.project }],
      state.redo.slice(0, -1),
      state.checkpoints,
    );
    return result(stateResult(next, { redone: entry.label }, responseOptions(args)));
  });

  server.registerTool("kiru_export_project_json", {
    title: "Export project JSON",
    description: "Return the current project as JSON text for saving locally. This is not video export.",
    inputSchema: z.strictObject({
      ...stateArgs,
      format: z.enum(["json", "project", "both"]).optional().describe("Default json in compact mode, both in full mode."),
      responseMode: z.enum(["compact", "full"]).optional(),
    }),
    annotations: annotations(true, false, true),
  }, async (args: JsonObject) => {
    const state = resolveState(args);
    const filename = `${String(state.project.title || "kiru-project").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "kiru-project"}.json`;
    const format = args.format ?? (args.responseMode === "full" ? "both" : "json");
    const out: JsonObject = {
      filename,
      mimeType: "application/json",
      responseMode: args.responseMode ?? "compact",
      format,
      projectHash: hashJson(state.project),
      note: "Save this JSON locally and relink opaque media references in local KIRU before preview/export.",
    };
    if (format === "project" || format === "both") out.project = state.project;
    if (format === "json" || format === "both") out.json = `${JSON.stringify(state.project, null, 2)}\n`;
    return result(out);
  });
}

function registerResourcesAndPrompts(server: any) {
  server.registerResource("kiru-guide", "kiru://guide/ai-editing", {
    title: "How an AI should edit with remote KIRU",
    description: "Clean stateless text-only and vision workflows, safety and honest limits.",
    mimeType: "text/markdown",
  }, async (uri: URL) => ({ contents: [{ uri: uri.href, mimeType: "text/markdown", text: GUIDE }] }));

  server.registerResource("kiru-edit-plan-schema", "kiru://schema/edit-plan", {
    title: "KIRU edit plan schema",
    description: "JSON schema, operation fields and example plan.",
    mimeType: "application/json",
  }, async (uri: URL) => ({ contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(EDIT_PLAN_SCHEMA, null, 2) }] }));

  server.registerResource("kiru-empty-project", "kiru://project/empty", {
    title: "Clean empty KIRU project",
    description: "Empty project JSON with no media, clips, or personal data.",
    mimeType: "application/json",
  }, async (uri: URL) => ({ contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(emptyProject(), null, 2) }] }));

  server.registerResource("kiru-remote-vs-local", "kiru://guide/remote-vs-local", {
    title: "Remote vs local KIRU",
    description: "What Vercel remote MCP can and cannot do compared with local KIRU MCP.",
    mimeType: "text/markdown",
  }, async (uri: URL) => ({
    contents: [{
      uri: uri.href, mimeType: "text/markdown",
      text: `# Remote vs local KIRU\n\nRemote (Vercel): clean empty/stateless project JSON editing, supplied transcript/storyboard/audio signals, supplied-frame contact sheets, dry-run diffs, state-token undo/checkpoints, project JSON export.\n\nLocal: real media files, Whisper transcription, scene/audio analysis, frame extraction, contact sheets from media, background removal, preview rendering, and video export.\n\nRemote KIRU never fetches URLs, reads local paths, stores projects/media, or fakes export.\n`,
    }],
  }));

  const prompt = (name: string, title: string, description: string, build: (goal: string) => string) => {
    server.registerPrompt(name, {
      title, description,
      argsSchema: z.strictObject({ goal: z.string().min(1).max(1000).describe("Editing goal") }),
    }, async ({ goal }: { goal: string }) => ({
      messages: [{ role: "user" as const, content: { type: "text" as const, text: build(goal) } }],
    }));
  };

  prompt("kiru_text_only_edit", "Edit with remote KIRU as a text-only model",
    "Use supplied transcript/storyboard/timeline text only; dry-run before applying.",
    (goal) => `You have remote KIRU MCP tools. Goal: ${goal}\nCall kiru_status first. Create an empty project or open supplied project JSON, keep the stateToken, and use kiru_get_understanding_bundle with any timed transcript/storyboard/audio signals I supply. Do not invent media details. Build one small edit plan, dry-run with kiru_validate_edit_plan, show me the diff, and only apply after I say go. Remote KIRU cannot transcribe, analyze media, render, or export video.`);

  prompt("kiru_vision_edit", "Edit with remote KIRU as a vision model",
    "Use supplied labelled frames plus transcript/storyboard; dry-run before applying.",
    (goal) => `You have remote KIRU MCP tools. Goal: ${goal}\nCall kiru_status first. Create/open a project and keep the stateToken. If I supply frame thumbnails/metadata, make a labelled contact sheet with kiru_vision_contact_sheet and cite grid, shot id, and timecode. Do not claim to see media that was not supplied. Build one small edit plan, dry-run it, show me the diff, and only apply after I say go.`);

  prompt("kiru_review_edit", "Review a remote KIRU edit plan",
    "Check a plan against timeline/transcript/storyboard before applying.",
    (goal) => `Review this KIRU edit goal: ${goal}\nUse kiru_status, timeline, understanding bundle, and kiru_validate_edit_plan. Check ids, timing, captions, transitions, and whether every claim is supported by supplied data. Do not apply anything; report risks and a safer plan if needed.`);
}

export const mcpHandler = createMcpHandler((server: any) => {
  registerTools(server);
  registerResourcesAndPrompts(server);
}, {
  serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
  instructions: GUIDE,
});

const rateBuckets = new Map<string, number[]>();
function rateLimitPerMinute(): number {
  const configured = Number(process.env.KIRU_MCP_RATE_LIMIT_PER_MINUTE ?? 120);
  return Number.isInteger(configured) && configured > 0 ? configured : 120;
}
function rateLimited(request: Request): boolean {
  // Per-instance only. This is a safety valve, not production distributed
  // rate limiting; use Vercel/edge/shared-store limits for that.
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  const ip = forwarded || request.headers.get("x-real-ip") || "unknown";
  const now = Date.now();
  const recent = (rateBuckets.get(ip) ?? []).filter((t) => now - t < 60_000);
  recent.push(now);
  rateBuckets.set(ip, recent);
  if (rateBuckets.size > 1000) {
    for (const [key, values] of rateBuckets) if (!values.some((t) => now - t < 60_000)) rateBuckets.delete(key);
  }
  return recent.length > rateLimitPerMinute();
}
function authorized(request: Request): boolean {
  const expected = process.env.KIRU_MCP_BEARER_TOKEN;
  if (!expected) return true;
  const header = request.headers.get("authorization") ?? "";
  const supplied = header.startsWith("Bearer ") ? header.slice(7) : "";
  const a = Buffer.from(supplied), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("Access-Control-Allow-Origin", process.env.KIRU_MCP_CORS_ORIGIN || "*");
  headers.set("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  headers.set("Access-Control-Allow-Headers", "Content-Type, Accept, Authorization, Mcp-Session-Id, MCP-Protocol-Version, Last-Event-ID");
  headers.set("Access-Control-Expose-Headers", "Mcp-Session-Id, MCP-Protocol-Version");
  headers.set("Cache-Control", "no-store");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
function jsonResponse(value: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return withCors(new Response(JSON.stringify(value, null, 2), {
    status, headers: { "Content-Type": "application/json; charset=utf-8", ...extraHeaders },
  }));
}

export async function handleRequest(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (request.method === "OPTIONS") return withCors(new Response(null, { status: 204 }));
  const wantsHealth = request.method === "GET" && (
    url.searchParams.get("health") === "1" ||
    (request.headers.get("accept") ?? "").includes("text/html")
  );
  if (wantsHealth) {
    return jsonResponse({
      ok: true, server: SERVER_NAME, version: SERVER_VERSION,
      environment: "clean-remote-stateless", startsEmpty: true, storesProjectsOrMedia: false,
      mcpEndpoint: "/api/mcp", alternateEndpoint: "/mcp", tools: TOOL_NAMES,
      note: "POST MCP JSON-RPC to /api/mcp. This health response contains no project or media data.",
    });
  }
  if (!authorized(request)) {
    return jsonResponse({ error: "Unauthorized. Send Authorization: Bearer <KIRU_MCP_BEARER_TOKEN>." }, 401);
  }
  if (rateLimited(request)) return jsonResponse({ error: "Rate limit exceeded. Retry after a minute." }, 429, { "Retry-After": "60" });
  if (request.method === "POST") {
    const declared = Number(request.headers.get("content-length") ?? 0);
    if (declared > LIMITS.requestBytes) return jsonResponse({ error: `Request body too large. Limit is ${LIMITS.requestBytes} bytes.` }, 413);
    const body = await request.arrayBuffer();
    if (body.byteLength > LIMITS.requestBytes) return jsonResponse({ error: `Request body too large. Limit is ${LIMITS.requestBytes} bytes.` }, 413);
    const rebuilt = new Request(request.url, { method: "POST", headers: request.headers, body });
    return withCors(await mcpHandler(rebuilt));
  }
  return withCors(await mcpHandler(request));
}

export { decodeState, encodeState };
