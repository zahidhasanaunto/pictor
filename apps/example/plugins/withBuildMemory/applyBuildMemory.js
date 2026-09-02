/** One line of a Gradle properties file, rewritten in place. */

/** The heap the release build is given. */
const JVM_ARGS = '-Xmx4096m -XX:MaxMetaspaceSize=1024m'

/**
 * Raise the Gradle daemon's heap for the example's release build.
 *
 * ## What this is NOT
 *
 * This was introduced to fix a stall: `:app:assembleRelease` stopped making
 * progress three times, always inside a `lintVitalAnalyzeRelease` task, with the
 * daemon at **0.5% CPU**. That was read as garbage-collection thrash — a JVM
 * spending its life collecting rather than working — and raising the heap
 * appeared to fix it.
 *
 * **A controlled experiment rejected that diagnosis.** Same arm64 inputs, same
 * parallelism, all ten `lintVitalAnalyzeRelease` tasks, `--rerun-tasks
 * --no-build-cache --no-daemon`, with heap as the only variable:
 *
 * | | 2 GB | 4 GB |
 * | --- | --- | --- |
 * | Outcome | BUILD SUCCESSFUL | BUILD SUCCESSFUL |
 * | Elapsed | 148 s | 128 s |
 * | **Full GCs** | **0** | **0** |
 * | Young GCs | 180 (2.9 s) | 142 (3.2 s) |
 * | Old-gen peak | 85% | 77% |
 * | CPU | 97–541% | 13–384% |
 *
 * Zero full collections in either arm, and an old generation that never
 * approached capacity. 2 GB is not short of memory; it is about 16% slower.
 *
 * So **the original stall is unreproduced, and its cause is still unknown.**
 * 0.5% CPU is equally consistent with blocking on a lock, on I/O, or on a child
 * process that has died — and the same signature later appeared in
 * `configureCMakeRelWithDebInfo[x86]` with no `cmake` or `ninja` process alive
 * at all, which memory cannot explain. A lost child is the better hypothesis
 * now, and it is a hypothesis, not a finding.
 *
 * ## What this is
 *
 * A measured ~16% saving on the release build, on an 8 GB machine where 4 GB
 * still leaves room for Metro, the Kotlin daemon and the OS. That is the whole
 * claim. It is kept because it is a real if modest improvement and costs
 * nothing, not because it cures anything.
 *
 * ## Why a plugin
 *
 * `android/` is generated and git-ignored, so a hand-edited `gradle.properties`
 * survives until the next `expo prebuild --clean` — the same trap that deleted
 * the video fixtures and cost a device cycle to rediscover.
 *
 * ## Why a dangerous mod
 *
 * `withGradleProperties` was tried first. It ran without error and the value was
 * still `-Xmx2048m` afterwards, on a `--clean` prebuild: Expo's own handling of
 * this file lands after user plugins and takes the template's value. A dangerous
 * mod runs last, so it is the one that wins. Replacing one line in place keeps
 * Expo's comments, which explain the other settings.
 *
 * @param {string} text
 * @returns {string}
 */
function applyBuildMemoryText(text) {
  const line = `org.gradle.jvmargs=${JVM_ARGS}`
  if (/^org\.gradle\.jvmargs=.*$/m.test(text)) {
    // Replace, never append: two definitions in one file means the last one
    // wins, which is a coin toss dressed as configuration.
    return text.replace(/^org\.gradle\.jvmargs=.*$/m, line)
  }
  return `${text.trimEnd()}\n${line}\n`
}

module.exports = { applyBuildMemoryText, JVM_ARGS }
