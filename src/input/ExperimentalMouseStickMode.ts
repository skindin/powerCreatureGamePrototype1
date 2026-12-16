import type { ControlBlock } from "./schema/ControlSchemaTypes.js";
import { getControlSchemaRevision } from "./schema/ControlSchemaTypes.js";
import { ControlBlockInheritance } from "./schema/ControlBlockInheritance.js";

const STORAGE_KEY_ENABLED = "pcg_experimental_mouse_stick_mode";
const STORAGE_KEY_SENS = "pcg_experimental_mouse_stick_sens";

export class ExperimentalMouseStickMode {
  public enabled: boolean = false;
  public sensitivity: number = 1.0;
  public baseStickRadiusPx: number = 130;
  public maxCircleRadiusWorld: number = 5.0;
  public deadzone: number = 0.06;

  public cursorStick: { x: number; y: number } = { x: 0, y: 0 };
  public moveStick: { x: number; y: number } = { x: 0, y: 0 };
  public lastValidMoveVector: { x: number; y: number } = { x: 1, y: 0 };
  public hasLastValidMoveVector: boolean = false;
  public aimStick: { x: number; y: number } = { x: 0, y: 0 };
  public hasCustomAimStick: boolean = false;
  public isAimMode: boolean = false;
  public isWalkHeld: boolean = false;

  private listeners: Set<() => void> = new Set();
  private cachedSourceBlocks: ControlBlock[] | null = null;
  private cachedRevision: number = -1;
  private cachedOwnerPrefabId: string | undefined = undefined;
  private cachedTransformedBlocks: ControlBlock[] | null = null;

  constructor() {
    this.loadFromStorage();
  }

  private loadFromStorage(): void {
    if (typeof window === "undefined" || typeof localStorage === "undefined") return;
    try {
      const savedEnabled = localStorage.getItem(STORAGE_KEY_ENABLED);
      if (savedEnabled === "true") {
        this.enabled = true;
      }
      const savedSens = localStorage.getItem(STORAGE_KEY_SENS);
      if (savedSens !== null) {
        const parsed = parseFloat(savedSens);
        if (Number.isFinite(parsed)) {
          this.sensitivity = Math.max(0.25, Math.min(4.0, parsed));
        }
      }
    } catch { }
  }

  private persistToStorage(): void {
    if (typeof window === "undefined" || typeof localStorage === "undefined") return;
    try {
      localStorage.setItem(STORAGE_KEY_ENABLED, this.enabled ? "true" : "false");
      localStorage.setItem(STORAGE_KEY_SENS, this.sensitivity.toFixed(2));
    } catch { }
  }

  public onChange(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  private notifyListeners(): void {
    for (const cb of Array.from(this.listeners)) {
      try {
        cb();
      } catch { }
    }
  }

  public setEnabled(next: boolean): void {
    const normalized = Boolean(next);
    if (this.enabled === normalized) return;
    this.enabled = normalized;
    this.cursorStick.x = 0;
    this.cursorStick.y = 0;
    this.moveStick.x = 0;
    this.moveStick.y = 0;
    this.lastValidMoveVector.x = 1;
    this.lastValidMoveVector.y = 0;
    this.hasLastValidMoveVector = false;
    this.aimStick.x = 0;
    this.aimStick.y = 0;
    this.hasCustomAimStick = false;
    this.isAimMode = false;
    this.isWalkHeld = false;
    this.persistToStorage();
    this.notifyListeners();
  }

  public setSensitivity(val: number): void {
    if (!Number.isFinite(val)) return;
    const clamped = Math.round(Math.max(0.25, Math.min(4.0, val)) * 100) / 100;
    if (this.sensitivity === clamped) return;
    this.sensitivity = clamped;
    this.persistToStorage();
    this.notifyListeners();
  }

  private recordMoveStickIfValid(): void {
    const mag = Math.hypot(this.moveStick.x, this.moveStick.y);
    if (mag > this.deadzone) {
      const rescaled = Math.max(0, Math.min(1, (mag - this.deadzone) / (1 - this.deadzone)));
      this.lastValidMoveVector.x = (this.moveStick.x / mag) * rescaled;
      this.lastValidMoveVector.y = (this.moveStick.y / mag) * rescaled;
      this.hasLastValidMoveVector = true;
    }
  }

  public setAimMode(active: boolean): void {
    const normalized = Boolean(active);
    if (normalized === this.isAimMode) return;
    if (normalized) {
      this.recordMoveStickIfValid();
      this.aimStick.x = this.cursorStick.x;
      this.aimStick.y = this.cursorStick.y;
      this.hasCustomAimStick = true;
      this.isAimMode = true;
    } else {
      this.moveStick.x = this.cursorStick.x;
      this.moveStick.y = this.cursorStick.y;
      this.isAimMode = false;
      this.recordMoveStickIfValid();
    }
  }

  public getCircleRadiusWorld(vp?: { width: number; height: number; scale: number } | null): number {
    const targetWorld = this.maxCircleRadiusWorld;
    if (vp && vp.scale > 0.0001 && vp.width > 0 && vp.height > 0) {
      const fitHalfWorld = (Math.min(vp.width, vp.height) * 0.44) / vp.scale;
      return Math.max(2.0, Math.min(targetWorld, fitHalfWorld));
    }
    return targetWorld;
  }

  public applyRawDelta(dxCanvasPx: number, dyCanvasPx: number, circleRadiusCanvasPx?: number): void {
    if (!this.enabled) return;
    const denom = Math.max(20, circleRadiusCanvasPx ?? this.baseStickRadiusPx);
    this.cursorStick.x += (dxCanvasPx * this.sensitivity) / denom;
    this.cursorStick.y += (dyCanvasPx * this.sensitivity) / denom;
    const mag = Math.hypot(this.cursorStick.x, this.cursorStick.y);
    if (mag > 1.0) {
      this.cursorStick.x /= mag;
      this.cursorStick.y /= mag;
    }
    if (this.isAimMode) {
      this.aimStick.x = this.cursorStick.x;
      this.aimStick.y = this.cursorStick.y;
      this.hasCustomAimStick = true;
    } else {
      this.moveStick.x = this.cursorStick.x;
      this.moveStick.y = this.cursorStick.y;
      this.recordMoveStickIfValid();
      if (!this.hasCustomAimStick) {
        this.aimStick.x = this.cursorStick.x;
        this.aimStick.y = this.cursorStick.y;
      }
    }
  }

  public getMoveVector(isForwardHeld: boolean, fallbackFacingAngle: number = 0): { x: number; y: number } {
    if (!this.enabled || !isForwardHeld) {
      return { x: 0, y: 0 };
    }
    if (!this.isAimMode) {
      const mag = Math.hypot(this.moveStick.x, this.moveStick.y);
      if (mag > this.deadzone) {
        this.recordMoveStickIfValid();
        return {
          x: this.lastValidMoveVector.x,
          y: this.lastValidMoveVector.y,
        };
      }
    }
    if (this.hasLastValidMoveVector && Math.hypot(this.lastValidMoveVector.x, this.lastValidMoveVector.y) > 0.001) {
      return {
        x: this.lastValidMoveVector.x,
        y: this.lastValidMoveVector.y,
      };
    }
    const vx = Math.cos(fallbackFacingAngle);
    const vy = Math.sin(fallbackFacingAngle);
    this.lastValidMoveVector.x = vx;
    this.lastValidMoveVector.y = vy;
    this.hasLastValidMoveVector = true;
    return { x: vx, y: vy };
  }

  public getCursorStick(): { x: number; y: number } {
    return this.cursorStick;
  }

  public getActiveAimStick(): { x: number; y: number } {
    return this.aimStick;
  }

  public getWalkDirectionAngle(fallbackFacingAngle: number = 0): number {
    if (!this.isAimMode && Math.hypot(this.moveStick.x, this.moveStick.y) > this.deadzone) {
      return Math.atan2(this.moveStick.y, this.moveStick.x);
    }
    if (this.hasLastValidMoveVector && Math.hypot(this.lastValidMoveVector.x, this.lastValidMoveVector.y) > 0.001) {
      return Math.atan2(this.lastValidMoveVector.y, this.lastValidMoveVector.x);
    }
    return fallbackFacingAngle;
  }

  public transformBlocksForMouseStickPreset(blocks: ControlBlock[], ownerPrefabId?: string): ControlBlock[] {
    const rev = getControlSchemaRevision();
    if (
      this.cachedSourceBlocks === blocks &&
      this.cachedRevision === rev &&
      this.cachedOwnerPrefabId === ownerPrefabId &&
      this.cachedTransformedBlocks
    ) {
      return this.cachedTransformedBlocks;
    }

    const resolved = ControlBlockInheritance.resolveBlocks(blocks, "keyboardMouse", ownerPrefabId);
    const cloned: ControlBlock[] = JSON.parse(JSON.stringify(resolved));
    let hasFacing = false;
    for (const block of cloned) {
      if (!block) continue;
      // Strip inheritance metadata so ModularBlockEvaluator does not re-resolve parent prefab bindings over our overrides
      block.inheritFromPrefabId = null;
      delete block.overriddenFields;
      block.enabled = block.type === "cursor" ? false : true;
      switch (block.type) {
        case "walkSprint":
        case "locomotion": {
          block.mode = "wasd";
          block.moveKeys = {
            upKey: null,
            downKey: null,
            leftKey: null,
            rightKey: null,
            requireCleanPress: false,
          };
          block.forwardTrigger = { code: null };
          block.reverseKey = null;
          block.strafeLeftKey = null;
          block.strafeRightKey = null;
          block.sprint = { code: "ShiftLeft", mode: "hold", requireCleanPress: false };
          block.brake = { code: "KeyS", requireCleanPress: false };
          break;
        }
        case "rollMovement": {
          block.mode = "wasd";
          block.moveKeys = {
            upKey: null,
            downKey: null,
            leftKey: null,
            rightKey: null,
            requireCleanPress: false,
          };
          block.forwardTrigger = { code: null };
          block.reverseKey = null;
          block.strafeLeftKey = null;
          block.strafeRightKey = null;
          block.sprint = { code: "ShiftLeft", mode: "hold", requireCleanPress: false };
          block.brake = { code: "KeyS", requireCleanPress: false };
          break;
        }
        case "flight": {
          block.mode = "wasd";
          block.moveKeys = {
            upKey: null,
            downKey: null,
            leftKey: null,
            rightKey: null,
            requireCleanPress: false,
          };
          block.forwardTrigger = { code: null };
          block.reverseKey = null;
          block.strafeLeftKey = null;
          block.strafeRightKey = null;
          block.ascendTrigger = { code: "Space", requireCleanPress: false };
          block.descendTrigger = { code: "KeyS", requireCleanPress: false };
          block.flightToggleTrigger = { code: "KeyG", requireCleanPress: true };
          block.dashTrigger = { code: "ShiftLeft", requireCleanPress: false };
          block.dashCancelTrigger = { code: "KeyS", requireCleanPress: true };
          break;
        }
        case "jump": {
          block.jump = { code: "Space", requireCleanPress: false };
          block.descendTrigger = { code: "KeyS", requireCleanPress: false };
          break;
        }
        case "locomotionStance": {
          block.cycleTrigger = { code: "KeyC", requireCleanPress: true };
          break;
        }
        case "itemInteraction": {
          block.pickup = { code: null };
          block.swap = { code: "KeyF", requireCleanPress: true };
          block.triggerPickupWhenEmptyHanded = true;
          block.drop = { code: "KeyQ", requireCleanPress: true };
          block.consume = { code: "KeyE", requireCleanPress: false, mode: "toggle" };
          block.pickupAndConsume = { code: "KeyE", requireCleanPress: true };
          block.pickupAndConsumeWhenEmpty = true;
          block.fireWeapon = { code: "KeyW", requireCleanPress: false, inputMode: "direct" };
          break;
        }
        case "throw": {
          block.chargeTrigger = { code: "KeyW", requireCleanPress: false, inputMode: "direct" };
          block.fireTrigger = { code: "KeyW", requireCleanPress: true, inputMode: "direct" };
          block.quickTrigger = { code: "KeyW", requireCleanPress: true, inputMode: "direct" };
          block.aimTrigger = { code: null };
          block.cancelTrigger = { code: "KeyS", requireCleanPress: true };
          block.throwOverrideTrigger = { code: "KeyQ", requireCleanPress: false };
          block.throwStyleToggleTrigger = { code: "KeyT", requireCleanPress: true };
          block.arcModulation = { source: "mouseWheel", autoCursorLock: false, sensitivity: 0.05 };
          break;
        }
        case "melee": {
          block.punch = { code: "KeyD", requireCleanPress: true, inputMode: "direct" };
          block.punchInMovementDirection = true;
          break;
        }
        case "telepunch": {
          block.trigger = { code: "KeyD", requireCleanPress: true, inputMode: "direct" };
          block.punchInMovementDirection = true;
          break;
        }
        case "laser": {
          block.aimTrigger = { code: null };
          block.aimMode = "mouseWorldPos";
          block.fireTrigger = {
            code: "KeyA",
            autoFireWhenAiming: false,
            requireCleanPress: false,
            inputMode: "direct",
          };
          break;
        }
        case "vomit": {
          block.depositTrigger = { code: "KeyR", requireCleanPress: false, inputMode: "direct" };
          block.chargeTrigger = { code: "KeyR", requireCleanPress: true, inputMode: "direct" };
          block.fireTrigger = { code: "KeyR", requireCleanPress: true, inputMode: "direct" };
          block.quickTrigger = { code: "KeyR", requireCleanPress: true, inputMode: "direct" };
          block.aimTrigger = { code: null };
          block.cancelTrigger = { code: "KeyS", requireCleanPress: true };
          block.arcModulation = { source: "mouseWheel", autoCursorLock: false, sensitivity: 0.05 };
          break;
        }
        case "slam": {
          block.slamTrigger = { code: "KeyX", requireCleanPress: true };
          break;
        }
        case "grapple": {
          block.grabTrigger = { code: "KeyF", requireCleanPress: true };
          block.releaseTrigger = { code: "KeyQ", requireCleanPress: true };
          block.shoveTrigger = { code: "KeyG", requireCleanPress: true };
          break;
        }
        case "telekinesis": {
          block.objectControlTrigger = { code: "KeyW", requireCleanPress: false };
          block.elevationControlTrigger = { code: "KeyS", requireCleanPress: false };
          block.grabTrigger = { code: "KeyF", requireCleanPress: true };
          block.releaseTrigger = { code: "KeyQ", requireCleanPress: true };
          block.flingTrigger = { code: "KeyG", requireCleanPress: true };
          break;
        }
        case "facing": {
          hasFacing = true;
          block.mode = "mouseWorldPos";
          break;
        }
        case "cursor": {
          block.enabled = false;
          break;
        }
      }
    }

    if (!hasFacing) {
      cloned.push({
        type: "facing",
        id: "block-facing-mouse-stick",
        name: "Aim / Heading Facing",
        enabled: true,
        mode: "mouseWorldPos",
      });
    }

    this.cachedSourceBlocks = blocks;
    this.cachedRevision = rev;
    this.cachedOwnerPrefabId = ownerPrefabId;
    this.cachedTransformedBlocks = cloned;
    return cloned;
  }
}

export const experimentalMouseStickMode = new ExperimentalMouseStickMode();
