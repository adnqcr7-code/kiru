import assert from "node:assert/strict";
import test from "node:test";
import {
  addCaptionsPlan,
  suggestBeatCuts,
  transcriptResult,
  understandingBundle,
  visionContactSheet,
} from "../lib/analysis.js";
import {
  commitState,
  decodeState,
  emptyProject,
  encodeState,
  historyProjectBytes,
  newState,
  resolveState,
  stateResult,
} from "../lib/core.js";

function projectWithClips(count = 2, secondsEach = 5) {
  const project = emptyProject("Regression");
  project.bin = [{ id: "media", path: "media/clip.mp4", label: "Clip", duration: count * secondsEach, width: 1920, height: 1080, fps: 30, hasAudio: true }];
  project.clips = Array.from({ length: count }, (_, i) => ({
    id: `clip-${i + 1}`,
    binId: "media",
    src: "media/clip.mp4",
    label: `Clip ${i + 1}`,
    trimIn: i * secondsEach,
    trimOut: (i + 1) * secondsEach,
    preset: "SHONEN",
    filter: "SHONEN",
    overlay: "",
    sfx: "",
    speed: 1,
    volume: 1,
    captionText: "",
    captionStart: 0,
    captionEnd: 0,
    autoCaptions: [],
  }));
  return project;
}

test("transcript pagination bounds cues, text, signals, and words", () => {
  const cues = Array.from({ length: 200 }, (_, i) => ({
    cueId: `cue-${i + 1}`,
    startSec: i * 2,
    endSec: i * 2 + 1,
    text: `Why does number ${i + 1} matter for the payoff?`,
    words: [{ text: "Why", startSec: i * 2, endSec: i * 2 + 0.4 }],
  }));
  const compact = transcriptResult({ cues }, undefined, { offset: 10, limit: 5 });
  assert.equal(compact.cues.length, 5);
  assert.equal(compact.text, undefined);
  assert.equal(compact.signals, undefined);
  assert.equal(compact.cues[0].words, undefined);
  assert.equal(compact.page.nextOffset, 15);

  const withExtras = transcriptResult({ cues }, undefined, {
    offset: 10,
    limit: 5,
    includeText: true,
    includeSignals: true,
    includeWords: true,
  });
  assert.equal(withExtras.textScope, "page");
  assert.equal(withExtras.signalsScope, "page");
  assert.equal(withExtras.text.split("\n").length, 5);
  assert.equal(withExtras.signals.hookCandidates.length, 5);
  assert.equal(withExtras.cues[0].words.length, 1);
  assert.ok(JSON.stringify(compact).length < JSON.stringify(transcriptResult({ cues })).length / 10);
});

test("captions crossing clip boundaries partition by word timestamps", () => {
  const project = projectWithClips(2, 5);
  const result = addCaptionsPlan({
    transcript: {
      cues: [{
        cueId: "crossing",
        startSec: 4,
        endSec: 6,
        text: "before boundary after boundary",
        words: [
          { text: "before", startSec: 4, endSec: 4.5 },
          { text: "boundary", startSec: 4.5, endSec: 5 },
          { text: "after", startSec: 5, endSec: 5.5 },
          { text: "boundary", startSec: 5.5, endSec: 6 },
        ],
      }],
    },
  }, project);
  const ops = result.plan.operations;
  assert.equal(ops.length, 2);
  assert.equal(ops[0].clipId, "clip-1");
  assert.equal(ops[0].cues[0].text, "before boundary");
  assert.equal(ops[0].cues[0].start, 4);
  assert.equal(ops[0].cues[0].end, 5);
  assert.equal(ops[1].clipId, "clip-2");
  assert.equal(ops[1].cues[0].text, "after boundary");
  assert.equal(ops[1].cues[0].start, 0);
  assert.equal(ops[1].cues[0].end, 1);
  assert.equal(result.partitionedCues[0].timingSource, "word-timestamps");
  assert.equal(result.uncertainCues.length, 0);
});

test("captions without word timestamps report boundary uncertainty and unassigned words", () => {
  const project = projectWithClips(2, 5);
  const result = addCaptionsPlan({
    transcript: {
      cues: [
        { cueId: "estimated", startSec: 4, endSec: 6, text: "alpha beta gamma delta" },
        { cueId: "outside", startSec: 20, endSec: 21, text: "nowhere" },
      ],
    },
  }, project);
  assert.ok(result.uncertainCues.some((cue: any) => cue.cueId === "estimated"));
  assert.ok(result.unassignedCues.some((cue: any) => cue.cueId === "outside"));
});

test("beat accents preserve timing and beat cuts are speech-checked", () => {
  const project = projectWithClips(2, 5);
  const result = suggestBeatCuts({
    mode: "both",
    audioSignals: { beatMarkersSec: [5.1, 2.5, 7.5] },
    transcript: { cues: [{ cueId: "speech", startSec: 2, endSec: 3, text: "Do not cut here." }] },
  }, project);
  assert.equal(result.accentPlan!.title, "Beat accents");
  assert.equal(result.accentPlan!.operations[0].op, "apply_shot_look");
  assert.ok(result.cutSuggestions.some((cut: any) => cut.timeSec === 7.5 && cut.speechSafe));
  const blocked = result.suggestions.find((s: any) => s.timeSec === 2.5);
  assert.equal(blocked!.cutSuggestion!.speechSafe, false);
  assert.equal(blocked!.cutSuggestion!.blockingCueId, "speech");
});

test("understanding bundle summary, standard, and full differ", () => {
  const project = projectWithClips(20, 5);
  const transcript = {
    cues: Array.from({ length: 200 }, (_, i) => ({
      cueId: `cue-${i + 1}`,
      startSec: i,
      endSec: i + 0.8,
      text: i === 0 ? "Why does this work?" : `Sentence ${i + 1} explains the payoff.`,
      words: [{ text: "Sentence", startSec: i, endSec: i + 0.3 }],
    })),
  };
  const summary = understandingBundle({ detail: "summary", transcript }, project);
  const standard = understandingBundle({ detail: "standard", transcript }, project);
  const full = understandingBundle({ detail: "full", transcript }, project);
  assert.equal(summary.transcript.cues.length, 20);
  assert.equal(standard.transcript.cues.length, 100);
  assert.equal(full.transcript.cues.length, 200);
  assert.equal(summary.transcript.text, undefined);
  assert.ok(full.transcript.text);
  assert.ok(full.transcript.cues[0].words);
  assert.ok(JSON.stringify(summary).length < JSON.stringify(standard).length);
  assert.ok(JSON.stringify(standard).length < JSON.stringify(full).length);
  assert.equal(full.editingEvidence.kind, "deterministic-evidence-not-semantic-judgment");
  assert.equal(full.editingEvidence.hookPayoffLinks[0].semanticPayoff, null);
});

test("compact state result and compressed deduplicated token shrink history", () => {
  let state = newState(projectWithClips(20, 5));
  for (let i = 0; i < 10; i++) {
    const project = structuredClone(state.project);
    project.title = `Revision ${i + 2}`;
    state = commitState(state, project, `edit ${i + 1}`).state;
  }
  const compact = stateResult(state);
  const full = stateResult(state, {}, { responseMode: "full" });
  assert.equal(compact.project, undefined);
  assert.ok(full.project);
  assert.match(compact.stateToken, /^kiru2\./);
  assert.ok(compact.stateToken.length < 30_000, compact.stateToken.length);
  assert.ok(JSON.stringify(compact).length < JSON.stringify(full).length);
  assert.equal(decodeState(compact.stateToken).revision, state.revision);
  assert.ok(historyProjectBytes(state) <= 750_000);
});

test("invalid, altered, stale, and signed state tokens fail closed", () => {
  const state = newState(projectWithClips(2, 5));
  const token = encodeState(state);
  assert.throws(() => decodeState("not-a-token"), /not valid|unsupported/);
  const altered = `${token.slice(0, -2)}aa`;
  assert.throws(() => decodeState(altered), /digest|compressed|signature|valid/);
  assert.throws(
    () => resolveState({ stateToken: token, expectedRevision: 99 }),
    /Stale state/,
  );

  process.env.KIRU_MCP_STATE_SECRET = "test-secret";
  try {
    const signed = encodeState(state);
    assert.equal(signed.split(".").length, 3);
    assert.equal(decodeState(signed).revision, 1);
    assert.throws(() => decodeState(token), /Unsigned/);
    const badSignature = `${signed.slice(0, -2)}aa`;
    assert.throws(() => decodeState(badSignature), /signature/);
  } finally {
    delete process.env.KIRU_MCP_STATE_SECRET;
  }
});

test("contact sheet selection dedupes, covers timeline, and omits SVG duplication", () => {
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";
  const frames = Array.from({ length: 30 }, (_, i) => ({
    shotId: `shot-${i + 1}`,
    timeSec: i * 10,
    caption: `Shot ${i + 1}`,
    signature: i === 1 ? "duplicate" : i === 2 ? "duplicate" : `sig-${i}`,
    sceneChangeScore: i === 20 ? 1 : 0,
    imageBase64: png,
    mimeType: "image/png",
  }));
  const sheet = visionContactSheet({ frames, maxTiles: 6, columns: 3 });
  assert.equal(sheet.tileCount, 6);
  assert.equal(sheet.duplicateCount, 1);
  assert.equal(sheet.svg, undefined);
  assert.equal(sheet.svgBase64, undefined);
  assert.ok(sheet.imageBase64);
  assert.equal(sheet.tiles[0].timeSec, 0);
  assert.equal(sheet.tiles.at(-1).timeSec, 290);
  assert.ok(sheet.tiles.some((tile: any) => tile.timeSec === 200));
  assert.equal(sheet.tiles[0].evidence.shotId, "shot-1");
});

test("large project state remains bounded by history byte budget", () => {
  const project = projectWithClips(100, 5);
  project.clips = project.clips.map((clip: any, i: number) => ({
    ...clip,
    autoCaptions: Array.from({ length: 20 }, (_, j) => ({
      start: j * 0.2,
      end: j * 0.2 + 0.15,
      text: `Caption ${i}-${j} grows state size`,
    })),
  }));
  let state = newState(project);
  for (let i = 0; i < 12; i++) {
    const next = structuredClone(state.project);
    next.title = `Large revision ${i + 2}`;
    state = commitState(state, next, `large edit ${i + 1}`).state;
  }
  assert.ok(historyProjectBytes(state) <= 750_000);
  const token = encodeState(state);
  assert.ok(token.length < 950_000);
  assert.equal(decodeState(token).project.clips.length, 100);
});
