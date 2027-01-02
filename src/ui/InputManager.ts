import { Vector2D } from "../engine/GameObject.js";
import { Character } from "../character/Character.js";
import { Arena } from "../engine/Arena.js";
import { GameObject } from "../engine/GameObject.js";
import type { DevPanel } from "./DevPanel.js";

export interface GamepadSlotState {
  index: number;
  connected: boolean;
  id: string;
  isActive: boolean;
  movementVector: Vector2D;
  aimStickVector?: Vector2D;
  smoothedMovementVector?: Vector2D;
  smoothedAimStickVector?: Vector2D;
  buttons?: boolean[];
  buttonValues?: number[];
  aimPos: Vector2D;
  isClimbHeld: boolean;
  prevButtons: boolean[];
  rtGrabbed: boolean;
  rtHeld: boolean;
  bHeld: boolean;
  aimOffsetInitialized: boolean;
  sprintArmed?: boolean;
  wasMoving?: boolean;
  lastAimMoveTime: number;
  isCursorVisible?: boolean;
  aimMovedWhileInRange?: boolean;
  aimOffset?: Vector2D;
  isLockHeld?: boolean;
  lockedAimPos?: Vector2D | null;
  leftPaddlePressTime?: number;
  hasMovedAimStick?: boolean;
  wasHoldingObject?: boolean;
  lastMovementInputAngle?: number;
  isThrowRequested?: boolean;
  isDropRequested?: boolean;
  isJumpRequested?: boolean;
  isUsingItem?: boolean;
  isAltHeld?: boolean;
  wasAltHeld?: boolean;
  lastThrowAimAngle?: number;
  arcModulationCursor?: Vector2D | null;
  arcModulationDeltaY?: number;
  isLaserAiming?: boolean;
  isLaserFiring?: boolean;
  laserTriggerValue?: number;
  wasLaserAiming?: boolean;
  isMeleeRequested?: boolean;
  meleeAimDir?: Vector2D | null;
  cursorBoostVisual?: {
    active: boolean;
    stickX: number;
    stickY: number;
    threshold: number;
    isBoosted: boolean;
  } | null;
  aimViewportPos?: { u: number; v: number } | null;
  pinToScreen?: boolean;
  stickToPlayer?: boolean;
  lastPlayerAnchorPos?: { x: number; y: number } | null;
  isTkControlActive?: boolean;
  manualAimInputMode?: "rawVector" | "cursor";
  effectiveAimInputMode?: "rawVector" | "cursor";
  rawAimTargetPos?: Vector2D | null;
  showRawAimReticle?: boolean;
  suppressedButtonsUntilRelease?: Set<number>;
  wasInputBlocked?: boolean;
  touchSwitchAxisBaseline?: [number, number, number, number];
}

export interface CanvasViewport {
  x: number;
  y: number;
  width: number;
  height: number;
  scale: number;
  offsetX: number;
  offsetY: number;
}

/**
 * Linearly clamps an aim position along a forward ray (origin + dir * forwardDist)
 * to the boundary of the scene/game view (arena bounds).
 * Instead of component-wise clamping which distorts angles, this performs linear ray clipping
 * against the bounding box, preserving the exact forward angle and preventing cursor/character drift.
 */
export function calculateClampedForwardAimPos(
  charPos: { x: number; y: number },
  dirX: number,
  dirY: number,
  forwardDist: number,
  arenaWidth: number,
  arenaHeight: number,
  margin = 0.15
): { x: number; y: number; dist: number } {
  const minX = margin;
  const maxX = Math.max(minX, arenaWidth - margin);
  const minY = margin;
  const maxY = Math.max(minY, arenaHeight - margin);

  const charX = Math.max(minX, Math.min(maxX, charPos.x));
  const charY = Math.max(minY, Math.min(maxY, charPos.y));

  let maxAllowedDist = forwardDist;

  if (dirX > 0.0001) {
    maxAllowedDist = Math.min(maxAllowedDist, (maxX - charX) / dirX);
  } else if (dirX < -0.0001) {
    maxAllowedDist = Math.min(maxAllowedDist, (minX - charX) / dirX);
  }

  if (dirY > 0.0001) {
    maxAllowedDist = Math.min(maxAllowedDist, (maxY - charY) / dirY);
  } else if (dirY < -0.0001) {
    maxAllowedDist = Math.min(maxAllowedDist, (minY - charY) / dirY);
  }

  const finalDist = Math.max(0, maxAllowedDist);
  return {
    x: charX + dirX * finalDist,
    y: charY + dirY * finalDist,
    dist: finalDist,
  };
}

export class InputManager {
  public canvas: HTMLCanvasElement;
  private arena: Arena;
  public keyboardViewport: CanvasViewport | null = null;
  public gamepadViewports: Map<number, CanvasViewport> = new Map();

  private getLogicalCanvasSize(): { width: number; height: number } {
    const w = Number(this.canvas?.dataset?.logicalWidth) || this.canvas?.width || 1000;
    const h = Number(this.canvas?.dataset?.logicalHeight) || this.canvas?.height || 700;
    return { width: w, height: h };
  }

  public get pixelsPerUnit(): number {
    if (this.keyboardViewport) {
      return this.keyboardViewport.scale;
    }
    return this.canvas && this.arena?.width ? this.getLogicalCanvasSize().width / this.arena.width : 50;
  }
  private keysPressed: Set<string> = new Set();
  public isEKeyDepressed = false;
  public isQKeyDepressed = false;
  public isKeyboardSprintActive = false;
  public isAltHeld = false;
  public lastKeyboardThrowAimAngle?: number;

  public getActiveKeys(): Set<string> {
    return this.keysPressed;
  }

  public isKeyPressed(code: string): boolean {
    return this.keysPressed.has(code);
  }

  // Keyboard player active state (true when keyboard & mouse character is in arena)
  public isKeyboardActive = true;
  public isKeyboardThrowRequested = false;
  public isKeyboardDropRequested = false;
  public isKeyboardJumpRequested = false;

  // Authentic touch detection & single-character touch session switching
  public lastAuthenticTouchTime = 0;
  public isTouchPrimarySession = false;
  public isDevMobilePreview = false;
  public onAuthenticTouch?: (e: TouchEvent) => void;
  public onTouchSessionKeyboardInput?: () => void;
  public onTouchSessionGamepadInput?: (slotIndex: number) => void;
  public getTouchSessionGamepadSlot?: () => number | null;
  public getTouchSessionCharacter?: () => Character | null;

  public mousePos: Vector2D = { x: 0, y: 0 };
  public actualMousePos: Vector2D = { x: 0, y: 0 };
  public lastMouseMoveTime = 0;
  public isCursorVisible = false;
  public isMouseDown = false;
  public isMiddleMouseDown = false;
  public isRightMouseDown = false;
  public isEditPanning = false;
  private editPanLastClientX: number = 0;
  private editPanLastClientY: number = 0;
  public hoverWallTile: { col: number; row: number } | null = null;
  public movementVector: Vector2D = { x: 0, y: 0 };
  public justPickedUp = false;

  // Pointer lock state (disabled: free and visible cursor)
  public isPointerLocked = false;
  public devPanel?: DevPanel;

  // Whether the game simulation is currently running (wired by GameLoop)
  public isGameRunning?: () => boolean;
  public onGamepadMenuPressed?: (slotIndex: number) => void;
  public onGamepadControlMapPressed?: (slotIndex: number) => void;
  public onGamepadDpadUpPressed?: (slotIndex: number) => void;
  public isControllerMenuBlockingInput?: (slotIndex?: number) => boolean;
  public isKeyboardMenuBlockingInput?: () => boolean;
  public isGamepadCancelSuppressed?: (slotIndex: number) => boolean;
  private prevMenuButtons: Map<number, boolean> = new Map();
  private prevSelectButtons: Map<number, boolean> = new Map();
  private prevDpadUpButtons: Map<number, boolean> = new Map();
  private pendingSuppressedButtonsBySlot: Map<number, Set<number>> = new Map();
  private suppressedKeysUntilRelease: Set<string> = new Set();

  // Whether the user has clicked inside the game view (canvas) and not clicked outside / pressed Escape
  public hasGameViewFocus: boolean = false;

  // Whether keyboard and mouse input to the character is suspended (e.g. after pressing Escape)
  // until the user clicks the game view again
  public isKeyboardSuspended = false;

  public isWindowFocused(): boolean {
    if (typeof document === "undefined") return true;
    return !document.hidden && document.hasFocus();
  }

  /**
   * Latches all currently physically pressed buttons on the specified gamepad slot
   * (or all connected gamepad slots if omitted) so they cannot trigger gameplay actions
   * (e.g. Jump on A) until physically released.
   */
  public suppressHeldGamepadButtons(slotIndex?: number): void {
    const gamepads = typeof navigator !== "undefined" && navigator.getGamepads
      ? navigator.getGamepads()
      : [];
    const suppressOne = (idx: number, gp: Gamepad | null | undefined) => {
      const slot = this.gamepadSlots.get(idx);
      let targetSet: Set<number>;
      if (slot) {
        if (!slot.suppressedButtonsUntilRelease) {
          slot.suppressedButtonsUntilRelease = new Set<number>();
        }
        targetSet = slot.suppressedButtonsUntilRelease;
      } else {
        let pending = this.pendingSuppressedButtonsBySlot.get(idx);
        if (!pending) {
          pending = new Set<number>();
          this.pendingSuppressedButtonsBySlot.set(idx, pending);
        }
        targetSet = pending;
      }
      if (gp && gp.connected) {
        for (let bIdx = 0; bIdx < gp.buttons.length; bIdx++) {
          const b = gp.buttons[bIdx];
          if (!b) continue;
          const down = typeof b === "object" ? b.pressed || b.value > 0.15 : (b as unknown as number) > 0.15;
          if (down) {
            targetSet.add(bIdx);
          }
        }
      }
      if (!slot) return;
      slot.movementVector.x = 0;
      slot.movementVector.y = 0;
      slot.aimStickVector = { x: 0, y: 0 };
      slot.smoothedMovementVector = { x: 0, y: 0 };
      slot.smoothedAimStickVector = { x: 0, y: 0 };
      slot.isClimbHeld = false;
      slot.rtHeld = false;
      slot.bHeld = false;
      slot.isJumpRequested = false;
      slot.isThrowRequested = false;
      slot.isDropRequested = false;
      slot.isMeleeRequested = false;
      slot.buttons = gp ? gp.buttons.map(() => false) : [];
      slot.buttonValues = gp ? gp.buttons.map(() => 0) : [];
      slot.prevButtons = gp ? gp.buttons.map(() => false) : [];
      if (gp && gp.connected) {
        slot.touchSwitchAxisBaseline = [
          gp.axes[0] ?? 0,
          gp.axes[1] ?? 0,
          gp.axes[2] ?? 0,
          gp.axes[3] ?? 0,
        ];
      }
    };

    if (typeof slotIndex === "number") {
      suppressOne(slotIndex, gamepads[slotIndex]);
      return;
    }
    const maxLen = Math.max(gamepads.length, ...Array.from(this.gamepadSlots.keys()).map((k) => k + 1), 0);
    for (let idx = 0; idx < maxLen; idx++) {
      if (gamepads[idx] || this.gamepadSlots.has(idx)) {
        suppressOne(idx, gamepads[idx]);
      }
    }
  }

  public suppressKeysUntilRelease(codes: string[]): void {
    for (const c of codes) {
      this.suppressedKeysUntilRelease.add(c);
      this.keysPressed.delete(c);
    }
    this.updateMovementVector();
  }

  public clearHeldInputs(): void {
    this.keysPressed.clear();
    this.suppressedKeysUntilRelease.clear();
    this.isEKeyDepressed = false;
    this.isQKeyDepressed = false;
    this.isKeyboardSprintActive = false;
    this.isKeyboardJumpRequested = false;
    this.isAltHeld = false;
    this.isMouseDown = false;
    this.isRightMouseDown = false;
    this.isMiddleMouseDown = false;
    this.isEditPanning = false;
    this.isThrowingPress = false;
    this.isKeyboardMeleeRequested = false;
    this.onStopKeyboardSprint?.();
    this.updateMovementVector();
  }

  public hideCursor(): void {
    if (this.canvas) {
      this.canvas.style.cursor = "none";
    }
  }

  public unhideCursor(): void {
    if (this.canvas) {
      this.canvas.style.cursor = "crosshair";
    }
  }

  public requestPointerLock(): void {
    if (typeof document === "undefined" || !this.canvas) return;
    if (
      this.activeInputDevice !== "keyboard" ||
      this.isDevMobilePreview ||
      (this.isTouchPrimarySession && !this.isKeyboardActive)
    ) {
      return;
    }
    try {
      const p = (this.canvas as any).requestPointerLock?.();
      if (p && typeof p.catch === "function") {
        p.catch(() => { });
      }
    } catch { }
  }

  public exitPointerLock(): void {
    if (typeof document !== "undefined" && document.pointerLockElement) {
      try {
        document.exitPointerLock();
      } catch { }
    }
  }

  public isThrowingPress = false;

  // Gamepad controller slots (multi-gamepad support)
  public gamepadSlots: Map<number, GamepadSlotState> = new Map();
  public gamepadConnected = false;
  public gamepadName = "";
  public isGamepadClimbHeld = false;
  public isGamepadAiming = false;
  public isGamepadAimActive = false;
  public activeInputDevice: "keyboard" | "gamepad" | "touch" = "keyboard";

  public notifyTouchActive(): void {
    this.activeInputDevice = "touch";
    this.isGamepadAiming = false;
    this.isGamepadAimActive = false;
    this.isKeyboardActive = false;
    this.isRawDragging = false;
    this.telekineticVirtualMouseActive = false;
    this.keyboardPlayerCursorVirtualActive = false;
    this.wantsKeyboardPlayerCursorLock = false;
    this.exitPointerLock();
    this.lastAuthenticTouchTime = performance.now();
  }
  public gamepadAimPos: Vector2D = { x: 0, y: 0 };
  public gamepadAimOffset: Vector2D = { x: 0, y: 0 };
  public lockedAimPos: Vector2D | null = null;
  public recordedMousePos: Vector2D | null = null;
  public isAwaitingUnlock: boolean = false;
  private unlockTimeoutId: number | null = null;
  public aimLockRawDelta: number = 0; // Legacy sum
  public aimLockRawDx: number = 0; // Raw physical horizontal mouse delta during lock
  public aimLockRawDy: number = 0; // Raw physical vertical mouse delta during lock
  public arcModulationDeltaY: number = 0; // Accumulated vertical mouse delta for trajectory modulation
  public wheelNotchDelta: number = 0; // Discrete scroll-wheel notches pending consumption by stage cycling
  private _wheelStepAccum: number = 0;
  private _lastWheelEventTime: number = 0;
  public arcModulationCursor: Vector2D | null = null; // Screen-space position of modulation cursor during right-click lock
  public arcDetentSide: "lower" | "higher" | null = null; // Active side of the efficiency detent threshold
  public isRawDragging: boolean = false;
  public rawDragDx: number = 0;
  public rawDragDy: number = 0;
  public rawDragConsumer?: ((dx: number, dy: number) => void) | null = null;
  public isTelekineticObjectControl: boolean = false;
  public telekineticVirtualMouseActive: boolean = false;
  private telekineticLastRawClientX: number | null = null;
  private telekineticLastRawClientY: number | null = null;
  private telekineticSkipNextLockJump: boolean = false;
  public wantsKeyboardPlayerCursorLock: boolean = false;
  public keyboardPlayerCursorVirtualActive: boolean = false;
  public keyboardCursorSensitivity: number = 1.0;

  public consumeWheelNotchDelta(): number {
    const val = this.wheelNotchDelta;
    this.wheelNotchDelta = 0;
    return val;
  }

  public setKeyboardPlayerCursorMode(active: boolean, sensitivity: number = 1.0): void {
    this.wantsKeyboardPlayerCursorLock = active;
    this.keyboardCursorSensitivity = Math.max(0.1, Math.min(5.0, Number.isFinite(sensitivity) ? sensitivity : 1.0));
    const canEngage = active && this.hasGameViewFocus && !this.isKeyboardSuspended && !this.devPanel?.isEditMode;
    if (canEngage) {
      if (!this.keyboardPlayerCursorVirtualActive) {
        this.keyboardPlayerCursorVirtualActive = true;
        this.telekineticSkipNextLockJump = false;
        this.telekineticLastRawClientX = this.lastClientX;
        this.telekineticLastRawClientY = this.lastClientY;
        this.isAwaitingUnlock = false;
        if (this.unlockTimeoutId) {
          clearTimeout(this.unlockTimeoutId);
          this.unlockTimeoutId = null;
        }
        this.hideCursor();
        this.requestPointerLock();
        if (typeof document !== "undefined") {
          document.body.classList.add("pointer-locked");
          this.canvas?.classList.add("pointer-locked");
        }
      }
    } else if (this.keyboardPlayerCursorVirtualActive) {
      this.keyboardPlayerCursorVirtualActive = false;
      if (!this.telekineticVirtualMouseActive && !this.isRawDragging && !this.lockedAimPos) {
        this.recordedMousePos = { x: this.actualMousePos.x, y: this.actualMousePos.y };
        this.syncClientPosFromWorldPos(this.recordedMousePos);
        const wasLocked = Boolean(this.isPointerLocked || (typeof document !== "undefined" && document.pointerLockElement));
        if (wasLocked) {
          this.isAwaitingUnlock = true;
          this.exitPointerLock();
          if (this.unlockTimeoutId) clearTimeout(this.unlockTimeoutId);
          this.unlockTimeoutId = window.setTimeout(() => {
            if (this.isAwaitingUnlock) {
              this.completeUnlock();
            }
          }, 80);
        } else {
          this.unhideCursor();
          if (typeof document !== "undefined") {
            document.body.classList.remove("pointer-locked");
            this.canvas?.classList.remove("pointer-locked");
          }
        }
      }
    }
  }

  public beginTelekineticObjectControl(anchorWorldPos: { x: number; y: number }): void {
    this.isTelekineticObjectControl = true;
    if (!this.telekineticVirtualMouseActive) {
      this.telekineticVirtualMouseActive = true;
      this.telekineticSkipNextLockJump = false;
      this.isAwaitingUnlock = false;
      if (this.unlockTimeoutId) {
        clearTimeout(this.unlockTimeoutId);
        this.unlockTimeoutId = null;
      }
      this.telekineticLastRawClientX = this.lastClientX;
      this.telekineticLastRawClientY = this.lastClientY;
      this.recordedMousePos = { x: anchorWorldPos.x, y: anchorWorldPos.y };
      this.mousePos.x = anchorWorldPos.x;
      this.mousePos.y = anchorWorldPos.y;
      this.actualMousePos.x = anchorWorldPos.x;
      this.actualMousePos.y = anchorWorldPos.y;
      this.hideCursor();
      this.requestPointerLock();
      if (typeof document !== "undefined") {
        document.body.classList.add("pointer-locked");
        this.canvas?.classList.add("pointer-locked");
      }
    }
  }

  public endTelekineticObjectControl(restoreWorldPos?: { x: number; y: number } | null): void {
    this.isTelekineticObjectControl = false;
    if (!this.telekineticVirtualMouseActive) return;

    this.telekineticVirtualMouseActive = false;
    this.telekineticLastRawClientX = null;
    this.telekineticLastRawClientY = null;

    if (restoreWorldPos) {
      this.recordedMousePos = { x: restoreWorldPos.x, y: restoreWorldPos.y };
      this.mousePos.x = restoreWorldPos.x;
      this.mousePos.y = restoreWorldPos.y;
      this.actualMousePos.x = restoreWorldPos.x;
      this.actualMousePos.y = restoreWorldPos.y;
      // Keep screen coordinates synced to restoreWorldPos so moving the camera keeps the cursor pinned to screen position
      this.syncClientPosFromWorldPos(restoreWorldPos);
    }

    if (this.keyboardPlayerCursorVirtualActive) {
      this.telekineticLastRawClientX = this.lastClientX;
      this.telekineticLastRawClientY = this.lastClientY;
      return;
    }

    const wasLocked = Boolean(this.isPointerLocked || (typeof document !== "undefined" && document.pointerLockElement));
    if (wasLocked) {
      this.isAwaitingUnlock = true;
      this.exitPointerLock();
      if (this.unlockTimeoutId) clearTimeout(this.unlockTimeoutId);
      this.unlockTimeoutId = window.setTimeout(() => {
        if (this.isAwaitingUnlock) {
          this.completeUnlock();
        }
      }, 80);
    } else {
      this.isAwaitingUnlock = false;
      this.isRawDragging = false;
      this.lockedAimPos = null;
      this.unhideCursor();
      if (typeof document !== "undefined") {
        document.body.classList.remove("pointer-locked");
        this.canvas?.classList.remove("pointer-locked");
      }
    }
  }

  /**
   * Universal entry point for any action or system requesting raw mouse drag input (X or Y).
   * - Locks the game cursor to its current position so it doesn't wander.
   * - Hides the hardware cursor and engages pointer lock.
   * - Routes all raw movementX / movementY deltas to rawDragDx/Dy and consumer callback.
   */
  public beginRawDrag(onDelta?: (dx: number, dy: number) => void): void {
    if (this.isRawDragging) {
      if (onDelta) this.rawDragConsumer = onDelta;
      return;
    }

    this.isRawDragging = true;
    this.rawDragSkipNextLockJump = false;
    this.rawDragConsumer = onDelta || null;
    this.rawDragLastClientX = this.lastClientX;
    this.rawDragLastClientY = this.lastClientY;
    this.rawDragDx = 0;
    this.rawDragDy = 0;
    this.aimLockRawDx = 0;
    this.aimLockRawDy = 0;
    this.aimLockRawDelta = 0;

    // Snapshot current game cursor position so it stays fixed in place
    this.recordedMousePos = { x: this.actualMousePos.x, y: this.actualMousePos.y };
    this.lockedAimPos = { x: this.actualMousePos.x, y: this.actualMousePos.y };

    this.hideCursor();
    this.requestPointerLock();
    if (typeof document !== "undefined") {
      document.body.classList.add("pointer-locked");
      this.canvas?.classList.add("pointer-locked");
    }
  }

  /**
   * Universal exit point for ending raw mouse drag input.
   * - Exits pointer lock.
   * - Snaps real cursor back to game cursor position without coordinate drift.
   * - Unhides the hardware cursor.
   */
  public endRawDrag(): void {
    if (this.telekineticVirtualMouseActive) {
      this.isRawDragging = false;
      this.rawDragSkipNextLockJump = false;
      this.rawDragConsumer = null;
      this.lockedAimPos = null;
      return;
    }
    if (!this.isRawDragging && !this.lockedAimPos && !this.isPointerLocked) return;

    this.isRawDragging = false;
    this.rawDragSkipNextLockJump = false;
    this.rawDragConsumer = null;

    if (this.recordedMousePos) {
      this.syncClientPosFromWorldPos(this.recordedMousePos);
      this.mousePos.x = this.recordedMousePos.x;
      this.mousePos.y = this.recordedMousePos.y;
      this.actualMousePos.x = this.recordedMousePos.x;
      this.actualMousePos.y = this.recordedMousePos.y;
    }

    const wasLocked = Boolean(this.isPointerLocked || (typeof document !== "undefined" && document.pointerLockElement));
    if (wasLocked) {
      this.isAwaitingUnlock = true;
      this.exitPointerLock();
      if (this.unlockTimeoutId) clearTimeout(this.unlockTimeoutId);
      this.unlockTimeoutId = window.setTimeout(() => {
        if (this.isAwaitingUnlock) {
          this.completeUnlock();
        }
      }, 80);
    } else {
      this.completeUnlock();
    }
  }

  public completeUnlock(): void {
    if (this.unlockTimeoutId) {
      clearTimeout(this.unlockTimeoutId);
      this.unlockTimeoutId = null;
    }
    this.unhideCursor();
    this.isAwaitingUnlock = false;
    this.isRawDragging = false;
    this.rawDragSkipNextLockJump = false;
    this.lockedAimPos = null;
    this.rawDragLastClientX = null;
    this.rawDragLastClientY = null;
    this.arcModulationCursor = null;
    this.arcModulationDeltaY = 0;
    this.wheelNotchDelta = 0;
    this._wheelStepAccum = 0;
    this.arcDetentSide = null;
    if (typeof document !== "undefined") {
      document.body.classList.remove("pointer-locked");
      this.canvas?.classList.remove("pointer-locked");
    }
    if (this.lastClientX !== null && this.lastClientY !== null) {
      this.recomputeMouseWorldPos();
    } else if (this.recordedMousePos) {
      this.syncClientPosFromWorldPos(this.recordedMousePos);
      this.mousePos.x = this.recordedMousePos.x;
      this.mousePos.y = this.recordedMousePos.y;
      this.actualMousePos.x = this.recordedMousePos.x;
      this.actualMousePos.y = this.recordedMousePos.y;
    }
  }
  public lastClientX: number | null = null;
  public lastClientY: number | null = null;
  private rawDragLastClientX: number | null = null;
  private rawDragLastClientY: number | null = null;
  private rawDragSkipNextLockJump: boolean = false;
  public isKeyboardMeleeRequested: boolean = false;

  public isCombatModifierActive(e?: MouseEvent | KeyboardEvent | WheelEvent): boolean {
    const isEventAlt = Boolean(e?.altKey);
    const isEventCtrl = Boolean(e?.ctrlKey);
    return (
      isEventAlt ||
      isEventCtrl ||
      this.isAltHeld ||
      this.keysPressed.has("AltLeft") ||
      this.keysPressed.has("AltRight") ||
      this.keysPressed.has("ControlLeft") ||
      this.keysPressed.has("ControlRight") ||
      this.keysPressed.has("KeyF")
    );
  }

  public syncModifierStates(e: MouseEvent | KeyboardEvent | WheelEvent, fromMouseMove: boolean = false): void {
    if (typeof (e as any).getModifierState !== "function") return;
    const isVirtualOrLockedMouseMove = fromMouseMove && (
      this.telekineticVirtualMouseActive ||
      this.keyboardPlayerCursorVirtualActive ||
      Boolean(this.lockedAimPos) ||
      this.isAwaitingUnlock ||
      (typeof document !== "undefined" && Boolean(document.pointerLockElement))
    );
    if (!isVirtualOrLockedMouseMove) {
      const isAltActive = (e as any).getModifierState("Alt");
      if (!isAltActive) {
        if (this.isAltHeld || this.keysPressed.has("AltLeft") || this.keysPressed.has("AltRight")) {
          this.isAltHeld = false;
          this.keysPressed.delete("AltLeft");
          this.keysPressed.delete("AltRight");
        }
      }
    }
    const isShiftActive = (e as any).getModifierState("Shift");
    if (!isShiftActive) {
      if (this.keysPressed.has("ShiftLeft") || this.keysPressed.has("ShiftRight") || this.isKeyboardSprintActive) {
        this.keysPressed.delete("ShiftLeft");
        this.keysPressed.delete("ShiftRight");
        this.isKeyboardSprintActive = false;
        this.updateMovementVector();
      }
    }
    const isCtrlActive = (e as any).getModifierState("Control");
    if (!isCtrlActive) {
      if (this.keysPressed.has("ControlLeft") || this.keysPressed.has("ControlRight")) {
        this.keysPressed.delete("ControlLeft");
        this.keysPressed.delete("ControlRight");
      }
    }
  }

  public get isGrabHeld(): boolean {
    const isCombat = this.isCombatModifierActive();
    const canMouseGrab = !isCombat && this.isMouseDown;
    const canKeyGrab = this.isEKeyDepressed || this.keysPressed.has("KeyE");
    return (
      this.isKeyboardActive &&
      this.hasGameViewFocus &&
      !this.isKeyboardSuspended &&
      !this.isThrowingPress &&
      (canMouseGrab || canKeyGrab)
    );
  }

  public get isUsingGamepad(): boolean {
    return this.gamepadConnected && this.activeInputDevice === "gamepad";
  }

  public isTextInputFocused(): boolean {
    if (typeof document === "undefined") return false;
    const active = document.activeElement;
    if (!active) return false;
    const tagName = active.tagName.toLowerCase();
    if (tagName === "input" || tagName === "textarea" || tagName === "select") {
      return true;
    }
    if ((active as HTMLElement).isContentEditable) {
      return true;
    }
    return false;
  }

  private isTargetTextInput(target: EventTarget | null): boolean {
    if (!target) return false;
    if (
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLSelectElement ||
      Boolean((target as HTMLElement)?.isContentEditable)
    ) {
      return true;
    }
    return false;
  }

  public get isKeyboardJumpHeld(): boolean {
    return (
      this.isKeyboardActive &&
      this.hasGameViewFocus &&
      !this.isKeyboardSuspended &&
      !this.isTextInputFocused() &&
      (this.keysPressed.has("Space") || this.isKeyboardJumpRequested)
    );
  }

  public get isClimbHeld(): boolean {
    return this.isKeyboardJumpHeld || this.isGamepadClimbHeld;
  }

  public get isCtrlHeld(): boolean {
    return this.keysPressed.has("ControlLeft") || this.keysPressed.has("ControlRight");
  }

  // Selection & dragging state
  public hoverEntity: GameObject | null = null;
  public selectedCanvasEntity: GameObject | null = null;
  public draggedEntity: GameObject | null = null;
  public dragOffset: Vector2D = { x: 0, y: 0 };

  // Action callback hooks
  public handleClick?: (clickX: number, clickY: number, e?: MouseEvent) => void;
  public onMouseDown?: (clickX: number, clickY: number, e?: MouseEvent) => void;
  public onRightMouseDown?: (clickX: number, clickY: number) => void;
  public onMouseUp?: (clickX: number, clickY: number) => void;
  public onRightClick?: (clickX: number, clickY: number) => void;
  public onDropAttempt?: () => void;
  public onKeyboardPickup?: () => void;
  public onKeyboardDrop?: () => void;
  public onMouseMove?: (x: number, y: number) => void;
  public onToggleSprint?: (active?: boolean) => void;
  public onStopKeyboardSprint?: () => void;
  public onGamepadStatusChange?: (connected: boolean, name: string) => void;
  public onKeyboardJoin?: () => void;
  public onKeyboardJump?: () => void;
  public onGamepadJoin?: (slotIndex: number) => void;
  public onGamepadDisconnected?: (slotIndex: number) => void;
  public canLockAim?: () => boolean;
  public onLaserWheelAdjust?: (delta: number) => void;
  public onEditPanStart?: () => void;
  public onEditPanMove?: (dxWorld: number, dyWorld: number) => void;
  /** Scrolling sensitivity for laser power adjustment (higher = faster rate changes) */
  public laserScrollSensitivity: number = 10.0;

  constructor(canvas: HTMLCanvasElement, arena: Arena) {
    this.canvas = canvas;
    this.arena = arena;
    this.mousePos = { x: arena.width / 2, y: arena.height / 2 };
    this.actualMousePos = { x: arena.width / 2, y: arena.height / 2 };
    this.setupListeners();
    this.updateCanvasCursorClass();
  }

  private setupListeners(): void {
    if (typeof window === "undefined") return;

    // Clicking anywhere outside the game canvas drops game-view focus and releases held keys
    window.addEventListener("mousedown", (e) => {
      const target = e.target;
      const isInsideCanvas = target === this.canvas || (target instanceof Node && this.canvas.contains(target));
      if (!isInsideCanvas) {
        this.hasGameViewFocus = false;
        this.updateCanvasCursorClass();
        this.keysPressed.clear();
        this.isEKeyDepressed = false;
        this.isQKeyDepressed = false;
        this.isKeyboardSprintActive = false;
        this.isKeyboardJumpRequested = false;
        this.isAltHeld = false;
        this.onStopKeyboardSprint?.();
        this.updateMovementVector();
      }
    }, { capture: true });

    // When an input/textarea/select receives focus, immediately release any active game keys
    // so the character doesn't keep running or jumping while the user types.
    window.addEventListener("focusin", (e) => {
      if (this.isTextInputFocused() || this.isTargetTextInput(e.target)) {
        this.hasGameViewFocus = false;
        this.updateCanvasCursorClass();
        this.keysPressed.clear();
        this.isEKeyDepressed = false;
        this.isKeyboardSprintActive = false;
        this.onStopKeyboardSprint?.();
        this.updateMovementVector();
      }
    });


    // In Chromium browsers (Chrome, Edge), the Keyboard Lock API allows capturing
    // browser-reserved keys like Ctrl+W while in fullscreen mode without any prompt.
    if (typeof document !== "undefined" && typeof navigator !== "undefined" && "keyboard" in navigator) {
      const keyboard = (navigator as any).keyboard;
      if (typeof keyboard?.lock === "function") {
        document.addEventListener("fullscreenchange", async () => {
          if (document.fullscreenElement) {
            try {
              await keyboard.lock(["KeyW", "KeyN", "KeyT", "KeyS", "KeyP", "KeyD"]);
            } catch (err) {
              console.warn("Keyboard lock failed:", err);
            }
          } else {
            try {
              keyboard.unlock();
            } catch { }
          }
        });
      }
    }

    const onKeyDown = (e: KeyboardEvent) => {
      this.syncModifierStates(e);

      // If Alt is pressed or held, prevent browser menu activation, menu bar focus, and browser shortcuts
      if (e.altKey || e.code === "AltLeft" || e.code === "AltRight" || e.key === "Alt") {
        this.isAltHeld = true;
        if (!this.isTextInputFocused() && !this.isTargetTextInput(e.target)) {
          e.preventDefault();
        }
      }

      // Prevent Shift + Alt from triggering Windows language / input switch modal
      if ((e.shiftKey || e.code.startsWith("Shift")) && (e.altKey || e.code.startsWith("Alt"))) {
        if (!this.isTextInputFocused() && !this.isTargetTextInput(e.target)) {
          e.preventDefault();
        }
      }

      // Prevent browser features triggered by Ctrl / Meta key combinations (e.g. Save, Print, Find, Zoom, Bookmarks, Select-All)
      if ((e.ctrlKey || e.metaKey) && e.key !== "Control" && e.key !== "Meta") {
        const inTextInput = this.isTextInputFocused() || this.isTargetTextInput(e.target);
        if (inTextInput) {
          // Inside text inputs, preserve standard clipboard and cursor/text editing shortcuts:
          // Ctrl+C (copy), Ctrl+V (paste), Ctrl+X (cut), Ctrl+Z (undo), Ctrl+Y / Ctrl+Shift+Z (redo),
          // Ctrl+A (select all within input), and word navigation / deletion
          const isTextEditing =
            e.code === "KeyC" ||
            e.code === "KeyV" ||
            e.code === "KeyX" ||
            e.code === "KeyZ" ||
            e.code === "KeyY" ||
            e.code === "KeyA" ||
            e.code === "ArrowLeft" ||
            e.code === "ArrowRight" ||
            e.code === "ArrowUp" ||
            e.code === "ArrowDown" ||
            e.code === "Backspace" ||
            e.code === "Delete" ||
            e.code === "Home" ||
            e.code === "End";

          if (!isTextEditing) {
            e.preventDefault();
          }
        } else {
          // Outside text inputs, allow browser developer inspection tools (Ctrl+Shift+I / J / C)
          const isDevTools =
            e.shiftKey &&
            (e.code === "KeyI" || e.code === "KeyJ" || e.code === "KeyC");

          if (!isDevTools) {
            e.preventDefault();
          }
        }
      }

      // If user is focused on or typing into ANY text box or form input,
      // allow default browser behavior (typing characters, spaces, backspaces)
      // and do NOT hijack input or trigger game actions!
      if (this.isTextInputFocused() || this.isTargetTextInput(e.target)) {
        return;
      }

      // Do not listen for first-player or keyboard gameplay input until the game is running
      const gameRunning = !this.isGameRunning || this.isGameRunning();
      if (!gameRunning) {
        return;
      }

      if (this.isKeyboardMenuBlockingInput?.()) {
        return;
      }

      if (e.code === "Escape") {
        this.isKeyboardSuspended = true;
        this.hasGameViewFocus = false;
        this.updateCanvasCursorClass();
        this.clearHeldInputs();
        this.exitPointerLock();
        return;
      }

      // Ignore all game key inputs unless the user clicked inside the game view (and is not suspended)
      if (!this.hasGameViewFocus || this.isKeyboardSuspended) {
        return;
      }

      if (e.code === "AltLeft" || e.code === "AltRight" || e.key === "Alt") {
        this.isAltHeld = true;
        // Prevent default browser alt menu activation in browsers
        e.preventDefault();
      }

      if (this.suppressedKeysUntilRelease.has(e.code)) {
        if (e.repeat) {
          return;
        }
        this.suppressedKeysUntilRelease.delete(e.code);
      }

      if (this.isTouchPrimarySession) {
        this.onTouchSessionKeyboardInput?.();
      }
      this.activeInputDevice = "keyboard";
      this.keysPressed.add(e.code);
      this.updateMovementVector();

    };

    const onKeyUp = (e: KeyboardEvent) => {
      this.suppressedKeysUntilRelease.delete(e.code);
      this.syncModifierStates(e);
      if (this.isTextInputFocused() || this.isTargetTextInput(e.target)) {
        this.keysPressed.delete(e.code);
        return;
      }

      this.keysPressed.delete(e.code);

      if (this.isKeyboardSuspended) {
        this.updateMovementVector();
        return;
      }

      this.updateMovementVector();

      if (e.code === "KeyQ") {
        this.isQKeyDepressed = false;
      }

      if (e.code === "KeyE") {
        this.isEKeyDepressed = false;
      }

      if (e.altKey || e.code === "AltLeft" || e.code === "AltRight" || e.key === "Alt" || (e.shiftKey && (e.code.startsWith("Alt") || e.altKey))) {
        if (e.code === "AltLeft" || e.code === "AltRight" || e.key === "Alt") {
          this.isAltHeld = false;
        }
        if (!this.isTextInputFocused() && !this.isTargetTextInput(e.target)) {
          e.preventDefault();
        }
      }

      // Clear legacy sprint modifier mirror cleanly on Shift/movement release; Control Schema decides Hold vs Toggle sprint
      const isShiftStillHeld = this.keysPressed.has("ShiftLeft") || this.keysPressed.has("ShiftRight");
      if (!isShiftStillHeld && !this.hasAnyMovementKeyPressed()) {
        this.isKeyboardSprintActive = false;
      }
    };

    window.addEventListener("keydown", onKeyDown, { capture: true });
    window.addEventListener("keyup", onKeyUp, { capture: true });
    document.addEventListener("keyup", onKeyUp, { capture: true });

    window.addEventListener("blur", () => {
      this.isKeyboardSuspended = true;
      this.hasGameViewFocus = false;
      this.isEditPanning = false;
      this.isRightMouseDown = false;
      this.isMiddleMouseDown = false;
      this.isAwaitingUnlock = false;
      this.unhideCursor();
      this.lockedAimPos = null;
      this.exitPointerLock();
      this.updateCanvasCursorClass();
      this.isQKeyDepressed = false;
      this.isEKeyDepressed = false;
      this.isAltHeld = false;
      this.keysPressed.clear();
      this.isKeyboardSprintActive = false;
      this.onStopKeyboardSprint?.();
      this.updateMovementVector();
      this.suppressHeldGamepadButtons();
    });

    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        this.hasGameViewFocus = false;
        this.isEditPanning = false;
        this.isRightMouseDown = false;
        this.isMiddleMouseDown = false;
        this.isAwaitingUnlock = false;
        this.unhideCursor();
        this.lockedAimPos = null;
        this.exitPointerLock();
        this.updateCanvasCursorClass();
        this.isQKeyDepressed = false;
        this.isEKeyDepressed = false;
        this.isAltHeld = false;
        this.keysPressed.clear();
        this.isKeyboardSprintActive = false;
        this.onStopKeyboardSprint?.();
        this.updateMovementVector();
        this.suppressHeldGamepadButtons();
      }
    });

    window.addEventListener("focus", () => {
      // Do not auto-enable game view focus on window focus; user must click inside the game view.
      // Also latch any gamepad buttons held during refocus until physically released.
      this.suppressHeldGamepadButtons();
      this.updateCanvasCursorClass();
    });

    window.addEventListener("mousemove", (e) => {
      this.syncModifierStates(e, true);
      if (this.isEditPanning) {
        const dxClient = e.clientX - this.editPanLastClientX;
        const dyClient = e.clientY - this.editPanLastClientY;
        this.editPanLastClientX = e.clientX;
        this.editPanLastClientY = e.clientY;
        this.lastClientX = e.clientX;
        this.lastClientY = e.clientY;
        const rect = this.canvas.getBoundingClientRect();
        const logicalSize = this.getLogicalCanvasSize();
        const scaleX = rect.width > 0 ? logicalSize.width / rect.width : 1;
        const scaleY = rect.height > 0 ? logicalSize.height / rect.height : 1;
        const ppu = Math.max(1, this.pixelsPerUnit);
        const dxWorld = -(dxClient * scaleX) / ppu;
        const dyWorld = -(dyClient * scaleY) / ppu;
        this.onEditPanMove?.(dxWorld, dyWorld);
        this.canvas.style.cursor = "grabbing";
        return;
      }
      if (this.telekineticVirtualMouseActive || this.keyboardPlayerCursorVirtualActive) {
        if (this.isKeyboardSuspended) {
          return;
        }
        this.lastMouseMoveTime = performance.now();
        if (this.telekineticSkipNextLockJump) {
          this.telekineticSkipNextLockJump = false;
          this.telekineticLastRawClientX = e.clientX;
          this.telekineticLastRawClientY = e.clientY;
          this.lastClientX = e.clientX;
          this.lastClientY = e.clientY;
          return;
        }
        const isLockedNow = Boolean(typeof document !== "undefined" && document.pointerLockElement === this.canvas);
        const movementDx = (isLockedNow || (e.movementX !== undefined && e.movementX !== 0))
          ? e.movementX
          : (this.telekineticLastRawClientX !== null ? e.clientX - this.telekineticLastRawClientX : 0);
        const movementDy = (isLockedNow || (e.movementY !== undefined && e.movementY !== 0))
          ? e.movementY
          : (this.telekineticLastRawClientY !== null ? e.clientY - this.telekineticLastRawClientY : 0);

        this.telekineticLastRawClientX = e.clientX;
        this.telekineticLastRawClientY = e.clientY;
        this.lastClientX = e.clientX;
        this.lastClientY = e.clientY;

        const rect = this.canvas.getBoundingClientRect();
        const logicalSize = this.getLogicalCanvasSize();
        const scaleX = rect.width > 0 ? logicalSize.width / rect.width : 1;
        const scaleY = rect.height > 0 ? logicalSize.height / rect.height : 1;
        const ppu = Math.max(1, this.pixelsPerUnit);
        const sens = (!this.telekineticVirtualMouseActive && this.keyboardPlayerCursorVirtualActive)
          ? this.keyboardCursorSensitivity
          : 1.0;
        const nextPos = this.clampWorldPosToView(
          {
            x: this.actualMousePos.x + (movementDx * scaleX * sens) / ppu,
            y: this.actualMousePos.y + (movementDy * scaleY * sens) / ppu,
          },
          this.keyboardViewport,
          10
        );
        this.actualMousePos.x = nextPos.x;
        this.actualMousePos.y = nextPos.y;
        this.mousePos.x = nextPos.x;
        this.mousePos.y = nextPos.y;
        if (this.onMouseMove) {
          this.onMouseMove(this.mousePos.x, this.mousePos.y);
        }
        return;
      }
      if (this.isKeyboardSuspended) {
        this.lastClientX = e.clientX;
        this.lastClientY = e.clientY;
        return;
      }
      this.lastMouseMoveTime = performance.now();

      if (this.isRawDragging || (this.isRightMouseDown && this.lockedAimPos) || this.lockedAimPos) {
        if (this.rawDragSkipNextLockJump) {
          this.rawDragSkipNextLockJump = false;
          this.rawDragLastClientX = e.clientX;
          this.rawDragLastClientY = e.clientY;
          if (this.recordedMousePos) {
            this.mousePos.x = this.recordedMousePos.x;
            this.mousePos.y = this.recordedMousePos.y;
            this.actualMousePos.x = this.recordedMousePos.x;
            this.actualMousePos.y = this.recordedMousePos.y;
          }
          return;
        }
        // While locked, take raw mouse input to increase/decrease arc height or elevation without corrupting unlocked screen coordinates
        const isLockedNow = Boolean(typeof document !== "undefined" && document.pointerLockElement === this.canvas);
        const prevClientX = this.rawDragLastClientX ?? this.lastClientX;
        const prevClientY = this.rawDragLastClientY ?? this.lastClientY;
        const movementDy = (isLockedNow || (e.movementY !== undefined && e.movementY !== 0))
          ? (e.movementY || 0)
          : (prevClientY !== null ? e.clientY - prevClientY : 0);
        const movementDx = (isLockedNow || (e.movementX !== undefined && e.movementX !== 0))
          ? (e.movementX || 0)
          : (prevClientX !== null ? e.clientX - prevClientX : 0);
        this.rawDragLastClientX = e.clientX;
        this.rawDragLastClientY = e.clientY;

        this.aimLockRawDx += movementDx;
        this.aimLockRawDy += movementDy;
        this.aimLockRawDelta += movementDx + movementDy;
        this.arcModulationDeltaY += movementDy;
        this.rawDragDx += movementDx;
        this.rawDragDy += movementDy;
        if (this.rawDragConsumer) {
          this.rawDragConsumer(movementDx, movementDy);
        }

        // Keep game cursor snapped to recorded mouse pos while locked
        if (this.recordedMousePos) {
          this.mousePos.x = this.recordedMousePos.x;
          this.mousePos.y = this.recordedMousePos.y;
          this.actualMousePos.x = this.recordedMousePos.x;
          this.actualMousePos.y = this.recordedMousePos.y;
        }
        return;
      }

      // While awaiting pointer unlock, do not overwrite synced screen coordinates with locked Chromium center events
      if (this.isAwaitingUnlock || (typeof document !== "undefined" && document.pointerLockElement)) {
        if (this.recordedMousePos) {
          this.mousePos.x = this.recordedMousePos.x;
          this.mousePos.y = this.recordedMousePos.y;
          this.actualMousePos.x = this.recordedMousePos.x;
          this.actualMousePos.y = this.recordedMousePos.y;
        }
        return;
      }

      this.updateMousePos(e);
      if (this.onMouseMove) {
        this.onMouseMove(this.mousePos.x, this.mousePos.y);
      }
    });

    document.addEventListener("pointerlockchange", () => {
      this.isPointerLocked = (document.pointerLockElement === this.canvas);
      if (this.telekineticVirtualMouseActive || this.keyboardPlayerCursorVirtualActive) {
        // Absorb Chromium's single center-snap mousemove event emitted right on lock/unlock transition
        this.telekineticSkipNextLockJump = true;
        this.telekineticLastRawClientX = null;
        this.telekineticLastRawClientY = null;
      }
      if (
        !this.isPointerLocked &&
        this.keyboardPlayerCursorVirtualActive &&
        !this.telekineticVirtualMouseActive &&
        !this.isRawDragging &&
        !this.isAwaitingUnlock
      ) {
        // User pressed Escape to release pointer lock: suspend game focus cleanly
        this.keyboardPlayerCursorVirtualActive = false;
        this.hasGameViewFocus = false;
        this.isKeyboardSuspended = true;
        this.unhideCursor();
        this.updateCanvasCursorClass();
      }
      if (this.isRawDragging || this.lockedAimPos) {
        // Absorb Chromium's single center-snap mousemove event emitted right on lock/unlock transition
        this.rawDragSkipNextLockJump = true;
        this.rawDragLastClientX = null;
        this.rawDragLastClientY = null;
      }
      if (!this.isPointerLocked && this.isAwaitingUnlock) {
        // Defer completion to next animation frame so the browser finishes restoring hardware cursor coordinates first
        requestAnimationFrame(() => {
          this.completeUnlock();
        });
      }
    });

    document.addEventListener("pointerlockerror", () => {
      this.isPointerLocked = false;
      if (this.telekineticVirtualMouseActive || this.keyboardPlayerCursorVirtualActive) {
        // Virtual reticle continues seamlessly via raw clientX/Y deltas even if pointer lock is denied
        return;
      }
      this.completeUnlock();
    });

    this.canvas.addEventListener("mousedown", (e) => {
      // Ignore synthetic mouse events generated right after an authentic touch
      if (performance.now() - this.lastAuthenticTouchTime < 750 && !this.devPanel?.isEditMode) {
        return;
      }
      if (this.isDevMobilePreview && !this.devPanel?.isEditMode) {
        if (e.button === 0 && (!this.isGameRunning || this.isGameRunning())) {
          this.onAuthenticTouch?.(e as unknown as TouchEvent);
        }
        return;
      }
      this.syncModifierStates(e);
      this.lastClientX = e.clientX;
      this.lastClientY = e.clientY;
      if (this.isTouchPrimarySession && !this.devPanel?.isEditMode) {
        this.onTouchSessionKeyboardInput?.();
      }
      this.activeInputDevice = "keyboard";
      this.lastMouseMoveTime = performance.now();

      const gameRunning = !this.isGameRunning || this.isGameRunning();
      const isEditMode = Boolean(this.devPanel?.isEditMode);

      if (!isEditMode && !gameRunning) {
        if (!this.telekineticVirtualMouseActive && !this.keyboardPlayerCursorVirtualActive) {
          this.updateMousePos(e);
        }
        return;
      }

      if (!isEditMode) {
        const hadFocus = this.hasGameViewFocus;
        const wasSuspended = this.isKeyboardSuspended;
        this.hasGameViewFocus = true;
        this.isKeyboardSuspended = false;
        this.updateCanvasCursorClass();

        if (!this.telekineticVirtualMouseActive && !this.keyboardPlayerCursorVirtualActive) {
          this.updateMousePos(e);
        }
        if (this.wantsKeyboardPlayerCursorLock && !this.keyboardPlayerCursorVirtualActive) {
          this.setKeyboardPlayerCursorMode(true, this.keyboardCursorSensitivity);
        }

        // On-demand join if keyboard player is not yet active (only when game is running & clicked inside game view)
        if (!this.isKeyboardActive) {
          if (this.isTouchPrimarySession) {
            this.onTouchSessionKeyboardInput?.();
          } else {
            this.onKeyboardJoin?.();
          }
          return;
        }

        // If we just clicked to focus/resume the game view, don't trigger an accidental throw or grab
        if (wasSuspended || !hadFocus) {
          return;
        }
      } else {
        const isWallTool = this.devPanel?.editTool === "walls";
        const shouldPan = (e.button === 2 && (!isWallTool || e.altKey)) || e.button === 1;
        if (shouldPan) {
          e.preventDefault();
          this.isEditPanning = true;
          this.editPanLastClientX = e.clientX;
          this.editPanLastClientY = e.clientY;
          this.canvas.style.cursor = "grabbing";
          this.onEditPanStart?.();
          return;
        }
        if (!this.telekineticVirtualMouseActive && !this.keyboardPlayerCursorVirtualActive) {
          this.updateMousePos(e);
        }
      }

      if (e.button === 1) {
        e.preventDefault();
        this.isMiddleMouseDown = true;
        return;
      }
      if (e.button === 2) {
        e.preventDefault();
        this.isRightMouseDown = true;
        this.isKeyboardMeleeRequested = false;
        if (this.onRightMouseDown) {
          this.onRightMouseDown(this.mousePos.x, this.mousePos.y);
        }
        return;
      }
      if (e.button !== 0) return; // Only primary left click
      this.isMouseDown = true;

      if (!this.telekineticVirtualMouseActive) {
        const isCombat = this.isCombatModifierActive(e);
        if (isCombat) {
          if (!this.isRightMouseDown) {
            // Combat Modifier + Left Click (without RMB held) = Melee Punch (single punch per click)!
            this.isKeyboardMeleeRequested = true;
          }
          // When Combat Modifier is held, Left Click is reserved for either Melee Punch or Laser Fire; do not run normal grab/throw
          return;
        }
      }

      if (this.onMouseDown) {
        this.onMouseDown(this.mousePos.x, this.mousePos.y, e);
      }

      if (this.handleClick) {
        this.handleClick(this.mousePos.x, this.mousePos.y, e);
      }
    });

    this.canvas.addEventListener("auxclick", (e) => {
      if (e.button === 1 || e.button === 2) {
        e.preventDefault();
      }
    });

    // Capture-phase guard so right-click / Shift+right-click over the canvas or canvas HUD overlays never opens a browser context menu
    window.addEventListener("contextmenu", (e) => {
      const target = e.target as Node | null;
      const isCanvasOrOverlay =
        target === this.canvas ||
        (target instanceof Node && this.canvas.contains(target)) ||
        (this.hasGameViewFocus && !this.isKeyboardSuspended && !(target instanceof HTMLElement && target.closest("#dev-panel, .modal-overlay, input, textarea, select")));
      if (isCanvasOrOverlay) {
        e.preventDefault();
      }
    }, { capture: true });

    this.canvas.addEventListener("contextmenu", (e) => {
      e.preventDefault(); // Prevent browser context menu
      e.stopPropagation();
      if (this.isEditPanning) return;
      // Do not hijack mouse during virtual-mouse object control mode or unlock
      if (this.telekineticVirtualMouseActive) return;
      if (this.isKeyboardSuspended || this.lockedAimPos || this.isAwaitingUnlock || (typeof document !== "undefined" && document.pointerLockElement)) {
        if (this.recordedMousePos) {
          this.mousePos.x = this.recordedMousePos.x;
          this.mousePos.y = this.recordedMousePos.y;
          this.actualMousePos.x = this.recordedMousePos.x;
          this.actualMousePos.y = this.recordedMousePos.y;
        }
        return;
      }
      this.updateMousePos(e);
      if (this.onRightClick) {
        this.onRightClick(this.mousePos.x, this.mousePos.y);
      }
    });

    window.addEventListener("mouseup", (e) => {
      this.syncModifierStates(e);
      if (this.isEditPanning && (e.button === 2 || e.button === 1)) {
        this.isEditPanning = false;
        this.isRightMouseDown = false;
        this.isMiddleMouseDown = false;
        this.canvas.style.cursor = this.devPanel?.isEditMode && this.devPanel.editTool === "walls" ? "cell" : "crosshair";
        return;
      }
      if (this.isRawDragging) {
        this.endRawDrag();
      }
      if (e.button === 1) {
        this.isMiddleMouseDown = false;
        return;
      }
      if (e.button === 2) {
        this.isRightMouseDown = false;
        this.isKeyboardMeleeRequested = false;
        this.aimLockRawDelta = 0;
        this.aimLockRawDx = 0;
        this.aimLockRawDy = 0;
        this.arcModulationDeltaY = 0;
        this.arcModulationCursor = null;
        this.arcDetentSide = null;
        if (this.telekineticVirtualMouseActive) {
          // Preserve virtual reticle position and keep pointer lock while Object Control Mode is held
          return;
        }
        const wasLocked = Boolean(this.isPointerLocked || (typeof document !== "undefined" && document.pointerLockElement));

        // Keep screen coordinates synced to recordedMousePos (instead of clearing lastClientX/Y) so cursor tracks screen position if camera moves
        if (this.recordedMousePos) {
          this.syncClientPosFromWorldPos(this.recordedMousePos);
          this.mousePos.x = this.recordedMousePos.x;
          this.mousePos.y = this.recordedMousePos.y;
          this.actualMousePos.x = this.recordedMousePos.x;
          this.actualMousePos.y = this.recordedMousePos.y;
        }

        // Unlock mouse: do NOT let game cursor follow mouse until AFTER unlocked!
        if (wasLocked) {
          this.isAwaitingUnlock = true;
          this.exitPointerLock();
          if (this.unlockTimeoutId) clearTimeout(this.unlockTimeoutId);
          this.unlockTimeoutId = window.setTimeout(() => {
            if (this.isAwaitingUnlock) {
              this.completeUnlock();
            }
          }, 80);
        } else {
          this.completeUnlock();
        }
        return;
      }
      if (e.button !== 0) return;
      this.isMouseDown = false;
      this.justPickedUp = false;
      this.isThrowingPress = false;
      this.isKeyboardMeleeRequested = false;
      if (this.isKeyboardSuspended) return;
      if (this.onMouseUp) {
        this.onMouseUp(this.mousePos.x, this.mousePos.y);
      }
    });

    window.addEventListener("wheel", (e) => {
      this.syncModifierStates(e);

      // If the controls modal/inspector or other UI dialog is open, never block wheel scrolling
      if (typeof document !== "undefined") {
        if (
          document.getElementById("controls-modal-overlay") ||
          document.getElementById("controls-dialog-container") ||
          document.getElementById("controls-window-root")
        ) {
          return;
        }
      }

      const isPointerLocked = (typeof document !== "undefined" && document.pointerLockElement === this.canvas);
      const isOverCanvas = (e.target === this.canvas || (e.target instanceof Node && this.canvas.contains(e.target)));

      // If not pointer locked and not directly over the canvas, allow normal UI / browser scrolling
      if (!isPointerLocked && !isOverCanvas) {
        return;
      }

      // Never prevent default or intercept scrolling if the event is over the dev sidebar or UI panels
      if (
        e.target instanceof Element &&
        e.target.closest(
          "#dev-sidebar, .dev-scrollable, .modal-backdrop, #players-modal, #settings-modal, #feedback-modal, #feedback-panel, .top-bar, .quick-action-sidebar, .dev-panel-header, #controls-modal-overlay, #controls-dialog-container, #controls-scroll-body, .control-rule-card"
        )
      ) {
        return;
      }

      e.preventDefault();
      const isCombat = this.isCombatModifierActive(e);
      const isLaserMode = isCombat && this.isRightMouseDown;

      if (isLaserMode) {
        // Alt + RMB: adjust laser power
        const isShift = e.shiftKey || this.keysPressed.has("ShiftLeft") || this.keysPressed.has("ShiftRight");
        const dir = e.deltaY < 0 ? 1 : -1;
        const step = isShift ? dir * (this.laserScrollSensitivity * 3.0) : dir * this.laserScrollSensitivity;
        this.onLaserWheelAdjust?.(step);
      } else {
        // Change throw trajectory height & emit discrete scroll notches for stage cycling
        const sign = Math.sign(e.deltaY);
        const notchDelta = (sign !== 0 ? sign : (e.deltaY < 0 ? -1 : 1)) * 15;
        this.arcModulationDeltaY += notchDelta;

        const deltaPx = e.deltaMode === 1 ? e.deltaY * 40 : e.deltaMode === 2 ? e.deltaY * 100 : e.deltaY;
        const nowWheel = performance.now();
        if (nowWheel - this._lastWheelEventTime > 250 || (this._wheelStepAccum !== 0 && Math.sign(deltaPx) !== Math.sign(this._wheelStepAccum))) {
          this._wheelStepAccum = 0;
        }
        this._lastWheelEventTime = nowWheel;
        this._wheelStepAccum += deltaPx;
        const WHEEL_NOTCH_THRESHOLD = 50;
        if (Math.abs(this._wheelStepAccum) >= WHEEL_NOTCH_THRESHOLD) {
          const dir = Math.sign(this._wheelStepAccum);
          this.wheelNotchDelta += dir;
          if (Math.abs(deltaPx) >= 80) {
            this._wheelStepAccum = 0;
          } else {
            this._wheelStepAccum -= dir * WHEEL_NOTCH_THRESHOLD;
          }
        }
      }
    }, { passive: false });

    // Authentic touch detection for mobile controls (play mode) + edit mode touch dragging
    const touchTargetEl = this.canvas.parentElement || this.canvas;
    const isExcludedTouchUiTarget = (target: HTMLElement | null): boolean =>
      Boolean(
        target &&
        target.closest(
          "#dev-sidebar, .top-bar, .view-settings-panel, #mobile-expanded-menu, #mobile-menu-btn, #mobile-fullscreen-btn, #mobile-reload-float-btn, #mobile-reconnect-float-btn, .character-select-modal, .char-select-viewport-overlay, .controller-quick-menu-overlay, #controls-modal-overlay, #mouse-stick-hud, #arena-join-banner"
        )
      );

    touchTargetEl.addEventListener("touchstart", (e: TouchEvent) => {
      if (!e.isTrusted || e.touches.length === 0) return;
      const target = e.target as HTMLElement | null;
      if (isExcludedTouchUiTarget(target)) {
        return;
      }

      const gameRunning = !this.isGameRunning || this.isGameRunning();
      const isEditMode = Boolean(this.devPanel?.isEditMode);
      if (!isEditMode && !gameRunning) {
        return;
      }
      if (!isEditMode) {
        this.lastAuthenticTouchTime = performance.now();
        this.onAuthenticTouch?.(e);
        return;
      }

      // Edit mode entity dragging via touch
      if (target === this.canvas) {
        this.isMouseDown = true;
        this.lastMouseMoveTime = performance.now();
        this.updateTouchPos(e.touches[0]);
        if (this.onMouseDown) {
          this.onMouseDown(this.mousePos.x, this.mousePos.y);
        }
        if (this.handleClick) {
          this.handleClick(this.mousePos.x, this.mousePos.y);
        }
      }
    }, { passive: false, capture: true });

    touchTargetEl.addEventListener("pointerdown", (e: PointerEvent) => {
      if (!e.isTrusted || e.pointerType !== "touch") return;
      if (performance.now() - this.lastAuthenticTouchTime < 80) return;
      const target = e.target as HTMLElement | null;
      if (isExcludedTouchUiTarget(target)) return;
      const gameRunning = !this.isGameRunning || this.isGameRunning();
      const isEditMode = Boolean(this.devPanel?.isEditMode);
      if (isEditMode || !gameRunning) return;
      this.lastAuthenticTouchTime = performance.now();
      this.onAuthenticTouch?.(e as unknown as TouchEvent);
    }, { capture: true });

    this.canvas.addEventListener("touchmove", (e) => {
      if (!this.devPanel?.isEditMode) return;
      if (e.touches.length > 0) {
        this.lastMouseMoveTime = performance.now();
        this.updateTouchPos(e.touches[0]);
        if (this.onMouseMove) {
          this.onMouseMove(this.mousePos.x, this.mousePos.y);
        }
      }
    }, { passive: false });

    window.addEventListener("touchend", () => {
      if (!this.devPanel?.isEditMode) return;
      this.isMouseDown = false;
      this.justPickedUp = false;
      this.isThrowingPress = false;
      if (this.onMouseUp) {
        this.onMouseUp(this.mousePos.x, this.mousePos.y);
      }
    });

    window.addEventListener("gamepadconnected", (e) => {
      this.gamepadConnected = true;
      this.gamepadName = e.gamepad.id;
      this.activeInputDevice = "gamepad";
      this.isGamepadAiming = true;
      this.isGamepadAimActive = true;
      if (this.onGamepadStatusChange) {
        this.onGamepadStatusChange(true, this.gamepadName);
      }
    });

    window.addEventListener("gamepaddisconnected", () => {
      const gamepads = navigator.getGamepads ? navigator.getGamepads() : [];
      const hasAny = Array.from(gamepads).some((gp) => gp && gp.connected);
      this.gamepadConnected = hasAny;
      if (!hasAny) {
        this.gamepadName = "";
        this.isGamepadClimbHeld = false;
        this.isGamepadAiming = false;
        this.isGamepadAimActive = false;
      }
      if (this.onGamepadStatusChange) {
        this.onGamepadStatusChange(this.gamepadConnected, this.gamepadName);
      }
    });
  }

  public setKeyboardViewport(vp: CanvasViewport | null): void {
    this.keyboardViewport = vp;
    for (const slotIndex of this.gamepadSlots.keys()) {
      if (!this.gamepadViewports.has(slotIndex)) {
        this.recomputeGamepadAimPos(slotIndex);
      }
    }
    if (this.telekineticVirtualMouseActive || this.keyboardPlayerCursorVirtualActive) {
      this.clampWorldPosToView(this.actualMousePos, vp, 10);
      this.mousePos.x = this.actualMousePos.x;
      this.mousePos.y = this.actualMousePos.y;
      return;
    }
    if (this.lockedAimPos) {
      this.clampWorldPosToView(this.lockedAimPos, vp, 0);
    }
    if (this.recordedMousePos && (this.lockedAimPos || this.isAwaitingUnlock)) {
      this.clampWorldPosToView(this.recordedMousePos, vp, 0);
    }
    this.recomputeMouseWorldPos();
  }

  public setGamepadViewport(slotIndex: number, vp: CanvasViewport | null): void {
    if (vp) {
      this.gamepadViewports.set(slotIndex, vp);
      this.recomputeGamepadAimPos(slotIndex);
    } else {
      this.gamepadViewports.delete(slotIndex);
    }
  }

  public getGamepadViewport(slotIndex: number): CanvasViewport | null {
    return this.gamepadViewports.get(slotIndex) ?? this.keyboardViewport;
  }

  public syncGamepadViewportPosFromWorldPos(slotIndex: number, worldPos: { x: number; y: number }): void {
    const slot = this.gamepadSlots.get(slotIndex);
    if (!slot) return;
    const vp = this.getGamepadViewport(slotIndex);
    if (!vp || vp.width <= 0 || vp.height <= 0 || vp.scale <= 0.0001) return;
    const canvasPxX = worldPos.x * vp.scale + vp.offsetX;
    const canvasPxY = worldPos.y * vp.scale + vp.offsetY;
    slot.aimViewportPos = {
      u: Math.max(0, Math.min(1, (canvasPxX - vp.x) / vp.width)),
      v: Math.max(0, Math.min(1, (canvasPxY - vp.y) / vp.height)),
    };
  }

  public syncGamepadStickToPlayer(
    slotIndex: number,
    charPos: { x: number; y: number },
    vp?: CanvasViewport | null,
    arenaOverride?: Arena | null
  ): void {
    const slot = this.gamepadSlots.get(slotIndex);
    if (!slot || !slot.aimPos || !slot.stickToPlayer || slot.isTkControlActive) return;

    if (slot.lastPlayerAnchorPos) {
      const dx = charPos.x - slot.lastPlayerAnchorPos.x;
      const dy = charPos.y - slot.lastPlayerAnchorPos.y;
      if (dx !== 0 || dy !== 0) {
        slot.aimPos.x += dx;
        slot.aimPos.y += dy;
      }
    }
    slot.lastPlayerAnchorPos = { x: charPos.x, y: charPos.y };

    const activeVp = vp !== undefined ? vp : this.getGamepadViewport(slotIndex);
    this.clampWorldPosToView(slot.aimPos, activeVp, 10, arenaOverride);
    if (!slot.aimOffset) {
      slot.aimOffset = { x: 0, y: 0 };
    }
    slot.aimOffset.x = slot.aimPos.x - charPos.x;
    slot.aimOffset.y = slot.aimPos.y - charPos.y;
    this.syncGamepadViewportPosFromWorldPos(slotIndex, slot.aimPos);
  }

  public recomputeGamepadAimPos(slotIndex: number): void {
    const slot = this.gamepadSlots.get(slotIndex);
    if (!slot || !slot.connected || !slot.aimPos) return;
    const vp = this.getGamepadViewport(slotIndex);
    if (!vp || vp.width <= 0 || vp.height <= 0 || vp.scale <= 0.0001) return;
    if (!slot.aimViewportPos) {
      this.clampWorldPosToView(slot.aimPos, vp, 10);
      this.syncGamepadViewportPosFromWorldPos(slotIndex, slot.aimPos);
      return;
    }
    if (slot.stickToPlayer && !slot.isTkControlActive) {
      return;
    }
    if (slot.pinToScreen === false || slot.isTkControlActive) {
      this.clampWorldPosToView(slot.aimPos, vp, 10);
      return;
    }
    const canvasPxX = vp.x + slot.aimViewportPos.u * vp.width;
    const canvasPxY = vp.y + slot.aimViewportPos.v * vp.height;
    slot.aimPos.x = (canvasPxX - vp.offsetX) / vp.scale;
    slot.aimPos.y = (canvasPxY - vp.offsetY) / vp.scale;
    this.clampWorldPosToView(slot.aimPos, vp, 10);
  }

  public clampWorldPosToView(
    pos: { x: number; y: number },
    vp?: CanvasViewport | null,
    marginPx = 10,
    arenaOverride?: Arena | null
  ): { x: number; y: number } {
    const arenaRef = arenaOverride ?? this.arena;
    const arenaMargin = marginPx > 0 ? 0.1 : 0;
    let minX = arenaMargin;
    let maxX = Math.max(minX, (arenaRef ? arenaRef.width : 1e6) - arenaMargin);
    let minY = arenaMargin;
    let maxY = Math.max(minY, (arenaRef ? arenaRef.height : 1e6) - arenaMargin);

    const activeVp = vp !== undefined ? vp : this.keyboardViewport;
    if (activeVp && activeVp.scale > 0.0001 && activeVp.width > 0 && activeVp.height > 0) {
      const insetX = Math.min(marginPx, activeVp.width * 0.25) / activeVp.scale;
      const insetY = Math.min(marginPx, activeVp.height * 0.25) / activeVp.scale;
      const viewMinX = (activeVp.x - activeVp.offsetX) / activeVp.scale + insetX;
      const viewMaxX = (activeVp.x + activeVp.width - activeVp.offsetX) / activeVp.scale - insetX;
      const viewMinY = (activeVp.y - activeVp.offsetY) / activeVp.scale + insetY;
      const viewMaxY = (activeVp.y + activeVp.height - activeVp.offsetY) / activeVp.scale - insetY;

      minX = Math.max(minX, viewMinX);
      maxX = Math.min(maxX, viewMaxX);
      minY = Math.max(minY, viewMinY);
      maxY = Math.min(maxY, viewMaxY);
    }

    if (minX > maxX) {
      const midX = (minX + maxX) * 0.5;
      minX = midX;
      maxX = midX;
    }
    if (minY > maxY) {
      const midY = (minY + maxY) * 0.5;
      minY = midY;
      maxY = midY;
    }

    pos.x = Math.max(minX, Math.min(maxX, pos.x));
    pos.y = Math.max(minY, Math.min(maxY, pos.y));
    return pos;
  }

  public syncClientPosFromWorldPos(worldPos: Vector2D): void {
    if (typeof window === "undefined" || !this.canvas) return;
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    if (this.keyboardViewport) {
      const vp = this.keyboardViewport;
      const logicalSize = this.getLogicalCanvasSize();
      const canvasPixelX = worldPos.x * vp.scale + vp.offsetX;
      const canvasPixelY = worldPos.y * vp.scale + vp.offsetY;
      this.lastClientX = rect.left + canvasPixelX * (rect.width / Math.max(1, logicalSize.width));
      this.lastClientY = rect.top + canvasPixelY * (rect.height / Math.max(1, logicalSize.height));
    } else {
      this.lastClientX = rect.left + (worldPos.x / Math.max(0.001, this.arena.width)) * rect.width;
      this.lastClientY = rect.top + (worldPos.y / Math.max(0.001, this.arena.height)) * rect.height;
    }
  }

  public recomputeMouseWorldPos(): void {
    if (this.lockedAimPos || this.isAwaitingUnlock || this.telekineticVirtualMouseActive) return;
    if (this.lastClientX === null || this.lastClientY === null) {
      this.clampWorldPosToView(this.actualMousePos, this.keyboardViewport, 0);
      this.mousePos.x = this.actualMousePos.x;
      this.mousePos.y = this.actualMousePos.y;
      return;
    }

    const rect = this.canvas.getBoundingClientRect();
    let rawMx = 0;
    let rawMy = 0;
    if (this.keyboardViewport) {
      const vp = this.keyboardViewport;
      const logicalSize = this.getLogicalCanvasSize();
      const canvasPixelX = (this.lastClientX - rect.left) * (logicalSize.width / Math.max(1, rect.width));
      const canvasPixelY = (this.lastClientY - rect.top) * (logicalSize.height / Math.max(1, rect.height));
      rawMx = (canvasPixelX - vp.offsetX) / Math.max(0.0001, vp.scale);
      rawMy = (canvasPixelY - vp.offsetY) / Math.max(0.0001, vp.scale);
    } else {
      rawMx = (this.lastClientX - rect.left) * (this.arena.width / Math.max(1, rect.width));
      rawMy = (this.lastClientY - rect.top) * (this.arena.height / Math.max(1, rect.height));
    }

    const clamped = this.clampWorldPosToView({ x: rawMx, y: rawMy }, this.keyboardViewport, 0);
    this.actualMousePos.x = clamped.x;
    this.actualMousePos.y = clamped.y;
    this.mousePos.x = clamped.x;
    this.mousePos.y = clamped.y;
  }

  private updateMousePos(e: MouseEvent): void {
    this.lastClientX = e.clientX;
    this.lastClientY = e.clientY;
    this.recomputeMouseWorldPos();
  }

  private updateTouchPos(touch: Touch): void {
    const rect = this.canvas.getBoundingClientRect();
    let rawMx = 0;
    let rawMy = 0;
    if (this.keyboardViewport) {
      const vp = this.keyboardViewport;
      const logicalSize = this.getLogicalCanvasSize();
      const canvasPixelX = (touch.clientX - rect.left) * (logicalSize.width / Math.max(1, rect.width));
      const canvasPixelY = (touch.clientY - rect.top) * (logicalSize.height / Math.max(1, rect.height));
      rawMx = (canvasPixelX - vp.offsetX) / Math.max(0.0001, vp.scale);
      rawMy = (canvasPixelY - vp.offsetY) / Math.max(0.0001, vp.scale);
    } else {
      rawMx = (touch.clientX - rect.left) * (this.arena.width / Math.max(1, rect.width));
      rawMy = (touch.clientY - rect.top) * (this.arena.height / Math.max(1, rect.height));
    }
    const clamped = this.clampWorldPosToView({ x: rawMx, y: rawMy }, this.keyboardViewport, 0);
    this.actualMousePos.x = clamped.x;
    this.actualMousePos.y = clamped.y;
    this.mousePos.x = clamped.x;
    this.mousePos.y = clamped.y;
  }

  public updateCanvasCursorClass(): void {
    if (typeof document === "undefined" || !this.canvas) return;
    if (this.isKeyboardSuspended || !this.hasGameViewFocus || this.devPanel?.isEditMode) {
      this.canvas.classList.add("show-os-cursor");
    } else {
      this.canvas.classList.remove("show-os-cursor");
    }
  }

  /**
   * Helper to check if any directional movement key (WASD or Arrow keys) is currently pressed.
   */
  public hasAnyMovementKeyPressed(): boolean {
    return (
      this.keysPressed.has("KeyW") ||
      this.keysPressed.has("KeyA") ||
      this.keysPressed.has("KeyS") ||
      this.keysPressed.has("KeyD") ||
      this.keysPressed.has("ArrowUp") ||
      this.keysPressed.has("ArrowLeft") ||
      this.keysPressed.has("ArrowDown") ||
      this.keysPressed.has("ArrowRight")
    );
  }

  /**
   * Helper to check if Shift (Left or Right) is currently pressed.
   */
  public isShiftHeld(): boolean {
    return this.keysPressed.has("ShiftLeft") || this.keysPressed.has("ShiftRight");
  }

  private updateMovementVector(): void {
    // Keyboard movement is strictly schema-driven via PlayerManager (no hardcoded keys)
    this.movementVector.x = 0;
    this.movementVector.y = 0;
  }

  /**
   * Lightweight poll for the controller Menu / Burger button (button 9) while physics is paused.
   */
  public pollGamepadMenuButton(): void {
    if (!navigator.getGamepads) return;
    const gamepads = navigator.getGamepads();
    const focused = this.isWindowFocused();
    for (let i = 0; i < gamepads.length; i++) {
      const gp = gamepads[i];
      if (!gp || !gp.connected) {
        this.prevMenuButtons.delete(i);
        this.prevSelectButtons.delete(i);
        this.prevDpadUpButtons.delete(i);
        continue;
      }
      const b9 = gp.buttons[9];
      const menuDown = b9
        ? (typeof b9 === "object" ? b9.pressed || b9.value > 0.35 : (b9 as unknown as number) > 0.35)
        : false;
      const prevMenu = this.prevMenuButtons.get(i) === true;
      this.prevMenuButtons.set(i, menuDown);

      const b8 = gp.buttons[8];
      const selectDown = b8
        ? (typeof b8 === "object" ? b8.pressed || b8.value > 0.35 : (b8 as unknown as number) > 0.35)
        : false;
      const prevSelect = this.prevSelectButtons.get(i) === true;
      this.prevSelectButtons.set(i, selectDown);

      const b12 = gp.buttons[12];
      const dpadUpDown = b12
        ? (typeof b12 === "object" ? b12.pressed || b12.value > 0.35 : (b12 as unknown as number) > 0.35)
        : false;
      const prevDpadUp = this.prevDpadUpButtons.get(i) === true;
      this.prevDpadUpButtons.set(i, dpadUpDown);

      if (!focused) continue;
      const blocking = Boolean(this.isControllerMenuBlockingInput?.(i));
      if (menuDown && !prevMenu && !blocking) {
        this.activeInputDevice = "gamepad";
        this.onGamepadMenuPressed?.(i);
      }
      if (selectDown && !prevSelect && !blocking) {
        this.activeInputDevice = "gamepad";
        this.onGamepadControlMapPressed?.(i);
      }
      if (dpadUpDown && !prevDpadUp && !blocking) {
        this.activeInputDevice = "gamepad";
        this.onGamepadDpadUpPressed?.(i);
      }
    }
  }

  /**
   * Polls all connected Gamepad slots deterministically.
   * If a connected gamepad's character was removed, pressing the 'A' button (button 0) adds their character back.
   * If a gamepad is active, processes analog movement, virtual aim reticle travel, climbing, sprint, grab, and throw.
   */
  public pollGamepadSlots(
    playersMap: Map<string, { character: Character; slotIndex?: number; isKeyboard?: boolean; isTouch?: boolean }>,
    _objects: GameObject[],
    arena: Arena,
    _allCharacters?: Character[],
    _getVisualPosition?: (entity: GameObject) => Vector2D
  ): void {
    if (!navigator.getGamepads) return;
    const gamepads = navigator.getGamepads();
    const deadzone = 0.18;
    const windowFocused = this.isWindowFocused();
    let anyConnected = false;

    for (let i = 0; i < gamepads.length; i++) {
      const gp = gamepads[i];
      if (!gp || !gp.connected) {
        this.prevMenuButtons.delete(i);
        this.prevSelectButtons.delete(i);
        this.prevDpadUpButtons.delete(i);
        const existingSlot = this.gamepadSlots.get(i);
        if (existingSlot && existingSlot.connected) {
          existingSlot.connected = false;
          if (existingSlot.isActive) {
            existingSlot.isActive = false;
            this.onGamepadDisconnected?.(i);
          }
        }
        continue;
      }

      anyConnected = true;
      let slot = this.gamepadSlots.get(i);
      if (!slot) {
        slot = {
          index: i,
          connected: true,
          id: gp.id,
          isActive: false,
          movementVector: { x: 0, y: 0 },
          aimPos: { x: arena.width / 2, y: arena.height / 2 },
          isClimbHeld: false,
          prevButtons: [],
          rtGrabbed: false,
          rtHeld: false,
          bHeld: false,
          aimOffsetInitialized: false,
          sprintArmed: false,
          wasMoving: false,
          lastAimMoveTime: 0,
          aimOffset: { x: 0, y: 0 },
          leftPaddlePressTime: 0,
          hasMovedAimStick: false,
          wasHoldingObject: false,
        };
        this.gamepadSlots.set(i, slot);
      } else {
        slot.connected = true;
        slot.id = gp.id;
      }

      const isRawButtonPressed = (btnIndex: number, threshold = 0.3): boolean => {
        const b = gp.buttons[btnIndex];
        if (!b) return false;
        return typeof b === "object" ? b.pressed || b.value > threshold : (b as unknown as number) > threshold;
      };

      const getRawButtonValue = (btnIndex: number): number => {
        const b = gp.buttons[btnIndex];
        if (!b) return 0;
        return typeof b === "object" ? (typeof b.value === "number" ? b.value : (b.pressed ? 1.0 : 0.0)) : (typeof b === "number" ? b : 0);
      };

      if (!slot.suppressedButtonsUntilRelease) {
        slot.suppressedButtonsUntilRelease = new Set<number>();
      }
      const pendingSuppressed = this.pendingSuppressedButtonsBySlot.get(i);
      if (pendingSuppressed && pendingSuppressed.size > 0) {
        for (const bIdx of pendingSuppressed) {
          slot.suppressedButtonsUntilRelease.add(bIdx);
        }
        this.pendingSuppressedButtonsBySlot.delete(i);
      }

      const latchAllCurrentlyPressedButtons = () => {
        for (let bIdx = 0; bIdx < gp.buttons.length; bIdx++) {
          if (isRawButtonPressed(bIdx, 0.15)) {
            slot!.suppressedButtonsUntilRelease!.add(bIdx);
          }
        }
      };

      const clearSlotGameplayOutputs = () => {
        slot!.movementVector.x = 0;
        slot!.movementVector.y = 0;
        slot!.aimStickVector = { x: 0, y: 0 };
        slot!.smoothedMovementVector = { x: 0, y: 0 };
        slot!.smoothedAimStickVector = { x: 0, y: 0 };
        slot!.isClimbHeld = false;
        slot!.rtHeld = false;
        slot!.bHeld = false;
        slot!.isJumpRequested = false;
        slot!.isThrowRequested = false;
        slot!.isDropRequested = false;
        slot!.isMeleeRequested = false;
        slot!.prevButtons = gp.buttons.map(() => false);
        slot!.buttons = gp.buttons.map(() => false);
        slot!.buttonValues = gp.buttons.map(() => 0);
      };

      // Controller Menu / Burger / Start button (Standard Gamepad API button index 9)
      const menuButtonDown = isRawButtonPressed(9, 0.35);
      const prevMenuButtonDown = this.prevMenuButtons.get(i) === true;
      this.prevMenuButtons.set(i, menuButtonDown);

      // Controller Left Center / View / Back / Select button (Standard Gamepad API button index 8)
      const selectButtonDown = isRawButtonPressed(8, 0.35);
      const prevSelectButtonDown = this.prevSelectButtons.get(i) === true;
      this.prevSelectButtons.set(i, selectButtonDown);

      // Controller D-Pad Up button (Standard Gamepad API button index 12) cycles Compass / Minimap / Off
      const dpadUpButtonDown = isRawButtonPressed(12, 0.35);
      const prevDpadUpButtonDown = this.prevDpadUpButtons.get(i) === true;
      this.prevDpadUpButtons.set(i, dpadUpButtonDown);

      // Completely ignore controller input when the browser window is not focused or hidden
      if (!windowFocused) {
        latchAllCurrentlyPressedButtons();
        clearSlotGameplayOutputs();
        slot.wasInputBlocked = true;
        continue;
      }

      const wasMenuBlocking = Boolean(this.isControllerMenuBlockingInput?.(i));
      if (menuButtonDown && !prevMenuButtonDown && !wasMenuBlocking) {
        this.activeInputDevice = "gamepad";
        this.onGamepadMenuPressed?.(i);
      }
      if (selectButtonDown && !prevSelectButtonDown && !wasMenuBlocking) {
        this.activeInputDevice = "gamepad";
        this.onGamepadControlMapPressed?.(i);
      }
      if (dpadUpButtonDown && !prevDpadUpButtonDown && !wasMenuBlocking) {
        this.activeInputDevice = "gamepad";
        this.onGamepadDpadUpPressed?.(i);
      }
      if (wasMenuBlocking || Boolean(this.isControllerMenuBlockingInput?.(i))) {
        latchAllCurrentlyPressedButtons();
        clearSlotGameplayOutputs();
        slot.wasInputBlocked = true;
        continue;
      }

      // Transitioning out of a menu / character selector / unfocused state:
      // latch any button still physically held so releasing A / B / Start / etc. never leaks into gameplay (e.g. jump).
      if (slot.wasInputBlocked) {
        slot.wasInputBlocked = false;
        latchAllCurrentlyPressedButtons();
      }

      // Clear suppression for each button once physically released
      if (slot.suppressedButtonsUntilRelease.size > 0) {
        for (const bIdx of Array.from(slot.suppressedButtonsUntilRelease)) {
          if (!isRawButtonPressed(bIdx, 0.15)) {
            slot.suppressedButtonsUntilRelease.delete(bIdx);
          }
        }
      }

      const isButtonPressed = (btnIndex: number, threshold = 0.3): boolean => {
        if (slot!.suppressedButtonsUntilRelease!.has(btnIndex)) return false;
        return isRawButtonPressed(btnIndex, threshold);
      };

      const isPrevPressed = (btnIndex: number): boolean => slot!.prevButtons[btnIndex] === true;

      // Check if this controller currently has an active character in arena
      const playerEntry = playersMap.get(`gamepad-${i}`);
      const touchSessionSlot = this.isTouchPrimarySession ? (this.getTouchSessionGamepadSlot?.() ?? null) : null;
      const touchSessionChar = this.isTouchPrimarySession ? (this.getTouchSessionCharacter?.() ?? null) : null;
      const anyNonSuppressedBtnDown = gp.buttons.some((_, bIdx) => isButtonPressed(bIdx, 0.3));

      if (this.isTouchPrimarySession) {
        if (touchSessionSlot === i) {
          slot.touchSwitchAxisBaseline = undefined;
        } else {
          const lx = gp.axes[0] ?? 0;
          const ly = gp.axes[1] ?? 0;
          const rx = gp.axes[2] ?? 0;
          const ry = gp.axes[3] ?? 0;
          const lMag = Math.hypot(lx, ly);
          const rMag = Math.hypot(rx, ry);
          if (!slot.touchSwitchAxisBaseline) {
            slot.touchSwitchAxisBaseline = [lx, ly, rx, ry];
          }
          const base = slot.touchSwitchAxisBaseline;
          if (lMag < 0.15) {
            base[0] = 0;
            base[1] = 0;
          }
          if (rMag < 0.15) {
            base[2] = 0;
            base[3] = 0;
          }
          const lDelta = Math.hypot(lx - base[0], ly - base[1]);
          const rDelta = Math.hypot(rx - base[2], ry - base[3]);
          const anyStickDeflected =
            (lMag > 0.30 && lDelta > 0.22) ||
            (rMag > 0.30 && rDelta > 0.22);

          if ((anyNonSuppressedBtnDown || anyStickDeflected) && (!this.isGameRunning || this.isGameRunning())) {
            this.activeInputDevice = "gamepad";
            this.onTouchSessionGamepadInput?.(i);
          }
        }
      }

      const isTouchManagedEntry = Boolean(
        playerEntry && playerEntry.isTouch && this.isTouchPrimarySession
      );
      const char = isTouchManagedEntry
        ? (touchSessionSlot === i ? touchSessionChar : null)
        : (playerEntry ? playerEntry.character : (touchSessionSlot === i ? touchSessionChar : null));
      slot.isActive = char !== null;

      // Helper to test if any button in an array is pressed
      const isAnyButtonPressed = (indices: number[]): boolean => {
        return indices.some((idx) => isButtonPressed(idx));
      };
      const isAnyButtonPrevPressed = (indices: number[]): boolean => {
        return indices.some((idx) => isPrevPressed(idx));
      };

      // Check extended paddle buttons:
      // On mobile gamepads (e.g. GameSir G8, Razer, Flydigi), back paddles are explicitly labelled:
      // - Right Paddle = M1
      // - Left Paddle = M2
      // In the Gamepad API:
      // - If controller has 17 buttons (indices 0..16): Button 16 is M1 (Right Paddle)
      // - If controller has 18 buttons (indices 0..17): Button 16 is M1 (Right Paddle / Jump), Button 17 is M2 (Left Paddle / Sprint)
      // - If controller has 19+ buttons (indices 0..18+):
      //   Odd indices (17, 19, 21...) = M1 / M3 (Right side paddles)
      //   Even indices (18, 20, 22...) = M2 / M4 (Left side paddles)
      //   Button 16 is also M1 if present.
      let extendedRightPaddle = false;
      let extendedPrevRightPaddle = false;

      const numButtons = gp.buttons.length;
      if (numButtons === 17) {
        // Button 16 = M1 (Right Paddle / Jump)
        if (isButtonPressed(16)) extendedRightPaddle = true;
        if (isPrevPressed(16)) extendedPrevRightPaddle = true;
      } else if (numButtons === 18) {
        // Button 16 = M1 (Right Paddle / Jump), Button 17 = M2 (Left Paddle / Sprint)
        if (isButtonPressed(16)) extendedRightPaddle = true;
        if (isPrevPressed(16)) extendedPrevRightPaddle = true;
      } else if (numButtons > 18) {
        for (let bIdx = 16; bIdx < numButtons; bIdx++) {
          if (bIdx === 16) {
            // Button 16 on 19+ pads can be M1
            if (isButtonPressed(16)) extendedRightPaddle = true;
            if (isPrevPressed(16)) extendedPrevRightPaddle = true;
            continue;
          }
          if (bIdx % 2 === 1) {
            // 17, 19, 21... = M1 / M3 (Right side paddles -> Jump)
            if (isButtonPressed(bIdx)) extendedRightPaddle = true;
            if (isPrevPressed(bIdx)) extendedPrevRightPaddle = true;
          } else {
            // 18, 20, 22... = M2 / M4 (Left side paddles -> Sprint)
          }
        }
      }

      // Right Under-Paddle (M1) / Jump & Climb buttons:
      // Button 0 (A on Xbox / Cross on PS), plus extended M1 back paddles (buttons 16+).
      // NOTE: Burger / Menu / Start (Button 9) and D-pad Right (Button 15) are strictly excluded so they do NOT trigger jump!
      const rightPaddleButtonIndices = [0];
      const rightPaddleCurrent = isAnyButtonPressed(rightPaddleButtonIndices) || extendedRightPaddle;
      const rightPaddlePrev = isAnyButtonPrevPressed(rightPaddleButtonIndices) || extendedPrevRightPaddle;
      const rightPaddleJustPressed = rightPaddleCurrent && !rightPaddlePrev;

      // 1. Controller is connected but its character is NOT currently in the arena:
      // Pressing A (Xbox button 0 / Cross) or Right Under-Paddle adds their character back in!
      // If a touch-primary session already owns the character, never spawn a second character here.
      if (!slot.isActive || !char) {
        if (!this.isTouchPrimarySession && rightPaddleJustPressed && (!this.isGameRunning || this.isGameRunning())) {
          // Latch currently held join buttons (especially A / button 0) so the newly spawned character does NOT immediately jump
          latchAllCurrentlyPressedButtons();
          clearSlotGameplayOutputs();
          this.onGamepadJoin?.(i);
          continue;
        }
        slot.prevButtons = gp.buttons.map((_, bIdx) => isButtonPressed(bIdx, 0.3));
        slot.buttonValues = gp.buttons.map((_, bIdx) => (slot!.suppressedButtonsUntilRelease!.has(bIdx) ? 0 : getRawButtonValue(bIdx)));
        continue;
      }

      // 2. Controller is active in arena: process all inputs for char
      const lx = gp.axes[0] ?? 0;
      const ly = gp.axes[1] ?? 0;
      const rx = gp.axes[2] ?? 0;
      const ry = gp.axes[3] ?? 0;
      slot.prevButtons = slot.buttons ? [...slot.buttons] : [];
      slot.buttons = gp.buttons.map((_, bIdx) => isButtonPressed(bIdx, 0.3));
      slot.buttonValues = gp.buttons.map((_, bIdx) => (slot!.suppressedButtonsUntilRelease!.has(bIdx) ? 0 : getRawButtonValue(bIdx)));
      if (this.isGamepadCancelSuppressed?.(i)) {
        if (slot.buttons.length > 1) slot.buttons[1] = false;
        if (slot.buttonValues.length > 1) slot.buttonValues[1] = 0;
      }
      slot.aimStickVector = { x: rx, y: ry };
      const lMag = Math.hypot(lx, ly);
      const rMag = Math.hypot(rx, ry);

      if (lMag > deadzone || rMag > deadzone || slot.buttons.some((b) => b)) {
        this.activeInputDevice = "gamepad";
      }

      // Left Joystick for movement
      if (lMag > deadzone) {
        const normalizedMag = Math.min(1.0, (lMag - deadzone) / (1.0 - deadzone));
        slot.movementVector.x = (lx / lMag) * normalizedMag;
        slot.movementVector.y = (ly / lMag) * normalizedMag;
        slot.lastMovementInputAngle = Math.atan2(slot.movementVector.y, slot.movementVector.x);
        char.lastMovementInputAngle = slot.lastMovementInputAngle;
      } else {
        slot.movementVector.x = 0;
        slot.movementVector.y = 0;
      }

      // Right Joystick reading
      if (rMag > deadzone) {
        const normalizedMag = Math.min(1.0, (rMag - deadzone) / (1.0 - deadzone));
        slot.aimStickVector = {
          x: (rx / rMag) * normalizedMag,
          y: (ry / rMag) * normalizedMag,
        };
      } else {
        slot.aimStickVector = { x: 0, y: 0 };
      }

      // Initialize aimPos & aimOffset in front of the character on first active poll
      if (!slot.aimOffsetInitialized) {
        const facing = char.facingAngle ?? 0;
        slot.aimPos = {
          x: char.position.x + Math.cos(facing) * 3.0,
          y: char.position.y + Math.sin(facing) * 3.0,
        };
        this.clampWorldPosToView(slot.aimPos, this.getGamepadViewport(i), 10, arena);
        this.syncGamepadViewportPosFromWorldPos(i, slot.aimPos);
        slot.aimOffset = {
          x: slot.aimPos.x - char.position.x,
          y: slot.aimPos.y - char.position.y,
        };
        slot.lastPlayerAnchorPos = { x: char.position.x, y: char.position.y };
        slot.aimOffsetInitialized = true;
      }
      if (!slot.aimPos) {
        slot.aimPos = { x: char.position.x, y: char.position.y };
      }
      if (!slot.aimOffset) {
        slot.aimOffset = { x: 0, y: 0 };
      }

      // Keep aimPos anchored to player when Stick to Player is active, and bounded within visible view & arena
      if (slot.stickToPlayer && !slot.isTkControlActive) {
        this.syncGamepadStickToPlayer(i, char.position, this.getGamepadViewport(i), arena);
      } else {
        this.clampWorldPosToView(slot.aimPos, this.getGamepadViewport(i), 10, arena);
        if (!slot.aimViewportPos) {
          this.syncGamepadViewportPosFromWorldPos(i, slot.aimPos);
        }
      }

      slot.prevButtons = slot.buttons ? [...slot.buttons] : [];
    }

    if (this.gamepadConnected !== anyConnected) {
      this.gamepadConnected = anyConnected;
      const firstConnected = Array.from(this.gamepadSlots.values()).find((s) => s.connected);
      this.gamepadName = firstConnected ? firstConnected.id : "";
      this.onGamepadStatusChange?.(anyConnected, this.gamepadName);
    }
  }

  /**
   * Backward-compatible singleplayer gamepad poll adapter
   */
  public pollGamepad(
    character: Character,
    objects: GameObject[],
    arena: Arena
  ): void {
    const singleMap = new Map<string, { character: Character; slotIndex?: number }>();
    singleMap.set("gamepad-0", { character, slotIndex: 0 });
    this.pollGamepadSlots(singleMap, objects, arena);

    const slot0 = this.gamepadSlots.get(0);
    if (slot0 && slot0.connected) {
      this.isGamepadClimbHeld = slot0.isClimbHeld;
      this.isGamepadAiming = true;
      this.isGamepadAimActive = true;
      this.gamepadAimPos.x = slot0.aimPos.x;
      this.gamepadAimPos.y = slot0.aimPos.y;
      if (slot0.aimOffset) {
        this.gamepadAimOffset.x = slot0.aimOffset.x;
        this.gamepadAimOffset.y = slot0.aimOffset.y;
      }
    } else {
      this.isGamepadClimbHeld = false;
      this.isGamepadAiming = false;
      this.isGamepadAimActive = false;
    }
  }

  public handleInteractions(
    character: Character,
    arena: Arena,
    objects: GameObject[],
    devPanel?: DevPanel,
    getAllCharacters?: () => Character[]
  ): void {
    this.devPanel = devPanel;
    this.updateCanvasCursorClass();
    if (devPanel) {
      this.selectedCanvasEntity = devPanel.selectedEntity;
    }

    const findEntityAt = (x: number, y: number, tolerance = 0.35): GameObject | null => {
      const scale = arena.visualAltitudeScale ?? 0.5;
      // Check objects first (so objects on top or near player can be picked)
      for (let i = objects.length - 1; i >= 0; i--) {
        const obj = objects[i];
        const r = obj.hasCollider ? obj.colliderRadius : (obj.colliderModule?.radius ?? 0.32);
        // Check physical ground collider position
        const distGround = Math.hypot(obj.position.x - x, obj.position.y - y);
        // Check hovering visual position (if elevated above ground)
        const distHover = Math.hypot(obj.position.x - x, (obj.position.y - obj.position.z * scale) - y);
        const distHover1to1 = Math.hypot(obj.position.x - x, (obj.position.y - obj.position.z) - y);
        if (distGround <= r + tolerance || distHover <= r + tolerance || distHover1to1 <= r + tolerance) {
          return obj;
        }
      }
      // Check all active player characters (Player 1, Player 2, etc.)
      const chars = getAllCharacters ? getAllCharacters() : (character ? [character] : []);
      for (let i = chars.length - 1; i >= 0; i--) {
        const c = chars[i];
        const charR = c.hasCollider ? c.colliderRadius : 0.44;
        const distCharGround = Math.hypot(c.position.x - x, c.position.y - y);
        const distCharHover = Math.hypot(c.position.x - x, (c.position.y - c.position.z * scale) - y);
        const distCharHover1to1 = Math.hypot(c.position.x - x, (c.position.y - c.position.z) - y);
        if (distCharGround <= charR + tolerance || distCharHover <= charR + tolerance || distCharHover1to1 <= charR + tolerance) {
          return c;
        }
      }
      return null;
    };

    const applyWallDraw = (col: number, row: number) => {
      if (col < 0 || col >= arena.cols || row < 0 || row >= arena.rows) return;
      const changed = arena.setWallTile(col, row, true);
      if (changed) {
        const chars = getAllCharacters ? getAllCharacters() : (character ? [character] : []);
        const allEntities = [...chars, ...objects];
        arena.syncEntitiesWithWalls(allEntities);
        arena.currentPresetId = "custom";
        devPanel?.updateWallPresetUI();
      }
    };

    const applyWallErase = (col: number, row: number) => {
      if (col < 0 || col >= arena.cols || row < 0 || row >= arena.rows) return;
      if (arena.tileGrid[row][col] === 1) {
        arena.setWallTile(col, row, false);
        const chars = getAllCharacters ? getAllCharacters() : (character ? [character] : []);
        const allEntities = [...chars, ...objects];
        arena.syncEntitiesWithWalls(allEntities);
        arena.currentPresetId = "custom";
        devPanel?.updateWallPresetUI();
      }
    };

    this.onMouseDown = (x: number, y: number) => {
      if (devPanel?.isEditMode) {
        if (devPanel.editTool === "walls") {
          const col = Math.floor(x / arena.tileSize);
          const row = Math.floor(y / arena.tileSize);
          applyWallDraw(col, row);
          return;
        }

        const found = findEntityAt(x, y, 0.35);
        if (found) {
          this.selectedCanvasEntity = found;
          devPanel.setSelectedEntity(found);
          this.draggedEntity = found;
          this.dragOffset.x = found.position.x - x;
          this.dragOffset.y = found.position.y - y;
          this.canvas.style.cursor = "grabbing";
        } else {
          // Clicked empty ground: deselect in arena (corners go away), but preserve devPanel focus!
          this.selectedCanvasEntity = null;
          this.draggedEntity = null;
        }
      }
    };

    this.onRightMouseDown = (x: number, y: number) => {
      if (devPanel?.isEditMode && devPanel.editTool === "walls") {
        const col = Math.floor(x / arena.tileSize);
        const row = Math.floor(y / arena.tileSize);
        applyWallErase(col, row);
      }
    };

    // Hover & drag tracking in Edit Mode
    this.onMouseMove = (x: number, y: number) => {
      if (arena && arena.tileSize) {
        const col = Math.floor(x / arena.tileSize);
        const row = Math.floor(y / arena.tileSize);
        if (col >= 0 && col < arena.cols && row >= 0 && row < arena.rows) {
          this.hoverWallTile = { col, row };
        } else {
          this.hoverWallTile = null;
        }
      } else {
        this.hoverWallTile = null;
      }

      if (devPanel?.isEditMode) {
        if (devPanel.editTool === "walls") {
          this.hoverEntity = null;
          this.draggedEntity = null;
          this.canvas.style.cursor = "cell";
          if (this.isMouseDown && this.hoverWallTile) {
            applyWallDraw(this.hoverWallTile.col, this.hoverWallTile.row);
          } else if (this.isRightMouseDown && this.hoverWallTile) {
            applyWallErase(this.hoverWallTile.col, this.hoverWallTile.row);
          }
          return;
        }

        if (this.isMouseDown && this.draggedEntity) {
          // Drag object wherever the user moves the mouse
          const targetX = x + this.dragOffset.x;
          const targetY = y + this.dragOffset.y;
          const r = this.draggedEntity.hasCollider ? this.draggedEntity.colliderRadius : (this.draggedEntity.colliderModule?.radius ?? 0.32);
          this.draggedEntity.position.x = Math.max(r, Math.min(arena.width - r, targetX));
          this.draggedEntity.position.y = Math.max(r, Math.min(arena.height - r, targetY));

          // Zero out velocities so object stays put where dragged
          this.draggedEntity.velocity.x = 0;
          this.draggedEntity.velocity.y = 0;
          this.draggedEntity.verticalVelocity = 0;
          if (this.draggedEntity.rollModule) {
            this.draggedEntity.rollModule.angularVelocity.x = 0;
            this.draggedEntity.rollModule.angularVelocity.y = 0;
            this.draggedEntity.rollModule.angularVelocity.z = 0;
          }
          this.canvas.style.cursor = "grabbing";
        } else {
          const found = findEntityAt(x, y, 0.3);
          this.hoverEntity = found;
          this.canvas.style.cursor = found ? "grab" : "crosshair";
        }
      } else {
        this.hoverEntity = null;
        this.draggedEntity = null;
        if (!this.telekineticVirtualMouseActive && !this.lockedAimPos) {
          this.canvas.style.cursor = "crosshair";
        }
      }
    };

    this.onMouseUp = (_x: number, _y: number) => {
      if (this.draggedEntity) {
        arena.syncEntitiesWithWalls([this.draggedEntity]);
        this.draggedEntity = null;
      }
      if (devPanel?.isEditMode) {
        if (devPanel.editTool === "walls") {
          this.canvas.style.cursor = "cell";
        } else {
          const found = findEntityAt(this.mousePos.x, this.mousePos.y, 0.3);
          this.hoverEntity = found;
          this.canvas.style.cursor = found ? "grab" : "crosshair";
        }
      }
    };

    const getActiveKeyboardChar = (): Character | null => {
      if (getAllCharacters) {
        const chars = getAllCharacters();
        // Priority 1: explicitly marked with playerId === "keyboard"
        const kbChar = chars.find((c) => c.playerId === "keyboard");
        if (kbChar) return kbChar;
        // Priority 2: local character not assigned to a gamepad or marked as remote
        const localChar = chars.find((c) => !c.playerId?.startsWith("gamepad") && !c.playerId?.startsWith("remote"));
        if (localChar) return localChar;
        if (chars.length > 0) return chars[0];
      }
      return character;
    };

    this.onLaserWheelAdjust = (delta: number) => {
      const activeChar = getActiveKeyboardChar();
      if (activeChar && activeChar.laserModule) {
        activeChar.laserModule.adjustDamageRate(delta, activeChar.properties);
      }
    };

    this.handleClick = (clickX: number, clickY: number, e?: MouseEvent) => {
      const isCtrl = e?.ctrlKey || this.isKeyPressed("ControlLeft") || this.isKeyPressed("ControlRight");
      if (devPanel?.isEditMode) {
        if (isCtrl) {
          const found = findEntityAt(clickX, clickY, 0.4);
          if (found) {
            this.selectedCanvasEntity = found;
            devPanel.setSelectedEntity(found);
          }
        }
        return;
      }

      // In Play Mode, holding Control is for Laser Blast (firing/aiming) - do NOT select entity, grab, or throw!
      if (isCtrl) {
        return;
      }

      if (devPanel?.isEditMode) {
        // Handled in onMouseDown/onMouseMove
        return;
      }

      if (!this.isKeyboardActive) return;
      const activeChar = getActiveKeyboardChar();
      if (!activeChar) return;

      const isCombat = this.isCombatModifierActive(e);
      if (isCombat) {
        // Holding Combat Modifier (Alt / Ctrl / F) is reserved for combat:
        // - Combat Modifier + Left Click = Punch (handled on mousedown)
        // - Combat Modifier + Right Click = Laser Aim
        // - Combat Modifier + Right Click + Left Click = Laser Fire
        return;
      }

      // Play Mode: Direct actions (pickup, throw, eat) are evaluated via active ControlSchema in PlayerManager.
      // InputManager only tracks isMouseDown state for the schema arbiter.
    };

    // Right click is reserved for item throw lock (and wall erasing in edit mode)
    this.onRightClick = (_clickX: number, _clickY: number) => {
      // Intentionally empty: selection is now Ctrl + Left Click so Right Click does not accidentally change selection
    };

    // Actions (pickup, drop, throw, punch, jump) are strictly evaluated via ControlSchema in PlayerManager
    this.onKeyboardDrop = undefined;
    this.onKeyboardPickup = undefined;
    this.onDropAttempt = undefined;
  }
}
