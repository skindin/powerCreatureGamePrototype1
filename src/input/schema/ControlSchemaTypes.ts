import type { Vector2D } from "../../engine/GameObject.js";
import type { Character } from "../../character/Character.js";
import type { GameObject } from "../../engine/GameObject.js";
import type { Arena } from "../../engine/Arena.js";

let controlSchemaRevision = 1;
const controlSchemaRevisionListeners = new Set<() => void>();

export function getControlSchemaRevision(): number {
  return controlSchemaRevision;
}

export function bumpControlSchemaRevision(): number {
  controlSchemaRevision += 1;
  for (const cb of Array.from(controlSchemaRevisionListeners)) {
    try {
      cb();
    } catch { }
  }
  return controlSchemaRevision;
}

export function subscribeControlSchemaRevision(cb: () => void): () => void {
  controlSchemaRevisionListeners.add(cb);
  return () => {
    controlSchemaRevisionListeners.delete(cb);
  };
}

export type DeviceChannel = "keyboardMouse" | "gamepad" | "touch";

export type TriggerMode = "press" | "hold" | "release";

export interface InputTriggerBinding {
  device: "keyboard" | "mouse" | "gamepad" | "touch";
  code: string; // e.g. "KeyW", "MouseLeft", "MouseRight", "GamepadRT", "GamepadA", "TouchStick1"
  chordModifiers?: string[]; // e.g. ["AltLeft"], ["ShiftLeft"], ["GamepadLB"]
  mode: TriggerMode;
  holdThresholdMs?: number; // default ~200ms
}

export type LogicalOperator = "and" | "or";

export type ConditionType =
  | "group"
  | "always"
  | "holdingObject"
  | "holdingPlainObject"
  | "holdingObjectWithoutAbility"
  | "holdingEdible"
  | "holdingItemWithPrimaryAbility"
  | "emptyHanded"
  | "targetInReach"
  | "stagedActionIs"
  | "buttonHeld"
  | "tagHeld"
  | "tagPressed"
  | "tagReleased"
  | "grounded"
  | "climbing"
  | "grappling"
  | "grappledByOther"
  | "isAiming"
  | "isAimingTrajectory"
  | "isLaserAiming"
  | "customProperty";

export interface StageGroup {
  name: string;
  stages: string[];
}

export interface ConditionGate {
  type: ConditionType;
  param?: string; // e.g. "laser", "melee", property name, button code, or stage name
  stageGroup?: string; // stage set/group name when type === "stagedActionIs" (defaults to "default")
  negate?: boolean;
  op?: LogicalOperator; // Logical operator for nested group ("and" | "or", default "or")
  conditions?: ConditionGate[]; // Child conditions if type === "group"
}

export interface ActionInvocation {
  moduleId: string; // e.g. "locomotion", "throwPickup", "laser", "melee", "heldItem", "staging"
  intent: string;   // e.g. "jump", "releaseThrow", "fireLaser", "stageLaser"
  args?: Record<string, any>;
}

export interface InputTagBinding {
  id: string;
  name: string;
  trigger: InputTriggerBinding;
}

export interface ActionStatement {
  type: "action";
  action: ActionInvocation;
}

export interface NestedThreadStatement {
  type: "nestedThread";
  threadId: string;
  rules: ControlRule[];
}

export type RuleStatement = ActionStatement | NestedThreadStatement;

export interface ControlRule {
  id: string;
  name?: string;
  enabled?: boolean;
  priority?: number; // Higher numbers evaluated first
  threadId?: string; // Grouping ID for cascading IF / ELSE IF / ELSE thread
  tagId?: string;    // Reference to an InputTagBinding.id (legacy)
  trigger: InputTriggerBinding;
  conditionOp?: LogicalOperator; // Logical operator for rule conditions ("and" | "or", default "and")
  conditions?: ConditionGate[]; // Multiple conditions
  condition?: ConditionGate;    // Single condition (for backwards compatibility)
  body?: RuleStatement[];       // Ordered sequence of actions and nested IF threads in THEN block
  actions?: ActionInvocation[]; // Multiple result functions executed (legacy / flat)
  action?: ActionInvocation;    // Single action (for backwards compatibility)
  children?: ControlRule[];     // Nested conditional threads/cascade inside this rule's THEN block (legacy / flat)
}

export type LocomotionParadigm = "directVector" | "forwardFacingDrive" | "cursorSteer";
export type AimingParadigm = "faceMouseCursor" | "twinStickAim" | "faceMovement";

export type ValuedInputSource =
  | "none"
  | "mouseDragY"
  | "mouseDragX"
  | "mouseWheel"
  | "mousePositionWorld"
  | "gamepadRightStickY"
  | "gamepadRightStick"
  | "gamepadLeftStick";

export type ClaimPolicy = "requireCleanPress" | "allowContinuousHold" | "exclusiveClaim";

export interface LocomotionChannelConfig {
  mode: "directVector" | "forwardFacingDrive" | "facingRelativeStrafe";
  upKeys: string[];       // e.g. ["KeyW", "ArrowUp"]
  downKeys: string[];     // e.g. ["KeyS", "ArrowDown"]
  leftKeys: string[];     // e.g. ["KeyA", "ArrowLeft"]
  rightKeys: string[];    // e.g. ["KeyD", "ArrowRight"]
  forwardKey?: string;    // for forwardFacingDrive (e.g. "MouseRight" or "KeyW")
  sprintKey: string;      // default "ShiftLeft"
  sprintMode: "hold" | "toggle";
  jumpKey: string;        // default "Space"
}

export interface AimingChannelConfig {
  mode: AimingParadigm;
  rawMouseDragEnabled?: boolean;
}

export interface InteractionChannelConfig {
  enabled: boolean;
  trigger: InputTriggerBinding;          // default LMB
  claimPolicy: ClaimPolicy;              // default "requireCleanPress"
  allowSwapWhenHolding: boolean;         // default true
}

export interface ThrowChannelConfig {
  enabled: boolean;
  aimTrigger: InputTriggerBinding;       // default RMB (hold)
  fireTrigger: InputTriggerBinding;      // default LMB (press)
  fireOnReleaseAim?: boolean;            // default false (LMB fires; if true, releasing RMB fires)
  arcModulationSource: ValuedInputSource; // default "mouseDragY"
  arcDragHoldThresholdMs: number;        // default 200ms
  claimPolicy: ClaimPolicy;              // default "requireCleanPress"
}

export interface ConsumeChannelConfig {
  enabled: boolean;
  trigger: InputTriggerBinding;          // default KeyE
  claimPolicy: ClaimPolicy;              // default "requireCleanPress"
}

export interface MeleeChannelConfig {
  enabled: boolean;
  trigger: InputTriggerBinding;          // default KeyF
  claimPolicy: ClaimPolicy;              // default "requireCleanPress"
}

export interface LaserChannelConfig {
  enabled: boolean;
  aimTrigger: InputTriggerBinding;       // default Alt + RMB
  fireTrigger: InputTriggerBinding;      // default LMB
  powerModulationSource: ValuedInputSource; // default "mouseWheel"
}

export interface PrebuiltControlChannels {
  locomotion: LocomotionChannelConfig;
  aiming: AimingChannelConfig;
  interaction: InteractionChannelConfig;
  throw: ThrowChannelConfig;
  consume: ConsumeChannelConfig;
  melee: MeleeChannelConfig;
  laser: LaserChannelConfig;
}

// --- Modular Input Pipeline System (Source -> Processor -> Target Socket) ---

export type ModuleTargetSocket =
  | "locomotion.moveVector"
  | "locomotion.forwardThrust"
  | "locomotion.reverseThrust"
  | "locomotion.strafeLeft"
  | "locomotion.strafeRight"
  | "locomotion.sprint"
  | "locomotion.jump"
  | "character.facing"
  | "throw.aim"
  | "throw.arcHeight"
  | "throw.chargeBow"
  | "throw.chargeArc"
  | "throw.quickOptimal"
  | "throw.quickWallClear"
  | "throw.aimWallClear"
  | "throw.fire"
  | "consume.bite"
  | "pickup.grab"
  | "pickup.drop"
  | "pickup.swap"
  | "melee.punch"
  | "vomit.expel"
  | "laser.aim"
  | "laser.fire"
  | "laser.power";

export type BindingCondition =
  | "none"
  | "emptyHanded"
  | "holdingItem"
  | "holdingConsumable"
  | "holdingThrowable"
  | "targetInReach"
  | "targetNotInReach"
  | "isGrounded"
  | "isClimbing";

export type RawInputSource =
  | {
    type: "button";
    device: "keyboard" | "mouse" | "gamepad";
    code: string;
    chordModifiers?: string[];
    additionalCodes?: string[];
  }
  | {
    type: "1d_scalar";
    source: "mouseDeltaY" | "mouseDeltaX" | "mouseWheel" | "gamepadTriggerR" | "gamepadTriggerL";
  }
  | {
    type: "2d_vector";
    source: "mouseWorldPos" | "mouseScreenPos" | "gamepadLeftStick" | "gamepadRightStick";
  }
  | {
    type: "composite_4key";
    upKey: string;
    downKey: string;
    leftKey: string;
    rightKey: string;
  };

export interface ButtonProcessorConfig {
  type: "button";
  triggerMode: "down" | "hold" | "up" | "timedHold";
  holdThresholdMs?: number;
  requireCleanPress?: boolean;
  claimOnFire?: boolean;
}

export interface ScalarProcessorConfig {
  type: "1d_scalar";
  mode: "delta" | "accumulator";
  sensitivity?: number;
  clampMin?: number;
  clampMax?: number;
  initialValue?: number;
  gateButton?: {
    code: string;
    device?: "keyboard" | "mouse";
    mode?: "hold" | "down";
  };
  autoCursorLock?: boolean; // locks game cursor & hides/locks OS cursor when gate is active
}

export interface VectorProcessorConfig {
  type: "2d_vector";
  mode: "direct" | "facingRelative" | "normalize";
}

export interface FacingProcessorConfig {
  type: "facing";
  mode: "fromMousePos" | "fromMovement";
}

export type ProcessorConfig =
  | ButtonProcessorConfig
  | ScalarProcessorConfig
  | VectorProcessorConfig
  | FacingProcessorConfig;

export interface InputPipelineBinding {
  id: string;
  name?: string;
  enabled: boolean;
  condition?: BindingCondition;
  gateButtons?: string[]; // Array of button/key codes that must be held for this binding to be active
  source: RawInputSource;
  processor: ProcessorConfig;
  target: ModuleTargetSocket;
}

export type ControllerAimInputMode = "rawVector" | "cursor";
export type ControllerAimModeOverride = "inherit" | "cursor" | "rawVector";
export type StickCursorAnchorMode = "screen" | "player" | "world";

export interface StickCursorPreset {
  id: string;
  name: string;
  controlMode?: "freeCursor" | "aroundCharacter";
  cursorSpeed?: number;          // Optional override in world units/sec (0 or undefined = inherit Cursor Control block base speed)
  maxDistance?: number;          // 0 = full viewport/arena; > 0 clamps radius from character
  lockDistanceToMax?: boolean;   // For aroundCharacter mode
  anchorMode?: StickCursorAnchorMode; // "screen" (stick to screen), "player" (stick to player relative offset), or "world" (stick to global position when stick is idle)
  dynamicWorldDrag?: boolean;    // When anchorMode is "world", drag the cursor behind the character at its current distance; moving the stick updates the drag distance
  followCharacter?: boolean;     // Shift cursor with character movement in freeCursor mode
  speedBoostEnabled?: boolean;   // Whether a cursor speed multiplier applies (past speedBoostThreshold)
  speedBoostThreshold?: number;  // Minimum stick deflection (0.0 - 0.98) for multiplier (0.0 = always active)
  speedBoostMultiplier?: number; // Cursor speed multiplier (0.1 - 5.0)
  minCursorSpeed?: number;       // Minimum effective cursor speed floor in world units/sec (default 0)
  showBoostCircle?: boolean;     // Show threshold boost ring around cursor
}

export type RawVectorClampSource =
  | "fixed"
  | "grabReach"
  | "pickupReach"
  | "grappleReach"
  | "telekinesisReach"
  | "meleeReach"
  | "telepunchRange"
  | "property";

export interface RawVectorPreset {
  id: string;
  name: string;
  mappingMode?: "warpedViewport" | "circle"; // Default "warpedViewport"
  clampMaxDistance?: boolean;    // Clamp aim point within maxDistance from character/origin
  maxDistance?: number;          // Clamp radius in world units (when clampMaxDistance is true or mappingMode is "circle"; also fallback for dynamic sources)
  maxDistanceSource?: RawVectorClampSource; // Default "fixed"; dynamically binds max distance to a character reach/range or entity property
  maxDistancePropertyKey?: string;          // Property key in char.properties when maxDistanceSource === "property"
  maxDistanceMultiplier?: number;           // Optional multiplier applied to dynamic clamp source (default 1.0)
  minDistance?: number;          // Optional minimum distance when deflected (default 0)
  responseCurve?: number;        // Stick deflection exponent (default 1.0 = linear)
}

export type InputSlotStageMode = "switch" | "toggle" | "oneShot";

export interface BlockInputSlot {
  code?: string | null;         // Primary button/key code (e.g. "KeyF", "MouseLeft"), or null/undefined if unassigned
  gateButtons?: string[];       // Extra buttons that must be held down (chords / modifiers)
  requireCleanPress?: boolean;  // Whether this input requires a clean press per action (releasing before triggering again)
  showInLegend?: boolean;       // Whether to show this input in the dynamic HUD control legend (defaults true when bound, always hidden when unset)
  inputMode?: "direct" | "staged"; // "direct" (default) triggers immediately; "staged" requires arming stageCode first
  stageCode?: string | null;       // Button/key pressed once to enter/arm this staged mode (e.g. "Digit1", "Digit2")
  stageGroup?: string;             // Mutual-exclusion group name (defaults to "default")
  stageMode?: InputSlotStageMode;  // "switch" (radio hotbar), "toggle" (re-press disarms), or "oneShot" (disarms on release)
  stageDefault?: boolean;          // When true, starts active automatically on spawn or when active stage becomes unavailable
  stageLabel?: string;             // Optional friendly label for this staged mode
  stageIndex?: number | null;      // Optional integer slot number (e.g. 1, 2, 3) for mouse-wheel cycling across stages
  stageInScrollWheel?: boolean;    // Whether mouse wheel cycling can visit this staged slot (defaults to true)
}

/**
 * Returns the canonical stage ID for a staged BlockInputSlot (integer `#N` when stageIndex is set,
 * otherwise `stageCode`), or `null` when the slot is direct or has neither stageIndex nor stageCode.
 */
export function getSlotStageId(slot?: BlockInputSlot | null): string | null {
  if (!slot || slot.inputMode !== "staged") return null;
  if (typeof slot.stageIndex === "number" && Number.isFinite(slot.stageIndex)) {
    return `#${Math.trunc(slot.stageIndex)}`;
  }
  if (slot.stageCode && slot.stageCode.trim()) {
    return slot.stageCode.trim();
  }
  return null;
}

export interface ControlBlockBase {
  id: string;
  name?: string;
  enabled: boolean;
  /** Prefab ID (e.g. "prefab_player") whose schema supplies the parent module of the same type & device channel. */
  inheritFromPrefabId?: string | null;
  /** Top-level field keys overridden locally on this module; un-overridden fields inherit live from parent. */
  overriddenFields?: string[];
  /** Per-control-variable visibility toggles for non-slot inputs (moveKeys, mouse, scroll, joysticks, triggerPullForce, etc.). */
  legendVisibility?: Record<string, boolean>;
}

export interface WalkSprintControlBlock extends ControlBlockBase {
  type: "walkSprint" | "locomotion"; // "walkSprint" (preferred) or legacy "locomotion"
  mode?: "wasd" | "analogStick" | "walkToMouse" | "stickDirectionDriveButton"; // "wasd" (8-way WASD/D-Pad buttons), "analogStick" (direct left stick move), "walkToMouse" (drive toward cursor), or "stickDirectionDriveButton" (point joystick, hold button to drive)
  moveKeys?: {
    upKey?: string | null;
    downKey?: string | null;
    leftKey?: string | null;
    rightKey?: string | null;
    requireCleanPress?: boolean;
  };
  forwardTrigger?: BlockInputSlot; // for walkToMouse or stickDirectionDriveButton mode (e.g. MouseRight, KeyW, GamepadRT)
  reverseKey?: string | null;      // optional reverse/back-pedal key in walkToMouse mode
  strafeLeftKey?: string | null;   // optional strafe left key in walkToMouse mode
  strafeRightKey?: string | null;  // optional strafe right key in walkToMouse mode
  cursorSteerTrigger?: BlockInputSlot; // optional modifier button/trigger that redirects left stick to steer the aim cursor
  cursorSteerMode?: "whenHoldingButton" | "toggleButton" | "cursorWhenIdle" | "whenAiming" | "never"; // how left-stick cursor steering is triggered
  rawDirectionWhileWalking?: boolean; // When cursor mode is toggled on, holding forward switch switches to raw direction while walking; releasing returns to cursor
  stickCursorInFront?: boolean; // When exiting/outside cursor mode, stick cursor in front of character with distance dictated by joystick magnitude
  lockCursorDistanceToMax?: boolean; // When sticking cursor in front, lock cursor distance to cursorMaxDistance instead of varying with stick magnitude
  cursorMaxDistance?: number;   // Maximum clamp distance for cursor in front of character
  cursorMinDistance?: number;   // Minimum distance for cursor in front of character
  sprint?: BlockInputSlot & {
    mode?: "hold" | "toggle";
  };
  doubleTapDirectionToSprint?: boolean; // When true, double-tapping any directional move key triggers sprint until movement stops
  doubleTapSprintWindowMs?: number;     // Max time window (ms) between taps to trigger double-tap sprint (default 280)
  brake?: BlockInputSlot; // Dedicated brake key/button for rolling creatures
  jump?: BlockInputSlot; // Legacy fallback if jump is embedded in this block
  touchMoveVectorCode?: string | null; // Mobile touch 2D vector source (e.g. "Touch:move_stick:ringVec:ring_walk")
}

export interface RollMovementControlBlock extends ControlBlockBase {
  type: "rollMovement";
  mode?: "wasd" | "analogStick" | "walkToMouse" | "stickDirectionDriveButton" | "inheritLocomotion";
  moveKeys?: {
    upKey?: string | null;
    downKey?: string | null;
    leftKey?: string | null;
    rightKey?: string | null;
    requireCleanPress?: boolean;
  };
  forwardTrigger?: BlockInputSlot;
  reverseKey?: string | null;
  strafeLeftKey?: string | null;
  strafeRightKey?: string | null;
  enableAnalogTriggerHighAccel?: boolean; // In stickDirectionDriveButton mode: pull analog trigger past threshold for high accel (sprint)
  triggerHighAccelThreshold?: number; // Threshold [0.15..0.95] above which analog trigger uses high accel (default 0.5)
  showTriggerMeter?: boolean; // In stickDirectionDriveButton mode: show vertical trigger-pull throttle bar HUD (default true)
  showRollTrajectory?: boolean; // Show forward trajectory preview for rolling ball stopping at walls & objects (default false)
  accelerateInCurrentDirectionWhenStickIdle?: boolean; // In stickDirectionDriveButton mode: pulling trigger with neutral stick follows current velocity (including after wall bounces)
  accelerateInMotionTrigger?: BlockInputSlot; // Key/button (default KeyR on keyboard) that accelerates in current movement direction
  doubleTapAccelerateInMotionToSprint?: boolean; // Double-press & hold accelerateInMotionTrigger to use high acceleration in current direction
  cursorSteerTrigger?: BlockInputSlot;
  cursorSteerMode?: "whenHoldingButton" | "toggleButton" | "cursorWhenIdle" | "whenAiming" | "never";
  rawDirectionWhileWalking?: boolean;
  stickCursorInFront?: boolean;
  lockCursorDistanceToMax?: boolean;
  cursorMaxDistance?: number;
  cursorMinDistance?: number;
  sprint?: BlockInputSlot & {
    mode?: "hold" | "toggle";
  };
  doubleTapDirectionToSprint?: boolean; // When true, double-tapping any directional move key triggers fast roll / sprint until movement stops
  doubleTapSprintWindowMs?: number;     // Max time window (ms) between taps to trigger double-tap sprint (default 280)
  brake?: BlockInputSlot; // Dedicated brake key/button for rolling creatures (e.g. Space / Gamepad LT)
  additionalBrake?: BlockInputSlot; // Optional secondary brake input (e.g. pull-down switch notch alongside brake button)
  autoWalkOnFullBrakeStop?: boolean; // Default true: automatically enter Walk mode when braking stops spin completely
  faceRollDirection?: boolean; // Default true: automatically face roll movement direction
  reenterRollOnAccelerateTrigger?: boolean; // When in Walk stance with enough roll energy, pressing roll accelerate trigger (forwardTrigger / accelerateInMotionTrigger) toggles Roll mode back on
  reenterRollOnAccelerateTriggerAtEmptyEnergy?: boolean; // Default true: allow a fresh accelerate trigger press after switching to Walk mode to re-enter Roll mode even when roll energy is empty
  reenterRollOnDoubleTapDirection?: boolean; // When in Walk stance with enough roll energy, double-tapping a directional movement key toggles Roll mode back on
  touchMoveVectorCode?: string | null;
}

// Backward compatibility alias
export type LocomotionControlBlock = WalkSprintControlBlock;

export interface JumpControlBlock extends ControlBlockBase {
  type: "jump";
  jump?: BlockInputSlot;
  jumpTrigger?: BlockInputSlot; // Alias for jump slot
  descendTrigger?: BlockInputSlot; // Optional hold slot to descend/glide when flying
  flightToggleTrigger?: BlockInputSlot; // Optional press slot to toggle FlightModule on/off
  requireCleanPress?: boolean;  // When false (default), holding button continuously auto-jumps on touching ground
}

export interface MeleeControlBlock extends ControlBlockBase {
  type: "melee";
  punch?: BlockInputSlot;
  punchInMovementDirection?: boolean; // When true, strikes in the character's latest movement direction instead of toward cursor
  holdToRepeat?: boolean; // When true, holding the melee button automatically repeats attacks as soon as the cooldown finishes (default false)
  aimInputModeOverride?: ControllerAimModeOverride;
  cursorPresetId?: string;
  rawVectorPresetId?: string;
  touchAimVectorCode?: string | null;
}

export interface TelepunchControlBlock extends ControlBlockBase {
  type: "telepunch";
  trigger?: BlockInputSlot;
  punchInMovementDirection?: boolean;
  aimInputModeOverride?: ControllerAimModeOverride;
  cursorPresetId?: string;
  rawVectorPresetId?: string;
  touchAimVectorCode?: string | null;
}

export interface SlamControlBlock extends ControlBlockBase {
  type: "slam";
  slamTrigger?: BlockInputSlot;
}

export interface VomitControlBlock extends ControlBlockBase {
  type: "vomit";
  mode?: ThrowBlockMode | "depositInMouth"; // Defaults to "depositInMouth"
  /** Button held to form a throw-up ball in the character's mouth and continuously deposit energy & size into it */
  depositTrigger?: BlockInputSlot;
  /** Button held to rapidly create barf balls up to the remembered size and throw them continuously using the active throwing aim mode */
  autoBarfTrigger?: BlockInputSlot;
  /** When true, holding Item Interaction's Drop button together with Throw Up suppresses premature drop and automatically drops the barf ball once it reaches full size */
  autoDropAtFullSizeOnDropHold?: boolean;
  /**
   * Arc / launch preference:
   * - "lowestEnergy": gentle optimal lob to 2D target coordinate
   * - "shortestFastest": flattest/hardest unobstructed throw affordable to 2D target coordinate
   * - "horizontalDirection": shoots perfectly horizontal (vz = 0) in aimed direction only (no 2D target coordinate)
   */
  arcStrategy?: "lowestEnergy" | "shortestFastest" | "horizontalDirection";
  /** When true, holding the fire/charge trigger simultaneously charges up barf ball size & mass up to maxBallEnergy */
  chargeBallSize?: boolean;
  /** Rate at which barf ball energy/size increases while holding charge (Joules per second, e.g. 4500 J/s) */
  sizeChargeRate?: number;
  /** Legacy fallback duration (seconds) to reach full charge if sizeChargeRate is unset */
  sizeChargeDurationSec?: number;
  chargeTrigger?: BlockInputSlot; // For holdAndRelease, chargeAndRelease, and triggerPullForce
  aimTrigger?: BlockInputSlot;    // For aimAndFire and aimWallClear
  fireTrigger?: BlockInputSlot;   // For aimAndFire
  quickTrigger?: BlockInputSlot;  // For quickOptimal and quickWallClear
  cancelTrigger?: BlockInputSlot; // Optional button to cancel active trajectory preview/charging
  triggerMargin?: number;         // Deadzone margin (default 0.15) before analog trigger increases force
  arcModulation?: {
    source?: "mouseDeltaY" | "mouseWheel" | "none";
    autoCursorLock?: boolean;
    sensitivity?: number;
  };
  enableProximityCancel?: boolean; // Optional toggle to cancel when cursor is near character
  cancelRadius?: number;           // Optional radius within which aiming cancels the throw up
  aimInputModeOverride?: ControllerAimModeOverride;
  cursorPresetId?: string;
  rawVectorPresetId?: string;
  touchAimVectorCode?: string | null;
}

export interface LaserControlBlock extends ControlBlockBase {
  type: "laser";
  aimTrigger?: BlockInputSlot;
  aimMode?: "mouseWorldPos" | "mouseScreenPos" | "rawDirection";
  fireTrigger?: BlockInputSlot & {
    autoFireWhenAiming?: boolean;
  };
  powerLevel?: {
    source?: "mouseWheel" | "mouseDeltaY" | "none";
    sensitivity?: number;
  };
  aimInputModeOverride?: ControllerAimModeOverride;
  lockAimDirectionWhileAiming?: boolean; // Controller Raw Vector mode: keep last Right Stick aim direction when stick is released until Aim button is released (default true)
  cursorPresetId?: string;
  rawVectorPresetId?: string;
  touchAimVectorCode?: string | null;
}

export type ThrowBlockMode =
  | "chargeAndRelease" // Bow style: hold to build power/trajectory, release to throw
  | "holdAndRelease"   // Hold button to preview lowest energy trajectory without charging, release to fire
  | "aimAndFire"       // Manual preview: aim button previews arc, fire button launches
  | "quickOptimal"     // Flattest optimal trajectory on click
  | "quickWallClear"   // Lowest energy wall-clearing trajectory on click
  | "aimWallClear"     // Aim lowest energy wall-clearing trajectory, release to fire
  | "triggerPullForce"; // Analog trigger depth scales force/arc height, release fires

export interface ThrowControlBlock extends ControlBlockBase {
  type: "throw";
  mode: ThrowBlockMode;
  /** Optional button to toggle between Precise Throw (targeted lob) and Power Throw (horizontal fastball) */
  throwStyleToggleTrigger?: BlockInputSlot;
  /** Default throw style on spawn/start ("precise" or "power") */
  defaultThrowStyle?: "precise" | "power";
  /** Power Throw force mode: instant max affordable force or hold-to-charge up to max force */
  powerThrowMode?: "maxForce" | "chargeToMax";
  /** Power Throw charge speed in %/second (e.g. 150 = reaches 100% in ~0.67s) when powerThrowMode is "chargeToMax" */
  powerThrowChargeSpeed?: number;
  chargeTrigger?: BlockInputSlot; // For chargeAndRelease, holdAndRelease, and triggerPullForce
  aimTrigger?: BlockInputSlot;    // For aimAndFire and aimWallClear
  fireTrigger?: BlockInputSlot;   // For aimAndFire
  quickTrigger?: BlockInputSlot;  // For quickOptimal and quickWallClear
  cancelTrigger?: BlockInputSlot; // Optional button to cancel active throw trajectory preview/charging
  throwOverrideTrigger?: BlockInputSlot; // Optional button required to override weapon firing and throw held gun
  latchThrowOverride?: boolean; // When true, holding throwOverrideTrigger + pressing throw latches gun-throw mode so releasing the modifier keeps aiming until throw is released or canceled
  triggerMargin?: number;         // Deadzone margin (default 0.15) before analog trigger increases force
  arcModulation?: {
    source?: "mouseDeltaY" | "mouseWheel" | "none";
    autoCursorLock?: boolean;
    sensitivity?: number;
  };
  enableProximityCancel?: boolean;
  cancelRadius?: number; // Distance in tiles/world units to cancel throw (default: 1.5)
  aimInputModeOverride?: ControllerAimModeOverride;
  cursorPresetId?: string;
  rawVectorPresetId?: string;
  powerThrowAimInputModeOverride?: ControllerAimModeOverride;
  powerThrowCursorPresetId?: string;
  powerThrowRawVectorPresetId?: string;
  shoveAimInputModeOverride?: ControllerAimModeOverride;
  shoveCursorPresetId?: string;
  shoveRawVectorPresetId?: string;
  rawVectorReleaseTrigger?: "throwButton" | "stickRelease"; // Controller Raw Vector mode only: release throw button (default) vs throw button stages aim & stick release launches
  lockAimDirectionWhileAiming?: boolean; // Controller Raw Vector mode: keep last Right Stick throw aim direction once stick is pushed until throw is released/canceled (default true)
  touchAimVectorCode?: string | null;
}

export interface ItemInteractionControlBlock extends ControlBlockBase {
  type: "itemInteraction";
  pickup?: BlockInputSlot;
  drop?: BlockInputSlot;
  swap?: BlockInputSlot;
  consume?: BlockInputSlot & {
    mode?: "hold" | "toggle";
  };
  consumeMode?: "hold" | "toggle";           // "toggle" by default (Tap toggles on/off; Hold continues & stops on release when consumeHoldContinue !== false); "hold" is pure hold-to-eat
  consumeHoldContinue?: boolean;             // Default true (in toggle mode): holding >= consumeHoldThresholdMs continues eating and stops on release; quick tap toggles on/off
  consumeHoldThresholdMs?: number;           // Default 220 (ms): press duration >= threshold counts as a hold; shorter counts as a quick tap
  consumeChainPickupOnHold?: boolean;        // Default true: while holding the eat button to eat, automatically pick up & eat the next selected food
  consumeToggleStopWhenFull?: boolean;       // Default true: in toggle mode, pause eating once full and auto-resume if energy drops while toggled on; holding Eat still eats even when full
  fireWeapon?: BlockInputSlot;               // Button/Trigger to fire held weapon / gun
  swapRequiresHolding?: boolean;             // Default false
  triggerPickupWhenEmptyHanded?: boolean;    // Default false: if swap or secondary is pressed when empty-handed, triggers pickup
  additionalPickup?: BlockInputSlot;         // Optional extra button that triggers pickup when emptyhanded
  /** @deprecated Merged into `consume`. Kept optional for backward compatibility with older saved schemas. */
  pickupAndConsume?: BlockInputSlot;
  pickupAndConsumeWhenEmpty?: boolean;       // Default true: allow Eat button to grab + eat in-reach consumables when empty-handed
  pickupAndConsumeSwapNonFood?: boolean;     // Default false: if holding a non-food item when pressing/holding Eat with food in reach, swap/drop the non-food item and eat the food
  aimInputModeOverride?: ControllerAimModeOverride;
  cursorPresetId?: string;
  rawVectorPresetId?: string;
  gunAimInputModeOverride?: ControllerAimModeOverride;
  gunCursorPresetId?: string;
  gunRawVectorPresetId?: string;
  lockGunAimDirectionWhileFiring?: boolean; // Controller Raw Vector mode: while holding Fire, aim in movement direction until Right Stick is pushed, then keep most recent Right Stick direction until Fire is released (default true)
  touchGunAimVectorCode?: string | null;
  touchGrabAimVectorCode?: string | null;
  touchConsumeAimVectorCode?: string | null;
}

export interface FacingControlBlock extends ControlBlockBase {
  type: "facing";
  mode: "mouseWorldPos" | "fromMovement";
  aimInputModeOverride?: ControllerAimModeOverride;
  cursorPresetId?: string;
  rawVectorPresetId?: string;
  touchAimVectorCode?: string | null;
}

export interface CursorControlBlock extends ControlBlockBase {
  type: "cursor";
  stick?: "rightStick" | "leftStick" | "none"; // Default "rightStick"
  controlMode?: "freeCursor" | "aroundCharacter"; // "freeCursor": velocity-driven cursor across arena; "aroundCharacter": radial offset around character
  activationMode?: "always" | "whenHoldingButton" | "toggleButton" | "whenAiming" | "whenTelekinesis" | "cursorWhenIdle" | "never"; // Default "always"
  defaultAimMode?: ControllerAimInputMode; // Default "rawVector": controller starts in raw vector mode vs cursor mode
  modeToggleTrigger?: BlockInputSlot; // Trigger that manually toggles between cursor mode and raw vector mode (Default: GamepadRS)
  activationTrigger?: BlockInputSlot; // Optional trigger for "whenHoldingButton" or "toggleButton"
  recenterTrigger?: BlockInputSlot;   // Optional trigger to snap cursor back in front of character (e.g. GamepadRS)
  cursorSpeed?: number;        // World units/sec in freeCursor mode (default 17)
  mouseSensitivity?: number;   // Mouse movement multiplier on Keyboard & Mouse when virtual cursor is active (default 1.0)
  maxDistance?: number;        // Optional clamp radius around character (0 = full arena in freeCursor; default 6.0 in aroundCharacter)
  lockDistanceToMax?: boolean; // In aroundCharacter mode, lock cursor distance to maxDistance instead of scaling with stick deflection
  anchorMode?: StickCursorAnchorMode; // "screen" (default, stick to screen), "player" (stick to player relative offset), or "world" (stick to global position when stick is idle)
  dynamicWorldDrag?: boolean;  // When anchorMode is "world", drag the cursor behind the character at its current distance; moving the stick updates the drag distance
  followCharacter?: boolean;   // In freeCursor mode, shift cursor with character displacement (default false; cursor stays fixed in world space)
  speedBoostEnabled?: boolean;   // Default true: multiply cursor speed when stick deflection exceeds speedBoostThreshold
  speedBoostThreshold?: number;  // Stick magnitude threshold (0.15-0.98, default 0.8) where cursor exits boost circle and speeds up
  speedBoostMultiplier?: number; // Speed multiplier when boosted (default 2.0)
  showBoostCircle?: boolean;     // Default true: draw offset threshold circle around cursor while stick is pushed
  requireStickRecenterOnCursorSwitch?: boolean; // Default true: ignore cursor stick movement after switching from rawVector until stick drops <= stickRecenterThreshold
  stickRecenterThreshold?: number;              // Default 0.15: max normalized stick magnitude required to unlock cursor movement
  cursorPresets?: StickCursorPreset[];
  rawVectorPresets?: RawVectorPreset[];
  touchCursorInputCode?: string | null;
}

export interface LocomotionStanceControlBlock extends ControlBlockBase {
  type: "locomotionStance";
  cycleTrigger?: BlockInputSlot; // e.g. "KeyC", "GamepadLB" (press to cycle to next available mode)
  walkTrigger?: BlockInputSlot;  // direct switch to walk (e.g. "Digit1")
  rollTrigger?: BlockInputSlot;  // direct switch to roll (e.g. "Digit2")
  flyTrigger?: BlockInputSlot;   // direct switch to fly (e.g. "Digit3")
  holdToShiftMode?: "walk" | "roll" | "fly" | "none"; // optional hold trigger: holds button to temporarily enter mode
  shiftTrigger?: BlockInputSlot;
  availableModes?: ("walk" | "roll" | "fly")[]; // default ["walk", "roll"]
}

export type StanceGateMode = "walk" | "roll" | "fly";

export type StanceGateTargetBlockType =
  | "melee"
  | "telepunch"
  | "slam"
  | "laser"
  | "throw"
  | "itemInteraction"
  | "jump"
  | "vomit"
  | "grapple"
  | "telekinesis"
  | "flight"
  | "walkSprint"
  | "rollMovement";

export interface StanceAbilityGateControlBlock extends ControlBlockBase {
  type: "stanceAbilityGate";
  /** Locomotion stances during which `disabledBlockTypes` are suppressed (e.g. ["roll"]). */
  whenStances: StanceGateMode[];
  /** Control module types disabled while the character is in any of `whenStances` (e.g. ["melee"]). */
  disabledBlockTypes: StanceGateTargetBlockType[];
}

/**
 * Computes the set of ControlBlock `type`s suppressed by active `stanceAbilityGate`
 * control modules for the given locomotion stance (`"walk" | "roll" | "fly"`).
 */
export function getStanceDisabledBlockTypes(
  blocks: ControlBlock[] | undefined | null,
  activeStance: StanceGateMode | undefined | null
): Set<string> {
  const disabled = new Set<string>();
  if (!blocks || blocks.length === 0) return disabled;
  const stance: StanceGateMode = activeStance || "walk";
  for (const blk of blocks) {
    if (!blk || blk.enabled === false || blk.type !== "stanceAbilityGate") continue;
    const gate = blk as StanceAbilityGateControlBlock;
    const stances = Array.isArray(gate.whenStances) ? gate.whenStances : [];
    if (!stances.includes(stance)) continue;
    for (const target of gate.disabledBlockTypes || []) {
      disabled.add(target);
      if (target === "walkSprint") disabled.add("locomotion");
    }
  }
  return disabled;
}

export interface FlightControlBlock extends ControlBlockBase {
  type: "flight";
  mode?: "wasd" | "walkToMouse" | "analogStick" | "stickDirectionDriveButton" | "inheritLocomotion";
  moveKeys?: {
    upKey?: string | null;
    downKey?: string | null;
    leftKey?: string | null;
    rightKey?: string | null;
    requireCleanPress?: boolean;
  };
  forwardTrigger?: BlockInputSlot;
  reverseKey?: string | null;
  strafeLeftKey?: string | null;
  strafeRightKey?: string | null;
  ascendTrigger?: BlockInputSlot;       // Hold to ascend / gain altitude (e.g. Space / GamepadA)
  descendTrigger?: BlockInputSlot;      // Hold to descend / dive while flying (e.g. KeyC / GamepadB)
  flightToggleTrigger?: BlockInputSlot; // Press to toggle FlightModule on/off (powered flight vs passive free-fall/glide, e.g. KeyG / GamepadDpadDown)
  requireCleanAscendPress?: boolean;    // When false (default), holding ascend continuously climbs
  faceFlightDirection?: boolean;        // Default true: automatically face flight movement direction
  altitudeMode?: "manual" | "fixedSurfaceOffset"; // Default "manual": Ascend/Descend/Hover; "fixedSurfaceOffset": coast at fixed height above highest surface below
  coastHeight?: number;                          // Default 1.5 (world units): target height above highest surface below in fixedSurfaceOffset mode
  flightActivationMode?: "toggle" | "hold";      // Default "toggle": press to toggle flight on/off; "hold": flight active only while button is held
  dashMode?: "aimAndRelease" | "quickPress";     // Default "aimAndRelease": hold to aim & release to launch; "quickPress": instant dash on press using dashTargetDistance
  dashTargetDistance?: number;                   // Target horizontal dash distance (u) in quickPress mode (clamped by FlightModule speed/power/energy limits)
  dashRetriggerOnHold?: boolean;                 // When true in quickPress mode, holding the dash trigger retriggers dash within the same press whenever eligible (on landing, hover-catch, or once cooldown/energy permits)
  dashTrigger?: BlockInputSlot;                  // Hold to enter Self-Throw Dash aim mode (or press to quick-dash) (e.g. GamepadLB / ShiftLeft)
  dashCancelTrigger?: BlockInputSlot;            // Press while aiming Self-Throw Dash to cancel without launching (e.g. GamepadLS / KeyX)
  touchMoveVectorCode?: string | null;
}

export interface TelekinesisControlBlock extends ControlBlockBase {
  type: "telekinesis";
  objectControlTrigger?: BlockInputSlot; // Hold to freeze floating object and enter Object Control Mode with virtual cursor (e.g. MouseLeft / GamepadRT)
  elevationControlTrigger?: BlockInputSlot; // Hold to lock horizontal movement of floating object and adjust elevation with vertical drag (e.g. MouseRight / GamepadLT)
  movementToggleTrigger?: BlockInputSlot; // Press to toggle telekinetic object movement on/off (keep holding item at 0 W for eating/shooting without moving it)
  grabTrigger?: BlockInputSlot;          // Optional dedicated remote grab trigger (falls back to Item Interaction pickup when empty)
  releaseTrigger?: BlockInputSlot;       // Optional dedicated release trigger (falls back to Item Interaction drop when empty)
  flingTrigger?: BlockInputSlot;         // Optional dedicated quick fling trigger (falls back to Throwing block when empty)
  faceHeldObject?: boolean;              // Default true: automatically face the floating object while holding it
  frozenObjectAnchor?: "inherit" | "player" | "screen" | "world"; // Anchor mode for frozen floating object when preparing throw, shooting gun, or locking elevation
  elevationMode?: "manualDrag" | "fixedSurfaceOffset"; // Default "manualDrag": hold + vertical drag; "fixedSurfaceOffset": toggle/hold floating at fixed height above highest surface below
  floatHeight?: number;                                // Default 1.5 (world units): target height above highest surface below when floating in fixedSurfaceOffset mode
  floatActivationMode?: "toggle" | "hold";             // Default "toggle": press to toggle floating on/off; "hold": float only while button held
  aimInputModeOverride?: ControllerAimModeOverride;    // Mode override when moving/manipulating a floating object (Default "cursor")
  cursorPresetId?: string;
  rawVectorPresetId?: string;
  objectAimModeOverride?: ControllerAimModeOverride;   // Mode override when aiming/throwing/firing a telepathically held object (Default "inherit")
  objectCursorPresetId?: string;
  objectRawVectorPresetId?: string;
  touchAimVectorCode?: string | null;
}

export interface GrappleControlBlock extends ControlBlockBase {
  type: "grapple";
  grabTrigger?: BlockInputSlot;          // Optional dedicated grapple grab trigger (falls back to Item Interaction pickup when empty)
  releaseTrigger?: BlockInputSlot;       // Optional dedicated release grapple trigger (falls back to Item Interaction drop when empty)
  shoveTrigger?: BlockInputSlot;         // Optional dedicated quick shove trigger (falls back to Throwing block when empty)
  aimInputModeOverride?: ControllerAimModeOverride;
  cursorPresetId?: string;
  rawVectorPresetId?: string;
  touchAimVectorCode?: string | null;
}

export interface StageDefinition {
  index: number;
  label?: string;
  activationCode?: string | null;
  mode?: InputSlotStageMode;
  isDefault?: boolean;
  inScrollWheel?: boolean;
}

export interface StageScrollerControlBlock extends ControlBlockBase {
  type: "stageScroller";
  scrollCycleMode?: "normal" | "inverted" | "disabled";
  notchesPerStage?: number;
  hudPlacement?: "cursor" | "screen";
  hudLayout?: "carousel" | "fixed";
  hudIconOnly?: boolean;
  stages?: StageDefinition[];
}

export type ControlBlock =
  | WalkSprintControlBlock
  | RollMovementControlBlock
  | LocomotionStanceControlBlock
  | StanceAbilityGateControlBlock
  | JumpControlBlock
  | FlightControlBlock
  | TelekinesisControlBlock
  | GrappleControlBlock
  | MeleeControlBlock
  | TelepunchControlBlock
  | SlamControlBlock
  | VomitControlBlock
  | LaserControlBlock
  | ThrowControlBlock
  | ItemInteractionControlBlock
  | FacingControlBlock
  | CursorControlBlock
  | StageScrollerControlBlock;

export interface ResolvedStageScrollerSettings {
  enabled: boolean;
  scrollCycleMode: "normal" | "inverted" | "disabled";
  notchesPerStage: number;
  hudPlacement: "cursor" | "screen";
  hudLayout: "carousel" | "fixed";
  hudIconOnly: boolean;
}

export function resolveStageScrollerSettings(
  resolvedBlocks: ControlBlock[] | undefined,
  kbmConfig?: KeyboardMouseConfig
): ResolvedStageScrollerSettings {
  const blk = resolvedBlocks?.find((b): b is StageScrollerControlBlock => Boolean(b && b.type === "stageScroller"));
  if (blk) {
    const enabled = blk.enabled !== false;
    return {
      enabled,
      scrollCycleMode: enabled ? (blk.scrollCycleMode ?? "normal") : "disabled",
      notchesPerStage: Math.max(1, Math.min(10, Math.round(Number(blk.notchesPerStage ?? 1) || 1))),
      hudPlacement: blk.hudPlacement ?? "screen",
      hudLayout: blk.hudLayout ?? "fixed",
      hudIconOnly: blk.hudIconOnly ?? true,
    };
  }
  return {
    enabled: (kbmConfig?.stageScrollCycle ?? "normal") !== "disabled",
    scrollCycleMode: kbmConfig?.stageScrollCycle ?? "normal",
    notchesPerStage: 1,
    hudPlacement: kbmConfig?.stageHudPlacement ?? "cursor",
    hudLayout: kbmConfig?.stageHudLayout ?? "carousel",
    hudIconOnly: Boolean(kbmConfig?.stageHudIconOnly),
  };
}

/**
 * Returns only the active input slots belonging to `block` given its current mode
 * (so hidden trigger variants in Throw / Vomit modes don't hijack stage settings).
 */
export function collectActiveBlockSlots(block: ControlBlock): Array<{ slotName: string; slot: BlockInputSlot }> {
  const out: Array<{ slotName: string; slot: BlockInputSlot }> = [];
  const pushIfSlot = (slotName: string, val: unknown) => {
    if (val && typeof val === "object" && ("code" in (val as any) || "inputMode" in (val as any) || "stageCode" in (val as any))) {
      out.push({ slotName, slot: val as BlockInputSlot });
    }
  };
  const b = block as any;
  const throwMode = block.type === "throw" ? b.mode : undefined;
  const throwSlots = throwMode === "aimAndFire"
    ? ["throwStyleToggleTrigger", "aimTrigger", "fireTrigger", "cancelTrigger", "throwOverrideTrigger"]
    : throwMode === "aimWallClear"
      ? ["throwStyleToggleTrigger", "aimTrigger", "cancelTrigger", "throwOverrideTrigger"]
      : (throwMode === "quickOptimal" || throwMode === "quickWallClear")
        ? ["throwStyleToggleTrigger", "quickTrigger", "cancelTrigger", "throwOverrideTrigger"]
        : ["throwStyleToggleTrigger", "chargeTrigger", "cancelTrigger", "throwOverrideTrigger"];
  const vomitMode = block.type === "vomit" ? (b.mode || "depositInMouth") : undefined;
  const vomitSlots = vomitMode === "depositInMouth"
    ? ["depositTrigger", "autoBarfTrigger"]
    : vomitMode === "aimAndFire"
      ? ["aimTrigger", "fireTrigger", "cancelTrigger", "autoBarfTrigger"]
      : vomitMode === "aimWallClear"
        ? ["aimTrigger", "cancelTrigger", "autoBarfTrigger"]
        : (vomitMode === "quickOptimal" || vomitMode === "quickWallClear")
          ? ["quickTrigger", "cancelTrigger", "autoBarfTrigger"]
          : ["chargeTrigger", "cancelTrigger", "autoBarfTrigger"];
  const isDriveMode = b.mode === "walkToMouse" || b.mode === "stickDirectionDriveButton";
  const hasSteerButton = b.cursorSteerMode === "whenHoldingButton" || b.cursorSteerMode === "toggleButton";
  const walkSlots = [
    ...(isDriveMode ? ["forwardTrigger"] : []),
    ...(hasSteerButton ? ["cursorSteerTrigger"] : []),
    "sprint",
    "brake",
    "jump",
  ];
  const rollSlots = [
    ...(isDriveMode ? ["forwardTrigger"] : []),
    ...(hasSteerButton ? ["cursorSteerTrigger"] : []),
    "accelerateInMotionTrigger",
    "sprint",
    "brake",
    "additionalBrake",
  ];
  const flightSlots = [
    ...(isDriveMode ? ["forwardTrigger"] : []),
    "ascendTrigger",
    "descendTrigger",
    "flightToggleTrigger",
    "dashTrigger",
    "dashCancelTrigger",
  ];
  const slotKeysByType: Record<string, string[]> = {
    walkSprint: walkSlots,
    locomotion: walkSlots,
    rollMovement: rollSlots,
    locomotionStance: ["cycleTrigger", "walkTrigger", "rollTrigger", "flyTrigger", "shiftTrigger"],
    jump: ["jump", "jumpTrigger", "descendTrigger", "flightToggleTrigger"],
    flight: flightSlots,
    telekinesis: ["objectControlTrigger", "elevationControlTrigger", "movementToggleTrigger", "grabTrigger", "releaseTrigger", "flingTrigger"],
    grapple: ["grabTrigger", "releaseTrigger", "shoveTrigger"],
    melee: ["punch"],
    telepunch: ["trigger"],
    slam: ["slamTrigger"],
    vomit: vomitSlots,
    laser: ["aimTrigger", "fireTrigger"],
    throw: throwSlots,
    itemInteraction: ["pickup", "drop", "swap", "consume", "fireWeapon", "additionalPickup"],
    cursor: ["modeToggleTrigger", "activationTrigger", "recenterTrigger"],
  };
  const keys = slotKeysByType[block.type] || [];
  for (const k of keys) {
    pushIfSlot(k, b[k]);
  }
  return out;
}

export function hasExplicitStageDefinitions(resolvedBlocks: ControlBlock[] | undefined): boolean {
  if (!resolvedBlocks) return false;
  const blk = resolvedBlocks.find(
    (b): b is StageScrollerControlBlock => Boolean(b && b.enabled && b.type === "stageScroller")
  );
  return Boolean(blk && Array.isArray(blk.stages) && blk.stages.length > 0);
}

/**
 * Resolves the centralized StageDefinition list from the Stage Scroller module when present,
 * or synthesizes it cleanly from legacy per-slot stage settings so older schemas stay compatible.
 */
export function resolveStageDefinitions(resolvedBlocks: ControlBlock[] | undefined): StageDefinition[] {
  if (!resolvedBlocks || resolvedBlocks.length === 0) return [];
  const scroller = resolvedBlocks.find(
    (b): b is StageScrollerControlBlock => Boolean(b && b.enabled && b.type === "stageScroller")
  );
  if (scroller && Array.isArray(scroller.stages) && scroller.stages.length > 0) {
    const byIndex = new Map<number, StageDefinition>();
    let foundDefault = false;
    for (const raw of scroller.stages) {
      if (!raw || typeof raw.index !== "number" || !Number.isFinite(raw.index)) continue;
      const idx = Math.max(1, Math.trunc(raw.index));
      const isDef = Boolean(raw.isDefault) && !foundDefault;
      if (isDef) foundDefault = true;
      byIndex.set(idx, {
        index: idx,
        label: raw.label?.trim() || undefined,
        activationCode: raw.activationCode && raw.activationCode.trim() ? raw.activationCode.trim() : null,
        mode: raw.mode || "switch",
        isDefault: isDef,
        inScrollWheel: raw.inScrollWheel !== false,
      });
    }
    // Also synthesize any non-central legacy staged slots whose stageIndex is not in scroller.stages
    const modePriority: Record<InputSlotStageMode, number> = { switch: 1, toggle: 2, oneShot: 3 };
    const extraIndices = new Set<number>();
    for (const blk of resolvedBlocks) {
      if (!blk || !blk.enabled) continue;
      for (const { slot } of collectActiveBlockSlots(blk)) {
        if (!slot || slot.inputMode !== "staged") continue;
        if (typeof slot.stageIndex !== "number" || !Number.isFinite(slot.stageIndex)) continue;
        const idx = Math.max(1, Math.trunc(slot.stageIndex));
        if (byIndex.has(idx) && !extraIndices.has(idx)) continue;
        extraIndices.add(idx);
        let def = byIndex.get(idx);
        if (!def) {
          const isDef = Boolean(slot.stageDefault) && !foundDefault;
          if (isDef) foundDefault = true;
          def = {
            index: idx,
            label: slot.stageLabel?.trim() || undefined,
            activationCode: slot.stageCode && slot.stageCode.trim() ? slot.stageCode.trim() : null,
            mode: slot.stageMode || "switch",
            isDefault: isDef,
            inScrollWheel: slot.stageInScrollWheel !== false,
          };
          byIndex.set(idx, def);
        } else {
          if (slot.stageInScrollWheel === false) {
            def.inScrollWheel = false;
          }
          if (!def.label && slot.stageLabel?.trim()) {
            def.label = slot.stageLabel.trim();
          }
          if (!def.activationCode && slot.stageCode?.trim()) {
            def.activationCode = slot.stageCode.trim();
          }
          const candMode: InputSlotStageMode = slot.stageMode || "switch";
          const curMode: InputSlotStageMode = def.mode || "switch";
          if (modePriority[candMode] >= modePriority[curMode]) {
            def.mode = candMode;
          }
          if (slot.stageDefault && !foundDefault) {
            def.isDefault = true;
            foundDefault = true;
          }
        }
      }
    }
    return Array.from(byIndex.values()).sort((a, b) => a.index - b.index);
  }

  // Legacy synthesis from active staged slots
  const modePriority: Record<InputSlotStageMode, number> = { switch: 1, toggle: 2, oneShot: 3 };
  const synthesized = new Map<number, StageDefinition>();
  const directCodes = new Set<string>();
  const stageTriggerCodes = new Map<number, Set<string>>();
  for (const blk of resolvedBlocks) {
    if (!blk || !blk.enabled) continue;
    for (const { slot } of collectActiveBlockSlots(blk)) {
      if (!slot) continue;
      if (slot.inputMode !== "staged") {
        if (slot.code && slot.code.trim()) {
          directCodes.add(slot.code.trim());
        }
        continue;
      }
      if (typeof slot.stageIndex !== "number" || !Number.isFinite(slot.stageIndex)) continue;
      const idx = Math.max(1, Math.trunc(slot.stageIndex));
      if (slot.code && slot.code.trim()) {
        let codes = stageTriggerCodes.get(idx);
        if (!codes) {
          codes = new Set<string>();
          stageTriggerCodes.set(idx, codes);
        }
        codes.add(slot.code.trim());
      }
      let def = synthesized.get(idx);
      if (!def) {
        def = {
          index: idx,
          label: slot.stageLabel?.trim() || undefined,
          activationCode: slot.stageCode && slot.stageCode.trim() ? slot.stageCode.trim() : null,
          mode: slot.stageMode || "switch",
          isDefault: Boolean(slot.stageDefault),
          inScrollWheel: slot.stageInScrollWheel !== false,
        };
        synthesized.set(idx, def);
      } else {
        if (slot.stageInScrollWheel === false) {
          def.inScrollWheel = false;
        }
        if (!def.label && slot.stageLabel?.trim()) {
          def.label = slot.stageLabel.trim();
        }
        if (!def.activationCode && slot.stageCode?.trim()) {
          def.activationCode = slot.stageCode.trim();
        }
        const candMode: InputSlotStageMode = slot.stageMode || "switch";
        const curMode: InputSlotStageMode = def.mode || "switch";
        if (modePriority[candMode] >= modePriority[curMode]) {
          def.mode = candMode;
        }
        if (slot.stageDefault) {
          def.isDefault = true;
        }
      }
    }
  }

  const list = Array.from(synthesized.values()).sort((a, b) => a.index - b.index);
  let hasDefault = false;
  for (const d of list) {
    if (d.isDefault && !hasDefault) {
      hasDefault = true;
    } else {
      d.isDefault = false;
    }
  }
  if (!hasDefault && list.length > 0) {
    const firstSwitch = list.find((d) => (d.mode || "switch") === "switch");
    if (firstSwitch) {
      firstSwitch.isDefault = true;
    } else if (list.length >= 2) {
      list[0].isDefault = true;
    } else {
      const onlyCodes = stageTriggerCodes.get(list[0].index);
      const hasCompetingDirect = Boolean(onlyCodes && Array.from(onlyCodes).some((c) => directCodes.has(c)));
      if (!hasCompetingDirect) {
        list[0].isDefault = true;
      }
    }
  }
  return list;
}

export interface KeyboardMouseConfig {
  tags?: InputTagBinding[];
  blocks?: ControlBlock[];
  aiming: {
    mode: AimingParadigm;
  };
  locomotion: {
    mode: LocomotionParadigm;
    forwardTrigger?: InputTriggerBinding; // e.g. MouseRight (hold)
    strafeLeftKey?: string;  // e.g. "KeyA"
    strafeRightKey?: string; // e.g. "KeyD"
    reverseKey?: string;     // e.g. "KeyS"
    moveForwardKey?: string; // e.g. "KeyW"
  };
  channels?: PrebuiltControlChannels;
  pipeline?: InputPipelineBinding[];
  stageScrollCycle?: "normal" | "inverted" | "disabled"; // Mouse wheel cycling across integer-indexed staged slots (default: "normal")
  stageHudPlacement?: "cursor" | "screen"; // Stage wheel HUD position: follow cursor or stick to middle right of screen (default: "cursor")
  stageHudIconOnly?: boolean; // Hide text labels & keys in stage wheel HUD, showing only emojis (default: false)
  stageHudLayout?: "carousel" | "fixed"; // "carousel" = center active stage with up/down neighbors; "fixed" = static order, move selection outline (default: "carousel")
  rules: ControlRule[];
}

export interface StickLerpConfig {
  enabled?: boolean;
  speed?: number; // Proportional (exponential) lerp speed in 1/s (default 22)
}

export interface GamepadStickLerpSettings {
  leftStick?: StickLerpConfig;
  rightStick?: StickLerpConfig;
}

/**
 * Advances a 2D analog stick vector toward rawTarget using frame-rate-independent
 * proportional (exponential) lerp. Steps scale with distance to target, absorbing
 * brief mechanical snapback rebounds without introducing sluggish reversal lag.
 */
export function stepProportionalStickLerp(
  current: Vector2D,
  rawTarget: Vector2D,
  speed: number,
  dt: number = 1 / 60
): Vector2D {
  const safeSpeed = Number.isFinite(speed) ? Math.max(0.5, Math.min(200, speed)) : 22;
  const safeDt = Number.isFinite(dt) ? Math.max(0, dt) : 1 / 60;
  const alpha = 1 - Math.exp(-safeSpeed * safeDt);
  const nx = current.x + (rawTarget.x - current.x) * alpha;
  const ny = current.y + (rawTarget.y - current.y) * alpha;
  if (Math.hypot(rawTarget.x, rawTarget.y) <= 0.001 && Math.hypot(nx, ny) < 0.04) {
    return { x: 0, y: 0 };
  }
  return { x: nx, y: ny };
}

export interface GamepadConfig {
  tags?: InputTagBinding[];
  blocks?: ControlBlock[];
  hasCursorBlockMigrated?: boolean;
  /** @deprecated Moved to global `WorldConfig.gamepadStickLerp` / `GamepadStickLerpStore`. Kept optional for legacy JSON compatibility only. */
  stickLerp?: GamepadStickLerpSettings;
  leftStick: {
    primaryMode: "directLocomotion" | "cursorSteer";
    dynamicOverride?: {
      triggerCondition: "whenAiming" | "whenLtHeld" | "whenHoldingItem" | "never";
      overrideMode: "cursorSteer" | "directLocomotion";
    };
    cursorSteerSpeed?: number;   // default 14 world units/sec
    cursorClampRadius?: number;  // default 7.5 world units
  };
  rightStick: {
    mode: "twinStickAim" | "disabled";
  };
  rules: ControlRule[];
}

export type TouchVisibilityCondition =
  | "always"
  | "holdingAnyItem"
  | "holdingGun"
  | "holdingThrowable"
  | "holdingConsumable"
  | "emptyHanded"
  | "hasLaser"
  | "hasMelee"
  | "targetInReach";

export type TouchActivationZone =
  | "widget"
  | "leftHalf"
  | "rightHalf"
  | "leftSide"
  | "rightSide"
  | "fullScreen";

export type TouchPositionLockTrigger = "none" | "always" | "external" | "tap" | "centerHold";

export interface TouchDeflectionRing {
  id: string;
  name?: string;
  innerRadius?: number;        // 0.0 to 1.0 (0 = innermost solid area, no hole; CAN overlap another inner ring!)
  outerRadius?: number;        // 0.0 to 1.0 (e.g. 1.0 while another inner ring [0..0.28] also exists)
  color?: string;
  icon?: string; // Optional emoji shown on the center-screen visualizer cursor dot when inside this ring
  includeBeyondOuter?: boolean; // Stay active when finger drags past outerRadius (default true when outerRadius >= 0.99)
  edgeOnly?: boolean; // Trigger only when dragged all the way to the outer stick boundary edge (1.0), matching border follow-drag
  // Legacy compatibility aliases
  minDeflection?: number;
  maxDeflection?: number;
  signalId?: string;
}

export interface TouchWidgetConfig {
  id: string;
  name?: string; // Shown in builder mock-screen ONLY, never in live view
  type: "joystick" | "button" | "trackpad" | "switch" | "actionButton" | "gestureZone";
  /** Prefab ID (e.g. "prefab_player") whose touch UI widget with matching ID supplies inherited properties. */
  inheritFromPrefabId?: string | null;
  /** Optional widget ID in the parent schema if different from `id` (defaults to `id`). */
  inheritWidgetId?: string | null;
  /** When inheriting, true (default) ties X & Y position to the parent widget; false overrides X & Y locally. */
  inheritPosition?: boolean;
  /** When inheriting, true (default) ties scale/size to the parent widget; false overrides scale locally. */
  inheritScale?: boolean;
  x?: number; // Normalized 0..1 across full mobile landscape screen width
  y?: number; // Normalized 0..1 across full mobile landscape screen height
  scale?: number; // Normalized radius/size relative to screen height (e.g. 0.14 joystick, 0.085 button)
  aspectRatio?: number; // Trackpad width/height ratio (default 1.5)
  color?: string;
  icon?: string; // Subtle glyph for live UI handle/button
  visibilityCondition?: TouchVisibilityCondition;
  // Joystick options
  appearance?: "full" | "handleOnlyUntilActive"; // "handleOnlyUntilActive" = looks like circular button (handle) until touched
  handleScale?: number; // Relative to outer radius (default 0.42)
  recenterOnTouch?: boolean; // Moves joystick center to finger position on touch-down so dragging is required to input direction
  activationZone?: TouchActivationZone; // Optional broader screen region that auto-assigns touches to this stick and places it there
  activationZoneStance?: "any" | "roll" | "walk" | "fly"; // Optional locomotion stance required for activationZone background capture
  followDrag?: boolean; // Dragging past threshold slides the joystick base with the finger
  followDragThreshold?: number; // Normalized radius multiplier to start base follow (default 1.0)
  snapBackOnRelease?: boolean; // Default true
  centerDeadzone?: number; // Normalized 0..1 center deadzone for tap / centerHold / drag-back-to-center cancel (default 0.28)
  tapMaxMs?: number; // Max ms for quick tap (default 220)
  holdMinMs?: number; // Min ms held in center for centerHold (default 220)
  enableDragCancel?: boolean; // Drag out then back inside centerDeadzone cancels (default true)
  tapTogglesAltMode?: boolean; // Single quick tap toggles between button mode (:hold) and full joystick mode
  doubleTapTogglesAltMode?: boolean; // Double-tapping toggles between button mode (:hold) and full joystick alt mode (rings/drag)
  buttonModeSpringSwitch?: "none" | "down" | "up" | "left" | "right"; // Optional spring-loaded pull switch while in button mode (emits :switchOn, snaps back on release)
  tapTogglesPositionLock?: boolean; // Quick tap toggles lock mode: releasing keeps virtual stick state active while collapsing visuals, re-touching offsets base from finger to preserve saved offset
  tapTogglesHoldBeforeDrag?: boolean; // Quick tap independently toggles :holdBeforeDrag latch ON/OFF (separate from lock button/groups) while holding before drag stays momentary
  positionLockTrigger?: TouchPositionLockTrigger; // "none" | "always" (sticky steering) | "external" (lock button only) | "tap" (quick tap toggles lock) | "centerHold" (hold in center until pie fills to lock, then tap to unlock/commit)
  positionLockStance?: "any" | "roll" | "walk" | "fly"; // Optional locomotion stance required for position lock to be active; leaving clears the lock
  centerHoldLockMs?: number; // Hold duration in center (ms) required to lock when positionLockTrigger === "centerHold" (default 420)
  positionLockGroup?: string; // Mutual-exclusion group name (e.g. "aim"): locking this joystick automatically unlocks any other joystick in the same group
  showCharacterRing?: boolean; // Draw a world-space ring around the character and a cursor dot mirroring this stick's position inside its base once direction is applied
  characterRingRadius?: number; // Optional world-space radius in tiles (0 or omitted = auto: pickup reach for grab/food sticks, 2.2 otherwise)
  rings?: TouchDeflectionRing[];
  // Trackpad options
  sensitivity?: number; // Default 1.0
  // Switch options (slide between ON/OFF with firm detent; looks like a circular button until dragged)
  switchAxis?: "vertical" | "horizontal"; // Default "vertical"
  switchTrackLength?: number; // Multiplier of button diameter (default 2.2)
  switchAppearance?: "full" | "handleOnlyUntilDragged"; // Default "handleOnlyUntilDragged"
  switchSlideMode?: "eitherDirectionToggles" | "directional"; // Default "directional" (Up/Right = ON, Down/Left = OFF)
  switchNotches?: number; // Number of latching detent positions (default 2 for On/Off; 3 for Bottom/Mid/Top throttle)
  switchNotchIcons?: string[]; // Optional per-notch icon overrides (index 0 = bottom/left)
  switchNotchColors?: string[]; // Optional per-notch color overrides (index 0 = bottom/left)
  switchSnapInPlace?: boolean; // Snap strictly between states/notches with no rubbery elastic slide before threshold
  switchNegativeNotch?: boolean; // For 3+ notch switches, adds a notch -1 below the default notch 0 (down/left)
  switchNegativeNotchSpringBack?: boolean; // Default true: releasing from notch -1 springs back to default notch 0
  switchNegativeNotchLabel?: string; // Optional signal/builder label for notch -1 (e.g. "Brake")
  switchNegativeNotchIcon?: string; // Optional icon for notch -1 (e.g. "🛑")
  switchNegativeNotchColor?: string; // Optional color for notch -1 (e.g. "#ef4444")
  // Button lock-toggle options
  lockTargetGroup?: string; // Button option: tapping toggles Position Lock for joysticks in this Lock Group (e.g. "aim")
  lockTargetWidgetId?: string; // Optional default joystick widget ID to lock when nothing in lockTargetGroup is currently touched or locked
  // Legacy optional fields
  label?: string;
  anchor?: "bottomLeft" | "bottomRight" | "topLeft" | "topRight" | "center" | "customPercent";
  offset?: { x: number; y: number };
  radius?: number;
  centering?: "fixed" | "floating" | "followDrag";
  tapAction?: string;
  holdAction?: string;
  holdThresholdMs?: number;
}

export interface TouchConfig {
  tags?: InputTagBinding[];
  blocks?: ControlBlock[];
  widgets: TouchWidgetConfig[];
  mockAspectRatio?: "19.5/9" | "20/9" | "16/9";
  centerRingScale?: number; // Uniform radius of center-screen stick mirror rings as fraction of screen min dimension (default 0.34)
  rules: ControlRule[];
}

export interface TouchExecutionState {
  isDown: (code: string) => boolean;
  justPressed: (code: string) => boolean;
  justReleased: (code: string) => boolean;
  getValue: (code: string) => number;
  getVector: (code: string) => Vector2D;
  getDelta: (code: string) => Vector2D;
  isWidgetInCancelZone: (widgetId: string) => boolean;
  isWidgetDragging: (widgetId: string) => boolean;
  hasWidgetDraggedOut: (widgetId: string) => boolean;
  isWidgetCenterHold: (widgetId: string) => boolean;
  isWidgetTouching: (widgetId: string) => boolean;
  isWidgetPhysicallyTouching?: (widgetId: string) => boolean;
  getActiveCodes: () => Set<string>;
}

export interface ControlSchema {
  id: string;
  name: string;
  description?: string;
  activeDevice: DeviceChannel;
  stages?: string[];
  stageGroups?: StageGroup[];
  blocks?: ControlBlock[];
  pipeline?: InputPipelineBinding[];
  keyboardMouse: KeyboardMouseConfig;
  gamepad: GamepadConfig;
  touch: TouchConfig;
}

export interface ControlExecutionContext {
  character: Character;
  arena?: Arena;
  dt: number;

  // Real-time states
  isGrounded: boolean;
  isClimbing: boolean;
  isHoldingItem: boolean;
  heldItemIsEdible: boolean;
  heldItemHasPrimaryAbility?: boolean;
  targetInReach: GameObject | null;
  stagedAction: string | null;
  stagedActions?: Record<string, string>;
  getStage?: (group?: string) => string;

  // Aim positions
  mouseAimPos: Vector2D;
  reticleAimPos: Vector2D;
  facingAngle: number;

  // Query helpers
  isKeyDown: (code: string) => boolean;
  isMouseButtonDown: (button: number) => boolean;
  isGamepadButtonDown: (slotIndex: number, btn: number) => boolean;
  getGamepadButtonValue?: (slotIndex: number, btn: number) => number;
  getGamepadAxis: (slotIndex: number, axis: "LeftStick" | "RightStick") => Vector2D;

  schema?: ControlSchema;
  keyStates?: {
    isDown: (code: string) => boolean;
    justPressed: (code: string) => boolean;
    justReleased: (code: string) => boolean;
  };
  mouseStates?: {
    isDown: (btn: number) => boolean;
    justPressed: (btn: number) => boolean;
    justReleased: (btn: number) => boolean;
  };
  gamepadStates?: {
    slotIndex: number;
    isDown: (btn: number) => boolean;
    justPressed: (btn: number) => boolean;
    justReleased: (btn: number) => boolean;
    getValue?: (btn: number) => number;
    leftStick?: Vector2D;
    rightStick?: Vector2D;
  };
  touchStates?: TouchExecutionState;
}
