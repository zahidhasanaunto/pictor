import {
  createDocument,
  IDENTITY,
  type EditorDocument,
  type ImageLayerData,
  type Layer,
} from '../src'

export function imageLayer(id: string, data?: Partial<ImageLayerData>): Layer {
  return {
    id,
    type: 'image',
    transform: { ...IDENTITY },
    opacity: 1,
    blendMode: 'normal',
    data: {
      source: 'test://image',
      intrinsic: { width: 1000, height: 800 },
      color: { adjustments: {} },
      ...data,
    },
  }
}

export function doc(...layers: Layer[]): EditorDocument {
  return createDocument({ id: 'doc-test', size: { width: 1080, height: 1350 }, layers })
}

export function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.freeze(value)
    for (const key of Object.keys(value as object)) {
      deepFreeze((value as Record<string, unknown>)[key])
    }
  }
  return value
}
