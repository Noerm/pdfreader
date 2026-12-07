# pdfreader

A desktop PDF reader and editor built with [Tauri v2](https://tauri.app) (Rust) and React + TypeScript.

## Features

- Fast, virtualized PDF viewing with text selection and zoom (pdf.js)
- Fill in PDF form fields
- Text in three fonts: Sans (Helvetica), Serif (Times) and Mono (Courier), each with bold and italic
- Annotation tools: add text, highlight, draw, rectangle / cover, signature / image, shown as an icon toolbar
- **Signature / image that fits the space**: drag a rectangle or click inside a printed box before picking the image and it is sized to fit, keeping its proportions; drag its corners to resize it later. **Transparent background** (toolbar or right-click) makes the paper behind a scanned or photographed signature see-through, and can be turned off again to get the original back
- **Correct added text easily**: with Add Text, click existing text to edit it; with Select, click a selected text box again, double-click it, or press Enter. The cursor goes where you click
- **Item menu**: a small bar above the selected item (edit, duplicate, delete, ⋯) and a right-click menu with Copy, Paste, Duplicate, Delete and Align to page (⌘/Ctrl+C, V, D)
- **Watermark / Stamp**: custom text as a diagonal full-page watermark or a bordered rubber stamp, with color, opacity, rotation and size; apply to all pages, the current page or a custom range (e.g. `1-3, 7`)
- **Merge / Organize**: combine pages from several PDFs into one file; reorder by dragging, delete or add pages, with a compression level: Off, Lossless (default), Normal or Strong (smaller images). Bookmarks and fillable form fields are not carried over (you are warned)
- **Tools hub**: a start screen with every tool as a card, grouped into tabs (Optimize, Organize, Edit); the **Tools** button returns to it from the editor
- **Compress PDF**: make one PDF smaller (Lossless, Normal or Strong), with the estimated size shown for each level before saving and the size before and after once saved; bookmarks, links and form fields are kept, the original is never changed, and if the file can't be made smaller an unchanged copy is saved
- Undo / redo
- Export flattens everything into the PDF's page content

## Compression levels

Compress PDF and the Merge / Organize screen use the same levels:

| Level | What it does | Quality |
|---|---|---|
| **Off** | Saves as is (Merge only) | Unchanged |
| **Lossless** | Removes waste (thumbnails, unused objects), removes unused characters from embedded fonts, and compresses uncompressed data | Pages look exactly the same |
| **Normal** | Lossless, plus large photos and scans re-saved as JPEG at 150 DPI | Good for sharing and email |
| **Strong** | Lossless, plus photos at 100 DPI and lower JPEG quality | Smallest file, visibly softer images |

- CMYK (print-colour) photos stay in CMYK, so colours don't shift.
- An image is replaced only if the new version is smaller, and never enlarged.
- Fonts are shrunk only when every character the document uses can be accounted for. Fonts used by fillable form fields are left whole.

## Development

Requirements: Node.js, Rust, and the [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your OS.

```sh
npm install
npm run tauri dev     # run the app
npm test              # frontend tests
cargo test -p pdf-engine --manifest-path src-tauri/Cargo.toml   # engine tests
npm run tauri build   # release build + installers in src-tauri/target/release/bundle
```

See [ARCHITECTURE.md](ARCHITECTURE.md) for the design.
