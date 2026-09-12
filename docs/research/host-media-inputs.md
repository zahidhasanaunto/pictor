# Host media inputs — who owns acquisition

**Pictor receives a readable, stable URI. The host owns acquisition and any
copying.** This is the same division as image normalisation: the library does
not know what a platform's picker returns, and must not grow code that guesses.

## What the adapters require

`@pictor-sdk/video-android` opens whatever URI it is given with Media3, and
`ThumbnailDecoder` opens the same URI with `MediaMetadataRetriever`. Both need
the URI to be:

- **readable by the app** for as long as the project references it, and
- **stable** across backgrounding, activity recreation and editor remount.

A `content://` URI from `MediaStore` satisfies neither on its own: it needs a
permission the app may not hold, and a picker's per-URI grant is transient.

## What Android's picker path actually gives you

Verified by reading `expo-image-picker` 17.0.11's `MediaHandler.handleVideo`:

```kotlin
val outputFile = createOutputFile(cacheDirectory, ".mp4")
copyFile(sourceUri, outputFile, context.contentResolver)
val outputUri = outputFile.toUri()
```

**The picked video is copied into the app's own cache and returned as a `file://`
URI.** That copy is app-owned and stable, so the requirement above is already
met before Pictor sees it, and:

- the example needs **no** `READ_MEDIA_VIDEO`. The system picker grants per-URI
  access for the copy, and broad gallery access would be the wrong ask for an
  app that only ever opens what the user explicitly chose;
- there is nothing for Pictor to normalise. Adding cache-copying inside an engine
  package would duplicate the host's work and put filesystem logic where it does
  not belong.

`expo-image-picker` also reports `rotation`, and swaps `width`/`height` when the
rotation is 90° or 270°, so a portrait recording encoded as 1920×1080 is reported
as 1080×1920. Hosts on other stacks must do the same or pass the rotation
through, otherwise a clip's aspect will be wrong before the timeline ever sees it.

## The contract, stated

A host supplying media to Pictor must provide, per clip:

| | |
| --- | --- |
| `source` | a URI the app can open for the project's lifetime — `file://` to app storage is the safe default |
| `metadata.duration` | microseconds |
| `metadata.size` | display size, with rotation already applied |

If a platform's picker hands back a transient or permission-scoped URI, **the
host copies it** — as `expo-image-picker` already does on Android — before
constructing the clip.

## A correction worth keeping

An earlier diagnosis of "gallery videos do not play" concluded the example was
missing `READ_MEDIA_VIDEO`. That was wrong. It was reached by opening a raw
`MediaStore` id directly — a path the example never uses — which failed with
`SecurityException` inside Media3's loader, surfaced only as
`ERROR_CODE_IO_UNSPECIFIED: Source error`. Declaring the permission made *that
synthetic path* work and proved nothing about the picker path, which was already
using an app-owned `file://` copy and needed no permission at all.

The real defect — the renderer's frame count freezing while the player kept
advancing through windows — is **not** explained by access, and remains open.
