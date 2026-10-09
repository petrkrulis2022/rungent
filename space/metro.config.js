// Learn more https://docs.expo.io/guides/customizing-metro
const { getDefaultConfig } = require("expo/metro-config");

const config = getDefaultConfig(__dirname);

// Required by @reactvision/viro-web-renderer: its WebAssembly module ships as
// viro-web.wasm plus a preloaded viro-web.data, neither of which Metro treats
// as an asset by default. The react-native-web alias and .web resolution are
// already Expo web defaults.
//
// The three files are served from public/wasm/ and located at runtime via
// assetBaseUrl (see App.tsx) — Metro's pipeline for arbitrary imported
// binaries is less flexible than Vite's or webpack's, so the package's own
// docs recommend assetBaseUrl as the reliable route here.
config.resolver.assetExts.push("wasm", "data");

module.exports = config;
