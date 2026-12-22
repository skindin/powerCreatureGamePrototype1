/**
 * LocomotionStanceModule — Entity Locomotion Mode & Stance State Manager
 * 
 * Supports dynamic switching between locomotion modes (e.g. "walk", "roll", "fly")
 * for versatile entities (such as a ball switching to walking, or humanoid morphing).
 */

export type LocomotionMode = "walk" | "roll" | "fly";

export interface LocomotionStanceModuleOptions {
  activeMode?: LocomotionMode;
  supportedModes?: LocomotionMode[];
  enabled?: boolean;
  canWalkWhileRolling?: boolean;
  autoWalkWhenOutOfRollEnergy?: boolean;
}

export class LocomotionStanceModule {
  public enabled: boolean = true;
  public activeMode: LocomotionMode = "walk";
  public supportedModes: LocomotionMode[] = ["walk", "roll"];
  /**
   * Whether the character is permitted to walk while actively rolling.
   * Off by default: when off, walking cannot engage while the creature is rolling/gliding with momentum.
   */
  public canWalkWhileRolling: boolean = false;
  /**
   * Whether attempting horizontal movement in roll mode while out of roll energy
   * automatically switches to walk mode (with auto-braking until stopped), and
   * automatically returns to roll mode once roll energy recovers.
   */
  public autoWalkWhenOutOfRollEnergy: boolean = true;
  /**
   * Runtime flag: true once the character has stopped rolling and engaged walk mode,
   * keeping RollModule disabled until switching back out of walk mode.
   */
  public isRollDisabledByWalkStance: boolean = false;
  /**
   * Runtime flag: true when switching away from "roll" mode while spinning/rolling,
   * engaging the roll brake automatically until rolling/spinning stops.
   */
  public isAutoBrakingFromRoll: boolean = false;
  /**
   * Runtime flag: true only when walk mode was entered automatically because roll energy ran out.
   */
  public autoEnteredWalkFromNoEnergy: boolean = false;
  /**
   * Runtime flag: ensures auto-switch triggers only on the first horizontal movement attempt
   * during an out-of-energy episode, so manual toggles back to roll are respected until energy recovers.
   */
  public hasAutoWalkedThisDepletion: boolean = false;
  /**
   * Runtime flag: true when roll energy depleted while the player was already holding a move input.
   * Keeps the character in "roll" mode (coasting freely at 0 energy) until move input is released,
   * so auto-walk only triggers on a move attempt made after energy is already depleted.
   */
  public awaitMoveReleaseBeforeAutoWalk: boolean = false;

  constructor(options?: LocomotionStanceModuleOptions) {
    if (options?.enabled !== undefined) this.enabled = options.enabled;
    if (options?.activeMode) this.activeMode = options.activeMode;
    if (options?.supportedModes) this.supportedModes = [...options.supportedModes];
    if (options?.canWalkWhileRolling !== undefined) this.canWalkWhileRolling = options.canWalkWhileRolling;
    if (options?.autoWalkWhenOutOfRollEnergy !== undefined) {
      this.autoWalkWhenOutOfRollEnergy = options.autoWalkWhenOutOfRollEnergy;
    }
  }

  /**
   * Sets the active locomotion mode.
   */
  public setMode(mode: LocomotionMode, options?: { fromNoRollEnergy?: boolean }): boolean {
    const prevMode = this.activeMode;
    if (!this.supportedModes.includes(mode)) {
      this.supportedModes.push(mode);
    }
    this.activeMode = mode;
    if (mode === "roll") {
      this.isRollDisabledByWalkStance = false;
      this.isAutoBrakingFromRoll = false;
      this.autoEnteredWalkFromNoEnergy = false;
      this.awaitMoveReleaseBeforeAutoWalk = false;
    } else if (mode === "walk") {
      this.awaitMoveReleaseBeforeAutoWalk = false;
      if (options?.fromNoRollEnergy) {
        this.autoEnteredWalkFromNoEnergy = true;
        this.hasAutoWalkedThisDepletion = true;
      } else {
        this.autoEnteredWalkFromNoEnergy = false;
      }
      if (prevMode === "roll") {
        this.isAutoBrakingFromRoll = true;
      }
    } else {
      this.isRollDisabledByWalkStance = false;
      this.autoEnteredWalkFromNoEnergy = false;
      this.awaitMoveReleaseBeforeAutoWalk = false;
      if (prevMode === "roll") {
        this.isAutoBrakingFromRoll = true;
      }
    }
    return true;
  }

  /**
   * Cycles to the next available supported mode.
   */
  public cycleMode(): LocomotionMode {
    if (this.supportedModes.length <= 1) return this.activeMode;
    const curIdx = this.supportedModes.indexOf(this.activeMode);
    const nextIdx = (curIdx + 1) % this.supportedModes.length;
    this.setMode(this.supportedModes[nextIdx]);
    return this.activeMode;
  }
}

