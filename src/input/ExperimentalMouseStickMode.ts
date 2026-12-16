import type { ControlBlock } from "./schema/ControlSchemaTypes.js";
import { getControlSchemaRevision } from "./schema/ControlSchemaTypes.js";
import { ControlBlockInheritance } from "./schema/ControlBlockInheritance.js";

const STORAGE_KEY_ENABLED = "pcg_experimental_mouse_stick_mode";
const STORAGE_KEY_SENS = "pcg_experimental_mouse_stick_sens";

export class ExperimentalMouseStickMode {
  public enabled: boolean = false;
  public sensitivity: number = 1.0;
  public ringRadiusWorld: number = 1.5;
  public aimProjectionWorld: number = 6.0;
  public deadzone: number = 0.06;

  public moveStick: { x: number; y: number } = { x: 1, y: 0 };
  public lastValidMoveVector: { x: number; y: number } = { x: 1, y: 0 };
  public hasLastValidMoveVector: boolean = true;
  public aimStick: { x: number; y: number } = { x: 1, y: 0 };
  public lastValidAimVector: { x: number; y: number } = { x: 1, y: 0 };
  public isAimMode: boolean = false;
  public isWalkHeld: boolean = false;
  private rawStrokeX: number = 0;
  private rawStrokeY: number = 0;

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
    this.moveStick.x = 1;
    this.moveStick.y = 0;
    this.lastValidMoveVector.x = 1;
    this.lastValidMoveVector.y = 0;
    this.hasLastValidMoveVector = true;
    this.aimStick.x = 1;
    this.aimStick.y = 0;
    this.lastValidAimVector.x = 1;
    this.lastValidAimVector.y = 0;
    this.rawStrokeX = 0;
    this.rawStrokeY = 0;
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

  public getActiveControl(): "move" | "aim" {
    return this.isAimMode ? "aim" : "move";
  }

  public setWalkHeld(active: boolean): void {
    this.isWalkHeld = Boolean(active);
  }

  public setAimMode(active: boolean): void {
    const normalized = Boolean(active);
    if (normalized === this.isAimMode) return;
    this.isAimMode = normalized;
    this.rawStrokeX = 0;
    this.rawStrokeY = 0;
  }

  public applyRawDelta(dx: number, dy: number): void {
    if (!this.enabled) return;
    const stepDist = Math.hypot(dx, dy);
    if (stepDist < 0.001) return;

    // Smooth quantization jitter from small integer mouse deltas before computing stroke direction
    const decayPx = 8;
    const maxStrokePx = 12;
    const blend = Math.exp(-stepDist / decayPx);
    this.rawStrokeX = this.rawStrokeX * blend + dx;
    this.rawStrokeY = this.rawStrokeY * blend + dy;
    const strokeMag = Math.hypot(this.rawStrokeX, this.rawStrokeY);
    if (strokeMag > maxStrokePx) {
      this.rawStrokeX = (this.rawStrokeX / strokeMag) * maxStrokePx;
      this.rawStrokeY = (this.rawStrokeY / strokeMag) * maxStrokePx;
    }

    if (strokeMag >= 1.5) {
      const targetAngle = Math.atan2(this.rawStrokeY, this.rawStrokeX);
      const target = this.isAimMode ? this.aimStick : this.moveStick;
      const currentAngle = Math.atan2(target.y, target.x);
      let diff = targetAngle - currentAngle;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;

      const sens = Math.max(0.25, this.sensitivity);
      const alpha = 1 - Math.exp(-stepDist * 0.022 * sens);
      const nextAngle = currentAngle + diff * alpha;
      const ux = Math.cos(nextAngle);
      const uy = Math.sin(nextAngle);
      target.x = ux;
      target.y = uy;

      if (this.isAimMode) {
        this.lastValidAimVector.x = ux;
        this.lastValidAimVector.y = uy;
      } else {
        this.lastValidMoveVector.x = ux;
        this.lastValidMoveVector.y = uy;
        this.hasLastValidMoveVector = true;
      }
    }
  }

  public getMoveVector(isForwardHeld: boolean, _fallbackFacingAngle: number = 0): { x: number; y: number } {
    if (!this.enabled || !isForwardHeld) {
      return { x: 0, y: 0 };
    }
    const mag = Math.hypot(this.moveStick.x, this.moveStick.y);
    if (mag > this.deadzone) {
      return {
        x: this.moveStick.x,
        y: this.moveStick.y,
      };
    }
    return {
      x: this.lastValidMoveVector.x,
      y: this.lastValidMoveVector.y,
    };
  }

  public getCursorStick(): { x: number; y: number } {
    return this.isAimMode ? this.aimStick : this.moveStick;
  }

  public getActiveAimStick(): { x: number; y: number } {
    const mag = Math.hypot(this.aimStick.x, this.aimStick.y);
    if (mag > this.deadzone) {
      return this.aimStick;
    }
    return this.lastValidAimVector;
  }

  public getMoveAngle(): number {
    const mag = Math.hypot(this.moveStick.x, this.moveStick.y);
    if (mag > this.deadzone) {
      return Math.atan2(this.moveStick.y, this.moveStick.x);
    }
    return Math.atan2(this.lastValidMoveVector.y, this.lastValidMoveVector.x);
  }

  public getAimAngle(): number {
    const mag = Math.hypot(this.aimStick.x, this.aimStick.y);
    if (mag > this.deadzone) {
      return Math.atan2(this.aimStick.y, this.aimStick.x);
    }
    return Math.atan2(this.lastValidAimVector.y, this.lastValidAimVector.x);
  }

  public getWalkDirectionAngle(_fallbackFacingAngle: number = 0): number {
    return this.getMoveAngle();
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
          block.mode = "fromMovement";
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
        name: "Movement Facing",
        enabled: true,
        mode: "fromMovement",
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
