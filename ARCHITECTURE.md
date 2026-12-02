# PDF Reader & Editor — Architecture

Tauri v2 (Rust) + React/Vite (TypeScript). This document turns the decisions in
[pdfreader-prd.md](pdfreader-prd.md) into a concrete layout, contracts and roadmap.

---

## 0. Locked decisions

| Area | Decision |
|---|---|
| Working state | JSON sidecar draft in `$APP_DATA/drafts/<sha256>.json`, keyed by the SHA-256 of the source bytes |
| Export (MVP) | **Flatten**: primitives are baked into each page's `/Contents` with `/ExtGState` for alpha + `/Multiply` |
| Export (later) | **Annotations**: same primitives emitted as `/Annot` dictionaries — `PageWriter` trait already split for it |
| Plugin contract | Tools compile to 4 drawing primitives (`rect`, `path`, `text`, `image`); page structure uses 3 page ops. Rust never knows about tools |
| MVP tools | Highlight, Ink, Text Box, Rectangle/Cover, Signature/Image Stamp + Rotate, Delete, Reorder |
| Budgets | ≤ 500 pages / 150 MB, < 350 MB frontend RAM, < 16 ms pointer-to-pixel, < 800 ms flatten (100 pages, 200 annotations) |

### Clarifications made while implementing (please review)

1. **"Redaction" is a visual cover only.** A filled `RectPrimitive` paints over the content, but the text
   and images underneath remain in the content stream and can still be selected or extracted. The tool is labelled
   *Rectangle / Cover*. True redaction (removing the content under an area) is a separate engine feature for later.
2. **Base-14 Helvetica is Latin-only.** Standard fonts use WinAnsiEncoding (Latin-1 plus a few typographic
   characters). CJK, Tamil, Jawi, emoji and similar text cannot be encoded. The engine replaces such characters with `?` and
   returns a warning, and the Text Box tool flags them while the user types. The fix for later is to embed a TrueType subset
   (e.g. Noto Sans). Base-14 fonts are also *not embedded*, so other viewers substitute a metric-compatible font
   (usually Arial). Line breaks stay the same, but the glyph shapes can differ slightly.
3. **Page operations are not annotations.** `EditorTool.compileToPrimitives()` returns `DrawPrimitive[]`, so a
   drawing tool cannot emit "delete page". Page ops live in the document store and travel as a separate
   `pageOps` list. The 5-member `RustPrimitive` union still exists in TS, and `splitPrimitives()` separates it.
4. **Page identity is stable.** Drawing primitives and `rotate`/`delete` reference the **source page number**
   (1-based page index in the original file), which never changes. `reorder {from, to}` uses 1-based **current
   positions** and is applied in sequence. The engine draws first, then applies page ops, so annotations follow their page.
5. **No `memmap2`.** On Windows a mapped file is locked, which breaks "Save over original". `lopdf` parses
   the whole file into memory anyway. Files are read once into an `Arc<Vec<u8>>` (hard cap 512 MB) and streamed to
   pdf.js as a raw binary IPC response (no JSON encoding of bytes).
6. **Text box anchor** is the *top-left* corner of the box in PDF space. Text flows downward and wraps to `width`
   with an identical greedy algorithm in Rust ([text.rs](src-tauri/engine/src/text.rs)) and TS
   ([standardFonts.ts](src/canvas/standardFonts.ts)), using the same AFM width table. On-screen wrapping therefore matches the export.
7. **`/PieceInfo` embedding is deferred.** The sidecar works for read-only files and never touches the source.
8. **Encrypted PDFs** can be viewed by pdf.js but are rejected for export (`ENCRYPTED`), so protection is never
   silently stripped.
9. **Watermark / Stamp is dialog-launched.** The tool ([watermark.ts](src/plugins/tools/watermark.ts)) has
   `ToolMeta.inToolbar: false`; it opens from its own dialog (`features/watermark/`) and creates one annotation per chosen
   page, linked by a shared `groupId` and added as a single undo step. `TextPrimitive` gained optional `rotation`
   (degrees CCW about the top-left anchor) and `opacity`; a stamp also emits one closed `path` border
   with `lineJoin: 'miter'` (`PathPrimitive.lineJoin` is optional, default round, so older paths export unchanged). Rust still never
   knows about tools: it only sees rotated/transparent text and path primitives. The mark is flattened into page
   content like every tool, so normal viewers cannot remove it, but it is still real text that a PDF editor could
   delete. It is not a security feature.
10. **Merge / Organize is a separate engine path, not an export.** `pdf_engine::merge` copies the chosen pages from
    several sources, in order, into a new document (`merge.rs`). Outlines (bookmarks), AcroForm fields, named
    destinations and `/OpenAction` are **dropped** and a warning is returned per source
    (`Bookmarks and fillable form fields from <file> are not carried over.`). Unselected pages, their annotations and
    form data, and any references left dangling are removed, so pages removed in the organizer are not present in the merged file. Encrypted sources are
    refused, as in export. The app command refuses to overwrite any of the source files.
11. **Compression levels** (`compress.rs`, `image_codec.rs`, `fonts.rs`, `truetype.rs`): Off, Lossless (default: empty
    unused glyphs in embedded fonts, strip `/Thumb` and `/PieceInfo`, prune unused objects, Flate-compress unfiltered
    streams), Normal (JPEG q75, 150 DPI) and Strong (q50, 100 DPI). A re-encoded image is kept **only if it is
    smaller**, is never upscaled, and ineligible images (ICC/Indexed, JBIG2, masked, over 64 MP, CMYK other than
    JPEG, ...) are left untouched by the lossy pass. CMYK JPEGs are re-encoded **as CMYK**, never converted to RGB.
    Glyph pruning covers `Type0` fonts with `Identity-H/V` encoding over `CIDFontType2` (TrueType, or CFF-flavoured
    OpenType embedded as `/FontFile2`). Glyph ids never change: unused TrueType glyphs become empty, and unused CFF
    charstrings become `endchar` in a smaller CharStrings INDEX written in place, with the freed space zeroed. It is
    all-or-nothing: if any content stream can't be read with certainty (inline images, malformed tokens), no font is
    touched, and a font stays whole if it is in AcroForm `/DR` or referred to from anywhere the walk did not read. This added the `image` crate to the engine
    (the dev profile builds the image stack at opt-level 3 so debug runs stay usable).
12. **The organizer drags with pointer events.** HTML5 drag and drop is blocked in WebView2 while Tauri's
    `dragDropEnabled` is on, so `features/organizer/` implements dragging itself. While the organizer is open, files
    dropped on the window are added to it instead of being opened as documents.
13. **Tools hub and app views.** `stores/appModeStore.ts` holds the full-window view: `hub` (start screen, tool cards
    from `features/hub/tools.ts`), `viewer` or `compress`. Loading a document switches to `viewer`; the toolbar's
    **Tools** button returns to the hub without closing the document or dropping its annotations. Merge / Organize
    keeps its own `open` flag and covers whichever view is current. Viewer shortcuts run only in `viewer`.
14. **Compress PDF is single-file and keeps the catalog.** `pdf_engine::compress` runs the same levels as merge
    (`compress::apply_compression`) on one whole document, so bookmarks, form fields and links survive. lopdf writes
    no object streams, so a well-optimized source can come out *larger*; `compress_document` then writes the input
    unchanged with a warning. A save never grows the file and never overwrites the source. Compressing the viewer's
    document includes typed form values but not unsaved annotations (the screen says so). Compression now reads
    `MediaBox` and `Resources` through the page tree, since a single file's pages may inherit them.

---

## 1. Directory layout

```
pdfreader/
├─ ARCHITECTURE.md
├─ package.json / vite.config.ts / tsconfig.json / index.html
├─ src/                                 # React + TS: everything that must be fast and interactive
│  ├─ main.tsx, App.tsx                 # bootstrap + app shell
│  ├─ ipc/                              # the ONLY place that calls invoke()/listen()
│  │  ├─ types.ts                       #   DTO mirrors of src-tauri/src/models (DocumentMetadata, PageInfo, ...)
│  │  ├─ commands.ts                    #   typed wrappers: ipc.openDocument(), ipc.exportDocument(), ...
│  │  └─ errors.ts                      #   IpcError with typed AppErrorCode
│  ├─ plugins/                          # extensible tool system
│  │  ├─ primitives.ts                  #   canonical primitive types + validatePrimitive()
│  │  ├─ types.ts                       #   EditorTool, ToolSession, ToolContext, AnnotationBase
│  │  ├─ registry.ts                    #   ToolRegistry: register, shortcuts, (de)serialize, compile
│  │  ├─ index.ts                       #   createDefaultRegistry() — registers the 5 MVP tools
│  │  └─ tools/                         #   one file per tool, no cross-imports between tools
│  │     ├─ shared.ts                   #     drag-rect gesture, rect math, deserialize guards
│  │     ├─ highlight.ts  ink.ts  textBox.ts  rectangle.ts  imageStamp.ts
│     └─ watermark.ts                   #     Watermark / Stamp (dialog-launched, not in the toolbar)
│  ├─ canvas/                           # pure math, no React — unit-tested
│  │  ├─ coords.ts                      #   PDF pt ↔ CSS px ↔ backing-store px (pdf.js-compatible matrices)
│  │  ├─ smoothing.ts                   #   Catmull-Rom + radial simplification for ink
│  │  └─ standardFonts.ts               #   Helvetica/Courier metrics, WinAnsi, wrapLines (mirrors Rust)
│  ├─ features/                         # (M2–M3) UI features, each owns components + local hooks
│  │  ├─ viewer/                        #   virtualized page list, PdfPageCanvas, TextLayer, zoom
│  │  ├─ annotations/                   #   AnnotationOverlay (committed + live preview canvases), Toolbar
│  │  ├─ watermark/                     #   Watermark / Stamp dialog, store, page selection
│  │  ├─ thumbnails/                    #   sidebar thumbnails, drag-to-reorder → pageOps
│  │  ├─ hub/                           #   Tools hub: tools.ts catalogue (tabs, filtering), Hub.tsx card grid
│  │  ├─ compress/                      #   Compress PDF screen, compressStore (owns/releases picked docs), notice
│  │  ├─ organizer/                     #   Merge / Organize: arrange.ts, organizerStore, PageGrid/PageThumb, gridGap, limiter, thumbnails
│  │  └─ export/                        #   export dialog, warnings display
│  ├─ stores/                           # (M3) Zustand: documentStore, annotationStore, appModeStore (hub/viewer/compress)
│  └─ hooks/                            # (M2) usePageVisibility, useDevicePixelRatio, useShortcuts, useAutosave
└─ src-tauri/                           # Rust: native OS + file + heavy PDF mutation
   ├─ Cargo.toml                        # app crate + [workspace] containing engine/
   ├─ build.rs                          # app_manifest → per-command permissions
   ├─ tauri.conf.json                   # CSP, window, bundle
   ├─ capabilities/default.json         # least privilege: only our commands + core events
   ├─ src/
   │  ├─ main.rs / lib.rs               # builder, plugin init, drag-drop handler
   │  ├─ error.rs                       # AppError → serialized { code, message }
   │  ├─ state.rs                       # AppState: open documents (id → bytes, path, sha256)
   │  ├─ fs_util.rs                     # atomic write (tmp + rename), sha256
   │  ├─ models/mod.rs                  # IPC DTOs: DocumentMetadata, PageInfo, SavePdfPayload, ExportOptions, ...
   │  └─ commands/                      # thin #[tauri::command] adapters; no PDF logic here
   │     ├─ document.rs                 #   open_document, read_document_bytes, close_document, drop handling
   │     ├─ export.rs                   #   export_document (save dialog → engine on blocking pool → atomic write)
   │     ├─ merge.rs                    #   pick_merge_files, merge_documents (save dialog → engine merge → atomic write)
   │     ├─ compress.rs                 #   compress_document (save dialog → engine compress → atomic write)
   │     └─ drafts.rs                   #   save_draft, load_draft, delete_draft
   └─ engine/                           # `pdf-engine` crate: pure Rust, NO tauri dependency
      ├─ src/lib.rs                     #   export(), inspect()
      ├─ src/primitives.rs              #   DrawPrimitive, PageOp (serde contract) + validation
      ├─ src/writer.rs                  #   PageWriter trait (Flatten | Annotations)
      ├─ src/flatten.rs                 #   content-stream writer, ExtGState/Font/XObject caches
      ├─ src/annots.rs                  #   /Annot writer (post-MVP stub, mapping documented)
      ├─ src/merge.rs                   #   merge(): pages from several sources, drops outlines/AcroForm with a warning
      ├─ src/compress.rs  image_codec.rs #   compress() for one file + levels Off/Lossless/Normal/Strong, JPEG re-encode if smaller
      ├─ src/fonts.rs  truetype.rs      #   Lossless: glyph usage walk (strict content lexer) + TrueType/CFF glyph pruning
      ├─ src/page_ops.rs                #   rotate / delete / reorder + page-tree rebuild
      ├─ src/resources.rs               #   inherited attributes, page-local resource merging
      ├─ src/text.rs  image.rs  content.rs  pdfobj.rs  inspect.rs  error.rs
      └─ tests/engine.rs                #   round-trip tests + perf budget test
```

The engine is its own crate so it can be unit-tested and benchmarked without building Tauri, and reused later by a
CLI for batch jobs (watermarking).

---

## 2. IPC contract

All commands return `Result<T, AppError>`. Errors arrive in TS as `{ code, message }` and are rethrown as `IpcError`.
**The frontend never sends a filesystem path.** Rust shows the native open/save dialogs itself, and dropped
files are opened from the OS event. A compromised webview therefore cannot read or write arbitrary paths.

| Command | Args (TS) | Returns | Notes |
|---|---|---|---|
| `open_document` | — | `DocumentMetadata \| null` | native picker; `null` = cancelled |
| `read_document_bytes` | `{ docId }` | `ArrayBuffer` | raw `ipc::Response`, fed to `pdfjs.getDocument({ data })` |
| `close_document` | `{ docId }` | `void` | frees bytes |
| `export_document` | `{ payload: SavePdfPayload }` | `ExportResult \| null` | save dialog, engine runs on blocking pool |
| `pick_merge_files` | — | `PickMergeResult` | multi-select picker; `{ opened: DocumentMetadata[], failed: { name, message }[] }`, both empty = cancelled |
| `merge_documents` | `{ payload: MergePayload }` | `MergeResult \| null` | save dialog, merge on blocking pool, atomic write; refuses to overwrite a source; result includes `inputBytes` and `opened` (the merged file already loaded) |
| `compress_document` | `{ payload: CompressPayload }` | `CompressResult \| null` | save dialog (`<name>-compressed.pdf`), single-file compression on blocking pool, atomic write; refuses to overwrite the source; writes the input unchanged if compression would not make it smaller; same result shape as `merge_documents` |
| `estimate_compressed_size` | `{ docId, compression }` | `number` | bytes `compress_document` would write (runs the real compression in memory, writes nothing; capped at the input size). The Compress screen runs it for each level, one at a time, and shows the results beside the options |
| `save_draft` | `{ draft: DraftDocument }` | `void` | atomic write |
| `load_draft` | `{ sha256 }` | `DraftDocument \| null` | sha256 validated as 64 hex chars (no path traversal) |
| `delete_draft` | `{ sha256 }` | `void` | |
| event `document-opened` | — | `DocumentMetadata` | emitted after a PDF is dropped on the window (while the organizer is open, the frontend adds it to the organizer instead of the viewer) |

Wire format: camelCase fields, enums as lowercase strings, primitives tagged by `kind`, page ops by `op`,
image bytes as base64 (`dataBase64`).

---

## 3. Plugin contract

```ts
interface EditorTool<A extends AnnotationBase> {
  meta: { id, label, icon, shortcut?, cursor?, description? };
  activate(ctx: ToolContext): ToolSession;           // onPointerDown/Move/Up/onCancel/dispose
  render(g: CanvasRenderingContext2D, a: A, view): void; // g already in PDF space
  hitTest(a: A, p: PdfPoint, tolerancePt: number): boolean;
  bounds(a: A): PdfRect;
  serialize(a: A): AnnotationJSON;  deserialize(json): A;
  compileToPrimitives(a: A): DrawPrimitive[];          // the ONLY bridge to Rust
}
```

Rules:
- Tools receive pointer events **already converted to PDF points** (`ToolPointerEvent.point`) and store
  annotations in PDF space. Tools never see CSS pixels, zoom or DPR.
- Tools never mutate stores. They call `ctx.setPreview()` while the user is drawing and `ctx.commit()` once. The host wraps
  `commit` in an `AddAnnotation` command on the undo stack.
- Annotations of unknown `tool` ids (e.g. from a newer build) are preserved as raw JSON in drafts, never dropped.
- Adding a tool = one file in `plugins/tools/` + one `registry.register()` call. No Rust changes.

---

## 4. Coordinate & DPI pattern

Three spaces, and exactly one source of truth:

```
PDF user space (pt, origin bottom-left, y up, unrotated)   ← annotations are stored here, always
        │  pdfToCss = viewport matrix(viewBox=CropBox, rotation, scale)     (identical to pdf.js PageViewport.transform)
        ▼
CSS px  (origin top-left of the page element)              ← layout, pointer events, DOM text layer
        │  × effectiveDpr  (devicePixelRatio, reduced if the backing store would exceed maxPixels)
        ▼
Backing store px (canvas.width/height)                     ← pixels actually rasterized
```

- **Pointer in:** `clientToPdf(clientX, clientY, pageElement.getBoundingClientRect(), transform)` → PDF pt.
- **Render out:** `ctx.setTransform(...canvasTransformForPdf(transform, effectiveDpr))` and draw in PDF units.
  Line widths and font sizes are in points, so they scale with zoom automatically.
- **Zoom / resize / DPR change:** only `scale` or `dpr` change. Matrices are recomputed and canvases redrawn from the stored
  annotations. Nothing is re-projected, so positions never drift.
- **Page `/Rotate` and CropBox offsets** are inside the matrix, so annotations remain in unrotated user space. Rust
  draws them in that same space, which keeps exports exact for rotated and cropped pages.
- Canvas text is drawn through a local `scale(1, -1)` because PDF space is y-up.

---

## 5. Rendering & performance budget

- **Virtualization:** only visible pages ± 2 are mounted. Unmounted pages set `canvas.width = canvas.height = 0`
  (releases GPU memory immediately) and call `page.cleanup()`. A 500-page document then holds ~5 canvases.
- **Per page, 3 stacked layers:** pdf.js canvas (re-rendered only on zoom/DPR) → DOM text layer → annotation overlay with
  two canvases: *committed* (redrawn on change) and *live* (redrawn per pointer move, only the active stroke).
  This is how a frame stays under 16 ms while drawing.
- **Pointer events:** use `getCoalescedEvents()` for ink and run work in `requestAnimationFrame`. The overlay's
  `pointer-events` is `none` when the Select/Text tool is active, so text selection reaches the text layer.
- **Rust:** export runs on `spawn_blocking`. Content streams and images are Flate-compressed. ExtGState, fonts and images are
  deduplicated per document (one signature PNG stamped on 50 pages is stored once).

---

## 6. Persistence

- **Autosave:** `useAutosave` debounces 1.5 s after the last history change → `save_draft`
  (`{ schemaVersion, docSha256, updatedAtMs, annotations, pageOps }`). Written atomically (tmp + rename).
- **Restore:** on open, `load_draft(sha256)`. A match means the exact same bytes, regardless of path or rename.
- **Export:** `export_document` with `mode: "flatten"`. "Save over original" is safe because the source is held in memory,
  not mapped, and the write is atomic.

---

## 7. Roadmap & acceptance criteria

| # | Milestone | Done when |
|---|---|---|
| 1 | Tauri init + security | App launches; capability lists only our 10 commands; CSP blocks remote scripts; open/save dialogs are Rust-side; a path string sent via devtools `invoke` cannot read a file |
| 2 | PDF.js pipeline + virtualization | 500-page / 150 MB file scrolls at 60 FPS; heap < 350 MB after scrolling end-to-end; zoom 25–400 % stays crisp at DPR 1, 1.5, 2; text selectable |
| 3 | Overlay + undo/redo | 5 tools working; annotation positions identical at every zoom and after window resize/rotation; undo/redo across add/move/delete/page ops; pointer-to-pixel < 16 ms (Performance panel) |
| 4 | Rust engine | `cargo test` green; `perf_budget` test < 800 ms in release; exported file opens in Acrobat, Chrome, Edge, and macOS Preview with matching visuals |
| 5 | Autosave + export workflow | Kill the app mid-edit → reopen → annotations restored; rename file → draft still found; export over original succeeds on Windows |

### Implementation status (this commit)

- ✅ Engine crate: primitives, validation, flatten writer, page ops, inspect, tests (incl. perf budget)
- ✅ Tauri shell: DTOs, AppError, state, commands, capabilities, CSP
- ✅ TS: IPC bridge, primitive types, plugin contract, registry, 5 MVP tools, coordinate math, font metrics, unit tests
- ✅ M2 viewer: `features/viewer/` (virtualized PdfViewer, PdfPage canvas + text layer, zoom toolbar),
  `stores/documentStore.ts`, `hooks/useDevicePixelRatio.ts`, pdf.js CMaps/standard fonts served under `/pdfjs/`
- ⏳ M2 remaining: thumbnails sidebar, 150 MB / 500-page performance measurement in the real app
- ✅ Form filling: AcroForm fields render as live inputs (pdf.js AnnotationLayer + `annotationStorage`);
  on export `pdf.saveDocument()` bytes go to Rust via `set_form_bytes` and become the export source
- ✅ M3 core: `features/annotations/` overlay hosting the plugin tools, inline text editor, select/move/
  double-click edit, `stores/annotationStore.ts` undo/redo, Save as… (`features/export/saveAs.ts`)
- ✅ Watermark / Stamp: dialog-launched tool, per-page annotations (one undo step), rotated/transparent text +
  stamp border primitives, engine export test (`exports_watermark_and_stamp_primitives`)
- ✅ Merge / Organize: toolbar "Merge / Organize" opens a page grid (reorder, delete, add files, drop files),
  engine `merge` + compression levels, `pick_merge_files` / `merge_documents` commands, engine and frontend tests
- ✅ Tools hub + Compress PDF: start screen with category tabs and tool cards, **Tools** button in the editor,
  engine `compress` (keeps bookmarks/forms), `compress_document` command, engine and frontend tests
- ⏳ M3 remaining: autosave drafts hook, unsaved-changes prompt on close, thumbnails
- ⏳ Post-MVP: `/Annot` writer, embedded TrueType fonts, true redaction, printing
- ⏳ Next (see `docs/superpowers/specs/2026-12-02-tools-hub-compress-ocr-design.md`): PDF OCR, Image to Text,
  Scan to PDF (files, camera, scanner)
