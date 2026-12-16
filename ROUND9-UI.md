# KIRU Round 9 — UI/UX rebuild (Apple styling × lime/black refs)

Files changed (only): `kiru-app/src/App.tsx`, `kiru-app/src/App.css`.
No feature deleted; all wiring preserved. `npm run build` passes.

## What changed
- **Design system**: orange accent replaced everywhere by lime `#c6f24e`; near-black
  green-tinted background; frosted-glass floating panels (backdrop blur + saturate,
  hairline borders, 20px continuous corners, soft layered shadows); SF system font
  stack, tight headings, no shouty walls; spring-like transitions, physical press states.
- **Layout**: preview-dominant — side panels slimmed (236/244px), preview ≈69% width
  at 1600px (research target 65–75%). Floating frosted menubar; tool tabs and aspect
  switch are Apple segmented pills; Export is a lime pill.
- **Media grid** (ref2/5): rounded cards, real thumbnails, duration badges bottom-right,
  resolution meta, hover lift + lime border.
- **Preview** (ref1): lime selection/crop frame with corner + edge handles and
  rule-of-thirds grid on the selected clip; contextual clip-actions pill top-right
  (Auto captions / Effects / Color / Sound — real tab wiring, CapCut pattern);
  floating frosted transport pill with round SVG-icon buttons and a lime play button.
- **Timeline** (ref1/3/4 layout, lime not purple): floating panel, pill clips with
  filmstrip thumbnails, lime selection ring + glow, lime playhead with handle,
  cut markers on the ruler (real cut points — beat data lives in MCP and was NOT faked),
  first-class **Motion keyframe lane** with clickable lime diamonds under V1,
  diamond keyframe dots on clips, pill title/overlay/audio blocks.
- **Bottom mode bar** (ref2/5): Cut / Edit / Color / Sound / AI segmented pill with lime
  active state, wired to existing tabs; History + undo/redo buttons visible.
- **Inspector**: segmented pill tabs, grouped hairline sections, pill presets.
- **Browser preview seed**: outside Tauri (plain web), the editor now seeds the bundled
  public clips + a demo timeline (captions, overlays, motion keyframes, one audio clip)
  so it is demoable/screenshot-able; inside Tauri behaviour is unchanged (load failure
  still yields an empty project). Video thumbnails (bin, filmstrip, filter swatches)
  render via muted `<video>` seek when the thumb source is an mp4.

## Screenshots (1600×1000 unless noted, all read + defects fixed in passes)
- Before: `your_files/kiru-r9-before-editor.png`
- After editor: `your_files/kiru-r9-after-editor.png`
- After effects: `your_files/kiru-r9-after-effects.png`
- After color: `your_files/kiru-r9-after-color.png`
- After timeline crop: `your_files/kiru-r9-after-timeline.png`
- After 1280×800: `your_files/kiru-r9-after-1280.png`

Playback verified in browser demo (playhead advanced, timecode 00:02:08 after ~2.5s).

## Honest limits / judge scrutiny
- Screenshots are the browser demo seed, not the Tauri app on Adnan's Dell; backdrop
  blur + video thumbs need a real-device check (WebKitGTK blur support varies).
- Fire-overlay bin thumbnail can stay black until its 60s file metadata loads.
- Preview letterboxes (black sides) when the panel is wider than 16:9 — by design,
  no crop; caption wraps to two lines at 1280px.
- Beat markers/snap-to-beat NOT built: no beat data in App.tsx; ruler shows honest
  cut markers instead. Wiring MCP beat analysis into the GUI is the follow-up.
- Keyframe lane shows Motion only (selected clip); Scale/Opacity property lanes from
  ref1 would need per-property keyframe data the model doesn't split out yet.
- Inspector amber tip text and per-clip colour dots remain from earlier rounds
  (content preserved); judge may want them toned into the lime/gray system.

## Round 9b — judge fix pass (76/100 verdict executed)
P0: aspect-sized stage via container units (picture edge-to-edge, no void;
1-line clamp caption); placeholder-first thumbnails everywhere (gradient +
icon + label, frame fades in on present, fixed 0.5s seek, shared frame
capture cache for swatches/bin); one accent (orange/amber grep = 0 in
App.tsx/App.css; tip -> gray 2-line footnote with More); ruler even
intervals, no t=0 label, end label padded inside; one nav (bottom mode bar;
panel switcher demoted into left-panel header; contextual pill = Auto
captions only; Perf -> Speed).
P1: compact media header (+ Add media pill), overlay-label cards (6 demo
cards all visible at 1600; grid capacity >=8), V2 white-13% / V3 lime-20%
pills, A1 waveform strip, TR collapsed to 15px "Cuts" lane, hover-only
Lock/Hide, plain track names (Titles/Overlays/Video/Audio + code secondary),
Apple grouped inspector rows, centre-detent sliders (0.0 looks like zero),
scissors Cut icon, AI = dot+text, orphan grid icon removed, History pill,
dev footer replaced with plain status, SLICE OF LIFE fits, scroll fade masks,
equal-width Shot looks grid, sentence-case panel titles.
P2: chunky L-bracket crop handles + white-28% thirds, Motion lane labelled
with clip scope + full-width faint line, proper scrubber track/thumb,
duration bottom-right on V1 clips, kf dots only on Motion lane.
Screenshots: your_files/kiru-r9b-{cold,editor,effects,color,timeline,1280}.png
(cold = ~700ms after load, placeholders, no black rectangles).
Build: npm run build passes. Not pushed/deployed.
Limits: browser demo seed screenshots, not Tauri on Adnan's Dell; at 1280
bin thumbs may still be on placeholder at 4.5s under the no-range test
server (designed placeholder, not black); waveform peaks are deterministic
decorative bars, not decoded audio peaks; Scale/Opacity property lanes
still need model support.

## Round 9c — judge fix pass (85/100 verdict executed)
P0: cold preview placeholder (gradient + film glyph + clip name + shimmer,
held 1.1s past first presented frame so a black first frame never shows);
V1 pills get gradient + icon + label placeholders; all thumbnails now go
through one bounded decode queue (max 3 concurrent, request order,
metadata-only preload, seek-only capture, shared per-source cache,
failures evicted) — media + filmstrip + fire/particles thumbs load real
frames at 1600 AND 1280. 1280 stage measured 641.8px = 50.1% of window
(panels narrow to 198/202px, timeline tracks compress at <=860px height,
no black void — app background around stage). No clipped text: footnote
2 lines + More (static note folded in), effects bottom fade 38px + end
padding, "Cherry blossoms" wraps 2 lines, kf-row select wraps full-width.
Dev footer removed: status bar renders only with a real status/export/
aspect/adaptive message; demo seed sets empty status.
P1: lime budget (16:9 neutral + lime text, All 6 neutral, Inspector tab
neutral, Add media neutral with lime +, shot-look active = lime outline;
Export/selection/playhead/play/mode stay full lime). One nav finished:
left panel-switch deleted — bottom modes drive left panel (Cut=Media,
Edit=Effects, Color=Media+inspector Color, Sound=Audio, AI=Titles);
inspector tabs = Inspector/Speed only, Color/Sound panes get mode heads.
Panels shrink to content (align-self flex-start, max-height 100%).
Scrubber visible track + white/lime thumb. Color icon = sliders glyph,
placeholder icon = film/play glyph, Anchor chevron matches sections.
P2: Cuts lane 10-13px, Woosh pill wider with bigger waveform, timeline
total uses transport timecode format, filter names sentence case
(Shonen/Cyber/Slice of Life/Dark/Vivid/Mono), preview pill = Auto
captions only (clip name dropped).
Screenshots: your_files/kiru-r9c-{cold,editor,effects,color,timeline,1280}.png
(cold ~700ms; all read, defects iterated in 5 passes).
Build: npm run build passes. Not pushed/deployed.
Limits: browser demo seed, not Tauri/Dell; inspector Motion section
scrolls at 1000px height (bottom fade = scroll cue, kf rows below fold);
1280 stage 50.1% is just over the line — taller timeline content would
need panel collapse to go further; waveform bars still decorative.

## Round 9d — judge fix pass (88/100 verdict executed)
Files: `kiru-app/src/App.tsx`, `kiru-app/src/App.css`, `kiru-app/src/types.ts`
(aspect validation only). Build passes; math tests 259/259. Not pushed/deployed.
1. No clipped rows: inspector kf rows fit whole (easing select readable
   Ease Out/Smooth/Ease In + delete × in bounds), footnote moved below rows
   (flex order), graph label one line; scroll panes end with 24-26px fade +
   end padding (inspector graph / effects next filter row / 1280 caption
   field fade as scroll cue, no mid-text clip); Vivid desc one line;
   1280 hint one line; Motion lane label fits ("Motion · Position").
2. Panel balance: side panels full-height solid fills; media footer project
   card (clips/duration/canvas/selected) anchored bottom; color look card
   (filter/overlay/clip); at <=860px height Transform + Motion start
   collapsed so every inspector section head is reachable at 1280.
3. Scrubber: stage+scrub share one .stage-col width — measured identical
   x/width at 1280 (691.6px, stage 54.0% of window), thumb inside edges.
4. Reset color inside color pane padding; color text cut to one line
   ("Per-clip, over the preset grade."); stale "Rotation shows in preview"
   removed (rotation exports since bug-team fix).
5. Cold V1 placeholders icon-only (no duplicate clip name); Anchor chevron
   same glyph/rotation as sections; Cuts row deleted — cut/transition chips
   sit on V1 boundaries (click still opens Transitions), timeline shorter.
6. Margin: AI mode is a real panel (ref3 prompt pill, timeline context
   chips, plain-English how-it-runs plan, honest MCP connect state +
   `npm run mcp`, Copy prompt+context clipboard action, Auto captions
   shortcut — no fake generation); media controls compacted to 2 rows
   (chips / search+Templates) with denser cards; Motion lane labelled
   "Motion · Position" (Scale/Opacity lanes NOT faked — model can't
   keyframe them yet, per MOTION-REPORT B2).
Blur budget (explorer warning, ~1fps software-GL): backdrop blur removed
from menubar/left panel/inspector/timeline/tool tabs/caption/labels —
solid rgba fills + hairlines + soft shadow keep the Apple look; blur kept
only on transport pill, mode bar, menus, clip-actions pill, export dialog,
tooltips. Dell/WebKitGTK check still needed.
Frontend bug patches (ROUND9-BUGS.md) applied: waitPresented rvfc
cancellation; aspect edit-time validation in types.ts normalize (only
16:9/9:16 survive; no status channel in normalize, so silent coerce —
backend also rejects at export); frame-step pending-target accumulation;
stuck-cover bounded clear (1.5s, bound to seek seq + cover token);
drag-scrub preview-fetch in-flight cap 2 (paint already token-guarded,
coalesced seek per RAF).
Screenshots: your_files/kiru-r9d-{cold,editor,effects,color,timeline,1280,ai}.png
(all read, 3 iteration passes: blank easing select, truncated shot-look
labels, clipped effects row, Motion label ellipsis fixed).
Limits: browser demo seed, not Tauri/Dell; inspector graph + effects
overflow scroll with fade (by design); waveform bars decorative;
Scale/Opacity keyframe lanes need model support (cubic-bezier easing +
per-property keyframes are the MOTION-REPORT steals, not in this pass).

## Round 9e — judge fix pass (89/100 verdict executed)
Files: `kiru-app/src/App.tsx`, `kiru-app/src/App.css`, `kiru-app/src/types.ts`
(filter label copy only). Build passes; math tests 259/259. Not pushed/deployed.
1. Clipping killed by layout: inspector budget compacted (grouped Transform
   rows 3.5px, section heads 5px, kf rows 3px, timeline 198px) and easing
   graph shortened (SVG H 140->108, CSS height 98px, axis labels inside plot)
   — graph measured whole at 1600x1000 (bottom 633 < inspector bottom 648)
   in editor/cold/effects/ai; preset row below it is fade-masked scroll cue,
   no sliver. Effects: swatches 24px + tight name/desc — all 12 filter rows
   incl. Neon/Pastel descs fit whole; Vivid desc shortened in types.ts to
   "colour, maxed" (Noir "hard monochrome"), no ellipsis anywhere.
   1280 caption text + Cap start/end + Position (Bottom whole) fit inside
   inspector (crossing-element probe empty).
2. Voids: media cards taller (16/14 image wall, controls stay 2 rows) so
   grid->hint->project-card gap closes; color pane is flex column, sliders
   breathe (12px), look card anchors to panel bottom (bottom 630/648);
   AI plan card anchors bottom of its pane.
3. Anchor chevron is now the same ⌄ as open Transform/Motion (rotates 180
   when open) — verified in editor screenshot.
4. AI prompt pill has a lime send button inside the pill; Enter or click
   copies prompt+context (shared copyAiPrompt) and shows "Copied — paste it
   to your AI" + check state. Panel copy cut ~40% (lede + plan steps).
5. Cut chips nudged 16px left off the overlay label start ("particles" /
   "lightleak" fully readable); minor ruler labels hidden <=1350px (total
   label only at 1280, no crowding behind title pills).
6. Media density: 2 control rows, taller image-wall cards fill left panel.
Scale/Opacity lanes NOT faked (model limit stands).
Screenshots: your_files/kiru-r9e-{cold,editor,effects,color,timeline,1280,ai}.png
(all read full-size, 8 iteration passes: graph/preset sliver, effects desc,
color/media/AI voids, cut-chip overlap, 1280 cap row + Position truncation).
Limits: browser demo seed, not Tauri/Dell; inspector below Motion graph
(preset row, footnote, Speed/Mask/...) scrolls with fade by design;
waveform bars decorative; cubic-bezier/per-property keyframes still model work.

## Round 9f — margin pass (91/100 verdict executed)
Files: `kiru-app/src/App.tsx`, `kiru-app/src/App.css` only. Build passes;
math tests 259/259. Not pushed/deployed.
1. Graph label root cause: EasingGraph SVG had no viewBox, so CSS
   width:100% clipped its right edge ("ease-ou"). Added viewBox +
   label inset (x=W-18); viewBox height 108->82 so the drag dot stays
   round at rendered aspect. Verified whole in inspector zoom crop
   (kiru-r9f-graph-crop.png). Preset row is now a single-line
   horizontal scroll strip (fade = scroll cue) fitting whole above the
   fold: measured presets 616-640 < inspector bottom 648 at 1600x1000,
   footnote starts 652 (below fold, no sliver). Hint text moved to
   tooltip.
2. Voids filled with real content: color inspector sliders distribute
   (space-evenly) + real Filter chip strip (swatch dot + name, click
   applies filter, active = lime ring; look card 503-630 whole);
   AI panel gains 2x2 example prompt chips (Hook pop / Cut dead air /
   Beat captions / Punch-in drop) that fill the prompt pill with the
   full sentence; plan card ends 643 whole.
3. Media controls exactly 2 rows: [All/Video/Audio chips + Add] /
   [Search + Templates + audio icon button]; "Media" title row and
   chip counts removed (counts in tooltips). Cards taller (16/16.5)
   into the saved row. Search placeholder whole at 1600 and 1280.
4. Ruler labels get backing pill (ticks/cut marks no longer strike
   through 00:05:00); scrubber track inset 8px each side so the thumb
   sits fully inside the stage at t=0; 1280 Motion/Audio track
   headers get min-height + padding; keyframe rows plain words
   ("center", "right 2%") via kfPosLabel, exact % in tooltip.
Scale/Opacity lanes NOT faked (model limit stands).
Screenshots: your_files/kiru-r9f-{editor,color,ai,1280,effects}.png +
kiru-r9f-graph-crop.png (all read, 5 iteration passes: preset/footnote
fold geometry, AI examples overflow, search squeeze, kf-pos ellipsis,
1280 chip clipping, graph dot ellipse).
Limits: browser demo seed, not Tauri/Dell; preset + filter strips
scroll horizontally (partial chip + fade is the scroll cue);
waveform bars decorative; cubic-bezier/per-property keyframes still
model work.
