/// <reference lib="dom" />
// @vitest-environment jsdom
import React from 'react'
import { render } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { EditorDocument } from '@pictor-sdk/core'
import { createSkiaAnimatedDecoder, type NativeAnimatedImage } from '../src/animatedImage'
import { renderStickerLayer } from '../src/renderers/StickerLayer'

vi.mock('@shopify/react-native-skia', () => ({
  BlendColor: () => null,
  Group: ({ children }: { children?: React.ReactNode }) => React.createElement('div', null, children),
  Paint: ({ children }: { children?: React.ReactNode }) => React.createElement('div', null, children),
  Rect: () => React.createElement('div', { 'data-rect': '1' }),
  Image: ({ image }: { image?: { id?: string } }) =>
    React.createElement('div', { 'data-image': image?.id ?? 'none' }),
}))

const fakeImage = (id: string, width = 256, height = 256) => ({
  id,
  width: () => width,
  height: () => height,
  dispose: vi.fn(),
})

function animatedFactory(frames: ReturnType<typeof fakeImage>[], durationsMs: number[]) {
  let current = 0
  const instance: NativeAnimatedImage = {
    getFrameCount: () => frames.length,
    getCurrentFrame: () => frames[current] as never,
    currentFrameDuration: () => durationsMs[current] ?? 80,
    decodeNextFrame: () => {
      current += 1
      return current < frames.length ? current : -1
    },
    dispose: vi.fn(),
  }
  return { MakeAnimatedImageFromEncoded: () => instance, instance }
}

describe('the shared Skia animation decoder', () => {
  it('normalises real durations and keeps every frame', () => {
    const frames = [fakeImage('a'), fakeImage('b'), fakeImage('c')]
    const factory = animatedFactory(frames, [0, 10, 80])
    const result = createSkiaAnimatedDecoder(factory).decode({} as never)
    expect(result.status).toBe('ready')
    if (result.status !== 'ready') return
    expect(result.decoded.frames).toEqual(frames)
    expect(result.decoded.schedule.frameDurationsUs).toEqual([100_000, 100_000, 80_000])
    expect(result.decoded.schedule.loopDurationUs).toBe(280_000)
    expect(factory.instance.dispose).toHaveBeenCalledTimes(1)
  })

  it('releases decoded frames and the native image on cancel', () => {
    const frames = [fakeImage('a'), fakeImage('b'), fakeImage('c')]
    const factory = animatedFactory(frames, [80, 80, 80])
    let calls = 0
    const result = createSkiaAnimatedDecoder(factory, () => ++calls > 1).decode({} as never)
    expect(result).toEqual({ status: 'cancelled' })
    expect(frames[0]!.dispose).toHaveBeenCalledTimes(1)
    expect(factory.instance.dispose).toHaveBeenCalledTimes(1)
  })

  it('refuses more than 120 frames before decoding', () => {
    const instance = {
      getFrameCount: () => 121,
      getCurrentFrame: () => fakeImage('a') as never,
      currentFrameDuration: () => 80,
      decodeNextFrame: vi.fn(),
      dispose: vi.fn(),
    }
    const result = createSkiaAnimatedDecoder({
      MakeAnimatedImageFromEncoded: () => instance,
    }).decode({} as never)
    expect(result.status).toBe('invalid')
    if (result.status === 'invalid') expect(result.reason).toMatch(/121 frames/)
    expect(instance.decodeNextFrame).not.toHaveBeenCalled()
  })
})

const doc = {
  id: 'doc',
  size: { width: 1080, height: 1920 },
  background: { kind: 'color', color: '#ffffff' },
  layers: [],
  schemaVersion: 1,
} as EditorDocument

const sticker = (animated: boolean) => ({
  id: 's',
  type: 'sticker' as const,
  transform: { x: 0.5, y: 0.5, scale: 1, rotation: 0 },
  opacity: 1,
  blendMode: 'normal' as const,
  data: {
    source: 'file:///sticker.gif',
    animated,
    ...(animated
      ? { animation: { frameCount: 2, frameDurationsUs: [100_000, 200_000], loopDurationUs: 300_000 } }
      : {}),
    intrinsic: { width: 256, height: 256 },
  },
})

function markup(time: number) {
  const frames = [fakeImage('frame0'), fakeImage('frame1')]
  const decoded = {
    schedule: { frameCount: 2, frameDurationsUs: [100_000, 200_000], loopDurationUs: 300_000 },
    frames: frames as never,
    width: 256,
    height: 256,
  }
  return render(
    renderStickerLayer({
      layer: sticker(true) as never,
      document: doc,
      scale: 1,
      isExport: false,
      time,
      resolveAsset: () => null,
      assets: {
        resolve: () => null,
        resolveAnimation: () => decoded,
        keyFor: () => 'x',
        ensure: async () => null as never,
        subscribe: () => () => {},
        subscribeErrors: () => () => {},
        invalidate: () => {},
      },
      registry: {} as never,
    }) as React.ReactElement,
  ).container.innerHTML
}

describe('the still canvas draws the playhead frame', () => {
  it('selects different frames at different times', () => {
    expect(markup(0)).toContain('data-image="frame0"')
    expect(markup(0.15)).toContain('data-image="frame1"')
    expect(markup(0.35)).toContain('data-image="frame0"')
  })

  it('never falls back to a still image for an animated layer', () => {
    const out = render(
      renderStickerLayer({
        layer: sticker(true) as never,
        document: doc,
        scale: 1,
        isExport: false,
        time: 0,
        resolveAsset: () => fakeImage('still') as never,
        assets: {
          resolve: () => fakeImage('still') as never,
          resolveAnimation: () => null,
          keyFor: () => 'x',
          ensure: async () => null as never,
          subscribe: () => () => {},
          subscribeErrors: () => () => {},
          invalidate: () => {},
        },
        registry: {} as never,
      }) as React.ReactElement,
    ).container.innerHTML
    expect(out).not.toContain('data-image="still"')
  })
})
