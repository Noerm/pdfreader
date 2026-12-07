/** Line icons for the tool row, keyed by `ToolMeta.icon` (plus `select`). 24×24, drawn in the text colour. */
const PATHS: Record<string, string[]> = {
  select: ['M5 3l14 7-6.5 2L10 19z'],
  text: ['M5 5h14', 'M12 5v14', 'M9 19h6'],
  highlighter: ['M14 4l6 6-8 8H6v-6z', 'M10 8l6 6', 'M4 21h8'],
  pen: ['M16.5 3.5a2.1 2.1 0 013 3L8 18l-4 1 1-4z', 'M14 6l3 3'],
  signature: ['M3 17c3-1 4-9 6.5-9S9 19 12 15s2-5 3.5-4 .5 4 2.5 4 2-1 3-1', 'M3 21h18'],
  image: ['M4 5h16v14H4z', 'M4 16l5-5 4 4 2-2 5 5', 'M15.5 8.5h.01'],
  square: ['M4 6h16v12H4z'],
  stamp: ['M9 3h6v5l2 4H7l2-4z', 'M4 12h16v4H4z', 'M5 20h14'],
  // Item actions (bar above a selected item, right-click menu).
  edit: ['M4 20h4L19 9l-4-4L4 16z', 'M13 7l4 4'],
  copy: ['M9 9h11v11H9z', 'M5 15H4V4h11v1'],
  paste: ['M9 4h6v3H9z', 'M15 5h3v15H6V5h3'],
  duplicate: ['M8 8h12v12H8z', 'M4 16V4h12', 'M14 11v6', 'M11 14h6'],
  trash: ['M4 7h16', 'M10 11v6', 'M14 11v6', 'M6 7l1 13h10l1-13', 'M9 7V4h6v3'],
  align: ['M4 6h16', 'M7 12h10', 'M4 18h16'],
  more: ['M4 12a1 1 0 102 0a1 1 0 10-2 0', 'M11 12a1 1 0 102 0a1 1 0 10-2 0', 'M18 12a1 1 0 102 0a1 1 0 10-2 0'],
  chevron: ['M9 6l6 6-6 6'],
  transparent: ['M4 4h16v16H4z', 'M4 12h8v8', 'M12 4v8h8'],
};

export function ToolIcon({ name }: { name: string }) {
  const paths = PATHS[name] ?? PATHS.square!;
  return (
    <svg className="tool-icon" viewBox="0 0 24 24" aria-hidden="true">
      {paths.map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}
