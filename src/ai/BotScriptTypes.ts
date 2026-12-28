import type { BotControlApi } from "./BotControls.js";
import type { BotObservation } from "./BotObservation.js";

export type BotScriptMemory = Record<string, unknown>;

export type BotScriptTickFn = (
  obs: Readonly<BotObservation>,
  controls: Readonly<BotControlApi>,
  memory: BotScriptMemory
) => void;

export interface BotScriptDescriptor {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly source: string;
  readonly isBuiltIn?: boolean;
}

export interface BotScriptExecutionResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly durationMs: number;
}
