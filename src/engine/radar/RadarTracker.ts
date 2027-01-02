import type { Character } from "../../character/Character.js";
import type { Arena } from "../Arena.js";
import type { Bullet } from "../bullet/BulletManager.js";
import type { GameObject, Vector3D } from "../GameObject.js";
import type { RadarSettings } from "../../ui/RadarSettings.js";
import { LineOfSight3D } from "./LineOfSight3D.js";

export type RadarEntityCategory = "character" | "food" | "medpack" | "gun" | "item" | "bullet";

export interface TrackedRadarEntry {
  id: string;
  category: RadarEntityCategory;
  name: string;
  emoji: string;
  color: string;
  colliderRadius: number;
  lastSeenX: number;
  lastSeenY: number;
  lastSeenZ: number;
  lastSeenAtMs: number;
  lostSightAtMs: number | null;
  currentlyVisible: boolean;
  hpRatio: number | null;
  facingAngle: number | null;
}

export type RemoteCharacterOverrides = Map<
  string,
  { x: number; y: number; z: number; facingAngle?: number; isClimbing?: boolean }
>;

export function resolveCharacterEmoji(char: Character): string {
  switch (char.prefabId) {
    case "prefab_player":
      return "☢️";
    case "prefab_speed_ball":
      return "🛞";
    case "prefab_grower_character":
      return "💪";
    case "prefab_flyer_character":
      return "🪄";
    default:
      break;
  }
  if (char.telekinesisModule?.enabled) return "🪄";
  if (char.rollMovementModule?.enabled) return "🛞";
  if (char.energyGrowthModule?.enabled || char.vomitModule?.enabled) return "💪";
  if (char.laserModule?.enabled) return "☢️";
  return "👤";
}

export function classifyGameObject(obj: GameObject): {
  category: RadarEntityCategory;
  emoji: string;
  color: string;
} {
  if (obj.gunModule?.enabled) {
    return { category: "gun", emoji: "🔫", color: obj.color || "#fb923c" };
  }
  if (obj.consumableModule?.enabled && !obj.consumableModule.isConsumed) {
    const energyEf = obj.consumableModule.getEffect("energy");
    const healthEf = obj.consumableModule.getEffect("health");
    const hasEnergy = Boolean(energyEf && energyEf.enabled && energyEf.getTotalAmount(obj.properties) > 0);
    const hasHealth = Boolean(healthEf && healthEf.enabled && healthEf.getTotalAmount(obj.properties) > 0);
    const isMedpack = (hasHealth && !hasEnergy) || /med|heal/i.test(obj.name || "");
    if (isMedpack) {
      return { category: "medpack", emoji: "🩹", color: obj.color || "#ef4444" };
    }
    return { category: "food", emoji: "🍎", color: obj.color || "#22c55e" };
  }
  const lowerName = obj.name || "";
  const emoji = /barf|vomit/i.test(lowerName)
    ? "🤮"
    : /box|crate/i.test(lowerName)
      ? "📦"
      : "🪨";
  return { category: "item", emoji, color: obj.color || "#94a3b8" };
}

function getEntityRadius(obj: GameObject): number {
  if (obj.hasCollider && obj.colliderRadius > 0) return obj.colliderRadius;
  return obj.colliderModule?.radius ?? 0.25;
}

export class RadarTracker {
  private memoryByViewer: Map<string, Map<string, TrackedRadarEntry>> = new Map();

  private getViewerMap(viewerKey: string): Map<string, TrackedRadarEntry> {
    let m = this.memoryByViewer.get(viewerKey);
    if (!m) {
      m = new Map();
      this.memoryByViewer.set(viewerKey, m);
    }
    return m;
  }

  public clearViewer(viewerKey: string): void {
    this.memoryByViewer.delete(viewerKey);
  }

  public update(
    viewer: Character,
    characters: Character[],
    objects: GameObject[],
    bullets: Bullet[],
    arena: Arena,
    settings: RadarSettings,
    nowMs: number,
    remoteOverrides?: RemoteCharacterOverrides
  ): TrackedRadarEntry[] {
    const viewerKey = viewer.playerId || viewer.id;
    const entries = this.getViewerMap(viewerKey);

    const getOverride = (ch: Character) =>
      remoteOverrides?.get(ch.playerId) ??
      (ch.serverCharId ? remoteOverrides?.get(ch.serverCharId) : undefined) ??
      remoteOverrides?.get(ch.id);

    const viewerOverride = getOverride(viewer);
    const viewerPos: Vector3D = viewerOverride
      ? { x: viewerOverride.x, y: viewerOverride.y, z: viewerOverride.z }
      : viewer.position;
    const viewerRadius = getEntityRadius(viewer);

    const aliveIds = new Set<string>();
    const visibleThisTick = new Set<string>();

    const checkRangeAndLos = (targetPos: Vector3D, targetRadius: number): boolean => {
      if (settings.visionMode === "seeEverything") return true;
      if (settings.maxRange > 0) {
        const dist = Math.hypot(
          targetPos.x - viewerPos.x,
          targetPos.y - viewerPos.y,
          targetPos.z - viewerPos.z
        );
        if (dist > settings.maxRange) return false;
      }
      if (settings.visionMode === "rangeOnly") return true;
      return LineOfSight3D.canSeeObject3D(
        viewerPos,
        viewerRadius,
        targetPos,
        targetRadius,
        arena,
        settings.losColliderSamples
      );
    };

    const upsertVisible = (
      id: string,
      category: RadarEntityCategory,
      name: string,
      emoji: string,
      color: string,
      colliderRadius: number,
      pos: Vector3D,
      hpRatio: number | null,
      facingAngle: number | null
    ) => {
      visibleThisTick.add(id);
      const prev = entries.get(id);
      if (prev) {
        prev.category = category;
        prev.name = name;
        prev.emoji = emoji;
        prev.color = color;
        prev.colliderRadius = colliderRadius;
        prev.lastSeenX = pos.x;
        prev.lastSeenY = pos.y;
        prev.lastSeenZ = pos.z;
        prev.lastSeenAtMs = nowMs;
        prev.lostSightAtMs = null;
        prev.currentlyVisible = true;
        prev.hpRatio = hpRatio;
        prev.facingAngle = facingAngle;
      } else {
        entries.set(id, {
          id,
          category,
          name,
          emoji,
          color,
          colliderRadius,
          lastSeenX: pos.x,
          lastSeenY: pos.y,
          lastSeenZ: pos.z,
          lastSeenAtMs: nowMs,
          lostSightAtMs: null,
          currentlyVisible: true,
          hpRatio,
          facingAngle,
        });
      }
    };

    // 1. Characters
    if (settings.showCharacters) {
      for (const ch of characters) {
        if (!ch || ch === viewer || ch.id === viewer.id) continue;
        if (ch.isDying || (ch as any).isAwaitingCharacterSelect) continue;
        const id = `char:${ch.id}`;
        aliveIds.add(id);
        const ov = getOverride(ch);
        const pos: Vector3D = ov ? { x: ov.x, y: ov.y, z: ov.z } : ch.position;
        const radius = getEntityRadius(ch);
        if (!checkRangeAndLos(pos, radius)) continue;
        let hpRatio: number | null = null;
        if (ch.healthModule && ch.healthModule.enabled) {
          const maxHp = Math.max(1, ch.healthModule.getMaxHp(ch.properties));
          hpRatio = Math.max(0, Math.min(1, ch.healthModule.currentHp / maxHp));
        }
        upsertVisible(
          id,
          "character",
          ch.name || "Player",
          resolveCharacterEmoji(ch),
          ch.playerColor || ch.color || "#38bdf8",
          radius,
          pos,
          hpRatio,
          ov?.facingAngle ?? ch.facingAngle ?? null
        );
      }
    }

    // 2. Objects (food, medpacks, guns, other items)
    for (const obj of objects) {
      if (!obj || obj.isCharacter) continue;
      if (settings.hideHeldBySelf && (obj === viewer.heldObject || obj.heldBy === viewer)) continue;
      if (obj.consumableModule?.isConsumed) continue;

      const info = classifyGameObject(obj);
      if (info.category === "food" && !settings.showFood) continue;
      if (info.category === "medpack" && !settings.showMedpacks) continue;
      if (info.category === "gun" && !settings.showGuns) continue;
      if (info.category === "item" && !settings.showOtherItems) continue;

      const id = `obj:${obj.id}`;
      aliveIds.add(id);
      const radius = getEntityRadius(obj);
      if (!checkRangeAndLos(obj.position, radius)) continue;
      upsertVisible(
        id,
        info.category,
        obj.name || info.category,
        info.emoji,
        info.color,
        radius,
        obj.position,
        null,
        null
      );
    }

    // 3. Bullets
    if (settings.showBullets) {
      for (const b of bullets) {
        if (!b) continue;
        const id = `bul:${b.id}`;
        aliveIds.add(id);
        const pos: Vector3D = { x: b.x, y: b.y, z: b.z };
        const radius = 0.1;
        if (!checkRangeAndLos(pos, radius)) continue;
        upsertVisible(
          id,
          "bullet",
          "Bullet",
          "•",
          b.color || "#facc15",
          radius,
          pos,
          null,
          Math.atan2(b.vy, b.vx)
        );
      }
    }

    // 4. Transition lost-sight entries and prune expired / removed ones
    const maxRetainMs =
      Math.max(
        settings.lostSightCharactersFadeSec,
        settings.lostSightItemsFadeSec,
        settings.mapLostSightExpandSec
      ) * 1000 +
      500;

    const result: TrackedRadarEntry[] = [];
    for (const [id, entry] of entries.entries()) {
      if (visibleThisTick.has(id)) {
        result.push(entry);
        continue;
      }

      // If category filter was turned off, drop immediately
      if (
        (entry.category === "character" && !settings.showCharacters) ||
        (entry.category === "food" && !settings.showFood) ||
        (entry.category === "medpack" && !settings.showMedpacks) ||
        (entry.category === "gun" && !settings.showGuns) ||
        (entry.category === "item" && !settings.showOtherItems) ||
        (entry.category === "bullet" && !settings.showBullets)
      ) {
        entries.delete(id);
        continue;
      }

      // If entity vanished while previously visible (e.g. consumed, deleted, died), delete unless it's a fading character
      if (!aliveIds.has(id)) {
        if (entry.currentlyVisible && entry.category !== "character") {
          entries.delete(id);
          continue;
        }
        if (entry.lostSightAtMs === null) {
          entries.delete(id);
          continue;
        }
      }

      if (entry.currentlyVisible) {
        entry.currentlyVisible = false;
        entry.lostSightAtMs = nowMs;
      }

      if (entry.lostSightAtMs === null || nowMs - entry.lostSightAtMs > maxRetainMs) {
        entries.delete(id);
        continue;
      }

      result.push(entry);
    }

    return result;
  }
}
