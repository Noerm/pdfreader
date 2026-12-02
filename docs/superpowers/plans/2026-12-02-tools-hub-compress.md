# Phase 1: Tools Hub + Compress PDF — Plan

Design: [2026-12-02-tools-hub-compress-ocr-design.md](../specs/2026-12-02-tools-hub-compress-ocr-design.md) §1–2.

## Engine (`pdf-engine`)

1. Move `apply_compression` from `merge.rs` to `compress.rs` as `pub(crate)`. `merge` calls it from there and its behaviour does not change.
2. Add `pub fn compress(input: &[u8], level: Compression) -> Result<ExportOutput>` to `compress.rs`:
   - `load` refuses encrypted files;
   - `apply_compression`, then save;
   - the catalog (outlines, AcroForm, names) is kept;
   - `page_count` comes from `get_pages()`.
3. Re-export it from `lib.rs`.
4. Tests (`tests/compress.rs`):
   - outlines and AcroForm survive at every level;
   - an encrypted file is refused;
   - the page text is unchanged;
   - Normal is smaller than Lossless on an image fixture.

## App (`src-tauri`)

5. In `models`, add `CompressPayload { doc_id, compression, suggested_file_name? }`. The result reuses `MergeResult`'s shape
   (`CompressResult` alias).
6. Add the `compress_document` command in `commands/compress.rs`:
   - show the save dialog in the source's folder, with the default name `<stem>-compressed.pdf`;
   - refuse to overwrite the source (`same_file`, shared with merge);
   - run the engine on the blocking pool;
   - **if the output is not smaller, write the input bytes instead** and add the warning
     "This file is already well compressed, so it was saved without changes." A save never makes the file bigger;
   - write atomically, then load the result into state (`opened`).
7. Register the command in `lib.rs`, `build.rs` and `capabilities/default.json`.

## Frontend

8. Add `stores/appModeStore.ts` with `view: 'hub' | 'viewer' | 'compress'`, starting at `'hub'`. Loading a document switches to `'viewer'`.
9. Add `features/hub/`:
   - `tools.ts` holds the tool list and `tabsFor(tools)` / `toolsIn(tab)`, which are unit-tested. A tab appears only if it has tools,
     so Convert stays hidden until phase 3;
   - `Hub.tsx` renders a tab list (arrow keys and Home/End) above the card grid;
   - `hub.css`.
   - Cards: Compress PDF (Optimize), Merge / Organize (Organize), Edit PDF and Watermark / Stamp (Edit).
10. Add `features/compress/`:
    - `compressStore.ts` holds the file (`DocumentMetadata`), whether this screen owns it, the level (default lossless) and the
      saved result. It closes owned documents when they are replaced or when the screen closes;
    - `CompressTool.tsx`;
    - `notice.ts` (`formatCompressNotice`, tested).
11. `App.tsx`:
    - route by view;
    - a dropped PDF goes to the organizer (if it is open), else to compress (if that is the view), else to the viewer;
    - viewer shortcuts run only in the viewer, and Ctrl+O also works from the hub.
12. `Toolbar.tsx`: add a **Tools** button that returns to the hub. Annotations and the open document are kept.
13. Update `ARCHITECTURE.md` (clarification 13, layout, IPC table, status) and the `README.md` feature list.

## Verify

- `cargo test -p pdf-engine`, `cargo check` for the app, `npm test`, `npm run typecheck`.
- Manual (`npm run tauri dev`):
  - check the hub tabs;
  - compress a scan at each level;
  - compress a file with bookmarks and confirm they are kept;
  - drop a file onto the Compress screen;
  - try Open in editor;
  - press Tools while editing and confirm the annotations are still there on return.
