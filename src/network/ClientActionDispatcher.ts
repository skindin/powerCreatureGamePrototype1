import type { ReliableActionCommand } from "../engine/physics/StateHistoryBuffer.js";

export interface NetworkRollLaunchState {
  qx: number;
  qy: number;
  qz: number;
  qw: number;
  angX: number;
  angY: number;
  angZ: number;
  lastContactRadius?: number;
}

/**
 * Isolated Client Action Dispatcher (Tier 2 Protected)
 *
 * Centralizes construction and dispatch of high-priority ReliableActionCommand
 * packets (`pickup`, `drop`, `throw`, `punch`) so local gameplay/UI branches in
 * PlayerManager cannot corrupt or skip network action payloads.
 */
export class ClientActionDispatcher {
  private static actionSeq = 0;

  public static nextSeq(): number {
    return ++this.actionSeq;
  }

  public static dispatchDrop(
    onDispatch: ((action: ReliableActionCommand) => void) | undefined,
    isReplay: boolean,
    actPlayerId: string,
    tick: number,
    targetObjectId: string,
    dropPos?: { x: number; y: number; z: number },
    dropVel?: { vx: number; vy: number; vz: number },
    rollState?: NetworkRollLaunchState,
    barfBallEnergy?: number
  ): void {
    if (isReplay || !onDispatch) return;
    const action: ReliableActionCommand = {
      actionId: `act-${actPlayerId}-drop-${this.nextSeq()}-${Date.now()}`,
      type: "drop",
      tick,
      timestamp: performance.now(),
      playerId: actPlayerId,
      targetObjectId,
      ...(dropPos
        ? {
            dropX: dropPos.x,
            dropY: dropPos.y,
            dropZ: dropPos.z,
          }
        : {}),
      ...(dropVel
        ? {
            dropVx: dropVel.vx,
            dropVy: dropVel.vy,
            dropVz: dropVel.vz,
          }
        : {}),
      ...(rollState ? { ...rollState } : {}),
      ...(typeof barfBallEnergy === "number" && Number.isFinite(barfBallEnergy) && barfBallEnergy > 0
        ? { barfBallEnergy }
        : {}),
    } as any;
    onDispatch(action);
  }

  public static dispatchThrow(
    onDispatch: ((action: ReliableActionCommand) => void) | undefined,
    isReplay: boolean,
    actPlayerId: string,
    tick: number,
    targetObjectId: string,
    aimX: number,
    aimY: number,
    isLockHeld: boolean,
    launchVel?: { vx: number; vy: number; vz: number },
    launchPos?: { x: number; y: number; z: number },
    rollState?: NetworkRollLaunchState,
    barfBallEnergy?: number
  ): void {
    if (isReplay || !onDispatch) return;
    const action: ReliableActionCommand = {
      actionId: `act-${actPlayerId}-throw-${this.nextSeq()}-${Date.now()}`,
      type: "throw",
      tick,
      timestamp: performance.now(),
      playerId: actPlayerId,
      targetObjectId,
      aimX,
      aimY,
      isLockHeld,
      ...(launchVel
        ? {
            launchVx: launchVel.vx,
            launchVy: launchVel.vy,
            launchVz: launchVel.vz,
          }
        : {}),
      ...(launchPos
        ? {
            launchStartX: launchPos.x,
            launchStartY: launchPos.y,
            launchStartZ: launchPos.z,
          }
        : {}),
      ...(rollState ? { ...rollState } : {}),
      ...(typeof barfBallEnergy === "number" && Number.isFinite(barfBallEnergy) && barfBallEnergy > 0
        ? { barfBallEnergy }
        : {}),
    } as any;
    onDispatch(action);
  }

  public static dispatchPunch(
    onDispatch: ((action: ReliableActionCommand) => void) | undefined,
    isReplay: boolean,
    actPlayerId: string,
    tick: number,
    aimX: number,
    aimY: number,
    dir?: { x: number; y: number },
    originPos?: { x: number; y: number },
    hitTargetIds?: string[]
  ): void {
    if (isReplay || !onDispatch) return;
    const action: ReliableActionCommand = {
      actionId: `act-${actPlayerId}-punch-${this.nextSeq()}-${Date.now()}`,
      type: "punch" as any,
      tick,
      timestamp: performance.now(),
      playerId: actPlayerId,
      aimX,
      aimY,
      ...(dir ? { dirX: dir.x, dirY: dir.y } : {}),
      ...(originPos ? { originX: originPos.x, originY: originPos.y } : {}),
      ...(hitTargetIds && hitTargetIds.length > 0 ? { hitTargetIds } : {}),
    } as any;
    onDispatch(action);
  }

  public static dispatchTelepunch(
    onDispatch: ((action: ReliableActionCommand) => void) | undefined,
    isReplay: boolean,
    actPlayerId: string,
    tick: number,
    aimX: number,
    aimY: number,
    dir?: { x: number; y: number },
    originPos?: { x: number; y: number; z?: number }
  ): void {
    if (isReplay || !onDispatch) return;
    const action: ReliableActionCommand = {
      actionId: `act-${actPlayerId}-telepunch-${this.nextSeq()}-${Date.now()}`,
      type: "telepunch" as any,
      tick,
      timestamp: performance.now(),
      playerId: actPlayerId,
      aimX,
      aimY,
      ...(dir ? { dirX: dir.x, dirY: dir.y } : {}),
      ...(originPos ? { originX: originPos.x, originY: originPos.y, originZ: originPos.z ?? 0 } : {}),
    } as any;
    onDispatch(action);
  }

  public static dispatchSlam(
    onDispatch: ((action: ReliableActionCommand) => void) | undefined,
    isReplay: boolean,
    actPlayerId: string,
    tick: number,
    originPos: { x: number; y: number; z: number },
    impactSpeed: number
  ): void {
    if (isReplay || !onDispatch) return;
    const action: ReliableActionCommand = {
      actionId: `act-${actPlayerId}-slam-${this.nextSeq()}-${Date.now()}`,
      type: "slam" as any,
      tick,
      timestamp: performance.now(),
      playerId: actPlayerId,
      originX: originPos.x,
      originY: originPos.y,
      originZ: originPos.z,
      impactSpeed,
    } as any;
    onDispatch(action);
  }

  public static dispatchSelfThrow(
    onDispatch: ((action: ReliableActionCommand) => void) | undefined,
    isReplay: boolean,
    actPlayerId: string,
    tick: number,
    originPos: { x: number; y: number; z: number },
    dir: { x: number; y: number },
    magnitude: number = 1.0
  ): void {
    if (isReplay || !onDispatch) return;
    const action: ReliableActionCommand = {
      actionId: `act-${actPlayerId}-self_throw-${this.nextSeq()}-${Date.now()}`,
      type: "self_throw" as any,
      tick,
      timestamp: performance.now(),
      playerId: actPlayerId,
      originX: originPos.x,
      originY: originPos.y,
      originZ: originPos.z,
      dirX: dir.x,
      dirY: dir.y,
      magnitude: Math.max(0.1, Math.min(1.0, magnitude)),
    } as any;
    onDispatch(action);
  }

  public static dispatchPickup(
    onDispatch: ((action: ReliableActionCommand) => void) | undefined,
    isReplay: boolean,
    actPlayerId: string,
    tick: number,
    targetObjectId: string
  ): void {
    if (isReplay || !onDispatch) return;
    const action: ReliableActionCommand = {
      actionId: `act-${actPlayerId}-pickup-${this.nextSeq()}-${Date.now()}`,
      type: "pickup",
      tick,
      timestamp: performance.now(),
      playerId: actPlayerId,
      targetObjectId,
    };
    onDispatch(action);
  }

  public static dispatchGrappleConnect(
    onDispatch: ((action: ReliableActionCommand) => void) | undefined,
    isReplay: boolean,
    actPlayerId: string,
    tick: number,
    targetObjectId: string
  ): void {
    if (isReplay || !onDispatch || !targetObjectId) return;
    const action: ReliableActionCommand = {
      actionId: `act-${actPlayerId}-grapple_connect-${this.nextSeq()}-${Date.now()}`,
      type: "grapple_connect" as any,
      tick,
      timestamp: performance.now(),
      playerId: actPlayerId,
      targetObjectId,
    };
    onDispatch(action);
  }

  public static dispatchGrappleRelease(
    onDispatch: ((action: ReliableActionCommand) => void) | undefined,
    isReplay: boolean,
    actPlayerId: string,
    tick: number,
    targetObjectId?: string | null,
    dropPos?: { x: number; y: number; z: number },
    dropVel?: { vx: number; vy: number; vz: number },
    rollState?: NetworkRollLaunchState,
    barfBallEnergy?: number
  ): void {
    if (isReplay || !onDispatch) return;
    const action: ReliableActionCommand = {
      actionId: `act-${actPlayerId}-grapple_release-${this.nextSeq()}-${Date.now()}`,
      type: "grapple_release" as any,
      tick,
      timestamp: performance.now(),
      playerId: actPlayerId,
      targetObjectId: targetObjectId ?? null,
      ...(dropPos
        ? {
            dropX: dropPos.x,
            dropY: dropPos.y,
            dropZ: dropPos.z,
          }
        : {}),
      ...(dropVel
        ? {
            dropVx: dropVel.vx,
            dropVy: dropVel.vy,
            dropVz: dropVel.vz,
          }
        : {}),
      ...(rollState ? { ...rollState } : {}),
      ...(typeof barfBallEnergy === "number" && Number.isFinite(barfBallEnergy) && barfBallEnergy > 0
        ? { barfBallEnergy }
        : {}),
    } as any;
    onDispatch(action);
  }

  public static dispatchShove(
    onDispatch: ((action: ReliableActionCommand) => void) | undefined,
    isReplay: boolean,
    actPlayerId: string,
    tick: number,
    targetObjectId: string,
    shoveAngle: number,
    chargeProgress: number,
    launchVel?: { vx: number; vy: number; vz: number },
    launchPos?: { x: number; y: number; z: number },
    rollState?: NetworkRollLaunchState,
    barfBallEnergy?: number
  ): void {
    if (isReplay || !onDispatch) return;
    const action: ReliableActionCommand = {
      actionId: `act-${actPlayerId}-shove-${this.nextSeq()}-${Date.now()}`,
      type: "shove" as any,
      tick,
      timestamp: performance.now(),
      playerId: actPlayerId,
      targetObjectId,
      shoveAngle,
      chargeProgress,
      shoveCharge: chargeProgress,
      ...(launchVel
        ? {
            launchVx: launchVel.vx,
            launchVy: launchVel.vy,
            launchVz: launchVel.vz,
          }
        : {}),
      ...(launchPos
        ? {
            launchStartX: launchPos.x,
            launchStartY: launchPos.y,
            launchStartZ: launchPos.z,
          }
        : {}),
      ...(rollState ? { ...rollState } : {}),
      ...(typeof barfBallEnergy === "number" && Number.isFinite(barfBallEnergy) && barfBallEnergy > 0
        ? { barfBallEnergy }
        : {}),
    } as any;
    onDispatch(action);
  }

  public static dispatchTkRelease(
    onDispatch: ((action: ReliableActionCommand) => void) | undefined,
    isReplay: boolean,
    actPlayerId: string,
    tick: number,
    targetObjectId?: string | null,
    dropPos?: { x: number; y: number; z: number },
    dropVel?: { vx: number; vy: number; vz: number },
    rollState?: NetworkRollLaunchState
  ): void {
    if (isReplay || !onDispatch) return;
    const action: ReliableActionCommand = {
      actionId: `act-${actPlayerId}-tk_release-${this.nextSeq()}-${Date.now()}`,
      type: "tk_release" as any,
      tick,
      timestamp: performance.now(),
      playerId: actPlayerId,
      targetObjectId: targetObjectId ?? null,
      ...(dropPos
        ? {
            dropX: dropPos.x,
            dropY: dropPos.y,
            dropZ: dropPos.z,
          }
        : {}),
      ...(dropVel
        ? {
            dropVx: dropVel.vx,
            dropVy: dropVel.vy,
            dropVz: dropVel.vz,
          }
        : {}),
      ...(rollState ? { ...rollState } : {}),
    } as any;
    onDispatch(action);
  }

  public static dispatchTkFling(
    onDispatch: ((action: ReliableActionCommand) => void) | undefined,
    isReplay: boolean,
    actPlayerId: string,
    tick: number,
    targetObjectId: string,
    aimX: number,
    aimY: number,
    powerScale: number,
    launchVel?: { vx: number; vy: number; vz: number },
    launchPos?: { x: number; y: number; z: number },
    rollState?: NetworkRollLaunchState
  ): void {
    if (isReplay || !onDispatch) return;
    const action: ReliableActionCommand = {
      actionId: `act-${actPlayerId}-tk_fling-${this.nextSeq()}-${Date.now()}`,
      type: "tk_fling" as any,
      tick,
      timestamp: performance.now(),
      playerId: actPlayerId,
      targetObjectId,
      aimX,
      aimY,
      powerScale,
      tkPowerScale: powerScale,
      ...(launchVel
        ? {
            launchVx: launchVel.vx,
            launchVy: launchVel.vy,
            launchVz: launchVel.vz,
          }
        : {}),
      ...(launchPos
        ? {
            launchStartX: launchPos.x,
            launchStartY: launchPos.y,
            launchStartZ: launchPos.z,
          }
        : {}),
      ...(rollState ? { ...rollState } : {}),
    } as any;
    onDispatch(action);
  }

  public static dispatchVomit(
    onDispatch: ((action: ReliableActionCommand) => void) | undefined,
    isReplay: boolean,
    actPlayerId: string,
    tick: number,
    globData: {
      globId: string;
      spawnX: number;
      spawnY: number;
      spawnZ: number;
      vx: number;
      vy: number;
      vz: number;
      expelledEnergy: number;
      globRadius: number;
      globMass: number;
      color: string;
      tag: string;
      consumeRateWatts: number;
    }
  ): void {
    if (isReplay || !onDispatch) return;
    const action: ReliableActionCommand = {
      actionId: `act-${actPlayerId}-vomit-${this.nextSeq()}-${Date.now()}`,
      type: "vomit" as any,
      tick,
      timestamp: performance.now(),
      playerId: actPlayerId,
      ...globData,
    } as any;
    onDispatch(action);
  }

  public static dispatchVomitDeposit(
    onDispatch: ((action: ReliableActionCommand) => void) | undefined,
    isReplay: boolean,
    actPlayerId: string,
    tick: number,
    depositData: {
      globId: string;
      rateWatts: number;
      initialEnergy: number;
      targetCapEnergy?: number | null;
    }
  ): void {
    if (isReplay || !onDispatch) return;
    const action: ReliableActionCommand = {
      actionId: `act-${actPlayerId}-vomit-deposit-${this.nextSeq()}-${Date.now()}`,
      type: "vomit_deposit" as any,
      tick,
      timestamp: performance.now(),
      playerId: actPlayerId,
      ...depositData,
    } as any;
    onDispatch(action);
  }

  public static dispatchFireBullet(
    onDispatch: ((action: ReliableActionCommand) => void) | undefined,
    isReplay: boolean,
    actPlayerId: string,
    tick: number,
    shotData: {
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
    }
  ): void {
    if (isReplay || !onDispatch) return;
    const action: ReliableActionCommand = {
      actionId: `act-${actPlayerId}-fire_bullet-${this.nextSeq()}-${Date.now()}`,
      type: "fire_bullet" as any,
      tick,
      timestamp: performance.now(),
      playerId: actPlayerId,
      targetObjectId: shotData.gunObjectId,
      aimX: shotData.aimX,
      aimY: shotData.aimY,
      bulletId: shotData.bulletId,
      gunObjectId: shotData.gunObjectId,
      x: shotData.x,
      y: shotData.y,
      z: shotData.z,
      vx: shotData.vx,
      vy: shotData.vy,
      vz: shotData.vz,
      gunFacingAngle: shotData.gunFacingAngle,
    } as any;
    onDispatch(action);
  }

  public static dispatchZeroEnergyDeath(
    onDispatch: ((action: ReliableActionCommand) => void) | undefined,
    isReplay: boolean,
    actPlayerId: string,
    tick: number
  ): void {
    if (isReplay || !onDispatch) return;
    const action: ReliableActionCommand = {
      actionId: `act-${actPlayerId}-zero_energy_death-${this.nextSeq()}-${Date.now()}`,
      type: "zero_energy_death" as any,
      tick,
      timestamp: performance.now(),
      playerId: actPlayerId,
    };
    onDispatch(action);
  }
}
