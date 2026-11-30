import { memo, useEffect, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent } from 'react';

import type { OrgFile, PageRef } from './arrange';
import { getThumbnail, isThumbnailReleased } from './thumbnails';

export const THUMB_WIDTH = 140;

interface Props {
  page: PageRef;
  file: OrgFile | undefined;
  selected: boolean;
  onClick(id: string, e: MouseEvent): void;
  onPointerDown(id: string, e: PointerEvent): void;
}

/** One page tile. Memoised and keyed by PageRef.id, so reordering never re-renders it. */
export const PageThumb = memo(function PageThumb({ page, file, selected, onClick, onPointerDown }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  // Render only once the tile comes near the viewport.
  useEffect(() => {
    const el = ref.current;
    if (!el || visible) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setVisible(true);
      },
      // Root is the grid's scroller, so the margin pre-loads tiles just below its fold.
      { root: el.closest('.org-grid'), rootMargin: '300px 0px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [visible]);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    const width = Math.round(THUMB_WIDTH * (window.devicePixelRatio || 1));
    getThumbnail(page.docId, page.page, width).then(
      (u) => !cancelled && setUrl(u),
      (e) => {
        if (!cancelled && !isThumbnailReleased(e)) setFailed(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [visible, page.docId, page.page]);

  const name = file?.name ?? 'PDF';
  return (
    <div
      ref={ref}
      className={`org-tile${selected ? ' selected' : ''}`}
      role="option"
      aria-selected={selected}
      aria-label={`${name} page ${page.page}`}
      data-tile-id={page.id}
      onClick={(e) => onClick(page.id, e)}
      onPointerDown={(e) => onPointerDown(page.id, e)}
      style={{ '--file-color': `var(--org-file-${(file?.colorIndex ?? 0) % 8})` } as CSSProperties}
    >
      <div className="org-tile-bar" />
      <div className="org-tile-image">
        {url ? (
          <img src={url} alt="" draggable={false} />
        ) : (
          <span className="org-tile-placeholder">{failed ? 'Preview unavailable' : ''}</span>
        )}
      </div>
      <div className="org-tile-label" title={`${name} · p${page.page}`}>
        <span className="org-tile-name">{name}</span>
        <span className="org-tile-page"> · p{page.page}</span>
      </div>
    </div>
  );
});
