import React from 'react'
import { StyleSheet, View } from 'react-native'
import { useInteractionState } from './interactionState'

/** Rule-of-thirds overlay shown only while crop interaction is active. */
export function CropGrid({ always = false }: { always?: boolean }) {
  const { cropActive } = useInteractionState()
  if (!always && !cropActive) return null
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      {[1 / 3, 2 / 3].map((fraction) => (
        <React.Fragment key={fraction}>
          <View style={[styles.vertical, { left: `${fraction * 100}%` }]} />
          <View style={[styles.horizontal, { top: `${fraction * 100}%` }]} />
        </React.Fragment>
      ))}
    </View>
  )
}

const styles = StyleSheet.create({
  vertical: { position: 'absolute', top: 0, bottom: 0, width: 1, backgroundColor: '#ffffff88' },
  horizontal: { position: 'absolute', left: 0, right: 0, height: 1, backgroundColor: '#ffffff88' },
})
