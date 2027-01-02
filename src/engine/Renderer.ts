import { Arena } from "./Arena.js";
import { GameObject, Vector2D } from "./GameObject.js";
import { Character } from "../character/Character.js";
import { GhostSnapshot } from "../network/RelayClient.js";
import { TrajectoryRenderer } from "./rendering/TrajectoryRenderer.js";
import { LaserRenderer } from "./rendering/LaserRenderer.js";
import { ShadowPass } from "./rendering/ShadowPass.js";
import { WallRoofPass } from "./rendering/WallRoofPass.js";
import { EntityPass } from "./rendering/EntityPass.js";
import { HudOverlayPass } from "./rendering/HudOverlayPass.js";
import { RadarPass } from "./rendering/RadarPass.js";
import type { RadarVisibilityContext } from "./radar/RadarTracker.js";
import { evaluateWorldVisibility, type WorldVisibilityEvaluation } from "./sight/SightEvaluator.js";
import { sightSettingsStore } from "./sight/SightSettings.js";
import { radarSettingsStore } from "../ui/RadarSettings.js";
import { prefabManager } from "./prefab/PrefabManager.js";
import { BulletManager } from "./bullet/BulletManager.js";
import { RollMovementCapability } from "../character/capabilities/RollMovementCapability.js";
import { TelekinesisCapability } from "../character/capabilities/TelekinesisCapability.js";
import { ThrowCapability } from "../character/capabilities/ThrowCapability.js";
import type {
  TouchCharacterRingIndicator,
  TouchSwitchStageIndicator,
} from "../input/touch/TouchControlsRuntime.js";
import type { CanvasViewport } from "../ui/InputManager.js";

export type VerticalVisualMode = "bigger" | "hover" | "both";

export interface ViewSettings {
  verticalVisuals: VerticalVisualMode;
  visualAltitudeScale: number;
  cameraLookAheadEnabled: boolean;
  cameraLookAheadStrength: number;
  cameraLookAheadLerpSpeed: number;
  hudOpacity?: number;
}

export interface ActiveAimCursor {
  x: number;
  y: number;
  color: string;
  playerNumber: number;
  character: Character;
  isGamepad: boolean;
  aimMode?: "cursor" | "rawVector";
  boostVisual?: {
    stickX: number;
    stickY: number;
    threshold: number;
    isBoosted: boolean;
  } | null;
}

export interface SplitScreenPlayerView {
  playerNumber: number;
  playerName: string;
  playerColor: string;
  isKeyboard: boolean;
  character: Character;
  activeAimCursor?: ActiveAimCursor | null;
}

export interface RollbackPathPoint {
  x: number;
  y: number;
  z: number;
  tick: number;
}

export interface RollbackVisualData {
  type: "desync_tackle" | "pure_replay";
  targetName: string;
  startTick: number;
  endTick: number;
  timestamp: number;
  durationMs: number;
  radius: number;
  originalPath: RollbackPathPoint[];
  reconciledPath: RollbackPathPoint[];
  impactPos?: { x: number; y: number; z: number };
  deltaPos: number;
}

export interface LiveBufferTrailData {
  enabled: boolean;
  points: RollbackPathPoint[];
  targetDepthTick: number;
  radius: number;
  entityName: string;
}

export class Renderer {
  private ctx: CanvasRenderingContext2D;
  private trajectoryRenderer: TrajectoryRenderer;
  private laserRenderer: LaserRenderer;
  private radarPass: RadarPass = new RadarPass();
  public cameraSmoothedPositions: Map<string, { x: number; y: number }> = new Map();
  private cameraLookAheadOffsets: Map<string, { x: number; y: number; vx: number; vy: number; lastTimeMs: number }> = new Map();
  public isEditCameraActive: boolean = false;
  public isOnlineMode: boolean = false;
  public editCameraPos: { x: number; y: number } | null = null;
  private lastComputedCameraCenter: { x: number; y: number } = { x: 0, y: 0 };

  public viewSettings: ViewSettings = {
    verticalVisuals: "hover",
    visualAltitudeScale: 0.5,
    cameraLookAheadEnabled: true,
    cameraLookAheadStrength: 0.5,
    cameraLookAheadLerpSpeed: 0.14,
    hudOpacity: 0.70,
  };
  public showCollisionDebug = false;
  public showGhostClones = true;
  public globalCollisionMode: "dynamic" | "discrete" | "continuous" | "naive" = "dynamic";
  public historyBufferStatus?: { count: number; capacity: number };
  public islandStats?: { totalIslands: number; activeIslands: number; sleepingCount: number; totalEntities: number };
  public rollbackDiagnostics: RollbackVisualData | null = null;
  public showBufferTrail = false;
  public liveBufferTrail: LiveBufferTrailData | null = null;
  public timeDilation: number = 1.0;
  public clockSyncStatus?: import("../server/ServerJitterBuffer.js").ClockSyncPacket | null;
  public reconciliationStatus?: {
    totalReconciliations: number;
    totalSuccesses: number;
    lastResult?: import("./physics/PredictionReconciliation.js").ReconciliationResult | null;
  } | null;


  public resolutionScaleX = 1;
  public resolutionScaleY = 1;
  private logicalWidth = 1000;
  private logicalHeight = 700;

  public static readonly SPLIT_2P_VIEW_UNITS_W = 15;
  public static readonly SPLIT_QUAD_VIEW_UNITS_W = 18;

  public static computeSplitScreenPpu(vpW: number, isQuadrant: boolean): number {
    const targetUnitsW = isQuadrant
      ? Renderer.SPLIT_QUAD_VIEW_UNITS_W
      : Renderer.SPLIT_2P_VIEW_UNITS_W;
    return Math.max(12, vpW / targetUnitsW);
  }

  public setResolutionScale(scaleX: number, scaleY: number, logicalW: number, logicalH: number): void {
    this.resolutionScaleX = Math.max(0.25, Math.min(2, Number.isFinite(scaleX) ? scaleX : 1));
    this.resolutionScaleY = Math.max(0.25, Math.min(2, Number.isFinite(scaleY) ? scaleY : 1));
    this.logicalWidth = logicalW > 0 ? logicalW : this.ctx.canvas.width;
    this.logicalHeight = logicalH > 0 ? logicalH : this.ctx.canvas.height;
  }

  public getLogicalWidth(): number {
    return this.logicalWidth > 0 ? this.logicalWidth : this.ctx.canvas.width;
  }

  public getLogicalHeight(): number {
    return this.logicalHeight > 0 ? this.logicalHeight : this.ctx.canvas.height;
  }

  constructor(ctx: CanvasRenderingContext2D) {
    this.ctx = ctx;
    this.trajectoryRenderer = new TrajectoryRenderer(ctx);
    this.laserRenderer = new LaserRenderer(ctx);
  }

  public setVerticalVisualMode(mode: VerticalVisualMode): void {
    this.viewSettings.verticalVisuals = mode;
  }

  public setVisualAltitudeScale(scale: number): void {
    this.viewSettings.visualAltitudeScale = Math.max(0, Math.min(1, scale));
  }

  public setCameraLookAhead(enabled: boolean, strength?: number, lerpSpeed?: number): void {
    this.viewSettings.cameraLookAheadEnabled = Boolean(enabled);
    if (typeof strength === "number" && Number.isFinite(strength)) {
      this.viewSettings.cameraLookAheadStrength = Math.max(0, Math.min(1, strength));
    }
    if (typeof lerpSpeed === "number" && Number.isFinite(lerpSpeed)) {
      this.viewSettings.cameraLookAheadLerpSpeed = Math.max(0.01, Math.min(1, lerpSpeed));
    }
    if (!this.viewSettings.cameraLookAheadEnabled) {
      this.cameraLookAheadOffsets.clear();
    }
  }

  public getHoverScale(): number {
    const useHover = this.viewSettings.verticalVisuals === "hover" || this.viewSettings.verticalVisuals === "both";
    return useHover ? this.viewSettings.visualAltitudeScale : 0;
  }

  public getVisualPosition(entity: GameObject): { x: number; y: number } {
    const hoverScale = this.getHoverScale();
    const vx = entity.visualOffset ? entity.visualOffset.x : 0;
    const vy = entity.visualOffset ? entity.visualOffset.y : 0;
    return {
      x: entity.position.x - vx,
      y: entity.position.y - vy - entity.position.z * hoverScale,
    };
  }

  public beginEditCameraPan(arena: Arena): void {
    if (!this.isEditCameraActive || !this.editCameraPos) {
      const hasCenter = this.lastComputedCameraCenter.x !== 0 || this.lastComputedCameraCenter.y !== 0;
      this.editCameraPos = hasCenter
        ? { x: this.lastComputedCameraCenter.x, y: this.lastComputedCameraCenter.y }
        : { x: arena.width / 2, y: arena.height / 2 };
      this.isEditCameraActive = true;
    }
  }

  public panEditCamera(dxWorld: number, dyWorld: number, arena: Arena): void {
    this.beginEditCameraPan(arena);
    if (!this.editCameraPos) return;

    const vpW = this.getLogicalWidth();
    const vpH = this.getLogicalHeight();
    const ppu = Math.max(30, Math.min(60, vpW / 20));
    const viewWorldW = vpW / ppu;
    const viewWorldH = vpH / ppu;
    const halfViewW = viewWorldW / 2;
    const halfViewH = viewWorldH / 2;

    const nextX = this.editCameraPos.x + dxWorld;
    const nextY = this.editCameraPos.y + dyWorld;

    this.editCameraPos.x = arena.width > viewWorldW
      ? Math.max(halfViewW, Math.min(arena.width - halfViewW, nextX))
      : arena.width / 2;
    this.editCameraPos.y = arena.height > viewWorldH
      ? Math.max(halfViewH, Math.min(arena.height - halfViewH, nextY))
      : arena.height / 2;
  }

  public resetEditCamera(): void {
    this.isEditCameraActive = false;
    this.editCameraPos = null;
  }

  /**
   * Computes the camera viewport with border clamping and smooth tracking for a character.
   * Can advance the smoother during render preparation, or sample without advance during draw passes.
   */
  public computeCameraViewport(
    arena: Arena,
    char: Character | null,
    vpX: number = 0,
    vpY: number = 0,
    vpW: number = this.getLogicalWidth(),
    vpH: number = this.getLogicalHeight(),
    customPpu?: number,
    advanceSmoother: boolean = true
  ): CanvasViewport {
    const ppu = customPpu ?? Math.max(30, Math.min(60, vpW / 20));
    const viewWorldW = vpW / ppu;
    const viewWorldH = vpH / ppu;
    const halfViewW = viewWorldW / 2;
    const halfViewH = viewWorldH / 2;

    const camKey = char?.playerId || "single-cam";
    let targetCamX = arena.width / 2;
    let targetCamY = arena.height / 2;
    let charVisX = targetCamX;
    let charVisY = targetCamY;
    let maxSafeOffsetX = halfViewW;
    let maxSafeOffsetY = halfViewH;

    if (this.isEditCameraActive && this.editCameraPos) {
      targetCamX = this.editCameraPos.x;
      targetCamY = this.editCameraPos.y;
    } else if (char) {
      const hoverScale = this.getHoverScale();
      const charRadius = Math.max(0.35, char.colliderRadius || 0.44);
      charVisX = char.position.x;
      charVisY = char.position.y - (char.position.z || 0) * hoverScale;

      // Safe viewport margin so the character (+ altitude & name/HUD bars) always stays clearly visible on screen
      const safeMarginX = Math.min(halfViewW * 0.35, Math.max(1.3, charRadius * 2.0 + 0.6));
      const safeMarginY = Math.min(halfViewH * 0.35, Math.max(1.6, charRadius * 2.2 + 0.8));
      maxSafeOffsetX = Math.max(0, halfViewW - safeMarginX);
      maxSafeOffsetY = Math.max(0, halfViewH - safeMarginY);

      let smoothLead = this.cameraLookAheadOffsets.get(camKey);
      const nowCamMs = performance.now();
      if (!smoothLead) {
        smoothLead = { x: 0, y: 0, vx: 0, vy: 0, lastTimeMs: nowCamMs };
      }

      let desiredLeadX = 0;
      let desiredLeadY = 0;
      if (this.viewSettings.cameraLookAheadEnabled && this.viewSettings.cameraLookAheadStrength > 0.001) {
        const strength = Math.max(0, Math.min(1, this.viewSettings.cameraLookAheadStrength));
        const vx = char.velocity ? char.velocity.x : 0;
        const vy = char.velocity ? char.velocity.y : 0;
        const speed = Math.hypot(vx, vy);

        // Speed-scaled look-ahead: subtle at walk, moderate at sprint, strong at high roll speeds,
        // softly saturating via tanh against the full safe visibility bounds so the character stays on-screen.
        const leadTime = 0.04 + strength * 0.36; // 0.22s at 50%, 0.40s at 100%
        const speedGain = 0.65 + 0.35 * Math.min(2.2, speed / 12);
        const rawLeadX = vx * leadTime * speedGain;
        const rawLeadY = vy * leadTime * speedGain;

        if (maxSafeOffsetX > 0.01 && maxSafeOffsetY > 0.01) {
          const nx = rawLeadX / maxSafeOffsetX;
          const ny = rawLeadY / maxSafeOffsetY;
          const normMag = Math.hypot(nx, ny);
          if (normMag > 1e-4) {
            const satMag = Math.tanh(normMag);
            const scale = satMag / normMag;
            desiredLeadX = rawLeadX * scale;
            desiredLeadY = rawLeadY * scale;
          }
        }
      }

      if (advanceSmoother) {
        const dtSec = Math.max(1 / 240, Math.min(0.05, (nowCamMs - smoothLead.lastTimeMs) / 1000 || 1 / 60));
        smoothLead.lastTimeMs = nowCamMs;

        const lerpSlider = Math.max(0.01, Math.min(1.0, this.viewSettings.cameraLookAheadLerpSpeed));
        if (lerpSlider >= 0.995) {
          smoothLead.x = desiredLeadX;
          smoothLead.y = desiredLeadY;
          smoothLead.vx = 0;
          smoothLead.vy = 0;
        } else {
          // Exponentially mapped smoothTime (s=0.02 -> ~1.84s slow glide, s=0.14 -> ~1.1s, s=0.50 -> ~0.25s, s=0.80 -> ~0.07s)
          // Critically damped spring (2nd-order SmoothDamp) on the relative offset ONLY:
          // camera stays 1:1 anchored to char.position while the look-ahead offset glides smoothly with zero sharp direction kinks.
          const smoothTime = 2.0 * Math.pow(0.015, lerpSlider);
          const omega = 2.0 / smoothTime;
          const x = omega * dtSec;
          const exp = 1.0 / (1.0 + x + 0.48 * x * x + 0.235 * x * x * x);

          const dx = smoothLead.x - desiredLeadX;
          const dy = smoothLead.y - desiredLeadY;
          const tempX = (smoothLead.vx + omega * dx) * dtSec;
          const tempY = (smoothLead.vy + omega * dy) * dtSec;

          smoothLead.vx = (smoothLead.vx - omega * tempX) * exp;
          smoothLead.vy = (smoothLead.vy - omega * tempY) * exp;
          smoothLead.x = desiredLeadX + (dx + tempX) * exp;
          smoothLead.y = desiredLeadY + (dy + tempY) * exp;

          // Keep relative offset inside safe visibility bounds even during abrupt velocity reversals
          if (maxSafeOffsetX > 0.01 && maxSafeOffsetY > 0.01) {
            const cnx = smoothLead.x / maxSafeOffsetX;
            const cny = smoothLead.y / maxSafeOffsetY;
            const cMag = Math.hypot(cnx, cny);
            if (cMag > 1.0) {
              smoothLead.x /= cMag;
              smoothLead.y /= cMag;
            }
          }

          if (
            Math.hypot(smoothLead.x - desiredLeadX, smoothLead.y - desiredLeadY) < 0.001 &&
            Math.hypot(smoothLead.vx, smoothLead.vy) < 0.005
          ) {
            smoothLead.x = desiredLeadX;
            smoothLead.y = desiredLeadY;
            smoothLead.vx = 0;
            smoothLead.vy = 0;
          }
        }
      }
      this.cameraLookAheadOffsets.set(camKey, smoothLead);

      targetCamX = char.position.x + smoothLead.x;
      targetCamY = char.position.y + smoothLead.y;
    }

    const clampedCamX = arena.width > viewWorldW
      ? Math.max(halfViewW, Math.min(arena.width - halfViewW, targetCamX))
      : arena.width / 2;
    const clampedCamY = arena.height > viewWorldH
      ? Math.max(halfViewH, Math.min(arena.height - halfViewH, targetCamY))
      : arena.height / 2;

    let currentCam = this.cameraSmoothedPositions.get(camKey);
    const useLookAheadDirectTrack = Boolean(
      char &&
      !(this.isEditCameraActive && this.editCameraPos) &&
      this.viewSettings.cameraLookAheadEnabled &&
      this.viewSettings.cameraLookAheadStrength > 0.001
    );
    if (this.isEditCameraActive && this.editCameraPos) {
      currentCam = { x: clampedCamX, y: clampedCamY };
    } else if (!currentCam || Math.hypot(clampedCamX - currentCam.x, clampedCamY - currentCam.y) > 12) {
      currentCam = { x: clampedCamX, y: clampedCamY };
    } else if (advanceSmoother) {
      const dist = Math.hypot(clampedCamX - currentCam.x, clampedCamY - currentCam.y);
      if (useLookAheadDirectTrack && dist < 2.5) {
        // When velocity look-ahead is active, smoothLead already handles camera glide;
        // tracking directly avoids exponential trailing lag (-0.059 * v) that otherwise cancels high-speed lead.
        currentCam.x = clampedCamX;
        currentCam.y = clampedCamY;
      } else if (dist < 0.002) {
        currentCam.x = clampedCamX;
        currentCam.y = clampedCamY;
      } else {
        currentCam.x += (clampedCamX - currentCam.x) * 0.22;
        currentCam.y += (clampedCamY - currentCam.y) * 0.22;
      }
    }

    // Safety clamp: never let look-ahead or smoother lag push the tracked character outside the visible frame
    if (char && !(this.isEditCameraActive && this.editCameraPos)) {
      if (arena.width > viewWorldW && maxSafeOffsetX > 0) {
        const minCamX = Math.max(halfViewW, charVisX - maxSafeOffsetX);
        const maxCamX = Math.min(arena.width - halfViewW, charVisX + maxSafeOffsetX);
        if (minCamX <= maxCamX) {
          currentCam.x = Math.max(minCamX, Math.min(maxCamX, currentCam.x));
        }
      }
      if (arena.height > viewWorldH && maxSafeOffsetY > 0) {
        const minCamY = Math.max(halfViewH, charVisY - maxSafeOffsetY);
        const maxCamY = Math.min(arena.height - halfViewH, charVisY + maxSafeOffsetY);
        if (minCamY <= maxCamY) {
          currentCam.y = Math.max(minCamY, Math.min(maxCamY, currentCam.y));
        }
      }
    }

    this.cameraSmoothedPositions.set(camKey, currentCam);
    this.lastComputedCameraCenter = { x: currentCam.x, y: currentCam.y };

    const offsetX = vpX + vpW / 2 - currentCam.x * ppu;
    const offsetY = vpY + vpH / 2 - currentCam.y * ppu;

    return {
      x: vpX,
      y: vpY,
      width: vpW,
      height: vpH,
      scale: ppu,
      offsetX,
      offsetY,
    };
  }

  public render(
    arena: Arena,
    characterInput: Character | Character[],
    objects: GameObject[],
    selectedEntity?: GameObject | null,
    isEditMode = false,
    hoverEntity?: GameObject | null,
    targetGrabEntities?: GameObject | null | Map<Character, GameObject | null> | Set<GameObject>,
    isWallEditor = false,
    hoverWallTile?: { col: number; row: number } | null,
    ghostSnapshot?: GhostSnapshot | null,
    activeAimCursorsOrIsGamepad: boolean | ActiveAimCursor[] = false,
    legacyGamepadAimPos?: Vector2D | null,
    isPaused = false,
    localHeroCharacter?: Character | null,
    remoteOverrides?: Map<string, { x: number; y: number; z: number; facingAngle?: number; isClimbing?: boolean }>
  ): CanvasViewport {
    const ctx = this.ctx;
    const canvasW = this.getLogicalWidth();
    const canvasH = this.getLogicalHeight();

    const characters: Character[] = Array.isArray(characterInput)
      ? characterInput
      : (characterInput ? [characterInput] : []);

    const hero = localHeroCharacter !== undefined ? localHeroCharacter : (characters[0] || null);

    // Sample camera viewport without advancing smoother (was already advanced at start of frame)
    const vp = this.computeCameraViewport(arena, hero, 0, 0, canvasW, canvasH, undefined, false);

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = "#090d16";
    ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    ctx.setTransform(this.resolutionScaleX, 0, 0, this.resolutionScaleY, 0, 0);

    ctx.save();
    ctx.translate(vp.offsetX, vp.offsetY);

    let localSightEval: WorldVisibilityEvaluation | null = null;
    let sceneChars = characters;
    let sceneObjs = objects;
    const sightSettings = sightSettingsStore.getSettings();
    const useServerVisibility = this.isOnlineMode && sightSettings.serverWithholdOutOfView;
    if (!isEditMode && hero) {
      if (useServerVisibility) {
        sceneChars = characters.filter((c) => {
          if (c === hero) return true;
          const sv = (c as any)._serverVisibilityState;
          return sv !== "outOfView" && sv !== "prestream";
        });
        sceneObjs = objects.filter((o) => {
          const sv = (o as any)._serverVisibilityState;
          return sv !== "outOfView" && sv !== "prestream";
        });
      } else {
        const radarMode = radarSettingsStore.getModeForPlayer("primary");
        const camHalfDiag = Math.hypot(vp.width / Math.max(1, vp.scale), vp.height / Math.max(1, vp.scale)) * 0.5;
        const needLocalSight =
          radarMode !== "off" ||
          (sightSettings.visionMode !== "seeEverything" &&
            sightSettings.alwaysVisibleRadius < camHalfDiag + 2.5);
        if (needLocalSight && sightSettings.visionMode !== "seeEverything") {
          const viewerRadius = hero.hasCollider ? hero.colliderRadius : (hero.colliderModule?.radius ?? 0.35);
          const heroId = hero.playerId || hero.id || "player";
          const ownedIds = new Set<string>([heroId, hero.id]);
          if (hero.serverCharId) ownedIds.add(hero.serverCharId);
          localSightEval = evaluateWorldVisibility(
            [
              {
                id: heroId,
                x: hero.position.x,
                y: hero.position.y,
                z: hero.position.z,
                vx: hero.velocity?.x ?? 0,
                vy: hero.velocity?.y ?? 0,
                vz: hero.hasVerticalVelocity ? hero.verticalVelocity : 0,
                radius: viewerRadius,
              },
            ],
            ownedIds,
            characters,
            objects,
            arena,
            sightSettings,
            { enablePredictiveLookahead: false, remoteOverrides }
          );
          if (localSightEval.active) {
            sceneChars = characters.filter((c) => {
              if (c === hero) return true;
              if (this.isOnlineMode) {
                const sv = (c as any)._serverVisibilityState;
                if (sv === "outOfView" || sv === "prestream") return false;
              }
              const cid = c.playerId || c.id || "player";
              return !localSightEval!.outOfViewCharIds.has(cid);
            });
            sceneObjs = objects.filter((o) => {
              if (this.isOnlineMode) {
                const sv = (o as any)._serverVisibilityState;
                if (sv === "outOfView" || sv === "prestream") return false;
              }
              return !localSightEval!.outOfViewObjectIds.has(o.id);
            });
          } else if (this.isOnlineMode) {
            sceneChars = characters.filter((c) => {
              if (c === hero) return true;
              const sv = (c as any)._serverVisibilityState;
              return sv !== "outOfView" && sv !== "prestream";
            });
            sceneObjs = objects.filter((o) => {
              const sv = (o as any)._serverVisibilityState;
              return sv !== "outOfView" && sv !== "prestream";
            });
          }
        } else if (this.isOnlineMode) {
          sceneChars = characters.filter((c) => {
            if (c === hero) return true;
            const sv = (c as any)._serverVisibilityState;
            return sv !== "outOfView" && sv !== "prestream";
          });
          sceneObjs = objects.filter((o) => {
            const sv = (o as any)._serverVisibilityState;
            return sv !== "outOfView" && sv !== "prestream";
          });
        }
      }
    }

    this.renderArenaScene(
      arena,
      sceneChars,
      sceneObjs,
      vp.scale,
      selectedEntity,
      isEditMode,
      hoverEntity,
      targetGrabEntities,
      isWallEditor,
      hoverWallTile,
      ghostSnapshot,
      activeAimCursorsOrIsGamepad,
      legacyGamepadAimPos,
      isPaused,
      hero,
      remoteOverrides,
      false
    );

    ctx.restore();

    if (hero?.rollTriggerGauge?.active && !hero.isDying && !(hero as any).isAwaitingCharacterSelect) {
      this.drawRollTriggerGauge(hero, vp);
    }
    if (
      hero &&
      !hero.isDying &&
      !(hero as any).isAwaitingCharacterSelect &&
      Array.isArray((hero as any)._touchSwitchIndicators) &&
      (hero as any)._touchSwitchIndicators.length > 0
    ) {
      this.drawTouchSwitchStageIndicator(hero, vp);
    }
    if (!isEditMode && hero && !hero.isDying && !(hero as any).isAwaitingCharacterSelect) {
      const visCtx: RadarVisibilityContext = useServerVisibility
        ? { mode: "server" }
        : { mode: "local", evaluation: localSightEval, sightSettings };
      this.radarPass.render(
        ctx,
        arena,
        hero,
        characters,
        objects,
        vp,
        BulletManager.getInstance().bullets,
        this.getHoverScale(),
        false,
        remoteOverrides,
        visCtx
      );
    }

    return vp;
  }

  /**
   * Split Screen Renderer for 2–4 Local Players:
   * - 2 Players: Left and Right halves (vertical divider)
   * - 3–4 Players: 4 Quadrants in a 2x2 grid (P1 top-left, P2 top-right, P3 bottom-left, Q4 overview/waiting or P4)
   * Camera follows each character smoothly with arena border clamping.
   * Dedicated HP and Energy HUD is rendered directly inside each player's viewport.
   */
  public renderSplitScreen(
    arena: Arena,
    playerViews: SplitScreenPlayerView[],
    objects: GameObject[],
    ghostSnapshot?: GhostSnapshot | null,
    remoteOverrides?: Map<string, { x: number; y: number; z: number; facingAngle?: number; isClimbing?: boolean }>,
    targetGrabEntities?: GameObject | null | Map<Character, GameObject | null> | Set<GameObject>,
    isEditMode = false,
    hoverEntity?: GameObject | null,
    selectedEntity?: GameObject | null,
    allSceneCharacters?: Character[]
  ): CanvasViewport[] {
    const ctx = this.ctx;
    const canvasW = this.getLogicalWidth();
    const canvasH = this.getLogicalHeight();

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    // Deep slate background
    ctx.fillStyle = "#090d16";
    ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    ctx.setTransform(this.resolutionScaleX, 0, 0, this.resolutionScaleY, 0, 0);

    const isQuadrantMode = playerViews.length >= 3;
    const viewports: CanvasViewport[] = [];
    const splitSightSettings = sightSettingsStore.getSettings();
    const useServerVisibility = this.isOnlineMode && splitSightSettings.serverWithholdOutOfView;
    const allCharacters =
      allSceneCharacters && allSceneCharacters.length > 0
        ? allSceneCharacters
        : playerViews.map((pv) => pv.character);

    if (!isQuadrantMode) {
      // --- 2 Players: Left and Right Halves ---
      const vpW = canvasW / 2;
      const vpH = canvasH;
      const ppu = Renderer.computeSplitScreenPpu(vpW, false);

      for (let i = 0; i < 2; i++) {
        const pv = playerViews[i];
        if (!pv) continue;
        const vpX = i * vpW;
        const vp = this.computeCameraViewport(arena, pv.character, vpX, 0, vpW, vpH, ppu, false);
        viewports.push(vp);

        // 1. Clip and Render Viewport
        ctx.save();
        ctx.beginPath();
        ctx.rect(vpX, 0, vpW, vpH);
        ctx.clip();

        ctx.fillStyle = "rgba(15, 23, 42, 0.45)";
        ctx.fillRect(vpX, 0, vpW, vpH);

        ctx.translate(vp.offsetX, vp.offsetY);
        const activeAimCursors: ActiveAimCursor[] = pv.activeAimCursor ? [pv.activeAimCursor] : [];

        this.renderArenaScene(
          arena,
          allCharacters,
          objects,
          ppu,
          selectedEntity,
          isEditMode,
          hoverEntity,
          targetGrabEntities,
          false,
          null,
          ghostSnapshot,
          activeAimCursors,
          null,
          false,
          pv.character,
          remoteOverrides,
          true
        );
        ctx.restore();

        // 2. Viewport Header Overlay
        this.drawViewportHeader(ctx, vp, pv, ghostSnapshot);
        if (pv.character.rollTriggerGauge?.active && !pv.character.isDying && !(pv.character as any).isAwaitingCharacterSelect) {
          this.drawRollTriggerGauge(pv.character, vp);
        }
        if (
          !pv.character.isDying &&
          !(pv.character as any).isAwaitingCharacterSelect &&
          Array.isArray((pv.character as any)._touchSwitchIndicators) &&
          (pv.character as any)._touchSwitchIndicators.length > 0
        ) {
          this.drawTouchSwitchStageIndicator(pv.character, vp);
        }
        if (!isEditMode && !pv.character.isDying && !(pv.character as any).isAwaitingCharacterSelect) {
          const visCtx: RadarVisibilityContext = useServerVisibility
            ? { mode: "server" }
            : { mode: "local", sightSettings: splitSightSettings };
          this.radarPass.render(
            ctx,
            arena,
            pv.character,
            allCharacters,
            objects,
            vp,
            BulletManager.getInstance().bullets,
            this.getHoverScale(),
            true,
            remoteOverrides,
            visCtx
          );
        }
      }

      // Vertical Divider Line
      ctx.save();
      const divX = canvasW / 2;
      ctx.strokeStyle = "rgba(56, 189, 248, 0.45)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(divX, 0);
      ctx.lineTo(divX, canvasH);
      ctx.stroke();

      const cBadgeW = 140;
      const cBadgeH = 20;
      const cBadgeX = divX - cBadgeW / 2;
      const cBadgeY = 8;

      ctx.fillStyle = "rgba(15, 23, 42, 0.94)";
      ctx.beginPath();
      ctx.roundRect(cBadgeX, cBadgeY, cBadgeW, cBadgeH, 999);
      ctx.fill();

      ctx.strokeStyle = "rgba(56, 189, 248, 0.65)";
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.font = "bold 9px monospace";
      ctx.fillStyle = "#38bdf8";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("⚡ 2-PLAYER SPLIT", divX, cBadgeY + cBadgeH / 2);
      ctx.restore();

    } else {
      // --- 3–4 Players: 4 Quadrants (2x2 Grid) ---
      const vpW = canvasW / 2;
      const vpH = canvasH / 2;
      const ppu = Renderer.computeSplitScreenPpu(vpW, true);

      const quadOffsets = [
        { x: 0, y: 0 },         // Q0: Top-Left (P1)
        { x: vpW, y: 0 },       // Q1: Top-Right (P2)
        { x: 0, y: vpH },       // Q2: Bottom-Left (P3)
        { x: vpW, y: vpH },     // Q3: Bottom-Right (P4 or Overview/Waiting)
      ];

      for (let i = 0; i < 4; i++) {
        const vpX = quadOffsets[i].x;
        const vpY = quadOffsets[i].y;

        if (i < playerViews.length) {
          const pv = playerViews[i];
          const vp = this.computeCameraViewport(arena, pv.character, vpX, vpY, vpW, vpH, ppu, false);
          viewports.push(vp);

          // 1. Clip and Render
          ctx.save();
          ctx.beginPath();
          ctx.rect(vpX, vpY, vpW, vpH);
          ctx.clip();

          ctx.fillStyle = "rgba(15, 23, 42, 0.45)";
          ctx.fillRect(vpX, vpY, vpW, vpH);

          ctx.translate(vp.offsetX, vp.offsetY);
          const activeAimCursors: ActiveAimCursor[] = pv.activeAimCursor ? [pv.activeAimCursor] : [];

          this.renderArenaScene(
            arena,
            allCharacters,
            objects,
            ppu,
            selectedEntity,
            isEditMode,
            hoverEntity,
            targetGrabEntities,
            false,
            null,
            ghostSnapshot,
            activeAimCursors,
            null,
            false,
            pv.character,
            remoteOverrides,
            true
          );
          ctx.restore();

          // 2. Viewport Header
          this.drawViewportHeader(ctx, vp, pv, ghostSnapshot);
          if (pv.character.rollTriggerGauge?.active && !pv.character.isDying && !(pv.character as any).isAwaitingCharacterSelect) {
            this.drawRollTriggerGauge(pv.character, vp);
          }
          if (
            !pv.character.isDying &&
            !(pv.character as any).isAwaitingCharacterSelect &&
            Array.isArray((pv.character as any)._touchSwitchIndicators) &&
            (pv.character as any)._touchSwitchIndicators.length > 0
          ) {
            this.drawTouchSwitchStageIndicator(pv.character, vp);
          }
          if (!isEditMode && !pv.character.isDying && !(pv.character as any).isAwaitingCharacterSelect) {
            const visCtx: RadarVisibilityContext = useServerVisibility
              ? { mode: "server" }
              : { mode: "local", sightSettings: splitSightSettings };
            this.radarPass.render(
              ctx,
              arena,
              pv.character,
              allCharacters,
              objects,
              vp,
              BulletManager.getInstance().bullets,
              this.getHoverScale(),
              true,
              remoteOverrides,
              visCtx
            );
          }

        } else if (i === 3 && playerViews.length === 3) {
          // Q3: 3-Player mode - overview minimap & waiting banner
          const vp: CanvasViewport = {
            x: vpX,
            y: vpY,
            width: vpW,
            height: vpH,
            scale: ppu,
            offsetX: vpX,
            offsetY: vpY,
          };
          viewports.push(vp);
          this.renderWaitingQuadrant(arena, vp, allCharacters);
        }
      }

      // 4-Quadrant Divider Lines (Cross)
      ctx.save();
      ctx.strokeStyle = "rgba(56, 189, 248, 0.45)";
      ctx.lineWidth = 2;

      // Vertical line
      ctx.beginPath();
      ctx.moveTo(canvasW / 2, 0);
      ctx.lineTo(canvasW / 2, canvasH);
      ctx.stroke();

      // Horizontal line
      ctx.beginPath();
      ctx.moveTo(0, canvasH / 2);
      ctx.lineTo(canvasW, canvasH / 2);
      ctx.stroke();

      // Central glowing cross badge
      const cBadgeW = 140;
      const cBadgeH = 22;
      const cBadgeX = canvasW / 2 - cBadgeW / 2;
      const cBadgeY = canvasH / 2 - cBadgeH / 2;

      ctx.fillStyle = "rgba(15, 23, 42, 0.95)";
      ctx.beginPath();
      ctx.roundRect(cBadgeX, cBadgeY, cBadgeW, cBadgeH, 999);
      ctx.fill();

      ctx.strokeStyle = "rgba(56, 189, 248, 0.75)";
      ctx.lineWidth = 1.2;
      ctx.stroke();

      ctx.font = "bold 9px monospace";
      ctx.fillStyle = "#38bdf8";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("⚡ 4-PLAYER ARENA", canvasW / 2, canvasH / 2);
      ctx.restore();
    }

    return viewports;
  }

  private drawViewportHeader(
    ctx: CanvasRenderingContext2D,
    vp: CanvasViewport,
    pv: SplitScreenPlayerView,
    ghostSnapshot?: GhostSnapshot | null
  ): void {
    ctx.save();
    const badgeW = vp.width - 24;
    const badgeH = 24;
    const badgeX = vp.x + 12;
    const badgeY = vp.y + 6;

    ctx.fillStyle = "rgba(15, 23, 42, 0.92)";
    ctx.beginPath();
    ctx.roundRect(badgeX, badgeY, badgeW, badgeH, 5);
    ctx.fill();

    ctx.strokeStyle = `${pv.playerColor}88`;
    ctx.lineWidth = 1.2;
    ctx.stroke();

    const icon = pv.isKeyboard ? "⌨️" : "🎮";
    ctx.font = "bold 10px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
    ctx.fillStyle = pv.playerColor;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(`${icon} P${pv.playerNumber}: ${pv.playerName}`, badgeX + 8, badgeY + badgeH / 2);

    if (ghostSnapshot) {
      ctx.font = "9px monospace";
      ctx.fillStyle = "#94a3b8";
      ctx.textAlign = "right";
      const latencyStr = `${Math.round(ghostSnapshot.rttMs)}ms`;
      ctx.fillText(`RTT: ${latencyStr}`, badgeX + badgeW - 8, badgeY + badgeH / 2);
    }
    ctx.restore();
  }

  private renderWaitingQuadrant(
    arena: Arena,
    vp: CanvasViewport,
    allCharacters: Character[]
  ): void {
    const ctx = this.ctx;
    ctx.save();
    ctx.beginPath();
    ctx.rect(vp.x, vp.y, vp.width, vp.height);
    ctx.clip();

    // Dark sleek background
    ctx.fillStyle = "#070b14";
    ctx.fillRect(vp.x, vp.y, vp.width, vp.height);

    // Subtle radial gradient in center
    const cx = vp.x + vp.width / 2;
    const cy = vp.y + vp.height / 2;
    const bgGrad = ctx.createRadialGradient(cx, cy, 20, cx, cy, vp.width / 2);
    bgGrad.addColorStop(0, "rgba(56, 189, 248, 0.08)");
    bgGrad.addColorStop(1, "rgba(15, 23, 42, 0)");
    ctx.fillStyle = bgGrad;
    ctx.fillRect(vp.x, vp.y, vp.width, vp.height);

    // Minimap in upper area
    const mapPadding = 16;
    const mapAvailH = vp.height - 80;
    const mapAvailW = vp.width - mapPadding * 2;
    const mapScale = Math.min(mapAvailW / arena.width, mapAvailH / arena.height);
    const mapW = arena.width * mapScale;
    const mapH = arena.height * mapScale;
    const mapX = vp.x + (vp.width - mapW) / 2;
    const mapY = vp.y + 16;

    // Minimap border & floor
    ctx.fillStyle = "rgba(15, 23, 42, 0.9)";
    ctx.fillRect(mapX, mapY, mapW, mapH);
    ctx.strokeStyle = "rgba(56, 189, 248, 0.35)";
    ctx.lineWidth = 1;
    ctx.strokeRect(mapX, mapY, mapW, mapH);

    // Minimap walls
    ctx.fillStyle = "#334155";
    for (const w of arena.walls) {
      ctx.fillRect(mapX + w.x * mapScale, mapY + w.y * mapScale, w.width * mapScale, w.height * mapScale);
    }

    // Moving player dots on minimap
    for (const char of allCharacters) {
      if (char.isDying || (char as any).isAwaitingCharacterSelect) continue;
      const dotX = mapX + char.position.x * mapScale;
      const dotY = mapY + char.position.y * mapScale;
      const col = char.playerColor || char.color || "#ffffff";

      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(dotX, dotY, 4, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    // Waiting Card Banner
    const bannerH = 46;
    const bannerY = vp.y + vp.height - bannerH - 12;
    const bannerW = Math.min(vp.width - 32, 380);
    const bannerX = vp.x + (vp.width - bannerW) / 2;

    ctx.fillStyle = "rgba(15, 23, 42, 0.95)";
    ctx.beginPath();
    ctx.roundRect(bannerX, bannerY, bannerW, bannerH, 6);
    ctx.fill();

    ctx.strokeStyle = "rgba(56, 189, 248, 0.5)";
    ctx.lineWidth = 1.2;
    ctx.stroke();

    ctx.font = "bold 11px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
    ctx.fillStyle = "#38bdf8";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("👥 PLAYER 4 READY TO JOIN", cx, bannerY + 16);

    ctx.font = "10px monospace";
    ctx.fillStyle = "#94a3b8";
    ctx.fillText("Press Space on Keyboard or A on Gamepad", cx, bannerY + 32);

    ctx.restore();
  }

  /**
   * Helper to resolve the effective 3D position (x, y, z) of any GameObject or Character,
   * taking into account whether it is currently held by another character.
   */
  public getEffectiveObjectPosition(
    obj: GameObject,
    arena: Arena,
    characters?: Character[]
  ): { x: number; y: number; z: number } {
    let holder: Character | null = null;
    if (obj.heldBy instanceof Character) {
      holder = obj.heldBy;
    } else if ((obj as any).holder instanceof Character) {
      holder = (obj as any).holder;
    } else if (characters) {
      holder = characters.find((c) => c.heldObject === obj) || null;
    }

    if (holder) {
      return holder.calculateHeldObjectPosition(arena);
    }
    const tkVisualHolder = TelekinesisCapability.getVisualHeldByTkCaster(obj, arena, characters);
    if (tkVisualHolder) {
      return ThrowCapability.calculateHeldObjectPosition(tkVisualHolder, arena, obj);
    }
    return { x: obj.position.x, y: obj.position.y, z: obj.position.z };
  }

  /**
   * Internal common scene renderer. Renders the arena, entities, shadows, walls, aim trajectories, and ghosts.
   */
  public renderArenaScene(
    arena: Arena,
    characters: Character[],
    objects: GameObject[],
    ppu: number,
    selectedEntity?: GameObject | null,
    isEditMode = false,
    hoverEntity?: GameObject | null,
    targetGrabEntities?: GameObject | null | Map<Character, GameObject | null> | Set<GameObject>,
    isWallEditor = false,
    hoverWallTile?: { col: number; row: number } | null,
    ghostSnapshot?: GhostSnapshot | null,
    activeAimCursorsOrIsGamepad: boolean | ActiveAimCursor[] = false,
    legacyGamepadAimPos?: Vector2D | null,
    isPaused = false,
    localHeroCharacter?: Character | null,
    remoteOverrides?: Map<string, { x: number; y: number; z: number; facingAngle?: number; isClimbing?: boolean }>,
    isSplitScreenViewport = false
  ): void {
    const ctx = this.ctx;
    const character = localHeroCharacter || characters[0] || null;
    const visibleCharacters = characters.filter((c) => !c.isDying && !(c as any).isAwaitingCharacterSelect);

    // Helper to evaluate if a character is remote from the perspective of THIS view:
    // In split-screen mode: isolated to localHeroCharacter (other players hidden from this viewport's local HUD)
    // In shared single-screen mode: only network clients in remoteOverrides are remote (all local players render HUD)
    const isRemoteForThisView = (char: Character): boolean => {
      if (isSplitScreenViewport) {
        return localHeroCharacter ? char !== localHeroCharacter : false;
      }
      const isFlaggedRemote = Boolean((char as any).isRemotePlayer) || char.controllerType === "remote";
      return Boolean(
        isFlaggedRemote ||
        (remoteOverrides && (remoteOverrides.has(char.playerId) || (char.serverCharId && remoteOverrides.has(char.serverCharId))))
      );
    };

    // Helper to evaluate if a character is an actual network-remote player (NEVER true for local split-screen players)
    const isNetworkRemote = (char: Character): boolean => {
      const hasRemotePrefix = Boolean(
        char.playerId &&
        (char.playerId.startsWith("remote-") || char.playerId.startsWith("client-") || char.playerId.startsWith("client_"))
      );
      const isFlaggedRemote = Boolean((char as any).isRemotePlayer) || char.controllerType === "remote" || hasRemotePrefix;
      if (isSplitScreenViewport) {
        return isFlaggedRemote;
      }
      const hasOverride = Boolean(
        remoteOverrides &&
        (remoteOverrides.has(char.playerId) || (char.serverCharId && remoteOverrides.has(char.serverCharId)))
      );
      return Boolean((hasOverride && isFlaggedRemote) || isFlaggedRemote);
    };

    // Apply remote player state overrides if present, saving original transforms
    const savedTransforms: { char: Character; x: number; y: number; z: number; angle: number; climb: boolean }[] = [];
    if (remoteOverrides) {
      for (const char of characters) {
        if (localHeroCharacter && char === localHeroCharacter) continue;
        // Held characters are physically carried by their holder; never snap them back to lagged raw overrides
        const isHeldChar = Boolean(
          char.isHeld ||
          char.heldBy !== null ||
          characters.some((c) => c.heldObject === char)
        );
        if (isHeldChar) continue;
        const ovr =
          remoteOverrides.get(char.playerId) ??
          (char.serverCharId ? remoteOverrides.get(char.serverCharId) : undefined);
        if (ovr) {
          savedTransforms.push({
            char,
            x: char.position.x,
            y: char.position.y,
            z: char.position.z,
            angle: char.facingAngle,
            climb: char.isClimbing,
          });
          char.position.x = ovr.x;
          char.position.y = ovr.y;
          char.position.z = ovr.z;
          if (ovr.facingAngle !== undefined) char.facingAngle = ovr.facingAngle;
          if (ovr.isClimbing !== undefined) char.isClimbing = ovr.isClimbing;
        }
      }
    }

    try {
      // 1. Floor Grid / Surface in Units
      WallRoofPass.drawFloorGrid(ctx, arena, ppu);

      // 2. Entities sorting
      const allRenderables = [...visibleCharacters, ...objects];

      // Phase 8: Decay visual smoothing offset dampeners smoothly toward zero (0.70x / frame)
      for (const entity of allRenderables) {
        entity.decayVisualOffset(0.70);
      }

      allRenderables.sort((a, b) => {
        // Objects held by a character (or visually held via overlapping telekinesis) render ON TOP of that character at all times (antisymmetric)!
        const aHeldByB =
          (a.isHeld && a.heldBy === b) ||
          visibleCharacters.some((c) => c === b && c.heldObject === a) ||
          (b instanceof Character && TelekinesisCapability.isTargetVisuallyHeldByCaster(b, a, arena));
        const bHeldByA =
          (b.isHeld && b.heldBy === a) ||
          visibleCharacters.some((c) => c === a && c.heldObject === b) ||
          (a instanceof Character && TelekinesisCapability.isTargetVisuallyHeldByCaster(a, b, arena));
        if (aHeldByB && !bHeldByA) return 1;
        if (bHeldByA && !aHeldByB) return -1;

        // Primary: Objects at higher virtual position (height z) ALWAYS render on top
        if (Math.abs(a.position.z - b.position.z) > 0.001) {
          return a.position.z - b.position.z;
        }
        // Secondary: Objects with higher virtual y velocity render on top if at same elevation
        if (Math.abs(a.verticalVelocity - b.verticalVelocity) > 0.001) {
          return a.verticalVelocity - b.verticalVelocity;
        }
        // Tertiary: Higher y (closer to foreground) renders on top
        return a.position.y - b.position.y;
      });

      const useHover = this.viewSettings.verticalVisuals === "hover" || this.viewSettings.verticalVisuals === "both";

      // Compute visible world bounds once per frame for entity frustum culling (generous 3.5u margin)
      let visMinX = -Infinity;
      let visMaxX = Infinity;
      let visMinY = -Infinity;
      let visMaxY = Infinity;
      if (ppu > 0 && ctx.canvas.width > 0 && ctx.canvas.height > 0 && typeof ctx.getTransform === "function") {
        try {
          const m = ctx.getTransform();
          const det = m.a * m.d - m.b * m.c;
          if (Number.isFinite(det) && Math.abs(det) >= 1e-8) {
            const inv = m.inverse();
            const cw = ctx.canvas.width;
            const ch = ctx.canvas.height;
            const p1x = inv.e;
            const p1y = inv.f;
            const p2x = inv.a * cw + inv.e;
            const p2y = inv.b * cw + inv.f;
            const p3x = inv.c * ch + inv.e;
            const p3y = inv.d * ch + inv.f;
            const p4x = inv.a * cw + inv.c * ch + inv.e;
            const p4y = inv.b * cw + inv.d * ch + inv.f;
            const margin = 3.5;
            visMinX = Math.min(p1x, p2x, p3x, p4x) / ppu - margin;
            visMaxX = Math.max(p1x, p2x, p3x, p4x) / ppu + margin;
            visMinY = Math.min(p1y, p2y, p3y, p4y) / ppu - margin;
            visMaxY = Math.max(p1y, p2y, p3y, p4y) / ppu + margin;
          }
        } catch { }
      }

      // Single-pass cache of effective 3D position, held status, and frustum visibility
      const effPosMap = new Map<GameObject, { x: number; y: number; z: number }>();
      const heldSet = new Set<GameObject>();
      const inViewSet = new Set<GameObject>();
      const charHeldObjects = new Set<GameObject>();
      for (let i = 0; i < visibleCharacters.length; i++) {
        const ho = visibleCharacters[i].heldObject;
        if (ho) charHeldObjects.add(ho);
      }

      const groundRenderables: GameObject[] = [];
      const elevatedRenderables: GameObject[] = [];
      const elevatedThreshold = arena.wallHeight - 0.05;

      for (let i = 0; i < allRenderables.length; i++) {
        const entity = allRenderables[i];
        const effPos = this.getEffectiveObjectPosition(entity, arena, visibleCharacters);
        effPosMap.set(entity, effPos);

        const isHeld = Boolean(
          entity.isHeld ||
          entity.heldBy !== null ||
          ((entity as any).holder !== undefined && (entity as any).holder !== null) ||
          charHeldObjects.has(entity) ||
          TelekinesisCapability.getVisualHeldByTkCaster(entity, arena, visibleCharacters) !== null
        );
        if (isHeld) heldSet.add(entity);

        const entRadius = entity.hasCollider ? entity.colliderRadius : (entity.colliderModule?.radius ?? 0.35);
        const auraRadius = entity.damageAuraModule?.enabled ? entity.damageAuraModule.getDamageRadius(entity.properties) : 0;
        const pad = Math.max(entRadius, auraRadius);
        const isInView =
          (effPos.x + pad >= visMinX && effPos.x - pad <= visMaxX && effPos.y + pad >= visMinY && effPos.y - pad <= visMaxY) ||
          (entity.position.x + pad >= visMinX && entity.position.x - pad <= visMaxX && entity.position.y + pad >= visMinY && entity.position.y - pad <= visMaxY);
        if (isInView) {
          inViewSet.add(entity);
          if (effPos.z < elevatedThreshold) groundRenderables.push(entity);
          else elevatedRenderables.push(entity);
        }
      }

      const getCachedEffPos = (obj: GameObject): { x: number; y: number; z: number } =>
        effPosMap.get(obj) ?? this.getEffectiveObjectPosition(obj, arena, visibleCharacters);

      // 2. Ground Shadows & Hazard Auras (Rendered BELOW wall squares and entities)
      // Only the shadow fill is covered!
      for (const entity of allRenderables) {
        if (!inViewSet.has(entity) || heldSet.has(entity)) continue;

        // Draw Damage Aura zone on the floor if equipped
        if (entity.damageAuraModule && entity.damageAuraModule.enabled) {
          HudOverlayPass.drawDamageAura(ctx, entity, ppu);
        }
        ShadowPass.drawObjectGroundShadowFill(ctx, entity, arena, ppu, effPosMap.get(entity)!, this.viewSettings);
      }

      // 3. Wall Bases (squares representing the sides / front faces at ground level)
      WallRoofPass.drawWallBases(ctx, arena, ppu, this.viewSettings);

      // 3b. Wall Tile Preview (When in Wall Editor sub-mode)
      if (isWallEditor && hoverWallTile) {
        WallRoofPass.drawWallEditorHover(ctx, arena, hoverWallTile, ppu);
      }

      // 3c. Ground-Level Laser Blasts (Rendered BEFORE ground entities so objects at the same position render above the laser!)
      for (const char of visibleCharacters) {
        if (char.laserModule && (char.laserModule.isAiming || char.laserModule.isFiring)) {
          // Aiming guide line is private to the aiming client; other clients must not see it
          if (!char.laserModule.isFiring && isRemoteForThisView(char)) continue;
          const isElevated = char.position.z >= arena.wallHeight - 0.05;
          if (!isElevated) {
            this.laserRenderer.drawLaser(char, ppu, arena, this.viewSettings);
          }
        }
      }

      // 3d. Ground-Level Melee Punch & Ground Slam Strike Effects (Rendered BEFORE ground entities so characters and objects render above the visual)
      for (const char of visibleCharacters) {
        if (char.meleeModule) {
          const isElevated = char.position.z >= arena.wallHeight - 0.05;
          if (!isElevated) {
            this.drawMeleeEffect(char, ppu, arena);
          }
        }
        if (char.slamModule) {
          this.drawSlamEffect(char, ppu, arena, false);
        }
        if (char.flightModule) {
          this.drawFlightDashEffect(char, ppu, arena, false);
        }
      }

      // 4. Ground Entities (z < wallHeight)
      // Rendered before wall tops so top of wall renders OVER ground objects!
      for (const entity of groundRenderables) {
        const effPos = effPosMap.get(entity)!;
        if (entity instanceof Character) {
          EntityPass.drawCharacter(
            ctx, entity, visibleCharacters, ppu, arena, this.viewSettings, effPos,
            Renderer.getAltitudeScale, Renderer.isEntityOnLayer2,
            targetGrabEntities, localHeroCharacter, isSplitScreenViewport, remoteOverrides
          );
        } else {
          EntityPass.drawFreebodyObject(
            ctx, entity, visibleCharacters, ppu, targetGrabEntities, arena, this.viewSettings, effPos,
            Renderer.getAltitudeScale, Renderer.isEntityOnLayer2,
            localHeroCharacter, isSplitScreenViewport, remoteOverrides
          );
        }
      }

      // 5. Top of Walls (squares representing the tops - renders OVER ground objects and ground shadows!)
      const activeAimTargets: { x: number; y: number; z?: number }[] = [];
      for (const char of visibleCharacters) {
        if (isRemoteForThisView(char)) continue;
        const isAiBot = char.controllerType === "ai" || char.role === "local_ai" || char.role === "remote_ai";

        const isHoldingGun = Boolean(
          char.heldObject?.gunModule &&
          char.heldObject.gunModule.enabled &&
          !(char.isChargingThrow || char.isAimingWallClear || char.isHoldingThrowRelease || char.isTriggerPullThrowing)
        );
        if (!isAiBot && char.activeTrajectory?.landPoint && !isHoldingGun) {
          activeAimTargets.push({
            x: char.activeTrajectory.landPoint.x,
            y: char.activeTrajectory.landPoint.y,
            z: char.activeTrajectory.landPoint.z ?? char.activeTrajectory.targetSurfaceHeight ?? 0,
          });
        }

        if (char.laserModule && (char.laserModule.isAiming || char.laserModule.isFiring)) {
          if (char.laserModule.currentEndpoint) {
            activeAimTargets.push({
              x: char.laserModule.currentEndpoint.x,
              y: char.laserModule.currentEndpoint.y,
              z: char.laserModule.currentEndpoint.z,
            });
          }
        }
      }

      if (Array.isArray(activeAimCursorsOrIsGamepad)) {
        for (const cursor of activeAimCursorsOrIsGamepad) {
          if (cursor.character && (isRemoteForThisView(cursor.character) || cursor.character.isDying || (cursor.character as any).isAwaitingCharacterSelect)) continue;
          activeAimTargets.push({ x: cursor.x, y: cursor.y, z: 0 });
        }
      }

      WallRoofPass.drawWallTops(
        ctx,
        arena,
        ppu,
        allRenderables,
        this.viewSettings,
        getCachedEffPos,
        activeAimTargets
      );

      // 6. Wall-Top Shadows (for entities hovering above walls - rendered on wall tops BEFORE elevated entities)
      for (const entity of allRenderables) {
        if (!inViewSet.has(entity) || heldSet.has(entity)) continue;
        ShadowPass.drawObjectWallTopShadowFill(ctx, entity, arena, ppu, effPosMap.get(entity)!, this.viewSettings);
      }

      // 6b. Elevated Laser Blasts (Rendered AFTER wall tops, but BEFORE elevated entities so elevated objects render above the laser!)
      for (const char of visibleCharacters) {
        if (char.laserModule && (char.laserModule.isAiming || char.laserModule.isFiring)) {
          // Aiming guide line is private to the aiming client; other clients must not see it
          if (!char.laserModule.isFiring && isRemoteForThisView(char)) continue;
          const isElevated = char.position.z >= arena.wallHeight - 0.05;
          if (isElevated) {
            this.laserRenderer.drawLaser(char, ppu, arena, this.viewSettings);
          }
        }
      }

      // 6c. Elevated Melee Punch & Ground Slam Strike Effects (Rendered AFTER wall tops, but BEFORE elevated entities)
      for (const char of visibleCharacters) {
        if (char.meleeModule) {
          const isElevated = char.position.z >= arena.wallHeight - 0.05;
          if (isElevated) {
            this.drawMeleeEffect(char, ppu, arena);
          }
        }
        if (char.slamModule) {
          this.drawSlamEffect(char, ppu, arena, true);
        }
        if (char.flightModule) {
          this.drawFlightDashEffect(char, ppu, arena, true);
        }
      }

      // 7. Elevated Entities (z >= wallHeight)
      // Standing on the wall roof or flying in the air above walls (renders ON TOP of wall shadows)
      for (const entity of elevatedRenderables) {
        const effPos = effPosMap.get(entity)!;
        if (entity instanceof Character) {
          EntityPass.drawCharacter(
            ctx, entity, visibleCharacters, ppu, arena, this.viewSettings, effPos,
            Renderer.getAltitudeScale, Renderer.isEntityOnLayer2,
            targetGrabEntities, localHeroCharacter, isSplitScreenViewport, remoteOverrides
          );
        } else {
          EntityPass.drawFreebodyObject(
            ctx, entity, visibleCharacters, ppu, targetGrabEntities, arena, this.viewSettings, effPos,
            Renderer.getAltitudeScale, Renderer.isEntityOnLayer2,
            localHeroCharacter, isSplitScreenViewport, remoteOverrides
          );
        }
      }

      // 7b. Active Grapple & Telekinesis Tethers (Renders ON TOP of all ground and elevated entity sprites!)
      EntityPass.drawGrappleTethers(
        ctx,
        visibleCharacters,
        ppu,
        this.viewSettings,
        getCachedEffPos
      );
      EntityPass.drawTelekinesisTethers(
        ctx,
        visibleCharacters,
        ppu,
        this.viewSettings,
        getCachedEffPos,
        arena
      );
      EntityPass.drawTelepunchWaves(
        ctx,
        visibleCharacters,
        ppu,
        this.viewSettings,
        getCachedEffPos,
        arena
      );

      // 8. Collider Position Outlines (Renders ON TOP OF EVERYTHING - only the shadow fill is covered!)
      for (const entity of allRenderables) {
        if (!inViewSet.has(entity) || heldSet.has(entity)) continue;
        ShadowPass.drawObjectColliderPositionOutline(
          ctx, entity, arena, ppu, effPosMap.get(entity)!, this.viewSettings, Renderer.getAltitudeScale
        );
      }

      // 9. Vertical connector lines for elevated entities (renders OVER objects and character!)
      if (useHover) {
        for (const entity of allRenderables) {
          if (!inViewSet.has(entity) || heldSet.has(entity)) continue;
          ShadowPass.drawVerticalConnectorLine(ctx, entity, arena, ppu, effPosMap.get(entity)!, this.viewSettings);
        }
      }

      // 9b. Render active ballistic bullet projectiles and vapor streaks
      BulletManager.getInstance().render(ctx, ppu, arena, this.viewSettings);

      // 10. Trajectory Lines and Aim Cursors
      // First: render active trajectories for any character holding an object
      for (const char of visibleCharacters) {
        // Do NOT show throw trajectory and destination marker to a remote client / other screen
        if (isRemoteForThisView(char)) continue;
        const isAiBot = char.controllerType === "ai" || char.role === "local_ai" || char.role === "remote_ai";
        if (isAiBot) continue;

        const isLaserMode = Boolean(
          char.isLaserAiming ||
          char.isLaserFiring ||
          (char.laserModule && (char.laserModule.isAiming || char.laserModule.isFiring))
        );
        const isHoldingGun = Boolean(
          (char.heldObject?.gunModule && char.heldObject.gunModule.enabled) ||
          (char.telekineticTarget?.gunModule && char.telekineticTarget.gunModule.enabled && char.isTelekineticObjectControl)
        );
        const isThrowOverride = isHoldingGun && Boolean(
          char.isChargingThrow ||
          char.isAimingWallClear ||
          char.isHoldingThrowRelease ||
          char.isTriggerPullThrowing ||
          char.isPowerThrowCharging ||
          char.isAimingTrajectory ||
          char.isVomitAiming ||
          (char as any).isChargingVomit ||
          (char as any).isHoldingVomitRelease
        );
        if (char.activeTrajectory && !isLaserMode && (!isHoldingGun || isThrowOverride)) {
          // Is this character's cursor currently unhidden and visible?
          const cursor = Array.isArray(activeAimCursorsOrIsGamepad)
            ? activeAimCursorsOrIsGamepad.find((c) => c.character === char)
            : null;
          const cursorTarget = cursor ? { x: cursor.x, y: cursor.y } : null;
          this.trajectoryRenderer.drawTrajectory(char.activeTrajectory, ppu, arena, this.viewSettings, cursorTarget, char);
        }
        // Always draw gun ballistic trajectory when holding a gun and not aiming some other ability
        if (!isEditMode && !char.isDying && !(char as any).isAwaitingCharacterSelect) {
          const activeGunObj =
            (char.heldObject?.gunModule && char.heldObject.gunModule.enabled ? char.heldObject : null) ||
            (char.telekineticTarget?.gunModule &&
              char.telekineticTarget.gunModule.enabled &&
              !(char as any).isTkRawAimLocked &&
              (char.isTelekineticObjectControl || (char as any).isHoldingTkGunFire)
              ? char.telekineticTarget
              : null);
          const isAimingOtherAbility = Boolean(
            isLaserMode ||
            isThrowOverride ||
            char.flightModule?.isAimingDash ||
            char.isChargingShove
          );
          const isCancelZoneNow = char.isThrowCancelZone || Boolean((char as any).isVomitCancelZone);
          const canShootGunNow = (char as any).canShootInCurrentStage !== false;
          if (
            activeGunObj?.gunModule &&
            !isAimingOtherAbility &&
            canShootGunNow &&
            !(activeGunObj === char.telekineticTarget && isCancelZoneNow)
          ) {
            const isRemoteGun = activeGunObj === char.telekineticTarget;
            const gunEmitter = isRemoteGun ? activeGunObj : char;
            const gunEmitterZ = gunEmitter.position.z ?? 0;
            const gunHoverScale = (this.viewSettings.verticalVisuals === "hover" || this.viewSettings.verticalVisuals === "both")
              ? (arena.visualAltitudeScale ?? 0.5)
              : 0;
            const cursor = Array.isArray(activeAimCursorsOrIsGamepad)
              ? activeAimCursorsOrIsGamepad.find((c) => c.character === char)
              : null;
            const useCursorForGunTraj = Boolean(
              cursor && (char as any)._lastControlDevice !== "touch"
            );
            let gunTrajAim: { x: number; y: number };
            if (useCursorForGunTraj && cursor) {
              gunTrajAim = { x: cursor.x, y: cursor.y };
            } else {
              const aimAngle = isRemoteGun
                ? (typeof (char as any)._activeGunAimAngle === "number"
                  ? (char as any)._activeGunAimAngle
                  : ((activeGunObj as any).facingAngle ?? char.facingAngle ?? 0))
                : (typeof (char as any)._lockedGunAimAngle === "number"
                  ? (char as any)._lockedGunAimAngle
                  : (typeof (char as any)._activeGunAimAngle === "number"
                    ? (char as any)._activeGunAimAngle
                    : (char.facingAngle ?? 0)));
              const projDist = Math.max(arena.width, arena.height, 25);
              gunTrajAim = {
                x: gunEmitter.position.x + Math.cos(aimAngle) * projDist,
                y: gunEmitter.position.y + Math.sin(aimAngle) * projDist - gunEmitterZ * gunHoverScale,
              };
            }
            const gunTraj = BulletManager.getInstance().calculateBulletTrajectory(
              char,
              activeGunObj.gunModule,
              gunTrajAim,
              arena,
              activeGunObj
            );
            this.trajectoryRenderer.drawGunTrajectory(
              gunTraj,
              ppu,
              this.viewSettings,
              activeGunObj.gunModule.bulletColor || (cursor?.color ?? char.playerColor)
            );
          }
        }
        if (char.flightModule?.isAimingDash && char.activeDashPreview) {
          this.drawFlightDashAimPreview(char, ppu, arena);
        }
        if (
          char.showRollTrajectory &&
          char.locomotionMode === "roll" &&
          char.rollMovementModule &&
          !char.isDying &&
          !(char as any).isAwaitingCharacterSelect
        ) {
          this.drawRollTrajectory(char, ppu, arena, visibleCharacters, objects);
        }
        if (
          char.telepunchAimPreview?.active &&
          char.telepunchModule?.enabled &&
          !char.telepunchModule.isBlockedByHeldItem(char) &&
          !char.isDying &&
          !(char as any).isAwaitingCharacterSelect
        ) {
          this.drawTelepunchAimPreview(char, ppu, arena, visibleCharacters);
        }
        if (
          !isRemoteForThisView(char) &&
          !char.isDying &&
          !(char as any).isAwaitingCharacterSelect &&
          Array.isArray((char as any)._touchCharacterRings) &&
          (char as any)._touchCharacterRings.length > 0
        ) {
          this.drawTouchCharacterRings(char);
        }
      }

      // Second: render aim cursors (only for unhidden cursors belonging to the local client)
      if (Array.isArray(activeAimCursorsOrIsGamepad)) {
        for (const cursor of activeAimCursorsOrIsGamepad) {
          const cChar = cursor.character;
          if (isRemoteForThisView(cChar) || cChar.isDying || (cChar as any).isAwaitingCharacterSelect) continue;

          const cursorX = cursor.x * ppu;
          const cursorY = cursor.y * ppu;

          const isCursorHoldingGun = Boolean(
            (cChar.heldObject?.gunModule && cChar.heldObject.gunModule.enabled) ||
            (cChar.telekineticTarget?.gunModule && cChar.telekineticTarget.gunModule.enabled && cChar.isTelekineticObjectControl)
          );
          const isCursorThrowOverride = isCursorHoldingGun && Boolean(
            cChar.isChargingThrow ||
            cChar.isAimingWallClear ||
            cChar.isHoldingThrowRelease ||
            cChar.isTriggerPullThrowing ||
            cChar.isPowerThrowCharging ||
            cChar.isAimingTrajectory ||
            cChar.isVomitAiming ||
            (cChar as any).isChargingVomit ||
            (cChar as any).isHoldingVomitRelease
          );

          const isCursorLaserMode = Boolean(
            cChar.isLaserAiming ||
            cChar.isLaserFiring ||
            (cChar.laserModule && (cChar.laserModule.isAiming || cChar.laserModule.isFiring))
          );

          const cursorAimMode = cursor.aimMode ?? ((cChar as any).effectiveAimInputMode === "rawVector" && cursor.isGamepad ? "rawVector" : "cursor");

          // Draw precision aim reticle if character is not throwing an object (when holding gun, show clean reticle;
          // when using Cursor Mode with directional Power Throw / Shove, keep the cursor visible since the endpoint is far downrange)
          const isDirectionalCursorPreview = Boolean(
            (cChar.activeTrajectory as any)?.isPowerThrow &&
            cursorAimMode === "cursor"
          );
          if (!cChar.activeTrajectory || isDirectionalCursorPreview || (isCursorHoldingGun && !isCursorThrowOverride)) {
            const isCancelZone = cChar.isThrowCancelZone || Boolean((cChar as any).isVomitCancelZone);
            const reticleColor = isCancelZone ? "#ef4444" : cursor.color;
            if (cursorAimMode === "rawVector") {
              const originEnt = (
                cChar.grappledTarget &&
                !cChar.heldObject &&
                !isCursorLaserMode &&
                !cChar.isVomitAiming
              )
                ? cChar.grappledTarget
                : (
                  cChar.telekineticTarget &&
                  cChar.isTelekineticObjectControl &&
                  !cChar.heldObject &&
                  !cChar.grappledTarget
                ) ? cChar.telekineticTarget : cChar;
              const hoverScale = (this.viewSettings.verticalVisuals === "hover" || this.viewSettings.verticalVisuals === "both")
                ? this.viewSettings.visualAltitudeScale : 0;
              const originScreenX = originEnt.position.x * ppu;
              const originScreenY = (originEnt.position.y - (originEnt.position.z ?? 0) * hoverScale) * ppu;
              const originPad = Math.max(14, (originEnt.colliderRadius || 0.35) * ppu + 6);
              this.trajectoryRenderer.drawAimReticle(cursorX, cursorY, reticleColor, false, "rawVector", originScreenX, originScreenY, originPad);
            } else {
              this.trajectoryRenderer.drawAimReticle(cursorX, cursorY, reticleColor, false, "cursor");
            }
          }

          if (cursor.boostVisual) {
            this.trajectoryRenderer.drawCursorBoostCircle(
              cursorX,
              cursorY,
              cursor.boostVisual.stickX,
              cursor.boostVisual.stickY,
              cursor.boostVisual.threshold,
              cursor.boostVisual.isBoosted,
              cursor.color
            );
          }
        }
      } else {
        // Legacy singleplayer fallback
        const isUsingGamepad = activeAimCursorsOrIsGamepad;
        if (character && !character.isDying && !(character as any).isAwaitingCharacterSelect && !isRemoteForThisView(character)) {
          const activeAimCursor = character.aimTarget || (isUsingGamepad ? legacyGamepadAimPos : null);
          const isCharLaserMode = Boolean(
            character.isLaserAiming ||
            character.isLaserFiring ||
            (character.laserModule && (character.laserModule.isAiming || character.laserModule.isFiring))
          );
          const isCharHoldingGun = Boolean(
            character.heldObject?.gunModule &&
            character.heldObject.gunModule.enabled
          );
          const isCharThrowOverride = isCharHoldingGun && Boolean(
            character.isChargingThrow ||
            character.isAimingWallClear ||
            character.isHoldingThrowRelease ||
            character.isTriggerPullThrowing ||
            character.isPowerThrowCharging ||
            character.isAimingTrajectory ||
            character.isVomitAiming ||
            (character as any).isChargingVomit ||
            (character as any).isHoldingVomitRelease
          );
          const isCharAiBot = character.controllerType === "ai" || character.role === "local_ai" || character.role === "remote_ai";
          if (!isCharAiBot && character.activeTrajectory && !isCharLaserMode && (!isCharHoldingGun || isCharThrowOverride)) {
            this.trajectoryRenderer.drawTrajectory(character.activeTrajectory, ppu, arena, this.viewSettings, activeAimCursor, character);
          } else if (isUsingGamepad && activeAimCursor) {
            this.trajectoryRenderer.drawAimReticle(activeAimCursor.x * ppu, activeAimCursor.y * ppu, character.playerColor);
          }
        }
      }

      // Selection & Hover Gizmos (Only active and visible during Edit Mode)
      if (isEditMode) {
        if (hoverEntity && hoverEntity !== selectedEntity) {
          HudOverlayPass.drawHoverGizmo(ctx, hoverEntity, ppu, this.viewSettings, Renderer.getAltitudeScale);
        }
        if (selectedEntity) {
          HudOverlayPass.drawSelectionGizmo(ctx, selectedEntity, isEditMode, ppu, this.viewSettings, Renderer.getAltitudeScale);
        }
      }

      // Ghost Clones (Echoed states from 3rd-party relay server)
      if (this.showGhostClones && ghostSnapshot) {
        this.drawGhostClones(ghostSnapshot, ppu, arena);
      }

      // 12. Player Name Tags & Overhead Health Bars — drawn LAST so they are always above walls, entities, and everything else
      for (const char of visibleCharacters) {
        const isRemote = isNetworkRemote(char);
        const effPos = this.getEffectiveObjectPosition(char, arena, visibleCharacters);
        HudOverlayPass.drawCharacterNameTag(ctx, char, arena, ppu, this.viewSettings, Renderer.getAltitudeScale, isRemote, effPos);
      }

      // Overhead Health Bars for any non-character objects with a HealthModule
      for (const obj of objects) {
        if (obj.healthModule && obj.healthModule.enabled) {
          const effPos = this.getEffectiveObjectPosition(obj, arena, visibleCharacters);
          const hoverScale = (this.viewSettings.verticalVisuals === "hover" || this.viewSettings.verticalVisuals === "both")
            ? this.viewSettings.visualAltitudeScale : 0;
          const altitudeScale = (this.viewSettings.verticalVisuals === "bigger" || this.viewSettings.verticalVisuals === "both")
            ? Renderer.getAltitudeScale(effPos.z, arena.wallHeight) : 1.0;
          const px = effPos.x * ppu;
          const py = (effPos.y - effPos.z * hoverScale) * ppu;
          const r = (obj.hasCollider ? obj.colliderRadius : (obj.colliderModule?.radius ?? 0.32)) * ppu * altitudeScale;
          HudOverlayPass.drawHealthBar(ctx, obj, arena, ppu, hoverScale, altitudeScale, r, px, py);
        }
      }

      // 12b. Collision Mode & Contact Diagnostics Overlay
      if (this.showCollisionDebug) {
        this.drawCollisionDebug(allRenderables, ppu);
      }

      // 12c. Rollback & Reconciliation Ghost Trails
      this.drawRollbackDiagnostics(ppu);

      // 12d. Live State History Buffer Continuous Trail & Target Marker
      this.drawLiveBufferTrail(ppu);

      // 13. Simulation Paused Overlay (when all players are removed)
      if (isPaused) {
        this.drawPausedOverlay(ctx);
      }
    } finally {
      // Deterministically restore original character transforms
      for (const st of savedTransforms) {
        st.char.position.x = st.x;
        st.char.position.y = st.y;
        st.char.position.z = st.z;
        st.char.facingAngle = st.angle;
        st.char.isClimbing = st.climb;
      }
    }
  }

  /**
   * Renders visual indicators for continuous swept trajectories, contact points, normal arrows, and solver diagnostics.
   */
  private drawCollisionDebug(entities: GameObject[], ppu: number): void {
    const ctx = this.ctx;
    const now = performance.now();
    ctx.save();

    let ccdActiveCount = 0;
    let mostRecentContact: {
      type: "continuous_swept" | "discrete_toi" | "naive";
      elapsed: number;
      name: string;
    } | null = null;

    for (const entity of entities) {
      if (!entity.hasCollider) continue;
      if (entity.isSweptActive) ccdActiveCount++;

      const r = entity.colliderRadius * ppu;
      const sx = entity.position.x * ppu;
      const sy = (entity.position.y - entity.position.z * this.getHoverScale()) * ppu;
      const speed = Math.hypot(entity.velocity.x, entity.velocity.y);

      // Track most recent contact for the corner HUD
      if (entity.lastCollisionTime > 0 && now - entity.lastCollisionTime < 1200 && entity.lastCollisionType !== "none") {
        const elapsed = now - entity.lastCollisionTime;
        if (!mostRecentContact || elapsed < mostRecentContact.elapsed) {
          mostRecentContact = {
            type: entity.lastCollisionType,
            elapsed,
            name: entity.name || "Entity",
          };
        }
      }

      // 1. Continuous Swept CCD Visuals
      if (entity.isSweptActive) {
        // Glowing cyan aura ring around collider
        ctx.strokeStyle = "rgba(6, 182, 212, 0.65)";
        ctx.lineWidth = 1.5;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.arc(sx, sy, r + 3, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);

        // Mini [CCD] floating badge above entity
        const badgeY = sy - r - 10;
        ctx.font = "bold 9px Inter, system-ui, sans-serif";
        const badgeW = 26;
        const badgeH = 13;
        ctx.fillStyle = "rgba(15, 23, 42, 0.85)";
        ctx.beginPath();
        ctx.roundRect(sx - badgeW / 2, badgeY - badgeH / 2, badgeW, badgeH, 3);
        ctx.fill();
        ctx.strokeStyle = "rgba(6, 182, 212, 0.85)";
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = "#06b6d4";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("CCD", sx, badgeY + 0.5);

        // Forward Swept Volume (Capsule) when moving
        if (speed > 0.05) {
          // Lookahead ticks: minimum 3 ticks (50ms) to extend clearly past the collider circle
          const lookaheadTicks = Math.max(3.0, Math.min(8.0, 36 / Math.max(1, (speed * ppu) / 60)));
          const forwardDx = entity.velocity.x * (lookaheadTicks / 60) * ppu;
          const forwardDy = entity.velocity.y * (lookaheadTicks / 60) * ppu;
          const forwardDist = Math.hypot(forwardDx, forwardDy);

          if (forwardDist > 1) {
            const ux = forwardDx / forwardDist;
            const uy = forwardDy / forwardDist;
            const nx = -uy;
            const ny = ux;

            // Semi-transparent swept volume fill
            ctx.fillStyle = "rgba(6, 182, 212, 0.15)";
            ctx.beginPath();
            ctx.arc(sx, sy, r, Math.atan2(ny, nx) + Math.PI / 2, Math.atan2(ny, nx) + (3 * Math.PI) / 2, false);
            ctx.lineTo(sx + forwardDx + nx * r, sy + forwardDy + ny * r);
            ctx.arc(sx + forwardDx, sy + forwardDy, r, Math.atan2(ny, nx) - Math.PI / 2, Math.atan2(ny, nx) + Math.PI / 2, false);
            ctx.lineTo(sx - nx * r, sy - ny * r);
            ctx.closePath();
            ctx.fill();

            // Side rails
            ctx.strokeStyle = "rgba(6, 182, 212, 0.65)";
            ctx.lineWidth = 1.5;
            ctx.setLineDash([4, 3]);
            ctx.beginPath();
            ctx.moveTo(sx + nx * r, sy + ny * r);
            ctx.lineTo(sx + forwardDx + nx * r, sy + forwardDy + ny * r);
            ctx.moveTo(sx - nx * r, sy - ny * r);
            ctx.lineTo(sx + forwardDx - nx * r, sy + forwardDy - ny * r);
            ctx.stroke();
            ctx.setLineDash([]);

            // Leading cap outline
            ctx.strokeStyle = "rgba(6, 182, 212, 0.85)";
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.arc(sx + forwardDx, sy + forwardDy, r, 0, Math.PI * 2);
            ctx.stroke();

            // Center trajectory ray
            ctx.strokeStyle = "rgba(6, 182, 212, 0.9)";
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.moveTo(sx, sy);
            ctx.lineTo(sx + forwardDx, sy + forwardDy);
            ctx.stroke();

            // Trajectory arrowhead
            const headLen = 6;
            ctx.fillStyle = "#06b6d4";
            ctx.beginPath();
            ctx.moveTo(sx + forwardDx, sy + forwardDy);
            ctx.lineTo(
              sx + forwardDx - headLen * ux + headLen * 0.45 * nx,
              sy + forwardDy - headLen * uy + headLen * 0.45 * ny
            );
            ctx.lineTo(
              sx + forwardDx - headLen * ux - headLen * 0.45 * nx,
              sy + forwardDy - headLen * uy - headLen * 0.45 * ny
            );
            ctx.closePath();
            ctx.fill();
          }
        }
      } else {
        // 2. Discrete TOI Visuals
        // Subtle emerald aura ring
        ctx.strokeStyle = "rgba(16, 185, 129, 0.35)";
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(sx, sy, r + 2.5, 0, Math.PI * 2);
        ctx.stroke();

        // Mini [TOI] floating badge above entity
        const badgeY = sy - r - 10;
        ctx.font = "bold 9px Inter, system-ui, sans-serif";
        const badgeW = 24;
        const badgeH = 13;
        ctx.fillStyle = "rgba(15, 23, 42, 0.85)";
        ctx.beginPath();
        ctx.roundRect(sx - badgeW / 2, badgeY - badgeH / 2, badgeW, badgeH, 3);
        ctx.fill();
        ctx.strokeStyle = "rgba(16, 185, 129, 0.8)";
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = "#10b981";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("TOI", sx, badgeY + 0.5);

        // Discrete step velocity trail
        if (speed > 0.1) {
          const stepDx = entity.velocity.x * (1 / 60) * ppu;
          const stepDy = entity.velocity.y * (1 / 60) * ppu;
          ctx.strokeStyle = "rgba(16, 185, 129, 0.75)";
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(sx, sy);
          ctx.lineTo(sx + stepDx * 3, sy + stepDy * 3);
          ctx.stroke();
        }
      }

      // 3. Contact Point & Normal Visuals with Smooth 1.2s Decay
      if (entity.lastContactPoint && entity.lastCollisionType !== "none" && now - entity.lastCollisionTime < 1200) {
        const elapsed = now - entity.lastCollisionTime;
        const decay = Math.max(0, 1 - elapsed / 1200);
        const isCCD = entity.lastCollisionType === "continuous_swept";
        const isNaive = entity.lastCollisionType === "naive";
        const mainColor = isCCD ? "#06b6d4" : (isNaive ? "#f59e0b" : "#10b981");
        const mainColorRgba = isCCD ? "6, 182, 212" : (isNaive ? "245, 158, 11" : "16, 185, 129");

        const px = entity.lastContactPoint.x * ppu;
        const py = entity.lastContactPoint.y * ppu;

        // Expanding shockwave ripple ring
        const rippleRadius = 4 + 20 * (1 - decay);
        ctx.strokeStyle = `rgba(${mainColorRgba}, ${decay * 0.8})`;
        ctx.lineWidth = Math.max(1, 2.5 * decay);
        ctx.beginPath();
        ctx.arc(px, py, rippleRadius, 0, Math.PI * 2);
        ctx.stroke();

        // Contact pip (two-pass unblurred halo replaces shadowBlur)
        const pipRadius = 3 + 2.5 * decay;
        ctx.fillStyle = `rgba(${mainColorRgba}, ${0.28 * decay})`;
        ctx.beginPath();
        ctx.arc(px, py, pipRadius + 3.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = mainColor;
        ctx.beginPath();
        ctx.arc(px, py, pipRadius, 0, Math.PI * 2);
        ctx.fill();

        // Contact normal arrow with sharp arrowhead
        if (entity.lastContactNormal) {
          const arrowLen = 30 * Math.min(1, decay * 1.5);
          const nx = entity.lastContactNormal.x;
          const ny = entity.lastContactNormal.y;
          const tipX = px + nx * arrowLen;
          const tipY = py + ny * arrowLen;

          ctx.strokeStyle = `rgba(${mainColorRgba}, ${Math.min(1, decay * 1.3)})`;
          ctx.lineWidth = 2.5;
          ctx.beginPath();
          ctx.moveTo(px, py);
          ctx.lineTo(tipX, tipY);
          ctx.stroke();

          // Triangular arrowhead
          const hLen = 7;
          const perpX = -ny;
          const perpY = nx;
          ctx.fillStyle = mainColor;
          ctx.beginPath();
          ctx.moveTo(tipX, tipY);
          ctx.lineTo(
            tipX - hLen * nx + hLen * 0.45 * perpX,
            tipY - hLen * ny + hLen * 0.45 * perpY
          );
          ctx.lineTo(
            tipX - hLen * nx - hLen * 0.45 * perpX,
            tipY - hLen * ny - hLen * 0.45 * perpY
          );
          ctx.closePath();
          ctx.fill();
        }

        // Floating impact banner
        const bannerText = isCCD ? "⚡ CCD IMPACT" : (isNaive ? "⚡ NAIVE PUSH" : "⚡ TOI CONTACT");
        ctx.font = "bold 9.5px Inter, system-ui, sans-serif";
        const textWidth = ctx.measureText(bannerText).width;
        const bannerW = textWidth + 12;
        const bannerH = 16;
        const bannerX = px;
        const bannerY = py - 18 - 8 * (1 - decay);

        ctx.fillStyle = `rgba(15, 23, 42, ${0.9 * decay})`;
        ctx.beginPath();
        ctx.roundRect(bannerX - bannerW / 2, bannerY - bannerH / 2, bannerW, bannerH, 4);
        ctx.fill();
        ctx.strokeStyle = `rgba(${mainColorRgba}, ${decay})`;
        ctx.lineWidth = 1;
        ctx.stroke();

        ctx.fillStyle = `rgba(${mainColorRgba}, ${decay})`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(bannerText, bannerX, bannerY);

        // Body impact flash ring
        ctx.strokeStyle = `rgba(${mainColorRgba}, ${decay * 0.65})`;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(sx, sy, r + 2 + 5 * (1 - decay), 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    // 4. Canvas Bottom-Right Collision Diagnostics HUD
    const hasBuffer = !!this.historyBufferStatus;
    const hasIslands = !!this.islandStats;
    const hasClockSync = !!this.clockSyncStatus;
    const cardW = 208;
    const cardH = (hasBuffer ? 82 : 68) + (hasIslands ? 14 : 0) + (hasClockSync ? 14 : 0);
    const cardX = this.getLogicalWidth() - cardW - 16;
    const cardY = this.getLogicalHeight() - cardH - 16;

    ctx.fillStyle = "rgba(15, 23, 42, 0.88)";
    ctx.beginPath();
    ctx.roundRect(cardX, cardY, cardW, cardH, 6);
    ctx.fill();
    ctx.strokeStyle = "rgba(6, 182, 212, 0.4)";
    ctx.lineWidth = 1;
    ctx.stroke();

    // HUD Header with status pip
    ctx.fillStyle = "#06b6d4";
    ctx.beginPath();
    ctx.arc(cardX + 12, cardY + 14, 3.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.font = "bold 9.5px Inter, system-ui, sans-serif";
    ctx.fillStyle = "#94a3b8";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText("COLLISION DIAGNOSTICS", cardX + 22, cardY + 14);

    // Global Mode line
    const modeUpper = String(this.globalCollisionMode).toUpperCase();
    ctx.font = "9px Inter, system-ui, sans-serif";
    ctx.fillStyle = "#64748b";
    ctx.fillText("Solver Mode:", cardX + 12, cardY + 31);
    ctx.fillStyle = "#e2e8f0";
    ctx.font = "bold 9px Inter, system-ui, sans-serif";
    ctx.fillText(modeUpper === "DYNAMIC" ? "DYNAMIC ADAPTIVE" : modeUpper, cardX + 78, cardY + 31);

    // Sweeping CCD & Recent Impact
    ctx.font = "9px Inter, system-ui, sans-serif";
    ctx.fillStyle = "#64748b";
    ctx.fillText("CCD Active:", cardX + 12, cardY + 45);
    ctx.fillStyle = ccdActiveCount > 0 ? "#06b6d4" : "#94a3b8";
    ctx.font = "bold 9px Inter, system-ui, sans-serif";
    ctx.fillText(`${ccdActiveCount} sweeping`, cardX + 78, cardY + 45);

    // Phase 3: Active Islands & Sleeping Freebodies
    if (this.islandStats) {
      ctx.font = "9px Inter, system-ui, sans-serif";
      ctx.fillStyle = "#64748b";
      ctx.fillText("Islands/Sleep:", cardX + 12, cardY + 58);
      ctx.fillStyle = "#10b981";
      ctx.font = "bold 9px Inter, system-ui, sans-serif";
      ctx.fillText(`${this.islandStats.activeIslands} active, ${this.islandStats.sleepingCount} asleep`, cardX + 78, cardY + 58);
    }

    const impactLineY = hasIslands ? cardY + 71 : cardY + 58;
    ctx.font = "9px Inter, system-ui, sans-serif";
    ctx.fillStyle = "#64748b";
    ctx.fillText("Last Impact:", cardX + 12, impactLineY);
    if (mostRecentContact) {
      const typeLabel = mostRecentContact.type === "continuous_swept" ? "CCD" : (mostRecentContact.type === "naive" ? "NAIVE" : "TOI");
      const typeColor = mostRecentContact.type === "continuous_swept" ? "#06b6d4" : (mostRecentContact.type === "naive" ? "#f59e0b" : "#10b981");
      ctx.fillStyle = typeColor;
      ctx.font = "bold 9px Inter, system-ui, sans-serif";
      ctx.fillText(`${typeLabel} (${(mostRecentContact.elapsed / 1000).toFixed(1)}s ago)`, cardX + 78, impactLineY);
    } else {
      ctx.fillStyle = "#64748b";
      ctx.fillText("None (ready)", cardX + 78, impactLineY);
    }

    // State History Buffer status
    if (this.historyBufferStatus) {
      const bufferLineY = hasIslands ? cardY + 84 : cardY + 71;
      ctx.font = "9px Inter, system-ui, sans-serif";
      ctx.fillStyle = "#64748b";
      ctx.fillText("State Buffer:", cardX + 12, bufferLineY);
      ctx.fillStyle = "#38bdf8";
      ctx.font = "bold 9px Inter, system-ui, sans-serif";
      const secs = (this.historyBufferStatus.count / 60).toFixed(1);
      ctx.fillText(`${this.historyBufferStatus.count}/${this.historyBufferStatus.capacity} (${secs}s)`, cardX + 78, bufferLineY);
    }

    // Phase 6 Cruise Control Time Dilation status
    if (this.clockSyncStatus) {
      let clockLineY = cardY + 71;
      if (hasIslands) clockLineY += 13;
      if (hasBuffer) clockLineY += 13;
      ctx.font = "9px Inter, system-ui, sans-serif";
      ctx.fillStyle = "#64748b";
      ctx.fillText("Cruise Control:", cardX + 12, clockLineY);
      const factor = this.clockSyncStatus.dilationFactor;
      const factorColor = factor > 1.001 ? "#38bdf8" : (factor < 0.999 ? "#f59e0b" : "#10b981");
      ctx.fillStyle = factorColor;
      ctx.font = "bold 9px Inter, system-ui, sans-serif";
      ctx.fillText(`${factor.toFixed(3)}x (${this.clockSyncStatus.currentQueueDepth}f)`, cardX + 78, clockLineY);
    }

    ctx.restore();
  }

  /**
   * Renders the ghost trajectories showing the past prediction vs. the reconciled simulation timeline.
   */
  private drawRollbackDiagnostics(ppu: number): void {
    const diag = this.rollbackDiagnostics;
    if (!diag) return;

    const now = performance.now();
    const elapsed = now - diag.timestamp;
    if (elapsed > diag.durationMs) {
      this.rollbackDiagnostics = null;
      return;
    }

    const decay = 1.0 - (elapsed / diag.durationMs);
    const alpha = Math.max(0, Math.min(1, decay * 1.25));
    const ctx = this.ctx;
    const hoverScale = this.getHoverScale();

    ctx.save();

    const toScreen = (pt: { x: number; y: number; z: number }) => ({
      x: pt.x * ppu,
      y: (pt.y - pt.z * hoverScale) * ppu,
    });

    // 1. Draw Original Prediction Path (Faded Red/Amber)
    if (diag.type === "desync_tackle" && diag.originalPath.length > 1) {
      ctx.strokeStyle = `rgba(244, 63, 94, ${alpha * 0.75})`;
      ctx.lineWidth = 2.0;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      for (let i = 0; i < diag.originalPath.length; i++) {
        const pt = toScreen(diag.originalPath[i]);
        if (i === 0) ctx.moveTo(pt.x, pt.y);
        else ctx.lineTo(pt.x, pt.y);
      }
      ctx.stroke();
      ctx.setLineDash([]);

      // Waypoint pips along the old path
      ctx.fillStyle = `rgba(244, 63, 94, ${alpha * 0.6})`;
      for (let i = 0; i < diag.originalPath.length; i += 4) {
        const pt = toScreen(diag.originalPath[i]);
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 2.5, 0, Math.PI * 2);
        ctx.fill();
      }

      // Old present ghost ring
      const oldEnd = toScreen(diag.originalPath[diag.originalPath.length - 1]);
      ctx.strokeStyle = `rgba(244, 63, 94, ${alpha * 0.85})`;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.arc(oldEnd.x, oldEnd.y, Math.max(8, diag.radius * ppu), 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);

      // Pill badge above old end
      ctx.font = "bold 9px Inter, system-ui, sans-serif";
      ctx.fillStyle = `rgba(244, 63, 94, ${alpha * 0.9})`;
      ctx.textAlign = "center";
      ctx.fillText("Old Predicted Path", oldEnd.x, oldEnd.y - Math.max(8, diag.radius * ppu) - 8);
    }

    // 2. If Past Tackle: Draw Impact marker at startTick
    if (diag.impactPos) {
      const imp = toScreen(diag.impactPos);

      // Expanding yellow pulse ring
      const pulseSize = 6 + 14 * (1 - decay);
      ctx.strokeStyle = `rgba(251, 191, 36, ${alpha * 0.85})`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(imp.x, imp.y, pulseSize, 0, Math.PI * 2);
      ctx.stroke();

      // Impact center star / pip
      ctx.fillStyle = `rgba(251, 191, 36, ${alpha})`;
      ctx.beginPath();
      ctx.arc(imp.x, imp.y, 4, 0, Math.PI * 2);
      ctx.fill();

      // Floating impact badge
      ctx.font = "bold 9px Inter, system-ui, sans-serif";
      ctx.fillStyle = `rgba(251, 191, 36, ${alpha})`;
      ctx.textAlign = "center";
      ctx.fillText(`⚡ PAST TACKLE (Tick #${diag.startTick})`, imp.x, imp.y - 12);
    }

    // 3. Draw New Reconciled Path (Vibrant Emerald / Cyan)
    if (diag.reconciledPath.length > 1) {
      const mainRgb = diag.type === "pure_replay" ? "6, 182, 212" : "16, 185, 129";
      ctx.strokeStyle = `rgba(${mainRgb}, ${alpha * 0.95})`;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      for (let i = 0; i < diag.reconciledPath.length; i++) {
        const pt = toScreen(diag.reconciledPath[i]);
        if (i === 0) ctx.moveTo(pt.x, pt.y);
        else ctx.lineTo(pt.x, pt.y);
      }
      ctx.stroke();

      // Waypoint pips along the re-simulated path
      ctx.fillStyle = `rgba(${mainRgb}, ${alpha * 0.9})`;
      for (let i = 0; i < diag.reconciledPath.length; i += 4) {
        const pt = toScreen(diag.reconciledPath[i]);
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 3, 0, Math.PI * 2);
        ctx.fill();
      }

      // Reconciled present ring
      const newEnd = toScreen(diag.reconciledPath[diag.reconciledPath.length - 1]);
      ctx.strokeStyle = `rgba(${mainRgb}, ${alpha})`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(newEnd.x, newEnd.y, Math.max(8, diag.radius * ppu), 0, Math.PI * 2);
      ctx.stroke();

      // Present badge
      const badgeText = diag.type === "pure_replay"
        ? `✅ DETERMINISTIC REPLAY (${diag.endTick - diag.startTick} ticks, 0.0000u drift)`
        : `✅ Reconciled Position (Δ ${diag.deltaPos.toFixed(2)}u)`;
      ctx.font = "bold 9.5px Inter, system-ui, sans-serif";
      ctx.fillStyle = `rgba(${mainRgb}, ${alpha})`;
      ctx.textAlign = "center";
      ctx.fillText(badgeText, newEnd.x, newEnd.y + Math.max(8, diag.radius * ppu) + 14);
    }

    ctx.restore();
  }

  /**
   * Renders the connected historical trajectory of the entity sitting in the live buffer.
   * Shows all buffered points connected together, with a prominent target pin at (T - depth).
   */
  private drawLiveBufferTrail(ppu: number): void {
    if (!this.showBufferTrail || !this.liveBufferTrail) return;
    const { points, targetDepthTick, radius } = this.liveBufferTrail;
    if (points.length < 2) return;

    const ctx = this.ctx;
    const hoverScale = this.getHoverScale();
    const toScreen = (pt: { x: number; y: number; z: number }) => ({
      x: pt.x * ppu,
      y: (pt.y - pt.z * hoverScale) * ppu,
    });

    ctx.save();

    // 1. Draw glowing connected ribbon through all buffered frames
    ctx.lineWidth = 2.0;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    // Fading gradient: oldest frames are more translucent, newest are brighter
    for (let i = 0; i < points.length - 1; i++) {
      const p0 = toScreen(points[i]);
      const p1 = toScreen(points[i + 1]);
      const progress = i / (points.length - 1); // 0 (oldest) -> 1 (newest)
      const alpha = 0.22 + 0.65 * progress;

      ctx.strokeStyle = `rgba(56, 189, 248, ${alpha})`;
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(p1.x, p1.y);
      ctx.stroke();
    }

    // 2. Waypoint pips every 5 frames along the buffer ribbon
    for (let i = 0; i < points.length; i += 5) {
      const pt = toScreen(points[i]);
      const progress = i / (points.length - 1);
      ctx.fillStyle = `rgba(56, 189, 248, ${0.35 + 0.55 * progress})`;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 2.5, 0, Math.PI * 2);
      ctx.fill();
    }

    // 3. Highlight the exact Rollback / Desync Target Frame (Tick T - depth)
    let targetPt = points.find((p) => p.tick === targetDepthTick);
    if (!targetPt && points.length > 0) {
      let minDiff = Infinity;
      for (const p of points) {
        const diff = Math.abs(p.tick - targetDepthTick);
        if (diff < minDiff) {
          minDiff = diff;
          targetPt = p;
        }
      }
    }

    if (targetPt) {
      const tp = toScreen(targetPt);

      // Clean, static target indicator ring (no pulsing shrink/grow, no crosshairs)
      const targetRadius = Math.max(8, radius * ppu);

      // Soft amber ground glow
      ctx.fillStyle = "rgba(245, 158, 11, 0.15)";
      ctx.beginPath();
      ctx.arc(tp.x, tp.y, targetRadius, 0, Math.PI * 2);
      ctx.fill();

      // Clean solid amber ring
      ctx.strokeStyle = "#f59e0b";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(tp.x, tp.y, targetRadius, 0, Math.PI * 2);
      ctx.stroke();

      // Floating Pin Badge: "📍 PAST TARGET (Tick #T-N)"
      const badgeY = tp.y - targetRadius - 13;
      const badgeText = `📍 PAST TARGET (Tick #${targetPt.tick})`;
      ctx.font = "bold 9px Inter, system-ui, sans-serif";
      const tw = ctx.measureText(badgeText).width;

      ctx.fillStyle = "rgba(15, 23, 42, 0.88)";
      ctx.beginPath();
      ctx.roundRect(tp.x - tw / 2 - 6, badgeY - 7, tw + 12, 16, 4);
      ctx.fill();
      ctx.strokeStyle = "rgba(245, 158, 11, 0.75)";
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.fillStyle = "#fbbf24";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(badgeText, tp.x, badgeY + 1);
    }

    // 4. Oldest Point in Buffer Marker
    if (points.length > 5) {
      const op = toScreen(points[0]);
      ctx.fillStyle = "rgba(148, 163, 184, 0.75)";
      ctx.beginPath();
      ctx.arc(op.x, op.y, 2.5, 0, Math.PI * 2);
      ctx.fill();

      ctx.font = "8px Inter, system-ui, sans-serif";
      ctx.fillStyle = "#94a3b8";
      ctx.textAlign = "center";
      ctx.fillText(`Buffer Oldest (T#${points[0].tick})`, op.x, op.y + 11);
    }

    ctx.restore();
  }


  /**
   * Draws a clean glassmorphic banner when all players have departed and simulation is paused.
   */
  private drawPausedOverlay(ctx: CanvasRenderingContext2D): void {
    const w = this.getLogicalWidth();
    const h = this.getLogicalHeight();
    const centerX = w / 2;
    const centerY = h / 2;

    ctx.save();

    // Subtle dark scrim over arena
    ctx.fillStyle = "rgba(15, 23, 42, 0.45)";
    ctx.fillRect(0, 0, w, h);

    // Glassmorphic Center Card
    const cardW = Math.min(w - 48, 480);
    const cardH = 114;
    const cardX = centerX - cardW / 2;
    const cardY = centerY - cardH / 2;

    ctx.fillStyle = "rgba(15, 23, 42, 0.92)";
    ctx.beginPath();
    if (ctx.roundRect) {
      ctx.roundRect(cardX, cardY, cardW, cardH, 14);
    } else {
      ctx.rect(cardX, cardY, cardW, cardH);
    }
    ctx.fill();

    // Amber border
    ctx.strokeStyle = "rgba(245, 158, 11, 0.75)";
    ctx.lineWidth = 1.8;
    ctx.stroke();

    // Header: ⏸️ SIMULATION PAUSED
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = "bold 16px 'Outfit', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
    ctx.fillStyle = "#fbbf24";
    ctx.fillText("⏸️ SIMULATION PAUSED", centerX, cardY + 30);

    // Subtitle: No active characters in arena
    ctx.font = "12px sans-serif";
    ctx.fillStyle = "#94a3b8";
    ctx.fillText("All players have departed the arena.", centerX, cardY + 56);

    // Join prompts badge
    ctx.font = "bold 11px monospace";
    ctx.fillStyle = "#38bdf8";
    ctx.fillText("Press [SPACEBAR] or Controller (A) to Jump In", centerX, cardY + 84);

    ctx.restore();
  }

  /**
   * Draws echoed ghost clones returned from the 3rd party relay server.
   * Renders with semi-transparency and dashed spectral outlines to show network echo delay.
   */
  public drawGhostClones(ghostSnapshot: GhostSnapshot, ppu: number, arena: Arena): void {
    const ctx = this.ctx;
    ctx.save();

    const useBigger = this.viewSettings.verticalVisuals === "bigger" || this.viewSettings.verticalVisuals === "both";
    const useHover = this.viewSettings.verticalVisuals === "hover" || this.viewSettings.verticalVisuals === "both";
    const hoverScale = useHover ? this.viewSettings.visualAltitudeScale : 0;

    // 1. Draw Ghost Characters (supports multiple server avatars simultaneously)
    const ghostChars = (ghostSnapshot.characters && ghostSnapshot.characters.length > 0)
      ? ghostSnapshot.characters
      : (ghostSnapshot.character ? [ghostSnapshot.character] : []);

    for (const gChar of ghostChars) {
      const charScale = useBigger ? Renderer.getAltitudeScale(gChar.z, arena.wallHeight) : 1.0;
      const px = gChar.x * ppu;
      const py = (gChar.y - gChar.z * hoverScale) * ppu;
      const charRadius = gChar.radius ?? 0.44;
      const r = charRadius * ppu * charScale;
      const ghostColor = gChar.color || "#38bdf8";

      // Ghost ground shadow (drawn when elevated above ground level)
      if (gChar.z > 0.01) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(gChar.x * ppu, gChar.y * ppu, charRadius * ppu, 0, Math.PI * 2);
        if (useHover && hoverScale > 0) {
          ctx.fillStyle = "rgba(0, 0, 0, 0.25)";
          ctx.fill();
        }
        ctx.strokeStyle = `${ghostColor}88`;
        ctx.lineWidth = 1.5;
        ctx.setLineDash([3, 3]);
        ctx.stroke();

        // Second dotted outline at wall elevation (when bigger sprites is active and z > wallHeight)
        if (useBigger && gChar.z > arena.wallHeight + 0.01) {
          const wallAltScale = Renderer.getAltitudeScale(arena.wallHeight, arena.wallHeight);
          ctx.beginPath();
          ctx.arc(gChar.x * ppu, gChar.y * ppu, charRadius * ppu * wallAltScale, 0, Math.PI * 2);
          ctx.strokeStyle = `${ghostColor}55`;
          ctx.lineWidth = 1.2;
          ctx.setLineDash([2, 4]);
          ctx.stroke();
        }
        ctx.restore();
      }

      // Ghost body
      ctx.save();
      const isOnLayer2 = gChar.z >= arena.wallHeight;
      ctx.globalAlpha = isOnLayer2 ? 0.35 : 0.55;
      ctx.beginPath();
      ctx.arc(px, py, r, 0, Math.PI * 2);
      ctx.fillStyle = ghostColor;
      ctx.fill();
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 4]);
      ctx.stroke();

      // Ghost badge / ping label
      ctx.setLineDash([]);
      ctx.font = "bold 9px monospace";
      ctx.fillStyle = "#e0f2fe";
      ctx.textAlign = "center";
      const nameTag = gChar.name ? `${gChar.name} ` : "";
      const badgePrefix = ghostSnapshot.source === "physics_sim" ? "🤖 SERVER" : "👻 ECHO";
      ctx.fillText(`${badgePrefix} ${nameTag}(${Math.round(ghostSnapshot.rttMs)}ms)`, px, py - r - 6);
      ctx.restore();
    }

    // 2. Draw Ghost Objects
    if (ghostSnapshot.objects) {
      for (const obj of ghostSnapshot.objects) {
        let objX = obj.x;
        let objY = obj.y;
        let objZ = obj.z;
        if (obj.isHeld && obj.heldBy) {
          const gHolder = ghostSnapshot.characters?.find((c) => c.id === obj.heldBy) || (ghostSnapshot.character?.id === obj.heldBy ? ghostSnapshot.character : null);
          if (gHolder) {
            const handDist = (gHolder.radius || 0.44) + (obj.radius || 0.3) * 0.5 + 0.08;
            const fAngle = gHolder.facingAngle ?? 0;
            objX = gHolder.x + Math.cos(fAngle) * handDist;
            objY = gHolder.y + Math.sin(fAngle) * handDist;
            objZ = gHolder.z + 0.45;
          }
        }
        const objRadius = obj.radius ?? (obj.prefabId ? prefabManager.get(obj.prefabId)?.archetype.colliderRadius : undefined) ?? 0.25;
        const altScale = useBigger ? Renderer.getAltitudeScale(objZ, arena.wallHeight) : 1.0;
        const px = objX * ppu;
        const py = (objY - objZ * hoverScale) * ppu;
        const r = objRadius * ppu * altScale;

        // Ghost ground shadow
        if (obj.z > 0.01) {
          ctx.save();
          ctx.beginPath();
          if (obj.shape === "box") {
            ctx.rect((obj.x - objRadius) * ppu, (obj.y - objRadius) * ppu, objRadius * 2 * ppu, objRadius * 2 * ppu);
          } else {
            ctx.arc(obj.x * ppu, obj.y * ppu, objRadius * ppu, 0, Math.PI * 2);
          }
          if (useHover) {
            ctx.fillStyle = "rgba(0, 0, 0, 0.25)";
            ctx.fill();
          }
          ctx.strokeStyle = "rgba(168, 85, 247, 0.55)";
          ctx.lineWidth = 1.5;
          ctx.setLineDash([3, 3]);
          ctx.stroke();

          // Second dotted outline at wall elevation (when bigger sprites is active and z > wallHeight)
          if (useBigger && obj.z > arena.wallHeight + 0.01) {
            const wallAltScale = Renderer.getAltitudeScale(arena.wallHeight, arena.wallHeight);
            const wallR = objRadius * ppu * wallAltScale;
            ctx.beginPath();
            if (obj.shape === "box") {
              ctx.rect(obj.x * ppu - wallR, obj.y * ppu - wallR, wallR * 2, wallR * 2);
            } else {
              ctx.arc(obj.x * ppu, obj.y * ppu, wallR, 0, Math.PI * 2);
            }
            ctx.strokeStyle = "rgba(168, 85, 247, 0.3)";
            ctx.lineWidth = 1.2;
            ctx.setLineDash([2, 4]);
            ctx.stroke();
          }
          ctx.restore();
        }

        ctx.save();
        const isOnLayer2 = obj.z >= arena.wallHeight;
        ctx.globalAlpha = isOnLayer2 ? 0.35 : 0.5;
        ctx.beginPath();
        if (obj.shape === "box") {
          const sz = r * 2;
          ctx.rect(px - r, py - r, sz, sz);
        } else {
          ctx.arc(px, py, r, 0, Math.PI * 2);
        }
        ctx.fillStyle = obj.color || "#a855f7";
        ctx.fill();
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 1.8;
        ctx.setLineDash([3, 3]);
        ctx.stroke();

        // Small ghost label
        ctx.setLineDash([]);
        ctx.font = "8px monospace";
        ctx.fillStyle = "#f3e8ff";
        ctx.textAlign = "center";
        ctx.fillText("👻", px, py + 3);
        ctx.restore();
      }
    }

    ctx.restore();
  }

  /**
   * Altitude visual scaling:
   * As height z increases, the object sprite scales up (getting bigger with altitude),
   * while the physical outline stays fixed at the collider size (showing exact collider footprint).
   */
  public static getAltitudeScale(z: number, wallHeight: number): number {
    return 1.0 + (Math.max(0, z) / Math.max(0.1, wallHeight)) * 0.5;
  }

  /**
   * Checks if an entity is on Layer 2 (elevated at or above wall height, standing on a wall, or above walls).
   */
  public static isEntityOnLayer2(entity: GameObject, wallHeight: number): boolean {
    const threshold = wallHeight - 0.05;
    return (
      entity.position.z >= threshold ||
      entity.supportingSurfaceHeight >= threshold ||
      entity.standingWall !== null ||
      entity.isAboveWalls
    );
  }

  /**
   * Draws a precision aim reticle / crosshair at the cursor position (delegates to TrajectoryRenderer)
   */
  public drawAimReticle(screenX: number, screenY: number, color = "#ffffff", isLocked = false): void {
    this.trajectoryRenderer.drawAimReticle(screenX, screenY, color, isLocked);
  }

  /**
   * Renders the dynamic directional shockwave rectangle and impact crescent of an active melee attack.
   */
  public drawMeleeEffect(char: Character, ppu: number, arena: Arena, now = performance.now()): void {
    if (!char.meleeModule) return;
    const punchTime = char.meleeModule.lastVisualPunchTime;
    if (!punchTime || punchTime <= 0) return;

    const elapsed = now - punchTime;
    const duration = 240;
    // Guard against future timestamps, negative elapsed times, or expired animations
    if (elapsed < 0 || elapsed > duration) return;

    const progress = Math.max(0, Math.min(1.0, elapsed / duration)); // Clamped strictly to [0, 1]
    const alpha = Math.max(0, Math.min(1.0, 1.0 - Math.pow(progress, 2.0)));

    const reach = Math.max(0.2, char.meleeModule.lastVisualPunchReach || 1.2);
    const width = Math.max(0.2, char.meleeModule.lastVisualPunchWidth || 0.8);
    const dir = char.meleeModule.lastVisualPunchDir || { x: 1, y: 0 };
    const dirMag = Math.hypot(dir.x, dir.y);
    const normDirX = dirMag > 0.001 ? dir.x / dirMag : 1;
    const normDirY = dirMag > 0.001 ? dir.y / dirMag : 0;

    // Visual altitude projection
    const originX = char.position.x * ppu;
    const originY = (char.position.y - char.position.z * (arena.visualAltitudeScale ?? 0.5)) * ppu;

    const ctx = this.ctx;
    ctx.save();
    ctx.translate(originX, originY);
    ctx.rotate(Math.atan2(normDirY, normDirX));

    const reachPx = reach * ppu * (0.7 + 0.3 * progress);
    const halfWidthPx = (width * 0.5) * ppu;

    const startX = Math.max(0, 0.10 * ppu);
    // Semicircle center is located so that its outer tip reaches reachPx
    const arcCenterX = Math.max(startX, reachPx - halfWidthPx);
    const frontTipX = arcCenterX + halfWidthPx;

    const baseColor = char.playerColor || char.color || "#ef4444";
    const parseRgba = (colorStr: string, a: number): string => {
      if (colorStr.startsWith("#")) {
        const h = colorStr.slice(1);
        let r = 239, g = 68, b = 68;
        if (h.length === 3 || h.length === 4) {
          r = parseInt(h[0] + h[0], 16);
          g = parseInt(h[1] + h[1], 16);
          b = parseInt(h[2] + h[2], 16);
        } else if (h.length >= 6) {
          r = parseInt(h.substring(0, 2), 16);
          g = parseInt(h.substring(2, 4), 16);
          b = parseInt(h.substring(4, 6), 16);
        }
        return `rgba(${r}, ${g}, ${b}, ${a.toFixed(3)})`;
      }
      if (colorStr.startsWith("rgb")) {
        const digits = colorStr.match(/[\d.]+/g);
        if (digits && digits.length >= 3) {
          return `rgba(${digits[0]}, ${digits[1]}, ${digits[2]}, ${a.toFixed(3)})`;
        }
      }
      return colorStr;
    };

    // Half-capsule gradient: reaches zero opacity at the back (startX) so no sharp flat edges show,
    // then rapidly ramps up so it is vividly high opacity across close-range and medium-range targets
    const grad = ctx.createLinearGradient(startX, 0, frontTipX, 0);
    grad.addColorStop(0.0, parseRgba(baseColor, 0.0));
    grad.addColorStop(0.08, parseRgba(baseColor, 0.50));
    grad.addColorStop(0.20, parseRgba(baseColor, 0.90));
    grad.addColorStop(0.50, parseRgba(baseColor, 0.96));
    grad.addColorStop(0.85, parseRgba(baseColor, 0.98));
    grad.addColorStop(1.0, parseRgba(baseColor, 1.0));

    ctx.fillStyle = grad;
    ctx.globalAlpha = Math.max(0, Math.min(1.0, alpha));
    ctx.beginPath();
    ctx.moveTo(startX, -halfWidthPx);
    ctx.lineTo(arcCenterX, -halfWidthPx);
    ctx.arc(arcCenterX, 0, halfWidthPx, -Math.PI * 0.5, Math.PI * 0.5, false);
    ctx.lineTo(startX, halfWidthPx);
    ctx.closePath();
    ctx.fill();

    ctx.restore();
  }

  /**
   * Renders the radial ground-slam shockwave circle (styled like the melee punch effect,
   * fading smoothly from opaque center out to transparent rim) plus a subtle airborne armed ring.
   */
  public drawSlamEffect(char: Character, ppu: number, arena: Arena, isElevatedPass = false, now = performance.now()): void {
    const sm = char.slamModule;
    if (!sm) return;

    const blueRgba = (a: number): string => `rgba(56, 189, 248, ${Math.max(0, Math.min(1, a)).toFixed(3)})`;

    const hoverScale = (this.viewSettings.verticalVisuals === "hover" || this.viewSettings.verticalVisuals === "both")
      ? this.viewSettings.visualAltitudeScale
      : 0;
    const ctx = this.ctx;
    const elevatedThreshold = arena.wallHeight - 0.05;

    // 1. Subtle airborne armed ring under the character while holding slam in mid-air
    const charIsElevated = char.position.z >= elevatedThreshold;
    if (charIsElevated === isElevatedPass && char.isSlamArmed && !char.isRestingOnSurface) {
      const cx = char.position.x * ppu;
      const cy = (char.position.y - char.position.z * hoverScale) * ppu;
      const pulse = 0.5 + 0.5 * Math.sin(now * 0.025);
      const ringR = Math.max(8, (char.colliderRadius || 0.4) * ppu * (1.28 + pulse * 0.14));
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
      ctx.strokeStyle = blueRgba((0.35 + pulse * 0.25) * 0.30);
      ctx.lineWidth = 5.0;
      ctx.stroke();
      ctx.strokeStyle = blueRgba(0.35 + pulse * 0.25);
      ctx.lineWidth = 2.0;
      ctx.stroke();
      ctx.restore();
    }

    // 2. Expanding blue shockwave circle outline
    const slamTime = sm.lastVisualSlamTime;
    if (!slamTime || slamTime <= 0) return;

    const pos = sm.lastVisualSlamPos || char.position;
    const slamIsElevated = (pos.z ?? 0) >= elevatedThreshold;
    if (slamIsElevated !== isElevatedPass) return;

    const elapsed = now - slamTime;
    const duration = 320;
    if (elapsed < 0 || elapsed > duration) return;

    const progress = Math.max(0, Math.min(1.0, elapsed / duration));
    const easeOut = 1.0 - Math.pow(1.0 - progress, 2.2);
    const alpha = Math.max(0, Math.min(1.0, 1.0 - Math.pow(progress, 1.8)));

    const slamRadius = Math.max(0.4, sm.lastVisualSlamRadius || 2.0);
    const originX = pos.x * ppu;
    const originY = (pos.y - (pos.z ?? 0) * hoverScale) * ppu;
    const startRadiusPx = Math.max(4, (char.colliderRadius || 0.35) * ppu * 0.65);
    const maxRadiusPx = slamRadius * ppu;
    const radiusPx = startRadiusPx + (maxRadiusPx - startRadiusPx) * easeOut;

    ctx.save();
    const slamStrokeW = Math.max(1.5, (4.2 * (1.0 - progress * 0.45)) * Math.max(0.75, ppu / 32));
    ctx.beginPath();
    ctx.arc(originX, originY, radiusPx, 0, Math.PI * 2);
    ctx.strokeStyle = blueRgba(alpha * 0.26);
    ctx.lineWidth = slamStrokeW * 2.4;
    ctx.stroke();
    ctx.strokeStyle = blueRgba(alpha * 0.9);
    ctx.lineWidth = slamStrokeW;
    ctx.stroke();
    ctx.restore();
  }

  /**
   * Renders the Self-Throw Dash aim trajectory preview while the player holds the dash aim button.
   * Hidden cleanly when the player cannot afford the dash (exhausted / low energy / below minEnergy / unanchored).
   */
  public drawFlightDashAimPreview(char: Character, ppu: number, arena: Arena): void {
    const preview = char.activeDashPreview;
    if (!preview) return;

    const ctx = this.ctx;
    const useHover = this.viewSettings.verticalVisuals === "hover" || this.viewSettings.verticalVisuals === "both";
    const hoverScale = useHover ? this.viewSettings.visualAltitudeScale : 0;
    const useBigger = this.viewSettings.verticalVisuals === "bigger" || this.viewSettings.verticalVisuals === "both";

    // In cancel zone (stick centered / cursor close to self): show subtle neutral cancel ring only, no trajectory arc
    if (preview.plan.isCancelZone) {
      const charScale = useBigger ? Renderer.getAltitudeScale(char.position.z, arena.wallHeight) : 1.0;
      const charSx = char.position.x * ppu;
      const charSy = (char.position.y - char.position.z * hoverScale) * ppu;
      const cancelR = (char.colliderRadius || 0.36) * ppu * charScale + 5;
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.arc(charSx, charSy, cancelR, 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(148, 163, 184, 0.55)";
      ctx.lineWidth = 1.8;
      ctx.stroke();
      ctx.restore();
      return;
    }

    if (!preview.plan.canExecute || preview.points.length < 2) return;

    ctx.save();

    // 1. Subtle ground-shadow track so 3D elevation is immediately legible
    ctx.beginPath();
    for (let i = 0; i < preview.points.length; i++) {
      const pt = preview.points[i];
      const gx = pt.x * ppu;
      const gy = pt.y * ppu;
      if (i === 0) ctx.moveTo(gx, gy);
      else ctx.lineTo(gx, gy);
    }
    ctx.strokeStyle = "rgba(168, 85, 247, 0.22)";
    ctx.lineWidth = Math.max(1.2, 2.0 * (ppu / 32));
    ctx.setLineDash([4, 6]);
    ctx.stroke();

    // 2. Elevated dotted ballistic arc
    ctx.beginPath();
    for (let i = 0; i < preview.points.length; i++) {
      const pt = preview.points[i];
      const sx = pt.x * ppu;
      const sy = (pt.y - pt.z * hoverScale) * ppu;
      if (i === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    }
    const dashArcW = Math.max(2.0, 3.0 * (ppu / 32));
    ctx.lineCap = "round";
    ctx.setLineDash([5, 6]);
    ctx.strokeStyle = "rgba(168, 85, 247, 0.28)";
    ctx.lineWidth = dashArcW * 2.2;
    ctx.stroke();
    ctx.strokeStyle = "rgba(192, 132, 252, 0.9)";
    ctx.lineWidth = dashArcW;
    ctx.stroke();

    // 3. Destination / catch marker circle
    ctx.setLineDash([]);
    const endScale = useBigger ? Renderer.getAltitudeScale(preview.endZ, arena.wallHeight) : 1.0;
    const charR = (char.hasCollider ? char.colliderRadius : (char.colliderModule?.radius ?? 0.36)) * ppu * endScale;
    const endSx = preview.endX * ppu;
    const endSy = (preview.endY - preview.endZ * hoverScale) * ppu;

    ctx.beginPath();
    ctx.arc(endSx, endSy, Math.max(5, charR), 0, Math.PI * 2);
    ctx.fillStyle = preview.hitWall ? "rgba(244, 63, 94, 0.16)" : "rgba(192, 132, 252, 0.18)";
    ctx.fill();
    ctx.strokeStyle = preview.hitWall ? "rgba(244, 63, 94, 0.85)" : "rgba(216, 180, 254, 0.95)";
    ctx.lineWidth = Math.max(1.5, 2.2 * (ppu / 32));
    ctx.stroke();

    // Subtle vertical drop stem from elevated catch point to ground shadow
    if (preview.endZ > 0.15 && hoverScale > 0.001) {
      ctx.beginPath();
      ctx.moveTo(endSx, endSy);
      ctx.lineTo(preview.endX * ppu, preview.endY * ppu);
      ctx.strokeStyle = "rgba(192, 132, 252, 0.35)";
      ctx.lineWidth = 1.2;
      ctx.setLineDash([2, 3]);
      ctx.stroke();
    }

    // 4. Tight charging aura ring around character
    const charScale = useBigger ? Renderer.getAltitudeScale(char.position.z, arena.wallHeight) : 1.0;
    const charSx = char.position.x * ppu;
    const charSy = (char.position.y - char.position.z * hoverScale) * ppu;
    const pulse = 0.5 + 0.5 * Math.sin(performance.now() * 0.015);
    const auraR = (char.colliderRadius || 0.36) * ppu * charScale + 4 + pulse * 2.5;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.arc(charSx, charSy, auraR, 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(216, 180, 254, ${(0.55 + pulse * 0.35).toFixed(2)})`;
    ctx.lineWidth = 2.0;
    ctx.stroke();

    ctx.restore();
  }

  /**
   * Renders a character-anchored directional aim preview while dragging the touch Telepunch joystick:
   * shows the exact fan coverage (startOffset, maxRange, arcAngleDeg), animated outward wave pulse,
   * central direction arrow, and a dashed red cancel ring when dragged back into the cancel zone.
   */
  public drawTelepunchAimPreview(
    char: Character,
    ppu: number,
    arena: Arena,
    visibleCharacters: Character[]
  ): void {
    const preview = char.telepunchAimPreview;
    const mod = char.telepunchModule;
    if (!preview || !preview.active || !mod || !mod.enabled) return;

    const ctx = this.ctx;
    const useHover = this.viewSettings.verticalVisuals === "hover" || this.viewSettings.verticalVisuals === "both";
    const hoverScale = useHover ? this.viewSettings.visualAltitudeScale : 0;
    const useBigger = this.viewSettings.verticalVisuals === "bigger" || this.viewSettings.verticalVisuals === "both";

    const effPos = this.getEffectiveObjectPosition(char, arena, visibleCharacters);
    const vx = char.visualOffset ? char.visualOffset.x : 0;
    const vy = char.visualOffset ? char.visualOffset.y : 0;
    const cx = (effPos.x - vx) * ppu;
    const cy = (effPos.y - vy - effPos.z * hoverScale) * ppu;
    const altitudeScale = useBigger ? Renderer.getAltitudeScale(effPos.z, arena.wallHeight) : 1.0;
    const charR = (char.hasCollider ? char.colliderRadius : (char.colliderModule?.radius ?? 0.36)) * ppu * altitudeScale;

    ctx.save();

    if (preview.inCancelZone) {
      const cancelR = charR + 5;
      ctx.beginPath();
      ctx.arc(cx, cy, cancelR, 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(15, 23, 42, 0.55)";
      ctx.lineWidth = 4;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(cx, cy, cancelR, 0, Math.PI * 2);
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = "#ef4444";
      ctx.globalAlpha = 0.85;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.restore();
      return;
    }

    const dirMag = Math.hypot(preview.dirX, preview.dirY);
    const dirX = dirMag > 0.001 ? preview.dirX / dirMag : Math.cos(char.facingAngle ?? 0);
    const dirY = dirMag > 0.001 ? preview.dirY / dirMag : Math.sin(char.facingAngle ?? 0);
    const baseAngle = Math.atan2(dirY, dirX);

    const reg = char.properties;
    const startOffset = mod.getStartOffset(reg);
    const maxRange = Math.max(startOffset + 0.35, mod.getMaxRange(reg));
    const maxTravelDist = Math.max(0.35, maxRange - startOffset);
    const arcHalfRad = (mod.getArcAngleDeg(reg) * 0.5) * (Math.PI / 180);

    const nowMs = performance.now();
    const nowSec = nowMs * 0.001;
    const isOnCooldown = !mod.canFireNow(nowMs, reg);
    const isExhausted = Boolean(mod.consumesEnergy && char.energyPool?.enabled && char.energyPool.isExhausted);
    const readyAlpha = (isOnCooldown || isExhausted) ? 0.42 : 1.0;

    const ox = cx + dirX * startOffset * ppu;
    const oy = cy + dirY * startOffset * ppu;
    const rMax = maxTravelDist * ppu;
    const startAng = baseAngle - arcHalfRad;
    const endAng = baseAngle + arcHalfRad;

    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    // 1. Directional fan wedge fill centered at focal origin (ox, oy)
    const grad = ctx.createRadialGradient(ox, oy, Math.max(2, rMax * 0.05), ox, oy, Math.max(4, rMax));
    grad.addColorStop(0, "rgba(168, 85, 247, 0.22)");
    grad.addColorStop(0.65, "rgba(192, 132, 252, 0.11)");
    grad.addColorStop(1, "rgba(192, 132, 252, 0.03)");
    ctx.globalAlpha = readyAlpha;
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(ox, oy);
    ctx.arc(ox, oy, rMax, startAng, endAng);
    ctx.closePath();
    ctx.fill();

    // 2. Side edge rays and dashed outer reach arc showing exact wave coverage
    ctx.strokeStyle = "rgba(192, 132, 252, 0.45)";
    ctx.lineWidth = Math.max(1.2, 1.5 * (ppu / 32));
    ctx.setLineDash([4, 5]);
    ctx.beginPath();
    ctx.moveTo(ox, oy);
    ctx.lineTo(ox + Math.cos(startAng) * rMax, oy + Math.sin(startAng) * rMax);
    ctx.moveTo(ox, oy);
    ctx.lineTo(ox + Math.cos(endAng) * rMax, oy + Math.sin(endAng) * rMax);
    ctx.stroke();

    ctx.strokeStyle = "rgba(216, 180, 254, 0.65)";
    ctx.lineWidth = Math.max(1.4, 1.8 * (ppu / 32));
    ctx.setLineDash([6, 6]);
    ctx.beginPath();
    ctx.arc(ox, oy, rMax, startAng, endAng);
    ctx.stroke();
    ctx.setLineDash([]);

    // 3. Subtle animated outward pulse arc communicating wave propagation direction
    const u = (nowSec * 1.45) % 1;
    const pulseR = rMax * (0.12 + 0.86 * u);
    const pulseAlpha = Math.sin(u * Math.PI) * 0.62 * readyAlpha;
    if (pulseAlpha > 0.02 && pulseR > 3) {
      ctx.globalAlpha = pulseAlpha;
      ctx.strokeStyle = "#e9d5ff";
      ctx.lineWidth = Math.max(1.5, 2.2 * (ppu / 32));
      ctx.beginPath();
      ctx.arc(ox, oy, pulseR, startAng, endAng);
      ctx.stroke();
    }

    // 4. Short bright highlight arc on the aiming rim of the character
    ctx.globalAlpha = readyAlpha * 0.9;
    ctx.strokeStyle = "#e9d5ff";
    ctx.lineWidth = Math.max(2.2, 2.8 * (ppu / 32));
    ctx.beginPath();
    ctx.arc(cx, cy, charR + 4, baseAngle - 0.65, baseAngle + 0.65);
    ctx.stroke();

    // 5. Crisp central aim line + chevron arrowhead + focal ignition dot
    const lineStartX = cx + dirX * (charR + 2);
    const lineStartY = cy + dirY * (charR + 2);
    const tipDist = Math.max(10, rMax * 0.72);
    const tipX = ox + dirX * tipDist;
    const tipY = oy + dirY * tipDist;

    ctx.globalAlpha = readyAlpha * 0.55;
    ctx.strokeStyle = "rgba(15, 23, 42, 0.75)";
    ctx.lineWidth = Math.max(3.6, 4.4 * (ppu / 32));
    ctx.beginPath();
    ctx.moveTo(lineStartX, lineStartY);
    ctx.lineTo(tipX, tipY);
    ctx.stroke();

    ctx.globalAlpha = readyAlpha * 0.95;
    ctx.strokeStyle = "#e9d5ff";
    ctx.lineWidth = Math.max(2.0, 2.4 * (ppu / 32));
    ctx.beginPath();
    ctx.moveTo(lineStartX, lineStartY);
    ctx.lineTo(tipX, tipY);
    ctx.stroke();

    const headLen = Math.max(8, Math.min(14, 10 * (ppu / 32)));
    const headSpread = 0.55;
    ctx.fillStyle = "#e9d5ff";
    ctx.strokeStyle = "rgba(15, 23, 42, 0.65)";
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(tipX + dirX * (headLen * 0.35), tipY + dirY * (headLen * 0.35));
    ctx.lineTo(
      tipX - Math.cos(baseAngle - headSpread) * headLen,
      tipY - Math.sin(baseAngle - headSpread) * headLen
    );
    ctx.lineTo(
      tipX - Math.cos(baseAngle + headSpread) * headLen,
      tipY - Math.sin(baseAngle + headSpread) * headLen
    );
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Small focal origin dot at (ox, oy)
    ctx.beginPath();
    ctx.arc(ox, oy, Math.max(2.5, 3.2 * (ppu / 32)), 0, Math.PI * 2);
    ctx.fillStyle = "#c084fc";
    ctx.fill();
    ctx.strokeStyle = "#e9d5ff";
    ctx.lineWidth = 1.1;
    ctx.stroke();

    ctx.restore();
  }

  /**
   * Renders a zero-shadowBlur swept-circle roll trajectory preview for Speed Ball,
   * stopping at the first wall, arena boundary, object, or character.
   */
  public drawRollTrajectory(
    char: Character,
    ppu: number,
    arena: Arena,
    characters: Character[],
    objects: GameObject[]
  ): void {
    const preview = RollMovementCapability.computeRollTrajectoryPreview(char, arena, [
      ...characters,
      ...objects,
    ]);
    if (!preview) return;

    const ctx = this.ctx;
    const useHover = this.viewSettings.verticalVisuals === "hover" || this.viewSettings.verticalVisuals === "both";
    const useBigger = this.viewSettings.verticalVisuals === "bigger" || this.viewSettings.verticalVisuals === "both";
    const hoverScale = useHover ? this.viewSettings.visualAltitudeScale : 0;
    const endZ = preview.endZ ?? preview.z;
    const altScale = useBigger ? Renderer.getAltitudeScale(endZ, arena.wallHeight) : 1.0;

    const rollMod = char.rollMovementModule;
    const isMaxAccel = Boolean(rollMod?.isRolling && rollMod?.isSprinting);
    const isBaseAccel = Boolean(rollMod?.isRolling && !rollMod?.isSprinting);
    const mainColor = isMaxAccel
      ? "rgba(245, 158, 11, 0.55)"
      : isBaseAccel
        ? "rgba(56, 189, 248, 0.50)"
        : "rgba(255, 255, 255, 0.35)";
    const fillColor = isMaxAccel
      ? "rgba(245, 158, 11, 0.10)"
      : isBaseAccel
        ? "rgba(56, 189, 248, 0.08)"
        : "rgba(255, 255, 255, 0.05)";
    const shadowColor = isMaxAccel
      ? "rgba(245, 158, 11, 0.16)"
      : isBaseAccel
        ? "rgba(56, 189, 248, 0.14)"
        : "rgba(255, 255, 255, 0.10)";
    const dotColor = isMaxAccel
      ? "rgba(251, 191, 36, 0.70)"
      : isBaseAccel
        ? "rgba(56, 189, 248, 0.65)"
        : "rgba(255, 255, 255, 0.45)";

    // Build trimmed polyline starting at the ball's leading edge (trim ballRadius from start)
    const rawPts = preview.points && preview.points.length >= 2
      ? preview.points
      : [
        { x: preview.startX, y: preview.startY, z: preview.z },
        { x: preview.endX, y: preview.endY, z: endZ },
      ];
    const pts: Array<{ x: number; y: number; z: number }> = [];
    if (preview.distance > preview.ballRadius) {
      let remaining = preview.ballRadius;
      let started = false;
      for (let i = 0; i < rawPts.length - 1; i++) {
        const a = rawPts[i];
        const b = rawPts[i + 1];
        if (!started) {
          const segLen = Math.hypot(b.x - a.x, b.y - a.y);
          if (segLen >= remaining && segLen > 1e-6) {
            const t = remaining / segLen;
            pts.push({
              x: a.x + (b.x - a.x) * t,
              y: a.y + (b.y - a.y) * t,
              z: a.z + (b.z - a.z) * t,
            });
            pts.push(b);
            started = true;
          } else {
            remaining -= segLen;
          }
        } else {
          pts.push(b);
        }
      }
      if (pts.length < 2) {
        pts.length = 0;
        pts.push(...rawPts);
      }
    } else {
      pts.push(...rawPts);
    }

    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    // 1. Subtle ground-plane dashed shadow strictly under elevated / airborne segments
    if (hoverScale > 0.001) {
      let inElevatedRun = false;
      ctx.beginPath();
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        if (p.z > 0.08) {
          if (!inElevatedRun) {
            ctx.moveTo(p.x * ppu, p.y * ppu);
            inElevatedRun = true;
          } else {
            ctx.lineTo(p.x * ppu, p.y * ppu);
          }
        } else if (inElevatedRun) {
          ctx.lineTo(p.x * ppu, p.y * ppu);
          inElevatedRun = false;
        }
      }
      ctx.strokeStyle = shadowColor;
      ctx.lineWidth = Math.max(1.2, 1.8 * (ppu / 32));
      ctx.setLineDash([4, 6]);
      ctx.stroke();
    }

    // 2. Main 3D trajectory guide curve (follows wall top, parabolic drop, and ground roll)
    ctx.beginPath();
    ctx.moveTo(pts[0].x * ppu, (pts[0].y - pts[0].z * hoverScale) * ppu);
    for (let i = 1; i < pts.length; i++) {
      ctx.lineTo(pts[i].x * ppu, (pts[i].y - pts[i].z * hoverScale) * ppu);
    }
    ctx.strokeStyle = mainColor;
    ctx.lineWidth = Math.max(1.8, 2.4 * (ppu / 32));
    ctx.setLineDash([6, 6]);
    ctx.stroke();

    // 3. Ghost stop circle at predicted impact position
    const sx1 = preview.endX * ppu;
    const sy1 = (preview.endY - endZ * hoverScale) * ppu;
    ctx.setLineDash([]);
    const ghostR = Math.max(4, preview.ballRadius * ppu * altScale);
    ctx.beginPath();
    ctx.arc(sx1, sy1, ghostR, 0, Math.PI * 2);
    ctx.fillStyle = fillColor;
    ctx.fill();
    ctx.strokeStyle = mainColor;
    ctx.lineWidth = Math.max(1.4, 2.0 * (ppu / 32));
    ctx.stroke();

    // 4. Small bright contact dot on the exact wall/entity contact point
    if (preview.hitType !== "none") {
      const cx = preview.contactX * ppu;
      const cy = (preview.contactY - endZ * hoverScale) * ppu;
      ctx.beginPath();
      ctx.arc(cx, cy, Math.max(2.5, 3.2 * (ppu / 32)), 0, Math.PI * 2);
      ctx.fillStyle = dotColor;
      ctx.fill();
    }

    ctx.restore();
  }

  /**
   * Renders a sleek, fixed vertical trigger-pull throttle bar centered in the
   * player's viewport when using stickDirectionDriveButton ("Stick Aims Direction
   * + Trigger Accelerates"): fills upward from 0% to 100% with a clear threshold
   * tick/label and a sliding horizontal pull marker.
   */
  public drawRollTriggerGauge(char: Character, vp: CanvasViewport): void {
    const g = char.rollTriggerGauge;
    if (!g || !g.active || g.pullValue <= 0.01) return;

    const ctx = this.ctx;
    const cx = vp.x + vp.width / 2;
    const cy = vp.y + vp.height / 2;
    const minDim = Math.min(vp.width, vp.height);
    const barH = Math.max(130, Math.min(220, minDim * 0.30));
    const barW = 10;
    const x = cx - barW / 2;
    const yTop = cy - barH / 2;
    const yBottom = cy + barH / 2;
    const radius = barW / 2;

    const yAt = (t: number) => yBottom - Math.max(0, Math.min(1, t)) * barH;

    const pullT = Math.max(0, Math.min(1, g.pullValue));
    const threshT = Math.max(0, Math.min(1, g.threshold));
    const isInHigh = g.highAccelEnabled && pullT > threshT;
    const isInBase = pullT > g.deadzone && !isInHigh;

    const rollMod = char.rollMovementModule;
    const sprintDepleted = Boolean(
      rollMod?.sprintConsumesEnergy &&
      char.energyPool?.enabled &&
      !char.energyPool.infiniteEnergy &&
      (char.energyPool.isExhausted ||
        char.energyPool.getCurrentStamina(char.properties) <= 0.0001 ||
        char.energyPool.getCurrentEnergy(char.properties) <= 0.0001)
    );

    const activeColor = isInHigh
      ? (sprintDepleted ? "rgba(248, 113, 113, 0.92)" : "#fbbf24")
      : isInBase
        ? "#38bdf8"
        : "rgba(226, 232, 240, 0.88)";

    ctx.save();
    ctx.beginPath();
    ctx.rect(vp.x, vp.y, vp.width, vp.height);
    ctx.clip();

    const hudOpacity =
      typeof this.viewSettings.hudOpacity === "number" && Number.isFinite(this.viewSettings.hudOpacity)
        ? Math.max(0.1, Math.min(1.0, this.viewSettings.hudOpacity))
        : 0.7;
    ctx.globalAlpha = hudOpacity;

    // 1. Outer rounded pill housing
    ctx.beginPath();
    ctx.roundRect(x, yTop, barW, barH, radius);
    ctx.fillStyle = "rgba(15, 23, 42, 0.65)";
    ctx.fill();

    // Clipped interior zones + upward fill
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(x, yTop, barW, barH, radius);
    ctx.clip();

    if (g.highAccelEnabled) {
      const yTh = yAt(threshT);
      ctx.fillStyle = "rgba(251, 191, 36, 0.12)";
      ctx.fillRect(x, yTop, barW, yTh - yTop);
    }

    // Subtle deadzone floor line
    const yDz = yAt(g.deadzone);
    ctx.beginPath();
    ctx.moveTo(x, yDz);
    ctx.lineTo(x + barW, yDz);
    ctx.strokeStyle = "rgba(148, 163, 184, 0.25)";
    ctx.lineWidth = 1;
    ctx.stroke();

    // Active upward fill
    if (pullT > 0.005) {
      const baseEndT = g.highAccelEnabled ? Math.min(pullT, threshT) : pullT;
      if (baseEndT > 0.002) {
        const yBaseTop = yAt(baseEndT);
        const baseGrad = ctx.createLinearGradient(0, yBaseTop, 0, yBottom);
        baseGrad.addColorStop(0, "#38bdf8");
        baseGrad.addColorStop(1, "#0284c7");
        ctx.fillStyle = baseGrad;
        ctx.fillRect(x, yBaseTop, barW, yBottom - yBaseTop);
      }
      if (g.highAccelEnabled && pullT > threshT) {
        const yTh = yAt(threshT);
        const yPullTop = yAt(pullT);
        if (sprintDepleted) {
          ctx.fillStyle = "rgba(248, 113, 113, 0.85)";
        } else {
          const highGrad = ctx.createLinearGradient(0, yPullTop, 0, yTh);
          highGrad.addColorStop(0, "#fde047");
          highGrad.addColorStop(1, "#f59e0b");
          ctx.fillStyle = highGrad;
        }
        ctx.fillRect(x, yPullTop, barW, yTh - yPullTop);
      }
    }
    ctx.restore();

    // Stroke housing border colored by active zone
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(x, yTop, barW, barH, radius);
    if (isInHigh && !sprintDepleted) {
      ctx.strokeStyle = "rgba(251, 191, 36, 0.30)";
      ctx.lineWidth = 4.5;
      ctx.stroke();
      ctx.strokeStyle = "rgba(251, 191, 36, 0.88)";
    } else if (isInBase) {
      ctx.strokeStyle = "rgba(56, 189, 248, 0.82)";
    } else {
      ctx.strokeStyle = "rgba(148, 163, 184, 0.55)";
    }
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.restore();

    // 2. Threshold tick mark + percentage micro-label
    if (g.highAccelEnabled) {
      const yTh = yAt(threshT);
      const tickHalfW = barW / 2 + 8;
      ctx.lineCap = "round";

      ctx.beginPath();
      ctx.moveTo(cx - tickHalfW, yTh);
      ctx.lineTo(cx + tickHalfW, yTh);
      ctx.strokeStyle = "rgba(15, 23, 42, 0.9)";
      ctx.lineWidth = 4.2;
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(cx - tickHalfW, yTh);
      ctx.lineTo(cx + tickHalfW, yTh);
      ctx.strokeStyle = pullT > threshT ? "#fde047" : "rgba(248, 250, 252, 0.9)";
      ctx.lineWidth = 2.0;
      ctx.stroke();
    }

    // 3. Current trigger pull marker (horizontal pill bar)
    const yPull = yAt(pullT);
    const markerW = barW + 18;
    const markerH = 4.5;
    const markerX = cx - markerW / 2;
    const markerY = yPull - markerH / 2;

    ctx.save();
    ctx.beginPath();
    ctx.roundRect(markerX, markerY, markerW, markerH, 2.25);
    if (isInHigh && !sprintDepleted) {
      ctx.strokeStyle = "rgba(251, 191, 36, 0.35)";
      ctx.lineWidth = 5.5;
      ctx.stroke();
    }
    ctx.fillStyle = activeColor;
    ctx.fill();
    ctx.strokeStyle = "rgba(15, 23, 42, 0.92)";
    ctx.lineWidth = 2.0;
    ctx.stroke();
    ctx.restore();

    ctx.restore();
  }

  /**
   * Renders a centered vertical stage rail showing discrete notches for multi-notch
   * touch switches (e.g. Speed Ball's accel_switch: MAX, ACCEL, OFF, BRAKE).
   */
  public drawTouchSwitchStageIndicator(char: Character, vp: CanvasViewport): void {
    const indicators = (char as any)._touchSwitchIndicators as TouchSwitchStageIndicator[] | undefined;
    if (!indicators || indicators.length === 0) return;

    const ctx = this.ctx;
    const baseHudOpacity =
      typeof this.viewSettings.hudOpacity === "number" && Number.isFinite(this.viewSettings.hudOpacity)
        ? Math.max(0.1, Math.min(1.0, this.viewSettings.hudOpacity))
        : 0.7;

    const cx = vp.x + vp.width / 2;
    const cy = vp.y + vp.height / 2;
    const minDim = Math.min(vp.width, vp.height);
    const totalSpan = Math.max(108, Math.min(170, minDim * 0.24));
    const barW = 12;
    const radius = barW / 2;
    const padY = 14;

    ctx.save();
    ctx.beginPath();
    ctx.rect(vp.x, vp.y, vp.width, vp.height);
    ctx.clip();

    for (let i = 0; i < indicators.length; i++) {
      const ind = indicators[i];
      if (!ind || ind.fadeAlpha <= 0.01) continue;
      const offsetX = indicators.length > 1 ? (i - (indicators.length - 1) / 2) * 86 : 0;
      const ix = cx + offsetX;
      const x = ix - barW / 2;
      const count = Math.max(1, ind.maxNotch - ind.minNotch);
      const yTopSpan = cy - totalSpan / 2;
      const yBottomSpan = cy + totalSpan / 2;
      const yTop = yTopSpan - padY;
      const barH = totalSpan + padY * 2;

      const yAtNotch = (n: number) =>
        yBottomSpan - ((n - ind.minNotch) / count) * totalSpan;

      const activeMeta =
        ind.notches.find((n) => n.index === ind.activeNotch) ||
        ind.notches[0] || { index: 0, icon: "⏸", color: "#94a3b8", label: "OFF" };

      const opacityScale = ind.isDragging ? 1.0 : ind.isLocked ? 0.78 : 0.9;
      ctx.save();
      ctx.globalAlpha = Math.max(0.05, Math.min(1, baseHudOpacity * opacityScale * ind.fadeAlpha));

      // 1. Dark rounded pill housing
      ctx.beginPath();
      ctx.roundRect(x, yTop, barW, barH, radius);
      ctx.fillStyle = "rgba(15, 23, 42, 0.52)";
      ctx.fill();

      // 2. Clipped directional active fill from notch 0 (OFF) to activeNotch
      const yZero = yAtNotch(0);
      const yActive = yAtNotch(ind.activeNotch);
      if (ind.activeNotch !== 0) {
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(x, yTop, barW, barH, radius);
        ctx.clip();

        if (ind.activeNotch > 0) {
          const yOne = yAtNotch(Math.min(1, ind.activeNotch));
          const grad1 = ctx.createLinearGradient(0, yOne, 0, yZero);
          grad1.addColorStop(0, "#38bdf8");
          grad1.addColorStop(1, "#0284c7");
          ctx.fillStyle = grad1;
          ctx.fillRect(x, yOne, barW, yZero - yOne);

          if (ind.activeNotch > 1) {
            const grad2 = ctx.createLinearGradient(0, yActive, 0, yOne);
            grad2.addColorStop(0, "#fde047");
            grad2.addColorStop(1, "#f59e0b");
            ctx.fillStyle = grad2;
            ctx.fillRect(x, yActive, barW, yOne - yActive);
          }
        } else {
          const brakeCol = activeMeta.color || "#ef4444";
          const gradNeg = ctx.createLinearGradient(0, yZero, 0, yActive);
          gradNeg.addColorStop(0, brakeCol);
          gradNeg.addColorStop(1, "#991b1b");
          ctx.fillStyle = gradNeg;
          ctx.fillRect(x, yZero, barW, yActive - yZero);
        }
        ctx.restore();
      }

      // Stroke pill border tinted by active stage color
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(x, yTop, barW, barH, radius);
      if (ind.activeNotch !== 0) {
        ctx.strokeStyle = activeMeta.color;
        ctx.lineWidth = (ind.isDragging ? 1.8 : 1.4) + 3.2;
        ctx.globalAlpha *= 0.25;
        ctx.stroke();
        ctx.globalAlpha /= 0.25;
      }
      ctx.strokeStyle = activeMeta.color;
      ctx.lineWidth = ind.isDragging ? 1.8 : 1.4;
      ctx.stroke();
      ctx.restore();

      // 3. Subtle horizontal baseline tick at notch 0 (OFF)
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(ix - barW / 2 - 6, yZero);
      ctx.lineTo(ix + barW / 2 + 6, yZero);
      ctx.strokeStyle = "rgba(226, 232, 240, 0.5)";
      ctx.lineWidth = 1.5;
      ctx.lineCap = "round";
      ctx.stroke();
      ctx.restore();

      // 4. Discrete notch dots, mini inactive icons on left, glowing active badge + right label pill
      for (const n of ind.notches) {
        const ny = yAtNotch(n.index);
        if (n.index === ind.activeNotch) continue;

        ctx.beginPath();
        ctx.arc(ix, ny, 4, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(15, 23, 42, 0.85)";
        ctx.fill();
        ctx.strokeStyle = n.color;
        ctx.lineWidth = 1.4;
        ctx.stroke();

        ctx.save();
        ctx.globalAlpha *= ind.isDragging ? 0.72 : 0.42;
        ctx.font = "11px sans-serif";
        ctx.textAlign = "right";
        ctx.textBaseline = "middle";
        ctx.fillStyle = "#f8fafc";
        ctx.fillText(n.icon, ix - barW / 2 - 10, ny + 0.5);
        ctx.restore();
      }

      // Active badge (layered halo replaces shadowBlur)
      const badgeR = 13.5;
      ctx.save();
      ctx.beginPath();
      ctx.arc(ix, yActive, badgeR + (ind.isDragging ? 3.5 : 2.2), 0, Math.PI * 2);
      ctx.strokeStyle = activeMeta.color;
      ctx.lineWidth = ind.isDragging ? 4.5 : 3.0;
      ctx.globalAlpha *= 0.28;
      ctx.stroke();
      ctx.restore();

      ctx.save();
      ctx.beginPath();
      ctx.arc(ix, yActive, badgeR, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(15, 23, 42, 0.92)";
      ctx.fill();
      ctx.strokeStyle = activeMeta.color;
      ctx.lineWidth = 2.2;
      ctx.stroke();
      ctx.restore();

      if (ind.isDragging) {
        ctx.beginPath();
        ctx.arc(ix, yActive, badgeR + 2.6, 0, Math.PI * 2);
        ctx.strokeStyle = "rgba(255, 255, 255, 0.85)";
        ctx.lineWidth = 1.3;
        ctx.stroke();
      } else if (ind.isLocked) {
        ctx.beginPath();
        ctx.arc(ix, yActive, badgeR + 3.2, 0, Math.PI * 2);
        ctx.strokeStyle = activeMeta.color;
        ctx.globalAlpha *= 0.65;
        ctx.lineWidth = 1.2;
        ctx.stroke();
        ctx.globalAlpha /= 0.65;
      }

      ctx.font = "14px sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = "#f8fafc";
      ctx.fillText(activeMeta.icon, ix, yActive + 0.5);

      // Right-side compact stage pill next to active notch
      const labelText = ind.isLocked ? `${activeMeta.label} 🔒` : activeMeta.label;
      ctx.font = "700 10px sans-serif";
      const textW = ctx.measureText(labelText).width;
      const pillPadX = 6;
      const pillW = textW + pillPadX * 2;
      const pillH = 18;
      const pillX = ix + badgeR + 7;
      const pillY = yActive - pillH / 2;

      ctx.beginPath();
      ctx.roundRect(pillX, pillY, pillW, pillH, 5);
      ctx.fillStyle = "rgba(15, 23, 42, 0.78)";
      ctx.fill();
      ctx.strokeStyle = activeMeta.color;
      ctx.lineWidth = 1.2;
      ctx.stroke();

      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillStyle = activeMeta.index === 0 ? "#e2e8f0" : activeMeta.color;
      ctx.fillText(labelText, pillX + pillPadX, yActive + 0.5);

      ctx.restore();
    }

    ctx.restore();
  }

  /**
   * Renders a burst of Telepath's psychokinetic powers erupting from the character
   * in the opposite direction of their self-throw dash (local & remote).
   */
  public drawFlightDashEffect(char: Character, ppu: number, arena: Arena, isElevatedPass = false, now = performance.now()): void {
    const fm = char.flightModule;
    if (!fm || !fm.dashEnabled) return;

    const dashTime = fm.lastVisualDashTime;
    if (!dashTime || dashTime <= 0) return;

    const elevatedThreshold = Math.max(0.5, arena.wallHeight - 0.15);
    const pos = fm.lastVisualDashPos || char.position;
    const dashIsElevated = (pos.z ?? 0) >= elevatedThreshold;
    if (dashIsElevated !== isElevatedPass) return;

    const elapsed = now - dashTime;
    const duration = 420;
    if (elapsed < 0 || elapsed > duration) return;

    const ctx = this.ctx;
    const useHover = this.viewSettings.verticalVisuals === "hover" || this.viewSettings.verticalVisuals === "both";
    const hoverScale = useHover ? this.viewSettings.visualAltitudeScale : 0;

    const progress = Math.max(0, Math.min(1.0, elapsed / duration));
    const easeOut = 1.0 - Math.pow(1.0 - progress, 2.5);
    const fadeIn = Math.min(1.0, elapsed / 30);
    const fadeOut = Math.pow(1.0 - progress, 1.85);
    const alpha = fadeIn * fadeOut;
    if (alpha <= 0.008) return;

    const ox = pos.x * ppu;
    const oy = (pos.y - (pos.z ?? 0) * hoverScale) * ppu;
    const dirX = fm.lastVisualDashDir?.x ?? 1;
    const dirY = fm.lastVisualDashDir?.y ?? 0;
    // Emit strictly in the opposite direction of the dash (Newton's 3rd-law telekinetic push-off)
    const backAngle = Math.atan2(-dirY, -dirX);
    const baseR = Math.max(6, (char.colliderRadius || 0.36) * ppu);
    const speedNorm = Math.max(0.45, Math.min(1.35, (fm.lastVisualDashSpeed || 16) / 16));
    const maxBurstDist = baseR * (2.6 + 2.4 * speedNorm);
    const nowSec = now * 0.001;
    // Deterministic per-dash seed so particles travel smoothly across frames
    const dashSeed = ((dashTime * 0.0137) % 100) + (pos.x * 3.17 + pos.y * 7.31);
    const colors = ["#c084fc", "#a855f7", "#e879f9", "#e9d5ff"];

    ctx.save();
    ctx.lineCap = "round";

    // 1. Short ignition flare right at the rear edge of takeoff
    if (elapsed < 160) {
      const ignT = 1.0 - elapsed / 160;
      const ignAlpha = ignT * ignT;
      const flareX = ox + Math.cos(backAngle) * baseR * 0.45;
      const flareY = oy + Math.sin(backAngle) * baseR * 0.45;
      const flareR = baseR * (0.45 + (1 - ignT) * 0.65);
      ctx.beginPath();
      const flareSteps = 20;
      for (let i = 0; i <= flareSteps; i++) {
        const a = (i / flareSteps) * Math.PI * 2;
        const wob = Math.sin(a * 4 + nowSec * 16 + dashSeed) * baseR * 0.14 * ignT;
        const px = flareX + Math.cos(a) * (flareR + wob);
        const py = flareY + Math.sin(a) * (flareR + wob);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fillStyle = `rgba(216, 180, 254, ${(ignAlpha * 0.28).toFixed(3)})`;
      ctx.fill();
      ctx.strokeStyle = `rgba(232, 121, 249, ${(ignAlpha * 0.75).toFixed(3)})`;
      ctx.lineWidth = Math.max(1.2, 2.2 * (ppu / 32));
      ctx.stroke();
    }

    // 2. Dual wavy psychokinetic shockwave ribbons blasting opposite the dash direction
    const drawBackWavyArc = (
      distPx: number,
      halfArcRad: number,
      strokeColor: string,
      lineWidth: number,
      ampPx: number,
      phaseOffset: number,
      alphaScale: number
    ) => {
      if (distPx < 3 || alpha * alphaScale <= 0.008) return;
      const steps = 24;
      ctx.globalAlpha = Math.max(0, Math.min(1, alpha * alphaScale));
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = Math.max(0.8, lineWidth);
      ctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const frac = i / steps;
        const ang = backAngle - halfArcRad + frac * (halfArcRad * 2);
        const endTaper = Math.sin(frac * Math.PI);
        const ripple =
          Math.sin(frac * Math.PI * 5 + nowSec * 15 + dashSeed * 11 + phaseOffset) * ampPx +
          Math.cos(frac * Math.PI * 9 - nowSec * 11 + phaseOffset) * (ampPx * 0.45);
        const r = Math.max(2, distPx + ripple * endTaper);
        const px = ox + Math.cos(ang) * r;
        const py = oy + Math.sin(ang) * r;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
    };

    const frontDist = baseR * 0.5 + maxBurstDist * 0.72 * easeOut;
    const trailDist = baseR * 0.35 + maxBurstDist * 0.44 * Math.pow(easeOut, 0.85);
    const widthScale = Math.max(0.75, ppu / 32) * (0.55 + 0.45 * alpha);
    const ampScale = (2.6 * (ppu / 32)) * (0.5 + 0.5 * (1 - progress * 0.6));

    // Outer primary violet ribbon + bright lavender core
    drawBackWavyArc(frontDist, 0.92, "#a855f7", 3.6 * widthScale, ampScale, 0.0, 0.75);
    drawBackWavyArc(frontDist, 0.86, "#e9d5ff", 1.7 * widthScale, ampScale * 0.75, 0.4, 0.9);
    // Secondary trailing fuchsia wave
    drawBackWavyArc(trailDist, 0.72, "#e879f9", 2.4 * widthScale, ampScale * 0.85, 2.1, 0.6);

    // 3. Fan burst of glowing telepathy particles erupting backward from the character
    const particleCount = Math.round(14 + 6 * speedNorm);
    const maxSpreadRad = 0.88; // ~100 deg cone opposite dash direction
    for (let i = 0; i < particleCount; i++) {
      // Deterministic pseudo-random values per particle index
      const h1 = Math.sin(dashSeed * 12.9898 + i * 78.233) * 43758.5453;
      const r1 = h1 - Math.floor(h1);
      const h2 = Math.sin(dashSeed * 39.346 + i * 11.135) * 24634.6345;
      const r2 = h2 - Math.floor(h2);
      const h3 = Math.sin(dashSeed * 93.989 + i * 67.345) * 19531.231;
      const r3 = h3 - Math.floor(h3);

      // Slight center-weighted angular spread so the jet core is denser
      const spreadFrac = (r1 - 0.5) * 2;
      const angOffset = Math.sign(spreadFrac) * Math.pow(Math.abs(spreadFrac), 1.25) * maxSpreadRad;
      const pAng = backAngle + angOffset;
      const pSpeedScale = 0.42 + r2 * 0.82;
      const pLife = Math.min(1, progress * (0.9 + r3 * 0.55));
      if (pLife >= 1) continue;

      const pEase = 1.0 - Math.pow(1.0 - pLife, 2.2);
      const dist = baseR * 0.4 + maxBurstDist * pSpeedScale * pEase;
      // Subtle perpendicular telepathic drift wave
      const wobble = Math.sin(pLife * Math.PI * 3.0 + i * 1.9) * baseR * 0.22 * pEase;
      const perpX = -Math.sin(pAng);
      const perpY = Math.cos(pAng);

      const px = ox + Math.cos(pAng) * dist + perpX * wobble;
      const py = oy + Math.sin(pAng) * dist + perpY * wobble;

      const pAlpha = fadeIn * Math.pow(1.0 - pLife, 1.55) * (0.65 + 0.35 * r3);
      const pRadius = Math.max(1.1, (1.6 + r3 * 2.1) * (ppu / 32) * (1.0 - pLife * 0.55));
      const color = colors[i % colors.length];

      // Tiny glowing tail streak behind faster particles
      if (pSpeedScale > 0.65 && pLife < 0.75) {
        const tailLen = pRadius * (2.6 + pSpeedScale * 2.0) * (1 - pLife);
        ctx.globalAlpha = Math.max(0, Math.min(1, pAlpha * 0.5));
        ctx.strokeStyle = color;
        ctx.lineWidth = Math.max(0.8, pRadius * 0.85);
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(px - Math.cos(pAng) * tailLen, py - Math.sin(pAng) * tailLen);
        ctx.stroke();
      }

      ctx.globalAlpha = Math.max(0, Math.min(1, pAlpha));
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(px, py, pRadius, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }

  private drawTouchCharacterRings(char: Character): void {
    const indicators = (char as any)._touchCharacterRings as TouchCharacterRingIndicator[] | undefined;
    if (!indicators || indicators.length === 0) return;

    const ctx = this.ctx;

    ctx.save();
    // Anchor rings to screen center rather than following the player in world space
    ctx.setTransform(this.resolutionScaleX, 0, 0, this.resolutionScaleY, 0, 0);
    // Stack all active stick ring visualizers on top of each other at screen center;
    // draw left/movement sticks underneath right/action sticks, and dash any circle overlapping an earlier stick.
    const cx = this.getLogicalWidth() * 0.5;
    const cy = this.getLogicalHeight() * 0.5;
    const minDim = Math.min(this.getLogicalWidth(), this.getLogicalHeight());
    const orderedIndicators = [...indicators].sort((a, b) => {
      const aRank = a.slot === "left" ? 0 : 1;
      const bRank = b.slot === "left" ? 0 : 1;
      return aRank - bRank;
    });
    const isMultiStick = orderedIndicators.length > 1;
    const angularDist = (a: number, b: number): number => {
      let d = Math.abs(a - b) % (Math.PI * 2);
      if (d > Math.PI) d = Math.PI * 2 - d;
      return d;
    };
    const drawnArcs: Array<{ radius: number; isFull: boolean; angle: number; halfSpan: number }> = [];
    const overlapsPreviousStick = (
      radiusPx: number,
      isFull: boolean,
      angle: number,
      halfSpan: number
    ): boolean =>
      drawnArcs.some(
        (prev) =>
          Math.abs(prev.radius - radiusPx) < 5 &&
          (isFull || prev.isFull || angularDist(prev.angle, angle) < prev.halfSpan + halfSpan)
      );

    for (const ind of orderedIndicators) {
      const R = Math.max(24, ind.screenRadiusFraction * minDim);
      const useArc = isMultiStick && ind.rawMag >= 0.03;
      const cursorAngle = Math.atan2(ind.rawY, ind.rawX);
      const arcHalfSpan = Math.PI * 0.28; // ~100° arc centered on cursor direction
      const startAng = useArc ? cursorAngle - arcHalfSpan : 0;
      const endAng = useArc ? cursorAngle + arcHalfSpan : Math.PI * 2;
      const baseAccent = ind.inCancelZone ? "#ef4444" : (ind.color || "#38bdf8");
      const activeEdgeRing = ind.rings.find((r) => r.edgeOnly && r.active);
      const edgeAccent = ind.inCancelZone ? "#ef4444" : (activeEdgeRing?.color || baseAccent);
      const guideColor = ind.inCancelZone
        ? "#ef4444"
        : (ind.isEdgeActive ? edgeAccent : (ind.cursorColor || baseAccent));
      const thisStickArcs: Array<{ radius: number; isFull: boolean; angle: number; halfSpan: number }> = [];

      // Collect deduplicated interior ring boundaries (no interior fills).
      // Prefer the outer-side ring's color (inner edge of the zone you're entering), keeping cancel red.
      const boundaries: Array<{ frac: number; color: string; isCancel: boolean; isActive: boolean }> = [];
      const addBoundary = (
        frac: number,
        color: string,
        isCancel: boolean,
        isActive: boolean,
        isInnerEdge: boolean
      ) => {
        if (frac <= 0.01 || frac >= 0.99) return;
        const existing = boundaries.find((b) => Math.abs(b.frac - frac) < 0.015);
        if (existing) {
          if (isCancel) {
            existing.isCancel = true;
            existing.color = "#ef4444";
          } else if (isInnerEdge && !existing.isCancel) {
            existing.color = color;
          }
          if (isActive) {
            existing.isActive = true;
          }
          return;
        }
        boundaries.push({ frac, color, isCancel, isActive });
      };

      ctx.save();
      for (const ring of ind.rings) {
        if (ring.edgeOnly) continue;
        const rColor = ring.color || baseAccent;
        addBoundary(Math.max(0, Math.min(1, ring.inner)), rColor, false, ring.active, true);
        addBoundary(Math.max(0, Math.min(1, ring.outer)), rColor, false, ring.active, false);
      }

      if (ind.enableDragCancel || ind.centerDeadzone > 0.08) {
        const dzColor = ind.enableDragCancel ? "#ef4444" : baseAccent;
        addBoundary(ind.centerDeadzone, dzColor, ind.enableDragCancel, false, false);
      }

      // Draw crisp hollow ring/arc stroke for every interior boundary (dotted only if overlapping another stick's arc)
      for (const b of boundaries) {
        const bR = b.frac * R;
        const isOverlap = overlapsPreviousStick(bR, !useArc, cursorAngle, arcHalfSpan);
        thisStickArcs.push({ radius: bR, isFull: !useArc, angle: cursorAngle, halfSpan: arcHalfSpan });
        ctx.save();
        ctx.lineCap = "round";
        if (!isOverlap) {
          ctx.beginPath();
          ctx.arc(cx, cy, bR, startAng, endAng);
          ctx.strokeStyle = "rgba(15, 23, 42, 0.22)";
          ctx.lineWidth = 2.8;
          ctx.stroke();
        }

        ctx.beginPath();
        ctx.arc(cx, cy, bR, startAng, endAng);
        if (isOverlap) {
          ctx.setLineDash([6, 6]);
        }
        if (b.isCancel && ind.inCancelZone) {
          ctx.strokeStyle = "#ef4444";
          ctx.lineWidth = isOverlap ? 2.4 : 2.2;
          ctx.globalAlpha = isOverlap ? 0.72 : 0.58;
        } else if (b.isCancel) {
          ctx.strokeStyle = "#ef4444";
          ctx.lineWidth = isOverlap ? 2.2 : 1.8;
          ctx.globalAlpha = isOverlap ? 0.58 : 0.42;
        } else if (b.isActive) {
          ctx.strokeStyle = b.color || baseAccent;
          ctx.lineWidth = isOverlap ? 2.4 : 2.2;
          ctx.globalAlpha = isOverlap ? 0.72 : 0.62;
        } else {
          ctx.strokeStyle = b.color || baseAccent;
          ctx.lineWidth = isOverlap ? 2.2 : 1.8;
          ctx.globalAlpha = isOverlap ? 0.58 : 0.42;
        }
        ctx.stroke();
        ctx.restore();
      }

      // Main outer boundary ring/arc (dotted on top only if overlapping an earlier stick's arc)
      const highlightOuter = ind.isEdgeActive;
      const isOuterOverlap = overlapsPreviousStick(R, !useArc, cursorAngle, arcHalfSpan);
      thisStickArcs.push({ radius: R, isFull: !useArc, angle: cursorAngle, halfSpan: arcHalfSpan });
      ctx.lineCap = "round";
      if (!isOuterOverlap) {
        ctx.beginPath();
        ctx.arc(cx, cy, R, startAng, endAng);
        ctx.strokeStyle = "rgba(15, 23, 42, 0.25)";
        ctx.lineWidth = highlightOuter ? 5 : 3.5;
        ctx.stroke();
      }

      const mainLineWidth = isOuterOverlap
        ? (highlightOuter ? 3.5 : 2.6)
        : (highlightOuter ? (activeEdgeRing ? 3.5 : 3) : 2);
      const mainAlpha = isOuterOverlap
        ? (highlightOuter ? 0.78 : 0.58)
        : (highlightOuter ? 0.65 : 0.38);
      if (highlightOuter) {
        ctx.beginPath();
        ctx.arc(cx, cy, R, startAng, endAng);
        if (isOuterOverlap) {
          ctx.setLineDash([8, 8]);
        }
        ctx.strokeStyle = edgeAccent;
        ctx.lineWidth = mainLineWidth + 5;
        ctx.globalAlpha = mainAlpha * 0.28;
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.arc(cx, cy, R, startAng, endAng);
      if (isOuterOverlap) {
        ctx.setLineDash([8, 8]);
      }
      ctx.strokeStyle = highlightOuter ? edgeAccent : baseAccent;
      ctx.lineWidth = mainLineWidth;
      ctx.globalAlpha = mainAlpha;
      ctx.stroke();
      ctx.restore();

      drawnArcs.push(...thisStickArcs);

      // Guide line & live stick cursor dot (thicker and more opaque for clear thumb-offset reading)
      const dotX = cx + ind.rawX * R;
      const dotY = cy + ind.rawY * R;

      ctx.save();
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(dotX, dotY);
      ctx.strokeStyle = "rgba(15, 23, 42, 0.28)";
      ctx.lineWidth = 4;
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(dotX, dotY);
      ctx.strokeStyle = guideColor;
      ctx.globalAlpha = ind.isEdgeActive || ind.inCancelZone ? 0.75 : 0.58;
      ctx.lineWidth = 2.5;
      ctx.stroke();
      ctx.restore();

      ctx.save();
      const badgeColor = ind.inCancelZone
        ? "#ef4444"
        : (ind.isEdgeActive ? edgeAccent : (ind.cursorColor || baseAccent));
      // Action emoji cursor badge
      if (ind.isEdgeActive) {
        ctx.beginPath();
        ctx.arc(dotX, dotY, 13.5, 0, Math.PI * 2);
        ctx.strokeStyle = edgeAccent;
        ctx.lineWidth = 5;
        ctx.globalAlpha = 0.28;
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.arc(dotX, dotY, 12.5, 0, Math.PI * 2);
      ctx.fillStyle = ind.inCancelZone ? "rgba(127, 29, 29, 0.85)" : "rgba(15, 23, 42, 0.78)";
      ctx.strokeStyle = badgeColor;
      ctx.lineWidth = 2;
      ctx.globalAlpha = ind.isEdgeActive || ind.inCancelZone ? 0.88 : 0.78;
      ctx.fill();
      ctx.stroke();

      ctx.font = "13px 'Segoe UI Emoji', 'Apple Color Emoji', 'Noto Color Emoji', sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = ind.inCancelZone ? "#ef4444" : "#f8fafc";
      ctx.globalAlpha = 0.95;
      ctx.fillText(ind.inCancelZone ? "❌" : (ind.cursorIcon || "•"), dotX, dotY + 0.5);
      ctx.restore();
    }
    ctx.restore();
  }
}
