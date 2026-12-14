# Plugins inside the app

The app build puts the network gate here (`netgate/`, built by `scripts/bundle-netgate.mjs`, the `beforeBuildCommand`
in tauri.conf.json). The plugin store in the app (src-tauri/src/plugin_store.rs) installs it into the plugins folder
when the user presses "Set up the store": the store downloads through it. The core app has no network code (SPEC P6).

`netgate/` is a build output: it is not in git.
