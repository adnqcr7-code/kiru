import assert from "node:assert/strict";
import test from "node:test";
import {
  beatCutPlanOps, deadAirRanges, hookAudit, pacingAudit, punchInPlan,
  suggestBeatCuts, suggestHighlights, tightenPausesPlan, understandingBundle,
} from "../lib/analysis.js";
import { applyEditPlan, emptyProject, timelineGeometry } from "../lib/core.js";

function projectWithClips(count = 1, secondsEach = 10) {
  const project = emptyProject("Round9");
  project.bin = [{ id: "media", path: "media/clip.mp4", label: "Clip", duration: count * secondsEach, width: 1920, height: 1080, fps: 30, hasAudio: true }];
  project.clips = Array.from({ length: count }, (_, i) => ({
    id: `clip-${i + 1}`, binId: "media", src: "media/clip.mp4",
    label: `Clip ${i + 1}`, trimIn: i * secondsEach, trimOut: (i + 1) * secondsEach,
    preset: "SHONEN", filter: "SHONEN", overlay: "", sfx: "", speed: 1,
    volume: 1, captionText: "", captionStart: 0, captionEnd: 0, autoCaptions: [],
  }));
  return project;
}

const cues = [
  { cueId: "c1", startSec: 1.2, endSec: 2.6, text: "Um why does this fail?",
    words: [{ text: "Um", startSec: 1.2, endSec: 1.5 }, { text: "why", startSec: 1.5, endSec: 1.8 }] },
  { cueId: "c2", startSec: 4.5, endSec: 6.0, text: "Because of 3 mistakes that kill every edit you make today." },
];

test("hook audit flags dead-air lead-in; strong opening scores higher", () => {
  const audit = hookAudit(cues as any,
    { loudPeaks: [{ timeSec: 2.0 }] } as any,
    { shots: [{ startSec: 0, endSec: 6, motionAmount: 0.1 }] } as any);
  assert.equal(audit.firstSpeechSec, 1.2);
  assert.equal(audit.fixes[0].fix, "trim-lead-in");
  const strong = hookAudit(
    [{ cueId: "x", startSec: 0.1, endSec: 2.8, text: "Why do 3 edits fail?" }] as any,
    { loudPeaks: [{ timeSec: 1.0 }] } as any,
    { shots: [{ startSec: 0, endSec: 1, motionAmount: 0.2 },
              { startSec: 1.5, endSec: 3, motionAmount: 0.2 }] } as any);
  assert.ok(strong.heuristicScore > audit.heuristicScore);
  assert.ok(strong.heuristicScore >= 85);
});

test("pacing audit measures pause ratio and caption CPS", () => {
  const pacing = pacingAudit(cues as any, 10,
    { shots: [{ startSec: 0, endSec: 5 }, { startSec: 5, endSec: 10 }] } as any);
  assert.equal(pacing.longestPauseSec, 1.9);
  assert.equal(pacing.pausesOver0_7s, 1);
  assert.ok(pacing.captionReadability.violationCount >= 1);
  assert.equal(pacing.cutsPerMin, 6);
});

test("dead-air v2: target gap + filler + silence confirmation", () => {
  const dead = deadAirRanges(cues as any, {
    totalSec: 6, targetGap: 0.2, removeFillers: true,
    silenceGaps: [{ startSec: 2.6, endSec: 4.5 }],
  });
  assert.deepEqual(dead.removed.map((r: any) => r.kind), ["filler", "pause"]);
  assert.equal(dead.removed[1].audioSilenceConfirmed, true);
  assert.equal(dead.removed[1].durationSec, 1.7);
  assert.equal(dead.removedSec, 2);
});

test("beat cut plan chains splits and applies at exact beats", () => {
  const project = projectWithClips(1, 10);
  const result = suggestBeatCuts({
    mode: "cuts",
    audioSignals: { beatMarkersSec: [2, 2.2, 5, 7.5] },
    transcript: { cues: [{ startSec: 8, endSec: 9, text: "Late speech." }] },
  }, project);
  assert.ok(result.cutPlan);
  assert.equal(result.cutPlan.operations.length, 3);
  assert.equal(result.skippedBeats.length, 1);
  const applied = applyEditPlan(project, result.cutPlan);
  assert.equal(applied.project.clips.length, 4);
  assert.deepEqual(timelineGeometry(applied.project).starts, [0, 2, 5, 7.5]);
});

test("punch-in plan splits and scales; edge refused", () => {
  const project = projectWithClips(1, 10);
  const plan = punchInPlan(project, 4);
  assert.ok(plan);
  const applied = applyEditPlan(project, plan);
  assert.equal(applied.project.clips.length, 2);
  assert.equal(applied.project.clips[1].scaleX, 118);
  assert.equal(punchInPlan(project, 0.3), null);
});

test("tighten v2 via tool surface + tiny empty result", () => {
  const project = projectWithClips(1, 10);
  const result = tightenPausesPlan({
    transcript: { cues }, targetGapSec: 0.2, removeFillers: true,
    audioSignals: { silenceGaps: [{ startSec: 2.6, endSec: 4.5 }] },
  }, project);
  assert.equal(result.safe, true);
  assert.equal(result.removedSec, 2);
  assert.ok(result.plan);
  const empty = tightenPausesPlan({
    transcript: { cues: [{ startSec: 0, endSec: 1, text: "Hi." },
                          { startSec: 1.2, endSec: 2, text: "Yo." }] },
  }, project);
  assert.equal(empty.plan, null);
  assert.ok(JSON.stringify(empty).length < 300, "empty result must be tiny");
});

test("summary is bundle default and measurably smaller; highlights compact", () => {
  const project = projectWithClips(2, 5);
  const manyCues = Array.from({ length: 60 }, (_, i) => ({
    startSec: i * 0.16, endSec: i * 0.16 + 0.14,
    text: `Why does number ${i} matter for the payoff today?`,
  }));
  const args = { transcript: { cues: manyCues } };
  const summary = understandingBundle(args, project);
  const standard = understandingBundle({ ...args, detail: "standard" }, project);
  assert.equal(summary.detail, "summary");
  const sBytes = JSON.stringify(summary).length;
  const stdBytes = JSON.stringify(standard).length;
  assert.ok(sBytes < stdBytes * 0.75, `summary ${sBytes} vs standard ${stdBytes}`);
  assert.ok(summary.editingEvidence.hookAudit);
  assert.ok(summary.editingEvidence.pacing);
  const highlights = suggestHighlights(args, project);
  assert.ok(highlights.evidence.hookAudit);
  assert.equal((highlights.evidence as any).hookPayoffLinks, undefined);
  const full = suggestHighlights({ ...args, responseMode: "full" }, project);
  assert.ok(JSON.stringify(highlights).length < JSON.stringify(full).length);
});
