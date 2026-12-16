#!/usr/bin/env python3
"""KIRU round 4 — one-frame MediaPipe selfie-segmentation sidecar.

Runs the MediaPipe selfie segmenter (Apache-2.0, 249 KB model) on a
single frame and writes a grayscale confidence mask PNG + a small
result JSON. Used for the live "click a person, see the cutout" preview
in the Program monitor — inference itself is ~17-20 ms/frame on this
CPU (RESEARCH4.md §3.2); the process spawn is the slow part, so this
is click-triggered, not per-frame video.

People only: the model sees persons, nothing else. On a frame with no
person the mask comes back ~empty and coverage ~0 — that is correct
behaviour, not a failure.

Usage:
  mediapipe_frame.py --image frame.png --model selfie_segmenter.tflite
                     --out mask.png --result result.json
Result: {"coverage": 0.42, "mean_conf": 0.31, "width": 1024, "height": 576,
         "maskB64": "<base64 PNG of the mask>"}
coverage = fraction of pixels with confidence > 0.5. The mask is
embedded base64 in the result JSON (round-4 fix #10) so the async
job's result payload carries everything the frontend needs — no
second read of the mask file.
"""
import argparse
import base64
import json
import sys


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--image", required=True)
    ap.add_argument("--model", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--result", required=True)
    args = ap.parse_args()

    import numpy as np
    from PIL import Image
    import mediapipe as mp
    from mediapipe.tasks import python as mp_python
    from mediapipe.tasks.python import vision

    options = vision.ImageSegmenterOptions(
        base_options=mp_python.BaseOptions(model_asset_path=args.model),
        running_mode=vision.RunningMode.IMAGE,
        output_category_mask=False,
        output_confidence_masks=True,
    )
    segmenter = vision.ImageSegmenter.create_from_options(options)
    mp_image = mp.Image.create_from_file(args.image)
    result = segmenter.segment(mp_image)
    conf = np.asarray(result.confidence_masks[0].numpy_view(), dtype=np.float32)
    conf = np.squeeze(conf)  # tasks API returns (1, H, W); we want (H, W)
    assert conf.ndim == 2, f"unexpected mask shape {conf.shape}"
    mask = (np.clip(conf, 0.0, 1.0) * 255.0).astype(np.uint8)
    Image.fromarray(mask, mode="L").save(args.out)
    coverage = float((conf > 0.5).mean())
    with open(args.out, "rb") as f:
        mask_b64 = base64.b64encode(f.read()).decode("ascii")
    out = {
        "coverage": round(coverage, 4),
        "mean_conf": round(float(conf.mean()), 4),
        "width": int(mask.shape[1]),
        "height": int(mask.shape[0]),
        "maskB64": mask_b64,
    }
    with open(args.result, "w", encoding="utf-8") as f:
        json.dump(out, f)
    print(json.dumps(out))
    return 0


if __name__ == "__main__":
    sys.exit(main())
