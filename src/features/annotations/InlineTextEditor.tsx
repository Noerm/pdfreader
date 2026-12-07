import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';

import { FONT_CSS, findUnencodable } from '../../canvas/standardFonts';
import type { TextEditorLook } from '../../plugins/types';
import { cssColor } from '../../plugins/tools/shared';

interface Props {
  /** Top-left position and width in CSS px, relative to the page. */
  left: number;
  top: number;
  width: number;
  /** CSS px per PDF point. */
  scale: number;
  look: TextEditorLook;
  initial: string;
  /** Where the text cursor starts in `initial` (default: the end). */
  caret?: number;
  onDone(text: string | null): void;
}

/**
 * Textarea placed exactly where the text will be drawn, styled with the same font metrics.
 * Enter commits, Shift+Enter adds a line, Escape cancels, clicking elsewhere commits.
 */
export function InlineTextEditor({ left, top, width, scale, look, initial, caret, onDone }: Props) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const done = useRef(false);
  const [unsupported, setUnsupported] = useState(() => findUnencodable(initial));

  const finish = (text: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(text);
  };

  const fit = () => {
    const el = ref.current;
    if (!el) return;
    el.style.height = '0';
    el.style.height = `${el.scrollHeight}px`;
  };

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    fit();
    el.focus();
    const at = Math.max(0, Math.min(caret ?? el.value.length, el.value.length));
    el.setSelectionRange(at, at);
    // The caret only is placed once, when the editor opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const style: CSSProperties = {
    width,
    fontFamily: FONT_CSS[look.font],
    fontSize: look.fontSize * scale,
    lineHeight: look.lineHeight,
    letterSpacing: look.letterSpacing * scale,
    fontWeight: look.bold ? 'bold' : 'normal',
    fontStyle: look.italic ? 'italic' : 'normal',
    color: cssColor(look.color),
  };

  // The box sits where the text will be drawn; the hint follows the textarea as it grows.
  return (
    <div className="inline-text-box" style={{ left, top }}>
      {unsupported.length > 0 && (
        <div className="inline-text-warning">
          Can&apos;t be saved with the built-in font (will become &quot;?&quot;): {unsupported.join(' ')}
        </div>
      )}
      <textarea
        ref={ref}
        className="inline-text-editor"
        style={style}
        defaultValue={initial}
        spellCheck={false}
        onInput={(e) => {
          fit();
          setUnsupported(findUnencodable(e.currentTarget.value));
        }}
        onBlur={(e) => finish(e.currentTarget.value)}
        onPointerDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Escape') {
            e.preventDefault();
            finish(null);
          } else if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            finish(e.currentTarget.value);
          }
        }}
      />
      <div className="inline-text-hint">
        <kbd>Enter</kbd> done · <kbd>Shift</kbd>+<kbd>Enter</kbd> new line · <kbd>Esc</kbd> cancel
      </div>
    </div>
  );
}
