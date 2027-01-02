import { GameObject, Vector2D } from "../engine/GameObject.js";
import { WalkingModule } from "./WalkingModule.js";
import { PickupModule } from "./PickupModule.js";
import { ThrowModule, TrajectoryCalculation } from "./ThrowModule.js";
import { ClimbingModule } from "./ClimbingModule.js";
import { DynamicProperty } from "../engine/properties/DynamicProperty.js";
import type { ObjectPropertiesRegistry } from "../engine/properties/DynamicProperty.js";
import { JumpModule } from "./JumpModule.js";
import { WallEdgeAssistModule } from "./WallEdgeAssistModule.js";
import { HealthModule } from "./HealthModule.js";
import { DamageSolverModule } from "../engine/DamageSolverModule.js";
import type { Arena } from "../engine/Arena.js";
import { CharacterModule, type CharacterRole } from "./CharacterModule.js";
import { EnergyPool } from "./EnergyPool.js";
import { ConsumeModule } from "./ConsumeModule.js";
import { LaserModule } from "./LaserModule.js";
import { MeleeModule, type MeleeHitResult, type MeleeExecuteOptions } from "./MeleeModule.js";
import { SlamModule, type SlamHitResult } from "./SlamModule.js";
import { LocomotionCapability } from "./capabilities/LocomotionCapability.js";
import { ClimbingCapability } from "./capabilities/ClimbingCapability.js";
import { JumpCapability } from "./capabilities/JumpCapability.js";
import { HealthRegenCapability } from "./capabilities/HealthRegenCapability.js";
import { ThrowCapability } from "./capabilities/ThrowCapability.js";
import { LaserCapability } from "./capabilities/LaserCapability.js";
import { MeleeCapability } from "./capabilities/MeleeCapability.js";
import { SlamCapability } from "./capabilities/SlamCapability.js";
import { RollMovementModule } from "./RollMovementModule.js";
import { RollMovementCapability } from "./capabilities/RollMovementCapability.js";
import { LocomotionStanceModule, type LocomotionMode } from "./LocomotionStanceModule.js";
import { EnergyGrowthModule } from "./EnergyGrowthModule.js";
import { EnergyGrowthCapability } from "./capabilities/EnergyGrowthCapability.js";
import { VomitModule } from "./VomitModule.js";
import { VomitCapability } from "./capabilities/VomitCapability.js";
import { GrappleModule } from "./GrappleModule.js";
import { GrappleCapability } from "./capabilities/GrappleCapability.js";
import { FlightModule } from "./FlightModule.js";
import { FlightCapability } from "./capabilities/FlightCapability.js";
import type { SelfThrowPreview, SelfThrowResult } from "./capabilities/FlightCapability.js";
import { TelekinesisModule } from "./TelekinesisModule.js";
import { TelekinesisCapability } from "./capabilities/TelekinesisCapability.js";
import { TelepunchModule, type ActiveTelepunchWave } from "./TelepunchModule.js";
import { TelepunchCapability } from "./capabilities/TelepunchCapability.js";
import { ZeroEnergyDeathModule } from "./ZeroEnergyDeathModule.js";
import { ZeroEnergyDeathCapability } from "./capabilities/ZeroEnergyDeathCapability.js";
import type { ControlSchema } from "../input/schema/ControlSchemaTypes.js";
import type { BulletManager } from "../engine/bullet/BulletManager.js";
import { clearHostileImpulse, getCanonicalEntityId, recordHostileImpulse } from "../engine/KillAttribution.js";
import { isReservedOrArchetypeName } from "../engine/PlayerNamePolicy.js";

export type CharacterControllerType = "local" | "ai" | "remote" | "none";
export type { CharacterRole };

export interface AutoBarfPreviewSpec {
  targetEnergy: number;
  globRadius: number;
  globMass: number;
  hasGravity: boolean;
  hasVerticalVelocity: boolean;
  hasVerticalPosition: boolean;
  visualShape: "circle" | "box";
  restitution: number;
  verticalBounce: boolean;
  groundDecel: number;
}

export interface AnticipatedModifier {
  id: string;
  abilityId: string;
  name: string;
  color: string;
  amount: number;
  isBurst: boolean;
  isPositive?: boolean;
  order?: number;
}

export interface RollTriggerGaugeState {
  active: boolean;
  angle: number;
  pullValue: number;
  deadzone: number;
  highAccelEnabled: boolean;
  threshold: number;
  isDriving: boolean;
  isHighAccel: boolean;
}

export class Character extends GameObject {
  public strengthProp: DynamicProperty;

  public get hasStrength(): boolean {
    return this.strength > 0;
  }

  public get strength(): number {
    return this.strengthProp.get(this.properties);
  }

  public set strength(val: number) {
    this.strengthProp.set(Math.max(0.1, val), this.properties);
  }

  public facingAngle: number; // Angle in radians
  public lastMovementInputAngle = 0; // Most recent movement input angle in radians
  public lastThrowAimAngle?: number; // Preserved direction angle from character to cursor when throw mode was active
  public savedArcRatio?: number; // Preserved trajectory ratio between min and max arcs (never reset per character)
  public hasUserSetArcRatio: boolean = false;
  public isChargingThrow: boolean = false;
  public throwChargeStartTime: number | null = null;
  public throwChargeProgress: number = 0;
  public throwChargingTowards?: "flattest" | "steepest";
  public isThrowCancelZone: boolean = false;
  public isAimingWallClear: boolean = false;
  public isHoldingThrowRelease: boolean = false;
  public isTriggerPullThrowing: boolean = false;
  public triggerThrowPower: number = 0;
  public isChargingShove: boolean = false;
  public shoveChargeStartTime: number | null = null;
  public shoveChargeProgress: number = 0;
  public shoveAimAngle?: number;
  public hasDiedAwaitingNewPickup: boolean = false;
  private _heldObject: GameObject | null = null;
  public get heldObject(): GameObject | null {
    return this._heldObject;
  }
  public set heldObject(obj: GameObject | null) {
    if (obj && (obj === this || this.wouldCreateHoldCycle(obj))) {
      return;
    }
    if (this._heldObject && this._heldObject !== obj) {
      this._heldObject.isHeld = false;
      if (this._heldObject.heldBy === this) {
        this._heldObject.heldBy = null;
      }
    }
    this._heldObject = obj;
    if (obj) {
      obj.isHeld = true;
      obj.heldBy = this;
      this.hasDiedAwaitingNewPickup = false;
    }
  }

  /**
   * Returns true if holding `target` would create a self-hold or circular `heldObject` chain.
   */
  public wouldCreateHoldCycle(target: GameObject): boolean {
    if (target === this) return true;
    const visited = new Set<GameObject>([this]);
    let cursor: GameObject | null = target;
    while (cursor && !visited.has(cursor)) {
      visited.add(cursor);
      cursor = cursor instanceof Character ? cursor.heldObject : null;
    }
    return cursor === this;
  }

  public override isCharacter = true;
  public isActivelyWalking = false;
  public isClimbInputHeld = false;
  public movementInput: Vector2D = { x: 0, y: 0 };
  public isSprinting = false;
  public onSprintChange?: (isSprinting: boolean) => void;

  public setSprinting(sprint: boolean): void {
    if (this.isSprinting !== sprint) {
      this.isSprinting = sprint;
      this.onSprintChange?.(this.isSprinting);
    }
  }

  // Base mass when not carrying anything
  public baseMass = 1.2;

  /** Spawn location used when respawning or resetting */
  public spawnPos?: { x: number; y: number; z?: number };

  /**
   * Effective mass: base character mass plus the mass of any currently carried object.
   */
  public override get mass(): number {
    const base = this.hasMass && this.rigidbodyModule ? this.rigidbodyModule.massProp.get(this.properties) : 0;
    return base + this.carriedMass;
  }

  public override set mass(val: number) {
    this.baseMass = Math.max(0.1, val);
    if (this.rigidbodyModule) {
      this.rigidbodyModule.massProp.set(this.baseMass, this.properties);
    }
  }

  public get carriedMass(): number {
    const visited = new Set<GameObject>([this]);
    let total = 0;
    let cursor: GameObject | null = this._heldObject;
    while (cursor && !visited.has(cursor)) {
      visited.add(cursor);
      if (cursor.hasMass) {
        if (cursor instanceof Character) {
          total += cursor.rigidbodyModule ? cursor.rigidbodyModule.massProp.get(cursor.properties) : 0;
        } else {
          total += cursor.mass;
        }
      }
      cursor = cursor instanceof Character ? cursor.heldObject : null;
    }
    return total;
  }

  public get hangDistance(): number {
    return this.wallEdgeAssistModule ? this.wallEdgeAssistModule.hangDistanceProp.get(this.properties) : 0.10;
  }

  public set hangDistance(val: number) {
    if (this.wallEdgeAssistModule) {
      this.wallEdgeAssistModule.hangDistanceProp.set(Math.max(0, val), this.properties);
    }
  }

  // Removable Modules
  public walkingModule: WalkingModule | null;
  public pickupModule: PickupModule | null;
  public grappleModule: GrappleModule | null = null;
  public grappledTarget: GameObject | null = null;
  public grappledBy: Character | null = null;
  public telekinesisModule: TelekinesisModule | null = null;
  public telekineticTarget: GameObject | null = null;
  public telekinesedBy: Character | null = null;
  public telekineticAimPos: Vector2D | null = null;
  public isTelekineticObjectControl: boolean = false;
  public isTelekineticElevationControl: boolean = false;
  public telekineticFrozenPos: Vector2D | null = null;
  public tkElevationMode: "manualDrag" | "fixedSurfaceOffset" = "manualDrag";
  public tkFloatHeight: number = 1.5;
  public throwModule: ThrowModule | null;
  public jumpModule: JumpModule | null;
  public wallEdgeAssistModule: WallEdgeAssistModule | null;
  public climbingModule: ClimbingModule | null;
  public healthModule: HealthModule | null;
  public consumeModule: ConsumeModule | null = new ConsumeModule();
  public laserModule: LaserModule | null = null;
  public locomotionStanceModule: LocomotionStanceModule | null = null;
  public energyPool: EnergyPool | null;

  /** Backwards compatibility getter for energy bus references */
  public get energyBus(): EnergyPool | null {
    return this.energyPool;
  }
  public get energyBusses(): Map<string, EnergyPool> {
    const map = new Map<string, EnergyPool>();
    if (this.energyPool) map.set(this.energyPool.id, this.energyPool);
    return map;
  }
  public getEnergyBus(_busId?: string): EnergyPool | null {
    return this.energyPool;
  }

  /** Toggle indicating if jumping consumes energy from EnergyPool */
  public jumpConsumesEnergy: boolean = true;
  /** Whether jumping is allowed to run at partial impulse when pool power cannot provide 100% */
  public jumpAllowPartialPower: boolean = false;
  /** Require verticalVelocity <= 0 (at apex, falling, or resting) before jump can trigger again */
  public jumpRequireNonPositiveVelocity: boolean = true;
  public jumpMaxPowerProp: DynamicProperty;

  // Backwards-compatible aliases
  public get jumpPowerCapacityProp(): DynamicProperty { return this.jumpMaxPowerProp; }
  public set jumpPowerCapacityProp(prop: DynamicProperty) { this.jumpMaxPowerProp = prop; }

  // Player identity & multiplayer slot
  public controllerType: CharacterControllerType = "local";
  public playerId: string = "keyboard";
  public playerNumber: number = 1;
  public playerColor: string = "#f59e0b";
  public hasCustomName: boolean = false;

  public get role(): CharacterRole {
    return this.characterModule ? this.characterModule.role : "local_player";
  }

  public set role(val: CharacterRole) {
    if (this.characterModule) {
      this.characterModule.role = val;
    } else {
      this.characterModule = new CharacterModule({ role: val });
    }
  }

  public get isDummy(): boolean {
    return this.role === "dummy";
  }

  // Aiming state
  public isAiming: boolean;
  public aimTarget: Vector2D | null;
  public activeTrajectory: TrajectoryCalculation | null;
  public isAimingTrajectory: boolean = false;

  // Laser aiming/firing inputs processed per tick
  public isLaserAiming: boolean = false;
  public isLaserFiring: boolean = false;
  public laserAimTarget: { x: number; y: number } | null = null;
  public laserAimDir: { x: number; y: number } | null = null;
  public laserCandidateEntities?: GameObject[];
  public laserPowerFraction: number = 1.0;

  // Gamepad cursor mode state
  public isCursorModeActive: boolean = false;
  public isSteeringCursor: boolean = false;

  // Melee attack inputs processed per tick
  public meleeModule: MeleeModule | null = null;
  public isMeleeRequested: boolean = false;
  public meleeAimDir: { x: number; y: number } | null = null;
  public meleeCandidateEntities?: GameObject[];
  public onPunchExecuted?: (hitResult: MeleeHitResult, dirX: number, dirY: number) => void;

  // Telepunch (psychokinetic radiating wave) inputs processed per tick
  public telepunchModule: TelepunchModule | null = null;
  public isTelepunchRequested: boolean = false;
  public telepunchAimDir: { x: number; y: number } | null = null;
  public telepunchAimPreview: {
    active: boolean;
    dirX: number;
    dirY: number;
    inCancelZone: boolean;
  } | null = null;
  public telepunchBulletManager?: BulletManager | null = null;
  public onTelepunchExecuted?: (wave: ActiveTelepunchWave) => void;

  // Ground Slam (airborne falling shockwave) module & per-tick arming state
  public slamModule: SlamModule | null = null;
  public isSlamHeld: boolean = false;
  public isSlamArmed: boolean = false;
  public slamPeakDownwardSpeed: number = 0;
  public onSlamExecuted?: (result: SlamHitResult) => void;

  // Rolling creature drive capability & braking state
  public rollMovementModule: RollMovementModule | null = null;
  public rollTriggerGauge: RollTriggerGaugeState | null = null;
  public rollSteerDirection: Vector2D | null = null;
  public rollStickDirection: Vector2D | null = null;
  public showRollTrajectory: boolean = false;
  public isBraking: boolean = false;
  public isDying: boolean = false;

  // Scale With Energy & Projectile Vomit modules
  public energyGrowthModule: EnergyGrowthModule | null = null;
  public vomitModule: VomitModule | null = null;
  public zeroEnergyDeathModule: ZeroEnergyDeathModule | null = null;
  public isVomitAiming: boolean = false;
  public isVomitRequested: boolean = false;
  public isVomitDepositing: boolean = false;
  public vomitDepositRateWatts: number = 3500;
  public vomitDepositTargetCapEnergy: number | null = null;
  public autoBarfTargetEnergy: number | null = null;
  public isAutoBarfPreview: boolean = false;
  public autoBarfPreviewSpec: AutoBarfPreviewSpec | null = null;
  public throwStyleMode: "precise" | "power" | null = null;
  public isPowerThrowCharging: boolean = false;
  public powerThrowChargeStartTime: number | null = null;
  public powerThrowChargeProgress: number = 0;
  public powerThrowAimAngle: number | null = null;
  public flightModule: FlightModule | null = null;
  public isFlightAscendHeld: boolean = false;
  public isFlightDescendHeld: boolean = false;
  public hasFlightControlBlock: boolean = false;
  public flightAltitudeMode: "manual" | "fixedSurfaceOffset" = "manual";
  public flightCoastHeight: number = 1.5;
  public activeDashPreview: SelfThrowPreview | null = null;
  public get hasFlight(): boolean {
    return Boolean(this.flightModule && this.flightModule.enabled);
  }
  public visualSpriteRadius?: number = 0.4;
  public onSpawnWorldObject?: (obj: GameObject) => void;
  public onVomitExecuted?: (glob: GameObject, expelledEnergy: number) => void;
  public onBarfBallCreated?: (glob: GameObject, initialEnergy: number, rateWatts: number) => void;
  public onSelfThrowExecuted?: (result: SelfThrowResult) => void;
  public onZeroEnergyDeath?: () => void;
  public onRespawnPrefabSelected?: (prefabId: string, respawnPos?: { x: number; y: number; z: number }) => void;

  /**
   * Currently active modal or stage state set by custom control schemes (defaults to immutable "none").
   */
  public stagedAction: string = "none";

  /**
   * Named stage set dictionary supporting multiple concurrent stage groups.
   */
  public stagedActions: Record<string, string> = { default: "none" };

  public getStage(group = "default"): string {
    return this.stagedActions[group] ?? (group === "default" ? this.stagedAction : "none") ?? "none";
  }

  public setStage(group = "default", stage = "none"): void {
    if (!this.stagedActions) this.stagedActions = {};
    this.stagedActions[group] = stage;
    if (group === "default" || group === "main") {
      this.stagedAction = stage;
    }
  }

  private _internalLocomotionMode: LocomotionMode = "walk";

  /**
   * Active locomotion mode ("walk" | "roll" | "fly").
   * Governed by LocomotionStanceModule if installed, or internal state.
   */
  public get locomotionMode(): LocomotionMode {
    if (this.locomotionStanceModule && this.locomotionStanceModule.enabled) {
      return this.locomotionStanceModule.activeMode;
    }
    if (this._internalLocomotionMode) {
      if (this._internalLocomotionMode === "roll" && !this.rollMovementModule) {
        return "walk";
      }
      if (this._internalLocomotionMode === "fly" && !this.flightModule) {
        return "walk";
      }
      return this._internalLocomotionMode;
    }
    if (this.rollMovementModule && !this.walkingModule) {
      return "roll";
    }
    return "walk";
  }

  public set locomotionMode(val: LocomotionMode) {
    this._internalLocomotionMode = val;
    if (this.locomotionStanceModule) {
      this.locomotionStanceModule.setMode(val);
    }
    if (val !== "walk") {
      this.isActivelyWalking = false;
      if (this.locomotionStanceModule) {
        this.locomotionStanceModule.isRollDisabledByWalkStance = false;
      }
      if (this.rollModule) {
        this.rollModule.enabled = true;
      }
      if (val === "roll" && this.rollMovementModule && !this.isBraking) {
        if (this.rollModule) {
          const freeResistance = this.rollMovementModule.freeRollResistanceProp.get(this.properties);
          if (Math.abs(this.rollModule.rollResistanceProp.get(this.properties) - freeResistance) > 1e-6) {
            this.rollModule.rollResistanceProp.set(freeResistance, this.properties);
          }
          this.properties?.set("rollResistance", freeResistance);
        }
        RollMovementCapability.applyBounceMod(this, this.rollMovementModule.rollBounceProp.get(this.properties));
      }
    } else if (this.rollMovementModule) {
      RollMovementCapability.applyBounceMod(this, this.rollMovementModule.brakeBounceProp.get(this.properties));
    }
  }

  public enterWalkModeFromNoRollEnergy(): void {
    this._internalLocomotionMode = "walk";
    if (this.locomotionStanceModule) {
      this.locomotionStanceModule.setMode("walk", { fromNoRollEnergy: true });
    }
    if (this.rollMovementModule) {
      RollMovementCapability.applyBounceMod(this, this.rollMovementModule.brakeBounceProp.get(this.properties));
    }
  }

  /**
   * Cycles to the next available supported locomotion mode (e.g. Walk -> Roll -> Walk).
   */
  public cycleLocomotionMode(): LocomotionMode {
    if (this.locomotionStanceModule && this.locomotionStanceModule.enabled) {
      const mode = this.locomotionStanceModule.cycleMode();
      this._internalLocomotionMode = mode;
      if (mode !== "walk") {
        this.isActivelyWalking = false;
        this.locomotionStanceModule.isRollDisabledByWalkStance = false;
        if (this.rollModule) {
          this.rollModule.enabled = true;
        }
        if (mode === "roll" && this.rollMovementModule && !this.isBraking) {
          if (this.rollModule) {
            const freeResistance = this.rollMovementModule.freeRollResistanceProp.get(this.properties);
            if (Math.abs(this.rollModule.rollResistanceProp.get(this.properties) - freeResistance) > 1e-6) {
              this.rollModule.rollResistanceProp.set(freeResistance, this.properties);
            }
            this.properties?.set("rollResistance", freeResistance);
          }
          RollMovementCapability.applyBounceMod(this, this.rollMovementModule.rollBounceProp.get(this.properties));
        }
      } else if (this.rollMovementModule) {
        RollMovementCapability.applyBounceMod(this, this.rollMovementModule.brakeBounceProp.get(this.properties));
      }
      return mode;
    }
    const current = this.locomotionMode;
    const next: LocomotionMode = current === "walk" ? "roll" : "walk";
    this.locomotionMode = next;
    return next;
  }

  /**
   * Character-specific control schema loaded from its archetype or Prefab.
   */
  public controlSchema?: ControlSchema;

  /**
   * Retrieves any currently anticipated energy modifiers (e.g. previewing throw trajectory cost, charging laser, etc.).
   * Delegated to 1-to-1 capability slices in src/character/capabilities/.
   */
  public getAnticipatedModifiers(): AnticipatedModifier[] {
    const list: AnticipatedModifier[] = [];

    const throwMod = ThrowCapability.getAnticipatedModifier(this);
    if (throwMod) list.push(throwMod);

    const grappleMod = GrappleCapability.getAnticipatedModifier(this);
    if (grappleMod) list.push(grappleMod);

    const laserMod = LaserCapability.getAnticipatedModifier(this);
    if (laserMod) list.push(laserMod);

    const vomitMod = VomitCapability.getAnticipatedModifier(this);
    if (vomitMod) list.push(vomitMod);

    const flightDashMod = FlightCapability.getAnticipatedModifier(this);
    if (flightDashMod) list.push(flightDashMod);

    return list;
  }

  public isUsingItem: boolean = false;
  public eatRateWatts: number = 0;

  public canConsumeHeldObject(): boolean {
    const target = this.heldObject || this.grappledTarget || this.telekineticTarget;
    return this.consumeModule ? this.consumeModule.canConsume(target) : false;
  }

  /**
   * Returns true if the currently held object has an inherent primary ability other than throw.
   */
  public hasPrimaryItemAbility(): boolean {
    const target = this.heldObject || this.grappledTarget || this.telekineticTarget;
    if (!target) return false;
    if (target.hasOwnPrimaryItemAbility?.()) {
      const type = target.getPrimaryItemAbilityType?.();
      if (type === "consume") {
        return this.canConsumeHeldObject();
      }
      return true;
    }
    return this.canConsumeHeldObject();
  }

  /**
   * Returns true if the held object's primary ability does not require directional aiming (e.g. eating food).
   */
  public isPrimaryAbilityNonDirectional(): boolean {
    const target = this.heldObject || this.grappledTarget || this.telekineticTarget;
    if (!target) return false;
    if (target.hasOwnPrimaryItemAbility?.()) {
      const type = target.getPrimaryItemAbilityType?.();
      if (type === "consume") {
        return this.consumeModule ? !this.consumeModule.involvesDirection : true;
      }
    }
    if (this.canConsumeHeldObject()) {
      return this.consumeModule ? !this.consumeModule.involvesDirection : true;
    }
    return false;
  }

  public get isEatingFood(): boolean {
    return Boolean(this.canConsumeHeldObject() && this.isUsingItem);
  }

  public get isConsumingItem(): boolean {
    return Boolean(this.canConsumeHeldObject() && this.isUsingItem);
  }

  /**
   * Actuates the primary item ability of the currently held object.
   * For any consumable object, its primary ability is to be consumed.
   */
  public useHeldItemPrimaryAbility(dt: number, objects?: GameObject[], arena?: Arena): boolean {
    const target = this.heldObject || this.grappledTarget || this.telekineticTarget;
    if (!target) return false;
    if (target.hasOwnPrimaryItemAbility?.()) {
      const res = target.usePrimaryItemAbility(dt, this, objects, arena);
      if (res.success && res.watts !== undefined) {
        this.eatRateWatts = res.watts;
      }
      return res.success;
    }
    if (this.consumeModule && this.canConsumeHeldObject()) {
      const res = this.consumeModule.consume(dt, this, target, objects, arena);
      this.eatRateWatts = res.watts;
      return true;
    }
    return false;
  }

  /**
   * Drops or unholds the currently held object safely.
   */
  public releaseGrapple(): GameObject | null {
    return GrappleCapability.releaseGrapple(this);
  }

  public unhold(): GameObject | null {
    if (!this.heldObject) return null;
    const obj = this.heldObject;
    this.heldObject = null;
    obj.isHeld = false;
    obj.heldBy = null;
    if ((obj as any).facingAngle !== undefined) {
      delete (obj as any).facingAngle;
    }
    return obj;
  }

  /**
   * Smoothly transitions a held object overhead down to a grappled/dragged object on the ground
   * when the character becomes too weak or small to carry it.
   */
  public transitionHeldToGrapple(arena?: Arena): void {
    if (!this.heldObject) return;
    const obj = this.unhold();
    if (!obj) return;
    const dropPos = this.calculateHeldObjectPosition(arena);
    obj.position.x = dropPos.x;
    obj.position.y = dropPos.y;
    obj.position.z = dropPos.z;
    obj.velocity.x = this.velocity.x;
    obj.velocity.y = this.velocity.y;
    obj.verticalVelocity = 0;
    obj.wakeUp();
    if (this.grappleModule && this.grappleModule.enabled) {
      this.grappledTarget = obj;
      (obj as any).grappledBy = this;
      (this as any)._grappleAttachedAtMs = performance.now();
    }
  }

  /**
   * Smoothly transitions a grappled/dragged object on the ground up into a held object overhead
   * when the character grows large or strong enough to lift it.
   */
  public transitionGrappleToHeld(arena?: Arena): void {
    if (!this.grappledTarget || this.heldObject) return;
    if (!this.pickupModule || !this.pickupModule.enabled) return;
    const obj = this.grappledTarget;
    if (obj === this || obj.isHeld || this.wouldCreateHoldCycle(obj)) {
      return;
    }
    GrappleCapability.releaseGrapple(this);
    this.heldObject = obj;
    if (this.heldObject !== obj) return;
    (this as any)._heldAttachedAtMs = performance.now();
    obj.isHeld = true;
    obj.heldBy = this;
    obj.velocity.x = 0;
    obj.velocity.y = 0;
    obj.verticalVelocity = 0;
    const heldPos = this.calculateHeldObjectPosition(arena);
    obj.position.x = heldPos.x;
    obj.position.y = heldPos.y;
    obj.position.z = heldPos.z;
  }

  constructor(options: {
    id?: string;
    position?: { x: number; y: number; z?: number };
    x?: number;
    y?: number;
    color?: string;
    mass?: number;
    colliderRadius?: number;
    strength?: number;
    playerId?: string;
    playerNumber?: number;
    name?: string;
    hasCustomName?: boolean;
    controllerType?: CharacterControllerType;
    role?: CharacterRole;
    characterModule?: CharacterModule | null;
    damageSolverModule?: DamageSolverModule | null;
    dynamicGroundFrictionMod?: number;
    staticGroundFrictionMod?: number;
  } = {}) {
    const initialColor = options.color ?? "#f59e0b";
    const determinedRole: CharacterRole = options.role ?? (
      options.controllerType === "none"
        ? "dummy"
        : options.controllerType === "remote"
          ? "remote_player"
          : options.controllerType === "ai"
            ? "local_ai"
            : "local_player"
    );
    const initialCharacterModule = options.characterModule !== undefined
      ? options.characterModule
      : new CharacterModule({ role: determinedRole });

    const initX = options.position ? options.position.x : (options.x ?? 5.0);
    const initY = options.position ? options.position.y : (options.y ?? 7.0);
    const initZ = options.position?.z ?? 0;

    super({
      id: options.id,
      name: options.name ?? (determinedRole === "dummy" ? "Sparring Dummy" : `Player ${options.playerNumber ?? 1}`),
      position: { x: initX, y: initY, z: initZ },
      mass: options.mass ?? 1.2,
      colliderRadius: options.colliderRadius ?? 0.44,
      color: initialColor,
      bounceMod: 0.1,
      dynamicGroundFrictionMod: options.dynamicGroundFrictionMod ?? 2.0,
      staticGroundFrictionMod: options.staticGroundFrictionMod ?? 2.0,
      damageSolverModule: options.damageSolverModule !== undefined ? options.damageSolverModule : new DamageSolverModule(),
      characterModule: initialCharacterModule,
    });

    this.controllerType = options.controllerType ?? (determinedRole === "dummy" ? "none" : "local");
    this.playerId = options.playerId ?? (determinedRole === "dummy" ? "dummy-1" : "keyboard");
    this.playerNumber = options.playerNumber !== undefined ? options.playerNumber : (determinedRole === "dummy" ? 0 : 1);
    this.playerColor = initialColor;
    const isExplicitCustom = options.name
      ? !isReservedOrArchetypeName(options.name)
      : false;
    this.hasCustomName = options.hasCustomName ?? isExplicitCustom;

    this.baseMass = options.mass ?? 1.2;
    this.facingAngle = 0;
    this.heldObject = null;
    this.isAiming = false;
    this.aimTarget = null;
    this.activeTrajectory = null;

    // Legacy compatibility socket (not registered in custom properties UI)
    this.strengthProp = new DynamicProperty(1.0);

    // Initialize default modular capabilities
    if (determinedRole === "dummy") {
      this.walkingModule = null;
      this.pickupModule = null;
      this.grappleModule = null;
      this.throwModule = null;
      this.jumpModule = null;
      this.wallEdgeAssistModule = null;
    } else {
      this.walkingModule = new WalkingModule({
        walkConsumesEnergy: false,
        walkAllowPartialPower: false,
        sprintConsumesEnergy: true,
        sprintAllowPartialPower: true,
      });

      this.pickupModule = new PickupModule({ consumesEnergy: false, allowPartialPower: false });
      this.grappleModule = new GrappleModule({ consumesEnergy: true, allowPartialPower: false });
      this.throwModule = new ThrowModule({ consumesEnergy: true });

      this.jumpModule = new JumpModule();
      this.jumpConsumesEnergy = true;
      this.jumpAllowPartialPower = true;

      this.wallEdgeAssistModule = new WallEdgeAssistModule();
    }
    this.jumpMaxPowerProp = new DynamicProperty(1200.0);
    this.climbingModule = null;
    this.healthModule = new HealthModule({ consumesEnergy: true, allowPartialPower: true });
    this.energyPool = new EnergyPool();
    this.properties.add("joulesPerHp", this.healthModule.joulesPerHp);
    this.properties.add("hpPerJoule", this.healthModule.joulesPerHp);
    this.properties.add("muscleEfficiency", this.energyPool.muscleEfficiency);
    if (this.consumeModule) {
      this.properties.add("consumptionSpeedMultiplier", this.consumeModule.consumptionSpeedMultiplier);
    }
    if (!this.damageSolverModule) {
      this.damageSolverModule = new DamageSolverModule();
    }
    this.meleeModule = new MeleeModule({
      maxForce: 350.0,
      punchFrequency: 4.0,
      reach: 1.2,
      width: 0.8,
      maxPower: 2000.0,
    });
    this.properties.add("meleeMaxForce", this.meleeModule.maxForce);
    this.properties.add("meleeFrequency", this.meleeModule.punchFrequency);
    this.properties.add("meleeReach", this.meleeModule.reach);
    this.properties.add("meleeWidth", this.meleeModule.width);
    this.properties.add("meleeMaxPower", this.meleeModule.maxPower);

    if (this.grappleModule) {
      this.properties.add("grappleReach", this.grappleModule.grappleReach);
      this.properties.add("shoveImpulse", this.grappleModule.shoveImpulse);
      this.properties.add("grappleBreakoutRatio", this.grappleModule.breakoutDistanceRatio);
      this.properties.add("grappleMaxPower", this.grappleModule.maxPower);
    }

    if (determinedRole !== "dummy") {
      this.laserModule = new LaserModule({
        maxPower: 2000.0,
      });
      this.properties.add("laserDamageRate", this.laserModule.damageRate);
      this.properties.add("laserMaxDamageRate", this.laserModule.maxDamageRate);
      this.properties.add("laserThickness", this.laserModule.thickness);
      this.properties.add("laserMaxPower", this.laserModule.maxPower);
      this.properties.add("laserKickbackMultiplier", this.laserModule.kickbackMultiplier);
    }
  }

  public get jumpMaxPower(): number {
    return this.jumpMaxPowerProp.literalValue;
  }
  public set jumpMaxPower(val: number) {
    this.jumpMaxPowerProp.literalValue = val;
  }
  public getJumpMaxPower(registry?: ObjectPropertiesRegistry): number {
    return this.jumpMaxPowerProp.get(registry);
  }

  public get jumpPowerCapacity(): number {
    return this.jumpMaxPowerProp.literalValue;
  }
  public set jumpPowerCapacity(val: number) {
    this.jumpMaxPowerProp.literalValue = val;
  }
  public getJumpPowerCapacity(registry?: ObjectPropertiesRegistry): number {
    return this.jumpMaxPowerProp.get(registry);
  }

  public get consumptionSpeedMultiplier(): number {
    return this.consumeModule ? this.consumeModule.consumptionSpeedMultiplier : 1.0;
  }
  public set consumptionSpeedMultiplier(val: number) {
    if (this.consumeModule) {
      this.consumeModule.consumptionSpeedMultiplier = val;
    }
  }

  /**
   * Attempts to jump using JumpCapability.
   */
  public jump(arena?: Arena, movementInput?: Vector2D): boolean {
    return JumpCapability.executeJump(this, arena, movementInput);
  }

  /**
   * Attempts to execute a projectile vomit burst in the specified or current facing direction.
   */
  public vomit(objects?: GameObject[], arena?: Arena, aimAngleOverride?: number): GameObject | null {
    const glob = VomitCapability.executeVomit(this, objects, arena, aimAngleOverride);
    if (glob) {
      EnergyGrowthCapability.tick(this);
      const expelledEnergy = glob.consumableModule ? glob.consumableModule.getTotalEnergy(glob.properties) : 0;
      this.onVomitExecuted?.(glob, expelledEnergy);
    }
    return glob;
  }

  /**
   * Attempts to execute a burst melee punch attack in the specified or current facing direction.
   */
  public melee(
    arena: Arena,
    potentialTargets: GameObject[],
    dirX?: number,
    dirY?: number,
    options?: MeleeExecuteOptions
  ): MeleeHitResult | null {
    return MeleeCapability.executeMelee(this, arena, potentialTargets, dirX, dirY, options);
  }

  /**
   * Emits a directional radiating Telepunch psychokinetic wave starting in front of the character.
   */
  public telepunch(
    aimDir: { x: number; y: number } | undefined,
    arena: Arena,
    now: number = performance.now(),
    options?: { bypassCooldown?: boolean; isVisualOnly?: boolean }
  ): ActiveTelepunchWave | null {
    return TelepunchCapability.execute(this, aimDir, arena, now, options);
  }

  /**
   * Safely releases any held objects, clears references, and dismounts
   * when this character is removed from the arena.
   */
  public cleanupBeforeRemoval(): void {
    if (this.heldObject) {
      this.heldObject.isHeld = false;
      this.heldObject.heldBy = null;
      this.heldObject = null;
    }
    if (this.grappledTarget) {
      GrappleCapability.releaseGrapple(this);
    }
    if (this.grappledBy) {
      GrappleCapability.releaseGrapple(this.grappledBy);
    }
    if (this.telekineticTarget) {
      TelekinesisCapability.releaseTarget(this);
    }
    this.isTelekineticObjectControl = false;
    this.isTelekineticElevationControl = false;
    this.telekineticFrozenPos = null;
    if (this.telekinesedBy) {
      TelekinesisCapability.releaseTarget(this.telekinesedBy);
    }
    if (this.isHeld && this.heldBy) {
      if (this.heldBy instanceof Character && this.heldBy.heldObject === this) {
        this.heldBy.heldObject = null;
      }
      this.isHeld = false;
      this.heldBy = null;
    }
    this.activeTrajectory = null;
    this.isActivelyWalking = false;
    this.isSprinting = false;
  }

  /**
   * Resets transient locomotion stance, cursor-steer, flight, telekinesis, and combat states
   * when switching prefabs, respawning, removing a player, or resetting the game.
   */
  public resetTransientControlState(): void {
    this._internalLocomotionMode = "walk";
    this.isCursorModeActive = false;
    this.isSteeringCursor = false;
    this.isBraking = false;
    this.isActivelyWalking = false;
    this.isClimbing = false;
    this.isClimbInputHeld = false;
    this.isInFlight = false;
    this.lastThrower = null;
    this.originalThrower = null;
    this.knockbackUntilTime = 0;
    clearHostileImpulse(this);
    this.setSprinting(false);
    this.isFlightAscendHeld = false;
    this.isFlightDescendHeld = false;
    this.hasFlightControlBlock = false;
    (this as any)._flightAutoGroundedOff = false;

    if (this.telekineticTarget) {
      TelekinesisCapability.releaseTarget(this);
    }
    if (this.telekinesedBy) {
      TelekinesisCapability.releaseTarget(this.telekinesedBy);
    }
    this.telekinesedBy = null;
    this.isTelekineticObjectControl = false;
    this.isTelekineticElevationControl = false;
    this.telekineticFrozenPos = null;
    this.telekineticAimPos = null;

    this.isLaserAiming = false;
    this.isLaserFiring = false;
    this.laserAimDir = null;
    (this as any)._lockedLaserAimAngle = null;
    (this as any)._lockedThrowAimAngle = null;
    (this as any)._lockedGunAimAngle = null;
    (this as any)._activeGunAimAngle = null;
    (this as any).isHoldingGunFire = false;
    this.rollStickDirection = null;
    this.showRollTrajectory = false;
    this.isTelepunchRequested = false;
    this.telepunchAimDir = null;
    this.telepunchAimPreview = null;
    if (this.telepunchModule) {
      this.telepunchModule.activeWaves = [];
    }
    this.isVomitAiming = false;
    this.isVomitRequested = false;
    this.isVomitDepositing = false;
    this.vomitDepositTargetCapEnergy = null;
    (this as any)._isAutoBarfActive = false;
    (this as any)._gamepadAutoBarfStandbyLatched = false;
    (this as any)._suppressNormalBarfUntilReleaseCode = null;
    (this as any)._isVomitAutoFillDropActive = false;
    (this as any)._lastAutoBarfGlobId = null;
    (this as any)._wasNormalDepositHeld = false;
    (this as any)._normalDepositPressStartMs = 0;
    (this as any)._hasAutoBarfTargetBeforeNormalPress = false;
    (this as any)._autoBarfTargetEnergyBeforeNormalPress = null;
    this.isAutoBarfPreview = false;
    this.autoBarfPreviewSpec = null;
    (this as any).isTkRawAimLocked = false;
    (this as any)._tkRawAimAwaitingStickRecenter = false;
    (this as any)._wasTkRawAimSession = false;
    this.isPowerThrowCharging = false;
    this.powerThrowChargeStartTime = null;
    this.powerThrowChargeProgress = 0;
    this.powerThrowAimAngle = null;
    this.activeTrajectory = null;
    (this as any)._prevSteerCursorActive = false;
    (this as any)._throwRequiresFreshPress = false;
    this.releaseAllGrabs();

    if (this.walkingModule) {
      this.walkingModule.isBrakingPlanned = false;
      this.walkingModule.wasMovingLastTick = false;
    }
    if (this.flightModule) {
      this.flightModule.isActivelyFlying = false;
      this.flightModule.appliedWaveVx = 0;
      this.flightModule.appliedWaveVy = 0;
      this.flightModule.appliedWaveVz = 0;
      this.flightModule.appliedWaveOffsetZ = 0;
    }
    if (this.locomotionStanceModule) {
      if (
        this.locomotionStanceModule.autoEnteredWalkFromNoEnergy &&
        this.locomotionStanceModule.supportedModes.includes("roll")
      ) {
        this.locomotionStanceModule.setMode("roll");
        this._internalLocomotionMode = "roll";
      }
      this.locomotionStanceModule.isRollDisabledByWalkStance = false;
      this.locomotionStanceModule.isAutoBrakingFromRoll = false;
      this.locomotionStanceModule.autoEnteredWalkFromNoEnergy = false;
      this.locomotionStanceModule.hasAutoWalkedThisDepletion = false;
      this.locomotionStanceModule.awaitMoveReleaseBeforeAutoWalk = false;
    }
  }

  /**
   * Updates character facing direction:
   * Faces in the direction the player is aiming. If not aiming (or no aim function),
   * faces in the direction the player INTENDS to move (movement input), not post-collision velocity.
   */
  public updateFacingDirection(
    isAimingInput: boolean,
    aimTargetPos: Vector2D | null,
    movementInput?: Vector2D,
    hasAuthoredFacingAngle = false,
    visualAltitudeScale = 0.5
  ): void {
    if (this.telekineticTarget) {
      const isTkGunAiming = Boolean(
        !(this as any).isTkRawAimLocked &&
        this.telekineticTarget.gunModule?.enabled &&
        ((this as any).isHoldingTkGunFire || (this as any).isHoldingGunFire || (this as any).isFiringWeapon || this.isTelekineticObjectControl) &&
        !(this.isChargingThrow || this.isHoldingThrowRelease || this.isAimingWallClear || this.isTriggerPullThrowing || this.isPowerThrowCharging)
      );
      const isTkThrowAiming = Boolean(
        !(this as any).isTkRawAimLocked &&
        !isTkGunAiming &&
        (this.isAimingTrajectory ||
          this.isChargingThrow ||
          this.isHoldingThrowRelease ||
          this.isAimingWallClear ||
          this.isTriggerPullThrowing ||
          this.isPowerThrowCharging ||
          this.isTelekineticObjectControl)
      );
      if (isTkGunAiming || isTkThrowAiming) {
        if (hasAuthoredFacingAngle) {
          return;
        }
        if (isTkGunAiming && typeof (this.telekineticTarget as any).facingAngle === "number") {
          this.facingAngle = (this.telekineticTarget as any).facingAngle;
          return;
        }
        if (isTkThrowAiming && this.throwStyleMode === "power" && this.powerThrowAimAngle !== null) {
          this.facingAngle = this.powerThrowAimAngle;
          return;
        }
        if (aimTargetPos) {
          const dx = aimTargetPos.x - this.telekineticTarget.position.x;
          const dy = aimTargetPos.y - (this.telekineticTarget.position.y - (this.telekineticTarget.position.z ?? 0) * visualAltitudeScale);
          if (Math.hypot(dx, dy) > 0.05) {
            this.facingAngle = Math.atan2(dy, dx);
            return;
          }
        }
      }
      if (movementInput && Math.hypot(movementInput.x, movementInput.y) > 0.05) {
        this.lastMovementInputAngle = Math.atan2(movementInput.y, movementInput.x);
        this.facingAngle = this.lastMovementInputAngle;
        return;
      }
      const tkDx = this.telekineticTarget.position.x - this.position.x;
      const tkDy = this.telekineticTarget.position.y - this.position.y;
      if (Math.hypot(tkDx, tkDy) > 0.05) {
        this.facingAngle = Math.atan2(tkDy, tkDx);
        return;
      }
    }

    if (this.hasFlight && !this.isLaserAiming && !this.isLaserFiring && !(this as any).isFiringWeapon && !(this as any).isHoldingGunFire) {
      if (movementInput && Math.hypot(movementInput.x, movementInput.y) > 0.05) {
        this.lastMovementInputAngle = Math.atan2(movementInput.y, movementInput.x);
        this.facingAngle = this.lastMovementInputAngle;
        return;
      }
      if (!this.isRestingOnSurface && Math.hypot(this.velocity.x, this.velocity.y) > 0.15) {
        this.facingAngle = Math.atan2(this.velocity.y, this.velocity.x);
        return;
      }
    }

    if (hasAuthoredFacingAngle || this.isSteeringCursor) return;
    if (this.isLaserAiming || this.isLaserFiring) {
      if (this.laserAimDir && Math.hypot(this.laserAimDir.x, this.laserAimDir.y) > 0.05) {
        this.facingAngle = Math.atan2(this.laserAimDir.y, this.laserAimDir.x);
        return;
      }
      if (this.laserAimTarget) {
        const dx = this.laserAimTarget.x - this.position.x;
        const dy = (this.laserAimTarget.y + (this.position.z ?? 0) * visualAltitudeScale) - this.position.y;
        if (Math.hypot(dx, dy) > 0.05) {
          this.facingAngle = Math.atan2(dy, dx);
          return;
        }
      }
    }

    const shouldFaceCursor = Boolean((this.heldObject || this.grappledTarget) && aimTargetPos && (isAimingInput || this.isAimingTrajectory || this.isChargingShove));

    if (shouldFaceCursor && aimTargetPos) {
      const dx = aimTargetPos.x - this.position.x;
      const dy = aimTargetPos.y - this.position.y;
      if (Math.hypot(dx, dy) > 0.05) {
        this.facingAngle = Math.atan2(dy, dx);
        return;
      }
    }

    if (movementInput) {
      const inputMag = Math.hypot(movementInput.x, movementInput.y);
      if (inputMag > 0.05) {
        this.lastMovementInputAngle = Math.atan2(movementInput.y, movementInput.x);
        this.facingAngle = this.lastMovementInputAngle;
      }
    }
  }

  /**
   * Main character update tick.
   * Orchestrates 1-to-1 capability slices in a fixed deterministic order.
   */
  public updateCharacter(
    dt: number,
    movementInput: Vector2D,
    isAimingInput: boolean,
    aimTargetPos: Vector2D | null,
    arena: Arena,
    isClimbInput = false,
    entities?: GameObject[],
    autoLock = false,
    lockedAimPos: Vector2D | null = null,
    aimLockDelta = 0,
    hasAuthoredFacingAngle = false
  ): void {
    if (this.isDying) {
      this.velocity.x = 0;
      this.velocity.y = 0;
      this.verticalVelocity = 0;
      this.isLaserAiming = false;
      this.isLaserFiring = false;
      this.laserAimDir = null;
      if (this.laserModule) {
        this.laserModule.isAiming = false;
        this.laserModule.isFiring = false;
      }
      if (this.flightModule) {
        this.flightModule.isActivelyFlying = false;
      }
      return;
    }

    if (this.isHeld && this.heldBy) {
      this.isActivelyWalking = false;
      this.isSprinting = false;
      this.velocity.x = 0;
      this.velocity.y = 0;
      this.verticalVelocity = 0;

      // Allow aiming / directional facing while being carried
      if (aimTargetPos && isAimingInput) {
        const dx = aimTargetPos.x - this.position.x;
        const dy = aimTargetPos.y - this.position.y;
        if (Math.hypot(dx, dy) > 0.05) {
          this.facingAngle = Math.atan2(dy, dx);
        }
      } else if (movementInput && Math.hypot(movementInput.x, movementInput.y) > 0.05) {
        this.facingAngle = Math.atan2(movementInput.y, movementInput.x);
      }

      // Start of tick: Reset demand registrations and live power draw on EnergyPool
      if (this.energyPool && this.energyPool.enabled) {
        this.energyPool.beginTick();
      }
      const tkAim = this.telekineticAimPos ?? aimTargetPos;
      TelekinesisCapability.registerDemand(this, tkAim, dt, arena);

      TelekinesisCapability.actuate(this, tkAim, dt, arena);

      // Combat abilities (Laser & Melee punch) while held
      LaserCapability.actuate(this, dt, arena);
      MeleeCapability.actuate(this, arena);

      // Keep active grapple / shove charging functional even while carried
      GrappleCapability.updateGrapple(this, dt, arena);
      if (this.isChargingShove && this.grappledTarget) {
        GrappleCapability.updateShoveTrajectoryPreview(this, arena, aimTargetPos);
      }

      // End of tick: resolve energy pool
      if (this.energyPool && this.energyPool.enabled) {
        this.energyPool.update(dt, this.properties);
      }
      RollMovementCapability.checkAutoReenterRoll(this, dt);

      ThrowCapability.syncHeldObjectTransform(this, arena);

      // If hold was broken by a punch/ability during this frame, integrate recoil movement immediately
      if (!this.isHeld) {
        this.updatePosition(dt, arena);
      }
      return;
    }

    this.movementInput.x = movementInput.x;
    this.movementInput.y = movementInput.y;
    this.isClimbInputHeld = isClimbInput;

    // Start of tick: Reset demand registrations and live power draw on EnergyPool
    if (this.energyPool && this.energyPool.enabled) {
      this.energyPool.beginTick();
    }

    // Phase 1: Pre-register active ability demands for proportional power rationing
    RollMovementCapability.updateAutoWalkStance(this, movementInput, dt);
    const mode = this.locomotionMode;
    let canWalk = false;
    if (mode === "walk") {
      canWalk = LocomotionCapability.registerDemand(this, movementInput);
    } else if (mode === "roll") {
      this.isActivelyWalking = false;
      if (this.locomotionStanceModule) {
        this.locomotionStanceModule.isRollDisabledByWalkStance = false;
        this.locomotionStanceModule.isAutoBrakingFromRoll = false;
      }
      if (this.rollModule && !this.rollModule.enabled) {
        this.rollModule.enabled = true;
      }
      if (this.rollMovementModule) {
        RollMovementCapability.registerDemand(this, movementInput, this.isBraking, this.isSprinting);
      }
    } else {
      this.isActivelyWalking = false;
    }
    HealthRegenCapability.registerDemand(this);
    const canClimb = ClimbingCapability.registerDemand(this, isClimbInput, arena);
    const tkAim = this.telekineticAimPos ?? aimTargetPos;
    TelekinesisCapability.registerDemand(this, tkAim, dt, arena);
    const canFly = FlightCapability.canFly(this);
    const isFlightAscend = this.hasFlightControlBlock ? this.isFlightAscendHeld : (isClimbInput || this.isFlightAscendHeld);
    const isFlightDescend = this.hasFlightControlBlock ? this.isFlightDescendHeld : (this.isFlightDescendHeld || this.isBraking);
    const flightVertIntent = canFly
      ? FlightCapability.getVerticalIntent(this, isFlightAscend, isFlightDescend)
      : 0;
    if (canFly) {
      FlightCapability.registerDemand(this, movementInput, flightVertIntent, dt, arena);
    }

    // Phase 2: Actuate climbing & telekinesis BEFORE flight so equal-and-opposite telekinetic recoil hits
    // char.velocity / char.verticalVelocity first, letting Flight automatically resist it within energy/power limits.
    ClimbingCapability.actuate(this, canClimb, movementInput, isClimbInput, dt, arena);

    TelekinesisCapability.actuate(this, tkAim, dt, arena);

    if (canFly) {
      FlightCapability.actuate(this, movementInput, flightVertIntent, dt, arena);
    } else if (this.flightModule) {
      if (this.flightModule.appliedWaveVz !== 0) {
        this.verticalVelocity -= this.flightModule.appliedWaveVz;
      }
      this.flightModule.isActivelyFlying = false;
      this.flightModule.appliedWaveVx = 0;
      this.flightModule.appliedWaveVy = 0;
      this.flightModule.appliedWaveVz = 0;
      this.flightModule.appliedWaveOffsetZ = 0;
      this.flightModule.oscillationPhase = 0;
    }

    const canJump = !canFly && JumpCapability.canJump(this);
    if (isClimbInput && !this.isClimbing && canJump) {
      this.jump(arena, movementInput);
    }

    const stance = this.locomotionStanceModule;
    const isAutoBrakingFromRoll = Boolean(stance && stance.enabled && stance.isAutoBrakingFromRoll);
    if (mode === "walk") {
      LocomotionCapability.actuate(this, canWalk, movementInput, dt, arena);
      if (!canWalk && stance && !stance.isRollDisabledByWalkStance && this.rollMovementModule) {
        const applyBrake = this.isBraking || isAutoBrakingFromRoll;
        if (isAutoBrakingFromRoll) {
          this.isBraking = true;
        }
        RollMovementCapability.actuate(this, { x: 0, y: 0 }, applyBrake, false, dt, arena);
      } else if (isAutoBrakingFromRoll && canWalk && stance) {
        stance.isAutoBrakingFromRoll = false;
        this.isBraking = false;
      }
    } else if (mode === "roll") {
      this.isActivelyWalking = false;
      if (this.rollMovementModule) {
        RollMovementCapability.actuate(this, movementInput, this.isBraking, this.isSprinting, dt, arena, hasAuthoredFacingAngle);
      }
    } else if (isAutoBrakingFromRoll && stance && this.rollMovementModule && this.rollModule) {
      this.isActivelyWalking = false;
      const speed = Math.hypot(this.velocity.x, this.velocity.y);
      const spin = Math.hypot(
        this.rollModule.angularVelocity.x,
        this.rollModule.angularVelocity.y,
        this.rollModule.angularVelocity.z
      );
      if (spin <= 0.25 && (!this.isRestingOnSurface || speed <= 0.25)) {
        stance.isAutoBrakingFromRoll = false;
        this.isBraking = false;
        this.rollModule.angularVelocity.x = 0;
        this.rollModule.angularVelocity.y = 0;
        this.rollModule.angularVelocity.z = 0;
        this.rollMovementModule.isRolling = false;
        this.rollMovementModule.isBraking = false;
        const freeResistance = this.rollMovementModule.freeRollResistanceProp.get(this.properties);
        if (Math.abs(this.rollModule.rollResistanceProp.get(this.properties) - freeResistance) > 1e-6) {
          this.rollModule.rollResistanceProp.set(freeResistance, this.properties);
        }
        this.properties?.set("rollResistance", freeResistance);
        RollMovementCapability.applyBounceMod(this, this.rollMovementModule.rollBounceProp.get(this.properties));
      } else {
        this.isBraking = true;
        RollMovementCapability.actuate(this, { x: 0, y: 0 }, true, false, dt, arena);
      }
    }

    // Staged Throw Up trajectory & execution BEFORE position integration so recoil kickback integrates immediately
    const isVomitPreviewActive = Boolean(
      this.isVomitAiming &&
      this.vomitModule &&
      this.vomitModule.enabled &&
      (this.isAimingTrajectory || (this as any).isChargingVomit || (this as any).isHoldingVomitRelease || (this as any).isTriggerPullVomiting || (this as any).isAimingVomitWallClear)
    );
    if (isVomitPreviewActive) {
      this.isAiming = true;
      this.aimTarget = aimTargetPos;
      VomitCapability.updateTrajectoryPreview(this, arena, aimTargetPos);
    } else if (this.isVomitAiming) {
      this.activeTrajectory = null;
    }
    if (this.isVomitDepositing && this.vomitModule && this.vomitModule.enabled) {
      VomitCapability.depositIntoMouth(this, dt, this.vomitDepositRateWatts, entities, arena, this.vomitDepositTargetCapEnergy);
    }
    if (this.isVomitRequested && this.vomitModule && this.vomitModule.enabled) {
      this.vomit(entities, arena);
      this.isVomitRequested = false;
      this.isVomitDepositing = false;
      this.vomitDepositTargetCapEnergy = null;
      (this as any)._isAutoBarfActive = false;
      (this as any)._gamepadAutoBarfStandbyLatched = false;
      this.isAutoBarfPreview = false;
      this.autoBarfPreviewSpec = null;
      this.isPowerThrowCharging = false;
      this.powerThrowChargeStartTime = null;
      this.powerThrowChargeProgress = 0;
      this.powerThrowAimAngle = null;
      if (!this.isVomitAiming) {
        this.activeTrajectory = null;
      }
    }

    // Capture pre-touchdown airborne falling state & downward speed for Ground Slam before landing zeroes vz
    SlamCapability.prePhysicsTick(this, arena);

    // Base physics & collisions
    this.updatePosition(dt, arena);

    // Ground Slam shockwave trigger on touchdown
    SlamCapability.actuate(this, arena, entities);

    // Health regeneration & death check
    HealthRegenCapability.actuate(this, dt, arena);

    // Hold-to-jump landing buffer
    if (isClimbInput && !this.isClimbing && canJump) {
      this.jump(arena, movementInput);
    }

    // Combat abilities (Laser, Melee & Telepunch)
    LaserCapability.actuate(this, dt, arena);
    if (!this.isSlamArmed && !this.isSlamHeld && !(this as any)._slamJustExecutedSuppressMelee) {
      MeleeCapability.actuate(this, arena);
    }
    TelepunchCapability.actuate(this, dt, entities ?? arena.entities, arena, this.telepunchBulletManager ?? null, performance.now());

    // Grapple tether & leash physics
    GrappleCapability.updateGrapple(this, dt, arena);

    // Energy pool stamina recovery (runs after all physical abilities and buffers in the tick)
    if (this.energyPool && this.energyPool.enabled) {
      this.energyPool.update(dt, this.properties);
    }
    RollMovementCapability.checkAutoReenterRoll(this, dt);

    if (ZeroEnergyDeathCapability.tick(this, arena)) {
      return;
    }

    // Scale With Energy (updates mass, collider, sprite, and connected module properties from current energy)
    EnergyGrowthCapability.tick(this);

    // Dynamic handoff between Lift and Grapple/Drag as strength/mass scales
    if (this.heldObject && !GrappleCapability.canHold(this, this.heldObject)) {
      this.transitionHeldToGrapple(arena);
    } else if (
      this.grappledTarget &&
      !this.heldObject &&
      !this.grappledTarget.isHeld &&
      !this.wouldCreateHoldCycle(this.grappledTarget) &&
      GrappleCapability.canLift(this, this.grappledTarget)
    ) {
      this.transitionGrappleToHeld(arena);
    }

    // Facing orientation & held object synchronization
    const canAimThrow = Boolean(isAimingInput || this.isAimingTrajectory);
    const targetFacePos = (canAimThrow && lockedAimPos) ? lockedAimPos : aimTargetPos;

    this.updateFacingDirection(
      isAimingInput || this.isVomitAiming,
      targetFacePos,
      movementInput,
      hasAuthoredFacingAngle,
      arena.visualAltitudeScale ?? 0.5
    );
    ThrowCapability.syncHeldObjectTransform(this, arena);

    // Trajectory preview update
    const isLaserModeActive = LaserCapability.isLaserModeActive(this);
    if (isVomitPreviewActive) {
      this.isAiming = true;
      this.aimTarget = aimTargetPos;
      VomitCapability.updateTrajectoryPreview(this, arena, aimTargetPos);
    } else if (this.isChargingShove && this.grappledTarget && !isLaserModeActive) {
      this.isAiming = true;
      this.aimTarget = aimTargetPos;
      GrappleCapability.updateShoveTrajectoryPreview(this, arena, aimTargetPos);
    } else {
      this.autoBarfPreviewSpec = (
        this.isAutoBarfPreview &&
        !this.heldObject &&
        !this.grappledTarget &&
        !this.telekineticTarget
      )
        ? VomitCapability.getAutoBarfPreviewSpec(this, arena)
        : null;
      ThrowCapability.updateTrajectoryPreview(
        this,
        isAimingInput,
        aimTargetPos,
        canAimThrow,
        isLaserModeActive,
        arena,
        entities,
        autoLock,
        lockedAimPos,
        aimLockDelta
      );
    }
  }

  /**
   * Calculates the physical position of an object held in the character's hands.
   * Delegated to ThrowCapability.
   */
  public calculateHeldObjectPosition(arena?: Arena): { x: number; y: number; z: number } {
    return ThrowCapability.calculateHeldObjectPosition(this, arena);
  }

  /**
   * Resets all dynamic properties and module states of the character
   * back to their original/maximum values (such as HP, energy pool, and stamina).
   */
  public resetDynamicValues(): void {
    if (this.healthModule) {
      this.healthModule.reset(this.properties);
    }
    if (this.damageSolverModule) {
      this.damageSolverModule.resetCooldown();
    }

    if (this.energyPool) {
      this.energyPool.reset(this.properties);
    }

    if (this.energyGrowthModule && this.energyGrowthModule.enabled) {
      this.energyGrowthModule.applyStartingScaleToEnergyPool(this);
      EnergyGrowthCapability.tick(this);
    }

    if (this.slamModule) {
      this.slamModule.lastVisualSlamTime = 0;
      this.isSlamArmed = false;
      this.slamPeakDownwardSpeed = 0;
    }
    if (this.telepunchModule) {
      this.telepunchModule.lastVisualTime = -9999;
      this.telepunchModule.activeWaves = [];
    }
    if (this.meleeModule) {
      this.meleeModule.lastVisualPunchTime = 0;
    }
    if (this.flightModule) {
      this.flightModule.lastVisualDashTime = 0;
    }
  }

  /**
   * Releases all outgoing and incoming grabs (heldObject, grappledTarget, telekineticTarget,
   * heldBy, grappledBy, telekinesedBy) and clears item-use state. Used on death, prefab switch, and respawn.
   */
  public releaseAllGrabs(arena?: Arena): void {
    if (this.heldObject) {
      const held = this.heldObject;
      const dropPos = arena
        ? this.calculateHeldObjectPosition(arena)
        : { x: this.position.x, y: this.position.y, z: this.position.z };
      held.position.x = dropPos.x;
      held.position.y = dropPos.y;
      held.position.z = dropPos.z;
      held.velocity.x = 0;
      held.velocity.y = 0;
      held.verticalVelocity = 0;
      held.wakeUp();
      held.isHeld = false;
      held.heldBy = null;
      if (held.isCharacter && held.position.z > 0.5) {
        recordHostileImpulse(held, getCanonicalEntityId(this));
      }
      this.heldObject = null;
    }
    if (this.grappledTarget) {
      GrappleCapability.releaseGrapple(this);
    }
    if (this.telekineticTarget) {
      TelekinesisCapability.releaseTarget(this);
    }
    if (this.isHeld || this.heldBy) {
      if (this.heldBy instanceof Character && this.heldBy.heldObject === this) {
        this.heldBy.heldObject = null;
      }
      this.isHeld = false;
      this.heldBy = null;
    }
    if (this.grappledBy) {
      GrappleCapability.releaseGrapple(this.grappledBy);
      this.grappledBy = null;
    }
    if (this.telekinesedBy) {
      TelekinesisCapability.releaseTarget(this.telekinesedBy);
      this.telekinesedBy = null;
    }
    this.isUsingItem = false;
    this.eatRateWatts = 0;
    this.activeTrajectory = null;
    (this as any)._pendingConsumeAfterGrab = false;
    (this as any)._pendingConsumeTargetId = null;
    (this as any)._isConsumeToggledOn = false;
    (this as any)._toggledConsumeItemId = null;
    (this as any)._consumePressDownTime = null;
    (this as any)._consumePressStartedWhileEating = false;
    (this as any)._consumePressPromotedToHold = false;
    (this as any)._consumeHoldSessionActive = false;
    (this as any)._consumePressTriggeredGrab = false;
    (this as any)._consumePressStartedWithFoodInHand = false;
    (this as any)._consumePressInitialItemId = null;
    (this as any)._consumePressHadPreviousItem = false;
    (this as any)._consumePendingGrabSentAt = 0;
  }

  /**
   * Primary entry point for dying and respawning.
   */
  public dieAndRespawn(
    _arena?: Arena,
    explicitPos?: { x: number; y: number; z?: number },
    modalDelayMs: number = 1200
  ): void {
    if (this.isDying) return;

    this.releaseAllGrabs(_arena);
    this.resetTransientControlState();
    this.isLaserAiming = false;
    this.isLaserFiring = false;
    this.laserAimDir = null;
    (this as any)._lockedLaserAimAngle = null;
    (this as any)._lockedThrowAimAngle = null;
    (this as any)._lockedGunAimAngle = null;
    (this as any)._activeGunAimAngle = null;
    (this as any).isHoldingGunFire = false;
    this.autoBarfTargetEnergy = null;
    (this as any)._wasNormalDepositHeld = false;
    (this as any)._normalDepositPressStartMs = 0;
    (this as any)._hasAutoBarfTargetBeforeNormalPress = false;
    (this as any)._autoBarfTargetEnergyBeforeNormalPress = null;
    this.vomitDepositTargetCapEnergy = null;
    (this as any)._isAutoBarfActive = false;
    (this as any)._gamepadAutoBarfStandbyLatched = false;
    this.isAutoBarfPreview = false;
    this.autoBarfPreviewSpec = null;
    (this as any).isTkRawAimLocked = false;
    (this as any)._tkRawAimAwaitingStickRecenter = false;
    (this as any)._wasTkRawAimSession = false;
    this.rollStickDirection = null;
    this.showRollTrajectory = false;
    if (this.laserModule) {
      this.laserModule.isAiming = false;
      this.laserModule.isFiring = false;
    }
    if (this.flightModule) {
      this.flightModule.isActivelyFlying = false;
      this.flightModule.isAimingDash = false;
      this.flightModule.isDashBallistic = false;
    }
    this.activeDashPreview = null;
    this.telepunchAimPreview = null;
    this.rollTriggerGauge = null;
    this.rollSteerDirection = null;
    this.rollStickDirection = null;
    this.showRollTrajectory = false;
    this.hasDiedAwaitingNewPickup = true;
    this.velocity = { x: 0, y: 0 };
    this.verticalVelocity = 0;
    this.isInFlight = false;
    this.lastThrower = null;
    this.originalThrower = null;
    this.knockbackUntilTime = 0;
    clearHostileImpulse(this);

    const isDummyChar = this.isDummy || this.controllerType === "none";
    const isServerChar = Boolean((this as any).isServerEntity);
    const isRemoteChar =
      !isDummyChar &&
      (this.role === "remote_player" ||
        Boolean((this as any).isRemotePlayer) ||
        this.controllerType === "remote");

    // Authoritative server player characters stay dead (hidden & non-colliding) until the player
    // chooses their next creature and sends switch_character. Only pre-select spawn for the event.
    if (isServerChar && !isDummyChar) {
      this.isDying = true;
      (this as any).isAwaitingCharacterSelect = true;
      (this as any).isAwaitingRespawn = true;
      (this as any).awaitingSpawnConfirmation = true;
      (this as any).isRespawnLocked = true;
      (this as any).authoritativeSpawnPos = null;
      (this as any).spawnEpoch = ((this as any).spawnEpoch || 1) + 1;
      if (this.healthModule) {
        this.healthModule.currentHpProp.set(0, this.properties);
      }
      const picked = explicitPos ?? HealthModule.getRandomSpawnPosition({
        excludeNearPos: { x: this.position.x, y: this.position.y },
        existingEntities: _arena
          ? ((_arena as any).entities || []).filter((e: any) => e !== this && !e.isDying)
          : undefined,
      });
      const chosenSpawn = { x: picked.x, y: picked.y, z: picked.z ?? 0 };
      if (this.healthModule?.onDeathRespawn) {
        this.healthModule.onDeathRespawn(this, chosenSpawn);
      }
      return;
    }

    // Remote players on clients also stay dead until their owning player picks and spawns their next creature.
    if (isRemoteChar) {
      this.isDying = true;
      (this as any).isAwaitingRespawn = true;
      if (this.healthModule) {
        this.healthModule.currentHpProp.set(0, this.properties);
      }
      return;
    }

    // Active local players stay hidden/disabled on death until they select their next character in the modal.
    const isLocalControlled = !isDummyChar && this.controllerType === "local";
    if (isLocalControlled) {
      this.isDying = true;
      (this as any).isAwaitingCharacterSelect = true;
      (this as any).isAwaitingRespawn = true;
      (this as any).awaitingServerSpawnConfirm = true;
      if (!(this as any)._isInOnlineMode && typeof window !== "undefined") {
        const killerId = this.healthModule?.lethalAttackerId ?? null;
        window.dispatchEvent(
          new CustomEvent("local-character-death", {
            detail: { victim: this, killerId },
          })
        );
        this.healthModule?.clearAttackerState();
      }
      if (this.healthModule) {
        this.healthModule.currentHpProp.set(0, this.properties);
      }
      if (typeof window === "undefined") {
        // Headless test environment: keep dead until explicit respawn selection is invoked
        return;
      }
      const persistentColor = this.playerColor || this.color;
      const persistentName = this.name;
      const persistentHasCustomName = this.hasCustomName;
      const openSelectModal = async () => {
        try {
          const { CharacterSelectModal } = await import("../ui/CharacterSelectModal.js");
          const { prefabManager } = await import("../engine/prefab/PrefabManager.js");
          const { applyCharacterConfig, serializeCharacter } = await import("../config/WorldConfig.js");

          CharacterSelectModal.getInstance().open({
            playerNumber: this.playerNumber,
            playerId: this.playerId,
            initialPrefabId: this.prefabId ?? undefined,
            onSelect: (chosenPrefabId: string) => {
              this.resetTransientControlState();
              const prefab = prefabManager.get(chosenPrefabId);
              if (prefab && prefab.archetype instanceof Character) {
                const config = serializeCharacter(prefab.archetype, { skipControlSchema: true });
                applyCharacterConfig(this, config);
                this.prefabId = chosenPrefabId;
                const schemaToApply = prefab.controlSchema || prefab.archetype.controlSchema;
                if (schemaToApply) {
                  this.controlSchema = JSON.parse(JSON.stringify(schemaToApply));
                }
              }
              if (persistentColor) {
                this.color = persistentColor;
                this.playerColor = persistentColor;
              }
              this.name = persistentHasCustomName && persistentName ? persistentName : `Player ${this.playerNumber || 1}`;
              this.hasCustomName = persistentHasCustomName;

              if ((this as any)._isInOnlineMode) {
                // Online mode: keep local position authority revoked until the server confirms spawnPos & spawnEpoch.
                this.isDying = true;
                (this as any).isAwaitingCharacterSelect = false;
                (this as any).isAwaitingRespawn = true;
                (this as any).awaitingServerSpawnConfirm = true;
                (this as any)._respawnChosenAtMs = performance.now();
                this.velocity.x = 0;
                this.velocity.y = 0;
                if (this.hasVerticalVelocity) this.verticalVelocity = 0;
                this.onRespawnPrefabSelected?.(chosenPrefabId);
              } else {
                this.isDying = false;
                (this as any).isAwaitingCharacterSelect = false;
                (this as any).awaitingServerSpawnConfirm = false;
                (this as any)._respawnChosenAtMs = performance.now();
                this.performRespawn(_arena, explicitPos);
                this.onRespawnPrefabSelected?.(chosenPrefabId, {
                  x: this.position.x,
                  y: this.position.y,
                  z: this.position.z,
                });
              }
            },
          });
        } catch {
          if (persistentColor) {
            this.color = persistentColor;
            this.playerColor = persistentColor;
          }
          if ((this as any)._isInOnlineMode) {
            this.isDying = true;
            (this as any).isAwaitingCharacterSelect = false;
            (this as any).isAwaitingRespawn = true;
            (this as any).awaitingServerSpawnConfirm = true;
            (this as any)._respawnChosenAtMs = performance.now();
            this.onRespawnPrefabSelected?.(this.prefabId || "prefab_player");
          } else {
            this.isDying = false;
            (this as any).isAwaitingCharacterSelect = false;
            (this as any).awaitingServerSpawnConfirm = false;
            (this as any)._respawnChosenAtMs = performance.now();
            this.performRespawn(_arena, explicitPos);
          }
        }
      };
      if (modalDelayMs <= 0) {
        void openSelectModal();
      } else {
        setTimeout(openSelectModal, modalDelayMs);
      }
      return;
    }

    this.performRespawn(_arena, explicitPos);
  }

  private performRespawn(_arena?: Arena, explicitPos?: { x: number; y: number; z?: number }): void {
    this.releaseAllGrabs(_arena);
    this.isDying = false;
    (this as any).isAwaitingCharacterSelect = false;
    this.hasDiedAwaitingNewPickup = true;
    (this as any)._justRespawnedSuppressGrab = true;
    if (this.playerColor) {
      this.color = this.playerColor;
    } else if (this.color) {
      this.playerColor = this.color;
    }
    this.isClimbing = false;
    this.standingWall = null;
    if (this.wallEdgeAssistModule) {
      this.wallEdgeAssistModule.isAssistClampArmed = false;
      this.wallEdgeAssistModule.hasMovedOntoWall = false;
    }

    this.velocity = { x: 0, y: 0 };
    this.verticalVelocity = 0;
    this.isInFlight = false;
    this.lastThrower = null;
    this.originalThrower = null;
    this.knockbackUntilTime = 0;
    clearHostileImpulse(this);

    const picked = explicitPos ?? HealthModule.getRandomSpawnPosition({
      excludeNearPos: { x: this.position.x, y: this.position.y },
      existingEntities: _arena
        ? ((_arena as any).entities || []).filter((e: any) => e !== this && !e.isDying)
        : undefined,
    });
    const chosenSpawn = { x: picked.x, y: picked.y, z: picked.z ?? 0 };

    this.position.x = chosenSpawn.x;
    this.position.y = chosenSpawn.y;
    this.position.z = chosenSpawn.z;
    this.supportingSurfaceHeight = 0;
    (this as any).isRespawnLocked = true;
    (this as any).authoritativeRespawnPos = { ...chosenSpawn };
    (this as any).isAwaitingRespawn = false;

    this.resetDynamicValues();

    if (this.healthModule?.onDeathRespawn) {
      this.healthModule.onDeathRespawn(this, chosenSpawn);
    }

    if (!(this as any)._isInOnlineMode && this.controllerType === "local" && typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("local-character-respawn", {
          detail: { character: this },
        })
      );
    }
  }
}
