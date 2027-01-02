import { Character } from "../../../character/Character.js";
import type { DevPanel } from "../../DevPanel.js";
import { getGlobalGamepadStickLerp, setGlobalGamepadStickLerp } from "../../../input/GamepadStickLerpStore.js";
import {
  collectActiveBlockSlots,
  resolveStageDefinitions,
  type ControlSchema,
  type ControlRule,
  type DeviceChannel,
  type LocomotionParadigm,
  type AimingParadigm,
  type ConditionType,
  type ConditionGate,
  type StageGroup,
  type TriggerMode,
  type InputTagBinding,
  type InputTriggerBinding,
  type ActionInvocation,
  type ActionStatement,
  type NestedThreadStatement,
  type ControlBlock,
  type BlockInputSlot,
  type LocomotionControlBlock,
  type WalkSprintControlBlock,
  type RollMovementControlBlock,
  type JumpControlBlock,
  type FlightControlBlock,
  type TelekinesisControlBlock,
  type GrappleControlBlock,
  type MeleeControlBlock,
  type TelepunchControlBlock,
  type SlamControlBlock,
  type LaserControlBlock,
  type ThrowControlBlock,
  type ItemInteractionControlBlock,
  type FacingControlBlock,
  type CursorControlBlock,
  type StageScrollerControlBlock,
  type StageDefinition,
  type InputSlotStageMode,
  type LocomotionStanceControlBlock,
  type StanceAbilityGateControlBlock,
  type StanceGateMode,
  type StanceGateTargetBlockType,
  type VomitControlBlock,
  type StickCursorAnchorMode,
  type StickCursorPreset,
  type RawVectorClampSource,
  type RawVectorPreset,
} from "../../../input/schema/ControlSchemaTypes.js";
import {
  DefaultControlSchema,
  SkyKestrelControlSchema,
  SpeedBallControlSchema,
  DefaultPrebuiltChannels,
  DefaultPipelineBindings,
  DefaultControlBlocks,
  DefaultGamepadControlBlocks,
  DEFAULT_STICK_CURSOR_PRESETS,
  DEFAULT_RAW_VECTOR_PRESETS,
} from "../../../input/schema/presets/DefaultControlSchemas.js";
import { ControlActionCatalog } from "../../../input/schema/ControlActionCatalog.js";
import { ControlSchemaArbiter } from "../../../input/schema/ControlSchemaArbiter.js";
import { ControlBlockInheritance, type BlockDeviceChannel } from "../../../input/schema/ControlBlockInheritance.js";
import { TouchWidgetInheritance } from "../../../input/schema/TouchWidgetInheritance.js";
import {
  createDefaultBulkerTouchConfig,
  createDefaultLaserGoatTouchConfig,
  createDefaultSpeedBallTouchConfig,
} from "../../../input/touch/TouchSignalCatalog.js";
import { TouchControlsBuilderUi } from "./TouchControlsBuilderUi.js";
import { resolveRawVectorPresetMaxDistance } from "../../../input/schema/RawVectorAimHelper.js";
import {
  isSlotSet,
  isSlotVisibleInLegend,
  isVarVisibleInLegend,
  hasAnyMoveKeySet,
  getControlSchemaRevision,
  bumpControlSchemaRevision,
} from "../../../input/schema/ControlLegendBuilder.js";
import { prefabManager } from "../../../engine/prefab/PrefabManager.js";
import { DevConfigPersistence } from "../DevConfigPersistence.js";

/**
 * ControlsInspector provides a dedicated separate program window (and fallback modal dialog)
 * for inspecting, customizing, recording, and persisting character-specific and prefab-specific
 * control schemas.
 */
export class ControlsInspector {
  private static modalChar: Character | null = null;
  private static modalPrefabId: string | undefined = undefined;
  private static normalizedSchemaRevision = new WeakMap<ControlSchema, number>();
  private static modalPanel: DevPanel | null = null;
  public static popoutWindow: Window | null = null;
  public static isParentReloading: boolean = false;
  private static lastRebindTime: number = 0;
  private static modalOverlay: HTMLElement | null = null;
  private static workingSchema: ControlSchema | null = null;
  private static activeTab: DeviceChannel = "keyboardMouse";
  private static selectedTouchWidgetId: string | null = null;
  private static listeningBlockTarget: {
    blockId: string;
    slotName: string;
    gateIdx?: number;
    isMoveKey?: "upKey" | "downKey" | "leftKey" | "rightKey" | "reverseKey" | "strafeLeftKey" | "strafeRightKey";
    isStageKey?: boolean;
    stageDefIndex?: number;
  } | null = null;
  private static activeStageDefinitions: StageDefinition[] = [];
  private static activeResolvedBlocks: ControlBlock[] = [];
  private static showJsonEditor: boolean = false;
  private static jsonErrorMessage: string | null = null;
  private static collapsedRuleIds: Set<string> = new Set<string>();
  private static listeningTagId: string | null = null;
  private static listeningRuleId: string | null = null;
  private static listeningForwardTrigger: boolean = false;
  private static listeningLocoKey: "moveForwardKey" | "reverseKey" | "strafeLeftKey" | "strafeRightKey" | null = null;
  private static recorderCleanup: (() => void) | null = null;
  private static keydownListener: ((e: KeyboardEvent) => void) | null = null;
  private static modifiedPrefabIds: Set<string> = new Set<string>();

  private static syncPrefabSchemaToActiveCharacters(prefabId: string): void {
    const p = prefabManager.get(prefabId);
    if (!p || !p.controlSchema) return;
    const copy = JSON.parse(JSON.stringify(p.controlSchema));
    if (p.archetype instanceof Character) {
      (p.archetype as Character).controlSchema = copy;
    }
    if (this.modalPanel) {
      for (const ent of this.modalPanel.getActiveCharacters()) {
        if (ent.prefabId === prefabId) {
          ent.controlSchema = JSON.parse(JSON.stringify(copy));
        }
      }
    }
  }

  private static handleParentBlockMutation(rootPrefabId: string, affectedPrefabIds: string[]): void {
    this.modifiedPrefabIds.add(rootPrefabId);
    for (const pid of affectedPrefabIds) {
      this.modifiedPrefabIds.add(pid);
      this.syncPrefabSchemaToActiveCharacters(pid);
    }
    bumpControlSchemaRevision();
  }

  private static getRawCharPrefabId(char: Character | null | undefined): string | undefined {
    if (!char) return undefined;
    return char.prefabId || (char.id.startsWith("archetype_") ? char.id.replace("archetype_", "prefab_") : undefined);
  }

  private static getTargetPrefabId(char: Character | null | undefined): string | undefined {
    if (!char) return undefined;
    // Pin to the prefab that was originally opened/selected in the Controls Inspector so
    // switching characters in-game (which mutates baseCharacter.prefabId in place) can NEVER
    // overwrite the newly selected character's controlSchema with the previously opened schema!
    if (this.modalPrefabId && char === this.modalChar) {
      return this.modalPrefabId;
    }
    return this.getRawCharPrefabId(char);
  }

  private static getEditableSchemaOptions(
    currentChar: Character
  ): Array<{ value: string; label: string; selected: boolean }> {
    const currentPrefabId = this.getTargetPrefabId(currentChar);
    const charPrefabs = prefabManager
      .getAll()
      .filter(
        (p) =>
          p.archetype instanceof Character ||
          Boolean((p.archetype as any)?.isCharacter) ||
          Boolean(p.controlSchema)
      );

    const options = charPrefabs.map((p) => ({
      value: `prefab:${p.id}`,
      label: `${p.icon ? `${p.icon} ` : ""}${ControlBlockInheritance.formatSchemaDisplayName(p)}`,
      selected: Boolean(currentPrefabId && p.id === currentPrefabId),
    }));

    if (!currentPrefabId || !prefabManager.get(currentPrefabId)) {
      options.unshift({
        value: `char:${currentChar.id}`,
        label: `👤 ${currentChar.name || "Character"} (Standalone)`,
        selected: true,
      });
    }

    return options;
  }

  private static switchEditingTarget(value: string): void {
    if (!value.startsWith("prefab:")) return;
    const nextPrefabId = value.slice("prefab:".length);
    if (nextPrefabId === this.getTargetPrefabId(this.modalChar)) return;

    const nextPrefab = prefabManager.get(nextPrefabId);
    if (!nextPrefab) return;

    this.syncLiveWorkingSchema();

    if (this.recorderCleanup) {
      this.recorderCleanup();
      this.recorderCleanup = null;
    }
    this.listeningRuleId = null;
    this.listeningTagId = null;
    this.listeningForwardTrigger = false;
    this.listeningLocoKey = null;
    this.listeningBlockTarget = null;
    this.showJsonEditor = false;
    this.jsonErrorMessage = null;

    const nextChar =
      this.modalPanel?.getActiveCharacters().find((c) => c.prefabId === nextPrefabId) ||
      (nextPrefab.archetype instanceof Character ? (nextPrefab.archetype as Character) : null);
    if (!nextChar) return;

    this.modalChar = nextChar;
    this.modalPrefabId = nextPrefabId;
    const nextSchema = nextPrefab.controlSchema
      ? JSON.parse(JSON.stringify(nextPrefab.controlSchema))
      : this.getActiveSchema(nextChar);
    this.ensureChannels(nextSchema);
    this.workingSchema = JSON.parse(JSON.stringify(nextSchema));

    if (this.popoutWindow && !this.popoutWindow.closed) {
      this.popoutWindow.document.title = `🎮 Controls Schema — ${nextChar.name || "Character"}`;
    }

    this.renderActiveView();
    this.showToast(`Switched to ${nextPrefab.name} controls`);
  }

  // --- Public API ---

  public static isWindowOpen(): boolean {
    return Boolean(this.popoutWindow && !this.popoutWindow.closed);
  }

  public static isModalOpen(): boolean {
    return Boolean(this.modalOverlay && document.body.contains(this.modalOverlay));
  }

  public static ensureChannels(schema: ControlSchema): void {
    if (!schema) return;
    if (!schema.keyboardMouse.blocks) {
      schema.keyboardMouse.blocks = JSON.parse(JSON.stringify(DefaultControlBlocks));
    } else {
      for (const blk of schema.keyboardMouse.blocks) {
        if (!blk || blk.inheritFromPrefabId) continue;
        if (blk.type === "throw") {
          if (!blk.throwOverrideTrigger || blk.throwOverrideTrigger.code === "KeyT") {
            blk.throwOverrideTrigger = { code: "KeyR", requireCleanPress: false };
          }
        } else if (blk.type === "telekinesis") {
          if (blk.elevationControlTrigger === undefined) {
            blk.elevationControlTrigger = { code: "MouseRight", requireCleanPress: false };
          }
        } else if (blk.type === "itemInteraction") {
          if ((!blk.consume || !blk.consume.code) && blk.pickupAndConsume?.code) {
            blk.consume = { ...blk.pickupAndConsume, requireCleanPress: false, mode: blk.consumeMode || "toggle" };
          }
          delete blk.pickupAndConsume;
          if (blk.pickupAndConsumeWhenEmpty === undefined) {
            blk.pickupAndConsumeWhenEmpty = true;
          }
          if (blk.consumeHoldContinue === undefined) {
            blk.consumeHoldContinue = true;
          }
          if (blk.consumeHoldThresholdMs === undefined) {
            blk.consumeHoldThresholdMs = 220;
          }
          if (blk.consumeChainPickupOnHold === undefined) {
            blk.consumeChainPickupOnHold = true;
          }
          if (blk.consumeToggleStopWhenFull === undefined) {
            blk.consumeToggleStopWhenFull = true;
          }
        } else if (blk.type === "flight") {
          if (!blk.mode) blk.mode = "wasd";
          if (!blk.moveKeys) {
            blk.moveKeys = { upKey: "KeyW", downKey: "KeyS", leftKey: "KeyA", rightKey: "KeyD", requireCleanPress: false };
          }
          if (blk.forwardTrigger === undefined) {
            blk.forwardTrigger = { code: "MouseRight", requireCleanPress: false };
          }
        } else if (blk.type === "rollMovement") {
          if (!blk.mode) blk.mode = "wasd";
          if (!blk.moveKeys) {
            blk.moveKeys = { upKey: "KeyW", downKey: "KeyS", leftKey: "KeyA", rightKey: "KeyD", requireCleanPress: false };
          }
          if (blk.forwardTrigger === undefined) {
            blk.forwardTrigger = { code: "MouseRight", requireCleanPress: false };
          }
          if (!blk.sprint) {
            blk.sprint = { code: null, mode: "hold", requireCleanPress: false };
          }
          if (blk.accelerateInMotionTrigger === undefined) {
            blk.accelerateInMotionTrigger = { code: "KeyR", requireCleanPress: false };
          }
          if (blk.doubleTapAccelerateInMotionToSprint === undefined) {
            blk.doubleTapAccelerateInMotionToSprint = true;
          }
          if (blk.reenterRollOnAccelerateTrigger === undefined) {
            blk.reenterRollOnAccelerateTrigger = true;
          }
          if (blk.reenterRollOnAccelerateTriggerAtEmptyEnergy === undefined) {
            blk.reenterRollOnAccelerateTriggerAtEmptyEnergy = true;
          }
          if (blk.reenterRollOnDoubleTapDirection === undefined) {
            blk.reenterRollOnDoubleTapDirection = true;
          }
          if (!blk.brake) {
            blk.brake = { code: "Space", requireCleanPress: false };
          }
        }
      }
    }
    if (!schema.gamepad.blocks) {
      schema.gamepad.blocks = JSON.parse(JSON.stringify(DefaultGamepadControlBlocks));
      schema.gamepad.hasCursorBlockMigrated = true;
    } else {
      for (const blk of schema.gamepad.blocks) {
        if (!blk || blk.inheritFromPrefabId) continue;
        if (blk.type === "telekinesis") {
          if (blk.elevationControlTrigger === undefined) {
            blk.elevationControlTrigger = { code: "GamepadLT", requireCleanPress: false };
          }
        } else if (blk.type === "itemInteraction") {
          if ((!blk.consume || !blk.consume.code) && blk.pickupAndConsume?.code) {
            blk.consume = { ...blk.pickupAndConsume, requireCleanPress: false, mode: blk.consumeMode || "toggle" };
          }
          delete blk.pickupAndConsume;
          if (blk.pickupAndConsumeWhenEmpty === undefined) {
            blk.pickupAndConsumeWhenEmpty = true;
          }
          if (blk.consumeHoldContinue === undefined) {
            blk.consumeHoldContinue = true;
          }
          if (blk.consumeHoldThresholdMs === undefined) {
            blk.consumeHoldThresholdMs = 220;
          }
          if (blk.consumeChainPickupOnHold === undefined) {
            blk.consumeChainPickupOnHold = true;
          }
          if (blk.consumeToggleStopWhenFull === undefined) {
            blk.consumeToggleStopWhenFull = true;
          }
        } else if (blk.type === "flight") {
          if (!blk.mode) blk.mode = "analogStick";
          if (!blk.moveKeys) {
            blk.moveKeys = {
              upKey: "GamepadDpadUp",
              downKey: "GamepadDpadDown",
              leftKey: "GamepadDpadLeft",
              rightKey: "GamepadDpadRight",
              requireCleanPress: false,
            };
          }
          if (blk.forwardTrigger === undefined) {
            blk.forwardTrigger = { code: "GamepadRT", requireCleanPress: false };
          }
        } else if (blk.type === "rollMovement") {
          if (!blk.mode) blk.mode = "analogStick";
          if (!blk.moveKeys) {
            blk.moveKeys = {
              upKey: "GamepadDpadUp",
              downKey: "GamepadDpadDown",
              leftKey: "GamepadDpadLeft",
              rightKey: "GamepadDpadRight",
              requireCleanPress: false,
            };
          }
          if (blk.forwardTrigger === undefined) {
            blk.forwardTrigger = { code: "GamepadRT", requireCleanPress: false };
          }
          if (blk.enableAnalogTriggerHighAccel === undefined) {
            blk.enableAnalogTriggerHighAccel = true;
          }
          if (blk.triggerHighAccelThreshold === undefined) {
            blk.triggerHighAccelThreshold = 0.5;
          }
          if (blk.accelerateInCurrentDirectionWhenStickIdle === undefined) {
            blk.accelerateInCurrentDirectionWhenStickIdle = true;
          }
          if (blk.reenterRollOnAccelerateTrigger === undefined) {
            blk.reenterRollOnAccelerateTrigger = true;
          }
          if (blk.reenterRollOnAccelerateTriggerAtEmptyEnergy === undefined) {
            blk.reenterRollOnAccelerateTriggerAtEmptyEnergy = true;
          }
          if (blk.reenterRollOnDoubleTapDirection === undefined) {
            blk.reenterRollOnDoubleTapDirection = false;
          }
          if (!blk.sprint) {
            blk.sprint = { code: "GamepadLS", mode: "hold", requireCleanPress: false };
          }
          if (!blk.brake) {
            blk.brake = { code: "GamepadLT", requireCleanPress: false };
          }
          if (blk.mode === "analogStick") {
            blk.cursorSteerMode = "never";
            blk.cursorSteerTrigger = { code: null };
            blk.stickCursorInFront = false;
            blk.rawDirectionWhileWalking = false;
          }
        } else if (blk.type === "cursor") {
          if (!blk.stick) blk.stick = "rightStick";
          if (!blk.controlMode) blk.controlMode = "freeCursor";
          if (!blk.activationMode) blk.activationMode = "always";
          if (blk.defaultAimMode === undefined) blk.defaultAimMode = "rawVector";
          if (blk.modeToggleTrigger === undefined) {
            blk.modeToggleTrigger = { code: "GamepadRS", requireCleanPress: true };
          }
          if (blk.activationTrigger === undefined) {
            blk.activationTrigger = { code: null, requireCleanPress: false };
          }
          if (blk.recenterTrigger === undefined) {
            blk.recenterTrigger = { code: null, requireCleanPress: true };
          }
          if (blk.cursorSpeed === undefined) blk.cursorSpeed = 17;
          if (blk.maxDistance === undefined) blk.maxDistance = blk.controlMode === "aroundCharacter" ? 6.0 : 0;
          if (blk.followCharacter === undefined) blk.followCharacter = false;
          if (blk.anchorMode === undefined) blk.anchorMode = blk.followCharacter ? "player" : "screen";
          if (blk.speedBoostEnabled === undefined) blk.speedBoostEnabled = true;
          if (blk.speedBoostThreshold === undefined) blk.speedBoostThreshold = 0.8;
          if (blk.speedBoostMultiplier === undefined) blk.speedBoostMultiplier = 2.0;
          if (blk.showBoostCircle === undefined) blk.showBoostCircle = true;
          if (blk.requireStickRecenterOnCursorSwitch === undefined) blk.requireStickRecenterOnCursorSwitch = true;
          if (blk.stickRecenterThreshold === undefined) blk.stickRecenterThreshold = 0.15;
          if (blk.cursorPresets === undefined) {
            blk.cursorPresets = DEFAULT_STICK_CURSOR_PRESETS.map((p) => ({ ...p }));
          }
          if (blk.rawVectorPresets === undefined) {
            blk.rawVectorPresets = DEFAULT_RAW_VECTOR_PRESETS.map((p) => ({ ...p }));
          }
        } else if ((blk as any).type === "telekinesis") {
          const tkBlk = blk as any;
          if (tkBlk.aimInputModeOverride === undefined) tkBlk.aimInputModeOverride = "cursor";
          if (tkBlk.objectAimModeOverride === undefined) tkBlk.objectAimModeOverride = "inherit";
        } else if (
          (blk.type === "walkSprint" || blk.type === "locomotion") &&
          blk.mode === "analogStick"
        ) {
          blk.cursorSteerMode = "never";
          blk.cursorSteerTrigger = { code: null };
          blk.stickCursorInFront = false;
          blk.rawDirectionWhileWalking = false;
        }
      }
      if (!schema.gamepad.hasCursorBlockMigrated) {
        if (!schema.gamepad.blocks.some((b) => b && b.type === "cursor")) {
          const locoIdx = schema.gamepad.blocks.findIndex(
            (b) => b && (b.type === "walkSprint" || b.type === "locomotion" || b.type === "rollMovement")
          );
          const insertIdx = locoIdx >= 0 ? locoIdx + 1 : 0;
          schema.gamepad.blocks.splice(insertIdx, 0, {
            type: "cursor",
            id: "block-cursor-gp",
            name: "Game Cursor",
            enabled: true,
            stick: "rightStick",
            controlMode: "freeCursor",
            activationMode: "always",
            defaultAimMode: "rawVector",
            modeToggleTrigger: { code: "GamepadRS", requireCleanPress: true },
            activationTrigger: { code: null, requireCleanPress: false },
            recenterTrigger: { code: null, requireCleanPress: true },
            cursorSpeed: 17,
            maxDistance: 0,
            lockDistanceToMax: false,
            anchorMode: "player",
            followCharacter: true,
            speedBoostEnabled: true,
            speedBoostThreshold: 0.8,
            speedBoostMultiplier: 2.0,
            showBoostCircle: true,
            requireStickRecenterOnCursorSwitch: true,
            stickRecenterThreshold: 0.15,
            cursorPresets: DEFAULT_STICK_CURSOR_PRESETS.map((p) => ({ ...p })),
            rawVectorPresets: DEFAULT_RAW_VECTOR_PRESETS.map((p) => ({ ...p })),
          });
        }
        schema.gamepad.hasCursorBlockMigrated = true;
      }
    }
    if (!schema.keyboardMouse.pipeline) {
      schema.keyboardMouse.pipeline = JSON.parse(JSON.stringify(DefaultPipelineBindings));
    }
    if (!schema.pipeline) {
      schema.pipeline = schema.keyboardMouse.pipeline;
    }
    if (!schema.keyboardMouse.channels) {
      schema.keyboardMouse.channels = JSON.parse(JSON.stringify(DefaultPrebuiltChannels));
    }

    const migratePipeline = (pl: any[]) => {
      if (!Array.isArray(pl)) return;
      for (const b of pl) {
        if (b && b.source && (b.source as any).chordModifiers && Array.isArray((b.source as any).chordModifiers)) {
          const chords: string[] = (b.source as any).chordModifiers;
          if (chords.length > 0) {
            if (!b.source.additionalCodes) b.source.additionalCodes = [];
            for (const c of chords) {
              if (c && !b.source.additionalCodes.includes(c)) {
                b.source.additionalCodes.push(c);
              }
            }
          }
          delete (b.source as any).chordModifiers;
        }
      }
    };
    if (schema.keyboardMouse.pipeline) migratePipeline(schema.keyboardMouse.pipeline);
    if (schema.pipeline) migratePipeline(schema.pipeline);

    if (!schema.touch) {
      schema.touch = { tags: [], blocks: [], widgets: [], rules: [] };
    }
    const targetPrefabId = this.getTargetPrefabId(this.modalChar);
    const isSpeedBallSchema =
      targetPrefabId === "prefab_speed_ball" ||
      Boolean(this.modalChar?.rollMovementModule?.enabled);
    const isBulkerSchema =
      targetPrefabId === "prefab_grower_character" ||
      Boolean(this.modalChar?.vomitModule?.enabled);
    const isLaserGoatSchema =
      schema.id === "default" ||
      targetPrefabId === "prefab_player";
    if (
      (isSpeedBallSchema || isBulkerSchema || isLaserGoatSchema) &&
      (!Array.isArray(schema.touch.blocks) || schema.touch.blocks.length === 0)
    ) {
      const preset = isSpeedBallSchema
        ? createDefaultSpeedBallTouchConfig()
        : isBulkerSchema
          ? createDefaultBulkerTouchConfig()
          : createDefaultLaserGoatTouchConfig();
      schema.touch.widgets = preset.widgets;
      schema.touch.blocks = preset.blocks;
      schema.touch.mockAspectRatio = schema.touch.mockAspectRatio || preset.mockAspectRatio;
      if (preset.centerRingScale !== undefined && schema.touch.centerRingScale === undefined) {
        schema.touch.centerRingScale = preset.centerRingScale;
      }
    } else {
      if (!Array.isArray(schema.touch.widgets)) schema.touch.widgets = [];
      if (!Array.isArray(schema.touch.blocks)) schema.touch.blocks = [];
    }
    if (!Array.isArray(schema.touch.rules)) schema.touch.rules = [];
  }

  public static getActiveBlocks(schema: ControlSchema): ControlBlock[] {
    if (this.activeTab === "touch") {
      if (!schema.touch) {
        schema.touch = { tags: [], blocks: [], widgets: [], rules: [] };
      }
      if (!Array.isArray(schema.touch.blocks)) {
        schema.touch.blocks = [];
      }
      return schema.touch.blocks!;
    }
    if (this.activeTab === "gamepad") {
      if (!schema.gamepad.blocks) {
        schema.gamepad.blocks = JSON.parse(JSON.stringify(DefaultGamepadControlBlocks));
        schema.gamepad.hasCursorBlockMigrated = true;
      }
      return schema.gamepad.blocks!;
    }
    if (!schema.keyboardMouse.blocks) {
      schema.keyboardMouse.blocks = JSON.parse(JSON.stringify(DefaultControlBlocks));
    } else {
      for (const blk of schema.keyboardMouse.blocks) {
        if (!blk || blk.inheritFromPrefabId) continue;
        if (blk.type === "throw") {
          if (!blk.throwOverrideTrigger || blk.throwOverrideTrigger.code === "KeyT") {
            blk.throwOverrideTrigger = { code: "KeyR", requireCleanPress: false };
          }
        }
      }
    }
    return schema.keyboardMouse.blocks!;
  }

  public static ensureSchemaTags(schema: ControlSchema): void {
    if (!schema) return;
    const rev = getControlSchemaRevision();
    if (this.normalizedSchemaRevision.get(schema) === rev) return;
    this.ensureChannels(schema);
    // 1. Keyboard & Mouse Tags
    if (!schema.keyboardMouse.tags) {
      schema.keyboardMouse.tags = [];
    }
    // Clean up phantom "Always" tags if present
    schema.keyboardMouse.tags = schema.keyboardMouse.tags.filter(
      (t) => t.trigger.code !== "Always" && t.trigger.code !== "None" && Boolean(t.trigger.code)
    );
    const kTags = schema.keyboardMouse.tags;

    // Ensure at least one primary Action tag exists
    if (kTags.length === 0) {
      kTags.push({
        id: "tag-kbm-action",
        name: "Action",
        trigger: { device: "mouse", code: "MouseRight", mode: "hold" },
      });
    }

    for (const rule of schema.keyboardMouse.rules) {
      if (rule.trigger.code === "Always" || rule.trigger.code === "None" || !rule.trigger.code) {
        rule.tagId = undefined;
        continue;
      }
      if (!rule.tagId) {
        let matchingTag: InputTagBinding | undefined = kTags.find(
          (t) =>
            t.trigger.code === rule.trigger.code &&
            t.trigger.device === rule.trigger.device &&
            (t.trigger.chordModifiers?.join(",") ?? "") === (rule.trigger.chordModifiers?.join(",") ?? "")
        );
        if (!matchingTag) {
          const tagId = "tag-kbm-" + Math.random().toString(36).substring(2, 8);
          matchingTag = {
            id: tagId,
            name: rule.name ? rule.name.replace(/\s*\(.*\)/, "").trim() : `${rule.trigger.code}`,
            trigger: {
              device: rule.trigger.device,
              code: rule.trigger.code,
              chordModifiers: rule.trigger.chordModifiers ? [...rule.trigger.chordModifiers] : undefined,
              mode: rule.trigger.mode ?? "press",
            },
          };
          kTags.push(matchingTag);
        }
        rule.tagId = matchingTag.id;
      }
    }

    // 2. Gamepad Tags
    if (!schema.gamepad.tags) {
      schema.gamepad.tags = [];
    }
    schema.gamepad.tags = schema.gamepad.tags.filter(
      (t) => t.trigger.code !== "Always" && t.trigger.code !== "None" && Boolean(t.trigger.code)
    );
    const gpTags = schema.gamepad.tags;

    if (gpTags.length === 0) {
      gpTags.push({
        id: "tag-pad-action",
        name: "Action",
        trigger: { device: "gamepad", code: "GamepadRT", mode: "hold" },
      });
    }

    for (const rule of schema.gamepad.rules) {
      if (rule.trigger.code === "Always" || rule.trigger.code === "None" || !rule.trigger.code) {
        rule.tagId = undefined;
        continue;
      }
      if (!rule.tagId) {
        let matchingTag: InputTagBinding | undefined = gpTags.find((t) => t.trigger.code === rule.trigger.code);
        if (!matchingTag) {
          const tagId = "tag-pad-" + Math.random().toString(36).substring(2, 8);
          matchingTag = {
            id: tagId,
            name: rule.name ? rule.name.replace(/\s*\(.*\)/, "").trim() : `${rule.trigger.code}`,
            trigger: {
              device: "gamepad",
              code: rule.trigger.code,
              mode: rule.trigger.mode ?? "press",
            },
          };
          gpTags.push(matchingTag);
        }
        rule.tagId = matchingTag.id;
      }
    }

    // 3. Touch Tags
    if (!schema.touch.tags) {
      schema.touch.tags = [];
    }
    this.normalizedSchemaRevision.set(schema, rev);
  }

  public static getActiveDeviceTags(schema: ControlSchema): InputTagBinding[] {
    if (this.activeTab === "keyboardMouse") {
      if (!schema.keyboardMouse.tags) schema.keyboardMouse.tags = [];
      return schema.keyboardMouse.tags;
    }
    if (this.activeTab === "gamepad") {
      if (!schema.gamepad.tags) schema.gamepad.tags = [];
      return schema.gamepad.tags;
    }
    if (!schema.touch.tags) schema.touch.tags = [];
    return schema.touch.tags;
  }

  public static getActiveSchema(char: Character): ControlSchema {
    const targetPrefabId = char.prefabId || (char.id.startsWith("archetype_") ? char.id.replace("archetype_", "prefab_") : undefined);
    const prefab = targetPrefabId ? prefabManager.get(targetPrefabId) : undefined;
    const isRollingCreature = Boolean(char.rollMovementModule && !char.walkingModule);

    if (prefab?.controlSchema) {
      // If prefab already has a tailored schema, return it
      const hasLocoMismatch = isRollingCreature && prefab.controlSchema.keyboardMouse?.blocks?.some((b) => b.type === "walkSprint");
      if (!hasLocoMismatch) {
        char.controlSchema = prefab.controlSchema;
        this.ensureSchemaTags(prefab.controlSchema);
        return prefab.controlSchema;
      }
    }

    if (char.controlSchema) {
      const hasLocoMismatch = isRollingCreature && char.controlSchema.keyboardMouse?.blocks?.some((b) => b.type === "walkSprint");
      if (!hasLocoMismatch) {
        this.ensureSchemaTags(char.controlSchema);
        return char.controlSchema;
      }
    }

    // Creature capability tailored baseline
    const isFlyingCreature = Boolean((char.flightModule || char.telekinesisModule) && !char.jumpModule && !isRollingCreature);
    const baseSchema = isRollingCreature
      ? SpeedBallControlSchema
      : isFlyingCreature
        ? SkyKestrelControlSchema
        : DefaultControlSchema;
    char.controlSchema = JSON.parse(JSON.stringify(baseSchema));
    if (prefab) {
      prefab.controlSchema = char.controlSchema;
      if (prefab.archetype instanceof Character) {
        (prefab.archetype as Character).controlSchema = char.controlSchema;
      }
    }
    this.ensureSchemaTags(char.controlSchema!);
    return char.controlSchema!;
  }

  public static setActiveSchema(char: Character, schema: ControlSchema): void {
    const copy = JSON.parse(JSON.stringify(schema));
    char.controlSchema = copy;
    const targetPrefabId = char.prefabId || (char.id.startsWith("archetype_") ? char.id.replace("archetype_", "prefab_") : undefined);
    const prefab = targetPrefabId ? prefabManager.get(targetPrefabId) : undefined;
    if (prefab) {
      prefab.controlSchema = copy;
      if (prefab.archetype instanceof Character) {
        (prefab.archetype as Character).controlSchema = copy;
      }
    }
    if (this.modalPanel && targetPrefabId) {
      for (const ent of this.modalPanel.getActiveCharacters()) {
        if (ent.prefabId === targetPrefabId) {
          ent.controlSchema = copy;
        }
      }
    }
    bumpControlSchemaRevision();
  }

  private static getAutoWalkWhenOutOfRollEnergy(): boolean {
    const targetPrefabId = this.getTargetPrefabId(this.modalChar);
    const prefab = targetPrefabId ? prefabManager.get(targetPrefabId) : undefined;
    if (prefab?.archetype instanceof Character && prefab.archetype.locomotionStanceModule) {
      return Boolean(prefab.archetype.locomotionStanceModule.autoWalkWhenOutOfRollEnergy);
    }
    return Boolean(this.modalChar?.locomotionStanceModule?.autoWalkWhenOutOfRollEnergy);
  }

  private static setAutoWalkWhenOutOfRollEnergy(enabled: boolean): void {
    const targetPrefabId = this.getTargetPrefabId(this.modalChar);
    const liveCharPrefabId = this.getRawCharPrefabId(this.modalChar);
    if (this.modalChar?.locomotionStanceModule && (!targetPrefabId || liveCharPrefabId === targetPrefabId)) {
      this.modalChar.locomotionStanceModule.autoWalkWhenOutOfRollEnergy = enabled;
    }
    const prefab = targetPrefabId ? prefabManager.get(targetPrefabId) : undefined;
    if (prefab?.archetype instanceof Character && prefab.archetype.locomotionStanceModule) {
      prefab.archetype.locomotionStanceModule.autoWalkWhenOutOfRollEnergy = enabled;
    }
    if (this.modalPanel && targetPrefabId) {
      for (const ent of this.modalPanel.getActiveCharacters()) {
        if (ent.prefabId === targetPrefabId && ent.locomotionStanceModule) {
          ent.locomotionStanceModule.autoWalkWhenOutOfRollEnergy = enabled;
        }
      }
    }
    if (typeof document !== "undefined") {
      const stanceChk = document.getElementById("check-stance-auto-walk-no-energy") as HTMLInputElement | null;
      if (stanceChk) {
        stanceChk.checked = enabled;
      }
    }
    this.syncLiveWorkingSchema();
  }

  public static syncLiveWorkingSchema(): void {
    if (!this.modalChar || !this.workingSchema) return;
    const targetPrefabId = this.getTargetPrefabId(this.modalChar);
    const liveCharPrefabId = this.getRawCharPrefabId(this.modalChar);
    if (!targetPrefabId || liveCharPrefabId === targetPrefabId) {
      this.modalChar.controlSchema = JSON.parse(JSON.stringify(this.workingSchema));
    }
    if (targetPrefabId) {
      this.modifiedPrefabIds.add(targetPrefabId);
    }
    const prefab = targetPrefabId ? prefabManager.get(targetPrefabId) : undefined;
    if (prefab) {
      prefab.controlSchema = JSON.parse(JSON.stringify(this.workingSchema));
      if (prefab.archetype instanceof Character) {
        (prefab.archetype as Character).controlSchema = JSON.parse(JSON.stringify(this.workingSchema));
      }
    }
    if (this.modalPanel && targetPrefabId) {
      for (const ent of this.modalPanel.getActiveCharacters()) {
        if (ent.prefabId === targetPrefabId) {
          ent.controlSchema = JSON.parse(JSON.stringify(this.workingSchema));
        }
      }
    }
    bumpControlSchemaRevision();
  }

  public static notifyRuleFired(ruleId: string): void {
    // 1. Highlight in separate popout window
    if (this.popoutWindow && !this.popoutWindow.closed) {
      const doc = this.popoutWindow.document;
      const card = doc.getElementById(`rule-card-${ruleId}`);
      if (card) {
        card.style.borderColor = "#38bdf8";
        card.style.boxShadow = "0 0 12px rgba(56, 189, 248, 0.8)";
        setTimeout(() => {
          if (card) {
            card.style.borderColor = "rgba(255, 255, 255, 0.08)";
            card.style.boxShadow = "none";
          }
        }, 150);
      }
    }

    // 2. Highlight in fallback in-page modal
    if (this.modalOverlay) {
      const card = this.modalOverlay.querySelector(`#rule-card-${ruleId}`) as HTMLElement | null;
      if (card) {
        card.style.borderColor = "#38bdf8";
        card.style.boxShadow = "0 0 12px rgba(56, 189, 248, 0.8)";
        setTimeout(() => {
          if (card) {
            card.style.borderColor = "rgba(255, 255, 255, 0.08)";
            card.style.boxShadow = "none";
          }
        }, 150);
      }
    }
  }

  public static updateLiveDiagnostics(char: Character, ctx?: any): void {
    const isPopoutActive = Boolean(this.popoutWindow && !this.popoutWindow.closed);
    const isModalActive = this.isModalOpen();
    if (!isPopoutActive && !isModalActive) return;
    if (this.modalChar !== char || !this.workingSchema) return;

    const rules =
      this.activeTab === "keyboardMouse"
        ? this.workingSchema.keyboardMouse.rules
        : this.activeTab === "gamepad"
          ? this.workingSchema.gamepad.rules
          : this.workingSchema.touch.rules;

    const effectiveCtx = ctx ?? {
      character: char,
      dt: 1 / 60,
      isHoldingItem: Boolean(char.heldObject),
      heldItemIsEdible: Boolean(char.canConsumeHeldObject()),
      heldItemHasPrimaryAbility: Boolean(char.hasPrimaryItemAbility()),
      targetInReach: null,
      isGrounded: Boolean(char.isRestingOnSurface),
      isClimbing: Boolean(char.isClimbing),
      stagedAction: char.stagedAction,
      facingAngle: char.facingAngle ?? 0,
      mouseAimPos: { x: 0, y: 0 },
      reticleAimPos: { x: 0, y: 0 },
      isKeyDown: () => false,
      isMouseButtonDown: () => false,
      isGamepadButtonDown: () => false,
      getGamepadAxis: () => ({ x: 0, y: 0 }),
      schema: this.workingSchema,
    };

    const checkRules = (ruleList: ControlRule[]) => {
      for (const rule of ruleList) {
        const match = ControlSchemaArbiter.evaluateAllConditions(rule, effectiveCtx);
        if (isPopoutActive) {
          const pip = this.popoutWindow!.document.getElementById(`pip-${rule.id}`);
          if (pip) {
            pip.style.background = match ? "#10b981" : "#475569";
            pip.style.boxShadow = match ? "0 0 6px rgba(16, 185, 129, 0.85)" : "none";
          }
        }
        if (isModalActive && this.modalOverlay) {
          const pip = this.modalOverlay.querySelector(`#pip-${rule.id}`) as HTMLElement | null;
          if (pip) {
            pip.style.background = match ? "#10b981" : "#475569";
            pip.style.boxShadow = match ? "0 0 6px rgba(16, 185, 129, 0.85)" : "none";
          }
        }
        for (const stmt of ControlSchemaArbiter.getRuleBody(rule)) {
          if (stmt.type === "nestedThread") {
            checkRules(stmt.rules);
          }
        }
      }
    };
    checkRules(rules);
  }

  // --- Window / Modal Open & Lifecycle ---

  public static getWindowName(char?: Character | null): string {
    return "ControlsSchemaWindow_" + (char?.playerId || "keyboard");
  }

  public static openModal(panel: DevPanel, char: Character): void {
    this.openWindow(panel, char);
  }

  public static openWindow(panel: DevPanel, char: Character): void {
    this.modalChar = char;
    this.modalPrefabId = this.getRawCharPrefabId(char);
    this.modalPanel = panel;
    const schema = this.getActiveSchema(char);
    this.ensureChannels(schema);
    this.workingSchema = JSON.parse(JSON.stringify(schema));
    this.showJsonEditor = false;
    this.jsonErrorMessage = null;
    this.listeningRuleId = null;
    this.listeningForwardTrigger = false;
    this.listeningLocoKey = null;
    this.listeningBlockTarget = null;

    if (typeof document !== "undefined" && document.pointerLockElement) {
      try {
        document.exitPointerLock();
      } catch { }
    }

    try {
      localStorage.setItem("pcg_controls_popout_open", "true");
    } catch { }

    // If popout window is already open, focus it and update content
    if (this.popoutWindow && !this.popoutWindow.closed) {
      try {
        this.popoutWindow.document.title = `🎮 Controls Schema — ${char.name || "Character"}`;
        this.popoutWindow.focus();
        this.renderActiveView();
        return;
      } catch {
        this.popoutWindow = null;
      }
    }

    // Try opening as a dedicated separate program window (OS window)
    const width = 840;
    const height = 900;
    const left = Math.max(20, window.screenX + 30);
    const top = Math.max(20, window.screenY + 30);
    const windowFeatures = `width=${width},height=${height},left=${left},top=${top},menubar=no,toolbar=no,location=no,status=no,resizable=yes,scrollbars=yes`;

    let popout: Window | null = null;
    try {
      popout = window.open("", this.getWindowName(char), windowFeatures);
    } catch {
      popout = null;
    }

    if (popout && !popout.closed) {
      this.setupPopoutWindow(popout, char);
      return;
    }

    // Fallback: If browser blocked popups, open in-canvas modal dialog
    this.openInCanvasModal(panel, char);
  }

  public static setupPopoutWindow(popout: Window, char: Character): void {
    this.popoutWindow = popout;
    this.isParentReloading = false;
    this.lastRebindTime = Date.now();

    // Close any fallback in-page modal
    if (this.modalOverlay) {
      this.modalOverlay.remove();
      this.modalOverlay = null;
    }

    try {
      popout.document.open();
      popout.document.write(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>🎮 Controls Schema — ${char.name || "Character"}</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 0;
      background: #090d16;
      color: #e2e8f0;
      font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      height: 100vh;
      overflow: hidden;
      display: flex;
      flex-direction: column;
    }
    ::-webkit-scrollbar { width: 10px; height: 10px; }
    ::-webkit-scrollbar-track { background: rgba(15, 23, 42, 0.6); }
    ::-webkit-scrollbar-thumb { background: #38bdf8; border-radius: 5px; }
    ::-webkit-scrollbar-thumb:hover { background: #7dd3fc; }
    .btn-secondary-action {
      background: #1e293b;
      color: #cbd5e1;
      border: 1px solid rgba(255, 255, 255, 0.12);
      border-radius: 5px;
      cursor: pointer;
      transition: all 0.15s ease;
    }
    .btn-secondary-action:hover {
      background: #334155;
      color: #f8fafc;
      border-color: rgba(255, 255, 255, 0.25);
    }
    .dev-select {
      background: #0f172a;
      color: #cbd5e1;
      border: 1px solid rgba(255, 255, 255, 0.12);
      border-radius: 5px;
      padding: 4px 6px;
      outline: none;
    }
    .dev-select:focus {
      border-color: #38bdf8;
    }
    @keyframes pulse {
      0%, 100% { opacity: 1; }
      50% { opacity: 0.5; }
    }
  </style>
</head>
<body>
  <div id="controls-window-root" style="flex: 1; display: flex; flex-direction: column; height: 100%; overflow: hidden;"></div>
  <script>
    (function() {
      function tryRebind() {
        try {
          if (window.opener && window.opener.ControlsInspector && typeof window.opener.ControlsInspector.rebindPopoutWindow === "function") {
            window.opener.ControlsInspector.rebindPopoutWindow(window);
            return true;
          }
        } catch(e) {}
        return false;
      }

      window.addEventListener("DOMContentLoaded", function() {
        setTimeout(tryRebind, 50);
      });

      setInterval(function() {
        try {
          if (!window.opener || window.opener.closed) return;
          if (window.__needsRebind && window.opener.ControlsInspector) {
            window.__needsRebind = false;
            tryRebind();
          }
        } catch(e) {}
      }, 250);
    })();
  </script>
</body>
</html>`);
      popout.document.close();

      // Copy stylesheet references into popout window
      document.querySelectorAll("link[rel='stylesheet'], style").forEach((tag) => {
        try {
          popout!.document.head.appendChild(tag.cloneNode(true));
        } catch { }
      });

      // Cleanup when user closes popout window
      popout.addEventListener("unload", () => {
        if (!ControlsInspector.isParentReloading) {
          try {
            localStorage.removeItem("pcg_controls_popout_open");
          } catch { }
          ControlsInspector.popoutWindow = null;
        }
      });
    } catch (e) {
      console.warn("Could not setup popout document:", e);
    }

    this.renderActiveView();
  }

  public static restorePopoutIfPreviouslyOpen(panel: DevPanel, char: Character): void {
    let wasOpen = false;
    try {
      wasOpen = localStorage.getItem("pcg_controls_popout_open") === "true";
    } catch { }
    if (!wasOpen) return;

    this.modalChar = char;
    this.modalPrefabId = this.getRawCharPrefabId(char);
    this.modalPanel = panel;
    const windowName = this.getWindowName(char);
    let popout: Window | null = null;
    try {
      popout = window.open("", windowName);
    } catch {
      popout = null;
    }

    if (popout && !popout.closed) {
      const schema = this.getActiveSchema(char);
      this.ensureChannels(schema);
      this.workingSchema = JSON.parse(JSON.stringify(schema));
      this.setupPopoutWindow(popout, char);
    }
  }

  public static rebindPopoutWindow(popout: Window): void {
    if (!popout || popout.closed) return;
    if (Date.now() - this.lastRebindTime < 350) return;
    this.lastRebindTime = Date.now();
    this.popoutWindow = popout;
    this.isParentReloading = false;

    if (!this.modalChar && (window as any).character) {
      this.modalChar = (window as any).character;
      this.modalPrefabId = this.getRawCharPrefabId(this.modalChar);
    }
    if (!this.modalPanel && (window as any).devPanel) {
      this.modalPanel = (window as any).devPanel;
    }

    if (this.modalChar) {
      const pinnedPrefab = this.modalPrefabId ? prefabManager.get(this.modalPrefabId) : undefined;
      const schema = pinnedPrefab?.controlSchema
        ? JSON.parse(JSON.stringify(pinnedPrefab.controlSchema))
        : this.getActiveSchema(this.modalChar);
      this.ensureChannels(schema);
      this.workingSchema = JSON.parse(JSON.stringify(schema));
      this.setupPopoutWindow(popout, this.modalChar);
    }
  }

  private static openInCanvasModal(_panel: DevPanel, _char: Character): void {
    if (typeof document !== "undefined" && document.pointerLockElement) {
      try {
        document.exitPointerLock();
      } catch { }
    }

    if (this.modalOverlay) {
      this.modalOverlay.remove();
    }

    const overlay = document.createElement("div");
    overlay.id = "controls-modal-overlay";
    overlay.style.cssText = `
      position: fixed;
      inset: 0;
      width: 100vw;
      height: 100vh;
      background: rgba(3, 7, 18, 0.80);
      backdrop-filter: blur(6px);
      z-index: 10000;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      padding: 16px;
      overflow: hidden;
      box-sizing: border-box;
    `;
    document.body.appendChild(overlay);
    this.modalOverlay = overlay;

    overlay.onclick = (e) => {
      if (e.target === overlay) {
        this.closeModal();
      }
    };

    this.keydownListener = (e: KeyboardEvent) => {
      if (e.code === "Escape") {
        if (this.listeningRuleId || this.listeningForwardTrigger) return;
        this.closeModal();
      }
    };
    window.addEventListener("keydown", this.keydownListener);

    this.renderActiveView();
  }

  public static closeModal(): void {
    try {
      localStorage.removeItem("pcg_controls_popout_open");
    } catch { }
    if (this.recorderCleanup) {
      this.recorderCleanup();
      this.recorderCleanup = null;
    }
    if (this.keydownListener) {
      window.removeEventListener("keydown", this.keydownListener);
      this.keydownListener = null;
    }
    if (this.popoutWindow && !this.popoutWindow.closed) {
      this.popoutWindow.close();
      this.popoutWindow = null;
    }
    if (this.modalOverlay) {
      this.modalOverlay.remove();
      this.modalOverlay = null;
    }
    const popover = document.getElementById("action-picker-popover");
    if (popover) popover.remove();

    this.modalChar = null;
    this.modalPrefabId = undefined;
    this.modalPanel = null;
    this.workingSchema = null;
    this.listeningRuleId = null;
    this.listeningForwardTrigger = false;
    this.listeningLocoKey = null;
    this.listeningBlockTarget = null;
    this.modifiedPrefabIds.clear();
  }

  private static async saveAndCommit(): Promise<void> {
    if (!this.modalChar || !this.workingSchema) return;

    const char = this.modalChar;
    const schema = this.workingSchema;
    const root = this.getRootContainer();

    // Pre-save flush: ensure all live select and input values in the DOM are written to workingSchema
    if (root) {
      root.querySelectorAll(".select-action-stage-group").forEach((sel) => {
        const rId = (sel as HTMLElement).dataset.ruleId;
        const sIdx = parseInt((sel as HTMLElement).dataset.statementIdx ?? "0", 10);
        const val = (sel as HTMLSelectElement).value;
        const rule = this.findRule(schema, rId);
        if (rule) {
          const stmts = ControlSchemaArbiter.getRuleBody(rule);
          if (stmts[sIdx] && stmts[sIdx].type === "action") {
            const act = (stmts[sIdx] as ActionStatement).action;
            act.args = { ...(act.args || {}), group: val };
            rule.body = stmts;
            ControlSchemaArbiter.syncRuleFromStatements(rule);
          }
        }
      });
      root.querySelectorAll(".select-action-stage").forEach((sel) => {
        const rId = (sel as HTMLElement).dataset.ruleId;
        const sIdx = parseInt((sel as HTMLElement).dataset.statementIdx ?? "0", 10);
        const val = (sel as HTMLSelectElement).value;
        const rule = this.findRule(schema, rId);
        if (rule) {
          const stmts = ControlSchemaArbiter.getRuleBody(rule);
          if (stmts[sIdx] && stmts[sIdx].type === "action") {
            const act = (stmts[sIdx] as ActionStatement).action;
            act.args = { ...(act.args || {}), stage: val };
            rule.body = stmts;
            ControlSchemaArbiter.syncRuleFromStatements(rule);
          }
        }
      });
      root.querySelectorAll(".select-cond-stage-group").forEach((sel) => {
        const rId = (sel as HTMLElement).dataset.ruleId;
        const cPath = (sel as HTMLElement).dataset.condPath ?? "";
        const val = (sel as HTMLSelectElement).value;
        const rule = this.findRule(schema, rId);
        if (rule) {
          const targetCond = ControlsInspector.getConditionByPath(rule, cPath);
          if (targetCond) {
            targetCond.stageGroup = val;
          }
        }
      });
      root.querySelectorAll(".select-cond-stage").forEach((sel) => {
        const rId = (sel as HTMLElement).dataset.ruleId;
        const cPath = (sel as HTMLElement).dataset.condPath ?? "";
        const val = (sel as HTMLSelectElement).value;
        const rule = this.findRule(schema, rId);
        if (rule) {
          const targetCond = ControlsInspector.getConditionByPath(rule, cPath);
          if (targetCond) {
            targetCond.param = val;
          }
        }
      });
      root.querySelectorAll(".input-cond-param").forEach((inp) => {
        const rId = (inp as HTMLElement).dataset.ruleId;
        const cPath = (inp as HTMLElement).dataset.condPath ?? "";
        const val = (inp as HTMLInputElement).value;
        const rule = this.findRule(schema, rId);
        if (rule) {
          const targetCond = ControlsInspector.getConditionByPath(rule, cPath);
          if (targetCond) {
            targetCond.param = val;
          }
        }
      });
    }

    const saveBtn = root?.querySelector("#btn-modal-save-close") as HTMLButtonElement | null;
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.textContent = "⏳ Saving to Project...";
    }

    try {
      const pinnedPrefabId = this.getTargetPrefabId(char);
      const flushedParents = ControlBlockInheritance.flushAndStripInheritedBlocks(
        schema,
        pinnedPrefabId
      );
      for (const pid of flushedParents) {
        this.modifiedPrefabIds.add(pid);
        this.syncPrefabSchemaToActiveCharacters(pid);
      }
      await DevConfigPersistence.saveControlSchema(this.modalPanel, char, schema, this.modifiedPrefabIds, pinnedPrefabId);
      this.modifiedPrefabIds.clear();
      const targetPrefabId = pinnedPrefabId;
      const prefab = targetPrefabId ? prefabManager.get(targetPrefabId) : undefined;
      const targetDesc = prefab ? `${prefab.name} Prefab` : (char.name || "Character");
      this.showToast(`✓ Saved & persisted controls for ${targetDesc} to worldConfig.json!`);
    } catch (err: any) {
      console.error("Failed to save controls:", err);
      this.showToast(`❌ Save failed: ${err.message || err}`, true);
    } finally {
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.textContent = "💾 Save & Apply";
      }
      this.renderActiveView();
    }
  }

  private static showToast(message: string, isError = false): void {
    const targets: Document[] = [document];
    if (this.popoutWindow && !this.popoutWindow.closed) {
      targets.push(this.popoutWindow.document);
    }

    for (const doc of targets) {
      const existing = doc.getElementById("controls-save-toast");
      if (existing) existing.remove();

      const toast = doc.createElement("div");
      toast.id = "controls-save-toast";
      toast.style.cssText = `
        position: fixed;
        bottom: 24px;
        right: 24px;
        background: ${isError ? "rgba(239, 68, 68, 0.95)" : "rgba(16, 185, 129, 0.95)"};
        color: #ffffff;
        padding: 10px 18px;
        border-radius: 8px;
        font-size: 0.82rem;
        font-weight: 600;
        box-shadow: 0 10px 25px rgba(0,0,0,0.5);
        z-index: 10001;
        display: flex;
        align-items: center;
        gap: 8px;
        pointer-events: none;
      `;
      toast.innerHTML = `<span>${isError ? "⚠️" : "✓"}</span> <span>${message}</span>`;
      doc.body.appendChild(toast);
      setTimeout(() => {
        toast.style.opacity = "0";
        toast.style.transition = "opacity 0.3s ease-out";
        setTimeout(() => toast.remove(), 300);
      }, 2000);
    }
  }

  // --- View Rendering (Popout Window or In-Canvas Dialog) ---

  private static getRootContainer(): HTMLElement | null {
    if (this.popoutWindow && !this.popoutWindow.closed) {
      return this.popoutWindow.document.getElementById("controls-window-root");
    }
    if (this.modalOverlay) {
      return this.modalOverlay;
    }
    return null;
  }

  private static renderActiveView(): void {
    const root = this.getRootContainer();
    if (!root || !this.modalChar || !this.workingSchema) return;

    const existingBody = root.querySelector("#controls-scroll-body") as HTMLElement | null;
    const prevScrollTop = existingBody ? existingBody.scrollTop : 0;

    const char = this.modalChar;
    const schema = this.workingSchema;
    const targetPrefabId = this.getTargetPrefabId(char);
    const prefab = targetPrefabId ? prefabManager.get(targetPrefabId) : undefined;
    const prefabName = prefab ? `${prefab.icon} ${prefab.name}` : null;
    const schemaOptions = this.getEditableSchemaOptions(char);
    const isPopout = Boolean(this.popoutWindow && !this.popoutWindow.closed);

    const activeRulesCount =
      this.activeTab === "keyboardMouse"
        ? schema.keyboardMouse.rules.length
        : this.activeTab === "gamepad"
          ? schema.gamepad.rules.length
          : schema.touch.rules.length;

    const dialogHtml = `
      <div id="controls-dialog-container" style="
        background: #0b1120;
        ${isPopout ? "height: 100%; border: none; border-radius: 0;" : "border: 1px solid rgba(148, 163, 184, 0.25); border-radius: 10px; width: 880px; max-width: 96vw; height: min(900px, calc(100vh - 28px)); max-height: calc(100vh - 28px);"}
        display: flex;
        flex-direction: column;
        overflow: hidden;
        color: #ffffff;
        box-shadow: ${isPopout ? "none" : "0 25px 60px rgba(0, 0, 0, 0.85)"};
      ">
        <style>
          #controls-scroll-body::-webkit-scrollbar { width: 10px; height: 10px; }
          #controls-scroll-body::-webkit-scrollbar-track { background: rgba(15, 23, 42, 0.6); border-radius: 5px; }
          #controls-scroll-body::-webkit-scrollbar-thumb { background: rgba(148, 163, 184, 0.35); border-radius: 5px; border: 2px solid rgba(15, 23, 42, 0.6); }
          #controls-scroll-body::-webkit-scrollbar-thumb:hover { background: rgba(148, 163, 184, 0.55); }
        </style>
        <!-- Title Bar / Header -->
        <div style="flex-shrink: 0; display: flex; justify-content: space-between; align-items: center; padding: 12px 18px; background: rgba(15, 23, 42, 0.98); border-bottom: 1px solid rgba(148, 163, 184, 0.2);">
          <div style="display: flex; align-items: center; gap: 10px;">
            <span style="font-size: 1.15rem;">🎮</span>
            <div>
              <div style="font-weight: 700; font-size: 0.94rem; color: #ffffff; display: flex; align-items: center; gap: 8px;">
                Controls Schema: <span style="color: #ffffff;">${char.name || "Character"}</span>
                <span class="badge" style="background: rgba(255, 255, 255, 0.08); color: #ffffff; font-size: 0.68rem; padding: 2px 6px; border-radius: 4px; border: 1px solid rgba(148, 163, 184, 0.2);">ID: ${char.id}</span>
                ${isPopout ? `<span class="badge" style="background: rgba(255, 255, 255, 0.08); color: #ffffff; font-size: 0.68rem; padding: 2px 6px; border-radius: 4px; border: 1px solid rgba(148, 163, 184, 0.2);">🪟 Separate Window</span>` : ""}
              </div>
            </div>
          </div>
          <button id="btn-close-controls-modal" class="btn-secondary-action" style="padding: 4px 10px; font-size: 0.82rem; color: #ffffff; border: 1px solid rgba(148, 163, 184, 0.25); background: transparent;" title="Close Window">✕ Close</button>
        </div>

        <!-- Subheader: Linked Prefab Bar & Schema Switcher -->
        <div style="flex-shrink: 0; padding: 10px 18px; background: rgba(15, 23, 42, 0.7); border-bottom: 1px solid rgba(148, 163, 184, 0.15); display: flex; flex-direction: column; gap: 8px;">
          <div style="display: flex; justify-content: space-between; align-items: center; background: rgba(255, 255, 255, 0.04); border: 1px solid rgba(148, 163, 184, 0.2); border-radius: 6px; padding: 6px 12px;">
            <div style="display: flex; align-items: center; gap: 8px;">
              <span style="font-size: 0.76rem; color: #94a3b8; font-weight: 600;">Linked Archetype:</span>
              <span style="font-size: 0.78rem; color: #ffffff; font-weight: 600;">${prefabName || "(Standalone Character)"}</span>
              ${prefab ? `<span class="badge" style="background: rgba(255, 255, 255, 0.08); color: #ffffff; font-size: 0.68rem; padding: 2px 6px; border-radius: 4px; border: 1px solid rgba(148, 163, 184, 0.2);">Auto-Persists to Prefab on Save</span>` : ""}
            </div>
            <div style="display: flex; gap: 6px;">
              ${prefab
        ? `
                <button id="btn-revert-controls-from-prefab" class="btn-secondary-action" style="font-size: 0.72rem; padding: 3px 8px; color: #ffffff; border: 1px solid rgba(148, 163, 184, 0.25); background: rgba(255, 255, 255, 0.05);" title="Discard unsaved changes and reload clean controls from prefab archetype">↺ Reset to Prefab Defaults</button>
              `
        : `
                <button id="btn-make-char-prefab" class="btn-secondary-action" style="font-size: 0.72rem; padding: 3px 8px; color: #ffffff; border: 1px solid rgba(148, 163, 184, 0.25); background: rgba(255, 255, 255, 0.05);" title="Turn this character into a reusable Character Prefab with this control schema">📦 Save as New Prefab</button>
              `
      }
            </div>
          </div>

          <div style="display: flex; justify-content: space-between; align-items: center; gap: 10px;">
            <label for="select-edit-control-schema" style="font-size: 0.78rem; font-weight: 600; color: #94a3b8; white-space: nowrap;">Edit Control Schema:</label>
            <select id="select-edit-control-schema" class="dev-select" style="flex: 1; font-size: 0.76rem; color: #ffffff; background: #0f172a; border: 1px solid rgba(148, 163, 184, 0.25);">
              ${schemaOptions.map(
        (opt) => `<option value="${opt.value}" ${opt.selected ? "selected" : ""}>${opt.label}</option>`
      ).join("")}
            </select>
          </div>
        </div>

        <!-- Device Channel Tabs -->
        <div style="flex-shrink: 0; display: flex; gap: 4px; padding: 8px 18px 0 18px; background: rgba(15, 23, 42, 0.5);">
          <button id="tab-btn-kbm" class="btn-secondary-action" style="flex: 1; font-size: 0.78rem; padding: 7px 12px; font-weight: 600; border-bottom: none; border-bottom-left-radius: 0; border-bottom-right-radius: 0; ${this.activeTab === "keyboardMouse" ? "background: #0f172a; color: #ffffff; border: 1px solid rgba(148, 163, 184, 0.35); border-bottom: 2px solid #ffffff;" : "background: transparent; color: #94a3b8; border: 1px solid rgba(148, 163, 184, 0.2);"}" >
            ⌨️ Keyboard & Mouse
          </button>
          <button id="tab-btn-pad" class="btn-secondary-action" style="flex: 1; font-size: 0.78rem; padding: 7px 12px; font-weight: 600; border-bottom: none; border-bottom-left-radius: 0; border-bottom-right-radius: 0; ${this.activeTab === "gamepad" ? "background: #0f172a; color: #ffffff; border: 1px solid rgba(148, 163, 184, 0.35); border-bottom: 2px solid #ffffff;" : "background: transparent; color: #94a3b8; border: 1px solid rgba(148, 163, 184, 0.2);"}" >
            🎮 Gamepad
          </button>
          <button id="tab-btn-tch" class="btn-secondary-action" style="flex: 1; font-size: 0.78rem; padding: 7px 12px; font-weight: 600; border-bottom: none; border-bottom-left-radius: 0; border-bottom-right-radius: 0; ${this.activeTab === "touch" ? "background: #0f172a; color: #ffffff; border: 1px solid rgba(148, 163, 184, 0.35); border-bottom: 2px solid #ffffff;" : "background: transparent; color: #94a3b8; border: 1px solid rgba(148, 163, 184, 0.2);"}" >
            📱 Mobile Touch
          </button>
        </div>

        <!-- Scrollable Modal Body -->
        <div id="controls-scroll-body" style="position: relative; flex: 1 1 0px; min-height: 0; overflow-y: scroll; scrollbar-width: thin; scrollbar-color: rgba(148, 163, 184, 0.4) rgba(15, 23, 42, 0.6); padding: 14px 18px; display: flex; flex-direction: column; gap: 12px; background: #090d16;">
          
          ${this.activeTab === "touch" ? `
            ${TouchControlsBuilderUi.renderStickyMockScreenHtml(schema, this.selectedTouchWidgetId, this.getTargetPrefabId(this.modalChar))}
            ${TouchControlsBuilderUi.renderSelectedWidgetEditorHtml(schema, this.selectedTouchWidgetId, this.getTargetPrefabId(this.modalChar))}
            ${this.renderBlocksHtml(schema)}
          ` : this.activeTab === "keyboardMouse" || this.activeTab === "gamepad" ? `
            ${this.renderBlocksHtml(schema)}
          ` : `
            <!-- Touch Locomotion Paradigm Section -->
            <div id="section-locomotion" style="background: rgba(15, 23, 42, 0.85); border-radius: 8px; border: 1px solid rgba(148, 163, 184, 0.25); padding: 12px; display: flex; flex-direction: column; gap: 8px; box-shadow: 0 4px 12px rgba(0,0,0,0.25);">
              <div style="display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid rgba(148, 163, 184, 0.15); padding-bottom: 8px;">
                <span style="font-size: 0.84rem; font-weight: 700; color: #ffffff; display: flex; align-items: center; gap: 6px;">
                  📱 Touch Locomotion & Widgets
                </span>
              </div>
              <div id="controls-paradigms-container">
                ${this.renderParadigmsHtml(schema)}
              </div>
            </div>

            <!-- Rules Matrix Header -->
            <div id="section-rules-header" style="display: flex; justify-content: space-between; align-items: center; margin-top: 4px; padding-top: 6px; border-top: 1px solid rgba(148, 163, 184, 0.15);">
              <span style="font-size: 0.80rem; font-weight: 700; color: #ffffff; display: flex; align-items: center; gap: 6px;">
                ⚡ Action Threads (${activeRulesCount} branches)
              </span>
              <div style="display: flex; gap: 6px; align-items: center;">
                <button id="btn-add-control-rule" class="btn-secondary-action" type="button" style="font-size: 0.74rem; padding: 4px 12px; color: #ffffff; border: 1px solid rgba(148, 163, 184, 0.35); background: rgba(255, 255, 255, 0.08); font-weight: 600;">
                  + Add Rule
                </button>
              </div>
            </div>

            <!-- Rules List Container -->
            <div id="rules-list-container" style="display: flex; flex-direction: column; gap: 8px;">
              ${this.renderRulesListHtml(char, schema)}
            </div>
          `}

          <!-- Collapsible Raw JSON Editor Drawer -->
          <div style="margin-top: 8px; border-top: 1px solid rgba(148, 163, 184, 0.15); padding-top: 10px;">
            <div style="display: flex; justify-content: space-between; align-items: center;">
              <button id="btn-toggle-json-drawer" class="btn-secondary-action" type="button" style="font-size: 0.74rem; padding: 4px 10px; color: #ffffff; border: 1px solid rgba(148, 163, 184, 0.25); background: transparent;">
                ${this.showJsonEditor ? "▲ Hide Raw JSON" : "📋 View / Edit Raw JSON"}
              </button>
              <span style="font-size: 0.70rem; color: #64748b;">Direct JSON Schema inspection & export</span>
            </div>

            ${this.showJsonEditor
        ? `
              <div style="margin-top: 8px; display: flex; flex-direction: column; gap: 6px; background: rgba(15, 23, 42, 0.8); border: 1px solid rgba(148, 163, 184, 0.25); border-radius: 6px; padding: 8px;">
                ${this.jsonErrorMessage
          ? `<div style="color: #ffffff; font-size: 0.72rem; background: rgba(239, 68, 68, 0.2); padding: 4px 8px; border-radius: 4px; border: 1px solid rgba(239, 68, 68, 0.4);">⚠️ ${this.jsonErrorMessage}</div>`
          : ""
        }
                <textarea id="textarea-controls-json" style="width: 100%; height: 200px; font-family: monospace; font-size: 0.72rem; background: #090d16; color: #ffffff; border: 1px solid rgba(148, 163, 184, 0.25); border-radius: 4px; padding: 8px; resize: vertical; box-sizing: border-box;" spellcheck="false">${JSON.stringify(
          schema,
          null,
          2
        )}</textarea>
                <div style="display: flex; justify-content: flex-end; gap: 6px;">
                  <button id="btn-copy-json" class="btn-secondary-action" style="font-size: 0.72rem; padding: 3px 8px; color: #ffffff; border: 1px solid rgba(148, 163, 184, 0.25); background: transparent;">📋 Copy JSON</button>
                  <button id="btn-apply-json" class="btn-secondary-action" style="font-size: 0.72rem; padding: 3px 12px; color: #ffffff; border: 1px solid rgba(148, 163, 184, 0.35); background: rgba(255, 255, 255, 0.08); font-weight: 600;">Apply JSON Changes</button>
                </div>
              </div>
            `
        : ""
      }
          </div>
        </div>

        <!-- Footer Bar -->
        <div style="flex-shrink: 0; display: flex; justify-content: space-between; align-items: center; padding: 12px 18px; background: rgba(15, 23, 42, 0.98); border-top: 1px solid rgba(148, 163, 184, 0.15);">
          <div style="font-size: 0.74rem; color: #94a3b8;">
            Schema: <strong style="color: #ffffff;">${schema.name}</strong>
          </div>
          <div style="display: flex; gap: 8px;">
            <button id="btn-modal-cancel" class="btn-secondary-action" style="padding: 6px 14px; font-size: 0.78rem; color: #94a3b8; border: 1px solid rgba(148, 163, 184, 0.2); background: transparent;">Close</button>
            <button id="btn-modal-save-close" class="btn-secondary-action" style="padding: 6px 18px; font-size: 0.78rem; font-weight: 700; color: #ffffff; border: 1px solid rgba(148, 163, 184, 0.4); background: rgba(255, 255, 255, 0.12);" title="Saves live controls, updates the linked prefab archetype, and permanently persists to worldConfig.json on disk">
              💾 Save & Apply
            </button>
          </div>
        </div>
      </div>
    `;

    root.innerHTML = dialogHtml;
    if (prevScrollTop > 0) {
      const newBody = root.querySelector("#controls-scroll-body") as HTMLElement | null;
      if (newBody) newBody.scrollTop = prevScrollTop;
    }
    this.attachEventListeners(root);
  }

  // --- Sub-Section HTML Builders ---

  public static renderTagsSectionHtml(schema: ControlSchema): string {
    const tags = this.getActiveDeviceTags(schema);
    if (tags.length === 0) {
      return `
        <div style="text-align: center; color: #94a3b8; font-size: 0.74rem; padding: 10px; background: rgba(0,0,0,0.2); border-radius: 4px; border: 1px solid rgba(148, 163, 184, 0.2);">
          No action keybind tags defined yet. Click "+ Add Keybind Tag" to create one.
        </div>
        <div style="display: flex; justify-content: flex-end; margin-top: 4px;">
          <button id="btn-add-tag" class="btn-secondary-action" type="button" style="font-size: 0.72rem; padding: 3px 10px; color: #ffffff; border: 1px solid rgba(148, 163, 184, 0.3); background: rgba(255, 255, 255, 0.05);">
            + Add Keybind Tag
          </button>
        </div>
      `;
    }

    return `
      <div style="display: flex; flex-direction: column; gap: 6px;">
        <div style="display: grid; grid-template-columns: 1fr 150px 32px; gap: 8px; font-size: 0.68rem; font-weight: 700; color: #94a3b8; padding: 0 4px;">
          <span>ACTION NAME</span>
          <span>KEY / BUTTON BIND</span>
          <span></span>
        </div>
        ${tags.map((tag) => {
      const isListening = this.listeningTagId === tag.id;
      const triggerLabel = this.formatTriggerLabel(tag);
      return `
            <div class="keybind-tag-row" style="display: grid; grid-template-columns: 1fr 150px 32px; gap: 8px; align-items: center; background: rgba(0,0,0,0.25); border: 1px solid rgba(148, 163, 184, 0.2); border-radius: 4px; padding: 4px 6px;">
              <input type="text" class="input-tag-name dev-input" data-tag-id="${tag.id}" value="${tag.name}" placeholder="e.g. Action, Sprint, Aim, Jump..." style="font-size: 0.74rem; padding: 2px 6px; font-weight: 600; color: #ffffff; background: #0f172a; border: 1px solid rgba(148, 163, 184, 0.25);" />
              <button class="btn-bind-tag btn-secondary-action" data-tag-id="${tag.id}" style="font-size: 0.72rem; padding: 3px 8px; font-weight: 600; text-align: center; border: 1px solid rgba(148, 163, 184, 0.25); ${isListening ? "background: #ef4444; color: #fff; animation: pulse 1s infinite;" : "color: #ffffff; background: rgba(255, 255, 255, 0.05);"}" title="Click to bind key or mouse button">
                ${isListening ? "🔴 Press key..." : triggerLabel}
              </button>
              <button class="btn-delete-tag btn-secondary-action" data-tag-id="${tag.id}" style="padding: 2px 4px; color: #94a3b8; font-size: 0.70rem; border: 1px solid rgba(148, 163, 184, 0.2); background: transparent;" title="Delete Tag">
                🗑️
              </button>
            </div>
          `;
    }).join("")}
        <div style="display: flex; justify-content: flex-end; margin-top: 4px;">
          <button id="btn-add-tag" class="btn-secondary-action" type="button" style="font-size: 0.72rem; padding: 3px 10px; color: #ffffff; border: 1px solid rgba(148, 163, 184, 0.3); background: rgba(255, 255, 255, 0.05);">
            + Add Keybind Tag
          </button>
        </div>
      </div>
    `;
  }

  public static getActiveStageGroups(schema: ControlSchema): StageGroup[] {
    if (!schema.stageGroups || !Array.isArray(schema.stageGroups) || schema.stageGroups.length === 0) {
      if (schema.stages && Array.isArray(schema.stages) && schema.stages.length > 0) {
        schema.stageGroups = [{ name: "default", stages: [...schema.stages] }];
      } else {
        schema.stageGroups = [{ name: "default", stages: ["none"] }];
      }
    }
    for (const g of schema.stageGroups) {
      if (!g.stages || !Array.isArray(g.stages) || g.stages.length === 0) {
        g.stages = ["none"];
      } else if (!g.stages.includes("none")) {
        g.stages.unshift("none");
      } else if (g.stages[0] !== "none") {
        g.stages = ["none", ...g.stages.filter((s) => s !== "none")];
      }
    }
    schema.stages = schema.stageGroups[0].stages;
    return schema.stageGroups;
  }

  public static getStagesForGroup(schema: ControlSchema, groupName?: string): string[] {
    const groups = this.getActiveStageGroups(schema);
    const g = groups.find((grp) => grp.name === (groupName || "default")) || groups[0];
    return g ? g.stages : ["none"];
  }

  public static getActiveStages(schema: ControlSchema): string[] {
    return this.getActiveStageGroups(schema)[0].stages;
  }

  private static renameStageGroupInRules(schema: ControlSchema, oldGroupName: string, newGroupName: string): void {
    const processRule = (rule: ControlRule) => {
      const conds = ControlSchemaArbiter.getRuleConditions(rule);
      let condsChanged = false;
      const updateCond = (cond: ConditionGate) => {
        if (cond.type === "stagedActionIs" && (cond.stageGroup === oldGroupName || (!cond.stageGroup && oldGroupName === "default"))) {
          cond.stageGroup = newGroupName;
          condsChanged = true;
        }
        if (cond.type === "group" && cond.conditions) {
          for (const sub of cond.conditions) {
            updateCond(sub);
          }
        }
      };
      for (const cond of conds) {
        updateCond(cond);
      }
      if (condsChanged) {
        rule.conditions = conds;
        rule.condition = conds[0];
      }

      const stmts = ControlSchemaArbiter.getRuleBody(rule);
      let stmtsChanged = false;
      for (const stmt of stmts) {
        if (stmt.type === "action") {
          if (stmt.action.moduleId === "staging" && stmt.action.intent === "setStage") {
            if (stmt.action.args?.group === oldGroupName || (!stmt.action.args?.group && oldGroupName === "default")) {
              stmt.action.args = { ...(stmt.action.args || {}), group: newGroupName };
              stmtsChanged = true;
            }
          }
        } else if (stmt.type === "nestedThread") {
          for (const childRule of stmt.rules) {
            processRule(childRule);
          }
        }
      }
      if (stmtsChanged) {
        rule.body = stmts;
        ControlSchemaArbiter.syncRuleFromStatements(rule);
      }
    };

    if (schema.keyboardMouse?.rules) {
      for (const r of schema.keyboardMouse.rules) processRule(r);
    }
    if (schema.gamepad?.rules) {
      for (const r of schema.gamepad.rules) processRule(r);
    }
    if (schema.touch?.rules) {
      for (const r of schema.touch.rules) processRule(r);
    }
  }

  private static renameStageInRules(schema: ControlSchema, groupName: string, oldName: string, newName: string): void {
    const processRule = (rule: ControlRule) => {
      const conds = ControlSchemaArbiter.getRuleConditions(rule);
      let condsChanged = false;
      const updateCond = (cond: ConditionGate) => {
        const matchesGroup = (cond.stageGroup || "default") === (groupName || "default");
        if (cond.type === "stagedActionIs" && matchesGroup && (cond.param === oldName || (!cond.param && oldName === "none"))) {
          cond.param = newName;
          condsChanged = true;
        }
        if (cond.type === "group" && cond.conditions) {
          for (const sub of cond.conditions) {
            updateCond(sub);
          }
        }
      };
      for (const cond of conds) {
        updateCond(cond);
      }
      if (condsChanged) {
        rule.conditions = conds;
        rule.condition = conds[0];
      }

      const stmts = ControlSchemaArbiter.getRuleBody(rule);
      let stmtsChanged = false;
      for (const stmt of stmts) {
        if (stmt.type === "action") {
          if (stmt.action.moduleId === "staging" && stmt.action.intent === "setStage") {
            const matchesGroup = (stmt.action.args?.group || "default") === (groupName || "default");
            if (matchesGroup && (stmt.action.args?.stage === oldName || (!stmt.action.args?.stage && oldName === "none"))) {
              stmt.action.args = { ...(stmt.action.args || {}), stage: newName };
              stmtsChanged = true;
            }
          }
        } else if (stmt.type === "nestedThread") {
          for (const childRule of stmt.rules) {
            processRule(childRule);
          }
        }
      }
      if (stmtsChanged) {
        rule.body = stmts;
        ControlSchemaArbiter.syncRuleFromStatements(rule);
      }
    };

    if (schema.keyboardMouse?.rules) {
      for (const r of schema.keyboardMouse.rules) processRule(r);
    }
    if (schema.gamepad?.rules) {
      for (const r of schema.gamepad.rules) processRule(r);
    }
    if (schema.touch?.rules) {
      for (const r of schema.touch.rules) processRule(r);
    }
  }

  private static deleteStageGroupInRules(schema: ControlSchema, deletedGroupName: string): void {
    const firstGroup = schema.stageGroups?.[0]?.name || "default";
    this.renameStageGroupInRules(schema, deletedGroupName, firstGroup);
  }

  private static deleteStageInRules(schema: ControlSchema, groupName: string, deletedStageName: string): void {
    this.renameStageInRules(schema, groupName, deletedStageName, "none");
  }

  public static getConditionListAndIndex(rule: ControlRule, pathStr: string): { list: ConditionGate[]; index: number } | null {
    if (!pathStr && pathStr !== "0") return null;
    const parts = pathStr.split(".").map((p) => parseInt(p, 10));
    if (parts.some(isNaN)) return null;
    const conds = ControlSchemaArbiter.getRuleConditions(rule);
    let currentList = conds;
    for (let i = 0; i < parts.length - 1; i++) {
      const idx = parts[i];
      const parentGate = currentList[idx];
      if (!parentGate || parentGate.type !== "group" || !parentGate.conditions) {
        return null;
      }
      currentList = parentGate.conditions;
    }
    return { list: currentList, index: parts[parts.length - 1] };
  }

  public static getConditionByPath(rule: ControlRule, pathStr: string): ConditionGate | null {
    const res = this.getConditionListAndIndex(rule, pathStr);
    if (!res || !res.list[res.index]) return null;
    return res.list[res.index];
  }

  public static getConditionGroupList(rule: ControlRule, pathStr: string): { list: ConditionGate[]; group?: ConditionGate } | null {
    const conds = ControlSchemaArbiter.getRuleConditions(rule);
    if (!pathStr || pathStr.trim() === "") {
      return { list: conds };
    }
    const parts = pathStr.split(".").map((p) => parseInt(p, 10));
    if (parts.some(isNaN)) return null;
    let currentGroup: ConditionGate | undefined;
    let currentList = conds;
    for (let i = 0; i < parts.length; i++) {
      const idx = parts[i];
      currentGroup = currentList[idx];
      if (!currentGroup || currentGroup.type !== "group" || !currentGroup.conditions) {
        return null;
      }
      currentList = currentGroup.conditions;
    }
    return { list: currentList, group: currentGroup };
  }

  public static renderStagesSectionHtml(schema: ControlSchema): string {
    const stageGroups = this.getActiveStageGroups(schema);
    return `
      <div style="display: flex; flex-direction: column; gap: 10px;">
        ${stageGroups
        .map((group, gIdx) => `
          <div class="stage-group-card" style="display: flex; flex-direction: column; gap: 6px; background: rgba(0, 0, 0, 0.28); border: 1px solid rgba(167, 139, 250, 0.25); border-radius: 6px; padding: 7px 9px;">
            <div style="display: flex; align-items: center; justify-content: space-between; gap: 6px; border-bottom: 1px solid rgba(167, 139, 250, 0.2); padding-bottom: 5px;">
              <div style="display: flex; align-items: center; gap: 6px; flex: 1; min-width: 0;">
                <span style="font-size: 0.74rem;">📁</span>
                <span style="font-size: 0.66rem; font-weight: 700; color: #a78bfa; text-transform: uppercase;">SET:</span>
                <input
                  type="text"
                  class="input-stage-group-name dev-input"
                  data-group-idx="${gIdx}"
                  value="${group.name}"
                  placeholder="Set name (e.g. default, stance)..."
                  style="font-size: 0.72rem; padding: 2px 6px; font-weight: 700; color: #ffffff; background: #0f172a; border: 1px solid rgba(167, 139, 250, 0.35); max-width: 140px;"
                />
                ${gIdx === 0 ? `<span style="font-size: 0.62rem; color: #64748b; font-style: italic;">(Primary Set)</span>` : ""}
              </div>
              <div>
                ${stageGroups.length > 1 ? `
                  <button class="btn-delete-stage-group btn-secondary-action" data-group-idx="${gIdx}" style="padding: 2px 6px; color: #f87171; font-size: 0.66rem; border: 1px solid rgba(248, 113, 113, 0.3); background: transparent; cursor: pointer;" title="Delete Stage Set">
                    🗑️ Delete Set
                  </button>
                ` : ""}
              </div>
            </div>

            <div style="display: flex; flex-direction: column; gap: 4px; padding-left: 4px;">
              ${group.stages
            .map((stg, sIdx) => {
              const isNone = stg === "none";
              return `
                  <div class="control-stage-row" style="display: grid; grid-template-columns: 1fr 32px; gap: 8px; align-items: center; background: rgba(255,255,255,0.02); border: 1px solid rgba(148, 163, 184, 0.15); border-radius: 4px; padding: 3px 6px;">
                    <div style="display: flex; align-items: center; gap: 6px;">
                      <span style="font-size: 0.70rem;">🎭</span>
                      <input
                        type="text"
                        class="input-stage-name dev-input"
                        data-group-idx="${gIdx}"
                        data-stage-idx="${sIdx}"
                        value="${stg}"
                        placeholder="Stage name..."
                        ${isNone ? "disabled" : ""}
                        style="font-size: 0.72rem; padding: 2px 6px; font-weight: 600; color: ${isNone ? "#94a3b8" : "#ffffff"}; background: ${isNone ? "rgba(255,255,255,0.03)" : "#0f172a"}; border: 1px solid rgba(148, 163, 184, 0.25); flex: 1;"
                      />
                      ${isNone ? `<span style="font-size: 0.62rem; color: #64748b; font-style: italic; white-space: nowrap;">(Immutable Default)</span>` : ""}
                    </div>
                    <div>
                      ${!isNone ? `
                        <button class="btn-delete-stage btn-secondary-action" data-group-idx="${gIdx}" data-stage-idx="${sIdx}" style="padding: 2px 4px; color: #94a3b8; font-size: 0.68rem; border: 1px solid rgba(148, 163, 184, 0.2); background: transparent; cursor: pointer;" title="Delete Stage">
                          🗑️
                        </button>
                      ` : ""}
                    </div>
                  </div>
                `;
            })
            .join("")}
              <div style="display: flex; justify-content: flex-start; margin-top: 2px;">
                <button class="btn-add-stage btn-secondary-action" data-group-idx="${gIdx}" type="button" style="font-size: 0.68rem; padding: 2px 8px; color: #ffffff; border: 1px dashed rgba(148, 163, 184, 0.3); background: rgba(255, 255, 255, 0.03); cursor: pointer;">
                  + Add Stage to "${group.name}"
                </button>
              </div>
            </div>
          </div>
        `).join("")}
        <div style="display: flex; justify-content: flex-end; margin-top: 4px;">
          <button id="btn-add-stage-group" class="btn-secondary-action" type="button" style="font-size: 0.72rem; padding: 3px 10px; color: #a78bfa; border: 1px solid rgba(167, 139, 250, 0.35); background: rgba(167, 139, 250, 0.08); cursor: pointer;">
            + Add Stage Set
          </button>
        </div>
      </div>
    `;
  }

  public static formatChannelKeyLabel(code: string, chordModifiers?: string[]): string {
    if (!code) return "None";
    let base = code;
    if (base.startsWith("Gamepad")) {
      switch (base) {
        case "GamepadA": return "A (South)";
        case "GamepadB": return "B (East)";
        case "GamepadX": return "X (West)";
        case "GamepadY": return "Y (North)";
        case "GamepadLB": return "LB";
        case "GamepadRB": return "RB";
        case "GamepadLT": return "LT";
        case "GamepadRT": return "RT";
        case "GamepadLS": return "LS (Click)";
        case "GamepadRS": return "RS (Click)";
        case "GamepadDpadUp": return "D-Pad Up";
        case "GamepadDpadDown": return "D-Pad Down";
        case "GamepadDpadLeft": return "D-Pad Left";
        case "GamepadDpadRight": return "D-Pad Right";
        case "GamepadStart": return "Start";
        case "GamepadBack": return "Select / Back";
        default: return base.replace("Gamepad", "Pad ");
      }
    }
    if (base.startsWith("Key")) base = base.substring(3);
    else if (base.startsWith("Digit")) base = base.substring(5);
    else if (base === "MouseLeft") base = "LMB";
    else if (base === "MouseRight") base = "RMB";
    else if (base === "MouseMiddle") base = "MMB";
    else if (base === "Space") base = "Space";
    else if (base === "ShiftLeft") base = "Shift";
    else if (base === "ControlLeft") base = "Ctrl";
    else if (base === "AltLeft") base = "Alt";
    else if (base === "ArrowUp") base = "↑";
    else if (base === "ArrowDown") base = "↓";
    else if (base === "ArrowLeft") base = "←";
    else if (base === "ArrowRight") base = "→";

    if (chordModifiers && chordModifiers.length > 0) {
      const mods = chordModifiers.map((m) => {
        if (m.startsWith("Alt")) return "Alt";
        if (m.startsWith("Shift")) return "Shift";
        if (m.startsWith("Control") || m.startsWith("Ctrl")) return "Ctrl";
        return m;
      });
      return `${mods.join(" + ")} + ${base}`;
    }
    return base;
  }

  private static defaultCleanForSlot(slotName: string): boolean {
    if (
      slotName === "forwardTrigger" ||
      slotName === "sprint" ||
      slotName === "brake" ||
      slotName === "additionalBrake" ||
      slotName === "aimTrigger" ||
      slotName === "activationTrigger" ||
      slotName === "consume" ||
      slotName === "jump" ||
      slotName === "ascendTrigger" ||
      slotName === "descendTrigger"
    ) {
      return false;
    }
    return true;
  }

  private static renderInputSlot(
    blockId: string,
    slotName: string,
    slot?: BlockInputSlot | null,
    labelPrefix: string = ""
  ): string {
    const isListeningPrimary =
      this.listeningBlockTarget &&
      this.listeningBlockTarget.blockId === blockId &&
      this.listeningBlockTarget.slotName === slotName &&
      this.listeningBlockTarget.gateIdx === undefined &&
      !this.listeningBlockTarget.isMoveKey &&
      !this.listeningBlockTarget.isStageKey;

    const code = slot?.code;
    const isSet = isSlotSet(slot);
    const showInLegend = isSlotVisibleInLegend(slot);
    const label = code ? this.formatChannelKeyLabel(code) : "None (Unassigned)";
    const gateButtons = slot?.gateButtons || [];
    const isClean = slot?.requireCleanPress !== undefined
      ? Boolean(slot.requireCleanPress)
      : this.defaultCleanForSlot(slotName);

    const isStaged = slot?.inputMode === "staged";
    const stageIndex = typeof slot?.stageIndex === "number" && Number.isFinite(slot.stageIndex)
      ? Math.trunc(slot.stageIndex)
      : null;
    const stageDefs = this.activeStageDefinitions;
    const matchedDef = stageIndex !== null ? stageDefs.find((d) => Math.trunc(d.index) === stageIndex) : undefined;
    const hasLegacyCodeOnly = isStaged && stageIndex === null && Boolean(slot?.stageCode);

    const renderStageOptionLabel = (d: StageDefinition): string => {
      const idx = Math.trunc(d.index);
      const customName = d.label?.trim();
      const autoName = customName || this.inferStageAutoName(idx);
      const details: string[] = [];
      if (d.activationCode) details.push(this.formatChannelKeyLabel(d.activationCode));
      if (d.isDefault) details.push("Default");
      else if (d.mode === "toggle") details.push("Toggle");
      else if (d.mode === "oneShot") details.push("One-Shot");
      const suffix = details.length > 0 ? ` (${details.join(" · ")})` : "";
      return `#${idx}${autoName ? ` — ${autoName}` : ""}${suffix}`;
    };

    return `
      <div style="display: flex; flex-direction: column; gap: 3px;">
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 6px;">
          ${labelPrefix ? `<span style="font-size: 0.64rem; font-weight: 700; color: #94a3b8; text-transform: uppercase;">${labelPrefix}</span>` : `<span></span>`}
          <div style="display: inline-flex; align-items: center; border-radius: 4px; overflow: hidden; border: 1px solid rgba(148, 163, 184, 0.28); background: rgba(15, 23, 42, 0.55);" title="Direct: press button to act immediately. Staged: enable this control whenever its assigned Stage is active.">
            <button type="button" class="btn-block-slot-mode" data-block-id="${blockId}" data-slot-name="${slotName}" data-mode="direct" style="
              font-size: 0.58rem; font-weight: 700; padding: 1px 6px; border: none; cursor: pointer;
              background: ${!isStaged ? "rgba(56, 189, 248, 0.25)" : "transparent"};
              color: ${!isStaged ? "#e0f2fe" : "#64748b"};
            ">Direct</button>
            <button type="button" class="btn-block-slot-mode" data-block-id="${blockId}" data-slot-name="${slotName}" data-mode="staged" style="
              font-size: 0.58rem; font-weight: 700; padding: 1px 6px; border: none; cursor: pointer;
              border-left: 1px solid rgba(148, 163, 184, 0.22);
              background: ${isStaged ? "rgba(168, 85, 247, 0.32)" : "transparent"};
              color: ${isStaged ? "#f3e8ff" : "#64748b"};
            ">Staged</button>
          </div>
        </div>
        <div style="display: flex; flex-wrap: wrap; align-items: center; gap: 4px;">
          ${isStaged ? `
            <div style="display: inline-flex; align-items: center; gap: 4px; background: rgba(168, 85, 247, 0.14); border: 1px solid rgba(168, 85, 247, 0.45); border-radius: 4px; padding: 1px 5px;" title="Choose which Stage enables this control. Configure Stage activation keys, Toggle/Default rules once inside the Stages &amp; Scroller module.">
              <span style="font-size: 0.62rem; font-weight: 700; color: #c084fc;">🎯 Stage</span>
              <select class="block-slot-stage-select dev-select" data-block-id="${blockId}" data-slot-name="${slotName}" style="font-size: 0.68rem; font-weight: 600; background: #0f172a; color: #f3e8ff; border: 1px solid rgba(168, 85, 247, 0.35); border-radius: 3px; padding: 1px 5px; max-width: 195px;">
                ${stageIndex === null ? `<option value="" selected disabled>${hasLegacyCodeOnly ? `Key ${this.escHtml(this.formatChannelKeyLabel(slot!.stageCode!))} (pick #)` : "Select Stage..."}</option>` : ""}
                ${stageDefs.map((d) => `
                  <option value="${Math.trunc(d.index)}" ${matchedDef && Math.trunc(d.index) === stageIndex ? "selected" : ""}>${this.escHtml(renderStageOptionLabel(d))}</option>
                `).join("")}
                ${stageIndex !== null && !matchedDef ? `<option value="${stageIndex}" selected>#${stageIndex} (Missing)</option>` : ""}
                <option value="__new__">+ New Stage...</option>
              </select>
              <button type="button" class="btn-slot-scroll-to-stages" title="Jump to Stages &amp; Scroller to edit stage keys, Toggle mode, or Default" style="font-size: 0.60rem; padding: 1px 5px; background: rgba(168, 85, 247, 0.2); border: 1px solid rgba(168, 85, 247, 0.4); color: #e9d5ff; border-radius: 3px; cursor: pointer; font-weight: 600;">⚙</button>
            </div>
            <span style="font-size: 0.72rem; font-weight: 700; color: #a855f7;" title="When active, press trigger button">→</span>
          ` : ""}

          <!-- Primary Input Slot Badge -->
          ${this.activeTab === "touch" ? `
            ${TouchControlsBuilderUi.renderTouchSlotDropdownHtml(blockId, slotName, code, TouchWidgetInheritance.resolveWidgets(this.workingSchema?.touch?.widgets || [], this.getTargetPrefabId(this.modalChar)))}
          ` : `
          <div style="display: inline-flex; align-items: center; gap: 2px; background: rgba(255, 255, 255, 0.08); border: 1px solid rgba(148, 163, 184, 0.3); border-radius: 4px; padding: 1px 4px;">
            <button class="btn-block-slot-bind btn-secondary-action" data-block-id="${blockId}" data-slot-name="${slotName}" type="button" style="
              font-size: 0.72rem;
              padding: 2px 6px;
              font-weight: 600;
              border: none;
              background: transparent;
              ${isListeningPrimary ? "color: #ef4444; font-weight: 700; animation: pulse 1s infinite;" : (code ? "color: #fff;" : "color: #64748b; font-style: italic;")}
            " title="Click to bind key or mouse button">
              ${isListeningPrimary ? "🔴 Press button / key..." : (code ? (code.startsWith("Gamepad") ? `🎮 ${label}` : code.startsWith("Mouse") ? `🖱️ ${label}` : `⌨️ ${label}`) : "🚫 None (Unassigned)")}
            </button>
            ${code ? `
              <button class="btn-block-slot-clear" data-block-id="${blockId}" data-slot-name="${slotName}" type="button" style="
                font-size: 0.64rem;
                color: #ef4444;
                background: transparent;
                border: none;
                cursor: pointer;
                padding: 0 3px;
                line-height: 1;
              " title="Clear this input (disable completely)">✕</button>
            ` : ""}
          </div>
          `}

          <!-- Gate Hold Keys Badges -->
          ${gateButtons.map((gCode, gIdx) => {
      if (this.activeTab === "touch") {
        return `
          <div style="display: inline-flex; align-items: center; gap: 2px; background: rgba(56, 189, 248, 0.12); border: 1px solid rgba(56, 189, 248, 0.3); border-radius: 4px; padding: 1px 4px;">
            <span style="font-size: 0.62rem; color: #38bdf8; font-weight: 700;">+</span>
            ${TouchControlsBuilderUi.renderTouchSlotDropdownHtml(blockId, slotName, gCode, TouchWidgetInheritance.resolveWidgets(this.workingSchema?.touch?.widgets || [], this.getTargetPrefabId(this.modalChar)), gIdx)}
            <button class="btn-block-slot-gate-remove" data-block-id="${blockId}" data-slot-name="${slotName}" data-gate-idx="${gIdx}" type="button" style="font-size: 0.62rem; color: #ef4444; background: transparent; border: none; cursor: pointer; padding: 0 2px; line-height: 1;" title="Remove this held input requirement">✕</button>
          </div>
        `;
      }
      const isListeningGate =
        this.listeningBlockTarget &&
        this.listeningBlockTarget.blockId === blockId &&
        this.listeningBlockTarget.slotName === slotName &&
        this.listeningBlockTarget.gateIdx === gIdx;
      const gLabel = this.formatChannelKeyLabel(gCode);
      return `
              <div style="display: inline-flex; align-items: center; gap: 2px; background: rgba(56, 189, 248, 0.12); border: 1px solid rgba(56, 189, 248, 0.3); border-radius: 4px; padding: 1px 4px;">
                <span style="font-size: 0.62rem; color: #38bdf8; font-weight: 700;">+</span>
                <button class="btn-block-slot-gate-bind btn-secondary-action" data-block-id="${blockId}" data-slot-name="${slotName}" data-gate-idx="${gIdx}" type="button" style="
                  font-size: 0.68rem;
                  padding: 1px 4px;
                  font-weight: 600;
                  border: none;
                  background: transparent;
                  color: #fff;
                  ${isListeningGate ? "color: #ef4444; font-weight: 700;" : ""}
                " title="Click to rebind held gate button">
                  ${isListeningGate ? "🔴 Press..." : (gCode.startsWith("Gamepad") ? `🎮 ${gLabel}` : gCode.startsWith("Mouse") ? `🖱️ ${gLabel}` : `⌨️ ${gLabel}`)}
                </button>
                <button class="btn-block-slot-gate-remove" data-block-id="${blockId}" data-slot-name="${slotName}" data-gate-idx="${gIdx}" type="button" style="
                  font-size: 0.62rem;
                  color: #ef4444;
                  background: transparent;
                  border: none;
                  cursor: pointer;
                  padding: 0 2px;
                  line-height: 1;
                " title="Remove this held button requirement">✕</button>
              </div>
            `;
    }).join("")}

          <!-- Add Gate Button Button -->
          <button class="btn-block-slot-add-gate btn-secondary-action" data-block-id="${blockId}" data-slot-name="${slotName}" type="button" style="
            font-size: 0.60rem;
            font-weight: 600;
            padding: 2px 5px;
            background: rgba(56, 189, 248, 0.08);
            border: 1px dashed rgba(56, 189, 248, 0.4);
            color: #38bdf8;
            border-radius: 3px;
            cursor: pointer;
          " title="Require an additional held button for this action">+ Key</button>

          <!-- Clean Press Toggle Checkbox -->
          <label style="display: inline-flex; align-items: center; gap: 3px; margin-left: 6px; cursor: pointer; user-select: none;" title="Require clean press: button must be released before triggering this action again (prevents continuous auto-repeat)">
            <input type="checkbox" class="block-slot-clean-toggle" data-block-id="${blockId}" data-slot-name="${slotName}" ${isClean ? "checked" : ""} style="cursor: pointer; width: 12px; height: 12px; accent-color: #38bdf8;" />
            <span style="font-size: 0.62rem; font-weight: 600; ${isClean ? "color: #38bdf8;" : "color: #64748b;"}">Clean</span>
          </label>
          ${this.renderLegendToggle(blockId, slotName, showInLegend, isSet, true)}
        </div>
      </div>
    `;
  }

  private static inferStageAutoName(stageIndex: number): string {
    const names: string[] = [];
    const slotLabel = (blkType: string, slotName: string): string => {
      if (blkType === "throw") return "Throw";
      if (blkType === "laser") return "Laser";
      if (blkType === "vomit") return "Vomit";
      if (blkType === "melee") return "Punch";
      if (blkType === "telepunch") return "Telepunch";
      if (blkType === "slam") return "Slam";
      if (blkType === "grapple") return slotName === "shoveTrigger" ? "Shove" : "Grapple";
      if (blkType === "telekinesis") return slotName === "flingTrigger" ? "TK Fling" : "Telekinesis";
      if (blkType === "itemInteraction") {
        if (slotName === "fireWeapon") return "Shoot";
        if (slotName === "consume" || slotName === "pickupAndConsume") return "Eat";
        return "Item";
      }
      if (blkType === "flight") return "Flight";
      return blkType;
    };
    for (const blk of this.activeResolvedBlocks) {
      if (!blk || !blk.enabled) continue;
      for (const { slotName, slot } of collectActiveBlockSlots(blk)) {
        if (slot?.inputMode !== "staged" || typeof slot.stageIndex !== "number") continue;
        if (Math.trunc(slot.stageIndex) !== stageIndex) continue;
        const lbl = slotLabel(blk.type, slotName);
        if (!names.includes(lbl)) names.push(lbl);
      }
    }
    return names.slice(0, 2).join(" / ");
  }

  private static getConnectedControlsForStage(stageIndex: number): string[] {
    const labels: string[] = [];
    const niceName = (blk: ControlBlock, slotName: string): string => {
      const mod = blk.name || blk.type;
      const friendlySlot =
        slotName === "fireWeapon" ? "Fire Weapon"
          : slotName === "chargeTrigger" ? "Charge/Hold"
            : slotName === "fireTrigger" ? "Fire"
              : slotName === "quickTrigger" ? "Quick Fire"
                : slotName === "aimTrigger" ? "Aim"
                  : slotName;
      return `${mod} → ${friendlySlot}`;
    };
    for (const blk of this.activeResolvedBlocks) {
      if (!blk || !blk.enabled) continue;
      for (const { slotName, slot } of collectActiveBlockSlots(blk)) {
        if (slot?.inputMode !== "staged" || typeof slot.stageIndex !== "number") continue;
        if (Math.trunc(slot.stageIndex) === stageIndex) {
          labels.push(niceName(blk, slotName));
        }
      }
    }
    return labels;
  }

  private static ensureStageScrollerWithStages(
    rawBlocks: ControlBlock[],
    deviceChannel: BlockDeviceChannel,
    targetPrefabId: string | undefined
  ): StageScrollerControlBlock {
    const resolvedAll = ControlBlockInheritance.resolveBlocks(rawBlocks, deviceChannel, targetPrefabId);
    let rawScroller = rawBlocks.find((b) => b.type === "stageScroller") as StageScrollerControlBlock | undefined;
    if (!rawScroller) {
      rawScroller = {
        type: "stageScroller",
        id: `block-stage-scroller-${Date.now().toString(36)}`,
        name: "Stages & Scroller",
        enabled: true,
        scrollCycleMode: "normal",
        notchesPerStage: 1,
        hudPlacement: "screen",
        hudLayout: "fixed",
        hudIconOnly: true,
        stages: [],
      };
      rawBlocks.push(rawScroller);
      resolvedAll.push(rawScroller);
    } else {
      rawScroller.enabled = true;
    }
    const proxy = ControlBlockInheritance.createOverrideTrackingProxy(
      rawScroller,
      deviceChannel,
      targetPrefabId,
      (rootPrefabId, affectedPrefabIds) => this.handleParentBlockMutation(rootPrefabId, affectedPrefabIds)
    ) as StageScrollerControlBlock;
    if (!Array.isArray(proxy.stages) || proxy.stages.length === 0) {
      const synthesized = resolveStageDefinitions(resolvedAll);
      proxy.stages = synthesized.length > 0
        ? synthesized.map((s) => ({ ...s }))
        : [{ index: 1, label: "", activationCode: null, mode: "switch", isDefault: true, inScrollWheel: true }];
    }
    return proxy;
  }

  private static renderLegendToggle(
    blockId: string,
    varKey: string,
    visible: boolean,
    isSet: boolean,
    isSlot: boolean = false
  ): string {
    const title = !isSet
      ? "Hidden in control legend (input is unset)"
      : visible
        ? "Visible in control legend (click to hide)"
        : "Hidden in control legend (click to show)";
    const icon = !isSet ? "🙈" : visible ? "👁️" : "🙈";
    const border = !isSet
      ? "rgba(100, 116, 139, 0.25)"
      : visible
        ? "rgba(56, 189, 248, 0.45)"
        : "rgba(100, 116, 139, 0.35)";
    const bg = !isSet
      ? "rgba(15, 23, 42, 0.35)"
      : visible
        ? "rgba(56, 189, 248, 0.14)"
        : "rgba(15, 23, 42, 0.55)";
    const color = !isSet ? "#475569" : visible ? "#38bdf8" : "#64748b";
    return `
      <button
        type="button"
        class="btn-block-legend-toggle"
        data-block-id="${blockId}"
        data-var-key="${varKey}"
        data-is-slot="${isSlot ? "1" : "0"}"
        ${!isSet ? "disabled" : ""}
        title="${title}"
        style="
          display: inline-flex;
          align-items: center;
          gap: 2px;
          margin-left: 4px;
          padding: 1px 5px;
          font-size: 0.60rem;
          font-weight: 600;
          line-height: 1.2;
          border-radius: 3px;
          border: 1px solid ${border};
          background: ${bg};
          color: ${color};
          cursor: ${isSet ? "pointer" : "not-allowed"};
          opacity: ${isSet ? "1" : "0.55"};
        "
      >${icon}<span>${!isSet ? "Unset" : visible ? "Legend" : "Hidden"}</span></button>
    `;
  }

  private static renderTouchVectorBindingsForBlock(block: ControlBlock): string {
    if (this.activeTab !== "touch") return "";
    const widgets = TouchWidgetInheritance.resolveWidgets(this.workingSchema?.touch?.widgets || [], this.getTargetPrefabId(this.modalChar));
    const b = block as any;
    const rows: string[] = [];

    if (block.type === "walkSprint" || block.type === "locomotion" || block.type === "rollMovement" || block.type === "flight") {
      rows.push(
        TouchControlsBuilderUi.renderTouchVectorDropdownHtml(
          block.id,
          "touchMoveVectorCode",
          b.touchMoveVectorCode,
          widgets,
          "📱 Move Vector / Ring"
        )
      );
    }
    if (
      block.type === "facing" ||
      block.type === "throw" ||
      block.type === "laser" ||
      block.type === "melee" ||
      block.type === "telepunch" ||
      block.type === "vomit" ||
      block.type === "telekinesis" ||
      block.type === "grapple"
    ) {
      rows.push(
        TouchControlsBuilderUi.renderTouchVectorDropdownHtml(
          block.id,
          "touchAimVectorCode",
          b.touchAimVectorCode,
          widgets,
          "📱 Aim Vector / Ring"
        )
      );
    }
    if (block.type === "itemInteraction") {
      rows.push(
        TouchControlsBuilderUi.renderTouchVectorDropdownHtml(
          block.id,
          "touchGunAimVectorCode",
          b.touchGunAimVectorCode,
          widgets,
          "📱 Gun Aim Vector / Ring"
        )
      );
      rows.push(
        TouchControlsBuilderUi.renderTouchVectorDropdownHtml(
          block.id,
          "touchGrabAimVectorCode",
          b.touchGrabAimVectorCode,
          widgets,
          "📱 Grab Selection Cursor Vector / Ring"
        )
      );
      rows.push(
        TouchControlsBuilderUi.renderTouchVectorDropdownHtml(
          block.id,
          "touchConsumeAimVectorCode",
          b.touchConsumeAimVectorCode,
          widgets,
          "📱 Eat / Food Selection Cursor Vector / Ring"
        )
      );
    }
    if (block.type === "cursor") {
      rows.push(
        TouchControlsBuilderUi.renderTouchVectorDropdownHtml(
          block.id,
          "touchCursorInputCode",
          b.touchCursorInputCode,
          widgets,
          "📱 Cursor Stick / Trackpad",
          true
        )
      );
    }

    if (rows.length === 0) return "";
    return `<div style="display:flex;flex-direction:column;gap:5px;margin-bottom:8px;">${rows.join("")}</div>`;
  }

  private static renderBlockBodyHtml(block: ControlBlock): string {
    switch (block.type) {
      case "walkSprint":
      case "locomotion": {
        const b = block as WalkSprintControlBlock;
        b.mode = b.mode || "wasd";
        b.moveKeys = b.moveKeys || { upKey: "KeyW", downKey: "KeyS", leftKey: "KeyA", rightKey: "KeyD" };
        b.forwardTrigger = b.forwardTrigger || { code: "MouseRight" };
        b.reverseKey = b.reverseKey !== undefined ? b.reverseKey : "KeyS";
        b.strafeLeftKey = b.strafeLeftKey !== undefined ? b.strafeLeftKey : "KeyA";
        b.strafeRightKey = b.strafeRightKey !== undefined ? b.strafeRightKey : "KeyD";
        b.cursorSteerTrigger = b.cursorSteerTrigger || { code: "GamepadLB" };
        b.cursorSteerMode = b.cursorSteerMode || "whenHoldingButton";
        b.sprint = b.sprint || { code: null, mode: "hold" };

        const renderMoveKey = (dir: string, keyName: "upKey" | "downKey" | "leftKey" | "rightKey" | "reverseKey" | "strafeLeftKey" | "strafeRightKey") => {
          const isListening = this.listeningBlockTarget?.blockId === b.id && this.listeningBlockTarget?.isMoveKey === keyName;
          const code = (keyName === "reverseKey" || keyName === "strafeLeftKey" || keyName === "strafeRightKey")
            ? (b as any)[keyName]
            : b.moveKeys![keyName];
          const lbl = code ? this.formatChannelKeyLabel(code) : "None";
          return `
            <div style="display: inline-flex; align-items: center; gap: 2px; background: rgba(255, 255, 255, 0.08); border: 1px solid rgba(148, 163, 184, 0.3); border-radius: 4px; padding: 1px 4px;">
              <span style="font-size: 0.64rem; color: #94a3b8; font-weight: 700;">${dir}</span>
              <button class="btn-block-move-key btn-secondary-action" data-block-id="${b.id}" data-move-key="${keyName}" type="button" style="
                font-size: 0.68rem; padding: 2px 6px; font-weight: 600; border: none; background: transparent; ${isListening ? "color: #ef4444; font-weight: 700;" : (code ? "color: #fff;" : "color: #64748b; font-style: italic;")}
              ">${isListening ? "🔴 Press..." : lbl}</button>
              ${code ? `<button class="btn-block-move-key-clear" data-block-id="${b.id}" data-move-key="${keyName}" type="button" style="font-size: 0.62rem; color: #ef4444; background: transparent; border: none; cursor: pointer; padding: 0 2px;">✕</button>` : ""}
              ${(keyName === "reverseKey" || keyName === "strafeLeftKey" || keyName === "strafeRightKey") ? this.renderLegendToggle(b.id, keyName, isVarVisibleInLegend(b, keyName, Boolean(code)), Boolean(code)) : ""}
            </div>
          `;
        };

        return `
          <div style="display: flex; flex-direction: column; gap: 10px;">
            <div style="display: flex; align-items: center; gap: 8px;">
              <span style="font-size: 0.68rem; font-weight: 700; color: #38bdf8;">Locomotion Mode:</span>
              <select class="block-loco-mode dev-select" data-block-id="${b.id}" style="font-size: 0.72rem; padding: 3px 8px; background: #0f172a; color: #fff; border: 1px solid rgba(56,189,248,0.4); border-radius: 4px;">
                <option value="stickDirectionDriveButton" ${b.mode === "stickDirectionDriveButton" ? "selected" : ""}>🕹️ Stick Controls Direction (Hold Button to Move Forward)</option>
                <option value="analogStick" ${b.mode === "analogStick" ? "selected" : ""}>🕹️ Left Stick Direct Analog Movement (Stick directly walks player)</option>
                <option value="wasd" ${b.mode === "wasd" || !b.mode ? "selected" : ""}>🎮 Directional Buttons / Keys (WASD / D-Pad Buttons)</option>
                <option value="walkToMouse" ${b.mode === "walkToMouse" ? "selected" : ""}>🖱️ Walk to Mouse (Forward Drive Toward Cursor)</option>
              </select>
            </div>

            <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; align-items: start;">
              ${b.mode === "analogStick" ? `
                <div style="display: flex; flex-direction: column; gap: 6px;">
                  <div style="display: flex; align-items: center; justify-content: space-between; gap: 6px;">
                    <span style="font-size: 0.64rem; color: #94a3b8; font-weight: 600;">🕹️ Left Stick Direct Analog Movement</span>
                    ${this.renderLegendToggle(b.id, "analogStick", isVarVisibleInLegend(b, "analogStick", true), true)}
                  </div>
                  <div style="font-size: 0.60rem; color: #64748b; line-height: 1.3;">
                    Left stick directly accelerates the creature in full 360° analog directions. Cursor control is handled solely by the Game Cursor module (Right Stick).
                  </div>
                </div>
              ` : b.mode === "stickDirectionDriveButton" ? `
                <div style="display: flex; flex-direction: column; gap: 10px;">
                  <div>
                    <div style="display: flex; align-items: center; justify-content: space-between; gap: 6px; margin-bottom: 4px;">
                      <span style="font-size: 0.64rem; color: #94a3b8; font-weight: 600;">🕹️ Left Stick Heading Direction</span>
                      ${this.renderLegendToggle(b.id, "stickDirection", isVarVisibleInLegend(b, "stickDirection", true), true)}
                    </div>
                    ${this.renderInputSlot(b.id, "forwardTrigger", b.forwardTrigger, "Forward Drive Button / Trigger (e.g. GamepadRT)")}
                    <div style="font-size: 0.62rem; color: #64748b; margin-top: 3px;">
                      Point left stick in desired heading; hold this button down to move forward. Left stick alone points direction without moving.
                    </div>
                  </div>
                  <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 10px; margin-top: 2px;">
                    <div>
                      ${this.renderInputSlot(b.id, "cursorSteerTrigger", b.cursorSteerTrigger, "Left-Stick Cursor Override Button (e.g. GamepadLB)")}
                    </div>
                    <div>
                      <span style="font-size: 0.64rem; font-weight: 700; color: #94a3b8; text-transform: uppercase;">Left-Stick Cursor Override Mode</span>
                      <select class="block-loco-cursor-mode dev-select" data-block-id="${b.id}" style="margin-top: 4px; font-size: 0.68rem; padding: 2px 6px; background: #0f172a; color: #fff; border: 1px solid rgba(148,163,184,0.3); border-radius: 3px; width: 100%;">
                        <option value="toggleButton" ${b.cursorSteerMode === "toggleButton" ? "selected" : ""}>🔄 Toggle Cursor Mode (Press button to toggle)</option>
                        <option value="cursorWhenIdle" ${b.cursorSteerMode === "cursorWhenIdle" ? "selected" : ""}>🕹️ Cursor When Stopped / Raw When Walking (Forward switch switches mode)</option>
                        <option value="whenHoldingButton" ${b.cursorSteerMode === "whenHoldingButton" ? "selected" : ""}>✋ Hold Modifier Button (Hold to steer cursor)</option>
                        <option value="whenAiming" ${b.cursorSteerMode === "whenAiming" ? "selected" : ""}>🎯 When Aiming / Throwing (Auto-steer when aiming)</option>
                        <option value="never" ${b.cursorSteerMode === "never" ? "selected" : ""}>🚫 Never (Stick always controls direction)</option>
                      </select>
                    </div>
                  </div>
                  <label style="display: flex; align-items: center; gap: 6px; cursor: pointer; user-select: none; margin-top: 6px;">
                    <input type="checkbox" class="block-loco-raw-walking-toggle" data-block-id="${b.id}" ${b.rawDirectionWhileWalking ? "checked" : ""} style="cursor: pointer; width: 13px; height: 13px; accent-color: #38bdf8;" />
                    <span style="font-size: 0.64rem; font-weight: 600; color: #e2e8f0;">🚶 Forward Switch Overrides to Raw Direction While Walking</span>
                  </label>
                  <div style="font-size: 0.58rem; color: #64748b; margin-top: 2px; line-height: 1.25;">
                    When toggled on: releasing forward switch uses cursor mode; holding forward switch walks and attacks in raw stick direction.
                  </div>
                  <label style="display: flex; align-items: center; gap: 6px; cursor: pointer; user-select: none; margin-top: 6px;">
                    <input type="checkbox" class="block-loco-stick-cursor-toggle" data-block-id="${b.id}" ${b.stickCursorInFront ? "checked" : ""} style="cursor: pointer; width: 13px; height: 13px; accent-color: #38bdf8;" />
                    <span style="font-size: 0.64rem; font-weight: 600; color: #e2e8f0;">🎯 Stick Cursor In Front Outside Cursor Mode</span>
                  </label>
                  <div style="font-size: 0.58rem; color: #64748b; margin-top: 2px; line-height: 1.25;">
                    When outside/exiting cursor mode: sticks cursor directly in front along facing direction, with distance scaled by stick magnitude.
                  </div>
                  ${b.stickCursorInFront ? `
                    <div style="display: flex; align-items: center; gap: 8px; margin-top: 4px;">
                      <span style="font-size: 0.62rem; color: #94a3b8; font-weight: 600;">Max / Clamp Distance:</span>
                      <input type="number" step="0.5" min="1" max="30" class="block-loco-cursor-max-dist dev-input" data-block-id="${b.id}" value="${b.cursorMaxDistance ?? 6.0}" style="width: 60px; font-size: 0.68rem; padding: 2px 4px; background: #0f172a; color: #38bdf8; border: 1px solid rgba(56,189,248,0.4); border-radius: 3px;" />
                      <span style="font-size: 0.58rem; color: #64748b;">units</span>
                    </div>
                    <label style="display: flex; align-items: center; gap: 6px; cursor: pointer; user-select: none; margin-top: 4px;">
                      <input type="checkbox" class="block-loco-lock-max-dist-toggle" data-block-id="${b.id}" ${b.lockCursorDistanceToMax ? "checked" : ""} style="cursor: pointer; width: 13px; height: 13px; accent-color: #38bdf8;" />
                      <span style="font-size: 0.64rem; font-weight: 600; color: #e2e8f0;">🔒 Lock Cursor Distance to Max (Fixed distance, ignores stick magnitude)</span>
                    </label>
                  ` : ""}
                </div>
              ` : b.mode === "walkToMouse" ? `
                <div>
                  <div style="display: flex; align-items: center; justify-content: space-between; gap: 6px; margin-bottom: 4px;">
                    <span style="font-size: 0.64rem; color: #94a3b8; font-weight: 600;">🖱️ Mouse Heading Steering</span>
                    ${this.renderLegendToggle(b.id, "walkToMouse", isVarVisibleInLegend(b, "walkToMouse", true), true)}
                  </div>
                  ${this.renderInputSlot(b.id, "forwardTrigger", b.forwardTrigger, "Forward Drive Button (Toward Cursor)")}
                  <div style="font-size: 0.62rem; color: #64748b; margin-top: 3px;">
                    Hold to run directly toward cursor. Facing automatically follows the mouse.
                  </div>
                  <div style="margin-top: 6px;">
                    <span style="font-size: 0.62rem; color: #94a3b8; font-weight: 600;">Optional Relative Keys:</span>
                    <div style="display: flex; gap: 4px; margin-top: 2px; flex-wrap: wrap;">
                      ${renderMoveKey("Back", "reverseKey")}
                      ${renderMoveKey("Left", "strafeLeftKey")}
                      ${renderMoveKey("Right", "strafeRightKey")}
                    </div>
                  </div>
                </div>
              ` : `
                <div>
                  <div style="display: flex; align-items: center; justify-content: space-between; gap: 4px;">
                    <span style="font-size: 0.64rem; font-weight: 700; color: #94a3b8; text-transform: uppercase;">Directional Movement (WASD / D-Pad Buttons)</span>
                    <div style="display: inline-flex; align-items: center; gap: 4px;">
                      <label style="display: inline-flex; align-items: center; gap: 3px; cursor: pointer; user-select: none;" title="Require clean tap for movement (step-by-step)">
                        <input type="checkbox" class="block-move-keys-clean-toggle" data-block-id="${b.id}" ${b.moveKeys?.requireCleanPress ? "checked" : ""} style="cursor: pointer; width: 11px; height: 11px; accent-color: #38bdf8;" />
                        <span style="font-size: 0.58rem; font-weight: 600; ${b.moveKeys?.requireCleanPress ? "color: #38bdf8;" : "color: #64748b;"}">Clean Tap</span>
                      </label>
                      ${this.renderLegendToggle(b.id, "moveKeys", isVarVisibleInLegend(b, "moveKeys", hasAnyMoveKeySet(b.moveKeys)), hasAnyMoveKeySet(b.moveKeys))}
                    </div>
                  </div>
                  <div style="display: flex; gap: 4px; margin-top: 4px; flex-wrap: wrap;">
                    ${renderMoveKey("↑", "upKey")}
                    ${renderMoveKey("↓", "downKey")}
                    ${renderMoveKey("←", "leftKey")}
                    ${renderMoveKey("→", "rightKey")}
                  </div>
                  <div style="font-size: 0.60rem; color: #64748b; margin-top: 3px;">
                    Only the bound buttons above move the creature. The left joystick will not move the creature in this mode.
                  </div>
                </div>
              `}
              <div>
                ${this.renderInputSlot(b.id, "sprint", b.sprint, "Sprint")}
                <div style="margin-top: 4px; display: flex; align-items: center; gap: 6px;">
                  <span style="font-size: 0.62rem; color: #94a3b8;">Sprint Mode:</span>
                  <select class="block-sprint-mode dev-select" data-block-id="${b.id}" style="font-size: 0.68rem; padding: 2px 6px; background: #0f172a; color: #fff; border: 1px solid rgba(148,163,184,0.3); border-radius: 3px;">
                    <option value="hold" ${b.sprint.mode !== "toggle" ? "selected" : ""}>Hold to Sprint</option>
                    <option value="toggle" ${b.sprint.mode === "toggle" ? "selected" : ""}>Toggle Sprint</option>
                  </select>
                </div>
                <div style="margin-top: 6px; display: flex; flex-direction: column; gap: 4px;">
                  <label style="display: flex; align-items: center; gap: 5px; font-size: 0.64rem; color: #cbd5e1; cursor: pointer;">
                    <input type="checkbox" class="block-double-tap-sprint" data-block-id="${b.id}" ${b.doubleTapDirectionToSprint ? "checked" : ""} />
                    <span>Double-tap any direction key to sprint</span>
                  </label>
                  ${b.doubleTapDirectionToSprint ? `
                    <label style="display: flex; align-items: center; gap: 6px; font-size: 0.62rem; color: #94a3b8; padding-left: 18px;">
                      <span>Double-Tap Window (ms):</span>
                      <input type="number" class="block-double-tap-sprint-window" data-block-id="${b.id}" value="${Math.max(100, Math.min(800, Number(b.doubleTapSprintWindowMs ?? 280) || 280))}" min="100" max="800" step="10" style="width: 58px; font-size: 0.66rem; padding: 1px 4px; background: #0f172a; color: #fff; border: 1px solid rgba(148,163,184,0.3); border-radius: 3px;" />
                    </label>
                  ` : ""}
                </div>
              </div>
            </div>
          </div>
        `;
      }

      case "rollMovement": {
        const b = block as RollMovementControlBlock;
        const isGp = this.activeTab === "gamepad";
        b.mode = b.mode || (isGp ? "analogStick" : "wasd");
        b.moveKeys = b.moveKeys || (isGp
          ? { upKey: "GamepadDpadUp", downKey: "GamepadDpadDown", leftKey: "GamepadDpadLeft", rightKey: "GamepadDpadRight", requireCleanPress: false }
          : { upKey: "KeyW", downKey: "KeyS", leftKey: "KeyA", rightKey: "KeyD", requireCleanPress: false });
        b.forwardTrigger = b.forwardTrigger || { code: isGp ? "GamepadLT" : "MouseRight", requireCleanPress: false };
        b.enableAnalogTriggerHighAccel = b.enableAnalogTriggerHighAccel !== false;
        b.triggerHighAccelThreshold = Number.isFinite(b.triggerHighAccelThreshold)
          ? Math.max(0.15, Math.min(0.95, Number(b.triggerHighAccelThreshold)))
          : 0.5;
        b.showTriggerMeter = b.showTriggerMeter !== false;
        b.showRollTrajectory = Boolean(b.showRollTrajectory);
        b.accelerateInCurrentDirectionWhenStickIdle = b.accelerateInCurrentDirectionWhenStickIdle !== false;
        b.accelerateInMotionTrigger = b.accelerateInMotionTrigger !== undefined
          ? b.accelerateInMotionTrigger
          : { code: isGp ? null : "KeyR", requireCleanPress: false };
        b.doubleTapAccelerateInMotionToSprint = b.doubleTapAccelerateInMotionToSprint !== false;
        b.reenterRollOnAccelerateTrigger = b.reenterRollOnAccelerateTrigger ?? true;
        b.reenterRollOnAccelerateTriggerAtEmptyEnergy = b.reenterRollOnAccelerateTriggerAtEmptyEnergy !== false;
        b.reenterRollOnDoubleTapDirection = b.reenterRollOnDoubleTapDirection ?? !isGp;
        b.reverseKey = b.reverseKey !== undefined ? b.reverseKey : "KeyS";
        b.strafeLeftKey = b.strafeLeftKey !== undefined ? b.strafeLeftKey : "KeyA";
        b.strafeRightKey = b.strafeRightKey !== undefined ? b.strafeRightKey : "KeyD";
        b.sprint = b.sprint || { code: isGp ? "GamepadLS" : null, mode: "hold" };
        b.brake = b.brake || { code: isGp ? "GamepadLT" : "Space" };
        const faceRoll = b.faceRollDirection !== false;

        const renderMoveKey = (dir: string, keyName: "upKey" | "downKey" | "leftKey" | "rightKey" | "reverseKey" | "strafeLeftKey" | "strafeRightKey") => {
          const isListening = this.listeningBlockTarget?.blockId === b.id && this.listeningBlockTarget?.isMoveKey === keyName;
          const code = (keyName === "reverseKey" || keyName === "strafeLeftKey" || keyName === "strafeRightKey")
            ? (b as any)[keyName]
            : b.moveKeys![keyName];
          const lbl = code ? this.formatChannelKeyLabel(code) : "None";
          return `
            <div style="display: inline-flex; align-items: center; gap: 2px; background: rgba(255, 255, 255, 0.08); border: 1px solid rgba(148, 163, 184, 0.3); border-radius: 4px; padding: 1px 4px;">
              <span style="font-size: 0.64rem; color: #94a3b8; font-weight: 700;">${dir}</span>
              <button class="btn-block-move-key btn-secondary-action" data-block-id="${b.id}" data-move-key="${keyName}" type="button" style="
                font-size: 0.68rem; padding: 2px 6px; font-weight: 600; border: none; background: transparent; ${isListening ? "color: #ef4444; font-weight: 700;" : (code ? "color: #fff;" : "color: #64748b; font-style: italic;")}
              ">${isListening ? "🔴 Press..." : lbl}</button>
              ${code ? `<button class="btn-block-move-key-clear" data-block-id="${b.id}" data-move-key="${keyName}" type="button" style="font-size: 0.62rem; color: #ef4444; background: transparent; border: none; cursor: pointer; padding: 0 2px;">✕</button>` : ""}
              ${(keyName === "reverseKey" || keyName === "strafeLeftKey" || keyName === "strafeRightKey") ? this.renderLegendToggle(b.id, keyName, isVarVisibleInLegend(b, keyName, Boolean(code)), Boolean(code)) : ""}
            </div>
          `;
        };

        return `
          <div style="display: flex; flex-direction: column; gap: 10px;">
            <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
              <span style="font-size: 0.68rem; font-weight: 700; color: #38bdf8;">Roll Horizontal Mode:</span>
              <select class="block-loco-mode dev-select" data-block-id="${b.id}" style="font-size: 0.72rem; padding: 3px 8px; background: #0f172a; color: #fff; border: 1px solid rgba(56,189,248,0.4); border-radius: 4px;">
                <option value="analogStick" ${b.mode === "analogStick" ? "selected" : ""}>🕹️ Left Stick Direct Analog Roll (Full 360° spin)</option>
                <option value="wasd" ${b.mode === "wasd" || !b.mode ? "selected" : ""}>🎮 Directional Buttons / Keys (WASD / D-Pad Buttons)</option>
                <option value="stickDirectionDriveButton" ${b.mode === "stickDirectionDriveButton" ? "selected" : ""}>🕹️ Stick Aims Direction + Trigger / Button Accelerates (Stick doesn't accelerate)</option>
                <option value="walkToMouse" ${b.mode === "walkToMouse" ? "selected" : ""}>🖱️ Roll to Cursor (Forward Drive Toward Cursor)</option>
                <option value="inheritLocomotion" ${b.mode === "inheritLocomotion" ? "selected" : ""}>🚶 Inherit Walk & Sprint Movement Block</option>
              </select>
            </div>

            ${b.mode === "analogStick" ? `
              <div style="display: flex; flex-direction: column; gap: 4px;">
                <div style="display: flex; align-items: center; justify-content: space-between; gap: 6px;">
                  <span style="font-size: 0.64rem; color: #94a3b8; font-weight: 600;">🕹️ Left Stick Direct Analog Roll</span>
                  ${this.renderLegendToggle(b.id, "analogStick", isVarVisibleInLegend(b, "analogStick", true), true)}
                </div>
                <div style="font-size: 0.60rem; color: #64748b; line-height: 1.3;">
                  Left stick exerts physical rolling torque in 360° heading. Cursor control stays independent (Right Stick). Releasing stick lets creature coast with roll resistance.
                </div>
              </div>
            ` : b.mode === "stickDirectionDriveButton" ? `
              <div>
                <div style="display: flex; align-items: center; justify-content: space-between; gap: 6px; margin-bottom: 4px;">
                  <span style="font-size: 0.64rem; color: #94a3b8; font-weight: 600;">🕹️ Left Stick Aims Roll Direction (Does Not Accelerate)</span>
                  ${this.renderLegendToggle(b.id, "stickDirection", isVarVisibleInLegend(b, "stickDirection", true), true)}
                </div>
                ${this.renderInputSlot(b.id, "forwardTrigger", b.forwardTrigger, "Accelerate Trigger / Button (e.g. Left Trigger)")}
                <div style="margin-top: 6px; display: flex; flex-direction: column; gap: 4px;">
                  <label style="display: flex; align-items: center; gap: 5px; font-size: 0.64rem; color: #cbd5e1; cursor: pointer;">
                    <input type="checkbox" class="block-roll-trigger-high-accel" data-block-id="${b.id}" ${b.enableAnalogTriggerHighAccel !== false ? "checked" : ""} />
                    <span>Pull past threshold for High Acceleration / Sprint (uses energy if enabled)</span>
                  </label>
                  ${b.enableAnalogTriggerHighAccel !== false ? `
                    <label style="display: flex; align-items: center; gap: 6px; font-size: 0.62rem; color: #94a3b8; padding-left: 18px;">
                      <span>High Accel Threshold (% pull):</span>
                      <input type="number" class="block-roll-trigger-threshold" data-block-id="${b.id}" value="${Math.round((b.triggerHighAccelThreshold ?? 0.5) * 100)}" min="15" max="95" step="5" style="width: 58px; font-size: 0.66rem; padding: 1px 4px; background: #0f172a; color: #fff; border: 1px solid rgba(148,163,184,0.3); border-radius: 3px;" />
                    </label>
                  ` : ""}
                  <label style="display: flex; align-items: center; gap: 5px; font-size: 0.64rem; color: #cbd5e1; cursor: pointer;">
                    <input type="checkbox" class="block-roll-idle-motion-dir" data-block-id="${b.id}" ${b.accelerateInCurrentDirectionWhenStickIdle !== false ? "checked" : ""} />
                    <span>When stick is neutral, accelerate in current movement direction (follows wall bounces)</span>
                  </label>
                  <label style="display: flex; align-items: center; gap: 5px; font-size: 0.64rem; color: #cbd5e1; cursor: pointer;">
                    <input type="checkbox" class="block-roll-show-trigger-meter" data-block-id="${b.id}" ${b.showTriggerMeter !== false ? "checked" : ""} />
                    <span>Show Trigger Meter HUD while pulling trigger</span>
                  </label>
                </div>
                <div style="font-size: 0.60rem; color: #64748b; margin-top: 3px; line-height: 1.3;">
                  Stick aims without accelerating. Pull trigger up to ${Math.round((b.triggerHighAccelThreshold ?? 0.5) * 100)}% for base acceleration, or further for high acceleration. With stick neutral, adapts to live velocity (even after bouncing off a wall).
                </div>
              </div>
            ` : b.mode === "walkToMouse" ? `
              <div>
                <div style="display: flex; align-items: center; justify-content: space-between; gap: 6px; margin-bottom: 4px;">
                  <span style="font-size: 0.64rem; color: #94a3b8; font-weight: 600;">🖱️ Roll to Mouse Heading</span>
                  ${this.renderLegendToggle(b.id, "walkToMouse", isVarVisibleInLegend(b, "walkToMouse", true), true)}
                </div>
                ${this.renderInputSlot(b.id, "forwardTrigger", b.forwardTrigger, "Forward Roll Button (Toward Cursor)")}
                <div style="font-size: 0.60rem; color: #64748b; margin-top: 3px;">
                  Hold to roll directly toward cursor. Facing follows cursor when Auto-Face Roll Direction is enabled.
                </div>
                <div style="margin-top: 6px;">
                  <span style="font-size: 0.62rem; color: #94a3b8; font-weight: 600;">Optional Relative Keys:</span>
                  <div style="display: flex; gap: 4px; margin-top: 2px; flex-wrap: wrap;">
                    ${renderMoveKey("Back", "reverseKey")}
                    ${renderMoveKey("Left", "strafeLeftKey")}
                    ${renderMoveKey("Right", "strafeRightKey")}
                  </div>
                </div>
              </div>
            ` : b.mode === "inheritLocomotion" ? `
              <div style="font-size: 0.62rem; color: #94a3b8; line-height: 1.3;">
                🚶 Inheriting horizontal roll direction & sprint from your active Walk & Sprint block while keeping dedicated Roll Brake below.
              </div>
            ` : `
              <div>
                <div style="display: flex; align-items: center; justify-content: space-between; gap: 4px;">
                  <span style="font-size: 0.64rem; font-weight: 700; color: #94a3b8; text-transform: uppercase;">Directional Keys (WASD / D-Pad Buttons)</span>
                  <div style="display: inline-flex; align-items: center; gap: 4px;">
                    <label style="display: inline-flex; align-items: center; gap: 3px; cursor: pointer; user-select: none;" title="Require clean tap for movement">
                      <input type="checkbox" class="block-move-keys-clean-toggle" data-block-id="${b.id}" ${b.moveKeys?.requireCleanPress ? "checked" : ""} style="cursor: pointer; width: 11px; height: 11px; accent-color: #38bdf8;" />
                      <span style="font-size: 0.58rem; font-weight: 600; ${b.moveKeys?.requireCleanPress ? "color: #38bdf8;" : "color: #64748b;"}">Clean Tap</span>
                    </label>
                    ${this.renderLegendToggle(b.id, "moveKeys", isVarVisibleInLegend(b, "moveKeys", hasAnyMoveKeySet(b.moveKeys)), hasAnyMoveKeySet(b.moveKeys))}
                  </div>
                </div>
                <div style="display: flex; gap: 4px; margin-top: 4px; flex-wrap: wrap;">
                  ${renderMoveKey("↑", "upKey")}
                  ${renderMoveKey("↓", "downKey")}
                  ${renderMoveKey("←", "leftKey")}
                  ${renderMoveKey("→", "rightKey")}
                </div>
                <div style="font-size: 0.60rem; color: #64748b; margin-top: 3px;">
                  Only the bound buttons above steer rolling torque. Left joystick will not steer in this mode.
                </div>
              </div>
            `}

            <div style="padding-top: 8px; border-top: 1px dashed rgba(148, 163, 184, 0.2);">
              ${this.renderInputSlot(b.id, "accelerateInMotionTrigger", b.accelerateInMotionTrigger, "🚀 Accelerate in Current Direction (KeyR)")}
              <label style="display: flex; align-items: center; gap: 5px; font-size: 0.64rem; color: #cbd5e1; cursor: pointer; margin-top: 4px;">
                <input type="checkbox" class="block-roll-double-tap-motion-accel" data-block-id="${b.id}" ${b.doubleTapAccelerateInMotionToSprint !== false ? "checked" : ""} />
                <span>Double-press &amp; hold for High Acceleration in current direction</span>
              </label>
              <div style="font-size: 0.60rem; color: #64748b; margin-top: 3px; line-height: 1.3;">
                Works in addition to direction keys. Holding without a direction key accelerates along your live movement vector (adapting after wall bounces); double-pressing uses high acceleration.
              </div>
            </div>

            <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px; align-items: start; padding-top: 8px; border-top: 1px dashed rgba(148, 163, 184, 0.2);">
              <div>
                ${this.renderInputSlot(b.id, "sprint", b.sprint, "Fast Roll / Sprint Acceleration")}
                <div style="margin-top: 4px; display: flex; align-items: center; gap: 6px;">
                  <span style="font-size: 0.62rem; color: #94a3b8;">Sprint Mode:</span>
                  <select class="block-sprint-mode dev-select" data-block-id="${b.id}" style="font-size: 0.68rem; padding: 2px 6px; background: #0f172a; color: #fff; border: 1px solid rgba(148,163,184,0.3); border-radius: 3px;">
                    <option value="hold" ${b.sprint.mode !== "toggle" ? "selected" : ""}>Hold to Sprint</option>
                    <option value="toggle" ${b.sprint.mode === "toggle" ? "selected" : ""}>Toggle Sprint</option>
                  </select>
                </div>
                <div style="margin-top: 6px; display: flex; flex-direction: column; gap: 4px;">
                  <label style="display: flex; align-items: center; gap: 5px; font-size: 0.64rem; color: #cbd5e1; cursor: pointer;">
                    <input type="checkbox" class="block-double-tap-sprint" data-block-id="${b.id}" ${b.doubleTapDirectionToSprint ? "checked" : ""} />
                    <span>Double-tap any direction key to sprint</span>
                  </label>
                  ${b.doubleTapDirectionToSprint ? `
                    <label style="display: flex; align-items: center; gap: 6px; font-size: 0.62rem; color: #94a3b8; padding-left: 18px;">
                      <span>Double-Tap Window (ms):</span>
                      <input type="number" class="block-double-tap-sprint-window" data-block-id="${b.id}" value="${Math.max(100, Math.min(800, Number(b.doubleTapSprintWindowMs ?? 280) || 280))}" min="100" max="800" step="10" style="width: 58px; font-size: 0.66rem; padding: 1px 4px; background: #0f172a; color: #fff; border: 1px solid rgba(148,163,184,0.3); border-radius: 3px;" />
                    </label>
                  ` : ""}
                </div>
              </div>
              <div>
                ${this.renderInputSlot(b.id, "brake", b.brake, "🛑 Active Brake (Hold to Stop)")}
                <div style="margin-top: 6px;">
                  ${this.renderInputSlot(b.id, "additionalBrake", b.additionalBrake, "🛑 Secondary Brake (Optional)")}
                </div>
                <div style="font-size: 0.60rem; color: #64748b; margin-top: 4px; line-height: 1.3;">
                  Applies strong braking deceleration. While released, the ball rolls freely with natural roll resistance.
                </div>
              </div>
            </div>
            <div style="display: flex; flex-direction: column; gap: 6px; padding-top: 8px; border-top: 1px dashed rgba(148, 163, 184, 0.2); font-size: 0.64rem; color: #cbd5e1;">
              <span style="font-size: 0.64rem; font-weight: 700; color: #38bdf8;">🔄 Auto-Toggle Roll Mode Back On (From Walk)</span>
              <label style="display: flex; align-items: center; gap: 6px; cursor: pointer; user-select: none;">
                <input type="checkbox" class="block-roll-reenter-accel" data-block-id="${b.id}" ${b.reenterRollOnAccelerateTrigger ? "checked" : ""} style="cursor: pointer; width: 13px; height: 13px; accent-color: #38bdf8;" />
                <span>Accelerate trigger / key toggles Roll mode back on (LT / Forward Drive / KeyR)</span>
              </label>
              <label style="display: flex; align-items: center; gap: 6px; margin-left: 18px; cursor: pointer; user-select: none; ${b.reenterRollOnAccelerateTrigger ? "" : "opacity: 0.55;"}">
                <input type="checkbox" class="block-roll-reenter-accel-empty-energy" data-block-id="${b.id}" ${b.reenterRollOnAccelerateTriggerAtEmptyEnergy !== false ? "checked" : ""} style="cursor: pointer; width: 13px; height: 13px; accent-color: #38bdf8;" />
                <span>Allow fresh accelerate press to re-enter Roll mode at empty energy</span>
              </label>
              <label style="display: flex; align-items: center; gap: 6px; cursor: pointer; user-select: none;">
                <input type="checkbox" class="block-roll-reenter-double-tap" data-block-id="${b.id}" ${b.reenterRollOnDoubleTapDirection ? "checked" : ""} style="cursor: pointer; width: 13px; height: 13px; accent-color: #38bdf8;" />
                <span>Double-tapping directional move keys toggles Roll mode back on (WASD / D-Pad — requires roll energy)</span>
              </label>
            </div>
            <div style="display: flex; flex-wrap: wrap; gap: 16px; padding-top: 8px; border-top: 1px dashed rgba(148, 163, 184, 0.2); font-size: 0.68rem; color: #cbd5e1;">
              <label style="display: flex; align-items: center; gap: 6px; cursor: pointer; user-select: none;">
                <input type="checkbox" class="block-roll-face-toggle" data-block-id="${b.id}" ${faceRoll ? "checked" : ""} style="cursor: pointer; width: 13px; height: 13px; accent-color: #38bdf8;" />
                <span>Auto-Face Roll Direction (unless aiming or shooting)</span>
              </label>
              <label style="display: flex; align-items: center; gap: 6px; cursor: pointer; user-select: none;">
                <input type="checkbox" class="block-roll-trajectory-toggle" data-block-id="${b.id}" ${b.showRollTrajectory ? "checked" : ""} style="cursor: pointer; width: 13px; height: 13px; accent-color: #38bdf8;" />
                <span>Show Roll Trajectory Preview (stops at walls &amp; objects)</span>
              </label>
              <label style="display: flex; align-items: center; gap: 6px; cursor: pointer; user-select: none;">
                <input type="checkbox" class="block-roll-auto-walk-brake-stop" data-block-id="${b.id}" ${b.autoWalkOnFullBrakeStop !== false ? "checked" : ""} style="cursor: pointer; width: 13px; height: 13px; accent-color: #38bdf8;" />
                <span>Auto-Enter Walk Mode when braking stops spin completely</span>
              </label>
              <label style="display: flex; align-items: center; gap: 6px; cursor: pointer; user-select: none;">
                <input type="checkbox" class="block-roll-auto-walk-no-energy" data-block-id="${b.id}" ${this.getAutoWalkWhenOutOfRollEnergy() ? "checked" : ""} style="cursor: pointer; width: 13px; height: 13px; accent-color: #38bdf8;" />
                <span>Auto-Switch to Walk Mode when accelerating out of roll energy</span>
              </label>
            </div>
          </div>
        `;
      }

      case "jump": {
        const b = block as JumpControlBlock;
        b.jump = b.jump || b.jumpTrigger || { code: "Space", requireCleanPress: false };
        b.descendTrigger = b.descendTrigger || { code: null, requireCleanPress: false };
        b.flightToggleTrigger = b.flightToggleTrigger || { code: null, requireCleanPress: true };
        const requireClean = b.jump.requireCleanPress === true || b.requireCleanPress === true;
        return `
          <div style="display: flex; flex-direction: column; gap: 10px;">
            <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px; align-items: start;">
              <div>
                ${this.renderInputSlot(b.id, "jump", b.jump, "Jump / Vertical Leap Button")}
              </div>
              <div style="display: flex; flex-direction: column; gap: 4px; padding-top: 14px;">
                <label style="display: flex; align-items: center; gap: 6px; cursor: pointer; user-select: none;">
                  <input type="checkbox" class="block-jump-clean-toggle" data-block-id="${b.id}" ${requireClean ? "checked" : ""} style="cursor: pointer; width: 13px; height: 13px; accent-color: #38bdf8;" />
                  <span style="font-size: 0.68rem; font-weight: 600; color: #e2e8f0;">Require Fresh Press Per Jump</span>
                </label>
                <div style="font-size: 0.60rem; color: #64748b; line-height: 1.25;">
                  When unchecked: holding jump button continuously hops whenever touching ground.<br/>
                  When checked: requires releasing and pressing button again for each jump.
                </div>
              </div>
            </div>
            <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px; padding-top: 8px; border-top: 1px dashed rgba(148, 163, 184, 0.2);">
              <div>
                ${this.renderInputSlot(b.id, "descendTrigger", b.descendTrigger, "Flight Descend Override (Optional)")}
              </div>
              <div>
                ${this.renderInputSlot(b.id, "flightToggleTrigger", b.flightToggleTrigger, "Flight Toggle Override (Optional)")}
              </div>
            </div>
          </div>
        `;
      }

      case "flight": {
        const b = block as FlightControlBlock;
        const isGp = this.activeTab === "gamepad";
        b.mode = b.mode || (isGp ? "analogStick" : "wasd");
        b.moveKeys = b.moveKeys || (isGp
          ? { upKey: "GamepadDpadUp", downKey: "GamepadDpadDown", leftKey: "GamepadDpadLeft", rightKey: "GamepadDpadRight", requireCleanPress: false }
          : { upKey: "KeyW", downKey: "KeyS", leftKey: "KeyA", rightKey: "KeyD", requireCleanPress: false });
        b.forwardTrigger = b.forwardTrigger || { code: isGp ? "GamepadRT" : "MouseRight", requireCleanPress: false };
        b.reverseKey = b.reverseKey !== undefined ? b.reverseKey : "KeyS";
        b.strafeLeftKey = b.strafeLeftKey !== undefined ? b.strafeLeftKey : "KeyA";
        b.strafeRightKey = b.strafeRightKey !== undefined ? b.strafeRightKey : "KeyD";
        b.ascendTrigger = b.ascendTrigger || { code: isGp ? "GamepadA" : "Space", requireCleanPress: false };
        b.descendTrigger = b.descendTrigger || { code: isGp ? "GamepadB" : "ShiftLeft", requireCleanPress: false };
        b.flightToggleTrigger = b.flightToggleTrigger || { code: isGp ? "GamepadDpadDown" : "KeyG", requireCleanPress: true };
        b.dashMode = b.dashMode === "quickPress" ? "quickPress" : "aimAndRelease";
        b.dashTargetDistance = Number.isFinite(b.dashTargetDistance) ? Math.max(0.5, Number(b.dashTargetDistance)) : 10.0;
        b.dashTrigger = b.dashTrigger !== undefined ? b.dashTrigger : { code: isGp ? "GamepadLB" : "ShiftLeft", requireCleanPress: true };
        b.dashCancelTrigger = b.dashCancelTrigger !== undefined ? b.dashCancelTrigger : { code: isGp ? "GamepadLS" : "KeyX", requireCleanPress: true };
        const dashMode = b.dashMode;
        const dashTargetDistance = b.dashTargetDistance;
        const dashRetriggerOnHold = b.dashRetriggerOnHold !== undefined
          ? Boolean(b.dashRetriggerOnHold)
          : b.dashTrigger?.requireCleanPress === false;
        b.altitudeMode = b.altitudeMode || "manual";
        b.flightActivationMode = b.flightActivationMode || "toggle";
        b.coastHeight = Number.isFinite(b.coastHeight) ? Math.max(0.1, Number(b.coastHeight)) : 1.5;
        const altitudeMode = b.altitudeMode;
        const activationMode = b.flightActivationMode;
        const coastHeight = b.coastHeight;
        const flightSlotLabel = activationMode === "hold" ? "Hold to Fly" : "Toggle Powered Flight On/Off";
        const flightSlotHelp = activationMode === "hold"
          ? "Hold button down to keep powered flight active; release to drop/land."
          : "Press to switch FlightModule on/off (active hover vs free-fall).";
        const requireClean = b.requireCleanAscendPress === true || b.ascendTrigger.requireCleanPress === true;
        const faceFlight = b.faceFlightDirection !== false;

        const renderMoveKey = (dir: string, keyName: "upKey" | "downKey" | "leftKey" | "rightKey" | "reverseKey" | "strafeLeftKey" | "strafeRightKey") => {
          const isListening = this.listeningBlockTarget?.blockId === b.id && this.listeningBlockTarget?.isMoveKey === keyName;
          const code = (keyName === "reverseKey" || keyName === "strafeLeftKey" || keyName === "strafeRightKey")
            ? (b as any)[keyName]
            : b.moveKeys![keyName];
          const lbl = code ? this.formatChannelKeyLabel(code) : "None";
          return `
            <div style="display: inline-flex; align-items: center; gap: 2px; background: rgba(255, 255, 255, 0.08); border: 1px solid rgba(148, 163, 184, 0.3); border-radius: 4px; padding: 1px 4px;">
              <span style="font-size: 0.64rem; color: #94a3b8; font-weight: 700;">${dir}</span>
              <button class="btn-block-move-key btn-secondary-action" data-block-id="${b.id}" data-move-key="${keyName}" type="button" style="
                font-size: 0.68rem; padding: 2px 6px; font-weight: 600; border: none; background: transparent; ${isListening ? "color: #ef4444; font-weight: 700;" : (code ? "color: #fff;" : "color: #64748b; font-style: italic;")}
              ">${isListening ? "🔴 Press..." : lbl}</button>
              ${code ? `<button class="btn-block-move-key-clear" data-block-id="${b.id}" data-move-key="${keyName}" type="button" style="font-size: 0.62rem; color: #ef4444; background: transparent; border: none; cursor: pointer; padding: 0 2px;">✕</button>` : ""}
              ${(keyName === "reverseKey" || keyName === "strafeLeftKey" || keyName === "strafeRightKey") ? this.renderLegendToggle(b.id, keyName, isVarVisibleInLegend(b, keyName, Boolean(code)), Boolean(code)) : ""}
            </div>
          `;
        };

        return `
          <div style="display: flex; flex-direction: column; gap: 10px;">
            <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
              <span style="font-size: 0.68rem; font-weight: 700; color: #38bdf8;">Flight Horizontal Mode:</span>
              <select class="block-loco-mode dev-select" data-block-id="${b.id}" style="font-size: 0.72rem; padding: 3px 8px; background: #0f172a; color: #fff; border: 1px solid rgba(56,189,248,0.4); border-radius: 4px;">
                <option value="analogStick" ${b.mode === "analogStick" ? "selected" : ""}>🕹️ Left Stick Direct Analog Flight (Stick directly flies player)</option>
                <option value="wasd" ${b.mode === "wasd" || !b.mode ? "selected" : ""}>🎮 Directional Buttons / Keys (WASD / D-Pad Buttons)</option>
                <option value="stickDirectionDriveButton" ${b.mode === "stickDirectionDriveButton" ? "selected" : ""}>🕹️ Stick Direction + Drive Button (Hold Button to Fly Forward)</option>
                <option value="walkToMouse" ${b.mode === "walkToMouse" ? "selected" : ""}>🖱️ Fly to Cursor (Forward Drive Toward Cursor)</option>
                <option value="inheritLocomotion" ${b.mode === "inheritLocomotion" ? "selected" : ""}>🚶 Inherit Walk / Roll Movement Block</option>
              </select>
            </div>

            <div style="display: flex; align-items: center; gap: 12px; flex-wrap: wrap;">
              <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                <span style="font-size: 0.68rem; font-weight: 700; color: #38bdf8;">Flight Altitude Mode:</span>
                <select class="block-flight-altitude-mode dev-select" data-block-id="${b.id}" style="font-size: 0.72rem; padding: 3px 8px; background: #0f172a; color: #fff; border: 1px solid rgba(56,189,248,0.4); border-radius: 4px;">
                  <option value="manual" ${altitudeMode === "manual" ? "selected" : ""}>⬆️ Manual Altitude (Ascend / Descend / Hover)</option>
                  <option value="fixedSurfaceOffset" ${altitudeMode === "fixedSurfaceOffset" ? "selected" : ""}>🌊 Fixed Surface Offset (Coast at Set Height Above Surface)</option>
                </select>
              </div>

              <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                <span style="font-size: 0.68rem; font-weight: 700; color: #38bdf8;">Flight Activation Mode:</span>
                <select class="block-flight-activation-mode dev-select" data-block-id="${b.id}" style="font-size: 0.72rem; padding: 3px 8px; background: #0f172a; color: #fff; border: 1px solid rgba(56,189,248,0.4); border-radius: 4px;">
                  <option value="toggle" ${activationMode === "toggle" ? "selected" : ""}>🔘 Toggle (Press to Turn Flight On/Off)</option>
                  <option value="hold" ${activationMode === "hold" ? "selected" : ""}>✊ Hold (Fly While Button Held)</option>
                </select>
              </div>
            </div>

            ${b.mode === "analogStick" ? `
              <div style="display: flex; flex-direction: column; gap: 4px;">
                <div style="display: flex; align-items: center; justify-content: space-between; gap: 6px;">
                  <span style="font-size: 0.64rem; color: #94a3b8; font-weight: 600;">🕹️ Left Stick Direct Analog Flight</span>
                  ${this.renderLegendToggle(b.id, "analogStick", isVarVisibleInLegend(b, "analogStick", true), true)}
                </div>
                <div style="font-size: 0.60rem; color: #64748b; line-height: 1.3;">
                  Left stick directly accelerates the flying creature in full 360° directions. Cursor control is handled solely by the Game Cursor module (Right Stick).
                </div>
              </div>
            ` : b.mode === "stickDirectionDriveButton" ? `
              <div>
                <div style="display: flex; align-items: center; justify-content: space-between; gap: 6px; margin-bottom: 4px;">
                  <span style="font-size: 0.64rem; color: #94a3b8; font-weight: 600;">🕹️ Left Stick Flight Heading Direction</span>
                  ${this.renderLegendToggle(b.id, "stickDirection", isVarVisibleInLegend(b, "stickDirection", true), true)}
                </div>
                ${this.renderInputSlot(b.id, "forwardTrigger", b.forwardTrigger, "Forward Flight Button / Trigger")}
                <div style="font-size: 0.60rem; color: #64748b; margin-top: 3px;">
                  Point left stick in desired heading; hold this button down to fly forward.
                </div>
              </div>
            ` : b.mode === "walkToMouse" ? `
              <div>
                <div style="display: flex; align-items: center; justify-content: space-between; gap: 6px; margin-bottom: 4px;">
                  <span style="font-size: 0.64rem; color: #94a3b8; font-weight: 600;">🖱️ Fly to Mouse Heading</span>
                  ${this.renderLegendToggle(b.id, "walkToMouse", isVarVisibleInLegend(b, "walkToMouse", true), true)}
                </div>
                ${this.renderInputSlot(b.id, "forwardTrigger", b.forwardTrigger, "Forward Flight Button (Toward Cursor)")}
                <div style="font-size: 0.60rem; color: #64748b; margin-top: 3px;">
                  Hold to fly directly toward cursor. Facing automatically follows cursor when Auto-Face Flight Direction is enabled.
                </div>
                <div style="margin-top: 6px;">
                  <span style="font-size: 0.62rem; color: #94a3b8; font-weight: 600;">Optional Relative Keys:</span>
                  <div style="display: flex; gap: 4px; margin-top: 2px; flex-wrap: wrap;">
                    ${renderMoveKey("Back", "reverseKey")}
                    ${renderMoveKey("Left", "strafeLeftKey")}
                    ${renderMoveKey("Right", "strafeRightKey")}
                  </div>
                </div>
              </div>
            ` : b.mode === "inheritLocomotion" ? `
              <div style="font-size: 0.62rem; color: #94a3b8; line-height: 1.3;">
                🚶 Inheriting horizontal direction from your active Walk & Sprint or Roll Movement block while airborne.
              </div>
            ` : `
              <div>
                <div style="display: flex; align-items: center; justify-content: space-between; gap: 4px;">
                  <span style="font-size: 0.64rem; font-weight: 700; color: #94a3b8; text-transform: uppercase;">Directional Flight (WASD / D-Pad Buttons)</span>
                  <div style="display: inline-flex; align-items: center; gap: 4px;">
                    <label style="display: inline-flex; align-items: center; gap: 3px; cursor: pointer; user-select: none;" title="Require clean tap for movement">
                      <input type="checkbox" class="block-move-keys-clean-toggle" data-block-id="${b.id}" ${b.moveKeys?.requireCleanPress ? "checked" : ""} style="cursor: pointer; width: 11px; height: 11px; accent-color: #38bdf8;" />
                      <span style="font-size: 0.58rem; font-weight: 600; ${b.moveKeys?.requireCleanPress ? "color: #38bdf8;" : "color: #64748b;"}">Clean Tap</span>
                    </label>
                    ${this.renderLegendToggle(b.id, "moveKeys", isVarVisibleInLegend(b, "moveKeys", hasAnyMoveKeySet(b.moveKeys)), hasAnyMoveKeySet(b.moveKeys))}
                  </div>
                </div>
                <div style="display: flex; gap: 4px; margin-top: 4px; flex-wrap: wrap;">
                  ${renderMoveKey("↑", "upKey")}
                  ${renderMoveKey("↓", "downKey")}
                  ${renderMoveKey("←", "leftKey")}
                  ${renderMoveKey("→", "rightKey")}
                </div>
                <div style="font-size: 0.60rem; color: #64748b; margin-top: 3px;">
                  Only the bound buttons above steer horizontal flight. The left joystick will not steer in this mode.
                </div>
              </div>
            `}

            ${altitudeMode === "fixedSurfaceOffset" ? `
              <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 12px; align-items: start; padding-top: 8px; border-top: 1px dashed rgba(148, 163, 184, 0.2);">
                <div style="background: rgba(15, 23, 42, 0.55); border: 1px solid rgba(56, 189, 248, 0.25); border-radius: 6px; padding: 8px 10px;">
                  <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
                    <span style="font-size: 0.66rem; font-weight: 700; color: #e2e8f0;">Default Coast Distance Above Surface (u)</span>
                    <input type="number" class="block-flight-coast-height" data-block-id="${b.id}" min="0.1" max="20" step="0.1" value="${coastHeight}" style="width: 72px; font-size: 0.72rem; padding: 3px 6px; background: #0f172a; color: #fff; border: 1px solid rgba(56, 189, 248, 0.45); border-radius: 4px;" />
                  </div>
                  <div style="font-size: 0.60rem; color: #64748b; margin-top: 4px; line-height: 1.3;">
                    While flying, maintains this fixed height above the highest ground or wall surface below (clamped by Max Flight Altitude).
                  </div>
                </div>
                <div>
                  ${this.renderInputSlot(b.id, "flightToggleTrigger", b.flightToggleTrigger, flightSlotLabel)}
                  <div style="font-size: 0.60rem; color: #64748b; margin-top: 3px;">
                    ${flightSlotHelp}
                  </div>
                </div>
              </div>
              <div style="display: flex; flex-wrap: wrap; gap: 16px; padding-top: 8px; border-top: 1px dashed rgba(148, 163, 184, 0.2); font-size: 0.68rem; color: #cbd5e1;">
                <label style="display: flex; align-items: center; gap: 6px; cursor: pointer; user-select: none;">
                  <input type="checkbox" class="block-flight-face-toggle" data-block-id="${b.id}" ${faceFlight ? "checked" : ""} style="cursor: pointer; width: 13px; height: 13px; accent-color: #38bdf8;" />
                  <span>Auto-Face Flight Direction (unless holding floating object)</span>
                </label>
              </div>
            ` : `
              <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(185px, 1fr)); gap: 12px; align-items: start; padding-top: 8px; border-top: 1px dashed rgba(148, 163, 184, 0.2);">
                <div>
                  ${this.renderInputSlot(b.id, "ascendTrigger", b.ascendTrigger, "Ascend / Gain Altitude")}
                  <div style="font-size: 0.60rem; color: #64748b; margin-top: 3px;">
                    Hold to lift off and climb up to max flight altitude.
                  </div>
                </div>
                <div>
                  ${this.renderInputSlot(b.id, "descendTrigger", b.descendTrigger, "Descend / Dive")}
                  <div style="font-size: 0.60rem; color: #64748b; margin-top: 3px;">
                    Hold to lower altitude smoothly at controlled sink rate.
                  </div>
                </div>
                <div>
                  ${this.renderInputSlot(b.id, "flightToggleTrigger", b.flightToggleTrigger, flightSlotLabel)}
                  <div style="font-size: 0.60rem; color: #64748b; margin-top: 3px;">
                    ${flightSlotHelp}
                  </div>
                </div>
              </div>
              <div style="display: flex; flex-wrap: wrap; gap: 16px; padding-top: 8px; border-top: 1px dashed rgba(148, 163, 184, 0.2); font-size: 0.68rem; color: #cbd5e1;">
                <label style="display: flex; align-items: center; gap: 6px; cursor: pointer; user-select: none;">
                  <input type="checkbox" class="block-flight-clean-toggle" data-block-id="${b.id}" ${requireClean ? "checked" : ""} style="cursor: pointer; width: 13px; height: 13px; accent-color: #38bdf8;" />
                  <span>Require Fresh Press to Ascend</span>
                </label>
                <label style="display: flex; align-items: center; gap: 6px; cursor: pointer; user-select: none;">
                  <input type="checkbox" class="block-flight-face-toggle" data-block-id="${b.id}" ${faceFlight ? "checked" : ""} style="cursor: pointer; width: 13px; height: 13px; accent-color: #38bdf8;" />
                  <span>Auto-Face Flight Direction (unless holding floating object)</span>
                </label>
              </div>
            `}
            <div style="display: flex; flex-direction: column; gap: 8px; padding-top: 8px; border-top: 1px dashed rgba(168, 85, 247, 0.35);">
              <div style="display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;">
                <span style="font-size: 0.68rem; font-weight: 700; color: #d8b4fe;">💨 Self-Throw Dash Control Mode</span>
                <select class="block-flight-dash-mode dev-select" data-block-id="${b.id}" style="font-size: 0.70rem; padding: 3px 8px; background: #0f172a; color: #fff; border: 1px solid rgba(168, 85, 247, 0.45); border-radius: 4px;">
                  <option value="aimAndRelease" ${dashMode === "aimAndRelease" ? "selected" : ""}>Hold to Aim &amp; Release (Analog Distance + Cancel)</option>
                  <option value="quickPress" ${dashMode === "quickPress" ? "selected" : ""}>Quick Press Dash (Instant in Direction)</option>
                </select>
              </div>
              <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(195px, 1fr)); gap: 12px; align-items: start;">
                <div>
                  ${this.renderInputSlot(b.id, "dashTrigger", b.dashTrigger, dashMode === "quickPress" ? "Quick Self-Throw Dash (Press)" : "Self-Throw Dash (Hold Aim / Release Launch)")}
                  <div style="font-size: 0.60rem; color: #64748b; margin-top: 3px;">
                    ${dashMode === "quickPress"
            ? "Press to immediately dash in your movement (or facing) direction."
            : "Hold to aim a telekinetic self-throw (stick magnitude scales distance; release near center cancels)."}
                  </div>
                </div>
                ${dashMode === "quickPress" ? `
                  <div style="background: rgba(15, 23, 42, 0.55); border: 1px solid rgba(168, 85, 247, 0.3); border-radius: 6px; padding: 8px 10px;">
                    <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
                      <span style="font-size: 0.66rem; font-weight: 700; color: #e2e8f0;">Target Dash Distance (u)</span>
                      <input type="number" class="block-flight-dash-target-dist" data-block-id="${b.id}" min="0.5" max="50" step="0.5" value="${dashTargetDistance}" style="width: 72px; font-size: 0.72rem; padding: 3px 6px; background: #0f172a; color: #fff; border: 1px solid rgba(168, 85, 247, 0.45); border-radius: 4px;" />
                    </div>
                    <div style="font-size: 0.60rem; color: #64748b; margin-top: 4px; line-height: 1.3;">
                      Desired horizontal dash distance. FlightModule max speed, power cap, or remaining energy may limit actual distance lower.
                    </div>
                    <label style="display: flex; align-items: center; gap: 6px; margin-top: 8px; padding-top: 6px; border-top: 1px dashed rgba(168, 85, 247, 0.25); cursor: pointer; user-select: none; font-size: 0.66rem; color: #e2e8f0;">
                      <input type="checkbox" class="block-flight-dash-retrigger-toggle" data-block-id="${b.id}" ${dashRetriggerOnHold ? "checked" : ""} style="cursor: pointer; width: 13px; height: 13px; accent-color: #a855f7;" />
                      <span>Retrigger Within Same Press (Hold to Repeat)</span>
                    </label>
                    <div style="font-size: 0.59rem; color: #64748b; margin-top: 2px; line-height: 1.25;">
                      When checked, holding the dash button automatically triggers upon landing / hover-catch (or as soon as eligible) without releasing.
                    </div>
                  </div>
                ` : `
                  <div>
                    ${this.renderInputSlot(b.id, "dashCancelTrigger", b.dashCancelTrigger, "Cancel Self-Throw Dash")}
                    <div style="font-size: 0.60rem; color: #64748b; margin-top: 3px;">
                      Press while aiming a self-throw dash to abort without launching.
                    </div>
                  </div>
                `}
              </div>
            </div>
          </div>
        `;
      }

      case "telekinesis": {
        const b = block as TelekinesisControlBlock;
        const isGp = this.activeTab === "gamepad";
        b.objectControlTrigger = b.objectControlTrigger || { code: isGp ? "GamepadRT" : "MouseLeft", requireCleanPress: false };
        b.elevationControlTrigger = b.elevationControlTrigger || { code: isGp ? "GamepadLT" : "MouseRight", requireCleanPress: false };
        b.movementToggleTrigger = b.movementToggleTrigger || { code: isGp ? "GamepadX" : "KeyC", requireCleanPress: true };
        b.grabTrigger = b.grabTrigger || { code: null, requireCleanPress: true };
        b.releaseTrigger = b.releaseTrigger || { code: null, requireCleanPress: true };
        b.flingTrigger = b.flingTrigger || { code: null, requireCleanPress: true };
        b.elevationMode = b.elevationMode || "manualDrag";
        b.floatActivationMode = b.floatActivationMode || "toggle";
        b.floatHeight = Number.isFinite(b.floatHeight) ? Math.max(0.1, Number(b.floatHeight)) : 1.5;
        const elevationMode = b.elevationMode;
        const floatActivationMode = b.floatActivationMode;
        const floatHeight = b.floatHeight;
        const elevSlotLabel = elevationMode === "fixedSurfaceOffset"
          ? (floatActivationMode === "hold" ? "Hold to Float" : "Toggle Floating On/Off")
          : "Elevation Mode (Hold)";
        const elevSlotHelp = elevationMode === "fixedSurfaceOffset"
          ? (floatActivationMode === "hold"
            ? "Hold while moving an object horizontally to float it at the set height above ground/walls; release to rest it on ground."
            : "Press while moving an object horizontally to toggle floating at the set height above ground/walls vs resting on ground.")
          : "Hold while floating an object to lock X/Y movement and adjust elevation with vertical mouse drag.";
        const faceHeld = b.faceHeldObject !== false;
        return `
          <div style="display: flex; flex-direction: column; gap: 10px;">
            <div style="display: flex; align-items: center; gap: 12px; flex-wrap: wrap;">
              <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                <span style="font-size: 0.68rem; font-weight: 700; color: #a855f7;">Elevation Mode:</span>
                <select class="block-tk-elevation-mode dev-select" data-block-id="${b.id}" style="font-size: 0.72rem; padding: 3px 8px; background: #0f172a; color: #fff; border: 1px solid rgba(168,85,247,0.45); border-radius: 4px;">
                  <option value="manualDrag" ${elevationMode === "manualDrag" ? "selected" : ""}>⬆️ Manual Elevation Drag (Hold + Vertical Drag)</option>
                  <option value="fixedSurfaceOffset" ${elevationMode === "fixedSurfaceOffset" ? "selected" : ""}>🌊 Fixed Surface Offset (Float at Set Height Above Surface)</option>
                </select>
                ${elevationMode === "manualDrag" ? this.renderLegendToggle(b.id, "elevationDrag", isVarVisibleInLegend(b, "elevationDrag", true), true) : ""}
              </div>
              ${elevationMode === "fixedSurfaceOffset" ? `
                <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                  <span style="font-size: 0.68rem; font-weight: 700; color: #a855f7;">Float Activation Mode:</span>
                  <select class="block-tk-float-activation-mode dev-select" data-block-id="${b.id}" style="font-size: 0.72rem; padding: 3px 8px; background: #0f172a; color: #fff; border: 1px solid rgba(168,85,247,0.45); border-radius: 4px;">
                    <option value="toggle" ${floatActivationMode === "toggle" ? "selected" : ""}>🔘 Toggle (Press to Turn Floating On/Off)</option>
                    <option value="hold" ${floatActivationMode === "hold" ? "selected" : ""}>✊ Hold (Float While Button Held)</option>
                  </select>
                </div>
              ` : ""}
            </div>
            ${elevationMode === "fixedSurfaceOffset" ? `
              <div style="background: rgba(15, 23, 42, 0.55); border: 1px solid rgba(168, 85, 247, 0.25); border-radius: 6px; padding: 8px 10px;">
                <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
                  <span style="font-size: 0.66rem; font-weight: 700; color: #e2e8f0;">Default Float Height Above Surface (u)</span>
                  <input type="number" class="block-tk-float-height" data-block-id="${b.id}" min="0.1" max="20" step="0.1" value="${floatHeight}" style="width: 72px; font-size: 0.72rem; padding: 3px 6px; background: #0f172a; color: #fff; border: 1px solid rgba(168, 85, 247, 0.45); border-radius: 4px;" />
                </div>
                <div style="font-size: 0.60rem; color: #64748b; margin-top: 4px; line-height: 1.3;">
                  While floating, maintains this fixed height above the highest ground or wall surface below the item while preserving normal horizontal movement.
                </div>
              </div>
            ` : ""}
            <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(195px, 1fr)); gap: 12px; align-items: start;">
              <div>
                ${this.renderInputSlot(b.id, "objectControlTrigger", b.objectControlTrigger, "Object Control Mode (Hold)")}
                <div style="font-size: 0.60rem; color: #64748b; margin-top: 3px;">
                  Hold while floating an object to freeze it and aim throws or floating gun direction with a virtual cursor. Falls back to Throw / MouseLeft if unassigned.
                </div>
              </div>
              <div>
                ${this.renderInputSlot(b.id, "elevationControlTrigger", b.elevationControlTrigger, elevSlotLabel)}
                <div style="font-size: 0.60rem; color: #64748b; margin-top: 3px;">
                  ${elevSlotHelp}
                </div>
              </div>
              <div>
                ${this.renderInputSlot(b.id, "movementToggleTrigger", b.movementToggleTrigger, "Toggle Object Moving (Hold Without Moving)")}
                <div style="font-size: 0.60rem; color: #64748b; margin-top: 3px;">
                  Press to toggle telekinetic movement/levitation on or off while keeping the item attached (0 W) so you can still eat or aim/shoot guns. Automatically stays off below Min Energy.
                </div>
              </div>
              <div>
                ${this.renderInputSlot(b.id, "grabTrigger", b.grabTrigger, "Dedicated Remote Grab (Optional)")}
                <div style="font-size: 0.60rem; color: #64748b; margin-top: 3px;">
                  Falls back to Item Interaction Pickup if unassigned.
                </div>
              </div>
              <div>
                ${this.renderInputSlot(b.id, "releaseTrigger", b.releaseTrigger, "Dedicated Release (Optional)")}
                <div style="font-size: 0.60rem; color: #64748b; margin-top: 3px;">
                  Falls back to Item Interaction Drop if unassigned.
                </div>
              </div>
              <div>
                ${this.renderInputSlot(b.id, "flingTrigger", b.flingTrigger, "Dedicated Quick Fling (Optional)")}
                <div style="font-size: 0.60rem; color: #64748b; margin-top: 3px;">
                  Throws/flings the floating object; Throwing block also flings it.
                </div>
              </div>
            </div>
            <div style="display: flex; flex-wrap: wrap; gap: 16px; align-items: center; justify-content: space-between; padding-top: 8px; border-top: 1px dashed rgba(148, 163, 184, 0.2); font-size: 0.68rem; color: #cbd5e1;">
              <label style="display: flex; align-items: center; gap: 6px; cursor: pointer; user-select: none;">
                <input type="checkbox" class="block-tk-face-toggle" data-block-id="${b.id}" ${faceHeld ? "checked" : ""} style="cursor: pointer; width: 13px; height: 13px; accent-color: #a855f7;" />
                <span>Auto-Face Floating Object While Telekinesis Is Active</span>
              </label>
              <div style="display: flex; align-items: center; gap: 8px;" title="Controls whether the floating object stays locked relative to your character or fixed to the screen while horizontal control is frozen (preparing to throw, shooting a floating gun, or adjusting elevation).">
                <span style="font-size: 0.64rem; color: #94a3b8; font-weight: 700; text-transform: uppercase;">Locked Object Anchor:</span>
                <select class="block-tk-frozen-anchor dev-select" data-block-id="${b.id}" style="font-size: 0.68rem; padding: 2px 6px; background: #0f172a; color: #e2e8f0; border: 1px solid rgba(168,85,247,0.45); border-radius: 3px;">
                  <option value="inherit" ${(b.frozenObjectAnchor ?? (isGp ? "inherit" : "player")) === "inherit" ? "selected" : ""}>🔄 Inherit Game Cursor Anchor</option>
                  <option value="player" ${(b.frozenObjectAnchor ?? (isGp ? "inherit" : "player")) === "player" ? "selected" : ""}>🧍 Stick to Player (Relative to Character)</option>
                  <option value="screen" ${(b.frozenObjectAnchor ?? (isGp ? "inherit" : "player")) === "screen" ? "selected" : ""}>🖥️ Stick to Screen (Fixed on Screen)</option>
                  <option value="world" ${(b.frozenObjectAnchor ?? (isGp ? "inherit" : "player")) === "world" ? "selected" : ""}>🌍 Stick to Global Position (World Space)</option>
                </select>
              </div>
            </div>
            ${isGp ? `
              <div style="display: flex; flex-direction: column; gap: 8px;">
                ${this.renderControllerAimSettings(
          b.id,
          "aimInputModeOverride",
          b.aimInputModeOverride ?? "cursor",
          "cursorPresetId",
          b.cursorPresetId,
          "rawVectorPresetId",
          b.rawVectorPresetId,
          "Moving Object Input Mode"
        )}
                ${this.renderControllerAimSettings(
          b.id,
          "objectAimModeOverride",
          b.objectAimModeOverride ?? "inherit",
          "objectCursorPresetId",
          b.objectCursorPresetId,
          "objectRawVectorPresetId",
          b.objectRawVectorPresetId,
          "Aiming Floating Object Mode"
        )}
              </div>
            ` : ""}
          </div>
        `;
      }

      case "grapple": {
        const b = block as GrappleControlBlock;
        b.grabTrigger = b.grabTrigger || { code: null, requireCleanPress: true };
        b.releaseTrigger = b.releaseTrigger || { code: null, requireCleanPress: true };
        b.shoveTrigger = b.shoveTrigger || { code: null, requireCleanPress: true };
        return `
          <div style="display: flex; flex-direction: column; gap: 8px;">
            <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(195px, 1fr)); gap: 12px; align-items: start;">
              <div>
                ${this.renderInputSlot(b.id, "grabTrigger", b.grabTrigger, "Dedicated Grapple Grab (Optional)")}
                <div style="font-size: 0.60rem; color: #64748b; margin-top: 3px;">
                  Falls back to Item Interaction Pickup if unassigned.
                </div>
              </div>
              <div>
                ${this.renderInputSlot(b.id, "releaseTrigger", b.releaseTrigger, "Dedicated Release Grapple (Optional)")}
                <div style="font-size: 0.60rem; color: #64748b; margin-top: 3px;">
                  Falls back to Item Interaction Drop if unassigned.
                </div>
              </div>
              <div>
                ${this.renderInputSlot(b.id, "shoveTrigger", b.shoveTrigger, "Dedicated Quick Shove (Optional)")}
                <div style="font-size: 0.60rem; color: #64748b; margin-top: 3px;">
                  Charge-and-shove also works via Throwing & Ballistics block.
                </div>
              </div>
            </div>
            ${this.renderControllerAimSettings(b.id, "aimInputModeOverride", b.aimInputModeOverride, "cursorPresetId", b.cursorPresetId, "rawVectorPresetId", b.rawVectorPresetId, "Controller Shove Aim Mode")}
          </div>
        `;
      }

      case "melee": {
        const b = block as MeleeControlBlock;
        b.punch = b.punch || { code: "KeyF" };
        const punchInMoveDir = Boolean(b.punchInMovementDirection);
        const holdToRepeat = Boolean(b.holdToRepeat);
        return `
          <div style="display: flex; flex-direction: column; gap: 10px;">
            <div style="display: flex; gap: 16px; align-items: start; flex-wrap: wrap;">
              <div>
                ${this.renderInputSlot(b.id, "punch", b.punch, "Melee Punch / Attack")}
              </div>
              <div style="font-size: 0.68rem; color: #64748b; padding-top: 14px;">
                ${punchInMoveDir
            ? "Strikes in the character's latest movement direction with physical punch force and cooldown."
            : "Strikes in the direction of the aim cursor with physical punch force and cooldown."}
              </div>
            </div>
            <label style="display: flex; align-items: center; gap: 6px; font-size: 0.72rem; color: #cbd5e1; cursor: pointer;">
              <input type="checkbox" class="melee-punch-in-move-dir" data-block-id="${b.id}" ${punchInMoveDir ? "checked" : ""} />
              <span>Punch in latest movement direction (instead of cursor)</span>
            </label>
            <label style="display: flex; align-items: center; gap: 6px; font-size: 0.72rem; color: #cbd5e1; cursor: pointer;">
              <input type="checkbox" class="melee-hold-to-repeat" data-block-id="${b.id}" ${holdToRepeat ? "checked" : ""} />
              <span>Hold button to auto-repeat melee as soon as cooldown finishes</span>
            </label>
            ${this.renderControllerAimSettings(b.id, "aimInputModeOverride", b.aimInputModeOverride, "cursorPresetId", b.cursorPresetId, "rawVectorPresetId", b.rawVectorPresetId, "Controller Punch Aim Mode")}
          </div>
        `;
      }

      case "telepunch": {
        const b = block as TelepunchControlBlock;
        b.trigger = b.trigger || { code: this.activeTab === "gamepad" ? "GamepadB" : "KeyF" };
        const punchInMoveDir = Boolean(b.punchInMovementDirection);
        return `
          <div style="display: flex; flex-direction: column; gap: 10px;">
            <div style="display: flex; gap: 16px; align-items: start; flex-wrap: wrap;">
              <div>
                ${this.renderInputSlot(b.id, "trigger", b.trigger, "Telepunch Wave Trigger")}
              </div>
              <div style="font-size: 0.68rem; color: #64748b; padding-top: 14px;">
                ${punchInMoveDir
            ? "Radiates a 3-layer psychokinetic wave from a short focal point in the latest movement direction."
            : "Radiates a 3-layer psychokinetic wave from a short focal point toward the aim cursor."}
              </div>
            </div>
            <label style="display: flex; align-items: center; gap: 6px; font-size: 0.72rem; color: #cbd5e1; cursor: pointer;">
              <input type="checkbox" class="telepunch-punch-in-move-dir" data-block-id="${b.id}" ${punchInMoveDir ? "checked" : ""} />
              <span>Emit in latest movement direction (instead of cursor)</span>
            </label>
            ${this.renderControllerAimSettings(b.id, "aimInputModeOverride", b.aimInputModeOverride, "cursorPresetId", b.cursorPresetId, "rawVectorPresetId", b.rawVectorPresetId, "Controller Telepunch Aim Mode")}
          </div>
        `;
      }

      case "slam": {
        const b = block as SlamControlBlock;
        b.slamTrigger = b.slamTrigger || { code: this.activeTab === "gamepad" ? "GamepadX" : "KeyR", requireCleanPress: false };
        return `
          <div style="display: flex; flex-direction: column; gap: 10px;">
            <div style="display: flex; gap: 16px; align-items: start; flex-wrap: wrap;">
              <div>
                ${this.renderInputSlot(b.id, "slamTrigger", b.slamTrigger, "Ground Slam Hold Trigger")}
              </div>
              <div style="font-size: 0.68rem; color: #64748b; padding-top: 14px;">
                Hold while falling after a jump until touchdown to trigger a radial ground shockwave (overrides Melee while falling; releasing early cancels).
              </div>
            </div>
          </div>
        `;
      }

      case "vomit": {
        const b = block as VomitControlBlock;
        const isGp = this.activeTab === "gamepad";
        b.mode = b.mode || "depositInMouth";
        b.depositTrigger = b.depositTrigger || { code: isGp ? "GamepadLT" : "AltLeft", requireCleanPress: false };
        b.autoBarfTrigger = b.autoBarfTrigger || { code: null, requireCleanPress: false };
        b.chargeTrigger = b.chargeTrigger || (isGp
          ? { code: "GamepadRT", gateButtons: ["GamepadLT"], requireCleanPress: true }
          : { code: "MouseLeft", gateButtons: ["AltLeft"], requireCleanPress: true });
        b.aimTrigger = b.aimTrigger || { code: isGp ? "GamepadLT" : "AltLeft", requireCleanPress: false };
        b.fireTrigger = b.fireTrigger || { code: isGp ? "GamepadRT" : "MouseLeft", requireCleanPress: true };
        b.quickTrigger = b.quickTrigger || (isGp
          ? { code: "GamepadRT", gateButtons: ["GamepadLT"], requireCleanPress: true }
          : { code: "MouseLeft", gateButtons: ["AltLeft"], requireCleanPress: true });
        b.cancelTrigger = b.cancelTrigger || { code: null, requireCleanPress: true };
        b.arcModulation = b.arcModulation || { source: isGp ? "none" : "mouseDeltaY", autoCursorLock: !isGp, sensitivity: 0.005 };
        b.enableProximityCancel = Boolean(b.enableProximityCancel);
        b.cancelRadius = b.cancelRadius ?? 1.5;
        b.triggerMargin = b.triggerMargin ?? 0.15;

        let modeSpecificHtml = "";
        if (b.mode === "depositInMouth") {
          modeSpecificHtml = `
            <div style="display: flex; flex-direction: column; gap: 8px;">
              <div>
                ${this.renderInputSlot(b.id, "depositTrigger", b.depositTrigger, "Hold to Create / Deposit Energy into Throw Up Ball")}
                <div style="font-size: 0.62rem; color: #64748b; margin-top: 3px;">
                  Hold while empty-handed to form a throw-up ball in your mouth, or while holding a throw-up ball to deposit more energy and grow its size/mass. Release and throw it like a normal object.
                </div>
              </div>
              <div>
                ${this.renderInputSlot(b.id, "autoBarfTrigger", b.autoBarfTrigger, "Auto Barf Trigger (Rapid Create & Throw)")}
                <div style="font-size: 0.62rem; color: #64748b; margin-top: 3px;">
                  Hold to rapidly create barf balls up to the remembered size (set by your current hand size, updated when growing or eating a barf ball) and throw continuously using your active throwing aim mode.
                </div>
              </div>
              <div style="display: flex; align-items: center; gap: 8px; padding: 6px 10px; background: rgba(15, 23, 42, 0.55); border: 1px solid rgba(132, 204, 22, 0.25); border-radius: 5px;">
                <span style="font-size: 0.68rem; font-weight: 600; color: #a3e635;">Energy Deposit Rate (J/s):</span>
                <input type="number" class="block-vomit-size-rate" data-block-id="${b.id}" min="100" max="50000" step="250" value="${Math.round(b.sizeChargeRate ?? 3500)}" style="width: 80px; font-size: 0.72rem; padding: 2px 6px; background: #0f172a; color: #fff; border: 1px solid rgba(132, 204, 22, 0.45); border-radius: 3px;" />
              </div>
              <label style="display: flex; align-items: flex-start; gap: 8px; padding: 6px 10px; background: rgba(15, 23, 42, 0.45); border: 1px solid rgba(132, 204, 22, 0.2); border-radius: 5px; cursor: pointer;">
                <input type="checkbox" class="block-vomit-auto-drop-full" data-block-id="${b.id}" ${b.autoDropAtFullSizeOnDropHold ? "checked" : ""} style="margin-top: 2px; cursor: pointer; accent-color: #84cc16;" />
                <span style="display: flex; flex-direction: column; gap: 2px;">
                  <span style="font-size: 0.68rem; font-weight: 600; color: #a3e635;">Auto-Drop When Full Size (Hold Drop + Throw Up)</span>
                  <span style="font-size: 0.62rem; color: #64748b;">When holding the Drop button configured in Item Interaction together with Throw Up, waits until the barf ball reaches full size and automatically drops it.</span>
                </span>
              </label>
            </div>
          `;
        } else if (b.mode === "chargeAndRelease") {
          modeSpecificHtml = `
            <div>
              ${this.renderInputSlot(b.id, "chargeTrigger", b.chargeTrigger, "Charge & Release Throw Up Button")}
              <div style="font-size: 0.62rem; color: #64748b; margin-top: 3px;">
                Hold to charge trajectory/power, release to launch Throw Up.
              </div>
            </div>
          `;
        } else if (b.mode === "triggerPullForce") {
          const hasTrigger = isSlotSet(b.chargeTrigger);
          modeSpecificHtml = `
            <div style="display: flex; flex-direction: column; gap: 8px;">
              <div>
                ${this.renderInputSlot(b.id, "chargeTrigger", b.chargeTrigger, "Analog Throw Up Trigger (e.g. GamepadRT)")}
                <div style="font-size: 0.62rem; color: #64748b; margin-top: 3px;">
                  Pull trigger to scale force & trajectory height. Releasing the trigger launches Throw Up.
                </div>
              </div>
              <div style="display: flex; align-items: center; gap: 8px; margin-top: 4px; flex-wrap: wrap;">
                <span style="font-size: 0.68rem; color: #94a3b8;">Trigger Value Input / Margin:</span>
                <input type="number" step="0.05" min="0.0" max="0.5" class="block-throw-trigger-margin dev-input" data-block-id="${b.id}" value="${b.triggerMargin ?? 0.15}" style="width: 55px; font-size: 0.72rem; padding: 2px 4px; background: #0f172a; color: #fff; border: 1px solid rgba(148, 163, 184, 0.3); border-radius: 4px; text-align: center;" />
                <span style="font-size: 0.65rem; color: #64748b;">(0.0–0.5 threshold)</span>
                ${this.renderLegendToggle(b.id, "triggerPullForce", isVarVisibleInLegend(b, "triggerPullForce", hasTrigger), hasTrigger)}
              </div>
            </div>
          `;
        } else if (b.mode === "holdAndRelease") {
          modeSpecificHtml = `
            <div>
              ${this.renderInputSlot(b.id, "chargeTrigger", b.chargeTrigger, "Hold to Aim & Release Button")}
              <div style="font-size: 0.62rem; color: #64748b; margin-top: 3px;">
                Hold to preview lowest energy trajectory that reaches target without charging. Release to launch Throw Up.
              </div>
            </div>
          `;
        } else if (b.mode === "aimAndFire") {
          const arcSet = (b.arcModulation?.source || "none") !== "none";
          modeSpecificHtml = `
            <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px;">
              <div>
                ${this.renderInputSlot(b.id, "aimTrigger", b.aimTrigger, "Aim Arc Preview Button")}
              </div>
              <div>
                ${this.renderInputSlot(b.id, "fireTrigger", b.fireTrigger, "Launch / Fire Throw Up Button")}
              </div>
              <div>
                <div style="display: flex; align-items: center; justify-content: space-between; gap: 4px;">
                  <span style="font-size: 0.64rem; font-weight: 700; color: #94a3b8; text-transform: uppercase;">Arc Modulation (1D Input)</span>
                  ${this.renderLegendToggle(b.id, "arcModulation", isVarVisibleInLegend(b, "arcModulation", arcSet), arcSet)}
                </div>
                <div style="margin-top: 4px; display: flex; align-items: center; gap: 6px;">
                  <select class="block-throw-arc-source dev-select" data-block-id="${b.id}" style="font-size: 0.68rem; padding: 2px 6px; background: #0f172a; color: #fff; border: 1px solid rgba(148,163,184,0.3); border-radius: 3px;">
                    <option value="mouseDeltaY" ${b.arcModulation.source === "mouseDeltaY" ? "selected" : ""}>🖱️ Mouse Delta Y (Vertical Drag)</option>
                    <option value="mouseWheel" ${b.arcModulation.source === "mouseWheel" ? "selected" : ""}>🎡 Mouse Scroll Wheel</option>
                    <option value="none" ${b.arcModulation.source === "none" ? "selected" : ""}>🚫 None / Fixed Arc</option>
                  </select>
                </div>
              </div>
            </div>
          `;
        } else if (b.mode === "quickOptimal") {
          modeSpecificHtml = `
            <div>
              ${this.renderInputSlot(b.id, "quickTrigger", b.quickTrigger, "Instant Optimal Throw Up Button")}
              <div style="font-size: 0.62rem; color: #64748b; margin-top: 3px;">
                Launches Throw Up immediately along the most efficient flattest ballistic arc on press.
              </div>
            </div>
          `;
        } else if (b.mode === "quickWallClear") {
          modeSpecificHtml = `
            <div>
              ${this.renderInputSlot(b.id, "quickTrigger", b.quickTrigger, "Instant Wall-Clear Throw Up Button")}
              <div style="font-size: 0.62rem; color: #64748b; margin-top: 3px;">
                Instantly calculates and fires the lowest energy trajectory that clears all intervening walls.
              </div>
            </div>
          `;
        } else if (b.mode === "aimWallClear") {
          modeSpecificHtml = `
            <div>
              ${this.renderInputSlot(b.id, "aimTrigger", b.aimTrigger, "Aim Wall-Clear Button")}
              <div style="font-size: 0.62rem; color: #64748b; margin-top: 3px;">
                Hold to preview lowest energy trajectory that clears intervening walls, release to fire.
              </div>
            </div>
          `;
        }

        const isHorizontalDirMode = b.arcStrategy === "horizontalDirection";
        const isHoldAndReleaseMode = b.mode === "chargeAndRelease" || b.mode === "aimWallClear" || b.mode === "holdAndRelease" || b.mode === "triggerPullForce";
        const proximityCancelHtml = isHoldAndReleaseMode && !isHorizontalDirMode
          ? `
            <div style="margin-top: 6px; padding-top: 8px; border-top: 1px solid rgba(148, 163, 184, 0.15); display: flex; flex-wrap: wrap; align-items: center; gap: 12px;">
              <label style="display: flex; align-items: center; gap: 6px; cursor: pointer; font-size: 0.72rem; color: #e2e8f0;">
                <input type="checkbox" class="block-throw-cancel-toggle" data-block-id="${b.id}" ${b.enableProximityCancel ? "checked" : ""} style="cursor: pointer; accent-color: #38bdf8;" />
                <span>Cancel Throw Up when target pos is close to character</span>
              </label>
              ${b.enableProximityCancel
            ? `
                <div style="display: flex; align-items: center; gap: 6px;">
                  <span style="font-size: 0.68rem; color: #94a3b8;">Cancel Radius:</span>
                  <input type="number" step="0.1" min="0.2" max="10" class="block-throw-cancel-radius dev-input" data-block-id="${b.id}" value="${b.cancelRadius ?? 1.5}" style="width: 55px; font-size: 0.72rem; padding: 2px 4px; background: #0f172a; color: #fff; border: 1px solid rgba(148, 163, 184, 0.3); border-radius: 4px; text-align: center;" />
                  <span style="font-size: 0.65rem; color: #64748b;">tiles</span>
                </div>
              `
            : ""
          }
            </div>
          `
          : "";

        const cancelSlotHtml = `
          <div style="margin-top: 4px; padding-top: 8px; border-top: 1px dashed rgba(148, 163, 184, 0.2);">
            ${this.renderInputSlot(b.id, "cancelTrigger", b.cancelTrigger, "Cancel Trajectory Button (Optional)")}
            <div style="font-size: 0.62rem; color: #64748b; margin-top: 3px;">
              Press while aiming or charging Throw Up to immediately cancel the trajectory preview without firing.
            </div>
          </div>
        `;

        const arcAndSizeHtml = `
          <div style="display: flex; flex-direction: column; gap: 8px; padding: 8px 10px; background: rgba(15, 23, 42, 0.55); border: 1px solid rgba(132, 204, 22, 0.25); border-radius: 5px;">
            <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;">
              <span style="font-size: 0.68rem; font-weight: 700; color: #a3e635;">Arc / Launch Strategy:</span>
              <select class="block-vomit-arc-strategy dev-select" data-block-id="${b.id}" style="font-size: 0.70rem; padding: 3px 8px; background: #0f172a; color: #fff; border: 1px solid rgba(132, 204, 22, 0.4); border-radius: 4px;">
                <option value="lowestEnergy" ${b.arcStrategy !== "shortestFastest" && b.arcStrategy !== "horizontalDirection" ? "selected" : ""}>🪶 Lowest Energy Clear Arc (2D Target)</option>
                <option value="shortestFastest" ${b.arcStrategy === "shortestFastest" ? "selected" : ""}>💥 Shortest / Hardest Clear Arc (2D Target)</option>
                <option value="horizontalDirection" ${b.arcStrategy === "horizontalDirection" ? "selected" : ""}>➡️ Perfectly Horizontal (Direction Only — No 2D Target)</option>
              </select>
            </div>
            ${isHorizontalDirMode ? `
              <div style="font-size: 0.62rem; color: #94a3b8; line-height: 1.35;">
                Shoots strictly horizontally (vz = 0) in your aimed direction at max affordable speed — ignores 2D target distance and uses direct stick heading on controller.
              </div>
            ` : ""}
            <div style="display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; padding-top: 6px; border-top: 1px dashed rgba(148, 163, 184, 0.2);">
              <label style="display: inline-flex; align-items: center; gap: 6px; font-size: 0.70rem; color: #e2e8f0; cursor: pointer;">
                <input type="checkbox" class="block-vomit-charge-size" data-block-id="${b.id}" ${b.chargeBallSize ? "checked" : ""} />
                <span>Simultaneous Barf Size / Mass Charge (Hold Fire/Charge to Grow)</span>
              </label>
              <div style="display: inline-flex; align-items: center; gap: 6px; opacity: ${b.chargeBallSize ? "1" : "0.45"};">
                <span style="font-size: 0.66rem; font-weight: 600; color: #cbd5e1;">Size Charge Speed (J/s):</span>
                <input type="number" class="block-vomit-size-rate" data-block-id="${b.id}" min="100" max="50000" step="250" value="${Math.round(b.sizeChargeRate ?? 4500)}" ${b.chargeBallSize ? "" : "disabled"} style="width: 72px; font-size: 0.70rem; padding: 2px 6px; background: #0f172a; color: #fff; border: 1px solid rgba(132, 204, 22, 0.45); border-radius: 3px;" />
              </div>
            </div>
          </div>
        `;

        const isDepositMode = b.mode === "depositInMouth";
        return `
          <div style="display: flex; flex-direction: column; gap: 10px;">
            <div style="display: flex; align-items: center; gap: 8px;">
              <span style="font-size: 0.68rem; font-weight: 700; color: #38bdf8;">Throw Up Style:</span>
              <select class="block-throw-mode dev-select" data-block-id="${b.id}" style="font-size: 0.72rem; padding: 3px 8px; background: #0f172a; color: #fff; border: 1px solid rgba(56,189,248,0.4); border-radius: 4px;">
                <option value="depositInMouth" ${b.mode === "depositInMouth" ? "selected" : ""}>🤮 Deposit in Mouth (Hold to Create & Grow Barf Ball)</option>
                <option value="holdAndRelease" ${b.mode === "holdAndRelease" ? "selected" : ""}>⚾ Hold & Release (Static Lowest Energy Arc)</option>
                <option value="chargeAndRelease" ${b.mode === "chargeAndRelease" ? "selected" : ""}>⚾ Charge and Release (Bow style)</option>
                <option value="triggerPullForce" ${b.mode === "triggerPullForce" ? "selected" : ""}>🎮 Analog Trigger Pull Force (Scale Force with Trigger, Release to Fire)</option>
                <option value="aimAndFire" ${b.mode === "aimAndFire" ? "selected" : ""}>🎯 Aim & Fire (Preview button + Launch/Charge button)</option>
                <option value="quickOptimal" ${b.mode === "quickOptimal" ? "selected" : ""}>⚡ Most Efficient (Quick Optimal Arc)</option>
                <option value="quickWallClear" ${b.mode === "quickWallClear" ? "selected" : ""}>🧱 Quick Wall-Clear (Lowest Energy No Wall Collision)</option>
                <option value="aimWallClear" ${b.mode === "aimWallClear" ? "selected" : ""}>⚾ Aim Wall-Clear (Aim Lowest Energy, Release to Fire)</option>
              </select>
            </div>
            ${isDepositMode ? "" : arcAndSizeHtml}
            ${modeSpecificHtml}
            ${isDepositMode ? "" : cancelSlotHtml}
            ${isDepositMode ? "" : proximityCancelHtml}
            ${isDepositMode ? "" : this.renderControllerAimSettings(b.id, "aimInputModeOverride", b.aimInputModeOverride, "cursorPresetId", b.cursorPresetId, "rawVectorPresetId", b.rawVectorPresetId, "Controller Throw Up Aim Mode")}
          </div>
        `;
      }

      case "laser": {
        const b = block as LaserControlBlock;
        b.aimTrigger = b.aimTrigger || { code: "MouseRight", gateButtons: ["AltLeft"] };
        b.fireTrigger = b.fireTrigger || { code: "MouseLeft" };
        b.powerLevel = b.powerLevel || { source: "mouseWheel", sensitivity: 1.0 };
        b.lockAimDirectionWhileAiming = b.lockAimDirectionWhileAiming !== false;
        const isMouseLaserAim = this.activeTab !== "gamepad" && b.aimMode !== "rawDirection";
        const isPowerSet = (b.powerLevel?.source || "none") !== "none";
        return `
          <div style="display: flex; flex-direction: column; gap: 10px;">
            <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; align-items: start;">
              <div>
                ${this.renderInputSlot(b.id, "aimTrigger", b.aimTrigger, "Aim Feature Trigger")}
                <div style="margin-top: 4px; display: flex; flex-direction: column; gap: 2px;">
                  <div style="display: flex; align-items: center; justify-content: space-between; gap: 4px;">
                    <span style="font-size: 0.62rem; color: #94a3b8;">Aim Method (2D Input):</span>
                    ${this.activeTab !== "gamepad" ? this.renderLegendToggle(b.id, "mouseAim", isVarVisibleInLegend(b, "mouseAim", isMouseLaserAim), isMouseLaserAim) : ""}
                  </div>
                  <select class="block-laser-aim-mode dev-select" data-block-id="${b.id}" style="font-size: 0.68rem; padding: 2px 6px; background: #0f172a; color: #fff; border: 1px solid rgba(148,163,184,0.3); border-radius: 3px;">
                    <option value="mouseWorldPos" ${b.aimMode !== "rawDirection" && b.aimMode !== "mouseScreenPos" ? "selected" : ""}>🌐 Game Cursor (Mouse World Pos)</option>
                    <option value="mouseScreenPos" ${b.aimMode === "mouseScreenPos" ? "selected" : ""}>🖥️ Screen Coordinates</option>
                    <option value="rawDirection" ${b.aimMode === "rawDirection" ? "selected" : ""}>🧭 Raw Direction Heading</option>
                  </select>
                </div>
              </div>
              <div>
                ${this.renderInputSlot(b.id, "fireTrigger", b.fireTrigger, "Fire Laser Trigger")}
                <div style="margin-top: 4px;">
                  <label style="display: flex; align-items: center; gap: 4px; font-size: 0.64rem; color: #94a3b8; cursor: pointer;">
                    <input type="checkbox" class="block-laser-autofire" data-block-id="${b.id}" ${b.fireTrigger.autoFireWhenAiming ? "checked" : ""} />
                    <span>Auto-fire continuously while aiming</span>
                  </label>
                </div>
              </div>
              <div>
                <div style="display: flex; align-items: center; justify-content: space-between; gap: 4px;">
                  <span style="font-size: 0.64rem; font-weight: 700; color: #94a3b8; text-transform: uppercase;">Power Level (1D Input)</span>
                  ${this.renderLegendToggle(b.id, "powerLevel", isVarVisibleInLegend(b, "powerLevel", isPowerSet), isPowerSet)}
                </div>
                <div style="margin-top: 4px; display: flex; align-items: center; gap: 6px;">
                  <select class="block-laser-power-source dev-select" data-block-id="${b.id}" style="font-size: 0.68rem; padding: 2px 6px; background: #0f172a; color: #fff; border: 1px solid rgba(148,163,184,0.3); border-radius: 3px;">
                    <option value="mouseWheel" ${b.powerLevel.source === "mouseWheel" ? "selected" : ""}>🎡 Mouse Scroll Wheel</option>
                    <option value="mouseDeltaY" ${b.powerLevel.source === "mouseDeltaY" ? "selected" : ""}>🖱️ Mouse Delta Y (Vertical Drag)</option>
                    <option value="none" ${b.powerLevel.source === "none" ? "selected" : ""}>🚫 None / Fixed Power</option>
                  </select>
                  ${b.powerLevel.source !== "none" ? `
                    <button class="btn-block-laser-power-clear" data-block-id="${b.id}" type="button" style="font-size: 0.62rem; color: #ef4444; background: transparent; border: none; cursor: pointer; padding: 0 3px;" title="Disable power level modulation">✕</button>
                  ` : ""}
                </div>
              </div>
            </div>
            ${this.activeTab === "gamepad" ? `
              <div style="padding-top: 6px; border-top: 1px dashed rgba(148, 163, 184, 0.2);">
                <label style="display: flex; align-items: center; gap: 6px; font-size: 0.64rem; color: #cbd5e1; cursor: pointer; user-select: none;">
                  <input type="checkbox" class="block-laser-lock-aim-dir" data-block-id="${b.id}" ${b.lockAimDirectionWhileAiming !== false ? "checked" : ""} style="cursor: pointer; width: 13px; height: 13px; accent-color: #38bdf8;" />
                  <span>Keep last Right Stick laser aim direction when stick is released (until Aim button is released)</span>
                </label>
              </div>
            ` : ""}
            ${this.renderControllerAimSettings(b.id, "aimInputModeOverride", b.aimInputModeOverride, "cursorPresetId", b.cursorPresetId, "rawVectorPresetId", b.rawVectorPresetId, "Controller Laser Aim Mode")}
          </div>
        `;
      }

      case "throw": {
        const b = block as ThrowControlBlock;
        const isGp = this.activeTab === "gamepad";
        b.mode = b.mode || "chargeAndRelease";
        b.throwStyleToggleTrigger = b.throwStyleToggleTrigger || { code: null, requireCleanPress: true };
        b.defaultThrowStyle = b.defaultThrowStyle || "precise";
        b.powerThrowMode = b.powerThrowMode || "maxForce";
        b.powerThrowChargeSpeed = b.powerThrowChargeSpeed ?? 150;
        b.chargeTrigger = b.chargeTrigger || { code: "MouseLeft" };
        b.aimTrigger = b.aimTrigger || { code: "MouseRight" };
        b.fireTrigger = b.fireTrigger || { code: "MouseLeft" };
        b.quickTrigger = b.quickTrigger || { code: "MouseLeft" };
        b.cancelTrigger = b.cancelTrigger || { code: null, requireCleanPress: true };
        b.throwOverrideTrigger = b.throwOverrideTrigger || { code: isGp ? null : "KeyR", requireCleanPress: false };
        b.arcModulation = b.arcModulation || { source: "mouseDeltaY", autoCursorLock: true, sensitivity: 0.005 };
        b.enableProximityCancel = Boolean(b.enableProximityCancel);
        b.cancelRadius = b.cancelRadius ?? 1.5;
        b.triggerMargin = b.triggerMargin ?? 0.15;
        b.lockAimDirectionWhileAiming = b.lockAimDirectionWhileAiming !== false;

        let modeSpecificHtml = "";
        if (b.mode === "chargeAndRelease") {
          modeSpecificHtml = `
            <div>
              ${this.renderInputSlot(b.id, "chargeTrigger", b.chargeTrigger, "Charge & Release Throw Button")}
              <div style="font-size: 0.62rem; color: #64748b; margin-top: 3px;">
                Hold to charge trajectory/power, release to throw.
              </div>
            </div>
          `;
        } else if (b.mode === "triggerPullForce") {
          const hasTrigger = isSlotSet(b.chargeTrigger);
          modeSpecificHtml = `
            <div style="display: flex; flex-direction: column; gap: 8px;">
              <div>
                ${this.renderInputSlot(b.id, "chargeTrigger", b.chargeTrigger, "Analog Throw Trigger (e.g. GamepadRT)")}
                <div style="font-size: 0.62rem; color: #64748b; margin-top: 3px;">
                  Pull trigger to scale throw force & trajectory height. Releasing the trigger fires the throw.
                </div>
              </div>
              <div style="display: flex; align-items: center; gap: 8px; margin-top: 4px; flex-wrap: wrap;">
                <span style="font-size: 0.68rem; color: #94a3b8;">Trigger Value Input / Margin:</span>
                <input type="number" step="0.05" min="0.0" max="0.5" class="block-throw-trigger-margin dev-input" data-block-id="${b.id}" value="${b.triggerMargin ?? 0.15}" style="width: 55px; font-size: 0.72rem; padding: 2px 4px; background: #0f172a; color: #fff; border: 1px solid rgba(148, 163, 184, 0.3); border-radius: 4px; text-align: center;" />
                <span style="font-size: 0.65rem; color: #64748b;">(0.0–0.5 threshold)</span>
                ${this.renderLegendToggle(b.id, "triggerPullForce", isVarVisibleInLegend(b, "triggerPullForce", hasTrigger), hasTrigger)}
              </div>
            </div>
          `;
        } else if (b.mode === "holdAndRelease") {
          modeSpecificHtml = `
            <div>
              ${this.renderInputSlot(b.id, "chargeTrigger", b.chargeTrigger, "Hold to Aim & Release Button")}
              <div style="font-size: 0.62rem; color: #64748b; margin-top: 3px;">
                Hold to preview lowest energy trajectory that reaches target without charging. Release to throw.
              </div>
            </div>
          `;
        } else if (b.mode === "aimAndFire") {
          const arcSet = (b.arcModulation?.source || "none") !== "none";
          modeSpecificHtml = `
            <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px;">
              <div>
                ${this.renderInputSlot(b.id, "aimTrigger", b.aimTrigger, "Aim Arc Preview Button")}
              </div>
              <div>
                ${this.renderInputSlot(b.id, "fireTrigger", b.fireTrigger, "Launch / Fire Throw Button")}
              </div>
              <div>
                <div style="display: flex; align-items: center; justify-content: space-between; gap: 4px;">
                  <span style="font-size: 0.64rem; font-weight: 700; color: #94a3b8; text-transform: uppercase;">Arc Modulation (1D Input)</span>
                  ${this.renderLegendToggle(b.id, "arcModulation", isVarVisibleInLegend(b, "arcModulation", arcSet), arcSet)}
                </div>
                <div style="margin-top: 4px; display: flex; align-items: center; gap: 6px;">
                  <select class="block-throw-arc-source dev-select" data-block-id="${b.id}" style="font-size: 0.68rem; padding: 2px 6px; background: #0f172a; color: #fff; border: 1px solid rgba(148,163,184,0.3); border-radius: 3px;">
                    <option value="mouseDeltaY" ${b.arcModulation.source === "mouseDeltaY" ? "selected" : ""}>🖱️ Mouse Delta Y (Vertical Drag)</option>
                    <option value="mouseWheel" ${b.arcModulation.source === "mouseWheel" ? "selected" : ""}>🎡 Mouse Scroll Wheel</option>
                    <option value="none" ${b.arcModulation.source === "none" ? "selected" : ""}>🚫 None / Fixed Arc</option>
                  </select>
                </div>
              </div>
            </div>
          `;
        } else if (b.mode === "quickOptimal") {
          modeSpecificHtml = `
            <div>
              ${this.renderInputSlot(b.id, "quickTrigger", b.quickTrigger, "Instant Optimal Throw Button")}
              <div style="font-size: 0.62rem; color: #64748b; margin-top: 3px;">
                Throws the item immediately along the most efficient flattest ballistic arc on press.
              </div>
            </div>
          `;
        } else if (b.mode === "quickWallClear") {
          modeSpecificHtml = `
            <div>
              ${this.renderInputSlot(b.id, "quickTrigger", b.quickTrigger, "Instant Wall-Clear Throw Button")}
              <div style="font-size: 0.62rem; color: #64748b; margin-top: 3px;">
                Instantly calculates and fires the lowest energy trajectory that clears all intervening walls.
              </div>
            </div>
          `;
        } else if (b.mode === "aimWallClear") {
          modeSpecificHtml = `
            <div>
              ${this.renderInputSlot(b.id, "aimTrigger", b.aimTrigger, "Aim Wall-Clear Button")}
              <div style="font-size: 0.62rem; color: #64748b; margin-top: 3px;">
                Hold to preview lowest energy trajectory that clears intervening walls, release to fire.
              </div>
            </div>
          `;
        }

        const isHoldAndReleaseMode = b.mode === "chargeAndRelease" || b.mode === "aimWallClear" || b.mode === "holdAndRelease" || b.mode === "triggerPullForce";
        const proximityCancelHtml = isHoldAndReleaseMode
          ? `
            <div style="margin-top: 6px; padding-top: 8px; border-top: 1px solid rgba(148, 163, 184, 0.15); display: flex; flex-wrap: wrap; align-items: center; gap: 12px;">
              <label style="display: flex; align-items: center; gap: 6px; cursor: pointer; font-size: 0.72rem; color: #e2e8f0;">
                <input type="checkbox" class="block-throw-cancel-toggle" data-block-id="${b.id}" ${b.enableProximityCancel ? "checked" : ""} style="cursor: pointer; accent-color: #38bdf8;" />
                <span>Cancel throw when target pos is close to character</span>
              </label>
              ${b.enableProximityCancel
            ? `
                <div style="display: flex; align-items: center; gap: 6px;">
                  <span style="font-size: 0.68rem; color: #94a3b8;">Cancel Radius:</span>
                  <input type="number" step="0.1" min="0.2" max="10" class="block-throw-cancel-radius dev-input" data-block-id="${b.id}" value="${b.cancelRadius ?? 1.5}" style="width: 55px; font-size: 0.72rem; padding: 2px 4px; background: #0f172a; color: #fff; border: 1px solid rgba(148, 163, 184, 0.3); border-radius: 4px; text-align: center;" />
                  <span style="font-size: 0.65rem; color: #64748b;">tiles</span>
                </div>
              `
            : ""
          }
            </div>
          `
          : "";

        const cancelSlotHtml = `
          <div style="margin-top: 4px; padding-top: 8px; border-top: 1px dashed rgba(148, 163, 184, 0.2);">
            ${this.renderInputSlot(b.id, "cancelTrigger", b.cancelTrigger, "Cancel Trajectory Button (Optional)")}
            <div style="font-size: 0.62rem; color: #64748b; margin-top: 3px;">
              Press while aiming or charging a throw to immediately cancel the trajectory preview without firing.
            </div>
          </div>
          <div style="margin-top: 4px; padding-top: 8px; border-top: 1px dashed rgba(148, 163, 184, 0.2);">
            ${this.renderInputSlot(b.id, "throwOverrideTrigger", b.throwOverrideTrigger, "Throw Weapon Override Button (Optional)")}
            <div style="font-size: 0.62rem; color: #64748b; margin-top: 3px;">
              When holding a gun/weapon, hold this button to throw the weapon instead of firing it.
            </div>
            <label style="display: flex; align-items: center; gap: 6px; margin-top: 6px; font-size: 0.68rem; color: #cbd5e1; cursor: pointer;">
              <input type="checkbox" class="block-throw-latch-override" data-block-id="${b.id}" ${b.latchThrowOverride ? "checked" : ""} />
              <span>Latch Throw Override (Hold + Throw, then release modifier to keep aiming until Throw is released)</span>
            </label>
          </div>
        `;

        const isPowerChargeMode = b.powerThrowMode === "chargeToMax";
        const throwStyleHtml = `
          <div style="display: flex; flex-direction: column; gap: 8px; padding: 8px 10px; background: rgba(15, 23, 42, 0.55); border: 1px solid rgba(249, 115, 22, 0.35); border-radius: 5px;">
            <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;">
              <span style="font-size: 0.68rem; font-weight: 700; color: #fb923c;">⚡ Power vs. 🎯 Precise Throw Toggle</span>
              <div style="display: inline-flex; align-items: center; gap: 6px;">
                <span style="font-size: 0.64rem; color: #94a3b8;">Default:</span>
                <select class="block-throw-default-style dev-select" data-block-id="${b.id}" style="font-size: 0.68rem; padding: 2px 6px; background: #0f172a; color: #fff; border: 1px solid rgba(249, 115, 22, 0.4); border-radius: 4px;">
                  <option value="precise" ${b.defaultThrowStyle !== "power" ? "selected" : ""}>🎯 Precise Throw</option>
                  <option value="power" ${b.defaultThrowStyle === "power" ? "selected" : ""}>⚡ Power Throw</option>
                </select>
              </div>
            </div>
            <div>
              ${this.renderInputSlot(b.id, "throwStyleToggleTrigger", b.throwStyleToggleTrigger, "Toggle Power / Precise Throw Button")}
              <div style="font-size: 0.60rem; color: #64748b; margin-top: 2px;">
                Press to switch between Precise Throw (targeted lob with all options below) and Power Throw (horizontal fastball with full post-ground trajectory).
              </div>
            </div>
            <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; padding-top: 6px; border-top: 1px dashed rgba(148, 163, 184, 0.2);">
              <div style="display: inline-flex; align-items: center; gap: 6px;">
                <span style="font-size: 0.66rem; font-weight: 700; color: #fdba74;">Power Throw Mode:</span>
                <select class="block-throw-power-mode dev-select" data-block-id="${b.id}" style="font-size: 0.68rem; padding: 2px 6px; background: #0f172a; color: #fff; border: 1px solid rgba(249, 115, 22, 0.45); border-radius: 4px;">
                  <option value="maxForce" ${!isPowerChargeMode ? "selected" : ""}>⚡ Max Force</option>
                  <option value="chargeToMax" ${isPowerChargeMode ? "selected" : ""}>🔋 Charge Up to Max Force</option>
                </select>
              </div>
              <div style="display: inline-flex; align-items: center; gap: 6px; opacity: ${isPowerChargeMode ? "1" : "0.45"};">
                <span style="font-size: 0.65rem; color: #cbd5e1;">Charge Speed (%/s):</span>
                <input type="number" class="block-throw-power-charge-speed" data-block-id="${b.id}" min="10" max="1000" step="10" value="${Math.round(b.powerThrowChargeSpeed ?? 150)}" ${isPowerChargeMode ? "" : "disabled"} style="width: 64px; font-size: 0.70rem; padding: 2px 6px; background: #0f172a; color: #fff; border: 1px solid rgba(249, 115, 22, 0.45); border-radius: 3px;" />
              </div>
            </div>
            ${this.renderControllerAimSettings(b.id, "powerThrowAimInputModeOverride", b.powerThrowAimInputModeOverride, "powerThrowCursorPresetId", b.powerThrowCursorPresetId, "powerThrowRawVectorPresetId", b.powerThrowRawVectorPresetId, "Power Throw Aim Mode")}
          </div>
        `;

        return `
          <div style="display: flex; flex-direction: column; gap: 10px;">
            ${throwStyleHtml}
            <div style="display: flex; align-items: center; gap: 8px;">
              <span style="font-size: 0.68rem; font-weight: 700; color: #38bdf8;">Precise Throw Style:</span>
              <select class="block-throw-mode dev-select" data-block-id="${b.id}" style="font-size: 0.72rem; padding: 3px 8px; background: #0f172a; color: #fff; border: 1px solid rgba(56,189,248,0.4); border-radius: 4px;">
                <option value="chargeAndRelease" ${b.mode === "chargeAndRelease" ? "selected" : ""}>⚾ Charge and Release (Bow style)</option>
                <option value="triggerPullForce" ${b.mode === "triggerPullForce" ? "selected" : ""}>🎮 Analog Trigger Pull Force (Scale Force with Trigger, Release to Fire)</option>
                <option value="holdAndRelease" ${b.mode === "holdAndRelease" ? "selected" : ""}>⚾ Hold & Release (Static Lowest Energy Arc)</option>
                <option value="aimAndFire" ${b.mode === "aimAndFire" ? "selected" : ""}>🎯 Aim & Fire (Preview button + Launch button)</option>
                <option value="quickOptimal" ${b.mode === "quickOptimal" ? "selected" : ""}>⚡ Most Efficient (Quick Optimal Arc)</option>
                <option value="quickWallClear" ${b.mode === "quickWallClear" ? "selected" : ""}>🧱 Quick Wall-Clear (Lowest Energy No Wall Collision)</option>
                <option value="aimWallClear" ${b.mode === "aimWallClear" ? "selected" : ""}>⚾ Aim Wall-Clear (Aim Lowest Energy, Release to Fire)</option>
              </select>
            </div>
            ${modeSpecificHtml}
            ${cancelSlotHtml}
            ${proximityCancelHtml}
            ${isGp ? `
              <div style="display: flex; flex-direction: column; gap: 4px; padding-top: 6px; border-top: 1px dashed rgba(148, 163, 184, 0.18);">
                <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                  <span style="font-size: 0.64rem; font-weight: 700; color: #c084fc; text-transform: uppercase;">Controller Raw-Vector Throw Arbiter:</span>
                  <select class="block-throw-raw-release-trigger dev-select" data-block-id="${b.id}" style="font-size: 0.68rem; padding: 2px 6px; background: #0f172a; color: #e2e8f0; border: 1px solid rgba(168,85,247,0.4); border-radius: 3px;">
                    <option value="throwButton" ${b.rawVectorReleaseTrigger !== "stickRelease" ? "selected" : ""}>🎮 Throw Button (Release throw button to launch)</option>
                    <option value="stickRelease" ${b.rawVectorReleaseTrigger === "stickRelease" ? "selected" : ""}>🕹️ Aim Stick Release (Throw button stages aim; push &amp; release stick to launch)</option>
                  </select>
                  ${this.renderLegendToggle(b.id, "rawVectorStickRelease", isVarVisibleInLegend(b, "rawVectorStickRelease", b.rawVectorReleaseTrigger === "stickRelease"), b.rawVectorReleaseTrigger === "stickRelease")}
                </div>
                <div style="font-size: 0.58rem; color: #64748b; line-height: 1.3;">
                  Raw Vector mode only. In Aim Stick Release mode, holding the throw button stages aim, releasing the aim stick throws to where you aimed, and releasing the throw button first cancels.
                </div>
                <label style="display: flex; align-items: center; gap: 6px; margin-top: 4px; font-size: 0.64rem; color: #cbd5e1; cursor: pointer; user-select: none;">
                  <input type="checkbox" class="block-throw-lock-aim-dir" data-block-id="${b.id}" ${b.lockAimDirectionWhileAiming !== false ? "checked" : ""} style="cursor: pointer; width: 13px; height: 13px; accent-color: #38bdf8;" />
                  <span>Keep last Right Stick throw / shove aim direction once stick is pushed (stop following movement until released)</span>
                </label>
              </div>
            ` : ""}
            ${this.renderControllerAimSettings(b.id, "aimInputModeOverride", b.aimInputModeOverride, "cursorPresetId", b.cursorPresetId, "rawVectorPresetId", b.rawVectorPresetId, "Precise Throw Aim Mode")}
            ${this.renderControllerAimSettings(b.id, "shoveAimInputModeOverride", b.shoveAimInputModeOverride, "shoveCursorPresetId", b.shoveCursorPresetId, "shoveRawVectorPresetId", b.shoveRawVectorPresetId, "Shove (Heavy Object) Aim Mode")}
          </div>
        `;
      }
      case "itemInteraction": {
        const b = block as ItemInteractionControlBlock;
        const isGp = this.activeTab === "gamepad";
        b.pickup = b.pickup || { code: isGp ? "GamepadX" : "MouseLeft" };
        b.drop = b.drop || { code: isGp ? "GamepadY" : "KeyQ" };
        b.swap = b.swap || { code: isGp ? "GamepadB" : "KeyF" };
        if ((!b.consume || !b.consume.code) && b.pickupAndConsume?.code) {
          b.consume = { ...b.pickupAndConsume, requireCleanPress: false, mode: b.consumeMode || "toggle" };
        }
        delete b.pickupAndConsume;
        b.consume = b.consume || { code: isGp ? "GamepadRB" : "KeyE" };
        b.consumeMode = b.consumeMode || (b.consume as any)?.mode || "toggle";
        b.consumeHoldContinue = b.consumeHoldContinue ?? true;
        b.consumeHoldThresholdMs = Math.max(40, Math.min(1500, Number(b.consumeHoldThresholdMs ?? 220) || 220));
        b.consumeChainPickupOnHold = b.consumeChainPickupOnHold ?? true;
        b.consumeToggleStopWhenFull = b.consumeToggleStopWhenFull ?? true;
        b.swapRequiresHolding = Boolean(b.swapRequiresHolding);
        b.triggerPickupWhenEmptyHanded = b.triggerPickupWhenEmptyHanded ?? true;
        b.pickupAndConsumeWhenEmpty = b.pickupAndConsumeWhenEmpty ?? true;
        b.lockGunAimDirectionWhileFiring = b.lockGunAimDirectionWhileFiring !== false;

        const effectiveConsumeUiMode =
          b.consumeMode === "hold"
            ? "hold"
            : (b.consumeHoldContinue === false ? "toggle" : "tapToggleHold");

        return `
          <div style="display: flex; flex-direction: column; gap: 10px;">
            <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 12px; align-items: start;">
              <div>
                ${this.renderInputSlot(b.id, "pickup", b.pickup, "Pick Up Ground Item")}
              </div>
              <div>
                ${this.renderInputSlot(b.id, "drop", b.drop, "Drop Held Item")}
              </div>
              <div>
                ${this.renderInputSlot(b.id, "swap", b.swap, "Swap Ground/Held Item")}
              </div>
              <div>
                ${this.renderInputSlot(b.id, "consume", b.consume, "Eat / Consume Item")}
                <div style="margin-top: 4px; display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
                  <span style="font-size: 0.62rem; color: #94a3b8;">Mode:</span>
                  <select class="block-consume-mode dev-select" data-block-id="${b.id}" style="font-size: 0.68rem; padding: 2px 6px; background: #0f172a; color: #fff; border: 1px solid rgba(148,163,184,0.3); border-radius: 3px;">
                    <option value="tapToggleHold" ${effectiveConsumeUiMode === "tapToggleHold" ? "selected" : ""}>Tap Toggle + Hold</option>
                    <option value="toggle" ${effectiveConsumeUiMode === "toggle" ? "selected" : ""}>Pure Toggle</option>
                    <option value="hold" ${effectiveConsumeUiMode === "hold" ? "selected" : ""}>Pure Hold</option>
                  </select>
                </div>
              </div>
              <div>
                ${this.renderInputSlot(b.id, "fireWeapon", b.fireWeapon, "Fire Weapon / Shoot Gun")}
              </div>
              <div>
                ${this.renderInputSlot(b.id, "additionalPickup", b.additionalPickup, "Additional Empty-Handed Pickup (Optional)")}
              </div>
            </div>
            
            <!-- Eat / Consume Behavior Settings -->
            <div style="display: flex; flex-direction: column; gap: 8px; padding: 8px 10px; background: rgba(15, 23, 42, 0.45); border: 1px solid rgba(148,163,184,0.18); border-radius: 5px; font-size: 0.68rem; color: #cbd5e1;">
              <div style="display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px;">
                <span style="font-size: 0.64rem; font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em; color: #38bdf8;">Eat / Consume Behavior</span>
                ${effectiveConsumeUiMode === "tapToggleHold" ? `
                  <label style="display: flex; align-items: center; gap: 6px; font-size: 0.66rem; color: #94a3b8;">
                    <span>Tap vs. Hold Threshold (ms):</span>
                    <input type="number" class="block-item-consume-hold-ms" data-block-id="${b.id}" value="${b.consumeHoldThresholdMs}" min="40" max="1500" step="10" style="width: 64px; font-size: 0.68rem; padding: 2px 5px; background: #0f172a; color: #fff; border: 1px solid rgba(148,163,184,0.3); border-radius: 3px;" />
                  </label>
                ` : ""}
              </div>
              <div style="font-size: 0.60rem; color: #64748b; line-height: 1.35;">
                ${effectiveConsumeUiMode === "tapToggleHold"
            ? "Quick tap (< threshold) toggles eating on or off. Starting a hold never stops eating; holding past the threshold continues eating and stops when released."
            : effectiveConsumeUiMode === "toggle"
              ? "Pure Toggle: press to start or stop eating; holding or releasing never interrupts eating."
              : "Pure Hold: eats only while holding the Eat button and stops immediately on release."}
              </div>
              <div style="display: flex; flex-wrap: wrap; gap: 12px 18px; color: #94a3b8;">
                <label style="display: flex; align-items: center; gap: 5px; cursor: pointer;">
                  <input type="checkbox" class="block-item-pickup-and-consume" data-block-id="${b.id}" ${b.pickupAndConsumeWhenEmpty ? "checked" : ""} />
                  <span>Allow Eat press to pick up &amp; eat in-reach food when empty-handed</span>
                </label>
                <label style="display: flex; align-items: center; gap: 5px; cursor: pointer;">
                  <input type="checkbox" class="block-item-pickup-and-consume-swap" data-block-id="${b.id}" ${b.pickupAndConsumeSwapNonFood ? "checked" : ""} />
                  <span>Allow Eat press to swap &amp; drop held non-food item for in-reach food</span>
                </label>
                ${effectiveConsumeUiMode !== "toggle" ? `
                  <label style="display: flex; align-items: center; gap: 5px; cursor: pointer;">
                    <input type="checkbox" class="block-item-consume-chain-hold" data-block-id="${b.id}" ${b.consumeChainPickupOnHold ? "checked" : ""} />
                    <span>While holding Eat, pick up &amp; eat the next selected food automatically</span>
                  </label>
                ` : ""}
                ${effectiveConsumeUiMode !== "hold" ? `
                  <label style="display: flex; align-items: center; gap: 5px; cursor: pointer;">
                    <input type="checkbox" class="block-item-consume-stop-when-full" data-block-id="${b.id}" ${b.consumeToggleStopWhenFull ? "checked" : ""} />
                    <span>Toggle-eat pauses when full &amp; resumes if energy drops (holding Eat still eats while full)</span>
                  </label>
                ` : ""}
              </div>
            </div>

            <!-- Swap Options -->
            <div style="display: flex; flex-wrap: wrap; gap: 16px; padding-top: 4px; border-top: 1px dashed rgba(148,163,184,0.2); font-size: 0.68rem; color: #94a3b8;">
              <label style="display: flex; align-items: center; gap: 5px; cursor: pointer;">
                <input type="checkbox" class="block-item-swap-requires-holding" data-block-id="${b.id}" ${b.swapRequiresHolding ? "checked" : ""} />
                <span>Swap requires already holding an item (strict swap)</span>
              </label>
              <label style="display: flex; align-items: center; gap: 5px; cursor: pointer;">
                <input type="checkbox" class="block-item-trigger-pickup-empty" data-block-id="${b.id}" ${b.triggerPickupWhenEmptyHanded ? "checked" : ""} />
                <span>Swap button triggers pickup when empty-handed</span>
              </label>
            </div>
            ${this.renderControllerAimSettings(
                b.id,
                "aimInputModeOverride",
                b.aimInputModeOverride,
                "cursorPresetId",
                b.cursorPresetId,
                "rawVectorPresetId",
                b.rawVectorPresetId,
                "Item Selection Input Mode"
              )}
            ${isGp ? `
              <div style="padding-top: 6px; border-top: 1px dashed rgba(148, 163, 184, 0.2);">
                <label style="display: flex; align-items: center; gap: 6px; font-size: 0.64rem; color: #cbd5e1; cursor: pointer; user-select: none;">
                  <input type="checkbox" class="block-gun-lock-aim-dir" data-block-id="${b.id}" ${b.lockGunAimDirectionWhileFiring !== false ? "checked" : ""} style="cursor: pointer; width: 13px; height: 13px; accent-color: #38bdf8;" />
                  <span>Keep last Right Stick gun aim direction while firing once stick is pushed (stop following movement until Fire is released)</span>
                </label>
              </div>
            ` : ""}
            ${this.renderControllerAimSettings(
                b.id,
                "gunAimInputModeOverride",
                b.gunAimInputModeOverride,
                "gunCursorPresetId",
                b.gunCursorPresetId,
                "gunRawVectorPresetId",
                b.gunRawVectorPresetId,
                "Gun / Weapon Aiming Mode"
              )}
          </div>
        `;
      }

      case "facing": {
        const b = block as FacingControlBlock;
        b.mode = b.mode || "mouseWorldPos";
        const isMouseFacing = this.activeTab !== "gamepad" && b.mode === "mouseWorldPos";
        return `
          <div style="display: flex; flex-direction: column; gap: 6px;">
            <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap;">
              <span style="font-size: 0.68rem; font-weight: 700; color: #94a3b8; text-transform: uppercase;">Heading / Facing Direction:</span>
              <select class="block-facing-mode dev-select" data-block-id="${b.id}" style="font-size: 0.72rem; padding: 2px 8px; background: #0f172a; color: #fff; border: 1px solid rgba(148,163,184,0.3); border-radius: 4px;">
                <option value="mouseWorldPos" ${b.mode === "mouseWorldPos" ? "selected" : ""}>🎯 Face Mouse Cursor / Reticle</option>
                <option value="fromMovement" ${b.mode === "fromMovement" ? "selected" : ""}>🏃 Face Movement Vector Direction</option>
              </select>
              ${this.activeTab !== "gamepad" ? this.renderLegendToggle(b.id, "mouseAim", isVarVisibleInLegend(b, "mouseAim", isMouseFacing), isMouseFacing) : ""}
            </div>
            ${this.activeTab === "gamepad" ? `
              <div style="font-size: 0.60rem; color: #64748b; line-height: 1.3;">
                When a Game Cursor block is active: "Face Mouse Cursor / Reticle" aims the character toward the cursor continuously, while "Face Movement Vector Direction" faces movement during walking and aims at the cursor when using abilities.
              </div>
              ${this.renderControllerAimSettings(b.id, "aimInputModeOverride", b.aimInputModeOverride, "cursorPresetId", b.cursorPresetId, "rawVectorPresetId", b.rawVectorPresetId, "Controller Idle Look Mode")}
            ` : ""}
          </div>
        `;
      }

      case "cursor": {
        const b = block as CursorControlBlock;
        b.stick = b.stick || "rightStick";
        b.controlMode = b.controlMode || "freeCursor";
        b.activationMode = b.activationMode || "always";
        b.defaultAimMode = b.defaultAimMode || "rawVector";
        b.modeToggleTrigger = b.modeToggleTrigger !== undefined ? b.modeToggleTrigger : { code: "GamepadRS", requireCleanPress: true };
        b.activationTrigger = b.activationTrigger || { code: null, requireCleanPress: false };
        b.recenterTrigger = b.recenterTrigger || { code: null, requireCleanPress: true };
        if (b.cursorSpeed === undefined) b.cursorSpeed = 17;
        if (b.maxDistance === undefined) b.maxDistance = b.controlMode === "aroundCharacter" ? 6.0 : 0;
        if (b.followCharacter === undefined) b.followCharacter = false;
        if (b.anchorMode === undefined) b.anchorMode = b.followCharacter ? "player" : "screen";
        if (b.mouseSensitivity === undefined) b.mouseSensitivity = 1.0;
        const blockAnchor: StickCursorAnchorMode = b.anchorMode ?? (b.followCharacter ? "player" : "screen");
        b.speedBoostEnabled = b.speedBoostEnabled !== false;
        b.speedBoostThreshold = b.speedBoostThreshold ?? 0.8;
        b.speedBoostMultiplier = b.speedBoostMultiplier ?? 2.0;
        b.showBoostCircle = b.showBoostCircle !== false;
        b.requireStickRecenterOnCursorSwitch = b.requireStickRecenterOnCursorSwitch !== false;
        b.stickRecenterThreshold = b.stickRecenterThreshold ?? 0.15;
        const cursorPresets: StickCursorPreset[] = (b.cursorPresets && b.cursorPresets.length > 0)
          ? b.cursorPresets
          : DEFAULT_STICK_CURSOR_PRESETS;
        const rawVectorPresets: RawVectorPreset[] = (b.rawVectorPresets && b.rawVectorPresets.length > 0)
          ? b.rawVectorPresets
          : DEFAULT_RAW_VECTOR_PRESETS;
        const showTriggerSlot = b.activationMode === "whenHoldingButton" || b.activationMode === "toggleButton";
        const isAroundMode = b.controlMode === "aroundCharacter";

        if (this.activeTab !== "gamepad") {
          return `
            <div style="display: flex; flex-direction: column; gap: 10px;">
              <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 10px; align-items: start;">
                <div>
                  <span style="font-size: 0.64rem; font-weight: 700; color: #94a3b8; text-transform: uppercase;">Activation Mode</span>
                  <select class="block-cursor-activation-mode dev-select" data-block-id="${b.id}" style="margin-top: 4px; font-size: 0.70rem; padding: 3px 6px; background: #0f172a; color: #fff; border: 1px solid rgba(56,189,248,0.4); border-radius: 3px; width: 100%;">
                    <option value="always" ${b.activationMode === "always" ? "selected" : ""}>✨ Always Active</option>
                    <option value="whenTelekinesis" ${b.activationMode === "whenTelekinesis" ? "selected" : ""}>🔮 When Using Telekinesis</option>
                    <option value="whenAiming" ${b.activationMode === "whenAiming" ? "selected" : ""}>🎯 When Aiming / Throwing / Laser</option>
                    <option value="whenHoldingButton" ${b.activationMode === "whenHoldingButton" ? "selected" : ""}>✋ Hold Button to Anchor Cursor</option>
                    <option value="toggleButton" ${b.activationMode === "toggleButton" ? "selected" : ""}>🔄 Toggle Cursor Anchor</option>
                    <option value="never" ${b.activationMode === "never" ? "selected" : ""}>🚫 Disabled</option>
                  </select>
                </div>
                <div title="Stick to Screen uses standard OS mouse coordinates; Stick to Player engages virtual mouse lock so the cursor moves with your character as you walk or fly.">
                  <span style="font-size: 0.64rem; font-weight: 700; color: #94a3b8; text-transform: uppercase;">Cursor Anchor</span>
                  <select class="block-cursor-anchor-mode dev-select" data-block-id="${b.id}" style="margin-top: 4px; font-size: 0.70rem; padding: 3px 6px; background: #0f172a; color: #e2e8f0; border: 1px solid rgba(56,189,248,0.4); border-radius: 3px; width: 100%;">
                    <option value="screen" ${blockAnchor === "screen" ? "selected" : ""}>🖥️ Stick to Screen (Standard Mouse)</option>
                    <option value="player" ${blockAnchor === "player" ? "selected" : ""}>🧍 Stick to Player (Relative to Character)</option>
                  </select>
                </div>
              </div>

              ${showTriggerSlot ? `
                <div>
                  ${this.renderInputSlot(b.id, "activationTrigger", b.activationTrigger, b.activationMode === "toggleButton" ? "Cursor Anchor Toggle Button" : "Hold Button to Anchor Cursor")}
                </div>
              ` : ""}

              <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px; align-items: start; padding-top: 6px; border-top: 1px dashed rgba(148, 163, 184, 0.2);">
                <div style="display: flex; flex-direction: column; gap: 6px;">
                  ${blockAnchor === "player" ? `
                    <div style="display: flex; align-items: center; gap: 8px;">
                      <span style="font-size: 0.64rem; color: #94a3b8; font-weight: 600;">Mouse Sensitivity:</span>
                      <input type="number" step="0.1" min="0.1" max="5" class="block-cursor-mouse-sensitivity dev-input" data-block-id="${b.id}" value="${b.mouseSensitivity ?? 1.0}" style="width: 60px; font-size: 0.68rem; padding: 2px 4px; background: #0f172a; color: #38bdf8; border: 1px solid rgba(56,189,248,0.4); border-radius: 3px;" />
                      <span style="font-size: 0.58rem; color: #64748b;">x</span>
                    </div>
                  ` : ""}
                  <div style="display: flex; align-items: center; gap: 8px;">
                    <span style="font-size: 0.64rem; color: #94a3b8; font-weight: 600;">Max Distance:</span>
                    <input type="number" step="0.5" min="0" max="40" class="block-cursor-max-dist dev-input" data-block-id="${b.id}" value="${b.maxDistance ?? 0}" style="width: 60px; font-size: 0.68rem; padding: 2px 4px; background: #0f172a; color: #38bdf8; border: 1px solid rgba(56,189,248,0.4); border-radius: 3px;" />
                    <span style="font-size: 0.58rem; color: #64748b;">(0 = full arena)</span>
                  </div>
                </div>
                <div>
                  ${this.renderInputSlot(b.id, "recenterTrigger", b.recenterTrigger, "Recenter Cursor Button (Optional)")}
                </div>
              </div>
              <div style="font-size: 0.60rem; color: #94a3b8; line-height: 1.35;">
                Tip: With <strong>Stick to Player</strong>, clicking the game view engages virtual mouse movement so your aim cursor moves with your character (press <strong>Esc</strong> to release pointer lock). Telekinesis <em>Locked Object Anchor = Inherit</em> automatically follows this setting.
              </div>
            </div>
          `;
        }

        return `
          <div style="display: flex; flex-direction: column; gap: 10px;">
            <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 10px; align-items: start;">
              <div>
                <span style="font-size: 0.64rem; font-weight: 700; color: #94a3b8; text-transform: uppercase;">Default Aim Input Mode</span>
                <select class="block-cursor-default-aim-mode dev-select" data-block-id="${b.id}" style="margin-top: 4px; font-size: 0.70rem; padding: 3px 6px; background: #0f172a; color: #fff; border: 1px solid rgba(56,189,248,0.4); border-radius: 3px; width: 100%;">
                  <option value="rawVector" ${b.defaultAimMode !== "cursor" ? "selected" : ""}>🕹️ Raw Vector Input (Screen-Warped Stick)</option>
                  <option value="cursor" ${b.defaultAimMode === "cursor" ? "selected" : ""}>🖱️ Cursor Mode (Free Reticle)</option>
                </select>
              </div>
              <div>
                ${this.renderInputSlot(b.id, "modeToggleTrigger", b.modeToggleTrigger, "Switch Cursor / Raw Vector Mode")}
                <div style="font-size: 0.58rem; color: #64748b; margin-top: 2px;">
                  Toggles manual controller input between Raw Vector and Cursor modes.
                </div>
              </div>
              <div>
                <div style="display: flex; align-items: center; justify-content: space-between; gap: 4px;">
                  <span style="font-size: 0.64rem; font-weight: 700; color: #94a3b8; text-transform: uppercase;">Control Stick</span>
                  ${this.renderLegendToggle(b.id, "cursorStick", isVarVisibleInLegend(b, "cursorStick", b.stick !== "none" && b.activationMode !== "never"), b.stick !== "none" && b.activationMode !== "never")}
                </div>
                <select class="block-cursor-stick dev-select" data-block-id="${b.id}" style="margin-top: 4px; font-size: 0.70rem; padding: 3px 6px; background: #0f172a; color: #fff; border: 1px solid rgba(56,189,248,0.4); border-radius: 3px; width: 100%;">
                  <option value="rightStick" ${b.stick === "rightStick" ? "selected" : ""}>🕹️ Right Stick</option>
                  <option value="leftStick" ${b.stick === "leftStick" ? "selected" : ""}>🕹️ Left Stick</option>
                  <option value="none" ${b.stick === "none" ? "selected" : ""}>🚫 None (Disabled)</option>
                </select>
              </div>
              <div>
                <span style="font-size: 0.64rem; font-weight: 700; color: #94a3b8; text-transform: uppercase;">Cursor Movement Style</span>
                <select class="block-cursor-control-mode dev-select" data-block-id="${b.id}" style="margin-top: 4px; font-size: 0.70rem; padding: 3px 6px; background: #0f172a; color: #fff; border: 1px solid rgba(148,163,184,0.3); border-radius: 3px; width: 100%;">
                  <option value="freeCursor" ${!isAroundMode ? "selected" : ""}>🖱️ Free Cursor (Move smoothly with stick)</option>
                  <option value="aroundCharacter" ${isAroundMode ? "selected" : ""}>🎯 Around Character (Stick angle &amp; distance)</option>
                </select>
              </div>
              <div>
                <span style="font-size: 0.64rem; font-weight: 700; color: #94a3b8; text-transform: uppercase;">Activation Mode</span>
                <select class="block-cursor-activation-mode dev-select" data-block-id="${b.id}" style="margin-top: 4px; font-size: 0.70rem; padding: 3px 6px; background: #0f172a; color: #fff; border: 1px solid rgba(148,163,184,0.3); border-radius: 3px; width: 100%;">
                  <option value="always" ${b.activationMode === "always" ? "selected" : ""}>✨ Always Active</option>
                  <option value="whenHoldingButton" ${b.activationMode === "whenHoldingButton" ? "selected" : ""}>✋ Hold Button to Control Cursor</option>
                  <option value="toggleButton" ${b.activationMode === "toggleButton" ? "selected" : ""}>🔄 Toggle Cursor Mode</option>
                  <option value="whenAiming" ${b.activationMode === "whenAiming" ? "selected" : ""}>🎯 When Aiming / Throwing / Laser</option>
                  <option value="whenTelekinesis" ${b.activationMode === "whenTelekinesis" ? "selected" : ""}>🔮 When Using Telekinesis</option>
                  ${b.stick === "leftStick" ? `<option value="cursorWhenIdle" ${b.activationMode === "cursorWhenIdle" ? "selected" : ""}>🕹️ Active When Stopped</option>` : ""}
                  <option value="never" ${b.activationMode === "never" ? "selected" : ""}>🚫 Disabled</option>
                </select>
              </div>
            </div>

            ${showTriggerSlot ? `
              <div>
                ${this.renderInputSlot(b.id, "activationTrigger", b.activationTrigger, b.activationMode === "toggleButton" ? "Cursor Toggle Button" : "Hold Button to Control Cursor")}
              </div>
            ` : ""}

            <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px; align-items: start; padding-top: 6px; border-top: 1px dashed rgba(148, 163, 184, 0.2);">
              ${!isAroundMode ? `
                <div style="display: flex; flex-direction: column; gap: 6px;">
                  <div style="display: flex; align-items: center; gap: 8px;">
                    <span style="font-size: 0.64rem; color: #94a3b8; font-weight: 600;">Cursor Speed:</span>
                    <input type="number" step="1" min="1" max="60" class="block-cursor-speed dev-input" data-block-id="${b.id}" value="${b.cursorSpeed ?? 17}" style="width: 60px; font-size: 0.68rem; padding: 2px 4px; background: #0f172a; color: #38bdf8; border: 1px solid rgba(56,189,248,0.4); border-radius: 3px;" />
                    <span style="font-size: 0.58rem; color: #64748b;">units/s</span>
                  </div>
                  <div style="display: flex; align-items: center; gap: 8px;">
                    <span style="font-size: 0.64rem; color: #94a3b8; font-weight: 600;">Max Distance:</span>
                    <input type="number" step="0.5" min="0" max="40" class="block-cursor-max-dist dev-input" data-block-id="${b.id}" value="${b.maxDistance ?? 0}" style="width: 60px; font-size: 0.68rem; padding: 2px 4px; background: #0f172a; color: #38bdf8; border: 1px solid rgba(56,189,248,0.4); border-radius: 3px;" />
                    <span style="font-size: 0.58rem; color: #64748b;">(0 = full arena)</span>
                  </div>
                  <div style="display: flex; align-items: center; gap: 8px;" title="Stick to Screen keeps the cursor pinned to its screen position like a mouse; Stick to Player moves the cursor with your character; Stick to Global Position leaves the cursor at its world coordinates when the stick isn't pushed.">
                    <span style="font-size: 0.64rem; color: #94a3b8; font-weight: 600;">Cursor Anchor:</span>
                    <select class="block-cursor-anchor-mode dev-select" data-block-id="${b.id}" style="font-size: 0.68rem; padding: 2px 6px; background: #0f172a; color: #e2e8f0; border: 1px solid rgba(56,189,248,0.4); border-radius: 3px;">
                      <option value="screen" ${blockAnchor === "screen" ? "selected" : ""}>🖥️ Stick to Screen</option>
                      <option value="player" ${blockAnchor === "player" ? "selected" : ""}>🧍 Stick to Player</option>
                      <option value="world" ${blockAnchor === "world" ? "selected" : ""}>🌍 Stick to Global Position</option>
                    </select>
                  </div>
                  ${blockAnchor === "world" ? `
                    <label style="display: flex; align-items: center; gap: 6px; cursor: pointer; user-select: none; padding-left: 10px;" title="Drags the cursor behind your character at its current distance. Pushing the stick closer or farther updates the drag distance.">
                      <input type="checkbox" class="block-cursor-dynamic-world-drag" data-block-id="${b.id}" ${b.dynamicWorldDrag ? "checked" : ""} style="cursor: pointer; width: 13px; height: 13px; accent-color: #38bdf8;" />
                      <span style="font-size: 0.62rem; font-weight: 600; color: #cbd5e1;">Dynamic Cursor Drag (Drag at current distance)</span>
                    </label>
                  ` : ""}
                  <label style="display: flex; align-items: center; gap: 6px; cursor: pointer; user-select: none; margin-top: 4px;">
                    <input type="checkbox" class="block-cursor-boost-enabled" data-block-id="${b.id}" ${b.speedBoostEnabled ? "checked" : ""} style="cursor: pointer; width: 13px; height: 13px; accent-color: #38bdf8;" />
                    <span style="font-size: 0.64rem; font-weight: 600; color: #e2e8f0;">Outer-Zone Speed Boost (Multiplies speed past stick threshold)</span>
                  </label>
                  ${b.speedBoostEnabled ? `
                    <div style="display: flex; flex-wrap: wrap; align-items: center; gap: 10px; padding-left: 18px;">
                      <div style="display: flex; align-items: center; gap: 6px;">
                        <span style="font-size: 0.62rem; color: #94a3b8; font-weight: 600;">Boost Threshold:</span>
                        <input type="number" step="0.05" min="0.2" max="0.98" class="block-cursor-boost-threshold dev-input" data-block-id="${b.id}" value="${b.speedBoostThreshold}" style="width: 58px; font-size: 0.68rem; padding: 2px 4px; background: #0f172a; color: #38bdf8; border: 1px solid rgba(56,189,248,0.4); border-radius: 3px;" />
                      </div>
                      <div style="display: flex; align-items: center; gap: 6px;">
                        <span style="font-size: 0.62rem; color: #94a3b8; font-weight: 600;">Boost Multiplier:</span>
                        <input type="number" step="0.25" min="1" max="5" class="block-cursor-boost-mult dev-input" data-block-id="${b.id}" value="${b.speedBoostMultiplier}" style="width: 55px; font-size: 0.68rem; padding: 2px 4px; background: #0f172a; color: #38bdf8; border: 1px solid rgba(56,189,248,0.4); border-radius: 3px;" />
                        <span style="font-size: 0.58rem; color: #64748b;">x</span>
                      </div>
                    </div>
                    <label style="display: flex; align-items: center; gap: 6px; cursor: pointer; user-select: none; padding-left: 18px;">
                      <input type="checkbox" class="block-cursor-show-boost-circle" data-block-id="${b.id}" ${b.showBoostCircle ? "checked" : ""} style="cursor: pointer; width: 13px; height: 13px; accent-color: #38bdf8;" />
                      <span style="font-size: 0.62rem; font-weight: 600; color: #cbd5e1;">Draw Offset Boost-Threshold Circle Around Cursor</span>
                    </label>
                  ` : ""}
                </div>
              ` : `
                <div style="display: flex; flex-direction: column; gap: 6px;">
                  <div style="display: flex; align-items: center; gap: 8px;">
                    <span style="font-size: 0.64rem; color: #94a3b8; font-weight: 600;">Max Distance:</span>
                    <input type="number" step="0.5" min="1" max="30" class="block-cursor-max-dist dev-input" data-block-id="${b.id}" value="${b.maxDistance && b.maxDistance > 0 ? b.maxDistance : 6.0}" style="width: 60px; font-size: 0.68rem; padding: 2px 4px; background: #0f172a; color: #38bdf8; border: 1px solid rgba(56,189,248,0.4); border-radius: 3px;" />
                    <span style="font-size: 0.58rem; color: #64748b;">units</span>
                  </div>
                  <label style="display: flex; align-items: center; gap: 6px; cursor: pointer; user-select: none;">
                    <input type="checkbox" class="block-cursor-lock-max-dist" data-block-id="${b.id}" ${b.lockDistanceToMax ? "checked" : ""} style="cursor: pointer; width: 13px; height: 13px; accent-color: #38bdf8;" />
                    <span style="font-size: 0.64rem; font-weight: 600; color: #e2e8f0;">Lock Distance to Max (Fixed radius, ignores stick magnitude)</span>
                  </label>
                </div>
              `}
              <div style="display: flex; flex-direction: column; gap: 6px;">
                <label style="display: flex; align-items: center; gap: 6px; cursor: pointer; user-select: none;" title="When switching from Raw Vector to Cursor mode while the stick is still deflected, ignore cursor movement until the stick drops back near center.">
                  <input type="checkbox" class="block-cursor-require-recenter" data-block-id="${b.id}" ${b.requireStickRecenterOnCursorSwitch ? "checked" : ""} style="cursor: pointer; width: 13px; height: 13px; accent-color: #38bdf8;" />
                  <span style="font-size: 0.64rem; font-weight: 600; color: #e2e8f0;">Require Stick Recenter on Raw → Cursor Switch</span>
                </label>
                ${b.requireStickRecenterOnCursorSwitch ? `
                  <div style="display: flex; align-items: center; gap: 6px; padding-left: 18px;">
                    <span style="font-size: 0.62rem; color: #94a3b8; font-weight: 600;">Max Stick Value:</span>
                    <input type="number" step="0.05" min="0" max="0.6" class="block-cursor-recenter-threshold dev-input" data-block-id="${b.id}" value="${b.stickRecenterThreshold ?? 0.15}" style="width: 55px; font-size: 0.68rem; padding: 2px 4px; background: #0f172a; color: #38bdf8; border: 1px solid rgba(56,189,248,0.4); border-radius: 3px;" />
                    <span style="font-size: 0.56rem; color: #64748b;">(unlock threshold)</span>
                  </div>
                ` : ""}
              </div>
              <div>
                ${this.renderInputSlot(b.id, "recenterTrigger", b.recenterTrigger, "Recenter Cursor Button (Optional, e.g. RS Click)")}
                <div style="font-size: 0.58rem; color: #64748b; margin-top: 2px;">
                  Snaps the game cursor back in front of the character.
                </div>
              </div>
            </div>

            <!-- Stick Cursor Presets -->
            <div style="display: flex; flex-direction: column; gap: 8px; padding-top: 8px; border-top: 1px dashed rgba(56, 189, 248, 0.25);">
              <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;">
                <div>
                  <span style="font-size: 0.66rem; font-weight: 700; color: #38bdf8; text-transform: uppercase;">🖱️ Stick Cursor Presets</span>
                  <div style="font-size: 0.58rem; color: #64748b;">Selectable in each ability's Stick Cursor Preset dropdown when using Cursor Mode.</div>
                </div>
                <button type="button" class="btn-add-cursor-preset dev-btn" data-block-id="${b.id}" style="font-size: 0.64rem; font-weight: 700; padding: 3px 8px; background: rgba(56,189,248,0.16); color: #38bdf8; border: 1px solid rgba(56,189,248,0.45); border-radius: 4px; cursor: pointer;">+ Add Cursor Preset</button>
              </div>
              <div style="display: flex; flex-direction: column; gap: 6px;">
                ${cursorPresets.map((p, idx) => {
          const pAround = p.controlMode === "aroundCharacter";
          const pBoost = Boolean(p.speedBoostEnabled);
          const pAnchor: StickCursorAnchorMode = p.anchorMode ?? (p.followCharacter ? "player" : "screen");
          return `
                    <div style="display: flex; flex-direction: column; gap: 6px; padding: 8px 10px; background: rgba(15, 23, 42, 0.65); border: 1px solid rgba(56, 189, 248, 0.22); border-radius: 5px;">
                      <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
                        <div style="display: flex; align-items: center; gap: 6px; flex: 1;">
                          <span style="font-size: 0.62rem; color: #94a3b8; font-weight: 700;">Name:</span>
                          <input type="text" class="cursor-preset-name dev-input" data-block-id="${b.id}" data-preset-idx="${idx}" value="${this.escHtml(p.name)}" style="flex: 1; min-width: 120px; max-width: 240px; font-size: 0.68rem; padding: 2px 6px; background: #0f172a; color: #f8fafc; border: 1px solid rgba(148,163,184,0.3); border-radius: 3px;" />
                        </div>
                        <button type="button" class="btn-del-cursor-preset" data-block-id="${b.id}" data-preset-idx="${idx}" title="Delete preset" style="font-size: 0.66rem; color: #f87171; background: rgba(239,68,68,0.12); border: 1px solid rgba(239,68,68,0.3); border-radius: 3px; padding: 1px 6px; cursor: pointer;">✕</button>
                      </div>
                      <div style="display: flex; flex-wrap: wrap; align-items: center; gap: 10px;">
                        <div style="display: flex; align-items: center; gap: 5px;">
                          <span style="font-size: 0.60rem; color: #94a3b8;">Style:</span>
                          <select class="cursor-preset-control-mode dev-select" data-block-id="${b.id}" data-preset-idx="${idx}" style="font-size: 0.65rem; padding: 2px 5px; background: #0f172a; color: #e2e8f0; border: 1px solid rgba(148,163,184,0.3); border-radius: 3px;">
                            <option value="freeCursor" ${!pAround ? "selected" : ""}>Free Cursor</option>
                            <option value="aroundCharacter" ${pAround ? "selected" : ""}>Around Character</option>
                          </select>
                        </div>
                        ${!pAround ? `
                          <div style="display: flex; align-items: center; gap: 5px;" title="0 = inherit Cursor Module base speed">
                            <span style="font-size: 0.60rem; color: #94a3b8;">Base Speed:</span>
                            <input type="number" step="1" min="0" max="60" class="cursor-preset-speed dev-input" data-block-id="${b.id}" data-preset-idx="${idx}" value="${p.cursorSpeed ?? 0}" style="width: 52px; font-size: 0.66rem; padding: 2px 4px; background: #0f172a; color: #38bdf8; border: 1px solid rgba(56,189,248,0.35); border-radius: 3px;" />
                            <span style="font-size: 0.56rem; color: #64748b;">(0=base)</span>
                          </div>
                        ` : ""}
                        <div style="display: flex; align-items: center; gap: 5px;" title="0 = full viewport/arena">
                          <span style="font-size: 0.60rem; color: #94a3b8;">Max Dist:</span>
                          <input type="number" step="0.5" min="0" max="40" class="cursor-preset-max-dist dev-input" data-block-id="${b.id}" data-preset-idx="${idx}" value="${p.maxDistance ?? (pAround ? 6 : 0)}" style="width: 52px; font-size: 0.66rem; padding: 2px 4px; background: #0f172a; color: #38bdf8; border: 1px solid rgba(56,189,248,0.35); border-radius: 3px;" />
                          <span style="font-size: 0.56rem; color: #64748b;">u</span>
                        </div>
                        ${!pAround ? `
                          <div style="display: flex; align-items: center; gap: 5px;" title="Stick to Screen keeps cursor pinned on screen like a mouse; Stick to Player preserves the character-relative offset; Stick to Global Position leaves the cursor at its world coordinates when the stick isn't pushed.">
                            <span style="font-size: 0.60rem; color: #94a3b8;">Anchor:</span>
                            <select class="cursor-preset-anchor-mode dev-select" data-block-id="${b.id}" data-preset-idx="${idx}" style="font-size: 0.65rem; padding: 2px 5px; background: #0f172a; color: #e2e8f0; border: 1px solid rgba(56,189,248,0.35); border-radius: 3px;">
                              <option value="screen" ${pAnchor === "screen" ? "selected" : ""}>🖥️ Stick to Screen</option>
                              <option value="player" ${pAnchor === "player" ? "selected" : ""}>🧍 Stick to Player</option>
                              <option value="world" ${pAnchor === "world" ? "selected" : ""}>🌍 Stick to Global Position</option>
                            </select>
                          </div>
                          ${pAnchor === "world" ? `
                            <label style="display: flex; align-items: center; gap: 4px; cursor: pointer; font-size: 0.60rem; color: #cbd5e1;" title="Drags the cursor behind your character at its current distance. Pushing the stick closer or farther updates the drag distance.">
                              <input type="checkbox" class="cursor-preset-dynamic-world-drag" data-block-id="${b.id}" data-preset-idx="${idx}" ${p.dynamicWorldDrag ? "checked" : ""} style="cursor: pointer; accent-color: #38bdf8;" />
                              <span>Dynamic Cursor Drag</span>
                            </label>
                          ` : ""}
                        ` : `
                          <label style="display: flex; align-items: center; gap: 4px; cursor: pointer; font-size: 0.60rem; color: #cbd5e1;">
                            <input type="checkbox" class="cursor-preset-lock-max" data-block-id="${b.id}" data-preset-idx="${idx}" ${p.lockDistanceToMax ? "checked" : ""} style="cursor: pointer; accent-color: #38bdf8;" />
                            <span>Lock Max Dist</span>
                          </label>
                        `}
                      </div>
                      ${!pAround ? `
                        <div style="display: flex; flex-wrap: wrap; align-items: center; gap: 10px; padding-top: 4px; border-top: 1px dashed rgba(148,163,184,0.14);">
                          <label style="display: flex; align-items: center; gap: 4px; cursor: pointer; font-size: 0.60rem; color: #e2e8f0;">
                            <input type="checkbox" class="cursor-preset-boost-enabled" data-block-id="${b.id}" data-preset-idx="${idx}" ${pBoost ? "checked" : ""} style="cursor: pointer; accent-color: #38bdf8;" />
                            <span>Enable Speed Multiplier</span>
                          </label>
                          ${pBoost ? `
                            <div style="display: flex; align-items: center; gap: 4px;">
                              <span style="font-size: 0.60rem; color: #94a3b8;">Mult:</span>
                              <input type="number" step="0.05" min="0.1" max="5" class="cursor-preset-boost-mult dev-input" data-block-id="${b.id}" data-preset-idx="${idx}" value="${p.speedBoostMultiplier ?? 1.0}" style="width: 52px; font-size: 0.66rem; padding: 2px 4px; background: #0f172a; color: #38bdf8; border: 1px solid rgba(56,189,248,0.35); border-radius: 3px;" />
                              <span style="font-size: 0.56rem; color: #64748b;">x</span>
                            </div>
                            <div style="display: flex; align-items: center; gap: 4px;" title="Stick deflection threshold (0 = always multiply speed)">
                              <span style="font-size: 0.60rem; color: #94a3b8;">Min Stick:</span>
                              <input type="number" step="0.05" min="0" max="0.98" class="cursor-preset-boost-threshold dev-input" data-block-id="${b.id}" data-preset-idx="${idx}" value="${p.speedBoostThreshold ?? 0}" style="width: 52px; font-size: 0.66rem; padding: 2px 4px; background: #0f172a; color: #38bdf8; border: 1px solid rgba(56,189,248,0.35); border-radius: 3px;" />
                            </div>
                            <label style="display: flex; align-items: center; gap: 4px; cursor: pointer; font-size: 0.60rem; color: #cbd5e1;">
                              <input type="checkbox" class="cursor-preset-show-boost-circle" data-block-id="${b.id}" data-preset-idx="${idx}" ${p.showBoostCircle !== false ? "checked" : ""} style="cursor: pointer; accent-color: #38bdf8;" />
                              <span>Boost Circle</span>
                            </label>
                          ` : ""}
                          <div style="display: flex; align-items: center; gap: 4px;" title="Minimum effective cursor speed floor (units/s)">
                            <span style="font-size: 0.60rem; color: #94a3b8;">Min Speed:</span>
                            <input type="number" step="0.5" min="0" max="40" class="cursor-preset-min-speed dev-input" data-block-id="${b.id}" data-preset-idx="${idx}" value="${p.minCursorSpeed ?? 0}" style="width: 52px; font-size: 0.66rem; padding: 2px 4px; background: #0f172a; color: #38bdf8; border: 1px solid rgba(56,189,248,0.35); border-radius: 3px;" />
                            <span style="font-size: 0.56rem; color: #64748b;">u/s</span>
                          </div>
                        </div>
                      ` : ""}
                    </div>
                  `;
        }).join("")}
              </div>
            </div>

            <!-- Raw Vector Presets -->
            <div style="display: flex; flex-direction: column; gap: 8px; padding-top: 8px; border-top: 1px dashed rgba(168, 85, 247, 0.25);">
              <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;">
                <div>
                  <span style="font-size: 0.66rem; font-weight: 700; color: #c084fc; text-transform: uppercase;">🕹️ Raw Vector Presets</span>
                  <div style="font-size: 0.58rem; color: #64748b;">Selectable in each ability's Raw Vector Preset dropdown (clamp reach, shape, or stick response curve).</div>
                </div>
                <button type="button" class="btn-add-raw-preset dev-btn" data-block-id="${b.id}" style="font-size: 0.64rem; font-weight: 700; padding: 3px 8px; background: rgba(168,85,247,0.16); color: #c084fc; border: 1px solid rgba(168,85,247,0.45); border-radius: 4px; cursor: pointer;">+ Add Raw Preset</button>
              </div>
              <div style="display: flex; flex-direction: column; gap: 6px;">
                ${rawVectorPresets.map((p, idx) => {
          const showMaxDist = Boolean(p.clampMaxDistance || p.mappingMode === "circle");
          const maxSource: RawVectorClampSource = p.maxDistanceSource ?? "fixed";
          const resolvedMaxPreview = showMaxDist && maxSource !== "fixed" && this.modalChar
            ? resolveRawVectorPresetMaxDistance(p, this.modalChar)
            : 0;
          const charPropDefs = maxSource === "property" && this.modalChar?.properties
            ? this.modalChar.properties.getAll()
            : [];
          return `
                    <div style="display: flex; flex-direction: column; gap: 6px; padding: 8px 10px; background: rgba(15, 23, 42, 0.65); border: 1px solid rgba(168, 85, 247, 0.22); border-radius: 5px;">
                      <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
                        <div style="display: flex; align-items: center; gap: 6px; flex: 1;">
                          <span style="font-size: 0.62rem; color: #94a3b8; font-weight: 700;">Name:</span>
                          <input type="text" class="raw-preset-name dev-input" data-block-id="${b.id}" data-preset-idx="${idx}" value="${this.escHtml(p.name)}" style="flex: 1; min-width: 120px; max-width: 240px; font-size: 0.68rem; padding: 2px 6px; background: #0f172a; color: #f8fafc; border: 1px solid rgba(148,163,184,0.3); border-radius: 3px;" />
                        </div>
                        <button type="button" class="btn-del-raw-preset" data-block-id="${b.id}" data-preset-idx="${idx}" title="Delete preset" style="font-size: 0.66rem; color: #f87171; background: rgba(239,68,68,0.12); border: 1px solid rgba(239,68,68,0.3); border-radius: 3px; padding: 1px 6px; cursor: pointer;">✕</button>
                      </div>
                      <div style="display: flex; flex-wrap: wrap; align-items: center; gap: 10px;">
                        <div style="display: flex; align-items: center; gap: 5px;">
                          <span style="font-size: 0.60rem; color: #94a3b8;">Shape:</span>
                          <select class="raw-preset-mapping-mode dev-select" data-block-id="${b.id}" data-preset-idx="${idx}" style="font-size: 0.65rem; padding: 2px 5px; background: #0f172a; color: #e2e8f0; border: 1px solid rgba(148,163,184,0.3); border-radius: 3px;">
                            <option value="warpedViewport" ${p.mappingMode !== "circle" ? "selected" : ""}>Screen-Warped Rectangle</option>
                            <option value="circle" ${p.mappingMode === "circle" ? "selected" : ""}>Uniform Circle</option>
                          </select>
                        </div>
                        <label style="display: flex; align-items: center; gap: 4px; cursor: pointer; font-size: 0.60rem; color: #e2e8f0;">
                          <input type="checkbox" class="raw-preset-clamp-max" data-block-id="${b.id}" data-preset-idx="${idx}" ${p.clampMaxDistance ? "checked" : ""} style="cursor: pointer; accent-color: #c084fc;" />
                          <span>Clamp Max Distance</span>
                        </label>
                        ${showMaxDist ? `
                          <div style="display: flex; align-items: center; gap: 4px;">
                            <span style="font-size: 0.60rem; color: #94a3b8;">Source:</span>
                            <select class="raw-preset-max-source dev-select" data-block-id="${b.id}" data-preset-idx="${idx}" style="font-size: 0.65rem; padding: 2px 5px; background: #0f172a; color: #e2e8f0; border: 1px solid rgba(168,85,247,0.35); border-radius: 3px;">
                              <option value="fixed" ${maxSource === "fixed" ? "selected" : ""}>Fixed Value</option>
                              <option value="grabReach" ${maxSource === "grabReach" ? "selected" : ""}>✋ Grab / Item Reach (Auto)</option>
                              <option value="pickupReach" ${maxSource === "pickupReach" ? "selected" : ""}>📦 Pickup Reach</option>
                              <option value="grappleReach" ${maxSource === "grappleReach" ? "selected" : ""}>🪝 Grapple Reach</option>
                              <option value="telekinesisReach" ${maxSource === "telekinesisReach" ? "selected" : ""}>🔮 Telekinesis Reach</option>
                              <option value="meleeReach" ${maxSource === "meleeReach" ? "selected" : ""}>🥊 Melee Reach</option>
                              <option value="telepunchRange" ${maxSource === "telepunchRange" ? "selected" : ""}>🌊 Telepunch Range</option>
                              <option value="property" ${maxSource === "property" ? "selected" : ""}>🔗 Entity Property...</option>
                            </select>
                          </div>
                          ${maxSource === "fixed" ? `
                            <div style="display: flex; align-items: center; gap: 4px;">
                              <span style="font-size: 0.60rem; color: #94a3b8;">Max Dist:</span>
                              <input type="number" step="0.5" min="0.5" max="40" class="raw-preset-max-dist dev-input" data-block-id="${b.id}" data-preset-idx="${idx}" value="${p.maxDistance && p.maxDistance > 0 ? p.maxDistance : 6.0}" style="width: 52px; font-size: 0.66rem; padding: 2px 4px; background: #0f172a; color: #c084fc; border: 1px solid rgba(168,85,247,0.35); border-radius: 3px;" />
                              <span style="font-size: 0.56rem; color: #64748b;">u</span>
                            </div>
                          ` : `
                            ${maxSource === "property" ? `
                              <div style="display: flex; align-items: center; gap: 4px;">
                                <span style="font-size: 0.60rem; color: #94a3b8;">Prop:</span>
                                <input type="text" list="raw-preset-props-${this.escHtml(b.id)}-${idx}" class="raw-preset-max-prop-key dev-input" data-block-id="${b.id}" data-preset-idx="${idx}" value="${this.escHtml(p.maxDistancePropertyKey ?? "")}" placeholder="e.g. pickupReach" style="width: 118px; font-size: 0.65rem; padding: 2px 5px; background: #0f172a; color: #c084fc; border: 1px solid rgba(168,85,247,0.35); border-radius: 3px;" />
                                <datalist id="raw-preset-props-${this.escHtml(b.id)}-${idx}">
                                  ${charPropDefs.map((pd) => `<option value="${this.escHtml(pd.name)}"></option>`).join("")}
                                </datalist>
                              </div>
                            ` : ""}
                            <div style="display: flex; align-items: center; gap: 4px;" title="Multiplier applied to the dynamic reach/property value">
                              <span style="font-size: 0.60rem; color: #94a3b8;">Scale:</span>
                              <input type="number" step="0.05" min="0.05" max="10" class="raw-preset-max-mult dev-input" data-block-id="${b.id}" data-preset-idx="${idx}" value="${p.maxDistanceMultiplier ?? 1.0}" style="width: 50px; font-size: 0.66rem; padding: 2px 4px; background: #0f172a; color: #c084fc; border: 1px solid rgba(168,85,247,0.35); border-radius: 3px;" />
                              <span style="font-size: 0.56rem; color: #64748b;">x</span>
                            </div>
                            ${this.modalChar ? `
                              <span class="raw-preset-max-preview" data-block-id="${b.id}" data-preset-idx="${idx}" style="font-size: 0.60rem; color: #a78bfa; background: rgba(168,85,247,0.12); border: 1px solid rgba(168,85,247,0.28); border-radius: 3px; padding: 1px 5px;">→ ${resolvedMaxPreview.toFixed(2)}u</span>
                            ` : ""}
                          `}
                        ` : ""}
                        <div style="display: flex; align-items: center; gap: 4px;">
                          <span style="font-size: 0.60rem; color: #94a3b8;">Min Dist:</span>
                          <input type="number" step="0.25" min="0" max="15" class="raw-preset-min-dist dev-input" data-block-id="${b.id}" data-preset-idx="${idx}" value="${p.minDistance ?? 0}" style="width: 50px; font-size: 0.66rem; padding: 2px 4px; background: #0f172a; color: #c084fc; border: 1px solid rgba(168,85,247,0.35); border-radius: 3px;" />
                          <span style="font-size: 0.56rem; color: #64748b;">u</span>
                        </div>
                        <div style="display: flex; align-items: center; gap: 4px;" title="Stick curve exponent (1.0 = linear, >1 = finer low-range control)">
                          <span style="font-size: 0.60rem; color: #94a3b8;">Curve:</span>
                          <input type="number" step="0.05" min="0.25" max="3.0" class="raw-preset-curve dev-input" data-block-id="${b.id}" data-preset-idx="${idx}" value="${p.responseCurve ?? 1.0}" style="width: 50px; font-size: 0.66rem; padding: 2px 4px; background: #0f172a; color: #c084fc; border: 1px solid rgba(168,85,247,0.35); border-radius: 3px;" />
                        </div>
                      </div>
                    </div>
                  `;
        }).join("")}
              </div>
            </div>
          </div>
        `;
      }

      case "locomotionStance": {
        const b = block as LocomotionStanceControlBlock;
        return `
          <div style="display: flex; flex-direction: column; gap: 8px;">
            <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 10px;">
              <div>
                ${this.renderInputSlot(b.id, "cycleTrigger", b.cycleTrigger, "Cycle Stance (Next Mode)")}
              </div>
              <div>
                ${this.renderInputSlot(b.id, "walkTrigger", b.walkTrigger, "Direct: Walk Mode (Optional)")}
              </div>
              <div>
                ${this.renderInputSlot(b.id, "rollTrigger", b.rollTrigger, "Direct: Roll Mode (Optional)")}
              </div>
              <div>
                ${this.renderInputSlot(b.id, "flyTrigger", b.flyTrigger, "Direct: Fly Mode (Optional)")}
              </div>
            </div>

            <!-- Hold to Shift Mode option -->
            <div style="display: flex; align-items: center; gap: 10px; margin-top: 4px; padding-top: 6px; border-top: 1px dashed rgba(148,163,184,0.2);">
              <span style="font-size: 0.68rem; color: #94a3b8;">Hold-to-Shift Stance:</span>
              <select class="block-stance-shift-mode dev-select" data-block-id="${b.id}" style="font-size: 0.68rem; padding: 2px 6px; background: #0f172a; color: #fff; border: 1px solid rgba(148,163,184,0.3); border-radius: 3px;">
                <option value="none" ${!b.holdToShiftMode || b.holdToShiftMode === "none" ? "selected" : ""}>None (Toggle / Cycle only)</option>
                <option value="roll" ${b.holdToShiftMode === "roll" ? "selected" : ""}>Hold button to Roll (Release to Walk)</option>
                <option value="walk" ${b.holdToShiftMode === "walk" ? "selected" : ""}>Hold button to Walk (Release to Roll)</option>
                <option value="fly" ${b.holdToShiftMode === "fly" ? "selected" : ""}>Hold button to Fly</option>
              </select>
              <div style="flex: 1; max-width: 220px;">
                ${this.renderInputSlot(b.id, "shiftTrigger", b.shiftTrigger, "Shift Hold Button")}
              </div>
            </div>
          </div>
        `;
      }

      case "stageScroller": {
        const b = block as StageScrollerControlBlock;
        const scrollCycle = b.scrollCycleMode ?? "normal";
        const notchesPerStage = Math.max(1, Math.min(10, Math.round(Number(b.notchesPerStage ?? 1) || 1)));
        const hudPlacement = b.hudPlacement ?? "screen";
        const hudLayout = b.hudLayout ?? "fixed";
        const hudIconOnly = b.hudIconOnly ?? true;
        const stageDefs = this.activeStageDefinitions.length > 0
          ? this.activeStageDefinitions
          : resolveStageDefinitions(this.activeResolvedBlocks);
        const hasExplicitStages = Array.isArray(b.stages) && b.stages.length > 0;
        return `
          <div style="display: flex; flex-direction: column; gap: 10px;">
            <div style="display: flex; flex-direction: column; gap: 6px; padding: 8px 10px; border-radius: 6px; background: rgba(168, 85, 247, 0.08); border: 1px solid rgba(168, 85, 247, 0.28);">
              <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;">
                <div>
                  <div style="font-size: 0.72rem; font-weight: 700; color: #e9d5ff;">📋 Stages (Configure Activation Once)</div>
                  <div style="font-size: 0.62rem; color: #94a3b8;">
                    Define each stage's key, Toggle/Switch mode, Default, and Wheel here. Any control assigned to a stage enables together when that stage is active.${!hasExplicitStages && stageDefs.length > 0 ? " (Showing auto-detected stages; editing here saves centralized definitions.)" : ""}
                  </div>
                </div>
                <button type="button" class="btn-stage-def-add" data-block-id="${b.id}" style="font-size: 0.68rem; font-weight: 700; padding: 4px 9px; background: rgba(168, 85, 247, 0.24); border: 1px solid rgba(168, 85, 247, 0.6); color: #f3e8ff; border-radius: 4px; cursor: pointer;">+ Add Stage</button>
              </div>

              ${stageDefs.length === 0 ? `
                <div style="font-size: 0.66rem; color: #94a3b8; font-style: italic; padding: 8px; text-align: center; border: 1px dashed rgba(168,85,247,0.3); border-radius: 4px;">
                  No stages defined yet. Click <strong>+ Add Stage</strong>, or switch any control slot to <strong>Staged</strong>.
                </div>
              ` : stageDefs.map((def) => {
          const sIdx = Math.trunc(def.index);
          const isListeningDef = this.listeningBlockTarget?.blockId === b.id && this.listeningBlockTarget?.stageDefIndex === sIdx;
          const actCode = def.activationCode;
          const actLabel = actCode ? this.formatChannelKeyLabel(actCode) : "";
          const modeVal = def.mode || "switch";
          const connected = this.getConnectedControlsForStage(sIdx);
          return `
                  <div style="display: flex; flex-direction: column; gap: 4px; padding: 6px 8px; border-radius: 5px; background: rgba(15, 23, 42, 0.85); border: 1px solid ${def.isDefault ? "rgba(192, 132, 252, 0.55)" : "rgba(148, 163, 184, 0.2)"};">
                    <div style="display: flex; flex-wrap: wrap; align-items: center; gap: 6px;">
                      <span style="font-size: 0.72rem; font-weight: 800; color: #c084fc; background: rgba(168, 85, 247, 0.18); border: 1px solid rgba(168, 85, 247, 0.45); border-radius: 4px; padding: 2px 7px;">#${sIdx}</span>
                      <input type="text" class="block-stage-def-label" data-block-id="${b.id}" data-stage-index="${sIdx}" value="${this.escHtml(def.label || "")}" placeholder="${this.escHtml(this.inferStageAutoName(sIdx) || `Stage #${sIdx} name...`)}" style="flex: 1; min-width: 110px; font-size: 0.70rem; padding: 3px 6px; background: #090d16; color: #f8fafc; border: 1px solid rgba(148, 163, 184, 0.28); border-radius: 4px;" title="Optional display name for this stage" />

                      <!-- Activation Key -->
                      <div style="display: inline-flex; align-items: center; gap: 2px; background: rgba(168, 85, 247, 0.14); border: 1px solid rgba(168, 85, 247, 0.45); border-radius: 4px; padding: 1px 4px;">
                        <button type="button" class="btn-stage-def-key-bind" data-block-id="${b.id}" data-stage-index="${sIdx}" style="font-size: 0.68rem; padding: 2px 6px; font-weight: 600; border: none; background: transparent; cursor: pointer; ${isListeningDef ? "color: #ef4444; font-weight: 700; animation: pulse 1s infinite;" : (actCode ? "color: #f3e8ff;" : "color: #c084fc; font-style: italic;")}" title="Key/button that activates (or toggles) Stage #${sIdx}">
                          ${isListeningDef ? "🔴 Press..." : (actCode ? (actCode.startsWith("Gamepad") ? `🎮 ${actLabel}` : actCode.startsWith("Mouse") ? `🖱️ ${actLabel}` : `⌨️ ${actLabel}`) : "🎯 Key...")}
                        </button>
                        ${actCode ? `
                          <button type="button" class="btn-stage-def-key-clear" data-block-id="${b.id}" data-stage-index="${sIdx}" style="font-size: 0.60rem; color: #ef4444; background: transparent; border: none; cursor: pointer; padding: 0 2px; line-height: 1;" title="Clear stage activation key">✕</button>
                        ` : ""}
                      </div>

                      <!-- Mode -->
                      <select class="block-stage-def-mode dev-select" data-block-id="${b.id}" data-stage-index="${sIdx}" style="font-size: 0.66rem; background: #090d16; color: #e2e8f0; border: 1px solid rgba(148, 163, 184, 0.3); border-radius: 4px; padding: 2px 5px;" title="Switch: stays active until another stage is picked. Toggle: pressing key again returns to Default stage. One-Shot: returns to Default after action release.">
                        <option value="switch" ${modeVal === "switch" ? "selected" : ""}>Switch</option>
                        <option value="toggle" ${modeVal === "toggle" ? "selected" : ""}>Toggle</option>
                        <option value="oneShot" ${modeVal === "oneShot" ? "selected" : ""}>One-Shot</option>
                      </select>

                      <!-- Default -->
                      <label style="display: inline-flex; align-items: center; gap: 3px; font-size: 0.64rem; color: ${def.isDefault ? "#c084fc" : "#94a3b8"}; cursor: pointer; user-select: none;" title="Default stage on spawn and target when Toggle/One-Shot turns off">
                        <input type="checkbox" class="block-stage-def-default" data-block-id="${b.id}" data-stage-index="${sIdx}" ${def.isDefault ? "checked" : ""} style="cursor: pointer; accent-color: #a855f7;" />
                        <span>Default</span>
                      </label>

                      <!-- Scroll Wheel -->
                      <label style="display: inline-flex; align-items: center; gap: 3px; font-size: 0.64rem; color: ${def.inScrollWheel !== false ? "#38bdf8" : "#64748b"}; cursor: pointer; user-select: none;" title="Include Stage #${sIdx} in mouse wheel cycling">
                        <input type="checkbox" class="block-stage-def-wheel" data-block-id="${b.id}" data-stage-index="${sIdx}" ${def.inScrollWheel !== false ? "checked" : ""} style="cursor: pointer; accent-color: #38bdf8;" />
                        <span>Wheel</span>
                      </label>

                      <button type="button" class="btn-stage-def-delete" data-block-id="${b.id}" data-stage-index="${sIdx}" style="font-size: 0.64rem; color: #ef4444; background: rgba(239, 68, 68, 0.12); border: 1px solid rgba(239, 68, 68, 0.35); border-radius: 3px; cursor: pointer; padding: 1px 5px;" title="Remove Stage #${sIdx}">✕</button>
                    </div>
                    <div style="font-size: 0.60rem; color: ${connected.length > 0 ? "#cbd5e1" : "#64748b"}; padding-left: 4px;">
                      <strong>Connected:</strong> ${connected.length > 0 ? this.escHtml(connected.join(", ")) : "<em>None on this creature (auto-skipped in gameplay) — set any control slot to Staged → #" + sIdx + "</em>"}
                    </div>
                  </div>
                `;
        }).join("")}
            </div>

            <div style="font-size: 0.66rem; color: #94a3b8;">
              Scroll Wheel loops through stages with <strong>Wheel</strong> checked and displays the Stage Scroll HUD on screen.
            </div>
            <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(185px, 1fr)); gap: 8px; align-items: center;">
              <label style="display: flex; flex-direction: column; gap: 3px; font-size: 0.64rem; color: #94a3b8; font-weight: 600;">
                <span>🖱️ Wheel Direction</span>
                <select class="block-stage-scroller-cycle dev-select" data-block-id="${b.id}" style="font-size: 0.70rem; padding: 3px 6px; background: #0f172a; color: #e9d5ff; border: 1px solid rgba(168,85,247,0.45); border-radius: 4px;">
                  <option value="normal" ${scrollCycle === "normal" ? "selected" : ""}>On (Scroll Down → Next)</option>
                  <option value="inverted" ${scrollCycle === "inverted" ? "selected" : ""}>Inverted (Scroll Up → Next)</option>
                  <option value="disabled" ${scrollCycle === "disabled" ? "selected" : ""}>Off</option>
                </select>
              </label>
              <label style="display: flex; flex-direction: column; gap: 3px; font-size: 0.64rem; color: #94a3b8; font-weight: 600;">
                <span>Notches / Stage</span>
                <input type="number" class="block-stage-scroller-notches" data-block-id="${b.id}" min="1" max="10" step="1" value="${notchesPerStage}" title="Number of scroll wheel clicks required to switch 1 stage (higher values help compensate for sensitive or low-quality scroll wheels)" style="font-size: 0.70rem; padding: 3px 6px; background: #0f172a; color: #e9d5ff; border: 1px solid rgba(168,85,247,0.45); border-radius: 4px; width: 100%; box-sizing: border-box;" />
              </label>
              <label style="display: flex; flex-direction: column; gap: 3px; font-size: 0.64rem; color: #94a3b8; font-weight: 600;">
                <span>HUD Placement</span>
                <select class="block-stage-scroller-placement dev-select" data-block-id="${b.id}" style="font-size: 0.70rem; padding: 3px 6px; background: #0f172a; color: #e9d5ff; border: 1px solid rgba(168,85,247,0.45); border-radius: 4px;">
                  <option value="cursor" ${hudPlacement === "cursor" ? "selected" : ""}>Follow Cursor</option>
                  <option value="screen" ${hudPlacement === "screen" ? "selected" : ""}>Stick to Screen (Middle Right)</option>
                </select>
              </label>
              <label style="display: flex; flex-direction: column; gap: 3px; font-size: 0.64rem; color: #94a3b8; font-weight: 600;">
                <span>HUD Style</span>
                <select class="block-stage-scroller-layout dev-select" data-block-id="${b.id}" style="font-size: 0.70rem; padding: 3px 6px; background: #0f172a; color: #e9d5ff; border: 1px solid rgba(168,85,247,0.45); border-radius: 4px;">
                  <option value="carousel" ${hudLayout === "carousel" ? "selected" : ""}>Reorder (Center Active)</option>
                  <option value="fixed" ${hudLayout === "fixed" ? "selected" : ""}>Fixed Order (Move Selection)</option>
                </select>
              </label>
              <label style="display: inline-flex; align-items: center; gap: 6px; font-size: 0.70rem; font-weight: 600; color: #e9d5ff; padding: 6px 8px; border-radius: 4px; background: #0f172a; border: 1px solid rgba(168,85,247,0.45); cursor: pointer; align-self: end;">
                <input type="checkbox" class="block-stage-scroller-icon-only" data-block-id="${b.id}" ${hudIconOnly ? "checked" : ""} style="accent-color: #c084fc; cursor: pointer;" />
                <span>Emojis Only</span>
              </label>
            </div>
          </div>
        `;
      }

      case "stanceAbilityGate": {
        const b = block as StanceAbilityGateControlBlock;
        const whenStances: StanceGateMode[] = Array.isArray(b.whenStances) ? b.whenStances : ["roll"];
        const disabledTypes: StanceGateTargetBlockType[] = Array.isArray(b.disabledBlockTypes) ? b.disabledBlockTypes : ["melee"];
        const stanceOptions: { id: StanceGateMode; label: string }[] = [
          { id: "roll", label: "🌀 Roll Mode" },
          { id: "walk", label: "🏃 Walk Mode" },
          { id: "fly", label: "🪽 Fly Mode" },
        ];
        const targetOptions: { id: StanceGateTargetBlockType; label: string }[] = [
          { id: "melee", label: "🥊 Melee" },
          { id: "telepunch", label: "🔮 Telepunch" },
          { id: "slam", label: "💥 Ground Slam" },
          { id: "laser", label: "☢️ Laser" },
          { id: "throw", label: "⚾ Throw" },
          { id: "itemInteraction", label: "📦 Items / Gun" },
          { id: "jump", label: "🦘 Jump" },
          { id: "vomit", label: "🤮 Vomit" },
          { id: "grapple", label: "🪢 Grapple" },
          { id: "telekinesis", label: "🔮 Telekinesis" },
          { id: "flight", label: "🪽 Flight" },
          { id: "walkSprint", label: "🏃 Walk & Sprint" },
          { id: "rollMovement", label: "🌀 Roll Movement" },
        ];
        return `
          <div style="display: flex; flex-direction: column; gap: 10px;">
            <div style="font-size: 0.68rem; color: #94a3b8;">
              Automatically disables selected control modules whenever the creature is in any checked locomotion stance.
            </div>
            <div style="display: flex; flex-direction: column; gap: 4px;">
              <span style="font-size: 0.62rem; font-weight: 700; color: #cbd5e1; text-transform: uppercase;">When in Stance(s)</span>
              <div style="display: flex; flex-wrap: wrap; gap: 6px;">
                ${stanceOptions.map((st) => {
          const checked = whenStances.includes(st.id);
          return `
                    <label style="display: inline-flex; align-items: center; gap: 5px; font-size: 0.70rem; padding: 3px 8px; border-radius: 4px; cursor: pointer; background: ${checked ? "rgba(56,189,248,0.18)" : "rgba(15,23,42,0.7)"}; border: 1px solid ${checked ? "rgba(56,189,248,0.55)" : "rgba(148,163,184,0.22)"}; color: ${checked ? "#e0f2fe" : "#94a3b8"};">
                      <input type="checkbox" class="block-stance-gate-stance" data-block-id="${b.id}" data-stance="${st.id}" ${checked ? "checked" : ""} />
                      <span>${st.label}</span>
                    </label>
                  `;
        }).join("")}
              </div>
            </div>
            <div style="display: flex; flex-direction: column; gap: 4px; padding-top: 6px; border-top: 1px dashed rgba(148,163,184,0.2);">
              <span style="font-size: 0.62rem; font-weight: 700; color: #fca5a5; text-transform: uppercase;">Disable Control Modules</span>
              <div style="display: flex; flex-wrap: wrap; gap: 6px;">
                ${targetOptions.map((tgt) => {
          const checked = disabledTypes.includes(tgt.id);
          return `
                    <label style="display: inline-flex; align-items: center; gap: 5px; font-size: 0.68rem; padding: 3px 8px; border-radius: 4px; cursor: pointer; background: ${checked ? "rgba(239,68,68,0.18)" : "rgba(15,23,42,0.7)"}; border: 1px solid ${checked ? "rgba(239,68,68,0.55)" : "rgba(148,163,184,0.22)"}; color: ${checked ? "#fecaca" : "#94a3b8"};">
                      <input type="checkbox" class="block-stance-gate-target" data-block-id="${b.id}" data-target="${tgt.id}" ${checked ? "checked" : ""} />
                      <span>${tgt.label}</span>
                    </label>
                  `;
        }).join("")}
              </div>
            </div>
          </div>
        `;
      }
    }
    return "";
  }

  private static escHtml(str: string): string {
    return (str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  private static getActiveCursorPresets(
    schema: ControlSchema | null | undefined,
    sourceBlockId?: string
  ): {
    cursorPresets: StickCursorPreset[];
    rawVectorPresets: RawVectorPreset[];
  } {
    const gpBlocks = schema?.gamepad?.blocks || [];
    const rawCursor = gpBlocks.find((b) => b && b.type === "cursor") as CursorControlBlock | undefined;
    const ownerPrefabId = this.getTargetPrefabId(this.modalChar);
    const localResolvedCursor = rawCursor
      ? ControlBlockInheritance.resolveBlock(rawCursor, "gamepad", ownerPrefabId)
      : undefined;
    const sourceBlock = sourceBlockId ? gpBlocks.find((b) => b && b.id === sourceBlockId) : undefined;
    const resolvedCursor = ControlBlockInheritance.resolvePresetCursorBlockForBlock(
      sourceBlock,
      localResolvedCursor,
      "gamepad",
      ownerPrefabId
    );
    const cursorPresets =
      resolvedCursor?.cursorPresets && resolvedCursor.cursorPresets.length > 0
        ? resolvedCursor.cursorPresets
        : DEFAULT_STICK_CURSOR_PRESETS;
    const rawVectorPresets =
      resolvedCursor?.rawVectorPresets && resolvedCursor.rawVectorPresets.length > 0
        ? resolvedCursor.rawVectorPresets
        : DEFAULT_RAW_VECTOR_PRESETS;
    return { cursorPresets, rawVectorPresets };
  }

  private static renderControllerAimSettings(
    blockId: string,
    overrideField: string,
    overrideValue: "inherit" | "cursor" | "rawVector" | undefined,
    cursorPresetField: string,
    cursorPresetId: string | undefined,
    rawPresetField: string,
    rawPresetId: string | undefined,
    label: string
  ): string {
    if (this.activeTab !== "gamepad") return "";
    const curOverride = overrideValue || "inherit";
    const schema = this.workingSchema || (this.modalChar ? this.getActiveSchema(this.modalChar) : null);
    const { cursorPresets, rawVectorPresets } = this.getActiveCursorPresets(schema, blockId);
    return `
      <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(175px, 1fr)); gap: 8px; padding-top: 6px; border-top: 1px dashed rgba(148, 163, 184, 0.18);">
        <div style="display: flex; flex-direction: column; gap: 3px;">
          <span style="font-size: 0.60rem; font-weight: 700; color: #94a3b8; text-transform: uppercase;">${label}</span>
          <select class="block-aim-mode-override dev-select" data-block-id="${blockId}" data-field="${overrideField}" style="font-size: 0.68rem; padding: 2px 6px; background: #0f172a; color: #e2e8f0; border: 1px solid rgba(56,189,248,0.35); border-radius: 3px;">
            <option value="inherit" ${curOverride === "inherit" ? "selected" : ""}>🔄 Inherit Manual Mode</option>
            <option value="rawVector" ${curOverride === "rawVector" ? "selected" : ""}>🕹️ Auto Raw Vector Mode</option>
            <option value="cursor" ${curOverride === "cursor" ? "selected" : ""}>🖱️ Auto Cursor Mode</option>
          </select>
        </div>
        <div style="display: flex; flex-direction: column; gap: 3px;">
          <span style="font-size: 0.60rem; font-weight: 700; color: #94a3b8; text-transform: uppercase;">Stick Cursor Preset</span>
          <select class="block-aim-preset-select dev-select" data-block-id="${blockId}" data-field="${cursorPresetField}" style="font-size: 0.68rem; padding: 2px 6px; background: #0f172a; color: #e2e8f0; border: 1px solid rgba(56,189,248,0.35); border-radius: 3px;">
            <option value="" ${!cursorPresetId ? "selected" : ""}>Default (Cursor Module)</option>
            ${cursorPresets.map((p) => `<option value="${this.escHtml(p.id)}" ${cursorPresetId === p.id ? "selected" : ""}>🖱️ ${this.escHtml(p.name)}</option>`).join("")}
          </select>
        </div>
        <div style="display: flex; flex-direction: column; gap: 3px;">
          <span style="font-size: 0.60rem; font-weight: 700; color: #94a3b8; text-transform: uppercase;">Raw Vector Preset</span>
          <select class="block-aim-preset-select dev-select" data-block-id="${blockId}" data-field="${rawPresetField}" style="font-size: 0.68rem; padding: 2px 6px; background: #0f172a; color: #e2e8f0; border: 1px solid rgba(168,85,247,0.35); border-radius: 3px;">
            <option value="" ${!rawPresetId ? "selected" : ""}>Default (Full Screen Warped)</option>
            ${rawVectorPresets.map((p) => `<option value="${this.escHtml(p.id)}" ${rawPresetId === p.id ? "selected" : ""}>🕹️ ${this.escHtml(p.name)}</option>`).join("")}
          </select>
        </div>
      </div>
    `;
  }

  private static readonly CONTROL_BLOCK_CATEGORIES: ReadonlyArray<{
    id: string;
    label: string;
    icon: string;
    types: readonly string[];
  }> = [
      {
        id: "movement",
        label: "Movement",
        icon: "🏃",
        types: ["walkSprint", "locomotion", "rollMovement", "locomotionStance", "jump", "flight"],
      },
      {
        id: "attack",
        label: "Attack & Combat",
        icon: "⚔️",
        types: ["melee", "laser", "telepunch", "slam", "vomit"],
      },
      {
        id: "interaction",
        label: "Object Interaction",
        icon: "✋",
        types: ["itemInteraction", "grapple", "throw", "telekinesis"],
      },
      {
        id: "aiming",
        label: "Aiming & Cursor",
        icon: "🎯",
        types: ["cursor", "facing"],
      },
      {
        id: "misc",
        label: "Stages & Misc",
        icon: "🧩",
        types: ["stageScroller", "stanceAbilityGate"],
      },
    ];

  private static getControlBlockCategoryMeta(type: string): {
    catIndex: number;
    itemIndex: number;
    id: string;
    label: string;
    icon: string;
  } {
    for (let catIndex = 0; catIndex < this.CONTROL_BLOCK_CATEGORIES.length; catIndex++) {
      const cat = this.CONTROL_BLOCK_CATEGORIES[catIndex];
      const itemIndex = cat.types.indexOf(type);
      if (itemIndex !== -1) {
        return { catIndex, itemIndex, id: cat.id, label: cat.label, icon: cat.icon };
      }
    }
    const miscIdx = this.CONTROL_BLOCK_CATEGORIES.length - 1;
    const misc = this.CONTROL_BLOCK_CATEGORIES[miscIdx];
    return { catIndex: miscIdx, itemIndex: Number.MAX_SAFE_INTEGER, id: misc.id, label: misc.label, icon: misc.icon };
  }

  private static renderBlocksHtml(schema: ControlSchema): string {
    const blocks = this.getActiveBlocks(schema);
    const isGamepad = this.activeTab === "gamepad";
    const isTouch = this.activeTab === "touch";
    const channel: BlockDeviceChannel = isTouch ? "touch" : (isGamepad ? "gamepad" : "keyboardMouse");
    const resolvedList = ControlBlockInheritance.resolveBlocks(blocks, channel, this.getTargetPrefabId(this.modalChar));
    this.activeResolvedBlocks = resolvedList;
    this.activeStageDefinitions = resolveStageDefinitions(resolvedList);

    const sortedEntries = blocks
      .map((block, originalIndex) => ({
        block,
        originalIndex,
        meta: this.getControlBlockCategoryMeta(block.type),
      }))
      .sort(
        (a, b) =>
          a.meta.catIndex - b.meta.catIndex ||
          a.meta.itemIndex - b.meta.itemIndex ||
          a.originalIndex - b.originalIndex
      );

    return `
      <div style="display: flex; flex-direction: column; gap: 10px;">
        <!-- Header with Add Control Module dropdown -->
        <div style="display: flex; justify-content: space-between; align-items: center; background: rgba(15, 23, 42, 0.85); border: 1px solid rgba(148, 163, 184, 0.2); border-radius: 6px; padding: 8px 14px;">
          <div style="font-size: 0.74rem; color: #cbd5e1;">
            <strong style="color: #38bdf8;">${isTouch ? "📱 Mobile Touch Modular Controls" : (isGamepad ? "🎮 Gamepad Modular Controls" : "🧱 Modular Control System")}:</strong>
            ${isTouch ? "Connect any capability module below to your Mobile Screen UI elements (joysticks, rings, buttons, trackpads) using dropdowns." : (isGamepad ? "Configure controller bindings with prebuilt capability modules. Click any slot to bind by pressing a controller button/trigger or key, or click <strong>✕</strong> to clear/disable." : "Each capability has its own self-contained block with prebuilt logic. Click any slot to rebind, or click <strong>✕</strong> to clear/disable.")}
          </div>
          <div style="display: flex; gap: 8px; align-items: center; flex-wrap: wrap;">
            <select id="select-add-control-block" class="dev-select" style="font-size: 0.72rem; font-weight: 700; padding: 4px 8px; background: rgba(56,189,248,0.15); border: 1px solid #38bdf8; color: #38bdf8; border-radius: 4px;">
              <option value="" disabled selected>+ Add Control Module...</option>
              <optgroup label="🏃 Movement">
                <option value="walkSprint">+ Walk &amp; Sprint (Movement &amp; Speed)</option>
                <option value="rollMovement">+ Roll Movement &amp; Brake (Spin &amp; Torque)</option>
                <option value="locomotionStance">+ Locomotion Stance Switcher (Walk, Roll, Fly)</option>
                <option value="jump">+ Jump (Vertical Leap)</option>
                <option value="flight">+ Flight &amp; Glide (Ascend, Descend, Toggle)</option>
              </optgroup>
              <optgroup label="⚔️ Attack &amp; Combat">
                <option value="melee">+ Melee Combat</option>
                <option value="laser">+ Laser Beam</option>
                <option value="telepunch">+ Telepunch (Psychokinetic Wave)</option>
                <option value="slam">+ Ground Slam (Airborne Falling Shockwave)</option>
                <option value="vomit">+ Projectile Vomit</option>
              </optgroup>
              <optgroup label="✋ Object Interaction">
                <option value="itemInteraction">+ Item Interaction (Pickup, Drop, Swap, Eat)</option>
                <option value="grapple">+ Grapple &amp; Shove (Tether Grab, Release, Shove)</option>
                <option value="throw">+ Throwing &amp; Ballistics</option>
                <option value="telekinesis">+ Telekinesis (Object Control Mode, Grab, Fling)</option>
              </optgroup>
              <optgroup label="🎯 Aiming &amp; Cursor">
                <option value="cursor">+ Game Cursor / Reticle (Mouse / Stick Cursor)</option>
                <option value="facing">+ Heading / Facing Angle</option>
              </optgroup>
              <optgroup label="🧩 Stages &amp; Misc">
                <option value="stageScroller">+ Stages &amp; Scroller (Stage Keys, Toggle &amp; Wheel)</option>
                <option value="stanceAbilityGate">+ Stance Ability Gate (Disable Modules in Mode)</option>
              </optgroup>
            </select>
          </div>
        </div>

        ${isGamepad ? (() => {
        const lerpCfg = getGlobalGamepadStickLerp();
        const leftLerp = lerpCfg.leftStick;
        const rightLerp = lerpCfg.rightStick;
        const renderStickPanel = (stickKey: "leftStick" | "rightStick", label: string, cfg?: { enabled?: boolean; speed?: number }) => {
          const enabled = cfg?.enabled === true;
          const speed = Number.isFinite(cfg?.speed) ? Math.max(1, Math.min(100, Number(cfg?.speed))) : 22;
          return `
            <div style="flex: 1 1 220px; background: rgba(15, 23, 42, 0.72); border: 1px solid rgba(148, 163, 184, 0.22); border-radius: 5px; padding: 8px 10px; display: flex; flex-direction: column; gap: 6px;">
              <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px;">
                <label style="display: inline-flex; align-items: center; gap: 6px; font-size: 0.73rem; font-weight: 700; color: #e2e8f0; cursor: pointer;">
                  <input type="checkbox" class="gp-stick-lerp-enabled" data-stick="${stickKey}" ${enabled ? "checked" : ""} style="cursor: pointer;" />
                  <span>${label}</span>
                </label>
                <span style="font-size: 0.65rem; font-weight: 700; color: ${enabled ? "#38bdf8" : "#64748b"};">${enabled ? "ON" : "OFF"}</span>
              </div>
              <label style="display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 0.7rem; color: ${enabled ? "#cbd5e1" : "#64748b"};">
                <span>Lerp Speed (1/s)</span>
                <input type="number" class="dev-input gp-stick-lerp-speed" data-stick="${stickKey}" min="1" max="100" step="1" value="${speed}" ${enabled ? "" : "disabled"} style="width: 72px; font-size: 0.71rem; padding: 2px 6px; text-align: right;" />
              </label>
            </div>
          `;
        };
        return `
        <!-- Global Controller Stick Smoothing (Proportional Lerp) -->
        <div id="gamepad-stick-lerp-section" style="background: rgba(15, 23, 42, 0.85); border: 1px solid rgba(56, 189, 248, 0.35); border-radius: 6px; padding: 10px 14px; display: flex; flex-direction: column; gap: 8px;">
          <div style="display: flex; flex-direction: column; gap: 2px;">
            <div style="font-size: 0.75rem; font-weight: 700; color: #38bdf8;">🎛️ Stick Smoothing (Proportional Lerp — Global)</div>
            <div style="font-size: 0.69rem; color: #94a3b8;">Global — applies to all characters &amp; controllers (not saved per control schema). Moves each stick faster the farther it is from the target to absorb brief snapback rebounds on quick release.</div>
          </div>
          <div style="display: flex; gap: 10px; flex-wrap: wrap;">
            ${renderStickPanel("leftStick", "Left Stick", leftLerp)}
            ${renderStickPanel("rightStick", "Right Stick", rightLerp)}
          </div>
        </div>
        `;
      })() : ""}

        <!-- Blocks Container -->
        <div id="control-blocks-container" style="display: flex; flex-direction: column; gap: 10px;">
          ${(() => {
        const deviceChannel: BlockDeviceChannel = isTouch ? "touch" : (isGamepad ? "gamepad" : "keyboardMouse");
        const targetPrefabId = this.getTargetPrefabId(this.modalChar);
        const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
        return sortedEntries.length === 0 ? `
            <div style="text-align: center; color: #64748b; font-size: 0.76rem; padding: 24px; background: rgba(0,0,0,0.2); border-radius: 6px; border: 1px dashed rgba(148,163,184,0.2);">
              No control blocks assigned. Select an option from "+ Add Control Module" to assign controls!
            </div>
          ` : sortedEntries.map(({ block: b, meta }) => {
          const resolvedBlock = ControlBlockInheritance.resolveBlock(b, deviceChannel, targetPrefabId, true);
          const status = ControlBlockInheritance.getInheritanceStatus(b, deviceChannel, targetPrefabId);
          const candidates = ControlBlockInheritance.getInheritanceCandidates(b.type, deviceChannel, targetPrefabId);
          const dependents = ControlBlockInheritance.getDependentPrefabs(targetPrefabId, b.type, deviceChannel);
          const typeIcons: Record<string, string> = {
            walkSprint: "🏃",
            locomotion: "🏃",
            rollMovement: "🌀",
            locomotionStance: "🔄",
            stanceAbilityGate: "🚫",
            cursor: "🖱️",
            jump: "🦘",
            flight: "🪽",
            telekinesis: "🔮",
            grapple: "🪢",
            itemInteraction: "📦",
            throw: "⚾",
            melee: "🥊",
            telepunch: "🔮",
            slam: "💥",
            vomit: "🤮",
            laser: "☢️",
            facing: "🎯",
            stageScroller: "🖱️",
          };
          const icon = typeIcons[b.type] || "🎮";
          const cardBorder = !b.enabled
            ? "rgba(239, 68, 68, 0.25)"
            : status.isInheriting
              ? "rgba(167, 139, 250, 0.45)"
              : "rgba(148, 163, 184, 0.25)";

          return `
              <div class="control-block-card" data-block-id="${b.id}" style="
                display: flex;
                flex-direction: column;
                gap: 8px;
                background: rgba(15, 23, 42, 0.85);
                border: 1px solid ${cardBorder};
                border-radius: 6px;
                padding: 10px 14px;
                box-shadow: 0 2px 6px rgba(0,0,0,0.25);
                opacity: ${b.enabled ? "1" : "0.6"};
              ">
                <!-- Block Header -->
                <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; border-bottom: 1px solid rgba(148, 163, 184, 0.15); padding-bottom: 6px;">
                  <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                    <span style="font-size: 0.90rem;">${icon}</span>
                    <span style="font-size: 0.78rem; font-weight: 700; color: #f8fafc;">${b.name || b.type.toUpperCase()}</span>
                    <span style="font-size: 0.60rem; padding: 1px 5px; background: rgba(56,189,248,0.15); color: #38bdf8; border-radius: 3px; font-weight: 700; text-transform: uppercase;">${b.type}</span>
                    <span style="font-size: 0.58rem; padding: 1px 5px; background: rgba(148,163,184,0.12); border: 1px solid rgba(148,163,184,0.22); color: #cbd5e1; border-radius: 3px; font-weight: 600;">${meta.icon} ${meta.label}</span>
                    ${dependents.length > 0 ? `
                      <span style="font-size: 0.60rem; padding: 1px 6px; background: rgba(16, 185, 129, 0.14); border: 1px solid rgba(16, 185, 129, 0.35); color: #6ee7b7; border-radius: 4px; font-weight: 600;" title="Changes to this module live-update these schemas">
                        📡 Shared by: ${esc(dependents.map((d) => d.prefabName).join(", "))}
                      </span>
                    ` : ""}
                  </div>
                  <div style="display: flex; align-items: center; gap: 8px;">
                    <label style="display: flex; align-items: center; gap: 4px; font-size: 0.68rem; color: #94a3b8; cursor: pointer;">
                      <input type="checkbox" class="block-toggle-enabled" data-block-id="${b.id}" ${b.enabled ? "checked" : ""} />
                      <span>Enabled</span>
                    </label>
                    <button class="btn-block-delete btn-secondary-action" data-block-id="${b.id}" type="button" style="
                      font-size: 0.66rem;
                      color: #ef4444;
                      padding: 2px 6px;
                      border: 1px solid rgba(239, 68, 68, 0.3);
                      background: rgba(239, 68, 68, 0.1);
                      border-radius: 3px;
                      cursor: pointer;
                    " title="Remove this control module">🗑️ Remove</button>
                  </div>
                </div>

                <!-- Inheritance Bar -->
                <div style="display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; padding: 5px 8px; background: ${status.isInheriting ? "rgba(139, 92, 246, 0.10)" : "rgba(255, 255, 255, 0.03)"}; border: 1px solid ${status.isInheriting ? "rgba(167, 139, 250, 0.3)" : "rgba(148, 163, 184, 0.12)"}; border-radius: 4px;">
                  <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
                    <span style="font-size: 0.64rem; font-weight: 700; color: ${status.isInheriting ? "#c4b5fd" : "#94a3b8"};">🔗 Inherit from:</span>
                    <select class="block-inherit-source dev-select" data-block-id="${b.id}" style="font-size: 0.68rem; padding: 2px 6px; background: #0f172a; color: #f8fafc; border: 1px solid ${status.isInheriting ? "rgba(167, 139, 250, 0.5)" : "rgba(148, 163, 184, 0.28)"}; border-radius: 4px;">
                      <option value="" ${!b.inheritFromPrefabId ? "selected" : ""}>None (Local / Independent)</option>
                      ${candidates.map((c) => {
            const isSelected = b.inheritFromPrefabId === c.prefabId;
            const canSelect = (c.hasMatchingBlock && !c.wouldCycle) || isSelected;
            const suffix = !c.hasMatchingBlock
              ? ` (no ${b.type} module)`
              : c.wouldCycle
                ? " (cycle)"
                : "";
            return `<option value="${esc(c.prefabId)}" ${isSelected ? "selected" : ""} ${canSelect ? "" : "disabled"}>${esc(c.label + suffix)}</option>`;
          }).join("")}
                    </select>
                  </div>
                  ${status.isInheriting ? `
                    <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
                      ${status.parentMissing ? `
                        <span style="font-size: 0.62rem; color: #f59e0b; background: rgba(245, 158, 11, 0.12); border: 1px solid rgba(245, 158, 11, 0.35); border-radius: 4px; padding: 1px 6px; font-weight: 600;">
                          ⚠️ Source module missing — using local fallback
                        </span>
                      ` : status.overriddenFields.length === 0 ? `
                        <span style="font-size: 0.62rem; color: #c4b5fd; background: rgba(139, 92, 246, 0.15); border: 1px solid rgba(167, 139, 250, 0.3); border-radius: 4px; padding: 1px 6px; font-weight: 600;">
                          ✨ Shared with ${esc(status.parentLabel || "")} (edits update parent &amp; all linked schemas)
                        </span>
                      ` : `
                        <span style="font-size: 0.60rem; color: #fbbf24; font-weight: 700;">Overrides:</span>
                        ${status.overriddenFields.map((f) => `
                          <button type="button" class="btn-block-reset-single-override" data-block-id="${b.id}" data-field-key="${esc(f)}" style="font-size: 0.60rem; padding: 1px 5px; background: rgba(251, 191, 36, 0.14); border: 1px solid rgba(251, 191, 36, 0.4); color: #fde68a; border-radius: 3px; cursor: pointer; font-weight: 600;" title="Revert '${esc(f)}' to inherited value">${esc(f)} ✕</button>
                        `).join("")}
                        <button type="button" class="btn-block-reset-overrides" data-block-id="${b.id}" style="font-size: 0.60rem; padding: 2px 6px; background: rgba(139, 92, 246, 0.18); border: 1px solid rgba(167, 139, 250, 0.45); color: #ddd6fe; border-radius: 3px; cursor: pointer; font-weight: 600;" title="Clear all local overrides and inherit all settings">↺ Reset All</button>
                      `}
                    </div>
                  ` : ""}
                </div>

                <!-- Block Body -->
                <div class="control-block-body">
                  ${this.renderTouchVectorBindingsForBlock(resolvedBlock)}
                  ${this.renderBlockBodyHtml(resolvedBlock)}
                </div>
              </div>
            `;
        }).join("");
      })()}
        </div>
      </div>
    `;
  }

  private static startBlockKeyListening(
    blockId: string,
    slotName: string,
    gateIdx?: number,
    isMoveKey?: "upKey" | "downKey" | "leftKey" | "rightKey" | "reverseKey" | "strafeLeftKey" | "strafeRightKey",
    isStageKey?: boolean,
    stageDefIndex?: number
  ): void {
    if (this.recorderCleanup) {
      this.recorderCleanup();
      this.recorderCleanup = null;
    }

    this.listeningBlockTarget = { blockId, slotName, gateIdx, isMoveKey, isStageKey, stageDefIndex };
    this.renderActiveView();

    const commitTrigger = (code: string) => {
      const schema = this.workingSchema;
      if (!schema) return;
      const blocks = this.getActiveBlocks(schema);
      const rawBlock = blocks.find((b) => b.id === blockId);
      if (!rawBlock) return;
      const deviceChannel: BlockDeviceChannel = this.activeTab === "touch" ? "touch" : (this.activeTab === "gamepad" ? "gamepad" : "keyboardMouse");
      const targetPrefabId = this.getTargetPrefabId(this.modalChar);
      const block = ControlBlockInheritance.createOverrideTrackingProxy(
        rawBlock,
        deviceChannel,
        targetPrefabId,
        (rootPrefabId, affectedPrefabIds) => this.handleParentBlockMutation(rootPrefabId, affectedPrefabIds)
      );

      if (stageDefIndex !== undefined && block.type === "stageScroller") {
        const scroller = this.ensureStageScrollerWithStages(blocks, deviceChannel, targetPrefabId);
        const list = Array.isArray(scroller.stages) ? scroller.stages.map((d) => ({ ...d })) : [];
        const entry = list.find((d) => Math.trunc(d.index) === Math.trunc(stageDefIndex));
        if (entry) {
          entry.activationCode = code;
          scroller.stages = list;
        }
      } else if (isMoveKey && (block.type === "locomotion" || block.type === "walkSprint" || block.type === "rollMovement" || block.type === "flight")) {
        const loco = block as WalkSprintControlBlock | RollMovementControlBlock | FlightControlBlock;
        if (isMoveKey === "reverseKey" || isMoveKey === "strafeLeftKey" || isMoveKey === "strafeRightKey") {
          (loco as any)[isMoveKey] = code;
        } else {
          loco.moveKeys = loco.moveKeys || {};
          loco.moveKeys[isMoveKey] = code;
        }
      } else {
        const slot = (block as any)[slotName] as BlockInputSlot | undefined;
        if (isStageKey) {
          if (slot) {
            slot.inputMode = "staged";
            slot.stageCode = code;
            slot.stageMode = slot.stageMode || "switch";
          } else {
            (block as any)[slotName] = { code: null, inputMode: "staged", stageCode: code, stageMode: "switch" };
          }
        } else if (gateIdx !== undefined) {
          if (slot && slot.gateButtons) {
            slot.gateButtons[gateIdx] = code;
          }
        } else {
          if (slot) {
            const wasUnset = !isSlotSet(slot);
            slot.code = code;
            if (wasUnset && slot.showInLegend === false) {
              delete slot.showInLegend;
            }
          } else {
            (block as any)[slotName] = { code };
          }
        }
      }

      ControlsInspector.syncLiveWorkingSchema();
      cleanup();
      this.listeningBlockTarget = null;
      this.renderActiveView();
    };

    let isGamepadPolling = true;
    let animId: number | null = null;
    const pollGamepad = () => {
      if (!isGamepadPolling) return;
      const gamepads = typeof navigator.getGamepads === "function" ? navigator.getGamepads() : [];
      for (let g = 0; g < gamepads.length; g++) {
        const gp = gamepads[g];
        if (!gp) continue;
        for (let b = 0; b < gp.buttons.length; b++) {
          if (gp.buttons[b].pressed || gp.buttons[b].value > 0.5) {
            const code = ControlSchemaArbiter.formatGamepadButtonIndex(b);
            commitTrigger(code);
            return;
          }
        }
      }
      animId = requestAnimationFrame(pollGamepad);
    };
    animId = requestAnimationFrame(pollGamepad);

    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.code === "Escape") {
        cleanup();
        this.listeningBlockTarget = null;
        this.renderActiveView();
        return;
      }
      commitTrigger(e.code);
    };

    const onMouseDown = (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const buttonMap: Record<number, string> = {
        0: "MouseLeft",
        1: "MouseMiddle",
        2: "MouseRight",
        3: "MouseBack",
        4: "MouseForward",
      };
      commitTrigger(buttonMap[e.button] || `MouseButton${e.button}`);
    };

    const cleanup = () => {
      isGamepadPolling = false;
      if (animId !== null) cancelAnimationFrame(animId);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("mousedown", onMouseDown, true);
      if (this.popoutWindow && !this.popoutWindow.closed) {
        this.popoutWindow.removeEventListener("keydown", onKeyDown, true);
        this.popoutWindow.removeEventListener("mousedown", onMouseDown, true);
      }
      this.recorderCleanup = null;
    };

    this.recorderCleanup = cleanup;
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("mousedown", onMouseDown, true);
    if (this.popoutWindow && !this.popoutWindow.closed) {
      this.popoutWindow.addEventListener("keydown", onKeyDown, true);
      this.popoutWindow.addEventListener("mousedown", onMouseDown, true);
    }
  }

  private static renderParadigmsHtml(schema: ControlSchema): string {
    if (this.activeTab === "keyboardMouse") {
      const cfg = schema.keyboardMouse;
      const isFwd = cfg.locomotion.mode === "forwardFacingDrive";
      const fwdCode = cfg.locomotion.forwardTrigger?.code || "MouseRight";
      const isListeningFwd = this.listeningForwardTrigger;

      const renderLocoKeyRow = (label: string, keyName: "moveForwardKey" | "reverseKey" | "strafeLeftKey" | "strafeRightKey") => {
        const val = cfg.locomotion[keyName];
        const isListening = this.listeningLocoKey === keyName;
        return `
          <div style="display: flex; justify-content: space-between; align-items: center; background: rgba(15, 23, 42, 0.4); padding: 4px 8px; border-radius: 4px; border: 1px solid rgba(148, 163, 184, 0.18);">
            <span style="font-size: 0.74rem; color: #94a3b8; font-weight: 500;">${label}:</span>
            <div style="display: flex; gap: 4px; align-items: center;">
              <button data-loco-key="${keyName}" class="btn-bind-loco-key btn-secondary-action" style="font-size: 0.74rem; padding: 2px 8px; font-weight: 600; border: 1px solid rgba(148, 163, 184, 0.25); background: rgba(255, 255, 255, 0.05); ${isListening ? "background: #ef4444; color: #fff; animation: pulse 1s infinite;" : (val ? "color: #ffffff;" : "color: #64748b; font-style: italic;")}">
                ${isListening ? "🔴 Press key..." : (val ? `⌨️ ${val}` : "(Unbound)")}
              </button>
              ${val ? `<button data-clear-loco-key="${keyName}" class="btn-clear-loco-key btn-icon" style="padding: 2px 6px; font-size: 0.70rem; color: #94a3b8; background: transparent; border: 1px solid rgba(148, 163, 184, 0.2);" title="Unbind key">✕</button>` : ""}
            </div>
          </div>
        `;
      };

      return `
        <div style="display: flex; flex-direction: column; gap: 8px;">
          <div style="display: flex; justify-content: space-between; align-items: center;">
            <label style="font-size: 0.76rem; color: #ffffff; font-weight: 600;">Locomotion Mode:</label>
            <select id="select-loco-mode" class="dev-select" style="width: 58%; font-size: 0.74rem; color: #ffffff; background: #0f172a; border: 1px solid rgba(148, 163, 184, 0.25);">
              <option value="directVector" ${cfg.locomotion.mode === "directVector" ? "selected" : ""}>Direct 8-Way (WASD)</option>
              <option value="forwardFacingDrive" ${isFwd ? "selected" : ""}>Forward-Facing Drive (Move to Mouse)</option>
            </select>
          </div>

          ${isFwd
          ? `
            <div style="display: flex; justify-content: space-between; align-items: center; background: rgba(255, 255, 255, 0.04); padding: 6px 8px; border-radius: 4px; border: 1px solid rgba(148, 163, 184, 0.2);">
              <span style="font-size: 0.74rem; color: #ffffff; font-weight: 600;">Forward Drive Trigger:</span>
              <button id="btn-bind-fwd-trigger" class="btn-secondary-action" style="font-size: 0.74rem; padding: 2px 8px; font-weight: 600; border: 1px solid rgba(148, 163, 184, 0.25); background: rgba(255, 255, 255, 0.05); ${isListeningFwd ? "background: #ef4444; color: #fff; animation: pulse 1s infinite;" : "color: #ffffff;"}">
                ${isListeningFwd ? "🔴 Press key/mouse..." : `⌨️ ${fwdCode}`}
              </button>
            </div>
            <div style="display: flex; flex-direction: column; gap: 4px; margin-top: 2px;">
              ${renderLocoKeyRow("Reverse (Optional)", "reverseKey")}
              ${renderLocoKeyRow("Strafe Left (Optional)", "strafeLeftKey")}
              ${renderLocoKeyRow("Strafe Right (Optional)", "strafeRightKey")}
            </div>
            <span style="font-size: 0.70rem; color: #94a3b8; line-height: 1.3;">
              Creature faces mouse cursor. Drive trigger moves forward. Reverse and strafe keys are optional — click ✕ to unbind them and free A, S, D for abilities.
            </span>
          `
          : `
            <div style="display: flex; flex-direction: column; gap: 4px;">
              ${renderLocoKeyRow("Move Forward / Up", "moveForwardKey")}
              ${renderLocoKeyRow("Move Backward / Down", "reverseKey")}
              ${renderLocoKeyRow("Strafe Left", "strafeLeftKey")}
              ${renderLocoKeyRow("Strafe Right", "strafeRightKey")}
            </div>
            <span style="font-size: 0.70rem; color: #64748b; line-height: 1.3;">
              Direct directional movement. Unbound keys will produce zero movement.
            </span>
          `
        }

          <div style="display: flex; justify-content: space-between; align-items: center;">
            <label style="font-size: 0.76rem; color: #cbd5e1; font-weight: 600;">Aiming Mode:</label>
            <select id="select-aim-mode" class="dev-select" style="width: 58%; font-size: 0.74rem;">
              <option value="faceMouseCursor" ${cfg.aiming.mode === "faceMouseCursor" ? "selected" : ""}>Face Mouse Cursor</option>
              <option value="faceMovement" ${cfg.aiming.mode === "faceMovement" ? "selected" : ""}>Face Movement Direction</option>
            </select>
          </div>
        </div>
      `;
    }

    if (this.activeTab === "gamepad") {
      const cfg = schema.gamepad;
      return `
        <div style="display: flex; flex-direction: column; gap: 8px;">
          <div style="display: flex; justify-content: space-between; align-items: center;">
            <label style="font-size: 0.76rem; color: #cbd5e1; font-weight: 600;">Left Stick Primary:</label>
            <select id="select-pad-left-primary" class="dev-select" style="width: 58%; font-size: 0.74rem;">
              <option value="directLocomotion" ${cfg.leftStick.primaryMode === "directLocomotion" ? "selected" : ""}>Direct Locomotion (Walk)</option>
              <option value="cursorSteer" ${cfg.leftStick.primaryMode === "cursorSteer" ? "selected" : ""}>Cursor Reticle Steer</option>
            </select>
          </div>

          <div style="display: flex; justify-content: space-between; align-items: center;">
            <label style="font-size: 0.76rem; color: #cbd5e1; font-weight: 600;">Dynamic Override:</label>
            <select id="select-pad-dynamic-override" class="dev-select" style="width: 58%; font-size: 0.74rem;">
              <option value="never" ${cfg.leftStick.dynamicOverride?.triggerCondition === "never" ? "selected" : ""}>Disabled (Always Primary)</option>
              <option value="whenLtHeld" ${cfg.leftStick.dynamicOverride?.triggerCondition === "whenLtHeld" ? "selected" : ""}>When Left Trigger (LT) Held</option>
              <option value="whenAiming" ${cfg.leftStick.dynamicOverride?.triggerCondition === "whenAiming" ? "selected" : ""}>When Aiming Ability (Laser/Throw)</option>
              <option value="whenHoldingItem" ${cfg.leftStick.dynamicOverride?.triggerCondition === "whenHoldingItem" ? "selected" : ""}>When Holding Any Object</option>
            </select>
          </div>

          <div style="display: flex; justify-content: space-between; align-items: center;">
            <label style="font-size: 0.76rem; color: #cbd5e1; font-weight: 600;">Right Stick:</label>
            <select id="select-pad-right-mode" class="dev-select" style="width: 58%; font-size: 0.74rem;">
              <option value="twinStickAim" ${cfg.rightStick.mode === "twinStickAim" ? "selected" : ""}>Twin Stick 360 Aim</option>
              <option value="disabled" ${cfg.rightStick.mode === "disabled" ? "selected" : ""}>Disabled</option>
            </select>
          </div>
        </div>
      `;
    }

    // Touch
    return `
      <div style="display: flex; flex-direction: column; gap: 6px;">
        <span style="font-size: 0.76rem; color: #38bdf8; font-weight: 600;">📱 Mobile Virtual Joysticks & Action Buttons</span>
        <span style="font-size: 0.70rem; color: #94a3b8; line-height: 1.3;">
          Supports multi-joystick layouts with concentric walk/sprint rings, dynamic follow-drag centers, tap-to-trigger actions, and responsive screen anchors.
        </span>
      </div>
    `;
  }

  private static renderRulesListHtml(char: Character, schema: ControlSchema): string {
    const rules =
      this.activeTab === "keyboardMouse"
        ? schema.keyboardMouse.rules
        : this.activeTab === "gamepad"
          ? schema.gamepad.rules
          : schema.touch.rules;
    const tags = this.getActiveDeviceTags(schema);
    const stageGroups = this.getActiveStageGroups(schema);

    // Normalize legacy rules that had tagId or outer trigger modes into unified conditions
    for (const rule of rules) {
      if (rule.tagId) {
        const mode = rule.trigger?.mode || "press";
        const condType: ConditionType = mode === "hold" ? "tagHeld" : mode === "release" ? "tagReleased" : "tagPressed";
        const conds = ControlSchemaArbiter.getRuleConditions(rule);
        if (conds.length === 1 && conds[0].type === "always") {
          rule.conditions = [{ type: condType, param: rule.tagId }];
        } else if (!conds.some((c) => c.type === "tagHeld" || c.type === "tagPressed" || c.type === "tagReleased")) {
          rule.conditions = [{ type: condType, param: rule.tagId }, ...conds];
        } else {
          rule.conditions = conds;
        }
        rule.condition = rule.conditions[0];
        if (!rule.threadId) {
          rule.threadId = `thread-${rule.tagId}`;
        }
        rule.tagId = undefined;
        rule.trigger = { device: "keyboard", code: "Always", mode: "hold" };
      }
      if (!rule.threadId) {
        rule.threadId = `thread-${rule.id}`;
      }
    }

    if (rules.length === 0) {
      return `
        <div style="text-align: center; color: #94a3b8; font-size: 0.76rem; padding: 18px; background: rgba(15, 23, 42, 0.4); border: 1px solid rgba(148, 163, 184, 0.2); border-radius: 6px;">
          No conditional threads defined. Click "+ Add New Conditional Thread" to build a control cascade.
        </div>
      `;
    }

    const renderActionStatementHtml = (
      rule: ControlRule,
      act: ActionInvocation,
      sIdx: number,
      totalStmts: number
    ): string => {
      const actionDef = ControlActionCatalog.findAction(act.moduleId, act.intent);
      const actionLabel = actionDef ? actionDef.label : `${act.moduleId}:${act.intent}`;
      const cat = ControlActionCatalog.categories.find((c) => c.id === act.moduleId);
      const isModuleMissing = cat && !cat.isAttached(char);

      return `
        <div class="then-statement-action" style="display: flex; align-items: center; justify-content: space-between; gap: 6px; background: rgba(255,255,255,0.02); border: 1px solid rgba(148,163,184,0.15); border-radius: 3px; padding: 2px 6px;">
          <div style="display: flex; align-items: center; gap: 6px; flex: 1; min-width: 0;">
            <span style="font-size: 0.62rem; color: #94a3b8; width: 14px;">${sIdx + 1}.</span>
            <button class="btn-open-action-picker btn-secondary-action" data-rule-id="${rule.id}" data-statement-idx="${sIdx}" style="font-size: 0.68rem; padding: 2px 8px; color: #ffffff; border: 1px solid rgba(148,163,184,0.25); background: rgba(255,255,255,0.05); border-radius: 3px; text-align: left; flex: 1;" title="Change Action Function">
              ${actionLabel} ▼
            </button>
            ${act.moduleId === "staging" ? (() => {
          const currentGroup = act.args?.group || stageGroups[0]?.name || "default";
          const stagesInGroup = ControlsInspector.getStagesForGroup(schema, currentGroup);
          return `
                <select class="select-action-stage-group dev-select" data-rule-id="${rule.id}" data-statement-idx="${sIdx}" style="font-size: 0.68rem; padding: 1px 4px; color: #a78bfa; border: 1px solid rgba(167,139,250,0.3); background: #0f172a; max-width: 95px;" title="Target Stage Set">
                  ${stageGroups.map((g) => `<option value="${g.name}" ${currentGroup === g.name ? "selected" : ""}>📁 ${g.name}</option>`).join("")}
                </select>
                <select class="select-action-stage dev-select" data-rule-id="${rule.id}" data-statement-idx="${sIdx}" style="font-size: 0.68rem; padding: 1px 6px; color: #ffffff; border: 1px solid rgba(148,163,184,0.25); background: #0f172a; max-width: 105px;" title="Target Stage within ${currentGroup}">
                  ${stagesInGroup.map((stg) => `<option value="${stg}" ${(act.args?.stage || "none") === stg ? "selected" : ""}>🎭 ${stg}</option>`).join("")}
                </select>
              `;
        })() : ""}
            ${isModuleMissing ? `<span style="font-size: 0.58rem; color: #94a3b8;" title="Character lacks this behavior module">⚠️ Missing</span>` : ""}
          </div>
          <div style="display: flex; align-items: center; gap: 3px; flex-shrink: 0;">
            <button class="btn-move-statement-up btn-icon" data-rule-id="${rule.id}" data-statement-idx="${sIdx}" style="font-size: 0.58rem; padding: 1px 4px; color: ${sIdx > 0 ? "#ffffff" : "#475569"}; background: transparent; border: 1px solid rgba(148,163,184,0.2); border-radius: 2px; cursor: ${sIdx > 0 ? "pointer" : "default"};" ${sIdx === 0 ? "disabled" : ""} title="Move Action Up">▲</button>
            <button class="btn-move-statement-down btn-icon" data-rule-id="${rule.id}" data-statement-idx="${sIdx}" style="font-size: 0.58rem; padding: 1px 4px; color: ${sIdx < totalStmts - 1 ? "#ffffff" : "#475569"}; background: transparent; border: 1px solid rgba(148,163,184,0.2); border-radius: 2px; cursor: ${sIdx < totalStmts - 1 ? "pointer" : "default"};" ${sIdx === totalStmts - 1 ? "disabled" : ""} title="Move Action Down">▼</button>
            <button class="btn-delete-statement btn-icon" data-rule-id="${rule.id}" data-statement-idx="${sIdx}" style="font-size: 0.58rem; padding: 1px 4px; color: #94a3b8; background: transparent; border: 1px solid rgba(148,163,184,0.2); border-radius: 2px; cursor: pointer;" title="Remove Action">✕</button>
          </div>
        </div>
      `;
    };

    const renderNestedThreadStatementHtml = (
      parentRule: ControlRule,
      stmt: NestedThreadStatement,
      sIdx: number,
      totalStmts: number,
      depth: number
    ): string => {
      const threadRules = stmt.rules;
      const bg = "rgba(10, 15, 29, 0.85)";
      const border = "rgba(148, 163, 184, 0.25)";

      return `
        <div class="control-thread-card nested-thread-card" data-parent-rule-id="${parentRule.id}" data-thread-id="${stmt.threadId}" style="display: flex; flex-direction: column; gap: 6px; background: ${bg}; border: 1px solid ${border}; border-radius: 6px; padding: 8px 10px; margin-top: 3px; margin-bottom: 3px;">
          <!-- Nested Thread Card Header -->
          <div style="display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid rgba(148, 163, 184, 0.15); padding-bottom: 4px;">
            <div style="display: flex; align-items: center; gap: 6px;">
              <span style="font-size: 0.62rem; color: #94a3b8; width: 14px;">${sIdx + 1}.</span>
              <span style="font-size: 0.66rem; font-weight: 700; color: #ffffff; letter-spacing: 0.03em;">🔀 Nested Cascade Block</span>
            </div>
            <div style="display: flex; align-items: center; gap: 3px;">
              <button class="btn-move-statement-up btn-icon" data-rule-id="${parentRule.id}" data-statement-idx="${sIdx}" style="font-size: 0.58rem; padding: 1px 4px; color: ${sIdx > 0 ? "#ffffff" : "#475569"}; background: transparent; border: 1px solid rgba(148,163,184,0.2); border-radius: 2px; cursor: ${sIdx > 0 ? "pointer" : "default"};" ${sIdx === 0 ? "disabled" : ""} title="Move Nested Thread Up">▲ Thread</button>
              <button class="btn-move-statement-down btn-icon" data-rule-id="${parentRule.id}" data-statement-idx="${sIdx}" style="font-size: 0.58rem; padding: 1px 4px; color: ${sIdx < totalStmts - 1 ? "#ffffff" : "#475569"}; background: transparent; border: 1px solid rgba(148,163,184,0.2); border-radius: 2px; cursor: ${sIdx < totalStmts - 1 ? "pointer" : "default"};" ${sIdx === totalStmts - 1 ? "disabled" : ""} title="Move Nested Thread Down">▼ Thread</button>
              <button class="btn-delete-statement btn-icon" data-rule-id="${parentRule.id}" data-statement-idx="${sIdx}" style="font-size: 0.58rem; padding: 1px 4px; color: #94a3b8; background: transparent; border: 1px solid rgba(148,163,184,0.2); border-radius: 2px; cursor: pointer;" title="Remove Entire Nested Thread">🗑️</button>
            </div>
          </div>

          <!-- Cascade Branches in Block -->
          <div style="display: flex; flex-direction: column; gap: 6px;">
            ${threadRules
          .map((r, rIdx) => {
            const isLast = rIdx === threadRules.length - 1;
            const conds = ControlSchemaArbiter.getRuleConditions(r);
            const isAlways = conds.length === 1 && conds[0].type === "always";
            const badge = rIdx === 0 ? "IF" : isLast && isAlways ? "ELSE" : "ELSE IF";
            return renderBranchRowHtml(r, badge, depth, rIdx, threadRules.length, stmt.threadId);
          })
          .join("")}
          </div>

          <!-- Add Branch to this Cascade Block -->
          <div style="display: flex; justify-content: flex-start; margin-top: 2px;">
            <button class="btn-add-thread-branch btn-secondary-action" data-thread-id="${stmt.threadId}" style="font-size: 0.64rem; padding: 3px 8px; color: #ffffff; border: 1px dashed rgba(148, 163, 184, 0.3); background: rgba(255, 255, 255, 0.03); border-radius: 4px; cursor: pointer;">
              + Add Else If Branch
            </button>
          </div>
        </div>
      `;
    };

    const renderConditionTreeHtml = (
      rule: ControlRule,
      condList: ConditionGate[],
      op: "and" | "or",
      parentPath: string,
      depth = 0
    ): string => {
      const isRoot = parentPath === "";
      return `
        <div style="display: inline-flex; flex-wrap: wrap; align-items: center; gap: 4px;">
          ${condList
          .map((cond, cIdx) => {
            const currentPath = parentPath !== "" ? `${parentPath}.${cIdx}` : `${cIdx}`;
            const opBadgeHtml = cIdx > 0 ? `
                <button class="btn-toggle-cond-op" data-rule-id="${rule.id}" data-group-path="${parentPath}" type="button" style="font-size: 0.60rem; font-weight: 800; color: ${op === "or" ? "#f59e0b" : "#38bdf8"}; background: ${op === "or" ? "rgba(245, 158, 11, 0.15)" : "rgba(56, 189, 248, 0.15)"}; border: 1px solid ${op === "or" ? "rgba(245, 158, 11, 0.4)" : "rgba(56, 189, 248, 0.4)"}; border-radius: 3px; padding: 0 4px; cursor: pointer; text-transform: uppercase;" title="Click to toggle between AND / OR">${op.toUpperCase()}</button>
              ` : "";

            if (cond.type === "group") {
              const groupOp = cond.op || "or";
              const subConds = cond.conditions || [];
              return `
                  ${opBadgeHtml}
                  <div class="cond-group-block" style="display: inline-flex; align-items: center; gap: 3px; background: rgba(168, 85, 247, 0.08); border: 1px solid rgba(168, 85, 247, 0.35); border-radius: 4px; padding: 1px 4px;">
                    <span style="font-size: 0.82rem; font-weight: 800; color: #c084fc; user-select: none;">(</span>
                    ${renderConditionTreeHtml(rule, subConds, groupOp, currentPath, depth + 1)}
                    <span style="font-size: 0.82rem; font-weight: 800; color: #c084fc; user-select: none;">)</span>
                    <button class="btn-delete-condition btn-icon" data-rule-id="${rule.id}" data-cond-path="${currentPath}" type="button" style="font-size: 0.58rem; padding: 0 3px; color: #f87171; background: transparent; border: 1px solid rgba(248, 113, 113, 0.3); border-radius: 2px; cursor: pointer;" title="Remove Condition Group">✕</button>
                  </div>
                `;
            }

            return `
                ${opBadgeHtml}
                <div style="display: inline-flex; align-items: center; gap: 3px; background: rgba(255,255,255,0.04); border: 1px solid rgba(148,163,184,0.2); border-radius: 3px; padding: 1px 4px;">
                  <select class="select-rule-cond dev-select" data-rule-id="${rule.id}" data-cond-path="${currentPath}" style="font-size: 0.68rem; padding: 1px 4px; color: #ffffff; border: 1px solid rgba(148,163,184,0.2); background: #0f172a;">
                    <optgroup label="🎮 Keybind / Control Inputs">
                      <option value="tagPressed" ${cond.type === "tagPressed" ? "selected" : ""}>Keybind: Press</option>
                      <option value="tagHeld" ${cond.type === "tagHeld" ? "selected" : ""}>Keybind: Hold</option>
                      <option value="tagReleased" ${cond.type === "tagReleased" ? "selected" : ""}>Keybind: Release</option>
                      <option value="buttonHeld" ${cond.type === "buttonHeld" ? "selected" : ""}>Raw Key/Button Code...</option>
                    </optgroup>
                    <optgroup label="🌍 Game Conditions">
                      <option value="always" ${cond.type === "always" ? "selected" : ""}>Always (Unconditional)</option>
                      <option value="stagedActionIs" ${cond.type === "stagedActionIs" ? "selected" : ""}>Stage Is...</option>
                      <option value="emptyHanded" ${cond.type === "emptyHanded" ? "selected" : ""}>Empty-Handed</option>
                      <option value="holdingPlainObject" ${cond.type === "holdingPlainObject" || cond.type === "holdingObjectWithoutAbility" ? "selected" : ""}>Holding Plain Item (No Ability)</option>
                      <option value="holdingItemWithPrimaryAbility" ${cond.type === "holdingItemWithPrimaryAbility" || cond.type === "holdingEdible" ? "selected" : ""}>Holding Item With Ability</option>
                      <option value="holdingObject" ${cond.type === "holdingObject" ? "selected" : ""}>Holding Any Item</option>
                      <option value="targetInReach" ${cond.type === "targetInReach" ? "selected" : ""}>Target in Reach</option>
                      <option value="grounded" ${cond.type === "grounded" ? "selected" : ""}>On Ground</option>
                      <option value="climbing" ${cond.type === "climbing" ? "selected" : ""}>Climbing Wall</option>
                      <option value="isAimingTrajectory" ${cond.type === "isAimingTrajectory" ? "selected" : ""}>Aiming Trajectory (Throw)</option>
                      <option value="isLaserAiming" ${cond.type === "isLaserAiming" ? "selected" : ""}>Aiming Laser</option>
                      <option value="isAiming" ${cond.type === "isAiming" ? "selected" : ""}>Aiming (Any)</option>
                    </optgroup>
                  </select>
                  ${cond.type === "tagPressed" || cond.type === "tagHeld" || cond.type === "tagReleased"
                ? `
                    <select class="select-cond-tag dev-select" data-rule-id="${rule.id}" data-cond-path="${currentPath}" style="font-size: 0.68rem; padding: 1px 4px; max-width: 140px; color: #ffffff; border: 1px solid rgba(148,163,184,0.2); background: #0f172a;" title="Select keybind tag to check">
                      ${tags.map((tg) => `<option value="${tg.id}" ${cond.param === tg.id || cond.param === tg.name ? "selected" : ""}>🏷️ ${tg.name}</option>`).join("")}
                    </select>
                  `
                : cond.type === "stagedActionIs"
                  ? (() => {
                    const currentGroup = cond.stageGroup || stageGroups[0]?.name || "default";
                    const stagesInGroup = ControlsInspector.getStagesForGroup(schema, currentGroup);
                    return `
                          <select class="select-cond-stage-group dev-select" data-rule-id="${rule.id}" data-cond-path="${currentPath}" style="font-size: 0.68rem; padding: 1px 4px; max-width: 95px; color: #a78bfa; border: 1px solid rgba(167,139,250,0.3); background: #0f172a;" title="Stage Set">
                            ${stageGroups.map((g) => `<option value="${g.name}" ${currentGroup === g.name ? "selected" : ""}>📁 ${g.name}</option>`).join("")}
                          </select>
                          <select class="select-cond-stage dev-select" data-rule-id="${rule.id}" data-cond-path="${currentPath}" style="font-size: 0.68rem; padding: 1px 4px; max-width: 105px; color: #ffffff; border: 1px solid rgba(148,163,184,0.2); background: #0f172a;" title="Stage within ${currentGroup}">
                            ${stagesInGroup.map((stg) => `<option value="${stg}" ${(cond.param || "none") === stg ? "selected" : ""}>🎭 ${stg}</option>`).join("")}
                          </select>
                        `;
                  })()
                  : cond.type === "buttonHeld"
                    ? `<input class="input-cond-param dev-input" data-rule-id="${rule.id}" data-cond-path="${currentPath}" value="${cond.param ?? "MouseRight"}" placeholder="e.g. MouseRight" style="font-size: 0.68rem; padding: 1px 4px; width: 90px; color: #ffffff; border: 1px solid rgba(148,163,184,0.2); background: #0f172a;" />`
                    : ""
              }
                  ${condList.length > 1 || !isRoot ? `<button class="btn-delete-condition btn-icon" data-rule-id="${rule.id}" data-cond-path="${currentPath}" type="button" style="font-size: 0.58rem; padding: 0 3px; color: #94a3b8; background: transparent; border: 1px solid rgba(148,163,184,0.2); border-radius: 2px; cursor: pointer;" title="Remove Condition">✕</button>` : ""}
                </div>
              `;
          })
          .join("")}
          <button class="btn-add-condition btn-secondary-action" data-rule-id="${rule.id}" data-group-path="${parentPath}" type="button" style="font-size: 0.60rem; padding: 1px 5px; color: #ffffff; border: 1px solid rgba(148,163,184,0.25); background: rgba(255,255,255,0.04); border-radius: 3px;" title="Add condition">+ Cond</button>
          <button class="btn-add-cond-group btn-secondary-action" data-rule-id="${rule.id}" data-group-path="${parentPath}" type="button" style="font-size: 0.60rem; padding: 1px 5px; color: #c084fc; border: 1px solid rgba(168,85,247,0.35); background: rgba(168,85,247,0.1); border-radius: 3px;" title="Add nested condition group (OR / AND)">${isRoot ? "+ (Group)" : "+ ( )"}</button>
        </div>
      `;
    };

    const renderBranchRowHtml = (
      rule: ControlRule,
      branchBadge: string,
      depth = 0,
      branchIdx = 0,
      totalBranches = 1,
      threadId = ""
    ): string => {
      const conds = ControlSchemaArbiter.getRuleConditions(rule);
      const rootOp = rule.conditionOp || "and";
      const statements = ControlSchemaArbiter.getRuleBody(rule);

      return `
        <div class="thread-branch-block" id="rule-card-${rule.id}" style="display: flex; flex-direction: column; gap: 6px; background: rgba(0, 0, 0, 0.28); border: 1px solid rgba(148, 163, 184, 0.2); border-radius: 5px; padding: 7px 10px;">
          <!-- Top Row: Branch Label + Status Pip + Horizontally Stacked Conditions with Nested Groups -->
          <div style="display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px;">
            <div style="display: flex; flex-wrap: wrap; align-items: center; gap: 6px; flex: 1; min-width: 0;">
              <span class="rule-status-pip" id="pip-${rule.id}" style="width: 7px; height: 7px; border-radius: 50%; background: #475569; flex-shrink: 0;" title="Live Condition Status"></span>

              <span style="font-size: 0.66rem; font-weight: 700; color: #ffffff; background: rgba(255,255,255,0.08); border: 1px solid rgba(148,163,184,0.25); padding: 1px 6px; border-radius: 3px; letter-spacing: 0.04em;">
                ${branchBadge}:
              </span>

              <!-- Stacked Conditions (Listed Horizontally with Nested Groups) -->
              ${renderConditionTreeHtml(rule, conds, rootOp, "")}
            </div>

            <!-- Branch Reorder & Delete Buttons -->
            <div style="display: flex; align-items: center; gap: 4px; flex-shrink: 0;">
              ${totalBranches > 1 ? `
                <button class="btn-move-branch-up btn-icon" data-thread-id="${threadId}" data-branch-idx="${branchIdx}" style="font-size: 0.58rem; padding: 1px 4px; color: ${branchIdx > 0 ? "#ffffff" : "#475569"}; background: transparent; border: 1px solid rgba(148,163,184,0.2); border-radius: 2px; cursor: ${branchIdx > 0 ? "pointer" : "default"};" ${branchIdx === 0 ? "disabled" : ""} title="Move Branch Up">▲</button>
                <button class="btn-move-branch-down btn-icon" data-thread-id="${threadId}" data-branch-idx="${branchIdx}" style="font-size: 0.58rem; padding: 1px 4px; color: ${branchIdx < totalBranches - 1 ? "#ffffff" : "#475569"}; background: transparent; border: 1px solid rgba(148,163,184,0.2); border-radius: 2px; cursor: ${branchIdx < totalBranches - 1 ? "pointer" : "default"};" ${branchIdx === totalBranches - 1 ? "disabled" : ""} title="Move Branch Down">▼</button>
              ` : ""}
              <button class="btn-delete-rule btn-secondary-action" data-rule-id="${rule.id}" style="flex: 0 0 20px; width: 20px; height: 20px; padding: 0; display: inline-flex; align-items: center; justify-content: center; color: #94a3b8; border: 1px solid rgba(148, 163, 184, 0.2); font-size: 0.66rem; border-radius: 3px; background: transparent; cursor: pointer;" title="Remove Branch">
                🗑️
              </button>
            </div>
          </div>

          <!-- Bottom Block: THEN Action Execution (Stacked Vertically Like Classic Code) -->
          <div style="display: flex; flex-direction: column; gap: 4px; padding-left: 14px; border-left: 2px solid rgba(148, 163, 184, 0.25); margin-left: 6px; margin-top: 3px;">
            <div style="display: flex; align-items: center; justify-content: space-between;">
              <span style="font-size: 0.66rem; font-weight: 700; color: #ffffff; letter-spacing: 0.04em;">
                THEN:
              </span>
              <div style="display: flex; gap: 4px;">
                <button class="btn-add-action btn-secondary-action" data-rule-id="${rule.id}" style="font-size: 0.60rem; padding: 1px 6px; color: #ffffff; border: 1px solid rgba(148,163,184,0.25); background: rgba(255,255,255,0.04); border-radius: 3px; cursor: pointer;" title="Add action function">+ Add Action</button>
                <button class="btn-add-nested-thread btn-secondary-action" data-rule-id="${rule.id}" style="font-size: 0.60rem; padding: 1px 6px; color: #ffffff; border: 1px solid rgba(148,163,184,0.25); background: rgba(255,255,255,0.04); border-radius: 3px; cursor: pointer;" title="Add nested IF/THEN block inside this action">+ Add Nested Thread</button>
              </div>
            </div>

            <!-- Vertically Ordered Statements in THEN Body (Actions & Nested Cascade Blocks Interleaved) -->
            <div style="display: flex; flex-direction: column; gap: 4px;">
              ${statements.length === 0
          ? `<div style="font-size: 0.62rem; color: #64748b; font-style: italic; padding: 2px 4px;">No actions or nested blocks in this THEN body.</div>`
          : statements
            .map((stmt, sIdx) => {
              if (stmt.type === "action") {
                return renderActionStatementHtml(rule, stmt.action, sIdx, statements.length);
              } else {
                return renderNestedThreadStatementHtml(rule, stmt, sIdx, statements.length, depth + 1);
              }
            })
            .join("")}
            </div>
          </div>
        </div>
      `;
    };

    const renderCascadeBlocksHtml = (ruleList: ControlRule[], depth = 0): string => {
      // Group rules by threadId
      const threadMap = new Map<string, ControlRule[]>();
      for (const rule of ruleList) {
        if (!rule.threadId) {
          rule.threadId = `thread-${rule.id}`;
        }
        const tId = rule.threadId;
        if (!threadMap.has(tId)) threadMap.set(tId, []);
        threadMap.get(tId)!.push(rule);
      }

      const threadCards: string[] = [];
      const totalBlocks = threadMap.size;
      let bIdx = 0;

      for (const [tId, threadRules] of threadMap.entries()) {
        const bg = depth === 0 ? "rgba(15, 23, 42, 0.7)" : "rgba(10, 15, 29, 0.85)";
        const border = depth === 0 ? "rgba(148, 163, 184, 0.2)" : "rgba(148, 163, 184, 0.25)";
        threadCards.push(`
          <div class="control-thread-card" style="display: flex; flex-direction: column; gap: 8px; background: ${bg}; border: 1px solid ${border}; border-radius: 6px; padding: ${depth === 0 ? "10px 12px" : "8px 10px"}; margin-top: ${depth > 0 ? "6px" : "0"};">
            ${depth === 0 && totalBlocks > 1 ? `
              <!-- Top-level Block Reorder Controls -->
              <div style="display: flex; justify-content: flex-end; align-items: center; gap: 4px; margin-bottom: -2px;">
                <button class="btn-move-cascade-block-up btn-icon" data-thread-id="${tId}" style="font-size: 0.58rem; padding: 1px 6px; color: ${bIdx > 0 ? "#ffffff" : "#475569"}; background: transparent; border: 1px solid rgba(148,163,184,0.2); border-radius: 2px; cursor: ${bIdx > 0 ? "pointer" : "default"};" ${bIdx === 0 ? "disabled" : ""} title="Move Entire Block Up">▲ Block</button>
                <button class="btn-move-cascade-block-down btn-icon" data-thread-id="${tId}" style="font-size: 0.58rem; padding: 1px 6px; color: ${bIdx < totalBlocks - 1 ? "#ffffff" : "#475569"}; background: transparent; border: 1px solid rgba(148,163,184,0.2); border-radius: 2px; cursor: ${bIdx < totalBlocks - 1 ? "pointer" : "default"};" ${bIdx === totalBlocks - 1 ? "disabled" : ""} title="Move Entire Block Down">▼ Block</button>
              </div>
            ` : ""}

            <!-- Cascade Branches in Block -->
            <div style="display: flex; flex-direction: column; gap: 8px;">
              ${threadRules
            .map((r, rIdx) => {
              const isLast = rIdx === threadRules.length - 1;
              const conds = ControlSchemaArbiter.getRuleConditions(r);
              const isAlways = conds.length === 1 && conds[0].type === "always";
              const badge = rIdx === 0 ? "IF" : isLast && isAlways ? "ELSE" : "ELSE IF";
              return renderBranchRowHtml(r, badge, depth, rIdx, threadRules.length, tId);
            })
            .join("")}
            </div>

            <!-- Add Branch to this Cascade Block -->
            <div style="display: flex; justify-content: flex-start; margin-top: 2px;">
              <button class="btn-add-thread-branch btn-secondary-action" data-thread-id="${tId}" style="font-size: 0.64rem; padding: 3px 8px; color: #ffffff; border: 1px dashed rgba(148, 163, 184, 0.3); background: rgba(255, 255, 255, 0.03); border-radius: 4px; cursor: pointer;">
                + Add Else If Branch
              </button>
            </div>
          </div>
        `);
        bIdx++;
      }
      return threadCards.join("");
    };

    return `
      ${renderCascadeBlocksHtml(rules, 0)}
      <div style="display: flex; justify-content: flex-end; margin-top: 6px;">
        <button id="btn-add-control-thread" class="btn-secondary-action" style="font-size: 0.72rem; padding: 4px 12px; color: #ffffff; border: 1px solid rgba(148, 163, 184, 0.35); background: rgba(255, 255, 255, 0.08); font-weight: 600; cursor: pointer;">
          + Add Cascade Block
        </button>
      </div>
    `;
  }

  private static formatTriggerLabel(item: { trigger: InputTriggerBinding } | InputTriggerBinding): string {
    const t = "trigger" in item ? item.trigger : item;
    const devIcon = t.device === "keyboard" ? "⌨️" : t.device === "mouse" ? "🖱️" : "🎮";
    const chord = t.chordModifiers && t.chordModifiers.length > 0 ? `${t.chordModifiers.join("+")} + ` : "";
    return `${devIcon} ${chord}${t.code}`;
  }

  // --- Event Listeners Attachment ---

  private static attachEventListeners(root: HTMLElement): void {
    if (!this.modalChar || !this.workingSchema) return;

    const char = this.modalChar;
    const schema = this.workingSchema;
    const activeTargetPrefabId = this.getTargetPrefabId(char);
    const prefab = activeTargetPrefabId ? prefabManager.get(activeTargetPrefabId) : undefined;

    // Close button (X)
    root.querySelector("#btn-close-controls-modal")?.addEventListener("click", () => {
      this.closeModal();
    });

    // Cancel / Close button
    root.querySelector("#btn-modal-cancel")?.addEventListener("click", () => {
      this.closeModal();
    });

    // Save & Apply button
    root.querySelector("#btn-modal-save-close")?.addEventListener("click", () => {
      this.saveAndCommit();
    });

    // Prefab Sync & Revert Buttons
    root.querySelector("#btn-revert-controls-from-prefab")?.addEventListener("click", () => {
      if (prefab?.controlSchema) {
        this.workingSchema = JSON.parse(JSON.stringify(prefab.controlSchema));
        this.showToast(`Reset to default ${prefab.name} controls`);
        this.renderActiveView();
      }
    });

    root.querySelector("#btn-make-char-prefab")?.addEventListener("click", async () => {
      const p = prefabManager.createFromEntity(char);
      p.controlSchema = JSON.parse(JSON.stringify(schema));
      char.controlSchema = JSON.parse(JSON.stringify(schema));
      char.prefabId = p.id;
      await DevConfigPersistence.saveControlSchema(this.modalPanel, char, schema);
      this.showToast(`Created Prefab: ${p.name} and saved to project!`);
      this.renderActiveView();
    });

    // 1. Edit Control Schema Switcher
    const selectEditSchema = root.querySelector("#select-edit-control-schema") as HTMLSelectElement | null;
    if (selectEditSchema) {
      selectEditSchema.addEventListener("change", () => {
        this.switchEditingTarget(selectEditSchema.value);
      });
    }

    // 2. Tab Buttons
    root.querySelector("#tab-btn-kbm")?.addEventListener("click", () => {
      this.activeTab = "keyboardMouse";
      this.renderActiveView();
    });
    root.querySelector("#tab-btn-pad")?.addEventListener("click", () => {
      this.activeTab = "gamepad";
      this.renderActiveView();
    });
    root.querySelector("#tab-btn-tch")?.addEventListener("click", () => {
      this.activeTab = "touch";
      this.renderActiveView();
    });

    // Modular Control Blocks Event Listeners
    if (this.activeTab === "touch") {
      TouchControlsBuilderUi.attachListeners(root, {
        getSchema: () => this.workingSchema,
        getOwnerPrefabId: () => this.getTargetPrefabId(this.modalChar),
        getSelectedWidgetId: () => this.selectedTouchWidgetId,
        setSelectedWidgetId: (id) => {
          this.selectedTouchWidgetId = id;
        },
        onParentMutated: (rootPrefabId, affectedPrefabIds) => {
          this.handleParentBlockMutation(rootPrefabId, affectedPrefabIds);
        },
        onMutated: (rerender) => {
          ControlsInspector.syncLiveWorkingSchema();
          if (rerender) {
            this.renderActiveView();
          }
        },
        onResetLaserGoatPreset: () => {
          ControlsInspector.syncLiveWorkingSchema();
          this.renderActiveView();
          this.showToast("Reset to default Laser Goat mobile touch controls");
        },
      });
    }

    if (this.activeTab === "keyboardMouse" || this.activeTab === "gamepad" || this.activeTab === "touch") {
      const rawBlocks = this.getActiveBlocks(schema);
      const isGamepad = this.activeTab === "gamepad";
      const deviceChannel: BlockDeviceChannel = this.activeTab === "touch" ? "touch" : (isGamepad ? "gamepad" : "keyboardMouse");
      const targetPrefabId = this.getTargetPrefabId(this.modalChar);
      const refreshInheritanceUi = (bId: string | undefined) => {
        if (bId && rawBlocks.find((b) => b.id === bId)?.inheritFromPrefabId) {
          this.renderActiveView();
        }
      };

      // Global Controller Stick Smoothing (Proportional Lerp) bindings — applies to all characters & controllers
      if (isGamepad) {
        let stickLerpPersistTimer: number | null = null;
        const persistGlobalStickLerp = (immediate: boolean) => {
          const snapshot = getGlobalGamepadStickLerp();
          if (stickLerpPersistTimer !== null) {
            window.clearTimeout(stickLerpPersistTimer);
            stickLerpPersistTimer = null;
          }
          if (immediate) {
            void DevConfigPersistence.persistGamepadStickLerpDelta(this.modalPanel, snapshot);
          } else {
            stickLerpPersistTimer = window.setTimeout(() => {
              stickLerpPersistTimer = null;
              void DevConfigPersistence.persistGamepadStickLerpDelta(this.modalPanel, getGlobalGamepadStickLerp());
            }, 250);
          }
        };

        root.querySelectorAll(".gp-stick-lerp-enabled").forEach((el) => {
          const cb = el as HTMLInputElement;
          cb.addEventListener("change", () => {
            const stickKey = cb.dataset.stick as "leftStick" | "rightStick";
            if (stickKey !== "leftStick" && stickKey !== "rightStick") return;
            const next = getGlobalGamepadStickLerp();
            next[stickKey].enabled = cb.checked;
            if (!Number.isFinite(next[stickKey].speed)) {
              next[stickKey].speed = 22;
            }
            setGlobalGamepadStickLerp(next, { saveToLocalStorage: true });
            persistGlobalStickLerp(true);
            this.renderActiveView();
          });
        });

        root.querySelectorAll(".gp-stick-lerp-speed").forEach((el) => {
          const inp = el as HTMLInputElement;
          const applySpeed = (immediate: boolean) => {
            const stickKey = inp.dataset.stick as "leftStick" | "rightStick";
            if (stickKey !== "leftStick" && stickKey !== "rightStick") return;
            const parsed = Number(inp.value);
            if (!Number.isFinite(parsed)) return;
            const clamped = Math.max(1, Math.min(100, parsed));
            const next = getGlobalGamepadStickLerp();
            next[stickKey].speed = clamped;
            setGlobalGamepadStickLerp(next, { saveToLocalStorage: true });
            persistGlobalStickLerp(immediate);
          };
          inp.addEventListener("input", () => applySpeed(false));
          inp.addEventListener("change", () => {
            const parsed = Number(inp.value);
            const clamped = Number.isFinite(parsed) ? Math.max(1, Math.min(100, parsed)) : 22;
            inp.value = String(clamped);
            applySpeed(true);
          });
        });
      }

      // Add Control Block dropdown
      const selectAddBlock = root.querySelector("#select-add-control-block") as HTMLSelectElement;
      if (selectAddBlock) {
        selectAddBlock.addEventListener("change", () => {
          const type = selectAddBlock.value as any;
          if (!type) return;
          const newId = `block-${type}-${Date.now().toString(36)}`;
          if (type === "walkSprint" || type === "locomotion") {
            rawBlocks.push(isGamepad ? {
              type: "walkSprint",
              id: newId,
              name: "Walk & Sprint",
              enabled: true,
              mode: "stickDirectionDriveButton",
              moveKeys: { upKey: "GamepadDpadUp", downKey: "GamepadDpadDown", leftKey: "GamepadDpadLeft", rightKey: "GamepadDpadRight", requireCleanPress: false },
              sprint: { code: "GamepadLS", mode: "hold", requireCleanPress: false },
              forwardTrigger: { code: "GamepadRT" },
              cursorSteerTrigger: { code: "GamepadLB" },
              cursorSteerMode: "toggleButton",
              rawDirectionWhileWalking: true,
            } : {
              type: "walkSprint",
              id: newId,
              name: "Walk & Sprint",
              enabled: true,
              mode: "wasd",
              moveKeys: { upKey: "KeyW", downKey: "KeyS", leftKey: "KeyA", rightKey: "KeyD" },
              forwardTrigger: { code: "MouseRight", requireCleanPress: false },
              reverseKey: "KeyS",
              strafeLeftKey: "KeyA",
              strafeRightKey: "KeyD",
              sprint: { code: null, mode: "hold" },
              doubleTapDirectionToSprint: true,
              doubleTapSprintWindowMs: 280,
            });
          } else if (type === "rollMovement") {
            rawBlocks.push(isGamepad ? {
              type: "rollMovement",
              id: newId,
              name: "Roll Movement & Brake",
              enabled: true,
              mode: "analogStick",
              moveKeys: { upKey: "GamepadDpadUp", downKey: "GamepadDpadDown", leftKey: "GamepadDpadLeft", rightKey: "GamepadDpadRight", requireCleanPress: false },
              forwardTrigger: { code: "GamepadLT", requireCleanPress: false },
              enableAnalogTriggerHighAccel: true,
              triggerHighAccelThreshold: 0.5,
              accelerateInCurrentDirectionWhenStickIdle: true,
              reenterRollOnAccelerateTrigger: true,
              reenterRollOnAccelerateTriggerAtEmptyEnergy: true,
              reenterRollOnDoubleTapDirection: false,
              sprint: { code: "GamepadLS", mode: "hold", requireCleanPress: false },
              brake: { code: "GamepadLT", requireCleanPress: false },
              faceRollDirection: true,
            } : {
              type: "rollMovement",
              id: newId,
              name: "Roll Movement & Brake",
              enabled: true,
              mode: "wasd",
              moveKeys: { upKey: "KeyW", downKey: "KeyS", leftKey: "KeyA", rightKey: "KeyD", requireCleanPress: false },
              forwardTrigger: { code: "MouseRight", requireCleanPress: false },
              reverseKey: "KeyS",
              strafeLeftKey: "KeyA",
              strafeRightKey: "KeyD",
              sprint: { code: null, mode: "hold", requireCleanPress: false },
              doubleTapDirectionToSprint: true,
              doubleTapSprintWindowMs: 280,
              accelerateInMotionTrigger: { code: "KeyR", requireCleanPress: false },
              doubleTapAccelerateInMotionToSprint: true,
              reenterRollOnAccelerateTrigger: true,
              reenterRollOnAccelerateTriggerAtEmptyEnergy: true,
              reenterRollOnDoubleTapDirection: true,
              brake: { code: "Space", requireCleanPress: false },
              faceRollDirection: true,
            });
          } else if (type === "jump") {
            rawBlocks.push(isGamepad ? {
              type: "jump",
              id: newId,
              name: "Jump",
              enabled: true,
              jump: { code: "GamepadA", requireCleanPress: false },
              requireCleanPress: false,
            } : {
              type: "jump",
              id: newId,
              name: "Jump",
              enabled: true,
              jump: { code: "Space", requireCleanPress: false },
              requireCleanPress: false,
            });
          } else if (type === "itemInteraction") {
            rawBlocks.push(isGamepad ? {
              type: "itemInteraction",
              id: newId,
              name: "Item Interaction",
              enabled: true,
              pickup: { code: "GamepadX", requireCleanPress: true },
              drop: { code: "GamepadY", requireCleanPress: true },
              swap: { code: "GamepadB", requireCleanPress: true },
              consume: { code: "GamepadRB", requireCleanPress: false, mode: "toggle" },
              consumeMode: "toggle",
              consumeHoldContinue: true,
              consumeHoldThresholdMs: 220,
              consumeChainPickupOnHold: true,
              consumeToggleStopWhenFull: true,
              fireWeapon: { code: "GamepadRT", requireCleanPress: false },
              swapRequiresHolding: false,
              triggerPickupWhenEmptyHanded: true,
              pickupAndConsumeWhenEmpty: true,
            } : {
              type: "itemInteraction",
              id: newId,
              name: "Item Interaction",
              enabled: true,
              pickup: { code: "MouseLeft" },
              drop: { code: "KeyQ" },
              swap: { code: "KeyF" },
              consume: { code: "KeyE", mode: "toggle" },
              consumeMode: "toggle",
              consumeHoldContinue: true,
              consumeHoldThresholdMs: 220,
              consumeChainPickupOnHold: true,
              consumeToggleStopWhenFull: true,
              fireWeapon: { code: "MouseRight", requireCleanPress: false },
              swapRequiresHolding: false,
              triggerPickupWhenEmptyHanded: true,
              pickupAndConsumeWhenEmpty: true,
            });
          } else if (type === "throw") {
            rawBlocks.push(isGamepad ? {
              type: "throw",
              id: newId,
              name: "Throwing & Ballistics",
              enabled: true,
              mode: "chargeAndRelease",
              chargeTrigger: { code: "GamepadRT", requireCleanPress: true },
              aimTrigger: { code: "GamepadLT", requireCleanPress: false },
              fireTrigger: { code: "GamepadRT", requireCleanPress: true },
              quickTrigger: { code: "GamepadRT", requireCleanPress: true },
              throwOverrideTrigger: { code: null, requireCleanPress: false },
              arcModulation: { source: "none", autoCursorLock: false, sensitivity: 0.005 },
              enableProximityCancel: false,
              cancelRadius: 1.5,
            } : {
              type: "throw",
              id: newId,
              name: "Throwing & Ballistics",
              enabled: true,
              mode: "chargeAndRelease",
              chargeTrigger: { code: "MouseLeft" },
              aimTrigger: { code: "MouseRight" },
              fireTrigger: { code: "MouseLeft" },
              quickTrigger: { code: "MouseLeft" },
              throwOverrideTrigger: { code: "KeyR", requireCleanPress: false },
              arcModulation: { source: "mouseDeltaY", autoCursorLock: true, sensitivity: 0.005 },
              enableProximityCancel: false,
              cancelRadius: 1.5,
            });
          } else if (type === "melee") {
            rawBlocks.push(isGamepad ? {
              type: "melee",
              id: newId,
              name: "Melee Combat",
              enabled: true,
              punch: { code: "GamepadB", requireCleanPress: true },
              punchInMovementDirection: true,
            } : {
              type: "melee",
              id: newId,
              name: "Melee Combat",
              enabled: true,
              punch: { code: "KeyF" },
              punchInMovementDirection: false,
            });
          } else if (type === "telepunch") {
            rawBlocks.push(isGamepad ? {
              type: "telepunch",
              id: newId,
              name: "Telepunch (Psychokinetic Wave)",
              enabled: true,
              trigger: { code: "GamepadB", requireCleanPress: true },
              punchInMovementDirection: false,
            } : {
              type: "telepunch",
              id: newId,
              name: "Telepunch (Psychokinetic Wave)",
              enabled: true,
              trigger: { code: "KeyF", requireCleanPress: true },
              punchInMovementDirection: false,
            });
          } else if (type === "slam") {
            rawBlocks.push(isGamepad ? {
              type: "slam",
              id: newId,
              name: "Ground Slam",
              enabled: true,
              slamTrigger: { code: "GamepadX", requireCleanPress: false },
            } : {
              type: "slam",
              id: newId,
              name: "Ground Slam",
              enabled: true,
              slamTrigger: { code: "KeyR", requireCleanPress: false },
            });
          } else if (type === "vomit") {
            rawBlocks.push(isGamepad ? {
              type: "vomit",
              id: newId,
              name: "Throw Up / Vomit",
              enabled: true,
              mode: "depositInMouth",
              depositTrigger: { code: "GamepadLT", requireCleanPress: false },
              sizeChargeRate: 3500,
              chargeTrigger: { code: "GamepadRT", gateButtons: ["GamepadLT"], requireCleanPress: true },
              aimTrigger: { code: "GamepadLT", requireCleanPress: false },
              fireTrigger: { code: "GamepadRT", requireCleanPress: true },
              quickTrigger: { code: "GamepadRT", gateButtons: ["GamepadLT"], requireCleanPress: true },
              arcModulation: { source: "none", autoCursorLock: false, sensitivity: 0.005 },
              enableProximityCancel: false,
              cancelRadius: 1.5,
            } : {
              type: "vomit",
              id: newId,
              name: "Throw Up / Vomit",
              enabled: true,
              mode: "depositInMouth",
              depositTrigger: { code: "AltLeft", requireCleanPress: false },
              sizeChargeRate: 3500,
              chargeTrigger: { code: "MouseLeft", gateButtons: ["AltLeft"], requireCleanPress: true },
              aimTrigger: { code: "AltLeft", requireCleanPress: false },
              fireTrigger: { code: "MouseLeft", requireCleanPress: true },
              quickTrigger: { code: "MouseLeft", gateButtons: ["AltLeft"], requireCleanPress: true },
              arcModulation: { source: "mouseDeltaY", autoCursorLock: true, sensitivity: 0.005 },
              enableProximityCancel: false,
              cancelRadius: 1.5,
            });
          } else if (type === "laser") {
            rawBlocks.push(isGamepad ? {
              type: "laser",
              id: newId,
              name: "Laser Beam",
              enabled: true,
              aimTrigger: { code: "GamepadLT", requireCleanPress: false },
              aimMode: "mouseWorldPos",
              fireTrigger: { code: "GamepadRT", autoFireWhenAiming: false, requireCleanPress: false },
              powerLevel: { source: "none", sensitivity: 1.0 },
            } : {
              type: "laser",
              id: newId,
              name: "Laser Beam",
              enabled: true,
              aimTrigger: { code: "MouseRight", gateButtons: ["AltLeft"] },
              aimMode: "mouseWorldPos",
              fireTrigger: { code: "MouseLeft", autoFireWhenAiming: false },
              powerLevel: { source: "mouseWheel", sensitivity: 1.0 },
            });
          } else if (type === "facing") {
            rawBlocks.push({
              type: "facing",
              id: newId,
              name: "Aim / Heading Facing",
              enabled: true,
              mode: isGamepad ? "fromMovement" : "mouseWorldPos",
            });
          } else if (type === "locomotionStance") {
            rawBlocks.push(isGamepad ? {
              type: "locomotionStance",
              id: newId,
              name: "Locomotion Stance Switcher",
              enabled: true,
              cycleTrigger: { code: "GamepadLB", requireCleanPress: true },
              walkTrigger: { code: null },
              rollTrigger: { code: null },
              flyTrigger: { code: null },
            } : {
              type: "locomotionStance",
              id: newId,
              name: "Locomotion Stance Switcher",
              enabled: true,
              cycleTrigger: { code: "KeyC", requireCleanPress: true },
              walkTrigger: { code: null },
              rollTrigger: { code: null },
              flyTrigger: { code: null },
            });
          } else if (type === "stanceAbilityGate") {
            rawBlocks.push({
              type: "stanceAbilityGate",
              id: newId,
              name: "Stance Ability Gate",
              enabled: true,
              whenStances: ["roll"],
              disabledBlockTypes: ["melee"],
            });
          } else if (type === "flight") {
            rawBlocks.push(isGamepad ? {
              type: "flight",
              id: newId,
              name: "Flight & Glide",
              enabled: true,
              mode: "analogStick",
              moveKeys: { upKey: "GamepadDpadUp", downKey: "GamepadDpadDown", leftKey: "GamepadDpadLeft", rightKey: "GamepadDpadRight", requireCleanPress: false },
              forwardTrigger: { code: "GamepadRT", requireCleanPress: false },
              ascendTrigger: { code: "GamepadA", requireCleanPress: false },
              descendTrigger: { code: "GamepadB", requireCleanPress: false },
              flightToggleTrigger: { code: "GamepadDpadDown", requireCleanPress: true },
              dashMode: "quickPress",
              dashTargetDistance: 10,
              dashRetriggerOnHold: true,
              dashTrigger: { code: "GamepadLB", requireCleanPress: false },
              dashCancelTrigger: { code: "GamepadLS", requireCleanPress: true },
              requireCleanAscendPress: false,
              faceFlightDirection: true,
              altitudeMode: "manual",
              coastHeight: 1.5,
              flightActivationMode: "toggle",
            } : {
              type: "flight",
              id: newId,
              name: "Flight & Glide",
              enabled: true,
              mode: "wasd",
              moveKeys: { upKey: "KeyW", downKey: "KeyS", leftKey: "KeyA", rightKey: "KeyD", requireCleanPress: false },
              forwardTrigger: { code: "MouseRight", requireCleanPress: false },
              reverseKey: "KeyS",
              strafeLeftKey: "KeyA",
              strafeRightKey: "KeyD",
              ascendTrigger: { code: "Space", requireCleanPress: false },
              descendTrigger: { code: "ControlLeft", requireCleanPress: false },
              flightToggleTrigger: { code: "KeyG", requireCleanPress: true },
              dashMode: "quickPress",
              dashTargetDistance: 10,
              dashRetriggerOnHold: true,
              dashTrigger: { code: "ShiftLeft", requireCleanPress: false },
              dashCancelTrigger: { code: "KeyX", requireCleanPress: true },
              requireCleanAscendPress: false,
              faceFlightDirection: true,
              altitudeMode: "manual",
              coastHeight: 1.5,
              flightActivationMode: "toggle",
            });
          } else if (type === "telekinesis") {
            rawBlocks.push(isGamepad ? {
              type: "telekinesis",
              id: newId,
              name: "Telekinesis & Object Control",
              enabled: true,
              objectControlTrigger: { code: "GamepadRT", requireCleanPress: false },
              elevationControlTrigger: { code: "GamepadLT", requireCleanPress: false },
              grabTrigger: { code: null, requireCleanPress: true },
              releaseTrigger: { code: null, requireCleanPress: true },
              flingTrigger: { code: null, requireCleanPress: true },
              faceHeldObject: true,
              frozenObjectAnchor: "inherit",
              elevationMode: "manualDrag",
              floatHeight: 1.5,
              floatActivationMode: "toggle",
            } : {
              type: "telekinesis",
              id: newId,
              name: "Telekinesis & Object Control",
              enabled: true,
              objectControlTrigger: { code: "MouseLeft", requireCleanPress: false },
              elevationControlTrigger: { code: "MouseRight", requireCleanPress: false },
              grabTrigger: { code: null, requireCleanPress: true },
              releaseTrigger: { code: null, requireCleanPress: true },
              flingTrigger: { code: null, requireCleanPress: true },
              faceHeldObject: true,
              frozenObjectAnchor: "player",
              elevationMode: "manualDrag",
              floatHeight: 1.5,
              floatActivationMode: "toggle",
            });
          } else if (type === "grapple") {
            rawBlocks.push({
              type: "grapple",
              id: newId,
              name: "Grapple & Shove",
              enabled: true,
              grabTrigger: { code: null, requireCleanPress: true },
              releaseTrigger: { code: null, requireCleanPress: true },
              shoveTrigger: { code: null, requireCleanPress: true },
            });
          } else if (type === "cursor") {
            rawBlocks.push({
              type: "cursor",
              id: newId,
              name: "Game Cursor",
              enabled: true,
              stick: isGamepad ? "rightStick" : "none",
              controlMode: "freeCursor",
              activationMode: "always",
              defaultAimMode: "rawVector",
              modeToggleTrigger: { code: "GamepadRS", requireCleanPress: true },
              activationTrigger: { code: null, requireCleanPress: false },
              recenterTrigger: { code: null, requireCleanPress: true },
              cursorSpeed: 17,
              maxDistance: 0,
              lockDistanceToMax: false,
              anchorMode: "player",
              followCharacter: true,
              mouseSensitivity: 1.0,
              speedBoostEnabled: true,
              speedBoostThreshold: 0.8,
              speedBoostMultiplier: 2.0,
              showBoostCircle: true,
              requireStickRecenterOnCursorSwitch: true,
              stickRecenterThreshold: 0.15,
              cursorPresets: DEFAULT_STICK_CURSOR_PRESETS.map((p) => ({ ...p })),
              rawVectorPresets: DEFAULT_RAW_VECTOR_PRESETS.map((p) => ({ ...p })),
            });
          } else if (type === "stageScroller") {
            const resolvedAll = ControlBlockInheritance.resolveBlocks(rawBlocks, deviceChannel, targetPrefabId);
            const synthesized = resolveStageDefinitions(resolvedAll);
            rawBlocks.push({
              type: "stageScroller",
              id: newId,
              name: "Stages & Scroller",
              enabled: true,
              scrollCycleMode: "normal",
              notchesPerStage: 1,
              hudPlacement: "screen",
              hudLayout: "fixed",
              hudIconOnly: true,
              stages: synthesized.length > 0
                ? synthesized.map((s) => ({ ...s }))
                : [{ index: 1, label: "", activationCode: null, mode: "switch", isDefault: true, inScrollWheel: true }],
            });
          }
          ControlsInspector.syncLiveWorkingSchema();
          this.renderActiveView();
        });
      }

      // Delete Block button
      root.querySelectorAll(".btn-block-delete").forEach((btn) => {
        btn.addEventListener("click", () => {
          const bId = (btn as HTMLElement).dataset.blockId;
          const idx = rawBlocks.findIndex((b) => b.id === bId);
          if (idx >= 0) {
            const deleted = rawBlocks[idx];
            rawBlocks.splice(idx, 1);
            if (isGamepad && deleted?.type === "cursor") {
              schema.gamepad.hasCursorBlockMigrated = true;
            }
            ControlsInspector.syncLiveWorkingSchema();
            this.renderActiveView();
          }
        });
      });

      // Toggle Block Enabled checkbox
      root.querySelectorAll(".block-toggle-enabled").forEach((chk) => {
        chk.addEventListener("change", (e) => {
          const bId = (chk as HTMLElement).dataset.blockId;
          const block = rawBlocks.find((b) => b.id === bId);
          if (block) {
            block.enabled = (e.target as HTMLInputElement).checked;
            ControlsInspector.syncLiveWorkingSchema();
            this.renderActiveView();
          }
        });
      });

      // Inherit From Schema selector
      root.querySelectorAll(".block-inherit-source").forEach((sel) => {
        sel.addEventListener("change", (e) => {
          const bId = (sel as HTMLElement).dataset.blockId;
          const rawBlock = rawBlocks.find((b) => b.id === bId);
          if (!rawBlock) return;
          const parentId = (e.target as HTMLSelectElement).value;
          if (!parentId) {
            ControlBlockInheritance.detachInheritance(rawBlock, deviceChannel, targetPrefabId);
          } else if (!ControlBlockInheritance.wouldCreateCycle(targetPrefabId, parentId, rawBlock.type, deviceChannel)) {
            rawBlock.inheritFromPrefabId = parentId;
            ControlBlockInheritance.stripToInheritanceStub(rawBlock);
          }
          ControlsInspector.syncLiveWorkingSchema();
          this.renderActiveView();
        });
      });

      // Reset all per-field overrides on an inheriting block
      root.querySelectorAll(".btn-block-reset-overrides").forEach((btn) => {
        btn.addEventListener("click", () => {
          const bId = (btn as HTMLElement).dataset.blockId;
          const rawBlock = rawBlocks.find((b) => b.id === bId);
          if (rawBlock) {
            ControlBlockInheritance.stripToInheritanceStub(rawBlock);
            ControlsInspector.syncLiveWorkingSchema();
            this.renderActiveView();
          }
        });
      });

      // Reset single overridden field on an inheriting block
      root.querySelectorAll(".btn-block-reset-single-override").forEach((btn) => {
        btn.addEventListener("click", () => {
          const bId = (btn as HTMLElement).dataset.blockId;
          const fieldKey = (btn as HTMLElement).dataset.fieldKey;
          const rawBlock = rawBlocks.find((b) => b.id === bId);
          if (rawBlock && fieldKey && Array.isArray(rawBlock.overriddenFields)) {
            rawBlock.overriddenFields = rawBlock.overriddenFields.filter((f) => f !== fieldKey);
            ControlsInspector.syncLiveWorkingSchema();
            this.renderActiveView();
          }
        });
      });

      // Override-tracking proxy view used by all setting edit listeners below
      const blocks = {
        find: (pred: (b: ControlBlock) => boolean): ControlBlock | undefined => {
          const found = rawBlocks.find(pred);
          return found
            ? ControlBlockInheritance.createOverrideTrackingProxy(
              found,
              deviceChannel,
              targetPrefabId,
              (rootPrefabId, affectedPrefabIds) => this.handleParentBlockMutation(rootPrefabId, affectedPrefabIds)
            )
            : undefined;
        },
      };

      // Bind Primary Input Slot
      root.querySelectorAll(".btn-block-slot-bind").forEach((btn) => {
        btn.addEventListener("click", () => {
          const bId = (btn as HTMLElement).dataset.blockId;
          const slotName = (btn as HTMLElement).dataset.slotName;
          if (bId && slotName) {
            this.startBlockKeyListening(bId, slotName);
          }
        });
      });

      // Touch Trigger Dropdown Binding
      root.querySelectorAll(".block-slot-touch-select").forEach((el) => {
        const sel = el as HTMLSelectElement;
        sel.addEventListener("change", () => {
          const bId = sel.dataset.blockId;
          const slotName = sel.dataset.slotName;
          const block = blocks.find((b) => b.id === bId);
          if (block && slotName) {
            let slot = (block as any)[slotName] as BlockInputSlot | undefined;
            if (!slot) {
              slot = { code: null };
              (block as any)[slotName] = slot;
            }
            slot.code = sel.value || null;
            ControlsInspector.syncLiveWorkingSchema();
            this.renderActiveView();
          }
        });
      });

      // Touch Gate Button Dropdown Binding
      root.querySelectorAll(".block-slot-touch-gate-select").forEach((el) => {
        const sel = el as HTMLSelectElement;
        sel.addEventListener("change", () => {
          const bId = sel.dataset.blockId;
          const slotName = sel.dataset.slotName;
          const gateIdx = Number(sel.dataset.gateIdx);
          const block = blocks.find((b) => b.id === bId);
          if (block && slotName && Number.isFinite(gateIdx)) {
            const slot = (block as any)[slotName] as BlockInputSlot | undefined;
            if (slot && Array.isArray(slot.gateButtons)) {
              slot.gateButtons[gateIdx] = sel.value || "";
              ControlsInspector.syncLiveWorkingSchema();
              this.renderActiveView();
            }
          }
        });
      });

      // Touch 2D Vector / Aim / Cursor Dropdown Binding
      root.querySelectorAll(".block-touch-vector-select").forEach((el) => {
        const sel = el as HTMLSelectElement;
        sel.addEventListener("change", () => {
          const bId = sel.dataset.blockId;
          const fieldName = sel.dataset.fieldName;
          const block = blocks.find((b) => b.id === bId);
          if (block && fieldName) {
            (block as any)[fieldName] = sel.value || null;
            ControlsInspector.syncLiveWorkingSchema();
            this.renderActiveView();
          }
        });
      });

      // Toggle Slot Direct vs Staged Mode
      root.querySelectorAll(".btn-block-slot-mode").forEach((btn) => {
        btn.addEventListener("click", () => {
          const bId = (btn as HTMLElement).dataset.blockId;
          const slotName = (btn as HTMLElement).dataset.slotName;
          const nextMode = (btn as HTMLElement).dataset.mode as "direct" | "staged" | undefined;
          const block = blocks.find((b) => b.id === bId);
          if (block && slotName && nextMode) {
            let slot = (block as any)[slotName] as BlockInputSlot | undefined;
            if (!slot) {
              slot = { code: null };
              (block as any)[slotName] = slot;
            }
            slot.inputMode = nextMode;
            if (nextMode === "staged") {
              const scroller = this.ensureStageScrollerWithStages(rawBlocks, deviceChannel, targetPrefabId);
              const list = scroller.stages || [];
              if (typeof slot.stageIndex !== "number" || !Number.isFinite(slot.stageIndex)) {
                slot.stageIndex = list.length > 0 ? Math.trunc(list[0].index) : 1;
              }
              delete slot.stageGroup;
              delete slot.stageCode;
              delete slot.stageMode;
              delete slot.stageDefault;
            }
            ControlsInspector.syncLiveWorkingSchema();
            this.renderActiveView();
          }
        });
      });

      // Slot Stage Dropdown Assignment (Stage-First)
      root.querySelectorAll(".block-slot-stage-select").forEach((sel) => {
        sel.addEventListener("change", (e) => {
          const bId = (sel as HTMLElement).dataset.blockId;
          const slotName = (sel as HTMLElement).dataset.slotName;
          const rawVal = (e.target as HTMLSelectElement).value;
          const block = blocks.find((b) => b.id === bId);
          if (block && slotName) {
            let slot = (block as any)[slotName] as BlockInputSlot | undefined;
            if (!slot) {
              slot = { code: null, inputMode: "staged" };
              (block as any)[slotName] = slot;
            }
            const scroller = this.ensureStageScrollerWithStages(rawBlocks, deviceChannel, targetPrefabId);
            const list = (scroller.stages || []).map((d) => ({ ...d }));
            if (rawVal === "__new__") {
              const maxIdx = list.reduce((m, d) => Math.max(m, Math.trunc(d.index)), 0);
              const nextIdx = maxIdx + 1;
              list.push({
                index: nextIdx,
                label: "",
                activationCode: null,
                mode: "switch",
                isDefault: list.length === 0,
                inScrollWheel: true,
              });
              scroller.stages = list;
              slot.stageIndex = nextIdx;
            } else {
              const parsed = parseInt(rawVal, 10);
              if (Number.isFinite(parsed) && parsed >= 1) {
                slot.stageIndex = parsed;
              }
            }
            delete slot.stageGroup;
            delete slot.stageCode;
            delete slot.stageMode;
            delete slot.stageDefault;
            ControlsInspector.syncLiveWorkingSchema();
            this.renderActiveView();
          }
        });
      });

      // Jump to Stages & Scroller card from slot
      root.querySelectorAll(".btn-slot-scroll-to-stages").forEach((btn) => {
        btn.addEventListener("click", () => {
          let scrollerBlock = rawBlocks.find((b) => b.type === "stageScroller");
          if (!scrollerBlock) {
            this.ensureStageScrollerWithStages(rawBlocks, deviceChannel, targetPrefabId);
            ControlsInspector.syncLiveWorkingSchema();
            this.renderActiveView();
            scrollerBlock = rawBlocks.find((b) => b.type === "stageScroller");
          }
          const doc = btn.ownerDocument;
          if (scrollerBlock && doc) {
            const card = doc.querySelector(`.control-block-card[data-block-id="${scrollerBlock.id}"]`);
            if (card) {
              card.scrollIntoView({ behavior: "smooth", block: "center" });
            }
          }
        });
      });

      // Centralized Stage Definitions Manager (Add / Label / Key / Mode / Default / Wheel / Delete)
      const mutateStageDefs = (
        mutator: (list: StageDefinition[]) => void
      ) => {
        const scroller = this.ensureStageScrollerWithStages(rawBlocks, deviceChannel, targetPrefabId);
        const list = (scroller.stages || []).map((d) => ({ ...d }));
        mutator(list);
        list.sort((a, b) => a.index - b.index);
        scroller.stages = list;
        ControlsInspector.syncLiveWorkingSchema();
        this.renderActiveView();
      };

      root.querySelectorAll(".btn-stage-def-add").forEach((btn) => {
        btn.addEventListener("click", () => {
          mutateStageDefs((list) => {
            const maxIdx = list.reduce((m, d) => Math.max(m, Math.trunc(d.index)), 0);
            list.push({
              index: maxIdx + 1,
              label: "",
              activationCode: null,
              mode: "switch",
              isDefault: list.length === 0,
              inScrollWheel: true,
            });
          });
        });
      });

      root.querySelectorAll(".block-stage-def-label").forEach((inp) => {
        inp.addEventListener("change", (e) => {
          const idx = parseInt((inp as HTMLElement).dataset.stageIndex || "", 10);
          if (!Number.isFinite(idx)) return;
          const nextLabel = (e.target as HTMLInputElement).value.trim();
          mutateStageDefs((list) => {
            const item = list.find((d) => Math.trunc(d.index) === idx);
            if (item) item.label = nextLabel || undefined;
          });
        });
      });

      root.querySelectorAll(".btn-stage-def-key-bind").forEach((btn) => {
        btn.addEventListener("click", () => {
          const bId = (btn as HTMLElement).dataset.blockId;
          const idx = parseInt((btn as HTMLElement).dataset.stageIndex || "", 10);
          if (bId && Number.isFinite(idx)) {
            this.startBlockKeyListening(bId, "stages", undefined, undefined, true, idx);
          }
        });
      });

      root.querySelectorAll(".btn-stage-def-key-clear").forEach((btn) => {
        btn.addEventListener("click", () => {
          const idx = parseInt((btn as HTMLElement).dataset.stageIndex || "", 10);
          if (!Number.isFinite(idx)) return;
          mutateStageDefs((list) => {
            const item = list.find((d) => Math.trunc(d.index) === idx);
            if (item) item.activationCode = null;
          });
        });
      });

      root.querySelectorAll(".block-stage-def-mode").forEach((sel) => {
        sel.addEventListener("change", (e) => {
          const idx = parseInt((sel as HTMLElement).dataset.stageIndex || "", 10);
          if (!Number.isFinite(idx)) return;
          const val = (e.target as HTMLSelectElement).value as InputSlotStageMode;
          mutateStageDefs((list) => {
            const item = list.find((d) => Math.trunc(d.index) === idx);
            if (item) item.mode = val;
          });
        });
      });

      root.querySelectorAll(".block-stage-def-default").forEach((chk) => {
        chk.addEventListener("change", (e) => {
          const idx = parseInt((chk as HTMLElement).dataset.stageIndex || "", 10);
          if (!Number.isFinite(idx)) return;
          const checked = (e.target as HTMLInputElement).checked;
          mutateStageDefs((list) => {
            for (const d of list) {
              if (Math.trunc(d.index) === idx) {
                d.isDefault = checked;
              } else if (checked) {
                d.isDefault = false;
              }
            }
          });
        });
      });

      root.querySelectorAll(".block-stage-def-wheel").forEach((chk) => {
        chk.addEventListener("change", (e) => {
          const idx = parseInt((chk as HTMLElement).dataset.stageIndex || "", 10);
          if (!Number.isFinite(idx)) return;
          const checked = (e.target as HTMLInputElement).checked;
          mutateStageDefs((list) => {
            const item = list.find((d) => Math.trunc(d.index) === idx);
            if (item) item.inScrollWheel = checked;
          });
        });
      });

      root.querySelectorAll(".btn-stage-def-delete").forEach((btn) => {
        btn.addEventListener("click", () => {
          const idx = parseInt((btn as HTMLElement).dataset.stageIndex || "", 10);
          if (!Number.isFinite(idx)) return;
          mutateStageDefs((list) => {
            const pos = list.findIndex((d) => Math.trunc(d.index) === idx);
            if (pos >= 0) list.splice(pos, 1);
          });
        });
      });

      // Clear Primary Input Slot (X button)
      root.querySelectorAll(".btn-block-slot-clear").forEach((btn) => {
        btn.addEventListener("click", () => {
          const bId = (btn as HTMLElement).dataset.blockId;
          const slotName = (btn as HTMLElement).dataset.slotName;
          const block = blocks.find((b) => b.id === bId);
          if (block && slotName) {
            const slot = (block as any)[slotName];
            if (slot) {
              slot.code = null;
              slot.showInLegend = false;
            }
            ControlsInspector.syncLiveWorkingSchema();
            this.renderActiveView();
          }
        });
      });

      // Toggle Legend Visibility per Control Variable (slots, moveKeys, mouse, scroll, joysticks, triggerPullForce)
      root.querySelectorAll(".btn-block-legend-toggle").forEach((btn) => {
        btn.addEventListener("click", () => {
          const el = btn as HTMLElement;
          const bId = el.dataset.blockId;
          const varKey = el.dataset.varKey;
          const isSlot = el.dataset.isSlot === "1";
          const block = blocks.find((b) => b.id === bId);
          if (!block || !varKey) return;
          if (isSlot) {
            let slot = (block as any)[varKey] as BlockInputSlot | undefined;
            if (!slot) {
              slot = { code: null, showInLegend: false };
              (block as any)[varKey] = slot;
            }
            const curVisible = slot.showInLegend !== false;
            slot.showInLegend = !curVisible;
          } else {
            const nextVis = { ...(block.legendVisibility || {}) };
            const curVisible = nextVis[varKey] !== false;
            nextVis[varKey] = !curVisible;
            block.legendVisibility = nextVis;
          }
          ControlsInspector.syncLiveWorkingSchema();
          this.renderActiveView();
        });
      });

      // Bind Gate Key
      root.querySelectorAll(".btn-block-slot-gate-bind").forEach((btn) => {
        btn.addEventListener("click", () => {
          const bId = (btn as HTMLElement).dataset.blockId;
          const slotName = (btn as HTMLElement).dataset.slotName;
          const gateIdx = parseInt((btn as HTMLElement).dataset.gateIdx || "-1", 10);
          if (bId && slotName && gateIdx >= 0) {
            this.startBlockKeyListening(bId, slotName, gateIdx);
          }
        });
      });

      // Remove Gate Key (X button)
      root.querySelectorAll(".btn-block-slot-gate-remove").forEach((btn) => {
        btn.addEventListener("click", () => {
          const bId = (btn as HTMLElement).dataset.blockId;
          const slotName = (btn as HTMLElement).dataset.slotName;
          const gateIdx = parseInt((btn as HTMLElement).dataset.gateIdx || "-1", 10);
          const block = blocks.find((b) => b.id === bId);
          if (block && slotName && gateIdx >= 0) {
            const slot = (block as any)[slotName];
            if (slot && slot.gateButtons) {
              slot.gateButtons.splice(gateIdx, 1);
            }
            ControlsInspector.syncLiveWorkingSchema();
            this.renderActiveView();
          }
        });
      });

      // Add Gate Key
      root.querySelectorAll(".btn-block-slot-add-gate").forEach((btn) => {
        btn.addEventListener("click", () => {
          const bId = (btn as HTMLElement).dataset.blockId;
          const slotName = (btn as HTMLElement).dataset.slotName;
          const block = blocks.find((b) => b.id === bId);
          if (bId && block && slotName) {
            let slot = (block as any)[slotName];
            if (!slot) {
              (block as any)[slotName] = { code: null, gateButtons: [] };
              slot = (block as any)[slotName];
            }
            slot.gateButtons = slot.gateButtons || [];
            const newIdx = slot.gateButtons.length;
            if (this.activeTab === "touch") {
              slot.gateButtons.push("");
              ControlsInspector.syncLiveWorkingSchema();
              this.renderActiveView();
            } else {
              slot.gateButtons.push("KeyD");
              ControlsInspector.syncLiveWorkingSchema();
              this.startBlockKeyListening(bId, slotName, newIdx);
            }
          }
        });
      });

      // Melee Punch in Latest Movement Direction Toggle
      root.querySelectorAll(".melee-punch-in-move-dir").forEach((chk) => {
        chk.addEventListener("change", (e) => {
          const bId = (chk as HTMLElement).dataset.blockId;
          const blk = blocks.find((b) => b.id === bId) as MeleeControlBlock | undefined;
          if (blk) {
            blk.punchInMovementDirection = (e.target as HTMLInputElement).checked;
            ControlsInspector.syncLiveWorkingSchema();
            this.renderActiveView();
          }
        });
      });

      // Melee Hold-to-Repeat Toggle
      root.querySelectorAll(".melee-hold-to-repeat").forEach((chk) => {
        chk.addEventListener("change", (e) => {
          const bId = (chk as HTMLElement).dataset.blockId;
          const blk = blocks.find((b) => b.id === bId) as MeleeControlBlock | undefined;
          if (blk) {
            blk.holdToRepeat = (e.target as HTMLInputElement).checked;
            ControlsInspector.syncLiveWorkingSchema();
            refreshInheritanceUi(bId);
          }
        });
      });

      root.querySelectorAll(".telepunch-punch-in-move-dir").forEach((chk) => {
        chk.addEventListener("change", (e) => {
          const bId = (chk as HTMLElement).dataset.blockId;
          const blk = blocks.find((b) => b.id === bId) as TelepunchControlBlock | undefined;
          if (blk) {
            blk.punchInMovementDirection = (e.target as HTMLInputElement).checked;
            ControlsInspector.syncLiveWorkingSchema();
            this.renderActiveView();
          }
        });
      });

      // Move Keys (WASD / Relative Strafe)
      root.querySelectorAll(".btn-block-move-key").forEach((btn) => {
        btn.addEventListener("click", () => {
          const bId = (btn as HTMLElement).dataset.blockId;
          const moveKey = (btn as HTMLElement).dataset.moveKey as any;
          if (bId && moveKey) {
            this.startBlockKeyListening(bId, "moveKeys", undefined, moveKey);
          }
        });
      });

      // Move Key Clear (X button)
      root.querySelectorAll(".btn-block-move-key-clear").forEach((btn) => {
        btn.addEventListener("click", () => {
          const bId = (btn as HTMLElement).dataset.blockId;
          const moveKey = (btn as HTMLElement).dataset.moveKey as any;
          const block = blocks.find((b) => b.id === bId);
          if (block && (block.type === "locomotion" || block.type === "walkSprint" || block.type === "rollMovement" || block.type === "flight") && moveKey) {
            const loco = block as WalkSprintControlBlock | RollMovementControlBlock | FlightControlBlock;
            if (moveKey === "reverseKey" || moveKey === "strafeLeftKey" || moveKey === "strafeRightKey") {
              (loco as any)[moveKey] = null;
            } else if (loco.moveKeys) {
              loco.moveKeys[moveKey as "upKey" | "downKey" | "leftKey" | "rightKey"] = null;
            }
            ControlsInspector.syncLiveWorkingSchema();
            this.renderActiveView();
          }
        });
      });

      // Locomotion / Flight Mode selector
      root.querySelectorAll(".block-loco-mode").forEach((sel) => {
        sel.addEventListener("change", (e) => {
          const bId = (sel as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as WalkSprintControlBlock | RollMovementControlBlock | FlightControlBlock | undefined;
          if (block) {
            block.mode = (e.target as HTMLSelectElement).value as any;
            if (block.mode === "analogStick" && block.type !== "flight") {
              block.cursorSteerMode = "never";
              block.cursorSteerTrigger = { code: null };
              block.stickCursorInFront = false;
              block.rawDirectionWhileWalking = false;
            }
            if (block.type === "rollMovement" && block.mode === "stickDirectionDriveButton") {
              const rb = block as RollMovementControlBlock;
              if (this.activeTab === "gamepad") {
                if (!rb.forwardTrigger?.code || rb.forwardTrigger.code === "GamepadRT") {
                  rb.forwardTrigger = { code: "GamepadLT", requireCleanPress: false };
                }
                if (rb.brake?.code === "GamepadLT") {
                  rb.brake = { code: "GamepadLS", requireCleanPress: false };
                }
              }
              rb.enableAnalogTriggerHighAccel = rb.enableAnalogTriggerHighAccel ?? true;
              rb.triggerHighAccelThreshold = rb.triggerHighAccelThreshold ?? 0.5;
              rb.accelerateInCurrentDirectionWhenStickIdle = rb.accelerateInCurrentDirectionWhenStickIdle ?? true;
            }
            ControlsInspector.syncLiveWorkingSchema();
            this.renderActiveView();
          }
        });
      });

      // Slot Clean Press Toggle
      root.querySelectorAll(".block-slot-clean-toggle").forEach((chk) => {
        chk.addEventListener("change", (e) => {
          const bId = (chk as HTMLElement).dataset.blockId;
          const slotName = (chk as HTMLElement).dataset.slotName;
          const block = blocks.find((b) => b.id === bId);
          if (block && slotName) {
            const slot = (block as any)[slotName] as BlockInputSlot | undefined;
            const checked = (e.target as HTMLInputElement).checked;
            if (slot) {
              slot.requireCleanPress = checked;
            } else {
              (block as any)[slotName] = { code: null, requireCleanPress: checked };
            }
            ControlsInspector.syncLiveWorkingSchema();
            this.renderActiveView();
          }
        });
      });

      // Move Keys Clean Tap Toggle
      root.querySelectorAll(".block-move-keys-clean-toggle").forEach((chk) => {
        chk.addEventListener("change", (e) => {
          const bId = (chk as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId);
          if (block && (block.type === "locomotion" || block.type === "walkSprint" || block.type === "rollMovement" || block.type === "flight")) {
            const loco = block as WalkSprintControlBlock | RollMovementControlBlock | FlightControlBlock;
            loco.moveKeys = loco.moveKeys || {};
            loco.moveKeys.requireCleanPress = (e.target as HTMLInputElement).checked;
            ControlsInspector.syncLiveWorkingSchema();
            this.renderActiveView();
          }
        });
      });

      // Sprint mode
      root.querySelectorAll(".block-sprint-mode").forEach((sel) => {
        sel.addEventListener("change", (e) => {
          const bId = (sel as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as WalkSprintControlBlock | RollMovementControlBlock;
          if (block && block.sprint) {
            block.sprint.mode = (e.target as HTMLSelectElement).value as any;
            block.sprint.requireCleanPress = block.sprint.mode === "toggle";
            ControlsInspector.syncLiveWorkingSchema();
            refreshInheritanceUi(bId);
          }
        });
      });

      // Double-tap direction key to sprint toggle
      root.querySelectorAll(".block-double-tap-sprint").forEach((chk) => {
        chk.addEventListener("change", (e) => {
          const bId = (chk as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as WalkSprintControlBlock | RollMovementControlBlock;
          if (block) {
            block.doubleTapDirectionToSprint = (e.target as HTMLInputElement).checked;
            if (block.doubleTapDirectionToSprint && block.doubleTapSprintWindowMs === undefined) {
              block.doubleTapSprintWindowMs = 280;
            }
            ControlsInspector.syncLiveWorkingSchema();
            refreshInheritanceUi(bId);
            this.renderActiveView();
          }
        });
      });

      // Double-tap sprint window (ms)
      root.querySelectorAll(".block-double-tap-sprint-window").forEach((inp) => {
        inp.addEventListener("change", (e) => {
          const bId = (inp as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as WalkSprintControlBlock | RollMovementControlBlock;
          if (block) {
            const raw = Number((e.target as HTMLInputElement).value);
            const clamped = Math.max(100, Math.min(800, Number.isFinite(raw) ? Math.round(raw) : 280));
            block.doubleTapSprintWindowMs = clamped;
            (e.target as HTMLInputElement).value = String(clamped);
            ControlsInspector.syncLiveWorkingSchema();
            refreshInheritanceUi(bId);
          }
        });
      });

      // Roll movement: analog trigger high acceleration toggle
      root.querySelectorAll(".block-roll-trigger-high-accel").forEach((chk) => {
        chk.addEventListener("change", (e) => {
          const bId = (chk as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as RollMovementControlBlock;
          if (block) {
            block.enableAnalogTriggerHighAccel = (e.target as HTMLInputElement).checked;
            ControlsInspector.syncLiveWorkingSchema();
            refreshInheritanceUi(bId);
            this.renderActiveView();
          }
        });
      });

      // Roll movement: show/hide trigger meter HUD toggle
      root.querySelectorAll(".block-roll-show-trigger-meter").forEach((chk) => {
        chk.addEventListener("change", (e) => {
          const bId = (chk as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as RollMovementControlBlock;
          if (block) {
            block.showTriggerMeter = (e.target as HTMLInputElement).checked;
            ControlsInspector.syncLiveWorkingSchema();
            refreshInheritanceUi(bId);
          }
        });
      });

      // Roll movement: analog trigger high acceleration threshold (%)
      root.querySelectorAll(".block-roll-trigger-threshold").forEach((inp) => {
        inp.addEventListener("change", (e) => {
          const bId = (inp as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as RollMovementControlBlock;
          if (block) {
            const rawPct = Number((e.target as HTMLInputElement).value);
            const clampedPct = Math.max(15, Math.min(95, Number.isFinite(rawPct) ? Math.round(rawPct) : 50));
            block.triggerHighAccelThreshold = clampedPct / 100;
            (e.target as HTMLInputElement).value = String(clampedPct);
            ControlsInspector.syncLiveWorkingSchema();
            refreshInheritanceUi(bId);
            this.renderActiveView();
          }
        });
      });

      // Roll movement: accelerate in current movement direction when stick is neutral
      root.querySelectorAll(".block-roll-idle-motion-dir").forEach((chk) => {
        chk.addEventListener("change", (e) => {
          const bId = (chk as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as RollMovementControlBlock;
          if (block) {
            block.accelerateInCurrentDirectionWhenStickIdle = (e.target as HTMLInputElement).checked;
            ControlsInspector.syncLiveWorkingSchema();
            refreshInheritanceUi(bId);
          }
        });
      });

      // Roll movement: double-press accelerateInMotionTrigger for high acceleration
      root.querySelectorAll(".block-roll-double-tap-motion-accel").forEach((chk) => {
        chk.addEventListener("change", (e) => {
          const bId = (chk as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as RollMovementControlBlock;
          if (block) {
            block.doubleTapAccelerateInMotionToSprint = (e.target as HTMLInputElement).checked;
            ControlsInspector.syncLiveWorkingSchema();
            refreshInheritanceUi(bId);
          }
        });
      });

      // Roll movement: auto-reenter roll mode from walk on accelerate trigger
      root.querySelectorAll(".block-roll-reenter-accel").forEach((chk) => {
        chk.addEventListener("change", (e) => {
          const bId = (chk as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as RollMovementControlBlock;
          if (block) {
            block.reenterRollOnAccelerateTrigger = (e.target as HTMLInputElement).checked;
            ControlsInspector.syncLiveWorkingSchema();
            refreshInheritanceUi(bId);
          }
        });
      });

      // Roll movement: allow fresh accelerate trigger press to re-enter roll mode at empty energy
      root.querySelectorAll(".block-roll-reenter-accel-empty-energy").forEach((chk) => {
        chk.addEventListener("change", (e) => {
          const bId = (chk as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as RollMovementControlBlock;
          if (block) {
            block.reenterRollOnAccelerateTriggerAtEmptyEnergy = (e.target as HTMLInputElement).checked;
            ControlsInspector.syncLiveWorkingSchema();
            refreshInheritanceUi(bId);
          }
        });
      });

      // Roll movement: auto-reenter roll mode from walk on double-tap direction keys
      root.querySelectorAll(".block-roll-reenter-double-tap").forEach((chk) => {
        chk.addEventListener("change", (e) => {
          const bId = (chk as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as RollMovementControlBlock;
          if (block) {
            block.reenterRollOnDoubleTapDirection = (e.target as HTMLInputElement).checked;
            ControlsInspector.syncLiveWorkingSchema();
            refreshInheritanceUi(bId);
          }
        });
      });

      // Jump require clean press toggle
      root.querySelectorAll(".block-jump-clean-toggle").forEach((chk) => {
        chk.addEventListener("change", (e) => {
          const bId = (chk as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as JumpControlBlock;
          if (block) {
            const checked = (e.target as HTMLInputElement).checked;
            block.requireCleanPress = checked;
            if (block.jump) block.jump.requireCleanPress = checked;
            if (block.jumpTrigger) block.jumpTrigger.requireCleanPress = checked;
            ControlsInspector.syncLiveWorkingSchema();
            this.renderActiveView();
          }
        });
      });

      // Flight require clean ascend toggle
      root.querySelectorAll(".block-flight-clean-toggle").forEach((chk) => {
        chk.addEventListener("change", (e) => {
          const bId = (chk as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as FlightControlBlock;
          if (block) {
            const checked = (e.target as HTMLInputElement).checked;
            block.requireCleanAscendPress = checked;
            if (block.ascendTrigger) block.ascendTrigger.requireCleanPress = checked;
            ControlsInspector.syncLiveWorkingSchema();
            this.renderActiveView();
          }
        });
      });

      // Flight altitude mode selector
      root.querySelectorAll(".block-flight-altitude-mode").forEach((sel) => {
        sel.addEventListener("change", (e) => {
          const bId = (sel as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as FlightControlBlock | undefined;
          if (block) {
            block.altitudeMode = (e.target as HTMLSelectElement).value as any;
            block.coastHeight = Number.isFinite(block.coastHeight) ? Math.max(0.1, Number(block.coastHeight)) : 1.5;
            ControlsInspector.syncLiveWorkingSchema();
            this.renderActiveView();
          }
        });
      });

      // Flight activation mode selector
      root.querySelectorAll(".block-flight-activation-mode").forEach((sel) => {
        sel.addEventListener("change", (e) => {
          const bId = (sel as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as FlightControlBlock | undefined;
          if (block) {
            block.flightActivationMode = (e.target as HTMLSelectElement).value as any;
            if (block.flightToggleTrigger) {
              block.flightToggleTrigger.requireCleanPress = block.flightActivationMode !== "hold";
            }
            ControlsInspector.syncLiveWorkingSchema();
            this.renderActiveView();
          }
        });
      });

      // Flight fixed-surface coast distance numeric input
      root.querySelectorAll(".block-flight-coast-height").forEach((inp) => {
        const applyCoastHeight = (e: Event, clampOnFinish: boolean) => {
          const bId = (inp as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as FlightControlBlock | undefined;
          if (!block) return;
          const raw = parseFloat((e.target as HTMLInputElement).value);
          if (Number.isFinite(raw)) {
            const clamped = Math.max(0.1, Math.min(20, raw));
            block.coastHeight = clamped;
            if (clampOnFinish) {
              (e.target as HTMLInputElement).value = String(clamped);
            }
            ControlsInspector.syncLiveWorkingSchema();
            refreshInheritanceUi(bId);
          } else if (clampOnFinish) {
            const fallback = Number.isFinite(block.coastHeight) ? Math.max(0.1, Math.min(20, Number(block.coastHeight))) : 1.5;
            block.coastHeight = fallback;
            (e.target as HTMLInputElement).value = String(fallback);
            ControlsInspector.syncLiveWorkingSchema();
            refreshInheritanceUi(bId);
          }
        };
        inp.addEventListener("input", (e) => applyCoastHeight(e, false));
        inp.addEventListener("change", (e) => applyCoastHeight(e, true));
      });

      // Flight self-throw dash control mode dropdown
      root.querySelectorAll(".block-flight-dash-mode").forEach((sel) => {
        sel.addEventListener("change", (e) => {
          const bId = (sel as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as FlightControlBlock | undefined;
          if (!block) return;
          const val = (e.target as HTMLSelectElement).value;
          block.dashMode = val === "quickPress" ? "quickPress" : "aimAndRelease";
          if (!Number.isFinite(block.dashTargetDistance)) {
            block.dashTargetDistance = 10.0;
          }
          ControlsInspector.syncLiveWorkingSchema();
          this.renderActiveView();
        });
      });

      // Flight quick-press target dash horizontal distance numeric input
      root.querySelectorAll(".block-flight-dash-target-dist").forEach((inp) => {
        const applyTargetDist = (e: Event, clampOnFinish: boolean) => {
          const bId = (inp as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as FlightControlBlock | undefined;
          if (!block) return;
          const raw = parseFloat((e.target as HTMLInputElement).value);
          if (Number.isFinite(raw)) {
            const clamped = Math.max(0.5, Math.min(50, raw));
            block.dashTargetDistance = clamped;
            if (clampOnFinish) {
              (e.target as HTMLInputElement).value = String(clamped);
            }
            ControlsInspector.syncLiveWorkingSchema();
            refreshInheritanceUi(bId);
          } else if (clampOnFinish) {
            const fallback = Number.isFinite(block.dashTargetDistance) ? Math.max(0.5, Math.min(50, Number(block.dashTargetDistance))) : 10.0;
            block.dashTargetDistance = fallback;
            (e.target as HTMLInputElement).value = String(fallback);
            ControlsInspector.syncLiveWorkingSchema();
            refreshInheritanceUi(bId);
          }
        };
        inp.addEventListener("input", (e) => applyTargetDist(e, false));
        inp.addEventListener("change", (e) => applyTargetDist(e, true));
      });

      // Flight quick-press retrigger within same press toggle
      root.querySelectorAll(".block-flight-dash-retrigger-toggle").forEach((chk) => {
        chk.addEventListener("change", (e) => {
          const bId = (chk as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as FlightControlBlock | undefined;
          if (!block) return;
          const checked = (e.target as HTMLInputElement).checked;
          block.dashRetriggerOnHold = checked;
          if (block.dashTrigger) {
            block.dashTrigger.requireCleanPress = !checked;
          }
          ControlsInspector.syncLiveWorkingSchema();
          this.renderActiveView();
        });
      });

      // Flight auto-face direction toggle
      root.querySelectorAll(".block-flight-face-toggle").forEach((chk) => {
        chk.addEventListener("change", (e) => {
          const bId = (chk as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as FlightControlBlock;
          if (block) {
            block.faceFlightDirection = (e.target as HTMLInputElement).checked;
            ControlsInspector.syncLiveWorkingSchema();
            refreshInheritanceUi(bId);
          }
        });
      });

      // Roll auto-face direction toggle
      root.querySelectorAll(".block-roll-face-toggle").forEach((chk) => {
        chk.addEventListener("change", (e) => {
          const bId = (chk as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as RollMovementControlBlock;
          if (block) {
            block.faceRollDirection = (e.target as HTMLInputElement).checked;
            ControlsInspector.syncLiveWorkingSchema();
            refreshInheritanceUi(bId);
          }
        });
      });

      // Roll trajectory preview toggle
      root.querySelectorAll(".block-roll-trajectory-toggle").forEach((chk) => {
        chk.addEventListener("change", (e) => {
          const bId = (chk as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as RollMovementControlBlock;
          if (block) {
            block.showRollTrajectory = (e.target as HTMLInputElement).checked;
            ControlsInspector.syncLiveWorkingSchema();
            refreshInheritanceUi(bId);
          }
        });
      });

      // Auto-enter Walk Mode when braking stops spin completely
      root.querySelectorAll(".block-roll-auto-walk-brake-stop").forEach((chk) => {
        chk.addEventListener("change", (e) => {
          const bId = (chk as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as RollMovementControlBlock;
          if (block) {
            block.autoWalkOnFullBrakeStop = (e.target as HTMLInputElement).checked;
            ControlsInspector.syncLiveWorkingSchema();
            refreshInheritanceUi(bId);
          }
        });
      });

      // Auto-switch to Walk Mode when accelerating out of roll energy (synced with LocomotionStanceModule)
      root.querySelectorAll(".block-roll-auto-walk-no-energy").forEach((chk) => {
        chk.addEventListener("change", (e) => {
          ControlsInspector.setAutoWalkWhenOutOfRollEnergy((e.target as HTMLInputElement).checked);
        });
      });

      // Telekinesis elevation mode selector
      root.querySelectorAll(".block-tk-elevation-mode").forEach((sel) => {
        sel.addEventListener("change", (e) => {
          const bId = (sel as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as TelekinesisControlBlock | undefined;
          if (block) {
            block.elevationMode = (e.target as HTMLSelectElement).value as any;
            block.floatHeight = Number.isFinite(block.floatHeight) ? Math.max(0.1, Number(block.floatHeight)) : 1.5;
            if (block.elevationControlTrigger) {
              block.elevationControlTrigger.requireCleanPress =
                block.elevationMode === "fixedSurfaceOffset" && (block.floatActivationMode || "toggle") === "toggle";
            }
            ControlsInspector.syncLiveWorkingSchema();
            this.renderActiveView();
          }
        });
      });

      // Telekinesis fixed-surface float activation mode selector
      root.querySelectorAll(".block-tk-float-activation-mode").forEach((sel) => {
        sel.addEventListener("change", (e) => {
          const bId = (sel as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as TelekinesisControlBlock | undefined;
          if (block) {
            block.floatActivationMode = (e.target as HTMLSelectElement).value as any;
            if (block.elevationControlTrigger) {
              block.elevationControlTrigger.requireCleanPress =
                (block.elevationMode || "manualDrag") === "fixedSurfaceOffset" && block.floatActivationMode === "toggle";
            }
            ControlsInspector.syncLiveWorkingSchema();
            this.renderActiveView();
          }
        });
      });

      // Telekinesis fixed-surface float height numeric input
      root.querySelectorAll(".block-tk-float-height").forEach((inp) => {
        const applyFloatHeight = (e: Event, clampOnFinish: boolean) => {
          const bId = (inp as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as TelekinesisControlBlock | undefined;
          if (!block) return;
          const raw = parseFloat((e.target as HTMLInputElement).value);
          if (Number.isFinite(raw)) {
            const clamped = Math.max(0.1, Math.min(20, raw));
            block.floatHeight = clamped;
            if (clampOnFinish) {
              (e.target as HTMLInputElement).value = String(clamped);
            }
            ControlsInspector.syncLiveWorkingSchema();
            refreshInheritanceUi(bId);
          } else if (clampOnFinish) {
            const fallback = Number.isFinite(block.floatHeight) ? Math.max(0.1, Math.min(20, Number(block.floatHeight))) : 1.5;
            block.floatHeight = fallback;
            (e.target as HTMLInputElement).value = String(fallback);
            ControlsInspector.syncLiveWorkingSchema();
            refreshInheritanceUi(bId);
          }
        };
        inp.addEventListener("input", (e) => applyFloatHeight(e, false));
        inp.addEventListener("change", (e) => applyFloatHeight(e, true));
      });

      // Telekinesis auto-face floating object toggle
      root.querySelectorAll(".block-tk-face-toggle").forEach((chk) => {
        chk.addEventListener("change", (e) => {
          const bId = (chk as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as TelekinesisControlBlock;
          if (block) {
            block.faceHeldObject = (e.target as HTMLInputElement).checked;
            ControlsInspector.syncLiveWorkingSchema();
            refreshInheritanceUi(bId);
          }
        });
      });

      // Telekinesis frozen object anchor mode (Throw / Shoot / Elevation lock)
      root.querySelectorAll(".block-tk-frozen-anchor").forEach((sel) => {
        sel.addEventListener("change", (e) => {
          const bId = (sel as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as TelekinesisControlBlock;
          if (block) {
            const val = (e.target as HTMLSelectElement).value;
            block.frozenObjectAnchor = val === "player" || val === "screen" || val === "world" ? val : "inherit";
            ControlsInspector.syncLiveWorkingSchema();
            refreshInheritanceUi(bId);
          }
        });
      });

      // Laser aim mode
      root.querySelectorAll(".block-laser-aim-mode").forEach((sel) => {
        sel.addEventListener("change", (e) => {
          const bId = (sel as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as LaserControlBlock;
          if (block) {
            block.aimMode = (e.target as HTMLSelectElement).value as any;
            ControlsInspector.syncLiveWorkingSchema();
            this.renderActiveView();
          }
        });
      });

      // Laser autofire
      root.querySelectorAll(".block-laser-autofire").forEach((chk) => {
        chk.addEventListener("change", (e) => {
          const bId = (chk as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as LaserControlBlock;
          if (block && block.fireTrigger) {
            block.fireTrigger.autoFireWhenAiming = (e.target as HTMLInputElement).checked;
            ControlsInspector.syncLiveWorkingSchema();
            refreshInheritanceUi(bId);
          }
        });
      });

      // Laser lock aim direction on controller Right Stick release
      root.querySelectorAll(".block-laser-lock-aim-dir").forEach((chk) => {
        chk.addEventListener("change", (e) => {
          const bId = (chk as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as LaserControlBlock;
          if (block) {
            block.lockAimDirectionWhileAiming = (e.target as HTMLInputElement).checked;
            ControlsInspector.syncLiveWorkingSchema();
            refreshInheritanceUi(bId);
          }
        });
      });

      // Throw lock aim direction on controller Right Stick release
      root.querySelectorAll(".block-throw-lock-aim-dir").forEach((chk) => {
        chk.addEventListener("change", (e) => {
          const bId = (chk as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as ThrowControlBlock;
          if (block) {
            block.lockAimDirectionWhileAiming = (e.target as HTMLInputElement).checked;
            ControlsInspector.syncLiveWorkingSchema();
            refreshInheritanceUi(bId);
          }
        });
      });

      // Gun lock aim direction while firing on controller Right Stick release
      root.querySelectorAll(".block-gun-lock-aim-dir").forEach((chk) => {
        chk.addEventListener("change", (e) => {
          const bId = (chk as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as ItemInteractionControlBlock;
          if (block) {
            block.lockGunAimDirectionWhileFiring = (e.target as HTMLInputElement).checked;
            ControlsInspector.syncLiveWorkingSchema();
            refreshInheritanceUi(bId);
          }
        });
      });

      // Laser power source
      root.querySelectorAll(".block-laser-power-source").forEach((sel) => {
        sel.addEventListener("change", (e) => {
          const bId = (sel as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as LaserControlBlock;
          if (block) {
            block.powerLevel = block.powerLevel || {};
            block.powerLevel.source = (e.target as HTMLSelectElement).value as any;
            ControlsInspector.syncLiveWorkingSchema();
            this.renderActiveView();
          }
        });
      });

      // Laser power clear
      root.querySelectorAll(".btn-block-laser-power-clear").forEach((btn) => {
        btn.addEventListener("click", () => {
          const bId = (btn as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as LaserControlBlock;
          if (block && block.powerLevel) {
            block.powerLevel.source = "none";
            ControlsInspector.syncLiveWorkingSchema();
            this.renderActiveView();
          }
        });
      });

      // Throw / Vomit mode
      root.querySelectorAll(".block-throw-mode").forEach((sel) => {
        sel.addEventListener("change", (e) => {
          const bId = (sel as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as ThrowControlBlock | VomitControlBlock | undefined;
          if (block) {
            block.mode = (e.target as HTMLSelectElement).value as any;
            ControlsInspector.syncLiveWorkingSchema();
            this.renderActiveView();
          }
        });
      });

      // Default throw style (Precise vs Power)
      root.querySelectorAll(".block-throw-default-style").forEach((sel) => {
        sel.addEventListener("change", (e) => {
          const bId = (sel as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as ThrowControlBlock | undefined;
          if (block) {
            const val = (e.target as HTMLSelectElement).value === "power" ? "power" : "precise";
            block.defaultThrowStyle = val;
            if (this.modalPanel) {
              for (const ent of this.modalPanel.getActiveCharacters()) {
                ent.throwStyleMode = null;
              }
            }
            ControlsInspector.syncLiveWorkingSchema();
            refreshInheritanceUi(bId);
          }
        });
      });

      // Power Throw mode (Max Force vs Charge Up to Max Force)
      root.querySelectorAll(".block-throw-power-mode").forEach((sel) => {
        sel.addEventListener("change", (e) => {
          const bId = (sel as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as ThrowControlBlock | undefined;
          if (block) {
            block.powerThrowMode = (e.target as HTMLSelectElement).value === "chargeToMax" ? "chargeToMax" : "maxForce";
            if (block.powerThrowChargeSpeed === undefined) block.powerThrowChargeSpeed = 150;
            ControlsInspector.syncLiveWorkingSchema();
            refreshInheritanceUi(bId);
            this.renderActiveView();
          }
        });
      });

      // Power Throw charge speed (%/s)
      root.querySelectorAll(".block-throw-power-charge-speed").forEach((inp) => {
        inp.addEventListener("change", (e) => {
          const bId = (inp as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as ThrowControlBlock | undefined;
          if (block) {
            const val = parseFloat((e.target as HTMLInputElement).value);
            block.powerThrowChargeSpeed = isNaN(val) ? 150 : Math.max(10, Math.min(1000, val));
            ControlsInspector.syncLiveWorkingSchema();
            refreshInheritanceUi(bId);
          }
        });
      });

      // Vomit arc solver strategy (lowestEnergy vs shortestFastest vs horizontalDirection)
      root.querySelectorAll(".block-vomit-arc-strategy").forEach((sel) => {
        sel.addEventListener("change", (e) => {
          const bId = (sel as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as VomitControlBlock | undefined;
          if (block) {
            const val = (e.target as HTMLSelectElement).value;
            block.arcStrategy =
              val === "shortestFastest"
                ? "shortestFastest"
                : val === "horizontalDirection"
                  ? "horizontalDirection"
                  : "lowestEnergy";
            ControlsInspector.syncLiveWorkingSchema();
            this.renderActiveView();
          }
        });
      });

      // Vomit simultaneous ball size / mass charge toggle
      root.querySelectorAll(".block-vomit-charge-size").forEach((chk) => {
        chk.addEventListener("change", (e) => {
          const bId = (chk as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as VomitControlBlock | undefined;
          if (block) {
            block.chargeBallSize = (e.target as HTMLInputElement).checked;
            if (block.sizeChargeRate === undefined) block.sizeChargeRate = 4500;
            ControlsInspector.syncLiveWorkingSchema();
            this.renderActiveView();
          }
        });
      });

      // Vomit ball size charge speed (Joules per second)
      root.querySelectorAll(".block-vomit-size-rate").forEach((inp) => {
        inp.addEventListener("change", (e) => {
          const bId = (inp as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as VomitControlBlock | undefined;
          if (block) {
            const val = parseFloat((e.target as HTMLInputElement).value);
            block.sizeChargeRate = isNaN(val) ? 4500 : Math.max(100, Math.min(50000, val));
            ControlsInspector.syncLiveWorkingSchema();
          }
        });
      });

      // Vomit auto-drop when full size while holding Item Interaction's Drop + Throw Up
      root.querySelectorAll(".block-vomit-auto-drop-full").forEach((chk) => {
        chk.addEventListener("change", (e) => {
          const bId = (chk as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as VomitControlBlock | undefined;
          if (block) {
            block.autoDropAtFullSizeOnDropHold = (e.target as HTMLInputElement).checked;
            ControlsInspector.syncLiveWorkingSchema();
            this.renderActiveView();
          }
        });
      });

      root.querySelectorAll(".block-throw-raw-release-trigger").forEach((sel) => {
        sel.addEventListener("change", (e) => {
          const bId = (sel as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as ThrowControlBlock | undefined;
          if (block) {
            const val = (e.target as HTMLSelectElement).value;
            block.rawVectorReleaseTrigger = val === "stickRelease" ? "stickRelease" : "throwButton";
            ControlsInspector.syncLiveWorkingSchema();
            this.renderActiveView();
          }
        });
      });

      // Throw / Vomit arc source
      root.querySelectorAll(".block-throw-arc-source").forEach((sel) => {
        sel.addEventListener("change", (e) => {
          const bId = (sel as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as ThrowControlBlock | VomitControlBlock | undefined;
          if (block) {
            block.arcModulation = block.arcModulation || {};
            block.arcModulation.source = (e.target as HTMLSelectElement).value as any;
            ControlsInspector.syncLiveWorkingSchema();
            this.renderActiveView();
          }
        });
      });

      // Locomotion Stance shift mode
      root.querySelectorAll(".block-stance-shift-mode").forEach((sel) => {
        sel.addEventListener("change", (e) => {
          const bId = (sel as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as LocomotionStanceControlBlock;
          if (block) {
            block.holdToShiftMode = (e.target as HTMLSelectElement).value as any;
            ControlsInspector.syncLiveWorkingSchema();
            this.renderActiveView();
          }
        });
      });

      // Stance Ability Gate: toggle trigger stances
      root.querySelectorAll(".block-stance-gate-stance").forEach((chk) => {
        chk.addEventListener("change", (e) => {
          const el = chk as HTMLElement;
          const bId = el.dataset.blockId;
          const stance = el.dataset.stance as StanceGateMode | undefined;
          const block = blocks.find((b) => b.id === bId) as StanceAbilityGateControlBlock | undefined;
          if (block && stance) {
            const checked = (e.target as HTMLInputElement).checked;
            const cur = new Set<StanceGateMode>(Array.isArray(block.whenStances) ? block.whenStances : []);
            if (checked) cur.add(stance);
            else cur.delete(stance);
            block.whenStances = Array.from(cur);
            ControlsInspector.syncLiveWorkingSchema();
            this.renderActiveView();
          }
        });
      });

      // Stance Ability Gate: toggle disabled control module types
      root.querySelectorAll(".block-stance-gate-target").forEach((chk) => {
        chk.addEventListener("change", (e) => {
          const el = chk as HTMLElement;
          const bId = el.dataset.blockId;
          const target = el.dataset.target as StanceGateTargetBlockType | undefined;
          const block = blocks.find((b) => b.id === bId) as StanceAbilityGateControlBlock | undefined;
          if (block && target) {
            const checked = (e.target as HTMLInputElement).checked;
            const cur = new Set<StanceGateTargetBlockType>(Array.isArray(block.disabledBlockTypes) ? block.disabledBlockTypes : []);
            if (checked) cur.add(target);
            else cur.delete(target);
            block.disabledBlockTypes = Array.from(cur);
            ControlsInspector.syncLiveWorkingSchema();
            this.renderActiveView();
          }
        });
      });

      // Throw / Vomit proximity cancel toggle
      root.querySelectorAll(".block-throw-cancel-toggle").forEach((chk) => {
        chk.addEventListener("change", (e) => {
          const bId = (chk as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as ThrowControlBlock | VomitControlBlock | undefined;
          if (block) {
            block.enableProximityCancel = (e.target as HTMLInputElement).checked;
            if (block.cancelRadius === undefined) block.cancelRadius = 1.5;
            ControlsInspector.syncLiveWorkingSchema();
            this.renderActiveView();
          }
        });
      });

      // Throw latch override toggle (Hold modifier + Throw, release modifier to keep aiming gun throw)
      root.querySelectorAll(".block-throw-latch-override").forEach((chk) => {
        chk.addEventListener("change", (e) => {
          const bId = (chk as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as ThrowControlBlock | undefined;
          if (block) {
            block.latchThrowOverride = (e.target as HTMLInputElement).checked;
            ControlsInspector.syncLiveWorkingSchema();
            this.renderActiveView();
          }
        });
      });

      // Throw / Vomit proximity cancel radius input
      root.querySelectorAll(".block-throw-cancel-radius").forEach((inp) => {
        inp.addEventListener("change", (e) => {
          const bId = (inp as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as ThrowControlBlock | VomitControlBlock | undefined;
          if (block) {
            const val = parseFloat((e.target as HTMLInputElement).value);
            block.cancelRadius = isNaN(val) ? 1.5 : Math.max(0.1, val);
            ControlsInspector.syncLiveWorkingSchema();
            this.renderActiveView();
          }
        });
      });

      // Throw / Vomit trigger pull deadzone margin input
      root.querySelectorAll(".block-throw-trigger-margin").forEach((inp) => {
        inp.addEventListener("change", (e) => {
          const bId = (inp as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as ThrowControlBlock | VomitControlBlock | undefined;
          if (block) {
            const val = parseFloat((e.target as HTMLInputElement).value);
            block.triggerMargin = isNaN(val) ? 0.15 : Math.max(0.0, Math.min(0.5, val));
            ControlsInspector.syncLiveWorkingSchema();
            this.renderActiveView();
          }
        });
      });

      // Locomotion cursor steer mode select
      root.querySelectorAll(".block-loco-cursor-mode").forEach((sel) => {
        sel.addEventListener("change", (e) => {
          const bId = (sel as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as LocomotionControlBlock;
          if (block) {
            block.cursorSteerMode = (e.target as HTMLSelectElement).value as any;
            ControlsInspector.syncLiveWorkingSchema();
            this.renderActiveView();
          }
        });
      });

      // Locomotion raw direction while walking toggle
      root.querySelectorAll(".block-loco-raw-walking-toggle").forEach((chk) => {
        chk.addEventListener("change", (e) => {
          const bId = (chk as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as LocomotionControlBlock;
          if (block) {
            block.rawDirectionWhileWalking = (e.target as HTMLInputElement).checked;
            ControlsInspector.syncLiveWorkingSchema();
            refreshInheritanceUi(bId);
          }
        });
      });

      // Locomotion stick cursor in front toggle
      root.querySelectorAll(".block-loco-stick-cursor-toggle").forEach((chk) => {
        chk.addEventListener("change", (e) => {
          const bId = (chk as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as LocomotionControlBlock;
          if (block) {
            block.stickCursorInFront = (e.target as HTMLInputElement).checked;
            ControlsInspector.syncLiveWorkingSchema();
            this.renderActiveView();
          }
        });
      });

      // Locomotion lock cursor distance to max toggle
      root.querySelectorAll(".block-loco-lock-max-dist-toggle").forEach((chk) => {
        chk.addEventListener("change", (e) => {
          const bId = (chk as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as LocomotionControlBlock;
          if (block) {
            block.lockCursorDistanceToMax = (e.target as HTMLInputElement).checked;
            ControlsInspector.syncLiveWorkingSchema();
            refreshInheritanceUi(bId);
          }
        });
      });

      // Locomotion cursor max clamp distance input
      root.querySelectorAll(".block-loco-cursor-max-dist").forEach((inp) => {
        inp.addEventListener("change", (e) => {
          const bId = (inp as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as LocomotionControlBlock;
          if (block) {
            const val = parseFloat((e.target as HTMLInputElement).value);
            if (!isNaN(val) && val > 0) {
              block.cursorMaxDistance = val;
              ControlsInspector.syncLiveWorkingSchema();
              refreshInheritanceUi(bId);
            }
          }
        });
      });

      // Item consume mode dropdown (Tap Toggle + Hold / Pure Toggle / Pure Hold)
      root.querySelectorAll(".block-consume-mode").forEach((sel) => {
        sel.addEventListener("change", (e) => {
          const bId = (sel as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as ItemInteractionControlBlock;
          if (block) {
            const val = (e.target as HTMLSelectElement).value;
            if (val === "hold") {
              block.consumeMode = "hold";
              block.consumeHoldContinue = true;
            } else if (val === "toggle") {
              block.consumeMode = "toggle";
              block.consumeHoldContinue = false;
            } else {
              block.consumeMode = "toggle";
              block.consumeHoldContinue = true;
            }
            if (block.consume) {
              (block.consume as any).mode = block.consumeMode;
            }
            ControlsInspector.syncLiveWorkingSchema();
            refreshInheritanceUi(bId);
            this.renderActiveView();
          }
        });
      });

      // Item consume Tap vs Hold threshold (ms)
      root.querySelectorAll(".block-item-consume-hold-ms").forEach((inp) => {
        inp.addEventListener("change", (e) => {
          const bId = (inp as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as ItemInteractionControlBlock;
          if (block) {
            const raw = Number((e.target as HTMLInputElement).value);
            const clamped = Math.max(40, Math.min(1500, Number.isFinite(raw) ? Math.round(raw) : 220));
            block.consumeHoldThresholdMs = clamped;
            (e.target as HTMLInputElement).value = String(clamped);
            ControlsInspector.syncLiveWorkingSchema();
            refreshInheritanceUi(bId);
          }
        });
      });

      // Item consume chain pickup while holding checkbox
      root.querySelectorAll(".block-item-consume-chain-hold").forEach((chk) => {
        chk.addEventListener("change", (e) => {
          const bId = (chk as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as ItemInteractionControlBlock;
          if (block) {
            block.consumeChainPickupOnHold = (e.target as HTMLInputElement).checked;
            ControlsInspector.syncLiveWorkingSchema();
            refreshInheritanceUi(bId);
          }
        });
      });

      // Toggle-eat pause when full checkbox
      root.querySelectorAll(".block-item-consume-stop-when-full").forEach((chk) => {
        chk.addEventListener("change", (e) => {
          const bId = (chk as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as ItemInteractionControlBlock;
          if (block) {
            block.consumeToggleStopWhenFull = (e.target as HTMLInputElement).checked;
            ControlsInspector.syncLiveWorkingSchema();
            refreshInheritanceUi(bId);
          }
        });
      });

      // Item swap requires holding checkbox
      root.querySelectorAll(".block-item-swap-requires-holding").forEach((chk) => {
        chk.addEventListener("change", (e) => {
          const bId = (chk as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as ItemInteractionControlBlock;
          if (block) {
            block.swapRequiresHolding = (e.target as HTMLInputElement).checked;
            ControlsInspector.syncLiveWorkingSchema();
            refreshInheritanceUi(bId);
          }
        });
      });

      // Item trigger pickup when empty-handed checkbox
      root.querySelectorAll(".block-item-trigger-pickup-empty").forEach((chk) => {
        chk.addEventListener("change", (e) => {
          const bId = (chk as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as ItemInteractionControlBlock;
          if (block) {
            block.triggerPickupWhenEmptyHanded = (e.target as HTMLInputElement).checked;
            ControlsInspector.syncLiveWorkingSchema();
            refreshInheritanceUi(bId);
          }
        });
      });

      // Item empty-handed pickup + eat consumable checkbox
      root.querySelectorAll(".block-item-pickup-and-consume").forEach((chk) => {
        chk.addEventListener("change", (e) => {
          const bId = (chk as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as ItemInteractionControlBlock;
          if (block) {
            block.pickupAndConsumeWhenEmpty = (e.target as HTMLInputElement).checked;
            ControlsInspector.syncLiveWorkingSchema();
            refreshInheritanceUi(bId);
          }
        });
      });

      root.querySelectorAll(".block-item-pickup-and-consume-swap").forEach((chk) => {
        chk.addEventListener("change", (e) => {
          const bId = (chk as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as ItemInteractionControlBlock;
          if (block) {
            block.pickupAndConsumeSwapNonFood = (e.target as HTMLInputElement).checked;
            ControlsInspector.syncLiveWorkingSchema();
            refreshInheritanceUi(bId);
            this.renderActiveView();
          }
        });
      });

      // Facing mode
      root.querySelectorAll(".block-facing-mode").forEach((sel) => {
        sel.addEventListener("change", (e) => {
          const bId = (sel as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as FacingControlBlock;
          if (block) {
            block.mode = (e.target as HTMLSelectElement).value as any;
            ControlsInspector.syncLiveWorkingSchema();
            this.renderActiveView();
          }
        });
      });

      // Stage Scroller controls
      root.querySelectorAll(".block-stage-scroller-cycle").forEach((sel) => {
        sel.addEventListener("change", (e) => {
          const bId = (sel as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as StageScrollerControlBlock | undefined;
          if (block) {
            block.scrollCycleMode = (e.target as HTMLSelectElement).value as "normal" | "inverted" | "disabled";
            ControlsInspector.syncLiveWorkingSchema();
            this.renderActiveView();
          }
        });
      });
      root.querySelectorAll(".block-stage-scroller-notches").forEach((inp) => {
        inp.addEventListener("change", (e) => {
          const bId = (inp as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as StageScrollerControlBlock | undefined;
          if (block) {
            const parsed = Math.max(1, Math.min(10, Math.round(Number((e.target as HTMLInputElement).value) || 1)));
            block.notchesPerStage = parsed;
            (e.target as HTMLInputElement).value = String(parsed);
            ControlsInspector.syncLiveWorkingSchema();
            this.renderActiveView();
          }
        });
      });
      root.querySelectorAll(".block-stage-scroller-placement").forEach((sel) => {
        sel.addEventListener("change", (e) => {
          const bId = (sel as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as StageScrollerControlBlock | undefined;
          if (block) {
            block.hudPlacement = (e.target as HTMLSelectElement).value as "cursor" | "screen";
            ControlsInspector.syncLiveWorkingSchema();
            this.renderActiveView();
          }
        });
      });
      root.querySelectorAll(".block-stage-scroller-layout").forEach((sel) => {
        sel.addEventListener("change", (e) => {
          const bId = (sel as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as StageScrollerControlBlock | undefined;
          if (block) {
            block.hudLayout = (e.target as HTMLSelectElement).value as "carousel" | "fixed";
            ControlsInspector.syncLiveWorkingSchema();
            this.renderActiveView();
          }
        });
      });
      root.querySelectorAll(".block-stage-scroller-icon-only").forEach((chk) => {
        chk.addEventListener("change", (e) => {
          const bId = (chk as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as StageScrollerControlBlock | undefined;
          if (block) {
            block.hudIconOnly = (e.target as HTMLInputElement).checked;
            ControlsInspector.syncLiveWorkingSchema();
            this.renderActiveView();
          }
        });
      });

      // Game Cursor block controls
      root.querySelectorAll(".block-cursor-stick").forEach((sel) => {
        sel.addEventListener("change", (e) => {
          const bId = (sel as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as CursorControlBlock;
          if (block) {
            block.stick = (e.target as HTMLSelectElement).value as any;
            if (block.stick !== "leftStick" && block.activationMode === "cursorWhenIdle") {
              block.activationMode = "always";
            }
            ControlsInspector.syncLiveWorkingSchema();
            this.renderActiveView();
          }
        });
      });

      root.querySelectorAll(".block-cursor-control-mode").forEach((sel) => {
        sel.addEventListener("change", (e) => {
          const bId = (sel as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as CursorControlBlock;
          if (block) {
            block.controlMode = (e.target as HTMLSelectElement).value as any;
            if (block.controlMode === "aroundCharacter" && (!block.maxDistance || block.maxDistance <= 0)) {
              block.maxDistance = 6.0;
            }
            ControlsInspector.syncLiveWorkingSchema();
            this.renderActiveView();
          }
        });
      });

      root.querySelectorAll(".block-cursor-activation-mode").forEach((sel) => {
        sel.addEventListener("change", (e) => {
          const bId = (sel as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as CursorControlBlock;
          if (block) {
            block.activationMode = (e.target as HTMLSelectElement).value as any;
            ControlsInspector.syncLiveWorkingSchema();
            this.renderActiveView();
          }
        });
      });

      root.querySelectorAll(".block-cursor-speed").forEach((inp) => {
        const updateSpeed = (e: Event) => {
          const bId = (inp as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as CursorControlBlock;
          if (block) {
            const val = parseFloat((e.target as HTMLInputElement).value);
            if (!isNaN(val)) {
              block.cursorSpeed = Math.max(1.0, val);
              ControlsInspector.syncLiveWorkingSchema();
              if (e.type === "change") refreshInheritanceUi(bId);
            }
          }
        };
        inp.addEventListener("input", updateSpeed);
        inp.addEventListener("change", updateSpeed);
      });

      root.querySelectorAll(".block-cursor-mouse-sensitivity").forEach((inp) => {
        const updateSens = (e: Event) => {
          const bId = (inp as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as CursorControlBlock;
          if (block) {
            const val = parseFloat((e.target as HTMLInputElement).value);
            if (!isNaN(val)) {
              block.mouseSensitivity = Math.max(0.1, Math.min(5.0, val));
              ControlsInspector.syncLiveWorkingSchema();
              if (e.type === "change") refreshInheritanceUi(bId);
            }
          }
        };
        inp.addEventListener("input", updateSens);
        inp.addEventListener("change", updateSens);
      });

      root.querySelectorAll(".block-cursor-max-dist").forEach((inp) => {
        const updateMaxDist = (e: Event) => {
          const bId = (inp as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as CursorControlBlock;
          if (block) {
            const val = parseFloat((e.target as HTMLInputElement).value);
            if (!isNaN(val)) {
              const minAllow = block.controlMode === "aroundCharacter" ? 1.0 : 0;
              block.maxDistance = Math.max(minAllow, val);
              ControlsInspector.syncLiveWorkingSchema();
              if (e.type === "change") refreshInheritanceUi(bId);
            }
          }
        };
        inp.addEventListener("input", updateMaxDist);
        inp.addEventListener("change", updateMaxDist);
      });

      root.querySelectorAll(".block-cursor-anchor-mode").forEach((sel) => {
        sel.addEventListener("change", (e) => {
          const bId = (sel as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as CursorControlBlock;
          if (block) {
            const raw = (e.target as HTMLSelectElement).value;
            const val: StickCursorAnchorMode = raw === "player" || raw === "world" ? raw : "screen";
            block.anchorMode = val;
            block.followCharacter = val === "player";
            ControlsInspector.syncLiveWorkingSchema();
            this.renderActiveView();
          }
        });
      });

      root.querySelectorAll(".block-cursor-dynamic-world-drag").forEach((chk) => {
        chk.addEventListener("change", (e) => {
          const bId = (chk as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as CursorControlBlock;
          if (block) {
            block.dynamicWorldDrag = (e.target as HTMLInputElement).checked;
            ControlsInspector.syncLiveWorkingSchema();
            refreshInheritanceUi(bId);
          }
        });
      });

      root.querySelectorAll(".block-cursor-lock-max-dist").forEach((chk) => {
        chk.addEventListener("change", (e) => {
          const bId = (chk as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as CursorControlBlock;
          if (block) {
            block.lockDistanceToMax = (e.target as HTMLInputElement).checked;
            ControlsInspector.syncLiveWorkingSchema();
            refreshInheritanceUi(bId);
          }
        });
      });

      root.querySelectorAll(".block-cursor-boost-enabled").forEach((chk) => {
        chk.addEventListener("change", (e) => {
          const bId = (chk as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as CursorControlBlock;
          if (block) {
            block.speedBoostEnabled = (e.target as HTMLInputElement).checked;
            ControlsInspector.syncLiveWorkingSchema();
            this.renderActiveView();
          }
        });
      });

      root.querySelectorAll(".block-cursor-boost-threshold").forEach((inp) => {
        const updateThreshold = (e: Event) => {
          const bId = (inp as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as CursorControlBlock;
          if (block) {
            const val = parseFloat((e.target as HTMLInputElement).value);
            if (!isNaN(val)) {
              block.speedBoostThreshold = Math.max(0.15, Math.min(0.98, val));
              ControlsInspector.syncLiveWorkingSchema();
              if (e.type === "change") refreshInheritanceUi(bId);
            }
          }
        };
        inp.addEventListener("input", updateThreshold);
        inp.addEventListener("change", updateThreshold);
      });

      root.querySelectorAll(".block-cursor-boost-mult").forEach((inp) => {
        const updateMult = (e: Event) => {
          const bId = (inp as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as CursorControlBlock;
          if (block) {
            const val = parseFloat((e.target as HTMLInputElement).value);
            if (!isNaN(val)) {
              block.speedBoostMultiplier = Math.max(1.0, Math.min(5.0, val));
              ControlsInspector.syncLiveWorkingSchema();
              if (e.type === "change") refreshInheritanceUi(bId);
            }
          }
        };
        inp.addEventListener("input", updateMult);
        inp.addEventListener("change", updateMult);
      });

      root.querySelectorAll(".block-cursor-show-boost-circle").forEach((chk) => {
        chk.addEventListener("change", (e) => {
          const bId = (chk as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as CursorControlBlock;
          if (block) {
            block.showBoostCircle = (e.target as HTMLInputElement).checked;
            ControlsInspector.syncLiveWorkingSchema();
            refreshInheritanceUi(bId);
          }
        });
      });

      root.querySelectorAll(".block-cursor-default-aim-mode").forEach((sel) => {
        sel.addEventListener("change", (e) => {
          const bId = (sel as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as CursorControlBlock;
          if (block) {
            block.defaultAimMode = (e.target as HTMLSelectElement).value as any;
            ControlsInspector.syncLiveWorkingSchema();
            refreshInheritanceUi(bId);
          }
        });
      });

      root.querySelectorAll(".block-cursor-require-recenter").forEach((chk) => {
        chk.addEventListener("change", (e) => {
          const bId = (chk as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as CursorControlBlock;
          if (block) {
            block.requireStickRecenterOnCursorSwitch = (e.target as HTMLInputElement).checked;
            ControlsInspector.syncLiveWorkingSchema();
            this.renderActiveView();
          }
        });
      });

      root.querySelectorAll(".block-cursor-recenter-threshold").forEach((inp) => {
        const updateThresh = (e: Event) => {
          const bId = (inp as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as CursorControlBlock;
          if (block) {
            const val = parseFloat((e.target as HTMLInputElement).value);
            if (!isNaN(val)) {
              block.stickRecenterThreshold = Math.max(0.0, Math.min(0.6, val));
              ControlsInspector.syncLiveWorkingSchema();
              if (e.type === "change") refreshInheritanceUi(bId);
            }
          }
        };
        inp.addEventListener("input", updateThresh);
        inp.addEventListener("change", updateThresh);
      });

      root.querySelectorAll(".block-aim-mode-override").forEach((sel) => {
        sel.addEventListener("change", () => {
          const el = sel as HTMLSelectElement;
          const bId = el.dataset.blockId;
          const field = el.dataset.field;
          const block = blocks.find((b) => b.id === bId) as any;
          if (block && field) {
            block[field] = el.value;
            ControlsInspector.syncLiveWorkingSchema();
            refreshInheritanceUi(bId);
          }
        });
      });

      root.querySelectorAll(".block-aim-preset-select").forEach((sel) => {
        sel.addEventListener("change", () => {
          const el = sel as HTMLSelectElement;
          const bId = el.dataset.blockId;
          const field = el.dataset.field;
          const block = blocks.find((b) => b.id === bId) as any;
          if (block && field) {
            block[field] = el.value;
            ControlsInspector.syncLiveWorkingSchema();
            refreshInheritanceUi(bId);
          }
        });
      });

      const mutateCursorPreset = (
        bId: string | undefined,
        idx: number,
        fn: (preset: StickCursorPreset, list: StickCursorPreset[]) => void,
        reRender: boolean
      ) => {
        if (!bId || isNaN(idx)) return;
        const block = blocks.find((b) => b.id === bId) as CursorControlBlock | undefined;
        if (!block) return;
        const baseList = block.cursorPresets && block.cursorPresets.length > 0
          ? block.cursorPresets
          : DEFAULT_STICK_CURSOR_PRESETS;
        const list = JSON.parse(JSON.stringify(baseList)) as StickCursorPreset[];
        if (!list[idx]) return;
        fn(list[idx], list);
        block.cursorPresets = list;
        ControlsInspector.syncLiveWorkingSchema();
        if (reRender) {
          this.renderActiveView();
        } else {
          refreshInheritanceUi(bId);
        }
      };

      const mutateRawPreset = (
        bId: string | undefined,
        idx: number,
        fn: (preset: RawVectorPreset, list: RawVectorPreset[]) => void,
        reRender: boolean
      ) => {
        if (!bId || isNaN(idx)) return;
        const block = blocks.find((b) => b.id === bId) as CursorControlBlock | undefined;
        if (!block) return;
        const baseList = block.rawVectorPresets && block.rawVectorPresets.length > 0
          ? block.rawVectorPresets
          : DEFAULT_RAW_VECTOR_PRESETS;
        const list = JSON.parse(JSON.stringify(baseList)) as RawVectorPreset[];
        if (!list[idx]) return;
        fn(list[idx], list);
        block.rawVectorPresets = list;
        ControlsInspector.syncLiveWorkingSchema();
        if (reRender) {
          this.renderActiveView();
        } else {
          refreshInheritanceUi(bId);
        }
      };

      root.querySelectorAll(".btn-add-cursor-preset").forEach((btn) => {
        btn.addEventListener("click", () => {
          const bId = (btn as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as CursorControlBlock | undefined;
          if (!block) return;
          const baseList = block.cursorPresets && block.cursorPresets.length > 0
            ? block.cursorPresets
            : DEFAULT_STICK_CURSOR_PRESETS;
          const list = JSON.parse(JSON.stringify(baseList)) as StickCursorPreset[];
          const newIdx = list.length + 1;
          list.push({
            id: `cursor_preset_${Date.now()}_${newIdx}`,
            name: `Cursor Preset ${newIdx}`,
            controlMode: "freeCursor",
            cursorSpeed: 0,
            maxDistance: 0,
            anchorMode: "player",
            followCharacter: true,
            speedBoostEnabled: true,
            speedBoostThreshold: 0.0,
            speedBoostMultiplier: 1.0,
            minCursorSpeed: 0,
            showBoostCircle: false,
          });
          block.cursorPresets = list;
          ControlsInspector.syncLiveWorkingSchema();
          this.renderActiveView();
        });
      });

      root.querySelectorAll(".btn-del-cursor-preset").forEach((btn) => {
        btn.addEventListener("click", () => {
          const el = btn as HTMLElement;
          const bId = el.dataset.blockId;
          const idx = parseInt(el.dataset.presetIdx || "-1", 10);
          mutateCursorPreset(bId, idx, (_p, list) => {
            list.splice(idx, 1);
          }, true);
        });
      });

      root.querySelectorAll(".cursor-preset-name").forEach((inp) => {
        const el = inp as HTMLInputElement;
        const bId = el.dataset.blockId;
        const idx = parseInt(el.dataset.presetIdx || "-1", 10);
        el.addEventListener("input", () => {
          mutateCursorPreset(bId, idx, (p) => { p.name = el.value; }, false);
        });
        el.addEventListener("change", () => {
          mutateCursorPreset(bId, idx, (p) => { p.name = el.value.trim() || `Cursor Preset ${idx + 1}`; }, true);
        });
      });

      root.querySelectorAll(".cursor-preset-control-mode").forEach((sel) => {
        const el = sel as HTMLSelectElement;
        el.addEventListener("change", () => {
          const bId = el.dataset.blockId;
          const idx = parseInt(el.dataset.presetIdx || "-1", 10);
          mutateCursorPreset(bId, idx, (p) => {
            p.controlMode = el.value as "freeCursor" | "aroundCharacter";
            if (p.controlMode === "aroundCharacter" && (!p.maxDistance || p.maxDistance <= 0)) {
              p.maxDistance = 6.0;
            }
          }, true);
        });
      });

      root.querySelectorAll(".cursor-preset-speed").forEach((inp) => {
        const el = inp as HTMLInputElement;
        const bId = el.dataset.blockId;
        const idx = parseInt(el.dataset.presetIdx || "-1", 10);
        const update = (e: Event) => {
          const val = parseFloat(el.value);
          if (!isNaN(val)) {
            mutateCursorPreset(bId, idx, (p) => { p.cursorSpeed = Math.max(0, val); }, false);
            if (e.type === "change") refreshInheritanceUi(bId);
          }
        };
        el.addEventListener("input", update);
        el.addEventListener("change", update);
      });

      root.querySelectorAll(".cursor-preset-max-dist").forEach((inp) => {
        const el = inp as HTMLInputElement;
        const bId = el.dataset.blockId;
        const idx = parseInt(el.dataset.presetIdx || "-1", 10);
        const update = (e: Event) => {
          const val = parseFloat(el.value);
          if (!isNaN(val)) {
            mutateCursorPreset(bId, idx, (p) => { p.maxDistance = Math.max(0, val); }, false);
            if (e.type === "change") refreshInheritanceUi(bId);
          }
        };
        el.addEventListener("input", update);
        el.addEventListener("change", update);
      });

      root.querySelectorAll(".cursor-preset-anchor-mode").forEach((sel) => {
        const el = sel as HTMLSelectElement;
        el.addEventListener("change", () => {
          const bId = el.dataset.blockId;
          const idx = parseInt(el.dataset.presetIdx || "-1", 10);
          const raw = el.value;
          const val: StickCursorAnchorMode = raw === "player" || raw === "world" ? raw : "screen";
          mutateCursorPreset(bId, idx, (p) => {
            p.anchorMode = val;
            p.followCharacter = val === "player";
          }, true);
        });
      });

      root.querySelectorAll(".cursor-preset-dynamic-world-drag").forEach((chk) => {
        const el = chk as HTMLInputElement;
        el.addEventListener("change", () => {
          const bId = el.dataset.blockId;
          const idx = parseInt(el.dataset.presetIdx || "-1", 10);
          mutateCursorPreset(bId, idx, (p) => {
            p.dynamicWorldDrag = el.checked;
          }, false);
        });
      });

      root.querySelectorAll(".cursor-preset-lock-max").forEach((chk) => {
        const el = chk as HTMLInputElement;
        el.addEventListener("change", () => {
          const bId = el.dataset.blockId;
          const idx = parseInt(el.dataset.presetIdx || "-1", 10);
          mutateCursorPreset(bId, idx, (p) => { p.lockDistanceToMax = el.checked; }, false);
        });
      });

      root.querySelectorAll(".cursor-preset-boost-enabled").forEach((chk) => {
        const el = chk as HTMLInputElement;
        el.addEventListener("change", () => {
          const bId = el.dataset.blockId;
          const idx = parseInt(el.dataset.presetIdx || "-1", 10);
          mutateCursorPreset(bId, idx, (p) => { p.speedBoostEnabled = el.checked; }, true);
        });
      });

      root.querySelectorAll(".cursor-preset-boost-mult").forEach((inp) => {
        const el = inp as HTMLInputElement;
        const bId = el.dataset.blockId;
        const idx = parseInt(el.dataset.presetIdx || "-1", 10);
        const update = (e: Event) => {
          const val = parseFloat(el.value);
          if (!isNaN(val)) {
            mutateCursorPreset(bId, idx, (p) => { p.speedBoostMultiplier = Math.max(0.1, Math.min(5.0, val)); }, false);
            if (e.type === "change") refreshInheritanceUi(bId);
          }
        };
        el.addEventListener("input", update);
        el.addEventListener("change", update);
      });

      root.querySelectorAll(".cursor-preset-boost-threshold").forEach((inp) => {
        const el = inp as HTMLInputElement;
        const bId = el.dataset.blockId;
        const idx = parseInt(el.dataset.presetIdx || "-1", 10);
        const update = (e: Event) => {
          const val = parseFloat(el.value);
          if (!isNaN(val)) {
            mutateCursorPreset(bId, idx, (p) => { p.speedBoostThreshold = Math.max(0.0, Math.min(0.98, val)); }, false);
            if (e.type === "change") refreshInheritanceUi(bId);
          }
        };
        el.addEventListener("input", update);
        el.addEventListener("change", update);
      });

      root.querySelectorAll(".cursor-preset-min-speed").forEach((inp) => {
        const el = inp as HTMLInputElement;
        const bId = el.dataset.blockId;
        const idx = parseInt(el.dataset.presetIdx || "-1", 10);
        const update = (e: Event) => {
          const val = parseFloat(el.value);
          if (!isNaN(val)) {
            mutateCursorPreset(bId, idx, (p) => { p.minCursorSpeed = Math.max(0, val); }, false);
            if (e.type === "change") refreshInheritanceUi(bId);
          }
        };
        el.addEventListener("input", update);
        el.addEventListener("change", update);
      });

      root.querySelectorAll(".cursor-preset-show-boost-circle").forEach((chk) => {
        const el = chk as HTMLInputElement;
        el.addEventListener("change", () => {
          const bId = el.dataset.blockId;
          const idx = parseInt(el.dataset.presetIdx || "-1", 10);
          mutateCursorPreset(bId, idx, (p) => { p.showBoostCircle = el.checked; }, false);
        });
      });

      root.querySelectorAll(".btn-add-raw-preset").forEach((btn) => {
        btn.addEventListener("click", () => {
          const bId = (btn as HTMLElement).dataset.blockId;
          const block = blocks.find((b) => b.id === bId) as CursorControlBlock | undefined;
          if (!block) return;
          const baseList = block.rawVectorPresets && block.rawVectorPresets.length > 0
            ? block.rawVectorPresets
            : DEFAULT_RAW_VECTOR_PRESETS;
          const list = JSON.parse(JSON.stringify(baseList)) as RawVectorPreset[];
          const newIdx = list.length + 1;
          list.push({
            id: `raw_preset_${Date.now()}_${newIdx}`,
            name: `Raw Preset ${newIdx}`,
            mappingMode: "warpedViewport",
            clampMaxDistance: true,
            maxDistance: 6.0,
            minDistance: 0,
            responseCurve: 1.0,
          });
          block.rawVectorPresets = list;
          ControlsInspector.syncLiveWorkingSchema();
          this.renderActiveView();
        });
      });

      root.querySelectorAll(".btn-del-raw-preset").forEach((btn) => {
        btn.addEventListener("click", () => {
          const el = btn as HTMLElement;
          const bId = el.dataset.blockId;
          const idx = parseInt(el.dataset.presetIdx || "-1", 10);
          mutateRawPreset(bId, idx, (_p, list) => {
            list.splice(idx, 1);
          }, true);
        });
      });

      root.querySelectorAll(".raw-preset-name").forEach((inp) => {
        const el = inp as HTMLInputElement;
        const bId = el.dataset.blockId;
        const idx = parseInt(el.dataset.presetIdx || "-1", 10);
        el.addEventListener("input", () => {
          mutateRawPreset(bId, idx, (p) => { p.name = el.value; }, false);
        });
        el.addEventListener("change", () => {
          mutateRawPreset(bId, idx, (p) => { p.name = el.value.trim() || `Raw Preset ${idx + 1}`; }, true);
        });
      });

      root.querySelectorAll(".raw-preset-mapping-mode").forEach((sel) => {
        const el = sel as HTMLSelectElement;
        el.addEventListener("change", () => {
          const bId = el.dataset.blockId;
          const idx = parseInt(el.dataset.presetIdx || "-1", 10);
          mutateRawPreset(bId, idx, (p) => {
            p.mappingMode = el.value as "warpedViewport" | "circle";
          }, true);
        });
      });

      root.querySelectorAll(".raw-preset-clamp-max").forEach((chk) => {
        const el = chk as HTMLInputElement;
        el.addEventListener("change", () => {
          const bId = el.dataset.blockId;
          const idx = parseInt(el.dataset.presetIdx || "-1", 10);
          mutateRawPreset(bId, idx, (p) => {
            p.clampMaxDistance = el.checked;
            if (p.clampMaxDistance && (!p.maxDistance || p.maxDistance <= 0)) {
              p.maxDistance = 6.0;
            }
          }, true);
        });
      });

      root.querySelectorAll(".raw-preset-max-dist").forEach((inp) => {
        const el = inp as HTMLInputElement;
        const bId = el.dataset.blockId;
        const idx = parseInt(el.dataset.presetIdx || "-1", 10);
        const update = (e: Event) => {
          const val = parseFloat(el.value);
          if (!isNaN(val)) {
            mutateRawPreset(bId, idx, (p) => { p.maxDistance = Math.max(0.5, val); }, false);
            if (e.type === "change") refreshInheritanceUi(bId);
          }
        };
        el.addEventListener("input", update);
        el.addEventListener("change", update);
      });

      root.querySelectorAll(".raw-preset-max-source").forEach((sel) => {
        const el = sel as HTMLSelectElement;
        el.addEventListener("change", () => {
          const bId = el.dataset.blockId;
          const idx = parseInt(el.dataset.presetIdx || "-1", 10);
          const nextSource = el.value as RawVectorClampSource;
          mutateRawPreset(bId, idx, (p) => {
            p.maxDistanceSource = nextSource;
            if (nextSource !== "fixed" && (p.maxDistanceMultiplier === undefined || !(p.maxDistanceMultiplier > 0))) {
              p.maxDistanceMultiplier = 1.0;
            }
          }, true);
        });
      });

      root.querySelectorAll(".raw-preset-max-prop-key").forEach((inp) => {
        const el = inp as HTMLInputElement;
        const bId = el.dataset.blockId;
        const idx = parseInt(el.dataset.presetIdx || "-1", 10);
        el.addEventListener("input", () => {
          mutateRawPreset(bId, idx, (p) => { p.maxDistancePropertyKey = el.value.trim(); }, false);
        });
        el.addEventListener("change", () => {
          mutateRawPreset(bId, idx, (p) => { p.maxDistancePropertyKey = el.value.trim(); }, true);
        });
      });

      root.querySelectorAll(".raw-preset-max-mult").forEach((inp) => {
        const el = inp as HTMLInputElement;
        const bId = el.dataset.blockId;
        const idx = parseInt(el.dataset.presetIdx || "-1", 10);
        const update = (e: Event) => {
          const val = parseFloat(el.value);
          if (!isNaN(val)) {
            const clamped = Math.max(0.05, Math.min(10, val));
            mutateRawPreset(bId, idx, (p) => { p.maxDistanceMultiplier = clamped; }, e.type === "change");
            if (e.type === "change") refreshInheritanceUi(bId);
          }
        };
        el.addEventListener("input", update);
        el.addEventListener("change", update);
      });

      root.querySelectorAll(".raw-preset-min-dist").forEach((inp) => {
        const el = inp as HTMLInputElement;
        const bId = el.dataset.blockId;
        const idx = parseInt(el.dataset.presetIdx || "-1", 10);
        const update = (e: Event) => {
          const val = parseFloat(el.value);
          if (!isNaN(val)) {
            mutateRawPreset(bId, idx, (p) => { p.minDistance = Math.max(0, val); }, false);
            if (e.type === "change") refreshInheritanceUi(bId);
          }
        };
        el.addEventListener("input", update);
        el.addEventListener("change", update);
      });

      root.querySelectorAll(".raw-preset-curve").forEach((inp) => {
        const el = inp as HTMLInputElement;
        const bId = el.dataset.blockId;
        const idx = parseInt(el.dataset.presetIdx || "-1", 10);
        const update = (e: Event) => {
          const val = parseFloat(el.value);
          if (!isNaN(val)) {
            mutateRawPreset(bId, idx, (p) => { p.responseCurve = Math.max(0.25, Math.min(3.0, val)); }, false);
            if (e.type === "change") refreshInheritanceUi(bId);
          }
        };
        el.addEventListener("input", update);
        el.addEventListener("change", update);
      });
    }

    // 3. Locomotion Mode Selector
    const selectLoco = root.querySelector("#select-loco-mode") as HTMLSelectElement;
    if (selectLoco) {
      selectLoco.addEventListener("change", () => {
        schema.keyboardMouse.locomotion.mode = selectLoco.value as LocomotionParadigm;
        this.renderActiveView();
      });
    }

    // 4. Forward Trigger Bind Button
    const btnFwdTrigger = root.querySelector("#btn-bind-fwd-trigger");
    if (btnFwdTrigger) {
      btnFwdTrigger.addEventListener("click", () => {
        this.startForwardTriggerListening();
      });
    }

    // 4b. Locomotion Key Bind & Clear Buttons
    root.querySelectorAll(".btn-bind-loco-key").forEach((btn) => {
      btn.addEventListener("click", () => {
        const keyName = (btn as HTMLElement).dataset.locoKey as any;
        if (keyName) this.startLocoKeyListening(keyName);
      });
    });

    root.querySelectorAll(".btn-clear-loco-key").forEach((btn) => {
      btn.addEventListener("click", () => {
        const keyName = (btn as HTMLElement).dataset.clearLocoKey as any;
        if (keyName && schema.keyboardMouse.locomotion) {
          delete schema.keyboardMouse.locomotion[keyName as keyof typeof schema.keyboardMouse.locomotion];
          this.renderActiveView();
        }
      });
    });

    // 5. Aim Mode Selector
    const selectAim = root.querySelector("#select-aim-mode") as HTMLSelectElement;
    if (selectAim) {
      selectAim.addEventListener("change", () => {
        schema.keyboardMouse.aiming.mode = selectAim.value as AimingParadigm;
      });
    }

    // 6. Gamepad Left Stick Primary
    const selectPadLeft = root.querySelector("#select-pad-left-primary") as HTMLSelectElement;
    if (selectPadLeft) {
      selectPadLeft.addEventListener("change", () => {
        schema.gamepad.leftStick.primaryMode = selectPadLeft.value as any;
      });
    }

    // 7. Gamepad Dynamic Override
    const selectPadOverride = root.querySelector("#select-pad-dynamic-override") as HTMLSelectElement;
    if (selectPadOverride) {
      selectPadOverride.addEventListener("change", () => {
        if (!schema.gamepad.leftStick.dynamicOverride) {
          schema.gamepad.leftStick.dynamicOverride = {
            triggerCondition: "whenLtHeld",
            overrideMode: "cursorSteer",
          };
        }
        schema.gamepad.leftStick.dynamicOverride.triggerCondition = selectPadOverride.value as any;
      });
    }

    // 8. Gamepad Right Stick Mode
    const selectPadRight = root.querySelector("#select-pad-right-mode") as HTMLSelectElement;
    if (selectPadRight) {
      selectPadRight.addEventListener("change", () => {
        schema.gamepad.rightStick.mode = selectPadRight.value as any;
      });
    }

    // 8c. Collapse All / Expand All Rules
    root.querySelector("#btn-collapse-all-rules")?.addEventListener("click", () => {
      const rules =
        this.activeTab === "keyboardMouse"
          ? schema.keyboardMouse.rules
          : this.activeTab === "gamepad"
            ? schema.gamepad.rules
            : schema.touch.rules;
      for (const r of rules) {
        this.collapsedRuleIds.add(r.id);
      }
      this.renderActiveView();
    });

    root.querySelector("#btn-expand-all-rules")?.addEventListener("click", () => {
      this.collapsedRuleIds.clear();
      this.renderActiveView();
    });

    // Navigation Jump Listeners between Layer 1 and Layer 2
    root.querySelector("#btn-jump-to-tags")?.addEventListener("click", () => {
      const scrollBody = root.querySelector("#controls-scroll-body") as HTMLElement | null;
      if (scrollBody) {
        scrollBody.scrollTo({ top: 0, behavior: "smooth" });
      }
    });

    root.querySelector("#btn-jump-to-rules")?.addEventListener("click", () => {
      const rulesHeader = root.querySelector("#section-rules-header") as HTMLElement | null;
      if (rulesHeader) {
        rulesHeader.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    });

    root.querySelector("#btn-add-tag")?.addEventListener("click", () => {
      const tags = this.getActiveDeviceTags(schema);
      const isPad = this.activeTab === "gamepad";
      const newTag: InputTagBinding = {
        id: (isPad ? "tag-pad-" : "tag-kbm-") + Math.random().toString(36).substring(2, 8),
        name: `Tag ${tags.length + 1}`,
        trigger: isPad
          ? { device: "gamepad", code: "GamepadA", mode: "press" }
          : { device: "keyboard", code: "KeyF", mode: "press" },
      };
      tags.push(newTag);
      this.renderActiveView();
    });

    root.querySelectorAll(".input-tag-name").forEach((inp) => {
      inp.addEventListener("input", (e) => {
        const tagId = (inp as HTMLElement).dataset.tagId;
        const val = (e.target as HTMLInputElement).value;
        const tags = this.getActiveDeviceTags(schema);
        const tag = tags.find((t) => t.id === tagId);
        if (tag) tag.name = val;
      });
      inp.addEventListener("change", () => {
        this.renderActiveView();
      });
    });

    root.querySelectorAll(".btn-bind-tag").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tagId = (btn as HTMLElement).dataset.tagId;
        if (tagId) {
          this.startTagTriggerListening(tagId);
        }
      });
    });

    root.querySelectorAll(".btn-delete-tag").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tagId = (btn as HTMLElement).dataset.tagId;
        const tags = this.getActiveDeviceTags(schema);
        const idx = tags.findIndex((t) => t.id === tagId);
        if (idx !== -1) {
          tags.splice(idx, 1);
          const rules =
            this.activeTab === "keyboardMouse"
              ? schema.keyboardMouse.rules
              : this.activeTab === "gamepad"
                ? schema.gamepad.rules
                : schema.touch.rules;
          for (const rule of rules) {
            if (rule.tagId === tagId) {
              rule.tagId = tags[0]?.id;
              if (tags[0]) {
                rule.trigger.code = tags[0].trigger.code;
                rule.trigger.device = tags[0].trigger.device;
                rule.trigger.chordModifiers = tags[0].trigger.chordModifiers ? [...tags[0].trigger.chordModifiers] : undefined;
              }
            }
          }
          this.renderActiveView();
        }
      });
    });

    // Stage Management Listeners
    root.querySelector("#btn-add-stage-group")?.addEventListener("click", () => {
      const groups = ControlsInspector.getActiveStageGroups(schema);
      let counter = groups.length + 1;
      let newName = `set_${counter}`;
      while (groups.some((g) => g.name === newName)) {
        counter++;
        newName = `set_${counter}`;
      }
      groups.push({ name: newName, stages: ["none"] });
      this.renderActiveView();
    });

    root.querySelectorAll(".input-stage-group-name").forEach((inp) => {
      inp.addEventListener("change", (e) => {
        const gIdx = parseInt((inp as HTMLElement).dataset.groupIdx ?? "-1", 10);
        const groups = ControlsInspector.getActiveStageGroups(schema);
        if (gIdx >= 0 && groups[gIdx]) {
          const oldName = groups[gIdx].name;
          const newName = (e.target as HTMLInputElement).value.trim();
          if (!newName || groups.some((g, i) => i !== gIdx && g.name === newName)) {
            (e.target as HTMLInputElement).value = oldName;
            return;
          }
          groups[gIdx].name = newName;
          ControlsInspector.renameStageGroupInRules(schema, oldName, newName);
          this.renderActiveView();
        }
      });
    });

    root.querySelectorAll(".btn-delete-stage-group").forEach((btn) => {
      btn.addEventListener("click", () => {
        const gIdx = parseInt((btn as HTMLElement).dataset.groupIdx ?? "-1", 10);
        const groups = ControlsInspector.getActiveStageGroups(schema);
        if (groups.length > 1 && gIdx >= 0 && groups[gIdx]) {
          const oldName = groups[gIdx].name;
          groups.splice(gIdx, 1);
          ControlsInspector.deleteStageGroupInRules(schema, oldName);
          this.renderActiveView();
        }
      });
    });

    root.querySelectorAll(".btn-add-stage").forEach((btn) => {
      btn.addEventListener("click", () => {
        const gIdx = parseInt((btn as HTMLElement).dataset.groupIdx ?? "0", 10);
        const groups = ControlsInspector.getActiveStageGroups(schema);
        if (groups[gIdx]) {
          const group = groups[gIdx];
          let counter = 1;
          let newName = `stage_${counter}`;
          while (group.stages.includes(newName)) {
            counter++;
            newName = `stage_${counter}`;
          }
          group.stages.push(newName);
          this.renderActiveView();
        }
      });
    });

    root.querySelectorAll(".input-stage-name").forEach((inp) => {
      inp.addEventListener("change", (e) => {
        const gIdx = parseInt((inp as HTMLElement).dataset.groupIdx ?? "0", 10);
        const sIdx = parseInt((inp as HTMLElement).dataset.stageIdx ?? "-1", 10);
        if (sIdx <= 0) return; // Cannot edit "none"
        const groups = ControlsInspector.getActiveStageGroups(schema);
        if (groups[gIdx] && groups[gIdx].stages[sIdx]) {
          const group = groups[gIdx];
          const oldName = group.stages[sIdx];
          const newName = (e.target as HTMLInputElement).value.trim();
          if (!newName || newName === "none" || (group.stages.includes(newName) && group.stages.indexOf(newName) !== sIdx)) {
            (e.target as HTMLInputElement).value = oldName;
            return;
          }
          group.stages[sIdx] = newName;
          ControlsInspector.renameStageInRules(schema, group.name, oldName, newName);
          this.renderActiveView();
        }
      });
    });

    root.querySelectorAll(".btn-delete-stage").forEach((btn) => {
      btn.addEventListener("click", () => {
        const gIdx = parseInt((btn as HTMLElement).dataset.groupIdx ?? "0", 10);
        const sIdx = parseInt((btn as HTMLElement).dataset.stageIdx ?? "-1", 10);
        if (sIdx <= 0) return; // Cannot delete "none"
        const groups = ControlsInspector.getActiveStageGroups(schema);
        if (groups[gIdx] && groups[gIdx].stages[sIdx]) {
          const group = groups[gIdx];
          const oldName = group.stages[sIdx];
          group.stages.splice(sIdx, 1);
          ControlsInspector.deleteStageInRules(schema, group.name, oldName);
          this.renderActiveView();
        }
      });
    });

    // 9. Add Thread Button / Add New Cascade Thread
    const addNewThread = () => {
      const rules =
        this.activeTab === "keyboardMouse"
          ? schema.keyboardMouse.rules
          : this.activeTab === "gamepad"
            ? schema.gamepad.rules
            : schema.touch.rules;
      const threadId = `thread-${Date.now().toString(36)}`;
      const newRule: ControlRule = {
        id: "rule-" + Date.now().toString(36) + Math.random().toString(36).substring(2, 5),
        name: "Action Branch",
        enabled: true,
        priority: 50,
        threadId,
        trigger: { device: "keyboard", code: "Always", mode: "hold" },
        conditions: [{ type: "always" }],
        condition: { type: "always" },
        actions: [{ moduleId: "throwPickup", intent: "grabItem" }],
        action: { moduleId: "throwPickup", intent: "grabItem" },
      };
      rules.push(newRule);
      this.renderActiveView();
    };

    root.querySelector("#btn-add-control-rule")?.addEventListener("click", addNewThread);
    root.querySelector("#btn-add-control-thread")?.addEventListener("click", addNewThread);

    // 9a. Add Thread Branch (IF / ELSE IF)
    root.querySelectorAll(".btn-add-thread-branch").forEach((btn) => {
      btn.addEventListener("click", () => {
        const threadId = (btn as HTMLElement).dataset.threadId || `thread-${Date.now().toString(36)}`;
        const rootRules =
          this.activeTab === "keyboardMouse"
            ? schema.keyboardMouse.rules
            : this.activeTab === "gamepad"
              ? schema.gamepad.rules
              : schema.touch.rules;
        const targetList = this.findRuleListForThread(schema, threadId) ?? rootRules;

        const newRule: ControlRule = {
          id: "rule-" + Date.now().toString(36) + Math.random().toString(36).substring(2, 5),
          name: "Action Branch",
          enabled: true,
          priority: 50,
          threadId,
          trigger: { device: "keyboard", code: "Always", mode: "hold" },
          conditions: [{ type: "always" }],
          condition: { type: "always" },
          actions: [{ moduleId: "throwPickup", intent: "grabItem" }],
          action: { moduleId: "throwPickup", intent: "grabItem" },
        };
        targetList.push(newRule);
        this.renderActiveView();
      });
    });

    // 9a2. Add Nested Thread within an action block (THEN: block)
    root.querySelectorAll(".btn-add-nested-thread").forEach((btn) => {
      btn.addEventListener("click", () => {
        const rId = (btn as HTMLElement).dataset.ruleId;
        const rule = this.findRule(schema, rId);
        if (rule) {
          this.addNestedThreadToRule(rule);
        }
      });
    });

    // 9b. Toggle Individual Rule Collapse
    root.querySelectorAll(".btn-toggle-rule-collapse").forEach((btn) => {
      btn.addEventListener("click", () => {
        const rId = (btn as HTMLElement).dataset.ruleId;
        if (rId) {
          if (this.collapsedRuleIds.has(rId)) {
            this.collapsedRuleIds.delete(rId);
          } else {
            this.collapsedRuleIds.add(rId);
          }
          this.renderActiveView();
        }
      });
    });

    // 10. Rule Select Tag
    root.querySelectorAll(".select-rule-tag").forEach((sel) => {
      sel.addEventListener("change", (e) => {
        const rId = (sel as HTMLElement).dataset.ruleId;
        const tagId = (e.target as HTMLSelectElement).value;
        const rule = this.findRule(schema, rId);
        if (rule) {
          if (!tagId) {
            rule.tagId = undefined;
            rule.trigger.code = "Always";
            rule.trigger.device = "keyboard";
            rule.trigger.chordModifiers = undefined;
          } else {
            rule.tagId = tagId;
            const tags = this.getActiveDeviceTags(schema);
            const tag = tags.find((t) => t.id === tagId);
            if (tag) {
              rule.trigger.code = tag.trigger.code;
              rule.trigger.device = tag.trigger.device;
              rule.trigger.chordModifiers = tag.trigger.chordModifiers ? [...tag.trigger.chordModifiers] : undefined;
            }
          }
          this.renderActiveView();
        }
      });
    });

    // 11. Rule Mode
    root.querySelectorAll(".select-rule-mode").forEach((sel) => {
      sel.addEventListener("change", (e) => {
        const rId = (sel as HTMLElement).dataset.ruleId;
        const rule = this.findRule(schema, rId);
        if (rule) {
          rule.trigger.mode = (e.target as HTMLSelectElement).value as TriggerMode;
          this.renderActiveView();
        }
      });
    });

    // 12. Rule Conditions (Multiple, Nested Groups & Logical Operators)
    root.querySelectorAll(".btn-toggle-cond-op").forEach((btn) => {
      btn.addEventListener("click", () => {
        const rId = (btn as HTMLElement).dataset.ruleId;
        const gPath = (btn as HTMLElement).dataset.groupPath ?? "";
        const rule = this.findRule(schema, rId);
        if (rule) {
          if (gPath === "") {
            rule.conditionOp = (rule.conditionOp ?? "and") === "and" ? "or" : "and";
          } else {
            const res = ControlsInspector.getConditionGroupList(rule, gPath);
            if (res?.group) {
              res.group.op = (res.group.op ?? "or") === "and" ? "or" : "and";
            }
          }
          this.renderActiveView();
        }
      });
    });

    root.querySelectorAll(".btn-add-condition").forEach((btn) => {
      btn.addEventListener("click", () => {
        const rId = (btn as HTMLElement).dataset.ruleId;
        const gPath = (btn as HTMLElement).dataset.groupPath ?? "";
        const rule = this.findRule(schema, rId);
        if (rule) {
          const res = ControlsInspector.getConditionGroupList(rule, gPath);
          if (res) {
            res.list.push({ type: "always" });
            rule.conditions = ControlSchemaArbiter.getRuleConditions(rule);
            rule.condition = rule.conditions[0];
            this.renderActiveView();
          }
        }
      });
    });

    root.querySelectorAll(".btn-add-cond-group").forEach((btn) => {
      btn.addEventListener("click", () => {
        const rId = (btn as HTMLElement).dataset.ruleId;
        const gPath = (btn as HTMLElement).dataset.groupPath ?? "";
        const rule = this.findRule(schema, rId);
        if (rule) {
          const res = ControlsInspector.getConditionGroupList(rule, gPath);
          if (res) {
            res.list.push({
              type: "group",
              op: "or",
              conditions: [{ type: "always" }, { type: "always" }],
            });
            rule.conditions = ControlSchemaArbiter.getRuleConditions(rule);
            rule.condition = rule.conditions[0];
            this.renderActiveView();
          }
        }
      });
    });

    root.querySelectorAll(".btn-delete-condition").forEach((btn) => {
      btn.addEventListener("click", () => {
        const rId = (btn as HTMLElement).dataset.ruleId;
        const cPath = (btn as HTMLElement).dataset.condPath ?? "";
        const rule = this.findRule(schema, rId);
        if (rule) {
          const res = ControlsInspector.getConditionListAndIndex(rule, cPath);
          if (res) {
            if (res.list.length > 1) {
              res.list.splice(res.index, 1);
            } else {
              res.list[0] = { type: "always" };
            }
            rule.conditions = ControlSchemaArbiter.getRuleConditions(rule);
            rule.condition = rule.conditions[0];
            this.renderActiveView();
          }
        }
      });
    });

    root.querySelectorAll(".select-rule-cond").forEach((sel) => {
      sel.addEventListener("change", (e) => {
        const rId = (sel as HTMLElement).dataset.ruleId;
        const cPath = (sel as HTMLElement).dataset.condPath ?? "";
        const val = (e.target as HTMLSelectElement).value;
        const rule = this.findRule(schema, rId);
        if (rule) {
          const targetCond = ControlsInspector.getConditionByPath(rule, cPath);
          if (targetCond) {
            if (val === "stagedActionIs") {
              targetCond.type = "stagedActionIs";
              const groups = ControlsInspector.getActiveStageGroups(schema);
              if (!targetCond.stageGroup || !groups.some((g) => g.name === targetCond.stageGroup)) {
                targetCond.stageGroup = groups[0]?.name || "default";
              }
              const stages = ControlsInspector.getStagesForGroup(schema, targetCond.stageGroup);
              if (!targetCond.param || !stages.includes(targetCond.param)) {
                targetCond.param = "none";
              }
            } else if (val === "tagPressed" || val === "tagHeld" || val === "tagReleased") {
              targetCond.type = val;
              const tags = this.getActiveDeviceTags(schema);
              if (!targetCond.param || !tags.some((t) => t.id === targetCond.param)) {
                targetCond.param = tags[0]?.id ?? "";
              }
            } else if (val === "buttonHeld") {
              targetCond.type = "buttonHeld";
              if (!targetCond.param) targetCond.param = "MouseRight";
            } else {
              targetCond.type = val as ConditionType;
              targetCond.param = undefined;
            }
            rule.condition = rule.conditions?.[0];
            this.renderActiveView();
          }
        }
      });
    });

    root.querySelectorAll(".select-cond-tag").forEach((sel) => {
      sel.addEventListener("change", (e) => {
        const rId = (sel as HTMLElement).dataset.ruleId;
        const cPath = (sel as HTMLElement).dataset.condPath ?? "";
        const val = (e.target as HTMLSelectElement).value;
        const rule = this.findRule(schema, rId);
        if (rule) {
          const targetCond = ControlsInspector.getConditionByPath(rule, cPath);
          if (targetCond) {
            targetCond.param = val;
            rule.condition = rule.conditions?.[0];
            this.renderActiveView();
          }
        }
      });
    });

    root.querySelectorAll(".select-cond-stage-group").forEach((sel) => {
      sel.addEventListener("change", (e) => {
        const rId = (sel as HTMLElement).dataset.ruleId;
        const cPath = (sel as HTMLElement).dataset.condPath ?? "";
        const val = (e.target as HTMLSelectElement).value;
        const rule = this.findRule(schema, rId);
        if (rule) {
          const targetCond = ControlsInspector.getConditionByPath(rule, cPath);
          if (targetCond) {
            targetCond.stageGroup = val;
            const stages = ControlsInspector.getStagesForGroup(schema, val);
            if (!targetCond.param || !stages.includes(targetCond.param)) {
              targetCond.param = "none";
            }
            rule.condition = rule.conditions?.[0];
            this.renderActiveView();
          }
        }
      });
    });

    root.querySelectorAll(".select-cond-stage").forEach((sel) => {
      sel.addEventListener("change", (e) => {
        const rId = (sel as HTMLElement).dataset.ruleId;
        const cPath = (sel as HTMLElement).dataset.condPath ?? "";
        const val = (e.target as HTMLSelectElement).value;
        const rule = this.findRule(schema, rId);
        if (rule) {
          const targetCond = ControlsInspector.getConditionByPath(rule, cPath);
          if (targetCond) {
            targetCond.param = val;
            rule.condition = rule.conditions?.[0];
            this.renderActiveView();
          }
        }
      });
    });

    root.querySelectorAll(".input-cond-param").forEach((inp) => {
      inp.addEventListener("input", (e) => {
        const rId = (inp as HTMLElement).dataset.ruleId;
        const cPath = (inp as HTMLElement).dataset.condPath ?? "";
        const val = (e.target as HTMLInputElement).value;
        const rule = this.findRule(schema, rId);
        if (rule) {
          const targetCond = ControlsInspector.getConditionByPath(rule, cPath);
          if (targetCond) {
            targetCond.param = val;
          }
        }
      });
    });

    root.querySelectorAll(".select-action-stage-group").forEach((sel) => {
      sel.addEventListener("change", (e) => {
        const rId = (sel as HTMLElement).dataset.ruleId;
        const sIdx = parseInt((sel as HTMLElement).dataset.statementIdx ?? "0", 10);
        const val = (e.target as HTMLSelectElement).value;
        const rule = this.findRule(schema, rId);
        if (rule) {
          const stmts = ControlSchemaArbiter.getRuleBody(rule);
          if (stmts[sIdx] && stmts[sIdx].type === "action") {
            const act = (stmts[sIdx] as ActionStatement).action;
            act.args = { ...(act.args || {}), group: val };
            const stages = ControlsInspector.getStagesForGroup(schema, val);
            if (!act.args.stage || !stages.includes(act.args.stage)) {
              act.args.stage = "none";
            }
            rule.body = stmts;
            ControlSchemaArbiter.syncRuleFromStatements(rule);
            this.renderActiveView();
          }
        }
      });
    });

    root.querySelectorAll(".select-action-stage").forEach((sel) => {
      sel.addEventListener("change", (e) => {
        const rId = (sel as HTMLElement).dataset.ruleId;
        const sIdx = parseInt((sel as HTMLElement).dataset.statementIdx ?? "0", 10);
        const val = (e.target as HTMLSelectElement).value;
        const rule = this.findRule(schema, rId);
        if (rule) {
          const stmts = ControlSchemaArbiter.getRuleBody(rule);
          if (stmts[sIdx] && stmts[sIdx].type === "action") {
            const act = (stmts[sIdx] as ActionStatement).action;
            act.args = { ...(act.args || {}), stage: val };
            rule.body = stmts;
            ControlSchemaArbiter.syncRuleFromStatements(rule);
            this.renderActiveView();
          }
        }
      });
    });

    // 12b. Rule Actions & Statements (Multiple & Interleaved)
    root.querySelectorAll(".btn-add-action").forEach((btn) => {
      btn.addEventListener("click", () => {
        const rId = (btn as HTMLElement).dataset.ruleId;
        const rule = this.findRule(schema, rId);
        if (rule) {
          this.addActionToRule(rule);
        }
      });
    });

    root.querySelectorAll(".btn-move-statement-up").forEach((btn) => {
      btn.addEventListener("click", () => {
        const rId = (btn as HTMLElement).dataset.ruleId;
        const sIdx = parseInt((btn as HTMLElement).dataset.statementIdx ?? "0", 10);
        const rule = this.findRule(schema, rId);
        if (rule) {
          this.moveStatement(rule, sIdx, -1);
        }
      });
    });

    root.querySelectorAll(".btn-move-statement-down").forEach((btn) => {
      btn.addEventListener("click", () => {
        const rId = (btn as HTMLElement).dataset.ruleId;
        const sIdx = parseInt((btn as HTMLElement).dataset.statementIdx ?? "0", 10);
        const rule = this.findRule(schema, rId);
        if (rule) {
          this.moveStatement(rule, sIdx, 1);
        }
      });
    });

    root.querySelectorAll(".btn-delete-statement").forEach((btn) => {
      btn.addEventListener("click", () => {
        const rId = (btn as HTMLElement).dataset.ruleId;
        const sIdx = parseInt((btn as HTMLElement).dataset.statementIdx ?? "0", 10);
        const rule = this.findRule(schema, rId);
        if (rule) {
          this.deleteStatement(rule, sIdx);
        }
      });
    });

    root.querySelectorAll(".btn-move-branch-up").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tId = (btn as HTMLElement).dataset.threadId;
        const bIdx = parseInt((btn as HTMLElement).dataset.branchIdx ?? "0", 10);
        if (tId) {
          this.moveBranch(schema, tId, bIdx, -1);
        }
      });
    });

    root.querySelectorAll(".btn-move-branch-down").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tId = (btn as HTMLElement).dataset.threadId;
        const bIdx = parseInt((btn as HTMLElement).dataset.branchIdx ?? "0", 10);
        if (tId) {
          this.moveBranch(schema, tId, bIdx, 1);
        }
      });
    });

    root.querySelectorAll(".btn-move-cascade-block-up").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tId = (btn as HTMLElement).dataset.threadId;
        if (tId) {
          this.moveCascadeBlock(schema, tId, -1);
        }
      });
    });

    root.querySelectorAll(".btn-move-cascade-block-down").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tId = (btn as HTMLElement).dataset.threadId;
        if (tId) {
          this.moveCascadeBlock(schema, tId, 1);
        }
      });
    });

    // 13. Rule Action Picker Popover
    root.querySelectorAll(".btn-open-action-picker").forEach((btn) => {
      btn.addEventListener("click", (evt) => {
        evt.stopPropagation();
        const rId = (btn as HTMLElement).dataset.ruleId;
        const sIdx = parseInt((btn as HTMLElement).dataset.statementIdx ?? (btn as HTMLElement).dataset.actionIdx ?? "0", 10);
        if (rId) {
          this.showActionPickerMenu(rId, sIdx, btn as HTMLElement);
        }
      });
    });

    // 14. Rule Delete
    root.querySelectorAll(".btn-delete-rule").forEach((btn) => {
      btn.addEventListener("click", () => {
        const rId = (btn as HTMLElement).dataset.ruleId;
        this.deleteRule(schema, rId);
        this.renderActiveView();
      });
    });

    // 15. Raw JSON Drawer Toggle & Editor
    root.querySelector("#btn-toggle-json-drawer")?.addEventListener("click", () => {
      this.showJsonEditor = !this.showJsonEditor;
      this.jsonErrorMessage = null;
      this.renderActiveView();
    });

    root.querySelector("#btn-apply-json")?.addEventListener("click", () => {
      const textarea = root.querySelector("#textarea-controls-json") as HTMLTextAreaElement | null;
      if (!textarea) return;
      try {
        const parsed = JSON.parse(textarea.value);
        if (!parsed.id || !parsed.name || !parsed.keyboardMouse || !parsed.gamepad) {
          throw new Error("JSON missing essential ControlSchema properties (id, name, keyboardMouse, gamepad).");
        }
        this.workingSchema = parsed;
        this.jsonErrorMessage = null;
        this.showToast("Parsed & Applied JSON Schema");
        this.renderActiveView();
      } catch (err: any) {
        this.jsonErrorMessage = err.message || "Invalid JSON syntax";
        this.renderActiveView();
      }
    });

    root.querySelector("#btn-copy-json")?.addEventListener("click", () => {
      const textarea = root.querySelector("#textarea-controls-json") as HTMLTextAreaElement | null;
      if (textarea) {
        navigator.clipboard.writeText(textarea.value);
        this.showToast("Copied JSON to clipboard");
      }
    });
  }

  private static findRule(schema: ControlSchema, ruleId?: string): ControlRule | undefined {
    if (!ruleId) return undefined;
    const rootRules =
      this.activeTab === "keyboardMouse"
        ? schema.keyboardMouse.rules
        : this.activeTab === "gamepad"
          ? schema.gamepad.rules
          : schema.touch.rules;

    function search(list: ControlRule[]): ControlRule | undefined {
      for (const r of list) {
        if (r.id === ruleId) return r;
        for (const stmt of ControlSchemaArbiter.getRuleBody(r)) {
          if (stmt.type === "nestedThread") {
            const found = search(stmt.rules);
            if (found) return found;
          }
        }
        if (r.children && r.children.length > 0) {
          const found = search(r.children);
          if (found) return found;
        }
      }
      return undefined;
    }

    return search(rootRules);
  }

  private static deleteRule(schema: ControlSchema, ruleId?: string): void {
    if (!ruleId) return;
    const rootRules =
      this.activeTab === "keyboardMouse"
        ? schema.keyboardMouse.rules
        : this.activeTab === "gamepad"
          ? schema.gamepad.rules
          : schema.touch.rules;

    function remove(list: ControlRule[]): boolean {
      const idx = list.findIndex((r) => r.id === ruleId);
      if (idx !== -1) {
        list.splice(idx, 1);
        return true;
      }
      for (const r of list) {
        for (const stmt of ControlSchemaArbiter.getRuleBody(r)) {
          if (stmt.type === "nestedThread") {
            if (remove(stmt.rules)) {
              ControlSchemaArbiter.syncRuleFromStatements(r);
              return true;
            }
          }
        }
        if (r.children && r.children.length > 0) {
          if (remove(r.children)) return true;
        }
      }
      return false;
    }

    remove(rootRules);
  }

  private static findRuleListForThread(schema: ControlSchema, threadId: string): ControlRule[] | null {
    const rootRules =
      this.activeTab === "keyboardMouse"
        ? schema.keyboardMouse.rules
        : this.activeTab === "gamepad"
          ? schema.gamepad.rules
          : schema.touch.rules;

    function search(list: ControlRule[]): ControlRule[] | null {
      if (list.some((r) => r.threadId === threadId)) {
        return list;
      }
      for (const r of list) {
        for (const stmt of ControlSchemaArbiter.getRuleBody(r)) {
          if (stmt.type === "nestedThread") {
            const found = search(stmt.rules);
            if (found) return found;
          }
        }
        if (r.children && r.children.length > 0) {
          const found = search(r.children);
          if (found) return found;
        }
      }
      return null;
    }

    return search(rootRules);
  }

  private static addActionToRule(rule: ControlRule): void {
    const stmts = ControlSchemaArbiter.getRuleBody(rule);
    stmts.push({
      type: "action",
      action: { moduleId: "locomotion", intent: "jump" },
    });
    rule.body = stmts;
    ControlSchemaArbiter.syncRuleFromStatements(rule);
    this.renderActiveView();
  }

  private static addNestedThreadToRule(rule: ControlRule): void {
    const stmts = ControlSchemaArbiter.getRuleBody(rule);
    const subThreadId = `subthread-${Date.now().toString(36)}${Math.random().toString(36).substring(2, 5)}`;
    const newChildRule: ControlRule = {
      id: "rule-" + Date.now().toString(36) + Math.random().toString(36).substring(2, 5),
      name: "Nested Action Branch",
      enabled: true,
      priority: 50,
      threadId: subThreadId,
      trigger: { device: "keyboard", code: "Always", mode: "hold" },
      conditions: [{ type: "always" }],
      condition: { type: "always" },
      actions: [{ moduleId: "throwPickup", intent: "grabItem" }],
      action: { moduleId: "throwPickup", intent: "grabItem" },
      body: [{ type: "action", action: { moduleId: "throwPickup", intent: "grabItem" } }],
    };
    stmts.push({
      type: "nestedThread",
      threadId: subThreadId,
      rules: [newChildRule],
    });
    rule.body = stmts;
    ControlSchemaArbiter.syncRuleFromStatements(rule);
    this.renderActiveView();
  }

  private static moveStatement(rule: ControlRule, stmtIdx: number, delta: -1 | 1): void {
    const stmts = ControlSchemaArbiter.getRuleBody(rule);
    const targetIdx = stmtIdx + delta;
    if (targetIdx < 0 || targetIdx >= stmts.length) return;
    const temp = stmts[stmtIdx];
    stmts[stmtIdx] = stmts[targetIdx];
    stmts[targetIdx] = temp;
    rule.body = stmts;
    ControlSchemaArbiter.syncRuleFromStatements(rule);
    this.renderActiveView();
  }

  private static deleteStatement(rule: ControlRule, stmtIdx: number): void {
    const stmts = ControlSchemaArbiter.getRuleBody(rule);
    if (stmtIdx >= 0 && stmtIdx < stmts.length) {
      stmts.splice(stmtIdx, 1);
      rule.body = stmts;
      ControlSchemaArbiter.syncRuleFromStatements(rule);
      this.renderActiveView();
    }
  }

  private static moveBranch(schema: ControlSchema, threadId: string, branchIdx: number, delta: -1 | 1): void {
    const list = this.findRuleListForThread(schema, threadId);
    if (!list) return;
    const threadRules = list.filter((r) => r.threadId === threadId);
    const targetBranchIdx = branchIdx + delta;
    if (targetBranchIdx < 0 || targetBranchIdx >= threadRules.length) return;
    const ruleA = threadRules[branchIdx];
    const ruleB = threadRules[targetBranchIdx];
    const idxA = list.indexOf(ruleA);
    const idxB = list.indexOf(ruleB);
    if (idxA !== -1 && idxB !== -1) {
      list[idxA] = ruleB;
      list[idxB] = ruleA;
      this.renderActiveView();
    }
  }

  private static moveCascadeBlock(schema: ControlSchema, threadId: string, delta: -1 | 1): void {
    const rootRules =
      this.activeTab === "keyboardMouse"
        ? schema.keyboardMouse.rules
        : this.activeTab === "gamepad"
          ? schema.gamepad.rules
          : schema.touch.rules;

    const distinctThreadIds: string[] = [];
    for (const r of rootRules) {
      const tId = r.threadId || `thread-${r.id}`;
      if (!distinctThreadIds.includes(tId)) {
        distinctThreadIds.push(tId);
      }
    }

    const curIdx = distinctThreadIds.indexOf(threadId);
    const targetIdx = curIdx + delta;
    if (curIdx === -1 || targetIdx < 0 || targetIdx >= distinctThreadIds.length) return;

    const otherThreadId = distinctThreadIds[targetIdx];
    const groups = new Map<string, ControlRule[]>();
    for (const tId of distinctThreadIds) {
      groups.set(tId, []);
    }
    for (const r of rootRules) {
      const tId = r.threadId || `thread-${r.id}`;
      groups.get(tId)?.push(r);
    }

    distinctThreadIds[curIdx] = otherThreadId;
    distinctThreadIds[targetIdx] = threadId;

    rootRules.length = 0;
    for (const tId of distinctThreadIds) {
      const grp = groups.get(tId);
      if (grp) rootRules.push(...grp);
    }
    this.renderActiveView();
  }

  // --- "Press Input to Bind" Tag Recorder (Layer 1) ---

  private static syncRulesForTag(schema: ControlSchema, tag: InputTagBinding): void {
    const rules =
      this.activeTab === "keyboardMouse"
        ? schema.keyboardMouse.rules
        : this.activeTab === "gamepad"
          ? schema.gamepad.rules
          : schema.touch.rules;
    for (const rule of rules) {
      if (rule.tagId === tag.id) {
        rule.trigger.device = tag.trigger.device;
        rule.trigger.code = tag.trigger.code;
        rule.trigger.chordModifiers = tag.trigger.chordModifiers ? [...tag.trigger.chordModifiers] : undefined;
      }
    }
  }

  private static startTagTriggerListening(tagId: string): void {
    if (this.recorderCleanup) this.recorderCleanup();
    this.listeningTagId = tagId;
    this.renderActiveView();

    if (!this.workingSchema) return;
    const schema = this.workingSchema;
    const tags = this.getActiveDeviceTags(schema);
    const tag = tags.find((t) => t.id === tagId);
    if (!tag) return;

    if (this.activeTab === "gamepad") {
      let isDone = false;
      let animId: number | null = null;

      const pollGamepad = () => {
        if (isDone) return;
        const gamepads = typeof navigator.getGamepads === "function" ? navigator.getGamepads() : [];
        for (let g = 0; g < gamepads.length; g++) {
          const gp = gamepads[g];
          if (!gp) continue;
          for (let b = 0; b < gp.buttons.length; b++) {
            if (gp.buttons[b].pressed || gp.buttons[b].value > 0.5) {
              const code = ControlSchemaArbiter.formatGamepadButtonIndex(b);
              tag.trigger = {
                device: "gamepad",
                code,
                mode: "press",
              };
              this.syncRulesForTag(schema, tag);
              cleanup();
              this.listeningTagId = null;
              this.renderActiveView();
              return;
            }
          }
        }
        animId = requestAnimationFrame(pollGamepad);
      };

      const cleanup = () => {
        isDone = true;
        if (animId !== null) cancelAnimationFrame(animId);
        window.removeEventListener("keydown", onKeyDown, true);
        if (this.popoutWindow && !this.popoutWindow.closed) {
          this.popoutWindow.removeEventListener("keydown", onKeyDown, true);
        }
        this.recorderCleanup = null;
      };

      const onKeyDown = (e: KeyboardEvent) => {
        if (e.code === "Escape") {
          cleanup();
          this.listeningTagId = null;
          this.renderActiveView();
        }
      };

      this.recorderCleanup = cleanup;
      window.addEventListener("keydown", onKeyDown, true);
      if (this.popoutWindow && !this.popoutWindow.closed) {
        this.popoutWindow.addEventListener("keydown", onKeyDown, true);
      }
      animId = requestAnimationFrame(pollGamepad);
      return;
    }

    // Keyboard & Mouse recording with immediate modifier detection + chord support
    let heldModifier: string | null = null;
    let chordTimer: any = null;

    const commitTrigger = (device: "keyboard" | "mouse", code: string, chordModifiers?: string[]) => {
      tag.trigger = {
        device,
        code,
        chordModifiers: chordModifiers && chordModifiers.length > 0 ? chordModifiers : undefined,
        mode: "press",
      };
      this.syncRulesForTag(schema, tag);
      cleanup();
      this.listeningTagId = null;
      this.renderActiveView();
    };

    const isModifier = (code: string) =>
      ["AltLeft", "AltRight", "ShiftLeft", "ShiftRight", "ControlLeft", "ControlRight", "MetaLeft", "MetaRight"].includes(code);

    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();

      if (e.code === "Escape") {
        cleanup();
        this.listeningTagId = null;
        this.renderActiveView();
        return;
      }

      if (isModifier(e.code)) {
        if (!heldModifier) {
          heldModifier = e.code;
          // Set ~250ms timer to bind as standalone modifier if no second key is pressed
          chordTimer = setTimeout(() => {
            if (heldModifier) {
              commitTrigger("keyboard", heldModifier);
            }
          }, 250);
        }
        return;
      }

      // Non-modifier pressed!
      if (heldModifier) {
        if (chordTimer) clearTimeout(chordTimer);
        commitTrigger("keyboard", e.code, [heldModifier]);
      } else {
        commitTrigger("keyboard", e.code);
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();

      // If releasing the modifier before another key was pressed, bind immediately as standalone
      if (heldModifier && e.code === heldModifier) {
        if (chordTimer) clearTimeout(chordTimer);
        commitTrigger("keyboard", heldModifier);
      }
    };

    const onMouseDown = (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();

      const btnName = e.button === 0 ? "MouseLeft" : e.button === 1 ? "MouseMiddle" : "MouseRight";
      if (heldModifier) {
        if (chordTimer) clearTimeout(chordTimer);
        commitTrigger("mouse", btnName, [heldModifier]);
      } else {
        commitTrigger("mouse", btnName);
      }
    };

    const onContextMenu = (e: MouseEvent) => {
      e.preventDefault();
    };

    const cleanup = () => {
      if (chordTimer) clearTimeout(chordTimer);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("mousedown", onMouseDown, true);
      window.removeEventListener("contextmenu", onContextMenu, true);
      if (this.popoutWindow && !this.popoutWindow.closed) {
        this.popoutWindow.removeEventListener("keydown", onKeyDown, true);
        this.popoutWindow.removeEventListener("keyup", onKeyUp, true);
        this.popoutWindow.removeEventListener("mousedown", onMouseDown, true);
        this.popoutWindow.removeEventListener("contextmenu", onContextMenu, true);
      }
      this.recorderCleanup = null;
    };

    this.recorderCleanup = cleanup;
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("mousedown", onMouseDown, true);
    window.addEventListener("contextmenu", onContextMenu, true);
    if (this.popoutWindow && !this.popoutWindow.closed) {
      this.popoutWindow.addEventListener("keydown", onKeyDown, true);
      this.popoutWindow.addEventListener("keyup", onKeyUp, true);
      this.popoutWindow.addEventListener("mousedown", onMouseDown, true);
      this.popoutWindow.addEventListener("contextmenu", onContextMenu, true);
    }
  }

  private static startForwardTriggerListening(): void {
    if (this.recorderCleanup) this.recorderCleanup();
    this.listeningForwardTrigger = true;
    this.renderActiveView();

    if (!this.workingSchema) return;
    const schema = this.workingSchema;

    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();

      if (e.code === "Escape") {
        cleanup();
        this.listeningForwardTrigger = false;
        this.renderActiveView();
        return;
      }

      schema.keyboardMouse.locomotion.forwardTrigger = {
        device: "keyboard",
        code: e.code,
        mode: "hold",
      };
      cleanup();
      this.listeningForwardTrigger = false;
      this.renderActiveView();
    };

    const onMouseDown = (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const btnName = e.button === 0 ? "MouseLeft" : e.button === 1 ? "MouseMiddle" : "MouseRight";
      schema.keyboardMouse.locomotion.forwardTrigger = {
        device: "mouse",
        code: btnName,
        mode: "hold",
      };
      cleanup();
      this.listeningForwardTrigger = false;
      this.renderActiveView();
    };

    const onContextMenu = (e: MouseEvent) => {
      e.preventDefault();
    };

    const cleanup = () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("mousedown", onMouseDown, true);
      window.removeEventListener("contextmenu", onContextMenu, true);
      if (this.popoutWindow && !this.popoutWindow.closed) {
        this.popoutWindow.removeEventListener("keydown", onKeyDown, true);
        this.popoutWindow.removeEventListener("mousedown", onMouseDown, true);
        this.popoutWindow.removeEventListener("contextmenu", onContextMenu, true);
      }
      this.recorderCleanup = null;
    };

    this.recorderCleanup = cleanup;
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("mousedown", onMouseDown, true);
    window.addEventListener("contextmenu", onContextMenu, true);
    if (this.popoutWindow && !this.popoutWindow.closed) {
      this.popoutWindow.addEventListener("keydown", onKeyDown, true);
      this.popoutWindow.addEventListener("mousedown", onMouseDown, true);
      this.popoutWindow.addEventListener("contextmenu", onContextMenu, true);
    }
  }

  private static startLocoKeyListening(keyName: "moveForwardKey" | "reverseKey" | "strafeLeftKey" | "strafeRightKey"): void {
    if (this.recorderCleanup) this.recorderCleanup();
    this.listeningLocoKey = keyName;
    this.renderActiveView();

    if (!this.workingSchema) return;
    const schema = this.workingSchema;

    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();

      if (e.code === "Escape") {
        cleanup();
        this.listeningLocoKey = null;
        this.renderActiveView();
        return;
      }

      schema.keyboardMouse.locomotion[keyName] = e.code;
      cleanup();
      this.listeningLocoKey = null;
      this.renderActiveView();
    };

    const cleanup = () => {
      window.removeEventListener("keydown", onKeyDown, true);
      if (this.popoutWindow && !this.popoutWindow.closed) {
        this.popoutWindow.removeEventListener("keydown", onKeyDown, true);
      }
      this.recorderCleanup = null;
    };

    this.recorderCleanup = cleanup;
    window.addEventListener("keydown", onKeyDown, true);
    if (this.popoutWindow && !this.popoutWindow.closed) {
      this.popoutWindow.addEventListener("keydown", onKeyDown, true);
    }
  }

  // --- Categorized Action Function Popover ---

  private static showActionPickerMenu(ruleId: string, statementIdx: number, anchorBtn: HTMLElement): void {
    const activeDoc = this.popoutWindow && !this.popoutWindow.closed ? this.popoutWindow.document : document;
    const existing = activeDoc.getElementById("action-picker-popover");
    if (existing) existing.remove();

    if (!this.modalChar || !this.workingSchema) return;
    const char = this.modalChar;
    const rule = this.findRule(this.workingSchema, ruleId);
    if (!rule) return;

    const { attached, unattached } = ControlActionCatalog.getCategorizedForCharacter(char);

    const popover = activeDoc.createElement("div");
    popover.id = "action-picker-popover";
    popover.style.cssText = `
      position: fixed;
      z-index: 10005;
      background: #090d16;
      border: 1px solid rgba(148, 163, 184, 0.3);
      border-radius: 8px;
      padding: 10px;
      max-height: 340px;
      width: 290px;
      overflow-y: auto;
      box-shadow: 0 15px 35px rgba(0,0,0,0.85);
      backdrop-filter: blur(12px);
      display: flex;
      flex-direction: column;
      gap: 6px;
      font-family: inherit;
    `;

    const rect = anchorBtn.getBoundingClientRect();
    const winHeight = this.popoutWindow && !this.popoutWindow.closed ? this.popoutWindow.innerHeight : window.innerHeight;
    const winWidth = this.popoutWindow && !this.popoutWindow.closed ? this.popoutWindow.innerWidth : window.innerWidth;
    popover.style.top = `${Math.min(winHeight - 360, rect.bottom + 4)}px`;
    popover.style.left = `${Math.max(10, Math.min(winWidth - 310, rect.left - 100))}px`;

    popover.innerHTML = `
      <div style="font-size: 0.74rem; font-weight: 700; color: #ffffff; padding-bottom: 6px; border-bottom: 1px solid rgba(148, 163, 184, 0.2);">
        Select Target Action Function
      </div>

      <!-- Attached Modules (Prioritized) -->
      <div style="display: flex; flex-direction: column; gap: 4px;">
        <span style="font-size: 0.66rem; font-weight: 700; color: #94a3b8; letter-spacing: 0.05em;">⭐ ATTACHED MODULES</span>
        ${attached
        .map(
          (cat) => `
          <div style="display: flex; flex-direction: column; background: rgba(255,255,255,0.03); border: 1px solid rgba(148, 163, 184, 0.15); border-radius: 4px; padding: 4px;">
            <span style="font-size: 0.70rem; font-weight: 600; color: #ffffff;">${cat.icon} ${cat.label}</span>
            <div style="display: flex; flex-direction: column; gap: 2px; margin-top: 2px; padding-left: 6px;">
              ${cat.actions
              .map(
                (act) => `
                <button class="btn-select-action" data-mod="${cat.id}" data-intent="${act.id}" style="text-align: left; background: none; border: none; color: #ffffff; font-size: 0.70rem; padding: 3px 4px; border-radius: 3px; cursor: pointer;">
                  • <strong style="color: #ffffff;">${act.label}</strong>
                </button>
              `
              )
              .join("")}
            </div>
          </div>
        `
        )
        .join("")}
      </div>

      <!-- Unattached Modules (Collapsed by default) -->
      ${unattached.length > 0
        ? `
        <details style="margin-top: 4px;">
          <summary style="font-size: 0.66rem; font-weight: 700; color: #94a3b8; cursor: pointer;">
            📦 OTHER MODULES (${unattached.length})
          </summary>
          <div style="display: flex; flex-direction: column; gap: 4px; margin-top: 4px;">
            ${unattached
          .map(
            (cat) => `
              <div style="display: flex; flex-direction: column; background: rgba(0,0,0,0.3); border-radius: 4px; padding: 4px;">
                <span style="font-size: 0.68rem; color: #64748b;">${cat.icon} ${cat.label}</span>
                <div style="display: flex; flex-direction: column; gap: 2px; padding-left: 6px;">
                  ${cat.actions
                .map(
                  (act) => `
                    <button class="btn-select-action" data-mod="${cat.id}" data-intent="${act.id}" style="text-align: left; background: none; border: none; color: #64748b; font-size: 0.68rem; padding: 2px 4px; cursor: pointer;">
                      • ${act.label}
                    </button>
                  `
                )
                .join("")}
                </div>
              </div>
            `
          )
          .join("")}
          </div>
        </details>
      `
        : ""
      }
    `;

    activeDoc.body.appendChild(popover);

    popover.querySelectorAll(".btn-select-action").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (!this.workingSchema) return;
        const schema = this.workingSchema;
        const mod = (btn as HTMLElement).dataset.mod;
        const intent = (btn as HTMLElement).dataset.intent;
        if (mod && intent) {
          const actDef = ControlActionCatalog.findAction(mod, intent);
          if (actDef?.recommendedMode && rule.trigger.mode === "press") {
            rule.trigger.mode = actDef.recommendedMode;
          }
          const stmts = ControlSchemaArbiter.getRuleBody(rule);
          if (stmts[statementIdx] && stmts[statementIdx].type === "action") {
            (stmts[statementIdx] as ActionStatement).action.moduleId = mod;
            (stmts[statementIdx] as ActionStatement).action.intent = intent;
            if (mod === "staging" && intent === "setStage") {
              const defaultGrp = ControlsInspector.getActiveStageGroups(schema)[0]?.name || "default";
              const existingArgs = (stmts[statementIdx] as ActionStatement).action.args || {};
              (stmts[statementIdx] as ActionStatement).action.args = {
                group: existingArgs.group || defaultGrp,
                stage: existingArgs.stage || "none",
              };
            }
          } else {
            const actions = ControlSchemaArbiter.getRuleActions(rule);
            if (actions[statementIdx]) {
              actions[statementIdx].moduleId = mod;
              actions[statementIdx].intent = intent;
              if (mod === "staging" && intent === "setStage") {
                const defaultGrp = ControlsInspector.getActiveStageGroups(schema)[0]?.name || "default";
                const existingArgs = actions[statementIdx].args || {};
                actions[statementIdx].args = {
                  group: existingArgs.group || defaultGrp,
                  stage: existingArgs.stage || "none",
                };
              }
            } else {
              const defaultGrp = ControlsInspector.getActiveStageGroups(schema)[0]?.name || "default";
              actions.push({
                moduleId: mod,
                intent,
                args: mod === "staging" ? { group: defaultGrp, stage: "none" } : undefined,
              });
            }
            rule.actions = actions;
            rule.action = actions[0];
          }
          rule.body = stmts;
          ControlSchemaArbiter.syncRuleFromStatements(rule);
          popover.remove();
          this.renderActiveView();
        }
      });
    });

    const onDocClick = (e: MouseEvent) => {
      if (!popover.contains(e.target as Node) && e.target !== anchorBtn) {
        popover.remove();
        activeDoc.removeEventListener("click", onDocClick);
      }
    };
    setTimeout(() => activeDoc.addEventListener("click", onDocClick), 10);
  }
}

// Expose on window for popout cross-window communication & register beforeunload hook
if (typeof window !== "undefined") {
  (window as any).ControlsInspector = ControlsInspector;

  window.addEventListener("beforeunload", () => {
    ControlsInspector.isParentReloading = true;
    if (ControlsInspector.popoutWindow && !ControlsInspector.popoutWindow.closed) {
      try {
        (ControlsInspector.popoutWindow as any).__needsRebind = true;
        const root = ControlsInspector.popoutWindow.document.getElementById("controls-window-root");
        if (root) {
          root.innerHTML = `
            <div style="display:flex; flex-direction:column; align-items:center; justify-content:center; height:100vh; font-family:sans-serif; color:#94a3b8; background:#090d16;">
              <div style="font-size:2rem; animation: pulse 1s infinite;">🔄</div>
              <div style="margin-top:12px; font-size:1rem; font-weight:600; color:#ffffff;">Reloading with Game...</div>
              <div style="margin-top:4px; font-size:0.75rem;">Reconnecting controls schema to refreshed game instance</div>
            </div>
          `;
        }
      } catch { }
    }
  });
}

