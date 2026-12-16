#!/usr/bin/env python3
"""KIRU AI/MCP tests.  Run: python3 -m unittest discover -s mcp/tests -v"""

from __future__ import annotations

import copy
import json
import os
import subprocess
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

MCP_DIR = Path(__file__).resolve().parents[1]
APP_DIR = MCP_DIR.parent
KIRU_DIR = APP_DIR.parent
sys.path.insert(0, str(MCP_DIR))

from kiru_ai_analysis import (  # noqa: E402
    analyze_audio,
    contact_sheet,
    extract_frame,
    media_transcript,
    project_transcript,
    storyboard_media,
)
from kiru_ai_core import (  # noqa: E402
    KiruError,
    PathGuard,
    apply_edit_plan,
    clip_duration,
    load_project,
    save_project,
    timeline_geometry,
    validate_project,
)
from kiru_mcp import KiruSession, McpServer, build_tools  # noqa: E402

# Portable synthetic fixtures: generated in a temp directory so the suite
# runs from a clean ZIP without machine-specific media/project paths.
FIXTURE_DIR = Path(tempfile.mkdtemp(prefix="kiru-mcp-fixtures-"))
CLIP1 = FIXTURE_DIR / "clip1.mp4"
CLIP2 = FIXTURE_DIR / "clip2.mp4"
CLIP3 = FIXTURE_DIR / "clip3.mp4"
NARRATION = FIXTURE_DIR / "narration.wav"
SPEECH_FIXTURE = Path(os.environ["KIRU_TEST_SPEECH"]) if os.environ.get("KIRU_TEST_SPEECH") else None
STANDARD_PROJECT = FIXTURE_DIR / "standard-project.json"
CAPTIONS_PROJECT = FIXTURE_DIR / "captions-project.json"


def _make_fixtures() -> None:
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        return
    for index, clip in enumerate((CLIP1, CLIP2, CLIP3)):
        subprocess.run([
            ffmpeg, "-v", "error", "-y",
            "-f", "lavfi", "-i", f"testsrc2=size=320x180:rate=30:duration=6",
            "-f", "lavfi", "-i", f"sine=frequency={440 + index * 110}:duration=6",
            "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", str(clip),
        ], check=True, timeout=120)
    # Tone, silence, tone: deterministic silence-gap fixture.
    subprocess.run([
        ffmpeg, "-v", "error", "-y",
        "-f", "lavfi", "-i", "sine=frequency=440:duration=1",
        "-f", "lavfi", "-i", "anullsrc=r=16000:cl=mono",
        "-f", "lavfi", "-i", "sine=frequency=660:duration=1",
        "-filter_complex", "[1:a]atrim=0:2[silence];[0:a][silence][2:a]concat=n=3:v=0:a=1[out]",
        "-map", "[out]", "-t", "4", str(NARRATION),
    ], check=True, timeout=120)

    def bin_item(bin_id: str, path: Path, label: str, has_audio: bool = True) -> dict:
        return {
            "id": bin_id, "path": str(path), "label": label, "duration": 6,
            "fps": 30, "width": 320, "height": 180, "hasAudio": has_audio, "thumbPath": "",
        }

    def clip(clip_id: str, bin_id: str, path: Path, label: str, trim_in: float, trim_out: float, **extra) -> dict:
        return {
            "id": clip_id, "binId": bin_id, "src": str(path), "label": label,
            "trimIn": trim_in, "trimOut": trim_out, "preset": "SHONEN", "filter": "SHONEN",
            "overlay": "", "sfx": "", "speed": 1, "volume": 1,
            "captionText": "", "captionStart": 0, "captionEnd": 0,
            "captionPosition": "bottom", "color": "#FF6B2C", **extra,
        }

    standard = {
        "title": "KIRU synthetic test", "fps": 30, "width": 1280, "height": 720, "aspect": "16:9",
        "bin": [bin_item("bin1", CLIP1, "Clip 1"), bin_item("bin2", CLIP2, "Clip 2"), bin_item("bin3", CLIP3, "Clip 3")],
        "clips": [
            clip("t1", "bin1", CLIP1, "Clip 1", 0.5, 4.0, captionText="NEON SAKURA", captionEnd=2.5),
            clip("t2a", "bin2", CLIP2, "Clip 2", 0, 2.5, captionText="Sunset", captionEnd=2.5),
            clip("t2b", "bin2", CLIP2, "Clip 2", 2.5, 5.0),
            clip("t3", "bin3", CLIP3, "Clip 3", 0, 5.0, captionText="Sakura", captionEnd=3),
        ],
        "audioClips": [],
    }
    STANDARD_PROJECT.write_text(json.dumps(standard, indent=2), encoding="utf-8")
    captions = copy.deepcopy(standard)
    captions["title"] = "KIRU synthetic captions test"
    captions["clips"] = [
        clip("c1", "bin1", CLIP1, "Clip 1", 0, 5, autoCaptions=[
            {"start": 0, "end": 2.1, "text": "Imagine a machine that learns"},
            {"start": 2.1, "end": 3, "text": "the way you do."},
            {"start": 3, "end": 5, "text": "By seeing examples and mistakes"},
        ]),
        clip("c2", "bin2", CLIP2, "Clip 2", 0, 5, autoCaptions=[
            {"start": 0, "end": 1, "text": "and getting better."},
            {"start": 1.3, "end": 2.4, "text": "That is a neural network."},
            {"start": 2.8, "end": 4.1, "text": "At its heart is a neuron."},
        ]),
        clip("c3", "bin3", CLIP3, "Clip 3", 0, 5, autoCaptions=[
            {"start": 0, "end": 2, "text": "It takes numbers in"},
            {"start": 2, "end": 4.4, "text": "multiplies each by a weight"},
            {"start": 4.4, "end": 5, "text": "and decides to fire."},
        ]),
    ]
    CAPTIONS_PROJECT.write_text(json.dumps(captions, indent=2), encoding="utf-8")


_make_fixtures()


class PathSafetyTests(unittest.TestCase):
    def test_outside_root_rejected_with_fix(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            guard = PathGuard([tmp])
            with self.assertRaisesRegex(KiruError, "outside the MCP allowlist"):
                guard.resolve("/etc/passwd", must_exist=True, kind="file")

    def test_symlink_escape_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as tmp, tempfile.TemporaryDirectory() as outside:
            secret = Path(outside) / "secret.txt"
            secret.write_text("nope", encoding="utf-8")
            link = Path(tmp) / "link.txt"
            link.symlink_to(secret)
            guard = PathGuard([tmp])
            with self.assertRaisesRegex(KiruError, "outside the MCP allowlist"):
                guard.resolve(link, must_exist=True, kind="file")


class EditPlanTests(unittest.TestCase):
    def setUp(self) -> None:
        self.project = load_project(STANDARD_PROJECT)

    def test_split_preserves_duration_and_deterministic_ids(self) -> None:
        plan = {"operations": [{"op": "split_clip", "clipId": "t1", "offsetSec": 1.75}]}
        after1, info1 = apply_edit_plan(self.project, plan)
        after2, info2 = apply_edit_plan(self.project, plan)
        self.assertEqual(info1["diff"]["addedClipIds"], ["t1-a-1", "t1-b-1"])
        self.assertEqual(info1["diff"]["addedClipIds"], info2["diff"]["addedClipIds"])
        self.assertAlmostEqual(
            timeline_geometry(self.project)["total"],
            timeline_geometry(after1)["total"],
            places=6,
        )
        self.assertEqual(after1, after2)

    def test_unknown_clip_error_lists_valid_ids(self) -> None:
        with self.assertRaisesRegex(KiruError, "Current clip ids: t1"):
            apply_edit_plan(self.project, {"operations": [
                {"op": "delete_clip", "clipId": "missing"}
            ]})

    def test_unknown_operation_error_points_to_schema(self) -> None:
        with self.assertRaisesRegex(KiruError, "kiru_edit_plan_schema"):
            apply_edit_plan(self.project, {"operations": [{"op": "explode"}]})

    def test_select_ranges_and_caption_partition(self) -> None:
        plan = {"operations": [{
            "op": "select_ranges",
            "ranges": [{"clipId": "t1", "startOffsetSec": 0.5, "endOffsetSec": 2.0}],
        }]}
        after, info = apply_edit_plan(self.project, plan)
        self.assertEqual(len(after["clips"]), 1)
        self.assertAlmostEqual(info["afterDurationSec"], 1.5, places=3)
        self.assertEqual(after["clips"][0]["captionText"], "NEON SAKURA")


class SessionTests(unittest.TestCase):
    def test_dry_run_apply_checkpoint_undo_redo_rollback(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            project_path = Path(tmp) / "project.json"
            shutil.copyfile(STANDARD_PROJECT, project_path)
            session = KiruSession([tmp, str(FIXTURE_DIR)])
            session.open_project(str(project_path))
            before = project_path.read_text(encoding="utf-8")
            plan = {
                "title": "Caption test",
                "operations": [{
                    "op": "set_caption", "clipId": "t3", "text": "AI caption",
                    "startSec": 0, "endSec": 1,
                }],
            }
            dry = session.apply_plan(plan, dry_run=True)
            self.assertTrue(dry["dryRun"])
            self.assertEqual(project_path.read_text(encoding="utf-8"), before)

            applied = session.apply_plan(plan, dry_run=False)
            checkpoint_id = applied["checkpoint"]["checkpointId"]
            self.assertIn("AI caption", project_path.read_text(encoding="utf-8"))

            tools = build_tools(session)
            tools["kiru_undo"]["handler"]({})
            self.assertNotIn("AI caption", project_path.read_text(encoding="utf-8"))
            tools["kiru_redo"]["handler"]({})
            self.assertIn("AI caption", project_path.read_text(encoding="utf-8"))
            tools["kiru_rollback"]["handler"]({"checkpointId": checkpoint_id})
            self.assertNotIn("AI caption", project_path.read_text(encoding="utf-8"))


class AnalysisTests(unittest.TestCase):
    def test_project_transcript_from_existing_cues(self) -> None:
        project = load_project(CAPTIONS_PROJECT)
        guard = PathGuard([str(FIXTURE_DIR)])
        result = project_transcript(project, guard)
        self.assertGreaterEqual(len(result["cues"]), 9)
        self.assertIn("Imagine a machine", result["text"])
        self.assertIsNone(result["speakerLabels"])

    def test_storyboard_and_contact_sheet_labels(self) -> None:
        board = storyboard_media(CLIP1, media_id="bin1")
        self.assertEqual(board["shots"][0]["shotId"], "shot:bin1:001")
        self.assertIn("dominantColor", board["shots"][0])
        self.assertIsNone(board["shots"][0]["objects"])
        with tempfile.TemporaryDirectory() as tmp:
            frame = Path(tmp) / "frame.png"
            extract_frame(CLIP1, 1.0, frame, width=480)
            sheet = contact_sheet(
                [{
                    "framePath": str(frame), "label": "shot:bin1:001",
                    "timeSec": 1.0, "detail": "Train station test tile",
                }],
                Path(tmp) / "sheet.png",
                title="KIRU test contact sheet",
                columns=1,
            )
            self.assertTrue(Path(sheet["path"]).exists())
            self.assertEqual(sheet["tiles"][0]["grid"], "A1")
            self.assertEqual(sheet["tiles"][0]["label"], "shot:bin1:001")

    def test_audio_silence_signal(self) -> None:
        result = analyze_audio(NARRATION, duration_sec=5)
        self.assertTrue(result["hasAudio"])
        self.assertTrue(result["silenceGaps"])
        self.assertIn("not a LUFS", result["note"])

    def test_whisper_word_timestamps(self) -> None:
        if not SPEECH_FIXTURE or not SPEECH_FIXTURE.exists():
            self.skipTest("Set KIRU_TEST_SPEECH to a speech fixture for Whisper word timestamps")
        result = media_transcript(SPEECH_FIXTURE, duration_sec=5, detail="full")
        self.assertIn("Imagine", result["text"])
        self.assertGreater(len(result["words"]), 5)
        self.assertIn("probability", result["words"][0])


class ProtocolTests(unittest.TestCase):
    def test_tool_schemas_and_annotations(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tools = build_tools(KiruSession([tmp, str(FIXTURE_DIR)]))
            self.assertGreaterEqual(len(tools), 25)
            for name, entry in tools.items():
                definition = entry["definition"]
                self.assertEqual(definition["name"], name)
                self.assertEqual(definition["inputSchema"]["type"], "object")
                self.assertIn("readOnlyHint", definition["annotations"])
                self.assertFalse(definition["annotations"]["openWorldHint"])

    def test_initialize_and_tool_error_shape(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            server = McpServer(KiruSession([tmp, str(FIXTURE_DIR)]))
            init = server.handle({
                "jsonrpc": "2.0", "id": 1, "method": "initialize",
                "params": {"protocolVersion": "2025-06-18"},
            })
            self.assertEqual(init["result"]["serverInfo"]["name"], "kiru-ai")
            error = server.handle({
                "jsonrpc": "2.0", "id": 2, "method": "tools/call",
                "params": {"name": "kiru_get_timeline", "arguments": {}},
            })
            self.assertTrue(error["result"]["isError"])
            self.assertIn("No project is open", error["result"]["content"][0]["text"])




class JudgeBlockerRegressionTests(unittest.TestCase):
    def _project_copy(self, root: Path) -> tuple[Path, dict]:
        project = load_project(STANDARD_PROJECT)
        path = root / "project.json"
        save_project(path, project)
        return path, project

    def test_no_roots_fail_closed(self) -> None:
        with self.assertRaises(KiruError):
            PathGuard([])
        with self.assertRaises(KiruError):
            PathGuard(None)

    def test_embedded_paths_validated(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            guard = PathGuard([tmp, str(FIXTURE_DIR)])
            _, project = self._project_copy(Path(tmp))
            project["audioClips"] = [{
                "id": "a1", "binId": "bin1", "src": "https://example.invalid/evil.mp3",
                "label": "x", "start": 0, "duration": 1, "trimIn": 0, "trimOut": 1,
            }]
            self.assertFalse(validate_project(project, guard, check_media_paths=True)["ok"])
            project["audioClips"] = []
            project["clips"][0]["bgRemoval"] = {"mode": "rembg", "maskPath": "/etc/passwd"}
            self.assertFalse(validate_project(project, guard, check_media_paths=True)["ok"])

    def test_validation_parity_rejects_bad_fields(self) -> None:
        mutations = [
            lambda p: p.update({"fps": "fast"}),
            lambda p: p["clips"][0].update({"trimOut": 9999}),
            lambda p: p["clips"][0].update(
                {"captionStart": 5, "captionEnd": 1, "captionText": "x"}),
            lambda p: p["clips"][0].update({"chromaKey": "green"}),
            lambda p: p["clips"][0].update(
                {"speedKeyframes": [{"t": 999, "speed": 2}]}),
            lambda p: p["clips"][0].update({"label": 42}),
        ]
        for mutate in mutations:
            project = load_project(STANDARD_PROJECT)
            mutate(project)
            self.assertFalse(validate_project(project)["ok"])

    def test_speed_ramp_split_preserves_duration(self) -> None:
        for easing in ("linear", "ease-in", "ease-out", "smooth", "fast-start", "slow-end"):
            project = load_project(STANDARD_PROJECT)
            clip = project["clips"][0]
            clip["trimIn"], clip["trimOut"] = 0, 5
            clip["speedKeyframes"] = [
                {"t": 0, "speed": 0.5, "easing": easing},
                {"t": 5, "speed": 2, "easing": easing},
            ]
            project["clips"] = [clip]
            before = clip_duration(clip)
            after, _ = apply_edit_plan(project, {"operations": [
                {"op": "split_clip", "clipId": clip["id"], "offsetSec": 1.0},
            ]})
            total = sum(clip_duration(c) for c in after["clips"])
            self.assertAlmostEqual(before, total, delta=0.01, msg=easing)

    def test_strict_bool_schema_and_overwrite(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            project_path, _ = self._project_copy(root)
            server = McpServer(KiruSession([tmp, str(FIXTURE_DIR)]))
            opened = server._call_tool({"name": "kiru_open_project",
                                        "arguments": {"projectPath": str(project_path)}})
            self.assertFalse(opened["isError"], opened)
            bad_bool = server._call_tool({"name": "kiru_apply_edit_plan", "arguments": {
                "plan": {"operations": [{"op": "set_project", "title": "x"}]},
                "dryRun": "false",
            }})
            self.assertTrue(bad_bool["isError"])
            unknown = server._call_tool({"name": "kiru_status", "arguments": {"nope": 1}})
            self.assertTrue(unknown["isError"])
            existing = root / "frame.png"
            existing.write_bytes(b"old")
            refused = server._call_tool({"name": "kiru_get_frame", "arguments": {
                "timeSec": 0.5, "outputPath": str(existing),
            }})
            self.assertTrue(refused["isError"])
            self.assertEqual(existing.read_bytes(), b"old")

    def test_external_change_blocks_commit(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            project_path, project = self._project_copy(root)
            server = McpServer(KiruSession([tmp, str(FIXTURE_DIR)]))
            server._call_tool({"name": "kiru_open_project",
                               "arguments": {"projectPath": str(project_path)}})
            project["title"] = "GUI edit"
            save_project(project_path, project)
            result = server._call_tool({"name": "kiru_apply_edit_plan", "arguments": {
                "plan": {"operations": [{"op": "set_project", "title": "AI edit"}]},
            }})
            self.assertTrue(result["isError"])
            self.assertIn("changed outside MCP", result["content"][0]["text"])


if __name__ == "__main__":
    unittest.main()
