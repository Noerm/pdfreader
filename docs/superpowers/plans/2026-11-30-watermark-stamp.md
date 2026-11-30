# Watermark / Stamp Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a Watermark / Stamp feature. The user types custom text and chooses diagonal or bordered-stamp style, color, opacity, rotation and pages (all / current / custom). It's applied as linked per-page annotations and flattened into the exported PDF.

**Architecture:** The Rust `TextPrimitive` gains optional `rotation` and `opacity` (TS mirror kept in sync). A new `watermark` plugin tool owns geometry, rendering, hit-testing and compilation. A dialog feature creates or edits one annotation per chosen page, sharing a `groupId`, through new batch actions in `annotationStore` (one undo step).

**Tech Stack:** Rust (`lopdf`, engine crate `pdf-engine`), React 18 + TypeScript 5.6, Zustand 5, Vitest 2.

**Spec:** `docs/superpowers/specs/2026-11-30-watermark-stamp-design.md`

## Global Constraints

- New `TextPrimitive` fields at default values (`rotation` 0, `opacity` 1) must produce **byte-identical** engine output to today.
- `rotation`: degrees counter-clockwise about the text anchor `(x, y)` (top-left), finite within ±360. `opacity`: 0..1. The same rules apply in `primitives.rs` and `validatePrimitive`.
- The mark stays vector text; never rasterize.
- UI copy must not say "secure" or "tamper-proof".
- Font: Helvetica Bold for both styles. Line height 1.2.
- The project folder is not a git repository: **skip commit steps** unless the user initialises git.
- Commands (from the repo root): TS `npx vitest run`, `npx tsc --noEmit`; Rust `cargo test -p pdf-engine` run in `src-tauri`.

## Review Focus

1. **Undo after Apply to many pages** should remove all copies in one step. Tested in Task 3 (`addMany undo is one step`).
2. **Mixed page sizes / landscape pages** should give each page its own diagonal angle and size. Tested in Task 5 (`diagonal defaults differ per page size`).
3. **Crop box not at origin** (`x`/`y` ≠ 0) should keep the watermark centred on the visible page. Tested in Task 5 (`centres on offset crop box`).
4. **Bad custom page input** (`0`, `3-1`, `9` on an 8-page file, `abc`, empty) should give a readable error and disable Apply. Tested in Task 4.
5. **Non-Latin characters** (e.g. `中`, Jawi) should show a warning in the dialog, and the export replaces them with `?` (existing engine behaviour). The dialog uses the existing `findUnencodable`. Checked manually in Task 7 step 3.

---

### Task 1: Engine — rotation and opacity on text

**Files:**
- Modify: `src-tauri/engine/src/primitives.rs` (`TextPrimitive`, `validate` Text arm)
- Modify: `src-tauri/engine/src/flatten.rs` (`DrawPrimitive::Text` arm, ~lines 186–223)
- Test: `src-tauri/engine/tests/engine.rs`

**Interfaces:**
- Produces: `TextPrimitive { …, rotation: f64 /* #[serde(default)] */, opacity: f32 /* #[serde(default = "default_opacity")] = 1.0 */ }`. Wire names are `rotation` and `opacity`.

- [ ] **Step 1: Write the failing tests** in `engine.rs`. Update the `text()` helper with `rotation: 0.0, opacity: 1.0`.

```rust
#[test]
fn rotated_transparent_text_uses_cm_and_gs() {
    let input = fixture(1);
    let mut t = text(1, "FOR BANK USE ONLY");
    if let DrawPrimitive::Text(p) = &mut t { p.rotation = 90.0; p.opacity = 0.25; }
    let out = run(&input, &[t], &[]).unwrap();
    let doc = Document::load_mem(&out.bytes).unwrap();
    let c = page_text(&doc, 1);
    assert!(c.contains("0 1 -1 0 72 600 cm"));   // cos90 sin90 -sin90 cos90 x y
    assert!(c.contains(" gs"));
    assert!(c.contains("1 0 0 1 0 -8.616 Tm")); // anchor at origin, first baseline = -718*12/1000
}

#[test]
fn default_rotation_and_opacity_are_byte_identical() {
    let input = fixture(1);
    let out = run(&input, &[text(1, "Hello")], &[]).unwrap();
    let c = page_text(&Document::load_mem(&out.bytes).unwrap(), 1);
    assert!(!c.contains(" cm") && !c.contains(" gs"));
    assert!(c.contains("1 0 0 1 72 591.384 Tm"));
}

#[test]
fn rejects_bad_rotation_and_opacity() {
    let input = fixture(1);
    for (rot, op) in [(f64::NAN, 1.0), (400.0, 1.0), (0.0, 1.5), (0.0, -0.1)] {
        let mut t = text(1, "x");
        if let DrawPrimitive::Text(p) = &mut t { p.rotation = rot; p.opacity = op; }
        assert!(run(&input, &[t], &[]).is_err());
    }
}
```

Also extend `deserializes_frontend_wire_format` so that JSON with `"rotation": 30, "opacity": 0.5` parses, and JSON without them parses to 0 / 1. Check `fmt_num`'s formatting of `0 1 -1 0` (cos 90° is about 6e-17). Round the matrix entries to 6 decimals before formatting, so `-0`/`6e-17` print as `0`.

- [ ] **Step 2: Run the tests and confirm they fail.** Run `cargo test -p pdf-engine` in `src-tauri`. Expected: compile error (fields missing).

- [ ] **Step 3: Implement.** Add the fields, plus validation (`rotation` finite and `abs() <= 360`, otherwise `"rotation must be within ±360"`; `opacity` within `0..=1`, otherwise `"opacity must be within 0..=1"`). In `flatten.rs`, when `rotation != 0 || opacity < 1`: after `q`, emit the gs from `self.graphics_state(doc, t.opacity, 1.0, BlendMode::Normal)`, then `cos sin -sin cos x y cm`, and use `Tm` with translation `(0, first_baseline - t.y)`. Otherwise keep the current byte sequence unchanged.

- [ ] **Step 4: Run the tests and confirm they pass.** Run `cargo test -p pdf-engine`. Expected: all tests pass, including `perf_budget`.

---

### Task 2: TS primitive mirror

**Files:**
- Modify: `src/plugins/primitives.ts` (`TextPrimitive`, `validatePrimitive` `'text'` case)
- Test: `src/plugins/registry.test.ts` (add a `describe('validatePrimitive text')` block)

**Interfaces:**
- Produces: `TextPrimitive.rotation?: number` and `TextPrimitive.opacity?: number`, with doc comments matching Task 1.

- [ ] **Step 1: Write the failing test.** Using a base text primitive on page 1 of 1, expect `validatePrimitive({...base, rotation: 400}, 1)` to equal `'rotation must be within ±360'`, `opacity: 1.5` to equal `'opacity must be within 0..1'`, `rotation: NaN` to be the rotation error, and `{...base, rotation: -55, opacity: 0.2}` to be `null`.
- [ ] **Step 2: Run** `npx vitest run src/plugins/registry.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the fields and checks, with messages exactly as above.
- [ ] **Step 4: Run** `npx vitest run` and `npx tsc --noEmit`. Expected: PASS, no type errors.

---

### Task 3: Batch changes in annotationStore

**Files:**
- Modify: `src/stores/annotationStore.ts`
- Test: `src/stores/annotationStore.test.ts`

**Interfaces:**
- Produces: `addMany(list: AnnotationBase[]): void`, `replaceMany(list: AnnotationBase[]): void`, `removeMany(ids: string[]): void`. Each records **one** undo entry. The internal undo entry type becomes `Change[]`. `add`/`replace`/`remove` keep their signatures and record single-element batches. A no-op batch (empty, or nothing actually changed) records nothing.

- [ ] **Step 1: Write the failing tests:**
  - `addMany undo is one step`: `addMany([a1, a2, a3])`, then one `undo()` leaves `annotations` as `[]`, and one `redo()` restores ids `['a1','a2','a3']` in order.
  - `replaceMany and removeMany are single steps`: seed with `addMany`, `replaceMany` two of them with new text, `undo()` restores both old texts; `removeMany(['a1','a3'])`, `undo()` brings both back in their original z-order positions.
  - `empty batch records nothing`: `addMany([])` leaves `undoStack.length` at 0.
  - The existing tests must still pass unchanged.
- [ ] **Step 2: Run** `npx vitest run src/stores/annotationStore.test.ts`. Expected: FAIL (`addMany` is not a function).
- [ ] **Step 3: Implement.** Apply a batch by folding `applyChange` over its changes; undo folds them in reverse. To restore z-order on undo of a remove, store the original index in the change (`index?: number`) and reinsert there. Selection is cleared if the selected id no longer exists.
- [ ] **Step 4: Run** `npx vitest run`. Expected: PASS.

---

### Task 4: Page selection parser

**Files:**
- Create: `src/features/watermark/pageSelection.ts`
- Test: `src/features/watermark/pageSelection.test.ts`

**Interfaces:**
- Produces: `parsePageSelection(input: string, pageCount: number): { pages: number[] } | { error: string }`

- [ ] **Step 1: Write the failing tests** (pageCount 8):
  - `'1-3, 7'` returns `{ pages: [1,2,3,7] }`; `' 7,1-2,2 '` returns `{ pages: [1,2,7] }`; `'8'` returns `{ pages: [8] }`.
  - `''` returns `{ error: 'Enter page numbers, e.g. 1-3, 7' }`.
  - `'0'`, `'9'` and `'2-9'` return `{ error: 'Pages must be between 1 and 8' }`.
  - `'3-1'` returns `{ error: '"3-1" is a reversed range' }`.
  - `'abc'` and `'1,,x'` return `{ error: 'Use numbers and ranges like 1-3, 7' }`.
- [ ] **Step 2: Run** `npx vitest run src/features/watermark`. Expected: FAIL.
- [ ] **Step 3: Implement**: split on commas, trim, ignore empty parts *only* when at least one valid part exists (`'1,,x'` still fails on `x`), match `^\d+$` or `^(\d+)\s*-\s*(\d+)$`, de-duplicate and sort.
- [ ] **Step 4: Run.** Expected: PASS.

---

### Task 5: Watermark tool

**Files:**
- Create: `src/plugins/tools/watermark.ts`
- Create: `src/plugins/tools/watermark.test.ts`
- Modify: `src/plugins/types.ts` (`ToolMeta.inToolbar?: boolean`, default true)
- Modify: `src/plugins/index.ts` (register `watermarkTool`)
- Modify: `src/features/viewer/Toolbar.tsx` (skip tools with `inToolbar === false` in the tool row)

**Interfaces:**
- Consumes: `TextPrimitive.rotation/opacity` (Task 2); `measureText`, `FONT_ASCENT` from `canvas/standardFonts`; `cssColor`, `expect*`, `baseOf` from `tools/shared`.
- Produces:

```ts
export type WatermarkStyle = 'diagonal' | 'stamp';
export interface WatermarkAnnotation extends AnnotationBase {
  tool: 'watermark'; groupId: string; style: WatermarkStyle; text: string;
  cx: number; cy: number; fontSize: number; rotation: number; color: Rgb; opacity: number;
}
export interface WatermarkLook { style: WatermarkStyle; text: string; color: Rgb; opacity: number;
  /** null = auto (diagonal: corner-to-corner; stamp: -8). */ rotation: number | null;
  /** null = auto (diagonal: fit 80% of diagonal; stamp: 28). */ fontSize: number | null; }
export const STAMP_DEFAULTS: { color: Rgb; opacity: number; rotation: number; fontSize: number }; // [0.8,0.1,0.1], 0.85, -8, 28
export const DIAGONAL_DEFAULTS: { color: Rgb; opacity: number };                                   // [0.5,0.5,0.5], 0.2
/** Builds the annotation for one page from the dialog's look; resolves auto values for that page. */
export function createWatermark(look: WatermarkLook, page: number, bounds: PdfRect,
  ids: { id: string; groupId: string }): WatermarkAnnotation;
/** Same, keeping an existing copy's position (stamps) and id. */
export function restyleWatermark(a: WatermarkAnnotation, look: WatermarkLook, bounds: PdfRect): WatermarkAnnotation;
export const watermarkTool: EditorTool<WatermarkAnnotation>; // meta: { id:'watermark', label:'Watermark / Stamp', icon:'stamp', inToolbar:false }
```

Geometry (the one algorithm the signatures don't fix). Use a local frame centred on `(cx, cy)`, y up, rotated by `rotation`:
- `lines = text.split('\n')`, `step = 1.2 * fontSize`, `w_i = measureText(line, 'helvetica', fontSize, 0, true)`, `W = max w_i`, `H = n * step`.
- Line `i` top-left (local) is `(-w_i / 2, H/2 - i*step)`. The world anchor is `centre + R(θ)·local`.
- Padding: `pad = 0.4 * fontSize` for a stamp, `0.1 * fontSize` for a diagonal. The box (local) is `[-W/2-pad, W/2+pad] × [-H/2-pad, H/2+pad]`.
- Diagonal auto: `rotation = atan2(bounds.height, bounds.width)` in degrees. `fontSize = min(500, 0.8 * hypot(w, h) / W₁)`, where `W₁` is `W` at fontSize 1. Centre = centre of `bounds`.
- Stamp default centre: the top-right of `bounds`, inset 36 pt, using the rotated box's axis-aligned half-extents.

`compileToPrimitives` emits one `text` primitive per line (`fontFamily 'helvetica'`, `bold true`, `width = w_i + 1`, `lineHeight 1.2`, `rotation`, `opacity`, `colorRgb`). A stamp also gets one closed `path` through the 4 rotated box corners, with `strokeRgba [...color, opacity]` and `strokeWidth 0.08 * fontSize`. `render` draws the same thing: `translate(cx,cy)`, `rotate(rad)`, `globalAlpha`, then per line `scale(1,-1)` + `fillText` with `FONT_CSS.helvetica` bold. `hitTest` transforms the point into the local frame and tests the padded box plus `tol`. `bounds` is the axis-aligned box of the 4 rotated corners. `translate` shifts `cx/cy`. `activate` returns `{}` (there's no pointer tool). There is no `edit`, `resize` or `resizeHandles`.

- [ ] **Step 1: Write the failing tests** in `watermark.test.ts`:
  - `diagonal defaults differ per page size`: portrait `{x:0,y:0,width:595,height:842}` gives a rotation ≈ 54.75 (±0.01); landscape `{0,0,842,595}` gives ≈ 35.25. The fontSize differs, and each is ≤ 500.
  - `centres on offset crop box`: bounds `{x:100,y:50,width:400,height:600}` gives `cx = 300, cy = 350`.
  - `stamp sits inside top-right inset`: `bounds(a)` has right edge ≤ `bounds.x + bounds.width - 36 + 0.01` and top edge ≤ `bounds.y + bounds.height - 36 + 0.01`.
  - `compile emits rotated text and a stamp border`: for stamp `"HRMS"`, rotation 0, centre (300,400), fontSize 20, primitives are `[text, path]`. The text has `x ≈ 300 - w/2`, `y ≈ 400 + 12` (H/2 = 12), `rotation: 0`, `opacity: 0.85`, `bold: true`. The path is `closed: true` with 4 points, and every primitive passes `validatePrimitive(p, 1) === null`.
  - `rotation moves the anchor`: same stamp at rotation 90 gives a text anchor ≈ `(300 - 12, 400 - w/2)`.
  - `hitTest follows rotation`: for a diagonal at 45°, a point along the rotated text axis hits, and an unrotated corner of the unrotated box misses.
  - `serialize/deserialize round-trips`, and `deserialize` throws on `opacity: 2` and on `style: 'tiled'`.
  - `multi-line text gives one text primitive per line`.
- [ ] **Step 2: Run** `npx vitest run src/plugins/tools/watermark.test.ts`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement** `watermark.ts`, the `inToolbar` flag, registration, and the Toolbar filter (`defaultRegistry.list().filter(t => t.meta.inToolbar !== false)`).
- [ ] **Step 4: Run** `npx vitest run` and `npx tsc --noEmit`. Expected: PASS. Check that `registry.test.ts` still passes, since shortcut uniqueness is unaffected (there's no shortcut).

---

### Task 6: Dialog, toolbar button, live preview, group editing

**Files:**
- Create: `src/features/watermark/watermarkDialogStore.ts`
- Create: `src/features/watermark/WatermarkDialog.tsx`
- Create: `src/features/watermark/watermark.css`
- Modify: `src/features/viewer/Toolbar.tsx` (a **Watermark / Stamp** button in the tools row, opening the dialog)
- Modify: `src/features/annotations/AnnotationOverlay.tsx:247` (`onDoubleClick`: when `found.a.tool === 'watermark'`, call `useWatermarkDialog.getState().openEdit(found.a)` and return)
- Modify: `src/features/annotations/AnnotationOverlay.tsx` committed-layer draw (also draw `preview` annotations from the dialog store for this page)
- Modify: `src/App.tsx` (mount `<WatermarkDialog />`; skip global shortcuts while it is open)

**Interfaces:**
- Consumes: `createWatermark`, `restyleWatermark`, `WatermarkLook`, `STAMP_DEFAULTS`, `DIAGONAL_DEFAULTS` (Task 5); `parsePageSelection` (Task 4); `addMany`, `replaceMany`, `removeMany` (Task 3); `findUnencodable` from `canvas/standardFonts`; `useDocumentStore` (`meta.pages`, `currentPage`).
- Produces (Zustand store):

```ts
interface WatermarkDialogState {
  open: boolean;
  /** Set when editing: the double-clicked copy. */
  editing: WatermarkAnnotation | null;
  look: WatermarkLook;
  pageMode: 'all' | 'current' | 'custom';
  customPages: string;
  /** Annotations drawn on the live layer while the dialog is open. */
  preview: WatermarkAnnotation[];
  openNew(): void;
  openEdit(a: WatermarkAnnotation): void;
  close(): void;
  setLook(patch: Partial<WatermarkLook>): void;
}
```

Behaviour:
- **New:** the fields are text (textarea), Style (Diagonal | Stamp; switching style resets color/opacity to that style's defaults), color (swatches grey `[0.5,0.5,0.5]`, red `[0.8,0.1,0.1]`, blue `[0.1,0.25,0.8]`, black `[0,0,0]`, plus `<input type="color">`), Opacity slider 5–100 %, Rotation slider −90…90 with an **Auto** checkbox, Size in pt with an **Auto** checkbox, and Pages (All | Current page N | Custom). The preview is `createWatermark(look, currentPage, …)`.
- **Apply (new):** `addMany(pages.map(p => createWatermark(look, p, pageBounds(p), { id: newId(), groupId })))`. Apply is disabled when the text is blank or the page selection has an error (show the error under the field). Non-Latin characters show: *"These characters can't be shown and will export as ?: 中"*.
- **Edit:** the dialog opens prefilled from the copy (rotation/fontSize as numbers, Auto off). It has buttons **Apply to this page** (`replaceMany([restyleWatermark(a, look, b)])`), **Apply to all N pages** (`replaceMany` over every annotation with the same `groupId`), and **Remove from all pages** (`removeMany` of the group ids). The Pages field is hidden in edit mode.
- `pageBounds(p)`: the same crop-box rect the overlay passes to `ctx.pageBounds`. Reuse that helper rather than recomputing it.
- Esc closes the dialog. While it's open, `App.tsx`'s Delete/undo shortcuts are ignored.

- [ ] **Step 1:** Implement the store and dialog. Wire the toolbar button, overlay preview and double-click.
- [ ] **Step 2: Run** `npx tsc --noEmit` and `npx vitest run`. Expected: no errors, all tests pass.
- [ ] **Step 3: Manual check** with `npm run tauri dev` on a multi-page PDF:
  - All pages: Diagonal "FOR BANK USE ONLY" appears on every page; undo once removes all of them.
  - Custom `2-3`: Stamp "HRMS" appears only on pages 2–3, top-right.
  - Drag one stamp: only that copy moves.
  - Double-click → Apply to all: every copy's color changes; undo reverts all of them.

---

### Task 7: Export verification and docs

**Files:**
- Modify: `ARCHITECTURE.md` (plugin table: add the Watermark/Stamp tool; §0 clarification: the tool is dialog-launched and `TextPrimitive` now has `rotation`/`opacity`; the "Rust never knows about tools" rule still holds)

- [ ] **Step 1:** In the running app, apply a diagonal watermark to all pages and a stamp to page 1, then **Save as…** a copy.
- [ ] **Step 2:** Open the copy in Edge or Chrome. Check the positions, angles, opacity and the stamp border against the viewer. Reopen it in this app and check the marks are part of the page (not selectable as annotations).
- [ ] **Step 3:** Type `HRMS 中` in the dialog. The warning shows; the export contains `HRMS ?` and the save reports the warning.
- [ ] **Step 4:** Run `cargo test -p pdf-engine`, `npx vitest run` and `npx tsc --noEmit`. Expected: all green.
- [ ] **Step 5:** Update `ARCHITECTURE.md`.
