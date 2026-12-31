import {
  compileBotScript,
  type BotCompileResult,
  type BotSandboxOptions,
} from "./BotScriptSandbox.js";
import type { BotScriptDescriptor, BotScriptTickFn } from "./BotScriptTypes.js";
import { STARTER_BOT_SCRIPTS } from "./StarterBotScripts.js";

export interface BotScriptRegistryEntry {
  readonly descriptor: BotScriptDescriptor;
  readonly compiledFn: BotScriptTickFn | null;
  readonly compileError: string | null;
  readonly version: number;
}

export const BUILT_IN_IDLE_SCRIPT: BotScriptDescriptor = Object.freeze({
  id: "idle",
  name: "Idle",
  description: "Minimal safe built-in script that holds the bot still.",
  source: "controls.stop();",
  isBuiltIn: true,
});

/**
 * Central catalog of selectable, runtime-editable bot scripts.
 * Tracks monotonic per-script version numbers so active bot runners can hot-reload changes.
 */
export class BotScriptRegistry {
  private readonly entries = new Map<string, BotScriptRegistryEntry>();
  private readonly listeners = new Set<() => void>();
  private readonly sandboxOptions?: BotSandboxOptions;

  constructor(sandboxOptions?: BotSandboxOptions) {
    this.sandboxOptions = sandboxOptions;
  }

  private notify(): void {
    for (const listener of Array.from(this.listeners)) {
      try {
        listener();
      } catch {
        // Isolate subscriber errors from registry updates.
      }
    }
  }

  public register(descriptor: BotScriptDescriptor): BotCompileResult {
    const compiled = compileBotScript(descriptor.source, this.sandboxOptions);
    const prev = this.entries.get(descriptor.id);
    const version = prev ? prev.version + 1 : 1;

    this.entries.set(descriptor.id, {
      descriptor: {
        id: descriptor.id,
        name: descriptor.name,
        description: descriptor.description,
        source: descriptor.source,
        isBuiltIn: descriptor.isBuiltIn,
      },
      compiledFn: compiled.ok ? compiled.fn : null,
      compileError: compiled.ok ? null : compiled.error,
      version,
    });

    this.notify();
    return compiled;
  }

  public updateSource(id: string, source: string): BotCompileResult {
    const prev = this.entries.get(id);
    if (!prev) {
      return { ok: false, error: `Script not found: ${id}` };
    }

    const compiled = compileBotScript(source, this.sandboxOptions);
    this.entries.set(id, {
      descriptor: {
        id: prev.descriptor.id,
        name: prev.descriptor.name,
        description: prev.descriptor.description,
        source,
        isBuiltIn: prev.descriptor.isBuiltIn,
      },
      compiledFn: compiled.ok ? compiled.fn : null,
      compileError: compiled.ok ? null : compiled.error,
      version: prev.version + 1,
    });

    this.notify();
    return compiled;
  }

  public unregister(id: string, force = false): boolean {
    const entry = this.entries.get(id);
    if (!entry) return false;
    if (entry.descriptor.isBuiltIn && !force) {
      return false;
    }
    const deleted = this.entries.delete(id);
    if (deleted) {
      this.notify();
    }
    return deleted;
  }

  public get(id: string): BotScriptDescriptor | undefined {
    return this.entries.get(id)?.descriptor;
  }

  public getEntry(id: string): BotScriptRegistryEntry | undefined {
    return this.entries.get(id);
  }

  public getCompiled(id: string): BotScriptTickFn | null {
    return this.entries.get(id)?.compiledFn ?? null;
  }

  public list(): BotScriptDescriptor[] {
    return Array.from(this.entries.values(), (entry) => entry.descriptor);
  }

  public listEntries(): BotScriptRegistryEntry[] {
    return Array.from(this.entries.values());
  }

  public has(id: string): boolean {
    return this.entries.has(id);
  }

  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

export function createDefaultBotScriptRegistry(
  sandboxOptions?: BotSandboxOptions
): BotScriptRegistry {
  const registry = new BotScriptRegistry(sandboxOptions);
  registry.register(BUILT_IN_IDLE_SCRIPT);
  for (const script of STARTER_BOT_SCRIPTS) {
    registry.register(script);
  }
  return registry;
}

export const botScriptRegistry: BotScriptRegistry = createDefaultBotScriptRegistry();
