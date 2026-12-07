import { memo, useEffect, useRef } from 'react';
import 'pdfjs-dist/web/pdf_viewer.css';

import { backingStoreSize } from '../../canvas/coords';
import {
  AnnotationLayer,
  AnnotationMode,
  inertLinkService,
  isRenderCancelled,
  TextLayer,
  type PDFDocumentProxy,
  type RenderTask,
} from './pdfjs';

interface Props {
  pdf: PDFDocumentProxy;
  /** 1-based. */
  pageNumber: number;
  /** CSS px per PDF point. */
  scale: number;
  dpr: number;
  /** From pdf.getFieldObjects(); lets radio groups and same-named fields stay in sync. */
  fieldObjects: Record<string, unknown[]> | null;
}

/**
 * One mounted page: pdf.js canvas, selectable text layer, and the form layer (live inputs for
 * fillable fields). Field values live in `pdf.annotationStorage`, so they survive the page being
 * unmounted by virtualization and are written into the file by `pdf.saveDocument()`.
 * Only visible pages ± 2 are mounted.
 * On zoom the old canvas stays (stretched to the new size) until the new one is ready, so
 * there is no blank flash; on unmount the backing store is released immediately.
 */
export const PdfPage = memo(function PdfPage({ pdf, pageNumber, scale, dpr, fieldObjects }: Props) {
  const canvasHost = useRef<HTMLDivElement>(null);
  const textHost = useRef<HTMLDivElement>(null);
  const formHost = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    let renderTask: RenderTask | null = null;
    let textLayer: TextLayer | null = null;

    (async () => {
      const page = await pdf.getPage(pageNumber);
      if (cancelled) return;
      const viewport = page.getViewport({ scale });
      const store = backingStoreSize(viewport.width, viewport.height, dpr);

      const canvas = document.createElement('canvas');
      canvas.width = store.width;
      canvas.height = store.height;
      const context = canvas.getContext('2d', { alpha: false });
      if (!context) throw new Error('canvas 2D context unavailable');
      renderTask = page.render({
        canvasContext: context,
        viewport,
        // Form fields are drawn by the form layer as live inputs. Painting their saved appearance
        // on the canvas too would show every filled value twice, slightly offset.
        annotationMode: AnnotationMode.ENABLE_FORMS,
        transform: [store.width / viewport.width, 0, 0, store.height / viewport.height, 0, 0],
      });
      await renderTask.promise;
      if (cancelled) return releaseCanvas(canvas);

      const host = canvasHost.current;
      if (!host) return releaseCanvas(canvas);
      host.querySelectorAll('canvas').forEach(releaseCanvas);
      host.replaceChildren(canvas);

      const textContainer = textHost.current;
      if (!textContainer) return;
      textContainer.replaceChildren();
      textLayer = new TextLayer({ textContentSource: page.streamTextContent(), container: textContainer, viewport });
      await textLayer.render();

      const annotations = await page.getAnnotations({ intent: 'display' });
      const formContainer = formHost.current;
      if (cancelled || !formContainer) return;
      formContainer.replaceChildren();
      if (annotations.length === 0) return;
      const layerViewport = viewport.clone({ dontFlip: true });
      const formLayer = new AnnotationLayer({
        div: formContainer,
        page,
        viewport: layerViewport,
        accessibilityManager: null,
        annotationCanvasMap: null,
        annotationEditorUIManager: null,
        structTreeLayer: null,
      });
      await formLayer.render({
        div: formContainer,
        page,
        viewport: layerViewport,
        annotations,
        linkService: inertLinkService,
        annotationStorage: pdf.annotationStorage,
        renderForms: true,
        enableScripting: false,
        hasJSActions: false,
        fieldObjects: fieldObjects as never,
      });
    })().catch((e) => {
      if (!cancelled && !isRenderCancelled(e)) console.error(`page ${pageNumber}:`, e);
    });

    return () => {
      cancelled = true;
      renderTask?.cancel();
      textLayer?.cancel();
    };
  }, [pdf, pageNumber, scale, dpr, fieldObjects]);

  useEffect(() => {
    const host = canvasHost.current;
    return () => {
      host?.querySelectorAll('canvas').forEach(releaseCanvas);
      // Frees the page's parsed resources in the worker; the page can be re-fetched later.
      // (Rejects harmlessly if the whole document was destroyed first.)
      pdf
        .getPage(pageNumber)
        .then((page) => page.cleanup())
        .catch(() => {});
    };
  }, [pdf, pageNumber]);

  return (
    <>
      <div ref={canvasHost} className="page-canvas" />
      <div ref={textHost} className="textLayer" />
      <div ref={formHost} className="annotationLayer" />
    </>
  );
});

/** Zero-sized canvases release their GPU/bitmap memory right away instead of at GC time. */
function releaseCanvas(canvas: HTMLCanvasElement) {
  canvas.width = 0;
  canvas.height = 0;
  canvas.remove();
}
