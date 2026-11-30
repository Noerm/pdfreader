# Merge / Organize — Design

Date: 2026-11-30 · Status: awaiting approval

## Intent

Users combine several PDF files into one new PDF. Before saving they see every page as a thumbnail and arrange them:

- move one page,
- select several pages, adjacent or not, and move them together as a group,
- delete pages.

On save they choose a compression level so the result can be smaller. Source files are never changed.

## Goals

- Add any number of PDFs, either with a multi-select file picker or by dropping files on the window. More files can be added at any time.
- See one grid of thumbnails for all pages. Each thumbnail is labelled with its source file and page number, and pages from different files are visually distinguishable.
- Arranging the pages:
  - Drag a page or a selection to a new position.
  - Selection works like a file manager: click selects, Ctrl+click toggles, Shift+click selects a range, Ctrl+A selects all.
  - Delete or Backspace removes the selection.
  - Removing a source file removes all of its pages.
- Undo and redo for every arrangement change.
- **Save as…** writes one PDF in the chosen order at the chosen compression level, and reports the size before and after.
- After saving, the user can **Open in editor**, which loads the merged file into the normal viewer for watermarking or annotating.

## Non-goals (this version)

- Rotating pages, blank pages, duplicating pages, and splitting one PDF into several.
- Editing page content. The existing editor does that once the merged file is opened in it.
- Merging bookmarks (outlines), form fields (AcroForm) and document-level JavaScript. Form fields keep their printed look, but in the merged file they may no longer be fillable.
- Password-protected (encrypted) sources. They are refused with a clear message, like Export does today.
- OCR, and Word or image files as inputs.

## Anti-goals

- Changing or overwriting any source file. The merge always writes a new file through the save dialog.
- Lossy compression that the user didn't choose. The default is **Lossless**, and image quality is reduced only when the user picks Normal or Strong.
- A slow organizer. Moving, selecting, deleting and undo must feel instant at 500 pages. Thumbnails render lazily, and rearranging never re-renders them.

## Constraints found in the code

- The engine (`pdf-engine`, lopdf 0.34) already does page `reorder` and `delete`, plus page-tree rebuilding and resolution of inherited `Resources`, `MediaBox`, `CropBox` and `Rotate` (`page_ops.rs`, `resources.rs`). It has no multi-document merge.
- `open_document` picks a single file. `AppState` already holds several open documents by id, as bytes in memory (512 MB cap per file). `read_document_bytes` streams them to pdf.js, which is enough for thumbnails.
- The capability file allow-lists each command. New commands must be added there and to `build.rs`.
- Rust owns all dialogs and file paths. The webview never sends a path.
- The engine has no image decoder or JPEG encoder. Lossy compression needs a new dependency.
- The viewer's budget is ≤ 500 pages / 150 MB. The organizer must stay responsive at that size, and the merge itself may be larger.

## Approaches considered

| | Approach | Trade-off |
|---|---|---|
| **A (picked)** | Organizer screen holds an ordered list of page references (`file, page`). A new engine function builds the PDF from that list in one pass on save. | Group moves, deletes and undo are just list edits, so they're instant. The merge is new engine code, but it's a clean, testable function. |
| B | Merge into a temporary PDF as soon as files are added, then reuse the viewer and engine page ops | Re-merges on every add. Sequential `reorder` ops are awkward for scattered group moves. A thumbnail grid is needed anyway. |
| — | Merge in the webview with a JS PDF library | Rejected: a large new dependency, slow on big scans, and it breaks the "Rust does all mutation" rule. |

The user picked **A**.

## Design

### 1. Engine: `merge`

```rust
pub struct MergeSource<'a> { pub bytes: &'a [u8] }
pub struct MergePage { pub source: usize, pub page: u32 }   // page = 1-based in that source
pub enum Compression { Off, Lossless, Normal, Strong }
pub struct MergeRequest<'a> { pub sources: &'a [MergeSource<'a>], pub pages: &'a [MergePage], pub compression: Compression }
pub struct MergeOutput { pub bytes: Vec<u8>, pub page_count: u32, pub warnings: Vec<String> }
pub fn merge(request: &MergeRequest) -> Result<MergeOutput>
```

- Load every source that's referenced, refusing encrypted ones (`EngineError::Encrypted`, naming the file).
- Copy each referenced page into one new document: renumber objects per source so ids don't collide, copy everything the page reaches (contents, resources, fonts, images, annotations), and copy each source's shared objects only once.
- Each copied page gets its inherited attributes made explicit (`Resources`, `MediaBox`, `CropBox`, `Rotate`), reusing `resources.rs`. Then the page tree is built in the requested order.
- Drop source catalog entries that point at pages that no longer exist: outlines, AcroForm, named destinations and OpenAction. Add a warning if a source had form fields or bookmarks: *"Bookmarks and fillable form fields from <file> are not carried over."*
- Validate the request: at least one page, every `source` index in range, every `page` within 1..=page_count of its source, and no duplicate (source, page) pairs. The UI never produces duplicates.
- Compression (§2) runs on the merged document before saving.

### 2. Engine: compression levels

- **Off:** save as merged, keeping the sources' streams as they were.
- **Lossless:**
  - prune unreachable objects;
  - Flate-compress any stream that has no filter;
  - drop page `/Thumb` images and `/PieceInfo` metadata;
  - save with lopdf's object compression where 0.34 supports it, otherwise leave it out.
  - Never touches image pixels.
- **Normal:** Lossless, plus image re-compression with JPEG quality 75 and a target of 150 DPI.
- **Strong:** Lossless, plus image re-compression with JPEG quality 50 and a target of 100 DPI.

Image re-compression rules:
- **Images considered:** only `/Subtype /Image` XObjects with 8 bits per component in DeviceRGB or DeviceGray, filtered by `DCTDecode` or `FlateDecode` (with no predictor, or PNG predictors).
- **Images skipped (unchanged):** anything else, including CMYK, Indexed, JBIG2, JPX, CCITT, ImageMask, and images with a `/Decode` array.
- **Masks:** a soft mask (`/SMask`) is kept as it is. Only the colour image is re-encoded.
- **Resolution cap:** the image is downscaled so its larger pixel dimension is at most `dpi × (largest side of the biggest page it appears on, in inches)`. It is never upscaled.
- **Encoding:** the image is re-encoded as baseline JPEG (`DCTDecode`). The new stream is kept **only if it's smaller** than the original.
- **New dependency:** `image` crate with `default-features = false, features = ["jpeg", "png"]` for decode, resize and JPEG encode. It's only used inside the engine.

### 3. App commands (Rust, `commands/merge.rs`)

| Command | Args | Returns | Notes |
|---|---|---|---|
| `pick_merge_files` | — | `DocumentMetadata[]` | Native **multi-select** picker (`blocking_pick_files`, PDF filter). Each file is opened into `AppState` exactly like `open_document`, but not loaded into the viewer. Empty means cancelled. Files that fail are skipped and reported. |
| `merge_documents` | `{ pages: {docId, page}[], compression, suggestedFileName? }` | `MergeResult \| null` | Save dialog first (default name `merged.pdf`, in the first file's folder), then `pdf_engine::merge` on the blocking pool, then an atomic write. `MergeResult` = `ExportResult` + `inputBytes` (the sum of the source sizes) so the UI can show before and after. |

- `read_document_bytes` and `close_document` are reused as they are.
- Both new commands are added to `build.rs` and `capabilities/default.json`.
- **Drag-and-drop:** while the organizer is open, dropped PDFs are added to it instead of replacing the viewer's document. The Rust drop handler emits the same `document-opened` event, and the frontend routes it by mode.
- When the organizer closes, its documents are closed (`close_document`), unless one of them is the document open in the viewer.

### 4. Frontend: organizer feature (`src/features/organizer/`)

**State** (`organizerStore.ts`, Zustand):
```ts
interface OrgFile { docId: string; name: string; pageCount: number; colorIndex: number }
interface PageRef { id: string; docId: string; page: number }    // id unique per tile
interface OrganizerState {
  open: boolean; files: OrgFile[]; pages: PageRef[]; selected: Set<string>; anchor: string | null;
  undoStack: PageRef[][]; redoStack: PageRef[][];
  compression: 'off' | 'lossless' | 'normal' | 'strong';   // default 'lossless'
}
```

**Pure functions** (`arrange.ts`, unit-tested):
- `movePages(pages, ids, insertIndex)`: moves the selected tiles, keeping their relative order, so they land as one block before the item at `insertIndex` (an index into the original list). It also handles dropping inside the selection itself, which changes nothing.
- `removePages(pages, ids)` and `removeFile(pages, docId)`.
- `selectClick(state, id, {ctrl, shift})`: implements the file-manager selection rules.

Undo and redo snapshot the `pages` array, up to 100 steps. Selection is not part of the history.

**UI** (`Organizer.tsx`, `PageGrid.tsx`, `PageThumb.tsx`):
- **Toolbar:** a **Merge / Organize** button sits on the main toolbar and works even with no document open. It switches the main area to the organizer. **Close** returns to the viewer.
- **Header:**
  - *Add files…*
  - the file list (chip per file with its colour, name, page count and ✕ to remove it)
  - Undo/Redo
  - Delete selected
  - Compression select: Off / Lossless / Normal (smaller images) / Strong (smallest, lower image quality)
  - **Save as…**
- **Grid:** wrapping thumbnails about 140 px wide. Each one has a thin colour bar for its file and a label like `Invoice.pdf · p3`. Thumbnails render at low scale only when they scroll into view (`IntersectionObserver`) and are cached per `docId:page` as an object URL or `ImageBitmap`. Each file's pdf.js document is loaded once and shared.
- **Drag:** HTML5 drag-and-drop or pointer events. Dragging an unselected tile selects just that tile first. A vertical insertion marker shows where the block will land. Auto-scroll near the edges.
- **Keyboard:** Delete/Backspace removes the selection, Ctrl+A selects all, Ctrl+Z/Ctrl+Y undo and redo, Esc clears the selection. These are active only while the organizer is open, and the viewer's shortcuts are suspended.
- **Empty state:** "Add PDF files to merge" with the Add button and a drop hint.
- **After save:** a notice such as *"Saved merged.pdf — 42 pages, 18.4 MB → 6.1 MB"* plus **Open in editor**, which closes the organizer and opens the saved file in the viewer. This reuses the open-by-path code in Rust through a small `open_saved_merge` command, or by having `merge_documents` return the new document's `DocumentMetadata` already loaded. That choice is left to the builder.
- **Warnings** from the engine (bookmarks, forms, skipped images) appear in the same notice.

## Testing

- **Rust engine:**
  - merge two fixtures in a mixed order and check page count, order and per-page text markers;
  - inherited `MediaBox`/`Resources` survive;
  - a shared font or image object from one source is copied once;
  - an encrypted source is refused;
  - out-of-range source or page and duplicate pairs are refused;
  - Off keeps content streams byte-identical;
  - Lossless output is ≤ Off;
  - Normal and Strong shrink a fixture with a large Flate RGB image and a large DCT image, keep CMYK and JBIG2-like images untouched, keep the SMask, and never upscale.
- **TS:** `movePages` (contiguous and scattered groups, dropping at the start or end, dropping inside the selection), `removePages`, `removeFile`, selection rules, undo and redo, and the store's compression default.
- **Manual (human, `npm run tauri dev`):**
  - add 3 files including a scan;
  - Ctrl-select pages from two files and drag them to the front;
  - delete some pages, then undo;
  - save at each compression level and compare the sizes;
  - open the result in Edge or Chrome;
  - Open in editor, then watermark it.

## Calls made by the designer (please check)

- Default compression is **Lossless**. Normal is 75 quality / 150 DPI, and Strong is 50 / 100.
- Bookmarks and fillable form fields are not carried over, and the user gets a warning.
- No rotate, blank-page or duplicate-page actions in v1.
- Thumbnails are about 140 px wide. Each file gets a colour so mixed pages stay recognisable.
- Undo history is 100 steps. Removing a file is undoable, and its document stays loaded until the organizer closes.
- The organizer is a full-screen mode that replaces the viewer, not a side panel.

## Left to the builder

- Exact lopdf calls for object compression in 0.34, and whether `/PieceInfo` exists in the fixtures.
- HTML5 drag-and-drop versus pointer events for the grid, and the insertion-marker visuals.
- How **Open in editor** loads the saved file (see §4).
- Colour palette for file bars (reuse `dataviz` categorical colours if handy).
