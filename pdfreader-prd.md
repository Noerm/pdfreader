You are a senior systems and desktop application architect specializing in Tauri v2, Rust, and modern React/TypeScript.

I want to build a cross-platform desktop PDF Reader & Editor using Tauri (Rust backend) and React + Vite (TypeScript frontend). The application must support high-performance PDF rendering, interactive vector/text annotations, structural page manipulation, and local filesystem persistence. 

The architecture must enforce a strict separation of concerns between native OS/file operations (Rust) and high-speed UI/canvas interactions (React/TS), built around a modular plugin/tool system that makes adding future capabilities (e.g., OCR with Tesseract, cryptographic digital signatures, AI document parsing, batch watermarking) straightforward and isolated.

---

### 1. Architectural Boundaries & Division of Labor

#### Rust Backend (`src-tauri`)
- **Native File I/O & Streaming:** Direct, secure access to the host filesystem via native dialogs, memory-mapped files (`memmap2`), or chunked buffer reads to handle large documents without memory exhaustion.
- **Heavy Document Mutations:** Low-level structural operations using Rust crates (e.g., `lopdf` or `pdf`):
  - Splitting, merging, page extraction, deletion, and rotation.
  - Flattening vector annotations, stamping, or baking metadata onto raw PDF byte streams.
- **Secure Native Capabilities:** Native menu bars, global keyboard shortcuts, cross-platform printing dialogs, file drop events, and thread-pool execution for CPU-intensive background tasks.
- **Tauri IPC Bridge:** Strongly-typed Command/Event pattern with serializable payloads (via `serde`), returning structured `Result<T, AppError>`.

#### Frontend (`src`)
- **Rendering Pipeline:** Viewport-aware, virtualized page rendering with zoom, smooth scrolling, text selection, and thumbnail previews (`pdfjs-dist`).
- **Annotation & Interaction Layer:** An isolated HTML5 Canvas or Fabric.js overlay synchronized precisely to PDF coordinate systems (handling scale factors and DPI/device pixel ratios).
- **State & Action Management:** Decoupled stores (e.g., Zustand) tracking document status, active tool states, undo/redo command history, and unsaved changes.

---

### 2. Core Requirements & Deliverables

#### 1. Complete Directory & File Architecture
Provide a production-ready, feature-based project layout covering both:
- `src-tauri/`: Modules for `commands/`, `models/`, `engine/` (PDF mutation), and `error.rs`.
- `src/`: Modular UI architecture showing `features/` (viewer, annotations, thumbnails), `canvas/`, `plugins/` (extensible tool system), `stores/`, and `hooks/`.
- Clear, concise annotations explaining the role of each directory.

#### 2. Tauri IPC Interface Contract
- **Rust Commands & DTOs:** Rust structs with `#[derive(Serialize, Deserialize)]` representing:
  - `DocumentMetadata`, `PageInfo`, `SavePdfPayload`, `ExportOptions`.
- **Frontend IPC Wrapper:** Strictly-typed TypeScript bridge functions invoking `@tauri-apps/api/core` with typed input and output contracts.

#### 3. Pluggable Tool & Annotation Architecture
- Design a TypeScript plugin/registry contract (`EditorTool` interface) allowing any new annotation tool (e.g., `HighlightTool`, `SignatureTool`, `TextBoxTool`) to register:
  - Tool metadata (id, icon, shortcut).
  - Canvas event handlers (`onPointerDown`, `onPointerMove`, `onPointerUp`).
  - Serializer/deserializer to and from the canonical JSON annotation format.
  - Rust-side mutation mapping when flattening back into the PDF.

#### 4. Coordinate System & DPI Synchronization Pattern
- A concrete architectural pattern detailing how coordinate conversions are handled:
  - Native PDF points ($72\text{ DPI}$) $\leftrightarrow$ Viewport CSS pixels $\leftrightarrow$ High-DPI canvas backing store.
- How annotations maintain accurate positioning across different zoom levels and window resizes.

#### 5. Step-by-Step Implementation Roadmap
- Sequential, milestone-based execution plan:
  1. Tauri initialization and secure filesystem permission scopes.
  2. PDF.js canvas pipeline inside React with virtualization.
  3. Overlay annotation layer & undo/redo command stack.
  4. Rust backend PDF mutation and export engine (`lopdf` integration).
  5. Autosave drafts to app data directory (`$APP_DATA`) and native file-export workflows.