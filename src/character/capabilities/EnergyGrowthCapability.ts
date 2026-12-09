import type { Character } from "../Character.js";
import { EnergyGrowthModule } from "../EnergyGrowthModule.js";

/**
 * Isolated capability slice for EnergyGrowthModule (Scale With Energy).
 * Evaluates current stored energy in EnergyPool each tick to determine the
 * current volume/mass scale multiplier M in [minScaleMultiplier .. maxScaleMultiplier],
 * where M = 1.0 corresponds to the 1.0x base values configured on each module card.
 */
export class EnergyGrowthCapability {
  public static tick(char: Character): void {
    const mod = char.energyGrowthModule;
    if (!mod || !mod.enabled) {
      if (char.visualSpriteRadius !== undefined) {
        delete char.visualSpriteRadius;
      }
      return;
    }

    if (!mod.hasInitializedStartingEnergy && char.energyPool && char.energyPool.enabled) {
      mod.applyStartingScaleToEnergyPool(char);
    }

    // 1. Compute both configured display volumeMult and relative scale relVolumeMult.
    // Scaling is anchored at startingScaleMultiplier (relVolumeMult === 1.0 at load/spawn),
    // so saved/loaded properties are NEVER mutated on load and never pop on first energy spend.
    const { tEnergy, volumeMult, relVolumeMult, relRadiusMult, relCrossSectionMult } =
      mod.getScaleMultipliers(char);

    mod.currentEnergyFraction = tEnergy;
    mod.isAwaitingFirstEnergyChange = false;
    mod.currentVolumeMultiplier = volumeMult;
    mod.currentRadiusMultiplier = relRadiusMult;
    mod.currentCrossSectionMultiplier = relCrossSectionMult;

    // Helper to resolve saved starting-scale base value without corrupting unscaled properties
    const resolveBaseValue = (
      key: string,
      currentLiveVal: number,
      minFallback = 0.05,
      currentMult = 1.0
    ): number => {
      if (mod.baseValues[key] === undefined || !Number.isFinite(mod.baseValues[key])) {
        // First tick: capture the exact loaded/saved value at starting scale (relMult === 1.0 on spawn)
        mod.baseValues[key] = Math.max(minFallback, currentLiveVal);
      } else if (
        mod.lastAppliedValues[key] !== undefined &&
        Math.abs(currentLiveVal - mod.lastAppliedValues[key]) > 0.05
      ) {
        // User edited this property directly in the inspector: convert back to starting-scale base value
        mod.baseValues[key] = Math.max(minFallback, currentLiveVal / Math.max(0.05, currentMult));
      }
      return mod.baseValues[key];
    };

    // 2. Apply Mass Scaling (linear with relative volume multiplier relVolumeMult)
    const baseMass = resolveBaseValue("mass", char.baseMass, 0.1, relVolumeMult);
    if (mod.scaleMass) {
      const targetMass = Math.max(0.1, baseMass * relVolumeMult);
      if (Math.abs(char.baseMass - targetMass) > 0.002) {
        char.mass = targetMass;
      }
      mod.lastAppliedValues["mass"] = char.baseMass;
    }

    // 3. Apply Collider & Sprite Scaling (cube-root of relative volume multiplier relVolumeMult)
    const baseRadius = resolveBaseValue("colliderRadius", char.colliderRadius, 0.08, relRadiusMult);
    const scaledRadius = Math.max(0.08, baseRadius * relRadiusMult);
    mod.currentComputedSpriteRadius = scaledRadius;

    if (mod.scaleCollider) {
      if (Math.abs(char.colliderRadius - scaledRadius) > 0.001) {
        char.colliderRadius = scaledRadius;
        if (char.colliderModule) {
          char.colliderModule.radius = scaledRadius;
        }
      }
      mod.lastAppliedValues["colliderRadius"] = char.colliderRadius;

      // Automatic Reach Margin Compensation (unless pickup.pickupReach is manually in scaledProperties)
      if (mod.autoScaleReachWithCollider && char.pickupModule) {
        const hasManualReachRule = mod.scaledProperties.some(
          (r) => r.enabled && (r.propertyKey === "pickup.pickupReach" || r.key === "pickup.pickupReach")
        );
        if (!hasManualReachRule) {
          const curReach = char.pickupModule.pickupReachProp.get(char.properties);
          const radiusDelta = scaledRadius - baseRadius;
          if (mod.baseValues["pickupReach"] === undefined) {
            mod.baseValues["pickupReach"] = Math.max(0.15, curReach);
          } else if (
            mod.lastAppliedValues["pickupReach"] !== undefined &&
            Math.abs(curReach - mod.lastAppliedValues["pickupReach"]) > 0.01
          ) {
            mod.baseValues["pickupReach"] = Math.max(0.15, curReach - radiusDelta);
          }
          const targetReach = Math.max(0.15, mod.baseValues["pickupReach"] + radiusDelta);
          if (Math.abs(curReach - targetReach) > 0.002) {
            char.pickupModule.pickupReachProp.set(targetReach, char.properties);
          }
          mod.lastAppliedValues["pickupReach"] = targetReach;
        }
      }

      if (mod.autoScaleReachWithCollider && char.grappleModule) {
        const hasManualGrappleReachRule = mod.scaledProperties.some(
          (r) => r.enabled && (r.propertyKey === "grapple.grappleReach" || r.key === "grapple.grappleReach")
        );
        if (!hasManualGrappleReachRule) {
          const curReach = char.grappleModule.grappleReachProp.get(char.properties);
          const radiusDelta = scaledRadius - baseRadius;
          if (mod.baseValues["grappleReach"] === undefined) {
            mod.baseValues["grappleReach"] = Math.max(0.15, curReach);
          } else if (
            mod.lastAppliedValues["grappleReach"] !== undefined &&
            Math.abs(curReach - mod.lastAppliedValues["grappleReach"]) > 0.01
          ) {
            mod.baseValues["grappleReach"] = Math.max(0.15, curReach - radiusDelta);
          }
          const targetReach = Math.max(0.15, mod.baseValues["grappleReach"] + radiusDelta);
          if (Math.abs(curReach - targetReach) > 0.002) {
            char.grappleModule.grappleReachProp.set(targetReach, char.properties);
          }
          mod.lastAppliedValues["grappleReach"] = targetReach;
        }
      }
    }

    if (mod.scaleSprite) {
      char.visualSpriteRadius = scaledRadius;
    } else {
      delete char.visualSpriteRadius;
    }

    // 4. Apply User-Configured Connected Module Properties (strictly relative to starting scale)
    if (mod.scaledProperties.length > 0) {
      const available = EnergyGrowthModule.getAvailableProperties(char);
      const map = new Map(available.map((item) => [item.key, item]));

      for (const rule of mod.scaledProperties) {
        if (!rule.enabled) continue;
        const propKey = rule.propertyKey || rule.key || "";
        const target = map.get(propKey);
        if (!target) continue;

        const propMult = mod.evaluatePropertyMultiplier(
          relVolumeMult,
          rule.curveMode || rule.curve || "cross_section",
          rule.rateMultiplier ?? 1.0,
          rule.customExponent ?? 1.0
        );
        const curLiveVal = target.getCurrentValue(char);
        const baseVal = resolveBaseValue(propKey, curLiveVal, 0.01, propMult);
        const targetVal = Math.max(0.01, baseVal * propMult);

        if (Math.abs(curLiveVal - targetVal) > 0.002) {
          target.applyValue(char, targetVal);
        }
        mod.lastAppliedValues[propKey] = target.getCurrentValue(char);
      }
    }
  }
}
