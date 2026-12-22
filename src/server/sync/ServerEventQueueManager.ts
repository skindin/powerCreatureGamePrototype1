/**
 * ServerEventQueueManager.ts
 *
 * Extracted from ServerGameSimulation.ts:
 * Manages authoritative reliable event queues & client ACK tracking:
 * - Contested grab arbitration events (pendingContestedEvents)
 * - Death & respawn events (pendingDeathRespawnEvents)
 * - Object deletion events (pendingObjectDeletionEvents & deletedObjectIds)
 */

import type { ServerGameSimulation } from "../ServerGameSimulation.js";
import { Character } from "../../character/Character.js";
import type { GameObject } from "../../engine/GameObject.js";
import type { PlayerInputPacket } from "../../engine/physics/StateHistoryBuffer.js";
import type { DeathRespawnEvent, ObjectDeletionEvent, GrappleStateEvent } from "../../network/RelayClient.js";
import { ContestedGrabArbiter, ContestedGrabResult } from "../ContestedGrabArbiter.js";
import { GrabIntentArbiter } from "../../character/capabilities/GrabIntentArbiter.js";
import { TelekinesisCapability } from "../../character/capabilities/TelekinesisCapability.js";

export class ServerEventQueueManager {
  /**
   * Resolves contested grabs when multiple characters attempt to grab the same object on this tick (Phase 4.3).
   * Keeps active unacknowledged events in pendingContestedEvents until all involved clients acknowledge them.
   */
  public static arbitrateContestedGrabs(
    sim: ServerGameSimulation,
    grabRequests: { char: Character; target: GameObject; pkt: PlayerInputPacket }[]
  ): void {
    grabRequests = grabRequests.filter(
      (r) =>
        !r.char.isDying &&
        !r.char.heldObject &&
        !r.char.grappledTarget &&
        !r.char.telekineticTarget &&
        (!r.target.isHeld || r.target.heldBy === r.char) &&
        (!(r.target as any).grappledBy || (r.target as any).grappledBy === r.char) &&
        (!(r.target as any).telekinesedBy || (r.target as any).telekinesedBy === r.char)
    );
    if (grabRequests.length === 0) return;

    const emptyHandedChars = new Set<Character>(
      grabRequests
        .filter((r) => !r.char.heldObject && !r.char.grappledTarget && !r.char.telekineticTarget)
        .map((r) => r.char)
    );
    const savedTargetState = new Map<GameObject, { x: number; y: number; z: number; vx: number; vy: number; vz: number }>();
    const savedCharVel = new Map<Character, { vx: number; vy: number; vz: number }>();
    for (const r of grabRequests) {
      if (!savedTargetState.has(r.target)) {
        savedTargetState.set(r.target, {
          x: r.target.position.x,
          y: r.target.position.y,
          z: r.target.position.z,
          vx: r.target.velocity.x,
          vy: r.target.velocity.y,
          vz: (r.target as any).hasVerticalVelocity ? r.target.verticalVelocity : 0,
        });
      }
      if (!savedCharVel.has(r.char)) {
        savedCharVel.set(r.char, {
          vx: r.char.velocity.x,
          vy: r.char.velocity.y,
          vz: r.char.hasVerticalVelocity ? r.char.verticalVelocity : 0,
        });
      }
    }
    const resolveNetId = (ent: GameObject): string =>
      ent instanceof Character
        ? (ent.playerId || (ent as any).serverCharId || ent.id)
        : ent.id;

    const results = ContestedGrabArbiter.arbitrate(grabRequests, sim.currentTick, sim.contestedGrabEvents, sim.arena, sim.objects);
    const contestedWinners = new Set<string>(results.map((r) => r.winnerPlayerId));

    const reArbitrateGrab = (char: Character, item: GameObject): "pickup" | "grapple" | "telekinesis" | "none" => {
      char.heldObject = null;
      item.isHeld = false;
      item.heldBy = null;
      const savedT = savedTargetState.get(item);
      if (savedT) {
        item.position.x = savedT.x;
        item.position.y = savedT.y;
        item.position.z = savedT.z;
        item.velocity.x = savedT.vx;
        item.velocity.y = savedT.vy;
        if ((item as any).hasVerticalVelocity) {
          item.verticalVelocity = savedT.vz;
        }
      }
      const savedCV = savedCharVel.get(char);
      if (savedCV) {
        char.velocity.x = savedCV.vx;
        char.velocity.y = savedCV.vy;
        if (char.hasVerticalVelocity) {
          char.verticalVelocity = savedCV.vz;
        }
      }
      const intentRes = GrabIntentArbiter.executeGrab(char, item, sim.arena.wallHeight);
      if (intentRes.success && intentRes.mode !== "none") {
        return intentRes.mode;
      }
      // 1.45x network latency reach fallback (using continuous swept 3D closest approach)
      const approach = GrabIntentArbiter.computeSweptGrabApproach(char, item, sim.arena.wallHeight);
      const dist3D = approach.minDist3D;
      const basePickupR = char.pickupModule?.enabled ? char.pickupModule.pickupReachProp.get(char.properties) : 0;
      const baseGrappleR = char.grappleModule?.enabled ? char.grappleModule.getGrappleReach(char.properties) : 0;
      const pickupR = basePickupR * 1.45;
      const grappleR = baseGrappleR * 1.45;
      const tkR = char.telekinesisModule?.enabled ? char.telekinesisModule.getTelekinesisReach(char.properties) * 1.45 : 0;

      if (
        char.pickupModule?.enabled &&
        GrabIntentArbiter.canLift(char, item) &&
        char.pickupModule.isWithinRelativeVelocity(char, item) &&
        dist3D <= pickupR
      ) {
        char.pickupModule.pickup(char, item);
        if ((char.heldObject as GameObject | null) === item) {
          item.isHeld = true;
          item.heldBy = char;
          return "pickup";
        }
      } else if (
        char.grappleModule?.enabled &&
        !char.grappledTarget &&
        char.grappleModule.isWithinRelativeVelocity(char, item) &&
        dist3D <= grappleR
      ) {
        if (approach.endDist3D > baseGrappleR) {
          GrabIntentArbiter.snapTargetToSweptCatchPoint(char, item, approach, baseGrappleR);
        }
        char.grappledTarget = item;
        (item as any).grappledBy = char;
        char.hasDiedAwaitingNewPickup = false;
        return "grapple";
      } else if (char.telekinesisModule?.enabled && !char.telekineticTarget && dist3D <= tkR) {
        if (TelekinesisCapability.grabTarget(char, item)) {
          return "telekinesis";
        }
      }
      return "none";
    };

    for (const res of results) {
      let resolvedMode: "pickup" | "grapple" | "telekinesis" = "pickup";
      let resolvedNetId = res.targetObjectId;
      const winnerReq = grabRequests.find(
        (r) =>
          (r.char.playerId || r.char.id) === res.winnerPlayerId ||
          (r.char as any).serverCharId === res.winnerPlayerId
      );
      if (winnerReq) {
        const winnerChar = winnerReq.char;
        const heldItem = winnerChar.heldObject;
        if (heldItem) {
          const mode = reArbitrateGrab(winnerChar, heldItem);
          if (mode !== "none") {
            resolvedMode = mode;
            winnerChar.hasDiedAwaitingNewPickup = false;
            (winnerChar as any)._lastServerPickupTime = performance.now();
            (winnerChar as any)._serverPickupConfirmedByClient = false;
          }
          resolvedNetId = resolveNetId(heldItem);
        }
      }

      sim.pendingContestedEvents.set(res.eventId, {
        event: res,
        createdTick: sim.currentTick,
        acks: new Set<string>(),
      });
      if (sim.onGrabResult) {
        sim.onGrabResult({
          type: "grab_result",
          eventId: res.eventId,
          tick: res.tick,
          targetObjectId: resolvedNetId,
          playerId: res.winnerPlayerId,
          grabMode: resolvedMode,
        });
      }
    }

    // Re-arbitrate uncontested winners (where ContestedGrabArbiter placed item into heldObject and returned no result entry)
    for (const req of grabRequests) {
      const winnerChar = req.char;
      const pId = winnerChar.playerId || winnerChar.id;
      if (contestedWinners.has(pId)) continue;
      if (!emptyHandedChars.has(winnerChar)) continue;
      const heldItem = winnerChar.heldObject;
      if (!heldItem) continue;

      const resolvedMode = reArbitrateGrab(winnerChar, heldItem);
      if (resolvedMode !== "none") {
        winnerChar.hasDiedAwaitingNewPickup = false;
        (winnerChar as any)._lastServerPickupTime = performance.now();
        (winnerChar as any)._serverPickupConfirmedByClient = false;
      }
      if (resolvedMode !== "none" && sim.onGrabResult) {
        sim.onGrabResult({
          type: "grab_result",
          eventId: `grab_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
          tick: sim.currentTick,
          targetObjectId: resolveNetId(heldItem),
          playerId: pId,
          grabMode: resolvedMode,
        });
      }
    }
  }

  /**
   * Acknowledges that a client character has received and processed contested grab events.
   */
  public static acknowledgeContestedEvents(sim: ServerGameSimulation, clientCharId: string, eventIds: string[]): void {
    if (!eventIds || !Array.isArray(eventIds)) return;
    for (const id of eventIds) {
      const pending = sim.pendingContestedEvents.get(id);
      if (pending) {
        pending.acks.add(clientCharId);
        // Check if all involved parties (winner + all losers) have acknowledged
        const needed = [pending.event.winnerPlayerId, ...pending.event.loserPlayerIds];
        const allAcked = needed.every((pId) => pending.acks.has(pId));
        if (allAcked) {
          sim.pendingContestedEvents.delete(id);
        }
      }
    }
  }

  /**
   * Returns all active unacknowledged contested grab events for broadcast.
   * Evicts expired events older than 180 ticks (3 seconds) to prevent infinite accumulation.
   */
  public static getActiveContestedEvents(sim: ServerGameSimulation): ContestedGrabResult[] {
    const active: ContestedGrabResult[] = [];
    const nowTick = sim.currentTick;
    for (const [id, record] of sim.pendingContestedEvents.entries()) {
      if (nowTick - record.createdTick > 180) {
        // Expired after 3 seconds of continuous transmission
        sim.pendingContestedEvents.delete(id);
      } else {
        active.push(record.event);
      }
    }
    return active;
  }

  /**
   * Acknowledges that a client character has received and processed death & respawn events.
   */
  public static acknowledgeDeathRespawnEvents(sim: ServerGameSimulation, clientCharId: string, eventIds: string[]): void {
    if (!eventIds || !Array.isArray(eventIds)) return;
    for (const id of eventIds) {
      const pending = sim.pendingDeathRespawnEvents.get(id);
      if (pending) {
        pending.acks.add(clientCharId);

        // Find target character and clear respawn lock immediately upon acknowledgment
        const targetChar = sim.characters.get(pending.event.targetEntityId) ||
          Array.from(sim.characters.values()).find(
            (c) => c.id === clientCharId ||
                   c.playerId === clientCharId ||
                   (c as any).serverCharId === clientCharId ||
                   c.id === pending.event.targetEntityId ||
                   c.playerId === pending.event.targetEntityId ||
                   (c as any).serverCharId === pending.event.targetEntityId
          );
        if (targetChar) {
          (targetChar as any).isRespawnLocked = false;
        }

        const isTargetAck = clientCharId === pending.event.targetEntityId ||
          (targetChar && (
            clientCharId === targetChar.id ||
            clientCharId === targetChar.playerId ||
            clientCharId === (targetChar as any).serverCharId
          ));

        if (isTargetAck) {
          sim.pendingDeathRespawnEvents.delete(id);
        } else {
          // Clean up once all registered connected players have acknowledged
          const allClientChars = Array.from(sim.characters.keys()).filter((k) => k !== "dummy-1");
          const allAcked = allClientChars.length === 0 || allClientChars.every((cId) => pending.acks.has(cId));
          if (allAcked) {
            sim.pendingDeathRespawnEvents.delete(id);
          }
        }
      }
    }
  }

  /**
   * Returns all active unacknowledged death respawn events for continuous broadcast.
   */
  public static getActiveDeathRespawnEvents(sim: ServerGameSimulation): DeathRespawnEvent[] {
    const active: DeathRespawnEvent[] = [];
    const nowTick = sim.currentTick;
    for (const [id, record] of sim.pendingDeathRespawnEvents.entries()) {
      if (nowTick - record.createdTick > 300) {
        // Expired after 5 seconds of continuous retransmission
        sim.pendingDeathRespawnEvents.delete(id);
      } else {
        active.push(record.event);
      }
    }
    return active;
  }

  /**
   * Triggers an authoritative object deletion event broadcasted reliably until acknowledged.
   */
  public static triggerObjectDeletion(sim: ServerGameSimulation, objectId: string): void {
    sim.deletedObjectIds.add(objectId);
    // Remove from simulation objects and arena
    const idx = sim.objects.findIndex((o) => o.id === objectId);
    if (idx !== -1) {
      const obj = sim.objects[idx];
      if (obj.heldBy && (obj.heldBy as Character).heldObject === obj) {
        (obj.heldBy as Character).heldObject = null;
      }
      for (const c of sim.allCharacters) {
        if (c.heldObject === obj) c.heldObject = null;
        if (c.grappledTarget === obj) c.grappledTarget = null;
        if (c.telekineticTarget === obj) TelekinesisCapability.releaseTarget(c);
      }
      obj.isHeld = false;
      obj.heldBy = null;
      (obj as any).grappledBy = null;
      (obj as any).telekinesedBy = null;
      sim.objects.splice(idx, 1);
    }
    if (Array.isArray((sim.arena as any).entities)) {
      const eIdx = (sim.arena as any).entities.findIndex((e: any) => e.id === objectId);
      if (eIdx !== -1) {
        (sim.arena as any).entities.splice(eIdx, 1);
      }
    }
    const eventId = `del_${objectId}_${sim.currentTick}`;
    const event: ObjectDeletionEvent = {
      eventId,
      objectId,
      tick: sim.currentTick,
    };
    sim.pendingObjectDeletionEvents.set(eventId, {
      event,
      createdTick: sim.currentTick,
      acks: new Set(),
    });
  }

  /**
   * Acknowledges that a client character has received and processed object deletion events.
   */
  public static acknowledgeObjectDeletionEvents(sim: ServerGameSimulation, clientCharId: string, eventIds: string[]): void {
    if (!eventIds || !Array.isArray(eventIds)) return;
    for (const id of eventIds) {
      const pending = sim.pendingObjectDeletionEvents.get(id);
      if (pending) {
        pending.acks.add(clientCharId);
        const allClientChars = Array.from(sim.characters.keys()).filter((k) => k !== "dummy-1");
        const allAcked = allClientChars.length === 0 || allClientChars.every((cId) => pending.acks.has(cId));
        if (allAcked) {
          sim.pendingObjectDeletionEvents.delete(id);
        }
      }
    }
  }

  /**
   * Returns all active unacknowledged object deletion events for continuous broadcast.
   */
  public static getActiveObjectDeletionEvents(sim: ServerGameSimulation): ObjectDeletionEvent[] {
    const active: ObjectDeletionEvent[] = [];
    const nowTick = sim.currentTick;
    for (const [id, record] of sim.pendingObjectDeletionEvents.entries()) {
      if (nowTick - record.createdTick > 300) {
        // Expired after 5 seconds of continuous retransmission
        sim.pendingObjectDeletionEvents.delete(id);
      } else {
        active.push(record.event);
      }
    }
    return active;
  }

  /**
   * Detects authoritative grapple connect/disconnect transitions and queues reliable
   * priority GrappleStateEvents that are retransmitted until every recipient acknowledges.
   */
  public static syncGrappleTransitions(sim: ServerGameSimulation): void {
    const resolveNetId = (ent: GameObject | null | undefined): string | null => {
      if (!ent) return null;
      if (ent instanceof Character) {
        return ent.playerId || (ent as any).serverCharId || ent.id || null;
      }
      return ent.id ?? null;
    };

    const emitEvent = (
      action: "connect" | "disconnect",
      grapplerId: string,
      targetId: string,
      targetClientId?: string
    ): void => {
      const seq = ++sim.nextGrappleEventSeq;
      const eventId = `grapple_${action}_${seq}_${sim.currentTick}`;
      const event: GrappleStateEvent = {
        eventId,
        seq,
        action,
        grapplerId,
        targetId,
        tick: sim.currentTick,
      };
      sim.pendingGrappleEvents.set(eventId, {
        event,
        createdTick: sim.currentTick,
        acks: new Set<string>(),
        lastPushMs: performance.now(),
        targetClientId,
      });
      sim.onGrappleStateEvent?.(event, targetClientId);
    };

    const currentCharIds = new Set<string>();
    for (const char of sim.allCharacters) {
      const charId = resolveNetId(char);
      if (!charId) continue;
      currentCharIds.add(charId);

      const curTargetId = char.grappledTarget ? resolveNetId(char.grappledTarget) : null;
      const prevTargetId = sim.lastSyncedGrappleByChar.get(charId) ?? null;
      if (prevTargetId !== curTargetId) {
        if (prevTargetId !== null) {
          emitEvent("disconnect", charId, prevTargetId);
        }
        if (curTargetId !== null) {
          emitEvent("connect", charId, curTargetId);
        }
        sim.lastSyncedGrappleByChar.set(charId, curTargetId);
      }
    }

    for (const [charId, prevTargetId] of Array.from(sim.lastSyncedGrappleByChar.entries())) {
      if (!currentCharIds.has(charId)) {
        if (prevTargetId !== null) {
          emitEvent("disconnect", charId, prevTargetId);
        }
        sim.lastSyncedGrappleByChar.delete(charId);
      }
    }
  }

  /**
   * Forces emission of a priority grapple disconnect event if not already queued recently,
   * ensuring all clients reflect explicit break commands even when the server already broke locally.
   */
  public static forceEmitGrappleDisconnect(
    sim: ServerGameSimulation,
    grapplerId: string,
    targetId: string
  ): void {
    if (!grapplerId || !targetId) return;
    for (const record of sim.pendingGrappleEvents.values()) {
      if (
        !record.targetClientId &&
        record.event.action === "disconnect" &&
        record.event.grapplerId === grapplerId &&
        record.event.targetId === targetId &&
        sim.currentTick - record.createdTick <= 5
      ) {
        return;
      }
    }
    const seq = ++sim.nextGrappleEventSeq;
    const eventId = `grapple_disconnect_${seq}_${sim.currentTick}`;
    const event: GrappleStateEvent = {
      eventId,
      seq,
      action: "disconnect",
      grapplerId,
      targetId,
      tick: sim.currentTick,
    };
    sim.lastSyncedGrappleByChar.set(grapplerId, null);
    sim.pendingGrappleEvents.set(eventId, {
      event,
      createdTick: sim.currentTick,
      acks: new Set<string>(),
      lastPushMs: performance.now(),
    });
    sim.onGrappleStateEvent?.(event);
  }

  /**
   * Emits targeted priority grapple connect events for every currently active grapple tether
   * when a new client joins mid-match so late joiners never miss existing connections.
   */
  public static emitActiveGrapplesForClient(sim: ServerGameSimulation, clientId: string): void {
    if (!clientId) return;
    const resolveNetId = (ent: GameObject | null | undefined): string | null => {
      if (!ent) return null;
      if (ent instanceof Character) {
        return ent.playerId || (ent as any).serverCharId || ent.id || null;
      }
      return ent.id ?? null;
    };

    for (const char of sim.allCharacters) {
      if (!char.grappledTarget) continue;
      const grapplerId = resolveNetId(char);
      const targetId = resolveNetId(char.grappledTarget);
      if (!grapplerId || !targetId) continue;

      const seq = ++sim.nextGrappleEventSeq;
      const eventId = `grapple_connect_${seq}_${sim.currentTick}`;
      const event: GrappleStateEvent = {
        eventId,
        seq,
        action: "connect",
        grapplerId,
        targetId,
        tick: sim.currentTick,
      };
      sim.pendingGrappleEvents.set(eventId, {
        event,
        createdTick: sim.currentTick,
        acks: new Set<string>(),
        lastPushMs: performance.now(),
        targetClientId: clientId,
      });
      sim.onGrappleStateEvent?.(event, clientId);
    }
  }

  /**
   * Records a recipient client ACK for grapple connect/disconnect events and clears
   * any event once all required connected clients have acknowledged receipt.
   */
  public static acknowledgeGrappleEvents(
    sim: ServerGameSimulation,
    clientIdOrCharId: string,
    eventIds: string[]
  ): void {
    if (!eventIds || !Array.isArray(eventIds) || eventIds.length === 0) return;

    const rootId = clientIdOrCharId.includes(":") ? clientIdOrCharId.split(":")[0] : clientIdOrCharId;
    const activeClientRoots = new Set<string>();
    const liveClients = sim.getConnectedClientIds ? sim.getConnectedClientIds() : [];
    if (liveClients.length > 0) {
      for (const cId of liveClients) {
        activeClientRoots.add(cId);
      }
    } else {
      for (const charKey of sim.characters.keys()) {
        if (charKey === "dummy-1") continue;
        activeClientRoots.add(charKey.includes(":") ? charKey.split(":")[0] : charKey);
      }
    }

    for (const id of eventIds) {
      const pending = sim.pendingGrappleEvents.get(id);
      if (!pending) continue;
      pending.acks.add(clientIdOrCharId);
      pending.acks.add(rootId);

      if (pending.targetClientId) {
        if (pending.acks.has(pending.targetClientId)) {
          sim.pendingGrappleEvents.delete(id);
        }
        continue;
      }

      const allAcked =
        activeClientRoots.size === 0 ||
        Array.from(activeClientRoots).every((cRoot) => pending.acks.has(cRoot));
      if (allAcked) {
        sim.pendingGrappleEvents.delete(id);
      }
    }
  }

  /**
   * Returns active unacknowledged grapple connect/disconnect events for a recipient client.
   */
  public static getActiveGrappleEvents(
    sim: ServerGameSimulation,
    forClientId?: string
  ): GrappleStateEvent[] {
    const active: GrappleStateEvent[] = [];
    const nowTick = sim.currentTick;
    const recipientRoot = forClientId
      ? (forClientId.includes(":") ? forClientId.split(":")[0] : forClientId)
      : undefined;

    for (const [id, record] of sim.pendingGrappleEvents.entries()) {
      if (nowTick - record.createdTick > 600) {
        sim.pendingGrappleEvents.delete(id);
        continue;
      }
      if (
        record.targetClientId &&
        forClientId &&
        record.targetClientId !== forClientId &&
        record.targetClientId !== recipientRoot
      ) {
        continue;
      }
      if (
        (forClientId && record.acks.has(forClientId)) ||
        (recipientRoot && record.acks.has(recipientRoot))
      ) {
        continue;
      }
      active.push(record.event);
    }
    active.sort((a, b) => a.seq - b.seq);
    return active;
  }
}
