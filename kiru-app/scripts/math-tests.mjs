// KIRU round 3 frontend math tests (fix #13).
// Mirrors the Rust tests in src-tauri/src/lib.rs (speed_constant_and_keyframed,
// transition_overlap_and_xfade_names) plus the frontend overlap-aware timeline
// math (clipStarts / totalDuration / transitionProgress). Run: `node scripts/math-tests.mjs`
// It compiles src/types.ts with tsc (a dev dependency) to a temp dir and
// imports it, so the tests run against the REAL frontend code, not a copy.
import { execSync } from "node:child_process";
import { copyFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "kiru-math-"));
// Compile in the temp dir (not the project dir) so tsc doesn't trip over
// the project's tsconfig (TS5112: files on the command line + tsconfig).
copyFileSync("src/types.ts", join(dir, "types.ts"));
execSync(
  `${join(process.cwd(), "node_modules/.bin/tsc")} types.ts --target es2020 --module nodenext --moduleResolution nodenext --outDir ${dir}`,
  { stdio: "pipe", cwd: dir },
);
const T = await import(join(dir, "types.js"));

let pass = 0;
let fail = 0;
function check(name, cond, extra = "") {
  if (cond) {
    pass++;
    console.log(`  ok ${name}`);
  } else {
    fail++;
    console.log(`  FAIL ${name} ${extra}`);
  }
}
function approx(a, b, eps = 1e-6) {
  return Math.abs(a - b) < eps;
}

function clip(patch = {}) {
  return {
    id: "c1",
    binId: "b1",
    src: "/tmp/x.mp4",
    label: "Test",
    preset: "SHONEN",
    trimIn: 0,
    trimOut: 4,
    overlay: "",
    captionText: "",
    captionStart: 0,
    captionEnd: 0,
    captionPosition: "bottom",
    sfx: "",
    ...patch,
  };
}
const skf = (t, speed, easing = "linear") => ({ t, speed, easing });

console.log("speedAt / clipDuration (mirrors Rust speed_constant_and_keyframed)");
{
  const c = clip({ trimOut: 4, speed: 2 });
  check("constant 2x halves a 4s clip", approx(T.clipDuration(c), 2));
  check("constant 2x speedAt", T.speedAt(c, 1) === 2);
  const c1 = clip({ trimOut: 4, speed: 1 });
  check("1x is identity", approx(T.clipDuration(c1), 4));
  // Keyframed 1x -> 2x linearly over 2s: integral of 1/speed is 2*ln(2).
  const ck = clip({
    trimOut: 2,
    speed: 1,
    speedKeyframes: [skf(0, 1), skf(2, 2)],
  });
  check(
    "keyframed 1->2x duration is 2ln2",
    approx(T.clipDuration(ck), 2 * Math.LN2, 0.01),
    `got ${T.clipDuration(ck)} want ${2 * Math.LN2}`,
  );
  // Out-of-range speeds clamp to 0.25..4.
  const cc = clip({ trimOut: 4, speed: 99 });
  check("speed 99 clamps to 4x (4s -> 1s)", approx(T.clipDuration(cc), 1));
  // output/source round-trip for constant speed.
  check(
    "outputTimeForSource/sourceTimeForOutput round-trip",
    approx(T.sourceTimeForOutput(c, T.outputTimeForSource(c, 3)), 3),
  );
}

console.log("speedAt contract: first keyframe does NOT ramp from base speed");
{
  // Base 1x, first keyframe at t=1 with speed 2: before t=1 the speed is 2,
  // NOT a ramp 1 -> 2. (Rust lib.rs speed_at: t <= kfs[0].t -> kfs[0].speed.)
  const c = clip({ speed: 1, speedKeyframes: [skf(1, 2), skf(3, 2)] });
  check("before first keyframe holds first keyframe speed", T.speedAt(c, 0) === 2, `got ${T.speedAt(c, 0)}`);
  check("at first keyframe", T.speedAt(c, 1) === 2);
  check("after last keyframe holds last speed", T.speedAt(c, 3.5) === 2);
  // Keyframe at t=0 with speed 2 and base 1: 2x from the first frame.
  const c0 = clip({ speed: 1, speedKeyframes: [skf(0, 2), skf(2, 1)] });
  check("keyframe at t=0 wins over base from frame 0", T.speedAt(c0, 0) === 2);
  check("mid-ramp interpolates (1.5x at t=1)", approx(T.speedAt(c0, 1), 1.5));
  // No keyframes -> base speed.
  check("no keyframes -> base", T.speedAt(clip({ speed: 0.5 }), 2) === 0.5);
}

console.log("transitionOverlap (mirrors Rust transition_overlap_and_xfade_names)");
{
  check("no transition -> 0", T.transitionOverlap(clip(), 2, 2) === 0);
  check(
    "fade -> 0 (fade-in, not an xfade join)",
    T.transitionOverlap(clip({ transitionIn: { type: "fade", durationSec: 0.5 } }), 2, 2) === 0,
  );
  check(
    "dissolve 5s clamps to 90% of shorter neighbour (1.8)",
    approx(T.transitionOverlap(clip({ transitionIn: { type: "dissolve", durationSec: 5 } }), 2, 3), 1.8),
  );
  check(
    "dissolve 0.6 keeps 0.6",
    approx(T.transitionOverlap(clip({ transitionIn: { type: "dissolve", durationSec: 0.6 } }), 3.5, 1.25), 0.6),
  );
  check("wipe is an xfade type", T.isXfadeTransition("wipe") === true);
  check("fade is not an xfade type", T.isXfadeTransition("fade") === false);
  check("fadeInDuration 0.5", T.fadeInDuration(clip({ transitionIn: { type: "fade", durationSec: 0.5 } })) === 0.5);
  check("fadeInDuration 0 for dissolve", T.fadeInDuration(clip({ transitionIn: { type: "dissolve", durationSec: 0.5 } })) === 0);
}

console.log("overlap-aware clipStarts / totalDuration / transitionProgress (r3 test project)");
{
  // Mirrors kiru-r3-test.json: c1 3.5s @1x; c2 2.5s @2x = 1.25s, dissolve 0.6;
  // c3 2.5625s ramp 1->2x = 2.5625*ln2 = 1.776s, wipe 0.5; c4 5.0625s @0.5x = 10.125s, fade.
  const c1 = clip({ trimIn: 0.5, trimOut: 4 });
  const c2 = clip({ trimOut: 2.5, speed: 2, transitionIn: { type: "dissolve", durationSec: 0.6 } });
  const c3 = clip({
    trimIn: 2.5,
    trimOut: 5.0625,
    speedKeyframes: [skf(0, 1), skf(2.5625, 2)],
    transitionIn: { type: "wipe", durationSec: 0.5 },
  });
  const c4 = clip({ trimOut: 5.0625, speed: 0.5, transitionIn: { type: "fade", durationSec: 0.5 } });
  const clips = [c1, c2, c3, c4];
  const starts = T.clipStarts(clips);
  check("c1 starts at 0", approx(starts[0], 0));
  check("c2 starts at 3.5-0.6=2.9", approx(starts[1], 2.9), `got ${starts[1]}`);
  check("c3 starts at 4.15-0.5=3.65", approx(starts[2], 3.65), `got ${starts[2]}`);
  check("c4 starts at 5.4265 (fade overlaps 0)", approx(starts[3], 3.5 + (1.25 - 0.6) + (2.5625 * Math.LN2 - 0.5), 0.01), `got ${starts[3]}`);
  const total = T.totalDuration(clips);
  const want = 3.5 + (1.25 - 0.6) + (2.5625 * Math.LN2 - 0.5) + 10.125;
  check("total shortens by overlaps", approx(total, want, 0.01), `got ${total} want ${want}`);
  // Dissolve window is [2.9, 3.5], p 0->1; outside it, null.
  const w1 = T.transitionProgress(clips, 3.2);
  check("dissolve window mid: p=0.5", w1 !== null && w1.type === "dissolve" && approx(w1.p, 0.5), JSON.stringify(w1));
  check("before dissolve window: null", T.transitionProgress(clips, 2.8) === null);
  // Wipe window is [3.65, 4.15].
  const w2 = T.transitionProgress(clips, 3.9);
  check("wipe window mid: p=0.5", w2 !== null && w2.type === "wipe" && approx(w2.p, 0.5), JSON.stringify(w2));
  // Fade window is [starts[3], starts[3]+0.5] as a fade-in.
  const s4 = starts[3];
  const w3 = T.transitionProgress(clips, s4 + 0.25);
  check("fade window mid: p=0.5", w3 !== null && w3.type === "fade" && approx(w3.p, 0.5), JSON.stringify(w3));
  // clipAt during an overlap returns the OUTGOING clip (clip 1, index 0,
  // which ends at 3.5; clip 2 is the incoming one starting at 2.9).
  const at = T.clipAt(clips, 3.2);
  check("clipAt in dissolve window returns outgoing clip", at !== null && at.index === 0, JSON.stringify(at));
  const at2 = T.clipAt(clips, 4.5);
  check("clipAt after wipe window returns incoming clip", at2 !== null && at2.index === 2, JSON.stringify(at2));
}

console.log("splitPartLabel / audioOverlaps (round-3 fix #4 / #16)");
{
  // Two "Sunset tram" halves (same label + binId) + a different clip.
  const clips = [
    clip({ label: "Train station", binId: "b1" }),
    clip({ label: "Sunset tram", binId: "b2" }),
    clip({ label: "Sunset tram", binId: "b2" }),
    clip({ label: "Sakura bike ride", binId: "b3" }),
  ];
  check("single clip has no suffix", T.splitPartLabel(clips, 0) === "");
  check("split half 1 reads 1/2", T.splitPartLabel(clips, 1) === " 1/2", T.splitPartLabel(clips, 1));
  check("split half 2 reads 2/2", T.splitPartLabel(clips, 2) === " 2/2", T.splitPartLabel(clips, 2));
  check("different clip after a run has no suffix", T.splitPartLabel(clips, 3) === "");
  // Same label but different binId is NOT a split run.
  const clips2 = [clip({ label: "Sunset tram", binId: "b2" }), clip({ label: "Sunset tram", binId: "b9" })];
  check("same label, different bin: no suffix", T.splitPartLabel(clips2, 0) === "" && T.splitPartLabel(clips2, 1) === "");
  // Audio overlaps: a1 [0,3), a2 [2,5) overlap; a3 [6,8) does not.
  const ac = (id, start, duration) => ({ id, binId: "ab", src: "/tmp/a.mp3", label: id, start, duration, trimIn: 0, trimOut: duration, color: "#fff" });
  const aud = [ac("a1", 0, 3), ac("a2", 2, 3), ac("a3", 6, 2)];
  check("a1 overlaps a2 only", T.audioOverlaps(aud, "a1").map((x) => x.id).join(",") === "a1,a2");
  check("a2 overlaps both ways", T.audioOverlaps(aud, "a2").map((x) => x.id).join(",") === "a1,a2");
  check("a3 overlaps nothing else", T.audioOverlaps(aud, "a3").length === 1);
  check("unknown id overlaps nothing", T.audioOverlaps(aud, "nope").length === 0);
}

console.log("mapCuesToClips — round-4 fix #1 (speed-2 repro)");
{
  // 2x clip, 5s source -> 2.5s output. Whisper cues are SOURCE
  // seconds into the trimmed segment; they must land at half their
  // source time on the timeline — and the late cue must NOT drop.
  const c = clip({ id: "c1", trimOut: 5, speed: 2 });
  const cues = [
    { start: 1.0, end: 1.5, text: "one" },
    { start: 4.0, end: 4.5, text: "two" },
  ];
  const mapped = T.mapCuesToClips([c], 0, cues, "c1");
  check("speed-2: one clip returned", mapped.length === 1 && mapped[0].clipId === "c1", JSON.stringify(mapped));
  const mc = mapped[0]?.cues ?? [];
  check("speed-2: both cues kept (none dropped)", mc.length === 2, JSON.stringify(mc));
  check("speed-2: cue 1.0-1.5s lands at 0.5-0.75s", mc.length === 2 && approx(mc[0].start, 0.5) && approx(mc[0].end, 0.75), JSON.stringify(mc[0]));
  check("speed-2: cue 4.0-4.5s lands at 2.0-2.25s", mc.length === 2 && approx(mc[1].start, 2.0) && approx(mc[1].end, 2.25), JSON.stringify(mc[1]));
  // Preview reads the mapped (timeline) cues: the first cue shows
  // at 0.6s and NOT at 1.2s (where the old source-seconds bug put
  // it); the second shows at 2.1s.
  const withCues = [{ ...c, autoCaptions: mc }];
  const a1 = T.activeAutoCue(withCues, 0.6);
  check("preview: cue 1 active at 0.6s", a1 !== null && a1.cue.text === "one", JSON.stringify(a1));
  check("preview: no cue at 1.2s (old bug showed cue 1 there)", T.activeAutoCue(withCues, 1.2) === null);
  const a2 = T.activeAutoCue(withCues, 2.1);
  check("preview: cue 2 active at 2.1s", a2 !== null && a2.cue.text === "two", JSON.stringify(a2));
  // A cue entirely past the source end drops (source 5.5-6.0s on a
  // 5s clip has no output time left).
  const dropped = T.mapCuesToClips([c], 0, [{ start: 5.5, end: 6.0, text: "late" }], "c1");
  check("speed-2: cue past the source end drops", dropped.length === 0, JSON.stringify(dropped));
  // Timeline path unchanged: no sourceClipId means cues are already
  // timeline seconds (A1 audio / picked file).
  const c1x = clip({ id: "c1", trimOut: 5, speed: 1 });
  const tl = T.mapCuesToClips([c1x], 0, cues);
  check(
    "timeline path: 1x cue times pass through unchanged",
    tl.length === 1 && approx(tl[0].cues[0].start, 1.0) && approx(tl[0].cues[1].end, 4.5),
    JSON.stringify(tl),
  );
}

console.log("monitorClickToSource — round-4 fix #9 (transform mapping)");
{
  // The v1 test project's clip 1: 150% scale, pan keyframes +30 ->
  // -30 over 3s. At 1.5s the pan is ~0, so a source point at
  // x=0.65 maps to 0.5 + 1.5*(0.65-0.5) = 0.725 on screen — and the
  // inverse must bring 0.725 back to 0.65.
  const c = clip({
    trimOut: 5,
    scaleX: 150,
    scaleY: 150,
    keyframes: [
      { t: 0, x: 30, y: 0, easing: "smooth" },
      { t: 3, x: -30, y: 0, easing: "smooth" },
    ],
  });
  const content = { x: 0, y: 0, w: 1, h: 1 };
  const back = T.monitorClickToSource(c, 1.5, 0.725, 0.5, content);
  check("150% scale: screen 0.725 -> source 0.65", back !== null && approx(back.x, 0.65, 0.01) && approx(back.y, 0.5, 0.01), JSON.stringify(back));
  // Identity clip: click passes through unchanged.
  const plain = clip({ trimOut: 5 });
  const id = T.monitorClickToSource(plain, 0, 0.3, 0.7, content);
  check("identity: click passes through", id !== null && approx(id.x, 0.3) && approx(id.y, 0.7), JSON.stringify(id));
  // Click on a letterbox bar (content rect inset) is outside.
  const letter = T.monitorClickToSource(plain, 0, 0.5, 0.02, { x: 0, y: 0.1, w: 1, h: 0.8 });
  check("letterbox bar click -> null", letter === null, JSON.stringify(letter));
  // Pan only: +30% at t=0 shifts the picture right, so a screen
  // click at 0.8 is source 0.5 (0.8 - 0.3).
  const panned = T.monitorClickToSource(c, 0, 0.8, 0.5, content);
  check("pan +30%: screen 0.8 -> source 0.5", panned !== null && approx(panned.x, 0.5, 0.01), JSON.stringify(panned));
}

console.log("shouldEmitPlayhead — Round 4 Part B RAF throttle (30Hz)");
{
  // Same clip, same 30fps bucket: no emit (the ~60fps RAF would
  // otherwise re-render the whole App twice per video frame).
  check("same bucket: no emit", T.shouldEmitPlayhead(1.0, 1.01, "c1", "c1") === false);
  // Next video frame: emit.
  check("next frame: emit", T.shouldEmitPlayhead(1.0, 1.034, "c1", "c1") === true);
  // 30fps boundary: 0.999 -> 1.000 crosses into bucket 30.
  check("bucket boundary: emit", T.shouldEmitPlayhead(0.999, 1.0, "c1", "c1") === true);
  // Clip change always emits, even inside the same bucket (a cut
  // must never wait for the next 33ms bucket).
  check("clip change: emit", T.shouldEmitPlayhead(1.0, 1.005, "c1", "c2") === true);
  // Backwards (seek) inside the same bucket still emits — the tick
  // only runs while playing, but a cut/seek must not be swallowed.
  check("same clip, earlier bucket: emit", T.shouldEmitPlayhead(2.0, 1.5, "c1", "c1") === true);
}

console.log("splitClipAt — round 5 duration-preserving split");
{
  const a = clip({ id: "a", trimOut: 4 });
  const b = clip({ id: "b", trimOut: 4 });
  const plain = T.splitClipAt([a, b], 0, 2, "a1", "a2");
  check("plain split ok", plain.ok === true, JSON.stringify(plain));
  check("plain split preserves total exactly", plain.ok && approx(plain.totalAfter, plain.totalBefore, 1e-6),
    plain.ok ? `${plain.totalBefore} -> ${plain.totalAfter}` : "");
  check("plain split halves are contiguous", plain.ok && approx(plain.a.trimOut, plain.b.trimIn, 1e-6));
  const atStart = T.splitClipAt([a, b], 0, 0, "a1", "a2");
  check("split at boundary nudges inside", atStart.ok && atStart.nudged && approx(atStart.actualOffset, 2 / 30, 1e-9),
    JSON.stringify(atStart));
  check("boundary split preserves total", atStart.ok && approx(atStart.totalAfter, atStart.totalBefore, 1e-6));
  const atEnd = T.splitClipAt([a, b], 0, 4, "a1", "a2");
  check("split at end nudges inside", atEnd.ok && atEnd.nudged && approx(atEnd.actualOffset, 4 - 2 / 30, 1e-9));
  check("end split preserves total", atEnd.ok && approx(atEnd.totalAfter, atEnd.totalBefore, 1e-6));

  // Incoming xfade: splitting the incoming clip near its start must
  // nudge far enough in that the 0.6s overlap survives (0.6/0.9).
  const inc = clip({ id: "inc", trimOut: 4, transitionIn: { type: "dissolve", durationSec: 0.6 } });
  const inSplit = T.splitClipAt([a, inc], 1, 0.2, "i1", "i2");
  check("incoming xfade split nudges to ov/0.9", inSplit.ok && inSplit.nudged && approx(inSplit.actualOffset, 0.6 / 0.9, 1e-9),
    JSON.stringify(inSplit));
  check("incoming xfade split preserves total", inSplit.ok && approx(inSplit.totalAfter, inSplit.totalBefore, 1e-6),
    inSplit.ok ? `${inSplit.totalBefore} -> ${inSplit.totalAfter}` : "");
  check("transitionIn stays on first half only", inSplit.ok && !!inSplit.a.transitionIn && !inSplit.b.transitionIn);

  // Outgoing xfade: splitting the outgoing clip near its end.
  const outSplit = T.splitClipAt([a, inc], 0, 3.8, "o1", "o2");
  check("outgoing xfade split nudges back to dur-ov/0.9", outSplit.ok && outSplit.nudged && approx(outSplit.actualOffset, 4 - 0.6 / 0.9, 1e-9),
    JSON.stringify(outSplit));
  check("outgoing xfade split preserves total", outSplit.ok && approx(outSplit.totalAfter, outSplit.totalBefore, 1e-6),
    outSplit.ok ? `${outSplit.totalBefore} -> ${outSplit.totalAfter}` : "");

  // Impossible: overlap clamped by the clip itself leaves no room.
  const tiny = clip({ id: "tiny", trimOut: 1, transitionIn: { type: "dissolve", durationSec: 0.9 } });
  const refused = T.splitClipAt([a, tiny], 1, 0.5, "t1", "t2");
  check("impossible split refuses clearly", refused.ok === false && /Split blocked/.test(refused.reason),
    JSON.stringify(refused));

  // Speed ramp + motion + caption + auto cues partition.
  const rich = clip({
    id: "rich",
    trimOut: 5,
    speedKeyframes: [skf(0, 1), skf(5, 2)],
    keyframes: [
      { t: 0, x: 30, y: 0, easing: "smooth" },
      { t: 3, x: -30, y: 0, easing: "smooth" },
    ],
    captionText: "Hello caption",
    captionStart: 0.5,
    captionEnd: 3,
    captionAnim: "pop",
    autoCaptions: [
      { start: 0.2, end: 1.0, text: "before" },
      { start: 1.4, end: 2.2, text: "spanning" },
      { start: 2.6, end: 3.2, text: "after" },
    ],
    autoCaptionsVersion: 2,
    autoCaptionsStale: false,
    sfx: "hit",
  });
  const richSplit = T.splitClipAt([rich], 0, 1.7, "r1", "r2");
  check("speed-ramp split ok", richSplit.ok === true, JSON.stringify(richSplit));
  check("speed-ramp split preserves total within 1ms",
    richSplit.ok && Math.abs(richSplit.totalAfter - richSplit.totalBefore) < 0.001,
    richSplit.ok ? `${richSplit.totalBefore} -> ${richSplit.totalAfter}` : "");
  check("caption clipped to first half", richSplit.ok && richSplit.a.captionText === "Hello caption"
    && approx(richSplit.a.captionStart, 0.5) && approx(richSplit.a.captionEnd, 1.7));
  check("caption continues in second half without replaying anim", richSplit.ok
    && richSplit.b.captionText === "Hello caption" && approx(richSplit.b.captionStart, 0)
    && approx(richSplit.b.captionEnd, 1.3) && richSplit.b.captionAnim === "none");
  check("auto cues partitioned and shifted", richSplit.ok
    && richSplit.a.autoCaptions.length === 2 && approx(richSplit.a.autoCaptions[1].end, 1.7)
    && richSplit.b.autoCaptions.length === 2 && approx(richSplit.b.autoCaptions[0].start, 0)
    && approx(richSplit.b.autoCaptions[0].end, 0.5) && approx(richSplit.b.autoCaptions[1].start, 0.9),
    richSplit.ok ? JSON.stringify([richSplit.a.autoCaptions, richSplit.b.autoCaptions]) : "");
  check("cue version kept on both halves", richSplit.ok
    && richSplit.a.autoCaptionsVersion === 2 && richSplit.b.autoCaptionsVersion === 2
    && richSplit.a.autoCaptionsStale === false && richSplit.b.autoCaptionsStale === false);
  check("motion keyframes get a boundary keyframe", richSplit.ok
    && richSplit.a.keyframes.some((k) => approx(k.t, 1.7)) && richSplit.b.keyframes[0].t === 0
    && approx(richSplit.a.keyframes[richSplit.a.keyframes.length - 1].x, richSplit.b.keyframes[0].x));
  check("speed keyframes get a boundary keyframe", richSplit.ok
    && richSplit.b.speedKeyframes[0].t === 0
    && approx(richSplit.a.speedKeyframes[richSplit.a.speedKeyframes.length - 1].speed,
      richSplit.b.speedKeyframes[0].speed, 1e-9));
  check("sfx stays with first half", richSplit.ok && richSplit.a.sfx === "hit" && richSplit.b.sfx === "");

  // Caption entirely after the cut moves to the second half.
  const lateCap = clip({ id: "late", trimOut: 4, captionText: "Late", captionStart: 3, captionEnd: 3.8 });
  const lateSplit = T.splitClipAt([lateCap], 0, 2, "l1", "l2");
  check("late caption moves to second half shifted", lateSplit.ok && lateSplit.a.captionText === ""
    && lateSplit.b.captionText === "Late" && approx(lateSplit.b.captionStart, 1) && approx(lateSplit.b.captionEnd, 1.8));
}

console.log("deck decisions / contiguous joins / proxy-aware keys — round 5");
{
  const a = clip({ id: "a", trimIn: 0, trimOut: 2.5 });
  const b = clip({ id: "b", trimIn: 2.5, trimOut: 5 });
  const c = clip({ id: "c", trimIn: 0, trimOut: 5 });
  check("split halves are contiguous", T.isContiguousJoin(a, b) === true);
  check("same source restart is not contiguous", T.isContiguousJoin(a, c) === false);
  const keyA = T.deckReadyKey(a, "http://x/proxy-a.mp4");
  const keyB = T.deckReadyKey(b, "http://x/proxy-a.mp4");
  check("deck key includes resolved proxy URL", keyA.includes("proxy-a.mp4") && keyA !== keyB);
  check("contiguous join continues same decoder",
    T.decideDeckAction({ targetKey: keyB, activeKey: keyA, standbyKey: "", standbyReady: false, contiguous: true }) === "continue");
  check("ready standby swaps",
    T.decideDeckAction({ targetKey: keyB, activeKey: keyA, standbyKey: keyB, standbyReady: true, contiguous: false }) === "swap");
  check("unready standby falls back",
    T.decideDeckAction({ targetKey: keyB, activeKey: keyA, standbyKey: keyB, standbyReady: false, contiguous: false }) === "fallback");
  check("wrong standby clip falls back",
    T.decideDeckAction({ targetKey: keyB, activeKey: keyA, standbyKey: keyA, standbyReady: true, contiguous: false }) === "fallback");
}

{
  const inc = { deck: 1, clipId: "b", key: "k-b" };
  check("incoming ready only on matching deck/clip/key/position",
    T.incomingDeckReady({ incoming: inc, deck: 1, clipId: "b", key: "k-b", ready: true, currentTime: 2.01, wantTime: 2 }));
  check("incoming rejected when standby repurposed to another key",
    !T.incomingDeckReady({ incoming: inc, deck: 1, clipId: "b", key: "k-other", ready: true, currentTime: 2, wantTime: 2 }));
  check("incoming rejected on wrong deck",
    !T.incomingDeckReady({ incoming: inc, deck: 0, clipId: "b", key: "k-b", ready: true, currentTime: 2, wantTime: 2 }));
  check("incoming rejected when not ready or far from target",
    !T.incomingDeckReady({ incoming: inc, deck: 1, clipId: "b", key: "k-b", ready: false, currentTime: 2, wantTime: 2 })
    && !T.incomingDeckReady({ incoming: inc, deck: 1, clipId: "b", key: "k-b", ready: true, currentTime: 3, wantTime: 2 }));
  const pend = { deck: 1, clipId: "b", key: "k-b", token: 7 };
  check("pending swap current only for same token/clip/key",
    T.pendingSwapIsCurrent(pend, 7, "b", "k-b")
    && !T.pendingSwapIsCurrent(pend, 8, "b", "k-b")
    && !T.pendingSwapIsCurrent(pend, 7, "c", "k-b"));
  check("pending swap stale when seek target changes",
    T.pendingSwapStaleForTarget(pend, "a", "k-a")
    && !T.pendingSwapStaleForTarget(pend, "b", "k-b")
    && !T.pendingSwapStaleForTarget(null, "a", "k-a"));
}

console.log("playheadVisualSignature / emit policy — round 5 render reduction");
{
  const plain = [clip({ id: "p1", trimOut: 10 })];
  check("plain playback signature is constant",
    T.playheadVisualSignature(plain, 1.0) === T.playheadVisualSignature(plain, 5.0));
  const capped = [clip({ id: "p1", trimOut: 10, captionText: "Hi", captionStart: 2, captionEnd: 4 })];
  check("caption boundary changes signature",
    T.playheadVisualSignature(capped, 1.9) !== T.playheadVisualSignature(capped, 2.1));
  const typed = [clip({ id: "p1", trimOut: 10, captionText: "Hello world", captionStart: 0, captionEnd: 10, captionAnim: "typewriter" })];
  check("typewriter reveal changes signature",
    T.playheadVisualSignature(typed, 0.5) !== T.playheadVisualSignature(typed, 2.5));
  const xfade = [
    clip({ id: "x1", trimOut: 4 }),
    clip({ id: "x2", trimOut: 4, transitionIn: { type: "dissolve", durationSec: 0.6 } }),
  ];
  // Round 7: transition PROGRESS is direct-DOM (deck opacity),
  // so the signature is constant inside the window and only
  // changes entering/leaving it.
  check("transition progress does not change signature (direct DOM)",
    T.playheadVisualSignature(xfade, 3.5) === T.playheadVisualSignature(xfade, 3.7));
  check("entering transition window changes signature",
    T.playheadVisualSignature(xfade, 3.2) !== T.playheadVisualSignature(xfade, 3.5));
  const moving = [clip({
    id: "m1", trimOut: 4,
    keyframes: [{ t: 0, x: 30, y: 0, easing: "smooth" }, { t: 3, x: -30, y: 0, easing: "smooth" }],
  })];
  check("keyframed position does not change signature (direct DOM)",
    T.playheadVisualSignature(moving, 0.5) === T.playheadVisualSignature(moving, 1.5));
  // Simulate 3s of plain playback ticking at 60Hz: signature +
  // 250ms heartbeat emits ~12 times, not 180 (60Hz) or 90 (30Hz).
  let emits = 0;
  let lastSig = "";
  let lastAt = -1000;
  for (let i = 0; i <= 180; i++) {
    const t = i / 60;
    const sig = T.playheadVisualSignature(plain, t);
    if (T.shouldEmitPlayheadVisual(lastSig, sig, lastAt, i * (1000 / 60))) {
      emits++;
      lastSig = sig;
      lastAt = i * (1000 / 60);
    }
  }
  check("3s plain playback emits about 4Hz, not 30/60Hz", emits >= 11 && emits <= 14, `emits=${emits}`);
  // Keyframed pan + fade playback: same low emit rate (direct DOM
  // carries transform/opacity), simulated over the moving clip.
  let mEmits = 0;
  let mSig = "";
  let mAt = -1000;
  for (let i = 0; i <= 180; i++) {
    const t = (i / 60) % 3.9;
    const sig = T.playheadVisualSignature(moving, t);
    if (T.shouldEmitPlayheadVisual(mSig, sig, mAt, i * (1000 / 60))) {
      mEmits++;
      mSig = sig;
      mAt = i * (1000 / 60);
    }
  }
  check("3s keyframed playback emits about 4Hz, not 60Hz", mEmits >= 11 && mEmits <= 15, `emits=${mEmits}`);
}

console.log("ruler / trim / mask coverage / adaptive / export presets — round 5");
{
  check("ruler maps band fraction to time", approx(T.rulerTimeAt(300, 100, 400, 20), 10));
  check("ruler clamps left of band", T.rulerTimeAt(0, 100, 400, 20) === 0);
  check("ruler clamps right of band", T.rulerTimeAt(999, 100, 400, 20) === 20);
  check("trim needs >5px to arm", T.trimDragArmed(5) === false && T.trimDragArmed(6) === true && T.trimDragArmed(-6) === true);
  check("mask coverage from luminance", approx(T.maskCoverageFromLuminance([0, 255, 255, 0]), 0.5));
  check("near-empty mask warns", /near-empty/.test(T.maskCoverageWarning(0.005) ?? ""));
  check("near-full mask warns", /99%/.test(T.maskCoverageWarning(0.995) ?? ""));
  check("normal mask does not warn", T.maskCoverageWarning(0.4) === null);
  check("adaptive Low keeps pre-roll on", /pre-roll stays on/.test(T.adaptiveModeText("low"))
    && !/pre-roll off/.test(T.adaptiveModeText("low")));
  check("export default preset is 720p30", T.EXPORT_PRESETS[0].width === 1280
    && T.EXPORT_PRESETS[0].height === 720 && T.EXPORT_PRESETS[0].fps === 30);
  check("1080p presets labelled upscaled",
    T.EXPORT_PRESETS.filter((p) => p.width > 1280).every((p) => /upscaled/.test(p.label)));
}

console.log("draft buffer — round 5 caption typing simulation");
{
  // Fake scheduler: timers fire only when advanced manually.
  let now = 0;
  let seq = 0;
  const timers = new Map();
  const fake = {
    setTimeout: (fn, ms) => { const id = ++seq; timers.set(id, { fn, at: now + ms }); return id; },
    clearTimeout: (id) => timers.delete(id),
  };
  const advance = (ms) => {
    now += ms;
    for (const [id, t] of [...timers.entries()]) {
      if (t.at <= now) { timers.delete(id); t.fn(); }
    }
  };
  const commits = [];
  const buf = T.createDraftBuffer("", (v) => commits.push(v), 200, fake);
  // Rapid typing: 18 chars, 30ms apart — no commit mid-burst.
  const word = "JUDGE TEST CAPTION";
  for (let i = 1; i <= word.length; i++) {
    buf.set(word.slice(0, i));
    advance(30);
  }
  check("no commit during rapid typing burst", commits.length === 0, JSON.stringify(commits));
  advance(200);
  check("one debounced commit with full text, no dropped chars",
    commits.length === 1 && commits[0] === word, JSON.stringify(commits));
  // Flush on blur/Enter/unmount commits immediately, once.
  buf.set("second line");
  buf.flush();
  buf.dispose();
  check("flush commits once immediately", commits.length === 2 && commits[1] === "second line",
    JSON.stringify(commits));
  // Reset (identity change / Escape) drops the pending draft.
  buf.set("stale text");
  buf.reset("fresh clip caption");
  advance(500);
  check("reset drops pending draft, no stale commit", commits.length === 2, JSON.stringify(commits));
}

console.log("auto-caption version contract — round 5");
{
  const old = clip({ id: "old", autoCaptions: [{ start: 1, end: 1.5, text: "hi" }] });
  const normOld = T.normalizeAutoCaptionVersion(old);
  check("old cues marked stale, timing untouched", normOld.autoCaptionsStale === true
    && normOld.autoCaptions[0].start === 1 && normOld.autoCaptionsVersion === undefined);
  const v1 = clip({ id: "v1", autoCaptions: [{ start: 1, end: 1.5, text: "hi" }], autoCaptionsVersion: 1 });
  check("version 1 cues marked stale", T.normalizeAutoCaptionVersion(v1).autoCaptionsStale === true);
  const cur = clip({
    id: "cur", autoCaptions: [{ start: 0.5, end: 0.75, text: "hi" }],
    autoCaptionsVersion: 2, autoCaptionsStale: false,
  });
  check("version 2 cues not stale", T.normalizeAutoCaptionVersion(cur).autoCaptionsStale === false);
  const cleared = clip({ id: "clr", autoCaptions: [], autoCaptionsVersion: 2, autoCaptionsStale: true });
  const normCleared = T.normalizeAutoCaptionVersion(cleared);
  check("no cues clears version/stale", normCleared.autoCaptionsVersion === undefined
    && normCleared.autoCaptionsStale === undefined);
  // Loading a project (normalizeColors) applies the same rule.
  const proj = T.normalizeColors({ title: "t", fps: 30, width: 1280, height: 720, bin: [], clips: [old], audioClips: [] });
  check("project load marks old cues stale", proj.clips[0].autoCaptionsStale === true);
}

console.log("monitorClickToSource — round 5 crop/mask visibility");
{
  const content = { x: 0, y: 0, w: 1, h: 1 };
  const cropped = clip({ trimOut: 5, cropL: 25, cropR: 25 });
  check("click in cropped-away region -> null", T.monitorClickToSource(cropped, 0, 0.1, 0.5, content) === null);
  const inCrop = T.monitorClickToSource(cropped, 0, 0.5, 0.5, content);
  check("click inside crop maps through", inCrop !== null && approx(inCrop.x, 0.5));
  const masked = clip({ trimOut: 5, mask: { shape: "rect", x: 25, y: 25, w: 50, h: 50, feather: 0 } });
  check("click outside rect mask -> null", T.monitorClickToSource(masked, 0, 0.1, 0.5, content) === null);
  check("click inside rect mask maps through", T.monitorClickToSource(masked, 0, 0.5, 0.5, content) !== null);
  const circled = clip({ trimOut: 5, mask: { shape: "circle", x: 25, y: 25, w: 50, h: 50, feather: 0 } });
  check("click in circle-mask corner -> null", T.monitorClickToSource(circled, 0, 0.27, 0.27, content) === null);
  check("click in circle-mask centre maps through", T.monitorClickToSource(circled, 0, 0.5, 0.5, content) !== null);
}

console.log("split speed-ramp phase fidelity — round 6 (judge case)");
{
  // Round-5 Code judge: 8s clip, speed 0.25 -> 4 smooth, split at the
  // midpoint grew 7.818s -> 8.270s (+0.45s) because each half
  // restarted the easing. Phase slices must preserve total duration,
  // each half's duration, speed curve and source-time mapping <1ms.
  const judge = clip({
    id: "judge",
    trimOut: 8,
    speedKeyframes: [skf(0, 0.25, "smooth"), skf(8, 4, "smooth")],
  });
  const dur = T.clipDuration(judge);
  check("judge clip duration is 7.818s", approx(dur, 7.818005, 1e-6), `got ${dur}`);
  const r = T.splitClipAt([judge], 0, dur / 2, "ja", "jb");
  check("judge split ok", r.ok === true, JSON.stringify(r));
  check("judge split preserves total within 1ms",
    r.ok && Math.abs(r.totalAfter - r.totalBefore) < 0.001,
    r.ok ? `${r.totalBefore} -> ${r.totalAfter}` : "");
  check("judge first half lasts exactly to the cut",
    r.ok && Math.abs(T.clipDuration(r.a) - r.actualOffset) < 0.001,
    r.ok ? `${T.clipDuration(r.a)} vs ${r.actualOffset}` : "");
  check("judge second half lasts the remainder",
    r.ok && Math.abs(T.clipDuration(r.b) - (dur - r.actualOffset)) < 0.001,
    r.ok ? `${T.clipDuration(r.b)} vs ${dur - r.actualOffset}` : "");
  check("judge halves carry complementary phase slices",
    r.ok
      && r.a.speedKeyframes[0].easingPhaseStart === 0
      && r.a.speedKeyframes[0].easingPhaseEnd > 0
      && r.a.speedKeyframes[0].easingPhaseEnd < 1
      && r.b.speedKeyframes[0].easingPhaseStart === r.a.speedKeyframes[0].easingPhaseEnd
      && r.b.speedKeyframes[0].easingPhaseEnd === 1,
    r.ok ? JSON.stringify([r.a.speedKeyframes, r.b.speedKeyframes]) : "");
  if (r.ok) {
    const srcOff = r.a.trimOut - judge.trimIn;
    let maxSpeedErr = 0;
    let maxMapErr = 0;
    for (let i = 0; i <= 40; i++) {
      const x = (8 * i) / 40;
      const sp = x <= srcOff ? T.speedAt(r.a, x) : T.speedAt(r.b, x - srcOff);
      maxSpeedErr = Math.max(maxSpeedErr, Math.abs(sp - T.speedAt(judge, x)));
      const o = (dur * i) / 40;
      const mapped = o <= r.actualOffset
        ? T.sourceTimeForOutput(r.a, o)
        : srcOff + T.sourceTimeForOutput(r.b, o - r.actualOffset);
      maxMapErr = Math.max(maxMapErr, Math.abs(mapped - T.sourceTimeForOutput(judge, o)));
    }
    check("judge split speed curve is continuous everywhere", maxSpeedErr < 1e-9,
      `max speed err ${maxSpeedErr}`);
    check("judge split source-time mapping preserved within 1ms", maxMapErr < 0.001,
      `max mapping err ${maxMapErr}s`);
    // Phase fields survive a JSON round-trip (project save/load shape).
    const halves = JSON.parse(JSON.stringify([r.a, r.b]));
    check("judge halves survive JSON round-trip within 1ms",
      Math.abs(T.totalDuration(halves) - dur) < 0.001
        && halves[1].speedKeyframes[0].easingPhaseStart === r.b.speedKeyframes[0].easingPhaseStart);
    // Renormalised slices: editing an endpoint speed after the split
    // keeps the curve pinned to both endpoint speeds (no jump).
    const edited = {
      ...r.b,
      speedKeyframes: r.b.speedKeyframes.map((k, i) => (i === 0 ? { ...k, speed: 1 } : k)),
    };
    check("editing split endpoint speed stays continuous at both ends",
      T.speedAt(edited, 0) === 1 && T.speedAt(edited, 8 - srcOff) === 4);
    // Repeated splits compose phase slices.
    const r2 = T.splitClipAt([r.b], 0, T.clipDuration(r.b) / 2, "jb1", "jb2");
    check("repeated split of second half preserves total within 1ms",
      r2.ok && Math.abs(T.clipDuration(r.a) + r2.totalAfter - dur) < 0.001,
      r2.ok ? `${T.clipDuration(r.a) + r2.totalAfter} vs ${dur}` : JSON.stringify(r2));
    if (r2.ok) {
      const srcOff2 = srcOff + (r2.a.trimOut - r.b.trimIn);
      let maxErr2 = 0;
      for (let i = 0; i <= 20; i++) {
        const x = ((8 - srcOff2) * i) / 20;
        maxErr2 = Math.max(maxErr2,
          Math.abs(T.speedAt(r2.b, x) - T.speedAt(judge, srcOff2 + x)));
      }
      check("repeated split speed curve still matches original", maxErr2 < 1e-9,
        `max speed err ${maxErr2}`);
    }
  }
  // Splits nudged to the 2-frame minimum at either end of the ramp.
  for (const req of [0, dur]) {
    const edge = T.splitClipAt([judge], 0, req, "ea", "eb");
    check(`judge split at ${req === 0 ? "start" : "end"} nudges and preserves total`,
      edge.ok && edge.nudged && Math.abs(edge.totalAfter - edge.totalBefore) < 0.001,
      JSON.stringify(edge));
  }
}

console.log("split speed-ramp fidelity sweep — round 6 (easings x ranges x lengths)");
{
  const ranges = [[0.25, 4], [4, 0.25], [0.5, 2], [2, 0.5]];
  for (const easing of ["linear", "ease-in", "ease-out", "smooth", "fast-start", "slow-end"]) {
    let maxErr = 0;
    let worst = "";
    for (const [s0, s1] of ranges) {
      for (const len of [2, 8, 60]) {
        for (const frac of [0.25, 0.5, 0.75]) {
          const c = clip({ trimOut: len, speedKeyframes: [skf(0, s0, easing), skf(len, s1, easing)] });
          const res = T.splitClipAt([c], 0, T.clipDuration(c) * frac, "sa", "sb");
          const err = res.ok ? Math.abs(res.totalAfter - res.totalBefore) : Infinity;
          if (err > maxErr) {
            maxErr = err;
            worst = `${s0}->${s1} len=${len} frac=${frac}`;
          }
        }
      }
    }
    check(`${easing} splits preserve total within 1ms (36 cases)`, maxErr < 0.001,
      `max err ${maxErr}s at ${worst}`);
  }
  // The pre-fix worst integrator case: long ease-out ramp, late cut.
  const long = clip({ trimOut: 60, speedKeyframes: [skf(0, 4, "ease-out"), skf(60, 1, "ease-out")] });
  const longSplit = T.splitClipAt([long], 0, T.clipDuration(long) * 0.9, "la", "lb");
  check("60s ease-out ramp split at 90% preserves total within 1ms",
    longSplit.ok && Math.abs(longSplit.totalAfter - longSplit.totalBefore) < 0.001,
    longSplit.ok ? `${longSplit.totalBefore} -> ${longSplit.totalAfter}` : "");
  // Linear segments need no phase fields (a linear slice is linear).
  const lin = clip({ trimOut: 8, speedKeyframes: [skf(0, 0.25, "linear"), skf(8, 4, "linear")] });
  const linSplit = T.splitClipAt([lin], 0, T.clipDuration(lin) / 2, "na", "nb");
  check("linear split writes no phase fields and preserves total",
    linSplit.ok
      && linSplit.a.speedKeyframes[0].easingPhaseStart === undefined
      && linSplit.b.speedKeyframes[0].easingPhaseStart === undefined
      && Math.abs(linSplit.totalAfter - linSplit.totalBefore) < 0.001);
}

console.log("split speed-ramp boundaries — round 6");
{
  // Cut exactly on a speed keyframe: second half keeps that
  // keyframe's easing/phase verbatim, total preserved.
  const multi = clip({
    trimIn: 1,
    trimOut: 10,
    speedKeyframes: [skf(0, 0.25, "smooth"), skf(4, 2, "ease-in"), skf(9, 4, "smooth")],
  });
  const atKf = T.splitClipAt([multi], 0, T.outputTimeForSource(multi, 4), "ma", "mb");
  check("split exactly on a speed keyframe preserves total within 1ms",
    atKf.ok && Math.abs(atKf.totalAfter - atKf.totalBefore) < 0.001,
    atKf.ok ? `${atKf.totalBefore} -> ${atKf.totalAfter}` : "");
  check("exact-keyframe second half starts at that keyframe, no phase",
    atKf.ok && atKf.b.speedKeyframes[0].t === 0 && atKf.b.speedKeyframes[0].speed === 2
      && atKf.b.speedKeyframes[0].easing === "ease-in"
      && atKf.b.speedKeyframes[0].easingPhaseStart === undefined);
  // Cut inside the middle segment of a multi-segment ramp (trimIn != 0).
  const midSeg = T.splitClipAt([multi], 0, T.outputTimeForSource(multi, 6), "ma", "mb");
  check("multi-segment ramp split preserves total within 1ms",
    midSeg.ok && Math.abs(midSeg.totalAfter - midSeg.totalBefore) < 0.001,
    midSeg.ok ? `${midSeg.totalBefore} -> ${midSeg.totalAfter}` : "");
  if (midSeg.ok) {
    const srcOff = midSeg.a.trimOut - multi.trimIn;
    let maxSpeedErr = 0;
    for (let i = 0; i <= 40; i++) {
      const x = (9 * i) / 40;
      const sp = x <= srcOff ? T.speedAt(midSeg.a, x) : T.speedAt(midSeg.b, x - srcOff);
      maxSpeedErr = Math.max(maxSpeedErr, Math.abs(sp - T.speedAt(multi, x)));
    }
    check("multi-segment split speed curve matches original", maxSpeedErr < 1e-9,
      `max speed err ${maxSpeedErr}`);
  }
  // Cuts in the constant regions before the first / after the last
  // keyframe are already exact and stay that way.
  const held = clip({
    trimOut: 8,
    speedKeyframes: [skf(2, 0.5, "smooth"), skf(6, 2, "smooth")],
  });
  for (const srcCut of [1, 7]) {
    const res = T.splitClipAt([held], 0, T.outputTimeForSource(held, srcCut), "ha", "hb");
    check(`split in constant region (source ${srcCut}s) preserves total within 1ms`,
      res.ok && Math.abs(res.totalAfter - res.totalBefore) < 0.001,
      res.ok ? `${res.totalBefore} -> ${res.totalAfter}` : "");
  }
  // Output/source mapping round-trips on a ramp in both directions.
  let maxRt = 0;
  for (let i = 0; i <= 20; i++) {
    const x = (9 * i) / 20;
    maxRt = Math.max(maxRt,
      Math.abs(T.sourceTimeForOutput(multi, T.outputTimeForSource(multi, x)) - x));
    const o = (T.clipDuration(multi) * i) / 20;
    maxRt = Math.max(maxRt,
      Math.abs(T.outputTimeForSource(multi, T.sourceTimeForOutput(multi, o)) - o));
  }
  check("ramp output/source mapping round-trips within 1ms", maxRt < 0.001,
    `max round-trip err ${maxRt}s`);
}

console.log("speed phase validation / NaN / duplicates — round 6");
{
  check("absent phase fields mean full phase",
    T.speedEasingPhase(skf(0, 1, "smooth")).start === 0
      && T.speedEasingPhase(skf(0, 1, "smooth")).end === 1);
  const partial = T.speedEasingPhase({ ...skf(0, 1, "smooth"), easingPhaseStart: 0.5 });
  check("partial phase defaults the missing end to 1",
    partial.start === 0.5 && partial.end === 1);
  for (const bad of [
    { easingPhaseStart: 0.8, easingPhaseEnd: 0.2 },
    { easingPhaseStart: -0.1, easingPhaseEnd: 0.5 },
    { easingPhaseStart: 0.5, easingPhaseEnd: 1.5 },
    { easingPhaseStart: NaN, easingPhaseEnd: NaN },
  ]) {
    const p = T.speedEasingPhase({ ...skf(0, 1, "smooth"), ...bad });
    check(`invalid phase ${JSON.stringify(bad)} falls back to full`,
      p.start === 0 && p.end === 1);
  }
  // A clip carrying an invalid phase plays as full-phase and still
  // splits cleanly (the split writes valid slices).
  const badPhase = clip({
    trimOut: 8,
    speedKeyframes: [
      { ...skf(0, 0.25, "smooth"), easingPhaseStart: 0.8, easingPhaseEnd: 0.2 },
      skf(8, 4, "smooth"),
    ],
  });
  const fullPhase = clip({
    trimOut: 8,
    speedKeyframes: [skf(0, 0.25, "smooth"), skf(8, 4, "smooth")],
  });
  check("invalid phase clip plays as full-phase",
    approx(T.clipDuration(badPhase), T.clipDuration(fullPhase), 1e-9)
      && approx(T.speedAt(badPhase, 2), T.speedAt(fullPhase, 2), 1e-12));
  const badSplit = T.splitClipAt([badPhase], 0, T.clipDuration(badPhase) / 2, "ba", "bb");
  check("invalid phase clip splits within 1ms",
    badSplit.ok && Math.abs(badSplit.totalAfter - badSplit.totalBefore) < 0.001);
  // Duplicate keyframe times collapse to the last one (Rust parity).
  const dup = clip({
    trimOut: 8,
    speedKeyframes: [skf(0, 1, "smooth"), skf(4, 2, "smooth"), skf(4, 3, "ease-in"), skf(8, 4, "smooth")],
  });
  check("duplicate speed keyframe t collapses to last", T.speedAt(dup, 4) === 3,
    `got ${T.speedAt(dup, 4)}`);
  const dupSplit = T.splitClipAt([dup], 0, T.clipDuration(dup) / 2, "da", "db");
  check("duplicate-keyframe clip splits within 1ms",
    dupSplit.ok && Math.abs(dupSplit.totalAfter - dupSplit.totalBefore) < 0.001);
  // NaN / infinity handling is defined and finite.
  check("split refuses NaN offset", T.splitClipAt([fullPhase], 0, NaN, "x", "y").ok === false);
  check("split refuses infinite offset",
    T.splitClipAt([fullPhase], 0, Infinity, "x", "y").ok === false);
  check("speedAt NaN reads as offset 0", T.speedAt(fullPhase, NaN) === T.speedAt(fullPhase, 0));
  check("outputTimeForSource NaN/negative is 0",
    T.outputTimeForSource(fullPhase, NaN) === 0 && T.outputTimeForSource(fullPhase, -1) === 0);
  check("sourceTimeForOutput NaN is 0, infinity clamps to source length",
    T.sourceTimeForOutput(fullPhase, NaN) === 0
      && T.sourceTimeForOutput(fullPhase, Infinity) === 8
      && T.sourceTimeForOutput(fullPhase, 999) === 8);
  check("clipDuration with NaN trim is 0, not NaN",
    T.clipDuration(clip({ trimIn: NaN, trimOut: 8 })) === 0);
  const deadKfs = clip({
    trimOut: 4,
    speed: 2,
    speedKeyframes: [{ t: NaN, speed: 1, easing: "smooth" }],
  });
  const deadSplit = T.splitClipAt([deadKfs], 0, 1, "ka", "kb");
  check("all-invalid speed keyframes are dropped by split, total preserved",
    deadSplit.ok && deadSplit.a.speedKeyframes.length === 0
      && deadSplit.b.speedKeyframes.length === 0
      && Math.abs(deadSplit.totalAfter - deadSplit.totalBefore) < 0.001);
  // Old project JSON (no phase fields anywhere) is unchanged.
  const oldJson = JSON.parse(JSON.stringify(fullPhase));
  check("old JSON without phase fields loads with same duration",
    approx(T.clipDuration(oldJson), T.clipDuration(fullPhase), 1e-12));
}

console.log("shot presets — round 6");
{
  const base = clip({ trimIn: 1, trimOut: 5, captionText: "hi", captionStart: 0, captionEnd: 2, mask: { shape: "rect", x: 0, y: 0, w: 50, h: 50, feather: 0 }, volume: 0.5 });
  const pan = T.applyShotPreset(base, "pan");
  check("pan preset scales + keyframes, preserves trim/src/mask/audio",
    pan.scaleX === 120 && pan.keyframes.length === 2 && !("trimIn" in pan) && !("src" in pan) && !("mask" in pan) && !("volume" in pan));
  const beat = T.applyShotPreset(base, "beat");
  check("beat preset transition + caption pop clamped",
    beat.transitionIn.type === "zoom" && beat.captionAnim === "pop" && beat.captionEnd <= T.clipDuration(base));
  check("golden/moody presets only touch grade fields",
    T.applyShotPreset(base, "golden").filter === "WARM" && T.applyShotPreset(base, "moody").filter === "DARK");
  check("shot preset list is plain-language", T.SHOT_PRESETS.length === 6 && T.SHOT_PRESETS.every((x) => x.label && x.desc));
}


console.log("deck visual helpers — round 7 (xfade incoming position/opacity, swap hold, frame key)");
{
  // Xfade: clip1 4s, clip2 dissolve 0.6 -> starts[1]=3.4, window
  // [3.4, 4.0]. Incoming offset runs 0 -> 0.6 across the window.
  const clips = [
    clip({ id: "x1", trimOut: 4 }),
    clip({ id: "x2", trimOut: 4, transitionIn: { type: "dissolve", durationSec: 0.6 } }),
  ];
  const geom = T.timelineGeometry(clips);
  check("geometry starts/total match clipStarts/totalDuration",
    approx(geom.starts[1], 3.4) && approx(geom.total, T.totalDuration(clips))
    && approx(geom.starts[1], T.clipStarts(clips)[1]));
  check("incoming offset at window start is 0",
    approx(T.deckOffsetAt(geom.starts[1], geom.durations[1], 3.4), 0));
  check("incoming offset mid-window is half the overlap",
    approx(T.deckOffsetAt(geom.starts[1], geom.durations[1], 3.7), 0.3));
  check("incoming offset at window end is the full overlap",
    approx(T.deckOffsetAt(geom.starts[1], geom.durations[1], 4.0), 0.6));
  check("deck offset clamps outside the clip",
    T.deckOffsetAt(3.4, 4, 0) === 0 && T.deckOffsetAt(3.4, 4, 99) === 4);
  // Dissolve opacity: outgoing 1-p, incoming 1 underneath.
  check("dissolve outgoing opacity fades out",
    approx(T.deckOpacityFor({ hasClip: true, isActive: true, isIncoming: false, isTransIncoming: false, transType: "dissolve", transP: 0.25 }), 0.75));
  check("dissolve incoming opacity is 1 underneath",
    T.deckOpacityFor({ hasClip: true, isActive: false, isIncoming: true, isTransIncoming: true, transType: "dissolve", transP: 0.25 }) === 1);
  check("standby pre-roll opacity is 0",
    T.deckOpacityFor({ hasClip: true, isActive: false, isIncoming: false, isTransIncoming: false, transType: null, transP: 0 }) === 0);
  check("fade-to-black incoming opacity follows p",
    approx(T.deckOpacityFor({ hasClip: true, isActive: true, isIncoming: false, isTransIncoming: true, transType: "fade", transP: 0.4 }), 0.4));
  check("plain active deck opacity is 1, empty deck 0",
    T.deckOpacityFor({ hasClip: true, isActive: true, isIncoming: false, isTransIncoming: false, transType: null, transP: 0 }) === 1
    && T.deckOpacityFor({ hasClip: false, isActive: true, isIncoming: false, isTransIncoming: false, transType: null, transP: 0 }) === 0);
  // Swap hold decision.
  check("swap: xfade incoming needs no cover",
    T.swapHoldDecision({ wasIncoming: true, hasHold: false }) === "none");
  check("swap: captured hold covers the commit",
    T.swapHoldDecision({ wasIncoming: false, hasHold: true }) === "hold");
  check("swap: no hold keeps outgoing visible",
    T.swapHoldDecision({ wasIncoming: false, hasHold: false }) === "keep-outgoing");
  // Preview frame key: resolved path + frame-quantized time.
  check("hover and seek share a frame key at the same frame",
    T.previewFrameKey("/proxy/a.mp4", 1.001, 320) === T.previewFrameKey("/proxy/a.mp4", 1.0, 320));
  check("different resolved path is a different key",
    T.previewFrameKey("/proxy/a.mp4", 1.0, 320) !== T.previewFrameKey("/orig/a.mp4", 1.0, 320));
  check("preview frame time quantizes to 1/30",
    approx(T.previewFrameTime(1.001), 1) && approx(T.previewFrameTime(1.02), 31 / 30));
}

console.log("motion split phase continuity — round 7");
{
  const moving = clip({
    id: "mv",
    trimOut: 6,
    keyframes: [
      { t: 0, x: 30, y: -10, easing: "smooth" },
      { t: 6, x: -30, y: 10, easing: "smooth" },
    ],
  });
  const r = T.splitClipAt([moving], 0, 2.5, "mva", "mvb");
  check("motion split ok", r.ok === true, JSON.stringify(r));
  if (r.ok) {
    check("motion halves carry complementary phase slices",
      r.a.keyframes[0].easingPhaseStart === 0
      && approx(r.a.keyframes[0].easingPhaseEnd, 2.5 / 6, 1e-9)
      && r.b.keyframes[0].easingPhaseStart === r.a.keyframes[0].easingPhaseEnd
      && r.b.keyframes[0].easingPhaseEnd === 1,
      JSON.stringify([r.a.keyframes, r.b.keyframes]));
    let maxErr = 0;
    for (let i = 0; i <= 60; i++) {
      const t = (6 * i) / 60;
      const orig = T.animatedPos(moving, t);
      const half = t <= 2.5 ? T.animatedPos(r.a, t) : T.animatedPos(r.b, t - 2.5);
      maxErr = Math.max(maxErr, Math.abs(orig.x - half.x), Math.abs(orig.y - half.y));
    }
    check("joined motion halves match original curve", maxErr <= 0.011, `max err ${maxErr}%`);
    // Repeated split composes.
    const r2 = T.splitClipAt([r.b], 0, 1.75, "mvb1", "mvb2");
    check("repeated motion split ok", r2.ok === true);
    if (r2.ok) {
      let maxErr2 = 0;
      for (let i = 0; i <= 35; i++) {
        const t = (3.5 * i) / 35;
        const orig = T.animatedPos(moving, 2.5 + t);
        const half = t <= 1.75 ? T.animatedPos(r2.a, t) : T.animatedPos(r2.b, t - 1.75);
        maxErr2 = Math.max(maxErr2, Math.abs(orig.x - half.x), Math.abs(orig.y - half.y));
      }
      check("repeated motion split still matches original", maxErr2 <= 0.011, `max err ${maxErr2}%`);
    }
    // JSON round-trip keeps phase fields.
    const halves = JSON.parse(JSON.stringify([r.a, r.b]));
    check("motion phase survives JSON round-trip",
      halves[1].keyframes[0].easingPhaseStart === r.b.keyframes[0].easingPhaseStart
      && approx(T.animatedPos(halves[1], 1).x, T.animatedPos(r.b, 1).x, 1e-9));
  }
  // Every easing, split inside the segment.
  for (const easing of ["linear", "ease-in", "ease-out", "smooth", "fast-start", "slow-end", "custom"]) {
    const c = clip({
      trimOut: 4,
      keyframes: [
        { t: 0, x: -20, y: 0, easing, cx: 0.2, cy: 0.8 },
        { t: 4, x: 20, y: 5, easing, cx: 0.2, cy: 0.8 },
      ],
    });
    const res = T.splitClipAt([c], 0, 1.3, "ea", "eb");
    let maxErr = Infinity;
    if (res.ok) {
      maxErr = 0;
      for (let i = 0; i <= 40; i++) {
        const t = (4 * i) / 40;
        const orig = T.animatedPos(c, t);
        const half = t <= 1.3 ? T.animatedPos(res.a, t) : T.animatedPos(res.b, t - 1.3);
        maxErr = Math.max(maxErr, Math.abs(orig.x - half.x), Math.abs(orig.y - half.y));
      }
    }
    check(`${easing} motion split matches original curve`, res.ok && maxErr <= 0.011,
      `max err ${maxErr}%`);
  }
  // Invalid phase falls back to full phase; old JSON unchanged.
  check("invalid motion phase falls back to full",
    T.motionEasingPhase({ t: 0, x: 0, y: 0, easing: "smooth", easingPhaseStart: 0.9, easingPhaseEnd: 0.1 }).start === 0);
  const oldJson = JSON.parse(JSON.stringify(moving));
  check("old JSON without motion phase plays the same",
    approx(T.animatedPos(oldJson, 3).x, T.animatedPos(moving, 3).x, 1e-9));
}

console.log("draft buffer external conflict — round 7 (debounce bypass fix)");
{
  let now = 0;
  let seq = 0;
  const timers = new Map();
  const fake = {
    setTimeout: (fn, ms) => { const id = ++seq; timers.set(id, { fn, at: now + ms }); return id; },
    clearTimeout: (id) => timers.delete(id),
  };
  const advance = (ms) => {
    now += ms;
    for (const [id, t] of [...timers.entries()]) {
      if (t.at <= now) { timers.delete(id); t.fn(); }
    }
  };
  // TextInput wiring simulated: conflictRef + valueRef guard.
  const commits = [];
  let conflict = false;
  let externalValue = "base";
  let visible = "base";
  const buf = T.createDraftBuffer("base", (v) => commits.push(v), 200, fake, {
    shouldCommit: () => !conflict,
    onBlocked: () => { conflict = false; buf.reset(externalValue); visible = externalValue; },
  });
  buf.set("typed draft");
  visible = "typed draft";
  externalValue = "external edit";
  conflict = true; // external change while dirty
  advance(500); // debounce timer fires — must NOT commit over external
  check("debounced commit does not bypass the conflict guard",
    commits.length === 0 && visible === "external edit" && buf.value() === "external edit",
    JSON.stringify([commits, visible, buf.value()]));
  // Blur/Enter flush shares the same guard.
  buf.set("second draft");
  externalValue = "winner";
  conflict = true;
  buf.flush();
  check("explicit flush blocked by the same guard",
    commits.length === 0 && visible === "winner", JSON.stringify([commits, visible]));
  // Dispose (unmount) shares it too.
  buf.set("stale");
  externalValue = "final";
  conflict = true;
  buf.dispose();
  check("dispose blocked by the same guard",
    commits.length === 0 && visible === "final", JSON.stringify([commits, visible]));
  // No conflict: commits normally.
  buf.set("clean draft");
  advance(250);
  check("unguarded draft commits on debounce",
    commits.length === 1 && commits[0] === "clean draft", JSON.stringify(commits));
}

console.log("incomingDeckAction — round 7 xfade incoming fix");
{
  const base = { identityMatches: true, ready: true, loaded: true, preparing: false, seeking: false, currentTime: 2, wantTime: 2 };
  check("ready on-position plays", T.incomingDeckAction(base) === "play");
  check("ready within a frame plays",
    T.incomingDeckAction({ ...base, currentTime: 2.03 }) === "play");
  check("ready but drifted seeks",
    T.incomingDeckAction({ ...base, currentTime: 2.5 }) === "seek");
  check("preparing waits (no loadDeck re-call per tick)",
    T.incomingDeckAction({ ...base, ready: false, loaded: false, preparing: true }) === "wait");
  check("seeking waits",
    T.incomingDeckAction({ ...base, ready: false, seeking: true }) === "wait");
  check("wrong identity loads",
    T.incomingDeckAction({ ...base, identityMatches: false }) === "load");
  check("not loaded loads",
    T.incomingDeckAction({ ...base, ready: false, loaded: false }) === "load");
  check("mask caution band 1-10% only",
    /Only about 5% kept/.test(T.maskCoverageCaution(0.05) ?? "")
    && T.maskCoverageCaution(0.005) === null
    && T.maskCoverageCaution(0.5) === null
    && T.maskCoverageCaution(0.1) === null);
}

console.log("round 7 fix: keep-outgoing cover / standby window / corrective seek / proxy guard / basename");
{
  // Every swap supersedes the previous cover.
  check("swap with hold clears previous cover",
    T.nextKeepOutgoingCover("hold", 0, 7, "c1", "k1") === null);
  check("swap with no cover needed clears previous cover",
    T.nextKeepOutgoingCover("none", 0, 7, "c1", "k1") === null);
  const cover = T.nextKeepOutgoingCover("keep-outgoing", 0, 7, "c1", "k1");
  check("keep-outgoing swap creates bound cover",
    cover.deck === 0 && cover.token === 7 && cover.clipId === "c1" && cover.key === "k1");
  // Cover applies only to its exact deck/clip/key while non-active.
  check("cover applies to its standby deck",
    T.keepOutgoingApplies(cover, 0, 1, "c1", "k1") === true);
  check("cover never applies once its deck is active again",
    T.keepOutgoingApplies(cover, 0, 0, "c1", "k1") === false);
  check("cover does not apply after deck repurposed to another clip",
    T.keepOutgoingApplies(cover, 0, 1, "c2", "k2") === false);
  check("cover does not apply after proxy key change",
    T.keepOutgoingApplies(cover, 0, 1, "c1", "k1-proxy") === false);
  check("cover does not apply to the other deck or when cleared",
    T.keepOutgoingApplies(cover, 1, 0, "c1", "k1") === false
    && T.keepOutgoingApplies(null, 0, 1, "c1", "k1") === false);
  // Standby prepare window: inside 4s only (>=4s defers to tick).
  check("standby prepares inside 4s of cut",
    T.standbyWithinPrepareWindow(10, 6.1) === true
    && T.standbyWithinPrepareWindow(10, 9.9) === true);
  check("standby defers at or beyond 4s from cut",
    T.standbyWithinPrepareWindow(10, 6) === false
    && T.standbyWithinPrepareWindow(10, 0) === false);
  // Corrective seek: ending/failing its transition re-arms it.
  check("corrective seek re-arms when its transition ends",
    T.correctiveSeekKeyAfter("k1", "k1") === "");
  check("corrective seek guard survives another transition ending",
    T.correctiveSeekKeyAfter("k1", "k2") === "k1"
    && T.correctiveSeekKeyAfter("k1", null) === "k1");
  // Proxy refresh guard: quality + clip identity.
  const clips = [{ id: "a", src: "/a.mp4" }, { id: "b", src: "/b.mp4" }];
  check("proxy refresh applies for same clips and quality",
    T.proxyRefreshStillCurrent(clips, [...clips].reverse(), "480p", "480p") === true);
  check("proxy refresh blocked after quality change",
    T.proxyRefreshStillCurrent(clips, clips, "480p", "720p") === false);
  check("proxy refresh blocked after project replacement",
    T.proxyRefreshStillCurrent(clips, [{ id: "x", src: "/a.mp4" }, { id: "b", src: "/b.mp4" }], "480p", "480p") === false);
  check("proxy refresh blocked after clip added or removed",
    T.proxyRefreshStillCurrent(clips, [clips[0]], "480p", "480p") === false);
  check("proxy refresh applies at startup before project applied",
    T.proxyRefreshStillCurrent(clips, null, "480p", "480p") === true);
  // Status basename.
  check("basename strips unix and windows paths",
    T.pathBasename("/home/u/projects/my edit.json") === "my edit.json"
    && T.pathBasename("C:\\Users\\u\\edit.json") === "edit.json"
    && T.pathBasename("edit.json") === "edit.json"
    && T.pathBasename("/home/u/projects/") === "projects");
}

console.log("startup black-monitor regression: release target / hold clear / proxy suppression / hover");
{
  // Idle standby release: only ever the non-active deck, and
  // deferred while any cover/pending/incoming identity is live.
  check("release targets standby when active is 0",
    T.standbyReleaseTarget({ activeDeck: 0, keepOutgoingDeck: null, pendingDeck: null, incomingDeck: null }) === 1);
  check("release targets standby when active is 1",
    T.standbyReleaseTarget({ activeDeck: 1, keepOutgoingDeck: null, pendingDeck: null, incomingDeck: null }) === 0);
  check("release deferred while keep-outgoing cover is up",
    T.standbyReleaseTarget({ activeDeck: 1, keepOutgoingDeck: 0, pendingDeck: null, incomingDeck: null }) === null);
  check("release deferred while pending swap is live",
    T.standbyReleaseTarget({ activeDeck: 0, keepOutgoingDeck: null, pendingDeck: 1, incomingDeck: null }) === null);
  check("release deferred while xfade incoming is live",
    T.standbyReleaseTarget({ activeDeck: 0, keepOutgoingDeck: null, pendingDeck: null, incomingDeck: 1 }) === null);
  check("release deferred for invalid active deck",
    T.standbyReleaseTarget({ activeDeck: 2, keepOutgoingDeck: null, pendingDeck: null, incomingDeck: null }) === null);
  // Hold clear: presented + non-black, or playing; never on a
  // timeout over a black/unsampled paused deck.
  check("hold clears on presented non-black paused frame",
    T.holdClearDecision({ presented: true, nonBlack: true, playing: false }) === "clear");
  check("hold kept over presented black paused frame",
    T.holdClearDecision({ presented: true, nonBlack: false, playing: false }) === "keep");
  check("hold kept when paused frame cannot be sampled",
    T.holdClearDecision({ presented: true, nonBlack: null, playing: false }) === "keep");
  check("hold kept before any presented frame",
    T.holdClearDecision({ presented: false, nonBlack: true, playing: false }) === "keep"
    && T.holdClearDecision({ presented: false, nonBlack: true, playing: true }) === "keep");
  check("hold clears while playing even on black sample (fade)",
    T.holdClearDecision({ presented: true, nonBlack: false, playing: true }) === "clear");
  // Startup proxy suppression: holds during first load, not
  // only once ready; never while playing or for another clip.
  const sup = { suppressClipId: "t1", clipId: "t1", playing: false, ready: false, preparing: true, loadedUrl: "" };
  check("proxy swap suppressed while first load preparing",
    T.suppressProxySwapApplies(sup) === true);
  check("proxy swap suppressed once ready",
    T.suppressProxySwapApplies({ ...sup, ready: true, preparing: false, loadedUrl: "/orig.mp4" }) === true);
  check("proxy swap suppressed with loaded original",
    T.suppressProxySwapApplies({ ...sup, preparing: false, loadedUrl: "/orig.mp4" }) === true);
  check("no suppression for empty deck (loads proxy directly)",
    T.suppressProxySwapApplies({ ...sup, preparing: false }) === false);
  check("no suppression while playing or for another clip",
    T.suppressProxySwapApplies({ ...sup, playing: true }) === false
    && T.suppressProxySwapApplies({ ...sup, clipId: "t2a" }) === false
    && T.suppressProxySwapApplies({ ...sup, suppressClipId: null }) === false);
  // Hover popup: latest intent only, never during a drag.
  check("hover shows for latest token when not dragging",
    T.hoverPreviewShouldShow({ token: 3, currentToken: 3, dragging: false }) === true);
  check("hover fetch resolving after leave/drag-end is dropped",
    T.hoverPreviewShouldShow({ token: 3, currentToken: 4, dragging: false }) === false);
  check("hover never shows during ruler drag",
    T.hoverPreviewShouldShow({ token: 3, currentToken: 3, dragging: true }) === false);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
