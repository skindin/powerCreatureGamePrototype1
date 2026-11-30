import type { Character } from "../Character.js";
import type { Arena } from "../../engine/Arena.js";

/**
 * Isolated 1-to-1 capability slice for ZeroEnergyDeathModule.
 * Monitors the character's stored energy reservoir and triggers lethal HP damage
 * + death/respawn when stored energy reaches 0 J.
 */
export class ZeroEnergyDeathCapability {
  public static tick(char: Character, arena?: Arena): boolean {
    if (!char.zeroEnergyDeathModule || !char.zeroEnergyDeathModule.enabled) {
      return false;
    }
    if (char.isDying || (char as any).isAwaitingRespawn || (char as any).isRemotePlayer) {
      return false;
    }
    if (!char.energyPool || !char.energyPool.enabled || char.energyPool.infiniteEnergy) {
      return false;
    }
    if (char.healthModule?.isServerAuthoritativeOnly) {
      return false;
    }

    const curEnergy = char.energyPool.getCurrentEnergy(char.properties);
    if (curEnergy > 0.0001) {
      return false;
    }

    if (char.healthModule && char.healthModule.enabled) {
      const curHp = Math.max(0, char.healthModule.getCurrentHp(char.properties));
      char.healthModule.takeDamage(Math.max(1, curHp + 1), char.properties, {
        id: "zero_energy_death",
        name: "💀",
        type: "instant",
        amount: curHp,
        color: "#ef4444",
        isHeal: false,
      });
    }

    const isOnline = (char as any)._isInOnlineMode === true;
    if (isOnline) {
      if (char.heldObject) {
        const dropPos = arena ? char.calculateHeldObjectPosition(arena) : { ...char.position };
        char.heldObject.position.x = dropPos.x;
        char.heldObject.position.y = dropPos.y;
        char.heldObject.position.z = dropPos.z;
        char.heldObject.velocity.x = 0;
        char.heldObject.velocity.y = 0;
        char.heldObject.verticalVelocity = 0;
        char.heldObject.isHeld = false;
        char.heldObject.heldBy = null;
        char.heldObject = null;
      }
      if (char.telekineticTarget) {
        char.telekinesisModule?.release(char);
        char.telekineticTarget = null;
      }
      (char as any).isAwaitingRespawn = true;
      char.hasDiedAwaitingNewPickup = true;
    } else {
      char.dieAndRespawn(arena);
    }

    return true;
  }
}
