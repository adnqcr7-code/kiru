#!/usr/bin/env python3
"""KIRU AI/MCP server — local stdio, no paid APIs, no arbitrary shell.

Run:
  python3 kiru_mcp.py --root ~/workspace/kiru --root ~/workspace/your_files

The server speaks newline-delimited JSON-RPC 2.0 (MCP stdio transport).
Stdout is protocol-only; diagnostics go to stderr.
"""

from __future__ import annotations

import argparse
import copy
import hashlib
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path
from typing import Any, Callable

sys.path.insert(0, str(Path(__file__).resolve().parent))

from kiru_ai_core import (  # noqa: E402
    EXPORT_PRESETS,
    KiruError,
    PathGuard,
    apply_edit_plan,
    atomic_write_text,
    canonical_json,
    clip_duration,
    create_checkpoint,
    ensure_valid,
    list_checkpoints,
    load_project,
    optional_number,
    project_hash,
    require_number,
    round3,
    save_project,
    source_time_for_output,
    stable_id,
    time_ref,
    timeline_geometry,
    timeline_summary,
    validate_project,
)
from kiru_ai_power import (  # noqa: E402
    apply_easing_preset_plan, apply_effects_plan, beat_velocity_plan,
    caption_beat_highlight, effect_graph, effect_graph_plan, effect_schema,
    honest_extend, list_effects, list_motion_presets, recipe_from_clip,
    recipe_import_plan, shot_match,
)
from kiru_ai_analysis import (  # noqa: E402
    analyze_audio,
    analyze_video,
    contact_sheet,
    extract_frame,
    image_content,
    media_rows,
    media_transcript,
    probe_media,
    project_transcript,
    storyboard_media,
    editing_evidence,
    storyboard_project,
    transcript_text,
    beat_cut_plan_ops,
    dead_air_ranges,
    punch_in_plan,
)

SERVER_NAME = "kiru-ai"
SERVER_VERSION = "1.3.0"
SUPPORTED_PROTOCOLS = ("2025-06-18", "2025-03-26", "2024-11-05")

AI_GUIDE = """# How an AI should edit with KIRU

1. Call kiru_status, then kiru_open_project (or kiru_create_project to start blank). Never guess clip ids or times.
2. Text-only model: call kiru_get_understanding_bundle first. It gives the
   timeline, transcript with timestamps, textual storyboard (shots, colour,
   motion, camera estimate, quality flags), audio silence/beat/loudness
   signals, and suggested cut points. Treat colour/motion/audio fields as
   measurements, not semantic understanding. OCR/object/person fields are
   null when no local model measured them — do not invent them.
3. Vision model: also call kiru_get_contact_sheet. Refer to tiles by grid
   coordinate (A1, B2...), shot id and timecode. Use kiru_get_frame for a
   closer look and crop/zoom for a circled region. Use rendered=true when
   captions, filters, overlays or transitions matter.
4. Build one small edit plan with a rationale and a reason per operation.
   Call kiru_validate_edit_plan (dry-run) and read the diff before applying.
5. Apply with kiru_apply_edit_plan. KIRU checkpoints first; kiru_undo and
   kiru_rollback restore earlier states.
6. Verify: kiru_get_timeline, kiru_render_preview or kiru_export, and for
   vision models kiru_before_after_sheet. Report measured duration/frames.
7. Responses are compact by default. Use responseMode="full" or explicit
   includeText/includeSignals/includeWords only when extra bytes are needed.
   Beat accents preserve timing; beat-cut suggestions are separate and
   speech-checked.
8. AI-power tools (1.3.0): kiru_beat_velocity (named speed shapes locked to
   beats), kiru_honest_extend (stretch/borrow, never generated frames),
   kiru_shot_match, kiru_caption_beat_highlight, kiru_edit_recipe,
   kiru_list_effects/kiru_effect_schema/kiru_apply_effects (discover legal
   ranges, do not guess), kiru_list_motion_presets/kiru_apply_easing_preset,
   kiru_get_effect_graph/kiru_plan_effect_graph. All plan-first: dry-run
   unless apply=true.
9. Safety: paths must stay inside the server's --root allowlist. There is
   no shell tool. True 9:16 export is not built; 9:16 is preview-only.
   Clip-owned audio is not mixed into export; A1 audio clips are.
"""

EDIT_PLAN_SCHEMA: dict[str, Any] = {
    "type": "object",
    "required": ["operations"],
    "properties": {
        "title": {"type": "string"},
        "rationale": {"type": "string"},
        "operations": {
            "type": "array",
            "minItems": 1,
            "maxItems": 200,
            "items": {
                "type": "object",
                "required": ["op"],
                "properties": {
                    "op": {
                        "type": "string",
                        "enum": [
                            "add_clip", "delete_clip", "move_clip", "reorder_clips",
                            "trim_clip", "split_clip", "select_ranges", "patch_clip",
                            "set_caption", "set_auto_captions", "apply_shot_look",
                            "apply_template", "add_audio", "delete_audio",
                            "move_audio", "trim_audio", "patch_audio", "set_project",
                        ],
                    },
                    "reason": {"type": "string"},
                },
            },
        },
    },
    "examples": [
        {
            "title": "Tighten opening",
            "rationale": "Storyboard shows a long first shot; transcript hook starts at 1.2s.",
            "operations": [
                {"op": "trim_clip", "clipId": "t1", "trimInSec": 1.0, "trimOutSec": 4.0,
                 "reason": "Remove slow lead-in before the hook."},
                {"op": "patch_clip", "clipId": "t2",
                 "patch": {"transitionIn": {"type": "dissolve", "durationSec": 0.5}},
                 "reason": "Soften the scene change."},
            ],
        }
    ],
    "operationFields": {
        "add_clip": "binId, optional id/index/trimInSec/trimOutSec/patch",
        "delete_clip": "clipId",
        "move_clip": "clipId, toIndex",
        "reorder_clips": "clipIds (every current id exactly once)",
        "trim_clip": "clipId, trimInSec/trimOutSec in source seconds",
        "split_clip": "clipId plus offsetSec inside clip OR atTimelineSec",
        "select_ranges": "ranges[{clipId,startOffsetSec,endOffsetSec,id?,transitionIn?}], optional clearAudio",
        "patch_clip": "clipId, patch{preset,filter,overlay,sfx,transitionIn,speed,volume,fades,transform,crop,colour,keyframes,speedKeyframes,mask,chromaKey,bgRemoval,autoCaptions,...}",
        "set_caption": "clipId, text, startSec, endSec, position, animation",
        "set_auto_captions": "clipId, cues[{start,end,text}] in clip-output seconds, max 42 chars/cue",
        "apply_shot_look": "clipId, look: pan|push|beat|moody|golden|caption-pop",
        "apply_template": "templateId: anime-beat-cut|talking-head|travel (replaces timeline; checkpointed)",
        "add_audio": "binId, startSec, trimInSec, trimOutSec, volume, fadeInSec, fadeOutSec",
        "delete_audio/move_audio/trim_audio/patch_audio": "audioId plus start/trim/patch fields",
        "set_project": "title, aspect (16:9|9:16 preview-only), hiddenTracks",
    },
    "operationSchemas": {
        op: {
            "type": "object",
            "required": ["op", *required],
            "properties": {
                "op": {"const": op},
                "reason": {"type": "string"},
                **{field: {"type": kind} for field, kind in fields.items()},
            },
        }
        for op, (required, fields) in {
            "add_clip": (["binId"], {"binId": "string", "id": "string", "index": "integer",
                                     "trimInSec": "number", "trimOutSec": "number", "patch": "object"}),
            "delete_clip": (["clipId"], {"clipId": "string"}),
            "move_clip": (["clipId", "toIndex"], {"clipId": "string", "toIndex": "integer"}),
            "reorder_clips": (["clipIds"], {"clipIds": "array"}),
            "trim_clip": (["clipId"], {"clipId": "string", "trimInSec": "number", "trimOutSec": "number"}),
            "split_clip": (["clipId"], {"clipId": "string", "offsetSec": "number", "atTimelineSec": "number"}),
            "select_ranges": (["ranges"], {"ranges": "array", "clearAudio": "boolean"}),
            "patch_clip": (["clipId", "patch"], {"clipId": "string", "patch": "object"}),
            "set_caption": (["clipId", "text"], {"clipId": "string", "text": "string",
                                                 "startSec": "number", "endSec": "number",
                                                 "position": "string", "animation": "string"}),
            "set_auto_captions": (["clipId", "cues"], {"clipId": "string", "cues": "array"}),
            "apply_shot_look": (["clipId", "look"], {"clipId": "string", "look": "string"}),
            "apply_template": (["templateId"], {"templateId": "string"}),
            "add_audio": (["binId"], {"binId": "string", "startSec": "number", "trimInSec": "number",
                                      "trimOutSec": "number", "volume": "number"}),
            "delete_audio": (["audioId"], {"audioId": "string"}),
            "move_audio": (["audioId", "startSec"], {"audioId": "string", "startSec": "number"}),
            "trim_audio": (["audioId"], {"audioId": "string", "trimInSec": "number", "trimOutSec": "number"}),
            "patch_audio": (["audioId", "patch"], {"audioId": "string", "patch": "object"}),
            "set_project": ([], {"title": "string", "aspect": "string", "hiddenTracks": "object"}),
        }.items()
    },
}


def _schema(properties: dict[str, Any], required: list[str] | None = None) -> dict[str, Any]:
    return {
        "type": "object",
        "properties": properties,
        "required": required or [],
        "additionalProperties": False,
    }


def _str(description: str) -> dict[str, Any]:
    return {"type": "string", "description": description}


def _num(description: str) -> dict[str, Any]:
    return {"type": "number", "description": description}


def _int(description: str) -> dict[str, Any]:
    return {"type": "integer", "description": description}


def _bool(description: str, default: bool | None = None) -> dict[str, Any]:
    schema: dict[str, Any] = {"type": "boolean", "description": description}
    if default is not None:
        schema["default"] = default
    return schema


def _enum(values: list[str], description: str) -> dict[str, Any]:
    return {"type": "string", "enum": values, "description": description}


def _bool_arg(args: dict[str, Any], name: str, default: bool = False) -> bool:
    value = args.get(name, default)
    if not isinstance(value, bool):
        raise KiruError(f"{name} must be true or false, not {value!r}.")
    return value


def _response_mode(args: dict[str, Any]) -> str:
    mode = args.get("responseMode", "compact")
    if mode not in {"compact", "full"}:
        raise KiruError("responseMode must be compact or full.")
    return str(mode)


def _optional_bool(args: dict[str, Any], name: str) -> bool | None:
    if name not in args:
        return None
    return _bool_arg(args, name, False)


PROJECT_PATH = _str("Project JSON path inside an allowlisted root. Omit to use the open project.")
OUTPUT_PATH = _str("Output path inside an allowlisted root.")
DETAIL = _enum(["summary", "standard", "full"], "Detail level; summary is most context-friendly.")


HISTORY_MAX_ENTRIES = 25
HISTORY_MAX_BYTES = 25_000_000


class KiruSession:
    def __init__(
        self,
        roots: list[str] | None = None,
        *,
        state_dir: str | None = None,
        kiru_bin: str | None = None,
    ) -> None:
        self.guard = PathGuard(roots)
        self.state_dir_arg = state_dir
        self.kiru_bin_arg = kiru_bin
        self.project_path: Path | None = None
        self.project: dict[str, Any] | None = None
        self.undo_stack: list[dict[str, Any]] = []
        self.redo_stack: list[dict[str, Any]] = []
        self.disk_hash: str | None = None

    # -- state paths -----------------------------------------------------
    def state_dir(self) -> Path:
        if self.state_dir_arg:
            path = self.guard.resolve(self.state_dir_arg)
        elif self.project_path is not None:
            path = self.project_path.parent / ".kiru-ai"
        else:
            path = self.guard.roots[0] / ".kiru-ai"
        path.mkdir(parents=True, exist_ok=True)
        return path

    def cache_dir(self) -> Path:
        path = self.state_dir() / "analysis-cache"
        path.mkdir(parents=True, exist_ok=True)
        return path

    def output_path(self, value: Any, default_name: str, *, overwrite: bool = False) -> Path:
        if value:
            path = self.guard.resolve(value)
            if path.exists() and not overwrite:
                raise KiruError(
                    f"Output already exists: {path}. Choose another outputPath "
                    "or set overwrite=true."
                )
        else:
            path = self.state_dir() / default_name
        path.parent.mkdir(parents=True, exist_ok=True)
        return path

    def _remember_disk(self) -> None:
        if self.project_path is not None and self.project_path.exists():
            self.disk_hash = hashlib.sha256(self.project_path.read_bytes()).hexdigest()
        else:
            self.disk_hash = None

    def check_external_change(self) -> None:
        if self.project_path is None or self.disk_hash is None:
            return
        if not self.project_path.exists():
            raise KiruError("Project file was deleted outside MCP. Reopen the project before editing.")
        current = hashlib.sha256(self.project_path.read_bytes()).hexdigest()
        if current != self.disk_hash:
            raise KiruError(
                "Project file changed outside MCP (GUI or another tool). "
                "Reopen it with kiru_open_project so edits do not clobber that change."
            )

    # -- project lifecycle ------------------------------------------------
    def open_project(self, value: Any) -> dict[str, Any]:
        path = self.guard.resolve(value, must_exist=True, kind="file")
        project = load_project(path)
        validation = validate_project(project, self.guard, check_media_paths=True)
        if validation["errors"]:
            raise KiruError(
                "Project cannot open safely: " + "; ".join(validation["errors"][:8])
            )
        self.project_path = path
        self.project = project
        self._remember_disk()
        self.undo_stack.clear()
        self.redo_stack.clear()
        return {
            "projectPath": str(path),
            "title": project.get("title"),
            "projectHash": project_hash(project),
            "validation": validation,
            "timeline": timeline_summary(project, detail="summary"),
            "note": "If the KIRU GUI is already open, reopen the project there after MCP edits; live sync is not built.",
        }

    def ensure_project(self, args: dict[str, Any]) -> tuple[Path, dict[str, Any]]:
        requested = args.get("projectPath")
        if requested:
            path = self.guard.resolve(requested, must_exist=True, kind="file")
            if self.project_path != path or self.project is None:
                self.open_project(str(path))
        if self.project_path is None or self.project is None:
            raise KiruError(
                "No project is open. Call kiru_open_project with a projectPath inside "
                f"an allowlisted root: {', '.join(str(r) for r in self.guard.roots)}."
            )
        return self.project_path, self.project

    def _prune_history(self) -> None:
        def project_bytes(project: dict[str, Any]) -> int:
            return len(canonical_json(project).encode("utf-8"))

        for stack in (self.undo_stack, self.redo_stack):
            while len(stack) > HISTORY_MAX_ENTRIES:
                stack.pop(0)
        # Combined byte budget over unique snapshots. Redo goes first, then
        # oldest undo. Keep at least the newest undo entry if possible.
        while True:
            seen: dict[str, int] = {}
            for entry in [*self.undo_stack, *self.redo_stack]:
                digest = project_hash(entry["project"])
                seen.setdefault(digest, project_bytes(entry["project"]))
            if sum(seen.values()) <= HISTORY_MAX_BYTES:
                return
            if self.redo_stack:
                self.redo_stack.pop(0)
            elif len(self.undo_stack) > 1:
                self.undo_stack.pop(0)
            else:
                return

    def _push_undo(self, label: str, project: dict[str, Any]) -> None:
        self.undo_stack.append({"label": label, "project": copy.deepcopy(project)})
        self._prune_history()

    def _push_redo(self, label: str, project: dict[str, Any]) -> None:
        self.redo_stack.append({"label": label, "project": copy.deepcopy(project)})
        self._prune_history()

    def _commit(self, after: dict[str, Any], label: str) -> dict[str, Any]:
        path, before = self.ensure_project({})
        self.check_external_change()
        ensure_valid(after, self.guard, check_media_paths=True)
        checkpoint = create_checkpoint(path, before, label)
        save_project(path, after)
        self._push_undo(label, before)
        self.redo_stack.clear()
        self.project = after
        self._remember_disk()
        return checkpoint

    def apply_plan(
        self,
        plan: dict[str, Any],
        *,
        dry_run: bool,
        response_mode: str = "compact",
        include_timeline: bool | None = None,
    ) -> dict[str, Any]:
        path, project = self.ensure_project({})
        after, info = apply_edit_plan(project, plan, self.guard, response_mode=response_mode)
        info["dryRun"] = dry_run
        info["responseMode"] = response_mode
        info["projectPath"] = str(path)
        if dry_run:
            info["note"] = "Dry-run only: project file was not changed."
            if include_timeline or response_mode == "full":
                info["previewTimeline"] = timeline_summary(after, detail="summary")
            return info
        info["checkpoint"] = self._commit(after, str(plan.get("title") or "AI edit plan"))
        if include_timeline or response_mode == "full":
            info["timeline"] = timeline_summary(after, detail="summary")
        return info

    # -- binary export ------------------------------------------------------
    def kiru_binary(self) -> Path:
        candidates: list[Path] = []
        if self.kiru_bin_arg:
            candidates.append(Path(self.kiru_bin_arg).expanduser())
        if os.environ.get("KIRU_BIN"):
            candidates.append(Path(os.environ["KIRU_BIN"]).expanduser())
        app_dir = Path(__file__).resolve().parent.parent
        candidates += [
            app_dir / "src-tauri" / "target" / "release" / "kiru-app",
            app_dir / "src-tauri" / "target" / "debug" / "kiru-app",
        ]
        for name in ("kiru-app", "kiru"):
            found = shutil.which(name)
            if found:
                candidates.append(Path(found))
        for candidate in candidates:
            if candidate.exists() and os.access(candidate, os.X_OK):
                return candidate
        raise KiruError(
            "KIRU binary not found. Build the release app or pass --kiru-bin / set KIRU_BIN. "
            "See AI-MCP.md setup."
        )

    def render_project(
        self,
        project: dict[str, Any],
        output: Path,
        *,
        preset: str = "720p30",
        overwrite: bool = True,
        use_cache: bool = False,
    ) -> dict[str, Any]:
        if preset not in EXPORT_PRESETS:
            raise KiruError(f"preset must be one of {', '.join(EXPORT_PRESETS)}.")
        ensure_valid(project, self.guard, check_media_paths=True)
        if output.exists() and not overwrite:
            raise KiruError(f"Output already exists: {output}. Choose another path or set overwrite=true.")
        digest = project_hash(project)
        meta_path = output.with_suffix(output.suffix + ".kiru.json")
        if use_cache and output.exists() and meta_path.exists():
            try:
                meta = json.loads(meta_path.read_text(encoding="utf-8"))
                if meta.get("projectHash") == digest and meta.get("preset") == preset:
                    return {**meta, "cached": True, "probe": probe_media(output)}
            except (OSError, json.JSONDecodeError):
                pass
        output.parent.mkdir(parents=True, exist_ok=True)
        preview_dir = self.state_dir() / "render-projects"
        preview_dir.mkdir(parents=True, exist_ok=True)
        temp_project = preview_dir / f"project-{digest[:16]}.json"
        save_project(temp_project, project)
        options = EXPORT_PRESETS[preset]
        binary = self.kiru_binary()
        argv = [
            str(binary), "--project", str(temp_project), "--export", str(output),
            "--export-width", str(options["width"]),
            "--export-height", str(options["height"]),
            "--export-fps", str(options["fps"]),
        ]
        app_dir = Path(__file__).resolve().parent.parent
        started = time.time()
        try:
            proc = subprocess.run(
                argv, cwd=str(app_dir) if app_dir.exists() else None,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                timeout=1200, check=False,
            )
        except subprocess.TimeoutExpired as exc:
            raise KiruError("KIRU export timed out after 1200s; try a shorter timeline.") from exc
        if proc.returncode != 0:
            tail = (proc.stderr or proc.stdout).decode("utf-8", "replace")[-1600:]
            raise KiruError(f"KIRU export failed (exit {proc.returncode}): {tail.strip()}")
        if not output.exists() or output.stat().st_size == 0:
            raise KiruError("KIRU export reported success but produced no file.")
        result = {
            "path": str(output),
            "uri": output.as_uri(),
            "preset": preset,
            "projectHash": digest,
            "renderSeconds": round3(time.time() - started),
            "cached": False,
            "probe": probe_media(output),
        }
        atomic_write_text(meta_path, canonical_json(result))
        return result


def _paginate(rows: list[Any], args: dict[str, Any], default_limit: int = 50) -> dict[str, Any]:
    offset = args.get("offset", 0)
    limit = args.get("limit", default_limit)
    if not isinstance(offset, int) or isinstance(offset, bool) or offset < 0:
        raise KiruError("offset must be a non-negative integer.")
    if not isinstance(limit, int) or isinstance(limit, bool) or not (1 <= limit <= 500):
        raise KiruError("limit must be an integer from 1 to 500.")
    return {
        "items": rows[offset:offset + limit],
        "offset": offset,
        "limit": limit,
        "total": len(rows),
        "nextOffset": offset + limit if offset + limit < len(rows) else None,
    }


def _select_contact_shots(shots: list[dict[str, Any]], max_tiles: int, selection: str) -> tuple[list[dict[str, Any]], int]:
    """Adaptive representative selection with duplicate avoidance."""
    if selection not in {"adaptive", "provided-order", "scene-change"}:
        raise KiruError("selection must be adaptive, provided-order, or scene-change.")
    # Duplicate candidates are identified by storyboard duplicate pairs when
    # present, otherwise by identical shot id/time/signature-like metadata.
    seen: set[tuple[Any, ...]] = set()
    deduped: list[dict[str, Any]] = []
    duplicates = 0
    for shot in shots:
        if shot.get("signature"):
            key = ("signature", shot.get("signature"))
        else:
            key = (
                shot.get("stableShotId") or shot.get("shotId"),
                round(float(shot.get("representativeTimeSec", shot.get("startSec", 0))), 3),
            )
        # Same shot sampled at different fractions is intentional when the
        # caller asked framesPerShot > 1; only exact time duplicates drop.
        if key in seen:
            duplicates += 1
            continue
        seen.add(key)
        deduped.append(shot)
    if selection == "provided-order" or len(deduped) <= max_tiles:
        return deduped[:max_tiles], duplicates
    chosen: dict[int, dict[str, Any]] = {}

    def add(shot: dict[str, Any]) -> None:
        chosen[id(shot)] = shot

    add(deduped[0])
    add(deduped[-1])
    ranked = sorted(
        deduped,
        key=lambda shot: -(
            float(shot.get("sceneChangeScore") or shot.get("cutScoreAtStart") or 0) * 2
            + float(shot.get("sharpness") or 0)
            - (0.5 if shot.get("qualityFlags") else 0)
        ),
    )
    for shot in ranked:
        if len(chosen) >= min(max_tiles, (max_tiles + 1) // 2):
            break
        add(shot)
    while len(chosen) < max_tiles:
        chosen_times = sorted(float(shot.get("representativeTimeSec", shot.get("startSec", 0))) for shot in chosen.values())
        best = None
        best_score = -1.0
        for shot in deduped:
            if id(shot) in chosen:
                continue
            t = float(shot.get("representativeTimeSec", shot.get("startSec", 0)))
            nearest_gap = min(abs(t - chosen_time) for chosen_time in chosen_times)
            score = nearest_gap + float(shot.get("sceneChangeScore") or shot.get("cutScoreAtStart") or 0)
            if score > best_score:
                best_score = score
                best = shot
        if best is None:
            break
        add(best)
    selected = sorted(chosen.values(), key=lambda shot: float(shot.get("representativeTimeSec", shot.get("startSec", 0))))
    return selected, duplicates


class KiruTools:
    def __init__(self, session: KiruSession) -> None:
        self.session = session

    def _media_path(self, args: dict[str, Any]) -> tuple[Path, str]:
        if args.get("mediaPath"):
            path = self.session.guard.resolve(args["mediaPath"], must_exist=True, kind="file")
            return path, stable_id("media", str(path))
        if args.get("mediaId"):
            _, project = self.session.ensure_project(args)
            for item in project.get("bin") or []:
                if item.get("id") == args["mediaId"]:
                    return (
                        self.session.guard.resolve(item.get("path"), must_exist=True, kind="file"),
                        str(item["id"]),
                    )
            ids = ", ".join(str(b.get("id")) for b in project.get("bin") or [])
            raise KiruError(f"Unknown mediaId {args['mediaId']!r}. Current media ids: {ids}.")
        raise KiruError("Provide mediaId from kiru_list_media or mediaPath inside an allowlisted root.")

    # -- read tools ---------------------------------------------------------
    def status(self, args: dict[str, Any]) -> dict[str, Any]:
        session = self.session
        binary = None
        try:
            binary = str(session.kiru_binary())
        except KiruError:
            pass
        return {
            "server": SERVER_NAME,
            "version": SERVER_VERSION,
            "roots": [str(r) for r in session.guard.roots],
            "openProject": str(session.project_path) if session.project_path else None,
            "projectTitle": session.project.get("title") if session.project else None,
            "kiruBinary": binary,
            "capabilities": {
                "transcript": "faster-whisper tiny.en/base.en via existing sidecar",
                "storyboard": "FFmpeg sampled-frame shot/colour/motion analysis",
                "audio": "silence, loud peaks, onset/beat estimate, dBFS",
                "vision": "labelled contact sheets, frames, crop/zoom, before/after",
                "ocr": bool(shutil.which("tesseract")),
                "personDetection": "optional MediaPipe selfie segmentation",
                "objectDetection": False,
                "speakerDiarisation": False,
                "true9x16Export": False,
            },
            "guideResource": "kiru://guide/ai-editing",
        }

    def open_project(self, args: dict[str, Any]) -> dict[str, Any]:
        if not args.get("projectPath"):
            raise KiruError("kiru_open_project needs projectPath.")
        return self.session.open_project(args["projectPath"])

    def create_project(self, args: dict[str, Any]) -> dict[str, Any]:
        """Start blank (research #1: outside AI could not create a project)."""
        if not args.get("projectPath"):
            raise KiruError("kiru_create_project needs projectPath (new .json inside a root). Example: {\"projectPath\":\".../my-edit.json\",\"title\":\"My edit\"}")
        path = self.session.guard.resolve(args["projectPath"], must_exist=False, kind="file")
        if path.exists() and not _bool_arg(args, "overwrite", False):
            raise KiruError(f"{path} already exists; pass overwrite=true to replace it, or kiru_open_project to open it.")
        title = args.get("title") or "Untitled KIRU project"
        if not isinstance(title, str) or not title.strip():
            raise KiruError("title must be a non-empty string.")
        aspect = args.get("aspect", "16:9")
        if aspect not in {"16:9", "9:16"}:
            raise KiruError("aspect must be '16:9' or '9:16' (9:16 preview-only).")
        project = {
            "title": title.strip(), "fps": 30, "width": 1280, "height": 720,
            "aspect": aspect, "bin": [], "clips": [], "audioClips": [],
            "hiddenTracks": {},
        }
        ensure_valid(project, self.session.guard)
        path.parent.mkdir(parents=True, exist_ok=True)
        save_project(path, project)
        opened = self.session.open_project(str(path))
        return {**opened, "created": True,
                "nextSteps": ["kiru_add_media for each clip, then an edit plan with add_clip ops."]}

    def list_media(self, args: dict[str, Any]) -> dict[str, Any]:
        _, project = self.session.ensure_project(args)
        rows = media_rows(project, self.session.guard, probe=_bool_arg(args, "probe", False))
        return {"media": _paginate(rows, args)}

    def add_media(self, args: dict[str, Any]) -> dict[str, Any]:
        _, project = self.session.ensure_project(args)
        path = self.session.guard.resolve(args.get("mediaPath"), must_exist=True, kind="file")
        for item in project.get("bin") or []:
            if Path(str(item.get("path"))).expanduser() == path:
                return {"mediaId": item.get("id"), "alreadyInBin": True, "path": str(path)}
        probe = probe_media(path)
        if not probe["hasVideo"] and not probe["hasAudio"]:
            raise KiruError(f"{path} has no video or audio stream KIRU can use.")
        after = copy.deepcopy(project)
        existing = {
            str(item.get("id"))
            for key in ("bin", "clips", "audioClips")
            for item in (after.get(key) or [])
        }
        counter = 1
        while f"bin-ai-{counter}" in existing:
            counter += 1
        item = {
            "id": args.get("mediaId") or f"bin-ai-{counter}",
            "path": str(path),
            "label": args.get("label") or path.stem,
            "duration": probe["durationSec"],
            "fps": probe.get("fps") or 30,
            "width": probe.get("width") or 0,
            "height": probe.get("height") or 0,
            "hasAudio": probe["hasAudio"],
            "thumbPath": "",
        }
        if item["id"] in existing:
            raise KiruError(f"mediaId {item['id']!r} already exists; choose another id.")
        after.setdefault("bin", []).append(item)
        checkpoint = self.session._commit(after, f"Add media {path.name}")
        return {"media": item, "probe": probe, "checkpoint": checkpoint}

    def get_timeline(self, args: dict[str, Any]) -> dict[str, Any]:
        _, project = self.session.ensure_project(args)
        mode = _response_mode(args)
        result = timeline_summary(
            project,
            detail=args.get("detail", "standard"),
            offset=args.get("offset", 0),
            limit=args.get("limit", 50),
            include_text=_optional_bool(args, "includeText") if "includeText" in args else True,
        )
        result["responseMode"] = mode
        return result

    def validate_project_tool(self, args: dict[str, Any]) -> dict[str, Any]:
        _, project = self.session.ensure_project(args)
        return validate_project(project, self.session.guard, check_media_paths=True)

    def get_transcript(self, args: dict[str, Any]) -> dict[str, Any]:
        scope = args.get("scope", "project")
        mode = _response_mode(args)
        full = mode == "full"
        options = {
            "offset": args.get("offset", 0),
            "limit": args.get("limit", 100),
            "include_text": _optional_bool(args, "includeText") if "includeText" in args else full,
            "include_signals": _optional_bool(args, "includeSignals") if "includeSignals" in args else full,
            "include_words": _optional_bool(args, "includeWords") if "includeWords" in args else (full or args.get("detail") == "full"),
        }
        if scope == "media":
            path, _ = self._media_path(args)
            result = media_transcript(
                path,
                start_sec=optional_number(args.get("startSec"), "startSec", 0, minimum=0),
                duration_sec=optional_number(args.get("durationSec"), "durationSec", 0, minimum=0),
                model=args.get("model", "tiny.en"),
                cache_dir=self.session.cache_dir(),
                detail=args.get("detail", "standard"),
                **options,
            )
        else:
            _, project = self.session.ensure_project(args)
            result = project_transcript(
                project, self.session.guard,
                transcribe_missing=_bool_arg(args, "transcribeMissing", False),
                model=args.get("model", "tiny.en"),
                cache_dir=self.session.cache_dir(),
                detail=args.get("detail", "standard"),
                **options,
            )
        result["responseMode"] = mode
        return result

    def get_storyboard(self, args: dict[str, Any]) -> dict[str, Any]:
        scope = args.get("scope", "project")
        detail = args.get("detail", "standard")
        mode = _response_mode(args)
        transcript = None
        if scope == "media":
            path, media_id = self._media_path(args)
            if args.get("transcribe"):
                transcript = media_transcript(
                    path,
                    start_sec=optional_number(args.get("startSec"), "startSec", 0, minimum=0),
                    duration_sec=optional_number(args.get("durationSec"), "durationSec", 0, minimum=0),
                    model=args.get("model", "tiny.en"),
                    cache_dir=self.session.cache_dir(),
                )
            result = storyboard_media(
                path, media_id=media_id,
                start_sec=optional_number(args.get("startSec"), "startSec", 0, minimum=0),
                duration_sec=optional_number(args.get("durationSec"), "durationSec", 0, minimum=0),
                transcript=transcript,
                include_audio=_bool_arg(args, "includeAudio", True),
                include_ocr=_bool_arg(args, "includeOcr", False),
                include_person=_bool_arg(args, "includePerson", False),
            )
        else:
            _, project = self.session.ensure_project(args)
            transcript = project_transcript(
                project, self.session.guard,
                transcribe_missing=_bool_arg(args, "transcribe", False),
                model=args.get("model", "tiny.en"),
                cache_dir=self.session.cache_dir(),
            )
            result = storyboard_project(
                project, self.session.guard, transcript=transcript,
                include_audio=_bool_arg(args, "includeAudio", True),
                include_ocr=_bool_arg(args, "includeOcr", False),
                include_person=_bool_arg(args, "includePerson", False),
                cache_dir=self.session.cache_dir(),
            )
            if _optional_bool(args, "includeTranscriptText") or mode == "full":
                result["transcriptText"] = transcript["text"]
        page = _paginate(result["shots"], args, default_limit=50)
        result["shots"] = page["items"]
        result["shotCount"] = page["total"]
        result["page"] = {k: v for k, v in page.items() if k != "items"}
        result["shotPagination"] = result["page"]
        include_text = _optional_bool(args, "includeText")
        if include_text is None:
            include_text = mode == "full"
        if include_text:
            text_lines = str(result.get("text") or "").splitlines()
            if len(text_lines) > 1:
                offset = page["offset"]
                result["text"] = "\n".join(
                    [text_lines[0]] + text_lines[1 + offset:1 + offset + len(page["items"])]
                )
            result["textScope"] = "page"
        else:
            result.pop("text", None)
        if detail == "summary":
            audio = result.pop("audio", []) or []
            result["audioSummary"] = [
                {
                    "audioId": row.get("audioId"),
                    "silenceGapCount": len(row.get("silenceGaps") or []),
                    "loudPeakCount": len(row.get("loudPeaks") or []),
                    "beatMarkerCount": len(row.get("beatMarkersSec") or []),
                    "estimatedBpm": row.get("estimatedBpm"),
                    "beatConfidence": row.get("beatConfidence"),
                }
                for row in audio
            ]
            result["shots"] = [
                {key: shot.get(key) for key in (
                    "shotId", "clipId", "startSec", "endSec", "durationSec",
                    "dominantColor", "brightness", "motionAmount",
                    "cameraMoveEstimate", "qualityFlags", "transcript",
                )}
                for shot in result["shots"]
            ]
        elif detail == "standard":
            for shot in result["shots"]:
                shot.pop("ocrText", None)
                objects = shot.pop("objects", None)
                shot["objectCount"] = len(objects) if isinstance(objects, list) else None
        result["detail"] = detail
        result["responseMode"] = mode
        return result

    def analyze_media(self, args: dict[str, Any]) -> dict[str, Any]:
        path, media_id = self._media_path(args)
        start = optional_number(args.get("startSec"), "startSec", 0, minimum=0)
        duration = optional_number(args.get("durationSec"), "durationSec", 0, minimum=0)
        transcript = None
        if args.get("transcribe"):
            transcript = media_transcript(
                path, start_sec=start, duration_sec=duration,
                model=args.get("model", "tiny.en"),
                cache_dir=self.session.cache_dir(),
                detail=args.get("detail", "standard"),
            )
        return {
            "mediaId": media_id,
            "probe": probe_media(path),
            "video": analyze_video(path, start_sec=start, duration_sec=duration),
            "audio": analyze_audio(
                path, start_sec=start, duration_sec=duration,
                transcript_cues=(transcript or {}).get("cues"),
            ),
            "transcript": transcript,
        }

    def understanding_bundle(self, args: dict[str, Any]) -> dict[str, Any]:
        _, project = self.session.ensure_project(args)
        detail = args.get("detail", "summary")  # summary-by-default (token efficiency)
        if detail not in {"summary", "standard", "full"}:
            raise KiruError("detail must be summary, standard, or full.")
        mode = _response_mode(args) if "responseMode" in args else ("full" if detail == "full" else "compact")
        full_transcript = project_transcript(
            project, self.session.guard,
            transcribe_missing=_bool_arg(args, "transcribeMissing", False),
            model=args.get("model", "tiny.en"),
            cache_dir=self.session.cache_dir(),
            detail="full",
        )
        full_storyboard = storyboard_project(
            project, self.session.guard, transcript=full_transcript,
            include_audio=True,
            include_ocr=_bool_arg(args, "includeOcr", False),
            include_person=_bool_arg(args, "includePerson", False),
            cache_dir=self.session.cache_dir(),
        )
        audio_rows = full_storyboard.get("audio") or []
        audio_evidence = {
            "silenceGaps": [gap for row in audio_rows for gap in row.get("silenceGaps") or []],
            "loudPeaks": [peak for row in audio_rows for peak in row.get("loudPeaks") or []],
            "beatMarkersSec": [beat for row in audio_rows for beat in row.get("beatMarkersSec") or []],
        }
        evidence = editing_evidence(full_transcript["cues"], full_storyboard, audio_evidence)

        transcript_limit = 20 if detail == "summary" else 100 if detail == "standard" else None
        transcript = project_transcript(
            project, self.session.guard,
            transcribe_missing=False,
            model=args.get("model", "tiny.en"),
            cache_dir=self.session.cache_dir(),
            detail=detail,
            offset=args.get("transcriptOffset", 0),
            limit=args.get("transcriptLimit", transcript_limit),
            include_text=_optional_bool(args, "includeTranscriptText") if "includeTranscriptText" in args else mode == "full",
            include_signals=_optional_bool(args, "includeSignals") if "includeSignals" in args else detail != "summary",
            include_words=_optional_bool(args, "includeWords") if "includeWords" in args else detail == "full",
        )
        # project_transcript above re-reads stored captions; if Whisper was
        # needed, full_transcript is authoritative for cue content.
        if full_transcript.get("wordTimestampsAvailable") or len(full_transcript["cues"]) != transcript.get("cueCount"):
            from kiru_ai_analysis import paginate_transcript_result
            transcript = paginate_transcript_result(
                full_transcript,
                offset=args.get("transcriptOffset", 0),
                limit=args.get("transcriptLimit", transcript_limit),
                include_text=_optional_bool(args, "includeTranscriptText") if "includeTranscriptText" in args else mode == "full",
                include_signals=_optional_bool(args, "includeSignals") if "includeSignals" in args else detail != "summary",
                include_words=_optional_bool(args, "includeWords") if "includeWords" in args else detail == "full",
            )

        storyboard = dict(full_storyboard)
        shot_limit = 20 if detail == "summary" else 100 if detail == "standard" else None
        shot_page = _paginate(
            storyboard.get("shots") or [],
            {"offset": args.get("storyboardOffset", 0), "limit": args.get("storyboardLimit", shot_limit)},
            default_limit=shot_limit or len(storyboard.get("shots") or []),
        )
        storyboard["shots"] = shot_page["items"]
        storyboard["shotCount"] = shot_page["total"]
        storyboard["page"] = {k: v for k, v in shot_page.items() if k != "items"}
        if detail == "summary":
            storyboard["shots"] = [
                {key: shot.get(key) for key in (
                    "shotId", "clipId", "startSec", "endSec", "durationSec",
                    "dominantColor", "brightness", "motionAmount",
                    "cameraMoveEstimate", "qualityFlags", "transcript",
                )}
                for shot in storyboard["shots"]
            ]
            storyboard["audioSummary"] = [
                {
                    "audioId": row.get("audioId"),
                    "silenceGapCount": len(row.get("silenceGaps") or []),
                    "loudPeakCount": len(row.get("loudPeaks") or []),
                    "beatMarkerCount": len(row.get("beatMarkersSec") or []),
                    "estimatedBpm": row.get("estimatedBpm"),
                    "beatConfidence": row.get("beatConfidence"),
                }
                for row in audio_rows
            ]
            storyboard.pop("audio", None)
        elif detail == "standard":
            standard_shots = []
            for original in storyboard["shots"]:
                shot = dict(original)
                shot.pop("ocrText", None)
                objects = shot.pop("objects", None)
                shot["objectCount"] = len(objects) if isinstance(objects, list) else None
                standard_shots.append(shot)
            storyboard["shots"] = standard_shots
        include_storyboard_text = _optional_bool(args, "includeStoryboardText")
        if include_storyboard_text is None:
            include_storyboard_text = mode == "full"
        if include_storyboard_text:
            lines = str(storyboard.get("text") or "").splitlines()
            if len(lines) > 1:
                offset = shot_page["offset"]
                storyboard["text"] = "\n".join([lines[0]] + lines[1 + offset:1 + offset + len(shot_page["items"])])
            storyboard["textScope"] = "page"
        else:
            storyboard.pop("text", None)

        timeline = timeline_summary(
            project, detail=detail,
            include_text=_optional_bool(args, "includeTimelineText") if "includeTimelineText" in args else mode == "full",
        )
        result: dict[str, Any] = {
            "detail": detail,
            "responseMode": mode,
            "timeline": timeline,
            "transcript": transcript,
            "storyboard": storyboard,
            "editingEvidence": (
                {
                    "kind": evidence["kind"],
                    "opening": evidence["opening"],
                    "ending": evidence["ending"],
                    "hookAudit": evidence["hookAudit"],
                    "pacing": evidence["pacing"],
                    "repeatedInformation": evidence["repeatedInformation"],
                    "unnecessaryPauseCandidates": evidence["unnecessaryPauseCandidates"][:20],
                    "unknowns": evidence["unknowns"],
                }
                if detail == "summary" else {
                    **evidence,
                    "hookPayoffLinks": evidence["hookPayoffLinks"][:5],
                    "unnecessaryPauseCandidates": evidence["unnecessaryPauseCandidates"][:20],
                    "narrativeContinuity": evidence["narrativeContinuity"][:50],
                    "dialogueShotSync": (evidence["dialogueShotSync"] or [])[:50] if evidence["dialogueShotSync"] is not None else None,
                    "visualContinuity": (evidence["visualContinuity"] or [])[:50] if evidence["visualContinuity"] is not None else None,
                }
                if detail == "standard" else evidence
            ),
            "limits": [
                "Colour/motion/audio are local measurements, not semantic understanding.",
                "OCR/object/speaker labels are absent unless measured.",
                "Editing evidence is deterministic measurement/lexical overlap, not semantic editing judgment.",
            ],
        }
        if detail != "summary":
            result["media"] = media_rows(project, self.session.guard)
        if mode == "full":
            result["text"] = "\n\n".join([
                "TIMELINE\n" + timeline_summary(project, detail=detail)["text"],
                "TRANSCRIPT\n" + full_transcript["text"],
                "STORYBOARD\n" + full_storyboard["text"],
                "LIMITS\n" + "\n".join(result["limits"]),
            ])
            result["nextSteps"] = [
                "Use shot/clip/cue ids exactly as returned.",
                "Dry-run an edit plan with kiru_validate_edit_plan before applying.",
                "Vision models: call kiru_get_contact_sheet and cite grid coordinates.",
            ]
        return result

    # -- vision tools ---------------------------------------------------------
    def _timeline_source_frame(self, project: dict[str, Any], time_sec: float) -> tuple[Path, float, dict[str, Any]]:
        geom = timeline_geometry(project)
        if time_sec < 0 or time_sec > geom["total"]:
            raise KiruError(
                f"timeSec {time_sec} is outside the timeline 0–{geom['total']:.3f}s."
            )
        clips = project.get("clips") or []
        for index, clip in enumerate(clips):
            start, end = geom["starts"][index], geom["starts"][index] + geom["durations"][index]
            if start <= time_sec < end or (index == len(clips) - 1 and time_sec <= end):
                offset = min(geom["durations"][index], max(0.0, time_sec - start))
                source = float(clip.get("trimIn") or 0) + source_time_for_output(clip, offset)
                path = self.session.guard.resolve(clip.get("src"), must_exist=True, kind="file")
                return path, source, {"clipId": clip.get("id"), "clipOffsetSec": round3(offset)}
        raise KiruError("No clip covers that timeline time.")

    def get_frame(self, args: dict[str, Any]) -> dict[str, Any]:
        time_sec = require_number(args.get("timeSec"), "timeSec", minimum=0)
        width = args.get("width", 960)
        if not isinstance(width, int) or isinstance(width, bool) or not (160 <= width <= 1920):
            raise KiruError("width must be an integer from 160 to 1920.")
        crop = args.get("crop")
        if args.get("cropPoint"):
            point = args["cropPoint"]
            if not isinstance(point, dict):
                raise KiruError("cropPoint must be {x,y,zoom?} with normalised x/y.")
            zoom = optional_number(point.get("zoom"), "cropPoint.zoom", 2.5, minimum=1, maximum=8)
            size = 1.0 / zoom
            crop = {
                "x": min(max(0.0, float(point.get("x", 0.5)) - size / 2), 1 - size),
                "y": min(max(0.0, float(point.get("y", 0.5)) - size / 2), 1 - size),
                "width": size, "height": size,
            }
        output = self.session.output_path(
            args.get("outputPath"),
            f"frames/frame-{int(time_sec * 1000)}.png",
            overwrite=_bool_arg(args, "overwrite", False),
        )
        metadata: dict[str, Any] = {}
        if args.get("scope", "project") == "media":
            path, media_id = self._media_path(args)
            metadata = {"mediaId": media_id, "sourcePath": str(path), "rendered": False}
            result = extract_frame(path, time_sec, output, width=width, crop=crop)
        elif args.get("rendered"):
            _, project = self.session.ensure_project(args)
            preview = self.session.state_dir() / "previews" / f"preview-{project_hash(project)[:16]}.mp4"
            render = self.session.render_project(project, preview, use_cache=True)
            metadata = {"rendered": True, "preview": render}
            result = extract_frame(preview, time_sec, output, width=width, crop=crop)
        else:
            _, project = self.session.ensure_project(args)
            path, source_time, clip_info = self._timeline_source_frame(project, time_sec)
            metadata = {
                "rendered": False, **clip_info,
                "sourcePath": str(path), "sourceTimeSec": round3(source_time),
                "note": "Source frame: captions/filters/overlays/transitions are not applied. Use rendered=true for the edited look.",
            }
            result = extract_frame(path, source_time, output, width=width, crop=crop)
            result["timeSec"] = round3(time_sec)
            result["time"] = time_ref(time_sec)
        return {**result, **metadata, "_images": [result["path"]]}

    def get_contact_sheet(self, args: dict[str, Any]) -> dict[str, Any]:
        max_tiles = args.get("maxTiles", 12)
        columns = args.get("columns", 3)
        if not isinstance(max_tiles, int) or isinstance(max_tiles, bool) or not (1 <= max_tiles <= 36):
            raise KiruError("maxTiles must be an integer from 1 to 36.")
        if not isinstance(columns, int) or isinstance(columns, bool) or not (1 <= columns <= 6):
            raise KiruError("columns must be an integer from 1 to 6.")
        output = self.session.output_path(args.get("outputPath"), "contact-sheets/contact-sheet.png", overwrite=_bool_arg(args, "overwrite", False))
        frame_dir = self.session.state_dir() / "frames" / f"sheet-{int(time.time() * 1000)}"
        frame_dir.mkdir(parents=True, exist_ok=True)
        items = []
        if args.get("scope", "project") == "media":
            path, media_id = self._media_path(args)
            transcript = None
            if args.get("transcribe"):
                transcript = media_transcript(
                    path, model=args.get("model", "tiny.en"),
                    cache_dir=self.session.cache_dir(),
                )
            board = storyboard_media(path, media_id=media_id, transcript=transcript)
            shots, duplicate_count = _select_contact_shots(
                board["shots"], max_tiles, args.get("selection", "adaptive")
            )
            candidate_count = len(board["shots"])
            for i, shot in enumerate(shots):
                frame_path = frame_dir / f"tile-{i:02d}.png"
                extract_frame(path, shot["representativeTimeSec"], frame_path, width=640, crop=args.get("crop"))
                items.append({
                    "framePath": str(frame_path),
                    "label": shot["shotId"],
                    "timeSec": shot["representativeTimeSec"],
                    "detail": (
                        f"Caption: {shot['transcript'] or '(none)'}\n"
                        f"Colour/motion: {shot['dominantColor']}, {shot['cameraMoveEstimate']}"
                    ),
                })
            title = f"KIRU contact sheet — {path.name}"
            rendered = False
        else:
            _, project = self.session.ensure_project(args)
            transcript = project_transcript(
                project, self.session.guard,
                transcribe_missing=_bool_arg(args, "transcribe", False),
                model=args.get("model", "tiny.en"),
                cache_dir=self.session.cache_dir(),
            )
            board = storyboard_project(
                project, self.session.guard, transcript=transcript, include_audio=False,
            )
            frames_per_shot = args.get("framesPerShot", 2)
            if not isinstance(frames_per_shot, int) or isinstance(frames_per_shot, bool) \
                    or not (1 <= frames_per_shot <= 3):
                raise KiruError("framesPerShot must be an integer from 1 to 3.")
            shots = []
            for shot in board["shots"]:
                if frames_per_shot == 1:
                    fractions = [0.5]
                elif frames_per_shot == 2:
                    fractions = [0.25, 0.75]
                else:
                    fractions = [0.15, 0.5, 0.85]
                for frame_index, fraction in enumerate(fractions, 1):
                    sample = dict(shot)
                    sample["representativeTimeSec"] = round3(
                        float(shot["startSec"]) + fraction * float(shot["durationSec"])
                    )
                    sample["frameLabel"] = f"{frame_index}/{frames_per_shot}"
                    shots.append(sample)
            candidate_count = len(shots)
            shots, duplicate_count = _select_contact_shots(
                shots, max_tiles, args.get("selection", "adaptive")
            )
            rendered = _bool_arg(args, "rendered", False)
            preview = None
            if rendered:
                preview = self.session.state_dir() / "previews" / f"preview-{project_hash(project)[:16]}.mp4"
                self.session.render_project(project, preview, use_cache=True)
            for i, shot in enumerate(shots):
                frame_path = frame_dir / f"tile-{i:02d}.png"
                if rendered and preview is not None:
                    extract_frame(preview, shot["representativeTimeSec"], frame_path, width=640, crop=args.get("crop"))
                else:
                    path, source_time, _ = self._timeline_source_frame(
                        project, shot["representativeTimeSec"]
                    )
                    extract_frame(path, source_time, frame_path, width=640, crop=args.get("crop"))
                items.append({
                    "framePath": str(frame_path),
                    "label": f"{shot['shotId']} {shot.get('frameLabel', '')}".strip(),
                    "timeSec": shot["representativeTimeSec"],
                    "detail": (
                        f"Caption: {shot['transcript'] or '(none)'}\n"
                        f"Colour/motion: {shot['dominantColor']}, {shot['cameraMoveEstimate']}"
                    ),
                })
            title = f"KIRU contact sheet — {project.get('title')}"
        result = contact_sheet(
            items, output, title=title, columns=columns,
            subtitle=(
                "RENDERED frames (captions/filters/transitions applied) · "
                "Timecode MM:SS:FF @ 30fps · cite grid + shot ID"
                if rendered else
                "SOURCE frames (captions/filters/overlays NOT applied) · "
                "Timecode MM:SS:FF @ 30fps · cite grid + shot ID"
            ),
        )
        result["rendered"] = rendered
        result["selection"] = args.get("selection", "adaptive")
        result["candidateCount"] = candidate_count
        result["duplicateCount"] = duplicate_count
        result["tileCount"] = len(result.get("tiles") or [])
        for tile, shot in zip(result.get("tiles") or [], shots):
            tile["evidence"] = {
                "shotId": shot.get("shotId"),
                "timeSec": shot.get("representativeTimeSec"),
                "timecode": time_ref(float(shot.get("representativeTimeSec", 0)))["timecode"],
                "sceneChangeScore": shot.get("sceneChangeScore", shot.get("cutScoreAtStart")),
                "qualityFlags": shot.get("qualityFlags"),
                "crop": args.get("crop"),
            }
        result["note"] = (
            "Rendered preview frames include captions/filters/transitions."
            if rendered else
            "Source frames: captions/filters/overlays/transitions are not applied."
        )
        result["_images"] = [result["path"]]
        return result

    def before_after_sheet(self, args: dict[str, Any]) -> dict[str, Any]:
        _, current = self.session.ensure_project(args)
        before = current
        if args.get("beforeProjectPath"):
            before_path = self.session.guard.resolve(
                args["beforeProjectPath"], must_exist=True, kind="file"
            )
            before = load_project(before_path)
        if args.get("afterProjectPath"):
            after_path = self.session.guard.resolve(
                args["afterProjectPath"], must_exist=True, kind="file"
            )
            after = load_project(after_path)
        elif args.get("plan"):
            after, _ = apply_edit_plan(before, args["plan"], self.session.guard)
        else:
            raise KiruError("Provide plan or afterProjectPath for the AFTER side.")
        samples = args.get("sampleFractions", [0.1, 0.35, 0.6, 0.85])
        if not isinstance(samples, list) or not (1 <= len(samples) <= 8):
            raise KiruError("sampleFractions must be an array of 1–8 numbers from 0 to 1.")
        fractions = [require_number(v, "sampleFractions[]", minimum=0, maximum=1) for v in samples]
        if args.get("plan"):
            geom = timeline_geometry(before)
            targeted: list[float] = []
            for op in args["plan"].get("operations") or []:
                clip_id = op.get("clipId")
                for index, clip in enumerate(before.get("clips") or []):
                    if clip.get("id") == clip_id:
                        start = geom["starts"][index]
                        duration = geom["durations"][index]
                        # Transition midpoint + clip centre verify the change.
                        if clip.get("transitionIn") or op.get("op") in ("patch_clip", "apply_shot_look"):
                            targeted.append(start + min(0.25, duration / 4))
                        targeted.append(start + duration / 2)
            total_before = geom["total"] or 1
            merged = list(fractions)
            for t in targeted:
                fraction = min(0.98, max(0.02, t / total_before))
                if all(abs(fraction - existing) > 0.04 for existing in merged):
                    merged.append(fraction)
            fractions = sorted(merged)[:8]
        before_preview = self.session.state_dir() / "previews" / f"before-{project_hash(before)[:16]}.mp4"
        after_preview = self.session.state_dir() / "previews" / f"after-{project_hash(after)[:16]}.mp4"
        before_render = self.session.render_project(before, before_preview, use_cache=True)
        after_render = self.session.render_project(after, after_preview, use_cache=True)
        before_total = timeline_geometry(before)["total"]
        after_total = timeline_geometry(after)["total"]
        frame_dir = self.session.state_dir() / "frames" / f"before-after-{int(time.time() * 1000)}"
        frame_dir.mkdir(parents=True, exist_ok=True)
        items = []
        for i, fraction in enumerate(fractions):
            for side, preview, total in (
                ("BEFORE", before_preview, before_total),
                ("AFTER", after_preview, after_total),
            ):
                t = min(max(0.0, total * fraction), max(0.0, total - 0.05))
                frame_path = frame_dir / f"{side.lower()}-{i}.png"
                extract_frame(preview, t, frame_path, width=640)
                items.append({
                    "framePath": str(frame_path),
                    "label": f"{side} {int(fraction * 100)}%",
                    "timeSec": t,
                    "detail": f"{side} timeline {total:.2f}s",
                })
        output = self.session.output_path(args.get("outputPath"), "contact-sheets/before-after.png", overwrite=_bool_arg(args, "overwrite", False))
        change = "Rendered edit comparison"
        if args.get("plan"):
            change = str(args["plan"].get("title") or change)
            ops = ", ".join(str(op.get("op")) for op in args["plan"].get("operations") or [])
            if ops:
                change += f" · {ops}"
        result = contact_sheet(
            items, output,
            title="KIRU before / after — rendered previews",
            subtitle=(
                f"Change: {change} · BEFORE {before_total:.2f}s → AFTER {after_total:.2f}s · "
                "MM:SS:FF @ 30fps · BA grid separate"
            ),
            grid_prefix="BA-",
            columns=2,
        )
        result.update({
            "beforeDurationSec": round3(before_total),
            "afterDurationSec": round3(after_total),
            "beforeRender": before_render,
            "afterRender": after_render,
            "_images": [result["path"]],
        })
        return result


    # -- edit tools -----------------------------------------------------------
    def edit_plan_schema(self, args: dict[str, Any]) -> dict[str, Any]:
        return EDIT_PLAN_SCHEMA

    def validate_edit_plan(self, args: dict[str, Any]) -> dict[str, Any]:
        self.session.ensure_project(args)
        if not isinstance(args.get("plan"), dict):
            raise KiruError("plan must be an object; call kiru_edit_plan_schema.")
        return self.session.apply_plan(args["plan"], dry_run=True, response_mode=_response_mode(args), include_timeline=_optional_bool(args, "includeTimeline"))

    def apply_edit_plan_tool(self, args: dict[str, Any]) -> dict[str, Any]:
        self.session.ensure_project(args)
        if not isinstance(args.get("plan"), dict):
            raise KiruError("plan must be an object; call kiru_edit_plan_schema.")
        return self.session.apply_plan(args["plan"], dry_run=_bool_arg(args, "dryRun", False), response_mode=_response_mode(args), include_timeline=_optional_bool(args, "includeTimeline"))

    def _timeline_range_to_select(self, project: dict[str, Any], start: float, end: float) -> list[dict[str, Any]]:
        geom = timeline_geometry(project)
        ranges = []
        for index, clip in enumerate(project.get("clips") or []):
            clip_start = geom["starts"][index]
            clip_end = clip_start + geom["durations"][index]
            lo, hi = max(start, clip_start), min(end, clip_end)
            if hi > lo + 0.03:
                ranges.append({
                    "clipId": clip.get("id"),
                    "startOffsetSec": round3(lo - clip_start),
                    "endOffsetSec": round3(hi - clip_start),
                })
        return ranges

    def suggest_highlights(self, args: dict[str, Any]) -> dict[str, Any]:
        _, project = self.session.ensure_project(args)
        transcript = project_transcript(
            project, self.session.guard,
            transcribe_missing=_bool_arg(args, "transcribeMissing", False),
            model=args.get("model", "tiny.en"),
            cache_dir=self.session.cache_dir(),
        )
        board = storyboard_project(
            project, self.session.guard, transcript=transcript, include_audio=True,
        )
        loud_times = [
            peak["timeSec"]
            for audio in board.get("audio") or []
            for peak in audio.get("loudPeaks") or []
        ]
        shot_starts = [shot["startSec"] for shot in board["shots"]]
        hook_starts = {row["startSec"] for row in transcript["signals"].get("hookCandidates") or []}
        # Group adjacent cues into sentence-complete candidates so fragments
        # split across clip boundaries are not ranked as highlights.
        groups: list[list[dict[str, Any]]] = []
        current_group: list[dict[str, Any]] = []
        for cue in transcript["cues"]:
            current_group.append(cue)
            text = str(cue.get("text") or "").strip()
            span = float(current_group[-1]["endSec"]) - float(current_group[0]["startSec"])
            if text.endswith((".", "?", "!")) or len(current_group) >= 3 or span >= 8:
                groups.append(current_group)
                current_group = []
        if current_group:
            groups.append(current_group)
        candidates = []
        for group in groups:
            start_sec = float(group[0]["startSec"])
            end_sec = float(group[-1]["endSec"])
            text = " ".join(str(c.get("text") or "").strip() for c in group).strip()
            score = 0.0
            reasons = []
            if any(c["startSec"] in hook_starts for c in group):
                score += 3
                reasons.append("hook/question/number in transcript")
            # Loud peak only counts inside the sentence, not merely nearby.
            if any(start_sec <= t <= end_sec for t in loud_times):
                score += 1.5
                reasons.append("loud peak inside sentence")
            if any(abs(start_sec - t) <= 0.75 for t in shot_starts):
                score += 1
                reasons.append("scene cut near sentence start")
            duration = end_sec - start_sec
            if 1.2 <= duration <= 8:
                score += 0.5
                reasons.append("usable short-form duration")
            if text.endswith((".", "?", "!")):
                score += 0.5
                reasons.append("sentence-complete")
            if score:
                candidates.append({
                    "highlightId": stable_id("highlight", group[0]["cueId"], group[-1]["cueId"]),
                    "startSec": start_sec, "endSec": end_sec,
                    "start": time_ref(start_sec), "end": time_ref(end_sec),
                    "text": text,
                    "heuristicScore": round3(score),
                    "score": round3(score),
                    "scoreMeaning": "deterministic ranking signal only; not measured human editing quality",
                    "evidence": reasons,
                    "reasons": reasons,
                    "cueIds": [c["cueId"] for c in group],
                    "selectRanges": self._timeline_range_to_select(project, start_sec, end_sec),
                })
        if not candidates:
            for shot in board["shots"]:
                candidates.append({
                    "highlightId": stable_id("highlight", shot["shotId"]),
                    "startSec": shot["startSec"], "endSec": shot["endSec"],
                    "start": time_ref(shot["startSec"]), "end": time_ref(shot["endSec"]),
                    "text": shot.get("transcript", ""),
                    "heuristicScore": round3(1 + shot["motionAmount"] * 5),
                    "score": round3(1 + shot["motionAmount"] * 5),
                    "scoreMeaning": "deterministic ranking signal only; not measured human editing quality",
                    "evidence": ["shot boundary", f"motion {shot['motionAmount']:.3f}"],
                    "reasons": ["shot boundary", f"motion {shot['motionAmount']:.3f}"],
                    "selectRanges": self._timeline_range_to_select(
                        project, shot["startSec"], shot["endSec"]
                    ),
                })
        candidates.sort(key=lambda row: -row["score"])
        max_items = args.get("maxItems", 8)
        if not isinstance(max_items, int) or isinstance(max_items, bool) or not (1 <= max_items <= 50):
            raise KiruError("maxItems must be an integer from 1 to 50.")
        audio_evidence = {
            "silenceGaps": [gap for row in board.get("audio") or [] for gap in row.get("silenceGaps") or []],
            "loudPeaks": [peak for row in board.get("audio") or [] for peak in row.get("loudPeaks") or []],
            "beatMarkersSec": [beat for row in board.get("audio") or [] for beat in row.get("beatMarkersSec") or []],
        }
        full_evidence = editing_evidence(transcript["cues"], board, audio_evidence)
        evidence = full_evidence if _response_mode(args) == "full" else {
            "kind": full_evidence["kind"], "hookAudit": full_evidence["hookAudit"],
            "pacing": full_evidence["pacing"], "opening": full_evidence["opening"],
            "ending": full_evidence["ending"], "unknowns": full_evidence["unknowns"],
            "note": "Compact evidence; responseMode=full for hook-payoff/continuity detail.",
        }
        return {
            "highlights": candidates[:max_items],
            "method": "Deterministic transcript hook + loudness + scene-cut scoring; no semantic model.",
            "evidence": evidence,
            "punchInPlan": punch_in_plan(project, candidates[0]["startSec"], reason="Punch-in on top highlight start") if candidates else None,
        }

    def suggest_beat_cuts(self, args: dict[str, Any]) -> dict[str, Any]:
        _, project = self.session.ensure_project(args)
        mode = args.get("mode", "accents")
        if mode not in {"accents", "cuts", "both"}:
            raise KiruError("mode must be accents, cuts, or both.")
        transcript = project_transcript(
            project, self.session.guard,
            transcribe_missing=_bool_arg(args, "transcribeMissing", False),
            model=args.get("model", "tiny.en"),
            cache_dir=self.session.cache_dir(),
        )
        board = storyboard_project(
            project, self.session.guard, transcript=transcript, include_audio=True,
        )
        beats = sorted({
            round3(t)
            for audio in board.get("audio") or []
            for t in audio.get("beatMarkersSec") or []
        })
        geom = timeline_geometry(project)
        operations = []
        suggestions = []
        cut_suggestions = []
        cues = transcript.get("cues") or []
        for beat in beats:
            nearest_clip = None
            nearest_index = -1
            nearest_delta = None
            for index, clip in enumerate(project.get("clips") or []):
                if index == 0:
                    continue
                delta = abs(geom["starts"][index] - beat)
                if nearest_delta is None or delta < nearest_delta:
                    nearest_delta, nearest_clip, nearest_index = delta, clip, index
            speech = next(
                (cue for cue in cues if float(cue["startSec"]) < beat < float(cue["endSec"])),
                None,
            )
            containing_index = next((
                index for index in range(len(project.get("clips") or []))
                if geom["starts"][index] + 0.25 < beat < geom["starts"][index] + geom["durations"][index] - 0.25
            ), -1)
            accent_eligible = bool(
                nearest_clip is not None and nearest_delta is not None and nearest_delta <= 0.35
                and not any(op.get("clipId") == nearest_clip.get("id") for op in operations)
            )
            if mode in {"accents", "both"} and accent_eligible:
                operations.append({
                    "op": "apply_shot_look", "clipId": nearest_clip.get("id"),
                    "look": "beat",
                    "reason": f"Existing clip start is {nearest_delta:.2f}s from beat at {beat:.2f}s; accent only, no cut moved.",
                })
            cut_suggestion = None
            if mode in {"cuts", "both"}:
                if containing_index >= 0 and speech is None:
                    clip = project["clips"][containing_index]
                    offset = round3(beat - geom["starts"][containing_index])
                    cut_suggestion = {
                        "timeSec": beat,
                        "clipId": clip.get("id"),
                        "offsetSec": offset,
                        "operation": {
                            "op": "split_clip", "clipId": clip.get("id"), "offsetSec": offset,
                            "reason": f"Beat-aligned split at {beat:.2f}s; no transcript speech crosses this point.",
                        },
                        "speechSafe": True,
                        "note": "Suggestion only. Applying multiple splits needs offsets recalculated after each split.",
                    }
                    cut_suggestions.append(cut_suggestion)
                else:
                    cut_suggestion = {
                        "timeSec": beat,
                        "speechSafe": False,
                        "blockedReason": (
                            f"Beat falls inside transcript cue {speech.get('cueId')} "
                            f"({speech.get('startSec')}–{speech.get('endSec')}s); cut would interrupt speech."
                            if speech else
                            "Beat is not at least 0.25s inside a clip, so a split would create a tiny fragment or duplicate a boundary."
                        ),
                        "blockingCueId": speech.get("cueId") if speech else None,
                    }
            suggestions.append({
                "timeSec": beat, "time": time_ref(beat),
                "nearestClipId": nearest_clip.get("id") if nearest_clip else None,
                "nearestClipIndex": nearest_index if nearest_index >= 0 else None,
                "nearestClipStartDeltaSec": round3(nearest_delta) if nearest_delta is not None else None,
                "accentEligible": accent_eligible,
                "speechCueId": speech.get("cueId") if speech else None,
                "cutSuggestion": cut_suggestion,
                "reason": "Audio onset/beat marker.",
            })
        chained = beat_cut_plan_ops(
            project,
            [{"clipId": c["clipId"], "timeSec": c["timeSec"]} for c in cut_suggestions],
        ) if mode in {"cuts", "both"} else {"operations": [], "skippedBeats": []}
        cut_plan = {
            "title": "Beat-locked cuts",
            "rationale": "Speech-checked splits chained with explicit ids so offsets stay correct after each split.",
            "operations": chained["operations"],
        } if chained["operations"] else None
        accent_plan = {
            "title": "Beat accents",
            "rationale": "Apply beat look only where an existing clip start is already near a measured onset. This does not create or move cuts.",
            "operations": operations,
        } if operations else None
        result: dict[str, Any] = {
            "mode": mode,
            "beatMarkersSec": beats,
            "suggestions": suggestions,
            "accentPlan": accent_plan,
            "plan": accent_plan,
            "cutSuggestions": cut_suggestions,
            "cutPlan": cut_plan,
            "skippedBeats": chained["skippedBeats"],
            "note": "Beat accents preserve existing timing. cutPlan chains speech-checked beat splits into one applyable plan; no cut is forced through speech.",
        }
        if cut_plan:
            result["cutPlanDryRun"] = self.session.apply_plan(
                cut_plan, dry_run=True, response_mode=_response_mode(args))
        if operations:
            result["dryRun"] = self.session.apply_plan(
                accent_plan, dry_run=True, response_mode=_response_mode(args)
            )
            if _bool_arg(args, "apply", False):
                result["applied"] = self.session.apply_plan(
                    accent_plan, dry_run=False, response_mode=_response_mode(args)
                )
        return result

    def tighten_pauses(self, args: dict[str, Any]) -> dict[str, Any]:
        _, project = self.session.ensure_project(args)
        min_pause = optional_number(args.get("minPauseSec"), "minPauseSec", 0.7, minimum=0.2, maximum=10)
        padding = optional_number(args.get("paddingSec"), "paddingSec", 0.18, minimum=0, maximum=2)
        target_gap = (optional_number(args.get("targetGapSec"), "targetGapSec", 0, minimum=0, maximum=2)
                      if "targetGapSec" in args else None)
        remove_fillers = _bool_arg(args, "removeFillers", False)
        transcript = project_transcript(
            project, self.session.guard,
            transcribe_missing=_bool_arg(args, "transcribeMissing", True),
            model=args.get("model", "tiny.en"),
            cache_dir=self.session.cache_dir(),
            detail="full",
        )
        cues = transcript["cues"]
        if len(cues) < 2:
            return {"removedPauses": [], "plan": None, "safe": True,
                    "note": "Fewer than two timed cues; nothing to tighten."}
        total = timeline_geometry(project)["total"]
        dead = dead_air_ranges(
            cues, total_sec=total, min_pause=min_pause, padding=padding,
            target_gap=target_gap, remove_fillers=remove_fillers,
        )
        if not dead["removed"]:
            return {"removedPauses": [], "plan": None, "safe": True,
                    "note": f"No pause reached {min_pause:.2f}s"
                            + (" and no cuttable filler found." if remove_fillers else ".")}
        audio_clips = project.get("audioClips") or []
        clips = project.get("clips") or []
        if audio_clips and clips:
            return {
                "removedPauses": dead["removed"], "plan": None, "safe": False,
                "warning": (
                    "Speech is on separate A1 audio over video. Removing internal pauses "
                    "from only one track would desync picture and voice, so KIRU did not "
                    "build an unsafe plan."
                ),
            }
        ranges = []
        for row in dead["keepRangesSec"]:
            ranges.extend(self._timeline_range_to_select(project, row["startSec"], row["endSec"]))
        if not ranges:
            raise KiruError("No keep-ranges could be mapped onto video clips.")
        plan = {
            "title": "Tighten pauses",
            "rationale": f"Shorten {len(dead['removed'])} dead-air/filler ranges "
                         f"({dead['removedSec']}s removed)"
                         + (f", gaps shortened to {target_gap}s." if target_gap is not None
                            else f", keeping {padding:.2f}s padding."),
            "operations": [{
                "op": "select_ranges", "ranges": ranges, "clearAudio": False,
                "reason": "Keep speech ranges; remove measured dead air.",
            }],
        }
        result = {
            "removedPauses": dead["removed"], "removedSec": dead["removedSec"],
            "keepRangesSec": dead["keepRangesSec"],
            "fillerTimingNote": dead["fillerTimingNote"],
            "plan": plan, "safe": True,
            "dryRun": self.session.apply_plan(plan, dry_run=True, response_mode=_response_mode(args)),
        }
        if _bool_arg(args, "apply", False):
            result["applied"] = self.session.apply_plan(plan, dry_run=False, response_mode=_response_mode(args))
        return result

    def add_captions(self, args: dict[str, Any]) -> dict[str, Any]:
        _, project = self.session.ensure_project(args)
        transcript = project_transcript(
            project, self.session.guard,
            transcribe_missing=True,
            model=args.get("model", "tiny.en"),
            cache_dir=self.session.cache_dir(),
            detail="full",
            force_transcribe=True,
        )
        geom = timeline_geometry(project)
        cues_by_clip: dict[str, list[dict[str, Any]]] = {
            str(clip.get("id")): [] for clip in project.get("clips") or []
        }
        unassigned: list[dict[str, Any]] = []
        uncertain: list[dict[str, Any]] = []
        partitioned: list[dict[str, Any]] = []

        def estimated_words(cue: dict[str, Any]) -> list[dict[str, Any]]:
            words = str(cue.get("text") or "").strip().split()
            weights = [max(1, len(word)) for word in words]
            total = sum(weights) or 1
            cursor = float(cue["startSec"])
            rows = []
            for i, word in enumerate(words):
                end = float(cue["endSec"]) if i == len(words) - 1 else cursor + (float(cue["endSec"]) - float(cue["startSec"])) * weights[i] / total
                rows.append({"text": word, "startSec": cursor, "endSec": end})
                cursor = end
            return rows

        def chunk_words(words: list[dict[str, Any]]) -> list[dict[str, Any]]:
            chunks: list[dict[str, Any]] = []
            current: list[dict[str, Any]] = []

            def flush() -> None:
                if current:
                    chunks.append({
                        "start": round3(float(current[0]["localStartSec"])),
                        "end": round3(float(current[-1]["localEndSec"])),
                        "text": " ".join(str(w["text"]) for w in current),
                    })
                    current.clear()

            for word in words:
                text = str(word["text"])
                if len(text) > 42:
                    flush()
                    pieces = (len(text) + 41) // 42
                    start = float(word["localStartSec"])
                    end = float(word["localEndSec"])
                    for i in range(pieces):
                        chunks.append({
                            "start": round3(start + (end - start) * i / pieces),
                            "end": round3(start + (end - start) * (i + 1) / pieces),
                            "text": text[i * 42:(i + 1) * 42],
                        })
                    continue
                candidate = " ".join([*(str(w["text"]) for w in current), text])
                if current and len(candidate) > 42:
                    flush()
                current.append(word)
            flush()
            return chunks

        for cue in transcript["cues"]:
            cue_words = cue.get("words") or []
            has_word_timings = bool(cue_words)
            timed_words = cue_words if has_word_timings else estimated_words(cue)
            assignments: list[dict[str, Any]] = []
            unassigned_words: list[str] = []
            for word in timed_words:
                midpoint = (float(word["startSec"]) + float(word["endSec"])) / 2
                assigned_index = -1
                for index, clip in enumerate(project.get("clips") or []):
                    start = geom["starts"][index]
                    end = start + geom["durations"][index]
                    if start <= midpoint < end or (index == len(project["clips"]) - 1 and start <= midpoint <= end):
                        assigned_index = index
                        break
                if assigned_index < 0:
                    unassigned_words.append(str(word["text"]))
                    continue
                clip_start = geom["starts"][assigned_index]
                clip_end = clip_start + geom["durations"][assigned_index]
                local_start = max(0.0, float(word["startSec"]) - clip_start)
                local_end = min(geom["durations"][assigned_index], float(word["endSec"]) - clip_start)
                if local_end <= local_start:
                    unassigned_words.append(str(word["text"]))
                    continue
                assignments.append({
                    "clipId": str(project["clips"][assigned_index]["id"]),
                    "text": str(word["text"]),
                    "localStartSec": local_start,
                    "localEndSec": local_end,
                    "clippedAtBoundary": float(word["startSec"]) < clip_start or float(word["endSec"]) > clip_end,
                })
            if not assignments:
                unassigned.append({**cue, "reason": "No part of the cue overlaps a timeline clip."})
                continue
            clip_ids = sorted({row["clipId"] for row in assignments})
            crosses = len(clip_ids) > 1 or float(cue["startSec"]) < 0 or float(cue["endSec"]) > geom["total"]
            if crosses or unassigned_words or any(row["clippedAtBoundary"] for row in assignments):
                partitioned.append({
                    "cueId": cue.get("cueId"),
                    "startSec": cue.get("startSec"),
                    "endSec": cue.get("endSec"),
                    "clipIds": clip_ids,
                    "timingSource": "word-timestamps" if has_word_timings else "estimated-from-cue-text",
                    "unassignedWords": unassigned_words,
                })
            if crosses and not has_word_timings:
                uncertain.append({
                    "cueId": cue.get("cueId"),
                    "startSec": cue.get("startSec"),
                    "endSec": cue.get("endSec"),
                    "text": cue.get("text"),
                    "reason": "Cue crosses a clip boundary without word timestamps; word placement was estimated proportionally from text length.",
                })
            if unassigned_words:
                uncertain.append({
                    "cueId": cue.get("cueId"),
                    "startSec": cue.get("startSec"),
                    "endSec": cue.get("endSec"),
                    "text": cue.get("text"),
                    "unassignedWords": unassigned_words,
                    "reason": "Some words fall outside timeline clips and were not placed; they are reported instead of silently truncated.",
                })
            group: list[dict[str, Any]] = []

            def flush_group() -> None:
                if group:
                    cues_by_clip[group[0]["clipId"]].extend(chunk_words(group))
                    group.clear()

            for assignment in assignments:
                if group and group[0]["clipId"] != assignment["clipId"]:
                    flush_group()
                group.append(assignment)
            flush_group()

        operations = [
            {"op": "set_auto_captions", "clipId": clip_id, "cues": sorted(cues, key=lambda c: c["start"]),
             "reason": "Whisper cues partitioned across clip boundaries using word timestamps when available."}
            for clip_id, cues in cues_by_clip.items() if cues
        ]
        if not operations:
            raise KiruError("No transcript cues could be assigned to timeline clips.")
        plan = {
            "title": "Add auto captions",
            "rationale": f"Local faster-whisper {args.get('model', 'tiny.en')} transcript mapped onto clips.",
            "operations": operations,
        }
        result: dict[str, Any] = {
            "plan": plan,
            "cueCount": sum(len(cues) for cues in cues_by_clip.values()),
            "unassignedCues": unassigned,
            "uncertainCues": uncertain,
            "partitionedCues": partitioned,
            "dryRun": self.session.apply_plan(plan, dry_run=True, response_mode=_response_mode(args)),
        }
        if _optional_bool(args, "includeTranscriptText") or _response_mode(args) == "full":
            result["transcriptText"] = transcript["text"]
        if _bool_arg(args, "apply", False):
            result["applied"] = self.session.apply_plan(plan, dry_run=False, response_mode=_response_mode(args))
        return result

    def make_short(self, args: dict[str, Any]) -> dict[str, Any]:
        _, project = self.session.ensure_project(args)
        ranges_input = args.get("ranges")
        if not isinstance(ranges_input, list) or not ranges_input:
            raise KiruError("make_short needs ranges: [{startSec,endSec,reason?}] in timeline seconds.")
        ranges = []
        reasons = []
        selected_ranges: list[tuple[float, float]] = []
        for i, item in enumerate(ranges_input):
            if not isinstance(item, dict):
                raise KiruError(f"ranges[{i}] must be an object.")
            start = require_number(item.get("startSec"), f"ranges[{i}].startSec", minimum=0)
            end = require_number(item.get("endSec"), f"ranges[{i}].endSec", minimum=0)
            if end <= start:
                raise KiruError(f"ranges[{i}] needs endSec > startSec.")
            mapped = self._timeline_range_to_select(project, start, end)
            if not mapped:
                raise KiruError(f"ranges[{i}] {start}–{end}s does not overlap any video clip.")
            ranges.extend(mapped)
            selected_ranges.append((start, end))
            reasons.append(item.get("reason") or f"Selected {start:.2f}–{end:.2f}s.")
        clear_audio = _bool_arg(args, "clearAudio", False)
        audio_operations: list[dict[str, Any]] = []
        if not clear_audio and project.get("audioClips"):
            bin_ids = {str(b.get("id")) for b in project.get("bin") or []}
            if all(str(a.get("binId")) in bin_ids for a in project["audioClips"]):
                # Rebuild A1 segments at their new timeline positions so
                # narration stays in sync with the selected picture ranges.
                clear_audio = True
                cumulative = 0.0
                for range_start, range_end in selected_ranges:
                    for audio in project["audioClips"]:
                        audio_start = float(audio.get("start") or 0)
                        audio_end = audio_start + float(audio.get("duration") or 0)
                        lo, hi = max(range_start, audio_start), min(range_end, audio_end)
                        if hi > lo + 0.03:
                            trim_in = float(audio.get("trimIn") or 0) + (lo - audio_start)
                            audio_operations.append({
                                "op": "add_audio",
                                "binId": audio.get("binId"),
                                "startSec": round3(cumulative + (lo - range_start)),
                                "trimInSec": round3(trim_in),
                                "trimOutSec": round3(trim_in + (hi - lo)),
                                "volume": audio.get("volume", 1),
                                "fadeInSec": audio.get("audioFadeInSec", 0) if lo == audio_start else 0,
                                "fadeOutSec": audio.get("audioFadeOutSec", 0) if hi == audio_end else 0,
                                "reason": "Keep A1 audio in sync with selected range.",
                            })
                    cumulative += range_end - range_start
        operations: list[dict[str, Any]] = [{
            "op": "select_ranges", "ranges": ranges,
            "clearAudio": clear_audio,
            "reason": "; ".join(reasons),
        }, *audio_operations]
        if args.get("title") or args.get("aspect"):
            operations.append({
                "op": "set_project",
                **({"title": args["title"]} if args.get("title") else {}),
                **({"aspect": args["aspect"]} if args.get("aspect") else {}),
                "reason": "Short title/aspect requested by caller.",
            })
        plan = {
            "title": args.get("title") or "Make short",
            "rationale": "Selected timeline ranges preserved with captions/settings.",
            "operations": operations,
        }
        result: dict[str, Any] = {
            "plan": plan,
            "dryRun": self.session.apply_plan(plan, dry_run=True, response_mode=_response_mode(args)),
            "warning": "True 9:16 export is not built; aspect 9:16 changes preview only."
            if args.get("aspect") == "9:16" else None,
        }
        if _bool_arg(args, "apply", False):
            result["applied"] = self.session.apply_plan(plan, dry_run=False, response_mode=_response_mode(args))
        return result


    # -- round 10 AI-power tools -------------------------------------------
    def _finish_plan(self, args: dict[str, Any], result: dict[str, Any]) -> dict[str, Any]:
        plan = result.get("plan")
        if plan:
            result["dryRun"] = self.session.apply_plan(
                plan, dry_run=True, response_mode=_response_mode(args))
            if _bool_arg(args, "apply", False):
                result["applied"] = self.session.apply_plan(
                    plan, dry_run=False, response_mode=_response_mode(args))
        elif _bool_arg(args, "apply", False):
            raise KiruError("Nothing applyable in this result (see options/notes); "
                            "nothing was changed.")
        return result

    def beat_velocity(self, args: dict[str, Any]) -> dict[str, Any]:
        _, project = self.session.ensure_project(args)
        clip_id = args.get("clipId")
        offsets = args.get("beatOffsetsSec")
        if offsets is None and args.get("beatsSec") is not None:
            geom = timeline_geometry(project)
            index = next((i for i, c in enumerate(project.get("clips") or [])
                          if c.get("id") == clip_id), None)
            if index is None:
                raise KiruError(f"Unknown clipId {clip_id!r}; call kiru_get_timeline.")
            start = geom["starts"][index]
            offsets = [float(b) - start for b in args["beatsSec"]]
        if not isinstance(offsets, list) or not offsets:
            raise KiruError("Provide beatOffsetsSec (from clip start) or beatsSec "
                            "(timeline seconds, e.g. audio.beatMarkersSec from "
                            "kiru_get_understanding_bundle).")
        result = beat_velocity_plan(project, clip_id, args.get("shape", ""),
                                    offsets, fps=int(project.get("fps") or 30))
        return self._finish_plan(args, result)

    def honest_extend_tool(self, args: dict[str, Any]) -> dict[str, Any]:
        _, project = self.session.ensure_project(args)
        if args.get("targetDurationSec") is None:
            raise KiruError("kiru_honest_extend needs targetDurationSec "
                            "(the beat/cut point the clip must reach).")
        result = honest_extend(project, args.get("clipId"),
                               args["targetDurationSec"], args.get("option"))
        return self._finish_plan(args, result)

    def shot_match_tool(self, args: dict[str, Any]) -> dict[str, Any]:
        _, project = self.session.ensure_project(args)
        if not isinstance(args.get("referenceStats"), dict) or \
                not isinstance(args.get("targetStats"), dict):
            raise KiruError("Provide referenceStats and targetStats with meanRgb "
                            "(storyboard shots carry measured meanRgb).")
        result = shot_match(args["referenceStats"], args["targetStats"],
                            args.get("clipId"))
        return self._finish_plan(args, result)

    def caption_beat_highlight_tool(self, args: dict[str, Any]) -> dict[str, Any]:
        _, project = self.session.ensure_project(args)
        words = args.get("words")
        if words is None and isinstance(args.get("cues"), list):
            words = [w for cue in args["cues"] if isinstance(cue, dict)
                     for w in (cue.get("words") or [])]
        result = caption_beat_highlight(words or [], args.get("beatsSec") or [],
                                        args.get("style", "lime-pop"))
        clip_id = args.get("clipId")
        if clip_id:
            # Applyable part today: cues + caption animation. Per-word
            # highlight timings stay in the plan, labelled as model limit.
            cues, seen = [], set()
            for row in result["words"]:
                key = (row["startSec"], row["text"])
                if key in seen:
                    continue
                seen.add(key)
                cues.append({"start": row["startSec"], "end": row["endSec"],
                             "text": row["text"][:42]})
            result["plan"] = {
                "title": "Caption beat-highlight (cues + pop)",
                "rationale": "Word cues snapped plan; per-word highlight "
                             "keyframes are model work, labelled in result.",
                "operations": [
                    {"op": "set_auto_captions", "clipId": clip_id, "cues": cues,
                     "reason": "Word-timed cues for beat highlight."},
                    {"op": "patch_clip", "clipId": clip_id,
                     "patch": {"captionAnim": result["stylePreset"]["anim"]},
                     "reason": "Caption style preset animation."},
                ],
            }
            return self._finish_plan(args, result)
        return result

    def edit_recipe_tool(self, args: dict[str, Any]) -> dict[str, Any]:
        _, project = self.session.ensure_project(args)
        action = args.get("action")
        if action == "export":
            return recipe_from_clip(project, args.get("clipId"),
                                    args.get("name") or "KIRU recipe")
        if action == "import":
            result = recipe_import_plan(args.get("recipe"), args.get("clipId"))
            return self._finish_plan(args, result)
        raise KiruError("action must be 'export' or 'import'. Example: "
                        "{\"action\":\"export\",\"clipId\":\"clip-1\"}")

    def list_effects_tool(self, args: dict[str, Any]) -> dict[str, Any]:
        return list_effects(args.get("category"), args.get("tag"))

    def effect_schema_tool(self, args: dict[str, Any]) -> dict[str, Any]:
        return effect_schema(args.get("effectId"))

    def apply_effects_tool(self, args: dict[str, Any]) -> dict[str, Any]:
        _, _project = self.session.ensure_project(args)
        result = apply_effects_plan(args.get("clipId"), args.get("stack"))
        return self._finish_plan(args, result)

    def list_motion_presets_tool(self, args: dict[str, Any]) -> dict[str, Any]:
        return list_motion_presets()

    def apply_easing_preset_tool(self, args: dict[str, Any]) -> dict[str, Any]:
        _, project = self.session.ensure_project(args)
        segment = args.get("segment", 0)
        result = apply_easing_preset_plan(project, args.get("clipId"),
                                          args.get("preset", ""), segment)
        return self._finish_plan(args, result)

    def get_effect_graph_tool(self, args: dict[str, Any]) -> dict[str, Any]:
        _, project = self.session.ensure_project(args)
        return effect_graph(project, args.get("clipId"))

    def plan_effect_graph_tool(self, args: dict[str, Any]) -> dict[str, Any]:
        _, project = self.session.ensure_project(args)
        result = effect_graph_plan(project, args.get("clipId"), args.get("ops"))
        return self._finish_plan(args, result)


    def undo(self, args: dict[str, Any]) -> dict[str, Any]:
        path, current = self.session.ensure_project(args)
        if not self.session.undo_stack:
            raise KiruError("Nothing to undo in this MCP session. Use kiru_list_checkpoints for saved checkpoints.")
        self.session.check_external_change()
        entry = self.session.undo_stack[-1]
        checkpoint = create_checkpoint(path, current, "Before MCP undo")
        save_project(path, entry["project"])
        self.session.undo_stack.pop()
        self.session._push_redo(entry["label"], current)
        self.session.project = entry["project"]
        self.session._remember_disk()
        result: dict[str, Any] = {"undone": entry["label"], "checkpoint": checkpoint, "responseMode": _response_mode(args)}
        if _optional_bool(args, "includeTimeline") or _response_mode(args) == "full":
            result["timeline"] = timeline_summary(entry["project"], detail="summary")
        return result

    def redo(self, args: dict[str, Any]) -> dict[str, Any]:
        path, current = self.session.ensure_project(args)
        if not self.session.redo_stack:
            raise KiruError("Nothing to redo in this MCP session.")
        self.session.check_external_change()
        entry = self.session.redo_stack[-1]
        checkpoint = create_checkpoint(path, current, "Before MCP redo")
        save_project(path, entry["project"])
        self.session.redo_stack.pop()
        self.session._push_undo(entry["label"], current)
        self.session.project = entry["project"]
        self.session._remember_disk()
        result: dict[str, Any] = {"redone": entry["label"], "checkpoint": checkpoint, "responseMode": _response_mode(args)}
        if _optional_bool(args, "includeTimeline") or _response_mode(args) == "full":
            result["timeline"] = timeline_summary(entry["project"], detail="summary")
        return result

    def list_checkpoints_tool(self, args: dict[str, Any]) -> dict[str, Any]:
        path, _ = self.session.ensure_project(args)
        return {"checkpoints": list_checkpoints(path)}

    def rollback(self, args: dict[str, Any]) -> dict[str, Any]:
        path, current = self.session.ensure_project(args)
        checkpoint_id = args.get("checkpointId")
        if not isinstance(checkpoint_id, str) or not checkpoint_id:
            raise KiruError("rollback needs checkpointId from kiru_list_checkpoints.")
        match = next(
            (row for row in list_checkpoints(path) if row.get("checkpointId") == checkpoint_id),
            None,
        )
        if match is None:
            raise KiruError(f"Unknown checkpointId {checkpoint_id!r}. Call kiru_list_checkpoints.")
        checkpoint_path = self.session.guard.resolve(match["path"], must_exist=True, kind="file")
        restored = load_project(checkpoint_path)
        ensure_valid(restored, self.session.guard, check_media_paths=True)
        self.session.check_external_change()
        safety = create_checkpoint(path, current, "Before MCP rollback")
        save_project(path, restored)
        self.session._push_undo("rollback", current)
        self.session.redo_stack.clear()
        self.session.project = restored
        self.session._remember_disk()
        result: dict[str, Any] = {
            "restoredCheckpoint": match,
            "safetyCheckpoint": safety,
            "responseMode": _response_mode(args),
        }
        if _optional_bool(args, "includeTimeline") or _response_mode(args) == "full":
            result["timeline"] = timeline_summary(restored, detail="summary")
        return result

    def save_project_tool(self, args: dict[str, Any]) -> dict[str, Any]:
        path, project = self.session.ensure_project(args)
        if args.get("outputPath"):
            output = self.session.guard.resolve(args["outputPath"])
            if output.exists() and not _bool_arg(args, "overwrite", False):
                raise KiruError(f"Output already exists: {output}. Set overwrite=true to replace it.")
            output.parent.mkdir(parents=True, exist_ok=True)
            save_project(output, project)
            if _bool_arg(args, "switchToSaved", True):
                self.session.project_path = output
                self.session.undo_stack.clear()
                self.session.redo_stack.clear()
                self.session._remember_disk()
            return {"savedPath": str(output), "projectHash": project_hash(project)}
        self.session.check_external_change()
        save_project(path, project)
        self.session._remember_disk()
        return {"savedPath": str(path), "projectHash": project_hash(project)}

    def render_preview(self, args: dict[str, Any]) -> dict[str, Any]:
        _, project = self.session.ensure_project(args)
        if args.get("plan"):
            project, info = apply_edit_plan(project, args["plan"], self.session.guard)
        else:
            info = None
        output = self.session.output_path(
            args.get("outputPath"),
            f"previews/preview-{project_hash(project)[:16]}.mp4",
        )
        result = self.session.render_project(
            project, output,
            preset=args.get("preset", "720p30"),
            overwrite=_bool_arg(args, "overwrite", False),
            use_cache=_bool_arg(args, "useCache", True),
        )
        if info:
            result["planDryRun"] = info
        return result

    def export(self, args: dict[str, Any]) -> dict[str, Any]:
        _, project = self.session.ensure_project(args)
        if not args.get("outputPath"):
            raise KiruError("kiru_export needs outputPath inside an allowlisted root.")
        output = self.session.guard.resolve(args["outputPath"])
        return self.session.render_project(
            project, output,
            preset=args.get("preset", "720p30"),
            overwrite=_bool_arg(args, "overwrite", False),
            use_cache=False,
        )


def _tool(
    name: str,
    title: str,
    description: str,
    schema: dict[str, Any],
    handler: Callable[[dict[str, Any]], dict[str, Any]],
    *,
    read_only: bool,
    destructive: bool = False,
    idempotent: bool = False,
) -> dict[str, Any]:
    return {
        "definition": {
            "name": name,
            "title": title,
            "description": description,
            "inputSchema": schema,
            "outputSchema": {"type": "object", "additionalProperties": True},
            "annotations": {
                "title": title,
                "readOnlyHint": read_only,
                "destructiveHint": destructive,
                "idempotentHint": idempotent,
                "openWorldHint": False,
            },
        },
        "handler": handler,
    }


def build_tools(session: KiruSession) -> dict[str, dict[str, Any]]:
    tools = KiruTools(session)
    media_props = {
        "projectPath": PROJECT_PATH,
        "mediaId": _str("Media/bin id from kiru_list_media."),
        "mediaPath": _str("Media path inside an allowlisted root."),
    }
    range_props = {
        "startSec": _num("Range start in source seconds."),
        "durationSec": _num("Range duration in seconds; 0 means to end."),
        "model": _enum(["tiny.en", "base.en"], "Local Whisper model."),
        "detail": DETAIL,
    }
    plan_prop = {"type": "object", "description": "Edit plan; call kiru_edit_plan_schema first."}
    response_props = {
        "responseMode": _enum(["compact", "full"], "Compact default; full includes verbose text/timeline/diffs."),
        "includeTimeline": _bool("Include timeline summary.", False),
    }
    entries = [
        _tool("kiru_status", "KIRU AI status",
              "Show roots, open project, binary and honest local capabilities. Example: {}",
              _schema({}), tools.status, read_only=True, idempotent=True),
        _tool("kiru_open_project", "Open KIRU project",
              "Open and validate a project JSON inside an allowlisted root. Example: {\"projectPath\":\"/path/project.json\"}",
              _schema({"projectPath": PROJECT_PATH}, ["projectPath"]),
              tools.open_project, read_only=False, idempotent=True),
        _tool("kiru_create_project", "Create blank KIRU project",
              "Create a new empty project JSON inside a root and open it. Example: {\"projectPath\":\".../edit.json\",\"title\":\"My edit\"}",
              _schema({"projectPath": PROJECT_PATH, "title": _str("Project title."),
                       "aspect": _enum(["16:9", "9:16"], "Aspect (9:16 preview-only)."),
                       "overwrite": _bool("Replace existing file.", False)},
                      ["projectPath"]),
              tools.create_project, read_only=False),
        _tool("kiru_list_media", "List media bin",
              "List stable media ids, durations, dimensions and audio presence. Example: {\"probe\":true}",
              _schema({"projectPath": PROJECT_PATH, "probe": _bool("Re-probe files with ffprobe.", False),
                       "offset": _int("Pagination offset."), "limit": _int("Pagination limit.")}),
              tools.list_media, read_only=True, idempotent=True),
        _tool("kiru_add_media", "Add media to bin",
              "Probe a local media file and add it to the project bin with checkpoint/undo. Example: {\"mediaPath\":\"/path/clip.mp4\"}",
              _schema({"projectPath": PROJECT_PATH, "mediaPath": _str("Media path inside a root."),
                       "mediaId": _str("Optional stable id."), "label": _str("Optional label.")},
                      ["mediaPath"]),
              tools.add_media, read_only=False),
        _tool("kiru_get_timeline", "Get timeline",
              "Plain-text + JSON timeline with clip ids, times in seconds/timecode/frames, captions, effects, gaps and overlaps.",
              _schema({"projectPath": PROJECT_PATH, "detail": DETAIL,
                       "offset": _int("Clip pagination offset."), "limit": _int("Clip pagination limit."),
                       "includeText": _bool("Include plain-text timeline.", True), **response_props}),
              tools.get_timeline, read_only=True, idempotent=True),
        _tool("kiru_validate_project", "Validate project",
              "Validate project schema, ranges, effects and media paths without changing it.",
              _schema({"projectPath": PROJECT_PATH}),
              tools.validate_project_tool, read_only=True, idempotent=True),
        _tool("kiru_get_transcript", "Get transcript",
              "Transcript text/cues aligned to timeline or media seconds, with pause/filler/repeat/hook signals. Example: {\"scope\":\"project\",\"transcribeMissing\":true}",
              _schema({"projectPath": PROJECT_PATH, "scope": _enum(["project", "media"], "Transcript scope."),
                       "mediaId": media_props["mediaId"], "mediaPath": media_props["mediaPath"],
                       "transcribeMissing": _bool("Run local Whisper when cues are missing.", False),
                       "offset": _int("Cue pagination offset."), "limit": _int("Cue pagination limit."),
                       "includeText": _bool("Include page-scoped transcript text.", False),
                       "includeSignals": _bool("Include page-scoped signals.", False),
                       "includeWords": _bool("Include word timestamps for page.", False),
                       **response_props, **range_props}),
              tools.get_transcript, read_only=True),
        _tool("kiru_get_storyboard", "Get textual storyboard",
              "Shot list with boundaries, transcript, colour, brightness/contrast, motion/camera estimate, quality flags, audio kinds and suggested cuts.",
              _schema({"projectPath": PROJECT_PATH, "scope": _enum(["project", "media"], "Storyboard scope."),
                       "mediaId": media_props["mediaId"], "mediaPath": media_props["mediaPath"],
                       "transcribe": _bool("Run local Whisper for transcript alignment.", False),
                       "includeAudio": _bool("Include audio analysis.", True),
                       "includeOcr": _bool("Run OCR only if tesseract is installed.", False),
                       "includePerson": _bool("Run MediaPipe person segmentation on representative frames.", False),
                       "offset": _int("Shot pagination offset."), "limit": _int("Shot pagination limit."),
                       "includeText": _bool("Include page-scoped storyboard text.", False),
                       "includeTranscriptText": _bool("Include full transcript text.", False),
                       **response_props, **range_props}),
              tools.get_storyboard, read_only=True),
        _tool("kiru_analyze_media", "Analyze media",
              "Probe + video shots/signals + audio silence/beats/loudness for one media file, optional transcript.",
              _schema({**media_props, "transcribe": _bool("Run local Whisper.", False), **range_props}),
              tools.analyze_media, read_only=True),
        _tool("kiru_get_understanding_bundle", "Get video-understanding bundle",
              "Best first call for text-only models: timeline + transcript + storyboard + audio signals + limits in one context-friendly bundle.",
              _schema({"projectPath": PROJECT_PATH, "detail": DETAIL,
                       "transcribeMissing": _bool("Run local Whisper when cues are missing.", False),
                       "model": _enum(["tiny.en", "base.en"], "Local Whisper model."),
                       "includeOcr": _bool("Run OCR only if installed.", False),
                       "includePerson": _bool("Run person segmentation.", False),
                       "transcriptOffset": _int("Transcript cue offset."),
                       "transcriptLimit": _int("Transcript cue limit."),
                       "storyboardOffset": _int("Storyboard shot offset."),
                       "storyboardLimit": _int("Storyboard shot limit."),
                       "includeTranscriptText": _bool("Include transcript text.", False),
                       "includeStoryboardText": _bool("Include storyboard text.", False),
                       "includeTimelineText": _bool("Include timeline text.", False),
                       "includeSignals": _bool("Include transcript signals.", False),
                       "includeWords": _bool("Include word timestamps.", False),
                       **response_props}),
              tools.understanding_bundle, read_only=True),
        _tool("kiru_get_frame", "Get labelled frame",
              "Extract a real frame at timeline/media time; optional crop region or cropPoint zoom. rendered=true includes captions/filters/transitions.",
              _schema({"projectPath": PROJECT_PATH, "scope": _enum(["project", "media"], "Frame scope."),
                       "mediaId": media_props["mediaId"], "mediaPath": media_props["mediaPath"],
                       "timeSec": _num("Timeline or media time in seconds."),
                       "width": _int("Output width 160–1920."),
                       "rendered": _bool("Render preview first for edited look.", False),
                       "crop": {"type": "object", "description": "Normalised {x,y,width,height} crop."},
                       "cropPoint": {"type": "object", "description": "Normalised {x,y,zoom} circled-point zoom."},
                       "outputPath": OUTPUT_PATH,
                       "overwrite": _bool("Replace existing output image.", False)}, ["timeSec"]),
              tools.get_frame, read_only=False),
        _tool("kiru_get_contact_sheet", "Get labelled contact sheet",
              "Vision aid: grid-labelled storyboard frames with shot ids, timecodes and transcript snippets. Example: {\"rendered\":true,\"maxTiles\":9}",
              _schema({"projectPath": PROJECT_PATH, "scope": _enum(["project", "media"], "Sheet scope."),
                       "mediaId": media_props["mediaId"], "mediaPath": media_props["mediaPath"],
                       "maxTiles": _int("1–36 tiles."), "columns": _int("1–6 columns."),
                       "rendered": _bool("Use rendered preview frames.", False),
                       "transcribe": _bool("Run Whisper for labels.", False),
                       "model": _enum(["tiny.en", "base.en"], "Local Whisper model."),
                       "framesPerShot": _int("1–3 frames per shot."),
                       "selection": _enum(["adaptive", "provided-order", "scene-change"], "Frame selection strategy."),
                       "crop": {"type": "object", "description": "Normalised {x,y,width,height} targeted crop/zoom for every tile."},
                       "outputPath": OUTPUT_PATH,
                       "overwrite": _bool("Replace existing output image.", False)}),
              tools.get_contact_sheet, read_only=False),
        _tool("kiru_before_after_sheet", "Before/after contact sheet",
              "Render BEFORE and AFTER previews and return paired labelled frames. Provide plan or afterProjectPath.",
              _schema({"projectPath": PROJECT_PATH, "beforeProjectPath": _str("Optional BEFORE project."),
                       "afterProjectPath": _str("Optional AFTER project."), "plan": plan_prop,
                       "sampleFractions": {"type": "array", "items": {"type": "number"},
                                           "description": "Timeline fractions to sample."},
                       "outputPath": OUTPUT_PATH,
                       "overwrite": _bool("Replace existing output image.", False)}),
              tools.before_after_sheet, read_only=False),
        _tool("kiru_edit_plan_schema", "Edit plan schema",
              "Return edit-plan JSON schema, operation fields and an example.",
              _schema({}), tools.edit_plan_schema, read_only=True, idempotent=True),
        _tool("kiru_validate_edit_plan", "Validate/dry-run edit plan",
              "Apply a plan to a copy and return validation + diff without changing the project file.",
              _schema({"projectPath": PROJECT_PATH, "plan": plan_prop, **response_props}, ["plan"]),
              tools.validate_edit_plan, read_only=True),
        _tool("kiru_apply_edit_plan", "Apply edit plan",
              "Atomically apply a validated plan after checkpointing; dryRun=true previews only.",
              _schema({"projectPath": PROJECT_PATH, "plan": plan_prop,
                       "dryRun": _bool("Preview diff only.", False), **response_props}, ["plan"]),
              tools.apply_edit_plan_tool, read_only=False, destructive=True),
        _tool("kiru_suggest_highlights", "Suggest highlights",
              "Deterministic highlight candidates from transcript hooks, loud peaks and scene cuts, with reasons and select-ranges.",
              _schema({"projectPath": PROJECT_PATH, "maxItems": _int("Maximum highlights."),
                       "transcribeMissing": _bool("Run Whisper if needed.", False),
                       "model": _enum(["tiny.en", "base.en"], "Local Whisper model."), **response_props}),
              tools.suggest_highlights, read_only=True),
        _tool("kiru_suggest_beat_cuts", "Suggest beat accents/cuts",
              "Mode accents (default) preserves timing with beat looks where clip starts align. Mode cuts/both returns genuine speech-checked beat-aligned split suggestions. Dry-run unless apply=true.",
              _schema({"projectPath": PROJECT_PATH, "apply": _bool("Apply generated accent plan.", False),
                       "mode": _enum(["accents", "cuts", "both"], "Beat suggestion mode."),
                       "transcribeMissing": _bool("Run Whisper if needed.", False),
                       "model": _enum(["tiny.en", "base.en"], "Local Whisper model."), **response_props}),
              tools.suggest_beat_cuts, read_only=False),
        _tool("kiru_tighten_pauses", "Tighten pauses",
              "Remove measured transcript pauses when safe; refuses unsafe A1/video desync. Dry-run unless apply=true.",
              _schema({"projectPath": PROJECT_PATH, "apply": _bool("Apply generated plan.", False),
                       "minPauseSec": _num("Minimum pause to shorten."),
                       "paddingSec": _num("Speech padding to keep."),
                       "targetGapSec": _num("Shorten gaps TO this length (keeps a breath)."),
                       "removeFillers": _bool("Cut um/uh fillers with word timings.", False),
                       "transcribeMissing": _bool("Run Whisper if needed.", True),
                       "model": _enum(["tiny.en", "base.en"], "Local Whisper model."), **response_props}),
              tools.tighten_pauses, read_only=False, destructive=True),
        _tool("kiru_add_captions", "Add auto captions",
              "Transcribe locally and map Whisper cues onto clips. Dry-run unless apply=true.",
              _schema({"projectPath": PROJECT_PATH, "apply": _bool("Apply generated plan.", False),
                       "includeTranscriptText": _bool("Include full transcript text.", False),
                       "model": _enum(["tiny.en", "base.en"], "Local Whisper model."), **response_props}),
              tools.add_captions, read_only=False, destructive=True),
        _tool("kiru_make_short", "Make short from ranges",
              "Build a short from selected timeline ranges, preserving captions/settings. Dry-run unless apply=true. 9:16 is preview-only.",
              _schema({"projectPath": PROJECT_PATH, "apply": _bool("Apply generated plan.", False),
                       "ranges": {"type": "array", "items": {"type": "object"},
                                  "description": "[{startSec,endSec,reason?}] timeline ranges."},
                       "title": _str("Optional new title."),
                       "aspect": _enum(["16:9", "9:16"], "Aspect; 9:16 preview-only."),
                       "clearAudio": _bool("Clear A1 audio in the short.", False), **response_props},
                      ["ranges"]),
              tools.make_short, read_only=False, destructive=True),

        _tool("kiru_beat_velocity", "Beat-locked velocity preset",
              "Named speed shape (whip-in|impact-freeze|slow-mo-glide|s-curve-exit) as speed keyframes locked to beats, duration preserved. Dry-run unless apply=true. Example: {\"clipId\":\"clip-1\",\"shape\":\"whip-in\",\"beatOffsetsSec\":[2,4,6]}",
              _schema({"projectPath": PROJECT_PATH, "clipId": _str("Clip id."),
                       "shape": _enum(["whip-in", "impact-freeze", "slow-mo-glide", "s-curve-exit"], "Velocity shape."),
                       "beatOffsetsSec": {"type": "array", "items": {"type": "number"}, "description": "Beat seconds from clip start."},
                       "beatsSec": {"type": "array", "items": {"type": "number"}, "description": "Beat seconds on timeline."},
                       "apply": _bool("Apply generated plan.", False), **response_props},
                      ["clipId", "shape"]),
              tools.beat_velocity, read_only=False, destructive=True),
        _tool("kiru_honest_extend", "Honest Extend (stretch, never fake)",
              "Clip too short for the beat: borrow real frames, speed-ease tail (labelled time-stretch), or freeze+zoom plan. Zero generated frames. Dry-run unless apply=true.",
              _schema({"projectPath": PROJECT_PATH, "clipId": _str("Clip id."),
                       "targetDurationSec": _num("Duration the clip must reach."),
                       "option": _enum(["borrow-frames", "speed-ease-tail", "freeze-zoom"], "Chosen option; default best applyable."),
                       "apply": _bool("Apply generated plan.", False), **response_props},
                      ["clipId", "targetDurationSec"]),
              tools.honest_extend_tool, read_only=False, destructive=True),
        _tool("kiru_shot_match", "Shot-match colour",
              "Deterministic colour patch matching target meanRgb to reference, with simulated ΔE before/after. Stats from storyboard shots. Dry-run unless apply=true.",
              _schema({"projectPath": PROJECT_PATH, "clipId": _str("Clip to patch (optional)."),
                       "referenceStats": {"type": "object", "description": "{meanRgb:[r,g,b], contrast?}"},
                       "targetStats": {"type": "object", "description": "{meanRgb:[r,g,b], contrast?}"},
                       "apply": _bool("Apply generated plan.", False), **response_props},
                      ["referenceStats", "targetStats"]),
              tools.shot_match_tool, read_only=False, destructive=True),
        _tool("kiru_caption_beat_highlight", "Caption beat-highlight plan",
              "Word timings snapped to measured beats with a kinetic style preset (lime-pop|white-bold|amber-pulse). Per-word highlight is plan-only until caption-animator model lands; cues+anim applyable.",
              _schema({"projectPath": PROJECT_PATH, "clipId": _str("Clip id (optional, enables apply)."),
                       "words": {"type": "array", "items": {"type": "object"}, "description": "[{text,startSec,endSec}]"},
                       "cues": {"type": "array", "items": {"type": "object"}, "description": "Transcript cues with words[]."},
                       "beatsSec": {"type": "array", "items": {"type": "number"}, "description": "Measured beat seconds."},
                       "style": _enum(["lime-pop", "white-bold", "amber-pulse"], "Caption style."),
                       "apply": _bool("Apply cues+anim plan.", False), **response_props},
                      ["beatsSec"]),
              tools.caption_beat_highlight_tool, read_only=False, destructive=True),
        _tool("kiru_edit_recipe", "Edit recipe export/import",
              "Shareable <5KB JSON recipe (curve+look+caption+beat shapes). action=export from a clip, action=import onto a clip. Dry-run unless apply=true.",
              _schema({"projectPath": PROJECT_PATH,
                       "action": _enum(["export", "import"], "Export or import."),
                       "clipId": _str("Source (export) or target (import) clip id."),
                       "name": _str("Recipe name (export)."),
                       "recipe": {"type": "object", "description": "Recipe JSON (import)."},
                       "apply": _bool("Apply import plan.", False), **response_props},
                      ["action", "clipId"]),
              tools.edit_recipe_tool, read_only=False, destructive=True),
        _tool("kiru_list_effects", "List effects catalogue",
              "Compact effect ids/categories. Then kiru_effect_schema(id) for legal ranges — never guess values.",
              _schema({"category": _str("Filter by category."), "tag": _str("Filter by tag.")}),
              tools.list_effects_tool, read_only=True, idempotent=True),
        _tool("kiru_effect_schema", "Effect parameter schema",
              "Full typed/ranged parameter schema for one effect, with defaults and hints.",
              _schema({"effectId": _str("Effect id from kiru_list_effects.")}, ["effectId"]),
              tools.effect_schema_tool, read_only=True, idempotent=True),
        _tool("kiru_apply_effects", "Apply schema-validated effects",
              "Validate an effect stack against the catalogue (out-of-range = teaching error with legal range) and plan it. Dry-run unless apply=true. Example: {\"clipId\":\"clip-1\",\"stack\":[{\"effect\":\"colour-grade\",\"colSaturation\":20}]}",
              _schema({"projectPath": PROJECT_PATH, "clipId": _str("Clip id."),
                       "stack": {"type": "array", "items": {"type": "object"}, "description": "[{effect, ...params}]"},
                       "apply": _bool("Apply generated plan.", False), **response_props},
                      ["clipId", "stack"]),
              tools.apply_effects_tool, read_only=False, destructive=True),
        _tool("kiru_list_motion_presets", "List easing presets",
              "Named easing feels with cubic-bezier values and honest GUI-model renderability (Overshoot/Anticipation exceed quadratic cy 0..1).",
              _schema({}), tools.list_motion_presets_tool, read_only=True, idempotent=True),
        _tool("kiru_apply_easing_preset", "Apply easing preset",
              "Apply a named easing preset to a motion-keyframe segment; writes closest quadratic, labels approximation error. Dry-run unless apply=true.",
              _schema({"projectPath": PROJECT_PATH, "clipId": _str("Clip id."),
                       "preset": _enum(["fast-out-snap", "overshoot", "anticipation", "s-curve", "smooth", "linear"], "Preset id."),
                       "segment": _int("Keyframe pair index (default 0)."),
                       "apply": _bool("Apply generated plan.", False), **response_props},
                      ["clipId", "preset"]),
              tools.apply_easing_preset_tool, read_only=False, destructive=True),
        _tool("kiru_get_effect_graph", "Get effect graph",
              "Clip effect stack as nodes/edges JSON (stack-graph duality), compact and diff-able.",
              _schema({"projectPath": PROJECT_PATH, "clipId": _str("Clip id.")}, ["clipId"]),
              tools.get_effect_graph_tool, read_only=True, idempotent=True),
        _tool("kiru_plan_effect_graph", "Plan effect-graph ops",
              "Validated graph ops: bypass node, setParam (schema-checked), addNode. Reorder honestly unsupported (fixed pipeline). Dry-run unless apply=true.",
              _schema({"projectPath": PROJECT_PATH, "clipId": _str("Clip id."),
                       "ops": {"type": "array", "items": {"type": "object"}, "description": "[{op:bypass|setParam|addNode, ...}]"},
                       "apply": _bool("Apply generated plan.", False), **response_props},
                      ["clipId", "ops"]),
              tools.plan_effect_graph_tool, read_only=False, destructive=True),
        _tool("kiru_undo", "Undo MCP edit",
              "Undo the last MCP edit in this session after checkpointing current state.",
              _schema({"projectPath": PROJECT_PATH, **response_props}), tools.undo,
              read_only=False, destructive=True),
        _tool("kiru_redo", "Redo MCP edit",
              "Redo an undone MCP edit after checkpointing current state.",
              _schema({"projectPath": PROJECT_PATH, **response_props}), tools.redo,
              read_only=False, destructive=True),
        _tool("kiru_list_checkpoints", "List checkpoints",
              "List saved pre-edit checkpoints for the open project.",
              _schema({"projectPath": PROJECT_PATH}), tools.list_checkpoints_tool,
              read_only=True, idempotent=True),
        _tool("kiru_rollback", "Rollback to checkpoint",
              "Restore a checkpoint after saving a safety checkpoint of current state.",
              _schema({"projectPath": PROJECT_PATH, "checkpointId": _str("Checkpoint id."), **response_props},
                      ["checkpointId"]),
              tools.rollback, read_only=False, destructive=True),
        _tool("kiru_save_project", "Save project",
              "Save current project, or save-as to outputPath inside a root.",
              _schema({"projectPath": PROJECT_PATH, "outputPath": OUTPUT_PATH,
                       "overwrite": _bool("Replace existing output.", False),
                       "switchToSaved": _bool("Open the saved-as project.", True)}),
              tools.save_project_tool, read_only=False),
        _tool("kiru_render_preview", "Render preview",
              "Render current project or a dry-run plan to a preview MP4 through the real KIRU export graph.",
              _schema({"projectPath": PROJECT_PATH, "plan": plan_prop,
                       "preset": _enum(list(EXPORT_PRESETS), "Export preset."),
                       "outputPath": OUTPUT_PATH,
                       "overwrite": _bool("Replace existing preview.", False),
                       "useCache": _bool("Reuse identical-hash preview.", True)}),
              tools.render_preview, read_only=False),
        _tool("kiru_export", "Export video",
              "Export through KIRU presets: 720p30, 1080p30/60 upscale, 720p24. Refuses overwrite unless asked.",
              _schema({"projectPath": PROJECT_PATH, "outputPath": OUTPUT_PATH,
                       "preset": _enum(list(EXPORT_PRESETS), "Export preset."),
                       "overwrite": _bool("Replace existing output.", False)},
                      ["outputPath"]),
              tools.export, read_only=False, destructive=True),
    ]
    return {entry["definition"]["name"]: entry for entry in entries}


RESOURCES = [
    {
        "uri": "kiru://guide/ai-editing",
        "name": "How an AI should edit with KIRU",
        "description": "Text-only and vision workflows, safety and honest limits.",
        "mimeType": "text/markdown",
    },
    {
        "uri": "kiru://schema/edit-plan",
        "name": "KIRU edit plan schema",
        "description": "JSON schema, operation fields and example plan.",
        "mimeType": "application/json",
    },
    {
        "uri": "kiru://project/timeline",
        "name": "Open project timeline",
        "description": "Plain-text timeline for the open project.",
        "mimeType": "text/plain",
    },
    {
        "uri": "kiru://project/transcript",
        "name": "Open project transcript",
        "description": "Timestamped transcript text for the open project.",
        "mimeType": "text/plain",
    },
    {
        "uri": "kiru://project/storyboard",
        "name": "Open project storyboard",
        "description": "Textual shot list for the open project.",
        "mimeType": "text/plain",
    },
]

PROMPTS = [
    {
        "name": "kiru_text_only_edit",
        "title": "Edit with KIRU as a text-only model",
        "description": "Use transcript/storyboard/timeline text only; dry-run before applying.",
        "arguments": [{"name": "goal", "description": "Editing goal", "required": True}],
    },
    {
        "name": "kiru_vision_edit",
        "title": "Edit with KIRU as a vision model",
        "description": "Use labelled contact sheets/frames plus transcript/storyboard; verify before/after.",
        "arguments": [{"name": "goal", "description": "Editing goal", "required": True}],
    },
    {
        "name": "kiru_review_edit",
        "title": "Review a KIRU edit plan",
        "description": "Check a plan against timeline/transcript/storyboard before applying.",
        "arguments": [{"name": "goal", "description": "What the edit should achieve", "required": True}],
    },
]


class McpServer:
    def __init__(self, session: KiruSession) -> None:
        self.session = session
        self.tools = build_tools(session)

    def _result(self, request_id: Any, result: dict[str, Any]) -> dict[str, Any]:
        return {"jsonrpc": "2.0", "id": request_id, "result": result}

    def _error(self, request_id: Any, code: int, message: str) -> dict[str, Any]:
        return {"jsonrpc": "2.0", "id": request_id,
                "error": {"code": code, "message": message}}

    def handle(self, message: dict[str, Any]) -> dict[str, Any] | None:
        method = message.get("method")
        request_id = message.get("id")
        params = message.get("params") or {}
        is_notification = "id" not in message
        try:
            if method == "initialize":
                requested = params.get("protocolVersion")
                version = requested if requested in SUPPORTED_PROTOCOLS else SUPPORTED_PROTOCOLS[0]
                return self._result(request_id, {
                    "protocolVersion": version,
                    "capabilities": {
                        "tools": {"listChanged": False},
                        "resources": {"subscribe": False, "listChanged": False},
                        "prompts": {"listChanged": False},
                    },
                    "serverInfo": {"name": SERVER_NAME, "version": SERVER_VERSION},
                    "instructions": AI_GUIDE,
                })
            if method in ("notifications/initialized", "notifications/cancelled"):
                return None
            if method == "ping":
                return self._result(request_id, {})
            if method == "tools/list":
                return self._result(request_id, {
                    "tools": [entry["definition"] for entry in self.tools.values()]
                })
            if method == "tools/call":
                return self._result(request_id, self._call_tool(params))
            if method == "resources/list":
                return self._result(request_id, {"resources": RESOURCES})
            if method == "resources/templates/list":
                return self._result(request_id, {"resourceTemplates": []})
            if method == "resources/read":
                return self._result(request_id, self._read_resource(params.get("uri")))
            if method == "prompts/list":
                return self._result(request_id, {"prompts": PROMPTS})
            if method == "prompts/get":
                return self._result(request_id, self._get_prompt(params))
            if is_notification:
                return None
            return self._error(request_id, -32601, f"Method not found: {method}")
        except Exception as exc:  # protocol-level guard; tool errors handled below
            if is_notification:
                print(f"kiru-mcp notification error: {exc}", file=sys.stderr)
                return None
            return self._error(request_id, -32603, str(exc))

    def _call_tool(self, params: dict[str, Any]) -> dict[str, Any]:
        name = params.get("name")
        arguments = params.get("arguments") or {}
        if name not in self.tools:
            return {
                "content": [{"type": "text", "text": f"Unknown tool {name!r}. Call tools/list."}],
                "structuredContent": {"error": f"Unknown tool {name!r}"},
                "isError": True,
            }
        if not isinstance(arguments, dict):
            return {
                "content": [{"type": "text", "text": "Tool arguments must be a JSON object."}],
                "structuredContent": {"error": "Tool arguments must be a JSON object."},
                "isError": True,
            }
        schema = self.tools[name]["definition"].get("inputSchema") or {}
        properties = schema.get("properties") or {}
        unknown = sorted(set(arguments) - set(properties))
        if unknown:
            return {
                "content": [{"type": "text", "text": f"Unknown argument(s) {unknown} for {name}. Call tools/list."}],
                "structuredContent": {"error": f"Unknown argument(s) {unknown}", "tool": name},
                "isError": True,
            }
        for required in schema.get("required") or []:
            if required not in arguments:
                return {
                    "content": [{"type": "text", "text": f"{name} needs {required}."}],
                    "structuredContent": {"error": f"Missing {required}", "tool": name},
                    "isError": True,
                }
        type_checks = {
            "boolean": lambda v: isinstance(v, bool),
            "string": lambda v: isinstance(v, str),
            "integer": lambda v: isinstance(v, int) and not isinstance(v, bool),
            "number": lambda v: isinstance(v, (int, float)) and not isinstance(v, bool),
            "array": lambda v: isinstance(v, list),
            "object": lambda v: isinstance(v, dict),
        }
        for field, value in arguments.items():
            spec = properties.get(field) or {}
            check = type_checks.get(spec.get("type"))
            if check is not None and not check(value):
                return {
                    "content": [{"type": "text", "text": f"{field} must be {spec.get('type')}, not {value!r}."}],
                    "structuredContent": {"error": f"{field} must be {spec.get('type')}", "tool": name},
                    "isError": True,
                }
            if spec.get("enum") is not None and value not in spec["enum"]:
                return {
                    "content": [{"type": "text", "text": f"{field} must be one of {spec['enum']}."}],
                    "structuredContent": {"error": f"Invalid {field}", "tool": name},
                    "isError": True,
                }
        try:
            result = self.tools[name]["handler"](arguments)
        except Exception as exc:
            return {
                "content": [{"type": "text", "text": str(exc)}],
                "structuredContent": {"error": str(exc), "tool": name},
                "isError": True,
            }
        images = result.pop("_images", []) if isinstance(result, dict) else []
        # Token efficiency: payload once in structuredContent; text is a
        # one-line summary (was: full JSON duplicated in both, ~2x wire tax).
        payload_bytes = len(json.dumps(result, ensure_ascii=False, separators=(",", ":")).encode())
        summary_keys = ", ".join(list(result)[:6]) if isinstance(result, dict) else type(result).__name__
        content: list[dict[str, Any]] = [{
            "type": "text",
            "text": f"{name} ok ({payload_bytes}B structuredContent: {summary_keys})",
        }]
        for image_path in images:
            path = Path(image_path)
            if path.exists():
                content.append(image_content(path))
        return {
            "content": content,
            "structuredContent": result,
            "isError": False,
        }

    def _read_resource(self, uri: Any) -> dict[str, Any]:
        if uri == "kiru://guide/ai-editing":
            text, mime = AI_GUIDE, "text/markdown"
        elif uri == "kiru://schema/edit-plan":
            text, mime = json.dumps(EDIT_PLAN_SCHEMA, indent=2), "application/json"
        elif uri in ("kiru://project/timeline", "kiru://project/transcript",
                     "kiru://project/storyboard"):
            _, project = self.session.ensure_project({})
            if uri.endswith("timeline"):
                text = timeline_summary(project, detail="standard")["text"]
            elif uri.endswith("transcript"):
                text = project_transcript(
                    project, self.session.guard, cache_dir=self.session.cache_dir()
                )["text"]
            else:
                transcript = project_transcript(
                    project, self.session.guard, cache_dir=self.session.cache_dir()
                )
                text = storyboard_project(
                    project, self.session.guard, transcript=transcript
                )["text"]
            mime = "text/plain"
        else:
            raise KiruError(f"Unknown resource {uri!r}. Call resources/list.")
        return {"contents": [{"uri": uri, "mimeType": mime, "text": text}]}

    def _get_prompt(self, params: dict[str, Any]) -> dict[str, Any]:
        name = params.get("name")
        goal = str((params.get("arguments") or {}).get("goal") or "Improve this edit.")
        if name == "kiru_text_only_edit":
            text = (
                f"Goal: {goal}\n\nYou cannot see video. Call kiru_get_understanding_bundle, "
                "reason only from timeline/transcript/storyboard/audio measurements, "
                "then kiru_validate_edit_plan, inspect the diff, apply only if it matches "
                "the goal, and verify with kiru_get_timeline plus kiru_render_preview."
            )
        elif name == "kiru_vision_edit":
            text = (
                f"Goal: {goal}\n\nCall kiru_get_understanding_bundle and "
                "kiru_get_contact_sheet. Cite grid coordinates, shot ids and timecodes. "
                "Use kiru_get_frame/crop for detail, dry-run the plan, apply, then verify "
                "with kiru_before_after_sheet."
            )
        elif name == "kiru_review_edit":
            text = (
                f"Goal: {goal}\n\nReview the proposed edit against timeline, transcript and "
                "storyboard. Check ids, ranges, caption timing, transitions, audio sync, "
                "and whether any claim relies on unmeasured OCR/object/speaker data."
            )
        else:
            raise KiruError(f"Unknown prompt {name!r}. Call prompts/list.")
        return {
            "description": name,
            "messages": [{
                "role": "user",
                "content": {"type": "text", "text": text},
            }],
        }

    def serve(self) -> int:
        print(
            f"kiru-mcp {SERVER_VERSION} roots={[str(r) for r in self.session.guard.roots]}",
            file=sys.stderr,
        )
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            try:
                message = json.loads(line)
            except json.JSONDecodeError as exc:
                response = self._error(None, -32700, f"Parse error: {exc}")
                print(json.dumps(response), flush=True)
                continue
            messages = message if isinstance(message, list) else [message]
            responses = []
            for item in messages:
                if isinstance(item, dict):
                    response = self.handle(item)
                    if response is not None:
                        responses.append(response)
            if responses:
                payload = responses if isinstance(message, list) else responses[0]
                print(json.dumps(payload, ensure_ascii=False), flush=True)
        return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="KIRU AI/MCP stdio server")
    parser.add_argument("--root", action="append", default=[],
                        help="Allowlisted root; repeat for multiple roots.")
    parser.add_argument("--project", default=None, help="Project JSON to open at startup.")
    parser.add_argument("--state-dir", default=None,
                        help="State/cache directory inside an allowlisted root.")
    parser.add_argument("--kiru-bin", default=None, help="Path to kiru-app binary.")
    args = parser.parse_args(argv)
    session = KiruSession(
        args.root or None,
        state_dir=args.state_dir,
        kiru_bin=args.kiru_bin,
    )
    if args.project:
        session.open_project(args.project)
    return McpServer(session).serve()


if __name__ == "__main__":
    raise SystemExit(main())
