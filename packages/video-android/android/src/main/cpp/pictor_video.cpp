#include <android/hardware_buffer.h>
#include <android/hardware_buffer_jni.h>
#include <jni.h>
#include <jsi/jsi.h>

#include <memory>
#include <string>

#include <pthread.h>

using namespace facebook;

namespace pictor {

/**
 * The UI-runtime proof object.
 *
 * A `jsi::HostObject` is the supported way for native code to become callable
 * from a Worklets UI runtime. `Serializable.cpp` wraps any host object captured
 * in a worklet closure in a `SerializableHostObject` that carries the **same**
 * `shared_ptr` into the target runtime — so the identical C++ instance is
 * reachable there. No private API, and no need to obtain the UI runtime
 * pointer, which `WorkletRuntimeRegistry` does not expose anyway.
 *
 * This deliberately does nothing but report where it is executing. The point of
 * the first step is to establish that installation into the pinned
 * Reanimated/Worklets runtime is safe, before any of the frame path moves here.
 */
class ProbeHostObject : public jsi::HostObject {
 public:
  jsi::Value get(jsi::Runtime &rt, const jsi::PropNameID &name) override {
    const auto prop = name.utf8(rt);
    if (prop == "probe") {
      return jsi::Function::createFromHostFunction(
          rt,
          name,
          0,
          [](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *, size_t)
              -> jsi::Value {
            // Thread identity is the whole answer: called from a worklet this
            // must report the UI thread, not the JS thread.
            char threadName[32] = {0};
            pthread_getname_np(pthread_self(), threadName, sizeof(threadName));
            std::string result = std::string(threadName) + "|rt=" +
                std::to_string(reinterpret_cast<uintptr_t>(&rt));
            return jsi::String::createFromUtf8(rt, result);
          });
    }
    if (prop == "counter") {
      return jsi::Function::createFromHostFunction(
          rt,
          name,
          0,
          [this](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *, size_t)
              -> jsi::Value {
            // Shared mutable state, to prove both runtimes reach the *same*
            // C++ object rather than a copy.
            return jsi::Value(static_cast<double>(++calls_));
          });
    }
    return jsi::Value::undefined();
  }

  std::vector<jsi::PropNameID> getPropertyNames(jsi::Runtime &rt) override {
    std::vector<jsi::PropNameID> names;
    names.push_back(jsi::PropNameID::forUtf8(rt, "probe"));
    names.push_back(jsi::PropNameID::forUtf8(rt, "counter"));
    return names;
  }

 private:
  long calls_ = 0;
};

} // namespace pictor

/**
 * The one thing Java cannot do: turn a `HardwareBuffer` into its address.
 *
 * Skia's `MakeImageFromNativeBuffer` takes a raw `AHardwareBuffer*` carried as
 * a JS BigInt, and `android.hardware.HardwareBuffer` does not expose its native
 * pointer.
 *
 * The returned address is valid only while the Java object is alive. The Kotlin
 * side holds the owning `Image` until JS explicitly releases the slot, so the
 * lifetime is bounded by that and by nothing else — in particular not by a
 * finalizer.
 */
extern "C" JNIEXPORT jlong JNICALL
Java_dev_pictor_video_VideoDecoder_nativeBufferAddress(JNIEnv *env, jclass, jobject buffer) {
  if (buffer == nullptr) {
    return 0;
  }
  AHardwareBuffer *native = AHardwareBuffer_fromHardwareBuffer(env, buffer);
  return reinterpret_cast<jlong>(native);
}

/**
 * Install the probe host object as a global on the React runtime.
 *
 * From there JS captures it in a worklet closure and Worklets carries it into
 * the UI runtime. Returns false rather than throwing when the runtime pointer
 * is not available, so a host learns that installation did not happen instead
 * of meeting a crash later.
 */
extern "C" JNIEXPORT jboolean JNICALL
Java_dev_pictor_video_PictorVideoModule_nativeInstall(JNIEnv *, jclass, jlong runtimePtr) {
  auto *runtime = reinterpret_cast<jsi::Runtime *>(runtimePtr);
  if (runtime == nullptr) {
    return JNI_FALSE;
  }
  auto probe = std::make_shared<pictor::ProbeHostObject>();
  runtime->global().setProperty(
      *runtime,
      "__pictorVideoProbe",
      jsi::Object::createFromHostObject(*runtime, probe));
  return JNI_TRUE;
}
