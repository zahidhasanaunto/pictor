/**
 * M2D colour-frame proof: one external texture, one SurfaceTexture, one SkImage.
 *
 * **Temporary. Delete once the result is recorded.**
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

class ProofHostObject : public jsi::HostObject {
public:
  ~ProofHostObject() override = default; // trivial, deliberately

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

            jclass cls = e->FindClass("dev/pictor/video/TextureProof");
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

            out.setProperty(rt, "textureId", (double)self->texture_);
            out.setProperty(rt, "glError", (double)error);
            out.setProperty(rt, "ok", self->surfaceTexture_ != nullptr);
            out.setProperty(rt, "error", jsi::String::createFromUtf8(rt, ""));
            return jsi::Value(std::move(out));
          });
    }

    if (prop == "paint") {
      // Producer side. Not a GL call; safe to run here for a one-off proof.
      return jsi::Function::createFromHostFunction(
          rt, name, 1,
          [self](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *args,
                 size_t count) -> jsi::Value {
            JNIEnv *e = env();
            if (e == nullptr || self->surface_ == nullptr) return jsi::Value(false);
            jmethodID paint = e->GetStaticMethodID(
                self->cls_, "paint", "(Landroid/view/Surface;I)V");
            e->CallStaticVoidMethod(self->cls_, paint, self->surface_,
                                    (jint)(count > 0 ? args[0].asNumber() : 0));
            return jsi::Value(!e->ExceptionCheck());
          });
    }

    if (prop == "update") {
      return jsi::Function::createFromHostFunction(
          rt, name, 0,
          [self](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *,
                 size_t) -> jsi::Value {
            JNIEnv *e = env();
            if (e == nullptr || self->surfaceTexture_ == nullptr) {
              return jsi::Value(false);
            }
            jmethodID update = e->GetStaticMethodID(
                self->cls_, "update", "(Landroid/graphics/SurfaceTexture;)V");
            e->CallStaticVoidMethod(self->cls_, update, self->surfaceTexture_);
            const bool ok = !e->ExceptionCheck();
            if (!ok) e->ExceptionClear();
            return jsi::Value(ok);
          });
    }

    if (prop == "transform") {
      return jsi::Function::createFromHostFunction(
          rt, name, 0,
          [self](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *,
                 size_t) -> jsi::Value {
            JNIEnv *e = env();
            jsi::Array out(rt, 16);
            if (e == nullptr || self->surfaceTexture_ == nullptr) return out;
            jmethodID transform = e->GetStaticMethodID(
                self->cls_, "transform", "(Landroid/graphics/SurfaceTexture;)[F");
            auto array = (jfloatArray)e->CallStaticObjectMethod(
                self->cls_, transform, self->surfaceTexture_);
            jfloat values[16];
            e->GetFloatArrayRegion(array, 0, 16, values);
            for (size_t i = 0; i < 16; i++) {
              out.setValueAtIndex(rt, i, jsi::Value((double)values[i]));
            }
            return out;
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
            return jsi::Value(deleted);
          });
    }

    return jsi::Value::undefined();
  }

private:
  GLuint texture_ = 0;
  jobject surfaceTexture_ = nullptr;
  jobject surface_ = nullptr;
  jclass cls_ = nullptr;
};

} // namespace
} // namespace pictor

extern "C" JNIEXPORT jboolean JNICALL
Java_dev_pictor_video_PictorVideoModule_nativeInstallTextureProof(
    JNIEnv *e, jclass, jlong runtimePtr) {
  auto *runtime = reinterpret_cast<jsi::Runtime *>(runtimePtr);
  if (runtime == nullptr) return JNI_FALSE;
  e->GetJavaVM(&pictor::g_vm);
  runtime->global().setProperty(
      *runtime, "__pictorTextureProof",
      jsi::Object::createFromHostObject(
          *runtime, std::make_shared<pictor::ProofHostObject>()));
  return JNI_TRUE;
}
