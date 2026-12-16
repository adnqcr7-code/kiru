import assert from "node:assert/strict";
import test from "node:test";
import {
  applyEffectsPlan, beatPlan, captionBeatHighlightPlan, deltaE76,
  easingApplyPlan, easingCatalogue, effectSchema, evalCubicBezier,
  listEffects, recipeApplyPlan, recipeExport, shotMatchPlan, validateRecipe,
} from "../lib/techniques.js";
import { applyEditPlan, clipDuration, emptyProject, timelineGeometry } from "../lib/core.js";

function projectWithClips(count = 2, secondsEach = 10, binDuration = 40) {
  const project = emptyProject("Round10");
  project.bin = [{ id: "media", path: "media/clip.mp4", label: "Clip", duration: binDuration, width: 1920, height: 1080, fps: 30, hasAudio: true }];
  project.clips = Array.from({ length: count }, (_, i) => ({
    id: `clip-${i + 1}`, binId: "media", src: "media/clip.mp4",
    label: `Clip ${i + 1}`, trimIn: i * secondsEach, trimOut: (i + 1) * secondsEach,
    preset: "SHONEN", filter: "SHONEN", overlay: "", sfx: "", speed: 1,
    volume: 1, captionText: "", captionStart: 0, captionEnd: 0, autoCaptions: [],
  }));
  return project;
}

test("beat velocity: segments land on beats, duration preserved", () => {
  const project = projectWithClips(1, 10);
  const result = beatPlan({
    mode: "velocity", clipId: "clip-1", shape: "whip-in",
    audioSignals: { beatMarkersSec: [2.5, 5, 7.5] },
  }, project);
  assert.ok(result.plan);
  assert.equal(result.segments.length, 4);
  assert.ok(result.maxBeatErrorMs <= 34, `beat error ${result.maxBeatErrorMs}ms`);
  const applied = applyEditPlan(project, result.plan);
  assert.ok(Math.abs(timelineGeometry(applied.project).total - 10) < 0.04);
  const speeds = applied.project.clips[0].speedKeyframes.map((k: any) => k.speed);
  assert.ok(Math.max(...speeds) > 1.5 && Math.min(...speeds) < 1, "shape actually ramps");
});

test("beat velocity: no beats inside = tiny honest no-plan; shapes cycle", () => {
  const project = projectWithClips(1, 10);
  const none = beatPlan({ mode: "velocity", clipId: "clip-1", audioSignals: { beatMarkersSec: [20] } }, project);
  assert.equal(none.plan, null);
  const cycled = beatPlan({
    mode: "velocity", clipId: "clip-1", shapes: ["impact-freeze", "slow-mo-glide"],
    audioSignals: { beatMarkersSec: [3, 6] },
  }, project);
  assert.deepEqual(cycled.segments.map((s: any) => s.shape),
    ["impact-freeze", "slow-mo-glide", "impact-freeze"]);
  assert.throws(() => beatPlan({ mode: "velocity", clipId: "clip-1", shape: "zoom" }, project), /shape must be one of/);
});

test("honest extend: borrow real frames; speed-ease labelled; freeze refused", () => {
  const project = projectWithClips(1, 5, 40); // trimOut 5, 35s source left
  const borrow = beatPlan({ mode: "extend", clipId: "clip-1", extendBySec: 0.8 }, project);
  assert.equal(borrow.method, "borrow");
  const applied = applyEditPlan(project, borrow.plan);
  assert.ok(Math.abs(clipDuration(applied.project.clips[0]) - 5.8) < 0.01);

  const tight = projectWithClips(1, 5, 5); // no source left
  const eased = beatPlan({ mode: "extend", clipId: "clip-1", extendBySec: 0.4 }, tight);
  assert.equal(eased.method, "speed-ease");
  assert.match(eased.label, /time-stretch/);
  const applied2 = applyEditPlan(tight, eased.plan);
  assert.ok(Math.abs(clipDuration(applied2.project.clips[0]) - 5.4) < 0.02);

  const freeze = beatPlan({ mode: "extend", clipId: "clip-1", extendBySec: 0.5, method: "freeze-zoom" }, tight);
  assert.equal(freeze.plan, null);
  assert.match(freeze.note, /not representable/);

  const tooFar = beatPlan({ mode: "extend", clipId: "clip-1", extendBySec: 9, method: "speed-ease" }, tight);
  assert.equal(tooFar.plan, null);
  assert.ok(tooFar.maxExtendBySec > 0);
});

test("honest extend: next-beat target from supplied beats", () => {
  const project = projectWithClips(1, 5, 5);
  const result = beatPlan({
    mode: "extend", clipId: "clip-1", audioSignals: { beatMarkersSec: [5.4] },
  }, project);
  assert.equal(result.extendBySec, 0.4);
  assert.ok(result.plan);
});

test("shot-match: patch direction correct, predicted ΔE drops", () => {
  const project = projectWithClips(1, 5);
  const result = shotMatchPlan({
    clipId: "clip-1",
    reference: { brightness: 0.62, contrast: 0.55, saturation: 0.6, meanRgb: [190, 150, 110] },
    target: { brightness: 0.42, contrast: 0.4, saturation: 0.35, meanRgb: [95, 95, 115] },
  }, project);
  assert.ok(result.plan);
  assert.equal(result.patch.colExposure, 20);
  assert.equal(result.patch.colSaturation, 25);
  assert.ok(result.patch.colTemp > 0, "warmer toward reference");
  assert.ok(result.deltaEBefore > 10);
  assert.ok(result.deltaEPredicted < result.deltaEBefore,
    `ΔE ${result.deltaEBefore} -> ${result.deltaEPredicted}`);
  assert.equal(deltaE76([0, 0, 0], [0, 0, 0]), 0);
  const noStats = shotMatchPlan({ clipId: "clip-1", reference: {}, target: {} }, project);
  assert.equal(noStats.plan, null);
  assert.throws(() => shotMatchPlan({
    clipId: "clip-1", reference: { brightness: 200 }, target: { brightness: 0.5 },
  }, project), /0 to 1/);
});

test("caption beat-highlight: snaps within tolerance, refuses without word timings", () => {
  const project = projectWithClips(1, 10);
  const transcript = { cues: [{
    startSec: 1, endSec: 3, text: "make it pop now",
    words: [
      { text: "make", startSec: 1.0, endSec: 1.4 },
      { text: "it", startSec: 1.45, endSec: 1.7 },
      { text: "pop", startSec: 1.96, endSec: 2.3 },
      { text: "now", startSec: 2.6, endSec: 3.0 },
    ],
  }] };
  const result = captionBeatHighlightPlan({
    transcript, audioSignals: { beatMarkersSec: [2.0] }, toleranceMs: 80, responseMode: "full",
  }, project);
  assert.ok(result.plan);
  assert.equal(result.snappedCount, 1);
  const pop = result.highlights.find((h: any) => h.text === "pop");
  assert.equal(pop.highlightAtSec, 2.0);
  assert.equal(pop.deltaMs, 40);
  const applied = applyEditPlan(project, result.plan);
  const cues = applied.project.clips[0].autoCaptions;
  assert.equal(cues.length, 4);
  assert.equal(cues[2].start, 2.0);
  assert.equal(applied.project.clips[0].captionAnim, "pop");

  const noWords = captionBeatHighlightPlan({
    transcript: { cues: [{ startSec: 0, endSec: 2, text: "hello there" }] },
    audioSignals: { beatMarkersSec: [1] },
  }, project);
  assert.equal(noWords.plan, null);
  assert.match(noWords.note, /not estimated/);
});

test("effect schema: catalogue, legal ranges, teaching errors, unapplyable labelled", () => {
  const list = listEffects({});
  assert.ok(list.count >= 15);
  assert.ok(list.effects.some((e: any) => e.id === "glitch" && e.applyable === false));
  const schema = effectSchema({ id: "grade" });
  assert.equal(schema.params.length, 5);
  assert.equal(schema.params[0].max, 100);
  assert.throws(() => effectSchema({ id: "nope" }), /Legal ids/);

  const project = projectWithClips(2, 5);
  const ok = applyEffectsPlan({
    clipId: "clip-2",
    stack: [{ effect: "grade", params: { contrast: 20 } }, { effect: "anime-grade", params: { amount: 50 } }],
    transition: { type: "zoom", durationSec: 0.4 },
  }, project);
  assert.ok(ok.plan);
  const applied = applyEditPlan(project, ok.plan);
  assert.equal(applied.project.clips[1].filter, "VIVID");
  assert.equal(applied.project.clips[1].transitionIn.type, "zoom");

  assert.throws(() => applyEffectsPlan({
    clipId: "clip-1", stack: [{ effect: "grade", params: { contrast: 500 } }],
  }, project), /from -100 to 100/);
  assert.throws(() => applyEffectsPlan({
    clipId: "clip-1", stack: [{ effect: "glitch", params: { amount: 0.02 } }],
  }, project), /not applyable remotely/);
  assert.throws(() => applyEffectsPlan({
    clipId: "clip-1", stack: [{ effect: "grade", params: { bogus: 1 } }],
  }, project), /Legal params/);
});

test("easing catalogue: overshoot >1, anticipation <0; apply plan + limits labelled", () => {
  const cat = easingCatalogue();
  const over = cat.presets.find((p: any) => p.id === "overshoot");
  assert.ok(Math.max(...over.samples) > 1 || evalCubicBezier(over.bezier, 0.7) > 1);
  const anti = cat.presets.find((p: any) => p.id === "anticipation");
  assert.ok(evalCubicBezier(anti.bezier, 0.15) < 0);
  assert.equal(over.representableExactly, false);

  const project = projectWithClips(1, 5);
  project.clips[0].keyframes = [
    { t: 0, x: -8, y: 0, easing: "smooth" }, { t: 5, x: 8, y: 0, easing: "smooth" },
  ];
  const applied = easingApplyPlan({ clipId: "clip-1", preset: "overshoot" }, project);
  assert.ok(applied.plan);
  assert.match(applied.modelLimit, /cannot store exactly/);
  const after = applyEditPlan(project, applied.plan);
  assert.equal(after.project.clips[0].keyframes[0].easing, "fast-start");

  const custom = easingApplyPlan({ clipId: "clip-1", preset: "overshoot", mode: "custom-quadratic" }, project);
  assert.ok(custom.appliedAs.cy > 1, "quadratic approx keeps overshoot direction");

  const bare = projectWithClips(1, 5);
  const none = easingApplyPlan({ clipId: "clip-1", preset: "smooth" }, bare);
  assert.equal(none.plan, null);
});

test("recipes: validate, export→apply round-trip, beat shape needs beats", () => {
  const project = projectWithClips(2, 5);
  project.clips[0].filter = "WARM";
  project.clips[0].colSaturation = 15;
  project.clips[0].captionAnim = "pop";
  const exported = recipeExport({ clipId: "clip-1", name: "Golden pop" }, project);
  assert.ok(exported.bytes < 5120);
  const { recipe, warnings } = validateRecipe({ ...exported.recipe, futureField: true });
  assert.ok(warnings.some((w) => w.includes("futureField")));
  const appliedPlan = recipeApplyPlan({ recipe, clipIds: ["clip-2"] }, project);
  assert.ok(appliedPlan.plan);
  const after = applyEditPlan(project, appliedPlan.plan);
  assert.equal(after.project.clips[1].filter, "WARM");
  assert.equal(after.project.clips[1].colSaturation, 15);
  assert.equal(after.project.clips[1].captionAnim, "pop");

  assert.throws(() => validateRecipe({ kiruRecipe: 2, name: "x", look: {} }), /kiruRecipe must be 1/);
  assert.throws(() => validateRecipe({ kiruRecipe: 1, name: "x" }), /empty/);
  assert.throws(() => validateRecipe({
    kiruRecipe: 1, name: "x", look: { colExposure: 500 },
  }), /colExposure/);

  const beatRecipe = { kiruRecipe: 1, name: "Whip", beatShape: "whip-in" };
  const noBeats = recipeApplyPlan({ recipe: beatRecipe, clipIds: ["clip-1"] }, project);
  assert.equal(noBeats.plan, null);
  const withBeats = recipeApplyPlan({
    recipe: beatRecipe, clipIds: ["clip-1"], audioSignals: { beatMarkersSec: [2.5] },
  }, project);
  assert.ok(withBeats.plan);
});
