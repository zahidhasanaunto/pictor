import * as ImagePicker from 'expo-image-picker'

export interface PickedPhoto {
  uri: string
  width: number
  height: number
}

export async function pickPhoto(): Promise<PickedPhoto | null> {
  const permission = await ImagePicker.requestMediaLibraryPermissionsAsync()
  if (!permission.granted) return null
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: 'images',
    quality: 1,
  })
  const asset = result.assets?.[0]
  if (result.canceled || !asset) return null
  return { uri: asset.uri, width: asset.width, height: asset.height }
}
