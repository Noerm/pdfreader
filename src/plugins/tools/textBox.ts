import { rectFromPoints, type PdfPoint } from '../../canvas/coords';
import { charWidth, FONT_ASCENT, FONT_CAP_HEIGHT, FONT_CSS, wrapLines } from '../../canvas/standardFonts';
import type { Rgb, StandardFont } from '../primitives';
import type { AnnotationBase, EditorTool, PrintedBox, ToolStyle } from '../types';
import { baseOf, cssColor, expectNumber, expectRgb, expectSchema, expectString, rectContains } from './shared';

export interface TextBoxAnnotation extends AnnotationBase {
  tool: 'textBox';
  /** Top-left corner of the box in PDF space (y is the TOP edge). */
  x: number;
  y: number;
  width: number;
  text: string;
  font: StandardFont;
  fontSize: number;
  lineHeight: number;
  /** Extra points after every character, e.g. to sit one letter in each printed box. */
  letterSpacing: number;
  bold: boolean;
  italic: boolean;
  color: Rgb;
}

const SCHEMA = 1;
const DEFAULT_WIDTH_PT = 200;
/** A drag narrower than this is treated as a click. */
const MIN_DRAG_WIDTH_PT = 20;
const LINE_HEIGHT = 1.2;

/** Inset from the border of a printed box. */
const BOX_PADDING_PT = 2;
/** In a row of character boxes, capitals fill this share of the box height. */
const CELL_CAP_SHARE = 0.45;
/** Boxes in a row up to this tall, and this wide relative to their height, take one letter each. */
const CELL_MAX_HEIGHT_PT = 40;
const CELL_MAX_ASPECT = 2;

const fitFontSize = (size: number) => Math.max(4, Math.min(72, Math.floor(size * 2) / 2));

interface Fit {
  font: StandardFont;
  fontSize: number;
  letterSpacing: number;
  x: number;
  width: number;
  /** Top edge of the text; absent when the box height is unknown. */
  top?: number;
}

/** Places new text inside a printed box: one letter per box for a row of boxes, else inset. */
export function fitToBox(box: PrintedBox, style: ToolStyle): Fit {
  const first = box.cells[0]!;
  const inset = { x: first.x + BOX_PADDING_PT, width: Math.max(MIN_DRAG_WIDTH_PT, first.width - 2 * BOX_PADDING_PT) };
  if (first.height === 0) {
    return { font: style.font, fontSize: style.fontSize, letterSpacing: style.letterSpacing, ...inset };
  }
  // Baseline so capitals/digits sit in the vertical middle of the box.
  const centredTop = (font: StandardFont, fontSize: number) =>
    first.y + first.height / 2 + ((FONT_ASCENT[font] - FONT_CAP_HEIGHT[font] / 2) * fontSize) / 1000;

  const n = box.cells.length;
  if (n >= 2 && first.height <= CELL_MAX_HEIGHT_PT && first.width <= first.height * CELL_MAX_ASPECT) {
    // Mono gives every letter the same advance, so letter i lands in box i.
    const pitch = (box.cells[n - 1]!.x - first.x) / (n - 1);
    const fontSize = fitFontSize(
      Math.min((CELL_CAP_SHARE * first.height * 1000) / FONT_CAP_HEIGHT.courier, (0.85 * first.width) / 0.6),
    );
    const advance = charWidth('0', 'courier', fontSize);
    return {
      font: 'courier',
      fontSize,
      letterSpacing: pitch - advance,
      x: first.x + (first.width - advance) / 2,
      width: n * pitch,
      top: centredTop('courier', fontSize),
    };
  }

  const fontSize = fitFontSize(Math.min(style.fontSize, first.height / LINE_HEIGHT));
  const multiLine = first.height >= 2 * fontSize * LINE_HEIGHT;
  return {
    font: style.font,
    fontSize,
    letterSpacing: style.letterSpacing,
    ...inset,
    top: multiLine ? first.y + first.height - BOX_PADDING_PT : centredTop(style.font, fontSize),
  };
}

/**
 * Where in `a.text` a click at `point` puts the caret: the line under the point, then the gap
 * between characters nearest to it. Mirrors `wrapLines`, which keeps every character except the
 * single space at a wrap and the `\n` between paragraphs.
 */
export function caretAt(a: TextBoxAnnotation, point: PdfPoint): number {
  const lineStep = a.fontSize * a.lineHeight;
  const row = Math.max(0, Math.floor((a.y - point.y) / lineStep));
  const starts: { start: number; line: string }[] = [];
  let paragraphStart = 0;
  for (const rawParagraph of a.text.split('\n')) {
    const paragraph = rawParagraph.replace(/\r+$/, '');
    let pos = paragraphStart;
    for (const line of wrapLines(paragraph, a.font, a.fontSize, a.width, a.letterSpacing, a.bold, a.italic)) {
      while (!a.text.startsWith(line, pos) && a.text[pos] === ' ') pos++;
      starts.push({ start: pos, line });
      pos += line.length;
    }
    paragraphStart += rawParagraph.length + 1;
  }
  const { start, line } = starts[Math.min(row, starts.length - 1)]!;
  let x = a.x;
  let col = 0;
  for (const ch of line) {
    const w = charWidth(ch, a.font, a.fontSize, a.bold, a.italic) + a.letterSpacing;
    if (point.x < x + w / 2) break;
    x += w;
    col++;
  }
  return start + col;
}

function layout(a: TextBoxAnnotation) {
  const lines = wrapLines(a.text, a.font, a.fontSize, a.width, a.letterSpacing, a.bold, a.italic);
  const lineStep = a.fontSize * a.lineHeight;
  const height = Math.max(1, lines.length) * lineStep;
  return { lines, lineStep, height };
}

export const textBoxTool: EditorTool<TextBoxAnnotation> = {
  meta: { id: 'textBox', label: 'Text box', icon: 'text', shortcut: 't', cursor: 'text' },

  activate(ctx) {
    let start: { page: number; point: PdfPoint } | null = null;
    let editing = false;

    return {
      onPointerDown(e) {
        if (!editing) start = { page: e.page, point: e.point };
      },
      onPointerUp(e) {
        if (!start || editing || e.page !== start.page) return;
        const { page } = start;
        const dragged = rectFromPoints(start.point, e.point);
        start = null;

        const bounds = ctx.pageBounds(page);
        const isDrag = dragged.width >= MIN_DRAG_WIDTH_PT;
        // A click inside a printed box fits the text to it; a drag is the user's own box.
        const box = isDrag ? null : ctx.findBox(page, e.point);
        const fit = box ? fitToBox(box, ctx.style) : null;
        const { fontSize, font, letterSpacing } = fit ?? ctx.style;
        const { bold, italic } = ctx.style;
        const lineStep = fontSize * LINE_HEIGHT;
        const x = fit?.x ?? Math.max(bounds.x, Math.min(dragged.x, bounds.x + bounds.width - MIN_DRAG_WIDTH_PT));
        // A click centres the first line on the click point, so text lands on the form's blank line.
        const wantedTop = fit?.top ?? (isDrag ? dragged.y + dragged.height : e.point.y + lineStep / 2);
        const top = Math.min(wantedTop, bounds.y + bounds.height);
        const width = fit?.width ?? Math.min(isDrag ? dragged.width : DEFAULT_WIDTH_PT, bounds.x + bounds.width - x);
        const editorRect = { x, y: top - lineStep, width, height: lineStep };
        const color = ctx.style.color;

        editing = true;
        void ctx
          .editText(page, editorRect, '', { font, fontSize, lineHeight: LINE_HEIGHT, letterSpacing, bold, italic, color })
          .then((text) => {
            if (!text || text.trim() === '') return;
            const annotation: TextBoxAnnotation = {
              id: ctx.newId(),
              tool: 'textBox',
              page,
              schemaVersion: SCHEMA,
              createdAt: Date.now(),
              x,
              y: top,
              width,
              text,
              font,
              fontSize,
              lineHeight: LINE_HEIGHT,
              letterSpacing,
              bold,
              italic,
              color,
            };
            ctx.commit(annotation, { select: true });
          })
          .finally(() => {
            editing = false;
          });
      },
      onCancel() {
        start = null;
      },
    };
  },

  render(g, a) {
    const { lines, lineStep } = layout(a);
    const firstBaseline = a.y - (FONT_ASCENT[a.font] * a.fontSize) / 1000;
    g.save();
    g.fillStyle = cssColor(a.color);
    g.font = `${a.italic ? 'italic ' : ''}${a.bold ? 'bold ' : ''}${a.fontSize}px ${FONT_CSS[a.font]}`;
    g.textBaseline = 'alphabetic';
    lines.forEach((line, i) => {
      g.save();
      // PDF space is y-up; flip locally so glyphs are upright.
      g.translate(a.x, firstBaseline - i * lineStep);
      g.scale(1, -1);
      // Glyph by glyph with the PDF metrics, so spacing matches the export exactly.
      let x = 0;
      for (const ch of line) {
        g.fillText(ch, x, 0);
        x += charWidth(ch, a.font, a.fontSize, a.bold, a.italic) + a.letterSpacing;
      }
      g.restore();
    });
    g.restore();
  },

  hitTest(a, p, tol) {
    return rectContains(this.bounds(a), p, tol);
  },

  bounds(a) {
    const { height } = layout(a);
    return { x: a.x, y: a.y - height, width: a.width, height };
  },

  translate(a, dx, dy) {
    return { ...a, x: a.x + dx, y: a.y + dy };
  },

  // Only the width is free; the height follows from how the text wraps.
  resizeHandles(a) {
    const b = this.bounds(a);
    const midY = b.y + b.height / 2;
    return [
      { id: 'left', point: { x: b.x, y: midY }, cursor: 'ew-resize' },
      { id: 'right', point: { x: b.x + b.width, y: midY }, cursor: 'ew-resize' },
    ];
  },

  resize(a, handleId, dx) {
    if (handleId === 'right') return { ...a, width: Math.max(MIN_DRAG_WIDTH_PT, a.width + dx) };
    const width = Math.max(MIN_DRAG_WIDTH_PT, a.width - dx);
    return { ...a, x: a.x + a.width - width, width };
  },

  async edit(a, ctx, at) {
    const lineStep = a.fontSize * a.lineHeight;
    const text = await ctx.editText(
      a.page,
      { x: a.x, y: a.y - lineStep, width: a.width, height: lineStep },
      a.text,
      {
        font: a.font,
        fontSize: a.fontSize,
        lineHeight: a.lineHeight,
        letterSpacing: a.letterSpacing,
        bold: a.bold,
        italic: a.italic,
        color: a.color,
      },
      at ? caretAt(a, at) : a.text.length,
    );
    if (text === null || text === a.text) return null;
    return text.trim() === '' ? 'delete' : { ...a, text };
  },

  serialize(a) {
    return { ...a };
  },

  deserialize(json) {
    expectSchema(json, SCHEMA);
    const font = json.font ?? 'helvetica';
    if (font !== 'helvetica' && font !== 'courier' && font !== 'times') {
      throw new Error('"font" must be helvetica, courier or times');
    }
    return {
      ...baseOf(json),
      tool: 'textBox',
      x: expectNumber(json, 'x'),
      y: expectNumber(json, 'y'),
      width: expectNumber(json, 'width'),
      text: expectString(json, 'text'),
      font,
      fontSize: expectNumber(json, 'fontSize'),
      lineHeight: typeof json.lineHeight === 'number' ? json.lineHeight : LINE_HEIGHT,
      letterSpacing: typeof json.letterSpacing === 'number' ? json.letterSpacing : 0,
      bold: json.bold === true,
      italic: json.italic === true,
      color: expectRgb(json, 'color'),
    };
  },

  compileToPrimitives(a) {
    return [
      {
        kind: 'text',
        page: a.page,
        x: a.x,
        y: a.y,
        width: a.width,
        text: a.text,
        fontFamily: a.font,
        fontSize: a.fontSize,
        colorRgb: a.color,
        lineHeight: a.lineHeight,
        letterSpacing: a.letterSpacing,
        bold: a.bold,
        italic: a.italic,
      },
    ];
  },
};
