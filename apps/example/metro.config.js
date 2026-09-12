// Monorepo-aware Metro config: watch the workspace root so the @pictor-sdk/*
// packages resolve from source, and force ONE copy of react and the native
// peer libraries. With pnpm, each workspace package has its own symlinked
// node_modules — without this, Metro can bundle two `react`s (hook errors)
// or two renderers (version-mismatch redbox).
const { getDefaultConfig } = require('expo/metro-config')
const path = require('path')

const projectRoot = __dirname
const workspaceRoot = path.resolve(projectRoot, '../..')

const config = getDefaultConfig(projectRoot)
config.watchFolders = [workspaceRoot]
config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, 'node_modules'),
  path.resolve(workspaceRoot, 'node_modules'),
]

// singletons: always resolve these from the app's own node_modules
const singletons = [
  'react',
  'react-dom',
  'react-native',
  'react-native-reanimated',
  'react-native-worklets',
  'react-native-gesture-handler',
  '@shopify/react-native-skia',
  'expo',
]
const defaultResolveRequest = config.resolver.resolveRequest
config.resolver.resolveRequest = (context, moduleName, platform) => {
  const hit = singletons.find(
    (name) => moduleName === name || moduleName.startsWith(`${name}/`),
  )
  if (hit) {
    return context.resolveRequest(
      { ...context, originModulePath: path.join(projectRoot, 'index.js') },
      moduleName,
      platform,
    )
  }
  return defaultResolveRequest
    ? defaultResolveRequest(context, moduleName, platform)
    : context.resolveRequest(context, moduleName, platform)
}

module.exports = config
