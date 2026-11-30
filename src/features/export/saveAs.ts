import { ipc } from '../../ipc/commands';
import { defaultRegistry } from '../../plugins';
import { useAnnotationStore } from '../../stores/annotationStore';
import { describeError, useDocumentStore } from '../../stores/documentStore';

/**
 * Save as…: form-field values (written into the PDF by pdf.js) + annotations (flattened by Rust).
 * 1. If any field was filled, pdf.js serializes the document with those values and the backend
 *    keeps that as the export source.
 * 2. Annotations compile to primitives; Rust bakes them in, shows the save dialog and writes atomically.
 */
export async function saveAs(): Promise<void> {
  const docs = useDocumentStore.getState();
  const { meta, pdf } = docs;
  if (!meta || !pdf) return;

  try {
    const primitives = defaultRegistry.compile(useAnnotationStore.getState().annotations, meta.pageCount);
    if (pdf.annotationStorage.size > 0) {
      await ipc.setFormBytes(meta.docId, await pdf.saveDocument());
    }
    const result = await ipc.exportDocument({ docId: meta.docId, primitives, pageOps: [] });
    if (!result) return; // dialog cancelled

    docs.markFormsSaved();
    useAnnotationStore.getState().markSaved();
    const warnings = result.warnings.length ? ` Warnings: ${result.warnings.join(' ')}` : '';
    docs.setNotice(`Saved to ${result.path} (${result.pageCount} pages, ${result.elapsedMs} ms).${warnings}`);
  } catch (e) {
    docs.setError(`Could not save: ${describeError(e)}`);
  }
}
