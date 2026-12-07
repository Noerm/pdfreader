import type { WatermarkAnnotation } from '../../plugins/tools/watermark';
import type { AnnotationBase } from '../../plugins/types';

/** `press`: pointer-down and hover (select / drag / cursor). `open`: double-click to edit. */
export type PickPurpose = 'press' | 'open';

/**
 * A diagonal watermark covers most of the page, so a plain press or hover passes through it to the
 * text layer and form fields. It is only reachable by double-click (which opens its edit dialog).
 */
const passesThrough = (a: AnnotationBase) =>
  a.tool === 'watermark' && (a as WatermarkAnnotation).style === 'diagonal';

/**
 * The annotations a pointer event may grab, bottom to top. In Select mode any annotation (but see
 * `passesThrough`); with a drawing tool the selected one, plus any of `ownTool`'s own annotations
 * (a tool that can edit them passes its id, so e.g. the Text tool clicks into existing text).
 */
export function pickCandidates(
  annotations: readonly AnnotationBase[],
  opts: { selectMode: boolean; selectedId: string | null; purpose: PickPurpose; ownTool?: string },
): AnnotationBase[] {
  const pool = opts.selectMode
    ? annotations
    : annotations.filter((a) => a.id === opts.selectedId || (opts.ownTool !== undefined && a.tool === opts.ownTool));
  return opts.purpose === 'press' ? pool.filter((a) => !passesThrough(a)) : [...pool];
}
