// Expo SDK 52+ configures Metro for monorepos automatically (watchFolders, nodeModulesPaths),
// including pnpm's isolated layout; we only add NativeWind, and what the reader page needs for PDFs.
const { getDefaultConfig } = require('expo/metro-config');
const { withNativewind } = require('nativewind/metro');

const config = getDefaultConfig(__dirname);
config.resolver.assetExts.push('bin');

// Without LangSmith's client, which LangGraph's (Ask Carrel) brings along.
config.resolver.resolveRequest = (context, name, platform) =>
  /^langsmith(\/|$)/.test(name)
    ? { type: 'sourceFile', filePath: require.resolve('@carrel/client/no-langsmith') }
    : context.resolveRequest(context, name, platform);

module.exports = withNativewind(config);
