import {
  JsonObject, KiruError, LIMITS, MAX_CUE_CHARS, applyEditPlan, clipDuration, hashJson,
  isNumber, isRecord, round3, timeRef, timelineGeometry, timelineSummary,
} from "./core.js";

export interface WordTiming { text: string; startSec: number; endSec: number; confidence?: number }
export interface Cue { cueId: string; startSec: number; endSec: number; text: string; words?: WordTiming[] }
export interface TranscriptOptions {
  offset?: number;
  limit?: number;
  includeText?: boolean;
  includeSignals?: boolean;
  includeWords?: boolean;
}

function normalizeWords(rawWords: unknown, cueStart: number, cueEnd: number): WordTiming[] | undefined {
  if (!Array.isArray(rawWords)) return undefined;
  const words: WordTiming[] = [];
  for (const raw of rawWords.slice(0, 500)) {
    if (!isRecord(raw)) continue;
    const text = String(raw.text ?? raw.word ?? "").trim();
    const startSec = raw.startSec ?? raw.start;
    const endSec = raw.endSec ?? raw.end;
    if (!text || !isNumber(startSec) || !isNumber(endSec)) continue;
    // Keep only timings that overlap the cue; clamp tiny provider overshoot.
    if (endSec <= cueStart || startSec >= cueEnd) continue;
    const start = Math.max(cueStart, startSec);
    const end = Math.min(cueEnd, endSec);
    if (end <= start) continue;
    words.push({
      text,
      startSec: round3(start),
      endSec: round3(end),
      ...(isNumber(raw.confidence) ? { confidence: raw.confidence } : {}),
    });
  }
  words.sort((a, b) => a.startSec - b.startSec);
  return words.length ? words : undefined;
}

function cueTimes(raw: JsonObject): [number, number] {
  const start = raw.startSec ?? raw.start;
  const end = raw.endSec ?? raw.end;
  if (!isNumber(start) || !isNumber(end) || start < 0 || end <= start) {
    throw new KiruError("Each transcript cue needs 0 <= startSec < endSec (or start/end) and text.");
  }
  return [start, end];
}

export function normalizeTranscript(input: unknown, project?: JsonObject): { cues: Cue[]; source: string } {
  let rawCues: unknown;
  let source = "supplied-transcript";
  if (input !== undefined && input !== null) {
    if (Array.isArray(input)) rawCues = input;
    else if (isRecord(input) && Array.isArray(input.cues)) rawCues = input.cues;
    else if (isRecord(input) && typeof input.text === "string" && input.text.trim()) {
      // Plain text without timings cannot support cut decisions; keep it as one
      // clearly-labelled untimed cue only if caller supplied a duration.
      const duration = input.durationSec;
      if (!isNumber(duration) || duration <= 0) throw new KiruError("Transcript text needs cues with startSec/endSec, or durationSec for a single untimed block. Timed cues are strongly preferred.");
      rawCues = [{ startSec: 0, endSec: duration, text: input.text }];
      source = "supplied-untimed-text";
    } else {
      throw new KiruError("transcript must be {cues:[{startSec,endSec,text}]} or an array of cues.");
    }
  } else if (project) {
    rawCues = deriveProjectCues(project);
    source = "project-captions";
  } else {
    rawCues = [];
    source = "none";
  }
  if (!Array.isArray(rawCues)) throw new KiruError("transcript cues must be an array.");
  if (rawCues.length > LIMITS.cues) throw new KiruError(`Transcript has ${rawCues.length} cues; remote limit is ${LIMITS.cues}.`);
  const cues = rawCues.map((raw: any, i: number) => {
    if (!isRecord(raw)) throw new KiruError(`transcript.cues[${i}] must be an object.`);
    const [startSec, endSec] = cueTimes(raw);
    const text = String(raw.text ?? "").trim();
    if (!text) throw new KiruError(`transcript.cues[${i}].text must be non-empty.`);
    if (text.length > 2000) throw new KiruError(`transcript.cues[${i}].text is too long; split it into timed cues.`);
    return {
      cueId: typeof raw.cueId === "string" && raw.cueId ? raw.cueId : typeof raw.id === "string" && raw.id ? raw.id : `cue-${i + 1}`,
      startSec: round3(startSec), endSec: round3(endSec), text,
      ...(() => { const words = normalizeWords(raw.words, startSec, endSec); return words ? { words } : {}; })(),
    };
  }).sort((a, b) => a.startSec - b.startSec);
  return { cues, source };
}

export function deriveProjectCues(project: JsonObject): JsonObject[] {
  const geom = timelineGeometry(project);
  const cues: JsonObject[] = [];
  (project.clips as JsonObject[]).forEach((clip, i) => {
    const clipStart = geom.starts[i];
    const auto = Array.isArray(clip.autoCaptions) ? clip.autoCaptions : [];
    if (auto.length) {
      auto.forEach((cue: any) => cues.push({
        cueId: `cue:${clip.id}:${hashJson([clip.id, cue.start, cue.end, cue.text ?? ""]).slice(0, 8)}`,
        startSec: round3(clipStart + Number(cue.start ?? 0)),
        endSec: round3(clipStart + Number(cue.end ?? 0)),
        text: String(cue.text ?? ""),
        clipId: clip.id,
      }));
    } else if (String(clip.captionText ?? "").trim()) {
      cues.push({
        cueId: `caption:${clip.id}`,
        startSec: round3(clipStart + Number(clip.captionStart ?? 0)),
        endSec: round3(clipStart + Number(clip.captionEnd ?? clipDuration(clip))),
        text: String(clip.captionText),
        clipId: clip.id,
      });
    }
  });
  return cues.filter((c) => c.text.trim() && c.endSec > c.startSec).sort((a, b) => a.startSec - b.startSec);
}

const FILLERS = ["um", "uh", "erm", "like", "you know", "sort of", "kind of", "basically", "actually"];

function normalizedPhrase(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
}
function contentWords(text: string): Set<string> {
  const stop = new Set(["the", "and", "that", "this", "with", "from", "have", "will", "your", "you", "are", "was", "were", "but", "not", "for", "what", "when", "then", "than", "into", "just", "because", "there", "their", "about", "would", "could", "should"]);
  return new Set(normalizedPhrase(text).split(" ").filter((w) => w.length >= 4 && !stop.has(w)));
}
function isHookCue(cue: Cue): boolean {
  return cue.text.includes("?") || /\b(why|how|never|secret|stop|watch|imagine|first|best|worst|\d+)\b/i.test(cue.text);
}

export function transcriptSignals(cues: Cue[]) {
  const pauses = [];
  for (let i = 1; i < cues.length; i++) {
    const gap = cues[i].startSec - cues[i - 1].endSec;
    if (gap >= 0.35) pauses.push({
      afterCueId: cues[i - 1].cueId, beforeCueId: cues[i].cueId,
      startSec: cues[i - 1].endSec, endSec: cues[i].startSec, durationSec: round3(gap),
      afterText: cues[i - 1].text, beforeText: cues[i].text,
    });
  }
  const fillerHits = cues.flatMap((cue) => {
    const lower = ` ${cue.text.toLowerCase()} `;
    return FILLERS.filter((f) => lower.includes(` ${f} `) || lower.includes(` ${f},`))
      .map((filler) => ({ cueId: cue.cueId, filler, startSec: cue.startSec, text: cue.text }));
  });
  const counts = new Map<string, number>();
  for (const cue of cues) {
    const key = normalizedPhrase(cue.text);
    if (key.length >= 12) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const repeatedPhrases = [...counts.entries()].filter(([, n]) => n > 1).map(([text, count]) => ({ text, count }));
  const hookCandidates = cues.filter(isHookCue)
    .map((cue) => ({ cueId: cue.cueId, startSec: cue.startSec, endSec: cue.endSec, text: cue.text }));
  const keywords = [...new Set(cues.flatMap((cue) => cue.text.toLowerCase().match(/[a-z][a-z-]{4,}/g) ?? []))]
    .filter((w) => !["there", "their", "about", "would", "could", "should", "because"].includes(w)).slice(0, 40);
  return { pauses, fillerHits, repeatedPhrases, hookCandidates, keywords };
}

/**
 * Deterministic editing evidence only. These are measurements and lexical
 * overlaps, not semantic judgments about whether an edit is good.
 */
export function editingEvidence(cues: Cue[], storyboard?: ReturnType<typeof normalizeStoryboard>, audio?: ReturnType<typeof normalizeAudioSignals>) {
  const signals = transcriptSignals(cues);
  const first = cues[0] ?? null;
  const last = cues[cues.length - 1] ?? null;
  const openingCues = cues.filter((cue) => cue.startSec < 3);
  const hookCandidates = signals.hookCandidates;
  const firstHook = hookCandidates[0] ?? null;

  const hookPayoffLinks = hookCandidates.slice(0, 12).map((hook) => {
    const hookWords = contentWords(hook.text);
    const later = cues.filter((cue) => cue.startSec > hook.endSec).map((cue) => {
      const overlap = [...contentWords(cue.text)].filter((w) => hookWords.has(w));
      return { cue, overlap };
    }).filter((item) => item.overlap.length > 0)
      .sort((a, b) => b.overlap.length - a.overlap.length || a.cue.startSec - b.cue.startSec)
      .slice(0, 3);
    return {
      hookCueId: hook.cueId,
      hookStartSec: hook.startSec,
      hookText: hook.text,
      possiblePayoffCues: later.map(({ cue, overlap }) => ({
        cueId: cue.cueId, startSec: cue.startSec, endSec: cue.endSec, text: cue.text,
        sharedContentWords: overlap.sort(),
      })),
      evidenceType: "lexical-overlap-only",
      semanticPayoff: null,
    };
  });

  const repeatedInformation = signals.repeatedPhrases.map((item) => ({
    ...item,
    cueIds: cues.filter((cue) => normalizedPhrase(cue.text) === item.text).map((cue) => cue.cueId),
    evidenceType: "exact-normalized-repeat",
  }));

  const unnecessaryPauseCandidates = signals.pauses
    .filter((pause) => pause.durationSec >= 0.7)
    .map((pause) => ({
      ...pause,
      suggestedKeepPaddingSec: 0.18,
      evidenceType: "measured-transcript-gap",
      semanticNecessity: null,
    }));

  const dialogueShotSync = storyboard ? cues.slice(0, 200).map((cue) => {
    const overlapping = (storyboard.shots as JsonObject[]).filter((shot) => shot.endSec > cue.startSec && shot.startSec < cue.endSec);
    return {
      cueId: cue.cueId,
      startSec: cue.startSec,
      endSec: cue.endSec,
      shotIds: overlapping.map((shot: JsonObject) => shot.shotId),
      crossesShotBoundary: overlapping.length > 1,
      startsNearShotBoundary: (storyboard.shots as JsonObject[]).some((shot) => Math.abs(shot.startSec - cue.startSec) <= 0.25),
    };
  }) : null;

  const visualContinuity = storyboard ? (storyboard.shots as JsonObject[]).slice(1).map((shot, i) => {
    const previous = (storyboard.shots as JsonObject[])[i];
    return {
      fromShotId: previous.shotId,
      toShotId: shot.shotId,
      atSec: shot.startSec,
      dominantColorBefore: previous.dominantColor,
      dominantColorAfter: shot.dominantColor,
      colorChanged: previous.dominantColor !== null && shot.dominantColor !== null
        ? previous.dominantColor !== shot.dominantColor
        : null,
      motionBefore: previous.motionAmount,
      motionAfter: shot.motionAmount,
      motionDelta: previous.motionAmount !== null && shot.motionAmount !== null
        ? round3(shot.motionAmount - previous.motionAmount)
        : null,
      evidenceType: "supplied-shot-metadata",
    };
  }) : null;

  const narrativeContinuity = cues.slice(1, 201).map((cue, i) => {
    const previous = cues[i];
    const overlap = [...contentWords(cue.text)].filter((w) => contentWords(previous.text).has(w));
    return {
      fromCueId: previous.cueId,
      toCueId: cue.cueId,
      gapSec: round3(cue.startSec - previous.endSec),
      sharedContentWords: overlap.sort(),
      evidenceType: "lexical-overlap-and-gap-only",
      semanticContinuity: null,
    };
  });

  return {
    kind: "deterministic-evidence-not-semantic-judgment",
    opening: {
      firstCueStartSec: first?.startSec ?? null,
      firstHookStartSec: firstHook?.startSec ?? null,
      hookWithinFirst3Sec: firstHook ? firstHook.startSec < 3 : false,
      openingCueIds: openingCues.map((cue) => cue.cueId),
      weakOpeningSignal: cues.length ? !openingCues.some(isHookCue) : null,
      note: "Lexical hook signal only; a strong visual opening may have no hook words.",
    },
    ending: {
      lastCueEndSec: last?.endSec ?? null,
      lastCueText: last?.text ?? null,
      endsWithSentencePunctuation: last ? /[.!?]$/.test(last.text.trim()) : null,
      weakEndingSignal: last ? !/[.!?]$/.test(last.text.trim()) : null,
      note: "Punctuation/completeness signal only; not a judgment of payoff quality.",
    },
    hookPayoffLinks,
    repeatedInformation,
    unnecessaryPauseCandidates,
    narrativeContinuity,
    dialogueShotSync,
    visualContinuity,
    hookAudit: hookAudit(cues, audio, storyboard),
    pacing: pacingAudit(cues, Math.max(0, ...cues.map((c) => c.endSec),
      ...((storyboard?.shots ?? []) as JsonObject[]).map((sh) => Number(sh.endSec) || 0)), storyboard),
    audioEvidence: audio ? {
      silenceGapCount: audio.silenceGaps.length,
      loudPeakCount: audio.loudPeaks.length,
      beatMarkerCount: audio.beatMarkersSec.length,
      source: audio.source,
    } : null,
    unknowns: [
      "semantic hook-to-payoff quality",
      "whether repetition is intentional emphasis",
      "whether a pause is dramatically necessary",
      "visual continuity beyond supplied shot metadata",
    ],
  };
}

export function transcriptResult(
  input: unknown,
  project?: JsonObject,
  offsetOrOptions: number | TranscriptOptions = 0,
  limitArg?: number,
) {
  const options: TranscriptOptions = typeof offsetOrOptions === "number"
    ? { offset: offsetOrOptions, limit: limitArg }
    : offsetOrOptions;
  const { cues, source } = normalizeTranscript(input, project);
  const safeOffset = Math.max(0, Math.trunc(options.offset ?? 0));
  const safeLimit = options.limit === undefined ? cues.length : Math.max(0, Math.trunc(options.limit));
  const page = cues.slice(safeOffset, safeOffset + safeLimit);
  const includeText = options.includeText ?? false;
  const includeSignals = options.includeSignals ?? false;
  const includeWords = options.includeWords ?? false;
  const result: JsonObject = {
    source,
    cueCount: cues.length,
    page: {
      offset: safeOffset,
      limit: safeLimit,
      returned: page.length,
      total: cues.length,
      nextOffset: safeOffset + page.length < cues.length ? safeOffset + page.length : null,
    },
    cues: page.map((cue) => {
      const { words, ...rest } = cue;
      return {
        ...rest,
        start: timeRef(cue.startSec, project?.fps),
        end: timeRef(cue.endSec, project?.fps),
        wordCount: words?.length ?? 0,
        ...(includeWords && words ? { words } : {}),
      };
    }),
    speakerLabels: null,
    note: source === "none"
      ? "No transcript was supplied and the project has no captions. Remote KIRU does not transcribe media; supply timed cues or use local KIRU Whisper."
      : "Speaker labels are null: no diarisation was supplied or run remotely.",
  };
  if (includeText) {
    result.text = page.map((cue) => `[${timeRef(cue.startSec, project?.fps).timecode}] ${cue.text}`).join("\n");
    result.textScope = "page";
  }
  if (includeSignals) {
    result.signals = transcriptSignals(page);
    result.signalsScope = "page";
  }
  return result;
}

export interface StoryboardOptions {
  detail?: "summary" | "standard" | "full";
  offset?: number;
  limit?: number;
  includeText?: boolean;
}

export function normalizeStoryboard(input: unknown, project?: JsonObject, cues: Cue[] = [], options: StoryboardOptions = {}) {
  const detail = options.detail ?? "standard";
  if (!["summary", "standard", "full"].includes(detail)) throw new KiruError("detail must be summary, standard, or full.");
  let rawShots: unknown;
  let source = "supplied-storyboard";
  if (input !== undefined && input !== null) {
    if (Array.isArray(input)) rawShots = input;
    else if (isRecord(input) && Array.isArray(input.shots)) rawShots = input.shots;
    else throw new KiruError("storyboard must be {shots:[{startSec,endSec,...}]} or an array of shots.");
  } else if (project) {
    const geom = timelineGeometry(project);
    rawShots = (project.clips as JsonObject[]).map((clip, i) => ({
      shotId: `shot:${clip.id}:001`, clipId: clip.id, binId: clip.binId, label: clip.label,
      startSec: geom.starts[i], endSec: geom.starts[i] + geom.durations[i],
      caption: clip.captionText ?? "",
      dominantColor: null, motionAmount: null, cameraMove: null, qualityFlags: [],
    }));
    source = "timeline-clips-not-scene-detection";
  } else {
    rawShots = [];
    source = "none";
  }
  if (!Array.isArray(rawShots)) throw new KiruError("storyboard shots must be an array.");
  if (rawShots.length > LIMITS.shots) throw new KiruError(`Storyboard has ${rawShots.length} shots; remote limit is ${LIMITS.shots}.`);
  const shots = rawShots.map((raw: any, i: number) => {
    if (!isRecord(raw)) throw new KiruError(`storyboard.shots[${i}] must be an object.`);
    const startSec = raw.startSec ?? raw.start;
    const endSec = raw.endSec ?? raw.end;
    if (!isNumber(startSec) || !isNumber(endSec) || startSec < 0 || endSec <= startSec) {
      throw new KiruError(`storyboard.shots[${i}] needs 0 <= startSec < endSec.`);
    }
    const overlapping = cues.filter((cue) => cue.endSec > startSec && cue.startSec < endSec);
    return {
      shotId: typeof raw.shotId === "string" && raw.shotId ? raw.shotId : typeof raw.id === "string" && raw.id ? raw.id : `shot-${i + 1}`,
      clipId: raw.clipId ?? null, binId: raw.binId ?? null, label: raw.label ?? null,
      startSec: round3(startSec), endSec: round3(endSec), durationSec: round3(endSec - startSec),
      start: timeRef(startSec, project?.fps), end: timeRef(endSec, project?.fps),
      transcript: typeof raw.transcript === "string" ? raw.transcript : overlapping.map((c) => c.text).join(" "),
      cueIds: overlapping.map((c) => c.cueId),
      caption: raw.caption ?? null,
      dominantColor: raw.dominantColor ?? raw.dominantColour ?? null,
      brightness: isNumber(raw.brightness) ? raw.brightness : null,
      contrast: isNumber(raw.contrast) ? raw.contrast : null,
      saturation: isNumber(raw.saturation) ? raw.saturation : null,
      motionAmount: isNumber(raw.motionAmount) ? raw.motionAmount : null,
      cameraMove: raw.cameraMove ?? null,
      qualityFlags: Array.isArray(raw.qualityFlags) ? raw.qualityFlags.slice(0, 20).map(String) : [],
      ocrText: typeof raw.ocrText === "string" ? raw.ocrText : null,
      objects: Array.isArray(raw.objects) ? raw.objects.slice(0, 50) : null,
      personPresent: typeof raw.personPresent === "boolean" ? raw.personPresent : null,
    };
  }).sort((a, b) => a.startSec - b.startSec);
  const offset = Math.max(0, Math.trunc(options.offset ?? 0));
  const limit = options.limit === undefined ? shots.length : Math.max(0, Math.trunc(options.limit));
  const page = shots.slice(offset, offset + limit);
  const visibleShots = page.map((shot) => {
    if (detail === "full") return shot;
    if (detail === "standard") {
      const { objects, ocrText, transcript, ...rest } = shot;
      return {
        ...rest,
        transcriptCueCount: shot.cueIds.length,
        hasOcrText: Boolean(ocrText),
        objectCount: Array.isArray(objects) ? objects.length : null,
      };
    }
    return {
      shotId: shot.shotId, clipId: shot.clipId, label: shot.label,
      startSec: shot.startSec, endSec: shot.endSec, durationSec: shot.durationSec,
      cueIds: shot.cueIds, caption: shot.caption,
      dominantColor: shot.dominantColor, motionAmount: shot.motionAmount,
      qualityFlags: shot.qualityFlags,
    };
  });
  const result: JsonObject = {
    source,
    detail,
    shotCount: shots.length,
    page: { offset, limit, returned: page.length, total: shots.length, nextOffset: offset + page.length < shots.length ? offset + page.length : null },
    shots: visibleShots,
    suggestedCutPointsSec: [...new Set(page.flatMap((s) => [s.startSec, s.endSec]))].sort((a, b) => a - b),
    note: source === "timeline-clips-not-scene-detection"
      ? "Derived from timeline clips only. This is not scene detection and colour/motion/camera fields are null because no media was analyzed remotely."
      : "Fields are only as trustworthy as the supplied storyboard; null means not measured/supplied.",
  };
  if (options.includeText) {
    result.text = page.map((s, i) => `${offset + i + 1}. [${s.shotId}] ${s.start.timecode}–${s.end.timecode} (${s.durationSec}s)${s.label ? ` ${s.label}` : ""}${s.transcript ? ` — ${s.transcript}` : ""}${s.dominantColor ? ` | colour ${s.dominantColor}` : ""}${s.motionAmount !== null ? ` | motion ${s.motionAmount}` : ""}`).join("\n");
    result.textScope = "page";
  }
  return result;
}

export function normalizeAudioSignals(input: unknown) {
  if (input === undefined || input === null) {
    return {
      source: "none", silenceGaps: [], loudPeaks: [], beatMarkersSec: [], bpm: null,
      note: "No audio signals supplied. Remote KIRU does not analyze media files; supply silence/peak/beat data or use local KIRU.",
    };
  }
  if (!isRecord(input)) throw new KiruError("audioSignals must be an object with silenceGaps, loudPeaks, and/or beatMarkersSec.");
  const gapsRaw = input.silenceGaps ?? [];
  const peaksRaw = input.loudPeaks ?? [];
  const beatsRaw = input.beatMarkersSec ?? input.beats ?? [];
  if (!Array.isArray(gapsRaw) || gapsRaw.length > 1000) throw new KiruError("audioSignals.silenceGaps must be an array of at most 1000 gaps.");
  if (!Array.isArray(peaksRaw) || peaksRaw.length > 1000) throw new KiruError("audioSignals.loudPeaks must be an array of at most 1000 peaks.");
  if (!Array.isArray(beatsRaw) || beatsRaw.length > 5000) throw new KiruError("audioSignals.beatMarkersSec must be an array of at most 5000 numbers.");
  const silenceGaps = gapsRaw.map((gap: any, i: number) => {
    if (!isRecord(gap)) throw new KiruError(`audioSignals.silenceGaps[${i}] must be an object.`);
    const startSec = gap.startSec ?? gap.start, endSec = gap.endSec ?? gap.end;
    if (!isNumber(startSec) || !isNumber(endSec) || startSec < 0 || endSec <= startSec) throw new KiruError(`audioSignals.silenceGaps[${i}] needs 0 <= startSec < endSec.`);
    return { startSec: round3(startSec), endSec: round3(endSec), durationSec: round3(endSec - startSec) };
  });
  const loudPeaks = peaksRaw.map((peak: any, i: number) => {
    const timeSec = isNumber(peak) ? peak : isRecord(peak) ? (peak.timeSec ?? peak.time ?? peak.startSec) : undefined;
    if (!isNumber(timeSec) || timeSec < 0) throw new KiruError(`audioSignals.loudPeaks[${i}] needs a non-negative timeSec.`);
    return { timeSec: round3(timeSec), ...(isRecord(peak) && isNumber(peak.dbfs) ? { dbfs: peak.dbfs } : {}) };
  });
  const beatMarkersSec = beatsRaw.map((beat: any, i: number) => {
    if (!isNumber(beat) || beat < 0) throw new KiruError(`audioSignals.beatMarkersSec[${i}] must be a non-negative number.`);
    return round3(beat);
  }).sort((a, b) => a - b);
  return {
    source: "supplied-audio-signals", silenceGaps, loudPeaks, beatMarkersSec,
    bpm: isNumber(input.bpm) ? input.bpm : null,
    meanDbfs: isNumber(input.meanDbfs) ? input.meanDbfs : null,
    peakDbfs: isNumber(input.peakDbfs) ? input.peakDbfs : null,
    note: "Supplied signals only; dBFS values are not LUFS.",
  };
}

export function understandingBundle(args: JsonObject, project: JsonObject) {
  const detail = args.detail ?? "summary"; // summary-by-default: token efficiency is defining
  if (!["summary", "standard", "full"].includes(detail)) throw new KiruError("detail must be summary, standard, or full.");
  const responseMode = args.responseMode ?? (detail === "full" ? "full" : "compact");
  if (!["compact", "full"].includes(responseMode)) throw new KiruError("responseMode must be compact or full.");
  const { cues } = normalizeTranscript(args.transcript, project);
  const transcriptLimit = detail === "summary" ? 20 : detail === "standard" ? 100 : undefined;
  const transcript = transcriptResult(args.transcript, project, {
    offset: args.transcriptOffset ?? 0,
    limit: args.transcriptLimit ?? transcriptLimit,
    includeText: args.includeTranscriptText ?? responseMode === "full",
    includeSignals: args.includeSignals ?? detail !== "summary",
    includeWords: args.includeWords ?? detail === "full",
  });
  const storyboard = normalizeStoryboard(args.storyboard, project, cues, {
    detail,
    offset: args.storyboardOffset ?? 0,
    limit: args.storyboardLimit ?? (detail === "summary" ? 20 : detail === "standard" ? 100 : undefined),
    includeText: args.includeStoryboardText ?? responseMode === "full",
  });
  const audio = normalizeAudioSignals(args.audioSignals);
  const timeline = timelineSummary(project, detail, 0, detail === "summary" ? 20 : detail === "standard" ? 100 : undefined, args.includeTimelineText ?? responseMode === "full");
  const evidence = editingEvidence(cues, normalizeStoryboard(args.storyboard, project, cues, { detail: "full" }), audio);
  const result: JsonObject = {
    environment: "clean-remote-stateless",
    detail,
    responseMode,
    timeline,
    transcript,
    storyboard,
    audio: detail === "summary"
      ? {
          source: audio.source,
          silenceGapCount: audio.silenceGaps.length,
          loudPeakCount: audio.loudPeaks.length,
          beatMarkerCount: audio.beatMarkersSec.length,
          bpm: audio.bpm,
          note: audio.note,
        }
      : audio,
    editingEvidence: detail === "summary"
      ? {
          kind: evidence.kind,
          opening: evidence.opening,
          ending: evidence.ending,
          hookAudit: evidence.hookAudit,
          pacing: evidence.pacing,
          repeatedInformation: evidence.repeatedInformation,
          unnecessaryPauseCandidates: evidence.unnecessaryPauseCandidates.slice(0, 20),
          unknowns: evidence.unknowns,
        }
      : detail === "standard"
        ? {
            ...evidence,
            hookPayoffLinks: evidence.hookPayoffLinks.slice(0, 5),
            unnecessaryPauseCandidates: evidence.unnecessaryPauseCandidates.slice(0, 20),
            narrativeContinuity: evidence.narrativeContinuity.slice(0, 50),
            dialogueShotSync: evidence.dialogueShotSync?.slice(0, 50) ?? null,
            visualContinuity: evidence.visualContinuity?.slice(0, 50) ?? null,
          }
        : evidence,
    suggestedCutPointsSec: [...new Set([
      ...storyboard.suggestedCutPointsSec,
      ...audio.silenceGaps.flatMap((g) => [g.startSec, g.endSec]),
      ...audio.beatMarkersSec,
    ])].sort((a, b) => a - b).slice(0, detail === "summary" ? 100 : 1000),
    limits: [
      "No media files are stored or analyzed on Vercel in this clean package.",
      "Transcript/storyboard/audio fields come from supplied data or project captions/clips; null means not measured.",
      "OCR, object detection, speaker labels, transcription, frame extraction, preview rendering, and video export require local KIRU.",
      "Editing evidence is deterministic measurement/lexical overlap, not semantic editing judgment.",
    ],
  };
  if (responseMode === "full") {
    result.nextSteps = [
      "Build one small edit plan with reasons.",
      "Call kiru_validate_edit_plan and read the diff.",
      "Call kiru_apply_edit_plan only after the diff matches the goal, then keep the returned stateToken.",
    ];
  }
  return result;
}

function timelineRangeToSelect(project: JsonObject, start: number, end: number) {
  const geom = timelineGeometry(project);
  const ranges: JsonObject[] = [];
  (project.clips as JsonObject[]).forEach((clip, i) => {
    const clipStart = geom.starts[i], clipEnd = clipStart + geom.durations[i];
    const lo = Math.max(start, clipStart), hi = Math.min(end, clipEnd);
    if (hi > lo + 0.03) ranges.push({ clipId: clip.id, startOffsetSec: round3(lo - clipStart), endOffsetSec: round3(hi - clipStart) });
  });
  return ranges;
}

export function suggestHighlights(args: JsonObject, project: JsonObject) {
  const { cues } = normalizeTranscript(args.transcript, project);
  const storyboard = normalizeStoryboard(args.storyboard, project, cues);
  const audio = normalizeAudioSignals(args.audioSignals);
  const maxItems = args.maxItems ?? 8;
  if (!Number.isInteger(maxItems) || maxItems < 1 || maxItems > 50) throw new KiruError("maxItems must be an integer from 1 to 50.");
  const hookStarts = new Set(transcriptSignals(cues).hookCandidates.map((h) => h.startSec));
  const groups: Cue[][] = [];
  let current: Cue[] = [];
  for (const cue of cues) {
    current.push(cue);
    const span = current[current.length - 1].endSec - current[0].startSec;
    if (/[.!?]$/.test(cue.text.trim()) || current.length >= 3 || span >= 8) { groups.push(current); current = []; }
  }
  if (current.length) groups.push(current);
  let candidates = groups.map((group) => {
    const startSec = group[0].startSec, endSec = group[group.length - 1].endSec;
    const text = group.map((c) => c.text.trim()).join(" ");
    let score = 0; const reasons: string[] = [];
    if (group.some((c) => hookStarts.has(c.startSec))) { score += 3; reasons.push("hook/question/number in transcript"); }
    if (audio.loudPeaks.some((p) => startSec <= p.timeSec && p.timeSec <= endSec)) { score += 1.5; reasons.push("supplied loud peak inside sentence"); }
    if ((storyboard.shots as JsonObject[]).some((s) => Math.abs(s.startSec - startSec) <= 0.75)) { score += 1; reasons.push("shot/clip boundary near sentence start"); }
    const duration = endSec - startSec;
    if (duration >= 1.2 && duration <= 8) { score += 0.5; reasons.push("usable short-form duration"); }
    if (/[.!?]$/.test(text)) { score += 0.5; reasons.push("sentence-complete"); }
    return {
      highlightId: `highlight-${hashJson(group.map((c) => c.cueId)).slice(0, 12)}`,
      startSec, endSec, start: timeRef(startSec, project.fps), end: timeRef(endSec, project.fps),
      text,
      heuristicScore: round3(score),
      score: round3(score),
      scoreMeaning: "deterministic ranking signal only; not measured human editing quality",
      evidence: reasons,
      reasons, cueIds: group.map((c) => c.cueId),
      selectRanges: timelineRangeToSelect(project, startSec, endSec),
    };
  }).filter((c) => c.score > 0);
  if (!candidates.length) {
    candidates = (storyboard.shots as JsonObject[]).map((shot) => ({
      highlightId: `highlight-${hashJson([shot.shotId]).slice(0, 12)}`,
      startSec: shot.startSec, endSec: shot.endSec, start: shot.start, end: shot.end,
      text: shot.transcript || shot.caption || shot.label || "",
      heuristicScore: round3(1 + (shot.motionAmount ?? 0) * 5),
      score: round3(1 + (shot.motionAmount ?? 0) * 5),
      scoreMeaning: "deterministic ranking signal only; not measured human editing quality",
      evidence: ["shot/clip boundary", shot.motionAmount === null ? "motion not supplied" : `supplied motion ${shot.motionAmount}`],
      reasons: ["shot/clip boundary", shot.motionAmount === null ? "motion not supplied" : `supplied motion ${shot.motionAmount}`],
      cueIds: shot.cueIds,
      selectRanges: timelineRangeToSelect(project, shot.startSec, shot.endSec),
    }));
  }
  candidates.sort((a, b) => b.score - a.score);
  return {
    highlights: candidates.slice(0, maxItems),
    method: "Deterministic supplied-transcript hook + supplied loudness + shot/clip boundary scoring; no semantic model and no media analysis.",
    evidence: (() => {
      const full = editingEvidence(cues, storyboard, audio);
      return args.responseMode === "full" ? full : {
        kind: full.kind, hookAudit: full.hookAudit, pacing: full.pacing,
        opening: full.opening, ending: full.ending, unknowns: full.unknowns,
        note: "Compact evidence; responseMode=full for hook-payoff/continuity detail.",
      };
    })(),
    punchInPlan: candidates.length
      ? punchInPlan(project, candidates[0].startSec, 118,
          "Punch-in on top highlight start") : null,
    transcriptSource: cues.length ? "supplied-or-project-captions" : "none",
  };
}

export function suggestBeatCuts(args: JsonObject, project: JsonObject) {
  const mode = args.mode ?? "accents";
  if (!["accents", "cuts", "both"].includes(mode)) throw new KiruError("mode must be accents, cuts, or both.");
  const audio = normalizeAudioSignals(args.audioSignals);
  const beats = [...new Set(audio.beatMarkersSec)].sort((a, b) => a - b);
  const { cues } = normalizeTranscript(args.transcript, project);
  const geom = timelineGeometry(project);
  const accentOperations: JsonObject[] = [];
  const cutSuggestions: JsonObject[] = [];
  const speechAt = (timeSec: number) => cues.find((cue) => cue.startSec < timeSec && timeSec < cue.endSec) ?? null;

  const suggestions = beats.map((beat) => {
    let nearest: JsonObject | null = null;
    let nearestIndex = -1;
    let nearestDelta: number | null = null;
    (project.clips as JsonObject[]).forEach((clip, i) => {
      if (i === 0) return;
      const delta = Math.abs(geom.starts[i] - beat);
      if (nearestDelta === null || delta < nearestDelta) { nearestDelta = delta; nearest = clip; nearestIndex = i; }
    });

    const containingIndex = (project.clips as JsonObject[]).findIndex((clip, i) => {
      const start = geom.starts[i], end = start + geom.durations[i];
      return beat > start + 0.25 && beat < end - 0.25;
    });
    const speech = speechAt(beat);
    const safeForCut = containingIndex >= 0 && !speech;
    const accentEligible = Boolean(
      nearestIndex >= 0 && nearestDelta !== null && nearestDelta <= 0.35 &&
      !accentOperations.some((op) => op.clipId === (project.clips as JsonObject[])[nearestIndex].id),
    );

    if ((mode === "accents" || mode === "both") && accentEligible) {
      accentOperations.push({
        op: "apply_shot_look",
        clipId: (project.clips as JsonObject[])[nearestIndex].id,
        look: "beat",
        reason: `Existing clip start is ${(nearestDelta ?? 0).toFixed(2)}s from supplied beat at ${beat.toFixed(2)}s; accent only, no cut moved.`,
      });
    }

    let cutSuggestion: JsonObject | null = null;
    if (mode === "cuts" || mode === "both") {
      if (safeForCut) {
        const clip = (project.clips as JsonObject[])[containingIndex];
        cutSuggestion = {
          timeSec: beat,
          clipId: clip.id,
          offsetSec: round3(beat - geom.starts[containingIndex]),
          operation: {
            op: "split_clip",
            clipId: clip.id,
            offsetSec: round3(beat - geom.starts[containingIndex]),
            reason: `Beat-aligned split at ${beat.toFixed(2)}s; no transcript speech crosses this point.`,
          },
          speechSafe: true,
          note: "Suggestion only. Applying multiple splits needs offsets recalculated after each split, so no combined cut plan is returned.",
        };
        cutSuggestions.push(cutSuggestion);
      } else {
        cutSuggestion = {
          timeSec: beat,
          speechSafe: false,
          blockedReason: speech
            ? `Beat falls inside transcript cue ${speech.cueId} (${speech.startSec}–${speech.endSec}s); cut would interrupt speech.`
            : "Beat is not at least 0.25s inside a clip, so a split would create a tiny fragment or duplicate an existing boundary.",
          blockingCueId: speech?.cueId ?? null,
        };
      }
    }

    return {
      timeSec: beat,
      time: timeRef(beat, project.fps),
      nearestClipId: (nearest as JsonObject | null)?.id ?? null,
      nearestClipIndex: nearestIndex >= 0 ? nearestIndex : null,
      nearestClipStartDeltaSec: nearestDelta === null ? null : round3(nearestDelta),
      accentEligible,
      speechCueId: speech?.cueId ?? null,
      cutSuggestion,
      reason: "Supplied audio onset/beat marker.",
    };
  });

  const accentPlan = accentOperations.length ? {
    title: "Beat accents",
    rationale: "Apply beat look only where an existing clip start is already near a supplied onset. This does not create or move cuts.",
    operations: accentOperations,
  } : null;

  const chained = (mode === "cuts" || mode === "both")
    ? beatCutPlanOps(project, cutSuggestions.map((c) => ({ clipId: c.clipId, timeSec: c.timeSec })))
    : { operations: [], skippedBeats: [] };
  const cutPlan = chained.operations.length ? {
    title: "Beat-locked cuts",
    rationale: "Speech-checked splits chained with explicit ids so offsets stay correct after each split.",
    operations: chained.operations,
  } : null;
  return {
    mode,
    beatMarkersSec: beats,
    suggestions,
    accentPlan,
    // Backwards-compatible alias: this plan has always contained accents,
    // not genuine cuts. New callers should use accentPlan/cutSuggestions.
    plan: accentPlan,
    cutSuggestions,
    cutPlan,
    skippedBeats: chained.skippedBeats,
    cutPlanDryRun: cutPlan ? applyEditPlan(project, cutPlan, args.responseMode ?? "compact").info : null,
    dryRun: accentPlan ? applyEditPlan(project, accentPlan, args.responseMode ?? "compact").info : null,
    note: beats.length
      ? "Beat accents preserve existing timing. cutPlan chains speech-checked beat splits into one applyable plan; no cut is forced through speech."
      : "No beat markers were supplied, so no beat plan was invented. Supply audioSignals.beatMarkersSec or use local KIRU audio analysis.",
  };
}

export function tightenPausesPlan(args: JsonObject, project: JsonObject) {
  const minPause = args.minPauseSec ?? 0.7;
  const padding = args.paddingSec ?? 0.18;
  const targetGap = args.targetGapSec ?? null;
  const removeFillers = args.removeFillers ?? false;
  if (!isNumber(minPause) || minPause < 0.2 || minPause > 10) throw new KiruError("minPauseSec must be from 0.2 to 10.");
  if (!isNumber(padding) || padding < 0 || padding > 2) throw new KiruError("paddingSec must be from 0 to 2.");
  if (targetGap !== null && (!isNumber(targetGap) || targetGap < 0 || targetGap > 2)) throw new KiruError("targetGapSec must be from 0 to 2.");
  if (typeof removeFillers !== "boolean") throw new KiruError("removeFillers must be true or false.");
  const { cues, source } = normalizeTranscript(args.transcript, project);
  if (cues.length < 2) return { removedPauses: [], plan: null, safe: true, transcriptSource: source, note: "Fewer than two timed cues; nothing to tighten." };
  const total = timelineGeometry(project).total;
  const audio = normalizeAudioSignals(args.audioSignals);
  const dead = deadAirRanges(cues, {
    totalSec: total, minPause, padding, targetGap, removeFillers,
    silenceGaps: args.audioSignals ? audio.silenceGaps : null,
  });
  if (!dead.removed.length) return { removedPauses: [], plan: null, safe: true, transcriptSource: source, note: `No pause reached ${minPause.toFixed(2)}s${removeFillers ? " and no cuttable filler found" : ""}.` };
  if ((project.audioClips as JsonObject[]).length && (project.clips as JsonObject[]).length) {
    return {
      removedPauses: dead.removed, plan: null, safe: false, transcriptSource: source,
      warning: "Separate A1 audio exists over video. Removing internal pauses from only one track would desync picture and voice, so no unsafe plan was built.",
    };
  }
  const ranges = dead.keepRangesSec.flatMap((r) => timelineRangeToSelect(project, r.startSec, r.endSec));
  if (!ranges.length) throw new KiruError("No keep-ranges could be mapped onto video clips. Check transcript times against the timeline.");
  const plan = {
    title: "Tighten pauses",
    rationale: `Shorten ${dead.removed.length} dead-air/filler ranges (${dead.removedSec}s removed)${targetGap !== null ? `, gaps shortened to ${targetGap}s` : `, keeping ${padding.toFixed(2)}s padding`}.`,
    operations: [{ op: "select_ranges", ranges, clearAudio: false, reason: "Keep speech ranges; remove measured dead air." }],
  };
  return {
    removedPauses: dead.removed, removedSec: dead.removedSec,
    keepRangesSec: dead.keepRangesSec, fillerTimingNote: dead.fillerTimingNote,
    plan, safe: true, transcriptSource: source,
    dryRun: applyEditPlan(project, plan, args.responseMode ?? "compact").info,
  };
}

function chunkTimedWords(words: { text: string; startSec: number; endSec: number }[]) {
  const chunks: { startSec: number; endSec: number; text: string }[] = [];
  let current: typeof words = [];
  const flush = () => {
    if (!current.length) return;
    chunks.push({
      startSec: current[0].startSec,
      endSec: current[current.length - 1].endSec,
      text: current.map((w) => w.text).join(" "),
    });
    current = [];
  };
  for (const word of words) {
    if (word.text.length > MAX_CUE_CHARS) {
      flush();
      const pieces = Math.ceil(word.text.length / MAX_CUE_CHARS);
      for (let i = 0; i < pieces; i++) {
        chunks.push({
          startSec: word.startSec + (word.endSec - word.startSec) * i / pieces,
          endSec: word.startSec + (word.endSec - word.startSec) * (i + 1) / pieces,
          text: word.text.slice(i * MAX_CUE_CHARS, (i + 1) * MAX_CUE_CHARS),
        });
      }
      continue;
    }
    const candidate = [...current, word].map((w) => w.text).join(" ");
    if (current.length && candidate.length > MAX_CUE_CHARS) flush();
    current.push(word);
  }
  flush();
  return chunks;
}

function estimatedWordsForCue(cue: Cue) {
  const words = cue.text.trim().split(/\s+/).filter(Boolean);
  const weights = words.map((word) => Math.max(1, word.length));
  const totalWeight = weights.reduce((sum, n) => sum + n, 0) || 1;
  let cursor = cue.startSec;
  return words.map((text, i) => {
    const duration = (cue.endSec - cue.startSec) * weights[i] / totalWeight;
    const word = { text, startSec: cursor, endSec: i === words.length - 1 ? cue.endSec : cursor + duration };
    cursor = word.endSec;
    return word;
  });
}

export function addCaptionsPlan(args: JsonObject, project: JsonObject) {
  if (args.transcript === undefined) throw new KiruError("Remote add-captions needs supplied timed transcript cues. It does not run Whisper; use local KIRU for transcription.");
  const { cues } = normalizeTranscript(args.transcript, project);
  if (!cues.length) throw new KiruError("Supplied transcript has no cues.");
  const geom = timelineGeometry(project);
  const byClip = new Map<string, JsonObject[]>((project.clips as JsonObject[]).map((c) => [c.id, []]));
  const unassignedCues: JsonObject[] = [];
  const uncertainCues: JsonObject[] = [];
  const partitionedCues: JsonObject[] = [];

  for (const cue of cues) {
    const hasWordTimings = Boolean(cue.words?.length);
    const timedWords = hasWordTimings ? cue.words! : estimatedWordsForCue(cue);
    const assignments: JsonObject[] = [];
    const unassignedWords: string[] = [];

    for (const word of timedWords) {
      // A word can itself cross a boundary. Split its display interval at
      // clip boundaries while keeping the word text in the segment that
      // contains the word midpoint; timing coverage is still reported.
      const midpoint = (word.startSec + word.endSec) / 2;
      let assignedIndex = -1;
      (project.clips as JsonObject[]).forEach((clip, i) => {
        const start = geom.starts[i], end = start + geom.durations[i];
        if ((start <= midpoint && midpoint < end) || (i === project.clips.length - 1 && start <= midpoint && midpoint <= end)) {
          assignedIndex = i;
        }
      });
      if (assignedIndex < 0) {
        unassignedWords.push(word.text);
        continue;
      }
      const clipStart = geom.starts[assignedIndex];
      const clipEnd = clipStart + geom.durations[assignedIndex];
      const localStart = Math.max(0, word.startSec - clipStart);
      const localEnd = Math.min(geom.durations[assignedIndex], word.endSec - clipStart);
      if (localEnd <= localStart) {
        unassignedWords.push(word.text);
        continue;
      }
      assignments.push({
        clipId: (project.clips as JsonObject[])[assignedIndex].id,
        text: word.text,
        startSec: clipStart + localStart,
        endSec: clipStart + localEnd,
        localStartSec: localStart,
        localEndSec: localEnd,
        clippedAtBoundary: word.startSec < clipStart || word.endSec > clipEnd,
      });
    }

    if (!assignments.length) {
      unassignedCues.push({ ...cue, reason: "No part of the cue overlaps a timeline clip." });
      continue;
    }

    const clipIds = [...new Set(assignments.map((a) => a.clipId))];
    const crossesBoundary = clipIds.length > 1 || cue.startSec < geom.starts[0] || cue.endSec > geom.total;
    if (crossesBoundary || unassignedWords.length || assignments.some((a) => a.clippedAtBoundary)) {
      partitionedCues.push({
        cueId: cue.cueId,
        startSec: cue.startSec,
        endSec: cue.endSec,
        clipIds,
        timingSource: hasWordTimings ? "word-timestamps" : "estimated-from-cue-text",
        unassignedWords,
      });
    }
    if (!hasWordTimings && crossesBoundary) {
      uncertainCues.push({
        cueId: cue.cueId,
        startSec: cue.startSec,
        endSec: cue.endSec,
        text: cue.text,
        reason: "Cue crosses a clip boundary without word timestamps; word placement was estimated proportionally from text length.",
      });
    }
    if (unassignedWords.length) {
      uncertainCues.push({
        cueId: cue.cueId,
        startSec: cue.startSec,
        endSec: cue.endSec,
        text: cue.text,
        unassignedWords,
        reason: "Some words fall outside timeline clips and were not placed; they are reported instead of silently truncated.",
      });
    }

    // Group consecutive words by clip, then chunk to the 42-char caption
    // limit using each word's own timing.
    let group: JsonObject[] = [];
    const flushGroup = () => {
      if (!group.length) return;
      const clipId = group[0].clipId;
      const chunks = chunkTimedWords(group.map((a) => ({ text: a.text, startSec: a.localStartSec, endSec: a.localEndSec })));
      for (const chunk of chunks) {
        byClip.get(clipId)!.push({
          start: round3(chunk.startSec),
          end: round3(chunk.endSec),
          text: chunk.text,
        });
      }
      group = [];
    };
    for (const assignment of assignments) {
      if (group.length && group[0].clipId !== assignment.clipId) flushGroup();
      group.push(assignment);
    }
    flushGroup();
  }

  const operations = [...byClip.entries()].filter(([, list]) => list.length).map(([clipId, list]) => ({
    op: "set_auto_captions",
    clipId,
    cues: list.sort((a, b) => a.start - b.start),
    reason: "Supplied timed transcript partitioned across clip boundaries using word timestamps when available.",
  }));
  if (!operations.length) throw new KiruError("No supplied transcript cues could be assigned to timeline clips. Check cue times against kiru_get_timeline.");
  const plan = { title: "Add captions from supplied transcript", rationale: "Timed cues supplied by caller; no remote transcription was run.", operations };
  return {
    plan,
    cueCount: operations.reduce((n, op) => n + op.cues.length, 0),
    unassignedCues,
    uncertainCues,
    partitionedCues,
    dryRun: applyEditPlan(project, plan, args.responseMode ?? "compact").info,
  };
}

export function makeShortPlan(args: JsonObject, project: JsonObject) {
  if (!Array.isArray(args.ranges) || !args.ranges.length) throw new KiruError("make_short needs ranges: [{startSec,endSec,reason?}] in timeline seconds.");
  const ranges: JsonObject[] = [];
  const selected: [number, number][] = [];
  const reasons: string[] = [];
  args.ranges.forEach((item: any, i: number) => {
    if (!isRecord(item)) throw new KiruError(`ranges[${i}] must be an object.`);
    const start = item.startSec, end = item.endSec;
    if (!isNumber(start) || !isNumber(end) || start < 0 || end <= start) throw new KiruError(`ranges[${i}] needs 0 <= startSec < endSec.`);
    const mapped = timelineRangeToSelect(project, start, end);
    if (!mapped.length) throw new KiruError(`ranges[${i}] ${start}–${end}s does not overlap any video clip.`);
    ranges.push(...mapped);
    selected.push([start, end]);
    reasons.push(typeof item.reason === "string" && item.reason ? item.reason : `Selected ${start.toFixed(2)}–${end.toFixed(2)}s.`);
  });
  let clearAudio = args.clearAudio === true;
  if (args.clearAudio !== undefined && typeof args.clearAudio !== "boolean") throw new KiruError("clearAudio must be true or false.");
  const audioOperations: JsonObject[] = [];
  if (!clearAudio && (project.audioClips as JsonObject[]).length) {
    const binIds = new Set((project.bin as JsonObject[]).map((b) => String(b.id)));
    if ((project.audioClips as JsonObject[]).every((a) => binIds.has(String(a.binId)))) {
      clearAudio = true;
      let cumulative = 0;
      for (const [rangeStart, rangeEnd] of selected) {
        for (const audio of project.audioClips as JsonObject[]) {
          const audioStart = Number(audio.start ?? 0), audioEnd = audioStart + Number(audio.duration ?? 0);
          const lo = Math.max(rangeStart, audioStart), hi = Math.min(rangeEnd, audioEnd);
          if (hi > lo + 0.03) {
            const trimIn = Number(audio.trimIn ?? 0) + (lo - audioStart);
            audioOperations.push({
              op: "add_audio", binId: audio.binId,
              startSec: round3(cumulative + (lo - rangeStart)),
              trimInSec: round3(trimIn), trimOutSec: round3(trimIn + (hi - lo)),
              volume: audio.volume ?? 1,
              fadeInSec: lo === audioStart ? (audio.audioFadeInSec ?? 0) : 0,
              fadeOutSec: hi === audioEnd ? (audio.audioFadeOutSec ?? 0) : 0,
              reason: "Keep A1 audio in sync with selected range.",
            });
          }
        }
        cumulative += rangeEnd - rangeStart;
      }
    }
  }
  const operations: JsonObject[] = [
    { op: "select_ranges", ranges, clearAudio, reason: reasons.join("; ") },
    ...audioOperations,
  ];
  if (args.title !== undefined || args.aspect !== undefined) {
    operations.push({
      op: "set_project",
      ...(args.title !== undefined ? { title: args.title } : {}),
      ...(args.aspect !== undefined ? { aspect: args.aspect } : {}),
      reason: "Short title/aspect requested by caller.",
    });
  }
  const plan = { title: typeof args.title === "string" ? args.title : "Make short", rationale: "Selected timeline ranges preserved with captions/settings.", operations };
  return {
    plan,
    dryRun: applyEditPlan(project, plan, args.responseMode ?? "compact").info,
    warning: args.aspect === "9:16" ? "True 9:16 export is not built; aspect 9:16 changes preview only in local KIRU." : null,
  };
}

function escapeXml(value: unknown): string {
  return String(value ?? "").replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" }[c]!));
}
function gridLabel(index: number, columns: number): string {
  return `${String.fromCharCode(65 + Math.floor(index / columns))}${(index % columns) + 1}`;
}
function validateImageBase64(value: unknown, mimeType: unknown, index: number): { data: string; mimeType: string } | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") throw new KiruError(`frames[${index}].imageBase64 must be a base64 string.`);
  const data = value.replace(/\s+/g, "");
  if (data.length > LIMITS.frameBase64Chars) throw new KiruError(`frames[${index}].imageBase64 is too large; send a smaller thumbnail (max ${LIMITS.frameBase64Chars} base64 chars).`);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data) || data.length % 4 === 1) throw new KiruError(`frames[${index}].imageBase64 is not valid base64.`);
  const bytes = Buffer.from(data, "base64");
  const isPng = bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const isJpeg = bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const isGif = bytes.length >= 6 && ["GIF87a", "GIF89a"].includes(bytes.subarray(0, 6).toString("ascii"));
  const isWebp = bytes.length >= 12 && bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP";
  const detected = isPng ? "image/png" : isJpeg ? "image/jpeg" : isGif ? "image/gif" : isWebp ? "image/webp" : null;
  if (!detected) throw new KiruError(`frames[${index}] image must be PNG, JPEG, GIF, or WebP bytes.`);
  if (mimeType !== undefined && mimeType !== detected) throw new KiruError(`frames[${index}].mimeType ${JSON.stringify(mimeType)} does not match detected ${detected}.`);
  return { data, mimeType: detected };
}

export function visionContactSheet(args: JsonObject) {
  if (!Array.isArray(args.frames) || !args.frames.length) {
    throw new KiruError("kiru_vision_contact_sheet needs frames supplied by the caller. Remote KIRU has no media to extract frames from; supply frame thumbnails/metadata or use local KIRU.");
  }
  if (args.frames.length > 100) throw new KiruError("Send at most 100 candidate frames; selection will keep at most 12 tiles.");
  const columns = args.columns ?? 2;
  if (!Number.isInteger(columns) || columns < 1 || columns > 4) throw new KiruError("columns must be an integer from 1 to 4.");
  const maxTiles = args.maxTiles ?? LIMITS.frames;
  if (!Number.isInteger(maxTiles) || maxTiles < 1 || maxTiles > LIMITS.frames) throw new KiruError(`maxTiles must be an integer from 1 to ${LIMITS.frames}.`);
  const selection = args.selection ?? "adaptive";
  if (!["adaptive", "provided-order", "scene-change"].includes(selection)) throw new KiruError("selection must be adaptive, provided-order, or scene-change.");
  const includeSvg = args.includeSvg ?? false;
  const includeSvgBase64 = args.includeSvgBase64 ?? false;
  const title = typeof args.title === "string" && args.title.trim() ? args.title.trim().slice(0, 120) : "KIRU contact sheet — supplied frames";

  const candidates = args.frames.map((raw: any, i: number) => {
    if (!isRecord(raw)) throw new KiruError(`frames[${i}] must be an object.`);
    const image = validateImageBase64(raw.imageBase64, raw.mimeType, i);
    const timeSec = raw.timeSec ?? raw.time;
    const crop = isRecord(raw.crop) ? {
      x: isNumber(raw.crop.x) ? Math.max(0, Math.min(1, raw.crop.x)) : 0,
      y: isNumber(raw.crop.y) ? Math.max(0, Math.min(1, raw.crop.y)) : 0,
      width: isNumber(raw.crop.width) ? Math.max(0.05, Math.min(1, raw.crop.width)) : 1,
      height: isNumber(raw.crop.height) ? Math.max(0.05, Math.min(1, raw.crop.height)) : 1,
      zoom: isNumber(raw.crop.zoom) ? Math.max(1, Math.min(8, raw.crop.zoom)) : 1,
    } : null;
    return {
      sourceIndex: i,
      shotId: typeof raw.shotId === "string" ? raw.shotId.slice(0, 80) : typeof raw.id === "string" ? raw.id.slice(0, 80) : `frame-${i + 1}`,
      timeSec: isNumber(timeSec) ? round3(timeSec) : null,
      timecode: typeof raw.timecode === "string" ? raw.timecode.slice(0, 20) : isNumber(timeSec) ? timeRef(timeSec).timecode : "unknown",
      caption: typeof raw.caption === "string" ? raw.caption.slice(0, 240) : "",
      detail: typeof raw.detail === "string" ? raw.detail.slice(0, 240) : "",
      sceneChangeScore: isNumber(raw.sceneChangeScore) ? raw.sceneChangeScore : null,
      qualityScore: isNumber(raw.qualityScore) ? raw.qualityScore : null,
      signature: typeof raw.signature === "string" ? raw.signature.slice(0, 200) : image ? hashJson(image.data).slice(0, 16) : null,
      crop,
      hasImage: Boolean(image),
      image,
    };
  });

  // Duplicate avoidance: identical image bytes or identical supplied
  // signatures keep only the earliest candidate.
  const seenSignatures = new Set<string>();
  const deduped = candidates.filter((candidate) => {
    if (!candidate.signature) return true;
    if (seenSignatures.has(candidate.signature)) return false;
    seenSignatures.add(candidate.signature);
    return true;
  });

  let selected = deduped;
  if (selection === "provided-order") {
    selected = deduped.slice(0, maxTiles);
  } else if (deduped.length > maxTiles) {
    // Adaptive representative selection: keep first/last, prefer supplied
    // scene-change/quality evidence, then fill largest time gaps so the
    // sheet covers the timeline instead of clustering at the start.
    const chosen = new Map<number, typeof deduped[number]>();
    const add = (candidate: typeof deduped[number]) => { if (candidate) chosen.set(candidate.sourceIndex, candidate); };
    add(deduped[0]);
    add(deduped[deduped.length - 1]);
    const ranked = [...deduped].sort((a, b) => {
      const score = (c: typeof deduped[number]) => (c.sceneChangeScore ?? 0) * 2 + (c.qualityScore ?? 0);
      return score(b) - score(a);
    });
    for (const candidate of ranked) {
      if (chosen.size >= Math.min(maxTiles, Math.ceil(maxTiles / 2))) break;
      add(candidate);
    }
    while (chosen.size < maxTiles) {
      const chosenTimes = [...chosen.values()].map((c) => c.timeSec ?? c.sourceIndex).sort((a, b) => a - b);
      let best: typeof deduped[number] | null = null;
      let bestGap = -1;
      for (const candidate of deduped) {
        if (chosen.has(candidate.sourceIndex)) continue;
        const t = candidate.timeSec ?? candidate.sourceIndex;
        const nearestGap = Math.min(...chosenTimes.map((chosenTime) => Math.abs(chosenTime - t)));
        const score = nearestGap + (candidate.sceneChangeScore ?? 0) + (candidate.qualityScore ?? 0) * 0.1;
        if (score > bestGap) { bestGap = score; best = candidate; }
      }
      if (!best) break;
      add(best);
    }
    selected = [...chosen.values()].sort((a, b) => (a.timeSec ?? a.sourceIndex) - (b.timeSec ?? b.sourceIndex));
  }

  const totalBase64 = selected.reduce((sum, tile) => sum + (tile.image?.data.length ?? 0), 0);
  if (totalBase64 > LIMITS.totalFrameBase64Chars) throw new KiruError(`Selected frame thumbnails are too large; keep combined base64 under ${LIMITS.totalFrameBase64Chars} chars.`);

  const tiles = selected.map((tile, i) => ({
    ...tile,
    grid: gridLabel(i, columns),
    evidence: {
      shotId: tile.shotId,
      timeSec: tile.timeSec,
      timecode: tile.timecode,
      source: tile.hasImage ? "caller-supplied-thumbnail" : "metadata-only-placeholder",
      sceneChangeScore: tile.sceneChangeScore,
      qualityScore: tile.qualityScore,
      crop: tile.crop,
    },
  }));

  const tileW = 560, imageH = 315, labelH = 118, gap = 24, headerH = 92;
  const rows = Math.ceil(tiles.length / columns);
  const width = columns * tileW + (columns + 1) * gap;
  const height = headerH + rows * (imageH + labelH) + (rows + 1) * gap;
  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<rect width="100%" height="100%" fill="#0b0b0f"/>`,
    `<text x="${gap}" y="42" font-family="Arial, sans-serif" font-size="30" font-weight="700" fill="#ffffff">${escapeXml(title)}</text>`,
    `<text x="${gap}" y="72" font-family="Arial, sans-serif" font-size="19" fill="#b8b8c7">Supplied frames only · cite grid + shot ID + timecode · remote KIRU did not extract or analyze media</text>`,
  ];
  tiles.forEach((tile, i) => {
    const col = i % columns, row = Math.floor(i / columns);
    const x = gap + col * (tileW + gap), y = headerH + gap + row * (imageH + labelH + gap);
    parts.push(`<rect x="${x}" y="${y}" width="${tileW}" height="${imageH}" fill="#1b1b24" stroke="#444455"/>`);
    if (tile.image) {
      const crop = tile.crop;
      const preserve = crop && crop.zoom > 1 ? "xMidYMid slice" : "xMidYMid slice";
      parts.push(`<image x="${x}" y="${y}" width="${tileW}" height="${imageH}" preserveAspectRatio="${preserve}" href="data:${tile.image.mimeType};base64,${tile.image.data}"/>`);
      if (crop) {
        const cx = x + crop.x * tileW, cy = y + crop.y * imageH;
        const cw = crop.width * tileW, ch = crop.height * imageH;
        parts.push(`<rect x="${cx}" y="${cy}" width="${cw}" height="${ch}" fill="none" stroke="#ffb347" stroke-width="4"/>`);
        parts.push(`<text x="${cx + 8}" y="${cy + 24}" font-family="Arial, sans-serif" font-size="17" fill="#ffb347">crop ${crop.zoom}x</text>`);
      }
    } else {
      parts.push(`<text x="${x + tileW / 2}" y="${y + imageH / 2 - 10}" text-anchor="middle" font-family="Arial, sans-serif" font-size="24" fill="#d8d8e6">Metadata only</text>`);
      parts.push(`<text x="${x + tileW / 2}" y="${y + imageH / 2 + 24}" text-anchor="middle" font-family="Arial, sans-serif" font-size="18" fill="#9a9aad">No image supplied for this tile</text>`);
    }
    const labelY = y + imageH + 34;
    parts.push(`<text x="${x}" y="${labelY}" font-family="Arial, sans-serif" font-size="24" font-weight="700" fill="#ffb347">${escapeXml(tile.grid)}  ${escapeXml(tile.shotId)}  ${escapeXml(tile.timecode)}</text>`);
    if (tile.caption) parts.push(`<text x="${x}" y="${labelY + 32}" font-family="Arial, sans-serif" font-size="19" fill="#ffffff">Caption: ${escapeXml(tile.caption.slice(0, 72))}</text>`);
    if (tile.detail) parts.push(`<text x="${x}" y="${labelY + 62}" font-family="Arial, sans-serif" font-size="18" fill="#c9c9d6">${escapeXml(tile.detail.slice(0, 78))}</text>`);
  });
  parts.push("</svg>");
  const svg = parts.join("\n");
  const svgBase64 = Buffer.from(svg, "utf8").toString("base64");
  const result: JsonObject = {
    title,
    columns,
    selection,
    candidateCount: candidates.length,
    duplicateCount: candidates.length - deduped.length,
    tileCount: tiles.length,
    tiles: tiles.map(({ image, signature, ...tile }) => tile),
    mimeType: "image/svg+xml",
    imageBase64: svgBase64,
    svgBytes: Buffer.byteLength(svg, "utf8"),
    note: "Generated only from caller-supplied thumbnails/metadata. Tiles without images are placeholders, not frames seen by the server. Structured content omits SVG/base64 duplication unless requested; MCP image content carries the sheet.",
  };
  if (includeSvg) result.svg = svg;
  if (includeSvgBase64) result.svgBase64 = svgBase64;
  return result;
}


// ---------------------------------------------------------------------------
// Round 9 techniques (deterministic, measured-signal only) — mirror of
// kiru-app/mcp/kiru_ai_analysis.py so local/remote agree.
// ---------------------------------------------------------------------------

const PURE_FILLERS = new Set(["um", "uh", "er", "erm", "hmm", "mm", "uhh", "umm"]);
const HOOK_WORD_SET = new Set(["why", "how", "never", "always", "secret", "mistake",
  "wrong", "stop", "wait", "look", "listen", "imagine", "but", "because",
  "finally", "first", "best", "worst", "free", "new", "real", "truth"]);
const cleanWord = (w: string) => w.toLowerCase().replace(/[^a-z0-9]/g, "");

export function hookAudit(cues: Cue[], audio?: ReturnType<typeof normalizeAudioSignals>,
  storyboard?: ReturnType<typeof normalizeStoryboard>) {
  const windowSec = 3;
  const opening = cues.filter((c) => c.startSec < windowSec);
  const firstStart = cues.length ? cues[0].startSec : null;
  const speechSec = opening.reduce((sum, c) =>
    sum + Math.max(0, Math.min(c.endSec, windowSec) - Math.max(c.startSec, 0)), 0);
  const words = opening.reduce((n, c) => n + c.text.split(/\s+/).filter(Boolean).length, 0);
  const text = opening.map((c) => c.text).join(" ");
  const clean = new Set(text.split(/\s+/).map(cleanWord));
  const hasQuestion = text.includes("?");
  const hasNumber = /\d/.test(text);
  const hookWords = [...clean].filter((w) => HOOK_WORD_SET.has(w)).sort();
  const peaks = (audio?.loudPeaks ?? []).filter((p: JsonObject) => p.timeSec < windowSec);
  const shots = (storyboard?.shots ?? []) as JsonObject[];
  const cutInWindow = shots.some((s) => s.startSec > 0.1 && s.startSec < windowSec);
  const motion = shots.filter((s) => s.startSec < windowSec && s.motionAmount !== null && s.motionAmount !== undefined)
    .map((s) => Number(s.motionAmount));
  const components = {
    startsFast: firstStart !== null && firstStart <= 0.5 ? 25
      : firstStart !== null && firstStart <= 1.5 ? 12 : 0,
    speechDensity: cues.length ? Math.round(20 * Math.min(1, speechSec / windowSec)) : 0,
    hookLanguage: (hasQuestion ? 15 : 0) + (hookWords.length ? 10 : 0) + (hasNumber ? 10 : 0),
    energyPeak: peaks.length ? 10 : 0,
    visualChange: cutInWindow ? 10 : motion.length && Math.max(...motion) >= 0.05 ? 5 : 0,
  };
  const fixes: JsonObject[] = [];
  if (firstStart !== null && firstStart > 0.5) fixes.push({
    fix: "trim-lead-in", deadAirSec: round3(firstStart),
    suggestedStartSec: round3(Math.max(0, firstStart - 0.1)),
    reason: `First speech at ${firstStart.toFixed(2)}s; viewers decide before it starts.`,
  });
  if (cues.length && !hasQuestion && !hookWords.length && !hasNumber) fixes.push({
    fix: "hook-language", reason: "No question/number/hook word in first 3s (lexical signal only).",
  });
  if (cues.length && speechSec / windowSec < 0.4) fixes.push({
    fix: "tighten-opening", reason: `Only ${speechSec.toFixed(1)}s of speech in first 3s.`,
  });
  return {
    windowSec, firstSpeechSec: firstStart === null ? null : round3(firstStart),
    wordsInWindow: words,
    speechCoverage: cues.length ? round3(speechSec / windowSec) : null,
    hasQuestion, hasNumber, hookWords,
    loudPeaksInWindow: peaks.length, shotCutInWindow: cutInWindow,
    maxMotionInWindow: motion.length ? round3(Math.max(...motion)) : null,
    scoreComponents: components,
    heuristicScore: Math.min(100, Object.values(components).reduce((a, b) => a + b, 0)),
    scoreMeaning: "transparent measured-signal ranking only; not a view/quality prediction",
    fixes,
  };
}

export function pacingAudit(cues: Cue[], durationSec: number,
  storyboard?: ReturnType<typeof normalizeStoryboard>) {
  const totalWords = cues.reduce((n, c) => n + c.text.split(/\s+/).filter(Boolean).length, 0);
  const speechSec = cues.reduce((s, c) => s + (c.endSec - c.startSec), 0);
  const gaps = cues.slice(1).map((c, i) => c.startSec - cues[i].endSec);
  const pauseSec = gaps.filter((g) => g > 0).reduce((a, b) => a + b, 0);
  const windows: JsonObject[] = [];
  if (durationSec > 0 && cues.length) {
    for (let start = 0; start < Math.floor(durationSec); start += 10) {
      const w = cues.filter((c) => c.startSec >= start && c.startSec < start + 10)
        .reduce((n, c) => n + c.text.split(/\s+/).filter(Boolean).length, 0);
      windows.push({ startSec: start, wordsPerMin: round3(w * 6) });
    }
  }
  const violations: JsonObject[] = [];
  for (const cue of cues) {
    const dur = Math.max(0.01, cue.endSec - cue.startSec);
    const cps = cue.text.length / dur;
    if (cps > 20 || dur < 0.8) violations.push({
      cueId: cue.cueId, startSec: cue.startSec, charsPerSec: round3(cps),
      durationSec: round3(dur), issue: cps > 20 ? "too-fast-to-read" : "flashes-by",
    });
  }
  const shots = (storyboard?.shots ?? []) as JsonObject[];
  return {
    durationSec: round3(durationSec),
    wordsPerMin: durationSec ? round3(totalWords / durationSec * 60) : null,
    speechRatio: durationSec ? round3(speechSec / durationSec) : null,
    pauseRatio: durationSec ? round3(pauseSec / durationSec) : null,
    longestPauseSec: gaps.length ? round3(Math.max(...gaps)) : null,
    pausesOver0_7s: gaps.filter((g) => g >= 0.7).length,
    wordsPerMinBy10s: windows.slice(0, 36),
    cutsPerMin: durationSec && shots.length
      ? round3(Math.max(0, shots.length - 1) / durationSec * 60) : null,
    captionReadability: {
      violations: violations.slice(0, 20), violationCount: violations.length,
      standard: "20 chars/sec max, 0.8s min cue (broadcast caption guidance)",
    },
    evidenceType: "measured-transcript-and-shot-metadata",
  };
}

export function deadAirRanges(cues: Cue[], opts: {
  totalSec: number; minPause?: number; padding?: number;
  targetGap?: number | null; removeFillers?: boolean;
  silenceGaps?: { startSec: number; endSec: number }[] | null;
}) {
  const minPause = opts.minPause ?? 0.7, padding = opts.padding ?? 0.18;
  const removals: JsonObject[] = [];
  for (let i = 1; i < cues.length; i++) {
    const prev = cues[i - 1], cue = cues[i];
    const gap = cue.startSec - prev.endSec;
    if (gap < minPause) continue;
    const keepEach = opts.targetGap !== null && opts.targetGap !== undefined
      ? opts.targetGap / 2 : padding;
    const start = prev.endSec + keepEach, end = cue.startSec - keepEach;
    if (end <= start) continue;
    removals.push({
      startSec: round3(start), endSec: round3(end), durationSec: round3(end - start),
      kind: "pause", gapSec: round3(gap), after: prev.text, before: cue.text,
      audioSilenceConfirmed: opts.silenceGaps
        ? opts.silenceGaps.some((g) => g.startSec < end && g.endSec > start) : null,
    });
  }
  const fillerCuts: JsonObject[] = [];
  if (opts.removeFillers) {
    for (const cue of cues) {
      if (cue.words?.length) {
        for (const word of cue.words) {
          if (PURE_FILLERS.has(cleanWord(word.text))) fillerCuts.push({
            startSec: round3(word.startSec), endSec: round3(word.endSec),
            durationSec: round3(word.endSec - word.startSec),
            kind: "filler", word: word.text, timingSource: "word-timestamps",
          });
        }
      } else if (PURE_FILLERS.has(cleanWord(cue.text))) {
        fillerCuts.push({
          startSec: round3(cue.startSec), endSec: round3(cue.endSec),
          durationSec: round3(cue.endSec - cue.startSec),
          kind: "filler", word: cue.text, timingSource: "whole-cue",
        });
      }
    }
  }
  const allCuts = [...removals, ...fillerCuts].sort((a, b) => a.startSec - b.startSec);
  const merged: [number, number][] = [];
  for (const cut of allCuts) {
    if (merged.length && cut.startSec <= merged[merged.length - 1][1]) {
      merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], cut.endSec);
    } else merged.push([cut.startSec, cut.endSec]);
  }
  const spanStart = cues.length ? Math.max(0, cues[0].startSec - padding) : 0;
  const keep: [number, number][] = [];
  let cursor = spanStart;
  for (const [start, end] of merged) {
    if (start > cursor) keep.push([cursor, Math.min(start, opts.totalSec)]);
    cursor = Math.max(cursor, end);
  }
  if (cursor < opts.totalSec) keep.push([cursor, opts.totalSec]);
  const keepRanges = keep
    .filter(([a, b]) => b - a >= 0.25 || cues.some((c) => c.endSec > a && c.startSec < b))
    .map(([a, b]) => ({ startSec: round3(a), endSec: round3(b) }));
  return {
    removed: allCuts, keepRangesSec: keepRanges,
    removedSec: round3(merged.reduce((s, [a, b]) => s + (b - a), 0)),
    fillerTimingNote: opts.removeFillers
      ? "Fillers cut only from word timestamps or whole-cue fillers; embedded fillers without word timings are reported by signals, not cut."
      : null,
  };
}

export function beatCutPlanOps(project: JsonObject,
  safeBeats: { clipId: string; timeSec: number }[], minFragmentSec = 0.4) {
  const geom = timelineGeometry(project);
  const byClip = new Map<string, number[]>();
  for (const row of safeBeats) {
    byClip.set(row.clipId, [...(byClip.get(row.clipId) ?? []), row.timeSec]);
  }
  const operations: JsonObject[] = [];
  const skippedBeats: JsonObject[] = [];
  (project.clips as JsonObject[]).forEach((clip, index) => {
    const beats = (byClip.get(String(clip.id)) ?? []).sort((a, b) => a - b);
    let currentId = String(clip.id), currentStart = geom.starts[index];
    beats.forEach((beat, n) => {
      const offset = beat - currentStart;
      if (offset < minFragmentSec) {
        skippedBeats.push({ timeSec: round3(beat), clipId: clip.id,
          reason: `within ${minFragmentSec}s of previous cut/edge` });
        return;
      }
      const idA = `${clip.id}-beat${n}a`, idB = `${clip.id}-beat${n}b`;
      operations.push({
        op: "split_clip", clipId: currentId, offsetSec: round3(offset), idA, idB,
        reason: `Beat-aligned cut at ${beat.toFixed(2)}s (speech-checked).`,
      });
      currentId = idB; currentStart = beat;
    });
  });
  return { operations, skippedBeats };
}

export function punchInPlan(project: JsonObject, atSec: number,
  scale = 118, reason = "Emphasis punch-in") {
  const geom = timelineGeometry(project);
  for (let index = 0; index < (project.clips as JsonObject[]).length; index++) {
    const clip = (project.clips as JsonObject[])[index];
    const offset = atSec - geom.starts[index];
    if (offset >= 0.8 && offset <= geom.durations[index] - 0.8) {
      const idB = `${clip.id}-punch`;
      return {
        title: "Punch-in zoom",
        rationale: `${reason} at ${atSec.toFixed(2)}s: split + scale to ${scale}%.`,
        operations: [
          { op: "split_clip", clipId: clip.id, offsetSec: round3(offset),
            idA: `${clip.id}-pre`, idB, reason },
          { op: "patch_clip", clipId: idB, patch: { scaleX: scale, scaleY: scale },
            reason: "Punch-in scale on emphasis piece." },
        ],
      };
    }
  }
  return null;
}
