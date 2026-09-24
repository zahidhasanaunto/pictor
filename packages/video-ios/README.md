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
| preview: load, draw, play/pause, seek, background, dispose | in progress |
| composition playback | not started |
| export | not started |
