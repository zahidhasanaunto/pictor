import {
  MAX_TEXT_SIZE,
  MIN_TEXT_SIZE,
  fontChoices,
  useEditor,
  useEditorStore,
  type TextLayerData,
} from '@pictor-sdk/core'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  BackHandler,
  Keyboard,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
  type TextInputSelectionChangeEventData,
  type TextLayoutEventData,
  type TextStyle,
  type NativeSyntheticEvent,
} from 'react-native'
import { Slider } from '../components/Slider'
import { useTheme } from '../theme'
import { useRenderer } from '@pictor-sdk/skia'
import {
  composerCaretBox,
  composerInputBox,
  composerInputOpacity,
  composerInsets,
  HIDDEN_KEYBOARD,
  sameCaretLine,
  type CanvasRect,
  type CaretLine,
  type ComposerInsets,
} from './keyboardLayout'
import { pressMoved } from './tapGesture'
import { useTextSession, type TextSessionController } from './useTextSession'

const SWATCHES = ['#ffffff', '#000000', '#ed4956', '#ffe25c', '#78de85', '#4dc4ff', '#a15fed']
const ALIGNS = ['left', 'center', 'right'] as const
const ALIGN_GLYPH = { left: '⇤', center: '☰', right: '⇥' } as const
const FILL_MODES = [undefined, 'solid', 'perLine'] as const
/** Normalized stroke widths: off, hairline, bold. All fractions of doc width. */
const STROKE_WIDTHS = [undefined, 0.002, 0.005] as const
/** Normalized shadow presets: off, soft, hard. */
const SHADOWS = [
  undefined,
  { color: '#000000', blur: 0.012, dx: 0.002, dy: 0.004 },
  { color: '#000000', blur: 0.002, dx: 0.006, dy: 0.008 },
] as const

/**
 * Props a text composer receives.
 *
 * The default composer is built on exactly this, so a replacement has
 * everything the built-in one had — no privileged access to reach for.
 *
 * @experimental
 */
export interface TextComposerProps {
  /** The live session: layer, value, style commands, Done and Cancel. */
  session: TextSessionController
  /** Where the controls should sit, given the keyboard. */
  insets: ComposerInsets
  /** Finish and keep the text. */
  onDone(): void
  /** Abandon, restoring the document. */
  onCancel(): void
  /**
   * The canvas rectangle in this composer's coordinates, when the host draws a
   * cover canvas. Omitted, the composer assumes a centred contain fit.
   */
  canvas?: CanvasRect
}

/**
 * The full-screen Story text composer.
 *
 * An absolute overlay above the canvas. The canvas keeps rendering the layer
 * being typed — there is no second text renderer and no editing chrome inside
 * `renderDocument` — so what is on screen while composing is what exports.
 *
 * The `TextInput` itself is invisible and stretched over the canvas: it owns
 * focus and the IME, while the *visible* text is the real Skia layer
 * underneath. On Android the platform paints composing glyphs black regardless
 * of the input's colour, so the input is fully hidden and a caret is drawn at
 * the measured selection instead. That is what keeps preview and export
 * identical without giving up text editing.
 *
 * @experimental
 */
export function TextComposer({ session, insets, onDone, onCancel, canvas }: TextComposerProps) {
  const theme = useTheme()
  const store = useEditorStore()
  const { document } = useEditor()
  // Measured rather than taken from `useCanvasMetrics`: that context belongs to
  // EditorCanvas's children, and the composer is its sibling.
  const [container, setContainer] = useState({ width: 0, height: 0 })
  const renderer = useRenderer()
  const input = useRef<TextInput>(null)
  const [selectionRange, setSelectionRange] = useState<{ start: number; end: number } | undefined>(
    undefined,
  )
  const [focused, setFocused] = useState(false)
  const [caretLine, setCaretLine] = useState<CaretLine | null>(null)

  const data = session.data
  const span = session.span

  /*
    The drawn text box, republished by the renderer after every scene.

    It lives outside React, so a subscription is how a new measurement reaches
    the layout — reading it during render would pin the box to whatever was
    measured when the composer mounted, which for a layer created a frame ago is
    nothing at all.
  */
  const layerId = session.layer?.id
  const [measured, setMeasured] = useState<{ width: number; height: number } | null>(null)
  useEffect(() => {
    if (!layerId) {
      setMeasured(null)
      return
    }
    const refresh = () => {
      const next = renderer.textMeasures.get(layerId) ?? null
      setMeasured((previous) =>
        previous && next && previous.width === next.width && previous.height === next.height
          ? previous
          : next,
      )
    }
    const unsubscribe = renderer.textMeasures.subscribe(refresh)
    refresh()
    return unsubscribe
  }, [renderer, layerId])

  /**
   * Lay the input out over the text it is editing.
   *
   * The visible glyphs are the Skia layer; this input is transparent and only
   * carries the caret, the selection handles and the IME. For the caret to land
   * where the user sees their text, the input's box has to be the *text's* box:
   * same font size in dp, same alignment, and the same height, sitting on the
   * layer's normalized centre. It will never be glyph-exact — Skia and the
   * platform measure differently — but it tracks closely enough to edit by.
   */
  const layout = useMemo(
    () =>
      composerInputBox({
        container,
        document: document.size,
        fontSize: span?.fontSize ?? 0.08,
        lineHeight: span?.lineHeight ?? 1.2,
        centerY: session.layer?.transform.y ?? 0.42,
        measured,
        lines: session.value.split('\n').length,
        ...(canvas ? { canvas } : {}),
      }),
    [
      container,
      document.size,
      span?.fontSize,
      span?.lineHeight,
      session.layer?.transform.y,
      session.value,
      measured,
      canvas,
    ],
  )
  const fonts = useMemo(() => fontChoices(store.registry.fonts), [store.registry.fonts])

  // Focus once the overlay is up. A frame's delay lets the mount settle so the
  // keyboard animates in rather than appearing half-drawn.
  useEffect(() => {
    const handle = setTimeout(() => {
      input.current?.focus()
      // Opening an existing layer should put the caret after its text, not at
      // the start, which is what an untouched native input defaults to.
      if (session.kind === 'existing' && session.value.length > 0) {
        const end = session.value.length
        setSelectionRange({ start: end, end })
        input.current?.setNativeProps({ selection: { start: end, end } })
      }
    }, 50)
    return () => clearTimeout(handle)
    // Once, when the session opens; later value changes come from typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const onSelectionChange = useCallback(
    (event: NativeSyntheticEvent<TextInputSelectionChangeEventData>) => {
      const next = event.nativeEvent.selection
      setSelectionRange((previous) =>
        previous && previous.start === next.start && previous.end === next.end
          ? previous
          : next,
      )
    },
    [],
  )

  const caretAt = selectionRange?.end ?? session.value.length
  const caretSource = session.value.slice(0, Math.max(0, caretAt))

  /*
    Measure where the caret belongs.

    The hidden input cannot draw its own caret on Android without also drawing
    its glyphs, so the visible caret is an overlay. A second, fully transparent
    Text holds everything before the selection with the same font, size, width
    and alignment as the input. React Native reports the laid-out lines; the end
    of the last one is the caret position. This tracks wrapping and every
    alignment because the platform is doing the layout, not an estimate here.
  */
  const onCaretLayout = useCallback((event: NativeSyntheticEvent<TextLayoutEventData>) => {
    const lines = event.nativeEvent.lines
    const last = lines[lines.length - 1]
    const next = last
      ? { x: last.x, y: last.y, width: last.width, height: last.height }
      : null
    /*
      Layout events can fire again after the state update they cause. Returning
      the previous object for an unchanged measurement lets React bail out;
      always allocating a new one re-rendered the composer from inside its own
      layout pass and reached "Maximum update depth exceeded" after a size
      change.
    */
    setCaretLine((previous) => (sameCaretLine(previous, next) ? previous : next))
  }, [])

  const caret = composerCaretBox(layout, caretLine)
  const letterSpacing =
    span?.letterSpacing && span.fontSize > 0
      ? (span.letterSpacing * layout.fontSize) / span.fontSize
      : undefined

  /**
   * Apply a style without disturbing the caret.
   *
   * Style controls are outside the input, so tapping one would ordinarily blur
   * it and collapse the selection. Re-focusing and restoring the range keeps
   * the user where they were — the difference between styling a selection and
   * losing it.
   */
  const keepFocus = useCallback(
    (apply: () => void) => {
      apply()
      if (!input.current?.isFocused()) input.current?.focus()
      if (selectionRange) {
        const range = selectionRange
        requestAnimationFrame(() => input.current?.setNativeProps({ selection: range }))
      }
    },
    [selectionRange],
  )

  const cycleAlign = () => {
    if (!data) return
    const next = ALIGNS[(ALIGNS.indexOf(data.align) + 1) % ALIGNS.length]!
    keepFocus(() => session.styleText({ align: next }))
  }

  const cycleFill = () => {
    if (!data || !span) return
    const index = FILL_MODES.indexOf(data.fill?.mode as (typeof FILL_MODES)[number])
    const next = FILL_MODES[(index + 1) % FILL_MODES.length]
    keepFocus(() =>
      session.styleText({
        fill: next
          ? {
              color: span.color === '#000000' ? '#ffffff' : '#000000',
              radius: 0.012,
              padding: 0.012,
              mode: next,
            }
          : undefined,
      }),
    )
  }

  /**
   * Cycle the outline. Widths are normalized fractions of document width, like
   * every other length in the document, so they scale with the export.
   */
  const cycleStroke = () => {
    if (!data || !span) return
    const current = data.stroke?.width
    const index = STROKE_WIDTHS.findIndex((w) => w === current)
    const next = STROKE_WIDTHS[(index + 1) % STROKE_WIDTHS.length]
    keepFocus(() =>
      session.styleText({
        stroke: next
          ? { color: span.color === '#000000' ? '#ffffff' : '#000000', width: next }
          : undefined,
      }),
    )
  }

  /** Cycle the drop shadow: off, soft, hard. */
  const cycleShadow = () => {
    if (!data) return
    const current = data.shadow
    const index = current
      ? SHADOWS.findIndex((s) => s && current && s.blur === current.blur && s.dx === current.dx)
      : 0
    const next = SHADOWS[(index + 1) % SHADOWS.length]
    keepFocus(() => session.styleText({ shadow: next ? { ...next } : undefined }))
  }

  // Hardware back dismisses the keyboard first, and only closes the session on
  // a second press — so a stray back does not discard what was typed.
  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (Keyboard.isVisible?.() ?? insets.keyboardVisible) {
        Keyboard.dismiss()
        return true
      }
      onCancel()
      return true
    })
    return () => subscription.remove()
  }, [onCancel, insets.keyboardVisible])

  /*
    A tap, with the movement measured ourselves.

    Pressable alone can report a press after a short move, and the canvas is
    exactly where a person drags. The touch-down point is kept and the release
    point compared: past eight points this was a drag, so it does not finish the
    session.
  */
  const tapStart = useRef<{ x: number; y: number } | null>(null)

  const controlRow = {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: theme.spacing.sm,
    paddingHorizontal: theme.spacing.md,
  }

  return (
    <View
      style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }}
      onLayout={(event) => {
        const { width, height } = event.nativeEvent.layout
        setContainer((current) =>
          current.width === width && current.height === height ? current : { width, height },
        )
      }}
    >
      {/* Subdues the canvas so the text being typed reads clearly. Preview-only
          React Native UI — never part of renderDocument, so it cannot export. */}
      <View
        pointerEvents="none"
        style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, backgroundColor: '#00000055' }}
      />

      {/*
        Empty canvas finishes editing.

        The input and the controls are later siblings, so they sit above this
        and still receive their own touches. A measured drag leaves the session open.
      */}
      <Pressable
        accessible
        collapsable={false}
        accessibilityRole="button"
        accessibilityLabel="Finish editing text"
        onAccessibilityTap={onDone}
        onPressIn={(event) => {
          tapStart.current = {
            x: event.nativeEvent.pageX,
            y: event.nativeEvent.pageY,
          }
        }}
        onPress={(event) => {
          const start = tapStart.current
          const end = { x: event.nativeEvent.pageX, y: event.nativeEvent.pageY }
          if (!pressMoved(start, end)) onDone()
        }}
        style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }}
      />

      {/*
        Caret measurement. Transparent and non-interactive; it never exports
        and never duplicates a glyph, because it is painted at zero opacity.
      */}
      <Text
        key={`${caretSource}:${caretAt}`}
        accessible={false}
        importantForAccessibility="no-hide-descendants"
        pointerEvents="none"
        onTextLayout={onCaretLayout}
        style={{
          position: 'absolute',
          left: layout.left,
          width: layout.width,
          top: layout.top,
          height: layout.height,
          opacity: 0,
          fontSize: layout.fontSize,
          lineHeight: layout.lineHeight,
          fontFamily: span?.fontFamily,
          fontWeight: span?.fontWeight
            ? (`${span.fontWeight}` as TextStyle['fontWeight'])
            : undefined,
          letterSpacing,
          textAlign: data?.align ?? 'center',
          padding: 0,
        }}
      >
        {`${caretSource}\u200B`}
      </Text>

      {/* The editing surface. Its glyphs are hidden on Android because the IME
          paints composing text black regardless of colour; the Skia layer is
          the only visible copy. It still owns focus, selection and the IME. */}
      <TextInput
        ref={input}
        value={session.value}
        onChangeText={session.setValue}
        onSelectionChange={onSelectionChange}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        multiline
        // Enter inserts a newline. Without this, a submit blurs the input and
        // the session ends on the first line break the user types.
        submitBehavior="newline"
        // Android draws IME composing text itself, ignoring the transparent
        // colour below, which ghosts the input's glyphs beside the Skia ones.
        // Correction, spell-check and autofill are off to keep the composing
        // region as small as possible.
        //
        // DECISION: `keyboardType="visible-password"` suppresses composing
        // entirely and removes the ghost completely — but it also strips the
        // emoji key and language switching from the keyboard, which this
        // milestone needs for emoji and Bengali. A faint composing underline on
        // the word being typed is the better trade.
        autoCorrect={false}
        spellCheck={false}
        autoComplete="off"
        importantForAutofill="no"
        accessibilityLabel="Story text"
        placeholder=""
        style={{
          position: 'absolute',
          left: layout.left,
          width: layout.width,
          top: layout.top,
          height: layout.height,
          // Fully transparent glyphs. The Skia layer is what the user reads;
          // drawing the same text twice would double it on screen. Written as
          // rgba rather than the 'transparent' keyword because the keyword is
          // not reliably honoured for TextInput colour on Android.
          color: 'rgba(0,0,0,0)',
          opacity: composerInputOpacity(Platform.OS),
          fontSize: layout.fontSize,
          lineHeight: layout.lineHeight,
          textAlign: data?.align ?? 'center',
          ...(Platform.OS === 'ios' ? {} : { textAlignVertical: 'center' as const }),
          padding: 0,
        }}
        // The caret and the selection highlight must stay visible even though
        // the glyphs are not.
        selectionColor={theme.colors.accent}
        cursorColor={theme.colors.accent}
      />

      {/* Android hides the native caret with the input, so draw the replacement
          at the measured end of the text before the selection. Preview-only; it
          is not inside renderDocument. */}
      {focused && caret ? (
        <View
          pointerEvents="none"
          accessible={false}
          style={{
            position: 'absolute',
            left: caret.left,
            top: caret.top,
            width: caret.width,
            height: caret.height,
            borderRadius: caret.width / 2,
            backgroundColor: theme.colors.accent,
          }}
        />
      ) : null}

      {/* Top bar: Cancel / Done, below the status bar and any notch. */}
      <View
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          top: insets.top,
          height: 56,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          paddingHorizontal: theme.spacing.lg,
        }}
      >
        <Pressable accessibilityRole="button" accessibilityLabel="Cancel text" onPress={onCancel}>
          <Text style={{ color: theme.colors.text, fontSize: theme.font.size }}>Cancel</Text>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="Done editing text" onPress={onDone}>
          <Text
            style={{
              color: theme.colors.accent,
              fontSize: theme.font.size,
              fontWeight: theme.font.weight,
            }}
          >
            Done
          </Text>
        </Pressable>
      </View>

      {/* Controls ride the keyboard. The canvas never moves. */}
      <View
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          bottom: insets.bottom,
          paddingVertical: theme.spacing.sm,
          gap: theme.spacing.sm,
          backgroundColor: '#00000066',
        }}
      >
        <View style={controlRow}>
          <Text
            style={{ color: theme.colors.textMuted, fontSize: theme.font.sizeSm, width: 34 }}
            accessibilityLabel="Text size"
          >
            Aa
          </Text>
          <View style={{ flex: 1 }}>
            <Slider
              value={span?.fontSize ?? MIN_TEXT_SIZE}
              min={MIN_TEXT_SIZE}
              max={MAX_TEXT_SIZE}
              centered={false}
              onChange={(size) => session.setSize(size)}
            />
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Alignment ${data?.align ?? 'center'}`}
            onPress={cycleAlign}
            style={{ padding: theme.spacing.sm }}
          >
            <Text style={{ color: theme.colors.text, fontWeight: theme.font.weight }}>
              {ALIGN_GLYPH[data?.align ?? 'center']}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Text background"
            accessibilityState={{ selected: Boolean(data?.fill) }}
            onPress={cycleFill}
            style={{ padding: theme.spacing.sm }}
          >
            <Text
              style={{
                color: data?.fill ? theme.colors.accent : theme.colors.text,
                fontWeight: theme.font.weight,
              }}
            >
              {data?.fill?.mode === 'perLine' ? 'A⃞⃞' : 'A⃞'}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Text outline"
            accessibilityState={{ selected: Boolean(data?.stroke) }}
            onPress={cycleStroke}
            style={{ padding: theme.spacing.sm }}
          >
            <Text
              style={{
                color: data?.stroke ? theme.colors.accent : theme.colors.text,
                fontWeight: theme.font.weight,
              }}
            >
              Ⓐ
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Text shadow"
            accessibilityState={{ selected: Boolean(data?.shadow) }}
            onPress={cycleShadow}
            style={{ padding: theme.spacing.sm }}
          >
            <Text
              style={{
                color: data?.shadow ? theme.colors.accent : theme.colors.text,
                fontWeight: theme.font.weight,
              }}
            >
              A˙
            </Text>
          </Pressable>
        </View>

        <ScrollView
          horizontal
          keyboardShouldPersistTaps="always"
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ gap: theme.spacing.sm, paddingHorizontal: theme.spacing.md, alignItems: 'center' }}
          style={{ flexGrow: 0 }}
        >
          {fonts.map((font) => (
            <Pressable
              key={font.family}
              accessibilityRole="button"
              accessibilityLabel={`Font ${font.label}`}
              accessibilityState={{ selected: span?.fontFamily === font.family }}
              onPress={() => keepFocus(() => session.styleSpan({ fontFamily: font.family }))}
              style={{
                paddingHorizontal: theme.spacing.md,
                paddingVertical: theme.spacing.xs,
                borderRadius: theme.radii.md,
                backgroundColor:
                  span?.fontFamily === font.family ? theme.colors.surface : 'transparent',
                borderWidth: 1,
                borderColor:
                  span?.fontFamily === font.family ? theme.colors.accent : theme.colors.track,
              }}
            >
              <Text style={{ color: theme.colors.text, fontSize: theme.font.sizeSm }}>
                {font.label}
              </Text>
            </Pressable>
          ))}
        </ScrollView>

        <ScrollView
          horizontal
          keyboardShouldPersistTaps="always"
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ gap: theme.spacing.sm, paddingHorizontal: theme.spacing.md, alignItems: 'center' }}
          style={{ flexGrow: 0 }}
        >
          {SWATCHES.map((color) => (
            <Pressable
              key={color}
              accessibilityRole="button"
              accessibilityLabel={`Text colour ${color}`}
              accessibilityState={{ selected: span?.color === color }}
              onPress={() => keepFocus(() => session.styleSpan({ color }))}
              style={{
                width: 28,
                height: 28,
                borderRadius: 14,
                backgroundColor: color,
                borderWidth: span?.color === color ? 3 : 1,
                borderColor: span?.color === color ? theme.colors.accent : theme.colors.track,
              }}
            />
          ))}
        </ScrollView>
      </View>
    </View>
  )
}

/**
 * Mounts a text session and the composer for it, and keeps the keyboard inset
 * up to date. This is what `<Editor>` renders while the text tool is active.
 *
 * @experimental
 */
export function TextComposerHost({
  Composer = TextComposer,
  safeArea,
  canvas,
}: {
  /** Replace the default composer without replacing the canvas or editor. */
  Composer?: React.ComponentType<TextComposerProps>
  /**
   * The app's safe-area insets, in dp.
   *
   * Supplied by the host because reading them needs a dependency this package
   * does not take. Omit it and the composer draws exactly where it always did:
   * its bar at the very top, which on a device with a notch means under one.
   */
  safeArea?: { top?: number; bottom?: number }
  /** The canvas rectangle, for a host that draws a cover canvas. */
  canvas?: CanvasRect
}) {
  const { setActiveTool } = useEditor()
  const session = useTextSession()
  const [frame, setFrame] = useState(HIDDEN_KEYBOARD)

  // A monotonic token so a keyboard event that arrives after this session has
  // closed cannot resize a later one.
  const token = useRef(0)
  useEffect(() => {
    token.current += 1
    const mine = token.current
    const show = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow',
      (event) => {
        if (mine !== token.current) return
        setFrame({ height: event.endCoordinates?.height ?? 0, duration: event.duration })
      },
    )
    const hide = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide',
      (event) => {
        if (mine !== token.current) return
        setFrame({ height: 0, duration: event?.duration })
      },
    )
    return () => {
      token.current += 1
      show.remove()
      hide.remove()
    }
  }, [])

  const insets = useMemo(
    () => composerInsets(frame, safeArea?.bottom ?? 0, safeArea?.top ?? 0),
    [frame, safeArea?.bottom, safeArea?.top],
  )

  const finish = useCallback(
    (commit: boolean) => {
      if (commit) session.commit()
      else session.cancel()
      Keyboard.dismiss()
      setActiveTool(null)
    },
    [session, setActiveTool],
  )

  return (
    <Composer
      session={session}
      insets={insets}
      onDone={() => finish(true)}
      onCancel={() => finish(false)}
      {...(canvas ? { canvas } : {})}
    />
  )
}

/** Narrow re-export so the composer's data type is reachable without deep imports. */
export type { TextLayerData }
