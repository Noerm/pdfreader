import { ToolRegistry } from './registry';
import { highlightTool } from './tools/highlight';
import { imageStampTool } from './tools/imageStamp';
import { inkTool } from './tools/ink';
import { rectangleTool } from './tools/rectangle';
import { textBoxTool } from './tools/textBox';

export * from './primitives';
export * from './registry';
export type * from './types';

/** The MVP tool set. New tools: add a file under tools/ and one register() call here. */
export function createDefaultRegistry(): ToolRegistry {
  return new ToolRegistry()
    .register(highlightTool)
    .register(inkTool)
    .register(textBoxTool)
    .register(rectangleTool)
    .register(imageStampTool);
}

/** App-wide registry instance used by the viewer, overlay and export. */
export const defaultRegistry = createDefaultRegistry();
