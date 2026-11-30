# Merge / Organize Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Merge several PDFs into one new PDF through a thumbnail organizer where pages can be moved (singly or as a multi-selected group), deleted, and the result saved at a chosen compression level.

**Architecture:** A new engine function `pdf_engine::merge` copies the referenced pages from several sources into one document in a requested order. It then applies a compression level: Off, Lossless, or Normal/Strong (lossy image re-encoding via the `image` crate). Two new Tauri commands pick files and run the merge. A new `features/organizer` screen holds an ordered `PageRef[]` list, edited by pure functions with snapshot undo. The screen renders lazy pdf.js thumbnails.

**Tech Stack:** Rust (lopdf 0.34, `image` crate), Tauri v2, React 18 + TypeScript 5.6, Zustand 5, Vitest 2, pdf.js 4.

**Spec:** `docs/superpowers/specs/2026-11-30-merge-organize-design.md`

## Global Constraints

- Existing behaviour unchanged: `pdf_engine::export` output stays byte-identical, and the Open / view / annotate / watermark / Save as flows are untouched. All existing tests must pass (vitest 114, engine 21).
- Source files are never modified. The merge writes a new file through the native save dialog (atomic write).
- Default compression is **Lossless**. **Normal** is JPEG quality 75 at 150 DPI; **Strong** is JPEG quality 50 at 100 DPI. A re-encoded image is kept only if its stream is smaller. Images are never upscaled.
- Encrypted sources are refused (`EngineError::Encrypted`), and the message names the file.
- Warning text when outlines or AcroForm are dropped, verbatim: `Bookmarks and fillable form fields from <file> are not carried over.`
- The webview never sends a filesystem path. Rust owns all dialogs. Every new command is listed in `src-tauri/build.rs` and `src-tauri/capabilities/default.json`.
- Organizer undo history: 100 steps. Thumbnails ~140 px wide, rendered only when visible.
- Work happens on branch `feature/merge-organize`. Each commit message ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Commands: TS `npx vitest run`, `npx tsc --noEmit`, `npx vite build`; Rust in `src-tauri`: `cargo test -p pdf-engine`, `cargo check`.

## Review Focus

1. **Two sources share object numbers** (every PDF starts at 1 0 obj). Pages must not pick up the other file's fonts or images. Tested in Task 1 (`merge_keeps_each_sources_resources`).
2. **Inherited page attributes:** MediaBox, Resources and Rotate set on `/Pages` rather than on the page itself must survive the merge. Tested in Task 1 (fixture already inherits them).
3. **Dropping a group onto itself or at the very end** must leave the order unchanged or put the block last. Tested in Task 5 (`movePages` cases).
4. **Images the engine can't decode** (CMYK, JBIG2, ImageMask) must pass through byte-for-byte, and an SMask must remain attached. Tested in Task 3.
5. **Closing the organizer** must free its documents but never close the document open in the viewer. Tested in Task 5 (store `close` with `keepDocId`).

---

### Task 1: Engine `merge` (Off)

**Files:**
- Create: `src-tauri/engine/src/merge.rs`
- Modify: `src-tauri/engine/src/lib.rs` (`mod merge; pub use merge::*;`), `src-tauri/engine/src/error.rs` (variants if needed)
- Test: `src-tauri/engine/tests/merge.rs` (new file; copy the `fixture` builder from `tests/engine.rs` into a shared `tests/common/mod.rs` and add a `tag` parameter so pages show `(<tag><n>)`)

**Interfaces:**
- Produces:

```rust
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Compression { Off, #[default] Lossless, Normal, Strong }
pub struct MergeSource<'a> { pub name: &'a str, pub bytes: &'a [u8] }
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct MergePage { pub source: usize, pub page: u32 }
pub struct MergeRequest<'a> { pub sources: &'a [MergeSource<'a>], pub pages: &'a [MergePage], pub compression: Compression }
pub fn merge(request: &MergeRequest) -> Result<ExportOutput>   // reuse ExportOutput {bytes, page_count, warnings}
```

Algorithm (the part the signature doesn't fix):
1. Validate: non-empty `pages`; `source < sources.len()`; there are no duplicate pairs. Errors use `EngineError::InvalidRequest(String)`, adding the variant if it is missing, with messages `"no pages to merge"`, `"source <i> out of range"`, `"page <p> out of range 1..=<n> in <name>"`, `"page <p> of <name> listed twice"`.
2. For each referenced source, in index order: `load()` it. An encrypted source maps to `EngineError::Encrypted`, and the error text includes `name`. Call `materialize_inheritable` on every referenced page. Call `renumber_objects_with(next_id)`, then set `next_id = doc.max_id + 1`. Collect the page ids it needs.
3. Build the output: a fresh `Document` (version = the max of the sources' versions). Copy **all** objects of each referenced source except its `/Catalog` and `/Pages` tree nodes; `prune_objects` removes the unreachable ones later. Create a new `/Pages` with `Kids` in the requested order and `Count`, set each page's `/Parent` to it, and create a `/Catalog`.
4. If a source's catalog had `/Outlines` or `/AcroForm`, push the warning `Bookmarks and fillable form fields from <name> are not carried over.` once per source.
5. `prune_objects()`, then apply compression (Off does nothing more in this task; Task 2 adds the others), then `save_to` the bytes.

- [ ] **Step 1: Write failing tests** in `tests/merge.rs`:
  - `merges_in_requested_order`: A = fixture(3,'A'), B = fixture(2,'B'); pages `[B2, A1, A3, B1]` → `page_count == 4`, and page texts contain `(B2)`, `(A1)`, `(A3)`, `(B1)` in that order.
  - `merge_keeps_each_sources_resources`: every output page's resolved `/Resources /Font /F1` exists and is reachable from that page (both fixtures name their font `F1` with object id collisions). Output reloads with `Document::load_mem`.
  - `inherited_attributes_survive`: each output page has its own `/MediaBox == [0 0 612 792]` and `/Resources`.
  - `rejects_bad_requests`: empty pages, source 5, page 9 of A, A1 listed twice → each `Err` whose message contains the text above.
  - `refuses_encrypted_source`: a fixture with a trailer `/Encrypt` entry gives `Err(Encrypted)`.
  - `warns_about_dropped_forms`: a source whose catalog has `/AcroForm` gives a warning equal to the verbatim text with its name.
- [ ] **Step 2: Run** `cargo test -p pdf-engine --test merge` (in `src-tauri`). Expected: FAIL (does not compile).
- [ ] **Step 3: Implement** `merge.rs` per the algorithm. Keep `export` untouched.
- [ ] **Step 4: Run** `cargo test -p pdf-engine`. Expected: all pass, including the 21 existing tests.
- [ ] **Step 5: Commit** `feat(engine): merge pages from several PDFs`

---

### Task 2: Lossless compression

**Files:** Create `src-tauri/engine/src/compress.rs`; modify `merge.rs` to call it; test in `tests/merge.rs`.

**Interfaces:**
- Consumes: `Compression`, `merge` (Task 1).
- Produces: `pub(crate) fn lossless(doc: &mut Document)`, which removes `/Thumb` and `/PieceInfo` from every page dictionary, calls `prune_objects()`, then calls `doc.compress()`. lopdf 0.34's `compress()` Flate-encodes streams that aren't already filtered; there's no object-stream writer in 0.34, so don't add one.

- [ ] **Step 1: Failing tests:**
  - `off_keeps_content_streams_identical`: merge A with `Off`; the decoded `/Contents` bytes of page 1 equal the source's.
  - `lossless_is_not_larger_than_off`: for a fixture with uncompressed content streams and a `/Thumb` image, `lossless.len() < off.len()`, the output pages have no `/Thumb`, and the page text is unchanged.
- [ ] **Step 2: Run**, expected FAIL. **Step 3: Implement.** **Step 4: Run** `cargo test -p pdf-engine`, expected PASS. **Step 5: Commit** `feat(engine): lossless compression for merged PDFs`

---

### Task 3: Image re-compression (Normal / Strong)

**Files:** Modify `src-tauri/engine/Cargo.toml` (`image = { version = "0.25", default-features = false, features = ["jpeg", "png"] }`), `compress.rs`; test in `tests/merge.rs`.

**Interfaces:**
- Produces: `pub(crate) fn recompress_images(doc: &mut Document, quality: u8, dpi: f64, warnings: &mut Vec<String>)`. Normal = (75, 150.0), Strong = (50, 100.0). Both also run `lossless` afterwards.

Rules (verbatim from the spec):
- **Eligible:** `/Subtype /Image` streams, `BitsPerComponent 8`, `ColorSpace` DeviceRGB or DeviceGray (a direct name), and `Filter` `DCTDecode`, `FlateDecode`, or none. FlateDecode is eligible only with no `DecodeParms` predictor or a PNG predictor (≥10). There must be no `/Decode` array and no `/ImageMask true`.
- **Skipped unchanged:** everything else.
- **Masks:** a `/SMask` entry is kept as is, and the mask stream itself is not touched.
- **Target size:** max pixel side = `ceil(dpi × max(page_w, page_h) / 72)`, using the largest page that references the image through its page `/Resources /XObject` (direct use only; images used only inside Form XObjects use the largest page in the document). Downscale with `image::imageops::FilterType::Triangle` only if larger; never upscale.
- **Re-encode:** baseline JPEG at `quality`. Replace the stream (set `Filter /DCTDecode`, remove `DecodeParms`, update `Width`/`Height`/`Length`) only if the new content is smaller than the old **encoded** content.
- **Errors:** if decoding fails, leave the image unchanged and push a single warning `Some images could not be compressed and were kept as they are.` (once per merge).

- [ ] **Step 1: Failing tests** (build fixtures in the test: one page 612×792 with a 2400×2400 RGB noise-free gradient as FlateDecode, a 2400×2400 DCT image made with `image`'s JPEG encoder at quality 95, a small 50×50 RGB Flate image, a DeviceCMYK Flate image, and an image with an `/SMask`):
  - `normal_shrinks_large_images`: the Normal output is smaller than Lossless. Both big images become DCTDecode with max side ≤ `ceil(150×792/72)` = 1650.
  - `strong_is_smaller_than_normal`, with a max side ≤ 1100.
  - `never_upscales_small_images`: the 50×50 image keeps its Width/Height (it is re-encoded only if smaller).
  - `skips_unsupported_images`: the CMYK stream bytes are identical to the source's.
  - `keeps_smask`: the image with an SMask still has an `/SMask` reference that resolves to a stream.
- [ ] **Step 2: Run**, expected FAIL. **Step 3: Implement.** **Step 4: Run** `cargo test -p pdf-engine` and `cargo check` (app crate), expected PASS. **Step 5: Commit** `feat(engine): lossy image compression levels for merge`

---

### Task 4: Tauri commands + TS IPC

**Files:**
- Create: `src-tauri/src/commands/merge.rs`
- Modify: `src-tauri/src/commands/mod.rs`, `src-tauri/src/lib.rs` (`generate_handler!`), `src-tauri/build.rs`, `src-tauri/capabilities/default.json`, `src-tauri/src/models/mod.rs`, `src-tauri/src/commands/document.rs` (make `open_path` `pub(crate)` for reuse), `src/ipc/types.ts`, `src/ipc/commands.ts`

**Interfaces:**
- Consumes: `pdf_engine::{merge, MergeRequest, MergeSource, MergePage, Compression}`.
- Produces (Rust commands and TS wrappers):

```ts
// types.ts
export type Compression = 'off' | 'lossless' | 'normal' | 'strong';
export interface MergePageRef { docId: string; page: number }
export interface MergePayload { pages: MergePageRef[]; compression: Compression; suggestedFileName?: string }
export interface MergeResult extends ExportResult { inputBytes: number; opened: DocumentMetadata }
// commands.ts (ipc object)
pickMergeFiles: () => call<DocumentMetadata[]>('pick_merge_files'),
mergeDocuments: (payload: MergePayload) => call<MergeResult | null>('merge_documents', { payload }),
```

- `pick_merge_files`: `blocking_pick_files()` with a PDF filter. It opens each file via `open_path` and returns the successes in pick order. A file that fails is skipped with `eprintln!`; if all fail, it returns `AppError::InvalidInput("None of the selected files could be opened")`. A cancelled dialog returns `[]`.
- `merge_documents`:
  - Map each `docId` to its index in a deduplicated source list in first-appearance order. `inputBytes` is the sum of those sources' byte lengths.
  - Show the save dialog (default name `suggestedFileName` or `merged.pdf`, directory of the first source).
  - Run `pdf_engine::merge` on the blocking pool and `write_atomic`.
  - Insert the written bytes into `AppState` as an `OpenDocument` at the target path. The returned `opened` is its `DocumentMetadata` (reuse the inspect code from `read_and_inspect`), so "Open in editor" needs no second read.
  - Return `None` if the dialog is cancelled.

- [ ] **Step 1:** Implement the commands, models and registration. Add `"pick_merge_files"` and `"merge_documents"` to `build.rs` and `allow-pick-merge-files` and `allow-merge-documents` to the capability file.
- [ ] **Step 2:** Add the TS types and wrappers.
- [ ] **Step 3: Run** `cargo check`, `npx tsc --noEmit`, `npx vitest run`. Expected: clean, with 114 tests passing.
- [ ] **Step 4: Commit** `feat(app): merge commands and IPC`

---

### Task 5: Organizer state (pure functions + store)

**Files:** Create `src/features/organizer/arrange.ts`, `arrange.test.ts`, `organizerStore.ts`, `organizerStore.test.ts`.

**Interfaces:**
- Consumes: `ipc.pickMergeFiles`, `ipc.closeDocument` (Task 4; mock `ipc` in store tests with `vi.mock('../../ipc/commands')`).
- Produces:

```ts
export interface PageRef { id: string; docId: string; page: number }
export interface OrgFile { docId: string; name: string; pageCount: number; colorIndex: number }
export function movePages(pages: PageRef[], ids: ReadonlySet<string>, insertIndex: number): PageRef[]
export function removePages(pages: PageRef[], ids: ReadonlySet<string>): PageRef[]
export function removeFile(pages: PageRef[], docId: string): PageRef[]
export function selectClick(order: PageRef[], selected: ReadonlySet<string>, anchor: string | null,
  id: string, mods: { ctrl: boolean; shift: boolean }): { selected: Set<string>; anchor: string | null }
// store (useOrganizer)
open: boolean; files: OrgFile[]; pages: PageRef[]; selected: Set<string>; anchor: string | null;
undoStack: PageRef[][]; redoStack: PageRef[][]; compression: Compression;  // default 'lossless'
openOrganizer(): void; addFiles(metas: DocumentMetadata[]): void; pickFiles(): Promise<void>;
move(insertIndex: number): void; deleteSelected(): void; removeFileById(docId: string): void;
click(id: string, mods): void; selectAll(): void; clearSelection(): void; undo(): void; redo(): void;
setCompression(c: Compression): void; close(keepDocId?: string): Promise<void>;
```

Semantics:
- `movePages` with `insertIndex` = a gap index in the **original** list (0 … length). The selected items keep their relative order and land as one block at that gap. Unselected items keep their order.
- `selectClick`:
  - plain click → just `{id}`, anchor = id
  - ctrl → toggle id, anchor = id
  - shift → the range from anchor to id in `order` (replacing the selection; ctrl+shift adds the range), anchor unchanged
  - shift with no anchor → plain click.
- Store: every change to `pages` pushes the previous array (keep ≤ 100), clears redo, and prunes `selected` to ids still present.
  - `addFiles` gives new colorIndex values cycling through 0–7 and appends each file's pages in order. It ignores a docId already present.
  - `removeFileById` is undoable. The file chip stays until close if the undo stack still references it; the builder may simply keep `files` as is and hide chips with 0 pages.
  - `close(keepDocId)` calls `closeDocument` for every file except `keepDocId`, then resets.

- [ ] **Step 1: Failing tests:**
  - `arrange.test.ts`, using pages p0…p5 from two docs:
    - moving `{p4}` to 0 → p4,p0,p1,p2,p3,p5
    - moving scattered `{p1,p4}` to 6 → p0,p2,p3,p5,p1,p4
    - moving `{p1,p4}` to 3 → p0,p2,p1,p4,p3,p5
    - moving `{p2,p3}` to 3, inside its own block → unchanged
    - moving `{p2}` to 2 → unchanged
    - an empty set → unchanged
  - `removePages` and `removeFile`.
  - All four `selectClick` modes, including shift from a higher anchor to a lower id.
  - `organizerStore.test.ts`:
    - `addFiles` appends pages and dedupes a docId
    - `move` then `undo` then `redo`
    - `deleteSelected` is one undo step and clears the selection
    - the history cap is 100
    - `close('d2')` calls `closeDocument` for the other files but not d2
    - the default compression is `'lossless'`
- [ ] **Step 2: Run** `npx vitest run src/features/organizer`. Expected: FAIL. **Step 3: Implement.** **Step 4: Run** `npx vitest run` and `npx tsc --noEmit`. Expected: PASS. **Step 5: Commit** `feat(organizer): page arrangement state`

---

### Task 6: Organizer UI and wiring

**Files:** Create `src/features/organizer/Organizer.tsx`, `PageGrid.tsx`, `PageThumb.tsx`, `thumbnails.ts`, `organizer.css`. Modify `src/App.tsx`, `src/features/viewer/Toolbar.tsx`, `src/stores/documentStore.ts` (a way to load an already-open `DocumentMetadata`; the existing `load(meta)` probably suffices).

**Interfaces:**
- Consumes: `useOrganizer` (Task 5), `ipc.mergeDocuments` / `MergeResult` (Task 4), `loadPdf` from `features/viewer/pdfjs`, `ipc.readDocumentBytes`.
- Produces: `thumbnails.ts` exports `getThumbnail(docId: string, page: number, widthPx: number): Promise<string>` (an object URL, cached per `docId:page:width`; one pdf.js document per docId, loaded once) and `releaseThumbnails(docIds: string[]): void` (revokes the URLs and destroys the pdf.js docs).

Behaviour (from the spec §4):
- **Toolbar:** a **Merge / Organize** button, enabled with or without a document open. It calls `openOrganizer()`. While the organizer is open, `App` renders `<Organizer/>` in place of the viewer, and the viewer's key handler returns early, the same way it does for the watermark dialog.
- **Header:** Add files…, file chips (colour, name, page count, ✕), Undo, Redo, Delete selected (disabled when nothing is selected), Compression `<select>`, **Save as…** (disabled when there are 0 pages), Close.
  - Compression `<select>` labels, verbatim: `Off`, `Lossless (no quality change)`, `Normal (smaller images)`, `Strong (smallest, lower image quality)`.
- **Grid:**
  - **Tiles:** ~140 px tiles, each with a 4 px colour bar for its file and the label `<file name> · p<n>`. A selected tile shows a highlight. Thumbnails load via `IntersectionObserver` and show a placeholder until loaded.
  - **Clicks:** clicking a tile calls `click` with the ctrl/meta and shift modifiers.
  - **Dragging:** HTML5 drag-and-drop. Dragging an unselected tile first selects only it. The insertion marker shows at the gap nearest the pointer, and dropping calls `move(gapIndex)`. The grid auto-scrolls near its top and bottom edges.
- **Keys while open:** Delete/Backspace → deleteSelected; Ctrl+A → selectAll; Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y → undo and redo; Esc → clearSelection. Keys are ignored while focus is in the `<select>`.
- **Drop routing:** in `App`'s `onDocumentOpened` handler, if the organizer is open, the opened meta goes to `addFiles([meta])` instead of the viewer.
- **Save:** `ipc.mergeDocuments({ pages: pages.map(({docId,page}) => ({docId,page})), compression })`.
  - On success, show the notice `Saved <name> — <n> pages, <inputMB> MB → <outMB> MB` (1 decimal) plus any warnings, with an **Open in editor** button.
  - **Open in editor:** `close(result.opened.docId)`, then `useDocumentStore.getState().load(result.opened)`.
  - Show errors in the same notice area.
- **Empty state:** the text `Add PDF files to merge`, the Add button, and `or drop them here`.
- **Close:** `releaseThumbnails` for all files, then `close(currentViewerDocId)` so the viewer's own document stays open.

- [ ] **Step 1:** Implement. **Step 2: Run** `npx tsc --noEmit`, `npx vitest run`, `npx vite build`; all clean. **Step 3:** List in the report the manual checks below that remain for the human. **Step 4: Commit** `feat(organizer): merge / organize screen`

Manual checks (human, `npm run tauri dev`):
- add 3 PDFs including a scan; Ctrl-select pages from two files and drag them to the front; Shift-select a range and delete it; undo; drop another PDF onto the window;
- save at Lossless and at Strong and compare the sizes;
- open the result in Edge; Open in editor, then watermark it.

---

### Task 7: Docs and final verification

**Files:** Modify `ARCHITECTURE.md` (§1 layout: `merge.rs`, `compress.rs`, `features/organizer/`; §2 IPC table: the two new commands; §0 clarification: merge drops outlines/AcroForm with a warning, compression levels and the "only if smaller" rule, the `image` crate added to the engine; Implementation status ✅ line), `README.md` (features list: Merge / Organize).

- [ ] **Step 1:** Update the docs. **Step 2: Run** `cargo test -p pdf-engine`, `cargo check`, `npx vitest run`, `npx tsc --noEmit`, `npx vite build`. All green. **Step 3: Commit** `docs: merge / organize`
