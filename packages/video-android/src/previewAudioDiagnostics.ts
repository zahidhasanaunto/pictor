/**
 * One isolation control for the preview-audio hook, and nothing else.
 *
 * ## What it is for
 *
 * The picture stops advancing when a mix is loaded, and the minimal failing
 * configuration loads a *cached* mix — no decode, no encode, no codecs at all.
 * What is left in common is this hook being active, and being active means two
 * separable things: the native calls it makes, and the React state it
 * publishes. Five `useState` values re-render the editor while a surface, a
 * texture consumer and a composition callback are all being re-established.
 *
 * Suppressing the publications while leaving every native call in place
 * separates those two. If the freeze survives suppression it belongs to the
 * native side; if it disappears, the trigger is a render-driven ownership
 * transition and the fix belongs in whatever that render disturbs.
 *
 * ## What it is not
 *
 * Not a fix, and not reachable from a production build. Suppressed, the hook
 * cannot report readiness, so audio never plays — the control is deliberately
 * useless for anything except attribution. Anyone tempted to leave it on to
 * "reduce renders" is turning a diagnostic into a silent feature regression.
 *
 * @experimental
 */

/** @experimental */
export interface PreviewAudioDiagnostics {
  /** Drop the hook's React state publications, keeping every native call. */
  suppressPublications: boolean
  /** Log each publication with its value. Off by default; noisy under a mix. */
  logPublications: boolean
  /** Publications made, and publications suppressed. */
  published: number
  suppressed: number
}

/** @experimental */
export const previewAudioDiagnostics: PreviewAudioDiagnostics = {
  suppressPublications: false,
  logPublications: false,
  published: 0,
  suppressed: 0,
}

/**
 * Wrap a setter so it can be observed and, under the control, withheld.
 *
 * Takes the name rather than deriving one, because a minified build would
 * otherwise label every publication `t`.
 *
 * @experimental
 */
export function publishState<T>(name: string, set: (value: T) => void): (value: T) => void {
  return (value: T) => {
    if (previewAudioDiagnostics.suppressPublications) {
      previewAudioDiagnostics.suppressed += 1
      return
    }
    previewAudioDiagnostics.published += 1
    if (previewAudioDiagnostics.logPublications) {
      console.log(`AUDIOPUB ${name} ${JSON.stringify(value ?? null)}`)
    }
    set(value)
  }
}
