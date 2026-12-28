import type { Arena } from "../Arena.js";
import type { GameObject } from "../GameObject.js";
import { Character } from "../../character/Character.js";
import { TelepunchModule } from "../../character/TelepunchModule.js";
import { GrabIntentArbiter } from "../../character/capabilities/GrabIntentArbiter.js";
import type { ViewSettings } from "../Renderer.js";

export class EntityPass {
  /**
   * Draws a freebody dynamic object (boxes, rolling spheres).
   */
  public static drawFreebodyObject(
    ctx: CanvasRenderingContext2D,
    obj: GameObject,
    allCharacters: Character[],
    ppu: number,
    targetGrabEntities: GameObject | null | Map<Character, GameObject | null> | Set<GameObject> | undefined,
    arena: Arena,
    viewSettings: ViewSettings,
    effectivePos: { x: number; y: number; z: number },
    getAltitudeScale: (z: number, wallHeight: number) => number,
    isEntityOnLayer2: (entity: GameObject, wallHeight: number) => boolean,
    localHeroCharacter?: Character | null,
    isSplitScreenViewport = false,
    remoteOverrides?: Map<string, { x: number; y: number; z: number; facingAngle?: number; isClimbing?: boolean }>
  ): void {
    const useBigger = viewSettings.verticalVisuals === "bigger" || viewSettings.verticalVisuals === "both";
    const useHover = viewSettings.verticalVisuals === "hover" || viewSettings.verticalVisuals === "both";
    const hoverScale = useHover ? viewSettings.visualAltitudeScale : 0;

    const vx = obj.visualOffset ? obj.visualOffset.x : 0;
    const vy = obj.visualOffset ? obj.visualOffset.y : 0;

    const { x: posX, y: posY, z: posZ } = effectivePos;

    const x = (posX - vx) * ppu;
    const y = (posY - vy - posZ * hoverScale) * ppu;
    const altitudeScale = useBigger ? getAltitudeScale(posZ, arena.wallHeight) : 1.0;
    const visualRadius = obj.hasCollider ? obj.colliderRadius : (obj.colliderModule?.radius ?? 0.32);
    const realRadius = visualRadius * ppu;
    const renderRadius = realRadius * altitudeScale;

    const isOtherClientSim = (c: Character): boolean => {
      if (isSplitScreenViewport) {
        return localHeroCharacter ? c !== localHeroCharacter : false;
      }
      const isFlaggedRemote = Boolean((c as any).isRemotePlayer) || c.controllerType === "remote";
      return Boolean(
        isFlaggedRemote ||
        (remoteOverrides && (remoteOverrides.has(c.playerId) || (c.serverCharId && remoteOverrides.has(c.serverCharId))))
      );
    };

    const eligibleCharacters = allCharacters.filter((c) => !isOtherClientSim(c));

    const charactersInReach = eligibleCharacters.filter(
      (c) =>
        !c.isHeld &&
        c.heldObject !== obj &&
        c !== (obj as any).grappledBy &&
        c !== (obj as any).telekinesedBy &&
        !obj.isHeld &&
        GrabIntentArbiter.isTargetInReach(c, obj, arena.wallHeight)
    );

    const targetingChars: Character[] = [];
    if (targetGrabEntities instanceof Map) {
      for (const [char, target] of targetGrabEntities.entries()) {
        if (isOtherClientSim(char)) continue;
        if (target === obj) targetingChars.push(char);
      }
    } else if (targetGrabEntities) {
      if (targetGrabEntities instanceof Set && targetGrabEntities.has(obj)) {
        targetingChars.push(...charactersInReach);
      } else if (targetGrabEntities === obj) {
        targetingChars.push(...charactersInReach);
      }
    }
    const isTargetGrab = targetingChars.length > 0;

    const isOnLayer2 = isEntityOnLayer2(obj, arena.wallHeight);
    const isHeld = obj.isHeld || allCharacters.some((c) => c.heldObject === obj);
    const isBiggerWithoutHover = useBigger && (!useHover || hoverScale <= 0);
    const shouldBeTransparent = isHeld || (isBiggerWithoutHover && isOnLayer2);

    // Draw Spawner Pedestal / Pad if this is an active spawner
    if (obj.spawnerModule && obj.spawnerModule.enabled && !isHeld) {
      ctx.save();
      const padR = renderRadius * 1.5 + 4;
      ctx.strokeStyle = "rgba(34, 197, 94, 0.45)";
      ctx.lineWidth = 1.8;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.arc(x, y, padR, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.fillStyle = "rgba(34, 197, 94, 0.10)";
      ctx.beginPath();
      ctx.arc(x, y, padR, 0, Math.PI * 2);
      ctx.fill();

      // 4 crosshair ticks
      ctx.strokeStyle = "rgba(34, 197, 94, 0.65)";
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(x - padR - 3, y); ctx.lineTo(x - padR + 3, y);
      ctx.moveTo(x + padR - 3, y); ctx.lineTo(x + padR + 3, y);
      ctx.moveTo(x, y - padR - 3); ctx.lineTo(x, y - padR + 3);
      ctx.moveTo(x, y + padR - 3); ctx.lineTo(x, y + padR + 3);
      ctx.stroke();
      ctx.restore();
    }

    // Soft luminous halo for food items on ground to ensure partial crumbs are always visible
    if (obj.foodModule && !isHeld) {
      ctx.save();
      const haloR = renderRadius + 4;
      ctx.strokeStyle = "rgba(34, 197, 94, 0.35)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(x, y, haloR, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    ctx.save();
    ctx.globalAlpha = shouldBeTransparent ? 0.55 : 1.0;

    // Gun Weapon Rendering: simple directional rectangle aligned with holder/telekinetic gun angle, resetting to 0 when dropped
    if (obj.gunModule) {
      const holder =
        obj.heldBy ||
        (obj as any).telekinesedBy ||
        (obj as any).grappledBy ||
        allCharacters.find((c) => c.heldObject === obj || c.telekineticTarget === obj || c.grappledTarget === obj);
      const angle = holder
        ? (holder.heldObject === obj
          ? ((holder as any)?.facingAngle ?? 0)
          : ((obj as any).facingAngle ?? (holder as any)?.facingAngle ?? 0))
        : 0;
      const gunLength = Math.max(16, renderRadius * 2.2);
      const gunWidth = Math.max(8, renderRadius * 0.85);

      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(angle);

      // Main gun rectangle
      ctx.beginPath();
      const rectX = -gunLength * 0.3;
      const rectY = -gunWidth * 0.5;
      if (ctx.roundRect) {
        ctx.roundRect(rectX, rectY, gunLength, gunWidth, 2);
      } else {
        ctx.rect(rectX, rectY, gunLength, gunWidth);
      }
      ctx.fillStyle = obj.color || "#475569";
      ctx.fill();

      const primaryTargetChar = targetingChars[0];
      const targetColor = primaryTargetChar ? (primaryTargetChar.playerColor || "#ffffff") : "#ffffff";
      ctx.strokeStyle = isTargetGrab ? targetColor : "rgba(255, 255, 255, 0.45)";
      ctx.lineWidth = isTargetGrab ? 2.5 : 1.5;
      ctx.stroke();

      // Barrel tip & muzzle detail
      ctx.fillStyle = "#1e293b";
      ctx.fillRect(rectX + gunLength * 0.7, -gunWidth * 0.35, gunLength * 0.3, gunWidth * 0.7);

      // Overheat / Heat gauge bar above gun
      if (obj.gunModule.heat > 0.02) {
        const barW = gunLength * 0.9;
        const barH = 3;
        const barX = -barW * 0.5;
        const barY = -gunWidth * 0.5 - 6;
        ctx.fillStyle = "rgba(15, 23, 42, 0.7)";
        ctx.fillRect(barX, barY, barW, barH);
        ctx.fillStyle = obj.gunModule.isOverheated ? "#ef4444" : "#f59e0b";
        ctx.fillRect(barX, barY, barW * Math.min(1.0, obj.gunModule.heat), barH);
      }

      ctx.restore();
      ctx.restore();
      return;
    }

    if (obj.visualShape === "box") {
      const size = renderRadius * 2;
      const cornerR = Math.max(3, renderRadius * 0.16);
      const left = x - renderRadius;
      const top = y - renderRadius;

      ctx.beginPath();
      if (ctx.roundRect) {
        ctx.roundRect(left, top, size, size, cornerR);
      } else {
        ctx.rect(left, top, size, size);
      }
      ctx.fillStyle = obj.color;
      ctx.fill();

      const primaryTargetChar = targetingChars[0];
      const targetColor = primaryTargetChar ? (primaryTargetChar.playerColor || "#ffffff") : "#ffffff";
      ctx.strokeStyle = isTargetGrab ? targetColor : "rgba(255, 255, 255, 0.45)";
      ctx.lineWidth = isTargetGrab ? 2.5 : 2;
      ctx.stroke();

      const inset = Math.max(3, renderRadius * 0.22);
      ctx.beginPath();
      if (ctx.roundRect) {
        ctx.roundRect(left + inset, top + inset, size - inset * 2, size - inset * 2, cornerR * 0.7);
      } else {
        ctx.rect(left + inset, top + inset, size - inset * 2, size - inset * 2);
      }
      ctx.strokeStyle = "rgba(0, 0, 0, 0.25)";
      ctx.lineWidth = 1.6;
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(left + inset, top + inset);
      ctx.lineTo(left + size - inset, top + size - inset);
      ctx.moveTo(left + size - inset, top + inset);
      ctx.lineTo(left + inset, top + size - inset);
      ctx.strokeStyle = "rgba(0, 0, 0, 0.16)";
      ctx.lineWidth = 1.4;
      ctx.stroke();
    } else {
      ctx.beginPath();
      const roll = obj.rollModule;
      // Ensure network-replicated barf balls also get rock-style bumpy surface even if bumpyRollEnabled wasn't in snapshot
      if (
        roll &&
        roll.enabled &&
        !roll.bumpyRollEnabled &&
        (obj.id.startsWith("vomit_glob_") || obj.consumableModule?.tag === "vomit" || obj.consumableModule?.tag === "barf")
      ) {
        let h = 2166136261 >>> 0;
        for (let ci = 0; ci < obj.id.length; ci++) {
          h ^= obj.id.charCodeAt(ci);
          h = Math.imul(h, 16777619) >>> 0;
        }
        roll.bumpyRollEnabled = true;
        roll.bumpinessProp.set(0.65, obj.properties);
        roll.seed = (h % 99999) + 1;
      }
      if (roll && roll.enabled && roll.bumpyRollEnabled && roll.getBumpiness(obj.properties) > 0.01) {
        const steps = 24;
        for (let i = 0; i <= steps; i++) {
          const angle = (i / steps) * Math.PI * 2;
          const cosA = Math.cos(angle);
          const sinA = Math.sin(angle);
          const r = roll.getRadiusAtWorldDirection({ x: cosA, y: sinA, z: 0 }, renderRadius, obj.properties);
          const vx = x + cosA * r;
          const vy = y + sinA * r;
          if (i === 0) ctx.moveTo(vx, vy);
          else ctx.lineTo(vx, vy);
        }
        ctx.closePath();
      } else {
        ctx.arc(x, y, renderRadius, 0, Math.PI * 2);
      }
      ctx.fillStyle = obj.color;
      ctx.fill();
      const isBumpy = !!(roll && roll.enabled && roll.bumpyRollEnabled && roll.getBumpiness(obj.properties) > 0.01);
      if (isBumpy) {
        // Bumpy objects keep their steady whitish outline so only the plain outer circle highlights on grab selection
        ctx.strokeStyle = "rgba(255, 255, 255, 0.45)";
        ctx.lineWidth = 2;
        ctx.stroke();
      } else {
        const primaryTargetChar = targetingChars[0];
        const targetColor = primaryTargetChar ? (primaryTargetChar.playerColor || "#ffffff") : "#ffffff";
        ctx.strokeStyle = isTargetGrab ? targetColor : "rgba(255, 255, 255, 0.45)";
        ctx.lineWidth = isTargetGrab ? 2.5 : 2;
        ctx.stroke();
      }

      // King of the Hill / Unlimited Consumable: radiant pulsating aura halo (two clean concentric translucent rings)
      if (obj.consumableModule?.unlimited) {
        const pulse = (Math.sin(performance.now() * 0.006) + 1) * 0.5;
        const haloR = renderRadius + 4 + pulse * 2;
        ctx.save();
        ctx.beginPath();
        ctx.arc(x, y, haloR, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(255, 20, 147, ${(0.18 + pulse * 0.15).toFixed(3)})`;
        ctx.lineWidth = 7.0;
        ctx.stroke();

        ctx.strokeStyle = `rgba(255, 20, 147, ${(0.45 + pulse * 0.45).toFixed(3)})`;
        ctx.lineWidth = 3.0;
        ctx.stroke();
        ctx.restore();
      }

      // Food Stem & Leaf details (only for actual food items, never barf balls or non-food consumables)
      const stemConsumable = obj.consumableModule || obj.foodModule;
      const isVomitGlob =
        obj.id.startsWith("vomit_glob_") ||
        (stemConsumable?.tag || "").trim().toLowerCase() === "vomit" ||
        (stemConsumable?.tag || "").trim().toLowerCase() === "barf";
      if (!isVomitGlob && stemConsumable && (stemConsumable.tag ?? "food") === "food") {
        const stemH = Math.max(4, renderRadius * 0.45);
        ctx.strokeStyle = "#854d0e";
        ctx.lineWidth = Math.max(1.5, renderRadius * 0.14);
        ctx.beginPath();
        ctx.moveTo(x, y - renderRadius + 1);
        ctx.quadraticCurveTo(x + 2, y - renderRadius - stemH * 0.5, x + 3, y - renderRadius - stemH);
        ctx.stroke();

        ctx.fillStyle = obj.consumableModule?.unlimited ? "#f43f5e" : "#22c55e";
        ctx.beginPath();
        ctx.ellipse(x + 4.5, y - renderRadius - stemH * 0.65, Math.max(2.5, renderRadius * 0.25), Math.max(1.5, renderRadius * 0.14), Math.PI / 4, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Active eat flash (whether holding or toggling, actively eating or toggled ON while full)
    // plus expanding nutrient pulse ring when actively consuming
    const consumingChar = allCharacters.find(
      (c) => (c.heldObject === obj || c.grappledTarget === obj || c.telekineticTarget === obj) && c.isUsingItem && c.canConsumeHeldObject()
    );
    const standbyFullChar = allCharacters.find(
      (c) => (c.heldObject === obj || c.grappledTarget === obj || c.telekineticTarget === obj) && Boolean((c as any).isConsumeStandbyFull)
    );
    const consumableForFlash = obj.consumableModule || obj.foodModule;
    const auraColor = obj.color || (obj.consumableModule?.unlimited ? "#ff1493" : "#22c55e");
    if (consumableForFlash && consumableForFlash.enabled && (consumingChar || standbyFullChar)) {
      const flashPulse = (Math.sin(performance.now() * 0.011) + 1) * 0.5;
      const auraOuterR = renderRadius + 12 + flashPulse * 14;
      const auraRingR = renderRadius + 5 + flashPulse * 7;
      let auraRgb: [number, number, number] | null = null;
      const trimmedColor = auraColor.trim();
      if (/^#[0-9a-fA-F]{6}$/.test(trimmedColor)) {
        auraRgb = [
          parseInt(trimmedColor.slice(1, 3), 16),
          parseInt(trimmedColor.slice(3, 5), 16),
          parseInt(trimmedColor.slice(5, 7), 16),
        ];
      } else if (/^#[0-9a-fA-F]{3}$/.test(trimmedColor)) {
        auraRgb = [
          parseInt(trimmedColor[1] + trimmedColor[1], 16),
          parseInt(trimmedColor[2] + trimmedColor[2], 16),
          parseInt(trimmedColor[3] + trimmedColor[3], 16),
        ];
      }

      ctx.save();
      ctx.beginPath();
      ctx.arc(x, y, auraOuterR, 0, Math.PI * 2);
      ctx.arc(x, y, renderRadius, 0, Math.PI * 2, true);
      if (auraRgb) {
        const [r, g, b] = auraRgb;
        const grad = ctx.createRadialGradient(x, y, renderRadius, x, y, auraOuterR);
        grad.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${0.18 + flashPulse * 0.74})`);
        grad.addColorStop(0.45, `rgba(${r}, ${g}, ${b}, ${0.08 + flashPulse * 0.42})`);
        grad.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);
        ctx.fillStyle = grad;
        ctx.globalAlpha = 1;
      } else {
        ctx.fillStyle = auraColor;
        ctx.globalAlpha = 0.18 + flashPulse * 0.50;
      }
      ctx.fill("evenodd");

      ctx.beginPath();
      ctx.arc(x, y, auraRingR, 0, Math.PI * 2);
      ctx.strokeStyle = auraColor;
      ctx.lineWidth = 4.5 + flashPulse * 2.5;
      ctx.globalAlpha = 0.20 + flashPulse * 0.80;
      ctx.shadowColor = auraColor;
      ctx.shadowBlur = 14 + flashPulse * 16;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(x, y, auraRingR, 0, Math.PI * 2);
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1.8;
      ctx.globalAlpha = 0.08 + flashPulse * 0.72;
      ctx.shadowBlur = 0;
      ctx.stroke();
      ctx.restore();
    }
    if (consumingChar) {
      const pulseT = (performance.now() % 600) / 600;
      ctx.save();
      ctx.strokeStyle = auraColor;
      ctx.globalAlpha = 0.9 * (1 - pulseT);
      ctx.lineWidth = 3.5;
      ctx.beginPath();
      ctx.arc(x, y, renderRadius + pulseT * 16, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    this.drawRollIndicator(ctx, obj, x, y, renderRadius);
    ctx.restore();

    EntityPass.drawConsumableEatingRing(ctx, obj, allCharacters, x, y, renderRadius);

    if (isTargetGrab && !isHeld) {
      const grabRadius = renderRadius + 2;
      const primaryTargetChar = targetingChars[0];
      const themeColor = primaryTargetChar.playerColor || "#38bdf8";
      const roll = obj.rollModule;
      const isBumpy = !!(roll && roll.enabled && roll.bumpyRollEnabled && roll.getBumpiness(obj.properties) > 0.01);
      ctx.save();
      if (isBumpy) {
        ctx.beginPath();
        ctx.arc(x, y, grabRadius, 0, Math.PI * 2);
        ctx.strokeStyle = themeColor;
        ctx.lineWidth = 2.8;
        ctx.setLineDash([]);
        ctx.stroke();
      }

      ctx.fillStyle = themeColor;
      ctx.font = "bold 11px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("GRAB", x, y - grabRadius - 6);
      ctx.restore();
    }

    if (obj.isSleeping && !isTargetGrab && !obj.isHeld) {
      ctx.save();
      ctx.font = "bold 9px monospace";
      ctx.fillStyle = "rgba(148, 163, 184, 0.65)";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("zzz", x + renderRadius * 0.7, y - renderRadius * 0.7);
      ctx.restore();
    }
  }

  /**
   * Draws a creature character entity with eyes and facing direction.
   */
  public static drawCharacter(
    ctx: CanvasRenderingContext2D,
    char: Character,
    allCharacters: Character[],
    ppu: number,
    arena: Arena,
    viewSettings: ViewSettings,
    effectivePos: { x: number; y: number; z: number },
    getAltitudeScale: (z: number, wallHeight: number) => number,
    isEntityOnLayer2: (entity: GameObject, wallHeight: number) => boolean,
    targetGrabEntities?: GameObject | null | Map<Character, GameObject | null> | Set<GameObject>,
    localHeroCharacter?: Character | null,
    isSplitScreenViewport = false,
    remoteOverrides?: Map<string, { x: number; y: number; z: number; facingAngle?: number; isClimbing?: boolean }>
  ): void {
    if (char.isDying || (char as any).isAwaitingCharacterSelect) return;
    const useBigger = viewSettings.verticalVisuals === "bigger" || viewSettings.verticalVisuals === "both";
    const useHover = viewSettings.verticalVisuals === "hover" || viewSettings.verticalVisuals === "both";
    const hoverScale = useHover ? viewSettings.visualAltitudeScale : 0;

    const vx = char.visualOffset ? char.visualOffset.x : 0;
    const vy = char.visualOffset ? char.visualOffset.y : 0;
    const { x: posX, y: posY, z: posZ } = effectivePos;
    const x = (posX - vx) * ppu;
    const y = (posY - vy - posZ * hoverScale) * ppu;
    const altitudeScale = useBigger ? getAltitudeScale(posZ, arena.wallHeight) : 1.0;
    const effectiveSpriteRadius =
      char.energyGrowthModule && char.energyGrowthModule.enabled
        ? char.energyGrowthModule.scaleSprite
          ? (char.visualSpriteRadius ?? char.colliderRadius)
          : (char.energyGrowthModule.baseValues["colliderRadius"] ?? char.colliderRadius)
        : char.colliderRadius;
    const r = effectiveSpriteRadius * ppu * altitudeScale;

    const isOtherClientSim = (c: Character): boolean => {
      if (isSplitScreenViewport) {
        return localHeroCharacter ? c !== localHeroCharacter : false;
      }
      const isFlaggedRemote = Boolean((c as any).isRemotePlayer) || c.controllerType === "remote";
      return Boolean(
        isFlaggedRemote ||
        (remoteOverrides && (remoteOverrides.has(c.playerId) || (c.serverCharId && remoteOverrides.has(c.serverCharId))))
      );
    };

    const eligibleCharacters = allCharacters.filter((c) => !isOtherClientSim(c));

    const charactersInReach = eligibleCharacters.filter(
      (c) =>
        c !== char &&
        !c.isHeld &&
        c.heldObject !== char &&
        c !== (char as any).grappledBy &&
        !char.isHeld &&
        GrabIntentArbiter.isTargetInReach(c, char, arena.wallHeight)
    );

    const targetingChars: Character[] = [];
    if (targetGrabEntities instanceof Map) {
      for (const [c, target] of targetGrabEntities.entries()) {
        if (isOtherClientSim(c)) continue;
        if (c !== char && target === char) targetingChars.push(c);
      }
    } else if (targetGrabEntities) {
      if (targetGrabEntities instanceof Set && targetGrabEntities.has(char)) {
        targetingChars.push(...charactersInReach);
      } else if (targetGrabEntities === char) {
        targetingChars.push(...charactersInReach);
      }
    }
    const isTargetGrab = targetingChars.length > 0;

    const isOnLayer2 = isEntityOnLayer2(char, arena.wallHeight);
    const isHeld = char.isHeld || char.heldBy !== null;
    const isBiggerWithoutHover = useBigger && (!useHover || hoverScale <= 0);
    const shouldBeTransparent = isHeld || (isBiggerWithoutHover && isOnLayer2);
    const isDying = Boolean(char.isDying);

    ctx.save();
    ctx.globalAlpha = isDying ? 0.35 : (shouldBeTransparent ? 0.55 : 1.0);

    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = char.color;
    ctx.fill();
    ctx.strokeStyle = isTargetGrab
      ? (targetingChars[0].playerColor || "#ffffff")
      : "#ffffff";
    ctx.lineWidth = isTargetGrab ? 3.0 : 2.0;
    ctx.stroke();

    this.drawRollIndicator(ctx, char, x, y, r);

    const eyeSpreadAngle = 0.52;
    const eyeDist = r * 0.72;
    const eyeRadius = Math.max(3.5, r * 0.18);

    const eye1Angle = char.facingAngle - eyeSpreadAngle;
    const eye2Angle = char.facingAngle + eyeSpreadAngle;

    const eye1X = x + Math.cos(eye1Angle) * eyeDist;
    const eye1Y = y + Math.sin(eye1Angle) * eyeDist;
    const eye2X = x + Math.cos(eye2Angle) * eyeDist;
    const eye2Y = y + Math.sin(eye2Angle) * eyeDist;

    ctx.fillStyle = "#000000";
    ctx.beginPath();
    ctx.arc(eye1X, eye1Y, eyeRadius, 0, Math.PI * 2);
    ctx.arc(eye2X, eye2Y, eyeRadius, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();

    if (isTargetGrab && !isHeld) {
      const primaryTargetChar = targetingChars[0];
      const themeColor = primaryTargetChar.playerColor || "#38bdf8";
      ctx.save();
      ctx.fillStyle = themeColor;
      ctx.font = "bold 11px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("GRAB", x, y + r + 15);
      ctx.restore();
    }
  }

  /**
   * Renders active grapple tether leashes on top of all entity sprites.
   */
  public static drawGrappleTethers(
    ctx: CanvasRenderingContext2D,
    characters: Character[],
    ppu: number,
    viewSettings: ViewSettings,
    getEffectivePos: (entity: GameObject) => { x: number; y: number; z: number }
  ): void {
    const useHover = viewSettings.verticalVisuals === "hover" || viewSettings.verticalVisuals === "both";
    const hoverScale = useHover ? viewSettings.visualAltitudeScale : 0;

    for (const char of characters) {
      if (!char.grappledTarget) continue;
      const target = char.grappledTarget;

      const charEffPos = getEffectivePos(char);
      const vx = char.visualOffset ? char.visualOffset.x : 0;
      const vy = char.visualOffset ? char.visualOffset.y : 0;
      const x = (charEffPos.x - vx) * ppu;
      const y = (charEffPos.y - vy - charEffPos.z * hoverScale) * ppu;

      const targetEffPos = getEffectivePos(target);
      const targetVx = target.visualOffset ? target.visualOffset.x : 0;
      const targetVy = target.visualOffset ? target.visualOffset.y : 0;
      const tx = (targetEffPos.x - targetVx) * ppu;
      const ty = (targetEffPos.y - targetVy - targetEffPos.z * hoverScale) * ppu;

      ctx.save();
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(tx, ty);
      ctx.strokeStyle = char.playerColor || "#f59e0b";
      ctx.lineWidth = 3.5;
      ctx.lineCap = "round";
      ctx.setLineDash([8, 5]);
      ctx.stroke();

      // Anchor dots
      ctx.beginPath();
      ctx.arc(x, y, 4, 0, Math.PI * 2);
      ctx.arc(tx, ty, 4, 0, Math.PI * 2);
      ctx.fillStyle = char.playerColor || "#f59e0b";
      ctx.fill();
      ctx.restore();
    }
  }

  private static _lastPsychokineticDrawMs: number = 0;
  private static _auraFadeStates: Map<
    string,
    {
      alpha: number;
      entity: GameObject;
      x: number;
      y: number;
      radiusPx: number;
      instability: number;
      seed: number;
      lowPower?: boolean;
    }
  > = new Map();
  private static _tkStreamFadeStates: Map<
    string,
    {
      alpha: number;
      char: Character;
      target: GameObject;
      sx: number;
      sy: number;
      tx: number;
      ty: number;
      startSpread: number;
      endSpread: number;
      instability: number;
      seed: number;
      lowPower?: boolean;
    }
  > = new Map();
  private static _flightStreamFadeStates: Map<
    string,
    {
      alpha: number;
      char: Character;
      sx: number;
      sy: number;
      gx: number;
      gy: number;
      startSpread: number;
      endSpread: number;
      instability: number;
      seed: number;
    }
  > = new Map();

  private static hashEntitySeed(id: string): number {
    let h = 2166136261;
    for (let i = 0; i < id.length; i++) {
      h ^= id.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return ((h >>> 0) % 10000) / 10000;
  }

  private static fract(x: number): number {
    return x - Math.floor(x);
  }

  /**
   * Draws a soft, organic wavy psychokinetic aura around an entity with subtle orbiting motes.
   */
  private static drawWavyAura(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    radiusPx: number,
    instability: number,
    nowSec: number,
    seed: number,
    intensityAlpha: number = 1.0,
    lowPower: boolean = false
  ): void {
    const clampedAlpha = Math.max(0, Math.min(1, intensityAlpha));
    if (clampedAlpha <= 0.005) return;

    // Low-power link-only state (below Telekinesis minEnergy cutoff):
    // Flat, desaturated pale lavender-gray dashed ring with no glow or orbiting motes.
    if (lowPower) {
      ctx.save();
      ctx.globalAlpha = clampedAlpha;
      ctx.beginPath();
      ctx.arc(x, y, radiusPx + 4.5, 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(176, 168, 202, 0.62)";
      ctx.lineWidth = 1.6;
      ctx.setLineDash([4, 4]);
      ctx.stroke();
      ctx.restore();
      return;
    }

    const phase = seed * Math.PI * 2;
    const segs = 36;

    ctx.save();
    ctx.globalAlpha = clampedAlpha;
    ctx.shadowColor = "rgba(168, 85, 247, 0.78)";
    ctx.shadowBlur = 10;

    // Outer wavy aura loop
    ctx.beginPath();
    const amp1 = 2.4 + instability * 4.2;
    const amp2 = 1.3 + instability * 2.2;
    for (let i = 0; i < segs; i++) {
      const theta = (i / segs) * Math.PI * 2;
      const r =
        radiusPx +
        5.5 +
        Math.sin(theta * 3 + nowSec * 3.8 + phase) * amp1 +
        Math.cos(theta * 5 - nowSec * 5.2 + phase * 1.7) * amp2;
      const px = x + Math.cos(theta) * r;
      const py = y + Math.sin(theta) * r;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.strokeStyle = "rgba(168, 85, 247, 0.58)";
    ctx.lineWidth = 2.5;
    ctx.stroke();

    // Inner counter-rotating shimmering wavy loop
    ctx.beginPath();
    const innerAmp1 = 1.7 + instability * 3.0;
    const innerAmp2 = 0.9 + instability * 1.5;
    for (let i = 0; i < segs; i++) {
      const theta = (i / segs) * Math.PI * 2;
      const r =
        radiusPx +
        3.2 +
        Math.sin(theta * 4 - nowSec * 4.6 + phase * 2.1) * innerAmp1 +
        Math.cos(theta * 6 + nowSec * 6.0 + phase) * innerAmp2;
      const px = x + Math.cos(theta) * r;
      const py = y + Math.sin(theta) * r;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.strokeStyle = "rgba(216, 180, 254, 0.85)";
    ctx.lineWidth = 1.4;
    ctx.shadowBlur = 6;
    ctx.stroke();

    // Subtle ambient aura motes orbiting the perimeter
    const moteCount = 5;
    for (let i = 0; i < moteCount; i++) {
      const h1 = EntityPass.fract(Math.sin((i + 1) * 12.9898 + seed * 78.233) * 43758.5453);
      const h2 = EntityPass.fract(Math.sin((i + 1) * 41.1234 + seed * 19.871) * 29431.1923);
      const speed = 1.1 + h1 * 1.2;
      const theta = (i / moteCount) * Math.PI * 2 + nowSec * speed * (i % 2 === 0 ? 1 : -1) + phase;
      const rMote = radiusPx + 4.0 + Math.sin(nowSec * 3.2 + h2 * 10) * (2.5 + instability * 3.5);
      const mx = x + Math.cos(theta) * rMote;
      const my = y + Math.sin(theta) * rMote;
      const alpha = 0.45 + 0.45 * (0.5 + 0.5 * Math.sin(nowSec * 5.0 + h1 * 12));
      const moteRadius = 1.3 + h2 * 0.9;

      ctx.fillStyle = `rgba(233, 213, 255, ${alpha.toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(mx, my, moteRadius, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }

  /**
   * Streams glowing stray psychokinetic particles from (sx, sy) toward (ex, ey) without any solid tether line.
   */
  private static drawStrayParticleStream(
    ctx: CanvasRenderingContext2D,
    sx: number,
    sy: number,
    ex: number,
    ey: number,
    startSpreadPx: number,
    endSpreadPx: number,
    count: number,
    instability: number,
    nowSec: number,
    seed: number,
    intensityAlpha: number = 1.0,
    lowPower: boolean = false
  ): void {
    const clampedIntensity = Math.max(0, Math.min(1, intensityAlpha));
    if (clampedIntensity <= 0.005) return;
    const dx = ex - sx;
    const dy = ey - sy;
    const len = Math.hypot(dx, dy);
    if (len < 2) return;

    const ux = dx / len;
    const uy = dy / len;
    const nx = -uy;
    const ny = ux;
    const colors = lowPower
      ? ["#b8b0cc", "#a198b8", "#c8c2d8"]
      : ["#c084fc", "#a855f7", "#e879f9", "#e9d5ff"];
    const effectiveCount = lowPower ? Math.max(2, Math.min(4, Math.round(count * 0.28))) : count;

    const sampleAt = (u: number, h1: number, h2: number, h3: number, h4: number) => {
      const lateralBias = (h1 - 0.5) * 2.0;
      const spread = (startSpreadPx * (1 - u) + endSpreadPx * u) * (lowPower ? 0.35 : 1.0);
      const waveFreq = 4.0 + h2 * 4.5;
      const strayAmp = (lowPower ? (1.8 + h3 * 3.5) : (5.0 + h3 * 12.0)) * (1.0 + instability * (lowPower ? 0.2 : 1.1));
      const sway = Math.sin(u * waveFreq + h4 * 12.0 + nowSec * (lowPower ? 0.6 : 1.5)) * strayAmp * Math.sin(u * Math.PI);
      const offset = lateralBias * spread + sway;
      return {
        x: sx + dx * u + nx * offset,
        y: sy + dy * u + ny * offset,
      };
    };

    ctx.save();
    if (lowPower) {
      // Faint passive dotted link line so link-only connection stays clearly readable
      ctx.globalAlpha = clampedIntensity * 0.32;
      ctx.strokeStyle = "rgba(176, 168, 202, 0.85)";
      ctx.lineWidth = 1.25;
      ctx.setLineDash([3, 6]);
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(ex, ey);
      ctx.stroke();
      ctx.setLineDash([]);
    } else {
      ctx.shadowColor = "rgba(192, 132, 252, 0.85)";
      ctx.shadowBlur = 7;
    }
    ctx.lineCap = "round";

    for (let i = 0; i < effectiveCount; i++) {
      const h1 = EntityPass.fract(Math.sin((i + 1) * 19.31 + seed * 91.7) * 43758.5453);
      const h2 = EntityPass.fract(Math.sin((i + 1) * 53.17 + seed * 37.9) * 29431.1923);
      const h3 = EntityPass.fract(Math.sin((i + 1) * 87.43 + seed * 61.3) * 15731.7431);
      const h4 = EntityPass.fract(Math.sin((i + 1) * 113.9 + seed * 13.1) * 63149.2817);

      const speed = (0.65 + h1 * 0.55) * (lowPower ? 0.35 : 1.0);
      const u = (nowSec * speed + h2 + i / effectiveCount) % 1.0;
      const alpha = Math.sin(u * Math.PI) * (lowPower ? 0.44 : 0.92) * clampedIntensity;
      if (alpha <= 0.02) continue;

      const head = sampleAt(u, h1, h2, h3, h4);
      const tailU = Math.max(0, u - (lowPower ? 0.028 : 0.045));
      const tail = sampleAt(tailU, h1, h2, h3, h4);
      const pRadius = lowPower ? (1.0 + h3 * 0.8) : (1.4 + h3 * 1.6);
      const color = colors[i % colors.length];

      // Short subtle glowing comet tail
      ctx.globalAlpha = alpha * 0.45;
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(1.0, pRadius * 0.95);
      ctx.beginPath();
      ctx.moveTo(tail.x, tail.y);
      ctx.lineTo(head.x, head.y);
      ctx.stroke();

      // Particle head
      ctx.globalAlpha = alpha;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(head.x, head.y, pRadius, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }

  /**
   * Draws wavy psychokinetic auras and stray flowing particles for active telekinesis and flight.
   * Smoothly fades in and out, deduplicates per entity (one aura even if both flying and using telekinesis),
   * and omits ground-projected ring graphics.
   */
  public static drawTelekinesisTethers(
    ctx: CanvasRenderingContext2D,
    characters: Character[],
    ppu: number,
    viewSettings: ViewSettings,
    getEffectiveObjectPosition: (obj: GameObject) => { x: number; y: number; z: number },
    arena?: Arena
  ): void {
    const useHover = viewSettings.verticalVisuals === "hover" || viewSettings.verticalVisuals === "both";
    const hoverScale = useHover ? viewSettings.visualAltitudeScale : 0;
    const nowMs = performance.now();
    const nowSec = nowMs * 0.001;
    const dtSec = EntityPass._lastPsychokineticDrawMs > 0
      ? Math.max(0, Math.min(0.05, (nowMs - EntityPass._lastPsychokineticDrawMs) / 1000))
      : 1 / 60;
    EntityPass._lastPsychokineticDrawMs = nowMs;

    const fadeInRate = 4.5;
    const fadeOutRate = 4.0;
    const activeAuraIds = new Set<string>();
    const activeTkStreamIds = new Set<string>();
    const activeFlightStreamIds = new Set<string>();

    const computeSurfaceBelow = (char: Character, charEffPos: { x: number; y: number; z: number }): number => {
      let surfaceZ = Math.max(0, char.supportingSurfaceHeight ?? 0, char.standingWall ? (arena?.wallHeight ?? 1.0) : 0);
      if (arena) {
        const zTol = charEffPos.z + 0.25;
        const rCheck = char.hasCollider ? char.colliderRadius : (char.colliderModule?.radius ?? 0.35);
        for (const wall of arena.walls) {
          if (wall.wallHeight > surfaceZ && wall.wallHeight <= zTol) {
            if (arena.testWallOverlap(charEffPos.x, charEffPos.y, rCheck, wall)) {
              surfaceZ = wall.wallHeight;
            }
          }
        }
      }
      return surfaceZ;
    };

    for (const char of characters) {
      const target = char.telekineticTarget;
      const isFlying = Boolean(
        char.flightModule &&
        char.flightModule.enabled &&
        (char.flightModule.isActivelyFlying ||
          (!char.isClimbing && char.controllerType === "remote" && char.position.z > (char.supportingSurfaceHeight ?? 0) + 0.08))
      );

      if (!target && !isFlying) continue;

      const charEffPos = getEffectiveObjectPosition(char);
      const charVx = char.visualOffset ? char.visualOffset.x : 0;
      const charVy = char.visualOffset ? char.visualOffset.y : 0;
      const cx = (charEffPos.x - charVx) * ppu;
      const cy = (charEffPos.y - charVy - charEffPos.z * hoverScale) * ppu;
      const charRadiusPx = Math.max(0.22, char.colliderRadius || 0.35) * ppu;
      const charSeed = EntityPass.hashEntitySeed(char.id || "char");

      const tkStability = char.telekinesisModule ? char.telekinesisModule.getStability(char.properties) : 0.85;
      const flStability = char.flightModule ? char.flightModule.getStability(char.properties) : 0.85;
      const combinedInstability = Math.max(
        0,
        target && isFlying
          ? Math.max(1.0 - tkStability, 1.0 - flStability)
          : target
            ? 1.0 - tkStability
            : 1.0 - flStability
      );

      const isRemoteChar = char.controllerType === "remote" || Boolean((char as any).isRemotePlayer);
      const isTkLowPower = isRemoteChar
        ? Boolean((char as any).isTkLowPowerRemote)
        : Boolean(char.telekinesisModule && char.telekinesisModule.isMovementSuppressed(char));

      // Register character aura ONCE (deduplicated across flight + telekinesis)
      activeAuraIds.add(char.id);
      const prevCharAura = EntityPass._auraFadeStates.get(char.id);
      EntityPass._auraFadeStates.set(char.id, {
        alpha: prevCharAura ? prevCharAura.alpha : 0,
        entity: char,
        x: cx,
        y: cy,
        radiusPx: charRadiusPx,
        instability: combinedInstability,
        seed: charSeed,
        lowPower: !isFlying && isTkLowPower,
      });

      // 1. Telekinesis effect: wavy aura around target + stray particles from character -> target
      //    (switches to calm desaturated dashed ring + sparse trickle when below minEnergy cutoff)
      if (target) {
        const targetEffPos = getEffectiveObjectPosition(target);
        const targetVx = target.visualOffset ? target.visualOffset.x : 0;
        const targetVy = target.visualOffset ? target.visualOffset.y : 0;
        const tx = (targetEffPos.x - targetVx) * ppu;
        const ty = (targetEffPos.y - targetVy - targetEffPos.z * hoverScale) * ppu;
        const targetRadiusPx = Math.max(0.18, target.colliderRadius || 0.25) * ppu;
        const targetSeed = EntityPass.hashEntitySeed(target.id || "target");
        const tkInstability = Math.max(0, 1.0 - tkStability);

        activeAuraIds.add(target.id);
        const prevTargetAura = EntityPass._auraFadeStates.get(target.id);
        EntityPass._auraFadeStates.set(target.id, {
          alpha: prevTargetAura ? prevTargetAura.alpha : 0,
          entity: target,
          x: tx,
          y: ty,
          radiusPx: targetRadiusPx,
          instability: tkInstability,
          seed: targetSeed,
          lowPower: isTkLowPower,
        });

        activeTkStreamIds.add(char.id);
        const prevTkStream = EntityPass._tkStreamFadeStates.get(char.id);
        EntityPass._tkStreamFadeStates.set(char.id, {
          alpha: prevTkStream ? prevTkStream.alpha : 0,
          char,
          target,
          sx: cx,
          sy: cy,
          tx,
          ty,
          startSpread: charRadiusPx * 0.45,
          endSpread: targetRadiusPx * 0.5,
          instability: tkInstability,
          seed: charSeed + targetSeed,
          lowPower: isTkLowPower,
        });
      }

      // 2. Flight effect: stray particles flowing downward from character -> ground below (no ground ring)
      if (isFlying) {
        const surfaceZ = computeSurfaceBelow(char, charEffPos);
        const gx = cx;
        const rawGy = hoverScale > 0.001
          ? (charEffPos.y - charVy - surfaceZ * hoverScale) * ppu
          : cy + charRadiusPx * 1.4;
        const gy = Math.max(cy + charRadiusPx * 0.9, rawGy);
        const flInstability = Math.max(0, 1.0 - flStability);

        activeFlightStreamIds.add(char.id);
        const prevFlightStream = EntityPass._flightStreamFadeStates.get(char.id);
        EntityPass._flightStreamFadeStates.set(char.id, {
          alpha: prevFlightStream ? prevFlightStream.alpha : 0,
          char,
          sx: cx,
          sy: cy + charRadiusPx * 0.2,
          gx,
          gy,
          startSpread: charRadiusPx * 0.45,
          endSpread: charRadiusPx * 0.85,
          instability: flInstability,
          seed: charSeed + 0.37,
        });
      }
    }

    // Advance & render all wavy auras (with smooth fade-in / fade-out)
    for (const [id, st] of EntityPass._auraFadeStates.entries()) {
      if (activeAuraIds.has(id)) {
        st.alpha = Math.min(1, st.alpha + dtSec * fadeInRate);
      } else {
        st.alpha = Math.max(0, st.alpha - dtSec * fadeOutRate);
        if (st.alpha <= 0.005) {
          EntityPass._auraFadeStates.delete(id);
          continue;
        }
        const eff = getEffectiveObjectPosition(st.entity);
        const evx = st.entity.visualOffset ? st.entity.visualOffset.x : 0;
        const evy = st.entity.visualOffset ? st.entity.visualOffset.y : 0;
        st.x = (eff.x - evx) * ppu;
        st.y = (eff.y - evy - eff.z * hoverScale) * ppu;
      }
      const smoothAlpha = st.alpha * st.alpha * (3 - 2 * st.alpha);
      EntityPass.drawWavyAura(ctx, st.x, st.y, st.radiusPx, st.instability, nowSec, st.seed, smoothAlpha, Boolean(st.lowPower));
    }

    // Advance & render all telekinesis stray particle streams
    for (const [id, st] of EntityPass._tkStreamFadeStates.entries()) {
      if (activeTkStreamIds.has(id)) {
        st.alpha = Math.min(1, st.alpha + dtSec * fadeInRate);
      } else {
        st.alpha = Math.max(0, st.alpha - dtSec * fadeOutRate);
        if (st.alpha <= 0.005) {
          EntityPass._tkStreamFadeStates.delete(id);
          continue;
        }
        const ce = getEffectiveObjectPosition(st.char);
        const cvx = st.char.visualOffset ? st.char.visualOffset.x : 0;
        const cvy = st.char.visualOffset ? st.char.visualOffset.y : 0;
        st.sx = (ce.x - cvx) * ppu;
        st.sy = (ce.y - cvy - ce.z * hoverScale) * ppu;

        const te = getEffectiveObjectPosition(st.target);
        const tvx = st.target.visualOffset ? st.target.visualOffset.x : 0;
        const tvy = st.target.visualOffset ? st.target.visualOffset.y : 0;
        st.tx = (te.x - tvx) * ppu;
        st.ty = (te.y - tvy - te.z * hoverScale) * ppu;
      }
      const smoothAlpha = st.alpha * st.alpha * (3 - 2 * st.alpha);
      const distPx = Math.hypot(st.tx - st.sx, st.ty - st.sy);
      const particleCount = Math.max(8, Math.min(18, Math.round(distPx / 20)));
      EntityPass.drawStrayParticleStream(
        ctx,
        st.sx,
        st.sy,
        st.tx,
        st.ty,
        st.startSpread,
        st.endSpread,
        particleCount,
        st.instability,
        nowSec,
        st.seed,
        smoothAlpha,
        Boolean(st.lowPower)
      );
    }

    // Advance & render all flight downward stray particle streams
    for (const [id, st] of EntityPass._flightStreamFadeStates.entries()) {
      if (activeFlightStreamIds.has(id)) {
        st.alpha = Math.min(1, st.alpha + dtSec * fadeInRate);
      } else {
        st.alpha = Math.max(0, st.alpha - dtSec * fadeOutRate);
        if (st.alpha <= 0.005) {
          EntityPass._flightStreamFadeStates.delete(id);
          continue;
        }
        const ce = getEffectiveObjectPosition(st.char);
        const cvx = st.char.visualOffset ? st.char.visualOffset.x : 0;
        const cvy = st.char.visualOffset ? st.char.visualOffset.y : 0;
        const rPx = Math.max(0.22, st.char.colliderRadius || 0.35) * ppu;
        const cx = (ce.x - cvx) * ppu;
        const cy = (ce.y - cvy - ce.z * hoverScale) * ppu;
        const surfaceZ = computeSurfaceBelow(st.char, ce);
        st.sx = cx;
        st.sy = cy + rPx * 0.2;
        st.gx = cx;
        st.gy = Math.max(cy + rPx * 0.9, hoverScale > 0.001 ? (ce.y - cvy - surfaceZ * hoverScale) * ppu : cy + rPx * 1.4);
      }
      const smoothAlpha = st.alpha * st.alpha * (3 - 2 * st.alpha);
      const flightDistPx = Math.hypot(st.gx - st.sx, st.gy - st.sy);
      const flightParticleCount = Math.max(6, Math.min(14, Math.round(flightDistPx / 16)));
      EntityPass.drawStrayParticleStream(
        ctx,
        st.sx,
        st.sy,
        st.gx,
        st.gy,
        st.startSpread,
        st.endSpread,
        flightParticleCount,
        st.instability,
        nowSec,
        st.seed,
        smoothAlpha
      );
    }
  }

  /**
   * Renders active Telepunch radiating psychokinetic waves using the Telepath visual language:
   * ease-out radiating wavy violet/fuchsia ribbons originating at a short focal point in front
   * of the caster, uniform-radius 3-layer cylindrical echo bands (minLayer..maxLayer) connected
   * by vertical shimmer curtains, and gently dissolving outward comet-tail particles.
   */
  public static drawTelepunchWaves(
    ctx: CanvasRenderingContext2D,
    characters: Character[],
    ppu: number,
    viewSettings: ViewSettings,
    getEffectiveObjectPosition: (obj: GameObject) => { x: number; y: number; z: number },
    arena?: Arena
  ): void {
    const useHover = viewSettings.verticalVisuals === "hover" || viewSettings.verticalVisuals === "both";
    const hoverScale = useHover ? viewSettings.visualAltitudeScale : 0;
    const nowMs = performance.now();
    const nowSec = nowMs * 0.001;
    const colors = ["#c084fc", "#a855f7", "#e879f9", "#e9d5ff"];

    for (const char of characters) {
      const mod = char.telepunchModule;
      if (!mod || mod.activeWaves.length === 0) continue;

      const charEffPos = getEffectiveObjectPosition(char);
      const charVx = char.visualOffset ? char.visualOffset.x : 0;
      const charVy = char.visualOffset ? char.visualOffset.y : 0;
      const casterCurX = (charEffPos.x - charVx) * ppu;
      const casterCurY = (charEffPos.y - charVy - charEffPos.z * hoverScale) * ppu;
      let hasExpiredVisualWave = false;

      for (const wave of mod.activeWaves) {
        const ageSec = wave.isVisualOnly
          ? Math.max(0, (nowMs - wave.createdAtMs) * 0.001)
          : wave.ageSec;
        const motion = TelepunchModule.evaluateWaveMotion(ageSec, wave.maxTravelDist, wave.waveSpeed);
        if (ageSec < 0 || ageSec >= motion.totalDurationSec) {
          if (wave.isVisualOnly) hasExpiredVisualWave = true;
          continue;
        }

        // Smooth 45ms ignition fade-in and progressive ease-out dissipation starting at 30% active travel
        const inT = Math.max(0, Math.min(1, ageSec / 0.045));
        const fadeIn = inT * inT * (3 - 2 * inT);
        const fadeStartSec = motion.activeDurationSec * 0.30;
        const fadeFrac =
          ageSec <= fadeStartSec
            ? 0
            : Math.max(
              0,
              Math.min(1, (ageSec - fadeStartSec) / Math.max(0.05, motion.totalDurationSec - fadeStartSec))
            );
        const fadeOut = Math.pow(1 - fadeFrac, 2.2);
        const tailSoftFade = Math.pow(1 - fadeFrac, 2.8);
        const smoothFade = fadeIn * fadeOut;
        if (smoothFade <= 0.008) continue;

        const baseAngle = Math.atan2(wave.dirY, wave.dirX);
        const halfArc = wave.arcHalfRad;
        const ox = wave.originX * ppu;
        const oy = (wave.originY - wave.originZ * hoverScale) * ppu;
        const frontR = Math.max(4, motion.visualDist * ppu);
        const widthTaper = 0.45 + 0.55 * smoothFade;
        const ampSoften = 0.5 + 0.5 * (1 - fadeFrac * 0.7);

        ctx.save();
        ctx.lineCap = "round";
        ctx.shadowColor = "rgba(192, 132, 252, 0.85)";
        ctx.shadowBlur = Math.max(2, 11 * (ppu / 32) * (0.25 + 0.75 * smoothFade));

        // 1. Short-duration focal point ignition + caster->origin psychokinetic particle burst
        if (ageSec < 0.16) {
          const ignT = 1.0 - ageSec / 0.16;
          const ignAlpha = ignT * ignT * smoothFade;
          EntityPass.drawWavyAura(
            ctx,
            ox,
            oy,
            Math.max(5, 0.24 * ppu * (0.7 + 0.5 * (1 - ignT))),
            0.35,
            nowSec,
            wave.seed + 0.11,
            ignAlpha * 0.9
          );
          EntityPass.drawStrayParticleStream(
            ctx,
            casterCurX,
            casterCurY,
            ox,
            oy,
            3,
            5,
            6,
            0.25,
            nowSec,
            wave.seed + 0.23,
            ignAlpha
          );
        }

        const drawWavyArcRibbon = (
          centerX: number,
          centerY: number,
          radiusPx: number,
          strokeStyle: string,
          lineWidth: number,
          ampScale: number,
          phaseOffset: number,
          alphaScale: number
        ) => {
          if (radiusPx < 3 || alphaScale <= 0.008) return;
          const steps = 28;
          ctx.globalAlpha = smoothFade * alphaScale;
          ctx.strokeStyle = strokeStyle;
          ctx.lineWidth = Math.max(0.6, lineWidth);
          ctx.beginPath();
          for (let i = 0; i <= steps; i++) {
            const frac = i / steps;
            const ang = baseAngle - halfArc + frac * (halfArc * 2);
            const endTaper = Math.sin(frac * Math.PI);
            const ripple =
              Math.sin(frac * Math.PI * 5 + nowSec * 14.0 + wave.seed * 25 + phaseOffset) *
              3.0 *
              ampScale *
              ampSoften +
              Math.cos(frac * Math.PI * 9 - nowSec * 10.0 + phaseOffset) * 1.5 * ampScale * ampSoften;
            const r = Math.max(2, radiusPx + ripple * endTaper);
            const px = centerX + Math.cos(ang) * r;
            const py = centerY + Math.sin(ang) * r;
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.stroke();
        };

        // 2. Leading + softly dissolving trailing harmonic wavy ribbons on caster's layer
        const trailAlphaScale = fadeIn * tailSoftFade;
        const trailFadeRel = smoothFade > 0.001 ? trailAlphaScale / smoothFade : 0;
        drawWavyArcRibbon(ox, oy, frontR, "#e9d5ff", 2.6 * widthTaper, 1.0, 0, 0.92);
        drawWavyArcRibbon(
          ox,
          oy,
          frontR * 0.80,
          "rgba(192, 132, 252, 0.85)",
          1.7 * widthTaper,
          0.85,
          1.7,
          0.68 * trailFadeRel
        );
        drawWavyArcRibbon(
          ox,
          oy,
          frontR * 0.58,
          "rgba(232, 121, 249, 0.65)",
          1.2 * widthTaper,
          0.7,
          3.1,
          0.46 * trailFadeRel
        );

        // 3. True 3-Layer Cylindrical Bands at UNIFORM horizontal radius (frontR = 1.0x)
        const lh = wave.layerHeight || arena?.wallHeight || 1.0;
        const minL = wave.minLayer ?? 1;
        const maxL = wave.maxLayer ?? minL;
        const origL = wave.originLayer ?? minL;
        const zBottom = (minL - 1) * lh;
        const zTop = Math.max(wave.originZ, (maxL - 1) * lh);

        if (hoverScale > 0.001) {
          for (let layer = minL; layer <= maxL; layer++) {
            if (layer === origL) continue;
            const zLayer = (layer - 1) * lh;
            if (Math.abs(zLayer - wave.originZ) <= 0.05) continue;
            const oyLayer = (wave.originY - zLayer * hoverScale) * ppu;
            const isUpper = layer > origL;
            const bandColor = isUpper ? "rgba(216, 180, 254, 0.85)" : "rgba(168, 85, 247, 0.85)";
            const echoColor = isUpper ? "rgba(216, 180, 254, 0.45)" : "rgba(168, 85, 247, 0.45)";
            const phase = isUpper ? 0.9 : 2.1;
            // Leading cylinder ring matches exact frontR (no spherical shrink)
            drawWavyArcRibbon(ox, oyLayer, frontR, bandColor, 1.65 * widthTaper, 0.85, phase, 0.58);
            drawWavyArcRibbon(
              ox,
              oyLayer,
              frontR * 0.78,
              echoColor,
              1.1 * widthTaper,
              0.7,
              phase + 1.4,
              0.32 * trailFadeRel
            );
          }

          // Vertical cylindrical shimmer curtain filaments across the front cylinder wall (minLayer..maxLayer)
          if (maxL > minL && zTop - zBottom > 0.05) {
            const filamentCount = 7;
            const prevBlur = ctx.shadowBlur;
            ctx.shadowBlur = Math.max(1, prevBlur * 0.55);
            for (let f = 0; f < filamentCount; f++) {
              const frac = f / (filamentCount - 1);
              const ang = baseAngle - halfArc + frac * (halfArc * 2);
              const swayX = Math.sin(nowSec * 9.0 + f * 1.3 + wave.seed * 19.0) * 1.8 * ampSoften;
              const px = ox + Math.cos(ang) * frontR + swayX;
              const groundYPx = wave.originY * ppu + Math.sin(ang) * frontR;
              const topY = groundYPx - zTop * hoverScale * ppu;
              const botY = groundYPx - zBottom * hoverScale * ppu;
              const isEdge = f === 0 || f === filamentCount - 1;

              const grad = ctx.createLinearGradient(px, topY, px, botY);
              grad.addColorStop(0, "rgba(216, 180, 254, 0)");
              grad.addColorStop(0.2, "rgba(216, 180, 254, 0.68)");
              grad.addColorStop(0.5, "rgba(232, 121, 249, 0.78)");
              grad.addColorStop(0.8, "rgba(168, 85, 247, 0.68)");
              grad.addColorStop(1, "rgba(168, 85, 247, 0)");

              ctx.globalAlpha = smoothFade * (isEdge ? 0.48 : 0.34);
              ctx.strokeStyle = grad;
              ctx.lineWidth = (isEdge ? 1.5 : 1.15) * widthTaper;
              ctx.beginPath();
              ctx.moveTo(px, topY);
              ctx.lineTo(px, botY);
              ctx.stroke();
            }
            ctx.shadowBlur = prevBlur;
          }
        }

        // 4. Outward streaming comet-tail particles uniformly spanning the 3-layer cylinder
        const pCount = 20;
        const tailScale = 1.0 - fadeFrac * 0.65;
        for (let i = 0; i < pCount; i++) {
          const h1 = EntityPass.fract(Math.sin((i + 1) * 17.13 + wave.seed * 89.3) * 43758.5453);
          const h2 = EntityPass.fract(Math.sin((i + 1) * 43.79 + wave.seed * 31.7) * 29431.1923);
          const h3 = EntityPass.fract(Math.sin((i + 1) * 79.37 + wave.seed * 59.1) * 15731.7431);
          const hZ = EntityPass.fract(Math.sin((i + 1) * 113.51 + wave.seed * 41.9) * 31991.4271);
          const ang = baseAngle + (h1 - 0.5) * 2.0 * halfArc;
          const uDist = Math.max(0.08, Math.min(1.0, 0.22 + 0.78 * h2));
          const rCur = frontR * uDist;
          const tailLen = (4 + h3 * 8) * tailScale;
          const rTail = Math.max(2, rCur - tailLen);
          const sway = Math.sin(nowSec * 12 + h2 * 10 + i) * 2.6 * ampSoften;
          const nx = -Math.sin(ang);
          const ny = Math.cos(ang);

          const pZ =
            hoverScale > 0.001 && maxL >= minL
              ? zBottom + hZ * Math.max(0, zTop - zBottom)
              : wave.originZ;
          const yBase = (wave.originY - pZ * hoverScale) * ppu;

          const hx = ox + Math.cos(ang) * rCur + nx * sway;
          const hy = yBase + Math.sin(ang) * rCur + ny * sway;
          const tx = ox + Math.cos(ang) * rTail + nx * sway * 0.5;
          const ty = yBase + Math.sin(ang) * rTail + ny * sway * 0.5;
          const pRadius = (1.2 + h3 * 1.4) * (0.55 + 0.45 * smoothFade);
          const color = colors[i % colors.length];
          const pAlpha = smoothFade * (0.4 + 0.5 * h2);

          if (tailLen > 1.2) {
            ctx.globalAlpha = pAlpha * 0.45 * tailScale;
            ctx.strokeStyle = color;
            ctx.lineWidth = Math.max(0.8, pRadius * 0.85);
            ctx.beginPath();
            ctx.moveTo(tx, ty);
            ctx.lineTo(hx, hy);
            ctx.stroke();
          }

          ctx.globalAlpha = pAlpha;
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.arc(hx, hy, Math.max(0.6, pRadius), 0, Math.PI * 2);
          ctx.fill();
        }

        ctx.restore();
      }

      if (hasExpiredVisualWave) {
        mod.activeWaves = mod.activeWaves.filter((w) => {
          if (!w.isVisualOnly) return true;
          const age = Math.max(0, (nowMs - w.createdAtMs) * 0.001);
          const m = TelepunchModule.evaluateWaveMotion(age, w.maxTravelDist, w.waveSpeed);
          return age < m.totalDurationSec;
        });
      }
    }
  }

  /**
   * Illustrates 3D roll angular velocity with rotated dash stripes and directional speed indicators.
   */
  public static drawRollIndicator(
    ctx: CanvasRenderingContext2D,
    obj: GameObject,
    x: number,
    y: number,
    renderRadius: number
  ): void {
    if (!obj.rollModule || !obj.rollModule.enabled) return;
    const roll = obj.rollModule;
    const wx = roll.angularVelocity.x;
    const wy = roll.angularVelocity.y;
    const wz = roll.angularVelocity.z;
    const wTotal = Math.hypot(wx, wy, wz);
    if (wTotal < 0.02) return;

    const wh = Math.hypot(wx, wy);
    const isPerfectVertical = wh < 0.05 * wTotal;
    const showArrows = !obj.isHeld && wTotal > 0.02;

    const strokeWidth = 2.5;
    const dashLen = 5;
    const dashGap = 4;

    ctx.save();

    if (isPerfectVertical) {
      const innerRadius = renderRadius * 0.50;
      const outerRadius = renderRadius * 0.88;
      const spinSign = wz !== 0 ? Math.sign(wz) : 1;

      ctx.beginPath();
      ctx.arc(x, y, innerRadius, 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(255, 255, 255, 0.5)";
      ctx.lineWidth = 1.8;
      ctx.setLineDash([]);
      ctx.stroke();

      if (showArrows) {
        this.drawFixedSpeedTriangles(ctx, x, y, outerRadius, outerRadius, 0, spinSign, renderRadius, true);
      }

      ctx.beginPath();
      ctx.arc(x, y, outerRadius, 0, Math.PI * 2);
      ctx.setLineDash([dashLen, dashGap]);
      ctx.lineDashOffset = -roll.visualPhase * outerRadius * spinSign;
      ctx.strokeStyle = "rgba(0, 0, 0, 0.45)";
      ctx.lineWidth = strokeWidth + 1.4;
      ctx.stroke();
      ctx.strokeStyle = "rgba(255, 255, 255, 0.98)";
      ctx.lineWidth = strokeWidth;
      ctx.stroke();
    } else {
      const rollDirAngle = Math.atan2(-wx, wy);
      const a = renderRadius * 0.90;
      const fz = Math.abs(wz) / wTotal;
      const b = a * Math.max(0.35, Math.pow(fz, 0.65));

      const vSurfX = wy;
      const vSurfY = -wx;
      const cosR = Math.cos(rollDirAngle);
      const sinR = Math.sin(rollDirAngle);

      const isHalf1Top = Math.abs(cosR) >= 0.25 ? cosR < 0 : false;
      const topStart = isHalf1Top ? 0 : Math.PI;
      const topEnd = isHalf1Top ? Math.PI : Math.PI * 2;
      const bottomStart = isHalf1Top ? Math.PI : 0;
      const bottomEnd = isHalf1Top ? Math.PI * 2 : Math.PI;

      const tanX = isHalf1Top ? -a * cosR : a * cosR;
      const tanY = isHalf1Top ? -a * sinR : a * sinR;
      const dotTan = tanX * vSurfX + tanY * vSurfY;

      const spinSign = dotTan >= 0 ? 1 : -1;
      const dashOffset = -spinSign * roll.visualPhase * a;

      if (showArrows) {
        this.drawFixedSpeedTriangles(ctx, x, y, a, b, rollDirAngle, spinSign, renderRadius, false, isHalf1Top);
      }

      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(rollDirAngle);

      ctx.beginPath();
      ctx.ellipse(0, 0, a, b, 0, topStart, topEnd);
      ctx.setLineDash([dashLen, dashGap]);
      ctx.lineDashOffset = dashOffset;
      ctx.strokeStyle = "rgba(0, 0, 0, 0.45)";
      ctx.lineWidth = strokeWidth + 1.4;
      ctx.stroke();
      ctx.strokeStyle = "rgba(255, 255, 255, 0.98)";
      ctx.lineWidth = strokeWidth;
      ctx.stroke();

      ctx.beginPath();
      ctx.ellipse(0, 0, a, b, 0, bottomStart, bottomEnd);
      ctx.strokeStyle = "rgba(255, 255, 255, 0.35)";
      ctx.lineWidth = 1.8;
      ctx.setLineDash([dashLen, dashGap]);
      ctx.lineDashOffset = dashOffset;
      ctx.stroke();

      ctx.restore();
    }

    ctx.restore();
  }

  private static drawRoundedTriangle(
    ctx: CanvasRenderingContext2D,
    x1: number, y1: number,
    x2: number, y2: number,
    x3: number, y3: number,
    radius: number
  ): void {
    ctx.beginPath();
    const midX = (x2 + x1) * 0.5;
    const midY = (y2 + y1) * 0.5;
    ctx.moveTo(midX, midY);
    ctx.arcTo(x1, y1, x3, y3, radius);
    ctx.arcTo(x3, y3, x2, y2, radius);
    ctx.arcTo(x2, y2, x1, y1, radius);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = "rgba(0, 0, 0, 0.5)";
    ctx.lineWidth = 1.1;
    ctx.stroke();
  }

  private static drawFixedSpeedTriangles(
    ctx: CanvasRenderingContext2D,
    centerX: number,
    centerY: number,
    a: number,
    b: number,
    rollDirAngle: number,
    spinSign: number,
    renderRadius: number,
    isUniformAlpha: boolean = false,
    isHalf1Top: boolean = false
  ): void {
    const fixedRate = 2.5;
    const fixedPhase = (performance.now() * 0.001 * fixedRate) % (Math.PI * 2);

    const numTriangles = renderRadius > 24 ? 3 : 2;
    const sliceAngle = (Math.PI * 2) / numTriangles;

    const L = Math.max(14, Math.min(22, renderRadius * 0.58));
    const W = Math.max(7, Math.min(12, renderRadius * 0.32));
    const cornerRadius = 1.2;

    const cosR = Math.cos(rollDirAngle);
    const sinR = Math.sin(rollDirAngle);
    const sSign = spinSign || 1;

    ctx.save();

    for (let k = 0; k < numTriangles; k++) {
      const t = (k * sliceAngle + sSign * fixedPhase) % (Math.PI * 2);

      const lx = a * Math.cos(t);
      const ly = b * Math.sin(t);
      const sx = centerX + lx * cosR - ly * sinR;
      const sy = centerY + lx * sinR + ly * cosR;

      const dlx = -a * Math.sin(t) * sSign;
      const dly = b * Math.cos(t) * sSign;
      const dsx = dlx * cosR - dly * sinR;
      const dsy = dlx * sinR + dly * cosR;
      const speed = Math.hypot(dsx, dsy);
      if (speed < 0.0001) continue;

      const tx = dsx / speed;
      const ty = dsy / speed;
      const nx = -ty;
      const ny = tx;

      const normT = ((t % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
      const isBrightArc = isHalf1Top
        ? (normT >= 0 && normT < Math.PI)
        : (normT >= Math.PI && normT < Math.PI * 2);
      const alpha = isUniformAlpha ? 0.90 : (isBrightArc ? 0.90 : 0.32);
      ctx.fillStyle = `rgba(255, 255, 255, ${alpha})`;

      const apexX = sx + tx * (L * 0.55);
      const apexY = sy + ty * (L * 0.55);

      const blX = sx - tx * (L * 0.45) + nx * (W * 0.50);
      const blY = sy - ty * (L * 0.45) + ny * (W * 0.50);
      const brX = sx - tx * (L * 0.45) - nx * (W * 0.50);
      const brY = sy - ty * (L * 0.45) - ny * (W * 0.50);

      this.drawRoundedTriangle(ctx, apexX, apexY, blX, blY, brX, brY, cornerRadius);
    }

    ctx.restore();
  }

  /**
   * Renders a clean, simple circular progress ring around a held consumable item when eating
   * (or partially eaten), placed cleanly outside the food sprite without obscuring it.
   */
  public static drawConsumableEatingRing(
    ctx: CanvasRenderingContext2D,
    obj: GameObject,
    allCharacters: Character[],
    x: number,
    y: number,
    renderRadius: number
  ): void {
    const cMod = obj.consumableModule || obj.foodModule;
    if (!cMod || !cMod.enabled) return;

    const holdingChar = allCharacters.find((c) => c.heldObject === obj || c.grappledTarget === obj || c.telekineticTarget === obj);
    if (!holdingChar) return;

    const isEating = Boolean(holdingChar.isUsingItem && holdingChar.canConsumeHeldObject());
    const isVomitGlob =
      obj.id.startsWith("vomit_glob_") ||
      (cMod.tag || "").trim().toLowerCase() === "vomit" ||
      (cMod.tag || "").trim().toLowerCase() === "barf";
    const isDepositingVomit = Boolean(
      holdingChar.isVomitDepositing &&
      (holdingChar.heldObject === obj || holdingChar.grappledTarget === obj) &&
      (isVomitGlob || cMod.tag === (holdingChar.vomitModule?.consumableTag || "vomit"))
    );
    const ratio = cMod.getRemainingRatio(obj.properties);

    // For unlimited items, they have infinite energy and never deplete — do NOT show a draining pie bar!
    if (cMod.unlimited) return;

    // Display if actively eating, actively depositing into a barf ball, or partially filled/eaten (remaining < total)
    if (!isEating && !isDepositingVomit && ratio >= 0.999) return;

    // Radius positioned cleanly outside the food sprite and stem/leaf (skip stem padding for barf balls / non-food)
    const hasFoodStem = !isVomitGlob && (cMod.tag ?? "food") === "food";
    const stemExtra = hasFoodStem ? Math.max(4, renderRadius * 0.45) : 0;
    const ringRadius = Math.max(renderRadius + stemExtra + 3, renderRadius + 5);

    ctx.save();

    // 1. Subtle, clean circular track ring
    ctx.beginPath();
    ctx.arc(x, y, ringRadius, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(15, 23, 42, 0.45)";
    ctx.lineWidth = 2.5;
    ctx.stroke();

    // 2. Active progress ring showing portion or infinite eating
    const activeColor = cMod.unlimited
      ? "#ff1493"
      : isDepositingVomit
        ? "#84cc16"
        : (isEating ? "#22c55e" : "rgba(34, 197, 94, 0.65)");
    const ringRatio = cMod.unlimited ? 1.0 : ratio;
    if (ringRatio > 0.005) {
      ctx.beginPath();
      ctx.arc(x, y, ringRadius, -Math.PI / 2, -Math.PI / 2 + ringRatio * Math.PI * 2, false);
      ctx.strokeStyle = activeColor;
      ctx.lineWidth = 2.5;
      ctx.lineCap = "round";
      if (isEating || isDepositingVomit) {
        ctx.shadowColor = activeColor;
        ctx.shadowBlur = 4;
      }
      ctx.stroke();
    }

    ctx.restore();
  }

  // Compatibility aliases
  public static drawConsumablePieForeground = EntityPass.drawConsumableEatingRing;
  public static drawConsumablePieBackground(): void { }
}
