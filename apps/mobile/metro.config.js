// Expo SDK 52+ configures Metro for monorepos automatically (watchFolders, nodeModulesPaths),
// including pnpm's isolated layout; we only add NativeWind.
const { getDefaultConfig } = require('expo/metro-config');
const { withNativewind } = require('nativewind/metro');

module.exports = withNativewind(getDefaultConfig(__dirname));
