import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';

import { useDevicePixelRatio } from '../../hooks/useDevicePixelRatio';
import { defaultRegistry } from '../../plugins';
import { AnnotationOverlay } from '../annotations/AnnotationOverlay';
import type { PageInfo } from '../../ipc/types';
import { useDocumentStore } from '../../stores/documentStore';
import {
  anchorAt,
  computeLayout,
  currentPageIndex,
  PX_PER_PT,
  scrollTopFor,
  visibleRange,
  type PageLayout,
} from './layout';
import { PdfPage } from './PdfPage';
import type { PDFDocumentProxy } from './pdfjs';

interface Props {
  pdf: PDFDocumentProxy;
  pages: PageInfo[];
}

const ZOOM_STEP = 1.1;

/**
 * Virtualized page list. Every page gets a correctly sized slot up front (sizes come from the
 * backend's metadata, so no page has to be parsed for layout); only slots in the visible
 * range ± 2 mount a PdfPage.
 */
export function PdfViewer({ pdf, pages }: Props) {
  const zoom = useDocumentStore((s) => s.zoom);
  const setZoom = useDocumentStore((s) => s.setZoom);
  const setCurrentPage = useDocumentStore((s) => s.setCurrentPage);
  const fieldObjects = useDocumentStore((s) => s.fieldObjects);
  const dpr = useDevicePixelRatio();
  const scale = zoom * PX_PER_PT;

  const scroller = useRef<HTMLDivElement>(null);
  const layout = useMemo(() => computeLayout(pages, scale), [pages, scale]);
  const [range, setRange] = useState({ first: 0, last: Math.min(pages.length - 1, 2) });

  const update = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const next = visibleRange(layout, el.scrollTop, el.clientHeight);
    setRange((prev) => (prev.first === next.first && prev.last === next.last ? prev : next));
    setCurrentPage(currentPageIndex(layout, el.scrollTop, el.clientHeight) + 1);
  }, [layout, setCurrentPage]);

  // Keep the same spot in the document in view when the zoom changes.
  const previousLayout = useRef<PageLayout | null>(null);
  useLayoutEffect(() => {
    const el = scroller.current;
    const before = previousLayout.current;
    if (el && before && before !== layout) el.scrollTop = scrollTopFor(layout, anchorAt(before, el.scrollTop));
    previousLayout.current = layout;
    update();
  }, [layout, update]);

  // Scroll + resize, coalesced to one update per frame.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    let frame = 0;
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(() => ((frame = 0), update()));
    };
    el.addEventListener('scroll', schedule, { passive: true });
    const resize = new ResizeObserver(schedule);
    resize.observe(el);
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener('scroll', schedule);
      resize.disconnect();
    };
  }, [update]);

  // Ctrl + wheel / pinch zooms.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      const current = useDocumentStore.getState().zoom;
      setZoom(e.deltaY < 0 ? current * ZOOM_STEP : current / ZOOM_STEP);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [setZoom]);

  return (
    <div ref={scroller} className="viewer-scroller">
      <div className="viewer-content" style={{ height: layout.totalHeight, minWidth: layout.maxWidth + 24 }}>
        {pages.map((page, i) => {
          const style = {
            top: layout.tops[i],
            width: layout.widths[i],
            height: layout.heights[i],
            '--scale-factor': scale,
          } as CSSProperties;
          return (
            <div key={page.number} className="page" style={style} data-page={page.number}>
              {i >= range.first && i <= range.last && (
                <>
                  <PdfPage pdf={pdf} pageNumber={page.number} scale={scale} dpr={dpr} fieldObjects={fieldObjects} />
                  <AnnotationOverlay page={page} scale={scale} dpr={dpr} registry={defaultRegistry} />
                </>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
