# Photo clips through Media3 1.9.4 — the precise blocker

**Question.** Can a still photo be a playlist item on the same authoritative
clock as the video clips, and reach the screen through the persistent
external-OES `SurfaceTexture` the compositor already draws?

**Answer.** The clock, yes. The pixels, no.

## Evidence, read from the shipped artifact

Not from documentation. `media3-exoplayer-1.9.4.aar` was unpacked from the
Gradle cache and disassembled with `javap`. No extra artifact is required —
image support is in `media3-exoplayer` itself:

```
androidx/media3/exoplayer/image/ImageRenderer.class
androidx/media3/exoplayer/image/ImageOutput.class
androidx/media3/exoplayer/image/BitmapFactoryImageDecoder.class
androidx/media3/exoplayer/image/ExternallyLoadedImageDecoder.class
```

**1. A still can hold a real duration on the player's clock.**

```
public androidx.media3.common.MediaItem$Builder setImageDurationMs(long);
```

So a photo would be a genuine playlist window, and one player clock would run
continuously through video and photo items. That half of the requirement is met.

**2. The image sink is a `Bitmap` callback, not a `Surface`.**

```
public interface androidx.media3.exoplayer.image.ImageOutput {
  public abstract void onImageAvailable(long, android.graphics.Bitmap);
  public abstract void onDisabled();
}

public abstract void androidx.media3.exoplayer.ExoPlayer.setImageOutput(ImageOutput);
```

`ExoPlayer` exposes exactly one image sink, and it delivers `Bitmap`s to the
application.

**3. `ImageRenderer` has no surface at all.**

```
private androidx.media3.exoplayer.image.ImageOutput imageOutput;
private android.graphics.Bitmap outputBitmap;
```

Its fields are an `ImageOutput` and a `Bitmap`. There is no `Surface` field and
no code path to one.

**4. The two outputs are different renderer messages.**

```
public static final int MSG_SET_VIDEO_OUTPUT;
public static final int MSG_SET_IMAGE_OUTPUT;
```

`MSG_SET_VIDEO_OUTPUT` is what carries a `Surface` to `MediaCodecVideoRenderer`.
`ImageRenderer` handles `MSG_SET_IMAGE_OUTPUT`. They are not interchangeable, and
nothing routes one to the other.

## The blocker, stated exactly

**A photo clip cannot be rendered through the persistent external-OES
`SurfaceTexture` using stable ExoPlayer APIs in Media3 1.9.4.** Media3 will
schedule it on the correct clock and decode it, and will then hand the
application a `Bitmap` — a CPU image on the JS/main side — rather than producing
a frame in the GL texture the compositor samples.

Composing that `Bitmap` would mean a second image path into the renderer
alongside the external texture. That is not an independent JS timer, and it is
not obviously wrong; but it is a second path, and adopting it is a decision about
the composition architecture rather than a detail. **So M3 stops here and reports
rather than choosing.**

Routes that would close it, none of them taken here:

- `CompositionPlayer` (`media3-transformer`) composes images and video into one
  video output. It is explicitly out of scope for M3, and it is a different
  player with its own lifecycle.
- Uploading the `Bitmap` to a texture and composing it in Skia alongside the
  external texture — a second source, one composition, and a real design choice.
- `ExternallyLoadedImageDecoder` changes who *decodes* the image, not where the
  result goes. It does not help.

## What the code does in the meantime

`playlistOf` returns `{ items, unsupported }`. A photo is reported as
`reason: 'photo-unsupported'` with a message naming `ImageRenderer`, and
**`Media3.setPlaylist` throws** unless the caller passes `allowDivergence: true`.

The reason for refusing rather than skipping: a skipped clip keeps its span on
the timeline while contributing nothing to playback, so the timeline's duration
and the player's disagree by exactly its length, and every seam after it lands in
the wrong place. That does not present as an error. It presents as an editor that
works and is slightly out of sync — the most expensive kind of defect this
project has already paid for once.

`playableDuration` sums the **window spans**, not the last window's end. Those
differ precisely when the unsupported clip is in the middle: a photo between two
videos leaves the final window ending exactly where the project ends, so an
end-based measure reports zero divergence while seconds of timeline never play.
A test pins that case.
