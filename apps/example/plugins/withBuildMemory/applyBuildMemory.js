/** One line of a Gradle properties file, as `withGradleProperties` models it. */

/** The heap the release lint pass needs. */
const JVM_ARGS = '-Xmx4096m -XX:MaxMetaspaceSize=1024m'

/**
 * Give the Gradle daemon enough heap to finish `lintVital`.
 *
 * ## What actually happened
 *
 * `:app:assembleRelease` stopped making progress — three times — always inside a
 * `lintVitalAnalyzeRelease` task. It looked like a deadlock: no file in the build
 * tree touched for ten minutes, `ninja` at 0%, the task name unchanged. It was
 * not a deadlock. The daemon sat at **0.5% CPU**, which is the signature of a JVM
 * spending its life in garbage collection rather than one that is blocked —
 * blocked processes use no CPU at all, and busy ones use a core.
 *
 * The cause is arithmetic. The generated `gradle.properties` sets
 * `-Xmx2048m`, `org.gradle.parallel=true` is on, and this project has around
 * fifteen Android modules that each run a lint analysis on a release build. Lint
 * holds a UAST model of the module it is analysing; several of those at once do
 * not fit in 2 GB, so the heap fills, GC runs continuously, and the build makes
 * progress far too slowly to distinguish from none.
 *
 * Skipping lint made the build take 49 seconds, which confirmed where the time
 * went but is not a fix: `lintVital` is the release gate that catches, among
 * other things, a missing permission or a resource an obfuscated build will drop.
 * Turning it off to make a build finish is how those reach a device.
 *
 * ## Why a plugin
 *
 * `android/` is generated and git-ignored, so an edit to `gradle.properties` by
 * hand survives exactly until the next `expo prebuild --clean` — the same trap
 * that deleted the video fixtures and cost a device cycle to find. Written here,
 * a regenerated project has it.
 *
 * 4 GB on an 8 GB machine leaves room for Metro, the Kotlin daemon and the OS.
 * A larger heap would be faster still and would start swapping.
 *
 * ## Why text, and why a dangerous mod
 *
 * The typed `withGradleProperties` modifier was tried first. It ran without
 * error and the value was still `-Xmx2048m` afterwards, on a `--clean`
 * prebuild — Expo's own handling of this file lands after user plugins and
 * takes the template's value. So this rewrites the generated file directly, as
 * a dangerous mod, which runs last. Replacing one line in place keeps Expo's
 * comments, which explain the other settings.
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
