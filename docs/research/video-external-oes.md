# M2D gate 1: can the pinned Skia wrap an external OES texture?

Source audit of `@shopify/react-native-skia@2.2.12`, before writing any native
code. The brief says to stop with exact evidence if the public unstable API
cannot express an external target, so this settles what can be settled by
reading.

## The path

`JsiSkImageFactory::MakeImageFromNativeTextureUnstable` →
`RNSkAndroidPlatformContext::makeImageFromNativeTexture`:

```cpp
GrGLTextureInfo textureInfo;
textureInfo.fTarget = (GrGLenum)texInfo.glTarget;
textureInfo.fID     = (GrGLuint)texInfo.glID;
textureInfo.fFormat = (GrGLenum)texInfo.glFormat;

OpenGLContext::getInstance().makeCurrent();
if (glIsTexture(textureInfo.fID) == GL_FALSE) {
  throw std::runtime_error("Invalid textureInfo");
}
GrBackendTexture backendTexture =
    GrBackendTextures::MakeGL(width, height, mipMapped, textureInfo);
return SkImages::BorrowTextureFrom(
    OpenGLContext::getInstance().getDirectContext(), backendTexture,
    kTopLeft_GrSurfaceOrigin, kRGBA_8888_SkColorType, kUnpremul_SkAlphaType,
    nullptr);
```

## 1. External OES is expressible — yes

`glTarget` is read straight off the JS object by `JsiTextureInfo::fromValue`
and assigned to `GrGLTextureInfo::fTarget` with no validation or allow-list.
`GL_TEXTURE_EXTERNAL_OES` (0x8D65) reaches Skia intact. The same file's
`MakeImageFromBuffer` already builds `GrBackendFormats::MakeGL(…,
GR_GL_TEXTURE_EXTERNAL)`, so external targets are a supported shape for this
Skia build rather than an untried one.

## 2. One persistent SkImage is directly supported — yes

The JS signature is

```ts
MakeImageFromNativeTextureUnstable: (
  texture: unknown, width: number, height: number,
  mipmapped?: boolean, outputImage?: SkImage,
) => SkImage
```

and the fifth argument is not decorative: when it is a `JsiSkImage` host object
the factory calls `jsiImage->setObject(image)` and returns *that same object*.
So a single `SkImage` can be rebound in place, which is exactly the "never
import one image per frame or session" requirement — and it sidesteps the inert
`dispose()` entirely, because nothing new is ever created to strand.

## 3. Skia will not apply the SurfaceTexture transform — confirmed

Origin is hardcoded `kTopLeft_GrSurfaceOrigin`, colour type
`kRGBA_8888_SkColorType`, alpha `kUnpremul_SkAlphaType`, and no transform is
consulted. For an external OES texture the driver does the YUV→RGB conversion in
the sampler, so `kRGBA_8888` is the right description of what sampling *yields*
— but the 4×4 matrix from `SurfaceTexture.getTransformMatrix`, which carries the
crop (1088→1080), the vertical flip and any rotation, must be applied by Pictor
at composition time. Drawing the image untransformed will be wrong, and wrong in
the specific ways that look plausible: mirrored, or eight pixels of padding on
the right.

## 4. The open risk: whose GL context owns the texture

`glIsTexture` is evaluated **after** `OpenGLContext::getInstance().makeCurrent()`
— against RNSkia's own context. A texture created on any context outside that
share group is simply not a texture from there, and the call throws
`Invalid textureInfo`.

So the proof hinges on creating the `GL_TEXTURE_EXTERNAL_OES` and its
`SurfaceTexture` inside RNSkia's context or a context sharing with it, and
`OpenGLSharedContext` is not reachable from an adapter that links only
`ReactAndroid::jsi`.

This is the one thing source reading cannot settle, and it has a cheap decisive
test with two possible outcomes and no ambiguity:

- **Throws `Invalid textureInfo`** → the public API cannot be driven without
  RNSkia's context state, which is the documented trigger for considering direct
  `librnskia`/`GrDirectContext` integration. Note that RNSkia *does* ship a
  prefab module with `include/react-native-skia` headers, so that route exists.
- **Returns an image** → the context is shared or already current on the UI
  thread after a preceding Skia GPU call, and the rest of M2D proceeds.

The probe: from our own native library, on the UI thread and immediately after a
Skia GPU call has left its context current, `glGenTextures` an external texture,
attach a `SurfaceTexture`, and hand `{glTarget: 0x8D65, glID, glFormat}` to
`MakeImageFromNativeTextureUnstable`. Nothing else is needed to decide it.

## Status

Gates 1–3 pass on the source. Gate 4 needs the device probe above, and is the
next step. No native code written, no dependency touched.

## Gate 4 result: the context is shared, and external OES is accepted

Probe run on the Pixel 7, release build, from a worklet on the UI runtime
immediately after a Skia GPU operation (`Skia.Surface.MakeOffscreen` + `flush`).
Two targets through the identical route, so "external target unsupported" and
"wrong context" could not be confused:

```
external-oes  hasContext=true  ctxBefore=0xb40000736230ad80  display=0xb4000073c224db90
              thread=501255680072  texId=2  isTexture=true  glError=0x0
              wrapped=true  error=""
              ctxAfter=0xb40000736230ad80  threadAfter=501255680072
              stillATexture=true  deleted=true

texture-2d    ... identical, texId=4, wrapped=true, error=""
```

Zero fatal or native errors.

What this establishes:

- **An EGL context is current on the UI thread** after a Skia GPU call —
  `hasContext=true`, a real context and display. This is observed, not assumed:
  the probe reports `EGL_NO_CONTEXT` plainly when there is none.
- **It is Skia's context.** The context handle is *identical before and after*
  the factory call, on the same thread. Skia's `makeCurrent()` therefore selects
  the context our texture was created in, so `glIsTexture` passes and the
  adapter is inside the share group without touching `OpenGLSharedContext`.
- **`GL_TEXTURE_EXTERNAL_OES` is accepted.** `MakeImageFromNativeTextureUnstable`
  returned an image for the external target, not just for `GL_TEXTURE_2D`.
- The texture survives wrapping, and explicit deletion on the creating thread
  succeeds.

One dead end worth keeping, because the error text is misleading: passing
`glProtected: false` throws `Exception in HostFunction: Value is false, expected
a number` **before Skia sees the texture at all**. `JsiTextureInfo::fromValue`
reads that field with `asNumber()`. It must be `0` or `1`. Read quickly, it
looks like a rejection of the texture; it is a JS argument type error.

### Verdict

Gate 4 passes, so the outcome is *"external OES returns an SkImage: continue
M2D through SurfaceTexture and one decoded fixture"* — with the caveat that this
proves the image is **returned**, not yet that it **draws**. The colour-frame
proof is what settles drawability, and it comes before any MediaCodec work.

The probe's UI and native surface are removed; this record is what remains.

## Colour-frame proof: it draws, and it updates in place

One `GL_TEXTURE_EXTERNAL_OES`, one `SurfaceTexture`, one `SkImage`, all created
on the UI runtime after a Skia GPU call. Fixture: a quadrant grid with an
asymmetric black bar, chosen because flat green, stale content and a vertical
flip all read as "video" from a distance and are unmistakable from four pixels.

```
create ok=true tex=2 glError=0x0
frame 0: update=true matrix=[1.00,-1.00,0.00,1.00]; wrapped=true reusedSameSkImage=false
frame 1: update=true matrix=[1.00,-1.00,0.00,1.00]; wrapped=true reusedSameSkImage=true
released textureDeleted=true
```

Screenshot pixel samples over the 672×672 stage:

| | painted | sampled |
| --- | --- | --- |
| A quadrants | red / green / blue / white | red / green / blue / white |
| A bar | top | top edge black |
| B quadrants | white / red / green / blue | white / red / green / blue |
| B bar | left | left edge black |

- **It draws, correctly oriented and cropped.** Not merely "returned".
- **The same `SkImage` shows the new frame.** `reusedSameSkImage=true` on the
  second frame: `MakeImageFromNativeTextureUnstable`'s fifth argument rebinds
  the existing host object rather than making another.
- **Memory is flat.** Twelve frames through the one texture: EGL 47 364 kB
  unchanged, GL unchanged, native +0.5 MB of noise. Nothing is imported after
  the first frame, so there is nothing to strand — the whole reason the
  `ImageReader` route could not be saved.
- Explicit teardown on the creating thread: `textureDeleted=true`, no fatals.

### The transform: span, not sign

`SurfaceTexture.getTransformMatrix` returned `sx 1, sy −1, tx 0, ty 1` — the
bottom-left origin, no crop. **Applying that sign is wrong.** The matrix is
written for a GL shader whose `v` runs bottom-up; Skia samples an external
texture into top-left image space and has already accounted for it, so
honouring the flip as well mirrors the picture.

That is measured, not argued. With the sign applied, the grid came out mirrored
and frame A's top bar appeared along the bottom, while frame B's left bar stayed
left — a vertical-only fault, which is exactly a double flip. Taking only the
span, `[min(t, t+s), min + |s|]`, gives the identity here and still carries a
1088→1080 alignment crop when there is one.

Both findings — this and `glProtected` being a number — live in
`@pictor-sdk/video-skia/externalTexture.ts` with unit tests, not only in prose. Note
that a worklet-marked helper imported *across packages* is not linked at the
call site and dies with "undefined is not a function", so the example screen
carries a commented copy of the arithmetic; the tests are what pin it.

### Verdict

The persistent external-OES path works end to end on the pinned stack. Per the
brief the custom MediaCodec decoder is **not** connected to it: the production
direction is Media3, and this is the surface it will render into.
