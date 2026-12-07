import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { hasTransparentBackground, type ImageStampAnnotation } from '../../plugins/tools/imageStamp';
import type { AnnotationBase } from '../../plugins/types';
import { useAnnotationStore } from '../../stores/annotationStore';
import { ToolIcon } from '../viewer/ToolIcon';
import {
  alignItem,
  canMove,
  copyItem,
  deleteItem,
  duplicateItem,
  hasCopiedItem,
  pasteItem,
  type Alignment,
} from './itemActions';

/** Space the bar needs above an item (CSS px). */
const BAR_ROOM_PX = 56;

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
const MOD = IS_MAC ? '⌘' : 'Ctrl+';

const ALIGNMENTS: { value: Alignment; label: string }[] = [
  { value: 'left', label: 'Left' },
  { value: 'centre', label: 'Centre' },
  { value: 'right', label: 'Right' },
  { value: 'top', label: 'Top' },
  { value: 'middle', label: 'Middle' },
  { value: 'bottom', label: 'Bottom' },
];

interface Props {
  /** Viewport position of the menu's top-left corner. */
  x: number;
  y: number;
  item: AnnotationBase;
  /** Opens the item's editor; absent for items that can't be edited. */
  onEdit?: () => void;
  onClose(): void;
}

/** Right-click (or ⋯) menu for an added item: edit, copy, paste, duplicate, delete, align. */
export function ItemMenu({ x, y, item, onEdit, onClose }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y });
  const [alignOpen, setAlignOpen] = useState(false);

  // Keep the menu inside the window.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    setPos({
      x: Math.max(4, Math.min(x, window.innerWidth - width - 4)),
      y: Math.max(4, Math.min(y, window.innerHeight - height - 4)),
    });
  }, [x, y]);

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onClose);
    window.addEventListener('wheel', onClose, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onClose);
      window.removeEventListener('wheel', onClose);
    };
  }, [onClose]);

  const run = (action: () => void) => () => {
    onClose();
    action();
  };
  const movable = canMove(item);

  return createPortal(
    <div
      ref={ref}
      className="item-menu"
      role="menu"
      style={{ left: pos.x, top: pos.y }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {onEdit && (
        <>
          <MenuItem icon="edit" label={item.tool === 'textBox' ? 'Edit text' : 'Edit'} keys="Enter" onClick={run(onEdit)} />
          <hr />
        </>
      )}
      <MenuItem icon="copy" label="Copy" keys={`${MOD}C`} onClick={run(() => copyItem(item.id))} />
      <MenuItem
        icon="paste"
        label="Paste"
        keys={`${MOD}V`}
        disabled={!hasCopiedItem()}
        onClick={run(() => pasteItem(item.page))}
      />
      <MenuItem icon="duplicate" label="Duplicate" keys={`${MOD}D`} onClick={run(() => duplicateItem(item.id))} />
      <MenuItem icon="trash" label="Delete" keys="⌫" danger onClick={run(() => deleteItem(item.id))} />
      {item.tool === 'imageStamp' && (
        <>
          <hr />
          <MenuItem
            icon="transparent"
            label="Transparent background"
            keys={hasTransparentBackground(item as ImageStampAnnotation) ? '✓' : undefined}
            onClick={run(() => {
              const store = useAnnotationStore.getState();
              store.select(item.id);
              void store.setTransparentImages(!hasTransparentBackground(item as ImageStampAnnotation));
            })}
          />
        </>
      )}
      {movable && (
        <>
          <hr />
          <div
            className="item-menu-sub"
            onPointerEnter={() => setAlignOpen(true)}
            onPointerLeave={() => setAlignOpen(false)}
          >
            <button
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={alignOpen}
              className="item-menu-row"
              onClick={() => setAlignOpen((open) => !open)}
            >
              <ToolIcon name="align" />
              <span className="item-menu-label">Align to page</span>
              <ToolIcon name="chevron" />
            </button>
            {alignOpen && (
              <div className="item-menu item-menu-submenu" role="menu">
                {ALIGNMENTS.map(({ value, label }, i) => (
                  <div key={value}>
                    {i === 3 && <hr />}
                    <button role="menuitem" className="item-menu-row" onClick={run(() => alignItem(item.id, value))}>
                      <span className="item-menu-label">{label}</span>
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </div>,
    document.body,
  );
}

function MenuItem(props: {
  icon: string;
  label: string;
  keys?: string;
  danger?: boolean;
  disabled?: boolean;
  onClick(): void;
}) {
  return (
    <button
      role="menuitem"
      className={`item-menu-row${props.danger ? ' danger' : ''}`}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      <ToolIcon name={props.icon} />
      <span className="item-menu-label">{props.label}</span>
      {props.keys && <kbd>{props.keys}</kbd>}
    </button>
  );
}

/** Small bar above the selected item: edit, duplicate, delete and ⋯ (the full menu). */
export function ItemBar(props: {
  /** The selected item's box, in page CSS px. */
  box: { left: number; top: number; width: number; height: number };
  item: AnnotationBase;
  onEdit?: () => void;
  onMore(x: number, y: number): void;
}) {
  const { item, box } = props;
  // Above the item, unless that would leave the page.
  const below = box.top < BAR_ROOM_PX;
  return (
    <div
      className={`item-bar${below ? ' below' : ''}`}
      style={{ left: box.left + box.width / 2, top: below ? box.top + box.height : box.top }}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {props.onEdit && (
        <button title={item.tool === 'textBox' ? 'Edit text (Enter)' : 'Edit (Enter)'} onClick={props.onEdit}>
          <ToolIcon name="edit" />
        </button>
      )}
      <button title={`Duplicate (${MOD}D)`} onClick={() => duplicateItem(item.id)}>
        <ToolIcon name="duplicate" />
      </button>
      <button title="Delete (⌫)" onClick={() => deleteItem(item.id)}>
        <ToolIcon name="trash" />
      </button>
      <button
        title="More"
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          props.onMore(r.left, r.bottom + 6);
        }}
      >
        <ToolIcon name="more" />
      </button>
    </div>
  );
}
