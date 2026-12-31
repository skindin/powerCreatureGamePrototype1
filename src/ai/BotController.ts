import type { Character } from "../character/Character.js";
import type { Arena } from "../engine/Arena.js";
import type { GameObject } from "../engine/GameObject.js";
import {
  BotControlChannel,
  createEmptyBotControlIntent,
  type BotControlIntent,
} from "./BotControls.js";
import { applyBotControlIntent } from "./BotIntentApplier.js";
import type { BotObservation } from "./BotObservation.js";
import { buildBotObservation } from "./BotObservationBuilder.js";
import {
  cloneBotProfile,
  createDefaultBotProfile,
  mergeBotProfile,
  type BotProfile,
  type BotProfilePatch,
} from "./BotProfile.js";
import {
  BUILT_IN_IDLE_SCRIPT,
  botScriptRegistry,
  type BotScriptRegistry,
} from "./BotScriptRegistry.js";
import { BotScriptRunner, type BotSandboxOptions } from "./BotScriptSandbox.js";
import type { BotScriptExecutionResult } from "./BotScriptTypes.js";

export interface BotControllerOptions {
  scriptId?: string;
  profile?: BotProfilePatch;
  enabled?: boolean;
  registry?: BotScriptRegistry;
  sandboxOptions?: BotSandboxOptions;
  rng?: () => number;
}

export interface BotTickContext {
  character: Character;
  arena: Arena;
  characters: readonly Character[];
  objects: GameObject[];
  tick: number;
  dt: number;
  nowMs: number;
}

interface QueuedLatencyIntent {
  deliverAtMs: number;
  intent: BotControlIntent;
}

function cloneIntent(src: BotControlIntent): BotControlIntent {
  return {
    move: { x: src.move.x, y: src.move.y },
    sprint: src.sprint,
    climb: src.climb,
    aimDir: src.aimDir ? { x: src.aimDir.x, y: src.aimDir.y } : null,
    aimTarget: src.aimTarget ? { x: src.aimTarget.x, y: src.aimTarget.y } : null,
    jump: src.jump,
    pickup: src.pickup,
    drop: src.drop,
    throwHold: src.throwHold,
    throwRelease: src.throwRelease,
    throwArcRatio: src.throwArcRatio,
    consume: src.consume,
    melee: src.melee,
    laserAim: src.laserAim,
    laserFire: src.laserFire,
    laserPowerRatio: src.laserPowerRatio,
    useHeldItem: src.useHeldItem,
  };
}

function stripOneShots(src: BotControlIntent): BotControlIntent {
  const copy = cloneIntent(src);
  copy.jump = false;
  copy.pickup = false;
  copy.drop = false;
  copy.throwRelease = false;
  copy.melee = false;
  return copy;
}

const botControllersByCharacter = new WeakMap<Character, BotController>();

export function attachBotController(
  character: Character,
  controller: BotController
): BotController {
  botControllersByCharacter.set(character, controller);
  return controller;
}

export function getBotController(character: Character): BotController | null {
  return botControllersByCharacter.get(character) ?? null;
}

export function detachBotController(character: Character): boolean {
  return botControllersByCharacter.delete(character);
}

/**
 * Combines the Developer Layer (BotProfile awareness filter, decision cadence,
 * input latency queue, and BotControlChannel limiters) with the isolated Script Runner.
 */
export class BotController {
  public enabled: boolean;
  private _scriptId: string;
  private profile: BotProfile;
  private readonly channel: BotControlChannel;
  private readonly runner: BotScriptRunner;
  private readonly registry: BotScriptRegistry;
  private readonly rng: () => number;
  private boundScriptVersion = 0;

  private lastDecisionTimeMs: number | null = null;
  private heldContinuousIntent: BotControlIntent = createEmptyBotControlIntent();
  private lastDeliveredContinuousIntent: BotControlIntent = createEmptyBotControlIntent();
  private latencyQueue: QueuedLatencyIntent[] = [];

  private _lastObservation: Readonly<BotObservation> | null = null;
  private _lastIntent: BotControlIntent | null = null;
  private _lastExecutionResult: BotScriptExecutionResult | null = null;

  constructor(options?: BotControllerOptions) {
    this.enabled = options?.enabled ?? true;
    this.registry = options?.registry ?? botScriptRegistry;
    this.rng = options?.rng ?? Math.random;
    this.profile = mergeBotProfile(createDefaultBotProfile(), options?.profile);
    this.channel = new BotControlChannel(this.profile.skills.inputLimits, this.rng);

    const requestedId = options?.scriptId ?? BUILT_IN_IDLE_SCRIPT.id;
    const entry = this.registry.getEntry(requestedId) ?? this.registry.getEntry(BUILT_IN_IDLE_SCRIPT.id);
    const initialDescriptor = entry?.descriptor ?? BUILT_IN_IDLE_SCRIPT;
    this._scriptId = initialDescriptor.id;
    this.boundScriptVersion = entry?.version ?? 0;

    this.runner = new BotScriptRunner(initialDescriptor, options?.sandboxOptions);
    if (entry) {
      this.runner.setCompiledScript(entry.descriptor, entry.compiledFn, entry.compileError, false);
    }
  }

  public get scriptId(): string {
    return this._scriptId;
  }

  public get lastObservation(): Readonly<BotObservation> | null {
    return this._lastObservation;
  }

  public get lastIntent(): BotControlIntent | null {
    return this._lastIntent;
  }

  public get lastExecutionResult(): BotScriptExecutionResult | null {
    return this._lastExecutionResult;
  }

  public get isReady(): boolean {
    return this.runner.isReady;
  }

  public get isQuarantined(): boolean {
    return this.runner.isQuarantined;
  }

  public get compileError(): string | null {
    return this.runner.compileError;
  }

  public get lastError(): string | null {
    return this.runner.lastError;
  }

  public get lastDurationMs(): number {
    return this.runner.lastDurationMs;
  }

  public setScriptId(scriptId: string): boolean {
    const entry = this.registry.getEntry(scriptId);
    if (!entry) return false;

    this._scriptId = entry.descriptor.id;
    this.boundScriptVersion = entry.version;
    this.runner.setCompiledScript(entry.descriptor, entry.compiledFn, entry.compileError, false);
    this.lastDecisionTimeMs = null;
    this.heldContinuousIntent = createEmptyBotControlIntent();
    this.lastDeliveredContinuousIntent = createEmptyBotControlIntent();
    this.latencyQueue = [];
    this.channel.reset();
    return true;
  }

  public syncScriptFromRegistry(): void {
    const entry = this.registry.getEntry(this._scriptId);
    if (!entry || entry.version === this.boundScriptVersion) return;

    this.boundScriptVersion = entry.version;
    this.runner.setCompiledScript(entry.descriptor, entry.compiledFn, entry.compileError, true);
  }

  public updateProfile(patch: BotProfilePatch): void {
    this.profile = mergeBotProfile(this.profile, patch);
    this.channel.updateLimits(this.profile.skills.inputLimits);
  }

  public getProfile(): BotProfile {
    return cloneBotProfile(this.profile);
  }

  public reset(): void {
    this.runner.resetMemory();
    this.channel.reset();
    this.latencyQueue = [];
    this.lastDecisionTimeMs = null;
    this.heldContinuousIntent = createEmptyBotControlIntent();
    this.lastDeliveredContinuousIntent = createEmptyBotControlIntent();
    this._lastObservation = null;
    this._lastIntent = null;
    this._lastExecutionResult = null;
  }

  public evaluateTick(ctx: BotTickContext): BotControlIntent {
    const char = ctx.character;
    if (
      !this.enabled ||
      char.isDying ||
      (char as { isAwaitingRespawn?: boolean }).isAwaitingRespawn
    ) {
      const empty = createEmptyBotControlIntent();
      this._lastIntent = empty;
      return empty;
    }

    this.syncScriptFromRegistry();

    const intervalMs = this.profile.skills.decisionIntervalMs;
    const isDecisionDue =
      this.lastDecisionTimeMs === null ||
      intervalMs <= 0 ||
      ctx.nowMs - this.lastDecisionTimeMs >= intervalMs;

    let producedIntent: BotControlIntent;
    if (isDecisionDue) {
      const obs = buildBotObservation({
        self: char,
        arena: ctx.arena,
        characters: ctx.characters,
        objects: ctx.objects,
        profile: this.profile,
        tick: ctx.tick,
        dt: ctx.dt,
        timeMs: ctx.nowMs,
        rng: this.rng,
        getTeam: (other) => getBotController(other)?.profile.team ?? null,
      });

      const api = this.channel.beginTick(
        { x: char.position.x, y: char.position.y },
        ctx.dt,
        ctx.nowMs
      );
      const execResult = this.runner.runTick(obs, api);
      producedIntent = this.channel.finalizeTick();

      this._lastObservation = obs;
      this._lastExecutionResult = execResult;
      this.lastDecisionTimeMs = ctx.nowMs;
      this.heldContinuousIntent = stripOneShots(producedIntent);
    } else {
      producedIntent = cloneIntent(this.heldContinuousIntent);
    }

    const latencyMs = this.profile.skills.inputLimits.inputLatencyMs;
    let activeIntent: BotControlIntent;

    if (latencyMs <= 0) {
      if (this.latencyQueue.length > 0) {
        this.latencyQueue = [];
      }
      activeIntent = producedIntent;
      this.lastDeliveredContinuousIntent = stripOneShots(activeIntent);
    } else {
      this.latencyQueue.push({
        deliverAtMs: ctx.nowMs + latencyMs,
        intent: cloneIntent(producedIntent),
      });

      let popped: BotControlIntent | null = null;
      let jump = false;
      let pickup = false;
      let drop = false;
      let throwRelease = false;
      let melee = false;

      while (this.latencyQueue.length > 0 && this.latencyQueue[0].deliverAtMs <= ctx.nowMs) {
        const next = this.latencyQueue.shift()!.intent;
        popped = next;
        jump = jump || next.jump;
        pickup = pickup || next.pickup;
        drop = drop || next.drop;
        throwRelease = throwRelease || next.throwRelease;
        melee = melee || next.melee;
      }

      if (popped) {
        popped.jump = jump;
        popped.pickup = pickup;
        popped.drop = drop;
        popped.throwRelease = throwRelease;
        popped.melee = melee;
        activeIntent = popped;
        this.lastDeliveredContinuousIntent = stripOneShots(activeIntent);
      } else {
        activeIntent = cloneIntent(this.lastDeliveredContinuousIntent);
      }
    }

    this._lastIntent = activeIntent;
    return activeIntent;
  }

  public stepCharacter(ctx: BotTickContext): BotControlIntent {
    const intent = this.evaluateTick(ctx);
    applyBotControlIntent({
      character: ctx.character,
      intent,
      dt: ctx.dt,
      arena: ctx.arena,
      allCharacters: ctx.characters,
      objects: ctx.objects,
    });
    return intent;
  }
}
