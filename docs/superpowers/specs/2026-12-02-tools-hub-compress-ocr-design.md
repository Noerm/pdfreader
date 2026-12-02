# Tools Hub, Compress PDF and OCR — Design

Date: 2026-12-02 · Status: awaiting approval

## Intent

The app gets a **Tools hub**: a home screen with tabs and a grid of tool cards. From it, users start the tools that
already exist (Edit, Watermark / Stamp, Merge / Organize) and four new ones:

| Tool | What it does |
|---|---|
| **Compress PDF** | Makes one PDF smaller at a chosen level and shows the size before and after. |
| **PDF OCR** | Makes a scanned PDF searchable and copyable by adding an invisible text layer. The page pixels are not touched. |
| **Scan to PDF** | Builds a PDF from image files, the camera or a scanner, with optional OCR. |
| **Image to Text** | Reads the text in images and lets the user copy it or save it as `.txt`. |

OCR covers **English, Malay and Chinese (Simplified)**, works offline, and runs on Windows, macOS and Linux.

## Goals

- **Tools hub:**
  - shows when no document is open, in place of today's "Open a PDF to start" screen;
  - can be reached at any time from a new **Tools** button on the toolbar;
  - has the tabs All, Optimize, Convert, Organize and Edit;
  - each card shows format badges (for example `PDF`, or `JPG PNG → PDF`), a name and a one-line description.
- **Compress PDF:**
  - pick a PDF (or use the open one);
  - choose Lossless (default), Normal or Strong;
  - **Save as…** shows "18.4 MB → 6.1 MB (−67%)";
  - bookmarks, links and form fields are kept, unlike Merge.
- **PDF OCR:**
  - pick a PDF and the languages, then run;
  - shows progress per page and can be cancelled;
  - **Save as…** writes a copy where text can be searched, selected and copied in any viewer;
  - pages that already have text are skipped by default.
- **Scan to PDF:**
  - add pages from image files, the camera or a scanner;
  - reorder, rotate by 90° and delete pages;
  - choose the page size (Fit to image, A4, Letter);
  - optional OCR;
  - **Save as…**
- **Image to Text:**
  - add images (from files or the camera) and run OCR;
  - the text appears in an editable box with **Copy** and **Save as .txt…** buttons.
- After saving, every PDF tool offers **Open in editor**, as Merge does today.

## Non-goals (this version)

- Converting to or from Word, Excel or PowerPoint.
- Compressing images or video, and transcribing audio or video (decided with the user).
- Detecting document edges, correcting perspective and cleaning up camera photos. v1 only rotates and crops by hand.
- OCR in Tamil, Jawi or other scripts. The design lets more languages be added later by dropping in another
  `.traineddata` file.
- Editing the recognized text inside the PDF. The text layer is invisible and only for search and copy.
- Encrypted PDFs. They are refused with the same message as Export and Merge.

## Anti-goals

- Sending documents to any server. OCR runs entirely on the user's machine, and the CSP keeps `connect-src` limited to `'self'`.
- Changing what a page looks like. PDF OCR only appends invisible text, and Compress follows the existing rule that an image
  is kept only if the new version is smaller.
- Loading OCR code or language data from a CDN. Everything is bundled with the app.
- Freezing the UI. OCR runs in Web Workers, and PDF work runs on Rust's blocking pool.

## Constraints found in the code

- `merge.rs` already has `Compression { Off, Lossless, Normal, Strong }` and `apply_compression()`. Compressing one file
  through `merge` would drop bookmarks and form fields, so Compress PDF needs its own engine entry point that keeps the catalog.
- **Base-14 Helvetica only encodes Latin-1** (ARCHITECTURE.md, clarification 2). Chinese OCR text cannot be written with it.
- The **CSP** (`tauri.conf.json`) has `script-src 'self'` and does not allow WebAssembly. Adding
  `'wasm-unsafe-eval'` is required. `worker-src 'self' blob:` and `connect-src 'self'` are already enough.
- **Rust owns all dialogs and paths.** Images must be picked and read through Rust commands, like PDFs.
- New commands must be added to `build.rs` and `capabilities/default.json`.
- The `image` crate (jpeg and png) is already an engine dependency.
- `canvas/coords.ts` already converts between viewport pixels and PDF points, including `/Rotate` and the CropBox. OCR word boxes
  reuse it.
- The app shell (`App.tsx`) switches between whole-screen modes with a flag (the organizer). The hub and the new tools
  follow the same pattern.

## Approaches considered (OCR)

| | Approach | Trade-off |
|---|---|---|
| **A (picked by user)** | `tesseract.js` (Tesseract compiled to WebAssembly) in Web Workers, bundled locally | Same results on every OS, works offline, no native build. Adds roughly 15–35 MB to the installer for the core and the 3 languages, and is about 2–3× slower than native Tesseract. |
| B | Built-in OS OCR (Windows.Media.Ocr, macOS Vision) | No download, but separate code per OS, different results per OS, and no Linux. |
| C | Native Tesseract through Rust bindings | Fastest, but packaging libtesseract and leptonica for 3 OSes is hard. |

For the searchable layer, the text is written the way Tesseract's own PDF renderer does it:

- a tiny embedded **"glyphless" font** (Type0 / CIDFontType2, Identity-H) that has one empty glyph;
- a `ToUnicode` map that turns each code back into the original character;
- text render mode 3, which is invisible.

Viewers then search and copy real Unicode for **any** script, including Chinese, without bundling a multi-megabyte CJK font.

## Design

### 1. Tools hub (`src/features/hub/`)

- `tools.ts` is a static list: `{ id, title, description, category, badges, run() }`. Adding a tool means adding one entry.

| Tab | Cards |
|---|---|
| Optimize | Compress PDF, PDF OCR |
| Convert | Scan to PDF, Image to Text |
| Organize | Merge / Organize |
| Edit | Edit PDF (open in viewer), Watermark / Stamp |

  The All tab shows all seven cards.
- `Hub.tsx` has a tab bar (a `role="tablist"` that works with the arrow keys) and a responsive card grid. Cards are buttons. Colours and
  badges use the app's own tokens in `styles.css`; no third-party branding.
- A card that needs a PDF (Compress, PDF OCR, Watermark) uses the open document if there is one. Otherwise it opens the
  picker first.
- The app's mode becomes `'viewer' | 'hub' | 'organizer' | 'compress' | 'ocr' | 'scan' | 'imageText'`, held in a small
  `stores/appModeStore.ts`. This replaces the organizer's own `open` flag in `App.tsx`; the organizer's store keeps its data. Global
  shortcuts run only in `viewer` mode.

### 2. Compress PDF

**Engine** (`compress.rs`):
```rust
pub fn compress(input: &[u8], level: Compression) -> Result<ExportOutput>
```
- Load the document and refuse it if it is encrypted.
- Run the same steps as `merge::apply_compression`. That function moves into `compress.rs` and becomes `pub(crate)`, and merge
  calls it from there.
- Keep the catalog, outlines, AcroForm and names. Unlike merge, nothing is dropped.
- `Off` is not offered in this tool.

**Command** `compress_document { docId, level, suggestedFileName? }` → `CompressResult | null`:
- shows the save dialog first, with the default name `<name>-compressed.pdf`;
- runs on the blocking pool and writes atomically;
- refuses to overwrite the source;
- returns `ExportResult + inputBytes + opened`.

**UI** (`features/compress/`):
- a file card;
- level radio buttons with a one-line explanation for each;
- **Save as…**;
- the result notice. If the output is not smaller, it says "This file is already well compressed".

### 3. OCR core (`src/features/ocr/`)

- **Bundled assets** under `public/tesseract/`, served at `/tesseract/`:
  - `worker.min.js`;
  - the `tesseract-core` wasm (SIMD and non-SIMD builds);
  - `eng.traineddata.gz`, `msa.traineddata.gz`, `chi_sim.traineddata.gz`.
  - Pinned with `tesseract.js@5.1.1`. `createWorker` gets `workerPath`, `corePath` and `langPath` pointing at
    `/tesseract/`, and `cacheMethod: 'none'`.
- **CSP:** add `'wasm-unsafe-eval'` to `script-src`. Nothing else changes.
- **`ocrEngine.ts`:** a `Tesseract.createScheduler()` with `min(4, navigator.hardwareConcurrency - 1)` workers, created
  lazily on first use and terminated when the tool closes.
  - API: `recognize(image: ImageBitmap | Blob, langs: OcrLang[], signal): Promise<OcrPage>`.
  - `OcrPage = { width, height, words: { text, bbox: {x0,y0,x1,y1}, baseline, confidence }[], text }`.
- **Languages:** `OcrLang = 'eng' | 'msa' | 'chi_sim'`, with a multi-select in each OCR tool. The default is English + Malay, and
  the last choice is remembered (in try/catch `localStorage`).
- **Cancel:** an `AbortSignal` stops queueing pages. Pages already finished are kept, so the user can still save a
  partial result if they choose to.

### 4. Engine: invisible text layer (`ocr_layer.rs`)

```rust
pub struct OcrWord { pub text: String, pub x: f64, pub y: f64, pub width: f64, pub height: f64, pub angle: f64 }
// x,y = baseline-left in unrotated PDF user space (pt); angle = degrees CCW (0, 90, 180, 270 for page /Rotate)
pub struct OcrPageLayer { pub page: u32, pub words: Vec<OcrWord> }
pub fn add_text_layer(input: &[u8], layers: &[OcrPageLayer], level: Compression) -> Result<ExportOutput>
```

- **Font:** add one glyphless font object per document, shared by every page:
  - a Type0 font with `/Encoding /Identity-H`;
  - a descendant CIDFontType2 with `/DW 500` and `CIDToGIDMap` sending every CID to glyph 1;
  - an embedded TrueType that has one empty glyph. Use Tesseract's `pdf.ttf`, which is Apache-2.0, with attribution in `THIRD_PARTY.md`.
  - a `ToUnicode` CMap that maps each CID to the same UTF-16 code unit.
- **Text per word:**
  - `BT /Focr <size> Tf 3 Tr <cos sin -sin cos x y> Tm <Tz> Tz <hex UTF-16BE> Tj ET`;
  - `size` = the box height × 0.8;
  - `Tz` stretches the run so it is exactly as wide as the box. That makes highlighting match the printed word.
- **Writing:** the layer is appended as a new content stream with its own `q … Q`. The existing page content is never parsed
  or rewritten. The new stream uses the same writer path as `flatten.rs`.
- **Validation:** page numbers must be in range, and coordinates must be finite. Words that are empty or only whitespace are skipped.
- **Command** `ocr_document { docId, layers, compression, suggestedFileName? }`. It shows the save dialog first, with the default name
  `<name>-ocr.pdf`, then works like `compress_document`.

**Frontend flow:**
1. For each page, check `page.getTextContent()`. If the page has 20 or more non-space characters and "Skip pages that already have text" is on,
   skip the page.
2. Render the page with pdf.js at 300 DPI (scale 300/72). Cap it at 40 MP, and lower the scale if it would be bigger.
3. Send the result to the scheduler as an `ImageBitmap`.
4. Convert each word box from pixels to PDF points with `coords.ts`, using the inverse of the viewport transform. The baseline comes
   from Tesseract's `baseline` if it has one, otherwise from `y1 − 0.2·height`. `angle` comes from the page's `/Rotate`.
5. Show progress as "Page 7 of 42". Once all pages are done, **Save as…** calls `ocr_document`.

### 5. Images in Rust (shared by Scan to PDF and Image to Text)

- **`pick_images`** opens a native multi-select dialog that accepts JPG, JPEG and PNG, and returns
  `{ opened: ImageMeta[], failed }`.
  - Each image's bytes are kept in `AppState.images` (id → bytes), with a limit of 50 MB per file.
  - The image is checked once with `image::ImageReader::with_guessed_format().into_dimensions()`. Images over 100 MP are refused.
  - `ImageMeta = { imageId, fileName, width, height, format, byteLength }`.
- **`read_image_bytes { imageId }`** returns a raw `ipc::Response`, the same as `read_document_bytes`.
- **`add_image_bytes { bytes, format }`** stores a camera or scanner capture and returns `ImageMeta`. It uses a binary IPC body,
  is limited to 50 MB, and checks the format by sniffing the bytes.
- **`release_images { imageIds }`** frees the stored bytes when a tool closes.

### 6. Scan to PDF (`features/scan/`)

**Engine** (`images_to_pdf.rs`):
```rust
pub enum PageSize { FitImage, A4, Letter }
pub struct ImagePage { pub bytes: Vec<u8>, pub rotation: u16 /* 0/90/180/270 */ }
pub fn images_to_pdf(pages: &[ImagePage], size: PageSize, layers: &[OcrPageLayer], level: Compression) -> Result<ExportOutput>
```
- **JPEG** is embedded as-is with `DCTDecode`. Its colour space comes from the SOF marker. CMYK JPEGs get a `/Decode` array if they are
  Adobe-inverted.
- **PNG** is decoded and stored as `FlateDecode` RGB or Gray. Alpha goes into an `/SMask`.
- **Page size:** `FitImage` uses the image size at its stated DPI (pHYs or JFIF), or 150 DPI if none is stated. A4 and Letter fit the image
  inside 18 pt margins.
- **Rotation** is applied with the image matrix, so the pixels are never re-encoded.
- **OCR:** the frontend recognizes the rotated image and maps each word box from image pixels to page points. It uses the same
  placement maths (`placement.ts`, which mirrors the Rust code and is unit-tested on both sides). The layers are written with
  `ocr_layer.rs`.

**Command** `images_to_pdf { pages: {imageId, rotation}[], pageSize, layers, compression }`. It shows the save dialog first, with the default name
`scan.pdf`.

**UI:**
- a page grid that reuses the organizer's `PageGrid`, drag code, `arrange.ts` and undo stack;
- per-page actions to rotate left, rotate right and delete;
- a header with **Add images…**, **Camera…**, **Scanner…**, page size, the OCR checkbox with languages, the compression level and
  **Save as…**.

**Camera (phase 4):**
- A `CameraDialog` uses `getUserMedia({ video: { facingMode: 'environment', width: 1920 } })`. It shows a live preview, the
  shutter takes a frame with `ImageCapture` or a canvas, and the user can then crop by hand, retake or keep it. Kept captures
  are stored as JPEG at quality 0.92 through `add_image_bytes`.
- **macOS:** add `NSCameraUsageDescription` to `Info.plist`, and the `com.apple.security.device.camera` entitlement for
  hardened-runtime builds.
- **Windows:** WebView2 asks the user for permission itself.
- **Linux:** WebKitGTK media streams may be disabled. If `getUserMedia` is missing, the Camera button is hidden.

**Scanner (phase 5, needs its own short spike first):**
- `scan_pages { device?, dpi, color }` returns `ImageMeta[]`. The UI asks for these settings in a dialog.
- **Windows:** WIA 2.0 through the `windows` crate, using the OS's own scan dialog (`IWiaDevMgr2::GetImageDlg`) for v1.
- **macOS:** ImageCaptureCore (`ICScannerDevice`) through `objc2`. This needs `NSCameraUsageDescription` (the OS uses it for scanners too) and testing on real hardware.
- **Linux:** SANE (`libsane`) is optional. If it is not present, the Scanner button is hidden.
- This is the riskiest part. It depends on the drivers and needs physical scanners to test, so it ships last and does not block phases 1–4.

### 7. Image to Text (`features/imageText/`)

- Images can come from **Add images…**, **Camera…** or a drop on the window. A drop goes through Rust, which emits `image-opened`.
- Thumbnails are shown on the left. On the right is the recognized text, one section per image, under a heading with the file name.
- The result is a textarea the user can edit, with **Copy** and **Save as .txt…** buttons.
- **`save_text_file { text, suggestedFileName }`** shows the save dialog, then writes UTF-8 with a BOM so Windows Notepad shows Chinese correctly.
  The text is limited to 20 MB.
- An "Keep line breaks" toggle is on by default. Turning it off joins the lines inside each paragraph.

## Phases (each ships on its own)

| # | Phase | Done when |
|---|---|---|
| 1 | Tools hub + Compress PDF | The hub replaces the empty state, and the **Tools** button returns to it. Compress keeps the bookmarks of a fixture that has outlines and reports the sizes. Engine and TS tests pass. |
| 2 | OCR core + PDF OCR | A 10-page English scan becomes searchable in Chrome, Edge, Acrobat and Preview. Selecting a word highlights the printed word. Malay and Chinese words can be copied correctly. Rotated (90°) and cropped pages line up. The app works with the network off. |
| 3 | Image to Text + Scan to PDF from files | Mixed JPG and PNG files (portrait, landscape, with alpha) become a PDF in the right order and rotation, optionally with OCR. Text can be copied and saved as `.txt` and opens correctly in Notepad. |
| 4 | Camera | A capture works on Windows and macOS, and the Camera button is hidden where it isn't supported. |
| 5 | Scanner | A short spike on WIA and ImageCaptureCore first, then its own short design. |

## Testing

- **Rust engine:**
  - `compress` keeps outlines and AcroForm, Lossless output is no larger than the input, and encrypted files are refused;
  - `add_text_layer` output parses again, the original content streams are byte-identical, extracted text matches for English, Malay and
    `中文测试` (lopdf `extract_text` or a `ToUnicode` check), rotated pages work, and pages out of range are refused;
  - `images_to_pdf` embeds a JPEG unchanged, a PNG with alpha gets an `/SMask`, rotation and page sizes are right, and images over 100 MP are refused.
- **TS:**
  - mapping from pixels to points for rotations 0, 90, 180 and 270 and for cropped pages;
  - placement for each page size;
  - hub tabs and filtering;
  - the language preference store;
  - cancelling OCR keeps the finished pages;
  - the join-lines function.
- **Manual (human, `npm run tauri dev`):** the phase checklists above on Windows and macOS. Measure seconds per page at 300 DPI and the
  installer size before and after the OCR assets.

## Calls made by the designer (please check)

- Hub tabs: All / Optimize / Convert / Organize / Edit. The hub is the start screen when no file is open.
- Compress PDF offers Lossless, Normal and Strong (no Off), and keeps bookmarks and forms.
- OCR at 300 DPI. Pages that already have text are skipped by default. English + Malay are on by default; Chinese is opt-in because it is slower.
- Language data: `tessdata_best_int` (the tesseract.js default, more accurate). Switching to `tessdata_fast` would roughly
  halve the size if the installer gets too large. The size should be measured in phase 2.
- Camera photos are only rotated and cropped by hand, with no automatic edge detection in v1.
- The scanner is phase 5 and gets its own spike and design.
- `.txt` files are saved as UTF-8 with a BOM.

## Left to the builder

- Copy Tesseract's `pdf.ttf` or generate an equivalent glyphless TrueType in code.
- Whether the OCR placement maths lives in one shared module or is mirrored in TS and Rust (as `standardFonts.ts` / `text.rs`
  are today).
- The worker count and memory limits after measuring a 500-page scan.
- Hub card visuals within the existing `styles.css` tokens.
