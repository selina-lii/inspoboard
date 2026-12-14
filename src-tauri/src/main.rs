// Prevents an extra console window on Windows in release builds. Do not remove.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // Linux: WebKitGTK draws with the GPU and shared memory (MIT-SHM, DMA-BUF). In containers, over remote X (ssh -X),
    // in a Flatpak, and with some drivers, that fails: an X error "BadAccess" and an empty window. Software drawing
    // works everywhere. A value that the user set stays.
    #[cfg(target_os = "linux")]
    for (name, value) in [("WEBKIT_DISABLE_DMABUF_RENDERER", "1"), ("WEBKIT_DISABLE_COMPOSITING_MODE", "1")] {
        if std::env::var_os(name).is_none() {
            // SAFETY: at the start of main, before any other thread runs.
            unsafe { std::env::set_var(name, value) };
        }
    }
    inspoboard_lib::run();
}
