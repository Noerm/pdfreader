# Watermark / Stamp — Design

Date: 2026-11-30 · Status: awaiting approval

## Intent

Users mark documents with their own text, e.g. `FOR BANK USE ONLY` or `HRMS`, in one of two looks:

- **Diagonal watermark**: large, faint text across the page, corner to corner.
- **Rubber stamp**: bold text inside a border, typically in red, placed where the user wants it.

They control the text, opacity, color and rotation, and choose the pages: **all pages**, **the current page**, or a
**custom set** (e.g. `1-3, 7`). On export the mark is flattened into the page content, the same way all other tools
already export.

## Goals

- One dialog creates the mark on every chosen page in a single action, undoable in one step.
- Each page's copy is an ordinary annotation: visible in the viewer, draggable, deletable, exported by the existing pipeline.
- Editing a copy can update that copy only or the whole group.
- What you see on screen matches the exported PDF (position, rotation, opacity, size).

## Non-goals (this version)

- Image or logo watermarks (the existing Image Stamp tool covers images).
- Tiled or repeated watermarks within a page, and dynamic text (dates, page numbers, user name).
- Placing the watermark *behind* the page content. It is drawn on top, which is why it is faint.
- Non-Latin text (Jawi, Tamil, CJK). This is the same base-14 font limit as the Text Box; the dialog warns about such characters, just as the Text Box does.
- Batch watermarking of many files, and `/Annot` (removable annotation) export.

## Anti-goals

- **Claiming it's tamper-proof.** "Flattened" means the mark is part of the page content, not a removable annotation,
  and normal viewers can't hide it. It is still real text in the content stream, so someone with a PDF editor could delete it. The UI must not say "secure" or "tamper-proof".
- Blurry output. The mark stays vector text, never a rasterized image.
- Changing how existing tools export. With the new fields at their defaults, engine output must stay byte-identical.

## Constraints found in the code

- `TextPrimitive` (TS `src/plugins/primitives.ts` ↔ Rust `engine/src/primitives.rs`) has **no rotation and no opacity**.
  `RectPrimitive` cannot rotate. `PathPrimitive` can draw any closed outline with alpha.
- Every annotation has exactly one `page` (source page number).
- Undo history in `annotationStore` records one annotation change per step.
- Page reorder/delete is not in the UI yet, so the page numbers shown always equal source page numbers.

## Approaches considered

| | Approach | Trade-off |
|---|---|---|
| **A (picked)** | One annotation per chosen page, linked by a shared `groupId` | Reuses the tool, overlay, export and undo pipeline. A copy on one page can be nudged off a signature. Costs N small annotations (fine within the 500-page budget). |
| B | One document-wide watermark setting expanded at render and export | Cleanest edit-once model, but needs its own rendering, persistence and undo outside the plugin system, and copies can't be adjusted per page. |
| — | Unlinked copies via a "stamp all pages" button | Rejected: changing the text later means editing every copy by hand. |
| — | Rasterize the text to an image primitive | Rejected: blurry, and the mark is no longer text. |

The user picked **A**.

## Design

### 1. Engine: rotation and opacity for text (Rust + TS mirror)

Add two optional fields to `TextPrimitive` on both sides:

- `rotation?: number`: degrees, counter-clockwise, about the anchor `(x, y)` (the box's top-left). Default `0`.
- `opacity?: number`: `0..1`. Default `1`.

In `flatten.rs`, for text with rotation ≠ 0 or opacity < 1:
`q` → `/PRXgsN gs` (reuse `graphics_state(fill_alpha = opacity, …)`) → `cos sin -sin cos x y cm` → `BT … Tm` with the
anchor at `(0, 0)` → `ET Q`. When both are at their defaults, emit exactly today's bytes. Validation in both validators: `rotation` finite
within ±360, `opacity` within 0..1. Path strokes already support alpha via `strokeRgba[3]`.

### 2. Tool: `plugins/tools/watermark.ts`

```ts
interface WatermarkAnnotation extends AnnotationBase {
  tool: 'watermark';
  groupId: string;          // shared by all copies made in one Apply
  style: 'diagonal' | 'stamp';
  text: string;             // single or multiple lines ("\n"), no wrapping
  cx: number; cy: number;   // centre in PDF space — rotation is about the centre
  fontSize: number;
  rotation: number;         // degrees CCW
  color: Rgb;
  opacity: number;          // 0..1
}
```

- **Diagonal defaults:** centred on the page's crop box. Rotation is `atan(height / width)`, about 55° on portrait A4.
  The font size is fitted so the longest line spans about 80% of the page diagonal. These values are computed **per page** because page
  sizes can differ. Opacity is 0.2, color is grey. Helvetica Bold.
- **Stamp defaults:** red `[0.8, 0.1, 0.1]`, opacity 0.85, rotation −8°, Helvetica Bold. The border is a closed
  `path` (the rotated rectangle around the text, with padding about 0.4 × fontSize) and a stroke width of about 0.08 × fontSize. The default position is the top-right corner, inset 36 pt. The user drags each copy if needed.
- `compileToPrimitives`: one `text` primitive per line, with the anchor computed by rotating each line's top-left about
  `(cx, cy)`. The width is the measured line width + 1 pt, so the shared wrapper never wraps. Stamps add one `path`.
- `render` draws the same geometry on the canvas (translate/rotate, `globalAlpha`) using `standardFonts.ts` metrics.
- `hitTest` / `bounds` use the rotated box (point transformed into the box's frame). `translate` moves `cx/cy`.
  No resize handles in v1. Size is changed in the dialog.
- Registered in `plugins/index.ts`. It has **no pointer session**, and the toolbar does not treat it as a drawing tool (see 3).

### 3. Dialog: `features/watermark/WatermarkDialog.tsx`

Opened from a new toolbar button **Watermark / Stamp**. The fields are:

- Text (multi-line), with the non-Latin warning
- Style: Diagonal | Stamp
- Color (preset swatches: grey, red, blue, black, plus a picker)
- Opacity slider
- Rotation slider (−90…90). In Diagonal style an **Auto** checkbox keeps the per-page corner-to-corner angle
- Size: Auto (diagonal) or points
- Pages: **All** | **Current page** | **Custom** (`1-3, 7`). Invalid or out-of-range input disables Apply and shows a message

The current page shows a live preview while the dialog is open. **Apply** builds one annotation per page and adds them
in one undo step.

**Editing:** double-click a watermark copy to reopen the dialog prefilled. It then offers **Apply to this page** / **Apply to all
N pages in this group**, and **Remove from all pages**. Delete or Backspace on a selected copy removes only that copy.

### 4. Store: batch changes

`annotationStore` undo entries become a list of changes (`Change[]`). New actions `addMany`, `replaceMany` and `removeMany`
each record one entry. The existing `add`, `replace` and `remove` keep their signatures and become single-item batches.

### 5. Page selection parser

A pure function, `parsePageSelection("1-3, 7", pageCount) → number[] | error`. It accepts spaces and commas, ranges `a-b`, removes
duplicates and sorts the result. It rejects 0, reversed ranges, pages past `pageCount` and junk.

## Testing

- **Rust** (`engine/tests`): rotated/transparent text emits `cm` + `gs` and round-trips through lopdf. Text with default
  fields produces byte-identical output to today. Validation rejects a bad rotation or opacity.
- **TS unit:** `parsePageSelection` cases; watermark compile geometry (the rotated anchor and the border path's corners) and
  serialize/deserialize; batch undo/redo in `annotationStore`; `validatePrimitive` for the new fields.
- **Manual:** Apply to all pages on a multi-page file, edit the group, undo/redo, export, then open in Edge or Chrome and compare with the viewer.

## Calls made by the designer (please check)

- Rotation is about the mark's centre; the engine rotates text about its top-left and the tool converts between them.
- Stamp border: a single square-cornered line. No double border or rounded corners in v1.
- Font: Helvetica Bold only for both styles. No font picker.
- Default placement for a stamp is top-right; the user drags each copy to where it should go.
- Moving or deleting a single copy doesn't affect the rest of the group. Only dialog edits can apply to the whole group.
- The watermark is drawn on top of the content, at low opacity, rather than behind it.

## Left to the builder

- Exact padding, swatch values and dialog layout, within the spirit above.
- Where the toolbar button sits and its icon.
- Whether the live preview uses the overlay's preview layer or a temporary annotation.
