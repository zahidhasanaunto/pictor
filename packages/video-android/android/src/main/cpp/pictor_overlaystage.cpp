/*
  Staging overlay rasters, synchronously, without a filesystem package in JS.

  ## Why this exists in the adapter

  The export reader that consumes these sidecars is `OverlayResources.kt`, in
  this package. The writer belongs beside it: a host that had to produce the
  bytes *and* choose where they live would need a filesystem dependency and a
  path convention, and the two ends of one format would then be maintained in
  different repositories.

  ## Why JSI rather than a TurboModule method

  The payload is a raster — several megabytes at export scale. Codegen carries
  numbers, strings and arrays; the only way to move raw bytes through it is
  base64, which costs a 4/3 expansion, an encode on the JS thread and a decode
  on the native side, for data that is already contiguous memory. A JSI host
  function reads the `ArrayBuffer` in place.

  ## Why JS cannot name the destination

  `stage` takes bytes and dimensions and returns a token. The directory is
  chosen here from the app's own cache path, and the file name is a counter and
  a random suffix — never anything derived from a document string. An overlay id
  is author-controlled text; letting it reach a path is how `../` arrives in a
  filename.

  ## Publication

  Bytes go to `<dir>/<name>.part`, are flushed and fsynced, and only then
  renamed onto the final name. A reader therefore never opens a file that is
  still being written: the sidecar either does not exist or is complete, with no
  state in between for a crash to land in.
*/

#include <jni.h>
#include <jsi/jsi.h>

#include <errno.h>
#include <dirent.h>
#include <fcntl.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>
#include <zlib.h>

#include <memory>
#include <mutex>
#include <string>
#include <unordered_map>
#include <vector>

using namespace facebook;

namespace {

/** The subdirectory this module owns. Nothing outside it is ever swept. */
constexpr const char *kDirName = "pictor-overlays";
/** The suffix a published sidecar carries. */
constexpr const char *kSuffix = ".pictorraster";
/** The suffix an in-progress write carries. */
constexpr const char *kPartSuffix = ".part";

/**
 * The largest raster that will be accepted, in bytes.
 *
 * 256 MB is far above any plausible text overlay — a 4096×4096 RGBA raster is
 * 64 MB — and far below a size that would threaten the process. The point is
 * not to guess the right maximum but to have one: without it a corrupted or
 * hostile descriptor turns into an allocation the device cannot satisfy, and
 * the failure is an abort rather than a refusal.
 */
constexpr uint64_t kMaxBytes = 256ull * 1024ull * 1024ull;

/** Bytes per pixel for the one format this stages. */
constexpr uint64_t kBytesPerPixel = 4;

struct Staged {
  std::string path;
  uint64_t byteLength;
  uint32_t checksum;
};

class Staging {
public:
  explicit Staging(std::string dir) : dir_(std::move(dir)) {
    ::mkdir(dir_.c_str(), 0700);
  }

  /**
   * Write one raster and publish it.
   *
   * Every failure path removes whatever it created. A half-written `.part` left
   * behind would be swept later, but "later" is the next cold start, and an
   * export that failed is exactly the run nobody comes back to tidy.
   */
  bool stage(const uint8_t *bytes, uint64_t length, uint32_t *outChecksum,
             std::string *outToken, std::string *outPath, std::string *outError) {
    const uint64_t id = ++counter_;
    // Never derived from a document string: an overlay id is author-controlled
    // text, and a path built from one is how `../` arrives in a filename.
    const std::string name = "ov" + std::to_string(id) + "-" + std::to_string(::getpid()) +
                             "-" + std::to_string(::rand());
    const std::string finalPath = dir_ + "/" + name + kSuffix;
    const std::string partPath = finalPath + kPartSuffix;

    int fd = ::open(partPath.c_str(), O_WRONLY | O_CREAT | O_EXCL, 0600);
    if (fd < 0) {
      *outError = "could not create a staging file";
      return false;
    }

    uint64_t written = 0;
    bool ok = true;
    while (written < length) {
      const ssize_t n = ::write(fd, bytes + written, static_cast<size_t>(length - written));
      if (n <= 0) {
        if (errno == EINTR) continue;
        ok = false;
        break;
      }
      written += static_cast<uint64_t>(n);
    }
    // Durable before the rename: publishing a name that points at unflushed
    // bytes is the same hazard as publishing a partial file.
    if (ok && ::fsync(fd) != 0) ok = false;
    ::close(fd);

    if (!ok || written != length) {
      ::unlink(partPath.c_str());
      *outError = "the raster could not be written in full";
      return false;
    }

    if (::rename(partPath.c_str(), finalPath.c_str()) != 0) {
      ::unlink(partPath.c_str());
      *outError = "the raster could not be published";
      return false;
    }

    uLong crc = ::crc32(0L, Z_NULL, 0);
    crc = ::crc32(crc, bytes, static_cast<uInt>(length));

    const std::string token = "stg" + std::to_string(id);
    {
      std::lock_guard<std::mutex> lock(mutex_);
      live_.emplace(token, Staged{finalPath, length, static_cast<uint32_t>(crc)});
      created_ += 1;
    }
    *outChecksum = static_cast<uint32_t>(crc);
    *outToken = token;
    *outPath = finalPath;
    return true;
  }

  /** Exact and idempotent: releasing twice is not an error and frees once. */
  bool release(const std::string &token) {
    std::string path;
    {
      std::lock_guard<std::mutex> lock(mutex_);
      auto it = live_.find(token);
      if (it == live_.end()) return false;
      path = it->second.path;
      live_.erase(it);
      released_ += 1;
    }
    ::unlink(path.c_str());
    return true;
  }

  int releaseAll() {
    std::vector<std::string> tokens;
    {
      std::lock_guard<std::mutex> lock(mutex_);
      tokens.reserve(live_.size());
      for (const auto &entry : live_) tokens.push_back(entry.first);
    }
    int n = 0;
    for (const auto &t : tokens) {
      if (release(t)) n += 1;
    }
    return n;
  }

  /**
   * Remove orphans left by a previous process.
   *
   * Scoped to this module's own directory and to its own suffixes, so it can
   * never take a cache file belonging to anything else. Anything currently live
   * in *this* process is skipped, which is what makes it safe to call at any
   * time rather than only before the first export.
   */
  int sweep() {
    std::vector<std::string> livePaths;
    {
      std::lock_guard<std::mutex> lock(mutex_);
      for (const auto &entry : live_) livePaths.push_back(entry.second.path);
    }
    DIR *d = ::opendir(dir_.c_str());
    if (d == nullptr) return 0;
    int removed = 0;
    while (dirent *e = ::readdir(d)) {
      const std::string name = e->d_name;
      if (name == "." || name == "..") continue;
      const bool ours = name.size() > 3 && name.compare(0, 2, "ov") == 0 &&
                        (name.find(kSuffix) != std::string::npos);
      if (!ours) continue;
      const std::string path = dir_ + "/" + name;
      bool isLive = false;
      for (const auto &p : livePaths) {
        if (p == path) { isLive = true; break; }
      }
      if (isLive) continue;
      if (::unlink(path.c_str()) == 0) removed += 1;
    }
    ::closedir(d);
    return removed;
  }

  void ledger(uint64_t *created, uint64_t *released, uint64_t *live) {
    std::lock_guard<std::mutex> lock(mutex_);
    *created = created_;
    *released = released_;
    *live = live_.size();
  }

private:
  std::string dir_;
  std::mutex mutex_;
  std::unordered_map<std::string, Staged> live_;
  uint64_t counter_ = 0;
  uint64_t created_ = 0;
  uint64_t released_ = 0;
};

std::shared_ptr<Staging> gStaging;

/** Is `v` a whole number that fits a positive 32-bit extent? */
bool wholeExtent(double v, uint64_t *out) {
  if (!(v > 0) || v != v) return false;             // zero, negative, or NaN
  if (v > 65536.0) return false;                    // far past any raster
  const uint64_t n = static_cast<uint64_t>(v);
  if (static_cast<double>(n) != v) return false;    // not an integer
  *out = n;
  return true;
}

class StagingHostObject : public jsi::HostObject {
public:
  jsi::Value get(jsi::Runtime &rt, const jsi::PropNameID &name) override {
    const std::string prop = name.utf8(rt);

    if (prop == "stage") {
      return jsi::Function::createFromHostFunction(
          rt, name, 3,
          [](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *args,
             size_t count) -> jsi::Value {
            if (gStaging == nullptr) throw jsi::JSError(rt, "overlay staging is not installed");
            if (count < 3) throw jsi::JSError(rt, "stage(bytes, width, height)");

            if (!args[0].isObject() || !args[0].asObject(rt).isArrayBuffer(rt)) {
              throw jsi::JSError(rt, "stage expects an ArrayBuffer");
            }
            uint64_t w = 0, h = 0;
            if (!wholeExtent(args[1].asNumber(), &w) || !wholeExtent(args[2].asNumber(), &h)) {
              throw jsi::JSError(rt, "raster dimensions must be whole positive numbers");
            }
            /*
              Overflow-safe before multiplying, not after.

              `w * h * 4` in 64 bits cannot overflow for extents capped at
              65536, but the check is written as a division rather than relying
              on that cap staying where it is.
            */
            if (w > kMaxBytes / kBytesPerPixel / h) {
              throw jsi::JSError(rt, "raster is larger than staging accepts");
            }
            const uint64_t expected = w * h * kBytesPerPixel;
            if (expected == 0 || expected > kMaxBytes) {
              throw jsi::JSError(rt, "raster is larger than staging accepts");
            }

            auto buffer = args[0].asObject(rt).getArrayBuffer(rt);
            const uint64_t length = static_cast<uint64_t>(buffer.size(rt));
            if (length != expected) {
              // The descriptor and the payload disagree; writing either would
              // publish a sidecar the reader must then reject.
              throw jsi::JSError(rt, "raster byte length does not match its dimensions");
            }

            uint32_t checksum = 0;
            std::string token, path, error;
            if (!gStaging->stage(buffer.data(rt), length, &checksum, &token, &path, &error)) {
              // No path in the message: an app-private location is not
              // something a user-facing error should carry.
              throw jsi::JSError(rt, error);
            }

            jsi::Object out(rt);
            out.setProperty(rt, "token", jsi::String::createFromUtf8(rt, token));
            out.setProperty(rt, "file", jsi::String::createFromUtf8(rt, path));
            out.setProperty(rt, "byteLength", jsi::Value(static_cast<double>(length)));
            out.setProperty(rt, "checksum", jsi::Value(static_cast<double>(checksum)));
            return out;
          });
    }

    if (prop == "release") {
      return jsi::Function::createFromHostFunction(
          rt, name, 1,
          [](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *args,
             size_t count) -> jsi::Value {
            if (gStaging == nullptr || count < 1 || !args[0].isString()) return jsi::Value(false);
            return jsi::Value(gStaging->release(args[0].asString(rt).utf8(rt)));
          });
    }

    if (prop == "releaseAll") {
      return jsi::Function::createFromHostFunction(
          rt, name, 0,
          [](jsi::Runtime &, const jsi::Value &, const jsi::Value *, size_t) -> jsi::Value {
            if (gStaging == nullptr) return jsi::Value(0);
            return jsi::Value(gStaging->releaseAll());
          });
    }

    if (prop == "sweep") {
      return jsi::Function::createFromHostFunction(
          rt, name, 0,
          [](jsi::Runtime &, const jsi::Value &, const jsi::Value *, size_t) -> jsi::Value {
            if (gStaging == nullptr) return jsi::Value(0);
            return jsi::Value(gStaging->sweep());
          });
    }

    if (prop == "ledger") {
      return jsi::Function::createFromHostFunction(
          rt, name, 0,
          [](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *, size_t) -> jsi::Value {
            uint64_t created = 0, released = 0, live = 0;
            if (gStaging != nullptr) gStaging->ledger(&created, &released, &live);
            jsi::Object out(rt);
            out.setProperty(rt, "created", jsi::Value(static_cast<double>(created)));
            out.setProperty(rt, "released", jsi::Value(static_cast<double>(released)));
            out.setProperty(rt, "live", jsi::Value(static_cast<double>(live)));
            return out;
          });
    }

    return jsi::Value::undefined();
  }
};

} // namespace

extern "C" JNIEXPORT jboolean JNICALL
Java_dev_pictor_video_PictorVideoModule_nativeInstallOverlayStaging(
    JNIEnv *env, jobject, jlong runtimePtr, jstring cacheDir) {
  if (runtimePtr == 0 || cacheDir == nullptr) return JNI_FALSE;
  auto *rt = reinterpret_cast<jsi::Runtime *>(runtimePtr);

  const char *chars = env->GetStringUTFChars(cacheDir, nullptr);
  if (chars == nullptr) return JNI_FALSE;
  const std::string dir = std::string(chars) + "/" + kDirName;
  env->ReleaseStringUTFChars(cacheDir, chars);

  gStaging = std::make_shared<Staging>(dir);
  rt->global().setProperty(
      *rt, "__pictorOverlayStaging",
      jsi::Object::createFromHostObject(*rt, std::make_shared<StagingHostObject>()));
  return JNI_TRUE;
}
