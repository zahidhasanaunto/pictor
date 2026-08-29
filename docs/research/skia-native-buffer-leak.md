# Audit: the native-buffer image leak in React Native Skia

Read-only. No `package.json`, lockfile, override or native version was touched;
the comparison versions were unpacked from published npm tarballs into a
scratch directory.

## What we measured first

Five sequential playback sessions on a Pixel 7 retain **+26.9 MB of EGL memory
each, linearly**, while Pictor's own ownership ledgers balance exactly. With
image import disabled and nothing else changed, the drift is **+0.0 MB**. The
amount is one YUV420 buffer per cached image (27 576 kB ÷ 9 = 3 064 kB =
1088×1920×1.5). See `video-playback.md`.

## The cause, in the pinned source

`@shopify/react-native-skia@2.2.12`, `cpp/api/JsiSkHostObjects.h`:

```cpp
JSI_HOST_FUNCTION(dispose) {
  // This is a no-op on native
  return jsi::Value::undefined();
}
```

`SkImage.dispose()` does nothing on native. It exists for the CanvasKit
backend. The `sk_sp<SkImage>` is released only when Hermes collects the
`JsiSkImage`, and only then does the release proc run.

The release path itself is correct — `android/cpp/rnskia-android/GrAHardwareBufferUtils.cpp`:

```cpp
~GLTextureHelper() {
  glDeleteTextures(1, &fTexID);
  // eglDestroyImageKHR will remove a ref from the AHardwareBuffer
  eglDestroyImageKHR(fDisplay, fImage);
}
```

and it is wired up: `OpenGLContext::MakeImageFromBuffer` passes `deleteImageProc`
to `SkImages::BorrowTextureFrom`. Nothing is wrong with the teardown. It is
simply never reached, because the only thing that would reach it is a garbage
collection that does not come. The intended nudge is
`setExternalMemoryPressure` at construction, which is evidently not enough on
the UI runtime.

**This is why calling `dispose()` more carefully could not help, and why
deferring it past a canvas re-render changed the figure by exactly nothing.**

## 1. Is it fixed upstream?

Yes, by two independent changes.

**`dispose()` became real.** From 2.5.0, `cpp/api/JsiSkHostObjects.h`:

```cpp
JSI_HOST_FUNCTION(dispose) {
  if (!isDisposed()) {
    thisValue.asObject(runtime).setExternalMemoryPressure(runtime,
                                                          kMinMemoryPressure);
  }
  safeDispose();
  return jsi::Value::undefined();
}
```

`safeDispose()` calls a virtual `releaseResources()`, which drops the wrapped
pointer. Disposal no longer waits for a collector.

**GPU deletion became thread-correct.** `~JsiSkImage` now hands the image to a
`Dispatcher` bound to the thread that created it:

```cpp
~JsiSkImage() override {
  if (!isDisposed()) {
    // GPU resources (like SkImage) must be deleted on the same Thread they
    // were created on, so in this case we schedule deletion to run on the
    // Thread this Object was created on.
    auto image = getObjectUnchecked();
    if (image && _dispatcher) { _dispatcher->run([image]() {}); }
    releaseResources();
  }
}
```

That is the same hazard that crashed this project earlier on Hermes' `hades`
collector.

**Bonus, in the Android import path.** 2.2.12 has a dropped assignment —

```cpp
case AHARDWAREBUFFER_FORMAT_R5G6B5_UNORM:
  GrBackendFormats::MakeGL(GR_GL_RGB565, GR_GL_TEXTURE_EXTERNAL);  // result discarded
```

— fixed later, along with deriving `colorType` per buffer format instead of
hardcoding `kRGBA_8888_SkColorType`, and a null-context guard.

## 2. Which version

| version | `dispose()` |
| --- | --- |
| 2.2.12 (pinned) | no-op |
| 2.3.0, 2.4.0, 2.4.4, 2.4.5, 2.4.6, 2.4.7 | no-op |
| **2.5.0** | **releases (`safeDispose`)** |
| 2.7.0, 2.9.1, 2.11.1 | releases |

The change lands in **2.5.0**. This is bracketed by diffing published tarballs,
not by a commit id: GitHub was not reachable from this environment (`gh`
unauthenticated, raw and blob URLs returned 404), so the commit SHA and its
issue thread are **not** part of this audit and should be confirmed before
anyone cites one.

## 3. Can it be backported into Pictor's adapter?

**No.** The fix is inside React Native Skia's own JSI host objects. Pictor's
adapter links `ReactAndroid::jsi`, `log` and `android` — it does not link
`librnskia` and has no seam into those classes. We consume the JS API only.

There is no way to make `dispose()` work from our side, and forcing a GC is
excluded. The only alternatives are a newer Skia, or an architecture that never
needs to dispose — a bounded pool of imported images reused across sessions.

## 4. Does it need an ABI change?

**No, within 2.5.0–2.9.1.**

- Peer dependencies are *identical* to the pinned 2.2.12: `react >=19.0`,
  `react-native >=0.78`, `react-native-reanimated >=3.19.1`, and no
  `react-native-worklets` peer.
- Skia is vendored inside the package, and our native library does not link
  against `librnskia`, so there is no shared ABI to break.

**2.10.0 and later do change it**: they require `react-native-worklets >=0.7.0`.

## 5. Expo SDK 54 compatibility

`https://api.expo.dev/v2/sdks/54.0.0/native-modules` pins, and this project has
installed:

| module | Expo SDK 54 | installed |
| --- | --- | --- |
| `@shopify/react-native-skia` | **2.2.12** | 2.2.12 |
| `react-native-reanimated` | ~4.1.1 | 4.1.7 |
| `react-native-worklets` | 0.5.1 | 0.5.1 |

- **2.5.0–2.9.1**: no hard incompatibility — same peers, no ABI coupling — but
  it *deviates from the pin*. `expo-doctor` and `expo install --check` will
  flag it, and it sits outside the combination Expo tests.
- **2.10.0+**: genuinely incompatible. It needs worklets `>=0.7.0` against
  Expo's pinned `0.5.1`, so taking it would drag a second pinned native module
  along. Not viable under the current constraints.

## Options

**A — upgrade to 2.9.1** (highest with unchanged peers). Fixes the cause rather
than working around it, and picks up the thread-correct GPU deletion and the
import-path bug fixes. Costs: deviation from the Expo SDK 54 pin, seven minor
versions of unrelated change, and a re-run of the playback, lifetime and
plateau gates. Note that `dispose()` becoming real also makes teardown ordering
load-bearing in a way it currently is not — the drain-before-dispose already in
`useVideoFrame` becomes necessary rather than merely correct.

**B — stay pinned, make imports once-per-process.** Keep one `ImageReader` and
its buffer pool alive across sequential sessions, reconfigure codecs onto the
same Surface, and reuse the already-imported `SkImage`s. Never disposing means
never depending on a `dispose()` that does nothing. Costs: real lifecycle
complexity, and it is only acceptable if memory stays one bounded pool per
playback lane — not per project, source or resolution. Different source
dimensions and context recreation are the parts most likely to sink it.

These are not exclusive: B is worth having regardless for clip-seam prewarming
across two lanes, and A removes the underlying defect.
