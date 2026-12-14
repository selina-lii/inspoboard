# Sandbox probe (test plugin)

A test for the plugin sandbox (docs/PLUGIN-PROTOCOL-2.md section 7.6). Its one tool, "Probe", tries to leave the sandbox:

- read the folder of the users, the plugins folder, and each path that you type;
- write a file outside its own folder;
- open a network connection itself;
- start another program (`/bin/sh`);
- fetch a host that is not in its `network.hosts`.

Each of these must be "Blocked". Two controls must pass: a write in its own folder, and a fetch of its one allowed host
(through the host and the network gate).

The host tests (`src-tauri`, `cargo test sandbox`) run it on each build on macOS.
