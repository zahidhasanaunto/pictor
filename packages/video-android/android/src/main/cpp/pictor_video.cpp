#include <android/hardware_buffer.h>
#include <android/hardware_buffer_jni.h>
#include <jni.h>

/**
 * The one thing Java cannot do: turn a `HardwareBuffer` into its address.
 *
 * Skia's `MakeImageFromNativeBuffer` takes a raw `AHardwareBuffer*` carried as
 * a JS BigInt, and `android.hardware.HardwareBuffer` does not expose its native
 * pointer. This shim is the whole reason the package has C++ in it at all.
 *
 * The returned address is valid only while the Java object is alive. The Kotlin
 * side holds the owning `Image` until JS explicitly releases the slot, so the
 * lifetime is bounded by that and by nothing else — in particular not by a
 * finalizer, which is the failure mode this adapter exists to avoid.
 */
extern "C" JNIEXPORT jlong JNICALL
Java_dev_pictor_video_VideoDecoder_nativeBufferAddress(JNIEnv *env, jclass, jobject buffer) {
  if (buffer == nullptr) {
    return 0;
  }
  AHardwareBuffer *native = AHardwareBuffer_fromHardwareBuffer(env, buffer);
  return reinterpret_cast<jlong>(native);
}
