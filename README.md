# pdfreader

A desktop PDF reader and editor built with [Tauri v2](https://tauri.app) (Rust) and React + TypeScript.

## Features

- Fast, virtualized PDF viewing with text selection and zoom (pdf.js)
- Fill in PDF form fields
- Annotation tools: highlight, ink, text box, rectangle / cover, image stamp
- **Watermark / Stamp**: custom text as a diagonal full-page watermark or a bordered rubber stamp, with color, opacity, rotation and size; apply to all pages, the current page or a custom range (e.g. `1-3, 7`)
- **Merge / Organize**: combine pages from several PDFs into one file; reorder by dragging, rotate, delete or add pages, with optional compression (Lossless by default, or Normal / Strong image downsampling). Bookmarks and fillable form fields are not carried over (you are warned)
- Undo / redo
- Export flattens everything into the PDF's page content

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
