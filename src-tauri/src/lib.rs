mod commands;
mod error;
mod fs_util;
mod models;
mod state;

use tauri::{DragDropEvent, Manager, WindowEvent};

use state::AppState;

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState::default())
        .on_window_event(|window, event| {
            if let WindowEvent::DragDrop(DragDropEvent::Drop { paths, .. }) = event {
                commands::document::handle_dropped_files(window.app_handle().clone(), paths.clone());
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::document::open_document,
            commands::document::read_document_bytes,
            commands::document::set_form_bytes,
            commands::document::close_document,
            commands::export::export_document,
            commands::merge::pick_merge_files,
            commands::merge::merge_documents,
            commands::compress::compress_document,
            commands::compress::estimate_compressed_size,
            commands::drafts::save_draft,
            commands::drafts::load_draft,
            commands::drafts::delete_draft,
        ])
        .run(tauri::generate_context!())
        .expect("error while running the application");
}
