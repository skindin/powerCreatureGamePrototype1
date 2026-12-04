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
import type { DeathRespawnEvent, ObjectDeletionEvent } from "../../network/RelayClient.js";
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
      // 1.45x network latency reach fallback
      const dx = item.position.x - char.position.x;
      const dy = item.position.y - char.position.y;
      const dz = (item.position.z ?? 0) - (char.position.z ?? 0);
      const dist3D = Math.hypot(dx, dy, dz);
      const pickupR = char.pickupModule?.enabled ? char.pickupModule.pickupReachProp.get(char.properties) * 1.45 : 0;
      const grappleR = char.grappleModule?.enabled ? char.grappleModule.getGrappleReach(char.properties) * 1.45 : 0;
      const tkR = char.telekinesisModule?.enabled ? char.telekinesisModule.getTelekinesisReach(char.properties) * 1.45 : 0;

      if (char.pickupModule?.enabled && GrabIntentArbiter.canLift(char, item) && dist3D <= pickupR) {
        char.pickupModule.pickup(char, item);
        if ((char.heldObject as GameObject | null) === item) {
          item.isHeld = true;
          item.heldBy = char;
          return "pickup";
        }
      } else if (char.grappleModule?.enabled && !char.grappledTarget && dist3D <= grappleR) {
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
}
