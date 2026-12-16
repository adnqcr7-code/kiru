#!/usr/bin/env python3
"""Portable regression tests for the targeted KIRU engineering pass."""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

MCP_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(MCP_DIR))

from kiru_ai_analysis import editing_evidence, paginate_transcript_result  # noqa: E402
from kiru_ai_core import (  # noqa: E402
    PathGuard,
    create_checkpoint,
    list_checkpoints,
    prune_checkpoints,
    project_diff,
    save_project,
    timeline_summary,
)
from kiru_mcp import KiruSession, _select_contact_shots, build_tools  # noqa: E402


def synthetic_project(clip_count: int = 2, cue_count: int = 0) -> dict:
    clips = []
    for i in range(clip_count):
        cues = [
            {"start": j * 0.2, "end": j * 0.2 + 0.15, "text": f"Cue {i}-{j}"}
            for j in range(cue_count)
        ]
        clips.append({
            "id": f"clip-{i + 1}", "binId": "bin1", "src": "clip.mp4",
            "label": f"Clip {i + 1}", "trimIn": i * 5, "trimOut": (i + 1) * 5,
            "preset": "SHONEN", "filter": "SHONEN", "overlay": "", "sfx": "",
            "speed": 1, "volume": 1, "captionText": "", "captionStart": 0,
            "captionEnd": 0, "autoCaptions": cues,
        })
    return {
        "title": "Synthetic", "fps": 30, "width": 1280, "height": 720,
        "aspect": "16:9",
        "bin": [{
            "id": "bin1", "path": "clip.mp4", "label": "Clip",
            "duration": clip_count * 5, "fps": 30, "width": 320,
            "height": 180, "hasAudio": True,
        }],
        "clips": clips,
        "audioClips": [],
    }


class TranscriptPaginationTests(unittest.TestCase):
    def test_page_bounds_text_signals_and_words(self) -> None:
        cues = [{
            "cueId": f"cue-{i + 1}", "startSec": i * 2, "endSec": i * 2 + 1,
            "text": f"Why does number {i + 1} matter?",
            "words": [{"text": "Why", "startSec": i * 2, "endSec": i * 2 + 0.4}],
        } for i in range(200)]
        compact = paginate_transcript_result(
            {"cues": cues, "text": "full", "signals": {"x": 1}},
            offset=10, limit=5,
        )
        self.assertEqual(len(compact["cues"]), 5)
        self.assertNotIn("text", compact)
        self.assertNotIn("signals", compact)
        self.assertNotIn("words", compact["cues"][0])
        self.assertEqual(compact["page"]["nextOffset"], 15)

        extras = paginate_transcript_result(
            {"cues": cues}, offset=10, limit=5,
            include_text=True, include_signals=True, include_words=True,
        )
        self.assertEqual(extras["textScope"], "page")
        self.assertEqual(extras["signalsScope"], "page")
        self.assertEqual(len(extras["signals"]["hookCandidates"]), 5)
        self.assertEqual(len(extras["words"]), 5)


class CaptionBoundaryTests(unittest.TestCase):
    def test_add_captions_partitions_word_timestamps(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "clip.mp4").write_bytes(b"not-real-media")
            project = synthetic_project(2)
            for clip in project["clips"]:
                clip["src"] = str(root / "clip.mp4")
            project["bin"][0]["path"] = str(root / "clip.mp4")
            project_path = root / "project.json"
            save_project(project_path, project)
            session = KiruSession([tmp])
            session.open_project(str(project_path))
            tools = build_tools(session)

            # Monkeypatch only transcription; caption partitioning is real.
            import kiru_mcp
            original = kiru_mcp.project_transcript
            kiru_mcp.project_transcript = lambda *a, **k: {
                "text": "before boundary after boundary",
                "cues": [{
                    "cueId": "crossing", "startSec": 4, "endSec": 6,
                    "text": "before boundary after boundary",
                    "words": [
                        {"text": "before", "startSec": 4, "endSec": 4.5},
                        {"text": "boundary", "startSec": 4.5, "endSec": 5},
                        {"text": "after", "startSec": 5, "endSec": 5.5},
                        {"text": "boundary", "startSec": 5.5, "endSec": 6},
                    ],
                }],
            }
            try:
                result = tools["kiru_add_captions"]["handler"]({})
            finally:
                kiru_mcp.project_transcript = original
            ops = result["plan"]["operations"]
            self.assertEqual(len(ops), 2)
            self.assertEqual(ops[0]["cues"][0]["text"], "before boundary")
            self.assertEqual(ops[1]["cues"][0]["text"], "after boundary")
            self.assertEqual(result["partitionedCues"][0]["timingSource"], "word-timestamps")
            self.assertEqual(result["uncertainCues"], [])


class BeatAndEvidenceTests(unittest.TestCase):
    def test_editing_evidence_is_deterministic_not_semantic(self) -> None:
        cues = [
            {"cueId": "c1", "startSec": 0, "endSec": 1, "text": "Why does this work?"},
            {"cueId": "c2", "startSec": 3, "endSec": 4, "text": "This work pays off."},
        ]
        evidence = editing_evidence(cues, {"shots": []}, {"silenceGaps": [], "loudPeaks": [], "beatMarkersSec": []})
        self.assertEqual(evidence["kind"], "deterministic-evidence-not-semantic-judgment")
        self.assertIsNone(evidence["hookPayoffLinks"][0]["semanticPayoff"])
        self.assertEqual(len(evidence["unnecessaryPauseCandidates"]), 1)

    def test_contact_selection_dedupes_and_covers_timeline(self) -> None:
        shots = [{
            "shotId": f"shot-{i + 1}",
            "representativeTimeSec": i * 10,
            "startSec": i * 10,
            "signature": "dup" if i in (1, 2) else f"sig-{i}",
            "sceneChangeScore": 1 if i == 20 else 0,
            "sharpness": 0.1,
            "qualityFlags": [],
        } for i in range(30)]
        selected, duplicates = _select_contact_shots(shots, 6, "adaptive")
        self.assertEqual(len(selected), 6)
        self.assertEqual(duplicates, 1)
        self.assertEqual(selected[0]["representativeTimeSec"], 0)
        self.assertEqual(selected[-1]["representativeTimeSec"], 290)
        self.assertIn(200, [shot["representativeTimeSec"] for shot in selected])


class DetailAndDiffTests(unittest.TestCase):
    def test_timeline_detail_modes_differ(self) -> None:
        project = synthetic_project(3, cue_count=30)
        summary = timeline_summary(project, detail="summary")
        standard = timeline_summary(project, detail="standard")
        full = timeline_summary(project, detail="full")
        self.assertEqual(summary["clips"][0]["caption"]["autoCues"], [])
        self.assertEqual(len(standard["clips"][0]["caption"]["autoCues"]), 20)
        self.assertEqual(len(full["clips"][0]["caption"]["autoCues"]), 30)
        self.assertNotIn("src", standard["clips"][0])
        self.assertIn("src", full["clips"][0])
        self.assertLess(len(json.dumps(summary)), len(json.dumps(standard)))
        self.assertLess(len(json.dumps(standard)), len(json.dumps(full)))

    def test_compact_diff_omits_values_and_timeline_text(self) -> None:
        before = synthetic_project(2)
        after = json.loads(json.dumps(before))
        after["clips"][0]["captionText"] = "New caption"
        compact = project_diff(before, after)
        full = project_diff(before, after, "full")
        self.assertNotIn("before", compact["changedClips"][0])
        self.assertNotIn("timelineTextDiff", compact)
        self.assertIn("before", full["changedClips"][0])
        self.assertIn("timelineTextDiff", full)


class HistoryBudgetTests(unittest.TestCase):
    def test_checkpoint_pruning_keeps_newest_within_budget(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            project_path = root / "project.json"
            project = synthetic_project(20, cue_count=20)
            save_project(project_path, project)
            ids = []
            for i in range(8):
                changed = json.loads(json.dumps(project))
                changed["title"] = f"Revision {i}"
                meta = create_checkpoint(project_path, changed, f"checkpoint {i}")
                ids.append(meta["checkpointId"])
            kept = prune_checkpoints(project_path, max_count=3, max_bytes=10_000_000)
            self.assertLessEqual(len(kept), 3)
            self.assertEqual(list_checkpoints(project_path)[0]["checkpointId"], ids[-1])

    def test_session_history_byte_budget(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            session = KiruSession([tmp])
            project = synthetic_project(50, cue_count=20)
            for i in range(40):
                changed = json.loads(json.dumps(project))
                changed["title"] = f"Revision {i}"
                session._push_undo(f"edit {i}", changed)
            self.assertLessEqual(len(session.undo_stack), 25)


if __name__ == "__main__":
    unittest.main()
