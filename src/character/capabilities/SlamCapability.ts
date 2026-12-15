import type { Character } from "../Character.js";
import type { Arena } from "../../engine/Arena.js";
import type { GameObject } from "../../engine/GameObject.js";

/**
 * Isolated 1-to-1 capability slice for the Ground Slam attack.
 * - Pre-physics tick monitors falling state, minimum trigger height, and peak downward impact speed
 *   while the Slam button is held.
 * - Releasing the Slam button before touchdown cleanly cancels the armed slam.
 * - Post-physics actuation fires the radial ground shockwave on the exact frame of touchdown.
 */
export class SlamCapability {
  private static isGroundedNow(char: Character): boolean {
    const surfaceZ = char.supportingSurfaceHeight ?? 0;
    return Boolean(char.isRestingOnSurface || char.position.z <= surfaceZ + 0.025);
  }

  /**
   * Returns true if the character is currently falling in mid-air and eligible to arm (or already armed for) a slam.
   * Used to prioritize Slam over Melee when both share the same button.
   */
  public static isAirborneSlamEligible(char: Character): boolean {
    if (!char.slamModule || !char.slamModule.enabled) return false;
    if (char.isClimbing || char.isDying || char.isHeld) return false;
    if (char.flightModule && char.flightModule.enabled && char.flightModule.isActivelyFlying) return false;
    if (char.isSlamArmed) return true;
    const surfaceZ = char.supportingSurfaceHeight ?? 0;
    const heightAboveSurface = char.position.z - surfaceZ;
    const minHeight = char.slamModule.getMinTriggerHeight(char.properties);
    return !SlamCapability.isGroundedNow(char) && char.verticalVelocity <= 0.05 && heightAboveSurface >= minHeight;
  }

  /**
   * Called right BEFORE `updatePosition(dt, arena)` so we capture pre-touchdown airborne state
   * and true downward velocity before landing physics zeroes `verticalVelocity`.
   */
  public static prePhysicsTick(char: Character, _arena: Arena): void {
    const sm = char.slamModule;
    if (!sm || !sm.enabled || char.isDying || char.isHeld || char.isClimbing) {
      char.isSlamArmed = false;
      char.slamPeakDownwardSpeed = 0;
      return;
    }
    if (char.flightModule && char.flightModule.enabled && char.flightModule.isActivelyFlying) {
      char.isSlamArmed = false;
      char.slamPeakDownwardSpeed = 0;
      return;
    }

    // Releasing the slam button before landing always cancels the armed slam
    if (!char.isSlamHeld) {
      char.isSlamArmed = false;
      char.slamPeakDownwardSpeed = 0;
      return;
    }

    const groundedBefore = SlamCapability.isGroundedNow(char);
    if (groundedBefore) {
      // Holding the button while already standing on the ground never arms a slam
      char.isSlamArmed = false;
      char.slamPeakDownwardSpeed = 0;
      return;
    }

    const vz = char.verticalVelocity ?? 0;
    const surfaceZ = char.supportingSurfaceHeight ?? 0;
    const heightAboveSurface = char.position.z - surfaceZ;
    const minHeight = sm.getMinTriggerHeight(char.properties);

    if (!char.isSlamArmed) {
      // Arm only while falling (vz <= 0) above minTriggerHeight and off cooldown
      if (vz <= 0.02 && heightAboveSurface >= minHeight && sm.canSlamNow(performance.now(), char.properties)) {
        char.isSlamArmed = true;
        char.slamPeakDownwardSpeed = Math.max(0, -vz);
      }
    } else {
      // Already armed while descending: track peak downward speed for impact momentum calculation
      if (vz < 0) {
        char.slamPeakDownwardSpeed = Math.max(char.slamPeakDownwardSpeed, -vz);
      }
    }
  }

  /**
   * Called right AFTER `updatePosition(dt, arena)`.
   * If the character was armed for a slam and just touched down on ground or a wall top,
   * executes the radial ground slam shockwave.
   */
  public static actuate(char: Character, arena: Arena, entities?: GameObject[]): void {
    const sm = char.slamModule;
    if (!sm || !sm.enabled) {
      char.isSlamArmed = false;
      char.slamPeakDownwardSpeed = 0;
      return;
    }

    if (!char.isSlamArmed) return;

    // If button was released or character began climbing/flying/dying, cancel
    if (
      !char.isSlamHeld ||
      char.isClimbing ||
      char.isDying ||
      char.isHeld ||
      (char.flightModule && char.flightModule.enabled && char.flightModule.isActivelyFlying)
    ) {
      char.isSlamArmed = false;
      char.slamPeakDownwardSpeed = 0;
      return;
    }

    const groundedNow = SlamCapability.isGroundedNow(char);
    if (groundedNow) {
      // Impact speed is the peak downward speed accumulated during the armed fall
      // (with a tiny fallback floor if gravity step integrated right at landing)
      const impactSpeed = Math.max(char.slamPeakDownwardSpeed, Math.max(0, -(char.verticalVelocity ?? 0)));
      const candidates = char.meleeCandidateEntities ?? entities ?? arena.entities;
      const result = sm.executeSlam(char, impactSpeed, candidates, arena);
      char.isSlamArmed = false;
      char.slamPeakDownwardSpeed = 0;
      if (result && char.onSlamExecuted) {
        char.onSlamExecuted(result);
      }
    }
  }
}
