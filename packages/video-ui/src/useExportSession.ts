import { useEffect, useRef, useState } from 'react'
import {
  createExportSession,
  type ExportSession,
  type ExportSessionOptions,
  type ExportSessionState,
} from './exportSession'

/**
 * The session, bound to a component's lifetime.
 *
 * Two things this does that a caller would otherwise have to remember. It
 * subscribes rather than polling, so a percentage does not cost a render per
 * frame; and it **disposes on unmount**, which cancels a running export.
 *
 * That second part is the important one. There is no foreground-service
 * contract here, so an export whose screen has gone is an encode nobody can
 * see, stop, or collect the result of — it holds codecs and a muxer, fills the
 * cache, and finishes into a file with no owner. Leaving it running would be
 * the more permissive default and the wrong one.
 *
 * The options are captured once. A session that swapped exporters mid-export
 * would have a running job on one and a cancel arriving at another.
 *
 * @experimental
 */
export function useExportSession(options: ExportSessionOptions): [ExportSessionState, ExportSession] {
  const held = useRef<ExportSession | null>(null)
  const latest = useRef(options)
  latest.current = options

  if (held.current === null) {
    held.current = createExportSession({
      /*
        The two injected collaborators are captured; the callbacks are read
        through a ref.

        A session that swapped exporters or savers mid-job would have work
        running on one and a cancel arriving at another. The callbacks are
        different — they are the host's reactions, and a re-render should be
        able to change them.
      */
      exporter: options.exporter,
      saver: options.saver,
      shareSaved: options.shareSaved,
      pausePlayback: () => latest.current.pausePlayback?.(),
      onReleaseFailed: (error) => latest.current.onReleaseFailed?.(error),
    })
  }
  const session = held.current
  const [state, setState] = useState<ExportSessionState>(session.state)

  useEffect(() => {
    const unsubscribe = session.subscribe(setState)
    return () => {
      unsubscribe()
      // Unmount is a cancellation. See above.
      session.dispose()
    }
  }, [session])

  return [state, session]
}
