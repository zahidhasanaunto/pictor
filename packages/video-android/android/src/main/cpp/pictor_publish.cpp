/*
  One syscall, because publication has to survive a power cut.

  `open(O_CREAT|O_EXCL)` then `rename` is race-safe — the kernel decides who
  claims the name — but it is two operations, and a process that dies between
  them leaves an empty file that looks claimed. Nothing afterwards can tell that
  from a destination someone meant to create, so it blocks every later
  `overwrite: false` export to the same path until a human deletes it.

  `renameat2` with `RENAME_NOREPLACE` is the primitive that does not have that
  shape: it either publishes the complete staging file or reports `EEXIST`, and
  there is no state in between for a crash to land in.

  It is reached through `syscall(2)` rather than the libc wrapper. Bionic only
  exposes `renameat2` from API 30, this module supports older devices, and
  whether the *kernel* has it is a different question from whether the *headers*
  do — which is exactly the question that has to be answered on the device
  rather than at build time.
*/

#include <jni.h>

#include <errno.h>
#include <fcntl.h>
#include <sys/syscall.h>
#include <unistd.h>

#ifndef RENAME_NOREPLACE
#define RENAME_NOREPLACE (1 << 0)
#endif

/*
  The syscall numbers, for toolchains whose headers predate the call.

  Stable ABI: a syscall number is part of the kernel's contract with userspace
  and cannot be renumbered, so hard-coding them is safe in a way that
  hard-coding almost nothing else is.
*/
#ifndef __NR_renameat2
#if defined(__aarch64__)
#define __NR_renameat2 276
#elif defined(__arm__)
#define __NR_renameat2 382
#elif defined(__i386__)
#define __NR_renameat2 353
#elif defined(__x86_64__)
#define __NR_renameat2 316
#endif
#endif

/**
 * Publish `from` as `to`, refusing to replace anything.
 *
 * Returns 0 on success, or the errno. `ENOSYS` means the kernel has no such
 * call; `EINVAL` means it has the call and this filesystem will not take the
 * flag. Both are answers about the destination, not about the caller, and the
 * Kotlin side reads them as "this filesystem cannot do an atomic no-replace".
 */
extern "C" JNIEXPORT jint JNICALL
Java_dev_pictor_video_GateDestination_nativeRenameNoReplace(
    JNIEnv *env, jobject /* self */, jstring from, jstring to) {
#ifndef __NR_renameat2
  (void)env;
  (void)from;
  (void)to;
  return ENOSYS;
#else
  const char *fromPath = env->GetStringUTFChars(from, nullptr);
  if (fromPath == nullptr) {
    return EINVAL;
  }
  const char *toPath = env->GetStringUTFChars(to, nullptr);
  if (toPath == nullptr) {
    env->ReleaseStringUTFChars(from, fromPath);
    return EINVAL;
  }

  errno = 0;
  long result =
      syscall(__NR_renameat2, AT_FDCWD, fromPath, AT_FDCWD, toPath, RENAME_NOREPLACE);
  int failure = (result == 0) ? 0 : errno;

  env->ReleaseStringUTFChars(from, fromPath);
  env->ReleaseStringUTFChars(to, toPath);
  return failure;
#endif
}
