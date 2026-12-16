# KIRU Round 9 — Bug hunt (backend / scripts / sidecar)

Scope owned: `kiru-app/src-tauri/**`, `kiru-app/scripts/**`,
`kiru-app/sidecar/**`. Frontend (`src/App.tsx`, `src/App.css`,
`src/types.ts`) and MCP were NOT edited — frontend fixes needed are
documented as exact patches at the end. No push/deploy.

## Fixed

### High
1. **Managed-job spawn failure wedged all AI jobs forever**
   (`perf.rs spawn_managed_job`). The job record was inserted as
   "running" before spawn; a spawn error returned early and left it
   running forever. For AI jobs `ai_running_jobs()` then stayed at
   max and every later AI job was refused as "busy" until restart.
   Fix: remove the record on spawn error.
   Test: `r9_spawn_failure_leaves_no_running_job`.
2. **Export onto a source file destroyed the source**
   (`lib.rs start_export` + `run_export_opts`). Output path equal to
   a clip/audio/mask source made ffmpeg `-y` truncate the input it
   was reading. Fix: `export_output_conflict()` guard in both entry
   points, error names the clip. Same guard in `save_project`
   (project JSON over a media file).
   Test: `r9_export_and_save_refuse_to_destroy_sources`.
3. **Proxy follower `jobId: null` window** (`perf.rs ensure_proxy`).
   Leader claims with `None`, fills the id after spawn; a follower
   in between got `jobId:null, proxyPath:null`. The frontend polls
   only collected ids, so it finished polling instantly, refreshed
   the proxy map before the proxy existed, and never switched the
   preview over. Fix: follower waits up to 2 s for the leader's id
   (`wait_for_generation_job`); if the claim vanished and the proxy
   now exists, returns the path instead.
   Test: `r9_proxy_follower_waits_for_leader_job_id`.
4. **Rembg re-run segmented stale frames** (`sidecar/rembg_job.py`).
   Out-dir is deterministic per clip+trim and reused; stale
   `f*.png` from a longer previous run survived extraction and were
   encoded as extra mask frames past the clip end. Fix: clear
   `*.png` in frames/masks/cutout before extraction. Also
   `scale=W:-2` (odd heights broke encode steps) and positive
   sample-fps/width validation.

### Medium
5. **Rotation was preview-only** (`lib.rs clip_base_chain`). A
   rotated clip exported unrotated, no warning. Fix: ffmpeg
   `rotate=<rad>:ow=1280:oh=720:c=black` when rotation != 0.
   Divergence: export pivots on frame centre; preview pivots on the
   anchor (default 50/50 = centre, so the common case matches).
   Test: `r9_rotation_reaches_export_chain`.
6. **Caption drew one frame into the next clip** (`drawtext_spec`).
   `enable='between(t,gs,ge)'` is inclusive at `ge`; a caption
   ending at a clip boundary stacked under the next clip's caption
   for one frame. Fix: half-open `gte(t,gs)*lt(t,ge)`, matching
   typewriter steps.
7. **Aspect validation timing (backend half)**. Aspect was checked
   only at save/load; an MCP/batch project with a bogus aspect
   exported silently as 16:9. Fix: `validate_project` now calls
   `validate_project_aspect`. Edit-time half is frontend (below).
   Test: `r9_validate_project_rejects_bad_aspect`.
8. **Cancel during spawn was lost** (`perf.rs`). Cancel before the
   child slot filled set the flag, found no child, returned false,
   and the job ran to completion. Fix: spawn honours the flag right
   after inserting the child; `cancel_job` returns true when the
   flag is set on a running job.
9. **Short clips never got thumbnails** (`make_thumbnail_blocking`).
   `-ss 1` on a <1 s clip produces no frame but ffmpeg exits 0, so
   the rename failed. Fix: retry at `-ss 0`, require non-empty
   output; `scale=320:-2`.
10. **Cover art won the probe slot** (`probe_clip_blocking`).
    Attached-pic "video" streams (mp3/m4a album art) set
    width/height/fps. Fix: probe `stream_disposition=attached_pic`
    and skip those streams.
11. **Caption sidecar cues could fail export validation**
    (`sidecar/caption.py group_words`). A single word >42 chars made
    a cue over the export cap; NaN/negative/end-before-start word
    timings made invalid cues. Fix: split long words into <=42-char
    chunks over their span, sanitize timings, sort cues, clamp
    overlaps without making `end <= start`.
12. **`save_project` was non-atomic**. Crash mid-write truncated
    the only copy. Fix: temp file in same dir + rename (Windows
    remove+retry fallback).
13. **Sidecar job inputs**: NaN/negative caption start/duration
    silently meant "whole file"; NaN rembg trims slipped past `<=`
    and died cryptically in ffmpeg. Both now fail fast with a clear
    error (`start_caption_job`, `start_rembg_job`).

### Low (media server — seek path)
14. `pct_decode` panicked when `%` was followed by a multi-byte
    UTF-8 char (string slicing split the char), killing the handler
    thread. Byte-wise hex parse now.
    Test: `r9_media_decode_and_content_type`.
15. Uppercase extensions (`.MP4`, `.MOV` — common from cameras)
    served `application/octet-stream`; WebKit can refuse to play.
    Content type is now case-insensitive, plus m4v/avi/webp/m4a/
    flac/ogg.
16. `Range:` header only accepted two casings; `RANGE:` got a
    silent 200 full-file reply instead of 206 for a seek. Header
    names are now matched case-insensitively (Range + Host).
17. HEAD requests got 405; some media stacks probe with HEAD.
    Now served as GET headers with no body. Query strings
    (`?v=…` cache-bust) no longer break the file path. Write
    timeout added so a stalled reader cannot hold a connection
    slot forever.

## Known blockers — status from the backend side

- **Seek/scrub stale picture, drag-scrub not following, black
  transients, frame-step dropped clicks, stuck cover on
  seek-without-hold**: these live in `src/App.tsx` deck logic
  (UI-team owned this round). Backend contributions fixed above:
  Range casing (16), HEAD (17), uppercase media types (15),
  proxy follower window (3). Exact frontend patches below.
- **Proxy follower jobId:null**: fixed (3).
- **Aspect validation timing**: backend half fixed (7);
  edit-time half below.

## Frontend patches needed (exact, for UI team)

1. **waitPresented rvfc cancellation** (`App.tsx` ~line 860):
   store the id from `requestVideoFrameCallback` and call
   `cancelVideoFrameCallback(id)` inside `finish()`. Today the
   callback stays armed after finish (guarded by `done`, but it
   retains the closure and can fire into a later seek's deck
   state checks).
2. **Aspect edit-time validation** (`types.ts` normalizeProject
   ~line 424): `const aspect = ... ?? "16:9"` passes any string
   through. Validate: only `"16:9" | "9:16"` survive, anything
   else becomes `"16:9"` with a status warning — so a corrupt
   aspect is caught when the project is edited/loaded in the UI,
   not at save/export (backend now also rejects at export).
3. **Frame-step 1:1**: accumulate a pending step count while the
   deck is seeking instead of issuing a seek per click that the
   same-frame guard / deck state can swallow; apply the summed
   target on `seeked`. Rapid `,`/`.` presses must move exactly
   N frames.
4. **Stuck cover on seek-without-hold**: in `seek()`, the
   keep-outgoing cover is only cleared when the hold canvas has a
   frame. When there is no hold frame, arm a bounded clear: clear
   the cover on the target deck's presented non-black frame (same
   `holdClearDecision` path) or after a short timeout, whichever
   first — never leave it bound to a superseded seek token.
5. **Drag-scrub picture follow**: keep the coalesced seek, but
   also paint the preview-frame fetch (already token-guarded) at
   drag resolution during the drag, not only on release; drop
   fetches whose token is stale (already done) and cap in-flight
   preview decodes (backend permit cap is 2).

## Tests run

- `node scripts/math-tests.mjs` — 259 passed, 0 failed (baseline,
  before changes; scripts/ untouched this round).
- Python sidecar checks (inline): `group_words` long-word split,
  NaN/negative sanitizing, sentence split unchanged — OK;
  `python3 -m py_compile sidecar/*.py` — OK.
- Cargo (host lost gtk/webkit dev libs in a VM swap; build uses
  preserved `.r5-build`/`.r5-sysroot` pkgconfig/libs + a
  `/tmp/kiru-libs/libdbus-1.so` symlink):
  `cargo test --lib -- r9_` — **6 passed, 0 failed** (all new
  regression tests). Existing subset
  `r7_media_host_and_range save_load_roundtrip
  r7_project_aspect_roundtrip validate_project r7_thumbnail
  r7_export_target` — **10 passed, 0 failed**. Full 97-test suite
  not run (many tests render real exports; subset covers every
  touched area except thumbnail/probe/rotation export pixels).

## Remaining risks / not fixed

- Export still drops source-clip audio (documented limit), 9:16
  export unbuilt, keyframe motion on sub-100% scale axis is
  preview-only in the pad step, rotation anchor divergence (5).
- `preview_frame` permit queue is unbounded: a scrub storm queues
  stale decodes behind the 2-wide cap. Needs frontend debounce /
  cancellation token (patch 5) or a backend try-acquire timeout —
  left alone to avoid breaking hover behaviour mid-round.
- Caption single-line text >~62 chars still overflows at the 30px
  auto-fit floor (drawtext does not wrap); auto-cues are capped,
  manual captions are not validated for length.
- Duplicate clip ids in a hand-built project are not rejected;
  frontend selection/deck identity assumes uniqueness.
- Standard export invariant (1280x720/30fps/409f/13.633s): no
  graph change for unrotated, caption-boundary-free projects
  except the caption half-open enable (6), which can change the
  single boundary frame's pixels where a caption ends exactly on
  a frame time. Frame count/duration unchanged.
