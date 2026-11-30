import { validatePrimitive, type DrawPrimitive } from './primitives';
import type { AnnotationBase, AnnotationJSON, EditorTool } from './types';

export class PluginError extends Error {
  constructor(
    readonly toolId: string,
    message: string,
  ) {
    super(`[${toolId}] ${message}`);
    this.name = 'PluginError';
  }
}

export interface DeserializeResult {
  annotations: AnnotationBase[];
  /** Annotations whose tool isn't registered (e.g. saved by a newer build). Keep and re-save them as-is. */
  unknown: AnnotationJSON[];
  /** Annotations that a registered tool rejected. */
  invalid: { json: AnnotationJSON; error: string }[];
}

export class ToolRegistry {
  private readonly tools = new Map<string, EditorTool>();
  private readonly shortcuts = new Map<string, string>();

  register(tool: EditorTool): this {
    const { id, shortcut } = tool.meta;
    if (this.tools.has(id)) throw new PluginError(id, 'a tool with this id is already registered');
    if (shortcut) {
      const key = shortcut.toLowerCase();
      const owner = this.shortcuts.get(key);
      if (owner) throw new PluginError(id, `shortcut "${shortcut}" is already used by "${owner}"`);
      this.shortcuts.set(key, id);
    }
    this.tools.set(id, tool);
    return this;
  }

  get(id: string): EditorTool | undefined {
    return this.tools.get(id);
  }

  list(): EditorTool[] {
    return [...this.tools.values()];
  }

  byShortcut(key: string): EditorTool | undefined {
    const id = this.shortcuts.get(key.toLowerCase());
    return id ? this.tools.get(id) : undefined;
  }

  toolFor(annotation: AnnotationBase): EditorTool {
    const tool = this.tools.get(annotation.tool);
    if (!tool) throw new PluginError(annotation.tool, 'no tool registered for annotation');
    return tool;
  }

  serializeAll(annotations: readonly AnnotationBase[]): AnnotationJSON[] {
    return annotations.map((a) => this.toolFor(a).serialize(a));
  }

  deserializeAll(jsons: readonly unknown[]): DeserializeResult {
    const result: DeserializeResult = { annotations: [], unknown: [], invalid: [] };
    for (const raw of jsons) {
      if (!isAnnotationJSON(raw)) {
        result.invalid.push({ json: raw as AnnotationJSON, error: 'not an annotation object' });
        continue;
      }
      const tool = this.tools.get(raw.tool);
      if (!tool) {
        result.unknown.push(raw);
        continue;
      }
      try {
        result.annotations.push(tool.deserialize(raw));
      } catch (e) {
        result.invalid.push({ json: raw, error: e instanceof Error ? e.message : String(e) });
      }
    }
    return result;
  }

  /**
   * Compiles annotations (in z-order) to primitives and validates them here, so a faulty
   * plugin is reported by name instead of failing the export in Rust.
   */
  compile(annotations: readonly AnnotationBase[], pageCount: number): DrawPrimitive[] {
    const out: DrawPrimitive[] = [];
    for (const annotation of annotations) {
      const tool = this.toolFor(annotation);
      for (const primitive of tool.compileToPrimitives(annotation)) {
        const error = validatePrimitive(primitive, pageCount);
        if (error) throw new PluginError(tool.meta.id, `annotation ${annotation.id}: ${error}`);
        out.push(primitive);
      }
    }
    return out;
  }
}

function isAnnotationJSON(v: unknown): v is AnnotationJSON {
  if (typeof v !== 'object' || v === null) return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o.id === 'string' &&
    typeof o.tool === 'string' &&
    typeof o.page === 'number' &&
    typeof o.schemaVersion === 'number' &&
    typeof o.createdAt === 'number'
  );
}
