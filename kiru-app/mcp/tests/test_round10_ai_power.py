#!/usr/bin/env python3
"""Round 10 AI-power proofs: velocity, honest extend, shot-match, caption
beat-highlight, recipes, effect schema, motion presets, effect graph."""

from __future__ import annotations

import copy
import json
import sys
import tempfile
import unittest
from pathlib import Path

MCP_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(MCP_DIR))

from kiru_ai_core import KiruError, apply_edit_plan, clip_duration  # noqa: E402
from kiru_ai_power import (  # noqa: E402
    VELOCITY_SHAPES, apply_easing_preset_plan, apply_effects_plan,
    beat_velocity_plan, caption_beat_highlight, effect_graph,
    effect_graph_plan, effect_schema, honest_extend, list_effects,
    list_motion_presets, recipe_from_clip, recipe_import_plan, shot_match,
    validate_effect_stack,
)
from kiru_mcp import KiruSession, build_tools  # noqa: E402


def project():
    return {
        "title": "Synthetic", "fps": 30, "width": 1280, "height": 720,
        "aspect": "16:9",
        "bin": [{"id": "bin1", "path": "clip.mp4", "label": "Clip",
                 "duration": 20, "fps": 30, "width": 320, "height": 180,
                 "hasAudio": True}],
        "clips": [{
            "id": "clip-1", "binId": "bin1", "src": "clip.mp4", "label": "C1",
            "trimIn": 0, "trimOut": 8, "preset": "SHONEN", "filter": "VIVID",
            "overlay": "fire", "sfx": "", "speed": 1, "volume": 1,
            "captionText": "NEON", "captionStart": 0, "captionEnd": 2,
            "autoCaptions": [], "captionAnim": "pop",
            "captionPosition": "bottom",
            "keyframes": [{"t": 0, "x": -8, "y": 0, "easing": "smooth"},
                          {"t": 4, "x": 8, "y": 0, "easing": "smooth"}],
        }],
        "audioClips": [],
    }


class VelocityTests(unittest.TestCase):
    def test_all_shapes_land_on_beats_and_preserve_duration(self):
        for shape in VELOCITY_SHAPES:
            with self.subTest(shape=shape):
                result = beat_velocity_plan(project(), "clip-1", shape,
                                            [2.0, 4.0, 6.0])
                self.assertTrue(all(b["withinOneFrame"] for b in result["beats"]),
                                result["beats"])
                self.assertTrue(result["durationPreserved"], result)
                after, _ = apply_edit_plan(project(), result["plan"])
                self.assertAlmostEqual(clip_duration(after["clips"][0]), 8.0,
                                       delta=1 / 30)

    def test_no_beats_is_teaching_error(self):
        with self.assertRaises(KiruError):
            beat_velocity_plan(project(), "clip-1", "whip-in", [99.0])


class HonestExtendTests(unittest.TestCase):
    def test_borrow_real_frames_exact(self):
        result = honest_extend(project(), "clip-1", 8.8)
        self.assertEqual(result["generatedFrames"], 0)
        self.assertEqual(result["chosen"], "borrow-frames")
        after, _ = apply_edit_plan(project(), result["plan"])
        self.assertAlmostEqual(clip_duration(after["clips"][0]), 8.8, places=3)

    def test_speed_ease_tail_labelled_and_exact(self):
        proj = project()
        proj["bin"][0]["duration"] = 8  # nothing to borrow
        result = honest_extend(proj, "clip-1", 9.6)
        self.assertEqual(result["chosen"], "speed-ease-tail")
        tail = next(o for o in result["options"]
                    if o["option"] == "speed-ease-tail")
        self.assertIn("TIME-STRETCH", tail["label"])
        after, _ = apply_edit_plan(proj, result["plan"])
        self.assertAlmostEqual(clip_duration(after["clips"][0]), 9.6, delta=0.02)

    def test_freeze_is_plan_only_not_faked(self):
        result = honest_extend(project(), "clip-1", 8.8, "freeze-zoom")
        self.assertIsNone(result["plan"])
        freeze = next(o for o in result["options"]
                      if o["option"] == "freeze-zoom")
        self.assertFalse(freeze["applyable"])


class ShotMatchTests(unittest.TestCase):
    def test_delta_e_improves_and_never_worse(self):
        close = shot_match({"meanRgb": [120, 130, 140]},
                           {"meanRgb": [100, 110, 120]}, "clip-1")
        self.assertLess(close["deltaEAfterSimulated"], close["deltaEBefore"])
        self.assertLess(close["deltaEAfterSimulated"], 2.0)
        far = shot_match({"meanRgb": [180, 140, 100]},
                         {"meanRgb": [90, 95, 110]})
        self.assertLessEqual(far["deltaEAfterSimulated"], far["deltaEBefore"])
        after, _ = apply_edit_plan(project(), close["plan"])
        self.assertEqual(after["clips"][0]["colExposure"],
                         close["patch"]["colExposure"])


class CaptionBeatTests(unittest.TestCase):
    def test_snapped_within_40ms_unsnapped_labelled(self):
        words = [{"text": "go", "startSec": 1.98, "endSec": 2.2},
                 {"text": "now", "startSec": 2.6, "endSec": 2.9},
                 {"text": "drop", "startSec": 4.03, "endSec": 4.3}]
        result = caption_beat_highlight(words, [2.0, 4.0])
        self.assertEqual(result["snappedCount"], 2)
        for row in result["words"]:
            if row["snappedToBeat"]:
                self.assertLessEqual(row["beatErrorMs"], 40)
        self.assertFalse(result["words"][1]["snappedToBeat"])
        self.assertIn("model", result["modelLimit"])


class RecipeTests(unittest.TestCase):
    def test_round_trip_identical_under_5kb(self):
        exported = recipe_from_clip(project(), "clip-1", "Neon whip")
        self.assertLess(exported["bytes"], 5120)
        fresh = project()
        fresh["clips"][0].update({"filter": "MONO", "overlay": "",
                                  "keyframes": [], "captionAnim": "none"})
        imported = recipe_import_plan(exported["recipe"], "clip-1")
        after, _ = apply_edit_plan(fresh, imported["plan"])
        re_exported = recipe_from_clip(after, "clip-1", "Neon whip")
        self.assertEqual(
            json.dumps(exported["recipe"], sort_keys=True),
            json.dumps(re_exported["recipe"], sort_keys=True))


class EffectSchemaTests(unittest.TestCase):
    def test_list_and_schema_compact(self):
        listing = list_effects()
        self.assertEqual(listing["count"], 10)
        schema = effect_schema("glitch")
        amount = next(p for p in schema["params"] if p["key"] == "amount")
        self.assertEqual((amount["min"], amount["max"]), (0, 0.12))
        self.assertLess(len(json.dumps(schema)), 1500)

    def test_out_of_range_error_names_legal_range(self):
        with self.assertRaises(KiruError) as ctx:
            validate_effect_stack([{"effect": "glitch", "amount": 9}])
        self.assertIn("0..0.12", str(ctx.exception))

    def test_applyable_stack_plans_and_shader_refused_honestly(self):
        result = apply_effects_plan("clip-1", [
            {"effect": "colour-grade", "colSaturation": 20},
            {"effect": "transform", "scaleX": 118}])
        after, _ = apply_edit_plan(project(), result["plan"])
        self.assertEqual(after["clips"][0]["colSaturation"], 20)
        self.assertEqual(after["clips"][0]["scaleX"], 118)
        with self.assertRaises(KiruError) as ctx:
            apply_effects_plan("clip-1", [{"effect": "glitch", "amount": 0.02}])
        self.assertIn("not applyable yet", str(ctx.exception))


class MotionPresetTests(unittest.TestCase):
    def test_presets_honest_about_gui_model(self):
        rows = {r["id"]: r for r in list_motion_presets()["presets"]}
        self.assertTrue(rows["overshoot"]["exceedsUnitRange"])
        self.assertFalse(rows["overshoot"]["guiRenderableExactly"])
        self.assertEqual(rows["overshoot"]["cubicBezier"], [0.34, 1.56, 0.64, 1.0])
        result = apply_easing_preset_plan(project(), "clip-1", "overshoot")
        self.assertFalse(result["exactInGuiModel"])
        self.assertIn("closest", result["honestLabel"])
        after, _ = apply_edit_plan(project(), result["plan"])
        self.assertEqual(after["clips"][0]["keyframes"][0]["easing"], "custom")
        self.assertLessEqual(after["clips"][0]["keyframes"][0]["cy"], 1.0)


class EffectGraphTests(unittest.TestCase):
    def test_graph_read_and_validated_ops(self):
        graph = effect_graph(project(), "clip-1")
        self.assertEqual(graph["stack"],
                         ["clip", "grade", "overlay", "caption", "output"])
        self.assertEqual(len(graph["edges"]), len(graph["nodes"]) - 1)
        result = effect_graph_plan(project(), "clip-1", [
            {"op": "bypass", "node": "overlay"},
            {"op": "setParam", "node": "grade", "param": "colSaturation",
             "value": 25}])
        after, _ = apply_edit_plan(project(), result["plan"])
        self.assertEqual(after["clips"][0]["overlay"], "")
        self.assertEqual(after["clips"][0]["colSaturation"], 25)
        with self.assertRaises(KiruError):
            effect_graph_plan(project(), "clip-1", [{"op": "reorder"}])
        with self.assertRaises(KiruError) as ctx:
            effect_graph_plan(project(), "clip-1", [
                {"op": "setParam", "node": "grade",
                 "param": "colSaturation", "value": 999}])
        self.assertIn("-100..100", str(ctx.exception))


class ToolSurfaceTests(unittest.TestCase):
    def test_new_tools_registered_and_dry_run(self):
        with tempfile.TemporaryDirectory() as tmp:
            session = KiruSession([tmp])
            tools = build_tools(session)
            for name in ("kiru_beat_velocity", "kiru_honest_extend",
                         "kiru_shot_match", "kiru_caption_beat_highlight",
                         "kiru_edit_recipe", "kiru_list_effects",
                         "kiru_effect_schema", "kiru_apply_effects",
                         "kiru_list_motion_presets", "kiru_apply_easing_preset",
                         "kiru_get_effect_graph", "kiru_plan_effect_graph"):
                self.assertIn(name, tools)
            self.assertEqual(len(tools), 41)
            path = Path(tmp) / "edit.json"
            tools["kiru_create_project"]["handler"](
                {"projectPath": str(path), "title": "T"})
            # Seed a clip directly in session state for dry-run proof.
            seeded = copy.deepcopy(project())
            media = str(Path(tmp) / "clip.mp4")
            Path(media).write_bytes(b"fixture")
            seeded["bin"][0]["path"] = media
            seeded["clips"][0]["src"] = media
            session.project = seeded
            result = tools["kiru_beat_velocity"]["handler"](
                {"clipId": "clip-1", "shape": "whip-in",
                 "beatOffsetsSec": [2.0, 4.0, 6.0]})
            self.assertTrue(result["dryRun"]["dryRun"])
            self.assertTrue(all(b["withinOneFrame"] for b in result["beats"]))


if __name__ == "__main__":
    unittest.main()
