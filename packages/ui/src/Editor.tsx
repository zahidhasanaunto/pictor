import {
  EditorProvider,
  selectionChromeEnabled,
  useEditor,
  type EditorPlugin,
  type EditorProfile,
  type EditorDocument,
  type ExportSpec,
  type Size,
} from '@pictor/core'
import { EditorCanvas } from '@pictor/skia'
import React, { useState, type ComponentType, type ReactNode } from 'react'
import { View } from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { DrawingSurface } from './gestures/DrawingSurface'
import { CropGestureSurface } from './gestures/CropGestureSurface'
import { CropGrid } from './gestures/CropGrid'
import { InteractionProvider, useInteractionState } from './gestures/interactionState'
import { LayerGestureSurface } from './gestures/LayerGestureSurface'
import { StoryMediaGestureSurface } from './gestures/StoryMediaGestureSurface'
import { resolveGestureSurface } from './gestures/routing'
import { InteractionGuides } from './gestures/InteractionGuides'
import { UiStateProvider, useUiState } from './uiState'
import { type StickerAsset } from './panels/StickerPanel'
import { ThemeContext, mergeTheme, useTheme, type PartialTheme } from './theme'
import { ToolPanelHost } from './ToolPanelHost'
import { TopBar, type TopBarProps } from './components/TopBar'
import { ToolRail } from './components/ToolRail'

/**
 * Every region of the default editor is a slot: pass your own component to
 * replace it, or null to remove it. All slots are built exclusively on the
 * public headless hooks — replacing one can never break the others.
 */
export interface EditorSlots {
  TopBar: ComponentType<TopBarProps> | null
  CanvasStage: ComponentType<CanvasStageProps> | null
  ToolRail: ComponentType | null
  ToolPanelHost: ComponentType | null
}

export interface CanvasStageProps {
  children?: ReactNode
  /** Reported when a layer's image source fails to load. */
  onError?: (error: unknown) => void
}

export function CanvasStage({ children, onError }: CanvasStageProps) {
  const { activeTool, profile } = useEditor()
  const { previews } = useInteractionState()
  const surface = resolveGestureSurface(activeTool)
  return (
    <EditorCanvas
      style={{ flex: 1 }}
      onError={onError}
      previewTransforms={previews}
      showSelectionChrome={selectionChromeEnabled(profile)}
    >
      {/* exactly one surface owns the canvas; precedence is resolveGestureSurface */}
      {surface === 'draw' ? (
        <DrawingSurface />
      ) : surface === 'crop' ? (
        <>
          <CropGestureSurface />
          <CropGrid />
        </>
      ) : surface === 'media' ? (
        <StoryMediaGestureSurface />
      ) : (
        <>
          <LayerGestureSurface />
          <InteractionGuides />
        </>
      )}
      {children}
    </EditorCanvas>
  )
}

export interface EditorProps {
  profile: EditorProfile
  plugins?: EditorPlugin[]
  /** Image source for a fresh document (or pass initialDocument). */
  source?: unknown
  intrinsic?: Size
  initialDocument?: EditorDocument
  onExport?: (bytes: Uint8Array) => void | Promise<void>
  onCancel?: () => void
  onError?: (error: unknown) => void
  exportSpec?: Partial<ExportSpec>
  slots?: Partial<EditorSlots>
  theme?: PartialTheme
  /** Host-supplied sticker catalog for the built-in sticker panel. */
  stickers?: StickerAsset[]
}

/** Merge slot overrides over the defaults. Pure — unit tested. */
export function mergeSlots(overrides?: Partial<EditorSlots>): EditorSlots {
  return {
    TopBar,
    CanvasStage,
    ToolRail,
    ToolPanelHost,
    ...overrides,
  }
}

function EditorBody({
  slots,
  onExport,
  onCancel,
  onError,
  exportSpec,
  stickers,
}: Pick<EditorProps, 'onExport' | 'onCancel' | 'onError' | 'exportSpec' | 'stickers'> & {
  slots: EditorSlots
}) {
  const { export: exportDoc, activeTool } = useEditor()
  const { layerDragActive } = useInteractionState()
  const [, setStickers] = useUiState<StickerAsset[]>('stickers', [])
  React.useEffect(() => {
    if (stickers) setStickers(stickers)
  }, [stickers, setStickers])
  const theme = useTheme()
  const [busy, setBusy] = useState(false)

  const handleNext = onExport
    ? async () => {
        setBusy(true)
        try {
          const bytes = await exportDoc(exportSpec)
          await onExport(bytes)
        } catch (error) {
          onError?.(error)
        } finally {
          setBusy(false)
        }
      }
    : undefined

  const { TopBar: Top, CanvasStage: Stage, ToolRail: Rail, ToolPanelHost: PanelHost } = slots
  // While a layer is being dragged the editing chrome gets out of the way, so
  // the canvas and the delete target are all that is on screen.
  //
  // It is hidden with opacity rather than unmounted on purpose: unmounting
  // would hand the freed space to the canvas, which resizes it mid-gesture and
  // moves the ground under the interaction. Keeping the boxes in the layout
  // holds the canvas metrics still for the whole drag.
  const chrome = !layerDragActive
  const hidden = { opacity: chrome ? 1 : 0 }
  const hits = chrome ? 'auto' : ('none' as const)
  return (
    // GestureDetector requires a GestureHandlerRootView ancestor; providing it
    // here means consumers never have to know (nesting under an app-level one
    // is harmless).
    <GestureHandlerRootView style={{ flex: 1 }}>
      <View style={{ flex: 1, backgroundColor: theme.colors.background }}>
        {Top ? (
          <View style={hidden} pointerEvents={hits}>
            <Top onCancel={onCancel} onNext={handleNext} busy={busy} />
          </View>
        ) : null}
        {Stage ? <Stage onError={onError} /> : null}
        {PanelHost ? (
          <View style={hidden} pointerEvents={hits}>
            <PanelHost />
          </View>
        ) : null}
        {Rail && !activeTool ? (
          <View style={hidden} pointerEvents={hits}>
            <Rail />
          </View>
        ) : null}
      </View>
    </GestureHandlerRootView>
  )
}

/**
 * The batteries-included editor. `<Editor profile={POST_PROFILE} … />` gives
 * the full IG-style flow; every part is replaceable via `slots`.
 */
export function Editor({
  profile,
  plugins,
  source,
  intrinsic,
  initialDocument,
  onExport,
  onCancel,
  onError,
  exportSpec,
  slots,
  theme,
  stickers,
}: EditorProps) {
  return (
    <EditorProvider
      profile={profile}
      plugins={plugins}
      source={source}
      intrinsic={intrinsic}
      initialDocument={initialDocument}
    >
      <ThemeContext.Provider value={mergeTheme(theme)}>
        <UiStateProvider>
          <InteractionProvider>
            <EditorBody
              slots={mergeSlots(slots)}
              onExport={onExport}
              onCancel={onCancel}
              onError={onError}
              exportSpec={exportSpec}
              stickers={stickers}
            />
          </InteractionProvider>
        </UiStateProvider>
      </ThemeContext.Provider>
    </EditorProvider>
  )
}
