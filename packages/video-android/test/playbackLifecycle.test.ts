import { describe, expect, it, vi } from 'vitest'
import { createPlaybackLifecycle } from '../src/playbackLifecycle'

/**
 * Who owns playback, and until when.
 *
 * Reported on a Pixel 7: leaving the editor while playing left the audio
 * running, and backgrounding the app did the same. The player is a native
 * singleton, so nothing about it ends when the screen that started it goes
 * away — the screen has to say so, exactly once, and a screen that mounts
 * afterwards must not inherit what the last one was doing.
 *
 * The rules are here rather than in the hook because the orderings that matter
 * are the ones nobody can perform reliably by hand: a poll landing after
 * unmount, a background arriving during a picker transition, cleanup running
 * twice.
 */

function lifecycle() {
  const pause = vi.fn()
  const release = vi.fn()
  return { pause, release, life: createPlaybackLifecycle({ pause, release }) }
}

describe('teardown', () => {
  it('pauses and releases exactly once when the screen goes', () => {
    const { pause, release, life } = lifecycle()
    life.teardown('unmount')
    expect(pause).toHaveBeenCalledTimes(1)
    expect(release).toHaveBeenCalledTimes(1)
  })

  it('pauses before it releases, so nothing is heard after the screen is gone', () => {
    const order: string[] = []
    const life = createPlaybackLifecycle({
      pause: () => order.push('pause'),
      release: () => order.push('release'),
    })
    life.teardown('unmount')
    expect(order).toEqual(['pause', 'release'])
  })

  it('is harmless however many times it runs', () => {
    const { pause, release, life } = lifecycle()
    life.teardown('unmount')
    life.teardown('unmount')
    life.teardown('blur')
    expect(pause).toHaveBeenCalledTimes(1)
    expect(release).toHaveBeenCalledTimes(1)
    expect(life.released).toBe(true)
  })

  it('ignores suspend and resume afterwards, because there is nothing left to own', () => {
    const { pause, release, life } = lifecycle()
    life.teardown('unmount')
    life.suspend('background')
    life.resume()
    expect(pause).toHaveBeenCalledTimes(1)
    expect(release).toHaveBeenCalledTimes(1)
    expect(life.active).toBe(false)
  })

  it('records why it ended, so a log can say which path ran', () => {
    const { life } = lifecycle()
    life.teardown('blur')
    expect(life.reason).toBe('blur')
  })
})

describe('suspend and resume', () => {
  it('pauses on background without releasing the player', () => {
    const { pause, release, life } = lifecycle()
    life.suspend('background')
    expect(pause).toHaveBeenCalledTimes(1)
    expect(release).not.toHaveBeenCalled()
    expect(life.released).toBe(false)
  })

  it('pauses once per suspension, not once per event', () => {
    const { pause, life } = lifecycle()
    life.suspend('background')
    life.suspend('background')
    life.suspend('blur')
    expect(pause).toHaveBeenCalledTimes(1)
  })

  it('can suspend again after resuming', () => {
    const { pause, life } = lifecycle()
    life.suspend('background')
    life.resume()
    life.suspend('background')
    expect(pause).toHaveBeenCalledTimes(2)
  })

  it('does not pause a resume that changed nothing', () => {
    const { pause, life } = lifecycle()
    life.resume()
    life.resume()
    expect(pause).not.toHaveBeenCalled()
    expect(life.active).toBe(true)
  })
})

describe('stale callbacks', () => {
  it('rejects anything issued before a suspension', () => {
    const { life } = lifecycle()
    const before = life.epoch
    expect(life.accepts(before)).toBe(true)
    life.suspend('background')
    // A poll scheduled while playing must not write into a screen that has
    // since gone to the background.
    expect(life.accepts(before)).toBe(false)
  })

  it('rejects anything issued before teardown, forever', () => {
    const { life } = lifecycle()
    const before = life.epoch
    life.teardown('unmount')
    expect(life.accepts(before)).toBe(false)
    expect(life.accepts(life.epoch)).toBe(false)
  })

  it('accepts again after a resume, under a new epoch', () => {
    const { life } = lifecycle()
    const first = life.epoch
    life.suspend('background')
    life.resume()
    expect(life.accepts(first)).toBe(false)
    expect(life.accepts(life.epoch)).toBe(true)
  })
})

describe('one screen cannot inherit another’s playback', () => {
  it('gives each screen its own ownership', () => {
    const a = lifecycle()
    const b = lifecycle()
    a.life.teardown('unmount')
    // The second screen is untouched by the first one ending, and the first
    // cannot act again through it.
    expect(b.life.released).toBe(false)
    expect(b.life.active).toBe(true)
    expect(b.pause).not.toHaveBeenCalled()
    a.life.suspend('background')
    expect(b.pause).not.toHaveBeenCalled()
  })

  it('lets the second screen own playback after the first released it', () => {
    const a = lifecycle()
    a.life.teardown('unmount')
    const b = lifecycle()
    b.life.suspend('background')
    expect(b.pause).toHaveBeenCalledTimes(1)
    b.life.resume()
    expect(b.life.accepts(b.life.epoch)).toBe(true)
  })
})

describe('picker transitions', () => {
  it('survives a background and foreground around a cancelled pick', () => {
    const { pause, release, life } = lifecycle()
    life.suspend('background')
    life.resume()
    life.suspend('background')
    life.resume()
    expect(pause).toHaveBeenCalledTimes(2)
    expect(release).not.toHaveBeenCalled()
    // Still owned, still usable: cancelling a picker must not cost the screen
    // its player.
    expect(life.released).toBe(false)
    expect(life.active).toBe(true)
  })

  it('still tears down cleanly if the screen goes while suspended', () => {
    const { pause, release, life } = lifecycle()
    life.suspend('background')
    life.teardown('unmount')
    expect(pause).toHaveBeenCalledTimes(1)
    expect(release).toHaveBeenCalledTimes(1)
  })
})
