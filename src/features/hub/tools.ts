/** The Tools hub catalogue: data only, so tabs and filtering can be tested without React. */

export type ToolCategory = 'optimize' | 'convert' | 'organize' | 'edit';
export type HubTab = 'all' | ToolCategory;

/** File-type chips on a card. `to` marks the output side of a conversion (drawn after an arrow). */
export type BadgeKind = 'pdf' | 'jpg' | 'png' | 'txt';
export interface Badge {
  kind: BadgeKind;
  to?: boolean;
}

export type ToolId = 'compress' | 'merge' | 'edit' | 'watermark';

export interface HubTool {
  id: ToolId;
  title: string;
  description: string;
  category: ToolCategory;
  badges: Badge[];
}

export const TAB_LABELS: Record<HubTab, string> = {
  all: 'All',
  optimize: 'Optimize',
  convert: 'Convert',
  organize: 'Organize',
  edit: 'Edit',
};

const TAB_ORDER: HubTab[] = ['all', 'optimize', 'convert', 'organize', 'edit'];

export const HUB_TOOLS: HubTool[] = [
  {
    id: 'compress',
    title: 'Compress PDF',
    description: 'Make a PDF smaller for email and sharing.',
    category: 'optimize',
    badges: [{ kind: 'pdf' }],
  },
  {
    id: 'merge',
    title: 'Merge / Organize',
    description: 'Combine PDFs, reorder and delete pages.',
    category: 'organize',
    badges: [{ kind: 'pdf' }, { kind: 'pdf' }],
  },
  {
    id: 'edit',
    title: 'Edit PDF',
    description: 'Fill forms, add text, highlights, drawings and images.',
    category: 'edit',
    badges: [{ kind: 'pdf' }],
  },
  {
    id: 'watermark',
    title: 'Watermark / Stamp',
    description: 'Add a diagonal watermark or a rubber stamp to pages.',
    category: 'edit',
    badges: [{ kind: 'pdf' }],
  },
];

/** "All" first, then only the categories that have at least one tool, in a fixed order. */
export function tabsFor(tools: readonly HubTool[]): HubTab[] {
  const used = new Set(tools.map((t) => t.category));
  return TAB_ORDER.filter((tab) => tab === 'all' || used.has(tab));
}

export function toolsIn(tools: readonly HubTool[], tab: HubTab): HubTool[] {
  return tab === 'all' ? [...tools] : tools.filter((t) => t.category === tab);
}

/** Roving focus for the tab list: arrows wrap, Home/End jump. `null` for other keys. */
export function nextTabIndex(key: string, index: number, count: number): number | null {
  switch (key) {
    case 'ArrowRight':
      return (index + 1) % count;
    case 'ArrowLeft':
      return (index - 1 + count) % count;
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
    default:
      return null;
  }
}
