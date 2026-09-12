import React, { useEffect, useRef } from 'react'
import {
  AccessibilityInfo,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  findNodeHandle,
  type ReturnKeyTypeOptions,
} from 'react-native'
import { TYPE } from './tokens'
import { createModalFocusCoordinator } from './modalFocus'
import type { TimelineTheme } from './components'

/**
 * The text editing sheet: everything local, one command on Save.
 *
 * ## Presentational on purpose
 *
 * It holds no draft, no catalog and no store. The host owns those — built once
 * and injected — and this renders what it is given and reports what was
 * pressed. That is what keeps `@pictor-sdk/video-ui` free of a dependency on
 * `@pictor-sdk/video-text`, and it is also what makes the sheet testable without
 * fonts, a renderer or a device.
 *
 * ## Dismissal never edits
 *
 * Back, the scrim and the Cancel button all take the same path, and that path
 * reports a cancellation. There is no branch in which closing the sheet commits
 * anything, because the cheapest way to guarantee "Cancel changes nothing" is
 * for cancel to have no way to change anything.
 *
 * ## A font arriving does not close it
 *
 * The catalog moving while someone is typing re-renders the sheet and may
 * enable Save. It must not dismiss, reset the field, or move the cursor — the
 * person is mid-sentence and the font finishing loading is not their doing.
 *
 * @experimental
 */

/** A face as the sheet needs to show it. @experimental */
export interface TextSheetFace {
  id: string
  label: string
  /** `ready`, `pending` or `missing` — shown, never silently corrected. */
  status: string
}

/** @experimental */
export interface VideoTextSheetProps {
  visible: boolean
  theme: TimelineTheme
  /** `true` when editing an existing overlay, `false` when creating one. */
  editing: boolean

  text: string
  faces: readonly TextSheetFace[]
  selectedFaceId: string
  fontSize: number
  color: string
  align: 'left' | 'center' | 'right'
  maxWidth: number
  hasFill: boolean
  hasStroke: boolean
  hasShadow: boolean

  /** Why Save is unavailable, already phrased for a person, or `null`. */
  blockedReason: string | null
  canSave: boolean

  onChangeText(text: string): void
  onSelectFace(faceId: string): void
  onChangeSize(fontSize: number): void
  onChangeColor(color: string): void
  onChangeAlign(align: 'left' | 'center' | 'right'): void
  onChangeMaxWidth(maxWidth: number): void
  onToggleFill(on: boolean): void
  onToggleStroke(on: boolean): void
  onToggleShadow(on: boolean): void

  onSave(): void
  /** Cancel, Back and the scrim all arrive here. */
  onCancel(): void

  /** Focused after dismissal — the control that opened this, or the overlay. */
  returnFocusRef?: React.RefObject<unknown>

  colorChoices?: readonly string[]
  sizeChoices?: readonly number[]
}

const COLORS = ['#ffffff', '#000000', '#ff3b30', '#ffcc00', '#34c759', '#0a84ff']
const SIZES = [0.05, 0.08, 0.12, 0.18]
const RETURN_KEY: ReturnKeyTypeOptions = 'done'
/** The only focus target this sheet has. */
const INPUT_KEY = 'text-content'

/** @experimental */
export function VideoTextSheet(props: VideoTextSheetProps) {
  const { theme, visible } = props
  const inputRef = useRef<TextInput | null>(null)

  /**
   * Focus when the modal window exists *and* the field is laid out.
   *
   * `visible` turning true only means the element was rendered. On Android the
   * modal is a separate window that slides in, and it cannot take focus until
   * that window is attached — a `focus()` fired from the render effect is
   * silently dropped, leaving the sheet open with no cursor and no keyboard,
   * which reads as "the sheet is broken".
   *
   * A timeout would be a guess about a device, wrong on both ends and silent
   * when it loses. The coordinator waits for the two facts instead: `onShow`
   * from the window, `onLayout` from the input, in whichever order they arrive,
   * and delivers once per opening.
   */
  const focusRef = useRef(
    createModalFocusCoordinator({ focus: () => inputRef.current?.focus() }),
  )

  useEffect(() => {
    const coordinator = focusRef.current
    if (visible) coordinator.open(INPUT_KEY)
    else coordinator.close()
  }, [visible])

  // Unmounting mid-animation must not fire a focus into a dead window.
  useEffect(() => {
    const coordinator = focusRef.current
    return () => coordinator.dispose()
  }, [])

  const dismiss = () => {
    /*
      One exit for every dismissal.

      Back, the scrim and Cancel all land here, so there is no path that closes
      the sheet and commits. Focus goes back to whatever opened it, because a
      modal that returns focus to the top of the screen loses a screen-reader
      user their place.
    */
    props.onCancel()
    const node = props.returnFocusRef?.current
    if (node) {
      const handle = findNodeHandle(node as never)
      if (handle !== null) {
        // Best effort: the caller may have unmounted the control it named.
        setTimeout(() => {
          try {
            AccessibilityInfo.setAccessibilityFocus(handle)
          } catch {
            /* the control went away; there is nothing better to focus */
          }
        }, 60)
      }
    }
  }

  const colors = props.colorChoices ?? COLORS
  const sizes = props.sizeChoices ?? SIZES

  return (
    <Modal
      visible={visible}
      animationType="slide"
      transparent
      onShow={() => focusRef.current.shown()}
      // Android's back gesture and button, routed to the same cancel.
      onRequestClose={dismiss}
    >
      <Pressable
        accessibilityLabel="Dismiss text editor"
        style={styles.scrim}
        onPress={dismiss}
      />
      <View style={[styles.sheet, { backgroundColor: theme.background }]}>
        <View style={styles.header}>
          <Pressable accessibilityRole="button" accessibilityLabel="Cancel" onPress={dismiss}>
            <Text style={[styles.action, { color: theme.text }]}>Cancel</Text>
          </Pressable>
          <Text style={[styles.title, { color: theme.text }]} accessibilityRole="header">
            {props.editing ? 'Edit text' : 'Add text'}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Save"
            accessibilityState={{ disabled: !props.canSave }}
            disabled={!props.canSave}
            onPress={props.canSave ? props.onSave : undefined}
          >
            <Text
              style={[
                styles.action,
                { color: props.canSave ? theme.clipSelected : theme.clipBorder },
              ]}
            >
              Save
            </Text>
          </Pressable>
        </View>

        <TextInput
          ref={inputRef}
          onLayout={() => focusRef.current.laidOut(INPUT_KEY)}
          accessibilityLabel="Text content"
          style={[styles.input, { color: theme.text, borderColor: theme.clipBorder }]}
          value={props.text}
          onChangeText={props.onChangeText}
          placeholder="Type something"
          placeholderTextColor={theme.clipBorder}
          multiline
          returnKeyType={RETURN_KEY}
          // The keyboard closing is not a dismissal: someone may be reaching
          // for the colour row.
          blurOnSubmit={false}
        />

        {props.blockedReason ? (
          <Text
            accessibilityLiveRegion="polite"
            accessibilityLabel={props.blockedReason}
            // The theme's accent, not a new colour: a sheet that invented one
            // would be the only place in the editor using it.
            style={[styles.blocked, { color: theme.clipSelected }]}
          >
            {props.blockedReason}
          </Text>
        ) : null}

        <ScrollView keyboardShouldPersistTaps="always" style={styles.rows}>
          <Row label="Font">
            {props.faces.map((face) => (
              <Chip
                key={face.id}
                theme={theme}
                selected={face.id === props.selectedFaceId}
                label={face.status === 'ready' ? face.label : `${face.label} · ${face.status}`}
                accessibilityLabel={`Font ${face.label}, ${face.status}`}
                onPress={() => props.onSelectFace(face.id)}
              />
            ))}
          </Row>

          <Row label="Size">
            {sizes.map((size) => (
              <Chip
                key={size}
                theme={theme}
                selected={Math.abs(size - props.fontSize) < 1e-6}
                label={`${Math.round(size * 100)}`}
                accessibilityLabel={`Size ${Math.round(size * 100)}`}
                onPress={() => props.onChangeSize(size)}
              />
            ))}
          </Row>

          <Row label="Colour">
            {colors.map((color) => (
              <Pressable
                key={color}
                accessibilityRole="button"
                accessibilityLabel={`Colour ${color}`}
                accessibilityState={{ selected: color === props.color }}
                onPress={() => props.onChangeColor(color)}
                style={[
                  styles.swatch,
                  { backgroundColor: color },
                  color === props.color && { borderColor: theme.clipSelected, borderWidth: 2 },
                ]}
              />
            ))}
          </Row>

          <Row label="Align">
            {(['left', 'center', 'right'] as const).map((align) => (
              <Chip
                key={align}
                theme={theme}
                selected={align === props.align}
                label={align}
                accessibilityLabel={`Align ${align}`}
                onPress={() => props.onChangeAlign(align)}
              />
            ))}
          </Row>

          <Row label="Width">
            {[0.5, 0.65, 0.8, 0.95].map((width) => (
              <Chip
                key={width}
                theme={theme}
                selected={Math.abs(width - props.maxWidth) < 1e-6}
                label={`${Math.round(width * 100)}%`}
                accessibilityLabel={`Width ${Math.round(width * 100)} percent`}
                onPress={() => props.onChangeMaxWidth(width)}
              />
            ))}
          </Row>

          <Row label="Style">
            <Chip
              theme={theme}
              selected={props.hasFill}
              label="Fill"
              accessibilityLabel="Fill"
              onPress={() => props.onToggleFill(!props.hasFill)}
            />
            <Chip
              theme={theme}
              selected={props.hasStroke}
              label="Stroke"
              accessibilityLabel="Stroke"
              onPress={() => props.onToggleStroke(!props.hasStroke)}
            />
            <Chip
              theme={theme}
              selected={props.hasShadow}
              label="Shadow"
              accessibilityLabel="Shadow"
              onPress={() => props.onToggleShadow(!props.hasShadow)}
            />
          </Row>
        </ScrollView>
      </View>
    </Modal>
  )
}

function Row(props: { label: string; children: React.ReactNode }) {
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{props.label}</Text>
      <ScrollView horizontal keyboardShouldPersistTaps="always" showsHorizontalScrollIndicator={false}>
        <View style={styles.rowItems}>{props.children}</View>
      </ScrollView>
    </View>
  )
}

function Chip(props: {
  theme: TimelineTheme
  label: string
  accessibilityLabel: string
  selected: boolean
  onPress(): void
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.accessibilityLabel}
      accessibilityState={{ selected: props.selected }}
      onPress={props.onPress}
      style={[
        styles.chip,
        {
          backgroundColor: props.selected ? props.theme.clipSelected : props.theme.clip,
          borderColor: props.theme.clipBorder,
        },
      ]}
    >
      <Text
        style={[
          styles.chipText,
          { color: props.selected ? props.theme.background : props.theme.text },
        ]}
      >
        {props.label}
      </Text>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  scrim: { ...StyleSheet.absoluteFillObject, backgroundColor: '#00000099' },
  sheet: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    maxHeight: '80%',
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    paddingBottom: 24,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  title: { ...TYPE.action },
  action: { ...TYPE.action, minWidth: 56 },
  input: {
    marginHorizontal: 16,
    minHeight: 72,
    borderWidth: 1,
    borderRadius: 8,
    padding: 12,
    ...TYPE.utility,
  },
  blocked: { marginHorizontal: 16, marginTop: 8, ...TYPE.label },
  rows: { marginTop: 12 },
  row: { paddingVertical: 6 },
  rowLabel: { ...TYPE.label, color: '#8e8e93', paddingHorizontal: 16, paddingBottom: 4 },
  rowItems: { flexDirection: 'row', paddingHorizontal: 12 },
  chip: {
    marginHorizontal: 4,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 14,
    borderWidth: 1,
  },
  chipText: { ...TYPE.label },
  swatch: { width: 32, height: 32, borderRadius: 16, marginHorizontal: 6, borderColor: 'transparent', borderWidth: 2 },
})
