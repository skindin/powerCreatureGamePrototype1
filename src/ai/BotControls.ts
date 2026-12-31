import type { BotVec2 } from "./BotObservation.js";

export type BotActionKey =
  | "move"
  | "sprint"
  | "climb"
  | "aim"
  | "jump"
  | "pickup"
  | "drop"
  | "throw"
  | "consume"
  | "melee"
  | "laser"
  | "useHeldItem";

export type BotAllowedActions = Record<BotActionKey, boolean>;

export interface BotInputLimits {
  allowedActions: BotAllowedActions;
  /** Maximum signed angular error (radians) added to aim vectors each tick. */
  aimNoiseRad: number;
  /** Maximum aim angular speed in rad/s; null means unlimited. */
  aimMaxTurnRateRadPerSec: number | null;
  /** Maximum signed angular error (radians) added to movement direction each tick. */
  moveNoiseRad: number;
  /** Multiplier clamped to [0, 1] applied to movement input magnitude. */
  moveSpeedScale: number;
  /** Non-negative input latency in ms (reserved for the developer latency pipeline). */
  inputLatencyMs: number;
  /** Per-action cooldowns in ms enforced on discrete actions. */
  actionCooldownMs: Partial<Record<BotActionKey, number>>;
}

export type BotInputLimitsPatch = Omit<
  Partial<BotInputLimits>,
  "allowedActions" | "actionCooldownMs"
> & {
  allowedActions?: Partial<BotAllowedActions>;
  actionCooldownMs?: Partial<Record<BotActionKey, number>>;
};

export interface BotControlIntent {
  move: { x: number; y: number };
  sprint: boolean;
  climb: boolean;
  aimDir: { x: number; y: number } | null;
  aimTarget: { x: number; y: number } | null;
  jump: boolean;
  pickup: boolean;
  drop: boolean;
  throwHold: boolean;
  throwRelease: boolean;
  throwArcRatio: number | null;
  consume: boolean;
  melee: boolean;
  laserAim: boolean;
  laserFire: boolean;
  laserPowerRatio: number | null;
  useHeldItem: boolean;
}

/**
 * The ONLY control surface exposed to bot scripts.
 * All developer-configured permissions, noise, turn-rate limits, and cooldowns
 * are enforced inside the backing BotControlChannel closure.
 */
export interface BotControlApi {
  move(dx: number, dy: number): void;
  stop(): void;
  setSprint(active: boolean): void;
  setClimb(active: boolean): void;
  aim(dx: number, dy: number): void;
  aimAt(worldX: number, worldY: number): void;
  jump(): void;
  pickup(): void;
  drop(): void;
  chargeThrow(arcRatio?: number): void;
  releaseThrow(arcRatio?: number): void;
  consume(active?: boolean): void;
  melee(): void;
  setLaser(aim: boolean, fire?: boolean, powerRatio?: number): void;
  useHeldItem(active?: boolean): void;
}

const ACTION_KEYS: readonly BotActionKey[] = [
  "move",
  "sprint",
  "climb",
  "aim",
  "jump",
  "pickup",
  "drop",
  "throw",
  "consume",
  "melee",
  "laser",
  "useHeldItem",
];

export function createEmptyBotControlIntent(): BotControlIntent {
  return {
    move: { x: 0, y: 0 },
    sprint: false,
    climb: false,
    aimDir: null,
    aimTarget: null,
    jump: false,
    pickup: false,
    drop: false,
    throwHold: false,
    throwRelease: false,
    throwArcRatio: null,
    consume: false,
    melee: false,
    laserAim: false,
    laserFire: false,
    laserPowerRatio: null,
    useHeldItem: false,
  };
}

export function createDefaultBotInputLimits(): BotInputLimits {
  return {
    allowedActions: {
      move: true,
      sprint: true,
      climb: true,
      aim: true,
      jump: true,
      pickup: true,
      drop: true,
      throw: true,
      consume: true,
      melee: true,
      laser: true,
      useHeldItem: true,
    },
    aimNoiseRad: 0,
    aimMaxTurnRateRadPerSec: null,
    moveNoiseRad: 0,
    moveSpeedScale: 1,
    inputLatencyMs: 0,
    actionCooldownMs: {},
  };
}

function clampNonNegative(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(0, value);
}

function clampUnit(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(1, value));
}

function normalizeAngle(rad: number): number {
  let a = rad;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function rotateVec(x: number, y: number, angleRad: number): { x: number; y: number } {
  if (angleRad === 0) return { x, y };
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  return {
    x: x * c - y * s,
    y: x * s + y * c,
  };
}

export function mergeBotInputLimits(
  base: BotInputLimits,
  patch?: BotInputLimitsPatch
): BotInputLimits {
  const allowedActions: BotAllowedActions = { ...base.allowedActions };
  if (patch?.allowedActions) {
    for (let i = 0; i < ACTION_KEYS.length; i++) {
      const key = ACTION_KEYS[i];
      if (typeof patch.allowedActions[key] === "boolean") {
        allowedActions[key] = patch.allowedActions[key]!;
      }
    }
  }

  const actionCooldownMs: Partial<Record<BotActionKey, number>> = {
    ...base.actionCooldownMs,
  };
  if (patch?.actionCooldownMs) {
    for (let i = 0; i < ACTION_KEYS.length; i++) {
      const key = ACTION_KEYS[i];
      const v = patch.actionCooldownMs[key];
      if (v !== undefined) {
        actionCooldownMs[key] = clampNonNegative(v, actionCooldownMs[key] ?? 0);
      }
    }
  }

  let aimMaxTurnRateRadPerSec = base.aimMaxTurnRateRadPerSec;
  if (patch && "aimMaxTurnRateRadPerSec" in patch) {
    if (patch.aimMaxTurnRateRadPerSec === null) {
      aimMaxTurnRateRadPerSec = null;
    } else if (patch.aimMaxTurnRateRadPerSec !== undefined) {
      aimMaxTurnRateRadPerSec = Number.isFinite(patch.aimMaxTurnRateRadPerSec)
        ? Math.max(0, patch.aimMaxTurnRateRadPerSec)
        : base.aimMaxTurnRateRadPerSec;
    }
  }

  return {
    allowedActions,
    aimNoiseRad:
      patch?.aimNoiseRad !== undefined
        ? clampNonNegative(patch.aimNoiseRad, base.aimNoiseRad)
        : base.aimNoiseRad,
    aimMaxTurnRateRadPerSec,
    moveNoiseRad:
      patch?.moveNoiseRad !== undefined
        ? clampNonNegative(patch.moveNoiseRad, base.moveNoiseRad)
        : base.moveNoiseRad,
    moveSpeedScale:
      patch?.moveSpeedScale !== undefined
        ? clampUnit(patch.moveSpeedScale, base.moveSpeedScale)
        : base.moveSpeedScale,
    inputLatencyMs:
      patch?.inputLatencyMs !== undefined
        ? clampNonNegative(patch.inputLatencyMs, base.inputLatencyMs)
        : base.inputLatencyMs,
    actionCooldownMs,
  };
}

/**
 * Developer-owned gatekeeper between a bot script and the game's input pipeline.
 * Each tick it opens a fresh intent, samples per-tick noise once (so scripts cannot
 * average out noise by calling aim()/move() multiple times), and hands out a frozen
 * function-only BotControlApi.
 */
export class BotControlChannel {
  private limits: BotInputLimits;
  private readonly rng: () => number;
  private tickOpen = false;
  private currentIntent: BotControlIntent = createEmptyBotControlIntent();
  private lastAimDir: { x: number; y: number } | null = null;
  private readonly lastActionTimes = new Map<BotActionKey, number>();

  constructor(limits?: BotInputLimitsPatch, rng: () => number = Math.random) {
    this.limits = mergeBotInputLimits(createDefaultBotInputLimits(), limits);
    this.rng = rng;
  }

  public updateLimits(patch: BotInputLimitsPatch): void {
    this.limits = mergeBotInputLimits(this.limits, patch);
  }

  public getLimits(): BotInputLimits {
    return {
      allowedActions: { ...this.limits.allowedActions },
      aimNoiseRad: this.limits.aimNoiseRad,
      aimMaxTurnRateRadPerSec: this.limits.aimMaxTurnRateRadPerSec,
      moveNoiseRad: this.limits.moveNoiseRad,
      moveSpeedScale: this.limits.moveSpeedScale,
      inputLatencyMs: this.limits.inputLatencyMs,
      actionCooldownMs: { ...this.limits.actionCooldownMs },
    };
  }

  public reset(): void {
    this.tickOpen = false;
    this.currentIntent = createEmptyBotControlIntent();
    this.lastAimDir = null;
    this.lastActionTimes.clear();
  }

  public beginTick(
    selfPos: BotVec2 | null,
    dt: number,
    nowMs: number
  ): Readonly<BotControlApi> {
    const safeDt = Number.isFinite(dt) ? Math.max(0, dt) : 0;
    const safeNowMs = Number.isFinite(nowMs) ? nowMs : 0;
    const safeSelfPos =
      selfPos && Number.isFinite(selfPos.x) && Number.isFinite(selfPos.y)
        ? { x: selfPos.x, y: selfPos.y }
        : null;

    const intent = createEmptyBotControlIntent();
    this.currentIntent = intent;
    this.tickOpen = true;

    // Sample once per tick so scripts cannot defeat inaccuracy via repeated calls.
    const aimNoiseOffset =
      this.limits.aimNoiseRad > 0
        ? (this.rng() * 2 - 1) * this.limits.aimNoiseRad
        : 0;
    const moveNoiseOffset =
      this.limits.moveNoiseRad > 0
        ? (this.rng() * 2 - 1) * this.limits.moveNoiseRad
        : 0;

    const isAllowed = (key: BotActionKey): boolean =>
      this.tickOpen && this.limits.allowedActions[key];

    const canTriggerCooldown = (key: BotActionKey): boolean => {
      const cooldown = this.limits.actionCooldownMs[key] ?? 0;
      if (cooldown <= 0) {
        this.lastActionTimes.set(key, safeNowMs);
        return true;
      }
      const lastTime = this.lastActionTimes.get(key);
      if (lastTime !== undefined && safeNowMs - lastTime < cooldown) {
        return false;
      }
      this.lastActionTimes.set(key, safeNowMs);
      return true;
    };

    const computeConstrainedAimDir = (dx: number, dy: number): { x: number; y: number } | null => {
      if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;
      const len = Math.hypot(dx, dy);
      if (len <= 1e-8) return null;

      let targetAngle = Math.atan2(dy / len, dx / len) + aimNoiseOffset;
      const maxTurnRate = this.limits.aimMaxTurnRateRadPerSec;
      if (maxTurnRate !== null && this.lastAimDir !== null) {
        const currentAngle = Math.atan2(this.lastAimDir.y, this.lastAimDir.x);
        const maxDelta = maxTurnRate * safeDt;
        const delta = normalizeAngle(targetAngle - currentAngle);
        if (Math.abs(delta) > maxDelta) {
          targetAngle = currentAngle + Math.sign(delta) * maxDelta;
        }
      }

      return {
        x: Math.cos(targetAngle),
        y: Math.sin(targetAngle),
      };
    };

    // Capture scale via closure so nothing on the frozen API leaks channel state or limits.
    const moveSpeedScale = this.limits.moveSpeedScale;

    const api: BotControlApi = {
      move(dx: number, dy: number): void {
        if (!isAllowed("move")) return;
        if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
        const len = Math.hypot(dx, dy);
        if (len <= 1e-8) {
          intent.move.x = 0;
          intent.move.y = 0;
          return;
        }
        const scale = (len > 1 ? 1 / len : 1) * moveSpeedScale;
        const rotated = rotateVec(dx * scale, dy * scale, moveNoiseOffset);
        intent.move.x = rotated.x;
        intent.move.y = rotated.y;
      },

      stop(): void {
        if (!isAllowed("move")) return;
        intent.move.x = 0;
        intent.move.y = 0;
      },

      setSprint(active: boolean): void {
        if (!isAllowed("sprint")) return;
        intent.sprint = Boolean(active);
      },

      setClimb(active: boolean): void {
        if (!isAllowed("climb")) return;
        intent.climb = Boolean(active);
      },

      aim(dx: number, dy: number): void {
        if (!isAllowed("aim")) return;
        const dir = computeConstrainedAimDir(dx, dy);
        if (!dir) return;
        intent.aimDir = dir;
        intent.aimTarget = null;
      },

      aimAt(worldX: number, worldY: number): void {
        if (!isAllowed("aim")) return;
        if (!safeSelfPos) return;
        if (!Number.isFinite(worldX) || !Number.isFinite(worldY)) return;
        const dx = worldX - safeSelfPos.x;
        const dy = worldY - safeSelfPos.y;
        const dist = Math.hypot(dx, dy);
        const dir = computeConstrainedAimDir(dx, dy);
        if (!dir) return;
        intent.aimDir = dir;
        intent.aimTarget = {
          x: safeSelfPos.x + dir.x * dist,
          y: safeSelfPos.y + dir.y * dist,
        };
      },

      jump(): void {
        if (!isAllowed("jump")) return;
        if (!canTriggerCooldown("jump")) return;
        intent.jump = true;
      },

      pickup(): void {
        if (!isAllowed("pickup")) return;
        if (!canTriggerCooldown("pickup")) return;
        intent.pickup = true;
      },

      drop(): void {
        if (!isAllowed("drop")) return;
        if (!canTriggerCooldown("drop")) return;
        intent.drop = true;
      },

      chargeThrow(arcRatio?: number): void {
        if (!isAllowed("throw")) return;
        intent.throwHold = true;
        if (arcRatio !== undefined && Number.isFinite(arcRatio)) {
          intent.throwArcRatio = clampUnit(arcRatio, 0.5);
        }
      },

      releaseThrow(arcRatio?: number): void {
        if (!isAllowed("throw")) return;
        if (!canTriggerCooldown("throw")) return;
        intent.throwRelease = true;
        if (arcRatio !== undefined && Number.isFinite(arcRatio)) {
          intent.throwArcRatio = clampUnit(arcRatio, 0.5);
        }
      },

      consume(active: boolean = true): void {
        if (!isAllowed("consume")) return;
        intent.consume = Boolean(active);
      },

      melee(): void {
        if (!isAllowed("melee")) return;
        if (!canTriggerCooldown("melee")) return;
        intent.melee = true;
      },

      setLaser(aim: boolean, fire: boolean = false, powerRatio?: number): void {
        if (!isAllowed("laser")) return;
        const wantAim = Boolean(aim);
        intent.laserAim = wantAim;
        intent.laserFire = wantAim && Boolean(fire);
        if (powerRatio !== undefined && Number.isFinite(powerRatio)) {
          intent.laserPowerRatio = clampUnit(powerRatio, 1);
        }
      },

      useHeldItem(active: boolean = true): void {
        if (!isAllowed("useHeldItem")) return;
        intent.useHeldItem = Boolean(active);
      },
    };

    return Object.freeze(api);
  }

  public finalizeTick(): BotControlIntent {
    this.tickOpen = false;
    if (this.currentIntent.aimDir !== null) {
      this.lastAimDir = {
        x: this.currentIntent.aimDir.x,
        y: this.currentIntent.aimDir.y,
      };
    }
    return this.currentIntent;
  }
}
