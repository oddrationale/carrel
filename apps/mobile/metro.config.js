// Expo SDK 52+ configures Metro for monorepos automatically (watchFolders, nodeModulesPaths),
// including pnpm's isolated layout; we only add NativeWind, and what the reader page needs for PDFs.
const { getDefaultConfig } = require('expo/metro-config');
const { withNativewind } = require('nativewind/metro');

const config = getDefaultConfig(__dirname);
config.resolver.assetExts.push('bin');

module.exports = withNativewind(config);
