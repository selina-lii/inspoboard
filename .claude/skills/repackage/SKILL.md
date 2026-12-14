---
name: repackage
description: Build Inspoboard and all its plugins again, install the plugins, replace /Applications/Inspoboard.app with the new build, and open it. Use when the user types /repackage or asks to repackage, rebuild and refresh, or reinstall the app.
---

# Repackage Inspoboard

Build the app, put the new build in /Applications, and open it. Do the steps in this order. Stop and tell the user when a step fails: do not replace the app with a failed build.

1. Check the code (in the repo folder):
   ```sh
   npm run typecheck
   ```
   If it fails, show the errors and stop.

2. Build the app bundle (the build also runs `npm run build`; it takes some minutes):
   ```sh
   npx tauri build --bundles app
   ```
   The new app is `src-tauri/target/release/bundle/macos/Inspoboard.app`. If the build fails, show the end of the output and stop.

2b. Build all plugins and install them into the plugins folder that the app uses (default: always do this; skip only
    if the user says "app only"). The folder is in the app config `plugins.json` (key `folder`); without it, use
    `data/plugins`. An install replaces only the plugin files: downloaded packs (models, voices) stay.
   ```sh
   folder=$(python3 -c 'import json,os;print(json.load(open(os.path.expanduser("~/Library/Application Support/app.inspoboard.desktop/plugins.json")))["folder"])' 2>/dev/null || echo data/plugins)
   npm run plugins -- all --install "$folder"
   ```
   The old program files are deleted before the copy, so this is safe while the app runs (the app restarts below).
   If some plugins do not build, tell the user which ones (the end of the output), and continue with the app.

3. Quit the running app normally, so that it saves its data first. Do not kill it.
   ```sh
   osascript -e 'tell application "Inspoboard" to quit'
   ```
   Wait until it is closed (up to 20 seconds):
   ```sh
   for i in $(seq 20); do pgrep -x inspoboard >/dev/null || break; sleep 1; done; pgrep -x inspoboard && echo STILL-RUNNING
   ```
   If it is still running (it can ask a question before it quits), tell the user to quit it, and stop.

4. Replace the app in /Applications:
   ```sh
   rm -rf /Applications/Inspoboard.app && ditto src-tauri/target/release/bundle/macos/Inspoboard.app /Applications/Inspoboard.app
   ```

5. Open it:
   ```sh
   open /Applications/Inspoboard.app
   ```

6. Tell the user in one or two lines: the build is in /Applications and open, and what changed since the last build if you know it.

Rules:
- Do not touch the vault folders or data/ (the user's records). Do not commit or push.
- The plugins are separate builds (`npm run plugins`); step 2b builds and installs all of them by default.
