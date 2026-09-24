# @pictor-sdk/video-ios

Optional iOS video playback and export adapter for Pictor. **Experimental** —
under development, and not yet published.

## What this is

The Apple counterpart to `@pictor-sdk/video-android`, and deliberately not a
translation of it.

Android publishes a persistent external-OES texture and hands Skia one
long-lived `SkImage` over it; `@pictor-sdk/video-skia` is built around that,
down to `GL_TEXTURE_EXTERNAL_OES` and a texture matrix. None of that exists on
iOS, where Skia runs on Metal. So the adapters do not share a frame mechanism
and were never going to.

What they do share is everything above the frame. `VideoFrameSource.image` is an
`SkImage`, so an iOS-decoded frame goes into the same scene resolver, the same
overlay and text renderers, the same history and the same export contracts. The
timeline is interpreted once, in `@pictor-sdk/video-core`, on both platforms.

## What is underneath

`Skia.Video` — React Native Skia's own decoder, which on Apple platforms is
`AVPlayer` with an `AVPlayerItemVideoOutput` producing Metal-compatible BGRA
pixel buffers. It is the starting point rather than a native module of ours
because it hands back exactly the type the shared composition path wants, and
because Skia is already a peer dependency, so a preview costs this package no
native build at all.

## What it cannot do yet

Written down because these decide whether the foundation survives:

- **No per-frame timestamp.** `JsiVideo::nextImage` computes the presentation
  time in C++ and discards it at the JavaScript boundary. This package can say
  a frame is the newest the player has, not *which* source time it is — which
  is not enough to prove a composition shows the right clip at a boundary.
- **Asynchronous seek.** `seek` is `AVPlayer`'s, so the next pull may still be
  the previous frame. `pendingSeekUs` records what was asked for, so a caller
  can tell "not settled yet" from "settled wrong".

When either bites, the fix belongs here — a decoder of our own behind this same
interface — and not in a host working around it.

## Status

| slice | state |
| --- | --- |
| preview: load, draw, play/pause, seek, background, dispose | **verified on device** |
| composition playback | not started |
| export | not started |

### What slice 1 demonstrated, on an iPhone 17 Pro Max (iOS 27.0)

A generated clip — 270×480, 180 frames, 6 s, each frame carrying its index as
luma bands — opened, drawn, and driven. The oracle is the **picture**, not a
clock: each screenshot's canvas area is signatured, so a preview holding one
convincing frame cannot pass.

| check | evidence |
| --- | --- |
| opens at the beginning | the opening frame and `seek(0)` signature identically |
| playback advances | three shots 1.2 s apart, three different signatures |
| seek lands, and agrees with playback | `seek(4 s)` matches the frame playback reached at 3.6 s |
| pause holds | state `paused`, picture unchanged |
| background and resume | transport pauses on leaving, the loop survives, playback advances again on return |
| metadata | 270×480, 30 fps, 6 000 000 µs |

### The three defects it found

All three were invisible to types and unit tests, and all three are fixed here
rather than worked around in a host:

1. **`duration()` is milliseconds**, not seconds — a six-second clip reported a
   six-thousand-second timeline.
2. **A frame pulled on the JavaScript thread draws as nothing.** The canvas
   renders on the UI runtime; the loop had to move there.
3. **The worklet must hold the decoder, not a wrapper.** The UI runtime can only
   call worklets and JSI host objects, so calling a plain closure aborted the
   process.

And one behaviour normalised: `Skia.Video` **starts playing when it is opened**,
so a source had already run to its end before anything was asked of it.
