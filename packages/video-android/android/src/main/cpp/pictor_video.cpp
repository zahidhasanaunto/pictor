#include <android/hardware_buffer.h>
#include <android/hardware_buffer_jni.h>
#include <jni.h>
#include <jsi/jsi.h>

#include <atomic>
#include <ctime>
#include <cstdint>
#include <deque>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

using namespace facebook;

namespace pictor {

/** A decoded frame, as the native queue sees it. Owns nothing. */
struct FrameDescriptor {
  int32_t slot = -1;
  uint64_t address = 0;
  int64_t ptsUs = 0;
  int32_t generation = 0;
  int32_t width = 0;
  int32_t height = 0;
  /** `System.nanoTime()` when the image was acquired from the reader. */
  int64_t acquiredNanos = 0;
  /** When it became visible in this queue. */
  int64_t visibleNanos = 0;
};

/**
 * Shared playback state.
 *
 * **This is the only thing the host object owns**, and it is deliberately
 * ordinary: atomics, a mutex and two deques of plain structs. It holds no JNI
 * reference, no codec, no buffer, no Skia object and no thread — because the
 * host object that points at it can be finalized on any runtime or GC thread,
 * and a destructor that touched any of those would abort the process. That is
 * not hypothetical: `~RNSkAndroidVideo` does exactly that and aborts on Hermes'
 * GC thread, which is documented in this package's research.
 *
 * Material ownership stays in Kotlin. This queue carries **descriptors**; the
 * Image and HardwareBuffer they describe are released by the decoder thread
 * when it drains [retired].
 */
class SessionState {
 public:
  explicit SessionState(size_t capacity) : capacity_(capacity) {}

  /**
   * The audio clock, as an anchor plus extrapolation.
   *
   * `AudioTrack.getTimestamp()` reports "frame N was heard at nanoTime T" — a
   * point, not a position, and it updates far less often than a frame is due.
   * The UI runtime needs a position *now*, so the anchor is extrapolated with
   * the monotonic clock here rather than in JS. This is the same arithmetic the
   * TypeScript clock does, moved to where the frame path can reach it without
   * a bridge call.
   */
  std::atomic<int64_t> anchorUs{0};
  std::atomic<int64_t> anchorNanos{0};
  std::atomic<int64_t> rateMilli{1000};
  std::atomic<bool> paused{true};
  std::atomic<int64_t> pausedAtUs{0};

  /** Beyond this the anchor is too old to extrapolate from; hold instead. */
  static constexpr int64_t kStaleNanos = 500000000;

  int64_t mediaTimeUs() const {
    if (paused.load()) return pausedAtUs.load();
    const int64_t anchor = anchorNanos.load();
    if (anchor == 0) return anchorUs.load();
    struct timespec ts {};
    clock_gettime(CLOCK_MONOTONIC, &ts);
    const int64_t now = static_cast<int64_t>(ts.tv_sec) * 1000000000LL + ts.tv_nsec;
    int64_t elapsed = now - anchor;
    if (elapsed < 0) elapsed = 0;
    if (elapsed > kStaleNanos) elapsed = kStaleNanos;
    return anchorUs.load() + (elapsed / 1000) * rateMilli.load() / 1000;
  }
  std::atomic<int32_t> generation{1};

  // Counters, read only by throttled diagnostics.
  std::atomic<int64_t> pushed{0};
  std::atomic<int64_t> evicted{0};
  std::atomic<int64_t> selected{0};
  std::atomic<int64_t> retiredCount{0};
  std::atomic<int64_t> flushedByGeneration{0};
  /** Sum and count of acquire→visible latency, for a mean without a histogram. */
  std::atomic<int64_t> visibleLatencySumNs{0};
  std::atomic<int64_t> visibleLatencyCount{0};

  /**
   * Offer a frame.
   *
   * Returns the slot evicted to make room, or -1. **Never silently drops
   * ownership**: an evicted descriptor is pushed to [retired] in the same
   * critical section, so the decoder thread will close it.
   */
  int32_t push(const FrameDescriptor &frame) {
    std::lock_guard<std::mutex> lock(mutex_);
    if (frame.generation != generation.load()) {
      retired_.push_back(frame.slot);
      return frame.slot;
    }
    int32_t evictedSlot = -1;
    if (ready_.size() >= capacity_) {
      // Oldest first: it is the frame whose moment has most certainly passed.
      evictedSlot = ready_.front().slot;
      retired_.push_back(evictedSlot);
      ready_.pop_front();
      evicted.fetch_add(1);
    }
    ready_.push_back(frame);
    pushed.fetch_add(1);
    visibleLatencySumNs.fetch_add(frame.visibleNanos - frame.acquiredNanos);
    visibleLatencyCount.fetch_add(1);
    return evictedSlot;
  }

  /**
   * The newest frame at or before `nowUs`, superseding everything older.
   *
   * Frames it passes over are retired in the same pass — they were never shown
   * and their moment is gone. Nothing here presents a frame early: a descriptor
   * whose pts is in the future stays in the queue.
   */
  bool selectDue(int64_t nowUs, FrameDescriptor &out) {
    std::lock_guard<std::mutex> lock(mutex_);
    const int32_t gen = generation.load();
    bool found = false;
    while (!ready_.empty()) {
      const auto &front = ready_.front();
      if (front.generation != gen) {
        retired_.push_back(front.slot);
        ready_.pop_front();
        continue;
      }
      if (front.ptsUs > nowUs) break;
      if (found) {
        // A newer due frame supersedes the one we had chosen.
        retired_.push_back(out.slot);
      }
      out = front;
      found = true;
      ready_.pop_front();
    }
    if (found) selected.fetch_add(1);
    return found;
  }

  /** The renderer has finished with a slot. Queue it for the owner thread. */
  void retire(int32_t slot) {
    if (slot < 0) return;
    std::lock_guard<std::mutex> lock(mutex_);
    retired_.push_back(slot);
    retiredCount.fetch_add(1);
  }

  /**
   * A seek or a new source.
   *
   * Visibility changes **synchronously** — nothing of the old generation can be
   * selected after this returns — while the material release is deferred to the
   * thread that owns it.
   */
  void bumpGeneration(int32_t next) {
    std::lock_guard<std::mutex> lock(mutex_);
    generation.store(next);
    for (const auto &frame : ready_) {
      retired_.push_back(frame.slot);
      flushedByGeneration.fetch_add(1);
    }
    ready_.clear();
  }

  /** Take everything waiting to be released. Called on the decoder thread. */
  std::vector<int32_t> drainRetired() {
    std::lock_guard<std::mutex> lock(mutex_);
    std::vector<int32_t> out(retired_.begin(), retired_.end());
    retired_.clear();
    return out;
  }

  size_t readyDepth() {
    std::lock_guard<std::mutex> lock(mutex_);
    return ready_.size();
  }

 private:
  const size_t capacity_;
  std::mutex mutex_;
  std::deque<FrameDescriptor> ready_;
  std::deque<int32_t> retired_;
};

/**
 * The worklet-facing controller.
 *
 * **Its destructor is trivial by construction** — it holds one `shared_ptr` to
 * thread-safe state and nothing else — because Worklets may finalize it on any
 * runtime or GC thread.
 *
 * Every operation is synchronous and allocation-minimal: numbers in, numbers
 * out. The selected descriptor is cached in members rather than returned as an
 * object, so a 60 Hz frame callback allocates nothing. No runtime-specific
 * `jsi::Value` is ever stored, so nothing can leak from one runtime to another.
 */
class SessionHostObject : public jsi::HostObject {
 public:
  explicit SessionHostObject(std::shared_ptr<SessionState> state)
      : state_(std::move(state)) {}

  ~SessionHostObject() override = default; // trivial: drops a shared_ptr

  jsi::Value get(jsi::Runtime &rt, const jsi::PropNameID &name) override {
    const auto prop = name.utf8(rt);

    if (prop == "mediaTimeUs") {
      return host(rt, name, [this](jsi::Runtime &rt, const jsi::Value *, size_t) {
        return jsi::Value(static_cast<double>(state_->mediaTimeUs()));
      });
    }
    if (prop == "select") {
      // Returns the slot id of a newly selected frame, or -1 to hold.
      return host(rt, name, [this](jsi::Runtime &rt, const jsi::Value *args, size_t count) {
        const int64_t nowUs = count > 0 ? static_cast<int64_t>(args[0].asNumber()) : 0;
        FrameDescriptor picked;
        if (!state_->selectDue(nowUs, picked)) return jsi::Value(-1.0);
        current_ = picked;
        return jsi::Value(static_cast<double>(picked.slot));
      });
    }
    if (prop == "selectedPointer") {
      // BigInt, because an AHardwareBuffer address does not fit a double.
      return host(rt, name, [this](jsi::Runtime &rt, const jsi::Value *, size_t) {
        return jsi::Value(jsi::BigInt::fromUint64(rt, current_.address));
      });
    }
    if (prop == "selectedPtsUs") {
      return host(rt, name, [this](jsi::Runtime &rt, const jsi::Value *, size_t) {
        return jsi::Value(static_cast<double>(current_.ptsUs));
      });
    }
    if (prop == "retire") {
      return host(rt, name, [this](jsi::Runtime &rt, const jsi::Value *args, size_t count) {
        if (count > 0) state_->retire(static_cast<int32_t>(args[0].asNumber()));
        return jsi::Value::undefined();
      });
    }
    if (prop == "generation") {
      return host(rt, name, [this](jsi::Runtime &rt, const jsi::Value *, size_t) {
        return jsi::Value(static_cast<double>(state_->generation.load()));
      });
    }
    if (prop == "readyDepth") {
      return host(rt, name, [this](jsi::Runtime &rt, const jsi::Value *, size_t) {
        return jsi::Value(static_cast<double>(state_->readyDepth()));
      });
    }
    if (prop == "counters") {
      // Throttled diagnostics only; never called from the frame path.
      return host(rt, name, [this](jsi::Runtime &rt, const jsi::Value *, size_t) {
        jsi::Object out(rt);
        out.setProperty(rt, "pushed", static_cast<double>(state_->pushed.load()));
        out.setProperty(rt, "evicted", static_cast<double>(state_->evicted.load()));
        out.setProperty(rt, "selected", static_cast<double>(state_->selected.load()));
        out.setProperty(rt, "retired", static_cast<double>(state_->retiredCount.load()));
        out.setProperty(
            rt, "flushedByGeneration", static_cast<double>(state_->flushedByGeneration.load()));
        const auto n = state_->visibleLatencyCount.load();
        out.setProperty(
            rt,
            "visibleLatencyUs",
            n == 0 ? 0.0 : static_cast<double>(state_->visibleLatencySumNs.load() / n / 1000));
        out.setProperty(rt, "readyDepth", static_cast<double>(state_->readyDepth()));
        return jsi::Value(std::move(out));
      });
    }
    return jsi::Value::undefined();
  }

  std::vector<jsi::PropNameID> getPropertyNames(jsi::Runtime &rt) override {
    std::vector<jsi::PropNameID> names;
    for (const char *n : {"mediaTimeUs", "select", "selectedPointer", "selectedPtsUs",
                          "retire", "generation", "readyDepth", "counters"}) {
      names.push_back(jsi::PropNameID::forUtf8(rt, n));
    }
    return names;
  }

 private:
  /**
   * Build the host function for one property.
   *
   * A fresh function per property read looks wasteful, and caching them was
   * tried: it changed the native-heap slope by nothing at all (1.07 MB/s
   * before and after), and holding `jsi::Function`s past their runtime's
   * collection crashed on Hermes' `hades` GC thread. The allocation is not
   * where the memory went — see `useVideoFrame`, which was re-wrapping the
   * host object into JS on every tick.
   */
  template <typename Fn>
  static jsi::Value host(jsi::Runtime &rt, const jsi::PropNameID &name, Fn fn) {
    return jsi::Function::createFromHostFunction(
        rt,
        name,
        1,
        [fn](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *args, size_t count) {
          return fn(rt, args, count);
        });
  }

  const std::shared_ptr<SessionState> state_;
  /** Last selection. Plain data, so no runtime-specific value is retained. */
  FrameDescriptor current_;
};

namespace {
std::mutex g_registryMutex;
std::map<int64_t, std::shared_ptr<SessionState>> g_sessions;
int64_t g_nextSession = 1;

std::shared_ptr<SessionState> lookup(int64_t id) {
  std::lock_guard<std::mutex> lock(g_registryMutex);
  auto it = g_sessions.find(id);
  return it == g_sessions.end() ? nullptr : it->second;
}
} // namespace

} // namespace pictor

extern "C" {

/** Java cannot produce a `HardwareBuffer`'s address; this is the only way. */
JNIEXPORT jlong JNICALL
Java_dev_pictor_video_VideoDecoder_nativeBufferAddress(JNIEnv *env, jclass, jobject buffer) {
  if (buffer == nullptr) return 0;
  AHardwareBuffer *native = AHardwareBuffer_fromHardwareBuffer(env, buffer);
  return reinterpret_cast<jlong>(native);
}

JNIEXPORT jlong JNICALL
Java_dev_pictor_video_VideoDecoder_nativeCreateSession(JNIEnv *, jclass, jint capacity) {
  std::lock_guard<std::mutex> lock(pictor::g_registryMutex);
  const int64_t id = pictor::g_nextSession++;
  pictor::g_sessions[id] =
      std::make_shared<pictor::SessionState>(static_cast<size_t>(capacity < 2 ? 2 : capacity));
  return id;
}

/**
 * Forget the session.
 *
 * The `shared_ptr` may outlive this if a host object still points at it — which
 * is exactly why the state owns nothing that needs releasing.
 */
JNIEXPORT void JNICALL
Java_dev_pictor_video_VideoDecoder_nativeDestroySession(JNIEnv *, jclass, jlong id) {
  std::lock_guard<std::mutex> lock(pictor::g_registryMutex);
  pictor::g_sessions.erase(id);
}

JNIEXPORT jint JNICALL Java_dev_pictor_video_VideoDecoder_nativePushFrame(
    JNIEnv *, jclass, jlong id, jint slot, jlong address, jlong ptsUs,
    jint generation, jint width, jint height, jlong acquiredNanos, jlong visibleNanos) {
  auto state = pictor::lookup(id);
  if (!state) return slot; // caller must release it
  pictor::FrameDescriptor frame;
  frame.slot = slot;
  frame.address = static_cast<uint64_t>(address);
  frame.ptsUs = ptsUs;
  frame.generation = generation;
  frame.width = width;
  frame.height = height;
  frame.acquiredNanos = acquiredNanos;
  frame.visibleNanos = visibleNanos;
  return state->push(frame);
}

/** Publish an AudioTrack report. Called from the audio thread. */
JNIEXPORT void JNICALL Java_dev_pictor_video_AudioClock_nativeSetAudioAnchor(
    JNIEnv *, jclass, jlong id, jlong anchorUs, jlong anchorNanos) {
  if (auto state = pictor::lookup(id)) {
    state->anchorUs.store(anchorUs);
    state->anchorNanos.store(anchorNanos);
  }
}

JNIEXPORT void JNICALL Java_dev_pictor_video_AudioClock_nativeSetPaused(
    JNIEnv *, jclass, jlong id, jboolean paused, jlong pausedAtUs) {
  if (auto state = pictor::lookup(id)) {
    if (paused) {
      state->pausedAtUs.store(pausedAtUs);
      state->paused.store(true);
    } else {
      // Re-anchor on resume, or the wall time spent paused counts as playback.
      struct timespec ts {};
      clock_gettime(CLOCK_MONOTONIC, &ts);
      state->anchorUs.store(pausedAtUs);
      state->anchorNanos.store(static_cast<int64_t>(ts.tv_sec) * 1000000000LL + ts.tv_nsec);
      state->paused.store(false);
    }
  }
}

JNIEXPORT void JNICALL Java_dev_pictor_video_AudioClock_nativeSetRate(
    JNIEnv *, jclass, jlong id, jdouble rate) {
  if (auto state = pictor::lookup(id)) {
    state->rateMilli.store(static_cast<int64_t>(rate * 1000.0));
  }
}

/** The decoder still reads the playhead for input pacing. */
JNIEXPORT jlong JNICALL
Java_dev_pictor_video_VideoDecoder_nativeMediaTime(JNIEnv *, jclass, jlong id) {
  auto state = pictor::lookup(id);
  return state ? state->mediaTimeUs() : 0;
}

JNIEXPORT void JNICALL Java_dev_pictor_video_VideoDecoder_nativeSetGeneration(
    JNIEnv *, jclass, jlong id, jint generation) {
  if (auto state = pictor::lookup(id)) state->bumpGeneration(generation);
}

/** Take the slots waiting to be closed. Called on the owning decoder thread. */
JNIEXPORT jintArray JNICALL
Java_dev_pictor_video_VideoDecoder_nativeDrainRetired(JNIEnv *env, jclass, jlong id) {
  auto state = pictor::lookup(id);
  if (!state) return env->NewIntArray(0);
  const auto slots = state->drainRetired();
  jintArray out = env->NewIntArray(static_cast<jsize>(slots.size()));
  if (!slots.empty()) {
    env->SetIntArrayRegion(out, 0, static_cast<jsize>(slots.size()), slots.data());
  }
  return out;
}

/**
 * Install the controller as a global on the React runtime.
 *
 * JS then captures it in a worklet closure and Worklets carries the same C++
 * object into the UI runtime — `SerializableHostObject` holds the shared_ptr
 * rather than copying. Proved on device before any of this was built.
 */
JNIEXPORT jboolean JNICALL Java_dev_pictor_video_PictorVideoModule_nativeInstall(
    JNIEnv *, jclass, jlong runtimePtr, jlong sessionId, jstring) {
  auto *runtime = reinterpret_cast<jsi::Runtime *>(runtimePtr);
  if (runtime == nullptr) return JNI_FALSE;
  auto state = pictor::lookup(sessionId);
  if (!state) return JNI_FALSE;
  auto controller = std::make_shared<pictor::SessionHostObject>(state);
  runtime->global().setProperty(
      *runtime,
      "__pictorVideoController",
      jsi::Object::createFromHostObject(*runtime, controller));
  return JNI_TRUE;
}

} // extern "C"
