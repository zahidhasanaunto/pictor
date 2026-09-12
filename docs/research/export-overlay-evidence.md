# Overlays in the exported pixels

## What was in question

An earlier report from this work said the exported video did not contain its
text overlay. It does. The report was wrong, and the error is worth recording
because it was an instrument failure of a kind this project has hit before.

## The error

Frames were extracted with `ffmpeg -i <file> -ss <t>` into a fixed scratch path
and compared. Asking for a source frame at 12 s of a ten-second clip writes
nothing and returns success; the previous iteration's file was still there, and
the comparison read it. A frame compared against itself differs by zero, and
zero was read as "the overlay is absent".

The same shape as the flat-heap and stale-dump failures before it: a metric that
cannot move, reported as a measurement that did not move.

## The evidence that it is present

One export of the Text acceptance fixture with an additional overlay created
interactively through the editor's text tool, saved to `Movies/Pictor` and
decoded in display orientation. Every extraction checked for the exact byte
count a 1080x1920 luma frame must have.

| probe | differs from source | overlay |
| --- | --- | --- |
| 0.5 s | 6,488 px | the interactive one, whose raster staged 6,499 opaque pixels |
| 5 s | 0 px | none in span, and the export matches its source exactly |
| 9 s | 28,736 px | `text_sunrise`, gold |
| 11 s | 30,801 px | `text_hills`, magenta |
| 13 s | 41,711 px | `text_hills` |

The 5 s row is what "no overlay" actually looks like, measured on the same file
as the rows around it — which is what the earlier reading lacked.

Colour confirms it independently: 27,126 gold pixels at 9 s and 3,807 magenta at
12 s, against zero of either where the spans do not reach. The fixture chose
saturated colours for exactly this reason, and its comment says so.

## The artifacts, in order

Each was checked and each was correct.

- **Prepared raster.** `text_sunrise` 1034x103 with 39,044 opaque pixels,
  `text_hills` 671x114 with 55,714, the interactive one 864x101 with 6,499. Max
  alpha 255 in every case. Nothing blank.
- **Segment selection.** Seven segments planned, nothing pending, nothing
  invalid.
- **Native draw.** Logged per segment with geometry that reconciles: the
  rotated fixture overlay's quad is 0.294 NDC tall, which is a 95-pixel raster
  at 1.25 scale rotated 0.12 radians, and the axis-aligned bound of that is 217
  pixels of 1920.
- **Saved file.** The table above.

## What guards it now

`scripts/check-export-overlays.mjs` performs the comparison with the validity
check the manual version lacked: every extraction is removed first and its size
asserted afterwards, and a short read fails the run by name rather than seeding
the next comparison. `docs/research/text-acceptance-export.probes.json` is the
Text acceptance fixture's expected result.

Run it against a saved export:

    node scripts/check-export-overlays.mjs <export.mp4> \
      docs/research/text-acceptance-export.probes.json
