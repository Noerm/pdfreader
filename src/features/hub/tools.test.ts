import { describe, expect, it } from 'vitest';

import { HUB_TOOLS, nextTabIndex, tabsFor, toolsIn, type HubTool } from './tools';

const tool = (id: HubTool['id'], category: HubTool['category']): HubTool => ({
  id,
  title: id,
  description: '',
  category,
  badges: [],
});

describe('hub tabs', () => {
  it('lists All first and hides categories without tools', () => {
    expect(tabsFor([tool('edit', 'edit'), tool('compress', 'optimize')])).toEqual(['all', 'optimize', 'edit']);
    expect(tabsFor([])).toEqual(['all']);
  });

  it('the shipped catalogue has no empty tab', () => {
    for (const tab of tabsFor(HUB_TOOLS)) expect(toolsIn(HUB_TOOLS, tab).length).toBeGreaterThan(0);
  });

  it('filters by category and keeps catalogue order', () => {
    const tools = [tool('edit', 'edit'), tool('compress', 'optimize'), tool('watermark', 'edit')];
    expect(toolsIn(tools, 'edit').map((t) => t.id)).toEqual(['edit', 'watermark']);
    expect(toolsIn(tools, 'all').map((t) => t.id)).toEqual(['edit', 'compress', 'watermark']);
  });

  it('tool ids are unique', () => {
    expect(new Set(HUB_TOOLS.map((t) => t.id)).size).toBe(HUB_TOOLS.length);
  });
});

describe('tab keyboard navigation', () => {
  it('wraps with arrows and jumps with Home/End', () => {
    expect(nextTabIndex('ArrowRight', 2, 3)).toBe(0);
    expect(nextTabIndex('ArrowLeft', 0, 3)).toBe(2);
    expect(nextTabIndex('Home', 2, 3)).toBe(0);
    expect(nextTabIndex('End', 0, 3)).toBe(2);
    expect(nextTabIndex('Enter', 0, 3)).toBeNull();
  });
});
