import type { Character } from "../../character/Character.js";
import {
  getStanceDisabledBlockTypes,
  getSlotStageId,
  resolveStageScrollerSettings,
  hasExplicitStageDefinitions,
  resolveStageDefinitions,
  getControlSchemaRevision,
  bumpControlSchemaRevision,
  subscribeControlSchemaRevision,
  type ResolvedStageScrollerSettings,
  type StageDefinition,
  type BlockInputSlot,
  type ControlBlock,
  type ControlBlockBase,
  type CursorControlBlock,
  type FacingControlBlock,
  type FlightControlBlock,
  type GrappleControlBlock,
  type ItemInteractionControlBlock,
  type JumpControlBlock,
  type LaserControlBlock,
  type LocomotionStanceControlBlock,
  type MeleeControlBlock,
  type RollMovementControlBlock,
  type TelekinesisControlBlock,
  type TelepunchControlBlock,
  type SlamControlBlock,
  type ThrowControlBlock,
  type VomitControlBlock,
  type WalkSprintControlBlock,
} from "./ControlSchemaTypes.js";
import { ControlBlockInheritance, type BlockDeviceChannel } from "./ControlBlockInheritance.js";
import { DefaultControlBlocks, DefaultGamepadControlBlocks } from "./presets/DefaultControlSchemas.js";

export type MoveKeysSlot = NonNullable<WalkSprintControlBlock["moveKeys"]>;

export {
  getControlSchemaRevision,
  bumpControlSchemaRevision,
  subscribeControlSchemaRevision,
};

export interface ControlLegendItem {
  id: string;
  blockId: string;
  blockType: string;
  varKey: string;
  keys: string[];
  action: string;
  device: BlockDeviceChannel;
  stageKey?: string;
  stageActive?: boolean;
  stageMode?: "switch" | "toggle" | "oneShot";
  stageLabel?: string;
  stageGroup?: string;
  stageIndex?: number;
  stageKeyIsVirtual?: boolean;
  moveKeyCodes?: { up?: string; down?: string; left?: string; right?: string };
}

/**
 * Returns true if a BlockInputSlot has a non-empty primary input code bound.
 */
export function isSlotSet(slot?: BlockInputSlot | null): boolean {
  return Boolean(slot && typeof slot.code === "string" && slot.code.trim().length > 0);
}

/**
 * Returns true if a BlockInputSlot is bound AND not explicitly hidden in the legend.
 * Unset slots are always hidden.
 */
export function isSlotVisibleInLegend(slot?: BlockInputSlot | null): boolean {
  return isSlotSet(slot) && slot!.showInLegend !== false;
}

/**
 * Returns true if a non-slot control variable is currently set/active AND not hidden in `legendVisibility`.
 * Unset variables are always hidden.
 */
export function isVarVisibleInLegend(
  block: ControlBlockBase | undefined | null,
  varKey: string,
  isSet: boolean
): boolean {
  return isSet && block?.legendVisibility?.[varKey] !== false;
}

/**
 * Returns true if at least one directional key is set in a MoveKeysSlot.
 */
export function hasAnyMoveKeySet(moveKeys?: MoveKeysSlot | null): boolean {
  if (!moveKeys) return false;
  return Boolean(
    (moveKeys.upKey && moveKeys.upKey.trim()) ||
    (moveKeys.downKey && moveKeys.downKey.trim()) ||
    (moveKeys.leftKey && moveKeys.leftKey.trim()) ||
    (moveKeys.rightKey && moveKeys.rightKey.trim())
  );
}

/**
 * Formats an input code into a concise key/button badge string for the legend.
 */
export function formatLegendKeyToken(code: string): string {
  const map: Record<string, string> = {
    MouseLeft: "LMB",
    MouseRight: "RMB",
    MouseMiddle: "MMB",
    MouseBack: "M4",
    MouseForward: "M5",
    MouseButton3: "M4",
    MouseButton4: "M5",
    MouseWheel: "Scroll",
    MouseMove: "Mouse",
    MouseDragY: "Mouse ↕",
    Space: "Space",
    ShiftLeft: "Shift",
    ShiftRight: "Shift",
    ControlLeft: "Ctrl",
    ControlRight: "Ctrl",
    AltLeft: "Alt",
    AltRight: "Alt",
    Enter: "Enter",
    Escape: "Esc",
    Tab: "Tab",
    Backspace: "Bksp",
    CapsLock: "Caps",
    Backquote: "`",
    Minus: "-",
    Equal: "=",
    BracketLeft: "[",
    BracketRight: "]",
    Backslash: "\\",
    Semicolon: ";",
    Quote: "'",
    Comma: ",",
    Period: ".",
    Slash: "/",
    ArrowUp: "↑",
    ArrowDown: "↓",
    ArrowLeft: "←",
    ArrowRight: "→",
    GamepadA: "A",
    GamepadB: "B",
    GamepadX: "X",
    GamepadY: "Y",
    GamepadLB: "LB",
    GamepadRB: "RB",
    GamepadLT: "LT",
    GamepadRT: "RT",
    GamepadLS: "L3",
    GamepadRS: "R3",
    GamepadStart: "Start",
    GamepadSelect: "Back",
    GamepadDpadUp: "D-Up",
    GamepadDpadDown: "D-Down",
    GamepadDpadLeft: "D-Left",
    GamepadDpadRight: "D-Right",
    GamepadLeftStick: "L-Stick",
    GamepadRightStick: "R-Stick",
  };
  if (map[code]) return map[code];
  if (code.startsWith("Touch:")) {
    const parts = code.split(":");
    const wid = (parts[1] || "touch").replace(/_/g, " ");
    const kind = parts[2] || "press";
    const ringId = parts[3] ? `:${parts[3].replace(/^ring_/, "")}` : "";
    return `${wid} (${kind}${ringId})`;
  }
  if (code.startsWith("Key")) return code.slice(3);
  if (code.startsWith("Digit")) return code.slice(5);
  if (code.startsWith("Numpad")) return `Num${code.slice(6)}`;
  return code;
}

/**
 * Converts a bound BlockInputSlot (including gate modifier chords) to key token labels.
 */
export function formatSlotKeyTokens(slot: BlockInputSlot): string[] {
  const gates = Array.isArray(slot.gateButtons)
    ? slot.gateButtons.filter((g): g is string => typeof g === "string" && g.trim().length > 0)
    : [];
  const primary = slot.code ? [slot.code] : [];
  return [...gates, ...primary].map(formatLegendKeyToken);
}

/**
 * Formats a directional 4-key group compactly (e.g. WASD, Arrows, D-Pad) or returns null when unset.
 */
export function formatMoveKeysBadge(moveKeys?: MoveKeysSlot | null): string | null {
  if (!hasAnyMoveKeySet(moveKeys)) return null;
  const u = moveKeys!.upKey || "";
  const d = moveKeys!.downKey || "";
  const l = moveKeys!.leftKey || "";
  const r = moveKeys!.rightKey || "";
  if (u === "KeyW" && d === "KeyS" && l === "KeyA" && r === "KeyD") return "WASD";
  if (u === "ArrowUp" && d === "ArrowDown" && l === "ArrowLeft" && r === "ArrowRight") return "Arrows";
  if (u === "GamepadDpadUp" && d === "GamepadDpadDown" && l === "GamepadDpadLeft" && r === "GamepadDpadRight") {
    return "D-Pad";
  }
  const parts = [u, l, d, r].filter((k) => Boolean(k && k.trim())).map(formatLegendKeyToken);
  return parts.length > 0 ? parts.join("/") : null;
}

/**
 * Checks whether a control block maps to an active capability/module on `char` for `device`.
 */
export function isBlockRelevantToCharacter(
  block: ControlBlock,
  char: Character,
  device: BlockDeviceChannel
): boolean {
  switch (block.type) {
    case "walkSprint":
    case "locomotion": {
      if (char.walkingModule) return Boolean(char.walkingModule.enabled);
      // Allow fallback if creature has no explicit locomotion modules configured yet
      return !char.rollMovementModule && !char.flightModule;
    }
    case "rollMovement":
      return Boolean(
        char.rollMovementModule &&
        (char.rollMovementModule.enabled || char.locomotionStanceModule?.enabled)
      );
    case "locomotionStance":
      return Boolean(char.locomotionStanceModule?.enabled);
    case "stanceAbilityGate":
      return false;
    case "jump":
      return Boolean(char.jumpModule?.enabled);
    case "flight":
      return Boolean(char.flightModule);
    case "telekinesis":
      return Boolean(char.telekinesisModule?.enabled);
    case "grapple":
      return Boolean(char.grappleModule?.enabled);
    case "melee":
      return Boolean(char.meleeModule?.enabled);
    case "telepunch":
      return Boolean(char.telepunchModule?.enabled);
    case "slam":
      return Boolean(char.slamModule?.enabled);
    case "vomit":
      return Boolean(char.vomitModule?.enabled);
    case "laser":
      return Boolean(char.laserModule?.enabled);
    case "throw":
      return Boolean(
        char.throwModule?.enabled ||
        char.telekinesisModule?.enabled ||
        char.grappleModule?.enabled
      );
    case "itemInteraction":
      return Boolean(
        char.pickupModule?.enabled ||
        char.consumeModule?.enabled ||
        char.telekinesisModule?.enabled ||
        char.grappleModule?.enabled
      );
    case "facing":
      return true;
    case "cursor":
      return device === "gamepad" || device === "touch";
    case "stageScroller":
      return device === "keyboardMouse";
    default:
      return true;
  }
}

function getResolvedBlocksForCharacter(char: Character, device: BlockDeviceChannel): ControlBlock[] {
  const rawBlocks =
    char.controlSchema?.[device]?.blocks && char.controlSchema[device].blocks!.length > 0
      ? char.controlSchema[device].blocks!
      : device === "touch"
        ? []
        : ((device === "gamepad" ? DefaultGamepadControlBlocks : DefaultControlBlocks) as ControlBlock[]);

  const ownerPrefabId =
    char.prefabId ||
    (char.id && char.id.startsWith("archetype_") ? char.id.replace("archetype_", "prefab_") : undefined);

  return ControlBlockInheritance.resolveBlocks(rawBlocks, device, ownerPrefabId);
}

export function getResolvedStageScrollerForCharacter(
  char: Character,
  device: BlockDeviceChannel
): ResolvedStageScrollerSettings {
  const blocks = getResolvedBlocksForCharacter(char, device);
  return resolveStageScrollerSettings(blocks, char.controlSchema?.keyboardMouse);
}

/**
 * Builds the dynamic control legend items tailored to `char`'s modules + schema on `device`.
 * Unset variables are strictly hidden; set variables respect `showInLegend` / `legendVisibility`.
 */
export function buildDynamicControlLegend(
  char: Character,
  device: BlockDeviceChannel
): ControlLegendItem[] {
  const blocks = getResolvedBlocksForCharacter(char, device);
  const disabledByStance = getStanceDisabledBlockTypes(blocks, char.locomotionMode);
  const stageDefs = resolveStageDefinitions(blocks);
  const useCentralizedStages = hasExplicitStageDefinitions(blocks);
  const stageDefByIndex = new Map<number, StageDefinition>(stageDefs.map((d) => [Math.trunc(d.index), d]));
  const items: ControlLegendItem[] = [];
  const seenSignatures = new Set<string>();

  const pushItem = (
    block: ControlBlock,
    varKey: string,
    keys: string[],
    action: string,
    extra?: {
      stageKey?: string;
      stageActive?: boolean;
      stageMode?: "switch" | "toggle" | "oneShot";
      stageLabel?: string;
      stageGroup?: string;
      stageIndex?: number;
      stageKeyIsVirtual?: boolean;
      moveKeyCodes?: { up?: string; down?: string; left?: string; right?: string };
    }
  ) => {
    const cleanKeys = keys.map((k) => k.trim()).filter(Boolean);
    if (cleanKeys.length === 0) return;
    const stageSig = extra?.stageKey ? `${extra.stageKey.toLowerCase()}->` : "";
    const dedupeKey = `${stageSig}${cleanKeys.join("+").toLowerCase()}::${action.toLowerCase()}`;
    if (seenSignatures.has(dedupeKey)) return;
    seenSignatures.add(dedupeKey);
    items.push({
      id: `${block.id}:${varKey}`,
      blockId: block.id,
      blockType: block.type,
      varKey,
      keys: cleanKeys,
      action,
      device,
      ...(extra?.stageKey
        ? {
            stageKey: extra.stageKey,
            stageActive: Boolean(extra.stageActive),
            ...(extra.stageMode ? { stageMode: extra.stageMode } : {}),
            ...(extra.stageLabel ? { stageLabel: extra.stageLabel } : {}),
            ...(extra.stageGroup ? { stageGroup: extra.stageGroup } : {}),
            ...(typeof extra.stageIndex === "number" ? { stageIndex: extra.stageIndex } : {}),
            ...(extra.stageKeyIsVirtual ? { stageKeyIsVirtual: true } : {}),
          }
        : {}),
      ...(extra?.moveKeyCodes ? { moveKeyCodes: extra.moveKeyCodes } : {}),
    });
  };

  const pushSlot = (
    block: ControlBlock,
    slotName: string,
    slot: BlockInputSlot | undefined | null,
    action: string
  ) => {
    if (!isSlotVisibleInLegend(slot)) return;
    let stageKey: string | undefined;
    let stageActive: boolean | undefined;
    let stageMode: "switch" | "toggle" | "oneShot" | undefined;
    let stageLabel: string | undefined;
    let stageGroup: string | undefined;
    let stageIndex: number | undefined;
    let stageKeyIsVirtual: boolean | undefined;
    const stageId = getSlotStageId(slot);
    if (stageId) {
      const hasStageIndex = typeof slot!.stageIndex === "number" && Number.isFinite(slot!.stageIndex);
      const rawIdx = hasStageIndex ? Math.trunc(slot!.stageIndex!) : undefined;
      const centralDef = rawIdx !== undefined ? stageDefByIndex.get(rawIdx) : undefined;
      const group = (useCentralizedStages && centralDef)
        ? "default"
        : (slot!.stageGroup && slot!.stageGroup.trim() ? slot!.stageGroup.trim() : "default");
      const effCode = centralDef ? centralDef.activationCode : slot!.stageCode;
      const hasStageCode = Boolean(effCode && effCode.trim());
      stageGroup = group;
      stageIndex = rawIdx;
      stageKey = hasStageCode ? formatLegendKeyToken(effCode!.trim()) : `#${stageIndex}`;
      stageKeyIsVirtual = !hasStageCode && hasStageIndex;
      stageActive = char.getStage(group) === stageId;
      stageMode = centralDef ? (centralDef.mode || "switch") : (slot!.stageMode || "switch");
      stageLabel = centralDef?.label || slot!.stageLabel;
    }
    pushItem(
      block,
      slotName,
      formatSlotKeyTokens(slot!),
      action,
      stageKey ? { stageKey, stageActive, stageMode, stageLabel, stageGroup, stageIndex, stageKeyIsVirtual } : undefined
    );
  };

  const addMovementVars = (
    block: WalkSprintControlBlock | RollMovementControlBlock | FlightControlBlock,
    mode: string | undefined,
    verb: string
  ) => {
    const effMode = mode || (device === "gamepad" ? "analogStick" : "wasd");
    if (effMode === "inheritLocomotion") return;

    if (effMode === "analogStick") {
      if (isVarVisibleInLegend(block, "analogStick", true)) {
        pushItem(block, "analogStick", ["L-Stick"], verb);
      }
      return;
    }

    if (effMode === "stickDirectionDriveButton") {
      if (isVarVisibleInLegend(block, "stickDirection", true)) {
        pushItem(block, "stickDirection", ["L-Stick"], `${verb} Dir`);
      }
      pushSlot(block, "forwardTrigger", block.forwardTrigger, `${verb} Fwd`);
      if ("cursorSteerTrigger" in block) {
        const steerMode = block.cursorSteerMode;
        if (steerMode && steerMode !== "never") {
          pushSlot(block, "cursorSteerTrigger", block.cursorSteerTrigger, "Cursor Steer");
        }
      }
      return;
    }

    if (effMode === "walkToMouse") {
      if (isVarVisibleInLegend(block, "walkToMouse", true)) {
        pushItem(block, "walkToMouse", ["Mouse"], `Steer ${verb}`);
      }
      pushSlot(block, "forwardTrigger", block.forwardTrigger, `${verb} Fwd`);
      const relKeys: Array<{ key: "reverseKey" | "strafeLeftKey" | "strafeRightKey"; label: string }> = [
        { key: "reverseKey", label: "Back" },
        { key: "strafeLeftKey", label: "Strafe L" },
        { key: "strafeRightKey", label: "Strafe R" },
      ];
      for (const rel of relKeys) {
        const code = (block as any)[rel.key] as string | null | undefined;
        const isSet = Boolean(code && typeof code === "string" && code.trim().length > 0);
        if (isVarVisibleInLegend(block, rel.key, isSet)) {
          pushItem(block, rel.key, [formatLegendKeyToken(code!)], rel.label);
        }
      }
      return;
    }

    // Default WASD / Directional keys mode
    const moveBadge = formatMoveKeysBadge(block.moveKeys);
    if (isVarVisibleInLegend(block, "moveKeys", Boolean(moveBadge))) {
      const mk = block.moveKeys;
      const moveKeyCodes = mk
        ? {
            up: mk.upKey?.trim() ? formatLegendKeyToken(mk.upKey.trim()) : undefined,
            down: mk.downKey?.trim() ? formatLegendKeyToken(mk.downKey.trim()) : undefined,
            left: mk.leftKey?.trim() ? formatLegendKeyToken(mk.leftKey.trim()) : undefined,
            right: mk.rightKey?.trim() ? formatLegendKeyToken(mk.rightKey.trim()) : undefined,
          }
        : undefined;
      pushItem(block, "moveKeys", [moveBadge!], verb, moveKeyCodes ? { moveKeyCodes } : undefined);
    }
  };

  for (const block of blocks) {
    if (!block || block.enabled === false) continue;
    if (disabledByStance.has(block.type)) continue;
    if (!isBlockRelevantToCharacter(block, char, device)) continue;

    switch (block.type) {
      case "walkSprint":
      case "locomotion": {
        const b = block as WalkSprintControlBlock;
        addMovementVars(b, b.mode || "wasd", "Move");
        if (char.walkingModule?.canSprint !== false) {
          pushSlot(b, "sprint", b.sprint, "Sprint");
          if (b.doubleTapDirectionToSprint && !isSlotSet(b.sprint) && isVarVisibleInLegend(b, "doubleTapSprint", true)) {
            pushItem(b, "doubleTapSprint", ["2× Move"], "Sprint");
          }
        }
        if (char.rollMovementModule && isSlotSet(b.brake)) {
          pushSlot(b, "brake", b.brake, "Brake");
        }
        break;
      }

      case "rollMovement": {
        const b = block as RollMovementControlBlock;
        const rollMode = b.mode || (device === "gamepad" ? "analogStick" : "wasd");
        addMovementVars(b, rollMode, "Roll");
        pushSlot(b, "accelerateInMotionTrigger", b.accelerateInMotionTrigger, "Accel (Current Dir)");
        pushSlot(b, "sprint", b.sprint, "Fast Roll");
        if (b.doubleTapDirectionToSprint && !isSlotSet(b.sprint) && isVarVisibleInLegend(b, "doubleTapSprint", true)) {
          pushItem(b, "doubleTapSprint", ["2× Move"], "Fast Roll");
        }
        pushSlot(b, "brake", b.brake, "Brake");
        if (b.additionalBrake?.code) {
          pushSlot(b, "additionalBrake", b.additionalBrake, "Brake (Alt)");
        }
        break;
      }

      case "locomotionStance": {
        const b = block as LocomotionStanceControlBlock;
        pushSlot(b, "cycleTrigger", b.cycleTrigger, "Stance");
        pushSlot(b, "walkTrigger", b.walkTrigger, "Walk Mode");
        pushSlot(b, "rollTrigger", b.rollTrigger, "Roll Mode");
        pushSlot(b, "flyTrigger", b.flyTrigger, "Fly Mode");
        if (b.holdToShiftMode && b.holdToShiftMode !== "none") {
          const shiftVerb =
            b.holdToShiftMode === "roll"
              ? "Shift Roll"
              : b.holdToShiftMode === "walk"
                ? "Shift Walk"
                : "Shift Fly";
          pushSlot(b, "shiftTrigger", b.shiftTrigger, shiftVerb);
        }
        break;
      }

      case "jump": {
        const b = block as JumpControlBlock;
        const jumpSlot = b.jump || b.jumpTrigger;
        const jumpSlotName = b.jump ? "jump" : "jumpTrigger";
        const jumpLabel = char.climbingModule?.enabled ? "Jump/Climb" : "Jump";
        pushSlot(b, jumpSlotName, jumpSlot, jumpLabel);
        if (char.flightModule) {
          pushSlot(b, "descendTrigger", b.descendTrigger, "Descend");
          pushSlot(b, "flightToggleTrigger", b.flightToggleTrigger, "Fly");
        }
        break;
      }

      case "flight": {
        const b = block as FlightControlBlock;
        const flightMode = b.mode || (device === "gamepad" ? "analogStick" : "wasd");
        addMovementVars(b, flightMode, "Fly Move");
        if ((b.altitudeMode || "manual") !== "fixedSurfaceOffset") {
          pushSlot(b, "ascendTrigger", b.ascendTrigger, "Ascend");
          pushSlot(b, "descendTrigger", b.descendTrigger, "Descend");
        }
        const flyLabel = b.flightActivationMode === "hold" ? "Hold Fly" : "Toggle Fly";
        pushSlot(b, "flightToggleTrigger", b.flightToggleTrigger, flyLabel);
        pushSlot(b, "dashTrigger", b.dashTrigger, "Dash");
        pushSlot(b, "dashCancelTrigger", b.dashCancelTrigger, "Cancel Dash");
        break;
      }

      case "telekinesis": {
        const b = block as TelekinesisControlBlock;
        pushSlot(b, "objectControlTrigger", b.objectControlTrigger, "TK Aim");
        const elevMode = b.elevationMode || "manualDrag";
        const elevLabel =
          elevMode === "fixedSurfaceOffset"
            ? (b.floatActivationMode === "hold" ? "Hold Float" : "Float")
            : "TK Height";
        pushSlot(b, "elevationControlTrigger", b.elevationControlTrigger, elevLabel);
        pushSlot(b, "movementToggleTrigger", b.movementToggleTrigger, "Toggle Move");
        if (elevMode === "manualDrag") {
          if (isVarVisibleInLegend(b, "elevationDrag", true)) {
            const dragKey = device === "gamepad" ? "R-Stick ↕" : "Mouse ↕";
            pushItem(b, "elevationDrag", [dragKey], "TK Height");
          }
        }
        pushSlot(b, "grabTrigger", b.grabTrigger, "TK Grab");
        pushSlot(b, "releaseTrigger", b.releaseTrigger, "TK Release");
        pushSlot(b, "flingTrigger", b.flingTrigger, "TK Fling");
        break;
      }

      case "grapple": {
        const b = block as GrappleControlBlock;
        pushSlot(b, "grabTrigger", b.grabTrigger, "Grapple");
        pushSlot(b, "releaseTrigger", b.releaseTrigger, "Release");
        pushSlot(b, "shoveTrigger", b.shoveTrigger, "Shove");
        break;
      }

      case "melee": {
        const b = block as MeleeControlBlock;
        pushSlot(b, "punch", b.punch, "Punch");
        break;
      }

      case "telepunch": {
        const b = block as TelepunchControlBlock;
        pushSlot(b, "trigger", b.trigger, "Telepunch");
        break;
      }

      case "slam": {
        const b = block as SlamControlBlock;
        pushSlot(b, "slamTrigger", b.slamTrigger, "Ground Slam");
        break;
      }

      case "throw": {
        const b = block as ThrowControlBlock;
        const mode = b.mode || "chargeAndRelease";
        if (mode === "chargeAndRelease" || mode === "holdAndRelease") {
          pushSlot(b, "chargeTrigger", b.chargeTrigger, "Throw");
        } else if (mode === "triggerPullForce") {
          pushSlot(b, "chargeTrigger", b.chargeTrigger, "Throw");
          const hasTrigger = isSlotSet(b.chargeTrigger);
          if (isVarVisibleInLegend(b, "triggerPullForce", hasTrigger)) {
            const trigTok = formatLegendKeyToken(b.chargeTrigger!.code!);
            pushItem(b, "triggerPullForce", [`${trigTok} Pull`], "Throw Force");
          }
        } else if (mode === "aimAndFire") {
          pushSlot(b, "aimTrigger", b.aimTrigger, "Aim Throw");
          pushSlot(b, "fireTrigger", b.fireTrigger, "Throw");
          const arcSrc = b.arcModulation?.source || "none";
          if (isVarVisibleInLegend(b, "arcModulation", arcSrc !== "none")) {
            const arcKey = arcSrc === "mouseWheel" ? "Scroll" : "Mouse ↕";
            pushItem(b, "arcModulation", [arcKey], "Throw Arc");
          }
        } else if (mode === "quickOptimal" || mode === "quickWallClear") {
          pushSlot(b, "quickTrigger", b.quickTrigger, "Quick Throw");
        } else if (mode === "aimWallClear") {
          pushSlot(b, "aimTrigger", b.aimTrigger, "Aim Throw");
        }
        pushSlot(b, "cancelTrigger", b.cancelTrigger, "Cancel Throw");
        pushSlot(b, "throwOverrideTrigger", b.throwOverrideTrigger, "Throw Gun");
        pushSlot(b, "throwStyleToggleTrigger", b.throwStyleToggleTrigger, "Throw Style");
        if (device === "gamepad") {
          const isStickRelease = b.rawVectorReleaseTrigger === "stickRelease";
          if (isVarVisibleInLegend(b, "rawVectorStickRelease", isStickRelease)) {
            pushItem(b, "rawVectorStickRelease", ["R-Stick Release"], "Launch Throw");
          }
        }
        break;
      }

      case "vomit": {
        const b = block as VomitControlBlock;
        const mode = b.mode || "holdAndRelease";
        if (mode === "depositInMouth") {
          const depSlot = isSlotSet(b.depositTrigger)
            ? b.depositTrigger
            : (isSlotSet(b.aimTrigger) ? b.aimTrigger : b.chargeTrigger);
          pushSlot(b, "depositTrigger", depSlot, "Throw Up");
          pushSlot(b, "autoBarfTrigger", b.autoBarfTrigger, "Auto Barf");
        } else if (mode === "chargeAndRelease" || mode === "holdAndRelease") {
          pushSlot(b, "chargeTrigger", b.chargeTrigger, "Throw Up");
        } else if (mode === "triggerPullForce") {
          pushSlot(b, "chargeTrigger", b.chargeTrigger, "Throw Up");
          const hasTrigger = isSlotSet(b.chargeTrigger);
          if (isVarVisibleInLegend(b, "triggerPullForce", hasTrigger)) {
            const trigTok = formatLegendKeyToken(b.chargeTrigger!.code!);
            pushItem(b, "triggerPullForce", [`${trigTok} Pull`], "Throw Up Force");
          }
        } else if (mode === "aimAndFire") {
          pushSlot(b, "aimTrigger", b.aimTrigger, "Aim Throw Up");
          pushSlot(b, "fireTrigger", b.fireTrigger, "Throw Up");
          const arcSrc = b.arcModulation?.source || "none";
          if (isVarVisibleInLegend(b, "arcModulation", arcSrc !== "none")) {
            const arcKey = arcSrc === "mouseWheel" ? "Scroll" : "Mouse ↕";
            pushItem(b, "arcModulation", [arcKey], "Throw Up Arc");
          }
        } else if (mode === "quickOptimal" || mode === "quickWallClear") {
          pushSlot(b, "quickTrigger", b.quickTrigger, "Throw Up");
        } else if (mode === "aimWallClear") {
          pushSlot(b, "aimTrigger", b.aimTrigger, "Aim Throw Up");
        }
        pushSlot(b, "cancelTrigger", b.cancelTrigger, "Cancel Throw Up");
        break;
      }

      case "laser": {
        const b = block as LaserControlBlock;
        pushSlot(b, "aimTrigger", b.aimTrigger, "Aim Laser");
        const isMouseLaserAim = device === "keyboardMouse" && b.aimMode !== "rawDirection";
        if (isVarVisibleInLegend(b, "mouseAim", isMouseLaserAim)) {
          pushItem(b, "mouseAim", ["Mouse"], "Aim Laser");
        }
        pushSlot(b, "fireTrigger", b.fireTrigger, "Laser");
        const pwrSrc = b.powerLevel?.source || "none";
        if (isVarVisibleInLegend(b, "powerLevel", pwrSrc !== "none")) {
          const pwrKey = pwrSrc === "mouseWheel" ? "Scroll" : "Mouse ↕";
          pushItem(b, "powerLevel", [pwrKey], "Laser Power");
        }
        break;
      }

      case "itemInteraction": {
        const b = block as ItemInteractionControlBlock;
        pushSlot(b, "pickup", b.pickup, "Pick Up");
        pushSlot(b, "drop", b.drop, "Drop");
        const swapLabel = b.triggerPickupWhenEmptyHanded && !isSlotSet(b.pickup) ? "Pick Up / Swap" : "Swap";
        pushSlot(b, "swap", b.swap, swapLabel);
        if (char.consumeModule?.enabled) {
          const consumeSlot = b.consume?.code ? b.consume : b.pickupAndConsume;
          pushSlot(b, "consume", consumeSlot, "Eat");
        }
        pushSlot(b, "fireWeapon", b.fireWeapon, "Shoot");
        pushSlot(b, "additionalPickup", b.additionalPickup, "Pick Up");
        break;
      }

      case "facing": {
        const b = block as FacingControlBlock;
        const isMouseFacing = device === "keyboardMouse" && (b.mode || "mouseWorldPos") === "mouseWorldPos";
        if (isVarVisibleInLegend(b, "mouseAim", isMouseFacing)) {
          pushItem(b, "mouseAim", ["Mouse"], "Aim");
        }
        break;
      }

      case "cursor": {
        const b = block as CursorControlBlock;
        if (device === "gamepad") {
          const stick = b.stick || "rightStick";
          const isStickActive = stick !== "none" && b.activationMode !== "never";
          if (isVarVisibleInLegend(b, "cursorStick", isStickActive)) {
            const stickLabel = stick === "leftStick" ? "L-Stick" : "R-Stick";
            pushItem(b, "cursorStick", [stickLabel], "Aim");
          }
          pushSlot(b, "modeToggleTrigger", b.modeToggleTrigger, "Aim Mode");
          if (b.activationMode === "whenHoldingButton" || b.activationMode === "toggleButton") {
            pushSlot(b, "activationTrigger", b.activationTrigger, "Cursor Aim");
          }
          pushSlot(b, "recenterTrigger", b.recenterTrigger, "Recenter");
        }
        break;
      }
    }
  }

  const scrollerCfg = resolveStageScrollerSettings(blocks, char.controlSchema?.keyboardMouse);
  if (device === "keyboardMouse" && scrollerCfg.enabled && scrollerCfg.scrollCycleMode !== "disabled") {
    const uniqueIndices = new Set<number>();
    for (const it of items) {
      if (typeof it.stageIndex === "number" && Number.isFinite(it.stageIndex)) {
        uniqueIndices.add(it.stageIndex);
      }
    }
    if (uniqueIndices.size >= 2) {
      items.push({
        id: "stage-scroll:wheel",
        blockId: "stage-scroll",
        blockType: "facing",
        varKey: "stageScroll",
        keys: ["Scroll"],
        action: "Switch Mode",
        device,
      });
    }
  }

  return items;
}

export interface StageScrollEntry {
  index: number;
  label: string;
  icon?: string;
  key?: string;
  active: boolean;
}

export interface StageScrollPreview {
  group: string;
  scrollUpLabel: string;
  scrollUpIcon?: string;
  scrollUpIndex: number;
  scrollUpKey?: string;
  currentLabel: string;
  currentIcon?: string;
  currentIndex: number;
  currentKey?: string;
  scrollDownLabel: string;
  scrollDownIcon?: string;
  scrollDownIndex: number;
  scrollDownKey?: string;
  totalStages: number;
  stages: StageScrollEntry[];
}

/**
 * Builds vertical scroll-wheel stage switch previews per stage group for `char`,
 * showing what scrolling up and scrolling down will activate next alongside the current stage.
 */
export function buildStageScrollPreviews(
  char: Character,
  device: BlockDeviceChannel
): StageScrollPreview[] {
  if (device !== "keyboardMouse") return [];
  const scrollerCfg = getResolvedStageScrollerForCharacter(char, device);
  const scrollCycleMode = scrollerCfg.scrollCycleMode;
  if (!scrollerCfg.enabled || scrollCycleMode === "disabled") return [];

  const blocks = getResolvedBlocksForCharacter(char, device);
  const stageDefs = resolveStageDefinitions(blocks);
  const stageDefByIndex = new Map<number, StageDefinition>(stageDefs.map((d) => [Math.trunc(d.index), d]));
  const items = buildDynamicControlLegend(char, device);
  const byGroup = new Map<string, Map<number, ControlLegendItem[]>>();
  const scrollNumsByGroup = new Map<string, Set<number>>();

  for (const it of items) {
    if (typeof it.stageIndex !== "number" || !Number.isFinite(it.stageIndex)) continue;
    const idx = Math.trunc(it.stageIndex);
    const def = stageDefByIndex.get(idx);
    const group = it.stageGroup && it.stageGroup.trim() ? it.stageGroup.trim() : "default";
    let groupMap = byGroup.get(group);
    if (!groupMap) {
      groupMap = new Map<number, ControlLegendItem[]>();
      byGroup.set(group, groupMap);
      scrollNumsByGroup.set(group, new Set<number>());
    }
    const bucket = groupMap.get(idx) || [];
    bucket.push(it);
    groupMap.set(idx, bucket);
    if (!(def && def.inScrollWheel === false)) {
      scrollNumsByGroup.get(group)!.add(idx);
    }
  }

  const resolveBucketIcon = (it: ControlLegendItem): string | null => {
    if (it.blockType === "throw") return "⚾";
    if (it.varKey === "fireWeapon" || /\bshoot\b/i.test(it.action)) return "🔫";
    if (it.varKey === "consume" || it.varKey === "pickupAndConsume" || /\beat\b/i.test(it.action)) return "🍎";
    if (it.blockType === "laser") return "☢️";
    if (it.varKey === "autoBarfTrigger") return "🤮⚾";
    if (it.blockType === "vomit") return "🤮";
    if (it.blockType === "melee") return "🥊";
    if (it.blockType === "slam") return "💥";
    if (it.blockType === "telepunch" || it.blockType === "telekinesis") return "🔮";
    if (it.blockType === "grapple") return "🪢";
    if (it.blockType === "flight") return "🪽";
    return null;
  };

  const resolveBucketMeta = (bucket: ControlLegendItem[]): { label: string; icon?: string; key?: string } => {
    let customLabel = "";
    let key: string | undefined;
    const actions: string[] = [];
    const icons: string[] = [];

    for (const it of bucket) {
      if (!customLabel && it.stageLabel && it.stageLabel.trim()) {
        customLabel = it.stageLabel.trim();
      }
      if (!key && it.stageKey && !it.stageKeyIsVirtual) {
        key = it.stageKey;
      }
      const act = it.action.trim();
      if (act && !actions.some((a) => a.toLowerCase() === act.toLowerCase())) {
        actions.push(act);
      }
      const ic = resolveBucketIcon(it);
      if (ic && !icons.includes(ic)) {
        icons.push(ic);
      }
    }

    const icon = icons.length > 0 ? icons.join("") : undefined;

    if (customLabel) {
      return { label: customLabel, icon, key };
    }

    // Deduplicate verbose variants (e.g. skip "Grab & Eat" when "Eat" is already present)
    const filteredActions = actions.filter((act) => {
      if (act === "Grab & Eat" && actions.includes("Eat")) return false;
      return true;
    });
    const finalActions = filteredActions.length > 0 ? filteredActions : actions;
    return {
      label: finalActions.slice(0, 2).join(" / ") || "Stage",
      icon,
      key,
    };
  };

  const previews: StageScrollPreview[] = [];
  for (const [group, groupMap] of byGroup.entries()) {
    const allNums = Array.from(groupMap.keys()).sort((a, b) => a - b);
    const scrollNums = Array.from(scrollNumsByGroup.get(group) ?? []).sort((a, b) => a - b);
    if (scrollNums.length < 2) continue;

    const curStage = char.getStage(group);
    const matchedActive = allNums.find((n) => `#${n}` === curStage);
    const curIdx = matchedActive !== undefined ? matchedActive : scrollNums[0];
    const curPosInScroll = scrollNums.findIndex((n) => `#${n}` === curStage);

    // InputManager emits -1 on scroll up and +1 on scroll down; ModularBlockEvaluator flips sign when inverted.
    const upStep = scrollCycleMode === "inverted" ? 1 : -1;
    const downStep = scrollCycleMode === "inverted" ? -1 : 1;
    const upPos = curPosInScroll >= 0
      ? (((curPosInScroll + upStep) % scrollNums.length) + scrollNums.length) % scrollNums.length
      : (scrollCycleMode === "inverted" ? 0 : scrollNums.length - 1);
    const downPos = curPosInScroll >= 0
      ? (((curPosInScroll + downStep) % scrollNums.length) + scrollNums.length) % scrollNums.length
      : (scrollCycleMode === "inverted" ? scrollNums.length - 1 : 0);

    const upIdx = scrollNums[upPos];
    const downIdx = scrollNums[downPos];

    const upMeta = resolveBucketMeta(groupMap.get(upIdx) || []);
    const curMeta = resolveBucketMeta(groupMap.get(curIdx) || []);
    const downMeta = resolveBucketMeta(groupMap.get(downIdx) || []);

    const orderedNums = scrollCycleMode === "inverted" ? [...allNums].reverse() : allNums;
    const stages: StageScrollEntry[] = orderedNums.map((n) => {
      const meta = resolveBucketMeta(groupMap.get(n) || []);
      return {
        index: n,
        label: meta.label,
        ...(meta.icon ? { icon: meta.icon } : {}),
        ...(meta.key ? { key: meta.key } : {}),
        active: n === curIdx,
      };
    });

    previews.push({
      group,
      scrollUpLabel: upMeta.label,
      ...(upMeta.icon ? { scrollUpIcon: upMeta.icon } : {}),
      scrollUpIndex: upIdx,
      ...(upMeta.key ? { scrollUpKey: upMeta.key } : {}),
      currentLabel: curMeta.label,
      ...(curMeta.icon ? { currentIcon: curMeta.icon } : {}),
      currentIndex: curIdx,
      ...(curMeta.key ? { currentKey: curMeta.key } : {}),
      scrollDownLabel: downMeta.label,
      ...(downMeta.icon ? { scrollDownIcon: downMeta.icon } : {}),
      scrollDownIndex: downIdx,
      ...(downMeta.key ? { scrollDownKey: downMeta.key } : {}),
      totalStages: scrollNums.length,
      stages,
    });
  }

  return previews;
}

/**
 * Generates a lightweight string signature so HUD callers only rewrite DOM when the legend changes.
 */
export function computeLegendSignature(
  items: ControlLegendItem[],
  charId: string,
  device: BlockDeviceChannel
): string {
  return `${getControlSchemaRevision()}|${charId}|${device}|${items
    .map((it) => {
      const mk = it.moveKeyCodes
        ? `${it.moveKeyCodes.up || ""},${it.moveKeyCodes.down || ""},${it.moveKeyCodes.left || ""},${it.moveKeyCodes.right || ""}`
        : "";
      return `${it.id}:${it.stageKey || ""}:${it.stageIndex ?? ""}:${it.stageActive ? "1" : "0"}:${it.stageLabel || ""}:${mk}:${it.keys.join("+")}=${it.action}`;
    })
    .join(";")}`;
}

function escapeHtml(str: string): string {
  return (str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function getBadgeClassForKey(token: string, device: BlockDeviceChannel): string {
  if (device === "gamepad") return "pad-badge";
  if (device === "touch") return "pad-badge";
  if (
    token === "LMB" ||
    token === "RMB" ||
    token === "MMB" ||
    token === "M4" ||
    token === "M5" ||
    token === "Scroll" ||
    token === "Mouse" ||
    token === "Mouse ↕"
  ) {
    return "mouse-badge";
  }
  return "kb-badge";
}

/**
 * Renders dynamic legend items either as compact viewport chips ("strip") or rows ("list" / "modal").
 */
export function renderLegendItemsHtml(
  items: ControlLegendItem[],
  variant: "strip" | "list" | "modal"
): string {
  if (items.length === 0) {
    if (variant === "strip") return "";
    return `<div class="dynamic-controls-empty" style="font-size: 0.72rem; color: #64748b; font-style: italic; padding: 6px 4px;">No visible controls bound for this mode.</div>`;
  }

  if (variant === "list") {
    return items
      .map((item) => {
        const stageHtml = item.stageKey
          ? `<span class="key-badge ${getBadgeClassForKey(item.stageKey, item.device)} ctrl-stage-badge">${escapeHtml(item.stageKey)}</span><span class="ctrl-stage-arrow">→</span>`
          : "";
        const keyHtml = stageHtml + item.keys
          .map((k) => `<span class="key-badge ${getBadgeClassForKey(k, item.device)}">${escapeHtml(k)}</span>`)
          .join(`<span class="ctrl-plus">+</span>`);
        const extraClass = item.stageKey
          ? (item.stageActive ? " ctrl-legend-staged ctrl-legend-stage-active" : " ctrl-legend-staged")
          : "";
        return `
          <div class="mobile-ctrl-row${extraClass}">
            <span class="ctrl-k">${keyHtml}</span>
            <span class="ctrl-v">${escapeHtml(item.action)}</span>
          </div>
        `;
      })
      .join("");
  }

  if (variant === "modal") {
    return items
      .map((item) => {
        const stageHtml = item.stageKey
          ? `<span class="key-badge ${getBadgeClassForKey(item.stageKey, item.device)} ctrl-stage-badge">${escapeHtml(item.stageKey)}</span><span class="ctrl-stage-arrow">→</span>`
          : "";
        const keyHtml = stageHtml + item.keys
          .map((k) => `<span class="key-badge ${getBadgeClassForKey(k, item.device)}">${escapeHtml(k)}</span>`)
          .join(" + ");
        const extraClass = item.stageKey
          ? (item.stageActive ? " ctrl-legend-staged ctrl-legend-stage-active" : " ctrl-legend-staged")
          : "";
        return `
          <div class="guide-row${extraClass}">
            <span class="guide-keys">${keyHtml}</span>
            <div class="guide-desc"><strong>${escapeHtml(item.action)}</strong></div>
          </div>
        `;
      })
      .join("");
  }

  // variant === "strip"
  return items
    .map((item) => {
      const stageHtml = item.stageKey
        ? `<span class="key-badge ${getBadgeClassForKey(item.stageKey, item.device)} ctrl-stage-badge">${escapeHtml(item.stageKey)}</span><span class="ctrl-stage-arrow">→</span>`
        : "";
      const keyHtml = stageHtml + item.keys
        .map((k) => `<span class="key-badge ${getBadgeClassForKey(k, item.device)}">${escapeHtml(k)}</span>`)
        .join(`<span class="ctrl-plus">+</span>`);
      const extraClass = item.stageKey
        ? (item.stageActive ? " ctrl-legend-staged ctrl-legend-stage-active" : " ctrl-legend-staged")
        : "";
      const titleText = item.stageKey
        ? `${item.stageKey} → ${item.keys.join(" + ")}: ${item.action}${item.stageActive ? " (Active)" : ""}`
        : `${item.keys.join(" + ")}: ${item.action}`;
      return `
        <span class="ctrl-legend-chip${extraClass}" title="${escapeHtml(titleText)}">
          <span class="ctrl-legend-keys">${keyHtml}</span>
          <span class="ctrl-legend-action">${escapeHtml(item.action)}</span>
        </span>
      `;
    })
    .join("");
}
