fn main() {
    // Declaring app commands generates one `allow-<command>` permission per command,
    // so capabilities/default.json can grant them individually (least privilege).
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "open_document",
            "read_document_bytes",
            "set_form_bytes",
            "close_document",
            "export_document",
            "pick_merge_files",
            "merge_documents",
            "compress_document",
            "estimate_compressed_size",
            "save_draft",
            "load_draft",
            "delete_draft",
        ]),
    ))
    .expect("failed to run tauri-build");
}
