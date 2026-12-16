#!/usr/bin/env python3
"""Round 9 technique proofs: hook/pacing audit, dead-air v2, beat plan
chaining, punch-in, create_project, response dedupe, summary default."""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

MCP_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(MCP_DIR))

from kiru_ai_analysis import (  # noqa: E402
    beat_cut_plan_ops, dead_air_ranges, hook_audit, pacing_audit, punch_in_plan,
)
from kiru_ai_core import apply_edit_plan, save_project, timeline_geometry  # noqa: E402
from kiru_mcp import McpServer, KiruSession, build_tools  # noqa: E402


def project(clip_count=2, seconds=5):
    return {
        "title": "Synthetic", "fps": 30, "width": 1280, "height": 720,
        "aspect": "16:9",
        "bin": [{"id": "bin1", "path": "clip.mp4", "label": "Clip",
                 "duration": clip_count * seconds, "fps": 30, "width": 320,
                 "height": 180, "hasAudio": True}],
        "clips": [{
            "id": f"clip-{i + 1}", "binId": "bin1", "src": "clip.mp4",
            "label": f"Clip {i + 1}", "trimIn": i * seconds,
            "trimOut": (i + 1) * seconds, "preset": "SHONEN",
            "filter": "SHONEN", "overlay": "", "sfx": "", "speed": 1,
            "volume": 1, "captionText": "", "captionStart": 0,
            "captionEnd": 0, "autoCaptions": [],
        } for i in range(clip_count)],
        "audioClips": [],
    }


CUES = [
    {"cueId": "c1", "startSec": 1.2, "endSec": 2.6,
     "text": "Um why does this fail?",
     "words": [{"text": "Um", "startSec": 1.2, "endSec": 1.5},
               {"text": "why", "startSec": 1.5, "endSec": 1.8}]},
    {"cueId": "c2", "startSec": 4.5, "endSec": 6.0,
     "text": "Because of 3 mistakes that kill every edit you make today."},
]


class HookPacingTests(unittest.TestCase):
    def test_hook_audit_flags_dead_air_lead_in(self):
        audit = hook_audit(CUES, {"loudPeaks": [{"timeSec": 2.0}]},
                           {"shots": [{"startSec": 0, "endSec": 6,
                                       "motionAmount": 0.1}]})
        self.assertEqual(audit["firstSpeechSec"], 1.2)
        self.assertTrue(audit["hasQuestion"])
        self.assertEqual(audit["fixes"][0]["fix"], "trim-lead-in")
        self.assertEqual(audit["scoreComponents"]["startsFast"], 12)
        strong = hook_audit(
            [{"cueId": "x", "startSec": 0.1, "endSec": 2.8,
              "text": "Why do 3 edits fail?"}],
            {"loudPeaks": [{"timeSec": 1.0}]},
            {"shots": [{"startSec": 0, "endSec": 1, "motionAmount": 0.2},
                       {"startSec": 1.5, "endSec": 3, "motionAmount": 0.2}]})
        self.assertGreater(strong["heuristicScore"], audit["heuristicScore"])
        self.assertGreaterEqual(strong["heuristicScore"], 85)

    def test_pacing_audit_cps_and_pause_ratio(self):
        pacing = pacing_audit(CUES, 10.0, {"shots": [
            {"startSec": 0, "endSec": 5}, {"startSec": 5, "endSec": 10}]})
        self.assertEqual(pacing["longestPauseSec"], 1.9)
        self.assertEqual(pacing["pausesOver0_7s"], 1)
        self.assertGreaterEqual(pacing["captionReadability"]["violationCount"], 1)
        self.assertEqual(pacing["cutsPerMin"], 6.0)


class DeadAirTests(unittest.TestCase):
    def test_target_gap_and_filler_with_silence_confirmation(self):
        dead = dead_air_ranges(
            CUES, total_sec=6.0, target_gap=0.2, remove_fillers=True,
            silence_gaps=[{"startSec": 2.6, "endSec": 4.5}])
        kinds = [r["kind"] for r in dead["removed"]]
        self.assertEqual(kinds, ["filler", "pause"])
        pause = dead["removed"][1]
        self.assertTrue(pause["audioSilenceConfirmed"])
        # Gap 1.9s shortened to 0.2s breath: removes 1.7s, not all of it.
        self.assertAlmostEqual(pause["durationSec"], 1.7, places=3)
        self.assertAlmostEqual(dead["removedSec"], 2.0, places=3)
        kept = sum(r["endSec"] - r["startSec"] for r in dead["keepRangesSec"])
        # 0.18s pre-filler padding fragment is dropped as unusable.
        self.assertAlmostEqual(kept + dead["removedSec"], 4.8, places=2)

    def test_embedded_filler_without_word_timings_not_cut(self):
        cues = [{"cueId": "a", "startSec": 0, "endSec": 2,
                 "text": "So um this works"},
                {"cueId": "b", "startSec": 2.2, "endSec": 4, "text": "Yes."}]
        dead = dead_air_ranges(cues, total_sec=4.0, remove_fillers=True)
        self.assertEqual(dead["removed"], [])


class BeatAndPunchTests(unittest.TestCase):
    def test_beat_plan_chains_and_applies(self):
        proj = project(1, 10)
        chained = beat_cut_plan_ops(proj, [
            {"clipId": "clip-1", "timeSec": 2.0},
            {"clipId": "clip-1", "timeSec": 2.2},   # too close: skipped
            {"clipId": "clip-1", "timeSec": 5.0},
            {"clipId": "clip-1", "timeSec": 7.5},
        ])
        self.assertEqual(len(chained["operations"]), 3)
        self.assertEqual(len(chained["skippedBeats"]), 1)
        plan = {"title": "Beat-locked cuts", "operations": chained["operations"]}
        after, _info = apply_edit_plan(proj, plan)
        self.assertEqual(len(after["clips"]), 4)
        self.assertAlmostEqual(timeline_geometry(after)["total"], 10.0, places=3)
        starts = timeline_geometry(after)["starts"]
        for expected, got in zip([0, 2.0, 5.0, 7.5], starts):
            self.assertAlmostEqual(expected, got, places=2)

    def test_punch_in_plan_applies_and_edge_refused(self):
        proj = project(1, 10)
        plan = punch_in_plan(proj, 4.0)
        self.assertIsNotNone(plan)
        after, _ = apply_edit_plan(proj, plan)
        self.assertEqual(len(after["clips"]), 2)
        self.assertEqual(after["clips"][1]["scaleX"], 118)
        self.assertIsNone(punch_in_plan(proj, 0.3))


class TokenAndLifecycleTests(unittest.TestCase):
    def test_create_project_then_refuse_overwrite(self):
        with tempfile.TemporaryDirectory() as tmp:
            session = KiruSession([tmp])
            tools = build_tools(session)
            path = str(Path(tmp) / "edit.json")
            created = tools["kiru_create_project"]["handler"](
                {"projectPath": path, "title": "Blank start"})
            self.assertTrue(created["created"])
            self.assertEqual(created["title"], "Blank start")
            with self.assertRaises(Exception):
                tools["kiru_create_project"]["handler"]({"projectPath": path})

    def test_response_payload_sent_once(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "clip.mp4").write_bytes(b"x")
            proj = project(2)
            for clip in proj["clips"]:
                clip["src"] = str(root / "clip.mp4")
            proj["bin"][0]["path"] = str(root / "clip.mp4")
            save_project(root / "p.json", proj)
            server = McpServer(KiruSession([tmp]))
            server.session.open_project(str(root / "p.json"))
            result = server._call_tool(
                {"name": "kiru_get_timeline", "arguments": {}})
            wire = len(json.dumps(result).encode())
            payload = len(json.dumps(result["structuredContent"]).encode())
            # Old behaviour duplicated payload in text (~2x). Now text is
            # a one-line summary: wire must be payload + small overhead.
            self.assertLess(wire, payload * 1.25)
            self.assertLess(len(result["content"][0]["text"]), 200)


if __name__ == "__main__":
    unittest.main()
