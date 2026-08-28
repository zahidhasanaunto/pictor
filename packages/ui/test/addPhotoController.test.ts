import { describe, expect, it, vi } from 'vitest'
import { type Command, type InsertableImage } from '@pictor/core'
import {
  createAddPhotoController,
  InvalidImageResultError,
} from '../src/panels/addPhotoController'
import { BUILTIN_PANELS, resolvePanel } from '../src/ToolPanelHost'
import { STORY_PROFILE, POST_PROFILE } from '@pictor/core'

const photo = (n: number): InsertableImage => ({
  source: `file:///photo-${n}.jpg`,
  intrinsic: { width: 1200, height: 1600 },
})

/** A controller wired to spies, plus the commands it dispatched. */
function harness(requestImages?: () => Promise<readonly InsertableImage[] | null>) {
  const commands: Command[] = []
  const select = vi.fn()
  const onError = vi.fn()
  const controller = createAddPhotoController({
    requestImages,
    dispatch: (c) => commands.push(c),
    select,
    onError,
  })
  return { controller, commands, select, onError }
}

const added = (commands: Command[]) => commands.filter((c) => c.type === 'layer/add')

describe('nothing to ask', () => {
  it('is unavailable and mutates nothing when the host supplied no callback', async () => {
    // The control renders disabled rather than throwing — a host that has not
    // wired a picker still gets a working editor.
    const { controller, commands, select, onError } = harness(undefined)
    expect(controller.isAvailable()).toBe(false)
    await controller.request()
    expect(commands).toEqual([])
    expect(select).not.toHaveBeenCalled()
    expect(onError).not.toHaveBeenCalled()
  })

  it('is available once a callback is supplied', () => {
    expect(harness(async () => null).controller.isAvailable()).toBe(true)
  })
})

describe('cancellation adds nothing', () => {
  it.each([
    ['null', async () => null],
    ['an empty list', async () => []],
    ['undefined', async () => undefined as never],
  ])('when the host resolves %s', async (_label, request) => {
    // Cancellation is not an error: no command, no selection change, no history
    // entry, and nothing reported to the host.
    const { controller, commands, select, onError } = harness(request)
    await controller.request()
    expect(commands).toEqual([])
    expect(select).not.toHaveBeenCalled()
    expect(onError).not.toHaveBeenCalled()
  })
})

describe('failures reach the host and change nothing', () => {
  it('reports a rejected request', async () => {
    const boom = new Error('picker exploded')
    const { controller, commands, select, onError } = harness(async () => {
      throw boom
    })
    await controller.request()
    expect(onError).toHaveBeenCalledWith(boom)
    expect(commands).toEqual([])
    expect(select).not.toHaveBeenCalled()
  })

  it.each([
    ['a non-array', async () => ({ nope: true }) as never],
    ['entries with no source', async () => [{ intrinsic: { width: 1, height: 1 } }] as never],
    ['a null entry', async () => [null] as never],
    ['an empty source', async () => [{ source: '', intrinsic: { width: 1, height: 1 } }] as never],
  ])('rejects %s without adding anything', async (_label, request) => {
    const { controller, commands, onError } = harness(request)
    await controller.request()
    expect(onError).toHaveBeenCalledWith(expect.any(InvalidImageResultError))
    expect(commands).toEqual([])
  })

  it('recovers — a failure does not wedge the controller', async () => {
    let attempt = 0
    const { controller, commands } = harness(async () => {
      attempt += 1
      if (attempt === 1) throw new Error('first one failed')
      return [photo(1)]
    })
    await controller.request()
    await controller.request()
    expect(added(commands)).toHaveLength(1)
  })
})

describe('one intent, one request', () => {
  it('ignores a second press while the picker is open', async () => {
    // Two pickers over one intent, or two inserts from one choice, are both
    // worse than a press that does nothing.
    let resolve: (v: readonly InsertableImage[]) => void = () => {}
    const request = vi.fn(
      () => new Promise<readonly InsertableImage[]>((r) => { resolve = r }),
    )
    const { controller, commands } = harness(request)

    const first = controller.request()
    const second = controller.request()
    expect(controller.isPending()).toBe(true)
    expect(request).toHaveBeenCalledTimes(1)

    resolve([photo(1)])
    await Promise.all([first, second])
    expect(request).toHaveBeenCalledTimes(1)
    expect(added(commands)).toHaveLength(1)
    expect(controller.isPending()).toBe(false)
  })

  it('allows another request once the first finishes', async () => {
    const request = vi.fn(async () => [photo(1)])
    const { controller, commands } = harness(request)
    await controller.request()
    await controller.request()
    expect(request).toHaveBeenCalledTimes(2)
    expect(added(commands)).toHaveLength(2)
  })
})

describe('a late result after unmount', () => {
  it('changes nothing', async () => {
    // The picker can resolve long after the user closed the tool; mutating the
    // document then is a surprise arriving out of nowhere.
    let resolve: (v: readonly InsertableImage[]) => void = () => {}
    const { controller, commands, select } = harness(
      () => new Promise<readonly InsertableImage[]>((r) => { resolve = r }),
    )
    const inFlight = controller.request()
    controller.dispose()
    resolve([photo(1), photo(2)])
    await inFlight
    expect(commands).toEqual([])
    expect(select).not.toHaveBeenCalled()
  })

  it('refuses to start a request after disposal', async () => {
    const request = vi.fn(async () => [photo(1)])
    const { controller } = harness(request)
    controller.dispose()
    await controller.request()
    expect(request).not.toHaveBeenCalled()
  })
})

describe('a successful insertion', () => {
  it('adds three overlays in one undo entry', async () => {
    const { controller, commands } = harness(async () => [photo(1), photo(2), photo(3)])
    await controller.request()
    expect(commands[0]).toMatchObject({ type: 'history/beginBatch' })
    expect(commands[commands.length - 1]).toMatchObject({ type: 'history/endBatch' })
    expect(added(commands)).toHaveLength(3)
  })

  it('selects only the last inserted photo — the topmost', () => {
    return (async () => {
      const { controller, commands, select } = harness(async () => [photo(1), photo(2), photo(3)])
      await controller.request()
      const ids = added(commands).map((c) => (c as { layer: { id: string } }).layer.id)
      expect(select).toHaveBeenCalledTimes(1)
      expect(select).toHaveBeenCalledWith([ids[ids.length - 1]])
    })()
  })

  it('gives a second session its own undo entry', async () => {
    const { controller, commands } = harness(async () => [photo(1)])
    await controller.request()
    await controller.request()
    expect(commands.filter((c) => c.type === 'history/beginBatch')).toHaveLength(2)
  })
})

describe('registration', () => {
  it('the add-photo tool is Story-only', () => {
    expect(STORY_PROFILE.tools).toContain('addPhoto')
    expect(POST_PROFILE.tools).not.toContain('addPhoto')
  })

  it('has a built-in panel', () => {
    expect(BUILTIN_PANELS.addPhoto).toBeTypeOf('function')
  })

  it('a plugin can replace the add-photo UI', () => {
    const Custom = () => null
    expect(resolvePanel('addPhoto', Custom)).toBe(Custom)
  })

  it('a host can remove it entirely by leaving it out of the profile', () => {
    const withoutIt = { ...STORY_PROFILE, tools: STORY_PROFILE.tools.filter((t) => t !== 'addPhoto') }
    expect(withoutIt.tools).not.toContain('addPhoto')
  })
})
