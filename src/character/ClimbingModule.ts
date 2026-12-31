import type { Character } from "./Character.js";
import { Vector2D } from "../engine/GameObject.js";
import type { Arena, Wall } from "../engine/Arena.js";
import { DynamicProperty } from "../engine/properties/DynamicProperty.js";
import type { ObjectPropertiesRegistry } from "../engine/properties/DynamicProperty.js";

export class ClimbingModule {
  public id = "climbing";
  public name = "Climbing Module";
  public enabled = true;

  // Maximum adhesive grip force before character slips and cannot climb/cling (in Newtons)
  public maxAdhesionProp: DynamicProperty;

  // Maximum vertical speed cap when climbing walls (in units per second)
  public maxClimbSpeedProp: DynamicProperty;

  // Whether to allow climbing sideways along wall faces while maintaining mid-layer altitude
  public horizontalClimb = false;

  // When climbing up onto a wall top, dismount is suppressed until climb control is released
  public dismountSuppressedUntilRelease = false;

  // When stepping/jumping off a wall with climb key held, suppress re-grabbing until released or grounded
  public climbSuppressedUntilRelease = false;

  // Set when dismounting or stepping into an open gap until hitting ground or fresh press
  public isDismountFreefall = false;

  public get climbSuppressedUntilRePress(): boolean {
    return this.isDismountFreefall || this.climbSuppressedUntilRelease;
  }
  public set climbSuppressedUntilRePress(val: boolean) {
    this.isDismountFreefall = val;
    this.climbSuppressedUntilRelease = val;
  }

  // Previous frame climb key state to detect fresh presses
  private wasClimbHeldLastTick = false;

  /**
   * Whether climbing consumes energy from EnergyPool.
   */
  public consumesEnergy: boolean = false;
  /** Whether climbing is allowed to run when power cannot provide 100% */
  public allowPartialPower: boolean = false;

  // Behavior-driven maximum climbing power capacity (Watts)
  public maxPowerProp: DynamicProperty;

  // Backwards-compatible alias
  public get climbPowerCapacityProp(): DynamicProperty { return this.maxPowerProp; }
  public set climbPowerCapacityProp(prop: DynamicProperty) { this.maxPowerProp = prop; }

  constructor(options?: {
    maxAdhesion?: number;
    maxClimbSpeed?: number;
    maxPower?: number;
    climbPowerCapacity?: number;
    horizontalClimb?: boolean;
    consumesEnergy?: boolean;
    allowPartialPower?: boolean;
    enabled?: boolean;
  }) {
    this.maxAdhesionProp = new DynamicProperty(options?.maxAdhesion ?? 105.0);
    this.maxClimbSpeedProp = new DynamicProperty(options?.maxClimbSpeed ?? 3.0);
    this.maxPowerProp = new DynamicProperty(options?.maxPower ?? options?.climbPowerCapacity ?? 400.0);
    if (options?.horizontalClimb !== undefined) this.horizontalClimb = options.horizontalClimb;
    if (options?.consumesEnergy !== undefined) this.consumesEnergy = options.consumesEnergy;
    if (options?.allowPartialPower !== undefined) this.allowPartialPower = options.allowPartialPower;
    if (options?.enabled !== undefined) this.enabled = options.enabled;
  }

  public get maxAdhesion(): number {
    return this.maxAdhesionProp.literalValue;
  }

  public set maxAdhesion(val: number) {
    this.maxAdhesionProp.literalValue = val;
  }

  public get maxClimbSpeed(): number {
    return this.maxClimbSpeedProp.literalValue;
  }

  public set maxClimbSpeed(val: number) {
    this.maxClimbSpeedProp.literalValue = val;
  }

  public get maxPower(): number {
    return this.maxPowerProp.literalValue;
  }

  public set maxPower(val: number) {
    this.maxPowerProp.literalValue = val;
  }

  public getMaxPower(registry?: ObjectPropertiesRegistry): number {
    return this.maxPowerProp.get(registry);
  }

  public get climbPowerCapacity(): number {
    return this.maxPowerProp.literalValue;
  }

  public set climbPowerCapacity(val: number) {
    this.maxPowerProp.literalValue = val;
  }

  public getClimbPowerCapacity(registry?: ObjectPropertiesRegistry): number {
    return this.maxPowerProp.get(registry);
  }

  public getMaxAdhesion(registry?: ObjectPropertiesRegistry): number {
    return this.maxAdhesionProp.get(registry);
  }

  public getMaxClimbSpeed(registry?: ObjectPropertiesRegistry): number {
    return this.maxClimbSpeedProp.get(registry);
  }

  public update(
    character: Character,
    movementInput: Vector2D,
    isClimbHeld: boolean,
    dt: number,
    arena: Arena
  ): boolean {
    const isFreshClimbPress = isClimbHeld && !this.wasClimbHeldLastTick;
    this.wasClimbHeldLastTick = isClimbHeld;

    if (!isClimbHeld || character.position.z <= 0.05) {
      this.dismountSuppressedUntilRelease = false;
      this.climbSuppressedUntilRelease = false;
    }

    if (character.position.z <= 0.05 || isFreshClimbPress) {
      this.isDismountFreefall = false;
      if (character.position.z <= 0.05 && character.wallEdgeAssistModule) {
        character.wallEdgeAssistModule.isAssistClampArmed = false;
        character.wallEdgeAssistModule.hasLeftClampZoneSinceDismount = true;
        character.wallEdgeAssistModule.hasMovedOntoWall = false;
      }
    }

    if (!this.enabled || !character.hasVerticalPosition) {
      character.isClimbing = false;
      return false;
    }

    const r = character.hasCollider ? character.colliderRadius : 0.44;
    const inputMag = Math.hypot(movementInput.x, movementInput.y);
    const hasMoveInput = inputMag >= 0.05;
    const moveDirX = hasMoveInput ? movementInput.x / inputMag : 0;
    const moveDirY = hasMoveInput ? movementInput.y / inputMag : 0;

    if (!character.isClimbing && (character.standingWall !== null || character.position.z >= arena.wallHeight)) {
      character.isClimbing = false;
      return false;
    }

    let targetWall: Wall | null = null;
    let shortestDist = Infinity;
    let targetDot = 0;
    let targetDx = 0;
    let targetDy = 0;

    for (const wall of arena.walls) {
      const closestX = Math.max(wall.x, Math.min(character.position.x, wall.x + wall.width));
      const closestY = Math.max(wall.y, Math.min(character.position.y, wall.y + wall.height));

      const dx = closestX - character.position.x;
      const dy = closestY - character.position.y;
      const dist = Math.hypot(dx, dy);

      if (dist <= r + 0.15 && dist < shortestDist) {
        shortestDist = dist;
        targetWall = wall;
        targetDot = hasMoveInput ? (moveDirX * dx + moveDirY * dy) : 0;
        targetDx = dx;
        targetDy = dy;
      }
    }

    if (!targetWall) {
      character.isClimbing = false;
      return false;
    }

    const totalMass = character.mass;
    const requiredForce = totalMass * arena.gravity;
    const maxAdhesion = this.maxAdhesionProp.get(character.properties);
    if (requiredForce > maxAdhesion) {
      character.isClimbing = false;
      return false;
    }

    const isEstablishedClimb = character.isClimbing;

    if (isEstablishedClimb && character.position.z < targetWall.wallHeight) {
      const wallNormalX = shortestDist > 0.001 ? targetDx / shortestDist : 0;
      const wallNormalY = shortestDist > 0.001 ? targetDy / shortestDist : 0;
      const tangentX = -wallNormalY;
      const tangentY = wallNormalX;

      const inputDotNormal = hasMoveInput ? (moveDirX * wallNormalX + moveDirY * wallNormalY) : 0;
      const inputDotTangent = hasMoveInput ? (moveDirX * tangentX + moveDirY * tangentY) : 0;

      if (hasMoveInput && (inputDotNormal < -0.3 || (!this.horizontalClimb && targetDot < -0.1))) {
        character.isClimbing = false;
        character.velocity.x = moveDirX * 3.0;
        character.velocity.y = moveDirY * 3.0;
        return false;
      }

      character.isClimbing = true;
      character.verticalVelocity = 0;
      (character as any).standingWall = null;

      let climbPowerScale = 1.0;
      const g = arena.gravity || 9.81;
      const isometricHoldingWatts = (totalMass * g * 0.35) / 0.25;
      const maxAscentSpeed = this.maxClimbSpeedProp.get(character.properties);
      const ascentWatts = isClimbHeld ? (totalMass * g * maxAscentSpeed) / 0.25 : 0;
      const rawPowerReq = isometricHoldingWatts + ascentWatts;
      const maxPower = this.maxPowerProp.get(character.properties);
      let powerReq = rawPowerReq;
      if (powerReq > maxPower) {
        if (!this.allowPartialPower) {
          character.isClimbing = false;
          this.climbSuppressedUntilRelease = true;
          if (this.consumesEnergy && character.energyPool) {
            character.energyPool.registerDemand("climb", 0, this.allowPartialPower);
          }
          return false;
        }
        powerReq = maxPower;
      }

      if (this.consumesEnergy) {
        const pool = character.energyPool;
        if (pool && pool.enabled) {
          const granted = pool.requestPower(powerReq, dt, character.properties, false, "climb", this.allowPartialPower);
          if (granted <= 0 || pool.isExhausted || (!this.allowPartialPower && granted < powerReq - 0.001)) {
            character.isClimbing = false;
            this.climbSuppressedUntilRelease = true;
            pool.registerDemand("climb", 0, this.allowPartialPower);
            return false;
          }
          climbPowerScale = Math.min(1.0, granted / powerReq);
        }
      }

      const maxClimbSpeed = this.maxClimbSpeedProp.get(character.properties);

      if (this.horizontalClimb && hasMoveInput && Math.abs(inputDotTangent) >= 0.1) {
        const baseMass = character.baseMass;
        const traverseSpeed = Math.max(
          0.5,
          Math.min(maxClimbSpeed, (maxClimbSpeed * baseMass) / Math.max(0.1, totalMass))
        );
        character.velocity.x = tangentX * inputDotTangent * traverseSpeed;
        character.velocity.y = tangentY * inputDotTangent * traverseSpeed;
      } else {
        character.velocity.x = 0;
        character.velocity.y = 0;
      }

      if (isClimbHeld) {
        const baseMass = character.baseMass;
        const effectiveClimbSpeed = Math.max(
          0.1,
          Math.min(maxClimbSpeed, (maxClimbSpeed * baseMass) / Math.max(0.1, totalMass))
        ) * climbPowerScale;
        character.position.z += effectiveClimbSpeed * dt;

        if (character.position.z >= targetWall.wallHeight) {
          character.position.z = targetWall.wallHeight;
          character.supportingSurfaceHeight = targetWall.wallHeight;
          (character as any).standingWall = targetWall;
          character.verticalVelocity = 0;
          character.isClimbing = false;
          this.dismountSuppressedUntilRelease = false;

          character.velocity.x = 0;
          character.velocity.y = 0;
          if (shortestDist > 0.001) {
            const surfaceX = character.position.x + targetDx;
            const surfaceY = character.position.y + targetDy;
            character.position.x = surfaceX - wallNormalX * r;
            character.position.y = surfaceY - wallNormalY * r;
          }
          if (character.wallEdgeAssistModule) {
            character.wallEdgeAssistModule.hasMovedOntoWall = false;
            character.wallEdgeAssistModule.mountStartX = character.position.x;
            character.wallEdgeAssistModule.mountStartY = character.position.y;
            character.wallEdgeAssistModule.isAssistClampArmed = true;
            character.wallEdgeAssistModule.hasLeftClampZoneSinceDismount = false;
          }
        }
      }

      return true;
    }

    const contactTolerance = 0.03;
    if (isClimbHeld && hasMoveInput && targetDot > 0.01 && shortestDist <= r + contactTolerance && character.position.z < targetWall.wallHeight) {
      const g = arena.gravity || 9.81;
      const isometricHoldingWatts = (totalMass * g * 0.35) / 0.25;
      const maxAscentSpeed = this.maxClimbSpeedProp.get(character.properties);
      const rawPowerReq = isometricHoldingWatts + (totalMass * g * maxAscentSpeed) / 0.25;
      const maxPower = this.maxPowerProp.get(character.properties);
      if (rawPowerReq > maxPower && !this.allowPartialPower) {
        character.isClimbing = false;
        return false;
      }
      if (this.consumesEnergy) {
        const pool = character.energyPool;
        if (pool && pool.enabled) {
          const powerReq = Math.min(maxPower, rawPowerReq);
          if (!this.allowPartialPower && !pool.canSatisfyFullPower(powerReq, dt, character.properties, "climb")) {
            character.isClimbing = false;
            return false;
          }
        }
      }

      if (shortestDist > 0.001) {
        const wallNormalX = targetDx / shortestDist;
        const wallNormalY = targetDy / shortestDist;
        character.position.x = (character.position.x + targetDx) - wallNormalX * r;
        character.position.y = (character.position.y + targetDy) - wallNormalY * r;
      }

      character.isClimbing = true;
      character.verticalVelocity = 0;
      character.velocity.x = 0;
      character.velocity.y = 0;
      this.isDismountFreefall = false;
      if (character.wallEdgeAssistModule) {
        character.wallEdgeAssistModule.hasMovedOntoWall = false;
      }
      (character as any).standingWall = null;

      const baseMass = character.baseMass;
      const effectiveClimbSpeed = Math.max(
        0.2,
        Math.min(this.maxClimbSpeed, (this.maxClimbSpeed * baseMass) / Math.max(0.1, totalMass))
      );
      character.position.z += effectiveClimbSpeed * dt;
      return true;
    }

    if (this.consumesEnergy && character.energyPool) {
      character.energyPool.registerDemand("climb", 0, this.allowPartialPower);
    }
    character.isClimbing = false;
    return false;
  }
}
