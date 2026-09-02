import React from 'react'
import { StyleSheet, View } from 'react-native'

/**
 * Pictor's glyphs, composed from views.
 *
 * No image assets, no icon font, no new dependency, and — deliberately — nothing
 * traced from anyone else's artwork. Each is built from rectangles, circles and
 * rotations, which is enough for the vocabulary an editor rail needs and keeps
 * the package installable without a bundler plugin or a vector library.
 *
 * They are recognisable rather than ornate: at 20 dp inside a 44 dp square, a
 * detailed glyph is mud. Where a shape would be ambiguous at that size the label
 * beneath it carries the meaning, which is why the rail always draws one.
 *
 * Sized by a single `size` prop so a host can scale the rail without every icon
 * needing its own arithmetic.
 *
 * @experimental
 */

/** @experimental */
export interface IconProps {
  size?: number
  color?: string
}

const DEFAULT_SIZE = 20
const DEFAULT_COLOR = '#f2f2f7'

const use = (props: IconProps) => ({
  size: props.size ?? DEFAULT_SIZE,
  color: props.color ?? DEFAULT_COLOR,
})

/** A plus. Add anything. @experimental */
export function IconPlus(props: IconProps) {
  const { size, color } = use(props)
  const bar = Math.max(1.5, size * 0.1)
  return (
    <View style={{ width: size, height: size }}>
      <View
        style={[
          styles.centred,
          { width: size, height: bar, backgroundColor: color, top: (size - bar) / 2 },
        ]}
      />
      <View
        style={[
          styles.centred,
          { width: bar, height: size, backgroundColor: color, left: (size - bar) / 2 },
        ]}
      />
    </View>
  )
}

/** A speaker cone with two arcs suggested by chevrons. @experimental */
export function IconAudio(props: IconProps) {
  const { size, color } = use(props)
  const body = size * 0.42
  return (
    <View style={{ width: size, height: size, justifyContent: 'center' }}>
      <View
        style={{
          position: 'absolute',
          left: 0,
          width: body * 0.55,
          height: body,
          backgroundColor: color,
          top: (size - body) / 2,
          borderTopLeftRadius: 2,
          borderBottomLeftRadius: 2,
        }}
      />
      {/* The cone: a triangle is a rotated square with two corners hidden. */}
      <View
        style={{
          position: 'absolute',
          left: body * 0.4,
          top: (size - size * 0.72) / 2,
          width: 0,
          height: 0,
          borderTopWidth: (size * 0.72) / 2,
          borderBottomWidth: (size * 0.72) / 2,
          borderRightWidth: size * 0.32,
          borderTopColor: 'transparent',
          borderBottomColor: 'transparent',
          borderRightColor: color,
        }}
      />
      {[0.62, 0.82].map((at, index) => (
        <View
          key={at}
          style={{
            position: 'absolute',
            left: size * at,
            top: (size - size * (0.34 + index * 0.16)) / 2,
            width: size * (0.34 + index * 0.16) * 0.5,
            height: size * (0.34 + index * 0.16),
            borderColor: color,
            borderWidth: Math.max(1.2, size * 0.075),
            borderLeftColor: 'transparent',
            borderTopColor: 'transparent',
            borderBottomColor: 'transparent',
            borderTopRightRadius: size,
            borderBottomRightRadius: size,
          }}
        />
      ))}
    </View>
  )
}

/** A serif-less `T`. Text. @experimental */
export function IconText(props: IconProps) {
  const { size, color } = use(props)
  const bar = Math.max(1.6, size * 0.11)
  return (
    <View style={{ width: size, height: size, alignItems: 'center' }}>
      <View style={{ width: size * 0.82, height: bar, backgroundColor: color, marginTop: size * 0.16 }} />
      <View style={{ width: bar, height: size * 0.62, backgroundColor: color }} />
    </View>
  )
}

/** A rounded square with a smaller one behind it. Layers. @experimental */
export function IconClips(props: IconProps) {
  const { size, color } = use(props)
  const box = size * 0.66
  return (
    <View style={{ width: size, height: size }}>
      <View
        style={{
          position: 'absolute',
          right: 0,
          top: 0,
          width: box,
          height: box,
          borderRadius: 3,
          borderWidth: Math.max(1.2, size * 0.075),
          borderColor: color,
          opacity: 0.55,
        }}
      />
      <View
        style={{
          position: 'absolute',
          left: 0,
          bottom: 0,
          width: box,
          height: box,
          borderRadius: 3,
          borderWidth: Math.max(1.2, size * 0.075),
          borderColor: color,
        }}
      />
    </View>
  )
}

/** A circular arrow suggestion: a ring with a gap and a head. @experimental */
export function IconSpeed(props: IconProps) {
  const { size, color } = use(props)
  const stroke = Math.max(1.4, size * 0.09)
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <View
        style={{
          width: size * 0.8,
          height: size * 0.8,
          borderRadius: size * 0.4,
          borderWidth: stroke,
          borderColor: color,
          borderTopColor: 'transparent',
        }}
      />
      {/* The needle, which is what makes it a gauge rather than a spinner. */}
      <View
        style={{
          position: 'absolute',
          width: stroke,
          height: size * 0.3,
          backgroundColor: color,
          transform: [{ translateY: -size * 0.08 }, { rotate: '35deg' }],
        }}
      />
    </View>
  )
}

/**
 * The rate dial, at a given needle angle.
 *
 * One body for all three rate icons, so they cannot drift into three unrelated
 * drawings. A rate *is* a position on a dial, which is why the family shares a
 * gauge and differs only in where the needle points: the three read as one
 * control group with three settings, rather than three separate ideas.
 *
 * The angles are wide (±52°) on purpose. At 20 dp inside a 44 dp square a
 * subtle rotation is indistinguishable, and an icon set whose members differ
 * only under inspection is a set of identical icons as far as a glance is
 * concerned — which is the state this replaces.
 *
 * The label beneath still carries the exact value. The icon's job is to make
 * the row scannable and say "speed"; `0.5×` says how much.
 */
function RateDial(props: IconProps & { angle: string; ticks: number }) {
  const { size, color } = use(props)
  const stroke = Math.max(1.4, size * 0.09)
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      {/* The arc: a ring with its lower third removed, so it reads as a gauge. */}
      <View
        style={{
          width: size * 0.82,
          height: size * 0.82,
          borderRadius: size * 0.41,
          borderWidth: stroke,
          borderColor: color,
          borderBottomColor: 'transparent',
        }}
      />
      {/* Graduations, so the needle has something to point *at*. */}
      {Array.from({ length: props.ticks }, (_, index) => (
        <View
          key={index}
          style={{
            position: 'absolute',
            width: Math.max(1, stroke * 0.7),
            height: size * 0.12,
            backgroundColor: color,
            opacity: 0.45,
            transform: [
              { rotate: `${-52 + index * (104 / Math.max(1, props.ticks - 1))}deg` },
              { translateY: -size * 0.31 },
            ],
          }}
        />
      ))}
      <View
        style={{
          position: 'absolute',
          width: stroke,
          height: size * 0.34,
          borderRadius: stroke,
          backgroundColor: color,
          transform: [{ rotate: props.angle }, { translateY: -size * 0.12 }],
        }}
      />
    </View>
  )
}

/** Half speed: the needle low and left. @experimental */
export function IconRateSlow(props: IconProps) {
  return <RateDial {...props} angle="-52deg" ticks={3} />
}

/** Unity: the needle upright. @experimental */
export function IconRateNormal(props: IconProps) {
  return <RateDial {...props} angle="0deg" ticks={3} />
}

/** Double speed: the needle high and right. @experimental */
export function IconRateFast(props: IconProps) {
  return <RateDial {...props} angle="52deg" ticks={3} />
}

/** Two halves parting. Split. @experimental */
export function IconSplit(props: IconProps) {
  const { size, color } = use(props)
  const stroke = Math.max(1.4, size * 0.09)
  const half = size * 0.36
  return (
    <View style={{ width: size, height: size, justifyContent: 'center' }}>
      <View style={{ position: 'absolute', left: 0, width: half, height: size * 0.62, borderRadius: 2, borderWidth: stroke, borderColor: color, top: (size - size * 0.62) / 2 }} />
      <View style={{ position: 'absolute', right: 0, width: half, height: size * 0.62, borderRadius: 2, borderWidth: stroke, borderColor: color, top: (size - size * 0.62) / 2 }} />
      <View style={{ position: 'absolute', left: (size - stroke) / 2, width: stroke, height: size, backgroundColor: color }} />
    </View>
  )
}

/** Two arrows, one each way. Reorder. @experimental */
export function IconReorder(props: IconProps) {
  const { size, color } = use(props)
  const bar = Math.max(1.4, size * 0.09)
  return (
    <View style={{ width: size, height: size, justifyContent: 'space-evenly' }}>
      {[0, 1].map((row) => (
        <View key={row} style={{ height: size * 0.3, justifyContent: 'center' }}>
          <View style={{ width: size, height: bar, backgroundColor: color }} />
          <View
            style={{
              position: 'absolute',
              [row === 0 ? 'right' : 'left']: 0,
              width: size * 0.26,
              height: size * 0.26,
              borderTopWidth: bar,
              borderRightWidth: bar,
              borderColor: color,
              transform: [{ rotate: row === 0 ? '45deg' : '-135deg' }],
            }}
          />
        </View>
      ))}
    </View>
  )
}

/** A duplicate: two offset outlines. @experimental */
export function IconDuplicate(props: IconProps) {
  const { size, color } = use(props)
  const stroke = Math.max(1.2, size * 0.075)
  const box = size * 0.68
  return (
    <View style={{ width: size, height: size }}>
      <View style={{ position: 'absolute', left: 0, top: 0, width: box, height: box, borderRadius: 3, borderWidth: stroke, borderColor: color, opacity: 0.55 }} />
      <View style={{ position: 'absolute', right: 0, bottom: 0, width: box, height: box, borderRadius: 3, borderWidth: stroke, borderColor: color }} />
    </View>
  )
}

/** A bin. Delete. @experimental */
export function IconDelete(props: IconProps) {
  const { size, color } = use(props)
  const stroke = Math.max(1.2, size * 0.075)
  return (
    <View style={{ width: size, height: size, alignItems: 'center' }}>
      <View style={{ width: size * 0.44, height: stroke, backgroundColor: color, marginTop: size * 0.08 }} />
      <View style={{ width: size * 0.82, height: stroke, backgroundColor: color, marginTop: stroke }} />
      <View
        style={{
          width: size * 0.62,
          height: size * 0.6,
          borderLeftWidth: stroke,
          borderRightWidth: stroke,
          borderBottomWidth: stroke,
          borderColor: color,
          borderBottomLeftRadius: 3,
          borderBottomRightRadius: 3,
          marginTop: stroke,
        }}
      />
    </View>
  )
}

/** A tick. Confirm, done. @experimental */
export function IconCheck(props: IconProps) {
  const { size, color } = use(props)
  const stroke = Math.max(1.6, size * 0.1)
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <View
        style={{
          width: size * 0.34,
          height: size * 0.62,
          borderRightWidth: stroke,
          borderBottomWidth: stroke,
          borderColor: color,
          transform: [{ rotate: '45deg' }, { translateY: -size * 0.06 }],
        }}
      />
    </View>
  )
}

/** A cross. Close, cancel. @experimental */
export function IconClose(props: IconProps) {
  const { size, color } = use(props)
  const bar = Math.max(1.6, size * 0.1)
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      {['45deg', '-45deg'].map((angle) => (
        <View
          key={angle}
          style={{
            position: 'absolute',
            width: size,
            height: bar,
            backgroundColor: color,
            transform: [{ rotate: angle }],
          }}
        />
      ))}
    </View>
  )
}

/** A right chevron. Advance. @experimental */
export function IconChevronRight(props: IconProps) {
  const { size, color } = use(props)
  const stroke = Math.max(1.6, size * 0.1)
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <View
        style={{
          width: size * 0.44,
          height: size * 0.44,
          borderTopWidth: stroke,
          borderRightWidth: stroke,
          borderColor: color,
          transform: [{ rotate: '45deg' }, { translateX: -size * 0.06 }],
        }}
      />
    </View>
  )
}

/** Play. @experimental */
export function IconPlay(props: IconProps) {
  const { size, color } = use(props)
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <View
        style={{
          width: 0,
          height: 0,
          borderTopWidth: size * 0.34,
          borderBottomWidth: size * 0.34,
          borderLeftWidth: size * 0.58,
          borderTopColor: 'transparent',
          borderBottomColor: 'transparent',
          borderLeftColor: color,
          marginLeft: size * 0.12,
        }}
      />
    </View>
  )
}

/** Pause. @experimental */
export function IconPause(props: IconProps) {
  const { size, color } = use(props)
  const bar = size * 0.24
  return (
    <View
      style={{
        width: size,
        height: size,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: size * 0.16,
      }}
    >
      <View style={{ width: bar, height: size * 0.7, backgroundColor: color, borderRadius: 1 }} />
      <View style={{ width: bar, height: size * 0.7, backgroundColor: color, borderRadius: 1 }} />
    </View>
  )
}

/** An anticlockwise arrow. Undo. @experimental */
export function IconUndo(props: IconProps) {
  return <Rotational {...props} mirrored={false} />
}

/** A clockwise arrow. Redo. @experimental */
export function IconRedo(props: IconProps) {
  return <Rotational {...props} mirrored />
}

/** The shared body of undo and redo, so the pair cannot drift apart. */
function Rotational(props: IconProps & { mirrored: boolean }) {
  const { size, color } = use(props)
  const stroke = Math.max(1.4, size * 0.09)
  return (
    <View
      style={{
        width: size,
        height: size,
        alignItems: 'center',
        justifyContent: 'center',
        transform: props.mirrored ? [{ scaleX: -1 }] : undefined,
      }}
    >
      <View
        style={{
          width: size * 0.76,
          height: size * 0.76,
          borderRadius: size * 0.38,
          borderWidth: stroke,
          borderColor: color,
          borderTopColor: 'transparent',
          transform: [{ rotate: '-45deg' }],
        }}
      />
      <View
        style={{
          position: 'absolute',
          left: size * 0.08,
          top: size * 0.06,
          width: size * 0.26,
          height: size * 0.26,
          borderLeftWidth: stroke,
          borderTopWidth: stroke,
          borderColor: color,
        }}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  centred: { position: 'absolute' },
})
