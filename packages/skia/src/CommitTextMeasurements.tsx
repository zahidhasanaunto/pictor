import React, { useLayoutEffect, type ReactNode } from 'react'

/** No drawing of its own: publish only after this scene has committed. */
export function CommitTextMeasurements({ commit, children }: { commit: () => void; children: ReactNode }) {
  useLayoutEffect(() => { commit() }, [commit])
  return <>{children}</>
}
