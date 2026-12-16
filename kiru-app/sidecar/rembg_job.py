#!/usr/bin/env python3
"""KIRU round 4 — rembg export-quality background-removal job.

Segments sampled frames of a clip with rembg + an EXPLICITLY NAMED
model (default `u2net`, Apache-2.0, 176 MB). Never the rembg default:
since rembg 2.0.86 the default model is `bria-rmbg` (commercial
licence, CC BY-NC) — KIRU must never call bare remove() / the default
(RESEARCH4.md §3.1). Safe alternatives: `u2net` (default here) or
`isnet-general-use` (Apache-2.0, better edges, ~2-5x slower).

Outputs in --out-dir:
  mask.mp4     — grayscale mask video, 30 fps (10 fps sampled masks,
                 duplicated to 30 fps), for the ffmpeg export alphamerge
  cutout.mov   — RGBA ProRes 4444 cutout of the subject (alpha video the
                 user can take elsewhere; H.264 exports cannot hold alpha)
  result.json  — {"mask_video", "cutout_video", "frames", "sampled_fps",
                  "width", "height", "model"}
Progress is written to --progress as JSON after every frame:
  {"status": "running", "percent": 42, "message": "frame 12/50"}

Sampling: every 3rd frame at 30 fps = 10 fps masks, ~1.8 s/frame at
1024x576 on this CPU, so a 5 s clip is ~50 frames / ~90 s. The export
steps the 10 fps mask video back up to 30 fps (masks hold for 3 frames
each) — a stated trade, not a bug.
"""
import argparse
import json
import os
import subprocess
import sys


def write_progress(path, status, percent, message):
    if not path:
        return
    try:
        with open(path, "w", encoding="utf-8") as f:
            json.dump({"status": status, "percent": percent, "message": message}, f)
    except OSError:
        pass


def run(cmd, what):
    proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if proc.returncode != 0:
        raise RuntimeError(
            f"{what} failed: " + proc.stderr.decode("utf-8", "replace")[-600:]
        )
    return proc


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--input", required=True)
    ap.add_argument("--trim-in", type=float, default=0.0)
    ap.add_argument("--trim-out", type=float, default=0.0)
    ap.add_argument("--out-dir", required=True)
    ap.add_argument("--model", default="u2net")
    ap.add_argument("--sample-fps", type=float, default=10.0)
    ap.add_argument("--width", type=int, default=960)
    ap.add_argument("--progress", default="")
    ap.add_argument("--result", required=True)
    ap.add_argument("--u2net-home", default="")
    args = ap.parse_args()

    # Cache dir comes in as an arg (not env) because the Tauri side
    # spawns through the perf AI manager, which does not set env vars.
    if args.u2net_home:
        os.environ["U2NET_HOME"] = args.u2net_home

    if args.model == "bria-rmbg":
        print("refusing bria-rmbg: commercial licence, not for KIRU", file=sys.stderr)
        return 2

    if args.sample_fps <= 0 or args.width <= 0:
        raise RuntimeError("sample-fps and width must be positive")
    os.makedirs(args.out_dir, exist_ok=True)
    frames_dir = os.path.join(args.out_dir, "frames")
    masks_dir = os.path.join(args.out_dir, "masks")
    cut_dir = os.path.join(args.out_dir, "cutout")
    for d in (frames_dir, masks_dir, cut_dir):
        os.makedirs(d, exist_ok=True)
        # Round 9: the out-dir is deterministic per clip+trim, so
        # a re-run reuses it. Stale f*.png from a previous (longer)
        # run survived extraction and were segmented/encoded as
        # extra mask frames past the clip end. Clear them first.
        for name in os.listdir(d):
            if name.endswith(".png"):
                try:
                    os.remove(os.path.join(d, name))
                except OSError:
                    pass

    dur = args.trim_out - args.trim_in
    if dur <= 0:
        raise RuntimeError("empty trim range")
    write_progress(args.progress, "running", 3, "Extracting sampled frames…")
    run([
        "ffmpeg", "-v", "error", "-y",
        "-ss", str(args.trim_in), "-i", args.input,
        "-t", str(dur),
        # -2 (even height): odd heights break the yuv/gray encode
        # steps below for some source aspect ratios.
        "-vf", f"fps={args.sample_fps},scale={args.width}:-2",
        os.path.join(frames_dir, "f%04d.png"),
    ], "frame extraction")

    frames = sorted(f for f in os.listdir(frames_dir) if f.endswith(".png"))
    if not frames:
        raise RuntimeError("no frames extracted from clip")
    n = len(frames)

    write_progress(args.progress, "running", 8, f"Loading rembg model {args.model}…")
    from PIL import Image
    from rembg import new_session, remove

    # NEVER the default model — named explicitly (see module docstring).
    session = new_session(args.model)
    w0 = h0 = 0
    for i, name in enumerate(frames):
        src = os.path.join(frames_dir, name)
        img = Image.open(src).convert("RGB")
        w0, h0 = img.size
        out = remove(img, session=session)
        # out is RGBA: alpha channel is the matte.
        alpha = out.split()[3]
        alpha.save(os.path.join(masks_dir, name))
        out.save(os.path.join(cut_dir, name))
        pct = 8 + int(72 * (i + 1) / n)
        write_progress(
            args.progress, "running", pct,
            f"Segmenting frame {i + 1}/{n} ({args.model})…",
        )

    write_progress(args.progress, "running", 84, "Building mask video…")
    mask_video = os.path.join(args.out_dir, "mask.mp4")
    run([
        "ffmpeg", "-v", "error", "-y",
        "-framerate", str(args.sample_fps),
        "-i", os.path.join(masks_dir, "f%04d.png"),
        "-vf", "fps=30,format=gray",
        "-c:v", "libx264", "-pix_fmt", "gray", "-crf", "18",
        mask_video,
    ], "mask video")

    write_progress(args.progress, "running", 92, "Building RGBA cutout video…")
    cutout_video = os.path.join(args.out_dir, "cutout.mov")
    run([
        "ffmpeg", "-v", "error", "-y",
        "-framerate", str(args.sample_fps),
        "-i", os.path.join(cut_dir, "f%04d.png"),
        "-vf", "fps=30",
        "-c:v", "prores_ks", "-pix_fmt", "yuva444p10le",
        cutout_video,
    ], "cutout video")

    result = {
        "mask_video": mask_video,
        "cutout_video": cutout_video,
        "frames": n,
        "sampled_fps": args.sample_fps,
        "width": w0,
        "height": h0,
        "model": args.model,
    }
    with open(args.result, "w", encoding="utf-8") as f:
        json.dump(result, f, indent=1)
    write_progress(
        args.progress, "done", 100,
        f"Done — {n} masks ({args.model}), mask video + ProRes cutout ready",
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
