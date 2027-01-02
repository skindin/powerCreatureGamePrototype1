import {
  getStanceDisabledBlockTypes,
  getSlotStageId,
  resolveStageScrollerSettings,
  collectActiveBlockSlots,
  hasExplicitStageDefinitions,
  resolveStageDefinitions,
  type ControlBlock,
  type ControlExecutionContext,
  type BlockInputSlot,
  type WalkSprintControlBlock,
  type RollMovementControlBlock,
  type JumpControlBlock,
  type FlightControlBlock,
  type TelekinesisControlBlock,
  type GrappleControlBlock,
  type MeleeControlBlock,
  type TelepunchControlBlock,
  type SlamControlBlock,
  type VomitControlBlock,
  type LaserControlBlock,
  type ThrowControlBlock,
  type ItemInteractionControlBlock,
  type FacingControlBlock,
  type CursorControlBlock,
  type StageScrollerControlBlock,
  type LocomotionStanceControlBlock,
  type ControllerAimInputMode,
  type ControllerAimModeOverride,
  type StickCursorAnchorMode,
  type StickCursorPreset,
  type RawVectorPreset,
  type InputSlotStageMode,
} from "./ControlSchemaTypes.js";
import type { InputManager } from "../../ui/InputManager.js";
import { InputPressTokenManager } from "./InputPressTokenManager.js";
import type { PlayerInputPacket } from "../../engine/physics/StateHistoryBuffer.js";
import { ThrowCapability } from "../../character/capabilities/ThrowCapability.js";
import { ConsumeModule } from "../../character/ConsumeModule.js";
import { VomitCapability } from "../../character/capabilities/VomitCapability.js";
import { GrappleCapability } from "../../character/capabilities/GrappleCapability.js";
import { TelekinesisCapability } from "../../character/capabilities/TelekinesisCapability.js";
import { FlightCapability } from "../../character/capabilities/FlightCapability.js";
import { SlamCapability } from "../../character/capabilities/SlamCapability.js";
import { RollMovementCapability } from "../../character/capabilities/RollMovementCapability.js";
import { ControlSchemaArbiter } from "./ControlSchemaArbiter.js";
import { ControlBlockInheritance } from "./ControlBlockInheritance.js";
import { isBlockRelevantToCharacter } from "./ControlLegendBuilder.js";
import { BulletManager } from "../../engine/bullet/BulletManager.js";
import {
  DEFAULT_STICK_CURSOR_PRESETS,
  DEFAULT_RAW_VECTOR_PRESETS,
} from "./presets/DefaultControlSchemas.js";
import {
  projectStickToViewportEdge,
  projectDirectionToViewport,
  resolveRawVectorPresetMaxDistance,
  type RawStickViewportProjection,
} from "./RawVectorAimHelper.js";

/**
 * ModularBlockEvaluator executes prebuilt, intuitive Control Blocks.
 * Each gameplay capability (Locomotion, Item Interaction, Throwing, Melee, Laser, Facing)
 * is represented as a self-contained ControlBlock with its own tailored prebuilt logic.
 */
export class ModularBlockEvaluator {
  private static accumulators: Map<string, number> = new Map();
  public static activeRawDragBlockId: string | null = null;

  public static getAccumulatorValue(id: string, defaultValue: number = 0.5): number {
    if (!this.accumulators.has(id)) {
      this.accumulators.set(id, defaultValue);
    }
    return this.accumulators.get(id)!;
  }

  public static setAccumulatorValue(id: string, value: number): void {
    this.accumulators.set(id, value);
  }

  public static evaluateBlocks(
    rawBlocks: ControlBlock[],
    execCtx: ControlExecutionContext,
    input: InputManager
  ): PlayerInputPacket {
    const char = execCtx.character;
    const deviceChannel = execCtx.touchStates
      ? "touch"
      : execCtx.gamepadStates
        ? "gamepad"
        : "keyboardMouse";
    (char as any)._lastControlDevice = deviceChannel;
    const ownerPrefabId = char.prefabId || (char.id.startsWith("archetype_") ? char.id.replace("archetype_", "prefab_") : undefined);
    const resolvedBlocks = ControlBlockInheritance.resolveBlocks(rawBlocks, deviceChannel, ownerPrefabId);
    const disabledByStancePreEval = getStanceDisabledBlockTypes(resolvedBlocks, char.locomotionMode);
    const blocks = disabledByStancePreEval.size > 0
      ? resolvedBlocks.map((b) => (b && disabledByStancePreEval.has(b.type) ? { ...b, enabled: false } : b))
      : resolvedBlocks;
    const now = performance.now();
    const isEditMode = typeof window !== "undefined" && Boolean((window as any).__DEV_PANEL_OPEN);

    const playerId = execCtx.touchStates
      ? "touch"
      : execCtx.gamepadStates
        ? `gamepad-${execCtx.gamepadStates.slotIndex}`
        : (char.playerId || "keyboard");
    const tokens = InputPressTokenManager.getInstance(playerId);
    const currentDownKeys = new Set<string>();

    if (execCtx.touchStates) {
      for (const tc of execCtx.touchStates.getActiveCodes()) currentDownKeys.add(tc);
    } else if (!execCtx.gamepadStates) {
      for (const k of input.getActiveKeys()) currentDownKeys.add(k);
      if (execCtx.isMouseButtonDown(0)) currentDownKeys.add("MouseLeft");
      if (execCtx.isMouseButtonDown(1)) currentDownKeys.add("MouseMiddle");
      if (execCtx.isMouseButtonDown(2)) currentDownKeys.add("MouseRight");
    } else {
      // Gamepad button edge registration strictly for this specific controller slot
      for (let b = 0; b <= 16; b++) {
        const val = execCtx.gamepadStates.getValue ? execCtx.gamepadStates.getValue(b) : 0;
        if (execCtx.gamepadStates.isDown(b) || val > 0.15) {
          const gpCode = ControlSchemaArbiter.formatGamepadButtonIndex(b);
          currentDownKeys.add(gpCode);
        }
      }
    }
    tokens.update(currentDownKeys, now);

    const getTouchWidgetId = (code?: string | null): string | null => {
      if (!code || !code.startsWith("Touch:")) return null;
      const parts = code.split(":");
      return parts.length >= 2 && parts[1] ? parts[1] : null;
    };
    const getTouchVector = (code?: string | null) => {
      if (!execCtx.touchStates || !code) return { x: 0, y: 0 };
      return execCtx.touchStates.getVector(code);
    };
    const getTouchDelta = (code?: string | null) => {
      if (!execCtx.touchStates || !code) return { x: 0, y: 0 };
      return execCtx.touchStates.getDelta(code);
    };

    const isCodeJustReleased = (c: string): boolean => {
      if (c.startsWith("Touch:")) {
        return execCtx.touchStates ? execCtx.touchStates.justReleased(c) : false;
      }
      if (c.startsWith("Gamepad")) {
        const btn = ControlSchemaArbiter.parseGamepadButtonCode(c);
        if (btn >= 0 && execCtx.gamepadStates) {
          return execCtx.gamepadStates.justReleased(btn);
        }
        return false;
      }
      if (c.startsWith("Mouse")) {
        const idx = c === "MouseLeft" ? 0 : c === "MouseMiddle" ? 1 : c === "MouseRight" ? 2 : -1;
        return idx >= 0 ? execCtx.mouseStates?.justReleased(idx) ?? false : false;
      }
      return execCtx.keyStates?.justReleased(c) ?? false;
    };

    // Helper to query whether a raw input code (keyboard, mouse, gamepad, touch) is physically held down
    const isButtonCodePhysicallyDown = (code: string | undefined | null): boolean => {
      if (!code) return false;
      if (code.startsWith("Touch:")) {
        return Boolean(execCtx.touchStates?.isDown(code));
      }
      if (code.startsWith("Gamepad")) {
        const btn = ControlSchemaArbiter.parseGamepadButtonCode(code);
        if (btn >= 0) {
          if (execCtx.gamepadStates?.getValue && execCtx.gamepadStates.getValue(btn) > 0.15) return true;
          if (execCtx.getGamepadButtonValue && execCtx.getGamepadButtonValue(execCtx.gamepadStates?.slotIndex ?? 0, btn) > 0.15) return true;
          if (execCtx.gamepadStates?.isDown && execCtx.gamepadStates.isDown(btn)) return true;
        }
      } else if (code.startsWith("Mouse")) {
        const idx = code === "MouseLeft" ? 0 : code === "MouseMiddle" ? 1 : code === "MouseRight" ? 2 : -1;
        if (idx >= 0) {
          if (execCtx.isMouseButtonDown(idx)) return true;
          if (execCtx.mouseStates?.isDown && execCtx.mouseStates.isDown(idx)) return true;
        }
      } else {
        if (tokens.isDown(code) || (execCtx.keyStates?.isDown && execCtx.keyStates.isDown(code))) return true;
      }
      return false;
    };

    const defaultCleanForIntent = (intent: string): boolean => {
      if (
        intent.includes("forward") ||
        (intent.includes("sprint") && !intent.includes("Toggle")) ||
        intent.includes("aim") ||
        intent.includes("consume") ||
        intent.includes("laser.fire") ||
        intent.includes("gun.fire") ||
        intent.includes("vomit.deposit") ||
        intent.includes("jump") ||
        intent.includes("flight.ascend") ||
        intent.includes("flight.descend") ||
        intent.includes("flight.hold") ||
        intent.includes("flight.dashAim") ||
        intent.includes("tk.floatHold") ||
        intent.includes("roll.brake") ||
        intent.includes("slam.hold")
      ) {
        return false;
      }
      return true;
    };

    const getSlotAnalogValue = (slot?: BlockInputSlot | null): number => {
      if (!slot || !slot.code) return 0;
      if (!isSlotStageSatisfied(slot) || isSlotStageLocked(slot)) return 0;
      if (slot.code.startsWith("Touch:")) {
        return execCtx.touchStates ? execCtx.touchStates.getValue(slot.code) : 0;
      }
      if (slot.code.startsWith("Gamepad")) {
        const btn = ControlSchemaArbiter.parseGamepadButtonCode(slot.code);
        if (btn >= 0) {
          if (execCtx.gamepadStates?.getValue) {
            return execCtx.gamepadStates.getValue(btn);
          }
          if (execCtx.getGamepadButtonValue) {
            return execCtx.getGamepadButtonValue(execCtx.gamepadStates?.slotIndex ?? 0, btn);
          }
          return execCtx.gamepadStates?.isDown(btn) ? 1.0 : 0.0;
        }
        return 0;
      }
      if (slot.code.startsWith("Mouse")) {
        const idx = slot.code === "MouseLeft" ? 0 : slot.code === "MouseMiddle" ? 1 : slot.code === "MouseRight" ? 2 : -1;
        return (idx >= 0 && execCtx.mouseStates?.isDown(idx)) ? 1.0 : 0.0;
      }
      return tokens.isDown(slot.code) ? 1.0 : 0.0;
    };

    // --- Staged Input State Machine (Per-Slot Direct vs. Staged) ---
    const isCodeDownRaw = (code?: string | null): boolean => {
      if (!code) return false;
      if (tokens.isDown(code)) return true;
      if (code === "GamepadLT" || code === "GamepadRT") {
        const btn = ControlSchemaArbiter.parseGamepadButtonCode(code);
        if (btn >= 0) {
          const val = execCtx.gamepadStates?.getValue
            ? execCtx.gamepadStates.getValue(btn)
            : (execCtx.getGamepadButtonValue ? execCtx.getGamepadButtonValue(execCtx.gamepadStates?.slotIndex ?? 0, btn) : 0);
          return val > 0.15;
        }
      }
      return false;
    };

    const stageDefs = resolveStageDefinitions(blocks);
    const scrollerBlkForStages = blocks.find(
      (blk): blk is StageScrollerControlBlock => Boolean(blk && blk.enabled && blk.type === "stageScroller")
    );
    const explicitCentralIndices = new Set<number>(
      Array.isArray(scrollerBlkForStages?.stages)
        ? scrollerBlkForStages!.stages
          .filter((d) => d && typeof d.index === "number" && Number.isFinite(d.index))
          .map((d) => Math.max(1, Math.trunc(d.index)))
        : []
    );
    const useCentralizedStages = hasExplicitStageDefinitions(blocks);

    // Pre-scan relevant enabled blocks for direct trigger codes vs used centralized stage indices
    const directTriggerCodes = new Set<string>();
    const relevantStagedSlots: BlockInputSlot[] = [];
    const usedCentralStageIndices = new Set<number>();
    for (const blk of blocks) {
      if (!blk || !blk.enabled) continue;
      if (!isBlockRelevantToCharacter(blk, char, deviceChannel)) continue;
      for (const { slot } of collectActiveBlockSlots(blk)) {
        if (!slot) continue;
        if (slot.inputMode !== "staged") {
          if (slot.code && slot.code.trim()) {
            directTriggerCodes.add(slot.code.trim());
          }
          continue;
        }
        relevantStagedSlots.push(slot);
        if (typeof slot.stageIndex === "number" && Number.isFinite(slot.stageIndex)) {
          usedCentralStageIndices.add(Math.max(1, Math.trunc(slot.stageIndex)));
        }
      }
    }

    const getStageGroupName = (slot?: BlockInputSlot | null): string => {
      if (
        useCentralizedStages &&
        slot?.inputMode === "staged" &&
        typeof slot.stageIndex === "number" &&
        Number.isFinite(slot.stageIndex) &&
        explicitCentralIndices.has(Math.max(1, Math.trunc(slot.stageIndex)))
      ) {
        return "default";
      }
      return slot?.stageGroup && slot.stageGroup.trim() ? slot.stageGroup.trim() : "default";
    };

    interface StageGroupRegistryEntry {
      stageIds: Set<string>;
      indexedStageNums: number[];
      stageCodeToStageIds: Map<string, string[]>;
      defaultStageId: string | null;
      stageModeById: Map<string, InputSlotStageMode>;
      triggerCodesById: Map<string, Set<string>>;
    }
    const stageRegistry = new Map<string, StageGroupRegistryEntry>();
    const indexedSetsByGroup = new Map<string, Set<number>>();
    const excludedWheelSetsByGroup = new Map<string, Set<number>>();
    let allStageCodes = new Set<string>();
    const modePriority: Record<InputSlotStageMode, number> = { switch: 1, toggle: 2, oneShot: 3 };

    const getOrCreateRegistryEntry = (group: string): StageGroupRegistryEntry => {
      let entry = stageRegistry.get(group);
      if (!entry) {
        entry = {
          stageIds: new Set<string>(),
          indexedStageNums: [],
          stageCodeToStageIds: new Map<string, string[]>(),
          defaultStageId: null,
          stageModeById: new Map<string, InputSlotStageMode>(),
          triggerCodesById: new Map<string, Set<string>>(),
        };
        stageRegistry.set(group, entry);
        indexedSetsByGroup.set(group, new Set<number>());
        excludedWheelSetsByGroup.set(group, new Set<number>());
      }
      return entry;
    };

    const addStageCodeMapping = (entry: StageGroupRegistryEntry, code: string, stageId: string) => {
      let list = entry.stageCodeToStageIds.get(code);
      if (!list) {
        list = [];
        entry.stageCodeToStageIds.set(code, list);
      }
      if (!list.includes(stageId)) {
        list.push(stageId);
      }
    };

    if (useCentralizedStages) {
      const defEntry = getOrCreateRegistryEntry("default");
      const defWheelSet = indexedSetsByGroup.get("default")!;
      for (const def of stageDefs) {
        const idx = Math.max(1, Math.trunc(def.index));
        if (!explicitCentralIndices.has(idx)) continue;
        if (!usedCentralStageIndices.has(idx)) continue;
        const stageId = `#${idx}`;
        defEntry.stageIds.add(stageId);
        if (def.inScrollWheel !== false) {
          defWheelSet.add(idx);
        } else {
          excludedWheelSetsByGroup.get("default")!.add(idx);
        }
        if (def.activationCode && def.activationCode.trim()) {
          addStageCodeMapping(defEntry, def.activationCode.trim(), stageId);
        }
        defEntry.stageModeById.set(stageId, def.mode || "switch");
        if (def.isDefault && !defEntry.defaultStageId) {
          defEntry.defaultStageId = stageId;
        }
      }
    }

    for (const slot of relevantStagedSlots) {
      const stageId = getSlotStageId(slot);
      if (!stageId) continue;
      const group = getStageGroupName(slot);
      const entry = getOrCreateRegistryEntry(group);
      const isManagedByCentral =
        useCentralizedStages &&
        group === "default" &&
        typeof slot.stageIndex === "number" &&
        Number.isFinite(slot.stageIndex) &&
        explicitCentralIndices.has(Math.max(1, Math.trunc(slot.stageIndex)));

      if (!isManagedByCentral) {
        entry.stageIds.add(stageId);
        if (typeof slot.stageIndex === "number" && Number.isFinite(slot.stageIndex)) {
          const sIdx = Math.max(1, Math.trunc(slot.stageIndex));
          if (slot.stageInScrollWheel === false) {
            excludedWheelSetsByGroup.get(group)!.add(sIdx);
          } else {
            indexedSetsByGroup.get(group)!.add(sIdx);
          }
        }
        if (slot.stageCode && slot.stageCode.trim()) {
          addStageCodeMapping(entry, slot.stageCode.trim(), stageId);
        }
        if (slot.stageDefault && !entry.defaultStageId) {
          entry.defaultStageId = stageId;
        }
        const candidateMode: InputSlotStageMode = slot.stageMode || "switch";
        const existingMode = entry.stageModeById.get(stageId) || "switch";
        if (modePriority[candidateMode] >= modePriority[existingMode]) {
          entry.stageModeById.set(stageId, candidateMode);
        }
      }
      if (slot.code) {
        let trigSet = entry.triggerCodesById.get(stageId);
        if (!trigSet) {
          trigSet = new Set<string>();
          entry.triggerCodesById.set(stageId, trigSet);
        }
        trigSet.add(slot.code);
      }
    }

    for (const [group, entry] of stageRegistry.entries()) {
      const excludedWheel = excludedWheelSetsByGroup.get(group);
      const nums = Array.from(indexedSetsByGroup.get(group) ?? [])
        .filter((n) => !excludedWheel?.has(n))
        .sort((a, b) => a - b);
      entry.indexedStageNums = nums;
      const onlyStageId = entry.stageIds.size === 1 ? Array.from(entry.stageIds)[0] : null;
      const onlyStageTrigs = onlyStageId ? entry.triggerCodesById.get(onlyStageId) : undefined;
      const hasCompetingDirectSlot = Boolean(
        onlyStageTrigs && Array.from(onlyStageTrigs).some((c) => directTriggerCodes.has(c))
      );
      const onlyStageMode = onlyStageId ? (entry.stageModeById.get(onlyStageId) ?? "switch") : "switch";
      const isSingleStageOverlay = Boolean(
        onlyStageId && !entry.defaultStageId && onlyStageMode !== "switch" && hasCompetingDirectSlot
      );

      if (!entry.defaultStageId && entry.stageIds.size > 0 && !isSingleStageOverlay) {
        const firstSwitchNum = nums.find((n) => (entry.stageModeById.get(`#${n}`) ?? "switch") === "switch");
        if (firstSwitchNum !== undefined) {
          entry.defaultStageId = `#${firstSwitchNum}`;
        } else if (nums.length > 0) {
          entry.defaultStageId = `#${nums[0]}`;
        } else {
          entry.defaultStageId = Array.from(entry.stageIds)[0];
        }
      }

      // If this group only has a single non-overlay stage, don't let its inherited activation key disarm it or steal keys (e.g. KeyC Walk/Roll toggle)
      if (onlyStageId && !hasCompetingDirectSlot && onlyStageMode !== "oneShot") {
        entry.stageCodeToStageIds.clear();
      }
    }

    allStageCodes = new Set<string>();
    for (const entry of stageRegistry.values()) {
      for (const sCode of entry.stageCodeToStageIds.keys()) {
        allStageCodes.add(sCode);
      }
    }

    if (!(char as any)._prevStageKeyDown) (char as any)._prevStageKeyDown = {};
    if (!(char as any)._stageGroupInitialized) (char as any)._stageGroupInitialized = {};
    if (!(char as any)._stageExplicitlyDisarmed) (char as any)._stageExplicitlyDisarmed = {};
    if (!(char as any)._stagePrevBeforeToggle) (char as any)._stagePrevBeforeToggle = {};
    if (!(char as any)._stageSwitchLockedCodes) (char as any)._stageSwitchLockedCodes = new Set<string>();
    if (!(char as any)._oneShotArmedExecutions) (char as any)._oneShotArmedExecutions = {};

    const prevStageKeyDown = (char as any)._prevStageKeyDown as Record<string, boolean>;
    const stageGroupInitialized = (char as any)._stageGroupInitialized as Record<string, boolean>;
    const stageExplicitlyDisarmed = (char as any)._stageExplicitlyDisarmed as Record<string, boolean>;
    const stagePrevBeforeToggle = (char as any)._stagePrevBeforeToggle as Record<string, string>;
    const stageSwitchLockedCodes = (char as any)._stageSwitchLockedCodes as Set<string>;
    const oneShotArmedExecutions = (char as any)._oneShotArmedExecutions as Record<
      string,
      { stageId: string; triggerCode: string | null }
    >;

    // Unlock trigger codes as soon as physically released after a stage switch
    for (const lockedCode of [...stageSwitchLockedCodes]) {
      if (!isCodeDownRaw(lockedCode)) {
        stageSwitchLockedCodes.delete(lockedCode);
      }
    }

    // Disarm completed one-shot staged actions once their execution trigger is released
    for (const [group, pending] of Object.entries(oneShotArmedExecutions)) {
      if (!pending.triggerCode || !isCodeDownRaw(pending.triggerCode)) {
        delete oneShotArmedExecutions[group];
        const entry = stageRegistry.get(group);
        if (char.getStage(group) === pending.stageId) {
          const fallback = entry?.defaultStageId && entry.defaultStageId !== pending.stageId
            ? entry.defaultStageId
            : "none";
          char.setStage(group, fallback);
          stageExplicitlyDisarmed[group] = fallback === "none";
        }
      }
    }

    // Initialize defaults and sanitize invalid stages (e.g. creature switch or stance gate)
    for (const [group, entry] of stageRegistry.entries()) {
      if (!stageGroupInitialized[group]) {
        stageGroupInitialized[group] = true;
        stageExplicitlyDisarmed[group] = false;
        char.setStage(group, entry.defaultStageId ?? "none");
      } else {
        const curStage = char.getStage(group);
        if (curStage !== "none" && !entry.stageIds.has(curStage)) {
          stageExplicitlyDisarmed[group] = false;
          char.setStage(group, entry.defaultStageId ?? "none");
        } else if (curStage === "none" && entry.defaultStageId && !stageExplicitlyDisarmed[group]) {
          char.setStage(group, entry.defaultStageId);
        }
      }
    }

    const applyStageSwitchCleanup = (nextStageId: string | null, entry?: StageGroupRegistryEntry) => {
      if (nextStageId && entry) {
        const trigCodes = entry.triggerCodesById.get(nextStageId);
        if (trigCodes) {
          for (const tc of trigCodes) {
            if (isCodeDownRaw(tc)) {
              stageSwitchLockedCodes.add(tc);
            }
          }
        }
      }
      // Cancel in-progress aim/charge previews cleanly so switching mid-aim never misfires
      char.isChargingThrow = false;
      char.isHoldingThrowRelease = false;
      char.isAimingWallClear = false;
      char.isTriggerPullThrowing = false;
      char.isPowerThrowCharging = false;
      char.isAimingTrajectory = false;
      char.throwChargeStartTime = null;
      char.throwChargeProgress = 0;
      char.powerThrowChargeStartTime = null;
      char.powerThrowChargeProgress = 0;
      (char as any).isChargingVomit = false;
      (char as any).isHoldingVomitRelease = false;
      (char as any).isVomitAiming = false;
      (char as any).isAimingVomitWallClear = false;
      char.isLaserAiming = false;
      char.isLaserFiring = false;
      (char as any)._lockedLaserAimAngle = null;
      (char as any)._lockedThrowAimAngle = null;
      (char as any)._lockedGunAimAngle = null;
      (char as any)._activeGunAimAngle = null;
      (char as any).isHoldingGunFire = false;
      (char as any)._isAutoBarfActive = false;
      char.isAutoBarfPreview = false;
      (char as any)._wasNormalDepositHeld = false;
      (char as any)._normalDepositPressStartMs = 0;
      (char as any)._hasAutoBarfTargetBeforeNormalPress = false;
      (char as any)._autoBarfTargetEnergyBeforeNormalPress = null;
      (char as any).isTkRawAimLocked = false;
      (char as any)._tkRawAimAwaitingStickRecenter = false;
      (char as any)._wasTkRawAimSession = false;
    };

    // Process Mouse Wheel stage cycling (automatically counts valid integer slots & loops)
    if (!execCtx.gamepadStates) {
      const stageScrollerSettings = resolveStageScrollerSettings(blocks, execCtx.schema?.keyboardMouse);
      const scrollCycleMode = stageScrollerSettings.scrollCycleMode;
      const notchesPerStage = stageScrollerSettings.notchesPerStage;
      const rawWheelNotches = input.consumeWheelNotchDelta();
      let wheelConsumedByStageCycle = false;
      if (scrollCycleMode === "disabled") {
        (char as any)._stageWheelNotchAccum = 0;
      } else if (rawWheelNotches !== 0) {
        if (notchesPerStage > 1 && now - ((char as any)._stageWheelLastNotchMs ?? 0) > 400) {
          (char as any)._stageWheelNotchAccum = 0;
        }
        (char as any)._stageWheelLastNotchMs = now;
        const stepDir = scrollCycleMode === "inverted" ? -rawWheelNotches : rawWheelNotches;
        let accum = ((char as any)._stageWheelNotchAccum ?? 0) + stepDir;
        const stageSteps = Math.trunc(accum / notchesPerStage);
        if (stageSteps !== 0) {
          accum -= stageSteps * notchesPerStage;
        }
        (char as any)._stageWheelNotchAccum = accum;

        for (const [group, entry] of stageRegistry.entries()) {
          if (entry.indexedStageNums.length < 2) continue;
          wheelConsumedByStageCycle = true;
          if (stageSteps === 0) continue;
          const nums = entry.indexedStageNums;
          const curStage = char.getStage(group);
          const curPos = nums.findIndex((n) => `#${n}` === curStage);
          const nextPos = curPos < 0
            ? (stageSteps > 0 ? 0 : nums.length - 1)
            : (((curPos + stageSteps) % nums.length) + nums.length) % nums.length;
          const nextStageId = `#${nums[nextPos]}`;
          if (nextStageId !== curStage) {
            char.setStage(group, nextStageId);
            stageExplicitlyDisarmed[group] = false;
            delete stagePrevBeforeToggle[group];
            delete oneShotArmedExecutions[group];
            applyStageSwitchCleanup(nextStageId, entry);
          }
        }
      }
      if (wheelConsumedByStageCycle) {
        input.arcModulationDeltaY = 0;
      }
    }

    // Process stage key rising edges
    for (const stageCode of allStageCodes) {
      const isDownNow = isCodeDownRaw(stageCode);
      const wasDown = Boolean(prevStageKeyDown[stageCode]);
      prevStageKeyDown[stageCode] = isDownNow;
      if (isDownNow && !wasDown && !tokens.isConsumed(stageCode)) {
        let switchedAnyGroup = false;
        let matchedAnyStageKey = false;
        let switchedTargetId: string | null = null;
        let switchedEntry: StageGroupRegistryEntry | undefined;
        for (const [group, entry] of stageRegistry.entries()) {
          const targets = entry.stageCodeToStageIds.get(stageCode);
          if (!targets || targets.length === 0) continue;
          matchedAnyStageKey = true;
          const prevStage = char.getStage(group);
          if (targets.length === 1) {
            const targetStageId = targets[0];
            const mode = entry.stageModeById.get(targetStageId) ?? "switch";
            if (prevStage === targetStageId) {
              if (mode === "toggle") {
                const savedPrev = stagePrevBeforeToggle[group];
                const fallback = (savedPrev && savedPrev !== targetStageId && entry.stageIds.has(savedPrev))
                  ? savedPrev
                  : (entry.defaultStageId && entry.defaultStageId !== targetStageId
                    ? entry.defaultStageId
                    : "none");
                delete stagePrevBeforeToggle[group];
                char.setStage(group, fallback);
                stageExplicitlyDisarmed[group] = fallback === "none";
                switchedAnyGroup = true;
                switchedTargetId = fallback;
                switchedEntry = entry;
              }
            } else {
              if (mode === "toggle" && prevStage && prevStage !== "none" && entry.stageIds.has(prevStage)) {
                stagePrevBeforeToggle[group] = prevStage;
              } else {
                delete stagePrevBeforeToggle[group];
              }
              char.setStage(group, targetStageId);
              stageExplicitlyDisarmed[group] = false;
              delete oneShotArmedExecutions[group];
              switchedAnyGroup = true;
              switchedTargetId = targetStageId;
              switchedEntry = entry;
            }
          } else {
            const pos = targets.indexOf(prevStage);
            const savedPrev = stagePrevBeforeToggle[group];
            const nextId = pos >= 0
              ? targets[(pos + 1) % targets.length]
              : (savedPrev && savedPrev !== prevStage && entry.stageIds.has(savedPrev)
                ? savedPrev
                : (targets.find((id) => id !== prevStage) ?? targets[0]));
            delete stagePrevBeforeToggle[group];
            char.setStage(group, nextId);
            stageExplicitlyDisarmed[group] = false;
            delete oneShotArmedExecutions[group];
            switchedAnyGroup = true;
            switchedTargetId = nextId;
            switchedEntry = entry;
          }
        }
        if (switchedAnyGroup) {
          (char as any)._stageWheelNotchAccum = 0;
          applyStageSwitchCleanup(switchedTargetId, switchedEntry);
        }
        if (switchedAnyGroup || matchedAnyStageKey) {
          tokens.consume(stageCode, "stage-switcher", "stage.switch");
        }
      }
    }

    const isSlotStageSatisfied = (slot?: BlockInputSlot | null): boolean => {
      const sid = getSlotStageId(slot);
      if (!sid) return true;
      return char.getStage(getStageGroupName(slot)) === sid;
    };

    const isSlotStageLocked = (slot?: BlockInputSlot | null, defaultRequireClean: boolean = false): boolean => {
      if (!slot || slot.inputMode !== "staged" || !slot.code) return false;
      const requireClean = slot.requireCleanPress !== undefined ? slot.requireCleanPress : defaultRequireClean;
      if (!requireClean) return false;
      return stageSwitchLockedCodes.has(slot.code);
    };

    const isSlotActive = (
      slot: BlockInputSlot | undefined | null,
      triggerMode: "down" | "hold" | "up" = "down",
      defaultRequireClean: boolean = true,
      blockId: string = "",
      intent: string = ""
    ): boolean => {
      if (!slot || !slot.code) return false;
      if (!isSlotStageSatisfied(slot) || isSlotStageLocked(slot, defaultRequireClean)) return false;
      // All gate modifier buttons must be currently down
      if (slot.gateButtons && slot.gateButtons.length > 0) {
        const allGatesDown = slot.gateButtons.every((g) => tokens.isDown(g));
        if (!allGatesDown) return false;
      }

      const requireClean = slot.requireCleanPress !== undefined
        ? slot.requireCleanPress
        : defaultRequireClean;

      // Analog trigger detection (GamepadLT / GamepadRT)
      const isAnalogTrigger = slot.code === "GamepadLT" || slot.code === "GamepadRT";
      const analogVal = isAnalogTrigger ? getSlotAnalogValue(slot) : 0;
      const isAnalogPulled = analogVal > 0.15;
      const isCodeDown = tokens.isDown(slot.code) || isAnalogPulled;

      // Track analog trigger transition cleanly across all frames
      let isAnalogJustPulled = false;
      let isAnalogJustReleased = false;
      if (isAnalogTrigger) {
        const prevAnalog = (char as any)[`_prevAnalog_${slot.code}`] ?? 0;
        (char as any)[`_prevAnalog_${slot.code}`] = analogVal;
        isAnalogJustPulled = prevAnalog <= 0.15 && isAnalogPulled;
        isAnalogJustReleased = prevAnalog > 0.15 && !isAnalogPulled;
      }

      // If the button press was consumed by another module (e.g. pickup claimed LMB),
      // no other block can hold or trigger on it until physically released!
      // Modifier, cursor steer, forward drive, or continuous flight/roll hold intents are non-exclusive
      const isModifierIntent =
        (intent.includes("cursorSteer") && !intent.includes("Toggle")) ||
        intent.includes("cursor.hold") ||
        intent.includes("forwardDrive") ||
        intent.includes("flight.ascend") ||
        intent.includes("flight.descend") ||
        intent.includes("flight.hold") ||
        intent.includes("flight.dashAim") ||
        intent.includes("tk.floatHold") ||
        intent.includes("flight.forward") ||
        intent.includes("roll.brake") ||
        intent.includes("roll.forward") ||
        intent.includes("roll.accelerateInMotion") ||
        (intent.includes("sprint") && !intent.includes("Toggle"));
      if (tokens.isConsumed(slot.code) && !isModifierIntent) {
        if (!tokens.isClaimedBy(slot.code, blockId) || requireClean) {
          return false;
        }
      }

      if (triggerMode === "hold") {
        return isCodeDown;
      } else if (triggerMode === "down") {
        if (!isCodeDown) return false;
        if (requireClean) {
          if (isAnalogTrigger && isAnalogJustPulled && !tokens.isConsumed(slot.code)) {
            return true;
          }
          return tokens.canExecute(slot.code, "requireCleanPress", blockId, intent);
        }
        return true;
      } else if (triggerMode === "up") {
        if (isAnalogTrigger && isAnalogJustReleased) {
          return true;
        }
        if (!isCodeJustReleased(slot.code) && !tokens.wasReleased(slot.code)) return false;
        if (requireClean) {
          return tokens.canExecuteRelease(slot.code, "requireCleanPress", blockId, intent);
        }
        return true;
      }
      return false;
    };

    const isSlotAnyJustReleased = (slot?: BlockInputSlot | null): boolean => {
      if (!slot || !slot.code) return false;
      if (!isSlotStageSatisfied(slot)) return false;
      if (isCodeJustReleased(slot.code) || tokens.wasReleased(slot.code)) return true;
      if (slot.gateButtons && slot.gateButtons.some((g) => isCodeJustReleased(g) || tokens.wasReleased(g))) return true;
      return false;
    };

    const claimSlot = (
      slot: BlockInputSlot | undefined | null,
      blockId: string,
      intent: string,
      isActionExecution: boolean = true
    ): void => {
      if (!slot || !slot.code) return;
      const requireClean = slot.requireCleanPress !== undefined
        ? slot.requireCleanPress
        : defaultCleanForIntent(intent);

      if (requireClean && isActionExecution) {
        tokens.consume(slot.code, blockId, intent);
      } else {
        tokens.claim(slot.code, blockId, intent);
      }

      if (slot.gateButtons) {
        for (const g of slot.gateButtons) {
          tokens.claim(g, blockId, intent);
        }
      }

      const oneShotSid = getSlotStageId(slot);
      if (oneShotSid) {
        const grp = getStageGroupName(slot);
        const effStageMode = stageRegistry.get(grp)?.stageModeById.get(oneShotSid) ?? slot.stageMode;
        if (
          (isActionExecution || intent === "vomit.deposit" || intent === "laser.fire") &&
          effStageMode === "oneShot"
        ) {
          oneShotArmedExecutions[grp] = {
            stageId: oneShotSid,
            triggerCode: slot.code ?? null,
          };
        }
      }
    };

    let moveX = 0;
    let moveY = 0;
    let isSprinting = false;
    let isBraking = false;
    char.isBraking = false;
    let isJumpHeld = false;
    let isGrabHeld = false;
    let isDrop = false;
    let isThrow = false;
    let isSwap = false;
    let isUsingItem = false;
    (char as any).isConsumeStandbyFull = false;
    let isLaserAiming = false;
    let isLaserFiring = false;
    let isMeleeRequested = false;
    let isTelepunchRequested = false;
    let isSlamHeld = false;
    let slamClaimedCode: string | null = null;
    let slamReleasedInAirPunchCode: string | null = null;
    let isVomitAiming = false;
    let isVomitRequested = false;
    let isVomitDepositing = false;
    let vomitDepositRateWatts = 3500;
    let vomitDepositTargetCapEnergy: number | null = null;
    let isAutoBarfActive = false;
    let isAutoBarfPreview = false;
    let autoBarfAimAngle: number | null = null;
    let isAimingTrajectory = false;
    const stickReleaseThrowAimState: { pos: { x: number; y: number } | null } = { pos: null };
    let isGunAimFiring = false;
    let gunAimFacingAngle: number | null = null;
    let activeRawDragThisFrame = false;
    let isSteerCursorActive = false;
    let releasedTkTargetId: string | null = null;
    let releasedGrappleTargetId: string | null = null;
    let shoveExecuted: { targetId: string; angle: number; charge: number } | null = null;
    let firedBullet: {
      bulletId: string;
      gunObjectId: string;
      aimX: number;
      aimY: number;
      x: number;
      y: number;
      z: number;
      vx: number;
      vy: number;
      vz: number;
      gunFacingAngle?: number;
    } | null = null;
    char.isFlightAscendHeld = false;
    char.isFlightDescendHeld = false;
    char.flightAltitudeMode = "manual";
    char.flightCoastHeight = 1.5;
    char.tkElevationMode = "manualDrag";
    char.tkFloatHeight = 1.5;

    // Clear initial pickup press lockout as soon as that button is physically released
    const topPickupCode = (char as any)._pickupPressCode as string | null | undefined;
    if (topPickupCode && !tokens.isDown(topPickupCode) && getSlotAnalogValue({ code: topPickupCode }) <= 0.05) {
      (char as any)._pickupPressCode = null;
    }
    const activePickupLockCode = (char as any)._pickupPressCode as string | null | undefined;

    const tkControlBlock = blocks.find((blk) => blk.enabled && blk.type === "telekinesis") as TelekinesisControlBlock | undefined;
    const flightControlBlock = blocks.find((blk) => blk.enabled && blk.type === "flight") as FlightControlBlock | undefined;
    const rollControlBlock = blocks.find((blk) => blk.enabled && blk.type === "rollMovement") as RollMovementControlBlock | undefined;
    const cursorControlBlock = blocks.find((blk) => blk.enabled && blk.type === "cursor") as CursorControlBlock | undefined;
    const cursorBlockForPresets = blocks.find((blk) => blk && blk.type === "cursor") as CursorControlBlock | undefined;
    char.hasFlightControlBlock = Boolean(flightControlBlock);
    let flightHandledHorizontal = false;
    let rollHandledHorizontal = false;

    // Telekinetic Object Control Mode (configurable on TelekinesisControlBlock, defaults to Throw chargeTrigger / MouseLeft):
    // Freezes the floating object at its current world coordinates while held (on a fresh press after grab),
    // switches the mouse into a virtual reticle anchored from that object to aim throws / shoot direction,
    // and releases back to the object on trigger release (after throw release evaluation finishes).
    const itemBlockForTk = blocks.find((blk) => blk.enabled && blk.type === "itemInteraction") as ItemInteractionControlBlock | undefined;
    const throwBlockForTk = blocks.find((blk) => blk.enabled && blk.type === "throw") as ThrowControlBlock | undefined;
    const isThrowHoldModeForTk =
      throwBlockForTk?.mode === "holdAndRelease" ||
      throwBlockForTk?.mode === "chargeAndRelease" ||
      throwBlockForTk?.mode === "triggerPullForce";
    const isThrowAimTriggerModeForTk =
      throwBlockForTk?.mode === "aimAndFire" ||
      throwBlockForTk?.mode === "aimWallClear";
    const fallbackTkObjCtrlSlot: BlockInputSlot | null =
      (isThrowHoldModeForTk && throwBlockForTk?.chargeTrigger?.code)
        ? { ...throwBlockForTk.chargeTrigger, requireCleanPress: false }
        : ((isThrowAimTriggerModeForTk && throwBlockForTk?.aimTrigger?.code)
          ? { ...throwBlockForTk.aimTrigger, requireCleanPress: false }
          : (!execCtx.gamepadStates
            ? { code: "MouseLeft", requireCleanPress: false }
            : (itemBlockForTk?.fireWeapon?.code
              ? itemBlockForTk.fireWeapon
              : { code: "GamepadRT", requireCleanPress: false })));
    const hasExplicitTkObjCtrl = Boolean(tkControlBlock?.objectControlTrigger?.code);
    const tkObjCtrlSlot: BlockInputSlot | null = hasExplicitTkObjCtrl
      ? tkControlBlock!.objectControlTrigger!
      : fallbackTkObjCtrlSlot;
    const tkObjCtrlCode = tkObjCtrlSlot?.code ?? null;
    const tkObjCtrlOwnerId = tkControlBlock?.id || throwBlockForTk?.id || itemBlockForTk?.id || "tk-default";
    const blockedByInitialPickup = Boolean(activePickupLockCode && tkObjCtrlCode && activePickupLockCode === tkObjCtrlCode);

    const isTkObjectControlTriggerDown = !blockedByInitialPickup &&
      isSlotStageSatisfied(tkObjCtrlSlot) &&
      !isSlotStageLocked(tkObjCtrlSlot) &&
      Boolean(
        tkObjCtrlSlot?.code && (
          (!hasExplicitTkObjCtrl && !execCtx.gamepadStates && tkObjCtrlCode === "MouseLeft" && tokens.isDown("MouseLeft")) ||
          isSlotActive(tkObjCtrlSlot, "hold", false, tkObjCtrlOwnerId, "tk.objectControl") ||
          getSlotAnalogValue(tkObjCtrlSlot) > 0.15
        )
      );
    if (!char.telekineticTarget || !isTkObjectControlTriggerDown) {
      (char as any)._tkObjectControlRequiresFreshPress = false;
    }

    const tkMoveToggleSlot = tkControlBlock?.movementToggleTrigger;
    const isThrowPreviewActiveForTkToggle = Boolean(
      char.isChargingThrow ||
      char.isHoldingThrowRelease ||
      char.isAimingWallClear ||
      char.isTriggerPullThrowing ||
      char.isAimingTrajectory
    );
    if (
      char.telekinesisModule &&
      char.telekinesisModule.enabled &&
      tkMoveToggleSlot?.code &&
      !isThrowPreviewActiveForTkToggle
    ) {
      const moveToggleCleanSlot: BlockInputSlot = { ...tkMoveToggleSlot, requireCleanPress: true };
      if (isSlotActive(moveToggleCleanSlot, "down", true, tkControlBlock!.id, "tk.movementToggle")) {
        char.telekinesisModule.isMovementDisabled = !char.telekinesisModule.isMovementDisabled;
        if (char.telekinesisModule.isMovementDisabled) {
          char.telekinesisModule.targetHoldZ = null;
          char.isTelekineticElevationControl = false;
        }
        claimSlot(moveToggleCleanSlot, tkControlBlock!.id, "tk.movementToggle", true);
      }
    }

    const isTkEnergyCutoff = TelekinesisCapability.isMovementSuppressed(char);
    const isTkTargetGun = Boolean(char.telekineticTarget?.gunModule && char.telekineticTarget.gunModule.enabled);

    let isTkObjectControlNow = Boolean(
      char.telekineticTarget &&
      isTkObjectControlTriggerDown &&
      !(char as any)._tkObjectControlRequiresFreshPress &&
      !char.heldObject &&
      !char.grappledTarget &&
      (!isTkEnergyCutoff || isTkTargetGun)
    );
    const wasTkObjectControlActive = char.isTelekineticObjectControl;

    const hasAnyItemInteractionBlock = blocks.some((blk) => blk && blk.type === "itemInteraction");
    const canFireWeaponSlot = hasAnyItemInteractionBlock
      ? Boolean(itemBlockForTk?.fireWeapon?.code && isSlotStageSatisfied(itemBlockForTk.fireWeapon))
      : true;
    const isTkOnlyGun = Boolean(
      !char.heldObject?.gunModule?.enabled &&
      char.telekineticTarget?.gunModule?.enabled &&
      char.isTelekineticObjectControl
    );
    const canFireTkGun = isTkOnlyGun && Boolean(tkObjCtrlSlot?.code && isSlotStageSatisfied(tkObjCtrlSlot));
    (char as any).canShootInCurrentStage = canFireWeaponSlot || canFireTkGun;

    const activeCursorVp = execCtx.gamepadStates
      ? input.getGamepadViewport(execCtx.gamepadStates.slotIndex)
      : input.keyboardViewport;

    const resolvePresetAnchor = (p: StickCursorPreset): StickCursorAnchorMode =>
      p.controlMode === "aroundCharacter"
        ? "player"
        : (p.anchorMode !== undefined ? p.anchorMode : (p.followCharacter ? "player" : "screen"));
    const resolveCursorBlockAnchor = (cb: CursorControlBlock): StickCursorAnchorMode =>
      cb.controlMode === "aroundCharacter"
        ? "player"
        : (cb.anchorMode !== undefined ? cb.anchorMode : (cb.followCharacter ? "player" : "screen"));

    const explicitFrozenAnchor = tkControlBlock?.frozenObjectAnchor;
    const resolvedTkFreezeAnchor: StickCursorAnchorMode = (() => {
      if (explicitFrozenAnchor === "player" || explicitFrozenAnchor === "screen" || explicitFrozenAnchor === "world") {
        return explicitFrozenAnchor;
      }
      if (execCtx.gamepadStates) {
        const candidatePresets: Array<{ pid?: string; source?: ControlBlock }> = [
          { pid: tkControlBlock?.objectCursorPresetId, source: tkControlBlock },
          char.telekineticTarget?.gunModule?.enabled
            ? { pid: itemBlockForTk?.gunCursorPresetId, source: itemBlockForTk }
            : { pid: throwBlockForTk?.cursorPresetId, source: throwBlockForTk },
          { pid: tkControlBlock?.cursorPresetId, source: tkControlBlock },
        ];
        for (const { pid, source } of candidatePresets) {
          if (!pid) continue;
          const resolvedCursorBlk = ControlBlockInheritance.resolvePresetCursorBlockForBlock(
            source,
            cursorBlockForPresets,
            deviceChannel,
            ownerPrefabId
          );
          const tkCursorPresets: StickCursorPreset[] =
            resolvedCursorBlk?.cursorPresets && resolvedCursorBlk.cursorPresets.length > 0
              ? resolvedCursorBlk.cursorPresets
              : (cursorControlBlock?.cursorPresets && cursorControlBlock.cursorPresets.length > 0
                ? cursorControlBlock.cursorPresets
                : DEFAULT_STICK_CURSOR_PRESETS);
          const matched = tkCursorPresets.find((p) => p.id === pid)
            ?? DEFAULT_STICK_CURSOR_PRESETS.find((p) => p.id === pid);
          if (matched) return resolvePresetAnchor(matched);
        }
        if (cursorControlBlock) {
          return resolveCursorBlockAnchor(cursorControlBlock);
        }
        return "player";
      }
      if (cursorControlBlock) {
        return resolveCursorBlockAnchor(cursorControlBlock);
      }
      // Without an active KBM Game Cursor block, "inherit" defaults to player-relative anchoring
      // so frozen telekinetic guns/objects move with the character instead of sticking to a global point.
      return "player";
    })();
    const usePlayerAnchorForTkFreeze = resolvedTkFreezeAnchor === "player";

    const initTkScreenAnchor = (center: { x: number; y: number }): void => {
      char.telekineticFrozenPos = { x: center.x, y: center.y };
      (char as any)._tkObjectControlCharOffset = {
        dx: center.x - char.position.x,
        dy: center.y - char.position.y,
      };
      if (activeCursorVp) {
        const vp = activeCursorVp;
        (char as any)._tkObjectControlScreenAnchor = {
          px: center.x * vp.scale + vp.offsetX,
          py: center.y * vp.scale + vp.offsetY,
        };
      } else {
        (char as any)._tkObjectControlScreenAnchor = null;
      }
    };

    const syncTkScreenAnchor = (fallbackPos: { x: number; y: number }): { x: number; y: number; dx: number; dy: number } => {
      const prevX = char.telekineticFrozenPos?.x ?? fallbackPos.x;
      const prevY = char.telekineticFrozenPos?.y ?? fallbackPos.y;
      let nextX = prevX;
      let nextY = prevY;
      // When telekinesis movement is disabled (below minEnergy cutoff), Telepath cannot hold the object
      // against recoil/kickback — so the anchor must follow the object's real live position instead of staying pinned.
      if (isTkEnergyCutoff) {
        nextX = fallbackPos.x;
        nextY = fallbackPos.y;
        (char as any)._tkObjectControlCharOffset = {
          dx: nextX - char.position.x,
          dy: nextY - char.position.y,
        };
        if (activeCursorVp) {
          (char as any)._tkObjectControlScreenAnchor = {
            px: nextX * activeCursorVp.scale + activeCursorVp.offsetX,
            py: nextY * activeCursorVp.scale + activeCursorVp.offsetY,
          };
        }
        char.telekineticFrozenPos = { x: nextX, y: nextY };
        return { x: nextX, y: nextY, dx: nextX - prevX, dy: nextY - prevY };
      }
      let screenAnchor = (char as any)._tkObjectControlScreenAnchor as { px: number; py: number } | null | undefined;
      let charOffset = (char as any)._tkObjectControlCharOffset as { dx: number; dy: number } | null | undefined;
      if (resolvedTkFreezeAnchor === "world") {
        nextX = prevX;
        nextY = prevY;
        (char as any)._tkObjectControlCharOffset = {
          dx: nextX - char.position.x,
          dy: nextY - char.position.y,
        };
        if (activeCursorVp) {
          (char as any)._tkObjectControlScreenAnchor = {
            px: nextX * activeCursorVp.scale + activeCursorVp.offsetX,
            py: nextY * activeCursorVp.scale + activeCursorVp.offsetY,
          };
        }
      } else if (resolvedTkFreezeAnchor === "player" || !activeCursorVp) {
        if (!charOffset) {
          charOffset = {
            dx: prevX - char.position.x,
            dy: prevY - char.position.y,
          };
          (char as any)._tkObjectControlCharOffset = charOffset;
        }
        nextX = char.position.x + charOffset.dx;
        nextY = char.position.y + charOffset.dy;
        if (activeCursorVp) {
          (char as any)._tkObjectControlScreenAnchor = {
            px: nextX * activeCursorVp.scale + activeCursorVp.offsetX,
            py: nextY * activeCursorVp.scale + activeCursorVp.offsetY,
          };
        }
      } else {
        const vp = activeCursorVp;
        if (!screenAnchor) {
          screenAnchor = {
            px: prevX * vp.scale + vp.offsetX,
            py: prevY * vp.scale + vp.offsetY,
          };
          (char as any)._tkObjectControlScreenAnchor = screenAnchor;
        }
        const invScale = 1.0 / Math.max(0.0001, vp.scale);
        nextX = (screenAnchor.px - vp.offsetX) * invScale;
        nextY = (screenAnchor.py - vp.offsetY) * invScale;
        (char as any)._tkObjectControlCharOffset = {
          dx: nextX - char.position.x,
          dy: nextY - char.position.y,
        };
      }
      char.telekineticFrozenPos = { x: nextX, y: nextY };
      return { x: nextX, y: nextY, dx: nextX - prevX, dy: nextY - prevY };
    };

    if (!char.telekineticTarget || (char as any)._tkCursorState?.targetId !== char.telekineticTarget.id) {
      (char as any)._tkCursorState = null;
    }

    if (isTkObjectControlNow && char.telekineticTarget) {
      if (!char.isTelekineticObjectControl) {
        const tkMod = char.telekinesisModule;
        const savedTkCursorEntry = (char as any)._tkCursorState as {
          targetId: string;
          relOffset: { x: number; y: number };
          worldPos: { x: number; y: number };
          anchorMode: StickCursorAnchorMode;
        } | null | undefined;
        const freezeCenter = (
          !isTkEnergyCutoff &&
          execCtx.gamepadStates &&
          (char as any)._prevEffectiveAimMode !== "rawVector" &&
          isTkTargetGun &&
          savedTkCursorEntry &&
          savedTkCursorEntry.targetId === char.telekineticTarget.id
        )
          ? {
            x: savedTkCursorEntry.anchorMode === "player"
              ? char.position.x + savedTkCursorEntry.relOffset.x
              : savedTkCursorEntry.worldPos.x,
            y: savedTkCursorEntry.anchorMode === "player"
              ? char.position.y + savedTkCursorEntry.relOffset.y
              : savedTkCursorEntry.worldPos.y,
          }
          : {
            x: char.telekineticTarget.position.x - (tkMod?.appliedWaveOffsetX ?? 0),
            y: char.telekineticTarget.position.y - (tkMod?.appliedWaveOffsetY ?? 0),
          };
        const freezeVisualPos = { x: char.telekineticTarget.position.x, y: char.telekineticTarget.position.y };
        initTkScreenAnchor(freezeCenter);
        char.isTelekineticObjectControl = true;
        if (!execCtx.gamepadStates && !execCtx.touchStates) {
          input.beginTelekineticObjectControl(freezeVisualPos);
        } else if (execCtx.gamepadStates) {
          const slot = input.gamepadSlots.get(execCtx.gamepadStates.slotIndex);
          if (slot) {
            slot.aimPos = { x: freezeCenter.x, y: freezeCenter.y };
            input.clampWorldPosToView(slot.aimPos, activeCursorVp, 10, execCtx.arena);
            input.syncGamepadViewportPosFromWorldPos(execCtx.gamepadStates.slotIndex, slot.aimPos);
            slot.isTkControlActive = true;
            slot.pinToScreen = false;
            slot.stickToPlayer = false;
            if (!slot.aimOffset) slot.aimOffset = { x: 0, y: 0 };
            slot.aimOffset.x = slot.aimPos.x - char.position.x;
            slot.aimOffset.y = slot.aimPos.y - char.position.y;
            slot.lastPlayerAnchorPos = { x: char.position.x, y: char.position.y };
            execCtx.reticleAimPos = { x: slot.aimPos.x, y: slot.aimPos.y };
            execCtx.mouseAimPos = { x: slot.aimPos.x, y: slot.aimPos.y };
          }
        }
        // Prevent leftover throw state on entry until player initiates charge/throw
        char.isChargingThrow = false;
        char.isHoldingThrowRelease = false;
        char.isAimingWallClear = false;
        char.isTriggerPullThrowing = false;
        char.isPowerThrowCharging = false;
        char.powerThrowChargeStartTime = null;
        char.powerThrowChargeProgress = 0;
        char.throwChargeStartTime = null;
        char.throwChargeProgress = 0;
        (char as any)._throwRequiresFreshPress = false;
        (char as any)._fireRequiresFreshPress = false;
        (char as any)._pickupPressCode = null;
      } else {
        // Keep the telekinetic hold target locked to the same spot on screen / relative to the camera even as the player moves
        const synced = syncTkScreenAnchor(char.telekineticTarget.position);
        if (!execCtx.gamepadStates && !execCtx.touchStates && (Math.abs(synced.dx) > 1e-9 || Math.abs(synced.dy) > 1e-9)) {
          input.actualMousePos.x += synced.dx;
          input.actualMousePos.y += synced.dy;
          input.clampWorldPosToView(input.actualMousePos, activeCursorVp, 10, execCtx.arena);
          input.mousePos.x = input.actualMousePos.x;
          input.mousePos.y = input.actualMousePos.y;
        } else if (execCtx.gamepadStates && (Math.abs(synced.dx) > 1e-9 || Math.abs(synced.dy) > 1e-9)) {
          const slot = input.gamepadSlots.get(execCtx.gamepadStates.slotIndex);
          if (slot) {
            slot.aimPos.x += synced.dx;
            slot.aimPos.y += synced.dy;
            input.clampWorldPosToView(slot.aimPos, activeCursorVp, 10, execCtx.arena);
            input.syncGamepadViewportPosFromWorldPos(execCtx.gamepadStates.slotIndex, slot.aimPos);
            slot.lastPlayerAnchorPos = { x: char.position.x, y: char.position.y };
            execCtx.reticleAimPos = { x: slot.aimPos.x, y: slot.aimPos.y };
            execCtx.mouseAimPos = { x: slot.aimPos.x, y: slot.aimPos.y };
          }
        }
      }
      if (!isTkTargetGun) {
        isAimingTrajectory = true;
      }
    }

    // Reticle/Aim target position (works seamlessly for mouse, virtual object-control mouse, and gamepad reticle)
    const baseAim = (!execCtx.gamepadStates && (isTkObjectControlNow || wasTkObjectControlActive))
      ? { x: input.actualMousePos.x, y: input.actualMousePos.y }
      : (execCtx.reticleAimPos || execCtx.mouseAimPos || input.actualMousePos || { x: char.position.x + 1, y: char.position.y });
    const targetAimPos = { x: baseAim.x, y: baseAim.y };

    let rollInheritsWalk = Boolean(char.locomotionMode === "roll" && rollControlBlock?.mode === "inheritLocomotion");
    const walkBlockForPreEval = blocks.find((blk) => blk.enabled && (blk.type === "walkSprint" || blk.type === "locomotion")) as WalkSprintControlBlock | undefined;

    // Pre-evaluate locomotion cursor mode states (roll stance only reads walkSprint when rollMovement explicitly inherits it)
    const locoBlock = (
      char.locomotionMode === "roll"
        ? (rollInheritsWalk ? walkBlockForPreEval : rollControlBlock)
        : walkBlockForPreEval
    ) as (WalkSprintControlBlock | RollMovementControlBlock) | undefined;
    if (locoBlock) {
      if (locoBlock.mode === "analogStick" || (locoBlock.mode === "wasd" && !execCtx.gamepadStates)) {
        isSteerCursorActive = false;
        char.isSteeringCursor = false;
      } else {
        const isToggleMode = locoBlock.cursorSteerMode === "toggleButton";
        if (isToggleMode && locoBlock.cursorSteerTrigger) {
          const cursorSteerToggleSlot: BlockInputSlot = { ...locoBlock.cursorSteerTrigger, requireCleanPress: true };
          if (isSlotActive(cursorSteerToggleSlot, "down", true, locoBlock.id, "locomotion.cursorSteerToggle")) {
            (char as any)._locoCursorSteerToggled = !Boolean((char as any)._locoCursorSteerToggled);
            claimSlot(cursorSteerToggleSlot, locoBlock.id, "locomotion.cursorSteerToggle", true);
          }
        }

        const isHoldMode = locoBlock.cursorSteerMode === "whenHoldingButton";
        const isHoldActive = isHoldMode && isSlotActive(locoBlock.cursorSteerTrigger, "hold", false, locoBlock.id, "locomotion.cursorSteer");

        const isDriveButtonMode = locoBlock.mode === "stickDirectionDriveButton";
        const isSameTrigger = Boolean(
          locoBlock.forwardTrigger?.code &&
          locoBlock.cursorSteerTrigger?.code &&
          locoBlock.forwardTrigger.code === locoBlock.cursorSteerTrigger.code
        );

        // In analogStick or wasd mode, forwardTrigger does not drive locomotion
        const fwdActive = isDriveButtonMode
          ? isSlotActive(locoBlock.forwardTrigger, "hold", false, locoBlock.id, "locomotion.forwardDrive")
          : false;

        const gpLeftStick = (execCtx.gamepadStates as any)?.leftStick ?? execCtx.getGamepadAxis(0, "LeftStick");
        const stickMag = gpLeftStick ? Math.hypot(gpLeftStick.x, gpLeftStick.y) : 0;
        const isPushingStick = stickMag > 0.08;

        if (isHoldActive) {
          // Holding cursor steer modifier button directly engages cursor mode!
          isSteerCursorActive = true;
        } else if (isToggleMode && Boolean((char as any)._locoCursorSteerToggled)) {
          if (locoBlock.rawDirectionWhileWalking && isDriveButtonMode && fwdActive && isPushingStick && !isSameTrigger) {
            isSteerCursorActive = false;
          } else {
            isSteerCursorActive = true;
          }
        } else if (locoBlock.cursorSteerMode === "cursorWhenIdle") {
          const isLocomoting = isDriveButtonMode ? (fwdActive && isPushingStick) : isPushingStick;
          isSteerCursorActive = !isLocomoting;
        } else if (locoBlock.cursorSteerMode === "whenAiming") {
          isSteerCursorActive = isAimingTrajectory;
        } else {
          isSteerCursorActive = false;
        }

        char.isSteeringCursor = isSteerCursorActive;
      }
    }

    // Pre-evaluate gun throw-override latch & high-priority throw cancel BEFORE laser/vomit/itemInteraction
    // so pressing Cancel Throw cleanly aborts a throw or gun-override throw without firing laser/vomit or dropping/firing the gun.
    const throwBlockForPreEval = blocks.find((blk) => blk.enabled && blk.type === "throw") as ThrowControlBlock | undefined;
    const heldGunForPreEval = char.heldObject?.gunModule?.enabled
      ? char.heldObject
      : (char.telekineticTarget?.gunModule?.enabled ? char.telekineticTarget : null);
    const throwOvSlotPreEval = throwBlockForPreEval?.throwOverrideTrigger;
    const throwOvCodePreEval = throwOvSlotPreEval?.code ?? null;
    const useLatchThrowOverride = Boolean(throwBlockForPreEval?.latchThrowOverride && throwOvCodePreEval);
    const isRawGunThrowOverrideDown = Boolean(
      heldGunForPreEval &&
      throwOvSlotPreEval &&
      throwOvCodePreEval &&
      (isSlotActive(throwOvSlotPreEval, "hold", false, throwBlockForPreEval!.id, "check") ||
        isSlotActive(throwOvSlotPreEval, "down", false, throwBlockForPreEval!.id, "check") ||
        getSlotAnalogValue(throwOvSlotPreEval) > 0.15)
    );
    const isPowerThrowStyleForLatchPreEval = Boolean(
      throwBlockForPreEval &&
      (char.throwStyleMode === "power" || (char.throwStyleMode === null && throwBlockForPreEval.defaultThrowStyle === "power"))
    );
    const throwMainSlotPreEval = throwBlockForPreEval
      ? (isPowerThrowStyleForLatchPreEval
        ? (throwBlockForPreEval.chargeTrigger?.code
          ? throwBlockForPreEval.chargeTrigger
          : (throwBlockForPreEval.fireTrigger?.code
            ? throwBlockForPreEval.fireTrigger
            : (throwBlockForPreEval.quickTrigger?.code ? throwBlockForPreEval.quickTrigger : throwBlockForPreEval.aimTrigger)))
        : (throwBlockForPreEval.mode === "aimAndFire" || throwBlockForPreEval.mode === "aimWallClear"
          ? throwBlockForPreEval.aimTrigger
          : (throwBlockForPreEval.mode === "quickOptimal" || throwBlockForPreEval.mode === "quickWallClear"
            ? throwBlockForPreEval.quickTrigger
            : throwBlockForPreEval.chargeTrigger)))
      : undefined;
    const isThrowMainSlotHeldPreEval = Boolean(
      throwMainSlotPreEval?.code &&
      (isSlotActive(throwMainSlotPreEval, "hold", false, throwBlockForPreEval!.id, "check") ||
        isSlotActive(throwMainSlotPreEval, "down", false, throwBlockForPreEval!.id, "check") ||
        getSlotAnalogValue(throwMainSlotPreEval) > 0.05)
    );
    if (!char.heldObject && !char.telekineticTarget) {
      char.isChargingThrow = false;
      char.isHoldingThrowRelease = false;
      char.isAimingWallClear = false;
      char.isTriggerPullThrowing = false;
      char.isPowerThrowCharging = false;
      char.powerThrowChargeStartTime = null;
      char.powerThrowChargeProgress = 0;
      char.throwChargeStartTime = null;
      char.throwChargeProgress = 0;
    }
    if (!char.grappledTarget) {
      char.isChargingShove = false;
      char.shoveChargeStartTime = null;
      char.shoveChargeProgress = 0;
      char.shoveAimAngle = undefined;
    }
    const isThrowStateActivePreEval = Boolean(
      char.isChargingThrow ||
      char.isHoldingThrowRelease ||
      char.isAimingWallClear ||
      char.isTriggerPullThrowing ||
      char.isPowerThrowCharging
    );

    const isPreEvalCodeDown = (code?: string | null): boolean => {
      if (!code) return false;
      if (tokens.isDown(code)) return true;
      if (code === "GamepadLT" || code === "GamepadRT") {
        return getSlotAnalogValue({ code }) > 0.15;
      }
      return false;
    };
    if (
      (char as any)._suppressThrowCancelKeyUntilReleaseCode &&
      !isPreEvalCodeDown((char as any)._suppressThrowCancelKeyUntilReleaseCode)
    ) {
      (char as any)._suppressThrowCancelKeyUntilReleaseCode = null;
    }

    if (!heldGunForPreEval) {
      (char as any)._gunThrowOverrideRequiresFreshPress = false;
    } else if ((char as any)._gunThrowOverrideRequiresFreshPress) {
      if (!isRawGunThrowOverrideDown && !isThrowMainSlotHeldPreEval) {
        (char as any)._gunThrowOverrideRequiresFreshPress = false;
      }
    }

    if (!heldGunForPreEval || !useLatchThrowOverride || Boolean((char as any)._gunThrowOverrideRequiresFreshPress)) {
      (char as any)._gunThrowOverrideLatched = false;
      (char as any)._gunThrowOvHadReleaseSinceLatch = false;
    } else {
      if (
        isRawGunThrowOverrideDown &&
        isThrowMainSlotHeldPreEval &&
        !(char as any)._gunThrowOverrideLatched &&
        !(char as any)._throwRequiresFreshPress
      ) {
        (char as any)._gunThrowOverrideLatched = true;
        (char as any)._gunThrowOvHadReleaseSinceLatch = false;
        (char as any)._pendingReleaseDropCode = null;
        (char as any)._suppressDropUntilReleaseCode = throwOvCodePreEval;
      }
      if ((char as any)._gunThrowOverrideLatched) {
        if (!isRawGunThrowOverrideDown) {
          (char as any)._gunThrowOvHadReleaseSinceLatch = true;
        }
        if (!isThrowMainSlotHeldPreEval && !isThrowStateActivePreEval) {
          (char as any)._gunThrowOverrideLatched = false;
          (char as any)._gunThrowOvHadReleaseSinceLatch = false;
        }
      }
    }

    const isTouchDedicatedThrowStick = Boolean(
      execCtx.touchStates &&
      !throwOvCodePreEval &&
      throwBlockForPreEval?.chargeTrigger?.code &&
      getTouchWidgetId(throwBlockForPreEval.chargeTrigger.code) !== getTouchWidgetId(itemBlockForTk?.fireWeapon?.code)
    );
    let isGunThrowOverrideHeldPreEval = Boolean(
      heldGunForPreEval &&
      !(char as any)._gunThrowOverrideRequiresFreshPress &&
      (isRawGunThrowOverrideDown || (useLatchThrowOverride && Boolean((char as any)._gunThrowOverrideLatched)))
    );

    // High-priority Throw Cancel check: runs before laser, vomit, cursor, walkSprint, jump, and itemInteraction
    // so shared bindings (e.g. GamepadLT, GamepadB, GamepadX, MouseRight) cleanly cancel active throws / gun override throws.
    let wasThrowCanceledThisFrame = false;
    if (
      throwBlockForPreEval?.cancelTrigger?.code &&
      (char.heldObject || isTkObjectControlNow) &&
      !(char as any).isChargingVomit &&
      !(char as any).isHoldingVomitRelease &&
      !(char as any)._throwRequiresFreshPress &&
      (!heldGunForPreEval || isGunThrowOverrideHeldPreEval || isTouchDedicatedThrowStick)
    ) {
      const isAimingThrowPreEval = Boolean(
        isThrowStateActivePreEval ||
        char.isAimingTrajectory ||
        char.isPowerThrowCharging ||
        (isTkObjectControlNow && !heldGunForPreEval) ||
        (isGunThrowOverrideHeldPreEval && isThrowMainSlotHeldPreEval)
      );
      const isSameBtnAsInitialLatchHoldPreEval = Boolean(
        heldGunForPreEval &&
        useLatchThrowOverride &&
        throwOvCodePreEval &&
        throwBlockForPreEval.cancelTrigger.code === throwOvCodePreEval &&
        !(char as any)._gunThrowOvHadReleaseSinceLatch
      );
      if (
        !isSameBtnAsInitialLatchHoldPreEval &&
        isAimingThrowPreEval &&
        isSlotActive(throwBlockForPreEval.cancelTrigger, "down", true, throwBlockForPreEval.id, "throw.cancelButton")
      ) {
        wasThrowCanceledThisFrame = true;
        isThrow = false;
        isAimingTrajectory = false;
        char.isAimingTrajectory = false;
        char.isChargingThrow = false;
        char.isHoldingThrowRelease = false;
        char.isAimingWallClear = false;
        char.isTriggerPullThrowing = false;
        char.isPowerThrowCharging = false;
        char.powerThrowChargeStartTime = null;
        char.powerThrowChargeProgress = 0;
        char.triggerThrowPower = 0;
        char.throwChargeStartTime = null;
        char.throwChargeProgress = 0;
        char.activeTrajectory = null;
        char.isThrowCancelZone = false;
        (char as any)._throwRequiresFreshPress = true;
        (char as any)._fireRequiresFreshPress = true;
        (char as any)._gunThrowOverrideLatched = false;
        (char as any)._gunThrowOvHadReleaseSinceLatch = false;
        (char as any)._gunThrowOverrideRequiresFreshPress = Boolean(heldGunForPreEval);
        if (isTkObjectControlNow) {
          (char as any)._tkObjectControlRequiresFreshPress = true;
          isTkObjectControlNow = false;
        }
        (char as any)._pendingReleaseDropCode = null;
        (char as any)._suppressThrowCancelKeyUntilReleaseCode = throwBlockForPreEval.cancelTrigger.code;
        if (heldGunForPreEval && isRawGunThrowOverrideDown && throwOvCodePreEval) {
          (char as any)._suppressDropUntilReleaseCode = throwOvCodePreEval;
        } else {
          (char as any)._suppressDropUntilReleaseCode = throwBlockForPreEval.cancelTrigger.code;
        }
        isGunThrowOverrideHeldPreEval = false;
        claimSlot(throwBlockForPreEval.cancelTrigger, throwBlockForPreEval.id, "throw.cancelButton", true);
      }
    }

    // Pre-evaluate laser aiming & firing state for modal arbitration (LASER > CONSUME > THROW > PICKUP)
    // Suppressed while in Telekinetic Object Control Mode (Alt-hold) so Alt aims the floated object cleanly.
    const hasLaserCapability = !isTkObjectControlNow && Boolean(char.laserModule && char.laserModule.enabled);
    const laserBlock = hasLaserCapability
      ? (blocks.find((blk) => blk.enabled && blk.type === "laser") as LaserControlBlock | undefined)
      : undefined;
    const suppressLaserAimForThrowCancel = Boolean(
      wasThrowCanceledThisFrame ||
      (laserBlock?.aimTrigger?.code &&
        laserBlock.aimTrigger.code === (char as any)._suppressThrowCancelKeyUntilReleaseCode) ||
      (isGunThrowOverrideHeldPreEval &&
        laserBlock?.aimTrigger?.code &&
        laserBlock.aimTrigger.code === throwOvCodePreEval)
    );

    if (laserBlock && !suppressLaserAimForThrowCancel) {
      const hasAimTrigger = Boolean(laserBlock.aimTrigger?.code);
      const isStagedLaserFire = Boolean(getSlotStageId(laserBlock.fireTrigger));
      if (hasAimTrigger && isSlotActive(laserBlock.aimTrigger, "hold", false, laserBlock.id, "laser.aim")) {
        isLaserAiming = true;
      } else if (!hasAimTrigger && isStagedLaserFire && isSlotStageSatisfied(laserBlock.fireTrigger)) {
        isLaserAiming = true;
      } else if (!hasAimTrigger && isSlotActive(laserBlock.fireTrigger, "hold", false, laserBlock.id, "laser.fire")) {
        isLaserAiming = true;
        isLaserFiring = true;
      }

      if (isLaserAiming && !isLaserFiring) {
        if (laserBlock.fireTrigger?.autoFireWhenAiming) {
          isLaserFiring = true;
        } else if (isSlotActive(laserBlock.fireTrigger, "hold", false, laserBlock.id, "laser.fire")) {
          isLaserFiring = true;
        }
      } else if (!isLaserAiming && isStagedLaserFire && isSlotActive(laserBlock.fireTrigger, "hold", false, laserBlock.id, "laser.fire")) {
        isLaserAiming = true;
        isLaserFiring = true;
      }
    }

    const slotConflictsWithActiveLaser = (slot?: BlockInputSlot | null): boolean => {
      if (!isLaserAiming && !isLaserFiring) return false;
      if (!slot?.code) return false;
      const laserFireCode = laserBlock?.fireTrigger?.code;
      const laserAimCode = laserBlock?.aimTrigger?.code;
      return slot.code === laserFireCode || (Boolean(laserAimCode) && slot.code === laserAimCode);
    };

    // Pre-evaluate Throw Up (vomit) aiming & charging state for modal arbitration (LASER / VOMIT > CONSUME > THROW > PICKUP)
    const hasVomitCapability = !isTkObjectControlNow && Boolean(char.vomitModule && char.vomitModule.enabled);
    const vomitBlock = hasVomitCapability
      ? (blocks.find((blk) => blk.enabled && blk.type === "vomit") as VomitControlBlock | undefined)
      : undefined;
    const suppressVomitAimForGunThrowOverride = Boolean(
      wasThrowCanceledThisFrame ||
      (vomitBlock?.aimTrigger?.code &&
        vomitBlock.aimTrigger.code === (char as any)._suppressThrowCancelKeyUntilReleaseCode) ||
      (isGunThrowOverrideHeldPreEval &&
        vomitBlock?.aimTrigger?.code &&
        vomitBlock.aimTrigger.code === throwBlockForPreEval?.throwOverrideTrigger?.code)
    );

    if (vomitBlock && !wasThrowCanceledThisFrame && vomitBlock.mode !== "depositInMouth") {
      const vMode = vomitBlock.mode || "holdAndRelease";
      const isCodeDownPreEval = (code?: string | null): boolean => {
        if (!code) return false;
        if (tokens.isDown(code)) return true;
        if (code === "GamepadLT" || code === "GamepadRT") {
          return getSlotAnalogValue({ code }) > 0.15;
        }
        return false;
      };
      const vomitSlotsForLockout = [vomitBlock.chargeTrigger, vomitBlock.fireTrigger, vomitBlock.quickTrigger].filter(Boolean);
      const isVomitLockedOutPreEval = Boolean(
        (char as any)._vomitRequiresFreshPress &&
        vomitSlotsForLockout.some((slot) => isCodeDownPreEval(slot?.code))
      );

      if (!isVomitLockedOutPreEval) {
        const isAimTriggerHeld = !suppressVomitAimForGunThrowOverride && Boolean(
          vomitBlock.aimTrigger?.code &&
          isSlotActive(vomitBlock.aimTrigger, "hold", false, vomitBlock.id, "vomit.aim")
        );
        const modePrimarySlot =
          vMode === "aimAndFire"
            ? vomitBlock.fireTrigger
            : (vMode === "chargeAndRelease" || vMode === "holdAndRelease" || vMode === "triggerPullForce")
              ? (vomitBlock.chargeTrigger?.code ? vomitBlock.chargeTrigger : vomitBlock.aimTrigger)
              : vomitBlock.aimTrigger;
        const isModeGateButtonsHeld = Boolean(
          isSlotStageSatisfied(modePrimarySlot) &&
          modePrimarySlot?.gateButtons?.length &&
          modePrimarySlot.gateButtons.every((g) => isCodeDownPreEval(g))
        ) || Boolean(
          isSlotStageSatisfied(vomitBlock.aimTrigger) &&
          vomitBlock.aimTrigger?.gateButtons?.length &&
          vomitBlock.aimTrigger.gateButtons.every((g) => isCodeDownPreEval(g))
        );

        const hasDistinctAimOrGatePreEval = Boolean(
          (!suppressVomitAimForGunThrowOverride && vomitBlock.aimTrigger?.code && vomitBlock.aimTrigger.code !== modePrimarySlot?.code) ||
          modePrimarySlot?.gateButtons?.some((g) => g && g !== modePrimarySlot?.code)
        );
        const isAimOrGateStillHeldPreEval =
          (!vomitBlock.aimTrigger?.code || suppressVomitAimForGunThrowOverride || vomitBlock.aimTrigger.code === modePrimarySlot?.code || isCodeDownPreEval(vomitBlock.aimTrigger.code)) &&
          (!modePrimarySlot?.gateButtons?.length || modePrimarySlot.gateButtons.every((g) => !g || g === modePrimarySlot.code || isCodeDownPreEval(g)));
        const isAimReleaseCancelingPreEval = Boolean(
          hasDistinctAimOrGatePreEval &&
          !isAimOrGateStillHeldPreEval &&
          isCodeDownPreEval(modePrimarySlot?.code)
        );

        const isChargeSlotHeld = Boolean(
          !isAimReleaseCancelingPreEval &&
          (vMode === "chargeAndRelease" || vMode === "holdAndRelease") &&
          isSlotActive(vomitBlock.chargeTrigger, "hold", false, vomitBlock.id, "vomit.charge")
        );
        const isTriggerPullActive = Boolean(
          !isAimReleaseCancelingPreEval &&
          vMode === "triggerPullForce" &&
          getSlotAnalogValue(vomitBlock.chargeTrigger) > 0.05
        );

        if (
          !isAimReleaseCancelingPreEval &&
          (
            isAimTriggerHeld ||
            isModeGateButtonsHeld ||
            isChargeSlotHeld ||
            isTriggerPullActive ||
            Boolean((char as any).isChargingVomit) ||
            Boolean((char as any).isHoldingVomitRelease) ||
            Boolean((char as any).isAimingVomitWallClear) ||
            Boolean((char as any).isTriggerPullVomiting)
          )
        ) {
          isVomitAiming = true;
        }
      }
    }

    const slotConflictsWithActiveVomit = (slot?: BlockInputSlot | null): boolean => {
      if (!isVomitAiming && !isVomitRequested && !(char as any).isChargingVomit) return false;
      if (!slot?.code || !vomitBlock) return false;
      const vomitSlots = [
        vomitBlock.chargeTrigger,
        vomitBlock.aimTrigger,
        vomitBlock.fireTrigger,
        vomitBlock.quickTrigger,
        vomitBlock.depositTrigger,
        vomitBlock.cancelTrigger,
      ];
      return vomitSlots.some((vs) => Boolean(vs?.code && vs.code === slot.code));
    };

    // Telekinetic Elevation Movement Mode (configurable on TelekinesisControlBlock, defaults to MouseRight / GamepadLT):
    // Locks horizontal X/Y movement of the floating object at its current oscillation center and lets vertical drag
    // (or gamepad right stick Y) freely raise or lower the target's Z elevation without wall auto-climbing.
    const tkElevMode = tkControlBlock?.elevationMode || "manualDrag";
    const tkFloatActivationMode = tkControlBlock?.floatActivationMode || "toggle";
    const tkFloatHeight = Math.max(0.1, Number.isFinite(tkControlBlock?.floatHeight) ? Number(tkControlBlock!.floatHeight) : 1.5);
    char.tkElevationMode = tkElevMode;
    char.tkFloatHeight = tkFloatHeight;

    const tkElevCtrlSlot = tkControlBlock
      ? tkControlBlock.elevationControlTrigger
      : (!execCtx.gamepadStates ? { code: "MouseRight", requireCleanPress: false } : null);
    const tkElevCtrlCode = tkElevCtrlSlot?.code ?? null;

    if (
      tkElevMode === "fixedSurfaceOffset" &&
      char.telekinesisModule &&
      !char.heldObject &&
      !char.grappledTarget &&
      !isLaserAiming &&
      !isLaserFiring &&
      !isVomitAiming
    ) {
      const tkMod = char.telekinesisModule;
      const tkObj = char.telekineticTarget;
      const dropTkToGrounded = () => {
        const wasGrounded = tkMod.isGroundedHold;
        tkMod.isGroundedHold = true;
        tkMod.groundedLiftAccum = 0;
        tkMod.waveRamp = 0;
        if (!wasGrounded && tkObj) {
          tkObj.velocity.x -= tkMod.appliedWaveVx;
          tkObj.velocity.y -= tkMod.appliedWaveVy;
          if (tkObj.hasVerticalVelocity) {
            tkObj.verticalVelocity -= tkMod.appliedWaveVz;
          }
          tkMod.appliedWaveOffsetX = 0;
          tkMod.appliedWaveOffsetY = 0;
          tkMod.appliedWaveOffsetZ = 0;
          tkMod.appliedWaveVx = 0;
          tkMod.appliedWaveVy = 0;
          tkMod.appliedWaveVz = 0;
        }
      };

      if (tkElevCtrlCode && tkControlBlock && tkElevCtrlSlot) {
        if (tkFloatActivationMode === "hold") {
          const isFloatHeld = isSlotActive(tkElevCtrlSlot, "hold", false, tkControlBlock.id, "tk.floatHold");
          if (isFloatHeld) {
            tkMod.isGroundedHold = false;
            tkMod.groundedLiftAccum = 0;
            claimSlot(tkElevCtrlSlot, tkControlBlock.id, "tk.floatHold", false);
          } else if (!tkMod.isGroundedHold) {
            dropTkToGrounded();
          }
        } else {
          const tkFloatToggleSlot: BlockInputSlot = { ...tkElevCtrlSlot, requireCleanPress: true };
          if (isSlotActive(tkFloatToggleSlot, "down", true, tkControlBlock.id, "tk.floatToggle")) {
            if (tkMod.isGroundedHold) {
              tkMod.isGroundedHold = false;
              tkMod.groundedLiftAccum = 0;
            } else {
              dropTkToGrounded();
            }
            claimSlot(tkFloatToggleSlot, tkControlBlock.id, "tk.floatToggle", true);
          }
        }
      }
    }

    const isTkElevationControlNow =
      !isTkEnergyCutoff &&
      tkElevMode !== "fixedSurfaceOffset" &&
      !isTkObjectControlNow &&
      !isLaserAiming &&
      !isLaserFiring &&
      !isVomitAiming &&
      Boolean(
        char.telekineticTarget &&
        !char.heldObject &&
        !char.grappledTarget &&
        tkElevCtrlCode &&
        (tkControlBlock
          ? isSlotActive(tkElevCtrlSlot, "hold", false, tkControlBlock.id, "tk.elevationControl")
          : (!execCtx.gamepadStates && tokens.isDown("MouseRight")))
      );
    const wasTkElevationControlActive = char.isTelekineticElevationControl;

    if (isTkElevationControlNow && char.telekineticTarget) {
      const tkMod = char.telekinesisModule;
      if (!char.isTelekineticElevationControl) {
        const freezeCenter = {
          x: char.telekineticTarget.position.x - (tkMod?.appliedWaveOffsetX ?? 0),
          y: char.telekineticTarget.position.y - (tkMod?.appliedWaveOffsetY ?? 0),
        };
        initTkScreenAnchor(freezeCenter);
        char.isTelekineticElevationControl = true;
        if (tkMod) {
          tkMod.groundedLiftAccum = 0;
          if (!tkMod.isGroundedHold) {
            const curObjMeanZ = Math.max(0, char.telekineticTarget.position.z - (tkMod.appliedWaveOffsetZ ?? 0));
            if (tkMod.targetHoldZ === null || tkMod.targetHoldZ === undefined) {
              tkMod.targetHoldZ = curObjMeanZ;
            } else if (tkMod.targetHoldZ > curObjMeanZ + 0.35) {
              tkMod.targetHoldZ = curObjMeanZ;
            }
          }
        }
        if (!execCtx.gamepadStates) {
          input.recordedMousePos = { x: freezeCenter.x, y: freezeCenter.y };
          input.mousePos.x = freezeCenter.x;
          input.mousePos.y = freezeCenter.y;
          input.actualMousePos.x = freezeCenter.x;
          input.actualMousePos.y = freezeCenter.y;
          targetAimPos.x = freezeCenter.x;
          targetAimPos.y = freezeCenter.y;
        } else {
          const slot = input.gamepadSlots.get(execCtx.gamepadStates.slotIndex);
          if (slot) {
            slot.aimPos = { x: freezeCenter.x, y: freezeCenter.y };
            input.clampWorldPosToView(slot.aimPos, activeCursorVp, 10, execCtx.arena);
            input.syncGamepadViewportPosFromWorldPos(execCtx.gamepadStates.slotIndex, slot.aimPos);
            slot.pinToScreen = false;
            slot.stickToPlayer = false;
            targetAimPos.x = slot.aimPos.x;
            targetAimPos.y = slot.aimPos.y;
          }
        }
      } else {
        // Keep the telekinetic hold target anchored relative to player or screen according to cursor/telekinesis anchor mode
        const synced = syncTkScreenAnchor(char.telekineticTarget.position);
        if (!execCtx.gamepadStates) {
          input.recordedMousePos = { x: synced.x, y: synced.y };
          if (input.lockedAimPos) {
            input.lockedAimPos = { x: synced.x, y: synced.y };
          }
          input.syncClientPosFromWorldPos(synced);
          input.mousePos.x = synced.x;
          input.mousePos.y = synced.y;
          input.actualMousePos.x = synced.x;
          input.actualMousePos.y = synced.y;
          targetAimPos.x = synced.x;
          targetAimPos.y = synced.y;
        } else {
          const slot = input.gamepadSlots.get(execCtx.gamepadStates.slotIndex);
          if (slot) {
            slot.aimPos = { x: synced.x, y: synced.y };
            input.clampWorldPosToView(slot.aimPos, activeCursorVp, 10, execCtx.arena);
            input.syncGamepadViewportPosFromWorldPos(execCtx.gamepadStates.slotIndex, slot.aimPos);
            slot.pinToScreen = false;
            slot.stickToPlayer = false;
            slot.lastPlayerAnchorPos = { x: char.position.x, y: char.position.y };
            targetAimPos.x = slot.aimPos.x;
            targetAimPos.y = slot.aimPos.y;
          }
        }
      }
      if (tkElevCtrlSlot && tkControlBlock) {
        claimSlot(tkElevCtrlSlot, tkControlBlock.id, "tk.elevationControl", false);
      }

      const engageGroundedHold = (
        mod: NonNullable<typeof char.telekinesisModule>,
        tkObj: NonNullable<typeof char.telekineticTarget>,
        groundFloorZ: number
      ) => {
        const wasGrounded = mod.isGroundedHold;
        mod.isGroundedHold = true;
        mod.targetHoldZ = groundFloorZ;
        mod.groundedLiftAccum = 0;
        mod.waveRamp = 0;
        if (!wasGrounded) {
          tkObj.velocity.x -= mod.appliedWaveVx;
          tkObj.velocity.y -= mod.appliedWaveVy;
          if (tkObj.hasVerticalVelocity) {
            tkObj.verticalVelocity -= mod.appliedWaveVz;
          }
          mod.appliedWaveOffsetX = 0;
          mod.appliedWaveOffsetY = 0;
          mod.appliedWaveOffsetZ = 0;
          mod.appliedWaveVx = 0;
          mod.appliedWaveVy = 0;
          mod.appliedWaveVz = 0;

          const groundedPos = { x: tkObj.position.x, y: tkObj.position.y };
          initTkScreenAnchor(groundedPos);
          targetAimPos.x = groundedPos.x;
          targetAimPos.y = groundedPos.y;
          if (!execCtx.gamepadStates) {
            input.recordedMousePos = { x: groundedPos.x, y: groundedPos.y };
            if (input.lockedAimPos) {
              input.lockedAimPos = { x: groundedPos.x, y: groundedPos.y };
            }
            input.mousePos.x = groundedPos.x;
            input.mousePos.y = groundedPos.y;
            input.actualMousePos.x = groundedPos.x;
            input.actualMousePos.y = groundedPos.y;
            input.syncClientPosFromWorldPos(groundedPos);
          }
        }
      };

      const applyElevationDelta = (
        mod: NonNullable<typeof char.telekinesisModule>,
        tkObj: NonNullable<typeof char.telekineticTarget>,
        dz: number
      ) => {
        const checkX = char.telekineticFrozenPos?.x ?? (tkObj.position.x - mod.appliedWaveOffsetX);
        const checkY = char.telekineticFrozenPos?.y ?? (tkObj.position.y - mod.appliedWaveOffsetY);
        const wallAtTarget = execCtx.arena?.getWallAt(checkX, checkY);
        const curObjMeanZ = Math.max(0, tkObj.position.z - mod.appliedWaveOffsetZ);
        const wallTopFloor = (wallAtTarget && curObjMeanZ >= wallAtTarget.wallHeight - 0.05)
          ? wallAtTarget.wallHeight
          : 0;
        const groundFloorZ = Math.max(0, tkObj.supportingSurfaceHeight ?? 0, wallTopFloor);
        const curMeanZ = mod.isGroundedHold
          ? groundFloorZ
          : (mod.targetHoldZ ?? Math.max(groundFloorZ, tkObj.position.z - mod.appliedWaveOffsetZ));
        const maxZ = char.position.z + Math.max(1.5, mod.getTelekinesisReach(char.properties) * 0.92);
        const rawNextZ = curMeanZ + dz;

        if (mod.isGroundedHold) {
          if (dz <= 0) {
            mod.groundedLiftAccum = 0;
            mod.targetHoldZ = groundFloorZ;
          } else {
            mod.groundedLiftAccum += dz;
            if (mod.groundedLiftAccum >= 0.22) {
              mod.isGroundedHold = false;
              mod.targetHoldZ = Math.max(groundFloorZ + 0.08, Math.min(maxZ, groundFloorZ + mod.groundedLiftAccum));
              mod.groundedLiftAccum = 0;
            } else {
              mod.targetHoldZ = groundFloorZ;
            }
          }
        } else {
          mod.groundedLiftAccum = 0;
          if (dz < 0 && (rawNextZ <= groundFloorZ + 0.06 || tkObj.position.z <= groundFloorZ + 0.025)) {
            engageGroundedHold(mod, tkObj, groundFloorZ);
          } else {
            const clampedZ = Math.max(groundFloorZ, Math.min(maxZ, rawNextZ));
            if (clampedZ <= groundFloorZ + 0.01) {
              engageGroundedHold(mod, tkObj, groundFloorZ);
            } else {
              mod.targetHoldZ = clampedZ;
            }
          }
        }
      };

      if (!execCtx.gamepadStates && !execCtx.touchStates) {
        activeRawDragThisFrame = true;
        ModularBlockEvaluator.activeRawDragBlockId = tkControlBlock?.id || "block-kestrel-tk";
        input.beginRawDrag((_dx, dy) => {
          const mod = char.telekinesisModule;
          const tkObj = char.telekineticTarget;
          if (!mod || !tkObj) return;
          const ppu = Math.max(10, input.pixelsPerUnit || 48);
          const hoverScale = Math.max(0.25, execCtx.arena?.visualAltitudeScale ?? 0.5);
          const dzPerPx = 1.0 / (ppu * hoverScale);
          applyElevationDelta(mod, tkObj, -dy * dzPerPx);
        });
      } else if (execCtx.gamepadStates && tkMod) {
        const gpRightStick = (execCtx.gamepadStates as any)?.rightStick ?? execCtx.getGamepadAxis(execCtx.gamepadStates.slotIndex, "RightStick");
        const ry = gpRightStick?.y ?? 0;
        if (Math.abs(ry) > 0.12) {
          applyElevationDelta(tkMod, char.telekineticTarget, -ry * 7.5 * execCtx.dt);
        }
      }
    }

    // Determine if any aiming/throwing/laser/vomit/telekinesis state is active this frame
    const throwControlBlock = blocks.find((blk) => blk.enabled && blk.type === "throw") as ThrowControlBlock | undefined;
    const isHoldingGunWithoutThrowOverride = Boolean(
      ((char.heldObject?.gunModule && char.heldObject.gunModule.enabled) ||
        (isTkObjectControlNow && char.telekineticTarget?.gunModule && char.telekineticTarget.gunModule.enabled)) &&
      !isGunThrowOverrideHeldPreEval
    );
    const powerThrowSlotPreEval = throwControlBlock
      ? (throwControlBlock.chargeTrigger?.code
        ? throwControlBlock.chargeTrigger
        : (throwControlBlock.fireTrigger?.code
          ? throwControlBlock.fireTrigger
          : (throwControlBlock.quickTrigger?.code ? throwControlBlock.quickTrigger : throwControlBlock.aimTrigger)))
      : undefined;
    const isPowerThrowStylePreEval = Boolean(
      throwControlBlock &&
      (char.throwStyleMode === "power" || (char.throwStyleMode === null && throwControlBlock.defaultThrowStyle === "power"))
    );
    const isThrowSlotAimingNow = Boolean(
      throwControlBlock &&
      !wasThrowCanceledThisFrame &&
      !(char as any)._throwRequiresFreshPress &&
      !isHoldingGunWithoutThrowOverride &&
      (char.heldObject || isTkObjectControlNow || char.grappledTarget) &&
      (
        (isPowerThrowStylePreEval && powerThrowSlotPreEval?.code && (
          isSlotActive(powerThrowSlotPreEval, "hold", false, throwControlBlock.id, "check") ||
          isSlotActive(powerThrowSlotPreEval, "down", false, throwControlBlock.id, "check") ||
          getSlotAnalogValue(powerThrowSlotPreEval) > 0.15
        )) ||
        (throwControlBlock.mode === "chargeAndRelease" && isSlotActive(throwControlBlock.chargeTrigger, "hold", false, throwControlBlock.id, "check")) ||
        (throwControlBlock.mode === "holdAndRelease" && isSlotActive(throwControlBlock.chargeTrigger, "hold", false, throwControlBlock.id, "check")) ||
        (throwControlBlock.mode === "aimAndFire" && isSlotActive(throwControlBlock.aimTrigger, "hold", false, throwControlBlock.id, "check")) ||
        (throwControlBlock.mode === "aimWallClear" && isSlotActive(throwControlBlock.aimTrigger, "hold", false, throwControlBlock.id, "check")) ||
        (throwControlBlock.mode === "triggerPullForce" && getSlotAnalogValue(throwControlBlock.chargeTrigger) > 0.05)
      )
    );
    const isAnyAbilityAiming = Boolean(
      isAimingTrajectory ||
      isLaserAiming ||
      isLaserFiring ||
      isVomitAiming ||
      isTkObjectControlNow ||
      ((char.heldObject || isTkObjectControlNow) && (
        char.isChargingThrow ||
        char.isHoldingThrowRelease ||
        char.isAimingWallClear ||
        char.isTriggerPullThrowing ||
        char.isPowerThrowCharging
      )) ||
      (char.grappledTarget && char.isChargingShove) ||
      char.isAimingTrajectory ||
      isThrowSlotAimingNow
    );
    if (locoBlock && locoBlock.mode !== "analogStick" && locoBlock.cursorSteerMode === "whenAiming" && isAnyAbilityAiming) {
      isSteerCursorActive = true;
      char.isSteeringCursor = true;
    }

    // Resolve controller manual aim mode (Raw Vector vs Cursor) and per-module contextual overrides
    const grappleBlockForMode = blocks.find((blk) => blk.enabled && blk.type === "grapple") as GrappleControlBlock | undefined;
    const meleeBlockForMode = blocks.find((blk) => blk.enabled && blk.type === "melee") as MeleeControlBlock | undefined;
    const telepunchBlockForMode = blocks.find((blk) => blk.enabled && blk.type === "telepunch") as TelepunchControlBlock | undefined;
    const facingBlockForMode = blocks.find((blk) => blk.enabled && blk.type === "facing") as FacingControlBlock | undefined;

    const rawDefaultAimMode: ControllerAimInputMode = cursorControlBlock?.defaultAimMode ?? "rawVector";
    let manualAimMode: ControllerAimInputMode = (char as any)._manualAimInputMode ?? rawDefaultAimMode;
    const gpModeToggleSlot = cursorControlBlock
      ? (cursorControlBlock.modeToggleTrigger !== undefined
        ? cursorControlBlock.modeToggleTrigger
        : { code: "GamepadRS", requireCleanPress: true })
      : null;
    if (execCtx.gamepadStates && cursorControlBlock && cursorControlBlock.enabled && gpModeToggleSlot?.code) {
      const toggleSlot: BlockInputSlot = { ...gpModeToggleSlot, requireCleanPress: true };
      if (isSlotActive(toggleSlot, "down", true, cursorControlBlock.id, "cursor.modeToggle")) {
        manualAimMode = manualAimMode === "rawVector" ? "cursor" : "rawVector";
        (char as any)._manualAimInputMode = manualAimMode;
        claimSlot(toggleSlot, cursorControlBlock.id, "cursor.modeToggle", true);
      }
    } else if (execCtx.gamepadStates && !(char as any)._manualAimInputMode) {
      (char as any)._manualAimInputMode = manualAimMode;
    }

    const activeGunObjPreEval =
      (char.heldObject?.gunModule && char.heldObject.gunModule.enabled ? char.heldObject : null) ||
      (char.telekineticTarget?.gunModule && char.telekineticTarget.gunModule.enabled ? char.telekineticTarget : null);
    const isFireWeaponDownPreEval = Boolean(
      activeGunObjPreEval &&
      !isTkElevationControlNow &&
      !isGunThrowOverrideHeldPreEval &&
      !isLaserAiming &&
      !isLaserFiring &&
      !isVomitAiming &&
      itemBlockForTk?.fireWeapon?.code &&
      (isSlotActive(itemBlockForTk.fireWeapon, "hold", false, itemBlockForTk.id, "check") ||
        isSlotActive(itemBlockForTk.fireWeapon, "down", false, itemBlockForTk.id, "check"))
    );
    const isTkGunControlPreEval = Boolean(
      activeGunObjPreEval &&
      activeGunObjPreEval === char.telekineticTarget &&
      !isGunThrowOverrideHeldPreEval &&
      (isTkObjectControlNow || isFireWeaponDownPreEval)
    );
    const meleeHoldSlotPreEval =
      meleeBlockForMode?.holdToRepeat && meleeBlockForMode.punch
        ? { ...meleeBlockForMode.punch, requireCleanPress: false }
        : meleeBlockForMode?.punch;
    const isMeleePreEval = Boolean(
      meleeBlockForMode &&
      !isLaserAiming &&
      !isLaserFiring &&
      !isVomitAiming &&
      (meleeBlockForMode.holdToRepeat
        ? (!isSlotStageLocked(meleeBlockForMode.punch, true) &&
          isSlotActive(meleeHoldSlotPreEval, "hold", false, meleeBlockForMode.id, "check"))
        : isSlotActive(meleeBlockForMode.punch, "down", false, meleeBlockForMode.id, "check"))
    );
    const isTelepunchPreEval = Boolean(
      telepunchBlockForMode &&
      char.telepunchModule?.enabled &&
      !char.telepunchModule.isBlockedByHeldItem(char) &&
      !isLaserAiming &&
      !isLaserFiring &&
      !isVomitAiming &&
      isSlotActive(telepunchBlockForMode.trigger ?? (execCtx.gamepadStates ? { code: "GamepadB" } : { code: "KeyF" }), "down", false, telepunchBlockForMode.id, "check")
    );
    const isTkHoldingObjNow = Boolean(char.telekineticTarget && !char.heldObject && !char.grappledTarget);
    const isAutoBarfCodeDownPre = (code?: string | null): boolean => {
      if (!code) return false;
      if (isButtonCodePhysicallyDown(code) || tokens.isDown(code)) return true;
      if (code === "GamepadLT" || code === "GamepadRT") {
        return getSlotAnalogValue({ code }) > 0.15;
      }
      return false;
    };
    const isBlockSlotHeldPre = (slot?: BlockInputSlot | null): boolean => Boolean(
      slot?.code &&
      isSlotStageSatisfied(slot) &&
      !isSlotStageLocked(slot) &&
      isAutoBarfCodeDownPre(slot.code) &&
      (!slot.gateButtons?.length ||
        slot.gateButtons.every((g) => !g || isAutoBarfCodeDownPre(g)))
    );
    const itemDropSlotPre = itemBlockForTk?.drop;
    const isItemDropSlotHeldPre = isBlockSlotHeldPre(itemDropSlotPre);
    const autoBarfSlotPreEval = vomitBlock?.autoBarfTrigger;
    const computeAutoBarfStandby = (
      vomitBlk: VomitControlBlock | undefined,
      autoSlot: BlockInputSlot | undefined,
      opts: {
        isVomitDepositingNow: boolean;
        isTouchAutoFillDropHeldNow: boolean;
        isAutoBarfDownNow: boolean;
      }
    ): boolean => {
      if (
        !vomitBlk?.enabled ||
        (vomitBlk.mode || "depositInMouth") !== "depositInMouth" ||
        !autoSlot?.code ||
        !isSlotStageSatisfied(autoSlot) ||
        isLaserAiming ||
        isLaserFiring ||
        isVomitAiming ||
        opts.isVomitDepositingNow ||
        opts.isTouchAutoFillDropHeldNow ||
        Boolean(vomitBlk.autoDropAtFullSizeOnDropHold && isItemDropSlotHeldPre) ||
        char.telekineticTarget ||
        char.grappledTarget ||
        !VomitCapability.canDepositIntoMouth(char) ||
        !char.throwModule?.enabled ||
        !char.hasStrength
      ) {
        if (!opts.isAutoBarfDownNow) {
          (char as any)._gamepadAutoBarfStandbyLatched = false;
        }
        return false;
      }
      if (execCtx.touchStates && vomitBlk.touchAimVectorCode && vomitBlk.touchAimVectorCode.startsWith("Touch:")) {
        const touchWid = vomitBlk.touchAimVectorCode.split(":")[1];
        return Boolean(
          touchWid &&
          execCtx.touchStates.isWidgetTouching(touchWid) &&
          execCtx.touchStates.hasWidgetDraggedOut(touchWid)
        );
      }
      if (execCtx.gamepadStates) {
        if (!opts.isAutoBarfDownNow) {
          (char as any)._gamepadAutoBarfStandbyLatched = false;
          return false;
        }
        if (!char.heldObject) {
          (char as any)._gamepadAutoBarfStandbyLatched = true;
          return true;
        }
        if (
          Boolean((char as any)._gamepadAutoBarfStandbyLatched) &&
          VomitCapability.isVomitBall(char, char.heldObject)
        ) {
          return true;
        }
        (char as any)._gamepadAutoBarfStandbyLatched = false;
        return false;
      }
      return autoSlot.inputMode === "staged";
    };
    const isAutoBarfPreEval = Boolean(
      vomitBlock?.enabled &&
      autoBarfSlotPreEval?.code &&
      isSlotStageSatisfied(autoBarfSlotPreEval) &&
      !isSlotStageLocked(autoBarfSlotPreEval) &&
      !isLaserAiming &&
      !isLaserFiring &&
      VomitCapability.canDepositIntoMouth(char) &&
      isAutoBarfCodeDownPre(autoBarfSlotPreEval.code) &&
      (!autoBarfSlotPreEval.gateButtons?.length ||
        autoBarfSlotPreEval.gateButtons.every((g) => !g || isAutoBarfCodeDownPre(g)))
    );
    const isAutoBarfStandbyPreEval = computeAutoBarfStandby(vomitBlock, autoBarfSlotPreEval, {
      isVomitDepositingNow: false,
      isTouchAutoFillDropHeldNow: Boolean(
        execCtx.touchStates &&
        vomitBlock?.touchAimVectorCode &&
        vomitBlock.touchAimVectorCode.startsWith("Touch:") &&
        execCtx.touchStates.isDown(`Touch:${vomitBlock.touchAimVectorCode.split(":")[1]}:switchOn`)
      ),
      isAutoBarfDownNow: Boolean(autoBarfSlotPreEval?.code && isAutoBarfCodeDownPre(autoBarfSlotPreEval.code)),
    });
    const vomitDepositSlotPre = vomitBlock?.depositTrigger?.code
      ? vomitBlock.depositTrigger
      : (vomitBlock?.aimTrigger?.code ? vomitBlock.aimTrigger : vomitBlock?.chargeTrigger);
    const isVomitAutoDropComboPre = Boolean(
      vomitBlock?.enabled &&
      (vomitBlock.mode || "depositInMouth") === "depositInMouth" &&
      vomitBlock.autoDropAtFullSizeOnDropHold &&
      isItemDropSlotHeldPre &&
      !isAutoBarfPreEval &&
      !isLaserAiming &&
      !isLaserFiring &&
      VomitCapability.canDepositIntoMouth(char) &&
      isBlockSlotHeldPre(vomitDepositSlotPre)
    );
    const isHoldingGunForAimPreEval = Boolean(
      char.heldObject?.gunModule &&
      char.heldObject.gunModule.enabled &&
      !isGunThrowOverrideHeldPreEval
    );
    const isThrowOrShoveActivePreEval = Boolean(
      isAutoBarfPreEval ||
      isAutoBarfStandbyPreEval ||
      isThrowSlotAimingNow ||
      ((char.heldObject || isTkObjectControlNow) && (
        char.isChargingThrow ||
        char.isHoldingThrowRelease ||
        char.isAimingWallClear ||
        char.isTriggerPullThrowing ||
        char.isPowerThrowCharging
      )) ||
      (char.grappledTarget && char.isChargingShove) ||
      (isGunThrowOverrideHeldPreEval && (isThrowMainSlotHeldPreEval || isThrowStateActivePreEval)) ||
      isTkObjectControlNow
    );
    const isTkAimingNowPreEval = Boolean(
      isTkHoldingObjNow &&
      (isTkObjectControlNow || isTkGunControlPreEval || isThrowOrShoveActivePreEval)
    );

    let activeModeOverride: ControllerAimModeOverride = "inherit";
    let activeCursorPresetId: string | undefined;
    let activeRawVectorPresetId: string | undefined;
    let activeCursorPresetSourceBlock: ControlBlock | undefined;
    let activeRawPresetSourceBlock: ControlBlock | undefined;
    if (execCtx.gamepadStates) {
      if (isLaserAiming || isLaserFiring) {
        activeModeOverride = laserBlock?.aimInputModeOverride ?? "inherit";
        activeCursorPresetId = laserBlock?.cursorPresetId;
        activeRawVectorPresetId = laserBlock?.rawVectorPresetId;
        activeCursorPresetSourceBlock = laserBlock;
        activeRawPresetSourceBlock = laserBlock;
      } else if (
        isVomitAiming ||
        char.isVomitAiming ||
        Boolean((char as any).isChargingVomit) ||
        Boolean((char as any).isHoldingVomitRelease) ||
        Boolean((char as any).isAimingVomitWallClear) ||
        Boolean((char as any).isTriggerPullVomiting)
      ) {
        activeModeOverride =
          vomitBlock?.arcStrategy === "horizontalDirection"
            ? "rawVector"
            : (vomitBlock?.aimInputModeOverride ?? "inherit");
        activeCursorPresetId = vomitBlock?.cursorPresetId;
        activeRawVectorPresetId = vomitBlock?.rawVectorPresetId;
        activeCursorPresetSourceBlock = vomitBlock;
        activeRawPresetSourceBlock = vomitBlock;
      } else if (isTkAimingNowPreEval) {
        const tkObjOverride = tkControlBlock?.objectAimModeOverride ?? "inherit";
        const isTkPowerThrowPreEval = Boolean(
          isPowerThrowStylePreEval &&
          !isTkGunControlPreEval &&
          (isThrowSlotAimingNow || char.isPowerThrowCharging || char.isHoldingThrowRelease)
        );
        if (isTkPowerThrowPreEval) {
          activeModeOverride = throwBlockForPreEval?.powerThrowAimInputModeOverride ?? "inherit";
        } else if (tkObjOverride !== "inherit") {
          activeModeOverride = tkObjOverride;
        } else if (isTkGunControlPreEval) {
          activeModeOverride = itemBlockForTk?.gunAimInputModeOverride ?? "inherit";
        } else {
          activeModeOverride = throwBlockForPreEval?.aimInputModeOverride ?? "inherit";
        }
        if (isTkPowerThrowPreEval) {
          activeCursorPresetId = throwBlockForPreEval?.powerThrowCursorPresetId;
          activeCursorPresetSourceBlock = throwBlockForPreEval;
        } else if (tkControlBlock?.objectCursorPresetId) {
          activeCursorPresetId = tkControlBlock.objectCursorPresetId;
          activeCursorPresetSourceBlock = tkControlBlock;
        } else if (isTkGunControlPreEval) {
          activeCursorPresetId = itemBlockForTk?.gunCursorPresetId;
          activeCursorPresetSourceBlock = itemBlockForTk;
        } else {
          activeCursorPresetId = throwBlockForPreEval?.cursorPresetId;
          activeCursorPresetSourceBlock = throwBlockForPreEval;
        }
        if (isTkPowerThrowPreEval) {
          activeRawVectorPresetId = throwBlockForPreEval?.powerThrowRawVectorPresetId;
          activeRawPresetSourceBlock = throwBlockForPreEval;
        } else if (tkControlBlock?.objectRawVectorPresetId) {
          activeRawVectorPresetId = tkControlBlock.objectRawVectorPresetId;
          activeRawPresetSourceBlock = tkControlBlock;
        } else if (isTkGunControlPreEval) {
          activeRawVectorPresetId = itemBlockForTk?.gunRawVectorPresetId;
          activeRawPresetSourceBlock = itemBlockForTk;
        } else {
          activeRawVectorPresetId = throwBlockForPreEval?.rawVectorPresetId;
          activeRawPresetSourceBlock = throwBlockForPreEval;
        }
      } else if (isTkHoldingObjNow) {
        activeModeOverride = tkControlBlock?.aimInputModeOverride ?? "cursor";
        activeCursorPresetId = tkControlBlock?.cursorPresetId;
        activeRawVectorPresetId = tkControlBlock?.rawVectorPresetId;
        activeCursorPresetSourceBlock = tkControlBlock;
        activeRawPresetSourceBlock = tkControlBlock;
      } else if (isThrowOrShoveActivePreEval) {
        if (char.isChargingShove || (char.grappledTarget && !char.heldObject)) {
          const throwShoveOv = throwBlockForPreEval?.shoveAimInputModeOverride;
          activeModeOverride =
            (throwShoveOv && throwShoveOv !== "inherit")
              ? throwShoveOv
              : (grappleBlockForMode?.aimInputModeOverride ?? throwShoveOv ?? "inherit");
          if (throwBlockForPreEval?.shoveCursorPresetId) {
            activeCursorPresetId = throwBlockForPreEval.shoveCursorPresetId;
            activeCursorPresetSourceBlock = throwBlockForPreEval;
          } else {
            activeCursorPresetId = grappleBlockForMode?.cursorPresetId;
            activeCursorPresetSourceBlock = grappleBlockForMode;
          }
          if (throwBlockForPreEval?.shoveRawVectorPresetId) {
            activeRawVectorPresetId = throwBlockForPreEval.shoveRawVectorPresetId;
            activeRawPresetSourceBlock = throwBlockForPreEval;
          } else {
            activeRawVectorPresetId = grappleBlockForMode?.rawVectorPresetId;
            activeRawPresetSourceBlock = grappleBlockForMode;
          }
        } else if (isPowerThrowStylePreEval) {
          activeModeOverride = throwBlockForPreEval?.powerThrowAimInputModeOverride ?? "inherit";
          activeCursorPresetId = throwBlockForPreEval?.powerThrowCursorPresetId;
          activeRawVectorPresetId = throwBlockForPreEval?.powerThrowRawVectorPresetId;
          activeCursorPresetSourceBlock = throwBlockForPreEval;
          activeRawPresetSourceBlock = throwBlockForPreEval;
        } else {
          activeModeOverride = throwBlockForPreEval?.aimInputModeOverride ?? "inherit";
          activeCursorPresetId = throwBlockForPreEval?.cursorPresetId;
          activeRawVectorPresetId = throwBlockForPreEval?.rawVectorPresetId;
          activeCursorPresetSourceBlock = throwBlockForPreEval;
          activeRawPresetSourceBlock = throwBlockForPreEval;
        }
      } else if ((isFireWeaponDownPreEval && activeGunObjPreEval) || (isHoldingGunForAimPreEval && !isMeleePreEval)) {
        activeModeOverride = itemBlockForTk?.gunAimInputModeOverride ?? "inherit";
        activeCursorPresetId = itemBlockForTk?.gunCursorPresetId;
        activeRawVectorPresetId = itemBlockForTk?.gunRawVectorPresetId;
        activeCursorPresetSourceBlock = itemBlockForTk;
        activeRawPresetSourceBlock = itemBlockForTk;
      } else if (isMeleePreEval) {
        activeModeOverride = meleeBlockForMode?.aimInputModeOverride ?? "inherit";
        activeCursorPresetId = meleeBlockForMode?.cursorPresetId;
        activeRawVectorPresetId = meleeBlockForMode?.rawVectorPresetId;
        activeCursorPresetSourceBlock = meleeBlockForMode;
        activeRawPresetSourceBlock = meleeBlockForMode;
      } else if (isTelepunchPreEval) {
        activeModeOverride = telepunchBlockForMode?.aimInputModeOverride ?? "inherit";
        activeCursorPresetId = telepunchBlockForMode?.cursorPresetId;
        activeRawVectorPresetId = telepunchBlockForMode?.rawVectorPresetId;
        activeCursorPresetSourceBlock = telepunchBlockForMode;
        activeRawPresetSourceBlock = telepunchBlockForMode;
      } else {
        const itemOv = itemBlockForTk?.aimInputModeOverride ?? "inherit";
        activeModeOverride = itemOv !== "inherit" ? itemOv : (facingBlockForMode?.aimInputModeOverride ?? "inherit");
        activeCursorPresetId = itemBlockForTk?.cursorPresetId || facingBlockForMode?.cursorPresetId;
        activeRawVectorPresetId = itemBlockForTk?.rawVectorPresetId || facingBlockForMode?.rawVectorPresetId;
        activeCursorPresetSourceBlock = itemBlockForTk?.cursorPresetId ? itemBlockForTk : facingBlockForMode;
        activeRawPresetSourceBlock = itemBlockForTk?.rawVectorPresetId ? itemBlockForTk : facingBlockForMode;
      }
    }

    const effectivePresetCursorForCursor = ControlBlockInheritance.resolvePresetCursorBlockForBlock(
      activeCursorPresetSourceBlock,
      cursorBlockForPresets,
      deviceChannel,
      ownerPrefabId
    );
    const effectivePresetCursorForRaw = ControlBlockInheritance.resolvePresetCursorBlockForBlock(
      activeRawPresetSourceBlock,
      cursorBlockForPresets,
      deviceChannel,
      ownerPrefabId
    );

    const cursorPresetPool: StickCursorPreset[] =
      effectivePresetCursorForCursor?.cursorPresets && effectivePresetCursorForCursor.cursorPresets.length > 0
        ? effectivePresetCursorForCursor.cursorPresets
        : (cursorBlockForPresets?.cursorPresets && cursorBlockForPresets.cursorPresets.length > 0
          ? cursorBlockForPresets.cursorPresets
          : DEFAULT_STICK_CURSOR_PRESETS);
    const rawPresetPool: RawVectorPreset[] =
      effectivePresetCursorForRaw?.rawVectorPresets && effectivePresetCursorForRaw.rawVectorPresets.length > 0
        ? effectivePresetCursorForRaw.rawVectorPresets
        : (cursorBlockForPresets?.rawVectorPresets && cursorBlockForPresets.rawVectorPresets.length > 0
          ? cursorBlockForPresets.rawVectorPresets
          : DEFAULT_RAW_VECTOR_PRESETS);
    const activeCursorPreset = activeCursorPresetId
      ? (cursorPresetPool.find((p) => p.id === activeCursorPresetId)
        ?? cursorBlockForPresets?.cursorPresets?.find((p) => p.id === activeCursorPresetId)
        ?? DEFAULT_STICK_CURSOR_PRESETS.find((p) => p.id === activeCursorPresetId))
      : undefined;
    const activeRawVectorPreset = activeRawVectorPresetId
      ? (rawPresetPool.find((p) => p.id === activeRawVectorPresetId)
        ?? cursorBlockForPresets?.rawVectorPresets?.find((p) => p.id === activeRawVectorPresetId)
        ?? DEFAULT_RAW_VECTOR_PRESETS.find((p) => p.id === activeRawVectorPresetId))
      : undefined;

    const effectiveAimMode: ControllerAimInputMode = execCtx.gamepadStates
      ? (activeModeOverride !== "inherit" ? activeModeOverride : (isSteerCursorActive ? "cursor" : manualAimMode))
      : "cursor";
    const isStickReleaseThrowModeActive = Boolean(
      execCtx.gamepadStates &&
      effectiveAimMode === "rawVector" &&
      throwBlockForPreEval?.rawVectorReleaseTrigger === "stickRelease"
    );

    (char as any).manualAimInputMode = manualAimMode;
    (char as any).effectiveAimInputMode = effectiveAimMode;
    char.isCursorModeActive = effectiveAimMode === "cursor" || isSteerCursorActive;

    const prevEffectiveAimMode = (char as any)._prevEffectiveAimMode as ControllerAimInputMode | undefined;
    const savedTkCursor = (char as any)._tkCursorState as {
      targetId: string;
      relOffset: { x: number; y: number };
      worldPos: { x: number; y: number };
      anchorMode: StickCursorAnchorMode;
    } | null | undefined;
    const hasMatchingTkCursor = Boolean(
      execCtx.gamepadStates &&
      char.telekineticTarget &&
      savedTkCursor &&
      savedTkCursor.targetId === char.telekineticTarget.id
    );
    if (!execCtx.gamepadStates || effectiveAimMode !== "cursor") {
      (char as any)._cursorAwaitingStickRecenter = false;
      (char as any)._worldCursorDragRadius = null;
      // While temporarily in rawVector mode (e.g. holding RT to shoot a telekinetically held gun),
      // keep the saved telekinetic cursor offset synced with player movement and world/view bounds
      // so releasing RT restores the exact player-relative cursor without drifting toward the lagged/recoiled gun.
      if (execCtx.gamepadStates && effectiveAimMode === "rawVector" && !isTkObjectControlNow && !isTkElevationControlNow) {
        (char as any)._tkCursorState = null;
      } else if (hasMatchingTkCursor && savedTkCursor && execCtx.gamepadStates) {
        const slot = input.gamepadSlots.get(execCtx.gamepadStates.slotIndex);
        if (savedTkCursor.anchorMode === "player" || usePlayerAnchorForTkFreeze) {
          savedTkCursor.worldPos.x = char.position.x + savedTkCursor.relOffset.x;
          savedTkCursor.worldPos.y = char.position.y + savedTkCursor.relOffset.y;
          input.clampWorldPosToView(savedTkCursor.worldPos, activeCursorVp, 10, execCtx.arena);
          savedTkCursor.relOffset.x = savedTkCursor.worldPos.x - char.position.x;
          savedTkCursor.relOffset.y = savedTkCursor.worldPos.y - char.position.y;
        }
        if (slot) {
          slot.aimPos.x = savedTkCursor.worldPos.x;
          slot.aimPos.y = savedTkCursor.worldPos.y;
          if (!slot.aimOffset) slot.aimOffset = { x: 0, y: 0 };
          slot.aimOffset.x = slot.aimPos.x - char.position.x;
          slot.aimOffset.y = slot.aimPos.y - char.position.y;
          slot.lastPlayerAnchorPos = { x: char.position.x, y: char.position.y };
          input.syncGamepadViewportPosFromWorldPos(execCtx.gamepadStates.slotIndex, slot.aimPos);
        }
      }
    } else if (prevEffectiveAimMode === "rawVector") {
      const slot = input.gamepadSlots.get(execCtx.gamepadStates.slotIndex);
      const stickVecSwitch = cursorControlBlock?.stick === "leftStick"
        ? ((execCtx.gamepadStates as any)?.leftStick ?? execCtx.getGamepadAxis(execCtx.gamepadStates.slotIndex, "LeftStick"))
        : ((execCtx.gamepadStates as any)?.rightStick ?? execCtx.getGamepadAxis(execCtx.gamepadStates.slotIndex, "RightStick"));
      const sMagSwitch = stickVecSwitch ? Math.hypot(stickVecSwitch.x, stickVecSwitch.y) : 0;
      const requireRecenter = cursorControlBlock ? cursorControlBlock.requireStickRecenterOnCursorSwitch !== false : true;
      const recenterThresh = Math.max(0.0, Math.min(0.8, cursorControlBlock?.stickRecenterThreshold ?? 0.15));
      (char as any)._cursorAwaitingStickRecenter = requireRecenter && sMagSwitch > recenterThresh;
      (char as any)._worldCursorDragRadius = null;
      if (slot) {
        if (hasMatchingTkCursor && savedTkCursor && !isTkObjectControlNow) {
          if (savedTkCursor.anchorMode === "player" || usePlayerAnchorForTkFreeze) {
            targetAimPos.x = char.position.x + savedTkCursor.relOffset.x;
            targetAimPos.y = char.position.y + savedTkCursor.relOffset.y;
          } else {
            targetAimPos.x = savedTkCursor.worldPos.x;
            targetAimPos.y = savedTkCursor.worldPos.y;
          }
        } else if (char.telekineticTarget && !isTkObjectControlNow) {
          targetAimPos.x = char.telekineticTarget.position.x - (char.telekinesisModule?.appliedWaveOffsetX ?? 0);
          targetAimPos.y = char.telekineticTarget.position.y - (char.telekinesisModule?.appliedWaveOffsetY ?? 0);
        } else {
          const snapAngle = sMagSwitch > 0.12 ? Math.atan2(stickVecSwitch.y, stickVecSwitch.x) : (char.facingAngle ?? 0);
          const snapDist = cursorControlBlock?.controlMode === "aroundCharacter" ? 3.5 : 3.0;
          targetAimPos.x = char.position.x + Math.cos(snapAngle) * snapDist;
          targetAimPos.y = char.position.y + Math.sin(snapAngle) * snapDist;
        }
        input.clampWorldPosToView(targetAimPos, activeCursorVp, 10, execCtx.arena);
        slot.aimPos.x = targetAimPos.x;
        slot.aimPos.y = targetAimPos.y;
        if (!slot.aimOffset) slot.aimOffset = { x: 0, y: 0 };
        slot.aimOffset.x = slot.aimPos.x - char.position.x;
        slot.aimOffset.y = slot.aimPos.y - char.position.y;
        slot.lastPlayerAnchorPos = { x: char.position.x, y: char.position.y };
        input.syncGamepadViewportPosFromWorldPos(execCtx.gamepadStates.slotIndex, slot.aimPos);
      }
    }
    (char as any)._prevEffectiveAimMode = effectiveAimMode;

    // Dedicated Game Cursor control block (Right Stick or Left Stick cursor steering)
    let isRightStickCursorActive = false;
    let isCursorBlockLeftStickActive = false;
    const prevCursorCharPos = (char as any)._prevCursorCharPos as { x: number; y: number } | undefined;
    if (execCtx.gamepadStates) {
      const gpSlotForCursor = input.gamepadSlots.get(execCtx.gamepadStates.slotIndex);
      if (gpSlotForCursor) {
        gpSlotForCursor.cursorBoostVisual = null;
        gpSlotForCursor.isTkControlActive = isTkObjectControlNow;
        const tkSavedAnchor: StickCursorAnchorMode | null = (
          hasMatchingTkCursor &&
          savedTkCursor &&
          !isTkObjectControlNow &&
          !isTkElevationControlNow
        ) ? savedTkCursor.anchorMode : null;
        gpSlotForCursor.pinToScreen = tkSavedAnchor !== null ? tkSavedAnchor === "screen" : true;
        gpSlotForCursor.stickToPlayer = tkSavedAnchor === "player";
        gpSlotForCursor.manualAimInputMode = manualAimMode;
        gpSlotForCursor.effectiveAimInputMode = effectiveAimMode;
      }
    }

    if (execCtx.gamepadStates && cursorControlBlock && cursorControlBlock.enabled && cursorControlBlock.stick !== "none") {
      const stickChoice = cursorControlBlock.stick || "rightStick";
      const actMode = cursorControlBlock.activationMode || "always";
      const controlMode = activeCursorPreset?.controlMode ?? cursorControlBlock.controlMode ?? "freeCursor";
      const presetMaxDist = activeCursorPreset?.maxDistance !== undefined
        ? activeCursorPreset.maxDistance
        : (cursorControlBlock.maxDistance ?? 0);
      const presetLockDistToMax = activeCursorPreset?.lockDistanceToMax ?? cursorControlBlock.lockDistanceToMax ?? false;
      const presetAnchorMode: StickCursorAnchorMode =
        activeCursorPreset?.anchorMode !== undefined
          ? activeCursorPreset.anchorMode
          : activeCursorPreset?.followCharacter !== undefined
            ? (activeCursorPreset.followCharacter ? "player" : "screen")
            : cursorControlBlock.anchorMode !== undefined
              ? cursorControlBlock.anchorMode
              : (cursorControlBlock.followCharacter === true ? "player" : "screen");
      const presetFollowChar = presetAnchorMode === "player";
      const toggleKey = `_cursorBlockToggle_${cursorControlBlock.id}`;

      if (actMode === "toggleButton" && cursorControlBlock.activationTrigger?.code) {
        const cursorBlockToggleSlot: BlockInputSlot = { ...cursorControlBlock.activationTrigger, requireCleanPress: true };
        if (isSlotActive(cursorBlockToggleSlot, "down", true, cursorControlBlock.id, "cursor.toggle")) {
          (char as any)[toggleKey] = !Boolean((char as any)[toggleKey]);
          claimSlot(cursorBlockToggleSlot, cursorControlBlock.id, "cursor.toggle", true);
        }
      }

      let isBlockActiveNow = false;
      if (effectiveAimMode === "cursor") {
        if (actMode === "always" || actMode === "toggleButton" || activeModeOverride === "cursor") {
          isBlockActiveNow = true;
        } else if (actMode === "whenHoldingButton") {
          if (cursorControlBlock.activationTrigger?.code && isSlotActive(cursorControlBlock.activationTrigger, "hold", false, cursorControlBlock.id, "cursor.hold")) {
            isBlockActiveNow = true;
            claimSlot(cursorControlBlock.activationTrigger, cursorControlBlock.id, "cursor.hold", false);
          }
        } else if (actMode === "whenAiming") {
          isBlockActiveNow = isAnyAbilityAiming;
        } else if (actMode === "whenTelekinesis") {
          isBlockActiveNow = isTkHoldingObjNow;
        } else if (actMode === "cursorWhenIdle") {
          const gpL = (execCtx.gamepadStates as any)?.leftStick ?? execCtx.getGamepadAxis(execCtx.gamepadStates.slotIndex, "LeftStick");
          const lMag = gpL ? Math.hypot(gpL.x, gpL.y) : 0;
          isBlockActiveNow = lMag <= 0.08;
        }
      }

      if (cursorControlBlock.recenterTrigger?.code && isSlotActive(cursorControlBlock.recenterTrigger, "down", true, cursorControlBlock.id, "cursor.recenter")) {
        const facing = char.facingAngle ?? 0;
        const maxD = presetMaxDist;
        const recenterDist = controlMode === "aroundCharacter" ? (maxD > 0 ? maxD : 6.0) : 3.0;
        targetAimPos.x = char.position.x + Math.cos(facing) * recenterDist;
        targetAimPos.y = char.position.y + Math.sin(facing) * recenterDist;
        input.clampWorldPosToView(targetAimPos, activeCursorVp, 10, execCtx.arena);
        (char as any)._cursorBlockOrbitOffset = null;
        (char as any)._worldCursorDragRadius = null;
        const slot = input.gamepadSlots.get(execCtx.gamepadStates.slotIndex);
        if (slot) {
          slot.aimPos.x = targetAimPos.x;
          slot.aimPos.y = targetAimPos.y;
          if (!slot.aimOffset) slot.aimOffset = { x: 0, y: 0 };
          slot.aimOffset.x = slot.aimPos.x - char.position.x;
          slot.aimOffset.y = slot.aimPos.y - char.position.y;
          slot.lastPlayerAnchorPos = { x: char.position.x, y: char.position.y };
          input.syncGamepadViewportPosFromWorldPos(execCtx.gamepadStates.slotIndex, slot.aimPos);
        }
        claimSlot(cursorControlBlock.recenterTrigger, cursorControlBlock.id, "cursor.recenter", true);
      }

      if (isBlockActiveNow) {
        if (stickChoice === "rightStick") {
          isRightStickCursorActive = true;
        } else if (stickChoice === "leftStick") {
          isCursorBlockLeftStickActive = true;
          isSteerCursorActive = true;
          char.isSteeringCursor = true;
        }

        const stickVec = stickChoice === "leftStick"
          ? ((execCtx.gamepadStates as any)?.leftStick ?? execCtx.getGamepadAxis(execCtx.gamepadStates.slotIndex, "LeftStick"))
          : ((execCtx.gamepadStates as any)?.rightStick ?? execCtx.getGamepadAxis(execCtx.gamepadStates.slotIndex, "RightStick"));
        const stickMag = stickVec ? Math.hypot(stickVec.x, stickVec.y) : 0;
        const skipForTkElevation = stickChoice === "rightStick" && isTkElevationControlNow;
        const requireRecenter = cursorControlBlock.requireStickRecenterOnCursorSwitch !== false;
        const recenterThresh = Math.max(0.0, Math.min(0.8, cursorControlBlock.stickRecenterThreshold ?? 0.15));
        if (!requireRecenter || stickMag <= recenterThresh) {
          (char as any)._cursorAwaitingStickRecenter = false;
        }
        const skipStickCursorInput = skipForTkElevation || Boolean((char as any)._cursorAwaitingStickRecenter);
        const baseSpeed = Math.max(
          0.5,
          (activeCursorPreset?.cursorSpeed && activeCursorPreset.cursorSpeed > 0
            ? activeCursorPreset.cursorSpeed
            : cursorControlBlock.cursorSpeed) ?? 17.0
        );
        const boostEnabled = activeCursorPreset
          ? Boolean(activeCursorPreset.speedBoostEnabled)
          : (cursorControlBlock.speedBoostEnabled !== false);
        const boostThreshold = Math.max(0.0, Math.min(0.98, activeCursorPreset?.speedBoostThreshold ?? cursorControlBlock.speedBoostThreshold ?? 0.8));
        const boostMultiplier = Math.max(0.1, Math.min(5.0, activeCursorPreset?.speedBoostMultiplier ?? cursorControlBlock.speedBoostMultiplier ?? 2.0));
        const minCursorSpeed = Math.max(0, activeCursorPreset?.minCursorSpeed ?? 0);
        const isSpeedBoosted = boostEnabled && stickMag >= boostThreshold;
        const effectiveSpeed = Math.max(minCursorSpeed, isSpeedBoosted ? baseSpeed * boostMultiplier : baseSpeed);
        const showBoostCircleNow = (activeCursorPreset
          ? (activeCursorPreset.showBoostCircle !== false)
          : (cursorControlBlock.showBoostCircle !== false)) && boostThreshold > 0.05;

        let clampedByMaxDist = false;
        const isStickToPlayerActive = presetFollowChar && !isTkObjectControlNow && !isTkElevationControlNow;
        const presetDynamicWorldDrag = activeCursorPreset
          ? Boolean(activeCursorPreset.dynamicWorldDrag)
          : Boolean(cursorControlBlock.dynamicWorldDrag);
        const isDynamicWorldDragActive = Boolean(
          controlMode !== "aroundCharacter" &&
          presetAnchorMode === "world" &&
          presetDynamicWorldDrag &&
          !isTkObjectControlNow &&
          !isTkElevationControlNow
        );
        const slotForAnchor = input.gamepadSlots.get(execCtx.gamepadStates.slotIndex);
        const rawStickVec = stickChoice === "leftStick"
          ? slotForAnchor?.movementVector
          : slotForAnchor?.aimStickVector;
        const rawStickMag = rawStickVec ? Math.hypot(rawStickVec.x, rawStickVec.y) : 0;
        const isPhysicallyPushingStick = !skipStickCursorInput && rawStickMag > 0.02;
        const prevCharPosForDrag = slotForAnchor?.lastPlayerAnchorPos ?? prevCursorCharPos ?? char.position;
        if (controlMode === "aroundCharacter") {
          (char as any)._worldCursorDragRadius = null;
          const maxDist = presetMaxDist > 0 ? presetMaxDist : 6.0;
          const minDist = Math.max(0.8, (char.colliderRadius ?? 0.35) + 0.45);
          if (!skipStickCursorInput && stickVec && stickMag > 0.08) {
            const unitX = stickVec.x / stickMag;
            const unitY = stickVec.y / stickMag;
            const curDist = presetLockDistToMax
              ? maxDist
              : minDist + Math.min(1.0, (stickMag - 0.08) / 0.92) * (maxDist - minDist);
            const offX = unitX * curDist;
            const offY = unitY * curDist;
            (char as any)._cursorBlockOrbitOffset = { x: offX, y: offY };
            targetAimPos.x = char.position.x + offX;
            targetAimPos.y = char.position.y + offY;
          } else {
            const savedOrbit = (char as any)._cursorBlockOrbitOffset as { x: number; y: number } | null | undefined;
            if (savedOrbit) {
              targetAimPos.x = char.position.x + savedOrbit.x;
              targetAimPos.y = char.position.y + savedOrbit.y;
            } else {
              const relX = targetAimPos.x - (prevCursorCharPos ? prevCursorCharPos.x : char.position.x);
              const relY = targetAimPos.y - (prevCursorCharPos ? prevCursorCharPos.y : char.position.y);
              const relDist = Math.hypot(relX, relY);
              if (relDist > maxDist && relDist > 0.001) {
                targetAimPos.x = char.position.x + (relX / relDist) * maxDist;
                targetAimPos.y = char.position.y + (relY / relDist) * maxDist;
              } else {
                targetAimPos.x = char.position.x + relX;
                targetAimPos.y = char.position.y + relY;
              }
            }
          }
        } else {
          if (isStickToPlayerActive && !isTkObjectControlNow && !isTkElevationControlNow) {
            const anchorPos = slotForAnchor?.lastPlayerAnchorPos ?? prevCursorCharPos;
            if (anchorPos) {
              targetAimPos.x += char.position.x - anchorPos.x;
              targetAimPos.y += char.position.y - anchorPos.y;
            }
          }
          const prevCursorX = targetAimPos.x;
          const prevCursorY = targetAimPos.y;
          if (!skipStickCursorInput && stickVec && stickMag > 0.02) {
            targetAimPos.x += stickVec.x * effectiveSpeed * execCtx.dt;
            targetAimPos.y += stickVec.y * effectiveSpeed * execCtx.dt;
          }
          const tkHoldReach = (
            presetAnchorMode === "world" &&
            isTkHoldingObjNow &&
            !isTkObjectControlNow &&
            !isTkElevationControlNow &&
            char.telekineticTarget &&
            char.telekinesisModule?.enabled
          )
            ? Math.max(0.5, char.telekinesisModule.getTelekinesisReach(char.properties) * 0.92)
            : 0;
          const maxDist = (presetMaxDist > 0 && tkHoldReach > 0)
            ? Math.min(presetMaxDist, tkHoldReach)
            : (presetMaxDist > 0 ? presetMaxDist : tkHoldReach);
          if (isDynamicWorldDragActive) {
            const curDragTargetId = char.telekineticTarget?.id ?? null;
            if ((char as any)._worldCursorDragTargetId !== curDragTargetId) {
              (char as any)._worldCursorDragTargetId = curDragTargetId;
              (char as any)._worldCursorDragRadius = null;
            }
            if (typeof (char as any)._worldCursorDragRadius !== "number") {
              const initDist = Math.hypot(
                prevCursorX - prevCharPosForDrag.x,
                prevCursorY - prevCharPosForDrag.y
              );
              (char as any)._worldCursorDragRadius = maxDist > 0 ? Math.min(initDist, maxDist) : initDist;
            }
            let dragRadius = (char as any)._worldCursorDragRadius as number;
            if (isPhysicallyPushingStick) {
              const stickDistFromPrevChar = Math.hypot(
                targetAimPos.x - prevCharPosForDrag.x,
                targetAimPos.y - prevCharPosForDrag.y
              );
              dragRadius = maxDist > 0 ? Math.min(stickDistFromPrevChar, maxDist) : stickDistFromPrevChar;
              (char as any)._worldCursorDragRadius = dragRadius;
            }
            const effectiveLeash = maxDist > 0 ? Math.min(dragRadius, maxDist) : dragRadius;
            const dx = targetAimPos.x - char.position.x;
            const dy = targetAimPos.y - char.position.y;
            const dist = Math.hypot(dx, dy);
            if (dist > effectiveLeash && dist > 0.001) {
              targetAimPos.x = char.position.x + (dx / dist) * effectiveLeash;
              targetAimPos.y = char.position.y + (dy / dist) * effectiveLeash;
              clampedByMaxDist = true;
            }
          } else {
            (char as any)._worldCursorDragRadius = null;
            if (maxDist > 0) {
              const dx = targetAimPos.x - char.position.x;
              const dy = targetAimPos.y - char.position.y;
              const dist = Math.hypot(dx, dy);
              if (dist > maxDist && dist > 0.001) {
                targetAimPos.x = char.position.x + (dx / dist) * maxDist;
                targetAimPos.y = char.position.y + (dy / dist) * maxDist;
                clampedByMaxDist = true;
              }
            }
          }
        }

        input.clampWorldPosToView(targetAimPos, activeCursorVp, 10, execCtx.arena);
        if (isDynamicWorldDragActive && isPhysicallyPushingStick) {
          const postDist = Math.hypot(
            targetAimPos.x - prevCharPosForDrag.x,
            targetAimPos.y - prevCharPosForDrag.y
          );
          if (postDist < (char as any)._worldCursorDragRadius) {
            (char as any)._worldCursorDragRadius = postDist;
          }
        }

        const slot = input.gamepadSlots.get(execCtx.gamepadStates.slotIndex);
        if (slot) {
          slot.aimPos.x = targetAimPos.x;
          slot.aimPos.y = targetAimPos.y;
          if (!slot.aimOffset) slot.aimOffset = { x: 0, y: 0 };
          slot.aimOffset.x = slot.aimPos.x - char.position.x;
          slot.aimOffset.y = slot.aimPos.y - char.position.y;
          slot.pinToScreen = !isTkObjectControlNow && !isTkElevationControlNow && controlMode !== "aroundCharacter" && presetAnchorMode === "screen";
          slot.stickToPlayer = controlMode !== "aroundCharacter" && isStickToPlayerActive;
          slot.lastPlayerAnchorPos = { x: char.position.x, y: char.position.y };
          if (
            controlMode === "aroundCharacter" ||
            presetAnchorMode !== "screen" ||
            (!skipStickCursorInput && Boolean(stickVec) && stickMag > 0.02) ||
            clampedByMaxDist ||
            !slot.aimViewportPos
          ) {
            input.syncGamepadViewportPosFromWorldPos(execCtx.gamepadStates.slotIndex, slot.aimPos);
          }
          if (char.telekineticTarget && !isTkObjectControlNow && !isTkElevationControlNow) {
            (char as any)._tkCursorState = {
              targetId: char.telekineticTarget.id,
              relOffset: { x: slot.aimPos.x - char.position.x, y: slot.aimPos.y - char.position.y },
              worldPos: { x: slot.aimPos.x, y: slot.aimPos.y },
              anchorMode: presetAnchorMode,
            };
          }
          if (!skipStickCursorInput && stickMag > 0.02) {
            slot.hasMovedAimStick = true;
            slot.aimMovedWhileInRange = true;
            slot.lastAimMoveTime = now;
          }
          if (
            controlMode !== "aroundCharacter" &&
            !skipStickCursorInput &&
            boostEnabled &&
            showBoostCircleNow &&
            stickVec &&
            stickMag > 0.02
          ) {
            slot.cursorBoostVisual = {
              active: true,
              stickX: stickVec.x,
              stickY: stickVec.y,
              threshold: boostThreshold,
              isBoosted: isSpeedBoosted,
            };
          } else {
            slot.cursorBoostVisual = null;
          }
        }
      } else {
        (char as any)._worldCursorDragRadius = null;
        const slot = input.gamepadSlots.get(execCtx.gamepadStates.slotIndex);
        if (slot) {
          slot.lastPlayerAnchorPos = { x: char.position.x, y: char.position.y };
        }
      }
    } else if (!execCtx.gamepadStates && !execCtx.touchStates) {
      if (cursorControlBlock) {
        let actMode = cursorControlBlock.activationMode ?? "always";
        const cursorToggleSlot = cursorControlBlock.activationTrigger;
        if (actMode === "toggleButton" && cursorToggleSlot?.code) {
          const toggleKey = `_kbmCursorBlockToggled_${cursorControlBlock.id}`;
          if ((char as any)[toggleKey] === undefined) {
            (char as any)[toggleKey] = true;
          }
          if (isSlotActive(cursorToggleSlot, "down", true, cursorControlBlock.id, "cursor.toggle")) {
            (char as any)[toggleKey] = !Boolean((char as any)[toggleKey]);
            claimSlot(cursorToggleSlot, cursorControlBlock.id, "cursor.toggle", true);
          }
          if (!Boolean((char as any)[toggleKey])) {
            actMode = "never";
          }
        }

        let isKbmCursorActive = false;
        if (actMode === "always" || actMode === "toggleButton" || actMode === "cursorWhenIdle") {
          isKbmCursorActive = true;
        } else if (actMode === "whenHoldingButton") {
          if (cursorControlBlock.activationTrigger?.code && isSlotActive(cursorControlBlock.activationTrigger, "hold", false, cursorControlBlock.id, "cursor.hold")) {
            isKbmCursorActive = true;
            claimSlot(cursorControlBlock.activationTrigger, cursorControlBlock.id, "cursor.hold", false);
          }
        } else if (actMode === "whenAiming") {
          isKbmCursorActive = isAnyAbilityAiming;
        } else if (actMode === "whenTelekinesis") {
          isKbmCursorActive = isTkHoldingObjNow;
        }

        const kbmFollowChar = resolveCursorBlockAnchor(cursorControlBlock) === "player";
        const isDevEditMode = Boolean((input as any).devPanel?.isEditMode);
        input.setKeyboardPlayerCursorMode(
          isKbmCursorActive && kbmFollowChar && !isDevEditMode,
          cursorControlBlock.mouseSensitivity ?? 1.0
        );

        if (cursorControlBlock.recenterTrigger?.code && isSlotActive(cursorControlBlock.recenterTrigger, "down", true, cursorControlBlock.id, "cursor.recenter")) {
          const facing = char.facingAngle ?? 0;
          const maxD = cursorControlBlock.maxDistance ?? 0;
          const recenterDist = maxD > 0 ? Math.min(maxD, 3.0) : 3.0;
          const nextPos = {
            x: char.position.x + Math.cos(facing) * recenterDist,
            y: char.position.y + Math.sin(facing) * recenterDist,
          };
          input.clampWorldPosToView(nextPos, activeCursorVp, 10, execCtx.arena);
          input.actualMousePos.x = nextPos.x;
          input.actualMousePos.y = nextPos.y;
          input.mousePos.x = nextPos.x;
          input.mousePos.y = nextPos.y;
          targetAimPos.x = nextPos.x;
          targetAimPos.y = nextPos.y;
          if (!input.keyboardPlayerCursorVirtualActive && !input.telekineticVirtualMouseActive) {
            input.syncClientPosFromWorldPos(nextPos);
          }
          claimSlot(cursorControlBlock.recenterTrigger, cursorControlBlock.id, "cursor.recenter", true);
        }

        if (isKbmCursorActive) {
          let kbmPosChanged = false;
          if (
            kbmFollowChar &&
            !isTkObjectControlNow &&
            !isTkElevationControlNow &&
            prevCursorCharPos &&
            (input.keyboardPlayerCursorVirtualActive || !activeCursorVp)
          ) {
            const cdx = char.position.x - prevCursorCharPos.x;
            const cdy = char.position.y - prevCursorCharPos.y;
            if (Math.abs(cdx) > 1e-9 || Math.abs(cdy) > 1e-9) {
              input.actualMousePos.x += cdx;
              input.actualMousePos.y += cdy;
              targetAimPos.x = input.actualMousePos.x;
              targetAimPos.y = input.actualMousePos.y;
              kbmPosChanged = true;
            }
          }
          const kbmMaxDist = cursorControlBlock.maxDistance ?? 0;
          if (kbmMaxDist > 0 && !isTkObjectControlNow) {
            const dx = input.actualMousePos.x - char.position.x;
            const dy = input.actualMousePos.y - char.position.y;
            const dist = Math.hypot(dx, dy);
            if (dist > kbmMaxDist && dist > 0.001) {
              input.actualMousePos.x = char.position.x + (dx / dist) * kbmMaxDist;
              input.actualMousePos.y = char.position.y + (dy / dist) * kbmMaxDist;
              targetAimPos.x = input.actualMousePos.x;
              targetAimPos.y = input.actualMousePos.y;
              kbmPosChanged = true;
            }
          }
          if (kbmPosChanged) {
            input.clampWorldPosToView(input.actualMousePos, activeCursorVp, 10, execCtx.arena);
            input.mousePos.x = input.actualMousePos.x;
            input.mousePos.y = input.actualMousePos.y;
            targetAimPos.x = input.actualMousePos.x;
            targetAimPos.y = input.actualMousePos.y;
            if (!input.keyboardPlayerCursorVirtualActive && !input.telekineticVirtualMouseActive) {
              input.syncClientPosFromWorldPos(input.actualMousePos);
            }
          }
        }
      } else if (input.wantsKeyboardPlayerCursorLock || input.keyboardPlayerCursorVirtualActive) {
        input.setKeyboardPlayerCursorMode(false);
      }
    }
    (char as any)._prevCursorCharPos = { x: char.position.x, y: char.position.y };

    // Warped circle-to-viewport raw vector aiming projection for controller Raw Vector Mode
    const rawOriginIsGrapple = Boolean(
      execCtx.gamepadStates &&
      char.grappledTarget &&
      !char.heldObject &&
      !isLaserAiming &&
      !isLaserFiring &&
      !isVomitAiming
    );
    const rawOriginIsTk = Boolean(
      !rawOriginIsGrapple &&
      execCtx.gamepadStates &&
      char.telekineticTarget &&
      !char.heldObject &&
      !char.grappledTarget &&
      (isTkObjectControlNow || isTkGunControlPreEval || isThrowOrShoveActivePreEval)
    );
    const isTkRawMovePreEval = Boolean(
      !rawOriginIsGrapple &&
      !rawOriginIsTk &&
      execCtx.gamepadStates &&
      char.telekineticTarget &&
      !char.heldObject &&
      !char.grappledTarget &&
      !isTkElevationControlNow &&
      !isLaserAiming &&
      !isLaserFiring &&
      !isVomitAiming
    );
    const rawOrigin = rawOriginIsGrapple
      ? char.grappledTarget!.position
      : (rawOriginIsTk
        ? (isTkEnergyCutoff ? char.telekineticTarget!.position : (char.telekineticFrozenPos ?? char.telekineticTarget!.position))
        : char.position);
    const rawOriginZ = rawOriginIsGrapple
      ? (char.grappledTarget!.position.z ?? 0)
      : (rawOriginIsTk || isTkRawMovePreEval
        ? (char.telekineticTarget!.position.z ?? 0)
        : (char.position.z ?? 0));
    const rawHoverScale = execCtx.arena?.visualAltitudeScale ?? 0.5;
    const rawVisualOrigin = {
      x: rawOrigin.x,
      y: rawOrigin.y - rawOriginZ * rawHoverScale,
    };
    const rawStickSource = cursorControlBlock?.stick === "leftStick"
      ? ((execCtx.gamepadStates as any)?.leftStick ?? (execCtx.gamepadStates ? execCtx.getGamepadAxis(execCtx.gamepadStates.slotIndex, "LeftStick") : null))
      : ((execCtx.gamepadStates as any)?.rightStick ?? (execCtx.gamepadStates ? execCtx.getGamepadAxis(execCtx.gamepadStates.slotIndex, "RightStick") : null));
    const rawAimProj: RawStickViewportProjection = (execCtx.gamepadStates && effectiveAimMode === "rawVector")
      ? projectStickToViewportEdge(rawVisualOrigin, rawStickSource, activeCursorVp, execCtx.arena, {
        marginPx: 10,
        deadzone: 0.001,
        mappingMode: activeRawVectorPreset?.mappingMode ?? "warpedViewport",
        maxDistance: resolveRawVectorPresetMaxDistance(activeRawVectorPreset, char),
        minDistance: activeRawVectorPreset?.minDistance ?? 0,
        responseCurve: activeRawVectorPreset?.responseCurve ?? 1.0,
        originZOffset: isTkRawMovePreEval ? (rawOriginZ * rawHoverScale) : 0,
      })
      : { x: targetAimPos.x, y: targetAimPos.y, deflected: false, dirX: 0, dirY: 0, deflection: 0, edgeDist: 0 };

    const clearRawThrowStickState = () => {
      (char as any)._rawThrowStickDeflected = false;
      (char as any)._rawThrowAimHistory = [];
    };

    const recordRawThrowStickSample = () => {
      const history = ((char as any)._rawThrowAimHistory as Array<{
        time: number;
        x: number;
        y: number;
        deflection: number;
      }> | undefined) ?? [];
      history.push({
        time: now,
        x: rawAimProj.x,
        y: rawAimProj.y,
        deflection: rawAimProj.deflection,
      });
      const cutoff = now - 150;
      while (history.length > 1 && history[0].time < cutoff) {
        history.shift();
      }
      (char as any)._rawThrowAimHistory = history;
      (char as any)._rawThrowStickDeflected = true;
    };

    const resolveRawThrowReleaseAimPos = (): { x: number; y: number } | null => {
      const history = ((char as any)._rawThrowAimHistory as Array<{
        time: number;
        x: number;
        y: number;
        deflection: number;
      }> | undefined) ?? [];
      if (history.length === 0) return null;
      const snapWindowStart = now - 110;
      const recent = history.filter((h) => h.time >= snapWindowStart);
      const candidates = recent.length > 0 ? recent : [history[history.length - 1]];
      let best = candidates[candidates.length - 1];
      for (let i = candidates.length - 2; i >= 0; i--) {
        if (candidates[i].deflection > best.deflection + 0.025) {
          best = candidates[i];
        } else {
          break;
        }
      }
      return { x: best.x, y: best.y };
    };

    const isRawVectorControllerMode = Boolean(
      execCtx.gamepadStates &&
      effectiveAimMode === "rawVector" &&
      !isSteerCursorActive &&
      !char.isSteeringCursor &&
      !isRightStickCursorActive
    );
    const tkMoveModeOvForRecenter: ControllerAimModeOverride = tkControlBlock?.aimInputModeOverride ?? "cursor";
    const tkMoveEffModeForRecenter: ControllerAimInputMode =
      tkMoveModeOvForRecenter !== "inherit"
        ? tkMoveModeOvForRecenter
        : (isSteerCursorActive ? "cursor" : manualAimMode);
    const isTkBothRawVector = Boolean(
      execCtx.gamepadStates &&
      tkMoveEffModeForRecenter === "rawVector" &&
      effectiveAimMode === "rawVector" &&
      !isSteerCursorActive &&
      !char.isSteeringCursor
    );
    const isTkRawAimSessionNow = Boolean(
      execCtx.gamepadStates &&
      char.telekineticTarget &&
      !char.heldObject &&
      !char.grappledTarget &&
      (isTkObjectControlNow || isTkGunControlPreEval)
    );
    const tkRecenterThresh = Math.max(0.05, Math.min(0.4, cursorControlBlock?.stickRecenterThreshold ?? 0.15));
    const rawStickMagForTkRecenter = rawStickSource ? Math.hypot(rawStickSource.x, rawStickSource.y) : 0;
    const wasTkRawAimSession = Boolean((char as any)._wasTkRawAimSession);
    let exitedWhileAwaitingTkRecenter = false;
    if (isTkRawAimSessionNow) {
      if (!wasTkRawAimSession) {
        (char as any)._tkRawAimAwaitingStickRecenter = Boolean(
          isTkBothRawVector && rawStickMagForTkRecenter > tkRecenterThresh
        );
      } else if (
        Boolean((char as any)._tkRawAimAwaitingStickRecenter) &&
        (!isTkBothRawVector || rawStickMagForTkRecenter <= tkRecenterThresh)
      ) {
        (char as any)._tkRawAimAwaitingStickRecenter = false;
        (char as any)._lockedThrowAimAngle = null;
        (char as any)._lockedGunAimAngle = null;
        char.throwChargeStartTime = null;
        char.throwChargeProgress = 0;
        char.powerThrowChargeStartTime = null;
        char.powerThrowChargeProgress = 0;
      }
    } else {
      exitedWhileAwaitingTkRecenter = Boolean((char as any)._tkRawAimAwaitingStickRecenter);
      (char as any)._tkRawAimAwaitingStickRecenter = false;
    }
    (char as any)._wasTkRawAimSession = isTkRawAimSessionNow;
    const isTkRawAimLocked = Boolean(isTkRawAimSessionNow && (char as any)._tkRawAimAwaitingStickRecenter);
    (char as any).isTkRawAimLocked = isTkRawAimLocked;
    if (isTkRawAimLocked || exitedWhileAwaitingTkRecenter) {
      isAimingTrajectory = false;
      char.isAimingTrajectory = false;
      char.isChargingThrow = false;
      char.isHoldingThrowRelease = false;
      char.isAimingWallClear = false;
      char.isTriggerPullThrowing = false;
      char.isPowerThrowCharging = false;
      char.powerThrowChargeStartTime = null;
      char.powerThrowChargeProgress = 0;
      char.powerThrowAimAngle = null;
      char.throwChargeStartTime = null;
      char.throwChargeProgress = 0;
      char.activeTrajectory = null;
      char.isThrowCancelZone = false;
      (char as any)._lockedThrowAimAngle = null;
      (char as any)._lockedGunAimAngle = null;
    }
    const isRawThrowLockMode = Boolean(
      isRawVectorControllerMode &&
      throwBlockForPreEval &&
      throwBlockForPreEval.lockAimDirectionWhileAiming !== false
    );
    const isThrowLockSessionPreEval = Boolean(
      isThrowOrShoveActivePreEval ||
      char.isChargingThrow ||
      char.isHoldingThrowRelease ||
      char.isAimingWallClear ||
      char.isTriggerPullThrowing ||
      char.isPowerThrowCharging ||
      char.isChargingShove
    );
    if (isThrowLockSessionPreEval && isRawThrowLockMode && !isTkRawAimLocked) {
      if (rawAimProj.deflected) {
        (char as any)._lockedThrowAimAngle = Math.atan2(rawAimProj.dirY, rawAimProj.dirX);
      }
    } else if (!isRawThrowLockMode) {
      (char as any)._lockedThrowAimAngle = null;
    }
    const getLockedThrowAimAngle = (): number | null => (
      isRawThrowLockMode && typeof (char as any)._lockedThrowAimAngle === "number"
        ? (char as any)._lockedThrowAimAngle
        : null
    );

    const isUsingAimControlPreEval = Boolean(
      isLaserAiming ||
      isLaserFiring ||
      isVomitAiming ||
      char.isVomitAiming ||
      Boolean((char as any).isChargingVomit) ||
      Boolean((char as any).isHoldingVomitRelease) ||
      Boolean((char as any).isAimingVomitWallClear) ||
      Boolean((char as any).isTriggerPullVomiting) ||
      isThrowOrShoveActivePreEval ||
      isFireWeaponDownPreEval ||
      (isMeleePreEval && !meleeBlockForMode?.punchInMovementDirection)
    );

    if (
      execCtx.gamepadStates &&
      effectiveAimMode === "rawVector" &&
      rawAimProj.deflected &&
      isUsingAimControlPreEval &&
      !(isTkHoldingObjNow && (tkControlBlock?.faceHeldObject ?? true) && !isTkObjectControlNow && !isTkGunControlPreEval)
    ) {
      if (!(char.telekineticTarget && (isTkObjectControlNow || isTkGunControlPreEval))) {
        char.facingAngle = Math.atan2(rawAimProj.dirY, rawAimProj.dirX);
      }
    }

    const getDragWalkAngle = (): number => {
      if (execCtx.gamepadStates) {
        const gpLs = (execCtx.gamepadStates as any)?.leftStick ?? execCtx.getGamepadAxis(execCtx.gamepadStates.slotIndex, "LeftStick");
        if (gpLs && Math.hypot(gpLs.x, gpLs.y) > 0.15) {
          return Math.atan2(gpLs.y, gpLs.x);
        }
      }
      return char.lastMovementInputAngle ?? char.facingAngle ?? 0;
    };

    // Helper to get effective aim position for abilities:
    // In Raw Vector Mode on Gamepad: warps circular stick deflection to the rectangular screen edges around `rawVisualOrigin`
    // for positional throws/aims, and projects cleanly along the stick or character facing direction for directional abilities.
    // In Cursor Mode (or Mouse/Keyboard): abilities aim at targetAimPos (the cursor).
    const getEffectiveAimPos = (purpose?: "positional" | "directional"): { x: number; y: number } => {
      const isRawMode = Boolean(
        execCtx.gamepadStates &&
        effectiveAimMode === "rawVector" &&
        !isSteerCursorActive &&
        !char.isSteeringCursor &&
        !isRightStickCursorActive
      );
      if (isRawMode) {
        if (locoBlock?.stickCursorInFront) {
          return targetAimPos;
        }
        const isTkRawHold = Boolean(
          char.telekineticTarget &&
          !char.heldObject &&
          !char.grappledTarget &&
          !isTkObjectControlNow &&
          !isTkGunControlPreEval &&
          !isLaserAiming &&
          !isLaserFiring &&
          !isVomitAiming &&
          !isAimingTrajectory &&
          !isThrowSlotAimingNow &&
          !char.isChargingThrow &&
          !char.isHoldingThrowRelease &&
          !char.isAimingWallClear &&
          !char.isTriggerPullThrowing &&
          !char.isChargingShove
        );
        if (isTkRawHold && purpose !== "directional") {
          if (rawAimProj.deflected) {
            const tkObjZ = char.telekineticTarget!.position.z ?? 0;
            return { x: rawAimProj.x, y: rawAimProj.y + tkObjZ * rawHoverScale };
          }
          return { x: rawOrigin.x, y: rawOrigin.y };
        }
        const isVomitHorizontalDir = Boolean(isVomitAiming && vomitBlock?.arcStrategy === "horizontalDirection");
        const isDraggingRaw = Boolean(char.grappledTarget && !char.heldObject && !isVomitAiming);
        const isPositional = purpose === "positional" || (
          purpose !== "directional" &&
          !isVomitHorizontalDir &&
          !isDraggingRaw &&
          Boolean(
            isAimingTrajectory ||
            isThrowSlotAimingNow ||
            char.isChargingThrow ||
            char.isHoldingThrowRelease ||
            char.isAimingWallClear ||
            char.isTriggerPullThrowing ||
            char.isChargingShove ||
            isVomitAiming ||
            isTkObjectControlNow
          )
        );
        if (isPositional) {
          if (rawAimProj.deflected) {
            return { x: rawAimProj.x, y: rawAimProj.y };
          }
          // At stick center: stay inside proximity cancel zone only if the ACTIVE ability has proximity cancel enabled;
          // otherwise project forward in facing direction so non-cancelable throws/vomits don't snap behind moving characters.
          const isTkGunControlActive = Boolean(isTkGunControlPreEval && char.telekineticTarget?.gunModule?.enabled);
          const hasProxCancel = isVomitAiming
            ? Boolean(vomitBlock?.enableProximityCancel && vomitBlock?.arcStrategy !== "horizontalDirection")
            : Boolean(
              throwBlockForPreEval?.enableProximityCancel ||
              isTkGunControlActive ||
              isStickReleaseThrowModeActive
            );
          if (hasProxCancel) {
            return { x: rawVisualOrigin.x, y: rawVisualOrigin.y };
          }
          const lockedThrowAngle = !isVomitAiming ? getLockedThrowAimAngle() : null;
          const fallbackAngle = lockedThrowAngle ?? (char.facingAngle ?? 0);
          const projFwd = projectDirectionToViewport(rawVisualOrigin, fallbackAngle, 0.55, activeCursorVp, execCtx.arena, 10);
          const fwdDist = Math.max(8.0, Math.hypot(projFwd.x - rawVisualOrigin.x, projFwd.y - rawVisualOrigin.y));
          return {
            x: rawVisualOrigin.x + Math.cos(fallbackAngle) * fwdDist,
            y: rawVisualOrigin.y + Math.sin(fallbackAngle) * fwdDist,
          };
        }
        if (rawAimProj.deflected) {
          if (purpose === "directional") {
            const projDist = Math.hypot(rawAimProj.x - rawVisualOrigin.x, rawAimProj.y - rawVisualOrigin.y);
            if (projDist < 0.05) {
              return {
                x: rawVisualOrigin.x + rawAimProj.dirX * 0.5,
                y: rawVisualOrigin.y + rawAimProj.dirY * 0.5,
              };
            }
          }
          return { x: rawAimProj.x, y: rawAimProj.y };
        }
        if (isTkObjectControlNow && char.telekineticTarget?.gunModule?.enabled) {
          return { x: rawVisualOrigin.x, y: rawVisualOrigin.y };
        }
        const lockedThrowOrShove = (isAimingTrajectory || char.isChargingShove || isThrowOrShoveActivePreEval)
          ? getLockedThrowAimAngle()
          : null;
        const rawAngle = isDraggingRaw
          ? (lockedThrowOrShove ?? getDragWalkAngle())
          : (lockedThrowOrShove ?? (char.facingAngle ?? 0));
        const projFwd = projectDirectionToViewport(rawVisualOrigin, rawAngle, 0.55, activeCursorVp, execCtx.arena, 10);
        const dirDist = Math.max(8.0, Math.hypot(projFwd.x - rawVisualOrigin.x, projFwd.y - rawVisualOrigin.y));
        return {
          x: rawVisualOrigin.x + Math.cos(rawAngle) * dirDist,
          y: rawVisualOrigin.y + Math.sin(rawAngle) * dirDist,
        };
      }
      return targetAimPos;
    };

    // Helper to compute kinematic braking and arrival deadzone toward the cursor
    const computeCursorArriveDrive = (
      distToCursor: number,
      charRadius: number
    ): { driveFactor: number; shouldUpdateFacing: boolean; isArrived: boolean } => {
      const arrivalDeadzone = Math.max(0.18, charRadius * 0.55);
      if (distToCursor <= arrivalDeadzone) {
        return { driveFactor: 0, shouldUpdateFacing: false, isArrived: true };
      }

      // Kinematic stopping distance based on current speed and ground deceleration:
      // d_stop = v^2 / (2 * a_brake) + 1 frame lead
      const curSpeed = Math.hypot(char.velocity.x, char.velocity.y);
      const totalMass = char.hasMass ? Math.max(0.2, char.mass) : 1.0;
      const arenaFriction = execCtx.arena ? execCtx.arena.frictionCoeff : 10.4;
      const grip = char.isRestingOnSurface ? (char.dynamicGroundFrictionMod * (arenaFriction / 10.0)) : 1.0;
      const maxWalkForce = char.walkingModule ? char.walkingModule.maxWalkForceProp.get(char.properties) : 35.0;
      const isSprinting = Boolean(char.walkingModule?.canSprint && char.isSprinting);
      const effForce = isSprinting ? maxWalkForce * 1.5 : maxWalkForce;
      const maxAccel = Math.max(8.0, ((effForce * Math.max(0.1, char.strength)) / totalMass) * grip);

      const stoppingDist = (curSpeed * curSpeed) / (2 * maxAccel) + curSpeed * execCtx.dt + arrivalDeadzone;

      if (distToCursor > stoppingDist) {
        // Outside braking threshold: full 100% responsive sprint/walk speed with zero sluggishness
        return { driveFactor: 1.0, shouldUpdateFacing: true, isArrived: false };
      }

      // Inside braking window: square-root deceleration curve for crisp settling without slow creeping
      const span = Math.max(0.01, stoppingDist - arrivalDeadzone);
      const factor = Math.sqrt(Math.max(0, Math.min(1.0, (distToCursor - arrivalDeadzone) / span)));
      return { driveFactor: factor, shouldUpdateFacing: true, isArrived: false };
    };

    // Scan for nearby grabbable objects for pickup and swap (canonical network ID for characters)
    const getNetEntityId = (ent: any): string | null => {
      if (!ent) return null;
      if (ent.isCharacter) {
        return (
          ent.serverCharId ||
          (ent.isDummy ? ent.id : "") ||
          (ent.playerId && ent.playerId !== "keyboard" && !String(ent.playerId).startsWith("gamepad-")
            ? ent.playerId
            : "") ||
          ent.id
        );
      }
      return ent.id ?? null;
    };
    const grabTargetObjectId = getNetEntityId(execCtx.targetInReach);

    // Shared directional key evaluator (WASD / D-Pad) for locomotion and flight blocks
    const evalDirectionalMoveKeys = (
      moveKeys: { upKey?: string | null; downKey?: string | null; leftKey?: string | null; rightKey?: string | null; requireCleanPress?: boolean } | undefined,
      blockId: string,
      intentPrefix: string
    ): { vx: number; vy: number } => {
      let vx = 0;
      let vy = 0;
      if (!moveKeys) return { vx, vy };
      const requireCleanMove = Boolean(moveKeys.requireCleanPress);
      const checks: Array<{ key?: string | null; dx: number; dy: number; tag: string }> = [
        { key: moveKeys.upKey, dx: 0, dy: -1, tag: `${intentPrefix}.moveUp` },
        { key: moveKeys.downKey, dx: 0, dy: 1, tag: `${intentPrefix}.moveDown` },
        { key: moveKeys.leftKey, dx: -1, dy: 0, tag: `${intentPrefix}.moveLeft` },
        { key: moveKeys.rightKey, dx: 1, dy: 0, tag: `${intentPrefix}.moveRight` },
      ];
      for (const c of checks) {
        if (c.key && tokens.isDown(c.key) && (!requireCleanMove || !tokens.isConsumed(c.key))) {
          vx += c.dx;
          vy += c.dy;
          if (requireCleanMove) tokens.consume(c.key, blockId, c.tag);
        }
      }
      return { vx, vy };
    };

    const evalHorizontalModeBlock = (
      blk: {
        id: string;
        mode?: string;
        moveKeys?: { upKey?: string | null; downKey?: string | null; leftKey?: string | null; rightKey?: string | null; requireCleanPress?: boolean };
        forwardTrigger?: BlockInputSlot;
        reverseKey?: string | null;
        strafeLeftKey?: string | null;
        strafeRightKey?: string | null;
        enableAnalogTriggerHighAccel?: boolean;
        triggerHighAccelThreshold?: number;
        accelerateInCurrentDirectionWhenStickIdle?: boolean;
        touchMoveVectorCode?: string | null;
      },
      intentPrefix: "flight" | "roll",
      shouldFaceDirection: boolean
    ): { vx: number; vy: number; triggerHighAccel: boolean } => {
      const effectiveMode = blk.mode || (execCtx.gamepadStates ? "analogStick" : "wasd");
      const gpLeftStick = (execCtx.gamepadStates as any)?.leftStick ?? execCtx.getGamepadAxis(0, "LeftStick");
      let vx = 0;
      let vy = 0;
      let triggerHighAccel = false;

      if (execCtx.touchStates && blk.touchMoveVectorCode) {
        const tv = getTouchVector(blk.touchMoveVectorCode);
        const tMag = Math.hypot(tv.x, tv.y);
        if (tMag > 0.04) {
          vx = intentPrefix === "flight" ? tv.x / tMag : tv.x;
          vy = intentPrefix === "flight" ? tv.y / tMag : tv.y;
          if (shouldFaceDirection) {
            char.facingAngle = Math.atan2(vy, vx);
            char.lastMovementInputAngle = char.facingAngle;
          }
        }
        return { vx, vy, triggerHighAccel };
      }

      if (effectiveMode === "analogStick") {
        if (gpLeftStick) {
          const lsMag = Math.hypot(gpLeftStick.x, gpLeftStick.y);
          if (lsMag > 0.08) {
            vx = intentPrefix === "flight" ? gpLeftStick.x / lsMag : gpLeftStick.x;
            vy = intentPrefix === "flight" ? gpLeftStick.y / lsMag : gpLeftStick.y;
            if (shouldFaceDirection) {
              char.facingAngle = Math.atan2(vy, vx);
            }
          }
        }
      } else if (effectiveMode === "stickDirectionDriveButton") {
        const isAnalogTrigger = blk.forwardTrigger?.code === "GamepadLT" || blk.forwardTrigger?.code === "GamepadRT";
        const gatesOk = !blk.forwardTrigger?.gateButtons?.length || blk.forwardTrigger.gateButtons.every((g) => tokens.isDown(g));
        const analogVal =
          isAnalogTrigger &&
            isSlotStageSatisfied(blk.forwardTrigger) &&
            !isSlotStageLocked(blk.forwardTrigger, false) &&
            gatesOk
            ? getSlotAnalogValue(blk.forwardTrigger)
            : 0;
        const fwdActive = isAnalogTrigger
          ? analogVal > 0.08
          : isSlotActive(blk.forwardTrigger, "hold", false, blk.id, `${intentPrefix}.forwardDrive`);
        const stickMag = gpLeftStick ? Math.hypot(gpLeftStick.x, gpLeftStick.y) : 0;
        if (stickMag > 0.08) {
          const stickAngle = Math.atan2(gpLeftStick.y, gpLeftStick.x);
          if (intentPrefix === "roll") {
            char.rollSteerDirection = { x: Math.cos(stickAngle), y: Math.sin(stickAngle) };
          }
          if (shouldFaceDirection) {
            char.facingAngle = stickAngle;
          }
          if (fwdActive) {
            vx = Math.cos(stickAngle);
            vy = Math.sin(stickAngle);
            claimSlot(blk.forwardTrigger, blk.id, `${intentPrefix}.forwardDrive`, false);
          }
        } else if (fwdActive && intentPrefix === "roll" && blk.accelerateInCurrentDirectionWhenStickIdle !== false) {
          const velSpeed = Math.hypot(char.velocity.x, char.velocity.y);
          if (velSpeed > 0.05) {
            vx = char.velocity.x / velSpeed;
            vy = char.velocity.y / velSpeed;
            if (shouldFaceDirection) {
              char.facingAngle = Math.atan2(vy, vx);
            }
          } else {
            const fallbackAngle = char.facingAngle ?? 0;
            vx = Math.cos(fallbackAngle);
            vy = Math.sin(fallbackAngle);
          }
          claimSlot(blk.forwardTrigger, blk.id, `${intentPrefix}.forwardDrive`, false);
        }
        const thresh = Math.max(0.15, Math.min(0.95, Number(blk.triggerHighAccelThreshold ?? 0.5) || 0.5));
        if (fwdActive && intentPrefix === "roll" && isAnalogTrigger && blk.enableAnalogTriggerHighAccel !== false) {
          if (analogVal > thresh) {
            triggerHighAccel = true;
          }
        }
        if (intentPrefix === "roll" && Boolean(blk.forwardTrigger?.code) && (blk as RollMovementControlBlock).showTriggerMeter !== false) {
          const velSpeed = Math.hypot(char.velocity.x, char.velocity.y);
          const gaugeAngle =
            stickMag > 0.08
              ? Math.atan2(gpLeftStick.y, gpLeftStick.x)
              : velSpeed > 0.05
                ? Math.atan2(char.velocity.y, char.velocity.x)
                : (char.facingAngle ?? 0);
          const pullValue = isAnalogTrigger ? Math.max(0, Math.min(1, analogVal)) : (fwdActive ? 1 : 0);
          char.rollTriggerGauge = {
            active: true,
            angle: gaugeAngle,
            pullValue,
            deadzone: 0.08,
            highAccelEnabled: isAnalogTrigger && blk.enableAnalogTriggerHighAccel !== false,
            threshold: thresh,
            isDriving: fwdActive && !isBraking,
            isHighAccel: triggerHighAccel && !isBraking,
          };
        }
      } else if (effectiveMode === "walkToMouse") {
        const aimDx = targetAimPos.x - char.position.x;
        const aimDy = targetAimPos.y - char.position.y;
        const mouseDist = Math.hypot(aimDx, aimDy);
        const arrive = computeCursorArriveDrive(mouseDist, char.colliderRadius ?? 0.44);
        const aimAngle = mouseDist > 0.05 ? Math.atan2(aimDy, aimDx) : (char.facingAngle ?? 0);

        if (intentPrefix === "roll" && arrive.shouldUpdateFacing && mouseDist > 0.05) {
          char.rollSteerDirection = { x: Math.cos(aimAngle), y: Math.sin(aimAngle) };
        }
        if (shouldFaceDirection && arrive.shouldUpdateFacing && mouseDist > 0.05) {
          char.facingAngle = aimAngle;
        }
        if (arrive.isArrived) {
          const curSpeed = Math.hypot(char.velocity.x, char.velocity.y);
          if (curSpeed < 0.25) {
            char.velocity.x = 0;
            char.velocity.y = 0;
          }
        }

        const isFwdMatchingVomit = Boolean(
          (isVomitAiming || (char as any).isChargingVomit || isVomitRequested) &&
          blk.forwardTrigger?.code &&
          (blk.forwardTrigger.code === vomitBlock?.chargeTrigger?.code ||
            blk.forwardTrigger.code === vomitBlock?.aimTrigger?.code ||
            blk.forwardTrigger.code === vomitBlock?.fireTrigger?.code)
        );
        const isFwdMatchingLaser = Boolean(
          (isLaserAiming || isLaserFiring) &&
          blk.forwardTrigger?.code &&
          (blk.forwardTrigger.code === laserBlock?.aimTrigger?.code ||
            blk.forwardTrigger.code === laserBlock?.fireTrigger?.code)
        );
        const isFwdMatchingTkElev = Boolean(
          isTkElevationControlNow &&
          blk.forwardTrigger?.code &&
          blk.forwardTrigger.code === tkElevCtrlCode
        );
        const fwdActive = !isFwdMatchingVomit && !isFwdMatchingLaser && !isFwdMatchingTkElev &&
          isSlotActive(blk.forwardTrigger, "hold", false, blk.id, `${intentPrefix}.forward`);
        if (fwdActive && arrive.driveFactor > 0.001) {
          vx += Math.cos(aimAngle) * arrive.driveFactor;
          vy += Math.sin(aimAngle) * arrive.driveFactor;
          claimSlot(blk.forwardTrigger, blk.id, `${intentPrefix}.forward`, false);
        }
        if (blk.reverseKey && tokens.isDown(blk.reverseKey)) {
          vx -= Math.cos(aimAngle);
          vy -= Math.sin(aimAngle);
          tokens.claim(blk.reverseKey, blk.id, `${intentPrefix}.reverse`);
        }
        if (blk.strafeLeftKey && tokens.isDown(blk.strafeLeftKey)) {
          vx += Math.sin(aimAngle);
          vy -= Math.cos(aimAngle);
          tokens.claim(blk.strafeLeftKey, blk.id, `${intentPrefix}.strafeLeft`);
        }
        if (blk.strafeRightKey && tokens.isDown(blk.strafeRightKey)) {
          vx -= Math.sin(aimAngle);
          vy += Math.cos(aimAngle);
          tokens.claim(blk.strafeRightKey, blk.id, `${intentPrefix}.strafeRight`);
        }
      } else {
        const defaultKeys = execCtx.gamepadStates
          ? { upKey: "GamepadDpadUp", downKey: "GamepadDpadDown", leftKey: "GamepadDpadLeft", rightKey: "GamepadDpadRight", requireCleanPress: false }
          : { upKey: "KeyW", downKey: "KeyS", leftKey: "KeyA", rightKey: "KeyD", requireCleanPress: false };
        const dir = evalDirectionalMoveKeys(blk.moveKeys || defaultKeys, blk.id, intentPrefix);
        vx = dir.vx;
        vy = dir.vy;
        if (shouldFaceDirection && Math.hypot(vx, vy) > 0.05) {
          char.facingAngle = Math.atan2(vy, vx);
        }
      }
      return { vx, vy, triggerHighAccel };
    };

    const evalSprintSlot = (
      sprintSlot: (BlockInputSlot & { mode?: "hold" | "toggle" }) | undefined,
      blockId: string,
      intentPrefix: string,
      doubleTapConfig?: {
        enabled?: boolean;
        windowMs?: number;
        dirCodes: string[];
        moveMag: number;
        touchMoveWidgetId?: string | null;
      }
    ): void => {
      let doubleTapTriggered = false;
      const dtEnabled = Boolean(doubleTapConfig?.enabled);
      const dtWindowMs = Math.max(100, Math.min(800, Number(doubleTapConfig?.windowMs ?? 280) || 280));
      const dtStateKey = `_doubleTapSprintState_${blockId}`;
      const dtState: {
        active: boolean;
        zeroMoveSince: number | null;
        prevDown: Record<string, boolean>;
        lastPressTime: Record<string, number>;
        releasedSincePress: Record<string, boolean>;
      } = (char as any)[dtStateKey] || {
        active: false,
        zeroMoveSince: null,
        prevDown: {},
        lastPressTime: {},
        releasedSincePress: {},
      };
      (char as any)[dtStateKey] = dtState;

      if (dtEnabled && doubleTapConfig && doubleTapConfig.dirCodes.length > 0) {
        let anyDirKeyDown = false;
        for (const code of doubleTapConfig.dirCodes) {
          const downNow = tokens.isDown(code);
          if (downNow) anyDirKeyDown = true;
          const wasDown = Boolean(dtState.prevDown[code]);
          dtState.prevDown[code] = downNow;

          if (downNow && !wasDown) {
            const lastPress = dtState.lastPressTime[code] ?? 0;
            const hadRelease = Boolean(dtState.releasedSincePress[code]);
            if (hadRelease && now - lastPress <= dtWindowMs) {
              dtState.active = true;
              dtState.zeroMoveSince = null;
              doubleTapTriggered = true;
            }
            dtState.lastPressTime[code] = now;
            dtState.releasedSincePress[code] = false;
          } else if (!downNow && wasDown) {
            dtState.releasedSincePress[code] = true;
          }
        }

        const isExhausted = Boolean(char.energyPool?.isExhausted);
        if (isBraking || isExhausted) {
          dtState.active = false;
          dtState.zeroMoveSince = null;
        } else if (anyDirKeyDown || doubleTapConfig.moveMag > 0.05) {
          dtState.zeroMoveSince = null;
        } else if (dtState.active) {
          // Small 90ms grace window when rolling fingers between direction keys (e.g. W -> D)
          if (dtState.zeroMoveSince === null) {
            dtState.zeroMoveSince = now;
          } else if (now - dtState.zeroMoveSince >= 90) {
            dtState.active = false;
            dtState.zeroMoveSince = null;
          }
        }
      } else {
        dtState.active = false;
        dtState.zeroMoveSince = null;
      }

      const touchMoveWid = execCtx.touchStates ? (doubleTapConfig?.touchMoveWidgetId ?? null) : null;
      const rawTouchDoubleTapHold = Boolean(
        execCtx.touchStates &&
        dtEnabled &&
        touchMoveWid &&
        execCtx.touchStates.isDown(`Touch:${touchMoveWid}:doubleTapHold`)
      );
      if (execCtx.touchStates && !rawTouchDoubleTapHold) {
        (char as any)._touchDoubleTapSprintSuppressed = false;
      }
      const touchDoubleTapActive = Boolean(
        rawTouchDoubleTapHold && !(char as any)._touchDoubleTapSprintSuppressed
      );
      const isAnyTouchDoubleTapHold = Boolean(
        execCtx.touchStates &&
        touchMoveWid &&
        execCtx.touchStates.isDown(`Touch:${touchMoveWid}:doubleTapHold`)
      );
      const touchCenterHoldSprintToggle = Boolean(
        execCtx.touchStates &&
        touchMoveWid &&
        !isAnyTouchDoubleTapHold &&
        execCtx.touchStates.justPressed(`Touch:${touchMoveWid}:centerHold`)
      );
      const isMovingNow = (doubleTapConfig?.moveMag ?? Math.hypot(moveX, moveY)) >= 0.05;
      if (execCtx.touchStates) {
        if (isMovingNow && Boolean((char as any)._touchSprintToggledOn)) {
          (char as any)._touchSprintHasMovedSinceToggle = true;
        } else if (!isMovingNow && Boolean((char as any)._touchSprintHasMovedSinceToggle)) {
          (char as any)._touchSprintToggledOn = false;
          (char as any)._touchSprintHasMovedSinceToggle = false;
        }
      }

      const hasExplicitSprintCode = Boolean(sprintSlot?.code);
      if (hasExplicitSprintCode && sprintSlot) {
        const isSprintHold = sprintSlot.mode !== "toggle";
        if (!isSprintHold) {
          const toggleSprintSlot: BlockInputSlot = { ...sprintSlot, requireCleanPress: true };
          if (execCtx.touchStates) {
            const sprintSlotFired = isSlotActive(toggleSprintSlot, "down", true, blockId, `${intentPrefix}.sprintToggle`);
            if (sprintSlotFired || touchCenterHoldSprintToggle) {
              const currentlySprintingOrArmed = Boolean(
                (char as any)._touchSprintToggledOn || touchDoubleTapActive
              );
              if (currentlySprintingOrArmed) {
                (char as any)._touchSprintToggledOn = false;
                (char as any)._touchSprintHasMovedSinceToggle = false;
                dtState.active = false;
                if (rawTouchDoubleTapHold) {
                  (char as any)._touchDoubleTapSprintSuppressed = true;
                }
              } else {
                (char as any)._touchSprintToggledOn = true;
                (char as any)._touchSprintHasMovedSinceToggle = isMovingNow;
              }
              if (sprintSlotFired) {
                claimSlot(toggleSprintSlot, blockId, `${intentPrefix}.sprintToggle`, true);
              }
            }
            if (doubleTapTriggered) {
              (char as any)._touchSprintToggledOn = true;
              (char as any)._touchSprintHasMovedSinceToggle = isMovingNow;
            }
            const touchSprintActive = Boolean(
              (char as any)._touchSprintToggledOn || touchDoubleTapActive || dtState.active
            );
            char.isSprinting = touchSprintActive;
            if (touchSprintActive) {
              isSprinting = true;
            }
          } else {
            if (isSlotActive(toggleSprintSlot, "down", true, blockId, `${intentPrefix}.sprintToggle`)) {
              char.isSprinting = !char.isSprinting;
              if (!char.isSprinting) {
                dtState.active = false;
              }
              claimSlot(toggleSprintSlot, blockId, `${intentPrefix}.sprintToggle`, true);
            }
            if (doubleTapTriggered) {
              char.isSprinting = true;
            }
            if (char.isSprinting || dtState.active) {
              isSprinting = true;
            }
          }
        } else {
          if (isSlotActive(sprintSlot, "hold", false, blockId, `${intentPrefix}.sprint`)) {
            isSprinting = true;
            claimSlot(sprintSlot, blockId, `${intentPrefix}.sprint`, false);
          } else if (dtState.active || touchDoubleTapActive) {
            isSprinting = true;
          } else {
            isSprinting = false;
          }
          char.isSprinting = isSprinting;
        }
      } else if (dtEnabled) {
        if (touchCenterHoldSprintToggle) {
          const currentlyOn = Boolean((char as any)._touchSprintToggledOn || touchDoubleTapActive);
          (char as any)._touchSprintToggledOn = !currentlyOn;
          (char as any)._touchSprintHasMovedSinceToggle = !currentlyOn && isMovingNow;
          if (currentlyOn) {
            dtState.active = false;
          }
        }
        isSprinting = Boolean(
          dtState.active || touchDoubleTapActive || (execCtx.touchStates && (char as any)._touchSprintToggledOn)
        );
        char.isSprinting = isSprinting;
      } else if (sprintSlot) {
        isSprinting = false;
        char.isSprinting = false;
      }
    };

    const evalRollAccelerateInMotion = (rollBlk: RollMovementControlBlock): void => {
      const slot = rollBlk.accelerateInMotionTrigger;
      if (!slot || !slot.code) return;
      const dtEnabled = rollBlk.doubleTapAccelerateInMotionToSprint !== false;
      const dtWindowMs = Math.max(100, Math.min(800, Number(rollBlk.doubleTapSprintWindowMs ?? 280) || 280));
      const stateKey = `_rollAccelInMotionState_${rollBlk.id}`;
      const state: {
        prevDown: boolean;
        lastPressTime: number;
        releasedSincePress: boolean;
        highAccelActive: boolean;
      } = (char as any)[stateKey] || {
        prevDown: false,
        lastPressTime: 0,
        releasedSincePress: true,
        highAccelActive: false,
      };
      (char as any)[stateKey] = state;

      const isDownNow = isSlotActive(slot, "hold", false, rollBlk.id, "roll.accelerateInMotion");
      if (isDownNow && !state.prevDown) {
        if (dtEnabled && state.releasedSincePress && now - state.lastPressTime <= dtWindowMs) {
          state.highAccelActive = true;
        } else {
          state.highAccelActive = false;
        }
        state.lastPressTime = now;
        state.releasedSincePress = false;
      } else if (!isDownNow && state.prevDown) {
        state.releasedSincePress = true;
        state.highAccelActive = false;
      }
      if (!isDownNow || isBraking) {
        state.highAccelActive = false;
      }
      state.prevDown = isDownNow;

      if (isDownNow && !isBraking) {
        claimSlot(slot, rollBlk.id, "roll.accelerateInMotion", false);
        if (Math.hypot(moveX, moveY) <= 0.05) {
          const velSpeed = Math.hypot(char.velocity.x, char.velocity.y);
          if (velSpeed > 0.05) {
            moveX += char.velocity.x / velSpeed;
            moveY += char.velocity.y / velSpeed;
          } else {
            const ang = char.facingAngle ?? 0;
            moveX += Math.cos(ang);
            moveY += Math.sin(ang);
          }
          if (rollBlk.faceRollDirection !== false && Math.hypot(moveX, moveY) > 0.05) {
            char.facingAngle = Math.atan2(moveY, moveX);
          }
        }
        if (state.highAccelActive) {
          isSprinting = true;
          char.isSprinting = true;
        }
      }
    };

    // Order blocks deterministically so stance switching, vomit, flight, roll, and airborne slam run before walk locomotion/combat, and facing runs after movement vectors are computed
    const orderedBlocks = [
      ...resolvedBlocks.filter((b) => b.type === "locomotionStance"),
      ...resolvedBlocks.filter((b) => b.type === "vomit"),
      ...resolvedBlocks.filter((b) => b.type === "flight"),
      ...resolvedBlocks.filter((b) => b.type === "rollMovement"),
      ...resolvedBlocks.filter((b) => b.type === "slam"),
      ...resolvedBlocks.filter((b) => b.type !== "locomotionStance" && b.type !== "vomit" && b.type !== "flight" && b.type !== "rollMovement" && b.type !== "slam" && b.type !== "facing" && b.type !== "stanceAbilityGate"),
      ...resolvedBlocks.filter((b) => b.type === "facing"),
    ];

    let activeDisabledByStance = disabledByStancePreEval;
    char.rollTriggerGauge = null;
    char.rollSteerDirection = null;
    char.rollStickDirection = null;
    char.showRollTrajectory = false;

    const tryAutoWalkOnFullBrakeStop = (rollBlk: RollMovementControlBlock | null | undefined): boolean => {
      if (!rollBlk || !rollBlk.enabled || rollBlk.autoWalkOnFullBrakeStop === false) return false;
      if (char.locomotionMode !== "roll" || !char.isBraking) return false;
      const canEnterWalk = Boolean(
        char.walkingModule &&
        char.walkingModule.enabled &&
        (!char.locomotionStanceModule ||
          !char.locomotionStanceModule.enabled ||
          char.locomotionStanceModule.supportedModes.includes("walk"))
      );
      if (!canEnterWalk) return false;
      const roll = char.rollModule;
      const spinSpeed = roll
        ? Math.hypot(roll.angularVelocity.x, roll.angularVelocity.y, roll.angularVelocity.z)
        : 0;
      const curSpeed = Math.hypot(char.velocity.x, char.velocity.y);
      if (spinSpeed > 0.05 || (char.isRestingOnSurface && curSpeed > 0.05)) return false;

      if (roll) {
        roll.angularVelocity.x = 0;
        roll.angularVelocity.y = 0;
        roll.angularVelocity.z = 0;
      }
      if (curSpeed <= 0.05) {
        char.velocity.x = 0;
        char.velocity.y = 0;
      }
      char.locomotionMode = "walk";
      if (char.locomotionStanceModule) {
        char.locomotionStanceModule.isAutoBrakingFromRoll = false;
        char.locomotionStanceModule.isRollDisabledByWalkStance = true;
      }
      if (char.rollModule) {
        char.rollModule.enabled = false;
      }
      isBraking = false;
      char.isBraking = false;
      activeDisabledByStance = getStanceDisabledBlockTypes(resolvedBlocks, char.locomotionMode);
      rollInheritsWalk = false;
      return true;
    };

    // Process blocks in order
    for (const block of orderedBlocks) {
      if (!block.enabled) continue;
      if (block.type !== "locomotionStance" && activeDisabledByStance.has(block.type)) continue;

      const canUseWalkBlockNow = Boolean(
        char.locomotionMode === "walk" &&
        (!char.locomotionStanceModule ||
          !char.locomotionStanceModule.enabled ||
          char.locomotionStanceModule.isRollDisabledByWalkStance ||
          char.locomotionStanceModule.canWalkWhileRolling)
      );

      switch (block.type) {
        case "rollMovement": {
          if (flightHandledHorizontal || !char.rollMovementModule) {
            break;
          }
          const b = block as RollMovementControlBlock;
          const touchRollWid =
            execCtx.touchStates && b.touchMoveVectorCode && b.touchMoveVectorCode.startsWith("Touch:")
              ? b.touchMoveVectorCode.split(":")[1]
              : null;
          const effectiveRollMode = b.mode || (execCtx.gamepadStates ? "analogStick" : "wasd");
          if (!char.locomotionStanceModule?.isRollDisabledByWalkStance) {
            for (const brakeSlot of [b.brake, b.additionalBrake]) {
              if (!brakeSlot || !brakeSlot.code) continue;
              const sharedWithDrive = Boolean(
                char.locomotionMode === "roll" &&
                effectiveRollMode === "stickDirectionDriveButton" &&
                b.forwardTrigger?.code &&
                brakeSlot.code === b.forwardTrigger.code
              );
              if (sharedWithDrive) continue;
              if (isSlotActive(brakeSlot, "hold", false, b.id, "roll.brake")) {
                isBraking = true;
                claimSlot(brakeSlot, b.id, "roll.brake", false);
              }
            }
          }
          char.isBraking = isBraking;
          tryAutoWalkOnFullBrakeStop(b);

          // Direct touch on the Roll/Accel joystick while in Walk mode immediately returns to ball/roll mode
          // (only when Roll & Walk use separate left sticks — never hijacking a shared move/steer stick).
          const touchWalkWid =
            execCtx.touchStates && walkBlockForPreEval?.touchMoveVectorCode?.startsWith("Touch:")
              ? walkBlockForPreEval.touchMoveVectorCode.split(":")[1]
              : null;
          const prevTouchRollKey = `_touchRollPrevDown_${b.id}`;
          const isTouchRollDown = Boolean(
            execCtx.touchStates &&
            touchRollWid &&
            execCtx.touchStates.isWidgetTouching(touchRollWid)
          );
          const wasTouchRollDown = Boolean((char as any)[prevTouchRollKey]);
          (char as any)[prevTouchRollKey] = isTouchRollDown;
          const touchRollJustTouched = isTouchRollDown && !wasTouchRollDown;
          const forwardModeKey = `_touchRollForwardMode_${b.id}`;
          const draggedBeforeHoldKey = `_touchRollDraggedBeforeHold_${b.id}`;
          if (!isTouchRollDown) {
            (char as any)[forwardModeKey] = false;
            (char as any)[draggedBeforeHoldKey] = false;
            (char as any)._touchRollForwardModeActive = false;
          }
          if (
            touchRollJustTouched &&
            touchRollWid !== touchWalkWid &&
            char.locomotionMode === "walk" &&
            !isBraking
          ) {
            const canReenterFromTouch = Boolean(
              char.rollMovementModule &&
              char.rollMovementModule.enabled &&
              (!char.locomotionStanceModule ||
                !char.locomotionStanceModule.enabled ||
                char.locomotionStanceModule.supportedModes.includes("roll"))
            );
            if (canReenterFromTouch) {
              char.locomotionMode = "roll";
              if (char.locomotionStanceModule) {
                char.locomotionStanceModule.isAutoBrakingFromRoll = false;
                char.locomotionStanceModule.isRollDisabledByWalkStance = false;
              }
              if (char.rollModule) {
                char.rollModule.enabled = true;
              }
              char.isBraking = false;
              const hasRollEnergyNow = RollMovementCapability.hasRollEnergy(char, execCtx.dt);
              if (!hasRollEnergyNow && char.locomotionStanceModule) {
                char.locomotionStanceModule.hasAutoWalkedThisDepletion = true;
                char.locomotionStanceModule.awaitMoveReleaseBeforeAutoWalk = true;
              }
              activeDisabledByStance = getStanceDisabledBlockTypes(resolvedBlocks, char.locomotionMode);
              rollInheritsWalk = Boolean(char.locomotionMode === "roll" && rollControlBlock?.mode === "inheritLocomotion");
            }
          }

          // --- Auto-reenter Roll Mode from Walk stance (if enough roll energy) ---
          {
            const resolvedRollMode = effectiveRollMode === "inheritLocomotion"
              ? (walkBlockForPreEval?.mode || (execCtx.gamepadStates ? "analogStick" : "wasd"))
              : effectiveRollMode;
            const resolvedForwardTrigger = effectiveRollMode === "inheritLocomotion"
              ? walkBlockForPreEval?.forwardTrigger
              : b.forwardTrigger;
            const resolvedMoveKeys = effectiveRollMode === "inheritLocomotion"
              ? walkBlockForPreEval?.moveKeys
              : b.moveKeys;

            let isFwdDownNow = false;
            if (resolvedRollMode === "stickDirectionDriveButton" || resolvedRollMode === "walkToMouse") {
              if (resolvedForwardTrigger?.code === "GamepadLT" || resolvedForwardTrigger?.code === "GamepadRT") {
                const gatesOk =
                  !resolvedForwardTrigger.gateButtons?.length ||
                  resolvedForwardTrigger.gateButtons.every((g) => tokens.isDown(g));
                if (
                  isSlotStageSatisfied(resolvedForwardTrigger) &&
                  !isSlotStageLocked(resolvedForwardTrigger, false) &&
                  gatesOk
                ) {
                  isFwdDownNow = getSlotAnalogValue(resolvedForwardTrigger) > 0.08;
                }
              } else if (resolvedForwardTrigger?.code) {
                const hasWalkToMouseConflict =
                  resolvedRollMode === "walkToMouse" &&
                  Boolean(
                    isVomitAiming ||
                    (char as any).isChargingVomit ||
                    isVomitRequested ||
                    isLaserAiming ||
                    isLaserFiring ||
                    isTkElevationControlNow
                  );
                if (!hasWalkToMouseConflict) {
                  isFwdDownNow = isSlotActive(resolvedForwardTrigger, "hold", false, b.id, "roll.reenterForward");
                }
              }
            }
            const prevFwdKey = `_rollReenterPrevFwd_${b.id}`;
            const wasFwdDown = Boolean((char as any)[prevFwdKey]);
            (char as any)[prevFwdKey] = isFwdDownNow;
            const fwdJustPressed = isFwdDownNow && !wasFwdDown;

            const isSprintDownNow = Boolean(
              b.sprint?.code &&
              isSlotActive(b.sprint, "hold", false, b.id, "roll.reenterSprint")
            );
            const prevSprintKey = `_rollReenterPrevSprint_${b.id}`;
            const wasSprintDown = Boolean((char as any)[prevSprintKey]);
            (char as any)[prevSprintKey] = isSprintDownNow;
            const sprintJustPressed = isSprintDownNow && !wasSprintDown;

            const touchAccelWid =
              execCtx.touchStates && resolvedForwardTrigger?.code?.startsWith("Touch:")
                ? resolvedForwardTrigger.code.split(":")[1]
                : null;
            const isTouchAccelWidgetTouching = Boolean(
              touchAccelWid && execCtx.touchStates?.isWidgetTouching(touchAccelWid)
            );
            const prevAccelTouchKey = `_rollReenterPrevAccelTouch_${b.id}`;
            const wasTouchAccelWidgetTouching = Boolean((char as any)[prevAccelTouchKey]);
            (char as any)[prevAccelTouchKey] = isTouchAccelWidgetTouching;
            const touchAccelJustTouched = isTouchAccelWidgetTouching && !wasTouchAccelWidgetTouching;

            const isMotionAccelDownNow = Boolean(
              b.accelerateInMotionTrigger?.code &&
              isSlotActive(b.accelerateInMotionTrigger, "hold", false, b.id, "roll.accelerateInMotion")
            );
            const prevMotionKey = `_rollReenterPrevMotion_${b.id}`;
            const wasMotionAccelDown = Boolean((char as any)[prevMotionKey]);
            (char as any)[prevMotionKey] = isMotionAccelDownNow;
            const motionAccelJustPressed = isMotionAccelDownNow && !wasMotionAccelDown;

            const dtStateKey = `_rollReenterDirDtState_${b.id}`;
            const reenterDtState: {
              prevDown: Record<string, boolean>;
              lastPressTime: Record<string, number>;
              releasedSincePress: Record<string, boolean>;
            } = (char as any)[dtStateKey] || {
              prevDown: {},
              lastPressTime: {},
              releasedSincePress: {},
            };
            (char as any)[dtStateKey] = reenterDtState;

            let dirDoubleTapped = false;
            if (char.locomotionMode === "roll") {
              reenterDtState.prevDown = {};
              reenterDtState.lastPressTime = {};
              reenterDtState.releasedSincePress = {};
            } else if (char.locomotionMode === "walk" && Boolean(b.reenterRollOnDoubleTapDirection)) {
              const fallbackKeys = execCtx.gamepadStates
                ? { upKey: "GamepadDpadUp", downKey: "GamepadDpadDown", leftKey: "GamepadDpadLeft", rightKey: "GamepadDpadRight" }
                : { upKey: "KeyW", downKey: "KeyS", leftKey: "KeyA", rightKey: "KeyD" };
              const activeKeys = resolvedMoveKeys || fallbackKeys;
              const reenterDirCodes = [
                activeKeys.upKey,
                activeKeys.downKey,
                activeKeys.leftKey,
                activeKeys.rightKey,
                ...(resolvedRollMode === "walkToMouse"
                  ? [
                    effectiveRollMode === "inheritLocomotion" ? walkBlockForPreEval?.reverseKey : b.reverseKey,
                    effectiveRollMode === "inheritLocomotion" ? walkBlockForPreEval?.strafeLeftKey : b.strafeLeftKey,
                    effectiveRollMode === "inheritLocomotion" ? walkBlockForPreEval?.strafeRightKey : b.strafeRightKey,
                  ]
                  : []),
              ].filter((c): c is string => Boolean(c));
              const dtWindowRaw = effectiveRollMode === "inheritLocomotion"
                ? (b.doubleTapSprintWindowMs ?? walkBlockForPreEval?.doubleTapSprintWindowMs)
                : b.doubleTapSprintWindowMs;
              const dtWindowMs = Math.max(100, Math.min(800, Number(dtWindowRaw ?? 280) || 280));
              for (const code of reenterDirCodes) {
                const downNow = tokens.isDown(code);
                const wasDown = Boolean(reenterDtState.prevDown[code]);
                reenterDtState.prevDown[code] = downNow;
                if (downNow && !wasDown) {
                  const lastPress = reenterDtState.lastPressTime[code] ?? 0;
                  const hadRelease = Boolean(reenterDtState.releasedSincePress[code]);
                  if (hadRelease && now - lastPress <= dtWindowMs) {
                    dirDoubleTapped = true;
                  }
                  reenterDtState.lastPressTime[code] = now;
                  reenterDtState.releasedSincePress[code] = false;
                } else if (!downNow && wasDown) {
                  reenterDtState.releasedSincePress[code] = true;
                }
              }
            }

            if (char.locomotionMode === "walk" && !isBraking) {
              const wantsAccelReenter =
                Boolean(b.reenterRollOnAccelerateTrigger) &&
                (fwdJustPressed || sprintJustPressed || (isFwdDownNow && touchAccelJustTouched) || motionAccelJustPressed);
              const wantsDirDoubleTapReenter = Boolean(b.reenterRollOnDoubleTapDirection) && dirDoubleTapped;
              if (wantsAccelReenter || wantsDirDoubleTapReenter) {
                const hasRollEnergyNow = RollMovementCapability.hasRollEnergy(char, execCtx.dt);
                const allowAccelReenterAtEmpty = b.reenterRollOnAccelerateTriggerAtEmptyEnergy !== false;
                const canReenterFromAccel = wantsAccelReenter && (hasRollEnergyNow || allowAccelReenterAtEmpty);
                const canReenterFromDoubleTap = wantsDirDoubleTapReenter && hasRollEnergyNow;
                const canReenterRoll = Boolean(
                  (canReenterFromAccel || canReenterFromDoubleTap) &&
                  char.rollMovementModule &&
                  char.rollMovementModule.enabled &&
                  (!char.locomotionStanceModule ||
                    !char.locomotionStanceModule.enabled ||
                    char.locomotionStanceModule.supportedModes.includes("roll"))
                );
                if (canReenterRoll) {
                  const wasAutoBraking = Boolean(char.locomotionStanceModule?.isAutoBrakingFromRoll);
                  char.locomotionMode = "roll";
                  if (char.locomotionStanceModule) {
                    char.locomotionStanceModule.isRollDisabledByWalkStance = false;
                    char.locomotionStanceModule.isAutoBrakingFromRoll = false;
                  }
                  if (char.rollModule) {
                    char.rollModule.enabled = true;
                  }
                  if (wasAutoBraking && !isBraking) {
                    char.isBraking = false;
                  }
                  if (!hasRollEnergyNow && char.locomotionStanceModule) {
                    char.locomotionStanceModule.hasAutoWalkedThisDepletion = true;
                    char.locomotionStanceModule.awaitMoveReleaseBeforeAutoWalk = true;
                  }
                  activeDisabledByStance = getStanceDisabledBlockTypes(resolvedBlocks, char.locomotionMode);
                  rollInheritsWalk = Boolean(char.locomotionMode === "roll" && rollControlBlock?.mode === "inheritLocomotion");
                  reenterDtState.prevDown = {};
                  reenterDtState.lastPressTime = {};
                  reenterDtState.releasedSincePress = {};
                }
              }
            }
          }

          if (char.locomotionMode !== "roll") {
            (char as any)._touchRollForwardModeActive = false;
            break;
          }
          if (b.showTriggerMeter === false) {
            char.rollTriggerGauge = null;
          }
          char.showRollTrajectory = Boolean(b.showRollTrajectory);
          if (execCtx.touchStates && b.touchMoveVectorCode) {
            rollHandledHorizontal = true;
            const rawVec = getTouchVector(b.touchMoveVectorCode);
            const rawMag = Math.hypot(rawVec.x, rawVec.y);
            const accelOnSameStick = Boolean(
              touchRollWid && b.forwardTrigger?.code?.startsWith(`Touch:${touchRollWid}:`)
            );
            if (accelOnSameStick && isTouchRollDown && !(char as any)[forwardModeKey]) {
              if (rawMag > 0.08) {
                (char as any)[draggedBeforeHoldKey] = true;
              } else if (
                !(char as any)[draggedBeforeHoldKey] &&
                touchRollWid &&
                execCtx.touchStates.isDown(`Touch:${touchRollWid}:centerHold`)
              ) {
                (char as any)[forwardModeKey] = true;
              }
            }
            const isForwardMode = Boolean(accelOnSameStick && isTouchRollDown && (char as any)[forwardModeKey]);
            (char as any)._touchRollForwardModeActive = isForwardMode;

            const inBaseLayer = Boolean(
              b.forwardTrigger?.code &&
              isSlotActive(b.forwardTrigger, "hold", false, b.id, "roll.forwardDrive")
            );
            const inMaxLayer = Boolean(
              b.sprint?.code &&
              isSlotActive(b.sprint, "hold", false, b.id, "roll.sprint")
            );
            const wantsAccel = inBaseLayer || inMaxLayer;
            const mod = char.rollMovementModule;
            const pool = char.energyPool;
            const hasBaseRollEnergy = RollMovementCapability.hasRollEnergy(char, execCtx.dt);
            const sprintNeedsEnergy = Boolean(mod?.sprintConsumesEnergy ?? mod?.rollConsumesEnergy);
            const hasSprintEnergy =
              !sprintNeedsEnergy ||
              !pool ||
              !pool.enabled ||
              pool.infiniteEnergy ||
              (!pool.isExhausted &&
                pool.getCurrentStamina(char.properties) > 0.0001 &&
                pool.getCurrentEnergy(char.properties) > 0.0001);

            if (isForwardMode) {
              // Accelerate-Forward Mode: stick no longer steers direction; ring position accelerates along current motion direction
              if (wantsAccel && !isBraking) {
                let fwdDirX = 0;
                let fwdDirY = 0;
                const velSpeed = Math.hypot(char.velocity.x, char.velocity.y);
                if (velSpeed > 0.05) {
                  fwdDirX = char.velocity.x / velSpeed;
                  fwdDirY = char.velocity.y / velSpeed;
                  if (b.faceRollDirection !== false) {
                    char.facingAngle = Math.atan2(fwdDirY, fwdDirX);
                  }
                } else {
                  const fallbackAngle = char.facingAngle ?? 0;
                  fwdDirX = Math.cos(fallbackAngle);
                  fwdDirY = Math.sin(fallbackAngle);
                }
                if (inMaxLayer && hasBaseRollEnergy && hasSprintEnergy) {
                  moveX += fwdDirX;
                  moveY += fwdDirY;
                  isSprinting = true;
                  char.isSprinting = true;
                } else if ((inBaseLayer || (inMaxLayer && !sprintNeedsEnergy)) && hasBaseRollEnergy) {
                  moveX += fwdDirX;
                  moveY += fwdDirY;
                  isSprinting = false;
                  char.isSprinting = false;
                } else {
                  isSprinting = false;
                  char.isSprinting = false;
                }
              } else {
                isSprinting = false;
                char.isSprinting = false;
              }
              break;
            }

            if (rawMag > 0.04) {
              const dirX = rawVec.x / rawMag;
              const dirY = rawVec.y / rawMag;
              // Always aim and steer roll direction (even inside the inner aim deadzone or when out of energy)
              char.rollStickDirection = { x: dirX, y: dirY };
              char.rollSteerDirection = { x: dirX, y: dirY };
              if (b.faceRollDirection !== false) {
                char.facingAngle = Math.atan2(dirY, dirX);
                char.lastMovementInputAngle = char.facingAngle;
              }
              if (wantsAccel && !isBraking) {
                if (inMaxLayer && hasBaseRollEnergy && hasSprintEnergy) {
                  moveX += dirX;
                  moveY += dirY;
                  isSprinting = true;
                  char.isSprinting = true;
                } else if ((inBaseLayer || (inMaxLayer && !sprintNeedsEnergy)) && hasBaseRollEnergy) {
                  moveX += dirX;
                  moveY += dirY;
                  isSprinting = false;
                  char.isSprinting = false;
                } else {
                  isSprinting = false;
                  char.isSprinting = false;
                }
              } else {
                isSprinting = false;
                char.isSprinting = false;
              }
            } else if (wantsAccel && !isBraking) {
              // Separate throttle switch is engaged (Mid / Top) with left stick released: accelerate along velocity / facing
              const velSpeed = Math.hypot(char.velocity.x, char.velocity.y);
              let fwdDirX = Math.cos(char.facingAngle ?? 0);
              let fwdDirY = Math.sin(char.facingAngle ?? 0);
              if (velSpeed > 0.05) {
                fwdDirX = char.velocity.x / velSpeed;
                fwdDirY = char.velocity.y / velSpeed;
              }
              if (inMaxLayer && hasBaseRollEnergy && hasSprintEnergy) {
                moveX += fwdDirX;
                moveY += fwdDirY;
                isSprinting = true;
                char.isSprinting = true;
              } else if ((inBaseLayer || (inMaxLayer && !sprintNeedsEnergy)) && hasBaseRollEnergy) {
                moveX += fwdDirX;
                moveY += fwdDirY;
                isSprinting = false;
                char.isSprinting = false;
              } else {
                isSprinting = false;
                char.isSprinting = false;
              }
            } else {
              isSprinting = false;
              char.isSprinting = false;
            }
            break;
          }
          if (execCtx.gamepadStates) {
            const gpLs =
              (execCtx.gamepadStates as any)?.leftStick ??
              execCtx.getGamepadAxis(execCtx.gamepadStates.slotIndex, "LeftStick");
            if (gpLs) {
              const mag = Math.hypot(gpLs.x, gpLs.y);
              if (mag > 0.08) {
                char.rollStickDirection = { x: gpLs.x / mag, y: gpLs.y / mag };
              }
            }
          }
          if (effectiveRollMode === "inheritLocomotion") {
            break;
          }
          rollHandledHorizontal = true;
          const { vx, vy, triggerHighAccel } = evalHorizontalModeBlock(b, "roll", b.faceRollDirection !== false);
          if (!execCtx.gamepadStates || effectiveRollMode === "wasd") {
            const inputMag = Math.hypot(vx, vy);
            if (inputMag > 0.05) {
              char.rollStickDirection = { x: vx / inputMag, y: vy / inputMag };
            }
          }
          moveX += vx;
          moveY += vy;
          const rollDirCodes = [
            b.moveKeys?.upKey,
            b.moveKeys?.downKey,
            b.moveKeys?.leftKey,
            b.moveKeys?.rightKey,
            ...(effectiveRollMode === "walkToMouse" ? [b.reverseKey, b.strafeLeftKey, b.strafeRightKey] : []),
          ].filter((c): c is string => Boolean(c));
          evalSprintSlot(b.sprint, b.id, "roll", {
            enabled: Boolean(b.doubleTapDirectionToSprint),
            windowMs: b.doubleTapSprintWindowMs,
            dirCodes: rollDirCodes,
            moveMag: Math.hypot(moveX, moveY),
          });
          if (triggerHighAccel) {
            isSprinting = true;
            char.isSprinting = true;
          }
          evalRollAccelerateInMotion(b);
          break;
        }

        case "walkSprint":
        case "locomotion": {
          if (flightHandledHorizontal || rollHandledHorizontal) {
            break;
          }
          if (!canUseWalkBlockNow && !rollInheritsWalk) {
            break;
          }
          const b = block as WalkSprintControlBlock;
          const preWalkMoveX = moveX;
          const preWalkMoveY = moveY;
          const gpLeftStick = execCtx.touchStates && b.touchMoveVectorCode
            ? getTouchVector(b.touchMoveVectorCode)
            : ((execCtx.gamepadStates as any)?.leftStick ?? execCtx.getGamepadAxis(0, "LeftStick"));
          const fwdActive = isSlotActive(b.forwardTrigger, "hold", false, b.id, "locomotion.forwardDrive");

          if (execCtx.touchStates && b.touchMoveVectorCode) {
            const touchMoveVec = getTouchVector(b.touchMoveVectorCode);
            const tMag = Math.hypot(touchMoveVec.x, touchMoveVec.y);
            if (tMag > 0.01) {
              moveX += touchMoveVec.x;
              moveY += touchMoveVec.y;
              char.facingAngle = Math.atan2(touchMoveVec.y, touchMoveVec.x);
              char.lastMovementInputAngle = char.facingAngle;
            }
          } else if (isSteerCursorActive && (Boolean(execCtx.gamepadStates) || b.mode !== "wasd")) {
            if (b.cursorSteerMode === "whenHoldingButton") {
              claimSlot(b.cursorSteerTrigger, b.id, "locomotion.cursorSteer", false);
            }
            if (!isCursorBlockLeftStickActive && gpLeftStick && Math.hypot(gpLeftStick.x, gpLeftStick.y) > 0.08) {
              const cursorSpeed = 17.0;
              targetAimPos.x += gpLeftStick.x * cursorSpeed * execCtx.dt;
              targetAimPos.y += gpLeftStick.y * cursorSpeed * execCtx.dt;
              input.clampWorldPosToView(targetAimPos, activeCursorVp, 10, execCtx.arena);
              if (execCtx.gamepadStates) {
                const slot = input.gamepadSlots.get(execCtx.gamepadStates.slotIndex);
                if (slot) {
                  slot.aimPos.x = targetAimPos.x;
                  slot.aimPos.y = targetAimPos.y;
                  slot.hasMovedAimStick = true;
                  slot.aimMovedWhileInRange = true;
                  if (!slot.aimOffset) slot.aimOffset = { x: 0, y: 0 };
                  slot.aimOffset.x = slot.aimPos.x - char.position.x;
                  slot.aimOffset.y = slot.aimPos.y - char.position.y;
                  input.syncGamepadViewportPosFromWorldPos(execCtx.gamepadStates.slotIndex, slot.aimPos);
                }
              }
            }
            // In cursor mode: character faces toward cursor with kinematic arrival deadzone
            const aimDx = targetAimPos.x - char.position.x;
            const aimDy = targetAimPos.y - char.position.y;
            const mouseDist = Math.hypot(aimDx, aimDy);
            const arrive = computeCursorArriveDrive(mouseDist, char.colliderRadius ?? 0.44);

            if (arrive.shouldUpdateFacing && mouseDist > 0.05) {
              char.facingAngle = Math.atan2(aimDy, aimDx);
            }

            if (arrive.isArrived) {
              const curSpeed = Math.hypot(char.velocity.x, char.velocity.y);
              if (curSpeed < 0.25) {
                char.velocity.x = 0;
                char.velocity.y = 0;
              }
            }

            // In cursor mode: walk forward button only drives toward cursor if also pushing joystick
            const stickMag = gpLeftStick ? Math.hypot(gpLeftStick.x, gpLeftStick.y) : 0;
            const isSameTrigger = Boolean(
              b.forwardTrigger?.code &&
              b.cursorSteerTrigger?.code &&
              b.forwardTrigger.code === b.cursorSteerTrigger.code
            );
            const canDriveFwd = fwdActive && (!isSameTrigger || b.cursorSteerMode !== "whenHoldingButton");
            if (canDriveFwd && stickMag > 0.08 && arrive.driveFactor > 0.001) {
              moveX += Math.cos(char.facingAngle) * arrive.driveFactor;
              moveY += Math.sin(char.facingAngle) * arrive.driveFactor;
              claimSlot(b.forwardTrigger, b.id, "locomotion.forwardDrive", false);
            } else {
              moveX = 0;
              moveY = 0;
            }
          } else if (b.mode === "analogStick") {
            // Direct Analog Left Stick movement
            if (gpLeftStick && Math.hypot(gpLeftStick.x, gpLeftStick.y) > 0.08) {
              moveX += gpLeftStick.x;
              moveY += gpLeftStick.y;
              char.facingAngle = Math.atan2(gpLeftStick.y, gpLeftStick.x);
            }
          } else if (b.mode === "stickDirectionDriveButton") {
            const stickMag = gpLeftStick ? Math.hypot(gpLeftStick.x, gpLeftStick.y) : 0;
            if (stickMag > 0.08) {
              char.facingAngle = Math.atan2(gpLeftStick.y, gpLeftStick.x);
              if (char.locomotionMode === "roll") {
                char.rollSteerDirection = { x: Math.cos(char.facingAngle), y: Math.sin(char.facingAngle) };
              }
              if (fwdActive) {
                const driveSpeed = Math.min(1.0, stickMag);
                moveX += Math.cos(char.facingAngle) * driveSpeed;
                moveY += Math.sin(char.facingAngle) * driveSpeed;
                claimSlot(b.forwardTrigger, b.id, "locomotion.forwardDrive", false);
              }
            } else {
              // Only walk forward if also pushing joystick
              moveX = 0;
              moveY = 0;
            }
          } else if (b.mode === "walkToMouse") {
            // Update facing angle toward aim cursor with kinematic arrival deadzone
            const aimDx = targetAimPos.x - char.position.x;
            const aimDy = targetAimPos.y - char.position.y;
            const mouseDist = Math.hypot(aimDx, aimDy);
            const arrive = computeCursorArriveDrive(mouseDist, char.colliderRadius ?? 0.44);

            if (arrive.shouldUpdateFacing && mouseDist > 0.05) {
              char.facingAngle = Math.atan2(aimDy, aimDx);
              if (char.locomotionMode === "roll") {
                char.rollSteerDirection = { x: Math.cos(char.facingAngle), y: Math.sin(char.facingAngle) };
              }
            }

            if (arrive.isArrived) {
              const curSpeed = Math.hypot(char.velocity.x, char.velocity.y);
              if (curSpeed < 0.25) {
                char.velocity.x = 0;
                char.velocity.y = 0;
              }
            }

            // Forward Drive Button (e.g. MouseRight or KeyW)
            const isFwdMatchingVomit = Boolean(
              (isVomitAiming || (char as any).isChargingVomit || isVomitRequested) &&
              b.forwardTrigger?.code &&
              (b.forwardTrigger.code === vomitBlock?.chargeTrigger?.code ||
                b.forwardTrigger.code === vomitBlock?.aimTrigger?.code ||
                b.forwardTrigger.code === vomitBlock?.fireTrigger?.code)
            );
            const isFwdMatchingLaser = Boolean(
              (isLaserAiming || isLaserFiring) &&
              b.forwardTrigger?.code &&
              (b.forwardTrigger.code === laserBlock?.aimTrigger?.code ||
                b.forwardTrigger.code === laserBlock?.fireTrigger?.code)
            );
            const isFwdMatchingTkElev = Boolean(
              isTkElevationControlNow &&
              b.forwardTrigger?.code &&
              b.forwardTrigger.code === tkElevCtrlCode
            );
            const fwdActive = !isFwdMatchingVomit && !isFwdMatchingLaser && !isFwdMatchingTkElev && isSlotActive(b.forwardTrigger, "hold", false, b.id, "locomotion.forward");
            if (fwdActive && arrive.driveFactor > 0.001) {
              moveX += Math.cos(char.facingAngle) * arrive.driveFactor;
              moveY += Math.sin(char.facingAngle) * arrive.driveFactor;
              claimSlot(b.forwardTrigger, b.id, "locomotion.forward");
            }

            // Optional reverse / back-pedal key
            if (b.reverseKey && tokens.isDown(b.reverseKey)) {
              moveX -= Math.cos(char.facingAngle);
              moveY -= Math.sin(char.facingAngle);
              tokens.claim(b.reverseKey, b.id, "locomotion.reverse");
            }

            // Optional strafe keys (relative to character facing)
            if (b.strafeLeftKey && tokens.isDown(b.strafeLeftKey)) {
              moveX += Math.sin(char.facingAngle);
              moveY -= Math.cos(char.facingAngle);
              tokens.claim(b.strafeLeftKey, b.id, "locomotion.strafeLeft");
            }
            if (b.strafeRightKey && tokens.isDown(b.strafeRightKey)) {
              moveX -= Math.sin(char.facingAngle);
              moveY += Math.cos(char.facingAngle);
              tokens.claim(b.strafeRightKey, b.id, "locomotion.strafeRight");
            }
          } else {
            // Move WASD
            if (b.moveKeys) {
              const requireCleanMove = Boolean(b.moveKeys.requireCleanPress);
              let vx = 0;
              let vy = 0;
              if (b.moveKeys.upKey && tokens.isDown(b.moveKeys.upKey) && (!requireCleanMove || !tokens.isConsumed(b.moveKeys.upKey))) {
                vy -= 1;
                if (requireCleanMove) tokens.consume(b.moveKeys.upKey, b.id, "locomotion.moveUp");
              }
              if (b.moveKeys.downKey && tokens.isDown(b.moveKeys.downKey) && (!requireCleanMove || !tokens.isConsumed(b.moveKeys.downKey))) {
                vy += 1;
                if (requireCleanMove) tokens.consume(b.moveKeys.downKey, b.id, "locomotion.moveDown");
              }
              if (b.moveKeys.leftKey && tokens.isDown(b.moveKeys.leftKey) && (!requireCleanMove || !tokens.isConsumed(b.moveKeys.leftKey))) {
                vx -= 1;
                if (requireCleanMove) tokens.consume(b.moveKeys.leftKey, b.id, "locomotion.moveLeft");
              }
              if (b.moveKeys.rightKey && tokens.isDown(b.moveKeys.rightKey) && (!requireCleanMove || !tokens.isConsumed(b.moveKeys.rightKey))) {
                vx += 1;
                if (requireCleanMove) tokens.consume(b.moveKeys.rightKey, b.id, "locomotion.moveRight");
              }
              moveX += vx;
              moveY += vy;
              if (Math.hypot(vx, vy) > 0.05) {
                char.facingAngle = Math.atan2(vy, vx);
              }
            }
          }

          // Stick cursor in front when outside/exiting cursor mode on gamepad
          if (char.locomotionMode === "roll" && (!execCtx.gamepadStates || b.mode === "wasd")) {
            const dx = moveX - preWalkMoveX;
            const dy = moveY - preWalkMoveY;
            const mag = Math.hypot(dx, dy);
            if (mag > 0.05) {
              char.rollStickDirection = { x: dx / mag, y: dy / mag };
            }
          }
          if (b.mode !== "analogStick" && !isSteerCursorActive && !isRightStickCursorActive && b.stickCursorInFront && execCtx.gamepadStates) {
            const stickMag = gpLeftStick ? Math.hypot(gpLeftStick.x, gpLeftStick.y) : 0;
            const maxDist = b.cursorMaxDistance ?? 6.0;
            const minDist = b.cursorMinDistance ?? Math.max(1.0, (char.colliderRadius ?? 0.35) + 0.5);
            const isAimingThrow = Boolean(char.isChargingThrow || char.isTriggerPullThrowing || isAimingTrajectory);

            let curDist: number;
            if (b.lockCursorDistanceToMax) {
              curDist = maxDist;
            } else if (stickMag > 0.08) {
              const normalizedMag = Math.min(1.0, (stickMag - 0.08) / 0.92);
              curDist = minDist + normalizedMag * (maxDist - minDist);
              if (isAimingThrow) {
                (char as any)._aimingThrowDist = curDist;
              }
            } else if (isAimingThrow && (char as any)._aimingThrowDist !== undefined) {
              // During throw aiming: if player releases stick to pull trigger, retain the intentional aim distance!
              curDist = (char as any)._aimingThrowDist;
            } else {
              // Outside aiming or at rest: cursor sits predictably and consistently at max clamp distance!
              curDist = maxDist;
              (char as any)._aimingThrowDist = undefined;
            }

            const facing = char.facingAngle ?? 0;
            targetAimPos.x = char.position.x + Math.cos(facing) * curDist;
            targetAimPos.y = char.position.y + Math.sin(facing) * curDist;
            input.clampWorldPosToView(targetAimPos, activeCursorVp, 10, execCtx.arena);
            const slot = input.gamepadSlots.get(execCtx.gamepadStates.slotIndex);
            if (slot) {
              slot.aimPos.x = targetAimPos.x;
              slot.aimPos.y = targetAimPos.y;
              slot.hasMovedAimStick = true;
              slot.aimMovedWhileInRange = true;
              if (!slot.aimOffset) slot.aimOffset = { x: 0, y: 0 };
              slot.aimOffset.x = slot.aimPos.x - char.position.x;
              slot.aimOffset.y = slot.aimPos.y - char.position.y;
              slot.pinToScreen = false;
              input.syncGamepadViewportPosFromWorldPos(execCtx.gamepadStates.slotIndex, slot.aimPos);
            }
          }
          (char as any)._prevSteerCursorActive = isSteerCursorActive;

          // Legacy Jump fallback if block has jump and no separate jump block exists
          if ("jump" in b && b.jump && !blocks.some((blk) => blk.enabled && blk.type === "jump") && !(char.hasFlight && flightControlBlock)) {
            const jumpRequiresClean = b.jump?.requireCleanPress === true;
            if (jumpRequiresClean) {
              if (isSlotActive(b.jump, "down", true, b.id, "locomotion.jump")) {
                isJumpHeld = true;
                claimSlot(b.jump, b.id, "locomotion.jump", true);
              }
            } else {
              if (isSlotActive(b.jump, "hold", false, b.id, "locomotion.jump")) {
                isJumpHeld = true;
                claimSlot(b.jump, b.id, "locomotion.jump", false);
              }
            }
          }

          // Sprint (explicit sprint button and/or double-tap any direction key)
          const walkDirCodes = [
            b.moveKeys?.upKey,
            b.moveKeys?.downKey,
            b.moveKeys?.leftKey,
            b.moveKeys?.rightKey,
            ...(b.mode === "walkToMouse" ? [b.reverseKey, b.strafeLeftKey, b.strafeRightKey] : []),
          ].filter((c): c is string => Boolean(c));
          evalSprintSlot(b.sprint, b.id, "locomotion", {
            enabled: Boolean(b.doubleTapDirectionToSprint),
            windowMs: b.doubleTapSprintWindowMs,
            dirCodes: walkDirCodes,
            moveMag: Math.hypot(moveX, moveY),
            touchMoveWidgetId: execCtx.touchStates ? getTouchWidgetId(b.touchMoveVectorCode) : null,
          });

          // Brake (legacy fallback on walk block if any)
          if (b.brake && b.brake.code) {
            if (isSlotActive(b.brake, "hold", false, b.id, "locomotion.brake")) {
              isBraking = true;
              claimSlot(b.brake, b.id, "locomotion.brake", false);
            }
          }
          char.isBraking = isBraking;
          tryAutoWalkOnFullBrakeStop(rollControlBlock);
          if (rollInheritsWalk && rollControlBlock) {
            evalRollAccelerateInMotion(rollControlBlock);
          }
          break;
        }

        case "flight": {
          const b = block as FlightControlBlock;
          if (!char.flightModule) break;
          const effectiveAltitudeMode = b.altitudeMode || "manual";
          const effectiveActivationMode = b.flightActivationMode || "toggle";
          const coastHeight = Math.max(0.1, Number.isFinite(b.coastHeight) ? Number(b.coastHeight) : 1.5);
          char.flightAltitudeMode = effectiveAltitudeMode;
          char.flightCoastHeight = coastHeight;

          if (b.flightToggleTrigger?.code) {
            if (effectiveActivationMode === "hold") {
              const isFlightHeld = isSlotActive(b.flightToggleTrigger, "hold", false, b.id, "flight.hold");
              char.flightModule.enabled = isFlightHeld;
              (char as any)._flightAutoGroundedOff = false;
              if (isFlightHeld) {
                claimSlot(b.flightToggleTrigger, b.id, "flight.hold", false);
              }
            } else {
              const flightToggleSlot: BlockInputSlot = { ...b.flightToggleTrigger, requireCleanPress: true };
              if (isSlotActive(flightToggleSlot, "down", true, b.id, "flight.toggle")) {
                char.flightModule.enabled = !char.flightModule.enabled;
                (char as any)._flightAutoGroundedOff = false;
                claimSlot(flightToggleSlot, b.id, "flight.toggle", true);
              }
            }
          }

          const tryAutoReenableFlight = () => {
            if (!char.flightModule || char.flightModule.enabled || !Boolean((char as any)._flightAutoGroundedOff) || char.isFlightDescendHeld) {
              return;
            }
            const pool = char.energyPool;
            const canAffordLift = !char.flightModule.consumesEnergy || !pool || !pool.enabled || pool.infiniteEnergy ||
              (!pool.isExhausted && pool.getCurrentEnergy(char.properties) > 0.0001 && pool.getCurrentStamina(char.properties) > 0.0001);
            if (canAffordLift) {
              char.flightModule.enabled = true;
              (char as any)._flightAutoGroundedOff = false;
            } else if (pool) {
              pool.notifyInsufficientEnergy({
                abilityId: "flight",
                demandedAmount: Math.max(100, char.flightModule.getMaxPower(char.properties)),
                isBurst: false,
                unit: "W/s",
                registry: char.properties,
              });
            }
          };

          if (effectiveAltitudeMode !== "fixedSurfaceOffset") {
            if (
              char.hasFlight &&
              b.descendTrigger?.code &&
              (isSlotActive(b.descendTrigger, "hold", false, b.id, "flight.descend") ||
                (b.descendTrigger.code === "ShiftLeft" && tokens.isDown("ShiftRight")))
            ) {
              char.isFlightDescendHeld = true;
              claimSlot(b.descendTrigger, b.id, "flight.descend", false);
            }

            const ascendSlot = b.ascendTrigger;
            if (ascendSlot?.code) {
              const skipForConflict =
                ((isVomitAiming || (char as any).isChargingVomit || isVomitRequested) &&
                  (ascendSlot.code === vomitBlock?.chargeTrigger?.code ||
                    ascendSlot.code === vomitBlock?.aimTrigger?.code ||
                    ascendSlot.code === vomitBlock?.fireTrigger?.code)) ||
                ((isLaserAiming || isLaserFiring) &&
                  (ascendSlot.code === laserBlock?.aimTrigger?.code ||
                    ascendSlot.code === laserBlock?.fireTrigger?.code));
              if (!skipForConflict) {
                const requireCleanAscend = Boolean(b.requireCleanAscendPress || ascendSlot.requireCleanPress);
                const wantsAscend = requireCleanAscend
                  ? isSlotActive(ascendSlot, "down", true, b.id, "flight.ascend")
                  : isSlotActive(ascendSlot, "hold", false, b.id, "flight.ascend");
                if (wantsAscend) {
                  if (!char.flightModule.enabled && !char.jumpModule?.enabled) {
                    tryAutoReenableFlight();
                  }
                  if (char.hasFlight) {
                    char.isFlightAscendHeld = true;
                    isJumpHeld = true;
                    claimSlot(ascendSlot, b.id, "flight.ascend", false);
                  }
                }
              }
            }
          }

          const effectiveFlightMode = b.mode || (execCtx.gamepadStates ? "analogStick" : "wasd");
          const canAutoTakeoffOnHoriz =
            effectiveAltitudeMode !== "fixedSurfaceOffset" &&
            effectiveActivationMode !== "hold" &&
            Boolean((char as any)._flightAutoGroundedOff) &&
            !char.walkingModule?.enabled &&
            !char.rollMovementModule?.enabled;
          const ownsHorizontalFlight = effectiveFlightMode !== "inheritLocomotion" && (char.hasFlight || canAutoTakeoffOnHoriz);

          let dashMoveX = 0;
          let dashMoveY = 0;
          if (ownsHorizontalFlight) {
            flightHandledHorizontal = true;
            const { vx: flightMoveX, vy: flightMoveY } = evalHorizontalModeBlock(
              b,
              "flight",
              b.faceFlightDirection !== false
            );

            if (Math.hypot(flightMoveX, flightMoveY) > 0.05 && !char.flightModule.enabled && canAutoTakeoffOnHoriz) {
              tryAutoReenableFlight();
            }

            moveX += flightMoveX;
            moveY += flightMoveY;
            dashMoveX = flightMoveX;
            dashMoveY = flightMoveY;
          } else {
            dashMoveX = moveX;
            dashMoveY = moveY;
            // Even when powered flight is toggled off (not actively pushing up), still read left stick / WASD direction for dash aiming
            if (Math.hypot(dashMoveX, dashMoveY) <= 0.12 && char.flightModule.dashEnabled && effectiveFlightMode !== "inheritLocomotion") {
              const { vx: rawDashX, vy: rawDashY } = evalHorizontalModeBlock(b, "flight", false);
              dashMoveX = rawDashX;
              dashMoveY = rawDashY;
            }
          }

          // --- Self-Throw / Telekinetic Dash (aimAndRelease OR quickPress mode) ---
          const isGpDevice = Boolean(execCtx.gamepadStates);
          const dashMode = b.dashMode === "quickPress" ? "quickPress" : "aimAndRelease";
          const dashSlot: BlockInputSlot | undefined =
            b.dashTrigger !== undefined
              ? b.dashTrigger
              : { code: isGpDevice ? "GamepadLB" : "ShiftLeft", requireCleanPress: true };
          const dashCancelSlot: BlockInputSlot | undefined =
            b.dashCancelTrigger !== undefined
              ? b.dashCancelTrigger
              : { code: isGpDevice ? "GamepadLS" : "KeyX", requireCleanPress: true };

          const dashGpLeftStick = isGpDevice
            ? ((execCtx.gamepadStates as any)?.leftStick ?? execCtx.getGamepadAxis(0, "LeftStick"))
            : null;
          const rawStickMag = isGpDevice && dashGpLeftStick
            ? Math.min(1.0, Math.hypot(dashGpLeftStick.x, dashGpLeftStick.y))
            : Math.min(1.0, Math.hypot(dashMoveX, dashMoveY));
          if (isGpDevice && dashGpLeftStick && rawStickMag > 0.08) {
            dashMoveX = dashGpLeftStick.x;
            dashMoveY = dashGpLeftStick.y;
          }
          const DASH_CANCEL_MAG_THRESHOLD = 0.22;
          let dashDirX = Math.cos(char.facingAngle || 0);
          let dashDirY = Math.sin(char.facingAngle || 0);
          let dashMagnitude = 1.0;
          let isDashCancelZone = false;

          if (dashMode === "quickPress") {
            // Quick Press mode: dash immediately in movement direction (or facing direction when neutral)
            // using the control block's target horizontal distance (ability module limits may clamp it lower).
            if (rawStickMag > 0.12) {
              dashDirX = dashMoveX / rawStickMag;
              dashDirY = dashMoveY / rawStickMag;
            }
            const g = execCtx.arena?.gravity || 30.0;
            const vHMax = char.flightModule.getDashHorizontalSpeed(char.properties);
            const vZMax = char.flightModule.getDashUpwardSpeed(char.properties);
            const maxHorizDist = Math.max(0.5, (2 * vHMax * vZMax) / Math.max(1.0, g));
            const targetDist = Math.max(0.5, Number.isFinite(b.dashTargetDistance) ? Number(b.dashTargetDistance) : 10.0);
            dashMagnitude = Math.max(0.05, Math.min(1.0, targetDist / maxHorizDist));
            isDashCancelZone = false;
          } else if (isGpDevice) {
            if (rawStickMag < DASH_CANCEL_MAG_THRESHOLD) {
              isDashCancelZone = true;
              dashMagnitude = 0;
            } else {
              dashDirX = dashMoveX / rawStickMag;
              dashDirY = dashMoveY / rawStickMag;
              // Remap [0.22, 1.0] -> [0.15, 1.0] so landing distance smoothly scales from just outside cancel ring to max range
              dashMagnitude = 0.15 + ((rawStickMag - DASH_CANCEL_MAG_THRESHOLD) / (1.0 - DASH_CANCEL_MAG_THRESHOLD)) * 0.85;
            }
          } else {
            if (rawStickMag > 0.12) {
              dashDirX = dashMoveX / rawStickMag;
              dashDirY = dashMoveY / rawStickMag;
              dashMagnitude = Math.max(0.15, Math.min(1.0, rawStickMag));
            } else {
              const mdx = targetAimPos.x - char.position.x;
              const mdy = targetAimPos.y - char.position.y;
              const mDist = Math.hypot(mdx, mdy);
              const kbmCancelRadius = Math.max(1.1, (char.colliderRadius || 0.36) * 2.6);
              if (mDist < kbmCancelRadius) {
                isDashCancelZone = true;
                dashMagnitude = 0;
              } else {
                dashDirX = mdx / mDist;
                dashDirY = mdy / mDist;
                const maxRangeEst = Math.max(4.0, (char.flightModule.getDashHorizontalSpeed(char.properties) * char.flightModule.getDashUpwardSpeed(char.properties)) / 15.0);
                dashMagnitude = Math.max(0.15, Math.min(1.0, (mDist - kbmCancelRadius) / Math.max(1.0, maxRangeEst - kbmCancelRadius)));
              }
            }
          }

          char.flightModule.dashAimDirX = dashDirX;
          char.flightModule.dashAimDirY = dashDirY;
          char.flightModule.dashAimAngle = Math.atan2(dashDirY, dashDirX);
          char.flightModule.dashAimMagnitude = dashMagnitude;
          char.flightModule.isDashCancelZone = isDashCancelZone;

          if (execCtx.arena) {
            FlightCapability.syncDashBallisticState(char, execCtx.arena);
          }

          const isDashDown = Boolean(dashSlot?.code && isSlotActive(dashSlot, "hold", false, b.id, "flight.dashAim"));
          const prevDashDown = Boolean((char as any)._prevDashTriggerDown);
          const isDashJustPressed = Boolean(
            dashSlot?.code && (isSlotActive(dashSlot, "down", true, b.id, "flight.dashAim") || (!prevDashDown && isDashDown))
          );
          const isDashJustReleased = Boolean(
            dashSlot?.code && ((prevDashDown && !isDashDown) || isSlotAnyJustReleased(dashSlot))
          );
          const allowDashRetrigger =
            b.dashRetriggerOnHold !== undefined
              ? Boolean(b.dashRetriggerOnHold)
              : dashSlot?.requireCleanPress === false;

          if (!char.flightModule.dashEnabled || !dashSlot?.code) {
            char.flightModule.isAimingDash = false;
            char.flightModule.isDashCancelZone = false;
            char.activeDashPreview = null;
            (char as any)._dashCancelledUntilRelease = false;
            (char as any)._dashFiredDuringCurrentPress = false;
          } else if (dashMode === "quickPress") {
            char.flightModule.isAimingDash = false;
            char.flightModule.isDashCancelZone = false;
            char.activeDashPreview = null;
            (char as any)._dashCancelledUntilRelease = false;
            if (!isDashDown) {
              (char as any)._dashFiredDuringCurrentPress = false;
            } else {
              const quickSlot: BlockInputSlot = { ...dashSlot, requireCleanPress: !allowDashRetrigger };
              const isFreshPress = Boolean(
                (!prevDashDown && isDashDown) ||
                isSlotActive({ ...dashSlot, requireCleanPress: true }, "down", true, b.id, "flight.dashQuick")
              );
              if (!allowDashRetrigger) {
                if (isFreshPress) {
                  const dashRes = execCtx.arena
                    ? FlightCapability.executeSelfThrow(char, dashDirX, dashDirY, execCtx.arena, { magnitude: dashMagnitude })
                    : null;
                  if (dashRes) {
                    (char as any)._dashFiredDuringCurrentPress = true;
                    char.onSelfThrowExecuted?.(dashRes);
                  }
                  claimSlot(quickSlot, b.id, "flight.dashQuick", true);
                }
              } else {
                const isHeldActive = isSlotActive(quickSlot, "hold", false, b.id, "flight.dashQuick");
                if (isFreshPress || isHeldActive) {
                  let shouldAttempt = false;
                  let suppressNotice = true;
                  if (isFreshPress) {
                    shouldAttempt = true;
                    suppressNotice = false;
                  } else if (!(char as any)._dashFiredDuringCurrentPress) {
                    shouldAttempt = true;
                    suppressNotice = true;
                  } else if (
                    !char.flightModule.isDashBallistic &&
                    now - char.flightModule.lastDashTime >= 120
                  ) {
                    shouldAttempt = true;
                    suppressNotice = true;
                  }

                  if (shouldAttempt && execCtx.arena) {
                    const dashRes = FlightCapability.executeSelfThrow(char, dashDirX, dashDirY, execCtx.arena, {
                      magnitude: dashMagnitude,
                      suppressInsufficientEnergyNotice: suppressNotice,
                    });
                    if (dashRes) {
                      (char as any)._dashFiredDuringCurrentPress = true;
                      char.onSelfThrowExecuted?.(dashRes);
                    }
                  }
                  claimSlot(quickSlot, b.id, "flight.dashQuick", false);
                }
              }
            }
          } else if (char.flightModule.isAimingDash) {
            const cancelPressed = Boolean(
              dashCancelSlot?.code && isSlotActive(dashCancelSlot, "down", true, b.id, "flight.dashCancel")
            );
            if (cancelPressed) {
              char.flightModule.isAimingDash = false;
              char.flightModule.isDashCancelZone = false;
              char.activeDashPreview = null;
              (char as any)._dashCancelledUntilRelease = true;
              claimSlot(dashCancelSlot, b.id, "flight.dashCancel", true);
            } else if (isDashJustReleased || !isDashDown) {
              if (!isDashCancelZone && dashMagnitude > 0.001) {
                const dashRes = execCtx.arena
                  ? FlightCapability.executeSelfThrow(char, dashDirX, dashDirY, execCtx.arena, { magnitude: dashMagnitude })
                  : null;
                if (dashRes) {
                  char.onSelfThrowExecuted?.(dashRes);
                }
              }
              char.flightModule.isAimingDash = false;
              char.flightModule.isDashCancelZone = false;
              char.activeDashPreview = null;
            } else {
              char.activeDashPreview = execCtx.arena
                ? FlightCapability.computeDashPreview(char, dashDirX, dashDirY, execCtx.arena, {
                  magnitude: dashMagnitude,
                  isCancelZone: isDashCancelZone,
                })
                : null;
              claimSlot(dashSlot, b.id, "flight.dashAim", false);
            }
          } else {
            if (!isDashDown) {
              (char as any)._dashCancelledUntilRelease = false;
              char.flightModule.isDashCancelZone = false;
              char.activeDashPreview = null;
            } else if (isDashJustPressed && !(char as any)._dashCancelledUntilRelease) {
              char.flightModule.isAimingDash = true;
              char.activeDashPreview = execCtx.arena
                ? FlightCapability.computeDashPreview(char, dashDirX, dashDirY, execCtx.arena, {
                  magnitude: dashMagnitude,
                  isCancelZone: isDashCancelZone,
                })
                : null;
              claimSlot(dashSlot, b.id, "flight.dashAim", false);
            }
          }
          (char as any)._prevDashTriggerDown = isDashDown;
          break;
        }

        case "telekinesis": {
          const b = block as TelekinesisControlBlock;
          if (!char.telekinesisModule || !char.telekinesisModule.enabled) break;
          if (b.grabTrigger?.code && isSlotActive(b.grabTrigger, "down", true, b.id, "tk.grab")) {
            if (!execCtx.isHoldingItem && !char.grappledTarget && !char.telekineticTarget && grabTargetObjectId) {
              isGrabHeld = true;
              (char as any)._pickupPressCode = b.grabTrigger.code;
              (char as any)._throwRequiresFreshPress = true;
              (char as any)._fireRequiresFreshPress = true;
              claimSlot(b.grabTrigger, b.id, "tk.grab", true);
            }
          }
          if (b.releaseTrigger?.code && char.telekineticTarget && isSlotActive(b.releaseTrigger, "down", true, b.id, "tk.release")) {
            releasedTkTargetId = getNetEntityId(char.telekineticTarget);
            TelekinesisCapability.releaseTarget(char);
            (char as any)._pickupPressCode = null;
            (char as any)._throwRequiresFreshPress = false;
            (char as any)._fireRequiresFreshPress = false;
            (char as any)._isConsumeToggledOn = false;
            (char as any)._toggledConsumeItemId = null;
            claimSlot(b.releaseTrigger, b.id, "tk.release", true);
          }
          if (b.flingTrigger?.code && b.flingTrigger.code !== tkObjCtrlCode && char.telekineticTarget && !char.heldObject && !char.grappledTarget) {
            if (isSlotActive(b.flingTrigger, "down", true, b.id, "tk.fling")) {
              isThrow = true;
              claimSlot(b.flingTrigger, b.id, "tk.fling", true);
            }
          }
          break;
        }

        case "grapple": {
          const b = block as GrappleControlBlock;
          if (!char.grappleModule || !char.grappleModule.enabled) break;
          if (b.grabTrigger?.code && isSlotActive(b.grabTrigger, "down", true, b.id, "grapple.grab")) {
            if (!execCtx.isHoldingItem && !char.grappledTarget && !char.telekineticTarget && grabTargetObjectId) {
              isGrabHeld = true;
              (char as any)._pickupPressCode = b.grabTrigger.code;
              (char as any)._throwRequiresFreshPress = true;
              claimSlot(b.grabTrigger, b.id, "grapple.grab", true);
            }
          }
          if (b.releaseTrigger?.code && char.grappledTarget && isSlotActive(b.releaseTrigger, "down", true, b.id, "grapple.release")) {
            releasedGrappleTargetId = getNetEntityId(char.grappledTarget);
            GrappleCapability.releaseGrapple(char);
            (char as any)._pickupPressCode = null;
            (char as any)._throwRequiresFreshPress = false;
            (char as any)._isConsumeToggledOn = false;
            (char as any)._toggledConsumeItemId = null;
            claimSlot(b.releaseTrigger, b.id, "grapple.release", true);
          }
          if (b.shoveTrigger?.code && char.grappledTarget && !char.heldObject && !char.isTelekineticObjectControl) {
            if (isSlotActive(b.shoveTrigger, "down", true, b.id, "grapple.shove")) {
              const effAim = getEffectiveAimPos();
              const target = char.grappledTarget;
              const tDx = effAim.x - target.position.x;
              const tDy = effAim.y - target.position.y;
              const angle = Math.hypot(tDx, tDy) > 0.05
                ? Math.atan2(tDy, tDx)
                : Math.atan2(effAim.y - char.position.y, effAim.x - char.position.x);
              if (GrappleCapability.executeShove(char, angle, 1.0)) {
                (char as any)._lastThrowRecoilTime = performance.now();
                shoveExecuted = { targetId: getNetEntityId(target) || target.id, angle, charge: 1.0 };
              }
              claimSlot(b.shoveTrigger, b.id, "grapple.shove", true);
            }
          }
          break;
        }

        case "jump": {
          const b = block as JumpControlBlock;
          const slot = b.jumpTrigger || b.jump;
          if (!flightControlBlock) {
            if (b.flightToggleTrigger?.code && char.flightModule) {
              if (isSlotActive(b.flightToggleTrigger, "down", true, b.id, "flight.toggle")) {
                char.flightModule.enabled = !char.flightModule.enabled;
                claimSlot(b.flightToggleTrigger, b.id, "flight.toggle", true);
              }
            }
            const descendSlot = b.descendTrigger;
            if (descendSlot && descendSlot.code && isSlotActive(descendSlot, "hold", false, b.id, "flight.descend")) {
              char.isFlightDescendHeld = true;
              claimSlot(descendSlot, b.id, "flight.descend", false);
            }
          }
          if (char.hasFlight && flightControlBlock) {
            break;
          }
          if (isVomitAiming || (char as any).isChargingVomit || isVomitRequested) {
            const chargeSlotCode = vomitBlock?.chargeTrigger?.code;
            const aimSlotCode = vomitBlock?.aimTrigger?.code;
            const fireSlotCode = vomitBlock?.fireTrigger?.code;
            if (slot?.code && (slot.code === chargeSlotCode || slot.code === aimSlotCode || slot.code === fireSlotCode)) {
              break;
            }
          }
          if (isLaserAiming || isLaserFiring) {
            const laserAimCode = laserBlock?.aimTrigger?.code;
            const laserFireCode = laserBlock?.fireTrigger?.code;
            if (slot?.code && (slot.code === laserAimCode || slot.code === laserFireCode)) {
              break;
            }
          }
          if (execCtx.touchStates) {
            const slotWid = slot?.code && slot.code.startsWith("Touch:") ? slot.code.split(":")[1] : null;
            const switchLockedOn = Boolean(slotWid && execCtx.touchStates.isDown(`Touch:${slotWid}:switchOn`));
            const jumpPhysTouchCode = slotWid ? `Touch:${slotWid}:touch` : slot?.code;
            const walkBlkForJump = blocks.find(
              (blk) => blk && blk.enabled && (blk.type === "walkSprint" || (blk.type as string) === "locomotion")
            ) as { touchMoveVectorCode?: string | null } | undefined;
            const rollBlkForJump = blocks.find(
              (blk) => blk && blk.enabled && blk.type === "rollMovement"
            ) as { touchMoveVectorCode?: string | null } | undefined;
            const moveCode = walkBlkForJump?.touchMoveVectorCode;
            const rollMoveCode = rollBlkForJump?.touchMoveVectorCode;
            const touchMoveWidForJump =
              (moveCode && moveCode.startsWith("Touch:") ? moveCode.split(":")[1] : null) || "move_stick";
            const touchRollWidForJump =
              rollMoveCode && rollMoveCode.startsWith("Touch:") ? rollMoveCode.split(":")[1] : null;
            const rawTouchDoubleTapJump = Boolean(
              (touchMoveWidForJump && execCtx.touchStates.isDown(`Touch:${touchMoveWidForJump}:doubleTapHold`)) ||
              (touchRollWidForJump && execCtx.touchStates.isDown(`Touch:${touchRollWidForJump}:doubleTapHold`))
            );
            if (!rawTouchDoubleTapJump) {
              (char as any)._touchDoubleTapJumpSuppressed = false;
            }
            const jumpBtnDown = Boolean(
              (jumpPhysTouchCode && execCtx.touchStates.isDown(jumpPhysTouchCode)) ||
              (slot?.code && execCtx.touchStates.isDown(slot.code) && !switchLockedOn)
            );
            const jumpBtnJustPressed = Boolean(
              (jumpPhysTouchCode && execCtx.touchStates.justPressed(jumpPhysTouchCode)) ||
              (slot?.code && execCtx.touchStates.justPressed(slot.code) && !switchLockedOn)
            );
            if (!jumpBtnDown) {
              (char as any)._touchJumpCancelBtnHeld = false;
            }
            if (switchLockedOn) {
              isJumpHeld = true;
            }
            if (rawTouchDoubleTapJump && !(char as any)._touchDoubleTapJumpSuppressed) {
              if (!switchLockedOn && jumpBtnJustPressed) {
                (char as any)._touchDoubleTapJumpSuppressed = true;
                (char as any)._touchJumpCancelBtnHeld = true;
                if (slot) {
                  claimSlot(slot, b.id, "jump", true);
                }
              } else {
                isJumpHeld = true;
              }
            }
            (char as any)._touchDoubleTapJumpActive = Boolean(
              rawTouchDoubleTapJump && !(char as any)._touchDoubleTapJumpSuppressed
            );
            if (!switchLockedOn && (char as any)._touchJumpCancelBtnHeld) {
              break;
            }
          }
          const jumpRequiresClean = !char.hasFlight && (slot?.requireCleanPress === true || b.requireCleanPress === true);
          if (jumpRequiresClean) {
            if (isSlotActive(slot, "down", true, b.id, "jump")) {
              isJumpHeld = true;
              claimSlot(slot, b.id, "jump", true);
            }
          } else {
            if (isSlotActive(slot, "hold", false, b.id, "jump")) {
              isJumpHeld = true;
              claimSlot(slot, b.id, "jump", false);
            }
          }
          break;
        }

        case "slam": {
          const b = block as SlamControlBlock;
          const slot = b.slamTrigger ?? (execCtx.gamepadStates ? { code: "GamepadX", requireCleanPress: false } : { code: "KeyR", requireCleanPress: false });
          if (
            !char.slamModule ||
            !char.slamModule.enabled ||
            slotConflictsWithActiveLaser(slot) ||
            slotConflictsWithActiveVomit(slot)
          ) {
            (char as any)._slamStartedInAir = false;
            (char as any)._slamSuppressMeleeUntilReleaseCode = null;
            (char as any)._slamJustExecutedSuppressMelee = false;
            break;
          }
          const isAirborneNow = SlamCapability.isAirborne(char);
          const wasStartedInAir = Boolean((char as any)._slamStartedInAir);

          // Track exact rising edge of the slam button so only holds that *started* in the air arm a slam
          const heldNow = isSlotActive(slot, "hold", false, b.id, "slam.hold");
          const prevSlamDown = Boolean((char as any)._prevSlamSlotDown);
          (char as any)._prevSlamSlotDown = heldNow;
          const pressedFresh = heldNow && !prevSlamDown;

          if ((char as any)._slamJustExecutedSuppressMelee) {
            (char as any)._slamJustExecutedSuppressMelee = false;
            if (heldNow) {
              (char as any)._slamSuppressMeleeUntilReleaseCode = slot.code ?? null;
              claimSlot(slot, b.id, "slam.hold", false);
            }
          }

          if (!heldNow) {
            (char as any)._slamSuppressMeleeUntilReleaseCode = null;
          } else if ((char as any)._slamSuppressMeleeUntilReleaseCode) {
            claimSlot(slot, b.id, "slam.hold", false);
          }

          const canAffordSlam = char.slamModule.canAffordEnergy(char);
          const canArmSlam =
            canAffordSlam &&
            (char.isSlamArmed || char.slamModule.canSlamNow(now, char.properties));

          if (pressedFresh && isAirborneNow && canArmSlam) {
            (char as any)._slamStartedInAir = true;
            isSlamHeld = true;
            slamClaimedCode = slot.code ?? null;
            claimSlot(slot, b.id, "slam.hold", false);
          } else if (wasStartedInAir) {
            if (heldNow) {
              if (!canAffordSlam) {
                (char as any)._slamStartedInAir = false;
                char.isSlamArmed = false;
                char.slamPeakDownwardSpeed = 0;
                if (isAirborneNow) {
                  slamReleasedInAirPunchCode = slot.code ?? null;
                }
              } else if (isAirborneNow || char.isSlamArmed) {
                isSlamHeld = true;
                slamClaimedCode = slot.code ?? null;
                claimSlot(slot, b.id, "slam.hold", false);
              } else {
                // Already landed and completed slam; suppress melee until the shared button is released
                (char as any)._slamStartedInAir = false;
                (char as any)._slamSuppressMeleeUntilReleaseCode = slot.code ?? null;
                claimSlot(slot, b.id, "slam.hold", false);
              }
            } else {
              // Released before touchdown! Clear armed flag so Melee can punch in mid-air immediately.
              (char as any)._slamStartedInAir = false;
              char.isSlamArmed = false;
              char.slamPeakDownwardSpeed = 0;
              if (isAirborneNow) {
                slamReleasedInAirPunchCode = slot.code ?? null;
              }
            }
          }
          break;
        }

        case "melee": {
          const b = block as MeleeControlBlock;
          const suppressedBySlam = Boolean(
            char.isSlamArmed ||
            (char as any)._slamJustExecutedSuppressMelee ||
            ((char as any)._slamSuppressMeleeUntilReleaseCode &&
              (!b.punch?.code || b.punch.code === (char as any)._slamSuppressMeleeUntilReleaseCode))
          );
          if (
            !char.meleeModule ||
            !char.meleeModule.enabled ||
            slotConflictsWithActiveLaser(b.punch) ||
            slotConflictsWithActiveVomit(b.punch) ||
            suppressedBySlam ||
            (isSlamHeld && (!slamClaimedCode || !b.punch?.code || b.punch.code === slamClaimedCode))
          ) {
            break;
          }
          const releasedSharedSlamInAir = Boolean(
            slamReleasedInAirPunchCode &&
            b.punch?.code &&
            b.punch.code === slamReleasedInAirPunchCode &&
            isSlotStageSatisfied(b.punch)
          );
          const holdRepeat = Boolean(b.holdToRepeat);
          const holdSlot = holdRepeat && b.punch ? { ...b.punch, requireCleanPress: false } : b.punch;
          const isMeleeTriggered = releasedSharedSlamInAir || (
            holdRepeat
              ? (!isSlotStageLocked(b.punch, true) && isSlotActive(holdSlot, "hold", false, b.id, "melee.punch"))
              : isSlotActive(b.punch, "down", true, b.id, "melee.punch")
          );
          if (isMeleeTriggered) {
            isMeleeRequested = true;
            if (!releasedSharedSlamInAir) {
              claimSlot(holdRepeat ? holdSlot : b.punch, b.id, "melee.punch", true);
            }
          }
          break;
        }

        case "telepunch": {
          const b = block as TelepunchControlBlock;
          const slot = b.trigger ?? (execCtx.gamepadStates ? { code: "GamepadB", requireCleanPress: true } : { code: "KeyF", requireCleanPress: true });
          if (
            !char.telepunchModule ||
            !char.telepunchModule.enabled ||
            char.telepunchModule.isBlockedByHeldItem(char) ||
            slotConflictsWithActiveLaser(slot) ||
            slotConflictsWithActiveVomit(slot)
          ) {
            break;
          }
          if (isSlotActive(slot, "down", true, b.id, "telepunch.fire")) {
            isTelepunchRequested = true;
            claimSlot(slot, b.id, "telepunch.fire", true);
          }
          break;
        }

        case "vomit": {
          const b = block as VomitControlBlock;
          const mode = b.mode || "holdAndRelease";
          const chargeSizeEnabled = Boolean(b.chargeBallSize);
          const sizeChargeDurationMs = Math.max(150, (b.sizeChargeDurationSec ?? 1.2) * 1000);
          const clearVomitSizeCharge = () => {
            (char as any).isChargingVomitSize = false;
            (char as any).vomitSizeChargeStartTime = null;
            (char as any).vomitSizeChargeProgress = 0;
            (char as any).vomitPreviewGlobPos = null;
            (char as any).vomitPreviewGlobRadius = 0;
          };
          const isVomitCodeHeld = (code?: string | null): boolean => {
            if (!code) return false;
            if (tokens.isDown(code)) return true;
            if (code === "GamepadLT" || code === "GamepadRT") {
              return getSlotAnalogValue({ code }) > 0.15;
            }
            return false;
          };
          if (mode === "depositInMouth") {
            isVomitAiming = false;
            isVomitRequested = false;
            clearVomitSizeCharge();

            const autoBarfSlot = b.autoBarfTrigger;
            const autoBarfGatesOk =
              !autoBarfSlot?.gateButtons?.length ||
              autoBarfSlot.gateButtons.every((g) => !g || isVomitCodeHeld(g) || isButtonCodePhysicallyDown(g));
            const isAutoBarfHeld = Boolean(
              autoBarfSlot?.code &&
              isSlotStageSatisfied(autoBarfSlot) &&
              !isSlotStageLocked(autoBarfSlot) &&
              autoBarfGatesOk &&
              !isLaserAiming &&
              !isLaserFiring &&
              VomitCapability.canDepositIntoMouth(char) &&
              (isVomitCodeHeld(autoBarfSlot.code) || isButtonCodePhysicallyDown(autoBarfSlot.code))
            );
            const wasAutoBarfActive = Boolean((char as any)._isAutoBarfActive);

            const touchBarfWid =
              execCtx.touchStates && b.touchAimVectorCode && b.touchAimVectorCode.startsWith("Touch:")
                ? b.touchAimVectorCode.split(":")[1]
                : null;
            const resolveAutoBarfAimAngle = (originObj: { position: { x: number; y: number } }): number => {
              if (execCtx.touchStates && b.touchAimVectorCode) {
                const tv = getTouchVector(b.touchAimVectorCode);
                const tMag = Math.hypot(tv.x, tv.y);
                if (touchBarfWid && execCtx.touchStates.hasWidgetDraggedOut(touchBarfWid) && tMag > 0.05) {
                  return Math.atan2(tv.y, tv.x);
                }
                return Math.hypot(moveX, moveY) > 0.05
                  ? Math.atan2(moveY, moveX)
                  : (char.lastMovementInputAngle ?? char.facingAngle ?? 0);
              }
              if (execCtx.gamepadStates && effectiveAimMode === "rawVector" && !isSteerCursorActive && !char.isSteeringCursor) {
                const gpRs = (execCtx.gamepadStates as any)?.rightStick ?? execCtx.getGamepadAxis(execCtx.gamepadStates.slotIndex, "RightStick");
                const rsMag = gpRs ? Math.hypot(gpRs.x, gpRs.y) : 0;
                const lockedAngle = getLockedThrowAimAngle();
                if (rsMag > 0.12 && gpRs) {
                  const ang = Math.atan2(gpRs.y, gpRs.x);
                  if (isRawThrowLockMode) {
                    (char as any)._lockedThrowAimAngle = ang;
                  }
                  return ang;
                } else if (rawAimProj.deflected) {
                  const ang = Math.atan2(rawAimProj.dirY, rawAimProj.dirX);
                  if (isRawThrowLockMode) {
                    (char as any)._lockedThrowAimAngle = ang;
                  }
                  return ang;
                } else if (lockedAngle !== null) {
                  return lockedAngle;
                } else {
                  const gpLs = (execCtx.gamepadStates as any)?.leftStick ?? execCtx.getGamepadAxis(execCtx.gamepadStates.slotIndex, "LeftStick");
                  const lsMag = gpLs ? Math.hypot(gpLs.x, gpLs.y) : 0;
                  if (lsMag > 0.2 && gpLs) {
                    return Math.atan2(gpLs.y, gpLs.x);
                  } else {
                    return char.facingAngle ?? 0;
                  }
                }
              } else {
                const effAimForBarf = getEffectiveAimPos();
                const adx = effAimForBarf.x - originObj.position.x;
                const ady = effAimForBarf.y - originObj.position.y;
                return Math.hypot(adx, ady) > 0.05
                  ? Math.atan2(ady, adx)
                  : (char.facingAngle ?? 0);
              }
            };

            const isTouchAutoFillDropHeld = Boolean(
              execCtx.touchStates &&
              touchBarfWid &&
              execCtx.touchStates.isDown(`Touch:${touchBarfWid}:switchOn`)
            );

            const depSlot = b.depositTrigger?.code
              ? b.depositTrigger
              : (b.aimTrigger?.code ? b.aimTrigger : b.chargeTrigger);

            const wasNormalDepositHeld = Boolean((char as any)._wasNormalDepositHeld);
            const isDepSharedAutoBarfGate = Boolean(
              depSlot?.code && autoBarfSlot?.gateButtons?.includes(depSlot.code)
            );

            if (isAutoBarfHeld && autoBarfSlot) {
              isAutoBarfActive = true;
              isAutoBarfPreview = true;
              (char as any)._isAutoBarfActive = true;
              (char as any)._wasAutoBarfStandby = false;
              (char as any)._gamepadAutoBarfStandbyLatched = false;
              (char as any)._isVomitAutoFillDropActive = false;
              (char as any)._suppressNormalBarfUntilReleaseCode = null;
              (char as any)._wasNormalDepositHeld = false;
              if (!char.throwStyleMode) {
                char.throwStyleMode = throwBlockForPreEval?.defaultThrowStyle || "power";
              }
              char.isChargingThrow = false;
              char.isHoldingThrowRelease = false;
              char.isAimingWallClear = false;
              char.isTriggerPullThrowing = false;
              char.isPowerThrowCharging = false;
              char.powerThrowChargeStartTime = null;
              char.isThrowCancelZone = false;

              const heldBarfObj = char.heldObject && VomitCapability.isVomitBall(char, char.heldObject)
                ? char.heldObject
                : null;
              const grappledBarfObj = !heldBarfObj && char.grappledTarget && VomitCapability.isVomitBall(char, char.grappledTarget)
                ? char.grappledTarget
                : null;
              const activeBarfObj = heldBarfObj || grappledBarfObj;

              const targetEnergy = VomitCapability.resolveAutoBarfTargetEnergy(
                char,
                activeBarfObj,
                !wasAutoBarfActive,
                now,
                !wasAutoBarfActive && wasNormalDepositHeld && isDepSharedAutoBarfGate
              );
              const depositRate = typeof b.sizeChargeRate === "number" && b.sizeChargeRate > 0 ? b.sizeChargeRate : 3500;
              const effAimForBarf = getEffectiveAimPos();
              const originObjForBarf = activeBarfObj || char;

              autoBarfAimAngle = resolveAutoBarfAimAngle(originObjForBarf);
              char.facingAngle = autoBarfAimAngle;
              if (char.throwStyleMode === "power") {
                char.powerThrowAimAngle = autoBarfAimAngle;
                char.powerThrowChargeProgress = 1.0;
              }

              const pool = char.energyPool;
              const minFloor = char.vomitModule?.getMinRemainingEnergyFloor(char.properties) ?? 0;
              const availEnergy = !pool || !pool.enabled || pool.infiniteEnergy
                ? Infinity
                : Math.max(0, pool.getCurrentEnergy(char.properties) - minFloor);
              const lastThrowMs = Number((char as any)._lastAutoBarfThrowMs ?? 0);
              const cooldownReady = (now - lastThrowMs) >= 80;
              const canAffordThrow =
                !pool ||
                !pool.enabled ||
                (!pool.isExhausted &&
                  (char.throwModule && !char.throwModule.consumesEnergy
                    ? true
                    : Math.min(
                      pool.getCurrentStamina(char.properties),
                      pool.infiniteEnergy ? Infinity : pool.getCurrentEnergy(char.properties)
                    ) >= 5));

              if (heldBarfObj) {
                const curBallEnergy = heldBarfObj.consumableModule
                  ? heldBarfObj.consumableModule.getRemainingEnergy(heldBarfObj.properties)
                  : targetEnergy;
                if (curBallEnergy < targetEnergy - 0.5 && availEnergy > 0.05) {
                  isVomitDepositing = true;
                  vomitDepositRateWatts = depositRate;
                  vomitDepositTargetCapEnergy = targetEnergy;
                  isAimingTrajectory = true;
                } else if (cooldownReady && canAffordThrow) {
                  isVomitDepositing = false;
                  vomitDepositTargetCapEnergy = null;
                  isAimingTrajectory = false;
                  char.isThrowCancelZone = false;
                  if (execCtx.arena) {
                    const previewAim =
                      execCtx.touchStates && b.touchAimVectorCode && autoBarfAimAngle !== null
                        ? {
                          x: originObjForBarf.position.x + Math.cos(autoBarfAimAngle) * 6,
                          y: originObjForBarf.position.y + Math.sin(autoBarfAimAngle) * 6,
                        }
                        : effAimForBarf;
                    ThrowCapability.updateTrajectoryPreview(
                      char,
                      true,
                      previewAim,
                      true,
                      false,
                      execCtx.arena,
                      execCtx.arena.entities
                    );
                  }
                  isThrow = true;
                  (char as any)._lastAutoBarfThrowMs = now;
                } else {
                  isAimingTrajectory = true;
                }
              } else if (grappledBarfObj) {
                const curBallEnergy = grappledBarfObj.consumableModule
                  ? grappledBarfObj.consumableModule.getRemainingEnergy(grappledBarfObj.properties)
                  : targetEnergy;
                if (curBallEnergy < targetEnergy - 0.5 && availEnergy > 0.05) {
                  isVomitDepositing = true;
                  vomitDepositRateWatts = depositRate;
                  vomitDepositTargetCapEnergy = targetEnergy;
                } else if (cooldownReady && canAffordThrow && autoBarfAimAngle !== null) {
                  if (GrappleCapability.executeShove(char, autoBarfAimAngle, 1.0)) {
                    (char as any)._lastThrowRecoilTime = performance.now();
                    shoveExecuted = { targetId: grappledBarfObj.id, angle: autoBarfAimAngle, charge: 1.0 };
                  }
                  (char as any)._lastAutoBarfThrowMs = now;
                }
              } else if (cooldownReady && availEnergy > 0.05 && (!pool || !pool.enabled || !pool.isExhausted)) {
                isVomitDepositing = true;
                vomitDepositRateWatts = depositRate;
                vomitDepositTargetCapEnergy = targetEnergy;
                isAimingTrajectory = true;
              } else {
                isAimingTrajectory = true;
              }

              isUsingItem = false;
              char.isUsingItem = false;
              (char as any)._isConsumeToggledOn = false;
              (char as any)._toggledConsumeItemId = null;
              claimSlot(autoBarfSlot, b.id, "vomit.autoBarf", false);
              break;
            } else {
              if (wasAutoBarfActive) {
                (char as any)._isAutoBarfActive = false;
                (char as any)._throwRequiresFreshPress = true;
                char.powerThrowAimAngle = null;
                if (depSlot?.code && (isVomitCodeHeld(depSlot.code) || isButtonCodePhysicallyDown(depSlot.code))) {
                  (char as any)._suppressNormalBarfUntilReleaseCode = depSlot.code;
                }
              }

              const isAutoBarfStandby = computeAutoBarfStandby(b, autoBarfSlot, {
                isVomitDepositingNow: isVomitDepositing,
                isTouchAutoFillDropHeldNow: isTouchAutoFillDropHeld,
                isAutoBarfDownNow: Boolean(
                  autoBarfSlot?.code &&
                  (isVomitCodeHeld(autoBarfSlot.code) || isButtonCodePhysicallyDown(autoBarfSlot.code))
                ),
              });

              const wasAutoBarfStandby = Boolean((char as any)._wasAutoBarfStandby);
              if (isAutoBarfStandby) {
                (char as any)._wasAutoBarfStandby = true;
                const heldBarfObj = char.heldObject && VomitCapability.isVomitBall(char, char.heldObject)
                  ? char.heldObject
                  : null;
                const grappledBarfObj = !heldBarfObj && char.grappledTarget && VomitCapability.isVomitBall(char, char.grappledTarget)
                  ? char.grappledTarget
                  : null;
                const activeBarfObj = heldBarfObj || grappledBarfObj;
                if (!char.throwStyleMode) {
                  char.throwStyleMode = throwBlockForPreEval?.defaultThrowStyle || "power";
                }
                isAutoBarfPreview = true;
                isAimingTrajectory = true;
                autoBarfAimAngle = resolveAutoBarfAimAngle(activeBarfObj || char);
                char.facingAngle = autoBarfAimAngle;
                if (char.throwStyleMode === "power") {
                  char.powerThrowAimAngle = autoBarfAimAngle;
                  char.powerThrowChargeProgress = 1.0;
                }
                // Cancel barf eating when entering staged Auto-Barf mode on keyboard/mouse,
                // and always cancel barf eating while aiming Auto-Barf on touch/controller.
                if (
                  (execCtx.touchStates || execCtx.gamepadStates || !wasAutoBarfStandby) &&
                  (!char.heldObject || VomitCapability.isVomitBall(char, char.heldObject))
                ) {
                  isUsingItem = false;
                  char.isUsingItem = false;
                  (char as any)._isConsumeToggledOn = false;
                  (char as any)._toggledConsumeItemId = null;
                }
                // Pre-fill the mouth barf ball up to the desired auto-barf target energy while aiming in standby
                // so the player can shoot immediately when they trigger auto-barf.
                if (!isUsingItem && !(char as any)._isConsumeToggledOn) {
                  const targetEnergy = VomitCapability.resolveAutoBarfTargetEnergy(
                    char,
                    activeBarfObj,
                    false,
                    now,
                    false
                  );
                  const depositRate = typeof b.sizeChargeRate === "number" && b.sizeChargeRate > 0 ? b.sizeChargeRate : 3500;
                  const pool = char.energyPool;
                  const minFloor = char.vomitModule?.getMinRemainingEnergyFloor(char.properties) ?? 0;
                  const availEnergy = !pool || !pool.enabled || pool.infiniteEnergy
                    ? Infinity
                    : Math.max(0, pool.getCurrentEnergy(char.properties) - minFloor);
                  const lastThrowMs = Number((char as any)._lastAutoBarfThrowMs ?? 0);
                  const cooldownReady = (now - lastThrowMs) >= 80;
                  if (activeBarfObj) {
                    const curBallEnergy = activeBarfObj.consumableModule
                      ? activeBarfObj.consumableModule.getRemainingEnergy(activeBarfObj.properties)
                      : targetEnergy;
                    if (curBallEnergy < targetEnergy - 0.5 && availEnergy > 0.05) {
                      isVomitDepositing = true;
                      vomitDepositRateWatts = depositRate;
                      vomitDepositTargetCapEnergy = targetEnergy;
                    }
                  } else if (
                    !char.heldObject &&
                    !char.grappledTarget &&
                    cooldownReady &&
                    availEnergy > 0.05 &&
                    (!pool || !pool.enabled || !pool.isExhausted)
                  ) {
                    isVomitDepositing = true;
                    vomitDepositRateWatts = depositRate;
                    vomitDepositTargetCapEnergy = targetEnergy;
                  }
                }
                if (execCtx.touchStates && touchBarfWid && execCtx.arena) {
                  char.isAutoBarfPreview = true;
                  char.autoBarfPreviewSpec =
                    !char.heldObject && !char.grappledTarget && !char.telekineticTarget
                      ? VomitCapability.getAutoBarfPreviewSpec(char, execCtx.arena)
                      : null;
                  const previewOrigin = activeBarfObj || char;
                  ThrowCapability.updateTrajectoryPreview(
                    char,
                    true,
                    {
                      x: previewOrigin.position.x + Math.cos(autoBarfAimAngle) * 6,
                      y: previewOrigin.position.y + Math.sin(autoBarfAimAngle) * 6,
                    },
                    true,
                    false,
                    execCtx.arena,
                    execCtx.arena.entities
                  );
                }
              } else {
                (char as any)._wasAutoBarfStandby = false;
                if ((char as any)._gamepadAutoBarfStandbyLatched) {
                  (char as any)._gamepadAutoBarfStandbyLatched = false;
                  (char as any)._throwRequiresFreshPress = true;
                }
                if (
                  char.isAutoBarfPreview &&
                  !char.isPowerThrowCharging &&
                  !char.isHoldingThrowRelease &&
                  !char.isChargingThrow
                ) {
                  char.powerThrowAimAngle = null;
                  (char as any)._lockedThrowAimAngle = null;
                }
              }
            }

            const suppressNormalBarfCode = (char as any)._suppressNormalBarfUntilReleaseCode as string | null | undefined;
            if (suppressNormalBarfCode && !isVomitCodeHeld(suppressNormalBarfCode) && !isButtonCodePhysicallyDown(suppressNormalBarfCode)) {
              (char as any)._suppressNormalBarfUntilReleaseCode = null;
            }
            const gatesOk = !depSlot?.gateButtons?.length || depSlot.gateButtons.every((g) => !g || isVomitCodeHeld(g) || isButtonCodePhysicallyDown(g));
            const isDepHeld = Boolean(
              depSlot?.code &&
              !(char as any)._suppressNormalBarfUntilReleaseCode &&
              isSlotStageSatisfied(depSlot) &&
              !isSlotStageLocked(depSlot) &&
              gatesOk &&
              !isLaserAiming &&
              !isLaserFiring &&
              VomitCapability.canDepositIntoMouth(char) &&
              (isTouchAutoFillDropHeld ||
                isSlotActive(depSlot, "hold", false, b.id, "vomit.deposit") ||
                isVomitCodeHeld(depSlot.code) ||
                isButtonCodePhysicallyDown(depSlot.code))
            );
            (char as any)._isVomitAutoFillDropActive = Boolean(
              isDepHeld && b.autoDropAtFullSizeOnDropHold && (isItemDropSlotHeldPre || isTouchAutoFillDropHeld)
            );
            if (isDepHeld && depSlot) {
              if (!wasNormalDepositHeld) {
                (char as any)._wasNormalDepositHeld = true;
                (char as any)._normalDepositPressStartMs = now;
                (char as any)._hasAutoBarfTargetBeforeNormalPress = true;
                (char as any)._autoBarfTargetEnergyBeforeNormalPress = char.autoBarfTargetEnergy;
              }
              if (b.autoDropAtFullSizeOnDropHold && (isItemDropSlotHeldPre || isTouchAutoFillDropHeld)) {
                const heldBarfObj = char.heldObject && VomitCapability.isVomitBall(char, char.heldObject)
                  ? char.heldObject
                  : null;
                const grappledBarfObj = !heldBarfObj && char.grappledTarget && VomitCapability.isVomitBall(char, char.grappledTarget)
                  ? char.grappledTarget
                  : null;
                const activeBarfObj = heldBarfObj || grappledBarfObj;
                const lastAutoDropMs = Number((char as any)._lastVomitAutoDropMs ?? 0);
                const autoDropReady = (now - lastAutoDropMs) >= 80;

                if (activeBarfObj?.consumableModule) {
                  const maxCap = char.vomitModule ? char.vomitModule.getMaxBallEnergy(char.properties) : 8000;
                  const curBallEnergy = activeBarfObj.consumableModule.getRemainingEnergy(activeBarfObj.properties);
                  if (curBallEnergy >= maxCap - 0.5 && autoDropReady) {
                    isVomitDepositing = false;
                    vomitDepositTargetCapEnergy = null;
                    if (heldBarfObj) {
                      isDrop = true;
                    } else if (grappledBarfObj) {
                      releasedGrappleTargetId = getNetEntityId(grappledBarfObj);
                      GrappleCapability.releaseGrapple(char);
                    }
                    (char as any)._pickupPressCode = null;
                    (char as any)._throwRequiresFreshPress = false;
                    (char as any)._fireRequiresFreshPress = false;
                    (char as any)._isConsumeToggledOn = false;
                    (char as any)._toggledConsumeItemId = null;
                    isUsingItem = false;
                    char.isUsingItem = false;
                    (char as any)._lastVomitAutoDropMs = now;
                    if (itemDropSlotPre?.code) {
                      (char as any)._suppressDropUntilReleaseCode = itemDropSlotPre.code;
                    }
                    claimSlot(depSlot, b.id, "vomit.deposit", false);
                    break;
                  }
                  if (itemDropSlotPre?.code) {
                    (char as any)._suppressDropUntilReleaseCode = itemDropSlotPre.code;
                  }
                  isVomitDepositing = true;
                  vomitDepositRateWatts = typeof b.sizeChargeRate === "number" && b.sizeChargeRate > 0 ? b.sizeChargeRate : 3500;
                  vomitDepositTargetCapEnergy = null;
                  isUsingItem = false;
                  char.isUsingItem = false;
                  (char as any)._isConsumeToggledOn = false;
                  (char as any)._toggledConsumeItemId = null;
                  claimSlot(depSlot, b.id, "vomit.deposit", false);
                  break;
                }

                // Empty-handed: wait briefly after auto-drop before forming the next barf ball
                if (autoDropReady) {
                  isVomitDepositing = true;
                  vomitDepositRateWatts = typeof b.sizeChargeRate === "number" && b.sizeChargeRate > 0 ? b.sizeChargeRate : 3500;
                  vomitDepositTargetCapEnergy = null;
                }
                isUsingItem = false;
                char.isUsingItem = false;
                (char as any)._isConsumeToggledOn = false;
                (char as any)._toggledConsumeItemId = null;
                claimSlot(depSlot, b.id, "vomit.deposit", false);
                break;
              }

              isVomitDepositing = true;
              vomitDepositRateWatts = typeof b.sizeChargeRate === "number" && b.sizeChargeRate > 0 ? b.sizeChargeRate : 3500;
              vomitDepositTargetCapEnergy = null;
              isUsingItem = false;
              char.isUsingItem = false;
              (char as any)._isConsumeToggledOn = false;
              (char as any)._toggledConsumeItemId = null;
              claimSlot(depSlot, b.id, "vomit.deposit", false);
            } else {
              (char as any)._wasNormalDepositHeld = false;
              (char as any)._normalDepositPressStartMs = 0;
              (char as any)._hasAutoBarfTargetBeforeNormalPress = false;
              (char as any)._autoBarfTargetEnergyBeforeNormalPress = null;
            }
            break;
          }
          const advanceVomitSizeCharge = () => {
            if (!chargeSizeEnabled) return;
            const wasCharging = Boolean((char as any).isChargingVomitSize);
            (char as any).isChargingVomitSize = true;
            if (!wasCharging || !(char as any).vomitSizeChargeStartTime) {
              (char as any).vomitSizeChargeStartTime = now;
              (char as any).vomitSizeChargeProgress = 0;
            }
            const elapsedMs = Math.max(0, now - ((char as any).vomitSizeChargeStartTime as number));
            if (typeof b.sizeChargeRate === "number" && b.sizeChargeRate > 0 && char.vomitModule) {
              const { minBallEnergy, maxBallEnergyBudget } = VomitCapability.getMaxBallEnergyBudget(char);
              const spanJ = Math.max(1, maxBallEnergyBudget - minBallEnergy);
              const addedJ = (elapsedMs / 1000) * b.sizeChargeRate;
              (char as any).vomitSizeChargeProgress = maxBallEnergyBudget <= minBallEnergy ? 0 : Math.min(1.0, addedJ / spanJ);
            } else {
              (char as any).vomitSizeChargeProgress = Math.min(1.0, elapsedMs / sizeChargeDurationMs);
            }
          };

          const isVomitCodeJustReleased = (code?: string | null): boolean => {
            if (!code) return false;
            return isCodeJustReleased(code) || tokens.wasReleased(code);
          };
          const hasDistinctVomitAim = (primarySlot?: BlockInputSlot | null): boolean => {
            const aimCode = !suppressVomitAimForGunThrowOverride ? b.aimTrigger?.code : undefined;
            const hasAim = Boolean(aimCode && aimCode !== primarySlot?.code);
            const hasGates = Boolean(primarySlot?.gateButtons?.some((g) => g && g !== primarySlot?.code));
            return hasAim || hasGates;
          };
          const isVomitAimGateHeld = (primarySlot?: BlockInputSlot | null): boolean => {
            const aimCode = !suppressVomitAimForGunThrowOverride ? b.aimTrigger?.code : undefined;
            if (aimCode && aimCode !== primarySlot?.code) {
              if (!isVomitCodeHeld(aimCode) && !isSlotActive(b.aimTrigger, "hold", false, b.id, "check")) {
                return false;
              }
            }
            if (primarySlot?.gateButtons?.length) {
              for (const g of primarySlot.gateButtons) {
                if (g && g !== primarySlot.code && !isVomitCodeHeld(g)) {
                  return false;
                }
              }
            }
            return true;
          };
          const cancelVomitAction = (primarySlot?: BlockInputSlot | null) => {
            isVomitRequested = false;
            isVomitAiming = false;
            isAimingTrajectory = false;
            char.isVomitAiming = false;
            char.isAimingTrajectory = false;
            (char as any).isChargingVomit = false;
            (char as any).isHoldingVomitRelease = false;
            (char as any).isAimingVomitWallClear = false;
            (char as any).isTriggerPullVomiting = false;
            (char as any)._vomitHadAimGate = false;
            (char as any).triggerVomitPower = 0;
            (char as any).vomitChargeStartTime = null;
            (char as any).vomitChargeProgress = 0;
            clearVomitSizeCharge();
            (char as any).isVomitCancelZone = false;
            char.activeTrajectory = null;
            (char as any).lastVomitTrajectory = null;
            (char as any)._vomitRequiresFreshPress = true;
            if (primarySlot?.code && isVomitCodeHeld(primarySlot.code)) {
              tokens.consume(primarySlot.code, b.id, "vomit.cancelLockout");
            }
          };

          const vomitLaserConflict = [
            b.depositTrigger,
            b.chargeTrigger,
            b.aimTrigger,
            b.fireTrigger,
            b.quickTrigger,
          ].some((s) => slotConflictsWithActiveLaser(s));
          if (vomitLaserConflict || !char.vomitModule || !char.vomitModule.enabled) {
            (char as any).isChargingVomit = false;
            (char as any).isHoldingVomitRelease = false;
            (char as any).isAimingVomitWallClear = false;
            (char as any).isTriggerPullVomiting = false;
            (char as any)._vomitHadAimGate = false;
            (char as any).triggerVomitPower = 0;
            (char as any).vomitChargeStartTime = null;
            (char as any).vomitChargeProgress = 0;
            clearVomitSizeCharge();
            (char as any)._vomitRequiresFreshPress = true;
            break;
          }

          if ((char as any)._vomitRequiresFreshPress) {
            const slotsToCheck = [b.chargeTrigger, b.fireTrigger, b.quickTrigger].filter(Boolean);
            const anyHeld = slotsToCheck.some((slot) => {
              const triggerVal = getSlotAnalogValue(slot);
              const isCodeHeld = isVomitCodeHeld(slot?.code);
              const isDown = isSlotActive(slot, "down", false, b.id, "check");
              const isHold = isSlotActive(slot, "hold", false, b.id, "check");
              return triggerVal > 0.05 || isCodeHeld || isDown || isHold;
            });
            if (anyHeld) {
              isVomitAiming = false;
              isAimingTrajectory = false;
              (char as any).isChargingVomit = false;
              (char as any).isHoldingVomitRelease = false;
              (char as any).isAimingVomitWallClear = false;
              (char as any).isTriggerPullVomiting = false;
              (char as any)._vomitHadAimGate = false;
              (char as any).triggerVomitPower = 0;
              (char as any).vomitChargeStartTime = null;
              (char as any).vomitChargeProgress = 0;
              clearVomitSizeCharge();
              char.activeTrajectory = null;
              (char as any).lastVomitTrajectory = null;
              break;
            } else {
              (char as any)._vomitRequiresFreshPress = false;
            }
          }

          const isAimingOrChargingVomit = Boolean(
            (char as any).isChargingVomit ||
            (char as any).isHoldingVomitRelease ||
            (char as any).isAimingVomitWallClear ||
            (char as any).isTriggerPullVomiting ||
            char.isVomitAiming ||
            (mode === "chargeAndRelease" && isSlotActive(b.chargeTrigger, "hold", false, b.id, "check")) ||
            (mode === "holdAndRelease" && isSlotActive(b.chargeTrigger, "hold", false, b.id, "check")) ||
            (mode === "aimAndFire" && isSlotActive(b.aimTrigger, "hold", false, b.id, "check")) ||
            (mode === "aimWallClear" && isSlotActive(b.aimTrigger, "hold", false, b.id, "check")) ||
            (mode === "triggerPullForce" && getSlotAnalogValue(b.chargeTrigger) > 0.05)
          );

          if (isAimingOrChargingVomit && b.cancelTrigger && isSlotActive(b.cancelTrigger, "down", true, b.id, "vomit.cancelButton")) {
            cancelVomitAction(mode === "aimAndFire" ? b.fireTrigger : b.chargeTrigger);
            claimSlot(b.cancelTrigger, b.id, "vomit.cancelButton", true);
            break;
          }

          const effAim = getEffectiveAimPos();
          const allowProximityCancel = Boolean(b.enableProximityCancel) && b.arcStrategy !== "horizontalDirection";

          switch (mode) {
            case "chargeAndRelease": {
              const chargeSlot = b.chargeTrigger?.code ? b.chargeTrigger : b.aimTrigger;
              const hasAimBtn = hasDistinctVomitAim(chargeSlot);
              const isAimGateHeldNow = isVomitAimGateHeld(chargeSlot);
              const hasAimTrigger = Boolean(b.aimTrigger?.code) && !suppressVomitAimForGunThrowOverride;
              const isAimingStaged = hasAimTrigger && isSlotActive(b.aimTrigger, "hold", false, b.id, "vomit.aim");
              if (isAimingStaged) {
                isVomitAiming = true;
                claimSlot(b.aimTrigger, b.id, "vomit.aim", false);
              }

              // Releasing the aim/gate button BEFORE releasing the vomit button cancels the vomit immediately.
              const requireAimGate = Boolean(chargeSlot?.gateButtons?.length) || Boolean((char as any)._vomitHadAimGate);
              if (
                (char as any).isChargingVomit &&
                hasAimBtn &&
                requireAimGate &&
                !isAimGateHeldNow &&
                isVomitCodeHeld(chargeSlot?.code)
              ) {
                cancelVomitAction(chargeSlot);
                break;
              }

              const isHoldingCharge =
                (!hasAimBtn || !requireAimGate || isAimGateHeldNow) &&
                isSlotActive(chargeSlot, "hold", false, b.id, "vomit.chargeBow");
              if (isHoldingCharge) {
                isVomitAiming = true;
                isAimingTrajectory = true;
                (char as any).isChargingVomit = true;
                (char as any).isHoldingVomitRelease = false;
                if (hasAimBtn && isAimGateHeldNow) {
                  (char as any)._vomitHadAimGate = true;
                }
                if (!(char as any).vomitChargeStartTime) {
                  (char as any).vomitChargeStartTime = now;
                }
                advanceVomitSizeCharge();
                claimSlot(chargeSlot, b.id, "vomit.chargeBow", false);
              }
              if (b.chargeTrigger?.gateButtons) {
                for (const g of b.chargeTrigger.gateButtons) {
                  if (tokens.isDown(g)) tokens.claim(g, b.id, "vomit.gate");
                }
              }

              const isPrimaryChargeReleased =
                isVomitCodeJustReleased(chargeSlot?.code) || !isVomitCodeHeld(chargeSlot?.code);
              if (isPrimaryChargeReleased && (char as any).isChargingVomit) {
                const aimDx = effAim.x - char.position.x;
                const aimDy = effAim.y - char.position.y;
                const distToAim = Math.hypot(aimDx, aimDy);
                const cancelDistance = b.cancelRadius ?? Math.max(1.0, (char.colliderRadius ?? 0.35) + 0.65);

                if (allowProximityCancel && distToAim < cancelDistance) {
                  isVomitRequested = false;
                  (char as any).isChargingVomit = false;
                  (char as any)._vomitHadAimGate = false;
                  (char as any).vomitChargeStartTime = null;
                  (char as any).vomitChargeProgress = 0;
                  clearVomitSizeCharge();
                  char.activeTrajectory = null;
                  (char as any).lastVomitTrajectory = null;
                  (char as any).isVomitCancelZone = false;
                  claimSlot(chargeSlot, b.id, "vomit.cancel", false);
                } else {
                  isVomitRequested = true;
                  (char as any).isChargingVomit = false;
                  (char as any).isChargingVomitSize = false;
                  (char as any)._vomitHadAimGate = false;
                  (char as any).vomitChargeStartTime = null;
                  (char as any).isVomitCancelZone = false;
                  claimSlot(chargeSlot, b.id, "vomit.fire", true);
                }
              } else if (!isHoldingCharge && !(char as any).isChargingVomit) {
                clearVomitSizeCharge();
              }
              break;
            }

            case "holdAndRelease": {
              const holdSlot = b.chargeTrigger?.code ? b.chargeTrigger : b.aimTrigger;
              const hasAimBtn = hasDistinctVomitAim(holdSlot);
              const isAimGateHeldNow = isVomitAimGateHeld(holdSlot);
              const hasAimTrigger = Boolean(b.aimTrigger?.code) && !suppressVomitAimForGunThrowOverride;
              const isAimingStaged = hasAimTrigger && isSlotActive(b.aimTrigger, "hold", false, b.id, "vomit.aim");
              if (isAimingStaged) {
                isVomitAiming = true;
                claimSlot(b.aimTrigger, b.id, "vomit.aim", false);
              }

              // Releasing the aim/gate button BEFORE releasing the vomit button cancels the vomit immediately.
              const requireAimGate = Boolean(holdSlot?.gateButtons?.length) || Boolean((char as any)._vomitHadAimGate);
              if (
                (char as any).isHoldingVomitRelease &&
                hasAimBtn &&
                requireAimGate &&
                !isAimGateHeldNow &&
                isVomitCodeHeld(holdSlot?.code)
              ) {
                cancelVomitAction(holdSlot);
                break;
              }

              const isHolding =
                (!hasAimBtn || !requireAimGate || isAimGateHeldNow) &&
                isSlotActive(holdSlot, "hold", false, b.id, "vomit.holdAndRelease");
              if (isHolding) {
                isVomitAiming = true;
                isAimingTrajectory = true;
                (char as any).isHoldingVomitRelease = true;
                (char as any).isChargingVomit = false;
                if (hasAimBtn && isAimGateHeldNow) {
                  (char as any)._vomitHadAimGate = true;
                }
                (char as any).vomitChargeStartTime = null;
                char.hasUserSetArcRatio = false;
                advanceVomitSizeCharge();
                claimSlot(holdSlot, b.id, "vomit.holdAndRelease", false);
              }
              if (b.chargeTrigger?.gateButtons) {
                for (const g of b.chargeTrigger.gateButtons) {
                  if (tokens.isDown(g)) tokens.claim(g, b.id, "vomit.gate");
                }
              }

              const isPrimaryHoldReleased =
                isVomitCodeJustReleased(holdSlot?.code) || !isVomitCodeHeld(holdSlot?.code);
              if (isPrimaryHoldReleased && (char as any).isHoldingVomitRelease) {
                const aimDx = effAim.x - char.position.x;
                const aimDy = effAim.y - char.position.y;
                const distToAim = Math.hypot(aimDx, aimDy);
                const cancelDistance = b.cancelRadius ?? Math.max(1.0, (char.colliderRadius ?? 0.35) + 0.65);

                if (allowProximityCancel && distToAim < cancelDistance) {
                  isVomitRequested = false;
                  (char as any).isHoldingVomitRelease = false;
                  (char as any)._vomitHadAimGate = false;
                  clearVomitSizeCharge();
                  char.activeTrajectory = null;
                  (char as any).lastVomitTrajectory = null;
                  (char as any).isVomitCancelZone = false;
                  claimSlot(holdSlot, b.id, "vomit.cancel", false);
                } else {
                  isVomitRequested = true;
                  (char as any).isHoldingVomitRelease = false;
                  (char as any).isChargingVomitSize = false;
                  (char as any)._vomitHadAimGate = false;
                  (char as any).isVomitCancelZone = false;
                  claimSlot(holdSlot, b.id, "vomit.fire", true);
                }
              } else if (!isHolding && !(char as any).isHoldingVomitRelease) {
                clearVomitSizeCharge();
              }
              break;
            }

            case "aimAndFire": {
              const hasAimBtn = hasDistinctVomitAim(b.fireTrigger);
              const isAimGateHeldNow = isVomitAimGateHeld(b.fireTrigger);
              const isAimHeldNow = hasAimBtn && isAimGateHeldNow;
              if (isAimHeldNow) {
                isVomitAiming = true;
                isAimingTrajectory = true;
                if (b.aimTrigger?.code && !suppressVomitAimForGunThrowOverride) {
                  claimSlot(b.aimTrigger, b.id, "vomit.aim", false);
                }
                if (b.fireTrigger?.gateButtons) {
                  for (const g of b.fireTrigger.gateButtons) {
                    if (tokens.isDown(g)) tokens.claim(g, b.id, "vomit.gate");
                  }
                }
              }

              if (chargeSizeEnabled) {
                // Releasing the aim/gate button BEFORE releasing the vomit button cancels immediately.
                if (hasAimBtn && !isAimGateHeldNow && (char as any).isChargingVomitSize && isVomitCodeHeld(b.fireTrigger?.code)) {
                  cancelVomitAction(b.fireTrigger);
                  break;
                }

                const isHoldingFire = Boolean(
                  (!hasAimBtn || isAimGateHeldNow) &&
                  b.fireTrigger?.code &&
                  (isSlotActive(b.fireTrigger, "hold", false, b.id, "vomit.chargeSize") ||
                    isSlotActive(b.fireTrigger, "down", false, b.id, "vomit.chargeSize"))
                );
                if (isHoldingFire) {
                  isVomitAiming = true;
                  isAimingTrajectory = true;
                  advanceVomitSizeCharge();
                  claimSlot(b.fireTrigger, b.id, "vomit.chargeSize", false);
                } else if ((char as any).isChargingVomitSize) {
                  if (hasAimBtn && !isAimGateHeldNow && isVomitCodeHeld(b.fireTrigger?.code)) {
                    cancelVomitAction(b.fireTrigger);
                  } else if (isVomitCodeJustReleased(b.fireTrigger?.code) || !isVomitCodeHeld(b.fireTrigger?.code) || !b.fireTrigger?.code) {
                    // Released fire trigger while aiming -> launch charged barf ball!
                    const aimDx = effAim.x - char.position.x;
                    const aimDy = effAim.y - char.position.y;
                    const distToAim = Math.hypot(aimDx, aimDy);
                    const cancelDistance = b.cancelRadius ?? Math.max(1.0, (char.colliderRadius ?? 0.35) + 0.65);
                    if (allowProximityCancel && distToAim < cancelDistance) {
                      isVomitRequested = false;
                      clearVomitSizeCharge();
                      char.activeTrajectory = null;
                      (char as any).lastVomitTrajectory = null;
                      (char as any).isVomitCancelZone = false;
                    } else {
                      isVomitRequested = true;
                      (char as any).isChargingVomitSize = false;
                      (char as any).isVomitCancelZone = false;
                      claimSlot(b.fireTrigger, b.id, "vomit.fire", true);
                    }
                  } else if (hasAimBtn && !isAimGateHeldNow) {
                    cancelVomitAction(b.fireTrigger);
                  }
                } else {
                  clearVomitSizeCharge();
                  if (hasAimBtn && !isAimGateHeldNow) {
                    isVomitAiming = false;
                  }
                }
              } else {
                clearVomitSizeCharge();
                if (hasAimBtn && !isAimGateHeldNow) {
                  isVomitAiming = false;
                } else if ((!hasAimBtn || isAimGateHeldNow) && isSlotActive(b.fireTrigger, "down", true, b.id, "vomit.fire")) {
                  isVomitRequested = true;
                  claimSlot(b.fireTrigger, b.id, "vomit.fire", true);
                }
              }

              if (b.arcModulation && b.arcModulation.source !== "none" && isVomitAiming) {
                const isMouseDelta = b.arcModulation.source === "mouseDeltaY";
                if (!execCtx.gamepadStates && !execCtx.touchStates && isMouseDelta && b.arcModulation.autoCursorLock) {
                  activeRawDragThisFrame = true;
                  if (!input.isRawDragging) {
                    ModularBlockEvaluator.activeRawDragBlockId = b.id;
                    input.beginRawDrag((_dx, dy) => {
                      const sens = b.arcModulation?.sensitivity || 0.005;
                      const cur = this.getAccumulatorValue(b.id, 0.5);
                      const next = Math.max(0.0, Math.min(1.0, cur - dy * sens));
                      this.setAccumulatorValue(b.id, next);
                      char.savedArcRatio = next;
                      char.hasUserSetArcRatio = true;
                    });
                  }
                } else if (b.arcModulation.source === "mouseWheel") {
                  const rawDelta = input.aimLockRawDelta || input.arcModulationDeltaY || 0;
                  if (rawDelta !== 0) {
                    const sens = b.arcModulation.sensitivity || 0.05;
                    const cur = this.getAccumulatorValue(b.id, 0.5);
                    const next = Math.max(0.0, Math.min(1.0, cur + rawDelta * sens));
                    this.setAccumulatorValue(b.id, next);
                    char.savedArcRatio = next;
                    char.hasUserSetArcRatio = true;
                  }
                }
              }
              break;
            }

            case "quickOptimal": {
              if (isSlotActive(b.quickTrigger, "down", true, b.id, "vomit.fire")) {
                char.hasUserSetArcRatio = false;
                isVomitRequested = true;
                claimSlot(b.quickTrigger, b.id, "vomit.fire", true);
              }
              break;
            }

            case "quickWallClear": {
              if (isSlotActive(b.quickTrigger, "down", true, b.id, "vomit.fire") && execCtx.arena) {
                char.hasUserSetArcRatio = false;
                char.isVomitAiming = true;
                VomitCapability.updateTrajectoryPreview(char, execCtx.arena, effAim);
                isVomitRequested = true;
                claimSlot(b.quickTrigger, b.id, "vomit.fire", true);
              }
              break;
            }

            case "aimWallClear": {
              if (isSlotActive(b.aimTrigger, "hold", false, b.id, "vomit.aimWallClear")) {
                isVomitAiming = true;
                isAimingTrajectory = true;
                (char as any).isAimingVomitWallClear = true;
                claimSlot(b.aimTrigger, b.id, "vomit.aimWallClear", false);
              }

              if (isSlotAnyJustReleased(b.aimTrigger) && (char as any).isAimingVomitWallClear) {
                const aimDx = effAim.x - char.position.x;
                const aimDy = effAim.y - char.position.y;
                const distToAim = Math.hypot(aimDx, aimDy);
                const cancelDistance = b.cancelRadius ?? Math.max(1.0, (char.colliderRadius ?? 0.35) + 0.65);

                if (allowProximityCancel && distToAim < cancelDistance) {
                  isVomitRequested = false;
                  (char as any).isAimingVomitWallClear = false;
                  char.activeTrajectory = null;
                  (char as any).isVomitCancelZone = false;
                  claimSlot(b.aimTrigger, b.id, "vomit.cancel", false);
                } else {
                  isVomitRequested = true;
                  (char as any).isAimingVomitWallClear = false;
                  (char as any).isVomitCancelZone = false;
                  claimSlot(b.aimTrigger, b.id, "vomit.fire", true);
                }
              }
              break;
            }

            case "triggerPullForce": {
              const hasAimBtn = hasDistinctVomitAim(b.chargeTrigger);
              const isAimGateHeldNow = isVomitAimGateHeld(b.chargeTrigger);
              const triggerVal = getSlotAnalogValue(b.chargeTrigger);
              const margin = b.triggerMargin ?? 0.15;
              const isTouchingTrigger = triggerVal > 0.05;

              const requireAimGate = Boolean(b.chargeTrigger?.gateButtons?.length) || Boolean((char as any)._vomitHadAimGate);
              if (
                (char as any).isTriggerPullVomiting &&
                hasAimBtn &&
                requireAimGate &&
                !isAimGateHeldNow &&
                isTouchingTrigger
              ) {
                cancelVomitAction(b.chargeTrigger);
                break;
              }

              if (isTouchingTrigger && (!hasAimBtn || !requireAimGate || isAimGateHeldNow)) {
                isVomitAiming = true;
                isAimingTrajectory = true;
                (char as any).isTriggerPullVomiting = true;
                if (hasAimBtn && isAimGateHeldNow) {
                  (char as any)._vomitHadAimGate = true;
                }
                const forceFraction = triggerVal <= margin
                  ? 0.0
                  : Math.min(1.0, (triggerVal - margin) / (1.0 - margin));
                (char as any).triggerVomitPower = forceFraction;
                claimSlot(b.chargeTrigger, b.id, "vomit.triggerPull", false);
              }

              const isReleased =
                isVomitCodeJustReleased(b.chargeTrigger?.code) ||
                (!isTouchingTrigger && Boolean((char as any).isTriggerPullVomiting));
              if (isReleased && (char as any).isTriggerPullVomiting) {
                const aimDx = effAim.x - char.position.x;
                const aimDy = effAim.y - char.position.y;
                const distToAim = Math.hypot(aimDx, aimDy);
                const cancelDistance = b.cancelRadius ?? Math.max(1.0, (char.colliderRadius ?? 0.35) + 0.65);

                if (allowProximityCancel && distToAim < cancelDistance) {
                  isVomitRequested = false;
                  (char as any).isTriggerPullVomiting = false;
                  (char as any)._vomitHadAimGate = false;
                  (char as any).triggerVomitPower = 0;
                  char.activeTrajectory = null;
                  (char as any).isVomitCancelZone = false;
                  claimSlot(b.chargeTrigger, b.id, "vomit.cancel", false);
                } else {
                  isVomitRequested = true;
                  (char as any).isTriggerPullVomiting = false;
                  (char as any)._vomitHadAimGate = false;
                  (char as any).isVomitCancelZone = false;
                  claimSlot(b.chargeTrigger, b.id, "vomit.fire", true);
                }
              }
              break;
            }
          }
          break;
        }

        case "laser": {
          const b = block as LaserControlBlock;
          if (isVomitAiming || (char as any).isChargingVomit || isVomitRequested) {
            break;
          }
          if (isLaserAiming && b.aimTrigger?.code) {
            claimSlot(b.aimTrigger, b.id, "laser.aim");
          }

          if (isLaserFiring) {
            claimSlot(b.fireTrigger, b.id, "laser.fire", true);
          }

          // Power Level adjustment
          if (b.powerLevel?.source === "mouseWheel" && isLaserAiming) {
            const rawDelta = input.aimLockRawDelta || input.arcModulationDeltaY || 0;
            if (rawDelta !== 0) {
              const sens = b.powerLevel.sensitivity || 0.05;
              const cur = this.getAccumulatorValue(b.id, 0.5);
              const next = Math.max(0.1, Math.min(1.0, cur + rawDelta * sens));
              this.setAccumulatorValue(b.id, next);
              char.laserPowerFraction = next;
            }
          }
          break;
        }

        case "throw": {
          const b = block as ThrowControlBlock;
          if (isAutoBarfActive || isAutoBarfPreEval) {
            break;
          }
          if (!char.throwStyleMode) {
            char.throwStyleMode = b.defaultThrowStyle || "precise";
          } else if (execCtx.touchStates && !(char as any)._touchThrowStyleInitialized && b.defaultThrowStyle) {
            char.throwStyleMode = b.defaultThrowStyle;
          }
          if (execCtx.touchStates) {
            (char as any)._touchThrowStyleInitialized = true;
          }
          if (
            b.throwStyleToggleTrigger?.code &&
            isSlotActive(b.throwStyleToggleTrigger, "down", true, b.id, "throw.styleToggle")
          ) {
            char.throwStyleMode = char.throwStyleMode === "power" ? "precise" : "power";
            char.isPowerThrowCharging = false;
            char.powerThrowChargeStartTime = null;
            char.powerThrowChargeProgress = 0;
            char.throwChargeStartTime = null;
            char.throwChargeProgress = 0;
            claimSlot(b.throwStyleToggleTrigger, b.id, "throw.styleToggle", true);
          }
          if (
            isAutoBarfPreview &&
            (!char.heldObject || !isThrowSlotAimingNow || Boolean((char as any)._gamepadAutoBarfStandbyLatched))
          ) {
            break;
          }
          if (
            char.telekineticTarget &&
            !char.heldObject &&
            !char.grappledTarget &&
            (isTkRawAimLocked || exitedWhileAwaitingTkRecenter)
          ) {
            isAimingTrajectory = false;
            isThrow = false;
            char.isChargingThrow = false;
            char.isHoldingThrowRelease = false;
            char.isAimingWallClear = false;
            char.isTriggerPullThrowing = false;
            char.isPowerThrowCharging = false;
            char.powerThrowChargeStartTime = null;
            char.powerThrowChargeProgress = 0;
            char.powerThrowAimAngle = null;
            char.throwChargeStartTime = null;
            char.throwChargeProgress = 0;
            char.activeTrajectory = null;
            char.isThrowCancelZone = false;
            (char as any)._lockedThrowAimAngle = null;
            clearRawThrowStickState();
            break;
          }
          const isStickReleaseMode = Boolean(
            execCtx.gamepadStates &&
            effectiveAimMode === "rawVector" &&
            b.rawVectorReleaseTrigger === "stickRelease"
          );
          if (!isStickReleaseMode) {
            clearRawThrowStickState();
          }
          const throwModalConflict = [
            b.chargeTrigger,
            b.aimTrigger,
            b.fireTrigger,
            b.quickTrigger,
            b.throwOverrideTrigger,
          ].some((s) => slotConflictsWithActiveLaser(s) || slotConflictsWithActiveVomit(s));
          if (throwModalConflict) {
            char.isChargingThrow = false;
            char.isChargingShove = false;
            char.shoveChargeStartTime = null;
            char.shoveChargeProgress = 0;
            char.isAimingWallClear = false;
            char.isHoldingThrowRelease = false;
            char.isTriggerPullThrowing = false;
            char.isPowerThrowCharging = false;
            char.powerThrowChargeStartTime = null;
            char.powerThrowChargeProgress = 0;
            char.powerThrowAimAngle = null;
            char.throwChargeStartTime = null;
            char.throwChargeProgress = 0;
            if (!isVomitAiming && !isVomitRequested && !(char as any).isChargingVomit) {
              char.activeTrajectory = null;
            }
            (char as any)._throwRequiresFreshPress = true;
            (char as any)._lockedThrowAimAngle = null;
            clearRawThrowStickState();
            break;
          }
          const isTkControlSession = Boolean(
            char.telekineticTarget &&
            !char.heldObject &&
            !char.grappledTarget &&
            (isTkObjectControlNow || wasTkObjectControlActive || char.isTelekineticObjectControl)
          );
          if (char.telekineticTarget && !char.heldObject && !char.grappledTarget && isTkEnergyCutoff) {
            char.isChargingThrow = false;
            char.isAimingWallClear = false;
            char.isHoldingThrowRelease = false;
            char.isTriggerPullThrowing = false;
            char.isPowerThrowCharging = false;
            char.powerThrowChargeStartTime = null;
            char.powerThrowChargeProgress = 0;
            char.powerThrowAimAngle = null;
            char.throwChargeStartTime = null;
            char.throwChargeProgress = 0;
            char.activeTrajectory = null;
            char.isThrowCancelZone = false;
            clearRawThrowStickState();
            break;
          }
          if (!char.heldObject && !isTkControlSession) {
            if (char.telekineticTarget && !char.grappledTarget && !char.isTelekineticObjectControl) {
              clearRawThrowStickState();
              // Normal floating mode (Alt not held): direct quick fling on flingTrigger if pressed cleanly
              const pickupCode = (char as any)._pickupPressCode;
              if (pickupCode && !tokens.isDown(pickupCode) && !isButtonCodePhysicallyDown(pickupCode)) {
                (char as any)._pickupPressCode = null;
                (char as any)._throwRequiresFreshPress = false;
              }
              const isStillHoldingInitialPickup = Boolean(
                (char as any)._pickupPressCode &&
                (tokens.isDown((char as any)._pickupPressCode) || isButtonCodePhysicallyDown((char as any)._pickupPressCode))
              );
              const isTkGun = Boolean(char.telekineticTarget.gunModule && char.telekineticTarget.gunModule.enabled);
              const isOverrideActive = isTkGun && Boolean(
                isGunThrowOverrideHeldPreEval
              );
              if (isTkGun && !isOverrideActive) {
                break;
              }
              const flingTrigger = b.chargeTrigger ?? b.quickTrigger ?? b.fireTrigger ?? b.aimTrigger;
              if ((char as any)._throwRequiresFreshPress && !isStillHoldingInitialPickup && flingTrigger) {
                const isHeldNow = Boolean(
                  getSlotAnalogValue(flingTrigger) > 0.05 ||
                  isSlotActive(flingTrigger, "down", false, b.id, "check") ||
                  isSlotActive(flingTrigger, "hold", false, b.id, "check")
                );
                if (!isHeldNow) {
                  (char as any)._throwRequiresFreshPress = false;
                }
              }
              if (!isStillHoldingInitialPickup && !(char as any)._throwRequiresFreshPress && flingTrigger) {
                if (isSlotActive(flingTrigger, "down", true, b.id, "throw.tkFling")) {
                  isThrow = true;
                  claimSlot(flingTrigger, b.id, "throw.tkFling", true);
                }
              }
              break;
            }
            if (!char.isTelekineticObjectControl && char.grappledTarget) {
              const shoveTrigger = b.chargeTrigger ?? b.quickTrigger ?? b.aimTrigger ?? b.fireTrigger;
              const pickupCode = (char as any)._pickupPressCode;
              if (pickupCode && !tokens.isDown(pickupCode) && !isButtonCodePhysicallyDown(pickupCode)) {
                (char as any)._pickupPressCode = null;
                (char as any)._throwRequiresFreshPress = false;
              }
              const isStillHoldingInitialPickup = Boolean(
                (char as any)._pickupPressCode &&
                (tokens.isDown((char as any)._pickupPressCode) || isButtonCodePhysicallyDown((char as any)._pickupPressCode))
              );

              if ((char as any)._throwRequiresFreshPress && !isStillHoldingInitialPickup) {
                const isHeldNow = Boolean(
                  shoveTrigger &&
                  (getSlotAnalogValue(shoveTrigger) > 0.05 ||
                    isSlotActive(shoveTrigger, "down", false, b.id, "check") ||
                    isSlotActive(shoveTrigger, "hold", false, b.id, "check"))
                );
                if (!isHeldNow) {
                  (char as any)._throwRequiresFreshPress = false;
                }
              }

              // Allow explicit cancel button while charging shove
              const touchShoveWid = execCtx.touchStates
                ? (getTouchWidgetId(b.touchAimVectorCode) || getTouchWidgetId(shoveTrigger?.code))
                : null;
              const touchShoveInCancelZone = Boolean(
                touchShoveWid && execCtx.touchStates?.isWidgetInCancelZone(touchShoveWid)
              );
              const touchShoveWasCanceledRelease = Boolean(
                execCtx.touchStates &&
                touchShoveWid &&
                !execCtx.touchStates.isWidgetTouching(touchShoveWid) &&
                char.isThrowCancelZone
              );
              if (
                !touchShoveInCancelZone &&
                char.isChargingShove &&
                b.cancelTrigger &&
                isSlotActive(b.cancelTrigger, "down", true, b.id, "throw.cancelButton")
              ) {
                char.isChargingShove = false;
                char.shoveChargeStartTime = null;
                char.shoveChargeProgress = 0;
                char.isThrowCancelZone = false;
                (char as any)._throwRequiresFreshPress = true;
                (char as any)._lockedThrowAimAngle = null;
                (char as any)._touchShoveAimActive = false;
                (char as any)._touchLastShoveAimAngle = null;
                clearRawThrowStickState();
                claimSlot(b.cancelTrigger, b.id, "throw.cancelButton", true);
              } else if (!isStillHoldingInitialPickup && !(char as any)._throwRequiresFreshPress && shoveTrigger) {
                const effAim = getEffectiveAimPos();
                const aimDx = effAim.x - char.position.x;
                const aimDy = effAim.y - char.position.y;
                const distToAim = Math.hypot(aimDx, aimDy);
                const cancelDistance = b.cancelRadius ?? Math.max(1.0, (char.colliderRadius ?? 0.35) + 0.65);

                const isHoldingShove =
                  isSlotActive(shoveTrigger, "hold", false, b.id, "throw.shoveCharge") ||
                  isSlotActive(shoveTrigger, "down", false, b.id, "throw.shoveCharge") ||
                  getSlotAnalogValue(shoveTrigger) > 0.15;

                const target = char.grappledTarget;
                const targetDx = effAim.x - target.position.x;
                const targetDy = effAim.y - target.position.y;
                const distToTargetAim = Math.hypot(targetDx, targetDy);
                let shoveAngle = distToTargetAim > 0.05
                  ? Math.atan2(targetDy, targetDx)
                  : (distToAim > 0.05 ? Math.atan2(aimDy, aimDx) : (char.shoveAimAngle ?? char.facingAngle));
                const isRawVectorShoveNow = Boolean(
                  execCtx.gamepadStates &&
                  effectiveAimMode === "rawVector" &&
                  !isSteerCursorActive &&
                  !char.isSteeringCursor
                );
                const isTouchShoveNow = Boolean(execCtx.touchStates && touchShoveWid);
                if (isRawVectorShoveNow) {
                  const gpRsShove = (execCtx.gamepadStates as any)?.rightStick ?? execCtx.getGamepadAxis(execCtx.gamepadStates!.slotIndex, "RightStick");
                  const lockedShoveAngle = getLockedThrowAimAngle();
                  if (gpRsShove && Math.hypot(gpRsShove.x, gpRsShove.y) > 0.12) {
                    shoveAngle = Math.atan2(gpRsShove.y, gpRsShove.x);
                    if (isRawThrowLockMode && (isHoldingShove || char.isChargingShove)) {
                      (char as any)._lockedThrowAimAngle = shoveAngle;
                    }
                  } else if (rawAimProj.deflected) {
                    shoveAngle = Math.atan2(rawAimProj.dirY, rawAimProj.dirX);
                    if (isRawThrowLockMode && (isHoldingShove || char.isChargingShove)) {
                      (char as any)._lockedThrowAimAngle = shoveAngle;
                    }
                  } else if (lockedShoveAngle !== null) {
                    shoveAngle = lockedShoveAngle;
                  } else {
                    shoveAngle = getDragWalkAngle();
                  }
                } else if (isTouchShoveNow && execCtx.touchStates && touchShoveWid && !touchShoveInCancelZone && !touchShoveWasCanceledRelease) {
                  if (execCtx.touchStates.isWidgetDragging(touchShoveWid)) {
                    const tVec = getTouchVector(b.touchAimVectorCode);
                    const tMag = Math.hypot(tVec.x, tVec.y);
                    if (tMag > 0.01) {
                      shoveAngle = Math.atan2(tVec.y, tVec.x);
                      (char as any)._touchLastShoveAimAngle = shoveAngle;
                    } else if ((char as any)._touchLastShoveAimAngle != null) {
                      shoveAngle = (char as any)._touchLastShoveAimAngle;
                    }
                  } else if (execCtx.touchStates.isWidgetCenterHold(touchShoveWid)) {
                    shoveAngle = char.lastMovementInputAngle ?? char.facingAngle ?? 0;
                    (char as any)._touchLastShoveAimAngle = shoveAngle;
                  } else if (char.isChargingShove) {
                    const relVec = getTouchVector(b.touchAimVectorCode);
                    if (Math.hypot(relVec.x, relVec.y) > 0.01) {
                      shoveAngle = Math.atan2(relVec.y, relVec.x);
                    } else {
                      shoveAngle = (char as any)._touchLastShoveAimAngle ?? char.shoveAimAngle ?? char.facingAngle ?? 0;
                    }
                  }
                  if (isHoldingShove || char.isChargingShove) {
                    targetAimPos.x = char.position.x + Math.cos(shoveAngle) * 6.5;
                    targetAimPos.y = char.position.y + Math.sin(shoveAngle) * 6.5;
                  }
                }
                const allowShoveProxCancel = Boolean(b.enableProximityCancel && !isRawVectorShoveNow && !isTouchShoveNow);

                if (touchShoveInCancelZone) {
                  char.isThrowCancelZone = true;
                  char.activeTrajectory = null;
                  (char as any)._touchShoveAimActive = true;
                } else if (touchShoveWasCanceledRelease) {
                  char.isChargingShove = false;
                  char.shoveChargeStartTime = null;
                  char.shoveChargeProgress = 0;
                  char.shoveAimAngle = undefined;
                  char.isThrowCancelZone = false;
                  char.activeTrajectory = null;
                  (char as any)._lockedThrowAimAngle = null;
                  (char as any)._touchShoveAimActive = false;
                  (char as any)._touchLastShoveAimAngle = null;
                } else if (isStickReleaseMode) {
                  if (isHoldingShove) {
                    char.isChargingShove = true;
                    claimSlot(shoveTrigger, b.id, "throw.shoveCharge", false);
                    if (rawAimProj.deflected) {
                      if (!char.shoveChargeStartTime) {
                        char.shoveChargeStartTime = now;
                      }
                      char.shoveChargeProgress = Math.min(1.0, Math.max(0.0, (now - char.shoveChargeStartTime) / 700));
                      char.shoveAimAngle = shoveAngle;
                      char.isThrowCancelZone = Boolean(allowShoveProxCancel && distToAim < cancelDistance);
                      if (distToAim > 0.05) {
                        char.facingAngle = Math.atan2(aimDy, aimDx);
                      }
                      recordRawThrowStickSample();
                    } else if ((char as any)._rawThrowStickDeflected) {
                      const releasePos = resolveRawThrowReleaseAimPos();
                      if (releasePos) {
                        const rAimDx = releasePos.x - char.position.x;
                        const rAimDy = releasePos.y - char.position.y;
                        const rDistToAim = Math.hypot(rAimDx, rAimDy);
                        const rTgtDx = releasePos.x - target.position.x;
                        const rTgtDy = releasePos.y - target.position.y;
                        const rTgtDist = Math.hypot(rTgtDx, rTgtDy);
                        const rShoveAngle = rTgtDist > 0.05
                          ? Math.atan2(rTgtDy, rTgtDx)
                          : (rDistToAim > 0.05 ? Math.atan2(rAimDy, rAimDx) : (char.shoveAimAngle ?? char.facingAngle));
                        if (allowShoveProxCancel && rDistToAim < cancelDistance) {
                          char.isChargingShove = false;
                          char.shoveChargeStartTime = null;
                          char.shoveChargeProgress = 0;
                          char.shoveAimAngle = undefined;
                          char.isThrowCancelZone = false;
                          char.activeTrajectory = null;
                          (char as any)._lockedThrowAimAngle = null;
                        } else {
                          const finalCharge = char.shoveChargeStartTime
                            ? Math.min(1.0, Math.max(0.0, (now - char.shoveChargeStartTime) / 700))
                            : char.shoveChargeProgress;
                          if (rDistToAim > 0.05) {
                            char.facingAngle = Math.atan2(rAimDy, rAimDx);
                          }
                          if (GrappleCapability.executeShove(char, rShoveAngle, finalCharge)) {
                            (char as any)._lastThrowRecoilTime = performance.now();
                            shoveExecuted = { targetId: target.id, angle: rShoveAngle, charge: finalCharge };
                          }
                          char.isChargingShove = false;
                          char.shoveChargeStartTime = null;
                          char.shoveChargeProgress = 0;
                          char.shoveAimAngle = undefined;
                          char.isThrowCancelZone = false;
                          char.activeTrajectory = null;
                          (char as any)._lockedThrowAimAngle = null;
                          (char as any)._throwRequiresFreshPress = true;
                          (char as any)._isConsumeToggledOn = false;
                          (char as any)._toggledConsumeItemId = null;
                        }
                      }
                      clearRawThrowStickState();
                    } else {
                      char.shoveChargeStartTime = null;
                      char.shoveChargeProgress = 0;
                      char.isThrowCancelZone = false;
                    }
                  } else {
                    char.isChargingShove = false;
                    char.shoveChargeStartTime = null;
                    char.shoveChargeProgress = 0;
                    char.shoveAimAngle = undefined;
                    char.isThrowCancelZone = false;
                    (char as any)._lockedThrowAimAngle = null;
                    clearRawThrowStickState();
                  }
                } else if (isHoldingShove) {
                  char.isChargingShove = true;
                  char.shoveAimAngle = shoveAngle;
                  (char as any)._touchShoveAimActive = isTouchShoveNow;
                  if (!char.shoveChargeStartTime) {
                    char.shoveChargeStartTime = now;
                  }
                  const chargeDurationMs = 700;
                  char.shoveChargeProgress = Math.min(
                    1.0,
                    Math.max(0.0, (now - char.shoveChargeStartTime) / chargeDurationMs)
                  );
                  char.isThrowCancelZone = Boolean(allowShoveProxCancel && distToAim < cancelDistance);
                  if (isRawVectorShoveNow || isTouchShoveNow) {
                    char.facingAngle = shoveAngle;
                  } else if (distToAim > 0.05) {
                    char.facingAngle = Math.atan2(aimDy, aimDx);
                  }
                  claimSlot(shoveTrigger, b.id, "throw.shoveCharge", false);
                } else if (char.isChargingShove) {
                  if (allowShoveProxCancel && distToAim < cancelDistance) {
                    char.isChargingShove = false;
                    char.shoveChargeStartTime = null;
                    char.shoveChargeProgress = 0;
                    char.shoveAimAngle = undefined;
                    char.isThrowCancelZone = false;
                    char.activeTrajectory = null;
                    (char as any)._lockedThrowAimAngle = null;
                    (char as any)._touchShoveAimActive = false;
                    (char as any)._touchLastShoveAimAngle = null;
                    claimSlot(shoveTrigger, b.id, "throw.shoveCancel", false);
                  } else {
                    const finalCharge = char.shoveChargeStartTime
                      ? Math.min(1.0, Math.max(0.0, (now - char.shoveChargeStartTime) / 700))
                      : char.shoveChargeProgress;
                    if (GrappleCapability.executeShove(char, shoveAngle, finalCharge)) {
                      (char as any)._lastThrowRecoilTime = performance.now();
                      shoveExecuted = { targetId: target.id, angle: shoveAngle, charge: finalCharge };
                    }
                    char.isChargingShove = false;
                    char.shoveChargeStartTime = null;
                    char.shoveChargeProgress = 0;
                    char.shoveAimAngle = undefined;
                    char.isThrowCancelZone = false;
                    char.activeTrajectory = null;
                    (char as any)._lockedThrowAimAngle = null;
                    (char as any)._touchShoveAimActive = false;
                    (char as any)._touchLastShoveAimAngle = null;
                    claimSlot(shoveTrigger, b.id, "throw.shove", true);
                    (char as any)._isConsumeToggledOn = false;
                    (char as any)._toggledConsumeItemId = null;
                  }
                } else {
                  char.isChargingShove = false;
                  char.shoveChargeStartTime = null;
                  char.shoveChargeProgress = 0;
                  char.shoveAimAngle = undefined;
                  (char as any)._lockedThrowAimAngle = null;
                  (char as any)._touchShoveAimActive = false;
                  (char as any)._touchLastShoveAimAngle = null;
                }
              }
            } else {
              char.isChargingShove = false;
              char.shoveChargeStartTime = null;
              char.shoveChargeProgress = 0;
              char.shoveAimAngle = undefined;
              (char as any)._lockedThrowAimAngle = null;
              (char as any)._touchShoveAimActive = false;
              (char as any)._touchLastShoveAimAngle = null;
              clearRawThrowStickState();
            }
            char.isChargingThrow = false;
            char.isAimingWallClear = false;
            char.isHoldingThrowRelease = false;
            char.isTriggerPullThrowing = false;
            char.isPowerThrowCharging = false;
            char.powerThrowChargeStartTime = null;
            char.powerThrowChargeProgress = 0;
            char.powerThrowAimAngle = null;
            char.throwChargeStartTime = null;
            char.throwChargeProgress = 0;
            if (!char.isChargingShove && !isVomitAiming && !isVomitRequested && !(char as any).isChargingVomit && !(char as any).isHoldingVomitRelease) {
              char.activeTrajectory = null;
            }
            break;
          }

          char.isChargingShove = false;
          char.shoveChargeStartTime = null;
          char.shoveChargeProgress = 0;
          (char as any)._touchShoveAimActive = false;
          (char as any)._touchLastShoveAimAngle = null;

          // Origin for throw proximity cancel checks (character hand vs floating telekinetic object)
          const throwOriginObj = (char.telekineticTarget && isTkControlSession)
            ? char.telekineticTarget
            : char;

          // Gun Wielding: If holding (or telekinetically controlling) a gun, check if throw override trigger is active.
          // If not active, show gun aiming reticle and suppress physical throwing.
          const controlledGunTarget = char.heldObject || (isTkControlSession ? char.telekineticTarget : null);
          const isHoldingGun = Boolean(controlledGunTarget?.gunModule && controlledGunTarget.gunModule.enabled);
          const isThrowOverrideActive = isHoldingGun && (isGunThrowOverrideHeldPreEval || isTouchDedicatedThrowStick);

          if (isHoldingGun && !isThrowOverrideActive) {
            // Still clear pickup / fresh-press lockouts once the throw trigger is released
            // so subsequent throw-override holds do not remain permanently locked out.
          }

          // If the button pressed to pick up or swap this item is STILL held down or releasing,
          // throw charging/aiming is strictly locked out until that button is fully released!
          let throwLockout = false;
          const pickupCode = (char as any)._pickupPressCode;
          if (!isTkControlSession && pickupCode) {
            const isDown = tokens.isDown(pickupCode);
            let analogVal = 0;
            if (pickupCode.startsWith("Gamepad")) {
              const btn = ControlSchemaArbiter.parseGamepadButtonCode(pickupCode);
              if (btn >= 0) {
                if (execCtx.gamepadStates?.getValue) {
                  analogVal = execCtx.gamepadStates.getValue(btn);
                } else if (execCtx.getGamepadButtonValue) {
                  analogVal = execCtx.getGamepadButtonValue(execCtx.gamepadStates?.slotIndex ?? 0, btn);
                }
              }
            }

            if (isDown || analogVal > 0.05) {
              throwLockout = true;
              (char as any)._throwRequiresFreshPress = true;
            } else {
              // Physical release detected: clear the pickup lockout and require fresh press
              (char as any)._pickupPressCode = null;
              (char as any)._throwRequiresFreshPress = true;
              throwLockout = true;
            }
          }

          if (!throwLockout && (char as any)._throwRequiresFreshPress) {
            const getThrowModeFreshPressSlots = (): (BlockInputSlot | undefined)[] => {
              switch (b.mode) {
                case "quickOptimal":
                case "quickWallClear":
                  return [b.quickTrigger];
                case "aimWallClear":
                  return [b.aimTrigger];
                case "aimAndFire":
                  return [b.fireTrigger];
                case "triggerPullForce":
                case "chargeAndRelease":
                case "holdAndRelease":
                default:
                  return [b.chargeTrigger];
              }
            };
            const slotsToCheck = getThrowModeFreshPressSlots().filter((slot): slot is BlockInputSlot => {
              if (!slot?.code) return false;
              if (
                isHoldingGun &&
                isThrowOverrideActive &&
                b.throwOverrideTrigger?.code &&
                slot.code === b.throwOverrideTrigger.code &&
                b.mode !== "aimWallClear"
              ) {
                return false;
              }
              return true;
            });
            const anyHeld = slotsToCheck.some((slot) => {
              const triggerVal = getSlotAnalogValue(slot);
              const isDown = isSlotActive(slot, "down", false, b.id, "check");
              const isHold = isSlotActive(slot, "hold", false, b.id, "check");
              return triggerVal > 0.05 || isDown || isHold;
            });
            if (anyHeld) {
              throwLockout = true;
            } else {
              (char as any)._throwRequiresFreshPress = false;
            }
          }

          if ((isHoldingGun && !isThrowOverrideActive) || throwLockout) {
            isAimingTrajectory = false;
            char.isAimingTrajectory = false;
            char.isChargingThrow = false;
            char.isAimingWallClear = false;
            char.isHoldingThrowRelease = false;
            char.isTriggerPullThrowing = false;
            char.isPowerThrowCharging = false;
            char.powerThrowChargeStartTime = null;
            char.powerThrowChargeProgress = 0;
            char.triggerThrowPower = 0;
            char.throwChargeStartTime = null;
            char.throwChargeProgress = 0;
            if (!isVomitAiming && !isVomitRequested && !(char as any).isChargingVomit && !(char as any).isHoldingVomitRelease) {
              char.activeTrajectory = null;
            }
            clearRawThrowStickState();
            break;
          }

          // Check if player pressed the cancel throw button while aiming/charging trajectory
          const isAimingOrCharging = Boolean(
            char.isChargingThrow ||
            char.isHoldingThrowRelease ||
            char.isAimingWallClear ||
            char.isTriggerPullThrowing ||
            char.isPowerThrowCharging ||
            char.isAimingTrajectory ||
            char.activeTrajectory !== null ||
            (b.mode === "chargeAndRelease" && isSlotActive(b.chargeTrigger, "hold", false, b.id, "check")) ||
            (b.mode === "holdAndRelease" && isSlotActive(b.chargeTrigger, "hold", false, b.id, "check")) ||
            (b.mode === "aimAndFire" && isSlotActive(b.aimTrigger, "hold", false, b.id, "check")) ||
            (b.mode === "aimWallClear" && isSlotActive(b.aimTrigger, "hold", false, b.id, "check")) ||
            (b.mode === "triggerPullForce" && getSlotAnalogValue(b.chargeTrigger) > 0.05)
          );

          const isSameBtnAsInitialLatchHold = Boolean(
            isHoldingGun &&
            b.latchThrowOverride &&
            b.throwOverrideTrigger?.code &&
            b.cancelTrigger?.code === b.throwOverrideTrigger.code &&
            !(char as any)._gunThrowOvHadReleaseSinceLatch
          );

          if (!isSameBtnAsInitialLatchHold && isAimingOrCharging && b.cancelTrigger && isSlotActive(b.cancelTrigger, "down", true, b.id, "throw.cancelButton")) {
            isThrow = false;
            isAimingTrajectory = false;
            char.isAimingTrajectory = false;
            char.isChargingThrow = false;
            char.isHoldingThrowRelease = false;
            char.isAimingWallClear = false;
            char.isTriggerPullThrowing = false;
            char.isPowerThrowCharging = false;
            char.powerThrowChargeStartTime = null;
            char.powerThrowChargeProgress = 0;
            char.triggerThrowPower = 0;
            char.throwChargeStartTime = null;
            char.throwChargeProgress = 0;
            char.activeTrajectory = null;
            char.isThrowCancelZone = false;
            (char as any)._throwRequiresFreshPress = true;
            (char as any)._fireRequiresFreshPress = true;
            (char as any)._gunThrowOverrideLatched = false;
            (char as any)._gunThrowOvHadReleaseSinceLatch = false;
            (char as any)._gunThrowOverrideRequiresFreshPress = Boolean(isHoldingGun);
            (char as any)._pendingReleaseDropCode = null;
            if (b.cancelTrigger.code) {
              (char as any)._suppressThrowCancelKeyUntilReleaseCode = b.cancelTrigger.code;
              if (isHoldingGun && isRawGunThrowOverrideDown && throwOvCodePreEval) {
                (char as any)._suppressDropUntilReleaseCode = throwOvCodePreEval;
              } else {
                (char as any)._suppressDropUntilReleaseCode = b.cancelTrigger.code;
              }
            }
            clearRawThrowStickState();
            (char as any)._lockedThrowAimAngle = null;
            claimSlot(b.cancelTrigger, b.id, "throw.cancelButton", true);
            break;
          }

          const effAim = getEffectiveAimPos();

          // Power Throw style: perfectly horizontal (vz = 0) with Max Force or Charge Up to Max Force
          if (char.throwStyleMode === "power") {
            const powerSlot = b.chargeTrigger?.code
              ? b.chargeTrigger
              : (b.fireTrigger?.code ? b.fireTrigger : (b.quickTrigger?.code ? b.quickTrigger : b.aimTrigger));
            const isPowerHeld = Boolean(
              powerSlot?.code && (
                isSlotActive(powerSlot, "hold", false, b.id, "throw.power") ||
                isSlotActive(powerSlot, "down", false, b.id, "throw.power") ||
                getSlotAnalogValue(powerSlot) > 0.15
              )
            );
            const wasPowerAiming = Boolean(char.isPowerThrowCharging || char.isHoldingThrowRelease);
            const pMode = b.powerThrowMode ?? "maxForce";
            const touchPowerWid = execCtx.touchStates
              ? (getTouchWidgetId(b.touchAimVectorCode) || getTouchWidgetId(powerSlot?.code))
              : null;
            const touchPowerInCancelZone = Boolean(
              touchPowerWid && execCtx.touchStates?.isWidgetInCancelZone(touchPowerWid)
            );
            const touchPowerWasCanceledRelease = Boolean(
              execCtx.touchStates &&
              touchPowerWid &&
              !execCtx.touchStates.isWidgetTouching(touchPowerWid) &&
              char.isThrowCancelZone
            );

            if (execCtx.touchStates && touchPowerWid) {
              if (!touchPowerInCancelZone && !touchPowerWasCanceledRelease) {
                if (execCtx.touchStates.isWidgetDragging(touchPowerWid)) {
                  const tVec = getTouchVector(b.touchAimVectorCode);
                  if (Math.hypot(tVec.x, tVec.y) > 0.01) {
                    const ang = Math.atan2(tVec.y, tVec.x);
                    char.powerThrowAimAngle = ang;
                    (char as any)._touchLastPowerThrowAimAngle = ang;
                    char.facingAngle = ang;
                    targetAimPos.x = char.position.x + Math.cos(ang) * 6.5;
                    targetAimPos.y = char.position.y + Math.sin(ang) * 6.5;
                  }
                } else if (execCtx.touchStates.isWidgetCenterHold(touchPowerWid)) {
                  const ang = char.lastMovementInputAngle ?? char.facingAngle ?? 0;
                  char.powerThrowAimAngle = ang;
                  (char as any)._touchLastPowerThrowAimAngle = ang;
                  char.facingAngle = ang;
                  targetAimPos.x = char.position.x + Math.cos(ang) * 6.5;
                  targetAimPos.y = char.position.y + Math.sin(ang) * 6.5;
                } else if (wasPowerAiming) {
                  const relVec = getTouchVector(b.touchAimVectorCode);
                  const ang = Math.hypot(relVec.x, relVec.y) > 0.01
                    ? Math.atan2(relVec.y, relVec.x)
                    : ((char as any)._touchLastPowerThrowAimAngle ?? char.powerThrowAimAngle ?? char.facingAngle ?? 0);
                  char.powerThrowAimAngle = ang;
                  char.facingAngle = ang;
                  targetAimPos.x = char.position.x + Math.cos(ang) * 6.5;
                  targetAimPos.y = char.position.y + Math.sin(ang) * 6.5;
                }
              }
            } else if (execCtx.gamepadStates && effectiveAimMode === "rawVector" && !isSteerCursorActive && !char.isSteeringCursor) {
              // Raw Vector mode: read right stick directly for instantaneous direction changes (zero cursor slew)
              const gpRs = (execCtx.gamepadStates as any)?.rightStick ?? execCtx.getGamepadAxis(execCtx.gamepadStates.slotIndex, "RightStick");
              const rsMag = gpRs ? Math.hypot(gpRs.x, gpRs.y) : 0;
              const lockedAngle = getLockedThrowAimAngle();
              if (rsMag > 0.12 && gpRs) {
                const ang = Math.atan2(gpRs.y, gpRs.x);
                char.powerThrowAimAngle = ang;
                if (isRawThrowLockMode) {
                  (char as any)._lockedThrowAimAngle = ang;
                }
              } else if (rawAimProj.deflected) {
                const ang = Math.atan2(rawAimProj.dirY, rawAimProj.dirX);
                char.powerThrowAimAngle = ang;
                if (isRawThrowLockMode) {
                  (char as any)._lockedThrowAimAngle = ang;
                }
              } else if (lockedAngle !== null) {
                char.powerThrowAimAngle = lockedAngle;
              } else {
                const gpLs = (execCtx.gamepadStates as any)?.leftStick ?? execCtx.getGamepadAxis(execCtx.gamepadStates.slotIndex, "LeftStick");
                const lsMag = gpLs ? Math.hypot(gpLs.x, gpLs.y) : 0;
                if (lsMag > 0.2 && gpLs) {
                  char.powerThrowAimAngle = Math.atan2(gpLs.y, gpLs.x);
                } else {
                  char.powerThrowAimAngle = char.facingAngle ?? 0;
                }
              }
            } else {
              const adx = effAim.x - throwOriginObj.position.x;
              const ady = effAim.y - throwOriginObj.position.y;
              char.powerThrowAimAngle = Math.hypot(adx, ady) > 0.05
                ? Math.atan2(ady, adx)
                : (char.facingAngle ?? 0);
            }

            if (touchPowerInCancelZone) {
              char.isThrowCancelZone = true;
              char.activeTrajectory = null;
              isAimingTrajectory = false;
            } else if (touchPowerWasCanceledRelease) {
              isThrow = false;
              char.isPowerThrowCharging = false;
              char.isHoldingThrowRelease = false;
              char.powerThrowChargeStartTime = null;
              char.powerThrowChargeProgress = 0;
              char.activeTrajectory = null;
              char.isThrowCancelZone = false;
              (char as any)._touchLastPowerThrowAimAngle = null;
            } else if (isPowerHeld && powerSlot) {
              isAimingTrajectory = true;
              char.isThrowCancelZone = false;
              char.isChargingThrow = false;
              char.isAimingWallClear = false;
              char.isTriggerPullThrowing = false;
              if (pMode === "chargeToMax") {
                if (!char.isPowerThrowCharging || !char.powerThrowChargeStartTime) {
                  char.powerThrowChargeStartTime = now;
                  char.powerThrowChargeProgress = 0;
                }
                char.isPowerThrowCharging = true;
                char.isHoldingThrowRelease = false;
              } else {
                char.isPowerThrowCharging = false;
                char.powerThrowChargeStartTime = null;
                char.powerThrowChargeProgress = 1.0;
                char.isHoldingThrowRelease = true;
              }
              claimSlot(powerSlot, b.id, "throw.power", false);
            } else if (wasPowerAiming && powerSlot) {
              isThrow = true;
              char.isThrowCancelZone = false;
              char.isPowerThrowCharging = false;
              char.isHoldingThrowRelease = false;
              char.powerThrowChargeStartTime = null;
              (char as any)._touchLastPowerThrowAimAngle = null;
              (char as any)._isConsumeToggledOn = false;
              (char as any)._toggledConsumeItemId = null;
              claimSlot(powerSlot, b.id, "throw.powerFire", true);
            } else {
              char.isPowerThrowCharging = false;
              char.isHoldingThrowRelease = false;
              char.powerThrowChargeStartTime = null;
              char.powerThrowChargeProgress = 0;
              (char as any)._touchLastPowerThrowAimAngle = null;
            }
            break;
          } else {
            char.isPowerThrowCharging = false;
            char.powerThrowChargeStartTime = null;
            char.powerThrowChargeProgress = 0;
            char.powerThrowAimAngle = null;
          }

          // Allow trajectory arc modulation with mouse wheel / raw drag while in telekinetic object control
          if (!isHoldingGun && char.telekineticTarget && char.isTelekineticObjectControl && b.arcModulation?.source === "mouseWheel") {
            const rawDelta = input.aimLockRawDelta || input.arcModulationDeltaY || 0;
            if (rawDelta !== 0) {
              const sens = b.arcModulation.sensitivity || 0.05;
              const cur = this.getAccumulatorValue(b.id, 0.5);
              const next = Math.max(0.0, Math.min(1.0, cur + rawDelta * sens));
              this.setAccumulatorValue(b.id, next);
              if (char.throwModule) {
                char.throwModule.savedArcRatio = next;
                char.throwModule.hasUserSetArcRatio = true;
              }
              char.savedArcRatio = next;
              char.hasUserSetArcRatio = true;
            }
          }

          const clearAllStagedThrowState = () => {
            isThrow = false;
            isAimingTrajectory = false;
            char.isChargingThrow = false;
            char.isHoldingThrowRelease = false;
            char.isAimingWallClear = false;
            char.isTriggerPullThrowing = false;
            char.isPowerThrowCharging = false;
            char.powerThrowChargeStartTime = null;
            char.powerThrowChargeProgress = 0;
            char.triggerThrowPower = 0;
            char.throwChargeStartTime = null;
            char.throwChargeProgress = 0;
            char.activeTrajectory = null;
            char.isThrowCancelZone = false;
            (char as any)._lockedThrowAimAngle = null;
            clearRawThrowStickState();
          };

          const launchAtStickReleasePos = (releasePos: { x: number; y: number } | null) => {
            if (!releasePos) {
              clearAllStagedThrowState();
              return;
            }
            const aimDx = releasePos.x - throwOriginObj.position.x;
            const aimDy = releasePos.y - throwOriginObj.position.y;
            const distToAim = Math.hypot(aimDx, aimDy);
            const cancelDistance = isTkControlSession
              ? Math.max(0.55, (throwOriginObj.colliderRadius ?? 0.25) + 0.3)
              : (b.cancelRadius ?? Math.max(1.0, (throwOriginObj.colliderRadius ?? 0.35) + 0.65));

            if (b.enableProximityCancel && distToAim < cancelDistance) {
              clearAllStagedThrowState();
              return;
            }

            stickReleaseThrowAimState.pos = { x: releasePos.x, y: releasePos.y };
            if (distToAim > 0.05) {
              char.facingAngle = Math.atan2(aimDy, aimDx);
              char.lastThrowAimAngle = char.facingAngle;
            }
            if (execCtx.arena) {
              const prevTkCtrl = char.isTelekineticObjectControl;
              if (isTkControlSession) {
                char.isTelekineticObjectControl = true;
              }
              ThrowCapability.updateTrajectoryPreview(
                char,
                true,
                stickReleaseThrowAimState.pos,
                true,
                false,
                execCtx.arena,
                execCtx.arena.entities
              );
              char.isTelekineticObjectControl = prevTkCtrl;
            }
            isThrow = true;
            isAimingTrajectory = false;
            char.isChargingThrow = false;
            char.isHoldingThrowRelease = false;
            char.isAimingWallClear = false;
            char.isTriggerPullThrowing = false;
            char.throwChargeStartTime = null;
            char.isThrowCancelZone = false;
            (char as any)._throwRequiresFreshPress = true;
            clearRawThrowStickState();
          };

          switch (b.mode) {
            case "chargeAndRelease": {
              const isChargingTkControl = Boolean(
                isTkObjectControlNow &&
                char.telekineticTarget &&
                !char.heldObject &&
                !char.grappledTarget
              );
              const isStageHeld = isChargingTkControl || isSlotActive(b.chargeTrigger, "hold", false, b.id, "throw.chargeBow");
              if (isStickReleaseMode) {
                if (isStageHeld) {
                  isAimingTrajectory = true;
                  char.isChargingThrow = true;
                  claimSlot(b.chargeTrigger, b.id, "throw.chargeBow", false);
                  if (rawAimProj.deflected) {
                    if (!char.throwChargeStartTime) {
                      char.throwChargeStartTime = now;
                    }
                    recordRawThrowStickSample();
                  } else if ((char as any)._rawThrowStickDeflected) {
                    launchAtStickReleasePos(resolveRawThrowReleaseAimPos());
                  } else {
                    char.throwChargeStartTime = null;
                    char.throwChargeProgress = 0;
                  }
                } else {
                  clearAllStagedThrowState();
                }
                break;
              }

              if (isStageHeld) {
                isAimingTrajectory = true;
                char.isChargingThrow = true;
                if (!char.throwChargeStartTime) {
                  char.throwChargeStartTime = now;
                }
                claimSlot(b.chargeTrigger, b.id, "throw.chargeBow", false);
              }

              // Auto-release fire on button / gate release (or when exiting Telekinetic Object Control Mode on throwable)
              const releasedTkThrow = Boolean(
                wasTkObjectControlActive &&
                !isTkObjectControlNow &&
                char.telekineticTarget &&
                !char.heldObject &&
                !char.grappledTarget
              );
              if ((releasedTkThrow || isSlotAnyJustReleased(b.chargeTrigger)) && char.isChargingThrow) {
                const aimDx = effAim.x - throwOriginObj.position.x;
                const aimDy = effAim.y - throwOriginObj.position.y;
                const distToAim = Math.hypot(aimDx, aimDy);
                const cancelDistance = isTkControlSession
                  ? Math.max(0.55, (throwOriginObj.colliderRadius ?? 0.25) + 0.3)
                  : (b.cancelRadius ?? Math.max(1.0, (throwOriginObj.colliderRadius ?? 0.35) + 0.65));

                if (b.enableProximityCancel && distToAim < cancelDistance) {
                  isThrow = false;
                  char.isChargingThrow = false;
                  char.throwChargeStartTime = null;
                  char.throwChargeProgress = 0;
                  char.activeTrajectory = null;
                  char.isThrowCancelZone = false;
                  claimSlot(b.chargeTrigger, b.id, "throw.cancel", false);
                } else {
                  isThrow = true;
                  char.isChargingThrow = false;
                  char.throwChargeStartTime = null;
                  char.isThrowCancelZone = false;
                  claimSlot(b.chargeTrigger, b.id, "throw.fire", true);
                }
              }
              break;
            }

            case "holdAndRelease": {
              // Hold to preview lowest energy trajectory that reaches target without charging, release to fire
              const isHoldingTkControl = Boolean(
                isTkObjectControlNow &&
                char.telekineticTarget &&
                !char.heldObject &&
                !char.grappledTarget
              );
              const isStageHeld = isHoldingTkControl || isSlotActive(b.chargeTrigger, "hold", false, b.id, "throw.holdAndRelease");
              if (isStickReleaseMode) {
                if (isStageHeld) {
                  isAimingTrajectory = true;
                  char.isHoldingThrowRelease = true;
                  char.hasUserSetArcRatio = false;
                  if (char.throwModule) {
                    char.throwModule.hasUserSetArcRatio = false;
                  }
                  claimSlot(b.chargeTrigger, b.id, "throw.holdAndRelease", false);
                  if (rawAimProj.deflected) {
                    recordRawThrowStickSample();
                  } else if ((char as any)._rawThrowStickDeflected) {
                    launchAtStickReleasePos(resolveRawThrowReleaseAimPos());
                  }
                } else {
                  clearAllStagedThrowState();
                }
                break;
              }

              if (isStageHeld) {
                isAimingTrajectory = true;
                char.isHoldingThrowRelease = true;
                char.hasUserSetArcRatio = false;
                if (char.throwModule) {
                  char.throwModule.hasUserSetArcRatio = false;
                }
                claimSlot(b.chargeTrigger, b.id, "throw.holdAndRelease", false);
                if (execCtx.touchStates) {
                  const twId = getTouchWidgetId(b.touchAimVectorCode) || getTouchWidgetId(b.chargeTrigger?.code);
                  if (twId && execCtx.touchStates.isWidgetInCancelZone(twId)) {
                    char.isThrowCancelZone = true;
                    char.activeTrajectory = null;
                  } else if (twId && execCtx.touchStates.isWidgetDragging(twId)) {
                    const tVec = getTouchVector(b.touchAimVectorCode);
                    const tMag = Math.hypot(tVec.x, tVec.y);
                    if (tMag > 0.01) {
                      const throwDist = Math.max(2.0, tMag * 9.5);
                      const dirX = tVec.x / tMag;
                      const dirY = tVec.y / tMag;
                      targetAimPos.x = char.position.x + dirX * throwDist;
                      targetAimPos.y = char.position.y + dirY * throwDist;
                      char.facingAngle = Math.atan2(dirY, dirX);
                      (char as any)._touchLastThrowAimPos = { x: targetAimPos.x, y: targetAimPos.y };
                      char.isThrowCancelZone = false;
                    }
                  } else if (twId && execCtx.touchStates.isWidgetCenterHold(twId)) {
                    const fwdAng = char.lastMovementInputAngle ?? char.facingAngle ?? 0;
                    targetAimPos.x = char.position.x + Math.cos(fwdAng) * 6.5;
                    targetAimPos.y = char.position.y + Math.sin(fwdAng) * 6.5;
                    char.facingAngle = fwdAng;
                    (char as any)._touchLastThrowAimPos = { x: targetAimPos.x, y: targetAimPos.y };
                    char.isThrowCancelZone = false;
                  }
                }
              }

              const releasedTkHoldThrow = Boolean(
                wasTkObjectControlActive &&
                !isTkObjectControlNow &&
                char.telekineticTarget &&
                !char.heldObject &&
                !char.grappledTarget
              );
              const touchThrowWid = execCtx.touchStates
                ? (getTouchWidgetId(b.touchAimVectorCode) || getTouchWidgetId(b.chargeTrigger?.code))
                : null;
              const touchThrowCanceled = Boolean(
                touchThrowWid && execCtx.touchStates?.isWidgetInCancelZone(touchThrowWid)
              );
              const touchThrowWasCanceledRelease = Boolean(
                execCtx.touchStates &&
                touchThrowWid &&
                !execCtx.touchStates.isWidgetTouching(touchThrowWid) &&
                char.isThrowCancelZone
              );
              if (touchThrowCanceled) {
                char.isThrowCancelZone = true;
                char.activeTrajectory = null;
                isAimingTrajectory = false;
              } else if (touchThrowWasCanceledRelease) {
                isThrow = false;
                char.isHoldingThrowRelease = false;
                char.activeTrajectory = null;
                char.isThrowCancelZone = false;
                (char as any)._touchLastThrowAimPos = null;
              } else if ((releasedTkHoldThrow || isSlotAnyJustReleased(b.chargeTrigger)) && char.isHoldingThrowRelease) {
                if (execCtx.touchStates && (char as any)._touchLastThrowAimPos) {
                  targetAimPos.x = (char as any)._touchLastThrowAimPos.x;
                  targetAimPos.y = (char as any)._touchLastThrowAimPos.y;
                  (char as any)._touchLastThrowAimPos = null;
                }
                const aimDx = effAim.x - throwOriginObj.position.x;
                const aimDy = effAim.y - throwOriginObj.position.y;
                const distToAim = Math.hypot(aimDx, aimDy);
                const cancelDistance = isTkControlSession
                  ? Math.max(0.55, (throwOriginObj.colliderRadius ?? 0.25) + 0.3)
                  : (b.cancelRadius ?? Math.max(1.0, (throwOriginObj.colliderRadius ?? 0.35) + 0.65));

                if (!execCtx.touchStates && b.enableProximityCancel && distToAim < cancelDistance) {
                  isThrow = false;
                  char.isHoldingThrowRelease = false;
                  char.activeTrajectory = null;
                  char.isThrowCancelZone = false;
                  claimSlot(b.chargeTrigger, b.id, "throw.cancel", false);
                } else {
                  isThrow = true;
                  char.isHoldingThrowRelease = false;
                  char.isThrowCancelZone = false;
                  claimSlot(b.chargeTrigger, b.id, "throw.fire", true);
                }
              }
              break;
            }

            case "aimAndFire": {
              const isAimHeld = isSlotActive(b.aimTrigger, "hold", false, b.id, "throw.aim");
              if (isAimHeld) {
                isAimingTrajectory = true;
                claimSlot(b.aimTrigger, b.id, "throw.aim", false);
                if (isStickReleaseMode) {
                  if (rawAimProj.deflected) {
                    recordRawThrowStickSample();
                  } else if ((char as any)._rawThrowStickDeflected) {
                    launchAtStickReleasePos(resolveRawThrowReleaseAimPos());
                  }
                }
              } else if (isStickReleaseMode) {
                clearRawThrowStickState();
              }

              if (!isThrow && isSlotActive(b.fireTrigger, "down", true, b.id, "throw.fire")) {
                isThrow = true;
                clearRawThrowStickState();
                claimSlot(b.fireTrigger, b.id, "throw.fire", true);
              }

              // Arc Height Modulation
              if (b.arcModulation && b.arcModulation.source !== "none" && isAimingTrajectory) {
                const isMouseDelta = b.arcModulation.source === "mouseDeltaY";
                if (!execCtx.gamepadStates && !execCtx.touchStates && isMouseDelta && b.arcModulation.autoCursorLock) {
                  activeRawDragThisFrame = true;
                  if (!input.isRawDragging) {
                    ModularBlockEvaluator.activeRawDragBlockId = b.id;
                    input.beginRawDrag((_dx, dy) => {
                      const sens = b.arcModulation?.sensitivity || 0.005;
                      const cur = this.getAccumulatorValue(b.id, 0.5);
                      const next = Math.max(0.0, Math.min(1.0, cur - dy * sens));
                      this.setAccumulatorValue(b.id, next);
                      if (char.throwModule) {
                        char.throwModule.savedArcRatio = next;
                        char.throwModule.hasUserSetArcRatio = true;
                      }
                      char.savedArcRatio = next;
                      char.hasUserSetArcRatio = true;
                    });
                  }
                } else if (b.arcModulation.source === "mouseWheel") {
                  const rawDelta = input.aimLockRawDelta || input.arcModulationDeltaY || 0;
                  if (rawDelta !== 0) {
                    const sens = b.arcModulation.sensitivity || 0.05;
                    const cur = this.getAccumulatorValue(b.id, 0.5);
                    const next = Math.max(0.0, Math.min(1.0, cur + rawDelta * sens));
                    this.setAccumulatorValue(b.id, next);
                    if (char.throwModule) {
                      char.throwModule.savedArcRatio = next;
                      char.throwModule.hasUserSetArcRatio = true;
                    }
                    char.savedArcRatio = next;
                    char.hasUserSetArcRatio = true;
                  }
                }
              }
              break;
            }

            case "quickOptimal": {
              if (isSlotActive(b.quickTrigger, "down", true, b.id, "throw.fire")) {
                char.hasUserSetArcRatio = false;
                if (char.throwModule) {
                  char.throwModule.hasUserSetArcRatio = false;
                }
                isThrow = true;
                claimSlot(b.quickTrigger, b.id, "throw.fire", true);
              }
              break;
            }

            case "quickWallClear": {
              if (isSlotActive(b.quickTrigger, "down", true, b.id, "throw.fire") && execCtx.arena) {
                ThrowCapability.findLowestEnergyWallClearTrajectory(
                  char,
                  execCtx.arena,
                  effAim.x,
                  effAim.y,
                  execCtx.arena.entities,
                  false,
                  input.lockedAimPos,
                  0
                );
                isThrow = true;
                claimSlot(b.quickTrigger, b.id, "throw.fire", true);
              }
              break;
            }

            case "aimWallClear": {
              const isStageHeld = isSlotActive(b.aimTrigger, "hold", false, b.id, "throw.aimWallClear");
              if (isStickReleaseMode) {
                if (isStageHeld) {
                  isAimingTrajectory = true;
                  char.isAimingWallClear = true;
                  claimSlot(b.aimTrigger, b.id, "throw.aimWallClear", false);
                  if (rawAimProj.deflected) {
                    recordRawThrowStickSample();
                  } else if ((char as any)._rawThrowStickDeflected) {
                    launchAtStickReleasePos(resolveRawThrowReleaseAimPos());
                  }
                } else {
                  clearAllStagedThrowState();
                }
                break;
              }

              if (isStageHeld) {
                isAimingTrajectory = true;
                char.isAimingWallClear = true;
                claimSlot(b.aimTrigger, b.id, "throw.aimWallClear", false);
              }

              if (isSlotAnyJustReleased(b.aimTrigger) && char.isAimingWallClear) {
                const aimDx = effAim.x - char.position.x;
                const aimDy = effAim.y - char.position.y;
                const distToAim = Math.hypot(aimDx, aimDy);
                const cancelDistance = b.cancelRadius ?? Math.max(1.0, (char.colliderRadius ?? 0.35) + 0.65);

                if (b.enableProximityCancel && distToAim < cancelDistance) {
                  isThrow = false;
                  char.isAimingWallClear = false;
                  char.activeTrajectory = null;
                  char.isThrowCancelZone = false;
                  claimSlot(b.aimTrigger, b.id, "throw.cancel", false);
                } else {
                  isThrow = true;
                  char.isAimingWallClear = false;
                  char.isThrowCancelZone = false;
                  claimSlot(b.aimTrigger, b.id, "throw.fire", true);
                }
              }
              break;
            }

            case "triggerPullForce": {
              const triggerVal = getSlotAnalogValue(b.chargeTrigger);
              const margin = b.triggerMargin ?? 0.15;
              const isTouchingTrigger = triggerVal > 0.05;

              if (isStickReleaseMode) {
                if (isTouchingTrigger) {
                  isAimingTrajectory = true;
                  char.isTriggerPullThrowing = true;
                  const forceFraction = triggerVal <= margin
                    ? 0.0
                    : Math.min(1.0, (triggerVal - margin) / (1.0 - margin));
                  char.triggerThrowPower = forceFraction;
                  claimSlot(b.chargeTrigger, b.id, "throw.triggerPull", false);
                  if (rawAimProj.deflected) {
                    recordRawThrowStickSample();
                  } else if ((char as any)._rawThrowStickDeflected) {
                    launchAtStickReleasePos(resolveRawThrowReleaseAimPos());
                  }
                } else {
                  clearAllStagedThrowState();
                }
                break;
              }

              if (isTouchingTrigger) {
                isAimingTrajectory = true;
                char.isTriggerPullThrowing = true;
                const forceFraction = triggerVal <= margin
                  ? 0.0
                  : Math.min(1.0, (triggerVal - margin) / (1.0 - margin));
                char.triggerThrowPower = forceFraction;
                claimSlot(b.chargeTrigger, b.id, "throw.triggerPull", false);
              }

              const isReleased = isSlotAnyJustReleased(b.chargeTrigger) || (!isTouchingTrigger && Boolean(char.isTriggerPullThrowing));
              if (isReleased && char.isTriggerPullThrowing) {
                const aimDx = effAim.x - throwOriginObj.position.x;
                const aimDy = effAim.y - throwOriginObj.position.y;
                const distToAim = Math.hypot(aimDx, aimDy);
                const cancelDistance = isTkControlSession
                  ? Math.max(0.55, (throwOriginObj.colliderRadius ?? 0.25) + 0.3)
                  : (b.cancelRadius ?? Math.max(1.0, (throwOriginObj.colliderRadius ?? 0.35) + 0.65));

                if (b.enableProximityCancel && distToAim < cancelDistance) {
                  isThrow = false;
                  char.isTriggerPullThrowing = false;
                  char.triggerThrowPower = 0;
                  char.activeTrajectory = null;
                  char.isThrowCancelZone = false;
                  claimSlot(b.chargeTrigger, b.id, "throw.cancel", false);
                } else {
                  isThrow = true;
                  char.isTriggerPullThrowing = false;
                  char.isThrowCancelZone = false;
                  claimSlot(b.chargeTrigger, b.id, "throw.fire", true);
                }
              }
              break;
            }
          }
          break;
        }

        case "itemInteraction": {
          const b = block as ItemInteractionControlBlock;
          const effectiveConsumeSlotPre: BlockInputSlot | undefined =
            b.consume?.code ? b.consume : b.pickupAndConsume;
          const consumeCodePre = effectiveConsumeSlotPre?.code ?? null;
          const allowPickupWhenEmptyPre = b.pickupAndConsumeWhenEmpty !== false;
          const targetInReachPre = execCtx.targetInReach;
          const isTargetEdibleForCharPre = Boolean(
            targetInReachPre &&
            char.consumeModule &&
            char.consumeModule.enabled &&
            (char.consumeModule.canConsume(targetInReachPre) ||
              (targetInReachPre.consumableModule && targetInReachPre.consumableModule.enabled)) &&
            ConsumeModule.needsConsumable(char, targetInReachPre)
          );

          // Pickup (if bound to the same button as Eat and empty-hand grab-to-eat is enabled on an edible target, defer to Eat below)
          const pickupDeferredToConsume = Boolean(
            allowPickupWhenEmptyPre &&
            isTargetEdibleForCharPre &&
            consumeCodePre &&
            b.pickup?.code === consumeCodePre
          );
          if (!pickupDeferredToConsume && !slotConflictsWithActiveLaser(b.pickup) && !slotConflictsWithActiveVomit(b.pickup) && isSlotActive(b.pickup, "down", true, b.id, "pickup.grab")) {
            if (!execCtx.isHoldingItem && !char.grappledTarget && !char.telekineticTarget && grabTargetObjectId) {
              isGrabHeld = true;
              if (b.pickup?.code) {
                (char as any)._pickupPressCode = b.pickup.code;
                (char as any)._throwRequiresFreshPress = true;
                (char as any)._fireRequiresFreshPress = true;
              }
              claimSlot(b.pickup, b.id, "pickup.grab", true);
            }
          }

          // Additional Pickup
          const addPickupDeferredToConsume = Boolean(
            allowPickupWhenEmptyPre &&
            isTargetEdibleForCharPre &&
            consumeCodePre &&
            b.additionalPickup?.code === consumeCodePre
          );
          if (!addPickupDeferredToConsume && b.additionalPickup && !slotConflictsWithActiveLaser(b.additionalPickup) && !slotConflictsWithActiveVomit(b.additionalPickup) && isSlotActive(b.additionalPickup, "down", true, b.id, "pickup.grab")) {
            if (!execCtx.isHoldingItem && !char.grappledTarget && !char.telekineticTarget && grabTargetObjectId) {
              isGrabHeld = true;
              if (b.additionalPickup?.code) {
                (char as any)._pickupPressCode = b.additionalPickup.code;
                (char as any)._throwRequiresFreshPress = true;
                (char as any)._fireRequiresFreshPress = true;
              }
              claimSlot(b.additionalPickup, b.id, "pickup.grab", true);
            }
          }

          // Drop (defers to release when drop shares a button with latched gun-throw override, and never drops when canceling an active throw)
          const dropCode = b.drop?.code ?? null;
          if ((char as any)._suppressDropUntilReleaseCode && !isButtonCodePhysicallyDown((char as any)._suppressDropUntilReleaseCode)) {
            (char as any)._suppressDropUntilReleaseCode = null;
          }
          const activeDropThrowBlock = blocks.find((blk) => blk.enabled && blk.type === "throw") as ThrowControlBlock | undefined;
          const activeDropGunObj =
            (char.heldObject?.gunModule && char.heldObject.gunModule.enabled ? char.heldObject : null) ||
            (char.telekineticTarget?.gunModule && char.telekineticTarget.gunModule.enabled ? char.telekineticTarget : null);
          const isThrowPreviewActiveForDrop = Boolean(
            isAimingTrajectory ||
            isThrowSlotAimingNow ||
            char.isChargingThrow ||
            char.isHoldingThrowRelease ||
            char.isAimingWallClear ||
            char.isTriggerPullThrowing ||
            char.isPowerThrowCharging ||
            char.isAimingTrajectory
          );
          const isDropCanceledByThrowPreview = Boolean(
            dropCode &&
            isThrowPreviewActiveForDrop &&
            activeDropThrowBlock?.cancelTrigger?.code === dropCode
          );
          if (isDropCanceledByThrowPreview && isButtonCodePhysicallyDown(dropCode)) {
            (char as any)._suppressDropUntilReleaseCode = dropCode;
            (char as any)._pendingReleaseDropCode = null;
          }

          const shouldDeferDropToRelease = Boolean(
            activeDropGunObj &&
            dropCode &&
            activeDropThrowBlock?.latchThrowOverride &&
            activeDropThrowBlock?.throwOverrideTrigger?.code === dropCode
          );

          let shouldTriggerDropNow = false;
          const isDropSuppressedByVomitAutoDrop = Boolean(
            isVomitAutoDropComboPre &&
            VomitCapability.isVomitBall(char, char.heldObject || char.grappledTarget)
          );
          if (isDropSuppressedByVomitAutoDrop && dropCode) {
            (char as any)._suppressDropUntilReleaseCode = dropCode;
            (char as any)._pendingReleaseDropCode = null;
          }
          if (execCtx.isHoldingItem || char.grappledTarget || char.telekineticTarget) {
            const isDropSuppressedByCancel = Boolean(
              isDropSuppressedByVomitAutoDrop ||
              (dropCode && (
                (char as any)._suppressDropUntilReleaseCode === dropCode ||
                (char as any)._suppressThrowCancelKeyUntilReleaseCode === dropCode ||
                (wasThrowCanceledThisFrame && dropCode === activeDropThrowBlock?.throwOverrideTrigger?.code)
              ))
            );
            if (shouldDeferDropToRelease && dropCode) {
              const isDropPhysDown = isButtonCodePhysicallyDown(dropCode);
              if ((char as any)._gunThrowOverrideLatched || isDropSuppressedByCancel || isDropCanceledByThrowPreview || slotConflictsWithActiveLaser(b.drop) || slotConflictsWithActiveVomit(b.drop)) {
                (char as any)._pendingReleaseDropCode = null;
              } else if (isDropPhysDown && isSlotActive(b.drop, "down", true, b.id, "pickup.dropHold")) {
                (char as any)._pendingReleaseDropCode = dropCode;
              } else if (!isDropPhysDown && (char as any)._pendingReleaseDropCode === dropCode) {
                (char as any)._pendingReleaseDropCode = null;
                shouldTriggerDropNow = true;
              }
            } else {
              (char as any)._pendingReleaseDropCode = null;
              if (
                !isDropCanceledByThrowPreview &&
                !isDropSuppressedByCancel &&
                !slotConflictsWithActiveLaser(b.drop) &&
                !slotConflictsWithActiveVomit(b.drop) &&
                isSlotActive(b.drop, "down", true, b.id, "pickup.drop")
              ) {
                shouldTriggerDropNow = true;
              }
            }
          } else {
            (char as any)._pendingReleaseDropCode = null;
          }

          if (shouldTriggerDropNow) {
            char.isChargingThrow = false;
            char.isHoldingThrowRelease = false;
            char.isAimingWallClear = false;
            char.isTriggerPullThrowing = false;
            char.isPowerThrowCharging = false;
            char.powerThrowChargeStartTime = null;
            char.powerThrowChargeProgress = 0;
            char.powerThrowAimAngle = null;
            char.throwChargeStartTime = null;
            char.throwChargeProgress = 0;
            char.isChargingShove = false;
            char.shoveChargeStartTime = null;
            char.shoveChargeProgress = 0;
            char.shoveAimAngle = undefined;
            char.isThrowCancelZone = false;
            isAimingTrajectory = false;
            char.activeTrajectory = null;
            (char as any)._lockedThrowAimAngle = null;
            clearRawThrowStickState();

            if (char.telekineticTarget) {
              releasedTkTargetId = getNetEntityId(char.telekineticTarget);
              TelekinesisCapability.releaseTarget(char);
              (char as any)._pickupPressCode = null;
              (char as any)._throwRequiresFreshPress = false;
              (char as any)._fireRequiresFreshPress = false;
              (char as any)._isConsumeToggledOn = false;
              (char as any)._toggledConsumeItemId = null;
              claimSlot(b.drop, b.id, "pickup.drop", true);
            } else if (char.grappledTarget) {
              releasedGrappleTargetId = getNetEntityId(char.grappledTarget);
              GrappleCapability.releaseGrapple(char);
              (char as any)._pickupPressCode = null;
              (char as any)._throwRequiresFreshPress = false;
              (char as any)._fireRequiresFreshPress = false;
              (char as any)._isConsumeToggledOn = false;
              (char as any)._toggledConsumeItemId = null;
              claimSlot(b.drop, b.id, "pickup.drop", true);
            } else {
              isDrop = true;
              (char as any)._pickupPressCode = null;
              (char as any)._throwRequiresFreshPress = false;
              (char as any)._fireRequiresFreshPress = false;
              (char as any)._isConsumeToggledOn = false;
              (char as any)._toggledConsumeItemId = null;
              claimSlot(b.drop, b.id, "pickup.drop", true);
            }
          }

          // Swap (if bound to the same button as Eat and eat-swap for non-food is enabled on an edible target while holding non-food, defer to Eat below)
          const activeConsumableTargetPre = char.heldObject || char.grappledTarget || char.telekineticTarget;
          const isHoldingEdiblePre = Boolean(
            activeConsumableTargetPre &&
            (execCtx.heldItemIsEdible ||
              (char.consumeModule && char.consumeModule.enabled && char.consumeModule.canConsume(activeConsumableTargetPre)) ||
              (activeConsumableTargetPre.consumableModule &&
                activeConsumableTargetPre.consumableModule.enabled &&
                !activeConsumableTargetPre.consumableModule.isConsumed))
          );
          const swapDeferredToConsume = Boolean(
            b.pickupAndConsumeSwapNonFood &&
            isTargetEdibleForCharPre &&
            activeConsumableTargetPre &&
            !isHoldingEdiblePre &&
            consumeCodePre &&
            b.swap?.code === consumeCodePre
          );
          const dropRingReleasedSameWidget = Boolean(
            execCtx.touchStates &&
            b.drop?.code &&
            b.drop.code.startsWith("Touch:") &&
            b.drop.code.includes(":ringRelease:") &&
            b.swap?.code &&
            b.swap.code.startsWith("Touch:") &&
            b.drop.code.split(":")[1] === b.swap.code.split(":")[1] &&
            execCtx.touchStates.isDown(b.drop.code)
          );
          const isTouchHoldSwapSeeking = Boolean(
            execCtx.touchStates &&
            b.swap?.code &&
            b.swap.code.startsWith("Touch:") &&
            b.swap.code.endsWith(":tapOrHoldOrDragRelease") &&
            isSlotStageSatisfied(b.swap) &&
            !isSlotStageLocked(b.swap) &&
            !tokens.isConsumed(b.swap.code) &&
            tokens.isDown(b.swap.code)
          );
          if (!isDrop && !dropRingReleasedSameWidget && !swapDeferredToConsume && !slotConflictsWithActiveLaser(b.swap) && !slotConflictsWithActiveVomit(b.swap) && (isSlotActive(b.swap, "down", true, b.id, "pickup.swap") || isTouchHoldSwapSeeking)) {
            if (b.swapRequiresHolding && !execCtx.isHoldingItem && !char.telekineticTarget) {
              // Denied: user configured swap to require holding an item
            } else if (execCtx.isHoldingItem || char.telekineticTarget) {
              // Swap key must NOT drop or trigger unless another object is near enough to swap it with!
              if (grabTargetObjectId) {
                isSwap = true;
                (char as any)._isConsumeToggledOn = false;
                (char as any)._toggledConsumeItemId = null;
                if (b.swap?.code) {
                  (char as any)._pickupPressCode = b.swap.code;
                  (char as any)._throwRequiresFreshPress = true;
                  (char as any)._fireRequiresFreshPress = true;
                }
                claimSlot(b.swap, b.id, "pickup.swap", true);
              }
            } else if (b.triggerPickupWhenEmptyHanded && grabTargetObjectId) {
              isSwap = true;
              isGrabHeld = true;
              (char as any)._isConsumeToggledOn = false;
              (char as any)._toggledConsumeItemId = null;
              if (b.swap?.code) {
                (char as any)._pickupPressCode = b.swap.code;
                (char as any)._throwRequiresFreshPress = true;
                (char as any)._fireRequiresFreshPress = true;
              }
              claimSlot(b.swap, b.id, "pickup.swap", true);
            }
          }

          // Unified Eat / Consume & Pick-Up-To-Eat State Machine
          // - Tap-Toggle + Hold (default):
          //     * Quick tap (< holdThresholdMs) toggles eating ON or OFF (and grabs+eats food if empty-handed & enabled)
          //     * Hold-to-stop-on-release ONLY activates when the press started with food already in hand
          //     * Auto-picking up food while holding Eat keeps auto-eat ON regardless of how long Eat is held before releasing
          //     * Starting a hold while already eating NEVER stops eating; holding >= holdThresholdMs continues eating and stops on release
          //     * While holding to eat, automatically picks up & eats the next selected food (when consumeChainPickupOnHold !== false)
          // - Pure Toggle (consumeMode !== "hold" && consumeHoldContinue === false):
          //     * Pressing toggles eating ON/OFF; releasing never stops eating
          // - Pure Hold (consumeMode === "hold"):
          //     * Eats strictly while holding Eat; stops immediately on release
          const effectiveConsumeSlot = effectiveConsumeSlotPre;
          const consumeCode = consumeCodePre;
          const isToggleMode = b.consumeMode !== "hold" && (b.consume as any)?.mode !== "hold";
          const holdContinueEnabled = b.consumeHoldContinue !== false;
          const holdThresholdMs = Math.max(40, Math.min(1500, Number(b.consumeHoldThresholdMs ?? 220) || 220));
          const allowPickupWhenEmpty = allowPickupWhenEmptyPre;
          const allowSwapNonFood = Boolean(b.pickupAndConsumeSwapNonFood);
          const allowChainPickupOnHold = b.consumeChainPickupOnHold !== false;
          const toggleStopWhenFull = b.consumeToggleStopWhenFull !== false;

          // Unify held (lifting/grabbing), grappled (dragging), and telekinetic targets for consume state
          const activeConsumableTarget = char.heldObject || char.grappledTarget || char.telekineticTarget;
          const currentHeldItemId = activeConsumableTarget?.id ?? null;
          if ((char as any)._isConsumeToggledOn) {
            if (
              !currentHeldItemId ||
              ((char as any)._toggledConsumeItemId && currentHeldItemId !== (char as any)._toggledConsumeItemId) ||
              isDrop ||
              isSwap ||
              isThrow
            ) {
              (char as any)._isConsumeToggledOn = false;
              (char as any)._toggledConsumeItemId = null;
            } else {
              (char as any)._toggledConsumeItemId = currentHeldItemId;
            }
          }

          // If the player explicitly dropped, swapped (via swap key), or threw an item, abort active eat-hold session
          // so releasing/holding Eat won't immediately re-grab the discarded item.
          if (isDrop || isSwap || isThrow) {
            (char as any)._consumePressDownTime = null;
            (char as any)._consumePressStartedWhileEating = false;
            (char as any)._consumePressPromotedToHold = false;
            (char as any)._consumeHoldSessionActive = false;
            (char as any)._consumePressTriggeredGrab = false;
            (char as any)._consumePressStartedWithFoodInHand = false;
            (char as any)._consumePressInitialItemId = null;
            (char as any)._consumePressHadPreviousItem = false;
            (char as any)._pendingConsumeAfterGrab = false;
            (char as any)._pendingConsumeTargetId = null;
            (char as any)._consumePendingGrabSentAt = 0;
          }

          const isHoldingEdibleForEatGrab = Boolean(
            activeConsumableTarget &&
            (execCtx.heldItemIsEdible ||
              (char.consumeModule && char.consumeModule.enabled && char.consumeModule.canConsume(activeConsumableTarget)) ||
              (activeConsumableTarget.consumableModule &&
                activeConsumableTarget.consumableModule.enabled &&
                !activeConsumableTarget.consumableModule.isConsumed))
          );
          const canConsumeHeld = isHoldingEdibleForEatGrab;
          const isHandEmptyForEatGrab =
            !isGrabHeld &&
            !execCtx.isHoldingItem &&
            !char.heldObject &&
            !char.grappledTarget &&
            !char.telekineticTarget;
          const canSwapNonFoodForEatGrab = Boolean(
            allowSwapNonFood &&
            !isHandEmptyForEatGrab &&
            Boolean(activeConsumableTarget) &&
            !isHoldingEdibleForEatGrab &&
            !isDrop &&
            !isSwap &&
            !isThrow
          );
          const targetInReach = targetInReachPre;
          const isTargetEdibleForChar = isTargetEdibleForCharPre;

          const isConsumePhysDown = isButtonCodePhysicallyDown(consumeCode);
          const consumeGatesDown =
            !effectiveConsumeSlot?.gateButtons?.length ||
            effectiveConsumeSlot.gateButtons.every((g) => tokens.isDown(g));
          let isConsumeActive = Boolean(
            consumeCode &&
            isConsumePhysDown &&
            consumeGatesDown &&
            isSlotStageSatisfied(effectiveConsumeSlot) &&
            !isSlotStageLocked(effectiveConsumeSlot) &&
            !slotConflictsWithActiveLaser(effectiveConsumeSlot) &&
            !slotConflictsWithActiveVomit(effectiveConsumeSlot)
          );

          const isTargetOrHeldBarf = Boolean(
            VomitCapability.isVomitBall(char, activeConsumableTarget) ||
            (!activeConsumableTarget && VomitCapability.isVomitBall(char, targetInReach))
          );
          const isAimingAutoBarfNow = Boolean(isAutoBarfActive || isAutoBarfPreview);
          const isTouchOrGpAutoBarfAim = Boolean(
            (execCtx.touchStates || execCtx.gamepadStates) && isAimingAutoBarfNow
          );

          if (isTouchOrGpAutoBarfAim && isTargetOrHeldBarf) {
            (char as any)._isConsumeToggledOn = false;
            (char as any)._toggledConsumeItemId = null;
            isUsingItem = false;
            char.isUsingItem = false;
            isConsumeActive = false;
          } else if (
            !execCtx.touchStates &&
            !execCtx.gamepadStates &&
            isConsumeActive &&
            isTargetOrHeldBarf &&
            vomitBlock?.autoBarfTrigger?.inputMode === "staged"
          ) {
            const abSlot = vomitBlock.autoBarfTrigger;
            const sid = getSlotStageId(abSlot);
            const grp = getStageGroupName(abSlot);
            const entry = stageRegistry.get(grp);
            if (sid && entry && char.getStage(grp) === sid) {
              const savedPrev = stagePrevBeforeToggle[grp];
              const fallback = (savedPrev && savedPrev !== sid && entry.stageIds.has(savedPrev))
                ? savedPrev
                : (entry.defaultStageId && entry.defaultStageId !== sid
                  ? entry.defaultStageId
                  : "none");
              delete stagePrevBeforeToggle[grp];
              delete oneShotArmedExecutions[grp];
              char.setStage(grp, fallback);
              stageExplicitlyDisarmed[grp] = fallback === "none";
              applyStageSwitchCleanup(fallback, entry);
              isAutoBarfActive = false;
              isAutoBarfPreview = false;
              autoBarfAimAngle = null;
              isVomitDepositing = false;
              vomitDepositTargetCapEnergy = null;
              isThrow = false;
              isAimingTrajectory = false;
              char.activeTrajectory = null;
              char.powerThrowAimAngle = null;
              char.autoBarfPreviewSpec = null;
              (char as any)._wasAutoBarfStandby = false;
            }
          }

          const prevConsumeKey = `_prevConsumeActive_${b.id}`;
          const wasConsumeActive = Boolean((char as any)[prevConsumeKey]);
          (char as any)[prevConsumeKey] = isConsumeActive;

          const isConsumeTokenBlockedByOther = Boolean(
            consumeCode &&
            tokens.isConsumed(consumeCode) &&
            !tokens.isClaimedBy(consumeCode, b.id)
          );
          const isConsumeJustPressed = isConsumeActive && !wasConsumeActive && !isConsumeTokenBlockedByOther;
          const isConsumeJustReleased = !isConsumeActive && wasConsumeActive;

          const triggerEatGrab = (isHoldChain: boolean): boolean => {
            if (!grabTargetObjectId || !isTargetEdibleForChar || !targetInReach || !ConsumeModule.needsConsumable(char, targetInReach)) return false;
            const canEmptyGrab =
              isHandEmptyForEatGrab &&
              (isHoldChain
                ? (allowChainPickupOnHold || (!holdContinueEnabled && allowPickupWhenEmpty))
                : allowPickupWhenEmpty);
            const canSwapGrab = canSwapNonFoodForEatGrab;
            if (!canEmptyGrab && !canSwapGrab) return false;

            const targetNetId = grabTargetObjectId;
            const pendingSentAt = Number((char as any)._consumePendingGrabSentAt ?? 0);
            if (
              (char as any)._pendingConsumeAfterGrab &&
              (char as any)._pendingConsumeTargetId === targetNetId &&
              now - pendingSentAt < 200
            ) {
              return false;
            }

            if (canSwapGrab) {
              isSwap = true;
              (char as any)._isConsumeToggledOn = false;
              (char as any)._toggledConsumeItemId = null;
            } else {
              isGrabHeld = true;
            }
            // Clear original-food hold/cancel flags so releasing Eat never cancels eating
            // the newly auto-picked-up food item (regardless of previous eating state or hold duration).
            (char as any)._consumePressInitialItemId = null;
            (char as any)._consumePressStartedWithFoodInHand = false;
            (char as any)._consumePressStartedWhileEating = false;
            (char as any)._consumePressPromotedToHold = false;
            (char as any)._consumeHoldSessionActive = false;
            (char as any)._pendingConsumeAfterGrab = true;
            (char as any)._pendingConsumeTargetId = targetNetId;
            (char as any)._consumePendingGrabSentAt = now;
            (char as any)._consumePressTriggeredGrab = true;
            if (consumeCode) {
              (char as any)._pickupPressCode = consumeCode;
              (char as any)._throwRequiresFreshPress = true;
              (char as any)._fireRequiresFreshPress = true;
              tokens.consume(consumeCode, b.id, "consume.grabAndEat");
            }
            return true;
          };

          if (isToggleMode) {
            // 1. Leading edge (Button Pressed Down)
            if (isConsumeJustPressed) {
              const alreadyEating = Boolean((char as any)._isConsumeToggledOn && canConsumeHeld && currentHeldItemId);
              const initialFoodId = canConsumeHeld && currentHeldItemId ? currentHeldItemId : null;
              (char as any)._consumePressDownTime = now;
              (char as any)._consumePressStartedWhileEating = alreadyEating;
              (char as any)._consumePressPromotedToHold = false;
              (char as any)._consumePressTriggeredGrab = false;
              (char as any)._consumePressInitialItemId = initialFoodId;
              (char as any)._consumePressStartedWithFoodInHand = Boolean(initialFoodId);
              (char as any)._consumePressHadPreviousItem = false;

              if (alreadyEating) {
                if (!holdContinueEnabled) {
                  // Pure Toggle Mode: pressing again immediately toggles OFF
                  (char as any)._isConsumeToggledOn = false;
                  (char as any)._toggledConsumeItemId = null;
                  (char as any)._consumePressDownTime = null;
                  (char as any)._consumePressStartedWhileEating = false;
                  (char as any)._consumePressInitialItemId = null;
                  (char as any)._consumePressStartedWithFoodInHand = false;
                  (char as any)._consumePressHadPreviousItem = false;
                }
                // Hybrid Tap-Toggle + Hold Mode: starting a hold NEVER stops eating.
                // Releasing before holdThresholdMs toggles OFF; holding >= holdThresholdMs continues eating and stops on release.
                if (consumeCode) {
                  tokens.consume(consumeCode, b.id, "consume.toggle");
                }
              } else if (canConsumeHeld && currentHeldItemId) {
                // Holding an edible item and not eating yet: start eating immediately
                (char as any)._isConsumeToggledOn = true;
                (char as any)._toggledConsumeItemId = currentHeldItemId;
                if (consumeCode) {
                  tokens.consume(consumeCode, b.id, "consume.toggle");
                }
              } else {
                // Empty-handed or holding non-food: attempt immediate grab & eat if enabled
                triggerEatGrab(false);
              }
            }

            // 2. While Button Held Down
            if (isConsumeActive && !isConsumeTokenBlockedByOther && typeof (char as any)._consumePressDownTime === "number") {
              if ((char as any)._consumePressStartedWithFoodInHand) {
                const initialId = (char as any)._consumePressInitialItemId as string | null;
                const initialItemStillHeld = Boolean(initialId && currentHeldItemId === initialId && canConsumeHeld);
                if (!initialItemStillHeld) {
                  // The original food finished (or left hand) during this hold:
                  // seamlessly transition into auto-pickup mode so picking up & eating the next food
                  // will NEVER be canceled when the Eat button is released (regardless of whether the
                  // previous food was being hold-eaten or toggle-eaten, or how long Eat was held).
                  (char as any)._consumePressInitialItemId = null;
                  (char as any)._consumePressStartedWithFoodInHand = false;
                  (char as any)._consumePressStartedWhileEating = false;
                  (char as any)._consumePressPromotedToHold = false;
                  (char as any)._consumeHoldSessionActive = false;
                  (char as any)._consumePressHadPreviousItem = true;
                }
              }

              if (!(char as any)._consumePressStartedWithFoodInHand) {
                // Press started without food in hand (or previous food finished during this hold):
                // never promote to hold-to-stop-on-release. Once food is picked up, keep auto-eat ON
                // even if Eat is held past holdThresholdMs and later released.
                if (canConsumeHeld && currentHeldItemId && !isDrop && !isSwap && !isThrow) {
                  if (!(char as any)._isConsumeToggledOn) {
                    (char as any)._isConsumeToggledOn = true;
                    (char as any)._toggledConsumeItemId = currentHeldItemId;
                    if (consumeCode) {
                      tokens.consume(consumeCode, b.id, "consume.toggle");
                    }
                  }
                } else {
                  triggerEatGrab(Boolean((char as any)._consumePressTriggeredGrab || (char as any)._consumePressHadPreviousItem));
                }
              } else {
                const heldDuration = now - ((char as any)._consumePressDownTime as number);
                if (holdContinueEnabled && heldDuration >= holdThresholdMs) {
                  (char as any)._consumePressPromotedToHold = true;
                  (char as any)._consumeHoldSessionActive = true;
                  if (canConsumeHeld && currentHeldItemId && !(char as any)._isConsumeToggledOn && !isDrop && !isSwap && !isThrow) {
                    (char as any)._isConsumeToggledOn = true;
                    (char as any)._toggledConsumeItemId = currentHeldItemId;
                  }
                  if (consumeCode) {
                    tokens.consume(consumeCode, b.id, "consume.hold");
                  }
                }

                // Seamless chain pickup of the next selected food ONLY while actively holding to eat
                if (
                  holdContinueEnabled &&
                  allowChainPickupOnHold &&
                  (char as any)._consumeHoldSessionActive &&
                  (isHandEmptyForEatGrab || canSwapNonFoodForEatGrab)
                ) {
                  triggerEatGrab(true);
                }
              }
            }

            // 3. Button Released (or interrupted by stage/laser/vomit)
            if (!isConsumeActive) {
              const hadPress = typeof (char as any)._consumePressDownTime === "number" || isConsumeJustReleased;
              if (hadPress) {
                const wasPromotedToHold = Boolean((char as any)._consumePressPromotedToHold);
                const startedWhileEating = Boolean((char as any)._consumePressStartedWhileEating);

                if (holdContinueEnabled && wasPromotedToHold) {
                  // Held past threshold and now released: stop eating cleanly
                  (char as any)._isConsumeToggledOn = false;
                  (char as any)._toggledConsumeItemId = null;
                  (char as any)._pendingConsumeAfterGrab = false;
                  (char as any)._pendingConsumeTargetId = null;
                } else if (holdContinueEnabled && startedWhileEating && !wasPromotedToHold) {
                  // Quick tap while already eating: toggle eating OFF
                  (char as any)._isConsumeToggledOn = false;
                  (char as any)._toggledConsumeItemId = null;
                }
                // Otherwise: quick tap when not eating (or grab+eat quick tap) leaves _isConsumeToggledOn = true!
              }
              (char as any)._consumePressDownTime = null;
              (char as any)._consumePressStartedWhileEating = false;
              (char as any)._consumePressPromotedToHold = false;
              (char as any)._consumeHoldSessionActive = false;
              (char as any)._consumePressTriggeredGrab = false;
              (char as any)._consumePressStartedWithFoodInHand = false;
              (char as any)._consumePressInitialItemId = null;
              (char as any)._consumePressHadPreviousItem = false;
            }

            // 4. Emit isUsingItem while eating is active for the current held item
            if ((char as any)._isConsumeToggledOn) {
              if (currentHeldItemId && currentHeldItemId === (char as any)._toggledConsumeItemId && canConsumeHeld && !isDrop && !isSwap && !isThrow) {
                const isHoldingEatNow = Boolean(
                  isConsumeActive && !isConsumeTokenBlockedByOther && holdContinueEnabled && (char as any)._consumeHoldSessionActive
                );
                let isFullForToggle = false;
                if (toggleStopWhenFull && !isHoldingEatNow) {
                  const cm = activeConsumableTarget?.consumableModule;
                  const activeEffects = cm ? cm.getEnabledEffects() : [];
                  if (cm && activeEffects.length > 0) {
                    const pool = char.energyPool;
                    const hm = char.healthModule;
                    let needsAnyEffect = false;
                    for (const ef of activeEffects) {
                      if (!cm.unlimited && ef.getRemainingAmount(activeConsumableTarget.properties, false) <= 0.001) {
                        continue;
                      }
                      if (ef.type === "energy") {
                        if (
                          !pool ||
                          !pool.enabled ||
                          pool.infiniteEnergy ||
                          pool.getCurrentEnergy(char.properties) < pool.getMaxEnergy(char.properties) - 0.5
                        ) {
                          needsAnyEffect = true;
                        }
                      } else if (ef.type === "health") {
                        if (
                          hm &&
                          hm.enabled &&
                          hm.currentHpProp.get(char.properties) < hm.maxHpProp.get(char.properties) - 0.1
                        ) {
                          needsAnyEffect = true;
                        }
                      } else if (ef.type === "stamina") {
                        if (
                          pool &&
                          pool.enabled &&
                          pool.getCurrentStamina(char.properties) < pool.getMaxStamina(char.properties) - 0.5
                        ) {
                          needsAnyEffect = true;
                        }
                      }
                    }
                    isFullForToggle = !needsAnyEffect;
                  }
                }
                if (!isFullForToggle) {
                  isUsingItem = true;
                  (char as any).isConsumeStandbyFull = false;
                } else {
                  (char as any).isConsumeStandbyFull = true;
                }
              } else {
                (char as any)._isConsumeToggledOn = false;
                (char as any)._toggledConsumeItemId = null;
              }
            }
          } else {
            // Pure Hold Mode: eats strictly while holding Eat; stops immediately on release.
            if (isConsumeJustPressed) {
              (char as any)._consumePressDownTime = now;
              (char as any)._consumePressPromotedToHold = true;
              (char as any)._consumeHoldSessionActive = true;
              (char as any)._consumePressTriggeredGrab = false;
              if (isHandEmptyForEatGrab || canSwapNonFoodForEatGrab) {
                triggerEatGrab(false);
              }
            }

            if (isConsumeActive && !isConsumeTokenBlockedByOther) {
              (char as any)._consumeHoldSessionActive = true;
              if (canConsumeHeld && currentHeldItemId && !isDrop && !isSwap && !isThrow) {
                isUsingItem = true;
                (char as any)._isConsumeToggledOn = false;
                (char as any)._toggledConsumeItemId = null;
                claimSlot(effectiveConsumeSlot, b.id, "consume.bite", false);
              } else if (
                allowChainPickupOnHold &&
                (isHandEmptyForEatGrab || canSwapNonFoodForEatGrab)
              ) {
                triggerEatGrab(true);
              }
            } else {
              (char as any)._isConsumeToggledOn = false;
              (char as any)._toggledConsumeItemId = null;
              (char as any)._pendingConsumeAfterGrab = false;
              (char as any)._pendingConsumeTargetId = null;
              (char as any)._consumePressDownTime = null;
              (char as any)._consumePressStartedWhileEating = false;
              (char as any)._consumePressPromotedToHold = false;
              (char as any)._consumeHoldSessionActive = false;
              (char as any)._consumePressTriggeredGrab = false;
              (char as any)._consumePressStartedWithFoodInHand = false;
              (char as any)._consumePressInitialItemId = null;
              (char as any)._consumePressHadPreviousItem = false;
            }
          }

          // Fire Weapon / Shoot Gun (supports both hand-held guns and telekinetically held guns!)
          const activeGunObj =
            (char.heldObject?.gunModule && char.heldObject.gunModule.enabled ? char.heldObject : null) ||
            (char.telekineticTarget?.gunModule && char.telekineticTarget.gunModule.enabled ? char.telekineticTarget : null);
          const isHoldingGunItem = Boolean(activeGunObj);
          const isThrowOverrideActive = isHoldingGunItem && isGunThrowOverrideHeldPreEval;

          // If the button pressed to pick up or swap this item is STILL held down,
          // firing is strictly locked out until that button is fully released!

          const pickupCode = (char as any)._pickupPressCode;
          const fireCode = b.fireWeapon?.code;

          if (pickupCode) {
            if (isButtonCodePhysicallyDown(pickupCode)) {
              (char as any)._fireRequiresFreshPress = true;
              (char as any)._throwRequiresFreshPress = true;
            } else {
              // Physical release detected: clear the pickup lockout
              (char as any)._pickupPressCode = null;
            }
          }

          let isFireBlockedByCleaning = false;
          if ((char as any)._pickupPressCode && fireCode === (char as any)._pickupPressCode) {
            isFireBlockedByCleaning = true;
          }

          if ((char as any)._fireRequiresFreshPress) {
            if (fireCode && isButtonCodePhysicallyDown(fireCode)) {
              isFireBlockedByCleaning = true;
            } else {
              (char as any)._fireRequiresFreshPress = false;
            }
          }

          const isGunOverheated = Boolean(activeGunObj?.gunModule?.isOverheated);
          const isFireSlotHeldRaw = Boolean(
            !isTkElevationControlNow &&
            !isThrowOverrideActive &&
            !isFireBlockedByCleaning &&
            !slotConflictsWithActiveLaser(b.fireWeapon) &&
            !slotConflictsWithActiveVomit(b.fireWeapon) &&
            !char.isDying &&
            !char.isHeld &&
            b.fireWeapon && (
              isSlotActive(b.fireWeapon, "hold", false, b.id, "gun.fire") ||
              isSlotActive(b.fireWeapon, "down", false, b.id, "gun.fire")
            )
          );
          const isFireSlotActive = isFireSlotHeldRaw && !isGunOverheated;

          const isHoldingTkGunTrigger = Boolean(
            isHoldingGunItem &&
            activeGunObj &&
            activeGunObj === char.telekineticTarget &&
            !isThrowOverrideActive &&
            (isFireSlotHeldRaw || isTkObjectControlNow)
          );
          (char as any).isHoldingTkGunFire = isHoldingTkGunTrigger && !isTkRawAimLocked;
          if (isHoldingTkGunTrigger && activeGunObj && !isTkObjectControlNow && !isTkElevationControlNow) {
            if (!char.telekineticFrozenPos) {
              const tkMod = char.telekinesisModule;
              const savedTkForGun = (char as any)._tkCursorState as {
                targetId: string;
                worldPos: { x: number; y: number };
              } | null | undefined;
              const gunFreezeCenter =
                tkMoveEffModeForRecenter !== "rawVector" && savedTkForGun && savedTkForGun.targetId === activeGunObj.id
                  ? { x: savedTkForGun.worldPos.x, y: savedTkForGun.worldPos.y }
                  : {
                    x: activeGunObj.position.x - (tkMod?.appliedWaveOffsetX ?? 0),
                    y: activeGunObj.position.y - (tkMod?.appliedWaveOffsetY ?? 0),
                  };
              initTkScreenAnchor(gunFreezeCenter);
            } else {
              syncTkScreenAnchor(activeGunObj.position);
            }
          }

          // In Telekinetic Object Control Mode (or while holding a telekinetic gun trigger), continuously orient the floating gun toward compensated aim
          if (!execCtx.touchStates && !isTkRawAimLocked && (char.isTelekineticObjectControl || isHoldingTkGunTrigger) && char.telekineticTarget?.gunModule?.enabled) {
            const tkGun = char.telekineticTarget;
            const effAimGun = getEffectiveAimPos();
            const gunPlaneY = effAimGun.y + (tkGun.position.z ?? 0) * (execCtx.arena?.visualAltitudeScale ?? 0.5);
            const gDx = effAimGun.x - tkGun.position.x;
            const gDy = gunPlaneY - tkGun.position.y;
            if (Math.hypot(gDx, gDy) > 0.05) {
              (tkGun as any).facingAngle = BulletManager.calculateCompensatedAimDirection(
                tkGun.position.x,
                tkGun.position.y,
                effAimGun.x,
                gunPlaneY,
                tkGun.velocity?.x ?? 0,
                tkGun.velocity?.y ?? 0,
                tkGun.gunModule!.getBulletSpeed(tkGun.properties),
                (tkGun as any).facingAngle ?? char.facingAngle ?? 0
              ).angle;
            }
          }

          // Hold-to-shoot for Telekinetic Object Control Mode on a floating gun:
          // Holding objectControlTrigger freezes and aims the floating gun;
          // once the cursor is dragged past the aim deadzone from the frozen anchor, start continuous shooting.
          const isRemoteTkGunNow = Boolean(activeGunObj && activeGunObj === char.telekineticTarget);
          const effAimForGun = (
            isRemoteTkGunNow &&
            isTkObjectControlNow &&
            execCtx.gamepadStates &&
            effectiveAimMode === "rawVector" &&
            !rawAimProj.deflected
          )
            ? { x: rawOrigin.x, y: rawOrigin.y }
            : getEffectiveAimPos("directional");
          const isRemoteTkGun = isRemoteTkGunNow;
          const tkFreezeAnchor = (isRemoteTkGun && activeGunObj)
            ? (char.telekineticFrozenPos ?? activeGunObj.position)
            : null;
          const tkGunDragDist = (isRemoteTkGun && tkFreezeAnchor)
            ? Math.hypot(effAimForGun.x - tkFreezeAnchor.x, effAimForGun.y - tkFreezeAnchor.y)
            : 0;
          const tkGunShootDeadzone = activeGunObj
            ? Math.max(1.0, (activeGunObj.colliderRadius ?? 0.25) + 0.95)
            : 1.2;
          const isTkGunHoldFiring = Boolean(
            isHoldingGunItem &&
            isRemoteTkGun &&
            isTkObjectControlNow &&
            !isTkRawAimLocked &&
            !isThrowOverrideActive &&
            !isGunOverheated &&
            tkGunDragDist >= tkGunShootDeadzone
          );
          const canFireDirectSlot = isFireSlotActive && !(isRemoteTkGun && (isTkObjectControlNow || isTkRawAimLocked));
          const canHoldAimDirectSlot = isFireSlotHeldRaw && !(isRemoteTkGun && (isTkObjectControlNow || isTkRawAimLocked));
          const isTkGunHoldAimIntent = Boolean(
            isHoldingGunItem &&
            isRemoteTkGun &&
            isTkObjectControlNow &&
            !isTkRawAimLocked &&
            !isThrowOverrideActive &&
            tkGunDragDist >= tkGunShootDeadzone
          );
          const isHoldingGunAimOrFire = Boolean(
            isHoldingGunItem &&
            activeGunObj &&
            (canHoldAimDirectSlot || isTkGunHoldAimIntent) &&
            execCtx.arena
          );
          const canActuallyFireNow = !isGunOverheated && (canFireDirectSlot || isTkGunHoldFiring);
          const touchGunWid = execCtx.touchStates
            ? (getTouchWidgetId(b.touchGunAimVectorCode) || getTouchWidgetId(b.fireWeapon?.code))
            : null;
          if (execCtx.touchStates && (!touchGunWid || !execCtx.touchStates.isWidgetTouching(touchGunWid))) {
            (char as any)._touchGunHasDraggedAim = false;
            (char as any)._touchGunLockedAimAngle = null;
          }

          if (isHoldingGunAimOrFire && activeGunObj && execCtx.arena) {
            isGunAimFiring = true;
            (char as any).isHoldingGunFire = true;
            const gun = activeGunObj.gunModule!;
            const isRemoteGun = activeGunObj !== char.heldObject;
            const isRawHandGunMode = Boolean(isRawVectorControllerMode && !isRemoteGun);
            const isRawGunLockEnabled = Boolean(isRawHandGunMode && b.lockGunAimDirectionWhileFiring !== false);
            let effAim: { x: number; y: number };
            if (execCtx.touchStates && b.touchGunAimVectorCode) {
              const touchGunVisualOrigin = isRemoteGun
                ? {
                  x: activeGunObj.position.x,
                  y: activeGunObj.position.y - (activeGunObj.position.z ?? 0) * rawHoverScale,
                }
                : rawVisualOrigin;
              const gVec = getTouchVector(b.touchGunAimVectorCode);
              const gMag = Math.hypot(gVec.x, gVec.y);
              const gRawVec = touchGunWid ? getTouchVector(`Touch:${touchGunWid}:rawVector`) : { x: 0, y: 0 };
              const gRawMag = Math.hypot(gRawVec.x, gRawVec.y);
              const hasGunDragged = Boolean(touchGunWid && execCtx.touchStates.hasWidgetDraggedOut(touchGunWid));
              let resolvedTouchGunAngle: number;
              if (hasGunDragged) {
                if (gMag > 0.005 || gRawMag > 0.005) {
                  resolvedTouchGunAngle = gMag > 0.005 ? Math.atan2(gVec.y, gVec.x) : Math.atan2(gRawVec.y, gRawVec.x);
                  (char as any)._touchGunHasDraggedAim = true;
                  (char as any)._touchGunLockedAimAngle = resolvedTouchGunAngle;
                } else if (typeof (char as any)._touchGunLockedAimAngle === "number") {
                  resolvedTouchGunAngle = (char as any)._touchGunLockedAimAngle;
                } else {
                  resolvedTouchGunAngle = Math.hypot(moveX, moveY) > 0.05
                    ? Math.atan2(moveY, moveX)
                    : (char.lastMovementInputAngle ?? char.facingAngle ?? 0);
                }
              } else {
                resolvedTouchGunAngle = Math.hypot(moveX, moveY) > 0.05
                  ? Math.atan2(moveY, moveX)
                  : (char.lastMovementInputAngle ?? char.facingAngle ?? 0);
              }
              effAim = {
                x: touchGunVisualOrigin.x + Math.cos(resolvedTouchGunAngle) * 10.0,
                y: touchGunVisualOrigin.y + Math.sin(resolvedTouchGunAngle) * 10.0,
              };
              targetAimPos.x = effAim.x;
              targetAimPos.y = effAim.y;
              (char as any)._activeGunAimAngle = resolvedTouchGunAngle;
              (char as any)._touchGunAimPos = hasGunDragged
                ? {
                  x: touchGunVisualOrigin.x + Math.cos(resolvedTouchGunAngle) * 5.0,
                  y: touchGunVisualOrigin.y + Math.sin(resolvedTouchGunAngle) * 5.0,
                  active: true,
                }
                : { x: touchGunVisualOrigin.x, y: touchGunVisualOrigin.y, active: false };
            } else if (isRawHandGunMode) {
              let resolvedGunAngle: number;
              if (rawAimProj.deflected) {
                resolvedGunAngle = Math.atan2(rawAimProj.dirY, rawAimProj.dirX);
                if (isRawGunLockEnabled) {
                  (char as any)._lockedGunAimAngle = resolvedGunAngle;
                }
                effAim = getEffectiveAimPos("directional");
              } else {
                if (isRawGunLockEnabled && typeof (char as any)._lockedGunAimAngle === "number") {
                  resolvedGunAngle = (char as any)._lockedGunAimAngle;
                } else {
                  const gpLs = execCtx.gamepadStates
                    ? ((execCtx.gamepadStates as any)?.leftStick ?? execCtx.getGamepadAxis(execCtx.gamepadStates.slotIndex, "LeftStick"))
                    : null;
                  if (gpLs && Math.hypot(gpLs.x, gpLs.y) > 0.08) {
                    resolvedGunAngle = Math.atan2(gpLs.y, gpLs.x);
                  } else if (Math.hypot(moveX, moveY) > 0.05) {
                    resolvedGunAngle = Math.atan2(moveY, moveX);
                  } else {
                    resolvedGunAngle = char.facingAngle ?? 0;
                  }
                }
                const projFwd = projectDirectionToViewport(rawVisualOrigin, resolvedGunAngle, 0.55, activeCursorVp, execCtx.arena, 10);
                const dirDist = Math.max(8.0, Math.hypot(projFwd.x - rawVisualOrigin.x, projFwd.y - rawVisualOrigin.y));
                effAim = {
                  x: rawVisualOrigin.x + Math.cos(resolvedGunAngle) * dirDist,
                  y: rawVisualOrigin.y + Math.sin(resolvedGunAngle) * dirDist,
                };
              }
              (char as any)._activeGunAimAngle = resolvedGunAngle;
            } else {
              (char as any)._activeGunAimAngle = null;
              effAim = getEffectiveAimPos("directional");
              if (execCtx.touchStates && !b.touchGunAimVectorCode) {
                (char as any)._touchGunAimPos = { x: rawVisualOrigin.x, y: rawVisualOrigin.y, active: false };
              }
            }
            const emitter = isRemoteGun ? activeGunObj : char;
            const originX = isRemoteGun ? activeGunObj.position.x : char.position.x;
            const originY = isRemoteGun ? activeGunObj.position.y : char.position.y;
            const gunHoverScale = execCtx.arena?.visualAltitudeScale ?? 0.5;
            const planeAimY = effAim.y + (emitter.position.z ?? 0) * gunHoverScale;
            const aimDx = effAim.x - originX;
            const aimDy = planeAimY - originY;
            const gunSpeed = gun.getBulletSpeed(activeGunObj.properties);
            const targetAimAngle = Math.hypot(aimDx, aimDy) > 0.05
              ? BulletManager.calculateCompensatedAimDirection(
                originX,
                originY,
                effAim.x,
                planeAimY,
                emitter.velocity?.x ?? 0,
                emitter.velocity?.y ?? 0,
                gunSpeed,
                char.facingAngle ?? 0
              ).angle
              : (char.facingAngle ?? 0);

            if (!isRemoteGun) {
              // Immediately snap character facing direction to compensated aim target and sync hand gun position
              char.facingAngle = targetAimAngle;
              gunAimFacingAngle = targetAimAngle;
              const heldPos = char.calculateHeldObjectPosition(execCtx.arena);
              activeGunObj.position.x = heldPos.x;
              activeGunObj.position.y = heldPos.y;
              activeGunObj.position.z = heldPos.z;
            } else {
              (activeGunObj as any).facingAngle = targetAimAngle;
              gunAimFacingAngle = targetAimAngle;
            }

            let shot: ReturnType<BulletManager["fireBullet"]> = null;
            if (canActuallyFireNow) {
              isUsingItem = true;
              (char as any).isFiringWeapon = true;
              const gunScreenAim = effAim;
              shot = BulletManager.getInstance().fireBullet(char, gun, gunScreenAim, execCtx.arena, activeGunObj);
              if (shot) {
                (char as any)._lastThrowRecoilTime = performance.now();
                firedBullet = {
                  bulletId: shot.id,
                  gunObjectId: activeGunObj.id,
                  aimX: gunScreenAim.x,
                  aimY: gunScreenAim.y,
                  x: shot.x,
                  y: shot.y,
                  z: shot.z,
                  vx: shot.vx,
                  vy: shot.vy,
                  vz: shot.vz,
                  gunFacingAngle: (activeGunObj as any).facingAngle ?? char.facingAngle,
                };
              }
            } else {
              // Keep isFiringWeapon false while overheated so GunModule.update cools down normally
              (char as any).isFiringWeapon = false;
            }
            if (canHoldAimDirectSlot && b.fireWeapon) {
              claimSlot(b.fireWeapon, b.id, "gun.fire", Boolean(shot));
            } else if (tkObjCtrlSlot) {
              claimSlot(tkObjCtrlSlot, tkControlBlock?.id || b.id, "gun.fire", Boolean(shot));
            }
          } else {
            (char as any).isFiringWeapon = false;
            (char as any).isHoldingGunFire = false;
            (char as any)._lockedGunAimAngle = null;
            (char as any)._activeGunAimAngle = null;
            if (execCtx.touchStates && isHoldingGunItem && activeGunObj && b.touchGunAimVectorCode) {
              const isRemoteTouchGun = activeGunObj === char.telekineticTarget;
              const touchGunVisualOrigin = isRemoteTouchGun
                ? {
                  x: activeGunObj.position.x,
                  y: activeGunObj.position.y - (activeGunObj.position.z ?? 0) * rawHoverScale,
                }
                : rawVisualOrigin;
              const gVec = getTouchVector(b.touchGunAimVectorCode);
              const gMag = Math.hypot(gVec.x, gVec.y);
              const gRawVec = touchGunWid ? getTouchVector(`Touch:${touchGunWid}:rawVector`) : { x: 0, y: 0 };
              const gRawMag = Math.hypot(gRawVec.x, gRawVec.y);
              const hasGunDragged = Boolean(touchGunWid && execCtx.touchStates.hasWidgetDraggedOut(touchGunWid));
              let aimAngle: number | null = null;
              if (hasGunDragged) {
                if (gMag > 0.005 || gRawMag > 0.005) {
                  aimAngle = gMag > 0.005 ? Math.atan2(gVec.y, gVec.x) : Math.atan2(gRawVec.y, gRawVec.x);
                  (char as any)._touchGunHasDraggedAim = true;
                  (char as any)._touchGunLockedAimAngle = aimAngle;
                } else if (typeof (char as any)._touchGunLockedAimAngle === "number") {
                  aimAngle = (char as any)._touchGunLockedAimAngle;
                }
              }
              if (aimAngle !== null) {
                if (isRemoteTouchGun) {
                  (activeGunObj as any).facingAngle = aimAngle;
                  (char as any).isHoldingTkGunFire = true;
                } else {
                  char.facingAngle = aimAngle;
                }
                gunAimFacingAngle = aimAngle;
                isGunAimFiring = true;
                (char as any)._activeGunAimAngle = aimAngle;
                if (activeGunObj === char.heldObject) {
                  const heldPos = char.calculateHeldObjectPosition(execCtx.arena);
                  activeGunObj.position.x = heldPos.x;
                  activeGunObj.position.y = heldPos.y;
                  activeGunObj.position.z = heldPos.z;
                }
                (char as any)._touchGunAimPos = {
                  x: touchGunVisualOrigin.x + Math.cos(aimAngle) * 5.0,
                  y: touchGunVisualOrigin.y + Math.sin(aimAngle) * 5.0,
                  active: true,
                };
              } else {
                (char as any)._touchGunAimPos = { x: touchGunVisualOrigin.x, y: touchGunVisualOrigin.y, active: false };
              }
            } else if (execCtx.touchStates) {
              (char as any)._touchGunAimPos = { x: rawVisualOrigin.x, y: rawVisualOrigin.y, active: false };
            }
            if (isFireSlotHeldRaw && isHoldingGunItem && b.fireWeapon) {
              claimSlot(b.fireWeapon, b.id, "gun.fire", false);
            } else if (isHoldingTkGunTrigger && tkObjCtrlSlot) {
              claimSlot(tkObjCtrlSlot, tkControlBlock?.id || b.id, "gun.fire", false);
            }
          }
          break;
        }

        case "facing": {
          const b = block as FacingControlBlock;
          if (execCtx.touchStates && b.touchAimVectorCode) {
            const fVec = getTouchVector(b.touchAimVectorCode);
            if (Math.hypot(fVec.x, fVec.y) > 0.01) {
              char.facingAngle = Math.atan2(fVec.y, fVec.x);
              break;
            }
          }
          let moveFacingAngle: number | null = Math.hypot(moveX, moveY) > 0.05 ? Math.atan2(moveY, moveX) : null;
          if (moveFacingAngle === null && execCtx.gamepadStates && flightControlBlock?.mode === "stickDirectionDriveButton") {
            const gpLeftStick = (execCtx.gamepadStates as any)?.leftStick ?? execCtx.getGamepadAxis(execCtx.gamepadStates.slotIndex, "LeftStick");
            if (gpLeftStick && Math.hypot(gpLeftStick.x, gpLeftStick.y) > 0.08) {
              moveFacingAngle = Math.atan2(gpLeftStick.y, gpLeftStick.x);
            }
          }
          // If floating an object with telekinesis, face movement direction when moving, otherwise face the floating object
          if (char.telekineticTarget && (tkControlBlock?.faceHeldObject ?? true)) {
            if (moveFacingAngle !== null) {
              char.facingAngle = moveFacingAngle;
              break;
            }
            const tkDx = char.telekineticTarget.position.x - char.position.x;
            const tkDy = char.telekineticTarget.position.y - char.position.y;
            if (Math.hypot(tkDx, tkDy) > 0.05) {
              char.facingAngle = Math.atan2(tkDy, tkDx);
              break;
            }
          }
          // When actively aiming and shooting a hand-held gun, preserve the gun aim facing angle
          if (isGunAimFiring) {
            break;
          }
          // Flying characters face the direction they are flying (input first, then air velocity)
          if (char.hasFlight && (flightControlBlock?.faceFlightDirection ?? true)) {
            if (moveFacingAngle !== null) {
              char.facingAngle = moveFacingAngle;
            } else if (!char.isRestingOnSurface && Math.hypot(char.velocity.x, char.velocity.y) > 0.15) {
              char.facingAngle = Math.atan2(char.velocity.y, char.velocity.x);
            }
            break;
          }
          // Left stick should not change character direction when moving cursor
          if (isSteerCursorActive || char.isSteeringCursor) {
            break;
          }
          const resolveMouseWorldFacingAngle = (): number | null => {
            const aimDx = targetAimPos.x - char.position.x;
            const aimDy = targetAimPos.y - char.position.y;
            if (Math.hypot(aimDx, aimDy) <= 0.05) return null;
            return Math.atan2(aimDy, aimDx);
          };
          const activeHeadingOverride = (flightHandledHorizontal && flightControlBlock)
            ? { mode: flightControlBlock.mode || (execCtx.gamepadStates ? "analogStick" : "wasd"), faceDir: flightControlBlock.faceFlightDirection !== false }
            : (rollHandledHorizontal && rollControlBlock)
              ? { mode: rollControlBlock.mode || (execCtx.gamepadStates ? "analogStick" : "wasd"), faceDir: rollControlBlock.faceRollDirection !== false }
              : null;
          if (execCtx.gamepadStates) {
            const meleeBlkFacing = blocks.find((blk) => blk.enabled && blk.type === "melee") as MeleeControlBlock | undefined;
            const tpBlkFacing = blocks.find((blk) => blk.enabled && blk.type === "telepunch") as TelepunchControlBlock | undefined;
            const canFaceAimOnGamepad = Boolean(
              isLaserAiming ||
              isLaserFiring ||
              isVomitAiming ||
              isAimingTrajectory ||
              isThrowOrShoveActivePreEval ||
              isGunAimFiring ||
              isFireWeaponDownPreEval ||
              char.isChargingShove ||
              ((isMeleeRequested || isMeleePreEval) && !meleeBlkFacing?.punchInMovementDirection) ||
              ((isTelepunchRequested || isTelepunchPreEval) && !tpBlkFacing?.punchInMovementDirection)
            );
            if (canFaceAimOnGamepad && effectiveAimMode === "rawVector" && rawAimProj.deflected) {
              char.facingAngle = Math.atan2(rawAimProj.dirY, rawAimProj.dirX);
              break;
            }
            if (canFaceAimOnGamepad && (effectiveAimMode === "cursor" || isRightStickCursorActive) && b.mode === "mouseWorldPos") {
              const angle = resolveMouseWorldFacingAngle();
              if (angle !== null) {
                char.facingAngle = angle;
              }
              break;
            }
            if (activeHeadingOverride) {
              if (!activeHeadingOverride.faceDir) {
                break;
              }
              if (
                activeHeadingOverride.mode === "stickDirectionDriveButton" ||
                activeHeadingOverride.mode === "walkToMouse" ||
                activeHeadingOverride.mode === "analogStick"
              ) {
                break;
              }
              if (Math.hypot(moveX, moveY) > 0.05) {
                char.facingAngle = Math.atan2(moveY, moveX);
              }
              break;
            }
            if (char.locomotionMode === "roll" && !rollInheritsWalk) {
              break;
            }
            const gpLocoBlock = blocks.find((blk) => blk.enabled && (blk.type === "locomotion" || blk.type === "walkSprint" || blk.type === "rollMovement")) as (WalkSprintControlBlock | RollMovementControlBlock) | undefined;
            if (gpLocoBlock?.mode === "stickDirectionDriveButton") {
              // Facing is already set by left stick heading in locomotion block
              break;
            }
            const gpLeftStick = (execCtx.gamepadStates as any)?.leftStick ?? execCtx.getGamepadAxis(execCtx.gamepadStates.slotIndex, "LeftStick");
            if (gpLeftStick && Math.hypot(gpLeftStick.x, gpLeftStick.y) > 0.08) {
              char.facingAngle = Math.atan2(gpLeftStick.y, gpLeftStick.x);
            } else if (Math.hypot(moveX, moveY) > 0.05) {
              char.facingAngle = Math.atan2(moveY, moveX);
            }
          } else if (b.mode === "mouseWorldPos") {
            const angle = resolveMouseWorldFacingAngle();
            if (angle !== null) {
              char.facingAngle = angle;
            }
          } else if (b.mode === "fromMovement") {
            if (activeHeadingOverride && !activeHeadingOverride.faceDir) {
              break;
            }
            if (Math.hypot(moveX, moveY) > 0.05) {
              char.facingAngle = Math.atan2(moveY, moveX);
            }
          }
          break;
        }

        case "locomotionStance": {
          const b = block as LocomotionStanceControlBlock;
          const isButtonDown = (slot?: BlockInputSlot | null) => {
            if (!slot || !slot.code) return false;
            if (!isSlotStageSatisfied(slot) || isSlotStageLocked(slot)) return false;
            const isPhysDown = isButtonCodePhysicallyDown(slot.code);
            const gatesDown = !slot.gateButtons?.length || slot.gateButtons.every((g) => tokens.isDown(g));
            return isPhysDown && gatesDown;
          };

          const isJustPressed = (slot?: BlockInputSlot | null, actionKey: string = "") => {
            if (!slot || !slot.code) return false;
            const isDown = isButtonDown(slot);
            const stateKey = `_prevStanceDown_${b.id}_${actionKey}`;
            const wasDown = Boolean((char as any)[stateKey]);
            (char as any)[stateKey] = isDown;
            return isDown && !wasDown;
          };

          // 1. Cycle Trigger (e.g. KeyC or GamepadLB)
          if (isJustPressed(b.cycleTrigger, "cycle")) {
            char.cycleLocomotionMode();
            claimSlot(b.cycleTrigger, b.id, "locomotion.cycleStance", true);
          }

          // 2. Direct Stance Triggers
          const walkPressed = isJustPressed(b.walkTrigger, "walk");
          const isThrowCancelConflict = Boolean(
            b.walkTrigger?.code &&
            throwBlockForPreEval?.cancelTrigger?.code === b.walkTrigger.code &&
            (char.isChargingThrow ||
              char.isAimingTrajectory ||
              char.isHoldingThrowRelease ||
              char.isTriggerPullThrowing ||
              char.isAimingWallClear ||
              char.isChargingShove)
          );
          if (walkPressed && char.locomotionMode !== "walk" && !isThrowCancelConflict) {
            char.locomotionMode = "walk";
            claimSlot(b.walkTrigger, b.id, "locomotion.stanceWalk", true);
          }
          const rollPressed = isJustPressed(b.rollTrigger, "roll");
          if (rollPressed && char.locomotionMode !== "roll") {
            char.locomotionMode = "roll";
            claimSlot(b.rollTrigger, b.id, "locomotion.stanceRoll", true);
          }
          const flyPressed = isJustPressed(b.flyTrigger, "fly");
          if (flyPressed && char.locomotionMode !== "fly") {
            char.locomotionMode = "fly";
            claimSlot(b.flyTrigger, b.id, "locomotion.stanceFly", true);
          }

          // 3. Hold-to-shift trigger
          if (b.shiftTrigger && b.holdToShiftMode && b.holdToShiftMode !== "none") {
            const isShiftDown = isButtonDown(b.shiftTrigger);
            const shiftStateKey = `_isHoldingStanceShift_${b.id}`;
            if (isShiftDown) {
              if (!(char as any)[shiftStateKey]) {
                (char as any)[shiftStateKey] = true;
                (char as any)[`_preShiftStance_${b.id}`] = char.locomotionMode;
                char.locomotionMode = b.holdToShiftMode;
              }
            } else {
              if ((char as any)[shiftStateKey]) {
                (char as any)[shiftStateKey] = false;
                const prev = (char as any)[`_preShiftStance_${b.id}`] ?? "walk";
                char.locomotionMode = prev;
              }
            }
          }
          // Recompute stance-gated disabled control modules immediately so stance changes take effect this frame
          activeDisabledByStance = getStanceDisabledBlockTypes(resolvedBlocks, char.locomotionMode);
          rollInheritsWalk = Boolean(char.locomotionMode === "roll" && rollControlBlock?.mode === "inheritLocomotion");
          break;
        }
      }
    }

    // Release pointer lock if no block needed raw dragging this frame
    if (!activeRawDragThisFrame && input.isRawDragging && this.activeRawDragBlockId) {
      input.endRawDrag();
      this.activeRawDragBlockId = null;
    }

    // Sync character intent states
    const wasVomitAiming = Boolean(char.isVomitAiming);
    char.isAimingTrajectory = isAimingTrajectory;
    char.isLaserAiming = isLaserAiming;
    char.isLaserFiring = isLaserFiring;
    char.isMeleeRequested = isMeleeRequested;
    char.isTelepunchRequested = isTelepunchRequested;
    char.isSlamHeld = isSlamHeld;
    char.isVomitAiming = isVomitAiming;
    char.isAutoBarfPreview = isAutoBarfPreview;
    char.isVomitRequested = isVomitRequested;
    char.isVomitDepositing = isVomitDepositing;
    char.vomitDepositRateWatts = vomitDepositRateWatts;
    char.vomitDepositTargetCapEnergy = vomitDepositTargetCapEnergy;
    if (isVomitDepositing) {
      isUsingItem = false;
      char.isUsingItem = false;
      (char as any)._isConsumeToggledOn = false;
      (char as any)._toggledConsumeItemId = null;
    }
    if (wasVomitAiming && !isVomitAiming && !isVomitRequested && !isAimingTrajectory) {
      char.activeTrajectory = null;
    }
    if (!isVomitAiming && !isVomitRequested) {
      (char as any).isChargingVomitSize = false;
      (char as any).vomitSizeChargeStartTime = null;
      (char as any).vomitSizeChargeProgress = 0;
      (char as any).vomitPreviewGlobPos = null;
      (char as any).vomitPreviewGlobRadius = 0;
    }

    // Track active movement input heading and return to input movement facing when not actively shooting a held gun
    let activeInputMoveAngle: number | null = null;
    if (Math.hypot(moveX, moveY) > 0.05) {
      activeInputMoveAngle = Math.atan2(moveY, moveX);
    } else if (execCtx.gamepadStates) {
      const gpLeftStick = (execCtx.gamepadStates as any)?.leftStick ?? execCtx.getGamepadAxis(execCtx.gamepadStates.slotIndex, "LeftStick");
      if (
        gpLeftStick &&
        Math.hypot(gpLeftStick.x, gpLeftStick.y) > 0.08 &&
        (locoBlock?.mode === "stickDirectionDriveButton" ||
          flightControlBlock?.mode === "stickDirectionDriveButton" ||
          rollControlBlock?.mode === "stickDirectionDriveButton")
      ) {
        activeInputMoveAngle = Math.atan2(gpLeftStick.y, gpLeftStick.x);
      }
    }
    if (activeInputMoveAngle !== null) {
      char.lastMovementInputAngle = activeInputMoveAngle;
    }

    const wasGunAimFiring = Boolean((char as any)._wasGunAimFiring);
    (char as any)._wasGunAimFiring = isGunAimFiring;

    const activeFacingBlock = resolvedBlocks.find((blk) => blk.enabled && !activeDisabledByStance.has(blk.type) && blk.type === "facing") as FacingControlBlock | undefined;
    const activeMeleeBlock = resolvedBlocks.find((blk) => blk.enabled && !activeDisabledByStance.has(blk.type) && blk.type === "melee") as MeleeControlBlock | undefined;
    const meleePunchInMovementDir = Boolean(activeMeleeBlock?.punchInMovementDirection);
    const activeTelepunchBlock = resolvedBlocks.find((blk) => blk.enabled && !activeDisabledByStance.has(blk.type) && blk.type === "telepunch") as TelepunchControlBlock | undefined;
    const telepunchInMovementDir = Boolean(activeTelepunchBlock?.punchInMovementDirection);
    const canFaceAimPost = Boolean(
      !execCtx.gamepadStates ||
      isAutoBarfActive ||
      isAutoBarfPreview ||
      isLaserAiming ||
      isLaserFiring ||
      isVomitAiming ||
      isAimingTrajectory ||
      isGunAimFiring ||
      char.isChargingShove ||
      (isMeleeRequested && !meleePunchInMovementDir) ||
      (isTelepunchRequested && !telepunchInMovementDir)
    );
    const isMouseWorldFacingMode = Boolean(
      activeFacingBlock?.mode === "mouseWorldPos" &&
      canFaceAimPost &&
      (!execCtx.gamepadStates || isRightStickCursorActive || effectiveAimMode === "cursor")
    );
    const activeHorizontalMode = flightHandledHorizontal
      ? (flightControlBlock?.mode || (execCtx.gamepadStates ? "analogStick" : "wasd"))
      : rollHandledHorizontal
        ? (rollControlBlock?.mode || (execCtx.gamepadStates ? "analogStick" : "wasd"))
        : locoBlock?.mode;
    const isWalkToMouseMode = activeHorizontalMode === "walkToMouse";
    const latestMovePunchAngle = activeInputMoveAngle ?? char.lastMovementInputAngle ?? char.facingAngle ?? 0;
    const isAnyOtherAimActive = Boolean(
      isLaserAiming ||
      isLaserFiring ||
      isVomitAiming ||
      (isMeleeRequested && !meleePunchInMovementDir) ||
      (isTelepunchRequested && !telepunchInMovementDir) ||
      isAimingTrajectory ||
      char.isChargingShove ||
      isSteerCursorActive ||
      char.isSteeringCursor ||
      (char.telekineticTarget && (tkControlBlock?.faceHeldObject ?? true))
    );
    const shouldSuppressMoveFacing =
      (flightHandledHorizontal && flightControlBlock?.faceFlightDirection === false) ||
      (rollHandledHorizontal && rollControlBlock?.faceRollDirection === false);

    if (
      (wasGunAimFiring || Boolean(char.heldObject?.gunModule?.enabled)) &&
      !isGunAimFiring &&
      !isAnyOtherAimActive &&
      !isMouseWorldFacingMode &&
      !isWalkToMouseMode &&
      !shouldSuppressMoveFacing
    ) {
      if (activeInputMoveAngle !== null) {
        char.facingAngle = activeInputMoveAngle;
      } else if (wasGunAimFiring && char.lastMovementInputAngle !== undefined) {
        const isAirborneCoastFlight = Boolean(
          char.hasFlight && !char.isRestingOnSurface && Math.hypot(char.velocity.x, char.velocity.y) > 0.15
        );
        if (!isAirborneCoastFlight) {
          char.facingAngle = char.lastMovementInputAngle;
        }
      }
    }

    if (
      ((isMeleeRequested && meleePunchInMovementDir) || (isTelepunchRequested && telepunchInMovementDir)) &&
      !isLaserAiming &&
      !isLaserFiring &&
      !isVomitAiming &&
      !isAimingTrajectory &&
      !isGunAimFiring &&
      !char.isChargingShove &&
      !(char.telekineticTarget && (tkControlBlock?.faceHeldObject ?? true))
    ) {
      char.facingAngle = latestMovePunchAngle;
    }

    const isRawLaserLockMode = Boolean(
      execCtx.gamepadStates &&
      effectiveAimMode === "rawVector" &&
      !isSteerCursorActive &&
      !char.isSteeringCursor &&
      !isRightStickCursorActive &&
      laserBlock &&
      laserBlock.lockAimDirectionWhileAiming !== false
    );
    if ((isLaserAiming || isLaserFiring) && isRawLaserLockMode) {
      if (rawAimProj.deflected) {
        (char as any)._lockedLaserAimAngle = Math.atan2(rawAimProj.dirY, rawAimProj.dirX);
      }
    } else {
      (char as any)._lockedLaserAimAngle = null;
    }
    const lockedLaserAimAngle: number | null =
      (isLaserAiming || isLaserFiring) && isRawLaserLockMode && typeof (char as any)._lockedLaserAimAngle === "number"
        ? (char as any)._lockedLaserAimAngle
        : null;

    const isTkGunAimingPost = Boolean(
      char.telekineticTarget?.gunModule?.enabled &&
      !isTkRawAimLocked &&
      !isGunThrowOverrideHeldPreEval &&
      (isGunAimFiring || Boolean((char as any).isHoldingTkGunFire) || isTkObjectControlNow || char.isTelekineticObjectControl)
    );
    const isTkThrowAimingPost = Boolean(
      char.telekineticTarget &&
      !isTkRawAimLocked &&
      !isTkEnergyCutoff &&
      !isTkGunAimingPost &&
      (isAimingTrajectory ||
        char.isChargingThrow ||
        char.isHoldingThrowRelease ||
        char.isAimingWallClear ||
        char.isTriggerPullThrowing ||
        char.isPowerThrowCharging ||
        isTkObjectControlNow ||
        char.isTelekineticObjectControl)
    );

    // Face toward aim target if aiming trajectory, laser, vomit, melee, telepunch, gun, or charging shove:
    // In Cursor Mode (or Mouse/Keyboard): character faces towards cursor.
    // In Raw Direction Mode on Gamepad: character strictly maintains stick-directed facing angle.
    if (
      isAutoBarfActive ||
      isAutoBarfPreview ||
      isLaserAiming ||
      isLaserFiring ||
      isVomitAiming ||
      (isMeleeRequested && !meleePunchInMovementDir) ||
      (isTelepunchRequested && !telepunchInMovementDir) ||
      isAimingTrajectory ||
      isGunAimFiring ||
      char.isChargingShove ||
      isTkGunAimingPost ||
      isTkThrowAimingPost
    ) {
      if ((isAutoBarfActive || isAutoBarfPreview) && autoBarfAimAngle !== null) {
        char.facingAngle = autoBarfAimAngle;
      } else if (isGunAimFiring && !char.telekineticTarget) {
        if (gunAimFacingAngle !== null) {
          char.facingAngle = gunAimFacingAngle;
        } else {
          const effAim = getEffectiveAimPos();
          const planeAimY = effAim.y + (char.position.z ?? 0) * (execCtx.arena?.visualAltitudeScale ?? 0.5);
          const aimDx = effAim.x - char.position.x;
          const aimDy = planeAimY - char.position.y;
          if (Math.hypot(aimDx, aimDy) > 0.05 && char.heldObject?.gunModule) {
            char.facingAngle = BulletManager.calculateCompensatedAimDirection(
              char.position.x,
              char.position.y,
              effAim.x,
              planeAimY,
              char.velocity?.x ?? 0,
              char.velocity?.y ?? 0,
              char.heldObject.gunModule.getBulletSpeed(char.heldObject.properties),
              char.facingAngle ?? 0
            ).angle;
          }
        }
      } else if (char.telekineticTarget) {
        if (isTkGunAimingPost) {
          const tkGunAngle = gunAimFacingAngle ??
            (typeof (char.telekineticTarget as any).facingAngle === "number"
              ? ((char.telekineticTarget as any).facingAngle as number)
              : null);
          if (tkGunAngle !== null) {
            char.facingAngle = tkGunAngle;
          }
        } else if (isTkThrowAimingPost) {
          if (char.throwStyleMode === "power" && char.powerThrowAimAngle !== null) {
            char.facingAngle = char.powerThrowAimAngle;
          } else if (execCtx.gamepadStates && effectiveAimMode === "rawVector" && !isSteerCursorActive && !char.isSteeringCursor) {
            if (rawAimProj.deflected) {
              char.facingAngle = Math.atan2(rawAimProj.dirY, rawAimProj.dirX);
            } else if (getLockedThrowAimAngle() !== null) {
              char.facingAngle = getLockedThrowAimAngle()!;
            } else if (activeInputMoveAngle !== null) {
              char.facingAngle = activeInputMoveAngle;
            }
          } else {
            const effAimTk = getEffectiveAimPos();
            const hoverScaleTk = execCtx.arena?.visualAltitudeScale ?? 0.5;
            const tkAimDx = effAimTk.x - char.telekineticTarget.position.x;
            const tkAimDy = effAimTk.y - (char.telekineticTarget.position.y - (char.telekineticTarget.position.z ?? 0) * hoverScaleTk);
            if (Math.hypot(tkAimDx, tkAimDy) > 0.05) {
              char.facingAngle = Math.atan2(tkAimDy, tkAimDx);
            }
          }
        } else if (tkControlBlock?.faceHeldObject ?? true) {
          if (activeInputMoveAngle !== null) {
            char.facingAngle = activeInputMoveAngle;
          } else {
            const tkDx = char.telekineticTarget.position.x - char.position.x;
            const tkDy = char.telekineticTarget.position.y - char.position.y;
            if (Math.hypot(tkDx, tkDy) > 0.05) {
              char.facingAngle = Math.atan2(tkDy, tkDx);
            }
          }
        }
      } else if (isSteerCursorActive || char.isSteeringCursor || isRightStickCursorActive || (execCtx.gamepadStates && effectiveAimMode === "cursor")) {
        const aimDx = targetAimPos.x - char.position.x;
        const aimDy = targetAimPos.y - char.position.y;
        if (Math.hypot(aimDx, aimDy) > 0.05) {
          char.facingAngle = Math.atan2(aimDy, aimDx);
          if (isAimingTrajectory) {
            char.lastThrowAimAngle = char.facingAngle;
          }
        }
      } else if (execCtx.gamepadStates && effectiveAimMode === "rawVector" && rawAimProj.deflected) {
        char.facingAngle = Math.atan2(rawAimProj.dirY, rawAimProj.dirX);
        if (isAimingTrajectory) {
          char.lastThrowAimAngle = char.facingAngle;
        }
      } else if (lockedLaserAimAngle !== null) {
        char.facingAngle = lockedLaserAimAngle;
      } else if ((isAimingTrajectory || char.isChargingShove) && getLockedThrowAimAngle() !== null) {
        char.facingAngle = getLockedThrowAimAngle()!;
        if (isAimingTrajectory) {
          char.lastThrowAimAngle = char.facingAngle;
        }
      } else if (!execCtx.gamepadStates) {
        const aimDx = targetAimPos.x - char.position.x;
        const aimDy = targetAimPos.y - char.position.y;
        if (Math.hypot(aimDx, aimDy) > 0.05) {
          char.facingAngle = Math.atan2(aimDy, aimDx);
          if (isAimingTrajectory) {
            char.lastThrowAimAngle = char.facingAngle;
          }
        }
      }
    }

    // Normalize movement vector if diagonal/stick exceeded 1.0
    const moveLen = Math.hypot(moveX, moveY);
    if (moveLen > 1.0) {
      moveX /= moveLen;
      moveY /= moveLen;
    }

    // Cancel sprint (both hold and toggle) whenever movement input stops
    if (moveLen < 0.05) {
      isSprinting = false;
      char.setSprinting(false);
    }

    // Direct guarantee for Telekinetic Object Control charge-and-release throw (even if Throw block is absent or in another mode)
    const isTkNonGunTarget = Boolean(
      !isTkEnergyCutoff &&
      char.telekineticTarget &&
      !char.heldObject &&
      !char.grappledTarget &&
      !(char.telekineticTarget.gunModule && char.telekineticTarget.gunModule.enabled)
    );
    if (
      isTkObjectControlNow &&
      isTkNonGunTarget &&
      !isTkRawAimLocked &&
      !exitedWhileAwaitingTkRecenter &&
      !wasThrowCanceledThisFrame &&
      !(char as any)._throwRequiresFreshPress &&
      !char.isChargingThrow &&
      !char.isHoldingThrowRelease
    ) {
      isAimingTrajectory = true;
      char.isAimingTrajectory = true;
      char.isChargingThrow = true;
      if (!char.throwChargeStartTime) {
        char.throwChargeStartTime = now;
      }
    } else if (
      wasTkObjectControlActive &&
      !isTkObjectControlNow &&
      isTkNonGunTarget &&
      !isTkRawAimLocked &&
      !exitedWhileAwaitingTkRecenter &&
      !wasThrowCanceledThisFrame &&
      !(char as any)._throwRequiresFreshPress &&
      !isThrow &&
      !isStickReleaseThrowModeActive
    ) {
      const tkObj = char.telekineticTarget!;
      const effAim = getEffectiveAimPos();
      const distToAim = Math.hypot(effAim.x - tkObj.position.x, effAim.y - tkObj.position.y);
      const cancelDist = Math.max(0.55, (tkObj.colliderRadius ?? 0.25) + 0.3);
      if (distToAim >= cancelDist && !char.isThrowCancelZone) {
        isThrow = true;
      }
    }

    if (
      isThrow &&
      isTkEnergyCutoff &&
      char.telekineticTarget &&
      !char.heldObject &&
      !char.grappledTarget
    ) {
      isThrow = false;
      char.activeTrajectory = null;
      char.isThrowCancelZone = false;
    }

    if (
      isThrow &&
      !isTkEnergyCutoff &&
      char.telekineticTarget &&
      !char.heldObject &&
      !char.grappledTarget &&
      !char.activeTrajectory?.launchVel &&
      execCtx.arena
    ) {
      const prevCtrl = char.isTelekineticObjectControl;
      char.isTelekineticObjectControl = true;
      ThrowCapability.updateTrajectoryPreview(
        char,
        true,
        stickReleaseThrowAimState.pos ?? getEffectiveAimPos(),
        true,
        false,
        execCtx.arena,
        execCtx.arena.entities
      );
      char.isTelekineticObjectControl = prevCtrl;
    }

    // Ensure 1-frame quick-tap Power Throws always populate a horizontal launchVel before execution
    if (
      isThrow &&
      char.throwStyleMode === "power" &&
      (char.heldObject || char.grappledTarget) &&
      !char.activeTrajectory?.launchVel &&
      execCtx.arena
    ) {
      ThrowCapability.updateTrajectoryPreview(
        char,
        true,
        stickReleaseThrowAimState.pos ?? getEffectiveAimPos(),
        true,
        false,
        execCtx.arena,
        execCtx.arena.entities
      );
    }

    const isAiming = !isEditMode && (isLaserAiming || isVomitAiming || isAimingTrajectory || isGunAimFiring || Boolean(char.isChargingShove));
    const preExitThrowAimPos = isThrow ? (stickReleaseThrowAimState.pos ? { ...stickReleaseThrowAimState.pos } : { ...getEffectiveAimPos() }) : null;
    const kLaunchVel = isThrow && char.activeTrajectory?.launchVel ? char.activeTrajectory.launchVel : undefined;
    const kLaunchPos = isThrow && char.activeTrajectory?.launchPos ? char.activeTrajectory.launchPos : undefined;

    // Complete Telekinetic Object Control Mode exit AFTER throw block & launch trajectory extraction
    if (!isTkObjectControlNow && (char.isTelekineticObjectControl || (!execCtx.gamepadStates && input.isTelekineticObjectControl))) {
      const tkMod = char.telekinesisModule;
      // Sync frozen anchor to this frame's character position before restoring so we never lose 1 tick of movement on release
      if (char.telekineticFrozenPos) {
        syncTkScreenAnchor(char.telekineticTarget ? char.telekineticTarget.position : char.telekineticFrozenPos);
      }
      let restorePos: { x: number; y: number } | null = null;
      if (
        execCtx.gamepadStates &&
        hasMatchingTkCursor &&
        savedTkCursor &&
        (savedTkCursor.anchorMode === "player" || usePlayerAnchorForTkFreeze)
      ) {
        restorePos = {
          x: char.position.x + savedTkCursor.relOffset.x,
          y: char.position.y + savedTkCursor.relOffset.y,
        };
      } else if (char.telekineticFrozenPos) {
        restorePos = { x: char.telekineticFrozenPos.x, y: char.telekineticFrozenPos.y };
      } else if (char.telekineticTarget) {
        restorePos = {
          x: char.telekineticTarget.position.x - (tkMod?.appliedWaveOffsetX ?? 0),
          y: char.telekineticTarget.position.y - (tkMod?.appliedWaveOffsetY ?? 0),
        };
      }
      if (!execCtx.gamepadStates) {
        input.endTelekineticObjectControl(restorePos);
      } else {
        (char as any)._worldCursorDragRadius = null;
        const slot = input.gamepadSlots.get(execCtx.gamepadStates.slotIndex);
        if (slot) {
          slot.isTkControlActive = false;
          if (restorePos) {
            slot.aimPos = { x: restorePos.x, y: restorePos.y };
            input.clampWorldPosToView(slot.aimPos, activeCursorVp, 10, execCtx.arena);
            input.syncGamepadViewportPosFromWorldPos(execCtx.gamepadStates.slotIndex, slot.aimPos);
            if (!slot.aimOffset) slot.aimOffset = { x: 0, y: 0 };
            slot.aimOffset.x = slot.aimPos.x - char.position.x;
            slot.aimOffset.y = slot.aimPos.y - char.position.y;
            slot.lastPlayerAnchorPos = { x: char.position.x, y: char.position.y };
            restorePos = { x: slot.aimPos.x, y: slot.aimPos.y };
            if (char.telekineticTarget) {
              if (tkMoveEffModeForRecenter === "rawVector") {
                (char as any)._tkCursorState = null;
              } else {
                (char as any)._tkCursorState = {
                  targetId: char.telekineticTarget.id,
                  relOffset: { x: slot.aimPos.x - char.position.x, y: slot.aimPos.y - char.position.y },
                  worldPos: { x: slot.aimPos.x, y: slot.aimPos.y },
                  anchorMode: savedTkCursor?.anchorMode ?? resolvedTkFreezeAnchor,
                };
              }
            }
          }
        }
      }
      if (restorePos) {
        targetAimPos.x = restorePos.x;
        targetAimPos.y = restorePos.y;
      }
      char.isTelekineticObjectControl = false;
      if (!isTkElevationControlNow && !(char as any).isHoldingTkGunFire) {
        char.telekineticFrozenPos = null;
        (char as any)._tkObjectControlScreenAnchor = null;
        (char as any)._tkObjectControlCharOffset = null;
      }
      char.isChargingThrow = false;
      char.isHoldingThrowRelease = false;
      char.isAimingWallClear = false;
      char.isTriggerPullThrowing = false;
      char.isPowerThrowCharging = false;
      char.powerThrowChargeStartTime = null;
      char.powerThrowChargeProgress = 0;
      char.throwChargeStartTime = null;
      char.throwChargeProgress = 0;
      char.activeTrajectory = null;
      char.isThrowCancelZone = false;
    }

    // Complete Telekinetic Elevation Movement Mode exit
    if (!isTkElevationControlNow && (char.isTelekineticElevationControl || wasTkElevationControlActive)) {
      const tkMod = char.telekinesisModule;
      if (tkMod) {
        tkMod.groundedLiftAccum = 0;
      }
      if (char.telekineticFrozenPos) {
        syncTkScreenAnchor(char.telekineticTarget ? char.telekineticTarget.position : char.telekineticFrozenPos);
      }
      const restorePos = char.telekineticFrozenPos
        ? { x: char.telekineticFrozenPos.x, y: char.telekineticFrozenPos.y }
        : (char.telekineticTarget
          ? {
            x: char.telekineticTarget.position.x - (tkMod?.appliedWaveOffsetX ?? 0),
            y: char.telekineticTarget.position.y - (tkMod?.appliedWaveOffsetY ?? 0),
          }
          : null);
      char.isTelekineticElevationControl = false;
      if (!isTkObjectControlNow && !char.isTelekineticObjectControl && !(char as any).isHoldingTkGunFire) {
        char.telekineticFrozenPos = null;
        (char as any)._tkObjectControlScreenAnchor = null;
        (char as any)._tkObjectControlCharOffset = null;
        if (restorePos && !execCtx.gamepadStates) {
          input.recordedMousePos = { x: restorePos.x, y: restorePos.y };
          input.mousePos.x = restorePos.x;
          input.mousePos.y = restorePos.y;
          input.actualMousePos.x = restorePos.x;
          input.actualMousePos.y = restorePos.y;
          input.syncClientPosFromWorldPos(restorePos);
          targetAimPos.x = restorePos.x;
          targetAimPos.y = restorePos.y;
        } else if (restorePos && execCtx.gamepadStates) {
          const slot = input.gamepadSlots.get(execCtx.gamepadStates.slotIndex);
          if (slot) {
            slot.aimPos = { x: restorePos.x, y: restorePos.y };
            input.clampWorldPosToView(slot.aimPos, activeCursorVp, 10, execCtx.arena);
            input.syncGamepadViewportPosFromWorldPos(execCtx.gamepadStates.slotIndex, slot.aimPos);
            if (!slot.aimOffset) slot.aimOffset = { x: 0, y: 0 };
            slot.aimOffset.x = slot.aimPos.x - char.position.x;
            slot.aimOffset.y = slot.aimPos.y - char.position.y;
            slot.lastPlayerAnchorPos = { x: char.position.x, y: char.position.y };
            targetAimPos.x = slot.aimPos.x;
            targetAimPos.y = slot.aimPos.y;
            if (char.telekineticTarget) {
              if (tkMoveEffModeForRecenter === "rawVector") {
                (char as any)._tkCursorState = null;
              } else {
                (char as any)._tkCursorState = {
                  targetId: char.telekineticTarget.id,
                  relOffset: { x: slot.aimPos.x - char.position.x, y: slot.aimPos.y - char.position.y },
                  worldPos: { x: slot.aimPos.x, y: slot.aimPos.y },
                  anchorMode: savedTkCursor?.anchorMode ?? resolvedTkFreezeAnchor,
                };
              }
            }
          }
        }
      }
    }

    // Clear stale telekinetic frozen anchor if neither Object Control, Elevation Control, nor gun fire hold is active
    if (
      char.telekineticFrozenPos &&
      !isTkObjectControlNow &&
      !char.isTelekineticObjectControl &&
      !isTkElevationControlNow &&
      !char.isTelekineticElevationControl &&
      !(char as any).isHoldingTkGunFire
    ) {
      char.telekineticFrozenPos = null;
      (char as any)._tkObjectControlScreenAnchor = null;
      (char as any)._tkObjectControlCharOffset = null;
    }

    const finalAimPos = getEffectiveAimPos();
    if (
      !isAimingTrajectory &&
      !char.isChargingThrow &&
      !char.isHoldingThrowRelease &&
      !char.isAimingWallClear &&
      !char.isTriggerPullThrowing &&
      !char.isPowerThrowCharging &&
      !char.isChargingShove
    ) {
      (char as any)._lockedThrowAimAngle = null;
    }
    const isRawDirectionMode = Boolean(
      execCtx.gamepadStates &&
      effectiveAimMode === "rawVector" &&
      !isSteerCursorActive &&
      !char.isSteeringCursor &&
      !isRightStickCursorActive
    );
    if (isRawDirectionMode && vomitBlock?.arcStrategy === "horizontalDirection") {
      (char as any)._vomitHorizontalAimAngle = rawAimProj.deflected
        ? Math.atan2(rawAimProj.dirY, rawAimProj.dirX)
        : (char.facingAngle ?? 0);
    } else {
      (char as any)._vomitHorizontalAimAngle = undefined;
    }
    if (execCtx.gamepadStates) {
      const gpSlot = input.gamepadSlots.get(execCtx.gamepadStates.slotIndex);
      if (gpSlot) {
        if (effectiveAimMode === "rawVector") {
          if (isTkRawAimLocked) {
            gpSlot.rawAimTargetPos = null;
            gpSlot.showRawAimReticle = false;
          } else {
            const isTkRawMoveReticle = Boolean(
              isTkRawMovePreEval &&
              char.telekineticTarget &&
              !isTkObjectControlNow &&
              !isTkGunControlPreEval &&
              !isAimingTrajectory &&
              !isGunAimFiring &&
              !isLaserAiming &&
              !isLaserFiring &&
              !isVomitAiming &&
              !char.isChargingThrow &&
              !char.isHoldingThrowRelease &&
              !char.isAimingWallClear &&
              !char.isTriggerPullThrowing &&
              !char.isPowerThrowCharging &&
              !char.isChargingShove
            );
            const tkCursorShiftY = isTkRawMoveReticle
              ? ((char.telekineticTarget!.position.z ?? 0) - (char.position.z ?? 0)) * rawHoverScale
              : 0;
            gpSlot.rawAimTargetPos = rawAimProj.deflected
              ? { x: rawAimProj.x, y: rawAimProj.y + tkCursorShiftY }
              : null;
            gpSlot.showRawAimReticle = Boolean(
              rawAimProj.deflected && (
                isAimingTrajectory ||
                isLaserAiming ||
                isLaserFiring ||
                isVomitAiming ||
                isGunAimFiring ||
                isTkGunControlPreEval ||
                char.isChargingShove ||
                char.heldObject?.gunModule?.enabled ||
                char.laserModule?.enabled ||
                char.throwModule?.enabled ||
                char.vomitModule?.enabled ||
                char.telekinesisModule?.enabled ||
                Boolean(!char.heldObject && !char.grappledTarget && !char.telekineticTarget && (char.pickupModule?.enabled || char.grappleModule?.enabled))
              )
            );
          }
        } else {
          gpSlot.rawAimTargetPos = null;
          gpSlot.showRawAimReticle = false;
        }
      }
    }
    let meleeAimDirX: number;
    let meleeAimDirY: number;
    let meleeAimX = finalAimPos.x;
    let meleeAimY = finalAimPos.y;

    if (meleePunchInMovementDir) {
      meleeAimDirX = Math.cos(latestMovePunchAngle);
      meleeAimDirY = Math.sin(latestMovePunchAngle);
      meleeAimX = char.position.x + meleeAimDirX * 3;
      meleeAimY = char.position.y + meleeAimDirY * 3;
    } else if (isRawDirectionMode) {
      const rawAngle = char.facingAngle ?? 0;
      meleeAimDirX = Math.cos(rawAngle);
      meleeAimDirY = Math.sin(rawAngle);
    } else {
      const meleeDx = finalAimPos.x - char.position.x;
      const meleeDy = finalAimPos.y - char.position.y;
      const meleeDist = Math.hypot(meleeDx, meleeDy) || 1;
      meleeAimDirX = meleeDx / meleeDist;
      meleeAimDirY = meleeDy / meleeDist;
    }

    let telepunchAimDirX = meleeAimDirX;
    let telepunchAimDirY = meleeAimDirY;
    if (telepunchInMovementDir) {
      telepunchAimDirX = Math.cos(latestMovePunchAngle);
      telepunchAimDirY = Math.sin(latestMovePunchAngle);
    } else if (isRawDirectionMode) {
      const rawAngle = char.facingAngle ?? 0;
      telepunchAimDirX = Math.cos(rawAngle);
      telepunchAimDirY = Math.sin(rawAngle);
    } else {
      const tpDx = finalAimPos.x - char.position.x;
      const tpDy = finalAimPos.y - char.position.y;
      const tpDist = Math.hypot(tpDx, tpDy) || 1;
      telepunchAimDirX = tpDx / tpDist;
      telepunchAimDirY = tpDy / tpDist;
    }

    if (isDrop || isThrow || isSwap || (!char.heldObject && !char.grappledTarget && !char.telekineticTarget)) {
      (char as any)._isConsumeToggledOn = false;
      (char as any)._toggledConsumeItemId = null;
      (char as any).isConsumeStandbyFull = false;
      isUsingItem = false;
    }

    const laserHoverScale = execCtx.arena?.visualAltitudeScale ?? 0.5;
    let laserAimX = finalAimPos.x;
    let laserAimY = finalAimPos.y;
    let laserAimDirX: number | undefined;
    let laserAimDirY: number | undefined;
    if (execCtx.touchStates && laserBlock) {
      const laserWid =
        getTouchWidgetId(laserBlock.touchAimVectorCode) ||
        getTouchWidgetId(laserBlock.fireTrigger?.code) ||
        getTouchWidgetId(laserBlock.aimTrigger?.code);
      let lAngle: number;
      if (!laserWid || !execCtx.touchStates.isWidgetTouching(laserWid)) {
        (char as any)._touchLaserHasDraggedAim = false;
        (char as any)._touchLaserLockedAimAngle = null;
        lAngle = Math.hypot(moveX, moveY) > 0.05
          ? Math.atan2(moveY, moveX)
          : (char.lastMovementInputAngle ?? char.facingAngle ?? 0);
      } else {
        const lVec = getTouchVector(laserBlock.touchAimVectorCode);
        const lMag = Math.hypot(lVec.x, lVec.y);
        const lRawVec = getTouchVector(`Touch:${laserWid}:rawVector`);
        const lRawMag = Math.hypot(lRawVec.x, lRawVec.y);
        const hasLaserDragged = execCtx.touchStates.hasWidgetDraggedOut(laserWid);
        if (hasLaserDragged) {
          if (lMag > 0.005 || lRawMag > 0.005) {
            lAngle = lMag > 0.005 ? Math.atan2(lVec.y, lVec.x) : Math.atan2(lRawVec.y, lRawVec.x);
            (char as any)._touchLaserHasDraggedAim = true;
            (char as any)._touchLaserLockedAimAngle = lAngle;
          } else if (typeof (char as any)._touchLaserLockedAimAngle === "number") {
            lAngle = (char as any)._touchLaserLockedAimAngle;
          } else {
            lAngle = Math.hypot(moveX, moveY) > 0.05
              ? Math.atan2(moveY, moveX)
              : (char.lastMovementInputAngle ?? char.facingAngle ?? 0);
          }
        } else {
          lAngle = Math.hypot(moveX, moveY) > 0.05
            ? Math.atan2(moveY, moveX)
            : (char.lastMovementInputAngle ?? char.facingAngle ?? 0);
        }
      }
      if (isLaserAiming || isLaserFiring) {
        char.facingAngle = lAngle;
      }
      laserAimDirX = Math.cos(lAngle);
      laserAimDirY = Math.sin(lAngle);
      laserAimX = char.position.x + laserAimDirX * 12.0;
      laserAimY = (char.position.y - (char.position.z ?? 0) * laserHoverScale) + laserAimDirY * 12.0;
    } else if (isRawDirectionMode) {
      const lAngle = rawAimProj.deflected
        ? Math.atan2(rawAimProj.dirY, rawAimProj.dirX)
        : (lockedLaserAimAngle ?? char.facingAngle ?? 0);
      laserAimDirX = Math.cos(lAngle);
      laserAimDirY = Math.sin(lAngle);
      laserAimX = char.position.x + laserAimDirX * 5.0;
      laserAimY = (char.position.y - (char.position.z ?? 0) * laserHoverScale) + laserAimDirY * 5.0;
    }

    char.telepunchAimPreview = null;

    // Touch grab/swap & food/eat selection cursors + throw aim override for packet + preview consistency
    if (execCtx.touchStates) {
      const touchItemBlk = blocks.find((blk) => blk && blk.enabled && blk.type === "itemInteraction") as ItemInteractionControlBlock | undefined;
      if (touchItemBlk) {
        const tkReachForTouch = char.telekinesisModule?.enabled
          ? char.telekinesisModule.getTelekinesisReach(char.properties)
          : 0;
        const grappleReachForTouch = char.grappleModule?.enabled
          ? char.grappleModule.grappleReachProp.get(char.properties)
          : 0;
        const pickupReachForTouch = char.pickupModule?.getPickupReach
          ? char.pickupModule.getPickupReach(char.properties)
          : 0;
        const reach = Math.max(tkReachForTouch, grappleReachForTouch, pickupReachForTouch) || 3.2;
        let isInTouchDropRing = false;
        const dropCode = touchItemBlk.drop?.code;
        if (dropCode && dropCode.startsWith("Touch:")) {
          const dParts = dropCode.split(":");
          if (dParts.length >= 4 && (dParts[2] === "ringRelease" || dParts[2] === "ring")) {
            const dWid = dParts[1];
            const dRingId = dParts.slice(3).join(":");
            isInTouchDropRing = Boolean(execCtx.touchStates.isDown(`Touch:${dWid}:ring:${dRingId}`));
          }
        }
        (char as any)._touchSuppressGrabHighlight = isInTouchDropRing;
        const isRingVecActive = (code?: string | null): boolean => {
          if (!code || !code.startsWith("Touch:")) return false;
          const parts = code.split(":");
          if (parts.length >= 4 && parts[2] === "ringVec") {
            const wid = parts[1];
            const ringId = parts.slice(3).join(":");
            return Boolean(execCtx.touchStates?.isDown(`Touch:${wid}:ring:${ringId}`));
          }
          return true;
        };

        // Grab / Swap selection cursor
        const grabWid = getTouchWidgetId(touchItemBlk.touchGrabAimVectorCode) || getTouchWidgetId(touchItemBlk.swap?.code);
        const grabCanceled = Boolean(grabWid && execCtx.touchStates.isWidgetInCancelZone(grabWid));
        if (grabCanceled) {
          (char as any)._touchGrabCursorPos = { x: char.position.x, y: char.position.y, active: false };
          (char as any)._touchLastGrabCursorPos = null;
        } else if (
          grabWid &&
          execCtx.touchStates.isWidgetDragging(grabWid) &&
          isRingVecActive(touchItemBlk.touchGrabAimVectorCode)
        ) {
          const gVec = getTouchVector(touchItemBlk.touchGrabAimVectorCode);
          const selX = char.position.x + gVec.x * reach;
          const selY = char.position.y + gVec.y * reach;
          (char as any)._touchGrabCursorPos = { x: selX, y: selY, active: true };
          (char as any)._touchLastGrabCursorPos = { x: selX, y: selY };
        } else if (isSwap && (char as any)._touchLastGrabCursorPos) {
          const last = (char as any)._touchLastGrabCursorPos;
          (char as any)._touchGrabCursorPos = { x: last.x, y: last.y, active: false };
          (char as any)._touchLastGrabCursorPos = null;
        } else {
          (char as any)._touchGrabCursorPos = { x: char.position.x, y: char.position.y, active: false };
          (char as any)._touchLastGrabCursorPos = null;
        }

        // Food / Eat selection cursor
        const consumeWid = getTouchWidgetId(touchItemBlk.touchConsumeAimVectorCode) || getTouchWidgetId(touchItemBlk.consume?.code);
        const consumeCanceled = Boolean(consumeWid && execCtx.touchStates.isWidgetInCancelZone(consumeWid));
        if (consumeCanceled) {
          (char as any)._touchConsumeCursorPos = { x: char.position.x, y: char.position.y, active: false };
          (char as any)._touchLastConsumeCursorPos = null;
        } else if (
          consumeWid &&
          touchItemBlk.touchConsumeAimVectorCode &&
          execCtx.touchStates.isWidgetDragging(consumeWid) &&
          isRingVecActive(touchItemBlk.touchConsumeAimVectorCode)
        ) {
          const cVec = getTouchVector(touchItemBlk.touchConsumeAimVectorCode);
          const selX = char.position.x + cVec.x * reach;
          const selY = char.position.y + cVec.y * reach;
          (char as any)._touchConsumeCursorPos = { x: selX, y: selY, active: true };
          (char as any)._touchLastConsumeCursorPos = { x: selX, y: selY };
        } else {
          (char as any)._touchConsumeCursorPos = { x: char.position.x, y: char.position.y, active: false };
          if (consumeWid && !execCtx.touchStates.isWidgetTouching(consumeWid) && !isGrabHeld && !isUsingItem) {
            (char as any)._touchLastConsumeCursorPos = null;
          }
        }
      }
      // Touch cursor / trackpad delta driving virtual reticle if configured
      const touchCursorBlk = blocks.find((blk) => blk && blk.enabled && blk.type === "cursor") as CursorControlBlock | undefined;
      if (touchCursorBlk?.touchCursorInputCode) {
        if (touchCursorBlk.touchCursorInputCode.endsWith(":delta")) {
          const d = getTouchDelta(touchCursorBlk.touchCursorInputCode);
          if (Math.hypot(d.x, d.y) > 0.0001) {
            const cSpd = (touchCursorBlk.cursorSpeed ?? 17) * 0.6;
            targetAimPos.x += d.x * cSpd;
            targetAimPos.y += d.y * cSpd;
          }
        } else {
          const v = getTouchVector(touchCursorBlk.touchCursorInputCode);
          if (Math.hypot(v.x, v.y) > 0.01) {
            const cSpd = touchCursorBlk.cursorSpeed ?? 17;
            targetAimPos.x += v.x * cSpd * execCtx.dt;
            targetAimPos.y += v.y * cSpd * execCtx.dt;
          }
        }
      }
      // Touch telekinetic object movement via sticky joystick
      if (tkControlBlock?.touchAimVectorCode && char.telekinesisModule?.enabled) {
        const tkVec = getTouchVector(tkControlBlock.touchAimVectorCode);
        const tkReach = char.telekinesisModule.getTelekinesisReach(char.properties);
        const maxHorizHold = Math.max(0.5, tkReach * 0.92);
        const tkPosX = char.position.x + tkVec.x * maxHorizHold;
        const tkPosY = char.position.y + tkVec.y * maxHorizHold;
        const tkWid = getTouchWidgetId(tkControlBlock.touchAimVectorCode);
        if (char.telekineticTarget) {
          finalAimPos.x = tkPosX;
          finalAimPos.y = tkPosY;
          (char as any)._touchTkCursorPos = {
            x: finalAimPos.x,
            y: finalAimPos.y,
            active: Boolean(!isTkEnergyCutoff && tkWid && execCtx.touchStates.isWidgetTouching(tkWid)),
          };
          if (
            tkControlBlock.faceHeldObject !== false &&
            !isAimingTrajectory &&
            !isLaserAiming &&
            !isLaserFiring &&
            !isGunAimFiring &&
            Math.hypot(tkVec.x, tkVec.y) > 0.05
          ) {
            char.facingAngle = Math.atan2(tkVec.y, tkVec.x);
          }
        } else {
          (char as any)._touchTkCursorPos = {
            x: tkPosX,
            y: tkPosY,
            active: Boolean(!isTkEnergyCutoff && tkWid && execCtx.touchStates.isWidgetPhysicallyTouching?.(tkWid)),
          };
        }
      } else {
        (char as any)._touchTkCursorPos = null;
      }
      const touchTelepunchBlk = blocks.find((blk) => blk && blk.enabled && blk.type === "telepunch") as TelepunchControlBlock | undefined;
      if (touchTelepunchBlk?.touchAimVectorCode) {
        const tv = getTouchVector(touchTelepunchBlk.touchAimVectorCode);
        const tm = Math.hypot(tv.x, tv.y);
        if (tm > 0.01) {
          telepunchAimDirX = tv.x / tm;
          telepunchAimDirY = tv.y / tm;
          char.facingAngle = Math.atan2(telepunchAimDirY, telepunchAimDirX);
        }
      }
      if (
        touchTelepunchBlk &&
        char.telepunchModule?.enabled &&
        !char.telepunchModule.isBlockedByHeldItem(char)
      ) {
        const tpWid =
          getTouchWidgetId(touchTelepunchBlk.touchAimVectorCode) ||
          getTouchWidgetId(touchTelepunchBlk.trigger?.code);
        if (tpWid && execCtx.touchStates.isWidgetTouching(tpWid)) {
          const hasDraggedOut = execCtx.touchStates.hasWidgetDraggedOut(tpWid);
          const inCancelZone = execCtx.touchStates.isWidgetInCancelZone(tpWid);
          const aimVec = touchTelepunchBlk.touchAimVectorCode
            ? getTouchVector(touchTelepunchBlk.touchAimVectorCode)
            : getTouchVector(`Touch:${tpWid}:rawVector`);
          const rawVec = getTouchVector(`Touch:${tpWid}:rawVector`);
          const aimMag = Math.hypot(aimVec.x, aimVec.y);
          const rawMag = Math.hypot(rawVec.x, rawVec.y);
          if (hasDraggedOut || aimMag > 0.01) {
            if (inCancelZone) {
              char.telepunchAimPreview = {
                active: true,
                dirX: Math.cos(char.facingAngle ?? 0),
                dirY: Math.sin(char.facingAngle ?? 0),
                inCancelZone: true,
              };
            } else if (aimMag > 0.01 || rawMag > 0.04) {
              const vx = aimMag > 0.01 ? aimVec.x / aimMag : rawVec.x / rawMag;
              const vy = aimMag > 0.01 ? aimVec.y / aimMag : rawVec.y / rawMag;
              char.telepunchAimPreview = {
                active: true,
                dirX: vx,
                dirY: vy,
                inCancelZone: false,
              };
            }
          }
        }
      }
      // Ensure touch melee/telepunch respect optional touchAimVectorCode
      const touchMeleeBlk = blocks.find((blk) => blk && blk.enabled && blk.type === "melee") as MeleeControlBlock | undefined;
      if (touchMeleeBlk?.touchAimVectorCode) {
        const mv = getTouchVector(touchMeleeBlk.touchAimVectorCode);
        const mm = Math.hypot(mv.x, mv.y);
        if (mm > 0.01) {
          meleeAimDirX = mv.x / mm;
          meleeAimDirY = mv.y / mm;
          meleeAimX = char.position.x + meleeAimDirX * 3;
          meleeAimY = char.position.y + meleeAimDirY * 3;
        }
      }
      if ((isAutoBarfActive || isAutoBarfPreview) && autoBarfAimAngle !== null) {
        finalAimPos.x = char.position.x + Math.cos(autoBarfAimAngle) * 6;
        finalAimPos.y = char.position.y + Math.sin(autoBarfAimAngle) * 6;
      }
    }

    return {
      playerId: execCtx.touchStates ? "touch" : (execCtx.gamepadStates ? `gamepad-${execCtx.gamepadStates.slotIndex}` : "keyboard"),
      playerName: char.name,
      fromBlocks: true,
      moveX,
      moveY,
      isSprinting: isSprinting,
      isJumpHeld,
      isGrabHeld,
      grabTargetObjectId: (isGrabHeld || isSwap) ? grabTargetObjectId : null,
      isDrop,
      isThrow,
      isSwap,
      isUsingItem,
      isLaserAiming,
      isLaserFiring,
      laserAimX,
      laserAimY,
      laserAimDirX,
      laserAimDirY,
      laserPowerFraction: char.laserPowerFraction ?? 1.0,
      isMeleeRequested,
      meleeAimDirX,
      meleeAimDirY,
      meleeAimX,
      meleeAimY,
      isTelepunchRequested,
      telepunchAimDirX,
      telepunchAimDirY,
      isSlamHeld,
      isVomitDepositing,
      vomitDepositRateWatts,
      vomitDepositTargetCapEnergy,
      aimX: preExitThrowAimPos ? preExitThrowAimPos.x : finalAimPos.x,
      aimY: preExitThrowAimPos ? preExitThrowAimPos.y : finalAimPos.y,
      isAiming,
      isLockHeld: false,
      lockedAimPos: null,
      aimLockDelta: 0,
      facingAngle: char.facingAngle ?? 0,
      locomotionMode: char.locomotionMode,
      isBraking: Boolean(char.isBraking),
      ...(char.rollSteerDirection
        ? { rollSteerX: char.rollSteerDirection.x, rollSteerY: char.rollSteerDirection.y }
        : {}),
      flightEnabled: char.flightModule ? Boolean(char.flightModule.enabled) : undefined,
      isFlightAscendHeld: Boolean(char.isFlightAscendHeld),
      isFlightDescendHeld: Boolean(char.isFlightDescendHeld),
      hasFlightControlBlock: Boolean(char.hasFlightControlBlock),
      flightAltitudeMode: char.flightAltitudeMode,
      flightCoastHeight: char.flightCoastHeight,
      tkElevationMode: char.tkElevationMode,
      tkFloatHeight: char.tkFloatHeight,
      tkIsGroundedHold: char.telekinesisModule ? Boolean(char.telekinesisModule.isGroundedHold) : undefined,
      tkIsMovementDisabled: char.telekinesisModule ? Boolean(char.telekinesisModule.isMovementDisabled) : undefined,
      tkTargetHoldZ: char.telekinesisModule ? char.telekinesisModule.targetHoldZ : undefined,
      isTelekineticObjectControl: Boolean(isTkObjectControlNow || wasTkObjectControlActive),
      isTelekineticElevationControl: Boolean(isTkElevationControlNow || wasTkElevationControlActive),
      tkFrozenX: char.telekineticFrozenPos?.x,
      tkFrozenY: char.telekineticFrozenPos?.y,
      releasedTkTargetId,
      releasedGrappleTargetId,
      shoveExecuted,
      firedBullet,
      ...(kLaunchVel
        ? {
          launchVx: kLaunchVel.vx,
          launchVy: kLaunchVel.vy,
          launchVz: kLaunchVel.vz,
        }
        : {}),
      ...(kLaunchPos
        ? {
          launchStartX: kLaunchPos.x,
          launchStartY: kLaunchPos.y,
          launchStartZ: kLaunchPos.z,
        }
        : {}),
    } as any;
  }
}
