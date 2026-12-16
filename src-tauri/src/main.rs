#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    plotema::build(tauri::generate_context!())
        .expect("Plotema could not start")
        .run(plotema::handle_event);
}
