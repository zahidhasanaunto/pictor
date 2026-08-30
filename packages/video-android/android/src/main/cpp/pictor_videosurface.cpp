/**
 * The persistent presentation surface: one external texture, one SurfaceTexture.
 *
 * Everything that touches GL runs on the UI runtime, because that is where
 * Skia's context is current — established by the earlier context probe, which
 * found the same EGL context handle before and after a Skia GPU call on that
 * thread. A `SurfaceTexture` binds to the calling thread's current context, so
 * it is built from here rather than from Kotlin on some other thread.
 *
 * The host object holds a global ref to the Java objects and nothing else. Its
 * destructor is trivial: teardown is an explicit call, in order, on this
 * thread. A finalizer running on a GC thread would issue `glDeleteTextures`
 * against whatever context happened to be current there, which is how this
 * project has crashed before.
 */
#include <EGL/egl.h>
#include <GLES2/gl2.h>
#include <GLES2/gl2ext.h>
#include <jni.h>
#include <jsi/jsi.h>

#include <ctime>
#include <memory>

namespace jsi = facebook::jsi;

namespace pictor {
namespace {

JavaVM *g_vm = nullptr;

/** The UI thread is a Java thread already; this only fetches its env. */
JNIEnv *env() {
  if (g_vm == nullptr) return nullptr;
  JNIEnv *e = nullptr;
  if (g_vm->GetEnv(reinterpret_cast<void **>(&e), JNI_VERSION_1_6) != JNI_OK) {
    return nullptr;
  }
  return e;
}

class SurfaceHostObject : public jsi::HostObject {
public:
  ~SurfaceHostObject() override = default; // trivial, deliberately

  jsi::Value get(jsi::Runtime &rt, const jsi::PropNameID &name) override {
    const auto prop = name.utf8(rt);
    auto self = this;

    if (prop == "create") {
      return jsi::Function::createFromHostFunction(
          rt, name, 2,
          [self](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *args,
                 size_t count) -> jsi::Value {
            const int width = count > 0 ? (int)args[0].asNumber() : 256;
            const int height = count > 1 ? (int)args[1].asNumber() : 256;
            jsi::Object out(rt);
            out.setProperty(rt, "textureId", 0.0);
            out.setProperty(rt, "ok", false);

            if (eglGetCurrentContext() == EGL_NO_CONTEXT) {
              out.setProperty(rt, "error",
                              jsi::String::createFromUtf8(
                                  rt, "no EGL context current on this thread"));
              return jsi::Value(std::move(out));
            }
            JNIEnv *e = env();
            if (e == nullptr) {
              out.setProperty(
                  rt, "error",
                  jsi::String::createFromUtf8(rt, "no JNIEnv on this thread"));
              return jsi::Value(std::move(out));
            }

            while (glGetError() != GL_NO_ERROR) {
            }
            glGenTextures(1, &self->texture_);
            glBindTexture(GL_TEXTURE_EXTERNAL_OES, self->texture_);
            glTexParameteri(GL_TEXTURE_EXTERNAL_OES, GL_TEXTURE_MIN_FILTER,
                            GL_LINEAR);
            glTexParameteri(GL_TEXTURE_EXTERNAL_OES, GL_TEXTURE_MAG_FILTER,
                            GL_LINEAR);
            glTexParameteri(GL_TEXTURE_EXTERNAL_OES, GL_TEXTURE_WRAP_S,
                            GL_CLAMP_TO_EDGE);
            glTexParameteri(GL_TEXTURE_EXTERNAL_OES, GL_TEXTURE_WRAP_T,
                            GL_CLAMP_TO_EDGE);
            const GLenum error = glGetError();

            jclass cls = e->FindClass("dev/pictor/video/VideoSurface");
            jmethodID create = e->GetStaticMethodID(
                cls, "create", "(III)Landroid/graphics/SurfaceTexture;");
            jobject texture = e->CallStaticObjectMethod(
                cls, create, (jint)self->texture_, (jint)width, (jint)height);
            jmethodID surfaceOf = e->GetStaticMethodID(
                cls, "surfaceOf",
                "(Landroid/graphics/SurfaceTexture;)Landroid/view/Surface;");
            jobject surface = e->CallStaticObjectMethod(cls, surfaceOf, texture);

            self->surfaceTexture_ = e->NewGlobalRef(texture);
            self->surface_ = e->NewGlobalRef(surface);
            self->cls_ = (jclass)e->NewGlobalRef(cls);

            // Published so a player can render into it, and watched so frames
            // raise a flag instead of doing work on the producer's thread.
            jmethodID reg = e->GetStaticMethodID(cls, "register",
                                                 "(Landroid/view/Surface;)V");
            e->CallStaticVoidMethod(cls, reg, surface);
            jclass boolCls = e->FindClass("java/util/concurrent/atomic/AtomicBoolean");
            jobject flag = e->NewObject(
                boolCls, e->GetMethodID(boolCls, "<init>", "(Z)V"), JNI_FALSE);
            self->flag_ = e->NewGlobalRef(flag);
            jmethodID watch = e->GetStaticMethodID(
                cls, "watch",
                "(Landroid/graphics/SurfaceTexture;Ljava/util/concurrent/atomic/AtomicBoolean;)V");
            e->CallStaticVoidMethod(cls, watch, texture, flag);

            out.setProperty(rt, "textureId", (double)self->texture_);
            out.setProperty(rt, "glError", (double)error);
            out.setProperty(rt, "ok", self->surfaceTexture_ != nullptr);
            out.setProperty(rt, "error", jsi::String::createFromUtf8(rt, ""));
            return jsi::Value(std::move(out));
          });
    }

    if (prop == "textureId") {
      return jsi::Function::createFromHostFunction(
          rt, name, 0,
          [self](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *,
                 size_t) -> jsi::Value {
            return jsi::Value(static_cast<double>(self->texture_));
          });
    }

    if (prop == "update") {
      // The whole per-frame path. Returns the frame's presentation time in
      // microseconds, or -1 when nothing new has arrived — the caller then
      // holds what is already shown rather than rewrapping for no reason.
      return jsi::Function::createFromHostFunction(
          rt, name, 0,
          [self](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *,
                 size_t) -> jsi::Value {
            JNIEnv *e = env();
            if (e == nullptr || self->surfaceTexture_ == nullptr) {
              return jsi::Value(-1.0);
            }
            // The listener raises the Java flag; this clears it. Reading the
            // same object both sides is the point — a separate native atomic
            // would never be set and every frame would look stale.
            if (self->flag_ == nullptr) return jsi::Value(-1.0);
            jclass boolCls = e->GetObjectClass(self->flag_);
            jmethodID getAndSet = e->GetMethodID(boolCls, "getAndSet", "(Z)Z");
            if (e->CallBooleanMethod(self->flag_, getAndSet, JNI_FALSE) == JNI_FALSE) {
              return jsi::Value(-1.0);
            }

            jmethodID update = e->GetStaticMethodID(
                self->cls_, "update", "(Landroid/graphics/SurfaceTexture;)V");
            e->CallStaticVoidMethod(self->cls_, update, self->surfaceTexture_);
            if (e->ExceptionCheck()) {
              e->ExceptionClear();
              return jsi::Value(-1.0);
            }

            jmethodID transform = e->GetStaticMethodID(
                self->cls_, "transform",
                "(Landroid/graphics/SurfaceTexture;)[F");
            auto array = (jfloatArray)e->CallStaticObjectMethod(
                self->cls_, transform, self->surfaceTexture_);
            jfloat values[16];
            e->GetFloatArrayRegion(array, 0, 16, values);
            self->sx_ = values[0];
            self->sy_ = values[5];
            self->tx_ = values[12];
            self->ty_ = values[13];
            e->DeleteLocalRef(array);

            // **Clip time, not SurfaceTexture.timestamp.** That stamp is a
            // monotonic release time — system uptime — and says nothing about
            // where in the media a frame sits. The presentation time exists
            // only on Media3's side, and FrameClock pairs it positionally,
            // dropping anything from a superseded generation so a seek cannot
            // publish a position that never existed.
            // Looked up once and held globally: this is the per-frame path,
            // and `FindClass` walks the class loader every time it is called.
            if (self->clockCls_ == nullptr) {
              jclass found = e->FindClass("dev/pictor/video/FrameClock");
              if (found == nullptr) {
                e->ExceptionClear();
                return jsi::Value(-1.0);
              }
              self->clockCls_ = (jclass)e->NewGlobalRef(found);
              self->take_ = e->GetStaticMethodID(self->clockCls_, "take", "()[J");
              e->DeleteLocalRef(found);
            }
            auto paired =
                (jlongArray)e->CallStaticObjectMethod(self->clockCls_, self->take_);
            if (paired == nullptr) {
              // A frame arrived with no metadata of this generation. Honest
              // answer: nothing to show yet.
              self->ptsUs_ = -1;
              return jsi::Value(-1.0);
            }
            // One immutable sample, built where the metadata arrived:
            // generation, pts, position, release, sampled-at, rate, flags.
            jlong meta[8];
            e->GetLongArrayRegion(paired, 0, 8, meta);
            e->DeleteLocalRef(paired);
            self->generation_ = static_cast<int>(meta[0]);
            self->ptsUs_ = meta[1];
            self->positionUs_ = meta[2];
            self->scheduledReleaseNs_ = meta[3];
            self->sampledAtNs_ = meta[4];
            self->rateMilli_ = static_cast<int>(meta[5]);
            self->flags_ = static_cast<int>(meta[6]);
            // How late this frame reached the screen against when the player
            // wanted it shown.
            struct timespec now;
            clock_gettime(CLOCK_MONOTONIC, &now);
            const int64_t nowNs =
                static_cast<int64_t>(now.tv_sec) * 1000000000LL + now.tv_nsec;
            self->latencyUs_ = (nowNs - meta[3]) / 1000;
            return jsi::Value(static_cast<double>(self->ptsUs_));
          });
    }

    // Scalars from the sample paired with the frame on screen. Each is read
    // once per presentation, never per JS render.
    if (prop == "generation" || prop == "latencyUs" || prop == "positionUs" ||
        prop == "rateMilli" || prop == "flags") {
      const std::string which = prop;
      return jsi::Function::createFromHostFunction(
          rt, name, 0,
          [self, which](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *,
                        size_t) -> jsi::Value {
            double value = 0;
            if (which == "generation") value = self->generation_;
            else if (which == "latencyUs") value = static_cast<double>(self->latencyUs_);
            else if (which == "positionUs") value = static_cast<double>(self->positionUs_);
            else if (which == "rateMilli") value = self->rateMilli_;
            else value = self->flags_;
            return jsi::Value(value);
          });
    }

    if (prop == "sx" || prop == "sy" || prop == "tx" || prop == "ty") {
      const char axis = prop[0];
      const char which = prop[1];
      return jsi::Function::createFromHostFunction(
          rt, name, 0,
          [self, axis, which](jsi::Runtime &rt, const jsi::Value &,
                              const jsi::Value *, size_t) -> jsi::Value {
            const float value = axis == 's' ? (which == 'x' ? self->sx_ : self->sy_)
                                            : (which == 'x' ? self->tx_ : self->ty_);
            return jsi::Value(static_cast<double>(value));
          });
    }

    if (prop == "release") {
      // Order matters and is explicit: Surface, SurfaceTexture, then the GL
      // texture, on the thread whose context owns it.
      return jsi::Function::createFromHostFunction(
          rt, name, 0,
          [self](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *,
                 size_t) -> jsi::Value {
            JNIEnv *e = env();
            if (e != nullptr && self->surfaceTexture_ != nullptr) {
              jmethodID release = e->GetStaticMethodID(
                  self->cls_, "release",
                  "(Landroid/graphics/SurfaceTexture;Landroid/view/Surface;)V");
              e->CallStaticVoidMethod(self->cls_, release,
                                      self->surfaceTexture_, self->surface_);
              e->DeleteGlobalRef(self->surfaceTexture_);
              e->DeleteGlobalRef(self->surface_);
              if (self->flag_ != nullptr) {
                e->DeleteGlobalRef(self->flag_);
                self->flag_ = nullptr;
              }
              self->surfaceTexture_ = nullptr;
              self->surface_ = nullptr;
            }
            bool deleted = false;
            if (self->texture_ != 0 && eglGetCurrentContext() != EGL_NO_CONTEXT) {
              glDeleteTextures(1, &self->texture_);
              deleted = glGetError() == GL_NO_ERROR;
              self->texture_ = 0;
            }
            if (e != nullptr && self->cls_ != nullptr) {
              e->DeleteGlobalRef(self->cls_);
              self->cls_ = nullptr;
            }
            if (e != nullptr && self->clockCls_ != nullptr) {
              e->DeleteGlobalRef(self->clockCls_);
              self->clockCls_ = nullptr;
              self->take_ = nullptr;
            }
            return jsi::Value(deleted);
          });
    }

    return jsi::Value::undefined();
  }

private:
  GLuint texture_ = 0;
  /** Raised by the frame listener, cleared when the UI runtime consumes it. */
  jobject flag_ = nullptr;
  float sx_ = 1.f, sy_ = 1.f, tx_ = 0.f, ty_ = 0.f;
  /** Clip time of the frame on screen, and how late it got there. */
  int64_t ptsUs_ = -1;
  /** The player's position at the instant this frame's metadata arrived. */
  int64_t positionUs_ = 0;
  int64_t scheduledReleaseNs_ = 0;
  int64_t sampledAtNs_ = 0;
  int64_t latencyUs_ = 0;
  int rateMilli_ = 1000;
  int flags_ = 0;
  int generation_ = 0;
  jobject surfaceTexture_ = nullptr;
  jobject surface_ = nullptr;
  jclass cls_ = nullptr;
  /** Held across frames so the per-frame path never calls `FindClass`. */
  jclass clockCls_ = nullptr;
  jmethodID take_ = nullptr;
};

} // namespace
} // namespace pictor

extern "C" JNIEXPORT jboolean JNICALL
Java_dev_pictor_video_PictorVideoModule_nativeInstallVideoSurface(
    JNIEnv *e, jclass, jlong runtimePtr) {
  auto *runtime = reinterpret_cast<jsi::Runtime *>(runtimePtr);
  if (runtime == nullptr) return JNI_FALSE;
  e->GetJavaVM(&pictor::g_vm);
  runtime->global().setProperty(
      *runtime, "__pictorVideoSurface",
      jsi::Object::createFromHostObject(
          *runtime, std::make_shared<pictor::SurfaceHostObject>()));
  return JNI_TRUE;
}
