import "./style.css";
import { Arena } from "./engine/Arena.js";
import { Character } from "./character/Character.js";
import { GameObject } from "./engine/GameObject.js";
import { Renderer, VerticalVisualMode } from "./engine/Renderer.js";
import { InputManager } from "./ui/InputManager.js";
import { DevPanel } from "./ui/DevPanel.js";
import { PlayersPanel } from "./ui/PlayersPanel.js";
import { FeedbackPanel } from "./ui/FeedbackPanel.js";
import { GameLoop } from "./engine/GameLoop.js";
import { RelayClient } from "./network/RelayClient.js";
import { OnlineRoomClient } from "./network/OnlineRoomClient.js";
import { OnlineSessionManager, type OnlineSessionDOMElements } from "./network/OnlineSessionManager.js";
import { OnlineHudController } from "./network/OnlineHudController.js";
import type { LeaderboardEntry } from "./network/RelayClient.js";
import {
  OnlineUsernamePrompt,
  getSavedPlayerHandle,
  savePlayerHandle,
} from "./ui/OnlineUsernamePrompt.js";
import { DeployNotifier } from "./ui/DeployNotifier.js";
import { PwaInstallPrompt } from "./ui/PwaInstallPrompt.js";
import { OfflineModeController } from "./ui/OfflineModeController.js";
import { EnergyHud } from "./ui/EnergyHud.js";
import { TouchControlsOverlay } from "./ui/touch/TouchControlsOverlay.js";
import { radarSettingsStore, type RadarDisplayMode } from "./ui/RadarSettings.js";
import { sightSettingsStore } from "./engine/sight/SightSettings.js";
import QRCode from "qrcode";
import { quarryPreset, QUARRY_DUMMY_SPAWN, createQuarryStones } from "./engine/maps/QuarryMap.js";
import {
  MAP_DEFINITIONS,
  DEFAULT_MAP_ID,
  getCachedMapId,
  getMapDefinition,
  renderMapPreviewSvg,
  setCachedMapId,
} from "./engine/maps/MapRegistry.js";
import { HealthModule } from "./character/HealthModule.js";
import initialWorldConfig from "./config/worldConfig.json";
import { deserializeGameObject, applyCharacterConfig, serializeCharacter } from "./config/WorldConfig.js";
import { prefabManager } from "./engine/prefab/PrefabManager.js";
import { sceneSpawnerManager } from "./engine/spawner/SceneSpawnerManager.js";
import { ControlsInspector } from "./ui/devpanel/inspectors/ControlsInspector.js";
import {
  buildDynamicControlLegend,
  renderLegendItemsHtml,
  subscribeControlSchemaRevision,
} from "./input/schema/ControlLegendBuilder.js";
import { TouchWidgetInheritance } from "./input/schema/TouchWidgetInheritance.js";
import { isReservedOrArchetypeName, resolvePlayerDisplayName } from "./engine/PlayerNamePolicy.js";
import {
  ControllerQuickMenu,
  type QuickMenuLocalPlayer,
  type QuickMenuMapItem,
  type QuickMenuLivePermissions,
} from "./ui/ControllerQuickMenu.js";
import { CharacterSelectModal } from "./ui/CharacterSelectModal.js";
import { ControlMapOverlay } from "./ui/ControlMapOverlay.js";
import { HeaderAudioControls } from "./ui/HeaderAudioControls.js";
import { FpsHud } from "./ui/FpsHud.js";
import { musicMixer } from "./audio/MusicMixer.js";
import { registerViewportLayoutGameLoop } from "./ui/ViewportLayout.js";
import { ClientActionDispatcher } from "./network/ClientActionDispatcher.js";
import { BulletManager } from "./engine/bullet/BulletManager.js";
import {
  type GameModeType,
  parseGameModeFromSearch,
  buildUrlWithGameMode,
  syncBrowserUrlGameMode,
} from "./network/GameModeUrl.js";
import { loadGlobalGamepadStickLerpFromWorldConfig } from "./input/GamepadStickLerpStore.js";

// Prevent Vite from triggering full browser reloads when worldConfig.json is updated on disk
if ((import.meta as any).hot) {
  (import.meta as any).hot.accept("./config/worldConfig.json", () => {
    // No-op: keep current live state, do NOT reload browser
  });
  (import.meta as any).hot.accept(() => {
    // Self-accept main.ts to prevent browser reloads
  });
}

async function bootstrap(): Promise<void> {
  // Instantiate immediately so early beforeinstallprompt events are never missed
  new PwaInstallPrompt();

  // Start connectivity probe in parallel with initialization (0ms added online latency)
  const offlineModeController = new OfflineModeController();
  const initialOnlinePromise = offlineModeController.checkInitialConnectivity();

  const canvas = document.getElementById("game-canvas") as HTMLCanvasElement;
  const devContainer = document.getElementById("dev-sidebar") as HTMLElement;

  if (!canvas || !devContainer) {
    console.error("Missing canvas or dev-sidebar container in DOM");
    return;
  }

  const ctx = canvas.getContext("2d", { alpha: false }) || canvas.getContext("2d");
  if (!ctx) {
    console.error("Failed to acquire 2D canvas context");
    return;
  }

  // Fetch freshest world configuration from disk via local dev API if available
  let worldConfig: any = initialWorldConfig;
  if (navigator.onLine !== false) {
    const cfgController = typeof AbortController !== "undefined" ? new AbortController() : null;
    const cfgTimer = cfgController ? window.setTimeout(() => cfgController.abort(), 1500) : null;
    try {
      const resp = await fetch("/api/dev/world-config", {
        cache: "no-store",
        signal: cfgController?.signal,
      });
      if (resp.ok) {
        worldConfig = await resp.json();
      }
    } catch { } finally {
      if (cfgTimer !== null) window.clearTimeout(cfgTimer);
    }
  }
  loadGlobalGamepadStickLerpFromWorldConfig(worldConfig);
  void musicMixer.loadFromWorldConfig(worldConfig.musicMixer);
  sightSettingsStore.loadFromWorldConfig(worldConfig.sightSettings, {
    legacyRadarFallback: worldConfig.radarSettings,
  });
  radarSettingsStore.loadFromWorldConfig(worldConfig.radarSettings);

  // 1. Initialize Arena from cached local map (defaults to Quarry / worldConfig)
  let activeLocalMapId: string = getCachedMapId();
  let activeMapId: string = activeLocalMapId;
  const bootMapDef = getMapDefinition(activeLocalMapId);
  const useWorldConfigArena = activeLocalMapId === DEFAULT_MAP_ID;
  const arenaW = useWorldConfigArena ? (worldConfig.arena?.width ?? bootMapDef.width) : bootMapDef.width;
  const arenaH = useWorldConfigArena ? (worldConfig.arena?.height ?? bootMapDef.height) : bootMapDef.height;
  const arenaWallH = useWorldConfigArena ? (worldConfig.arena?.wallHeight ?? bootMapDef.wallHeight) : bootMapDef.wallHeight;
  const arena = new Arena(arenaW, arenaH, arenaWallH);
  if (useWorldConfigArena) {
    if (worldConfig.arena?.tileGrid && worldConfig.arena.tileGrid.length > 0) {
      arena.tileGrid = worldConfig.arena.tileGrid.map((row: any) => [...row]);
      arena.currentPresetId = worldConfig.arena?.presetId || quarryPreset.id;
      arena.rebuildWalls();
    } else if (worldConfig.arena?.presetId) {
      arena.loadWallPreset(worldConfig.arena.presetId);
    } else {
      arena.loadWallPreset(quarryPreset.id);
    }
  } else {
    arena.currentPresetId = bootMapDef.id;
    arena.tileGrid = bootMapDef.generateGrid();
    arena.rebuildWalls();
  }
  HealthModule.setActiveRespawnSpawns(bootMapDef.playerSpawns);
  if (worldConfig.globalPhysics) {
    arena.gravity = worldConfig.globalPhysics.gravity ?? 30.0;
    GameObject.globalWorldCollisionDamageScale = worldConfig.globalPhysics.collisionDamageScale ?? 0.1;
  }
  const baseCanvasW = 1000;
  const baseCanvasH = 700;
  const validFpsCaps = [60, 45, 30];
  const validResScales = [1.0, 0.75, 0.5];
  let currentRenderFpsCap = 60;
  let currentResolutionScale = 1.0;
  try {
    const storedFps = Number(localStorage.getItem("pcg_render_fps_cap"));
    if (validFpsCaps.includes(storedFps)) {
      currentRenderFpsCap = storedFps;
    }
    const storedScale = Number(localStorage.getItem("pcg_render_res_scale"));
    if (validResScales.includes(storedScale)) {
      currentResolutionScale = storedScale;
    }
  } catch { }

  let activeRendererRef: Renderer | null = null;
  canvas.dataset.logicalWidth = String(baseCanvasW);
  canvas.dataset.logicalHeight = String(baseCanvasH);
  canvas.width = Math.max(200, Math.round((baseCanvasW * currentResolutionScale) / 2) * 2);
  canvas.height = Math.max(140, Math.round((baseCanvasH * currentResolutionScale) / 2) * 2);

  let getSplitScreenLayoutMode: () => "single" | "split2" | "quad" = () => "single";

  // Size the canvas CSS dimensions to fit the visible wrapper (widening dynamically in split-screen
  // while Renderer keeps each split pane at a fixed world-unit width).
  // Syncs --app-vw / --app-vh from visualViewport so mobile browser toolbars and bottom
  // gesture bars never push the bottom of the arena or HUD off-screen.
  let baselineViewportHeight = Math.max(window.innerHeight, window.visualViewport?.height ?? 0);

  const fitCanvas = () => {
    const vv = window.visualViewport;
    const isKbdActive = document.documentElement.classList.contains("mobile-kbd-active");
    const visibleW = Math.floor(vv ? Math.min(window.innerWidth, vv.width) : window.innerWidth);
    let visibleH = Math.floor(vv ? Math.min(window.innerHeight, vv.height) : window.innerHeight);
    if (isKbdActive) {
      const kbdH = parseFloat(document.documentElement.style.getPropertyValue("--mobile-kbd-vh"));
      if (Number.isFinite(kbdH) && kbdH > 0) {
        visibleH = Math.min(visibleH, Math.floor(kbdH));
      }
    } else if (visibleH > 0) {
      baselineViewportHeight = Math.max(window.innerHeight, vv?.height ?? 0);
    }
    if (visibleW > 0) {
      document.documentElement.style.setProperty("--app-vw", `${visibleW}px`);
    }
    if (visibleH > 0) {
      document.documentElement.style.setProperty("--app-vh", `${visibleH}px`);
    }

    const wrapper = canvas.parentElement as HTMLElement;
    if (!wrapper) return;
    const s = getComputedStyle(wrapper);
    const padX = (parseFloat(s.paddingLeft) || 0) + (parseFloat(s.paddingRight) || 0);
    const padY = (parseFloat(s.paddingTop) || 0) + (parseFloat(s.paddingBottom) || 0);
    const rect = wrapper.getBoundingClientRect();
    const maxVisibleW = visibleW > 0 ? Math.max(100, visibleW - Math.max(0, rect.left) - padX) : Infinity;
    const maxVisibleH = visibleH > 0 ? Math.max(70, visibleH - Math.max(0, rect.top) - padY) : Infinity;
    const availW = Math.max(100, Math.min(wrapper.clientWidth - padX, maxVisibleW));
    const availH = Math.max(70, Math.min(wrapper.clientHeight - padY, maxVisibleH));

    const splitMode = getSplitScreenLayoutMode();
    let targetCanvasW = baseCanvasW;
    if (splitMode !== "single") {
      const maxSplitW = splitMode === "quad" ? 1600 : 2000;
      const targetAspect = availW / Math.max(1, availH);
      targetCanvasW = Math.round(Math.max(baseCanvasW, Math.min(maxSplitW, baseCanvasH * targetAspect)) / 2) * 2;
    }
    const logicalW = targetCanvasW;
    const logicalH = baseCanvasH;
    canvas.dataset.logicalWidth = String(logicalW);
    canvas.dataset.logicalHeight = String(logicalH);
    const physW = Math.max(200, Math.round((logicalW * currentResolutionScale) / 2) * 2);
    const physH = Math.max(140, Math.round((logicalH * currentResolutionScale) / 2) * 2);
    if (canvas.width !== physW) {
      canvas.width = physW;
    }
    if (canvas.height !== physH) {
      canvas.height = physH;
    }
    activeRendererRef?.setResolutionScale(physW / logicalW, physH / logicalH, logicalW, logicalH);
    canvas.style.setProperty("--canvas-aspect-ratio", `${logicalW} / ${logicalH}`);
    canvas.classList.toggle("split-screen-wide", splitMode !== "single");

    const scale = Math.max(0.1, Math.min(availW / logicalW, availH / logicalH));
    canvas.style.width = `${Math.floor(logicalW * scale)}px`;
    canvas.style.height = `${Math.floor(logicalH * scale)}px`;
  };

  // Mobile Soft-Keyboard Top-Third Scrunch Controller:
  // Combines standard visualViewport tracking with a guaranteed top-third layout ceiling
  // whenever a text-editable field is focused in mobile/touch mode so the on-screen keyboard
  // never covers the active input.
  const NON_TEXT_INPUT_TYPES = new Set([
    "checkbox",
    "radio",
    "range",
    "button",
    "submit",
    "reset",
    "color",
    "file",
    "hidden",
    "image",
  ]);
  const isMobileTypingEnv = (): boolean =>
    Boolean(
      window.matchMedia?.("(pointer: coarse)").matches ||
      "ontouchstart" in window ||
      navigator.maxTouchPoints > 0 ||
      window.innerHeight <= 560 ||
      window.innerWidth <= 960
    );
  const isTextEditable = (target: EventTarget | null): target is HTMLElement => {
    if (!(target instanceof HTMLElement)) return false;
    if (target instanceof HTMLTextAreaElement) return true;
    if (target.isContentEditable) return true;
    if (target instanceof HTMLInputElement) {
      return !NON_TEXT_INPUT_TYPES.has((target.type || "text").toLowerCase());
    }
    return false;
  };
  let mobileKbdBlurTimer: number | null = null;
  const syncMobileKeyboardScrunch = (activeEl?: HTMLElement | null) => {
    const vv = window.visualViewport;
    const vvH = vv ? vv.height : window.innerHeight;
    const vvTop = vv ? Math.max(0, vv.offsetTop) : 0;
    const baseH = Math.max(baselineViewportHeight, vvH);
    const topThirdH = Math.max(120, Math.round(baseH * 0.35));
    const scrunchH = Math.max(110, Math.min(Math.floor(vvH), topThirdH));
    document.documentElement.style.setProperty("--mobile-kbd-vh", `${scrunchH}px`);
    document.documentElement.style.setProperty("--mobile-kbd-top", `${Math.floor(vvTop)}px`);
    document.documentElement.classList.add("mobile-kbd-active");
    fitCanvas();
    if (activeEl) {
      try {
        activeEl.scrollIntoView({ block: "center", inline: "nearest" });
      } catch {
        // Ignore browsers that reject options object
      }
    }
  };
  const clearMobileKeyboardScrunch = () => {
    document.documentElement.classList.remove("mobile-kbd-active");
    document.documentElement.style.removeProperty("--mobile-kbd-vh");
    document.documentElement.style.removeProperty("--mobile-kbd-top");
    baselineViewportHeight = Math.max(window.innerHeight, window.visualViewport?.height ?? 0);
    fitCanvas();
  };
  document.addEventListener("focusin", (e) => {
    if (!isMobileTypingEnv() || !isTextEditable(e.target)) return;
    if (mobileKbdBlurTimer !== null) {
      window.clearTimeout(mobileKbdBlurTimer);
      mobileKbdBlurTimer = null;
    }
    const targetEl = e.target;
    syncMobileKeyboardScrunch(targetEl);
    window.setTimeout(() => {
      if (document.activeElement === targetEl) syncMobileKeyboardScrunch(targetEl);
    }, 120);
    window.setTimeout(() => {
      if (document.activeElement === targetEl) syncMobileKeyboardScrunch(targetEl);
    }, 320);
  });
  document.addEventListener("focusout", () => {
    if (mobileKbdBlurTimer !== null) {
      window.clearTimeout(mobileKbdBlurTimer);
    }
    mobileKbdBlurTimer = window.setTimeout(() => {
      mobileKbdBlurTimer = null;
      if (!isTextEditable(document.activeElement)) {
        clearMobileKeyboardScrunch();
      }
    }, 120);
  });
  const onViewportChangeForKeyboard = () => {
    if (document.documentElement.classList.contains("mobile-kbd-active")) {
      syncMobileKeyboardScrunch(isTextEditable(document.activeElement) ? document.activeElement : null);
    } else {
      baselineViewportHeight = Math.max(window.innerHeight, window.visualViewport?.height ?? 0);
      fitCanvas();
    }
  };

  const canvasResizeObserver = new ResizeObserver(fitCanvas);
  canvasResizeObserver.observe(canvas.parentElement!);
  window.addEventListener("resize", onViewportChangeForKeyboard);
  if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", onViewportChangeForKeyboard);
    window.visualViewport.addEventListener("scroll", onViewportChangeForKeyboard);
  }
  window.addEventListener("orientationchange", () => {
    setTimeout(fitCanvas, 60);
    setTimeout(fitCanvas, 250);
  });
  document.addEventListener("fullscreenchange", () => {
    setTimeout(fitCanvas, 60);
    setTimeout(fitCanvas, 200);
  });
  if (screen.orientation) {
    screen.orientation.addEventListener("change", () => {
      setTimeout(fitCanvas, 60);
      setTimeout(fitCanvas, 250);
    });
  }
  fitCanvas();

  // Mobile & Gamepad Browser Back Prevention:
  // Intercept history popstate and navigation keys (such as LB on mobile controllers or Android back gestures)
  // so pressing Left Bumper never leaves the game.
  const initialUrlGameMode = parseGameModeFromSearch(window.location.search);
  const bootGameMode: GameModeType = initialUrlGameMode ?? "local";
  let currentAppUrl = initialUrlGameMode
    ? syncBrowserUrlGameMode(bootGameMode)
    : window.location.href;
  try {
    history.pushState(null, "", currentAppUrl);
    window.addEventListener("popstate", () => {
      history.pushState(null, "", currentAppUrl);
    });
  } catch { }

  window.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "BrowserBack" || e.key === "GoBack" || (e as any).key === "AndroidBack") {
        e.preventDefault();
      }
    },
    { capture: true }
  );

  // Maximize / Fullscreen Manager & Orientation Lock:
  const btnMaximize = document.getElementById("btn-maximize-screen");
  const maximizeIcon = document.getElementById("maximize-btn-icon");
  const maximizeText = document.getElementById("maximize-btn-text");
  const mobileBtnMaximize = document.getElementById("mobile-btn-maximize");
  const mobileMaximizeIcon = document.getElementById("mobile-maximize-icon");
  const mobileMaximizeText = document.getElementById("mobile-maximize-text");
  const mobileMaximizeBadge = document.getElementById("mobile-maximize-badge");
  const mobileFloatingFsBtn = document.getElementById("mobile-fullscreen-btn");

  const isFullscreenActive = (): boolean => {
    return Boolean(
      document.fullscreenElement ||
      (document as any).webkitFullscreenElement ||
      (document as any).mozFullScreenElement ||
      (document as any).msFullscreenElement
    );
  };

  const isInstalledPwa = (): boolean => {
    try {
      return Boolean(
        (window.navigator as any).standalone === true ||
        window.matchMedia?.("(display-mode: standalone)").matches ||
        window.matchMedia?.("(display-mode: fullscreen)").matches ||
        window.matchMedia?.("(display-mode: minimal-ui)").matches ||
        document.referrer.startsWith("android-app://")
      );
    } catch {
      return false;
    }
  };

  const updateFullscreenUI = () => {
    const isFs = isFullscreenActive();
    const isPwa = isInstalledPwa();
    document.documentElement.classList.toggle("fullscreen-active", isFs);
    document.body.classList.toggle("fullscreen-active", isFs);
    document.documentElement.classList.toggle("pwa-standalone", isPwa);

    if (btnMaximize) {
      if (isFs) {
        btnMaximize.classList.add("active");
        if (maximizeIcon) maximizeIcon.textContent = "🗗";
        if (maximizeText) maximizeText.textContent = "Restore";
        btnMaximize.title = "Exit Fullscreen (Esc / F11)";
      } else {
        btnMaximize.classList.remove("active");
        if (maximizeIcon) maximizeIcon.textContent = "⛶";
        if (maximizeText) maximizeText.textContent = "Maximize";
        btnMaximize.title = "Maximize / Fullscreen (F11)";
      }
    }
    if (mobileBtnMaximize) {
      if (isFs) {
        mobileBtnMaximize.classList.add("active");
        if (mobileMaximizeIcon) mobileMaximizeIcon.textContent = "🗗";
        if (mobileMaximizeText) mobileMaximizeText.textContent = "Restore Screen";
        if (mobileMaximizeBadge) mobileMaximizeBadge.textContent = "Active";
      } else {
        mobileBtnMaximize.classList.remove("active");
        if (mobileMaximizeIcon) mobileMaximizeIcon.textContent = "⛶";
        if (mobileMaximizeText) mobileMaximizeText.textContent = "Maximize Screen";
        if (mobileMaximizeBadge) mobileMaximizeBadge.textContent = "Full";
      }
    }
    if (mobileFloatingFsBtn) {
      mobileFloatingFsBtn.classList.toggle("hidden", isFs || isPwa);
    }
  };

  const toggleFullscreen = async () => {
    const docEl = document.documentElement as any;
    const isFs = isFullscreenActive();

    if (!isFs) {
      const req = docEl.requestFullscreen || docEl.webkitRequestFullscreen || docEl.mozRequestFullScreen || docEl.msRequestFullscreen;
      if (req) {
        try {
          await req.call(docEl, { navigationUI: "hide" });
        } catch (err) {
          try {
            await req.call(docEl);
          } catch (err2) {
            console.warn("Fullscreen request notice:", err2);
          }
        }
      }

      // iOS Safari scroll collapse fallback
      window.scrollTo(0, 0);
      setTimeout(() => window.scrollTo(0, 0), 100);

      if (screen.orientation && (screen.orientation as any).lock) {
        (screen.orientation as any).lock("landscape").catch(() => { });
      }
    } else {
      const exit = document.exitFullscreen || (document as any).webkitExitFullscreen || (document as any).mozCancelFullScreen || (document as any).msExitFullscreen;
      if (exit) {
        try {
          await exit.call(document);
        } catch (err) {
          console.warn("Fullscreen exit notice:", err);
        }
      }
    }
    updateFullscreenUI();
  };

  btnMaximize?.addEventListener("click", () => toggleFullscreen());
  mobileBtnMaximize?.addEventListener("click", () => toggleFullscreen());
  mobileFloatingFsBtn?.addEventListener("click", () => toggleFullscreen());

  const handleFsChange = () => {
    updateFullscreenUI();
    setTimeout(fitCanvas, 50);
    setTimeout(fitCanvas, 200);
  };

  document.addEventListener("fullscreenchange", handleFsChange);
  document.addEventListener("webkitfullscreenchange", handleFsChange);
  document.addEventListener("mozfullscreenchange", handleFsChange);
  document.addEventListener("MSFullscreenChange", handleFsChange);
  window.matchMedia?.("(display-mode: standalone)")?.addEventListener?.("change", updateFullscreenUI);

  updateFullscreenUI();

  const initialPlayerHandle = (() => {
    try {
      return localStorage.getItem("pcg_player_handle") || "Player 1";
    } catch {
      return "Player 1";
    }
  })();

  // 1b. Load Scene Prefabs from worldConfig if present
  if (worldConfig.prefabs && Array.isArray(worldConfig.prefabs)) {
    prefabManager.loadFromConfig(worldConfig.prefabs);
  }

  // 1c. Load Scene Spawners from worldConfig (for Quarry) or configure for cached custom map
  if (useWorldConfigArena && worldConfig.spawners && Array.isArray(worldConfig.spawners)) {
    sceneSpawnerManager.loadFromConfig(worldConfig.spawners);
  } else {
    sceneSpawnerManager.configureForMap(bootMapDef);
  }

  // 2. Initialize Base Character in unit coordinates (spawn at one of the indicated clearing spawn locations)
  const initialSpawn = HealthModule.RESPAWN_SPAWNS[Math.floor(Math.random() * HealthModule.RESPAWN_SPAWNS.length)];
  const character = new Character({
    x: initialSpawn.x,
    y: initialSpawn.y,
    color: "#f59e0b", // Amber body
    colliderRadius: 0.44,
    mass: 1.2,
    strength: 1.0,
    name: initialPlayerHandle,
  });
  character.position.z = initialSpawn.z ?? 0;
  character.prefabId = "prefab_player";
  const playerPrefab = prefabManager.get("prefab_player");
  const hasSavedPlayerPrefab = Boolean(
    worldConfig.prefabs && Array.isArray(worldConfig.prefabs) && worldConfig.prefabs.some((p: any) => p.id === "prefab_player")
  );
  if (hasSavedPlayerPrefab && playerPrefab && playerPrefab.archetype instanceof Character) {
    applyCharacterConfig(character, serializeCharacter(playerPrefab.archetype));
    character.name = initialPlayerHandle;
    character.prefabId = "prefab_player";
  } else if (worldConfig.player) {
    applyCharacterConfig(character, worldConfig.player);
    character.name = initialPlayerHandle;
    character.prefabId = "prefab_player";
    if (playerPrefab && playerPrefab.archetype instanceof Character) {
      applyCharacterConfig(playerPrefab.archetype, serializeCharacter(character));
    }
  }

  // 2b. Initialize Sparring Dummy Character (inert, untied to player input, with HP & Damage Solver)
  const bootDummySpawn = useWorldConfigArena ? QUARRY_DUMMY_SPAWN : bootMapDef.dummySpawn;
  const dummyCharacter = new Character({
    id: "dummy-1",
    x: bootDummySpawn.x,
    y: bootDummySpawn.y,
    color: "#64748b", // Neutral slate gray
    colliderRadius: 0.44,
    mass: 1.5,
    strength: 0,
    name: "Sparring Dummy",
    controllerType: "none",
    role: "dummy",
  });
  dummyCharacter.position.z = (bootDummySpawn as any).z ?? 0;

  // 3. Initialize Initial Freebody Objects in unit coordinates
  const objects: GameObject[] = useWorldConfigArena
    ? (Array.isArray(worldConfig.objects)
      ? worldConfig.objects.map((o: any) => {
        const obj = deserializeGameObject(o);
        obj.isRuntimeSpawned = false;
        return obj;
      })
      : createQuarryStones())
    : bootMapDef.createInitialObjects();
  if (!useWorldConfigArena) {
    sceneSpawnerManager.prefillAll(arena, objects);
  }

  // Synchronize initial entities with the arena walls so any entity placed on a wall starts at wall elevation (Layer 2)
  arena.syncEntitiesWithWalls([character, dummyCharacter, ...objects]);

  // 4. Initialize Renderer & Dev Panel
  let gameLoop: GameLoop | null = null;
  const getAllActiveCharacters = (): Character[] => {
    return gameLoop ? gameLoop.allCharacters : [dummyCharacter];
  };

  const renderer = new Renderer(ctx);
  activeRendererRef = renderer;
  fitCanvas();
  const devPanel = new DevPanel({
    container: devContainer,
    character,
    arena,
    objects,
    getAllCharacters: getAllActiveCharacters,
    onSpawnObject: (newObj) => {
      arena.syncEntitiesWithWalls([newObj]);
      if (!objects.includes(newObj)) {
        objects.push(newObj);
      }
      devPanel.updateSelectorOptions();
    },
    onDeleteObject: (targetObj) => {
      const idx = objects.indexOf(targetObj);
      if (idx !== -1) {
        objects.splice(idx, 1);
      }
      devPanel.updateSelectorOptions();
    },
    onClearObjects: () => {
      if (character.heldObject) {
        character.heldObject.isHeld = false;
        character.heldObject.heldBy = null;
        character.heldObject = null;
      }
      objects.length = 0;
      devPanel.updateSelectorOptions();
    },
  });
  devPanel.currentConfigVersion = worldConfig.version ?? 1;
  devPanel.updateDirtyBadge();

  // 5. Initialize Input Manager with Dev Panel interaction
  const inputManager = new InputManager(canvas, arena);
  inputManager.handleInteractions(character, arena, objects, devPanel, getAllActiveCharacters);
  inputManager.onEditPanStart = () => renderer.beginEditCameraPan(arena);
  inputManager.onEditPanMove = (dxWorld, dyWorld) => renderer.panEditCamera(dxWorld, dyWorld, arena);
  devPanel.onSelectionChange = (entity) => {
    inputManager.selectedCanvasEntity = entity;
  };

  // Sprint interaction
  inputManager.onToggleSprint = (active?: boolean) => {
    const newState = active !== undefined ? active : !character.isSprinting;
    character.setSprinting(newState);
  };
  inputManager.onStopKeyboardSprint = () => {
    character.setSprinting(false);
  };
  character.onSprintChange = (sprinting: boolean) => {
    if (!sprinting) {
      if (!inputManager.isShiftHeld()) {
        inputManager.isKeyboardSprintActive = false;
      }
    }
  };

  // Gamepad Connection Indicator
  const controllerBadge = document.getElementById("controller-badge");
  const mobileGamepadStatus = document.getElementById("mobile-gamepad-status");
  inputManager.onGamepadStatusChange = (connected, name) => {
    if (controllerBadge) {
      if (connected) {
        controllerBadge.classList.remove("hidden");
        controllerBadge.title = `Gamepad Connected: ${name}`;
      } else {
        controllerBadge.classList.add("hidden");
      }
    }
    if (mobileGamepadStatus) {
      if (connected) {
        mobileGamepadStatus.classList.remove("hidden");
      } else {
        mobileGamepadStatus.classList.add("hidden");
      }
    }
  };

  // Register PWA Service Worker on public tunnels and production hosts; unregister on local dev for live updates
  if ("serviceWorker" in navigator) {
    const isLocalHost =
      window.location.hostname === "localhost" ||
      window.location.hostname === "127.0.0.1" ||
      window.location.hostname === "[::1]";
    const shouldRegisterSw =
      window.location.hostname.includes("loca.lt") ||
      (!(import.meta as any).env?.DEV && !isLocalHost);
    if (shouldRegisterSw) {
      navigator.serviceWorker.register("/sw.js").catch((err) => {
        console.warn("PWA ServiceWorker registration notice:", err);
      });
    } else {
      // On dev / localhost: unregister service workers so changes and styles are always 100% live
      navigator.serviceWorker.getRegistrations().then((registrations) => {
        for (const registration of registrations) {
          registration.unregister();
        }
      });
    }
  }

  // 6. Start Fixed-Timestep Game Loop
  gameLoop = new GameLoop({
    arena,
    character,
    objects,
    renderer,
    inputManager,
    devPanel,
  });
  gameLoop.playerManager.dummyCharacters.push(dummyCharacter);
  (window as any).gameLoop = gameLoop;
  (window as any).dummyCharacter = dummyCharacter;

  devPanel.getGameLoop = () => gameLoop;
  devPanel.getRenderer = () => renderer;
  gameLoop.onSimulationStateChanged = () => {
    devPanel.updateSimulationControlsUI();
    devPanel.updateSceneSaveButtonState();
    updateJoinBanner();
  };
  devPanel.updateSimulationControlsUI();
  devPanel.updateSceneSaveButtonState();

  (window as any).character = character;
  (window as any).devPanel = devPanel;
  (window as any).ControlsInspector = ControlsInspector;

  // Restore or reconnect Controls Schema popout window if it was previously open before reload
  ControlsInspector.restorePopoutIfPreviouslyOpen(devPanel, character);

  // 6b. Initialize Players & Controllers Panel
  const playersPanel = new PlayersPanel(gameLoop, inputManager);
  void playersPanel;

  // 6c. Initialize Bugs & Suggestions (Feedback) Panel
  const feedbackPanel = new FeedbackPanel();
  void feedbackPanel;

  // 6d. Initialize Energy & Power Bus Screen HUD (Phase 11.18)
  registerViewportLayoutGameLoop(gameLoop);
  getSplitScreenLayoutMode = () => {
    if (!gameLoop.isSplitScreen) return "single";
    return gameLoop.playerManager.players.size >= 3 ? "quad" : "split2";
  };
  fitCanvas();
  const energyHud = new EnergyHud(gameLoop, devPanel);
  gameLoop.energyHud = energyHud;
  (window as any).energyHud = energyHud;

  let refreshJoinBanner: (() => void) | null = null;
  const canvasWrapperEl = canvas.parentElement || document.body;
  const touchControlsOverlay = new TouchControlsOverlay(canvasWrapperEl, gameLoop.playerManager.touchControlsRuntime);
  gameLoop.playerManager.onTouchUiVisibilityChanged = (visible) => {
    document.documentElement.classList.toggle("mobile-touch-active", visible);
    touchControlsOverlay.setVisible(visible);
    refreshJoinBanner?.();
  };
  const fpsHud = new FpsHud();
  gameLoop.onFrameRendered = (nowMs) => fpsHud.recordFrame(nowMs);
  gameLoop.onTouchFrame = () => {
    if (!touchControlsOverlay.isVisible()) return;
    const tChar = gameLoop.playerManager.getTouchSessionEntry()?.character ?? null;
    if (!tChar) return;
    const schema = tChar.controlSchema;
    const widgets = TouchWidgetInheritance.resolveWidgets(schema?.touch?.widgets || [], tChar.prefabId ?? undefined);
    touchControlsOverlay.renderFrame(widgets, tChar, null);
  };

  // Dev Tools Mobile Preview Mode (19.5:9 phone frame + mouse clicks drive touch controls)
  let isDevMobilePreview = false;
  const btnTopMobileTestMode = document.getElementById("btn-mobile-test-mode");
  const topMobileTestModeText = document.getElementById("mobile-test-mode-text");

  const syncMobilePreviewButtons = () => {
    const devMobileBtn = document.getElementById("btn-dev-mobile-mode");
    if (devMobileBtn) {
      devMobileBtn.classList.toggle("active", isDevMobilePreview);
      devMobileBtn.textContent = isDevMobilePreview ? "📱 Mobile: ON" : "📱 Mobile";
      devMobileBtn.title = isDevMobilePreview
        ? "Exit Mobile Preview Mode and return to desktop controls"
        : "Toggle Mobile Preview Mode (19.5:9 phone frame + mouse clicks test touch controls)";
    }
    if (btnTopMobileTestMode) {
      btnTopMobileTestMode.classList.toggle("active", isDevMobilePreview);
      if (topMobileTestModeText) {
        topMobileTestModeText.textContent = isDevMobilePreview ? "Mobile: ON" : "Mobile Mode";
      }
      btnTopMobileTestMode.title = isDevMobilePreview
        ? "Exit Mobile Preview Mode and return to desktop controls"
        : "Toggle Mobile Preview Mode (19.5:9 phone frame + mouse clicks test touch controls)";
    }
  };

  const setDevMobilePreview = (enabled: boolean) => {
    if (isDevMobilePreview === enabled) return;
    isDevMobilePreview = enabled;
    document.documentElement.classList.toggle("dev-mobile-preview", enabled);
    inputManager.isDevMobilePreview = enabled;
    touchControlsOverlay.setMouseEmulation(enabled);

    if (enabled) {
      if (devPanel.isEditMode) {
        devPanel.setMode(false);
      }
      const existingTouch = gameLoop.playerManager.getTouchSessionEntry();
      if (existingTouch) {
        gameLoop.playerManager.switchTouchSessionToTouch();
      } else if (gameLoop.playerManager.players.size === 1) {
        gameLoop.playerManager.adoptSinglePlayerIntoTouchSession();
      } else if (gameLoop.playerManager.players.size === 0) {
        gameLoop.playerManager.promptCharacterSelect("touch");
      } else {
        gameLoop.playerManager.spawnTouchPlayer();
      }
    } else {
      if (gameLoop.playerManager.isTouchPrimarySession || gameLoop.playerManager.players.has("touch")) {
        const touchId = gameLoop.playerManager.getTouchSessionEntry()?.id || "touch";
        gameLoop.playerManager.removePlayer(touchId);
        gameLoop.playerManager.spawnKeyboardPlayer();
      }
    }

    syncMobilePreviewButtons();
    refreshJoinBanner?.();
    fitCanvas();
    setTimeout(fitCanvas, 60);
    setTimeout(fitCanvas, 180);
  };

  btnTopMobileTestMode?.addEventListener("click", () => {
    setDevMobilePreview(!isDevMobilePreview);
  });
  syncMobilePreviewButtons();

  // Keep dev selector synced across dynamic character spawns/removals
  const joinBanner = document.createElement("div");
  joinBanner.id = "arena-join-banner";

  const canvasWrapper = canvas.parentElement || document.body;
  if (canvasWrapper.parentElement) {
    canvasWrapper.parentElement.insertBefore(joinBanner, canvasWrapper);
  } else {
    canvasWrapper.appendChild(joinBanner);
  }

  const isMobileUiActive = (): boolean =>
    isDevMobilePreview ||
    document.documentElement.classList.contains("mobile-touch-active") ||
    Boolean(gameLoop?.playerManager?.isTouchPrimarySession) ||
    window.matchMedia(
      "(pointer: coarse) and (orientation: landscape), (max-height: 600px) and (orientation: landscape), (max-width: 1000px) and (max-height: 600px), (max-height: 520px)"
    ).matches;

  const updateJoinBanner = () => {
    if (!gameLoop) return;
    const count = gameLoop.playerManager.players.size;
    const mobileMode = isMobileUiActive();
    if (gameLoop.isPhysicsPaused) {
      if (count === 0) {
        joinBanner.style.display = "flex";
        joinBanner.innerHTML = `
          <span style="font-size: 0.82rem; opacity: 0.85;">⏸️</span>
          <span style="color: #cbd5e1;">Game Stopped — Press ▶️ Play to start</span>
        `;
      } else {
        joinBanner.style.display = "none";
      }
      return;
    }
    if (count === 0) {
      joinBanner.style.display = "flex";
      joinBanner.innerHTML = mobileMode
        ? `
          <span style="font-size: 0.82rem; opacity: 0.85;">📱</span>
          <span style="color: #cbd5e1;">Tap Screen to Join</span>
        `
        : `
          <span style="font-size: 0.82rem; opacity: 0.85;">🎮</span>
          <span style="color: #cbd5e1;">Click inside the Game View to Join (or press Controller Button)</span>
        `;
    } else if (count === 1 && !mobileMode) {
      joinBanner.style.display = "flex";
      joinBanner.innerHTML = `
        <span style="font-size: 0.82rem; opacity: 0.85;">🎮</span>
        <span style="color: #cbd5e1;">Click Game View or press Controller Button to Join Player 2</span>
      `;
    } else {
      joinBanner.style.display = "none";
    }
  };
  refreshJoinBanner = updateJoinBanner;
  updateJoinBanner();

  const originalOnPlayersChanged = gameLoop.onPlayersChanged;
  const knownActivePlayerIds = new Set<string>(
    Array.from(gameLoop.players.values()).map((p) => p.character.id)
  );
  const autoSelectMostRecentPlayerIfUnpinned = (): boolean => {
    if (!gameLoop) return false;
    const playerEntries = Array.from(gameLoop.players.values());
    const playerChars = playerEntries.map((p) => p.character);
    const newlyAddedPlayers = playerChars.filter((c) => !knownActivePlayerIds.has(c.id));
    knownActivePlayerIds.clear();
    for (const c of playerChars) knownActivePlayerIds.add(c.id);

    const mostRecentPlayer =
      (newlyAddedPlayers.length > 0 ? newlyAddedPlayers[newlyAddedPlayers.length - 1] : null) ||
      (playerChars.length > 0 ? playerChars[playerChars.length - 1] : null);

    if (!devPanel.hasManualSelection && mostRecentPlayer && devPanel.selectedEntity !== mostRecentPlayer) {
      devPanel.setSelectedEntity(mostRecentPlayer, false);
      return true;
    }

    const allChars = gameLoop.allCharacters;
    if (devPanel.selectedEntity instanceof Character && !allChars.includes(devPanel.selectedEntity as Character)) {
      devPanel.setSelectedEntity(
        mostRecentPlayer || gameLoop.primaryCharacter || allChars[0] || objects[0] || (null as any),
        false
      );
      return true;
    }
    return false;
  };
  // Initially auto-select the most recent active player (if any) before manual user selection
  autoSelectMostRecentPlayerIfUnpinned();
  gameLoop.onPlayersChanged = () => {
    originalOnPlayersChanged?.();
    fitCanvas();
    updateJoinBanner();
    const didSelectEntity = autoSelectMostRecentPlayerIfUnpinned();
    if (!didSelectEntity) {
      devPanel.scheduleUiRefresh();
    }
    ControllerQuickMenu.getInstance().refreshOpenMenus();
  };

  // Sprint interaction
  inputManager.onToggleSprint = (active?: boolean) => {
    const target = gameLoop ? (gameLoop.players.get("keyboard")?.character ?? gameLoop.primaryCharacter) : character;
    if (target) {
      const newState = active !== undefined ? active : !target.isSprinting;
      target.setSprinting(newState);
    }
  };
  inputManager.onStopKeyboardSprint = () => {
    const target = gameLoop ? (gameLoop.players.get("keyboard")?.character ?? gameLoop.primaryCharacter) : character;
    if (target) {
      target.setSprinting(false);
    }
  };

  // 7. Setup Multiplayer 3rd-Party Relay Client, Dedicated Online Room Client & 3-Tab Mode Switching
  const relayClient = new RelayClient("wss://ws.postman-echo.com/raw");
  const onlineClient = new OnlineRoomClient();
  let restoredCustomHandle: string | null = null;
  try {
    const savedName = localStorage.getItem("pcg_player_handle");
    if (savedName && isReservedOrArchetypeName(savedName, prefabManager)) {
      localStorage.removeItem("pcg_player_handle");
    } else if (savedName && !isReservedOrArchetypeName(savedName, prefabManager)) {
      restoredCustomHandle = savedName.trim();
      onlineClient.playerName = restoredCustomHandle;
      onlineClient.hasCustomName = true;
      character.name = restoredCustomHandle;
      character.hasCustomName = true;
      if (gameLoop?.playerManager?.baseCharacter) {
        gameLoop.playerManager.baseCharacter.name = restoredCustomHandle;
        gameLoop.playerManager.baseCharacter.hasCustomName = true;
      }
      for (const p of gameLoop?.players?.values() || []) {
        if (p.isKeyboard || p.id === "keyboard") {
          p.name = restoredCustomHandle;
          p.character.name = restoredCustomHandle;
          p.character.hasCustomName = true;
        }
      }
    }
  } catch { }

  let activeGameMode: GameModeType = "local";

  const tabModeLocal = document.getElementById("tab-mode-local");
  const tabModeBoomerang = document.getElementById("tab-mode-boomerang");
  const tabModeOnline = document.getElementById("tab-mode-online");
  const mobileModeLocalBtn = document.getElementById("mobile-mode-local-btn");
  const mobileModeBoomerangBtn = document.getElementById("mobile-mode-boomerang-btn");
  const mobileModeOnlineBtn = document.getElementById("mobile-mode-online-btn");

  const relayHud = document.getElementById("multiplayer-relay-hud");
  const relayStatusPill = document.getElementById("relay-status-pill");
  const relayPingDisplay = document.getElementById("relay-ping-display");
  const relayBadgeStatus = document.getElementById("relay-badge-status");
  const relayConnectBtn = document.getElementById("relay-connect-btn") as HTMLButtonElement | null;
  const relayToggleGhostsBtn = document.getElementById("relay-toggle-ghosts-btn") as HTMLButtonElement | null;
  const relayUrlInput = document.getElementById("relay-url-input") as HTMLInputElement | null;
  const btnPresetPostman = document.getElementById("btn-preset-postman");
  const btnPresetOrg = document.getElementById("btn-preset-org");
  const rttCurrent = document.getElementById("rtt-current");
  const rttSub = document.getElementById("rtt-sub");
  const packetCounts = document.getElementById("relay-packet-counts");
  const rate30Btn = document.getElementById("rate-30hz-btn");
  const rate60Btn = document.getElementById("rate-60hz-btn");
  const relayToggleServerModeBtn = document.getElementById("relay-toggle-server-mode-btn") as HTMLButtonElement | null;
  const serverPhysicsStats = document.getElementById("server-physics-stats");
  const btnMinimizeRelayHud = document.getElementById("btn-minimize-relay-hud") as HTMLButtonElement | null;
  const btnCloseRelayHud = document.getElementById("btn-close-relay-hud") as HTMLButtonElement | null;
  const relayHudCard = relayHud?.querySelector(".relay-hud-card") as HTMLElement | null;

  // Dedicated Online Room HUD Elements
  const onlineHud = document.getElementById("online-room-hud");
  const onlineHudCard = onlineHud?.querySelector(".relay-hud-card") as HTMLElement | null;
  const onlineStatusPill = document.getElementById("online-status-pill");
  const onlinePingDisplay = document.getElementById("online-ping-display");
  const onlinePlayerBadge = document.getElementById("online-player-badge");
  const onlineNameDisplay = document.getElementById("online-name-display");
  const onlineBadgeStatus = document.getElementById("online-badge-status");
  const onlineConnectBtn = document.getElementById("online-connect-btn") as HTMLButtonElement | null;
  const btnMinimizeOnlineHud = document.getElementById("btn-minimize-online-hud");
  const btnCloseOnlineHud = document.getElementById("btn-close-online-hud");
  const onlineMySlot = document.getElementById("online-my-slot");
  const onlineMyName = document.getElementById("online-my-name");
  const btnPromptRename = document.getElementById("btn-prompt-rename");
  const onlineBtnEditName = document.getElementById("online-btn-edit-name");
  const btnCopyOnlineUrl = document.getElementById("btn-copy-online-url");
  const onlineRttCurrent = document.getElementById("online-rtt-current");
  const onlinePlayersCount = document.getElementById("online-players-count");
  const onlineRosterList = document.getElementById("online-roster-list");
  const persistentPingHud = document.getElementById("persistent-ping-hud");
  const persistentPingVal = document.getElementById("persistent-ping-val");
  const onlineLeaderboardHud = document.getElementById("online-leaderboard-hud");
  const onlineLeaderboardBody = document.getElementById("online-leaderboard-body");
  const connectionBanner = document.getElementById("online-connection-banner");
  const connectionBannerText = document.getElementById("online-connection-banner-text");
  const connectionBannerReconnect = document.getElementById("online-connection-banner-reconnect");
  const connectionBannerDismiss = document.getElementById("online-connection-banner-dismiss");
  const mobileReconnectBtn = document.getElementById("mobile-reconnect-float-btn") as HTMLButtonElement | null;
  const mobileReconnectBtnText = document.getElementById("mobile-reconnect-float-text");
  const mobileMenuReconnectBtn = document.getElementById("mobile-menu-reconnect-btn") as HTMLButtonElement | null;

  if (restoredCustomHandle) {
    if (onlineNameDisplay) onlineNameDisplay.textContent = restoredCustomHandle;
    if (onlineMyName) onlineMyName.textContent = restoredCustomHandle;
  }

  // Encapsulated Online Session Manager
  const onlineSessionDom: OnlineSessionDOMElements = {
    badgeStatus: onlineBadgeStatus,
    connectBtn: onlineConnectBtn,
    statusPill: onlineStatusPill,
    pingDisplay: onlinePingDisplay,
    playerBadge: onlinePlayerBadge,
    nameDisplay: onlineNameDisplay,
    mySlot: onlineMySlot,
    myName: onlineMyName,
    rttCurrent: onlineRttCurrent,
    playersCount: onlinePlayersCount,
    rosterList: onlineRosterList,
    persistentPingHud,
    persistentPingVal,
    leaderboardHud: onlineLeaderboardHud,
    leaderboardBody: onlineLeaderboardBody,
    connectionBanner,
    connectionBannerText,
    connectionBannerReconnect,
    connectionBannerDismiss,
    mobileReconnectBtn,
    mobileReconnectBtnText,
    mobileMenuReconnectBtn,
  };
  const onlineSession = new OnlineSessionManager(onlineClient, onlineSessionDom);
  const applyMapToWorld = (
    mapId: string,
    options?: {
      isOnlineAuthoritative?: boolean;
      cachePreference?: boolean;
      arenaOverride?: { width: number; height: number; wallHeight: number; tileGrid: number[][] };
      relocatedPlayers?: Array<{
        serverCharId: string;
        localPlayerId?: string;
        clientId?: string;
        x: number;
        y: number;
        z: number;
        spawnEpoch?: number;
      }>;
    }
  ): void => {
    const mapDef = getMapDefinition(mapId);
    activeMapId = mapDef.id;
    if (options?.cachePreference) {
      activeLocalMapId = mapDef.id;
      setCachedMapId(mapDef.id);
    }

    // Release held/grappled/telekinesed references before rebuilding arena & objects
    for (const ch of gameLoop.allCharacters) {
      ch.releaseAllGrabs(arena);
      ch.velocity.x = 0;
      ch.velocity.y = 0;
      ch.verticalVelocity = 0;
      if (ch.rollModule) {
        ch.rollModule.angularVelocity.x = 0;
        ch.rollModule.angularVelocity.y = 0;
        ch.rollModule.angularVelocity.z = 0;
      }
      ch.isClimbing = false;
      (ch as any).standingWall = null;
      ch.supportingSurfaceHeight = 0;
      (ch as any)._lastReconciledAckedTick = 0;
      ch.resetTransientControlState();
    }
    BulletManager.getInstance().clear();

    const targetW = options?.arenaOverride?.width ?? mapDef.width;
    const targetH = options?.arenaOverride?.height ?? mapDef.height;
    const targetWallH = options?.arenaOverride?.wallHeight ?? mapDef.wallHeight;
    arena.width = targetW;
    arena.height = targetH;
    arena.tileSize = 1.0;
    arena.cols = Math.floor(targetW / arena.tileSize);
    arena.rows = Math.floor(targetH / arena.tileSize);
    arena.wallHeight = targetWallH;
    arena.currentPresetId = mapDef.id;
    if (Array.isArray(options?.arenaOverride?.tileGrid) && options.arenaOverride.tileGrid.length > 0) {
      arena.tileGrid = options.arenaOverride.tileGrid.map((row) => [...row]);
      arena.rows = arena.tileGrid.length;
      arena.cols = arena.tileGrid[0]?.length ?? Math.floor(targetW / arena.tileSize);
    } else {
      arena.tileGrid = mapDef.generateGrid();
    }
    arena.rebuildWalls();

    HealthModule.setActiveRespawnSpawns(mapDef.playerSpawns);

    if (!options?.isOnlineAuthoritative) {
      const freshObjects = mapDef.createInitialObjects();
      objects.splice(0, objects.length, ...freshObjects);
      sceneSpawnerManager.configureForMap(mapDef);
      sceneSpawnerManager.prefillAll(arena, objects);
    } else {
      sceneSpawnerManager.configureForMap(mapDef);
      objects.splice(0, objects.length);
    }

    dummyCharacter.position.x = mapDef.dummySpawn.x;
    dummyCharacter.position.y = mapDef.dummySpawn.y;
    dummyCharacter.position.z = mapDef.dummySpawn.z ?? 0;

    const spawns = mapDef.playerSpawns.length > 0
      ? mapDef.playerSpawns
      : [{ x: arena.width / 2, y: arena.height / 2, z: 0 }];

    if (options?.relocatedPlayers && options.relocatedPlayers.length > 0) {
      for (const loc of options.relocatedPlayers) {
        if (loc.clientId && onlineClient.clientId && loc.clientId !== onlineClient.clientId) continue;
        const entry = loc.localPlayerId ? gameLoop.playerManager.players.get(loc.localPlayerId) : undefined;
        const ch = entry?.character;
        if (!ch) continue;
        ch.position.x = loc.x;
        ch.position.y = loc.y;
        ch.position.z = loc.z ?? 0;
        ch.supportingSurfaceHeight = loc.z ?? 0;
        ch.velocity.x = 0;
        ch.velocity.y = 0;
        if (ch.hasVerticalVelocity) ch.verticalVelocity = 0;
        if (ch.rollModule) {
          ch.rollModule.angularVelocity.x = 0;
          ch.rollModule.angularVelocity.y = 0;
          ch.rollModule.angularVelocity.z = 0;
        }
        (ch as any)._lastReconciledAckedTick = 0;
        if (typeof loc.spawnEpoch === "number") {
          (ch as any).confirmedSpawnEpoch = loc.spawnEpoch;
        }
        (ch as any).awaitingServerSpawnConfirm = false;
      }
    } else if (options?.isOnlineAuthoritative) {
      // Never overwrite server-authoritative spawn positions with local spawns[0] on online join!
      for (const p of gameLoop.playerManager.players.values()) {
        const reg = onlineClient.localPlayers.get(p.id);
        if (!reg?.spawnPos) continue;
        p.character.position.x = reg.spawnPos.x;
        p.character.position.y = reg.spawnPos.y;
        p.character.position.z = reg.spawnPos.z ?? 0;
        p.character.supportingSurfaceHeight = reg.spawnPos.z ?? 0;
        p.character.velocity.x = 0;
        p.character.velocity.y = 0;
        if (p.character.hasVerticalVelocity) p.character.verticalVelocity = 0;
        if (p.character.rollModule) {
          p.character.rollModule.angularVelocity.x = 0;
          p.character.rollModule.angularVelocity.y = 0;
          p.character.rollModule.angularVelocity.z = 0;
        }
        (p.character as any)._lastReconciledAckedTick = 0;
      }
    } else {
      let spawnIdx = 0;
      for (const p of gameLoop.playerManager.players.values()) {
        const sp = spawns[spawnIdx % spawns.length];
        spawnIdx++;
        p.character.position.x = sp.x;
        p.character.position.y = sp.y;
        p.character.position.z = sp.z ?? 0;
      }
      if (gameLoop.playerManager.players.size === 0 && character) {
        const sp = spawns[0];
        character.position.x = sp.x;
        character.position.y = sp.y;
        character.position.z = sp.z ?? 0;
      }
    }

    gameLoop.historyBuffer.clear();
    arena.syncEntitiesWithWalls([...gameLoop.allCharacters, ...objects]);
    arena.entities = [...gameLoop.allCharacters, ...objects];
    devPanel.updateSelectorOptions();
    devPanel.scheduleUiRefresh();
    fitCanvas();
    ControllerQuickMenu.getInstance().refreshOpenMenus();
  };

  onlineSession.getPreferredLocalMapId = () => activeLocalMapId;
  onlineSession.onAuthoritativeMapSync = (info) => {
    applyMapToWorld(info.mapId, {
      isOnlineAuthoritative: true,
      cachePreference: false,
      arenaOverride: info.arena,
      relocatedPlayers: info.relocatedPlayers,
    });
  };
  onlineSession.onRoomHostChanged = () => {
    ControllerQuickMenu.getInstance().refreshOpenMenus();
  };
  onlineSession.setGameLoop(gameLoop, character);

  const localPlayerKills = new Map<string, number>();

  const wipeLocalLeaderboard = () => {
    localPlayerKills.clear();
    OnlineHudController.clearLeaderboardUI(onlineSessionDom, false);
  };

  const refreshLocalLeaderboard = () => {
    if (activeGameMode !== "local") return;
    const activeIds = new Set<string>();
    const rawEntries: Array<Omit<LeaderboardEntry, "rank">> = [];
    for (const p of gameLoop.playerManager.players.values()) {
      activeIds.add(p.id);
      if (!localPlayerKills.has(p.id)) {
        localPlayerKills.set(p.id, 0);
      }
      if (
        (p.character as any).isAwaitingCharacterSelect ||
        (p.character.isDying && (p.character as any).isAwaitingRespawn)
      ) {
        continue;
      }
      const pNum = p.playerNumber || 1;
      const displayName = resolvePlayerDisplayName(p.name || p.character.name, pNum, prefabManager);
      rawEntries.push({
        id: p.id,
        playerNumber: pNum,
        name: displayName,
        color: p.color || p.character.playerColor || p.character.color || "#38bdf8",
        kills: localPlayerKills.get(p.id) ?? 0,
      });
    }
    for (const key of Array.from(localPlayerKills.keys())) {
      if (!activeIds.has(key)) {
        localPlayerKills.delete(key);
      }
    }
    rawEntries.sort(
      (a, b) =>
        b.kills - a.kills ||
        a.playerNumber - b.playerNumber ||
        a.id.localeCompare(b.id)
    );
    const entries: LeaderboardEntry[] = rawEntries.map((entry, idx) => ({
      rank: idx + 1,
      ...entry,
    }));
    OnlineHudController.updateLocalLeaderboardUI(onlineSessionDom, entries);
  };

  window.addEventListener("local-character-death", (evt: Event) => {
    if (activeGameMode !== "local") return;
    const detail = (evt as CustomEvent<{ victim?: Character; killerId?: string | null }>).detail;
    const victim = detail?.victim;
    const killerId = detail?.killerId;
    if (!victim) return;

    let victimEntryId: string | null = null;
    let killerEntryId: string | null = null;
    for (const p of gameLoop.playerManager.players.values()) {
      if (p.character === victim || p.id === victim.playerId) {
        victimEntryId = p.id;
      } else if (
        killerId &&
        (p.id === killerId || p.character.id === killerId || p.character.playerId === killerId)
      ) {
        killerEntryId = p.id;
      }
    }

    if (killerEntryId && killerEntryId !== victimEntryId) {
      localPlayerKills.set(killerEntryId, (localPlayerKills.get(killerEntryId) ?? 0) + 1);
    }
    if (victimEntryId) {
      localPlayerKills.set(victimEntryId, 0);
    }
    refreshLocalLeaderboard();
  });

  window.addEventListener("local-character-respawn", () => {
    if (activeGameMode !== "local") return;
    refreshLocalLeaderboard();
  });

  // Player Name Prompt Modal
  const playerNameModal = document.getElementById("player-name-modal");
  const btnCloseNameModal = document.getElementById("btn-close-name-modal");
  const inputPlayerHandle = document.getElementById("input-player-handle") as HTMLInputElement | null;
  const btnSavePlayerHandle = document.getElementById("btn-save-player-handle");
  const nameModalTitle = document.getElementById("name-modal-title");
  const nameModalStepBadge = document.getElementById("name-modal-step-badge");
  const nameModalMeta = document.getElementById("name-modal-player-meta");
  const nameModalColorDot = document.getElementById("name-modal-color-dot");
  const nameModalConnectionBadge = document.getElementById("name-modal-connection-badge");
  const nameModalLocalDetail = document.getElementById("name-modal-local-detail");
  const nameModalDesc = document.getElementById("name-modal-desc");
  const nameModalHint = document.getElementById("name-modal-hint");

  const onlineUsernamePrompt = new OnlineUsernamePrompt({
    modal: playerNameModal,
    closeBtn: btnCloseNameModal,
    input: inputPlayerHandle,
    submitBtn: btnSavePlayerHandle,
    titleEl: nameModalTitle,
    stepBadgeEl: nameModalStepBadge,
    metaEl: nameModalMeta,
    colorDotEl: nameModalColorDot,
    connectionBadgeEl: nameModalConnectionBadge,
    localDetailEl: nameModalLocalDetail,
    descEl: nameModalDesc,
    hintEl: nameModalHint,
  });
  onlineSession.setUsernamePrompt(onlineUsernamePrompt);

  const toggleRelayHudMinimize = (forceState?: boolean) => {
    if (!relayHudCard) return;
    const shouldCollapse = forceState !== undefined ? forceState : !relayHudCard.classList.contains("collapsed");
    relayHudCard.classList.toggle("collapsed", shouldCollapse);
    if (btnMinimizeRelayHud) {
      btnMinimizeRelayHud.textContent = shouldCollapse ? "➕" : "➖";
      btnMinimizeRelayHud.title = shouldCollapse ? "Expand Relay Settings (M)" : "Minimize Relay Settings (M)";
    }
  };

  const toggleRelayHudVisibility = (forceOpen?: boolean) => {
    if (!relayHud) return;
    const isHidden = relayHud.classList.contains("hidden");
    const nextHidden = forceOpen !== undefined ? !forceOpen : !isHidden;
    relayHud.classList.toggle("hidden", nextHidden);
  };

  btnMinimizeRelayHud?.addEventListener("click", () => {
    toggleRelayHudMinimize();
  });

  btnCloseRelayHud?.addEventListener("click", () => {
    toggleRelayHudVisibility(false);
  });

  relayStatusPill?.addEventListener("click", () => {
    if (relayHud?.classList.contains("hidden")) {
      toggleRelayHudVisibility(true);
    } else if (relayHudCard?.classList.contains("collapsed")) {
      toggleRelayHudMinimize(false);
    } else {
      toggleRelayHudVisibility(false);
    }
  });

  const toggleOnlineHudMinimize = (forceState?: boolean) => {
    if (!onlineHudCard) return;
    const shouldCollapse = forceState !== undefined ? forceState : !onlineHudCard.classList.contains("collapsed");
    onlineHudCard.classList.toggle("collapsed", shouldCollapse);
    if (btnMinimizeOnlineHud) {
      btnMinimizeOnlineHud.textContent = shouldCollapse ? "➕" : "➖";
      btnMinimizeOnlineHud.title = shouldCollapse ? "Expand Online Settings (O)" : "Minimize Online Settings (O)";
    }
  };

  const toggleOnlineHudVisibility = (forceOpen?: boolean) => {
    if (!onlineHud) return;
    const isHidden = onlineHud.classList.contains("hidden");
    const nextHidden = forceOpen !== undefined ? !forceOpen : !isHidden;
    onlineHud.classList.toggle("hidden", nextHidden);
  };

  btnMinimizeOnlineHud?.addEventListener("click", () => {
    toggleOnlineHudMinimize();
  });

  btnCloseOnlineHud?.addEventListener("click", () => {
    toggleOnlineHudVisibility(false);
  });

  onlineStatusPill?.addEventListener("click", () => {
    if (onlineHud?.classList.contains("hidden")) {
      toggleOnlineHudVisibility(true);
    } else if (onlineHudCard?.classList.contains("collapsed")) {
      toggleOnlineHudMinimize(false);
    } else {
      toggleOnlineHudVisibility(false);
    }
  });

  onlineConnectBtn?.addEventListener("click", () => {
    onlineSession.toggleConnect();
  });

  btnCopyOnlineUrl?.addEventListener("click", () => {
    copyPublicLink(btnCopyOnlineUrl, "online");
  });

  // Name Modal Interactions (manual Edit Name / Rename trigger)
  const openNameModal = () => {
    const activePlayers = Array.from(gameLoop.playerManager.players.values()).sort(
      (a, b) => gameLoop.playerManager.getOrAssignLocalJoinOrder(a.id) - gameLoop.playerManager.getOrAssignLocalJoinOrder(b.id)
    );

    if (activeGameMode === "online" && activePlayers.length > 0) {
      onlineUsernamePrompt.enqueueBatch(
        activePlayers.map((p) => {
          const localJoinOrder = gameLoop.playerManager.getOrAssignLocalJoinOrder(p.id);
          const reg = onlineClient.localPlayers.get(p.id);
          const onlineConnectionOrder = reg?.playerNumber ?? p.playerNumber ?? onlineClient.playerNumber ?? 1;
          const assignedColor = reg?.color ?? p.color ?? onlineClient.assignedColor;
          const targetGamepadIndex = p.isKeyboard ? null : (p.slotIndex ?? null);
          const deviceLabel = p.isKeyboard
            ? "Keyboard & Mouse"
            : targetGamepadIndex !== null
              ? `Controller #${targetGamepadIndex + 1}`
              : undefined;
          const existingCustom =
            p.character?.hasCustomName && !isReservedOrArchetypeName(p.name, prefabManager)
              ? p.name.trim()
              : null;
          return {
            key: `rename:${p.id}`,
            localPlayerId: p.id,
            localJoinOrder,
            onlineConnectionOrder,
            assignedColor,
            deviceLabel,
            defaultUsername: existingCustom || getSavedPlayerHandle(localJoinOrder) || `Player ${localJoinOrder}`,
            targetGamepadIndex,
            title: "Edit Username",
            onSubmit: (rawName, isCustom) => {
              onlineSession.applyOnlineUsername(p.id, rawName, isCustom, onlineConnectionOrder);
            },
          };
        })
      );
      return;
    }

    const primary = activePlayers[0];
    const localJoinOrder = primary ? gameLoop.playerManager.getOrAssignLocalJoinOrder(primary.id) : 1;
    const onlineConnectionOrder = primary?.playerNumber ?? onlineClient.playerNumber ?? 1;
    const assignedColor = primary?.color ?? onlineClient.assignedColor;
    const existingCustom =
      primary?.character?.hasCustomName && !isReservedOrArchetypeName(primary.name, prefabManager)
        ? primary.name.trim()
        : null;
    const currentHandle =
      existingCustom ||
      getSavedPlayerHandle(localJoinOrder) ||
      primary?.name ||
      onlineClient.playerName ||
      `Player ${localJoinOrder}`;

    onlineUsernamePrompt.enqueue({
      key: "rename:primary",
      localPlayerId: primary?.id ?? "keyboard",
      localJoinOrder,
      onlineConnectionOrder,
      assignedColor,
      defaultUsername: currentHandle,
      targetGamepadIndex: primary && !primary.isKeyboard ? (primary.slotIndex ?? null) : null,
      title: "Player Name",
      onSubmit: (rawName, isCustom) => {
        if (activeGameMode === "online") {
          onlineSession.applyOnlineUsername(primary?.id ?? "keyboard", rawName, isCustom, onlineConnectionOrder);
          return;
        }
        const resolved = resolvePlayerDisplayName(rawName, onlineConnectionOrder, prefabManager);
        onlineClient.renamePlayer(resolved, primary?.id ?? "keyboard");
        savePlayerHandle(localJoinOrder, resolved, isCustom);
        if (primary) {
          gameLoop.playerManager.renamePlayer(primary.id, resolved);
          primary.name = resolved;
          primary.character.name = resolved;
          primary.character.hasCustomName = isCustom;
        } else if (gameLoop.playerManager.baseCharacter) {
          gameLoop.playerManager.baseCharacter.name = resolved;
          gameLoop.playerManager.baseCharacter.hasCustomName = isCustom;
        }
        if (onlineNameDisplay) onlineNameDisplay.textContent = resolved;
        if (onlineMyName) onlineMyName.textContent = resolved;
        refreshLocalLeaderboard();
      },
    });
  };

  btnPromptRename?.addEventListener("click", openNameModal);
  onlineBtnEditName?.addEventListener("click", openNameModal);

  // Setup Inspector Sidebar & Dev Tools Accessibility Controls
  const toggleSidebarBtn = document.getElementById("toggle-sidebar-btn");
  const quickSidebarTab = document.getElementById("quick-sidebar-tab");
  const mobileBtnInspector = document.getElementById("mobile-btn-inspector");

  const setSidebarOpen = (open: boolean) => {
    if (!devContainer) return;
    if (activeGameMode === "online" && open) {
      return; // Dev tools strictly inaccessible in online mode
    }
    if (open) {
      devContainer.classList.remove("collapsed");
      toggleSidebarBtn?.classList.add("active");
      quickSidebarTab?.classList.add("hidden");
      devPanel.flushPendingUiRefresh();
    } else {
      devContainer.classList.add("collapsed");
      toggleSidebarBtn?.classList.remove("active");
      if (activeGameMode !== "online") {
        quickSidebarTab?.classList.remove("hidden");
      } else {
        quickSidebarTab?.classList.add("hidden");
      }
    }
    try {
      localStorage.setItem("pcg_sidebar_open", open ? "true" : "false");
    } catch {
      // Ignore localStorage errors
    }
  };

  const updateDevToolsAccessibility = (mode: GameModeType) => {
    const isOnline = (mode === "online");
    devPanel.setOnlineMode(isOnline);

    if (isOnline) {
      setSidebarOpen(false);
      toggleSidebarBtn?.classList.add("hidden");
      quickSidebarTab?.classList.add("hidden");
      mobileBtnInspector?.classList.add("hidden");
    } else {
      toggleSidebarBtn?.classList.remove("hidden");
      mobileBtnInspector?.classList.remove("hidden");
      const isCollapsed = devContainer.classList.contains("collapsed");
      if (isCollapsed) {
        quickSidebarTab?.classList.remove("hidden");
      } else {
        quickSidebarTab?.classList.add("hidden");
      }
    }

    try {
      (window as any).chrome?.webview?.postMessage(JSON.stringify({ type: "gameMode", mode }));
    } catch { }
  };

  const setGameMode = (mode: GameModeType) => {
    if (mode !== "local" && offlineModeController.isMultiplayerLocked()) {
      offlineModeController.notifyBlockedMultiplayerAttempt();
      if (activeGameMode !== "local") {
        mode = "local";
      } else {
        return;
      }
    }
    activeGameMode = mode;
    currentAppUrl = syncBrowserUrlGameMode(mode);
    if (gameLoop) {
      gameLoop.activeMode = mode;
      gameLoop.isMultiplayerMode = (mode === "boomerang");
    }

    // Update Tab UI
    tabModeLocal?.classList.toggle("active", mode === "local");
    tabModeBoomerang?.classList.toggle("active", mode === "boomerang");
    tabModeOnline?.classList.toggle("active", mode === "online");

    mobileModeLocalBtn?.classList.toggle("active", mode === "local");
    mobileModeBoomerangBtn?.classList.toggle("active", mode === "boomerang");
    mobileModeOnlineBtn?.classList.toggle("active", mode === "online");

    updateDevToolsAccessibility(mode);

    if (mode === "local") {
      persistentPingHud?.classList.add("hidden");
      onlineSession.disconnect();
      onlineHud?.classList.add("hidden");
      onlineStatusPill?.classList.add("hidden");

      relayClient.disconnect();
      relayHud?.classList.add("hidden");
      relayStatusPill?.classList.add("hidden");

      gameLoop?.playerManager.clearRemoteCharacters();
      if (gameLoop?.playerManager) {
        // In local mode, ensure all active local players retain their distinct slot numbers & colors
        gameLoop.playerManager.syncLocalPlayerSlots();
      }
      wipeLocalLeaderboard();
      refreshLocalLeaderboard();
      if (activeMapId !== activeLocalMapId) {
        applyMapToWorld(activeLocalMapId, { cachePreference: false });
      }
    } else if (mode === "boomerang") {
      persistentPingHud?.classList.remove("hidden");
      localPlayerKills.clear();
      OnlineHudController.clearLeaderboardUI(onlineSessionDom, true);
      onlineSession.disconnect();
      onlineHud?.classList.add("hidden");
      onlineStatusPill?.classList.add("hidden");
      gameLoop?.playerManager.clearRemoteCharacters();

      relayHud?.classList.remove("hidden");
      relayStatusPill?.classList.remove("hidden");
      relayClient.syncServerWorld(arena, gameLoop?.allCharacters || [character], gameLoop?.objects || objects);
      relayClient.connect();
    } else if (mode === "online") {
      persistentPingHud?.classList.remove("hidden");
      localPlayerKills.clear();
      OnlineHudController.clearLeaderboardUI(onlineSessionDom, true);
      relayClient.disconnect();
      relayHud?.classList.add("hidden");
      relayStatusPill?.classList.add("hidden");

      onlineHud?.classList.add("hidden");
      onlineStatusPill?.classList.remove("hidden");
      gameLoop?.setPhysicsPaused(false);

      onlineSession.connect();
    }
    onlineSession.refreshHud();
    fitCanvas();
  };

  tabModeLocal?.addEventListener("click", () => setGameMode("local"));
  tabModeBoomerang?.addEventListener("click", () => setGameMode("boomerang"));
  tabModeOnline?.addEventListener("click", () => setGameMode("online"));
  mobileModeLocalBtn?.addEventListener("click", () => setGameMode("local"));
  mobileModeBoomerangBtn?.addEventListener("click", () => setGameMode("boomerang"));
  mobileModeOnlineBtn?.addEventListener("click", () => setGameMode("online"));

  // Controller Menu / Burger button (button 9) quick menu for Online/Local switching & Respawn
  const isAnyDomMenuOverlayOpen = (): boolean => {
    if (typeof document === "undefined") return false;
    if (document.getElementById("controls-modal-overlay")) return true;
    const mobileMenu = document.getElementById("mobile-expanded-menu");
    if (mobileMenu && !mobileMenu.classList.contains("hidden")) return true;
    // Floating menu panels (View Settings, Players, Phone Connect, Player Name, Feedback, etc.)
    const openFloatingPanel = document.querySelector(".view-settings-panel:not(.hidden)");
    if (openFloatingPanel) return true;
    return false;
  };
  inputManager.isControllerMenuBlockingInput = (slotIndex?: number) => {
    const quickMenu = ControllerQuickMenu.getInstance();
    if (typeof slotIndex === "number") {
      const isSoloOrUnbound =
        gameLoop.playerManager.players.size <= 1 ||
        !gameLoop.playerManager.players.has(`gamepad-${slotIndex}`);
      if (
        quickMenu.isSuppressingGameplayInputForGamepad(slotIndex) ||
        (isSoloOrUnbound && quickMenu.isSuppressingGameplayInput())
      ) {
        return true;
      }
    } else {
      if (quickMenu.isSuppressingGameplayInput()) return true;
    }
    if (isAnyDomMenuOverlayOpen()) return true;
    const charSelect = CharacterSelectModal.getInstance();
    const controlMap = ControlMapOverlay.getInstance();
    const isSoloOrUnbound =
      typeof slotIndex !== "number" ||
      gameLoop.playerManager.players.size <= 1 ||
      !gameLoop.playerManager.players.has(`gamepad-${slotIndex}`);
    if (typeof slotIndex === "number") {
      if (
        charSelect.isSuppressingGameplayInputForGamepad(slotIndex) ||
        onlineUsernamePrompt.isSuppressingGameplayInputForGamepad(slotIndex) ||
        (isSoloOrUnbound && charSelect.isOpen())
      ) {
        return true;
      }
      if (controlMap.isOpenForGamepad(slotIndex) || (isSoloOrUnbound && controlMap.isOpen())) return true;
    } else {
      if (charSelect.isOpen() || controlMap.isOpen()) return true;
    }
    return false;
  };
  inputManager.isKeyboardMenuBlockingInput = () =>
    ControllerQuickMenu.getInstance().isSuppressingGameplayInputForKeyboard() ||
    CharacterSelectModal.getInstance().isSuppressingGameplayInputForKeyboard() ||
    onlineUsernamePrompt.isSuppressingGameplayInputForKeyboard();
  // Immediately suppress held gamepad/keyboard/mouse inputs when confirming a character in CharacterSelectModal
  // so pressing A / Space or clicking to choose a character never causes an immediate jump or action.
  window.addEventListener("character-select-confirmed", (evt: Event) => {
    const detail = (evt as CustomEvent<{ targetGamepadIndex?: number | null; confirmKey?: string | null }>).detail;
    if (typeof detail?.targetGamepadIndex === "number") {
      inputManager.suppressHeldGamepadButtons(detail.targetGamepadIndex);
    } else {
      inputManager.suppressHeldGamepadButtons();
      inputManager.clearHeldInputs();
      if (detail?.confirmKey) {
        inputManager.suppressKeysUntilRelease([detail.confirmKey]);
      }
    }
  });
  window.addEventListener("online-username-confirmed", (evt: Event) => {
    const detail = (evt as CustomEvent<{ targetGamepadIndex?: number | null; confirmKey?: string | null }>).detail;
    if (typeof detail?.targetGamepadIndex === "number") {
      inputManager.suppressHeldGamepadButtons(detail.targetGamepadIndex);
    } else {
      inputManager.suppressHeldGamepadButtons();
      inputManager.clearHeldInputs();
      if (detail?.confirmKey) {
        inputManager.suppressKeysUntilRelease([detail.confirmKey]);
      }
    }
  });
  const handleJoinPromptCancelled = (evt: Event) => {
    const detail = (evt as CustomEvent<{ targetGamepadIndex?: number | null; cancelKey?: string | null }>).detail;
    if (typeof detail?.targetGamepadIndex === "number") {
      inputManager.suppressHeldGamepadButtons(detail.targetGamepadIndex);
    } else {
      inputManager.clearHeldInputs();
      if (detail?.cancelKey) {
        inputManager.suppressKeysUntilRelease([detail.cancelKey]);
      }
    }
  };
  window.addEventListener("character-select-cancelled", handleJoinPromptCancelled);
  window.addEventListener("online-username-cancelled", handleJoinPromptCancelled);
  inputManager.isGamepadCancelSuppressed = (slotIndex: number) =>
    ControlMapOverlay.getInstance().isSuppressingCancelButton(slotIndex) ||
    CharacterSelectModal.getInstance().isSuppressingCancelButton(slotIndex) ||
    onlineUsernamePrompt.isSuppressingCancelButton(slotIndex);
  const removeLocalPlayerCleanly = (playerId: string): void => {
    ControlMapOverlay.getInstance().close(playerId);
    CharacterSelectModal.getInstance().close(playerId);
    ControllerQuickMenu.getInstance().closeByPlayerId(playerId);
    if (playerId === "keyboard") {
      inputManager.clearHeldInputs();
      inputManager.suppressKeysUntilRelease(["Enter", "NumpadEnter", "Space", "Escape"]);
    } else if (playerId.startsWith("gamepad-")) {
      const idx = parseInt(playerId.replace("gamepad-", ""), 10);
      if (!isNaN(idx)) {
        inputManager.suppressHeldGamepadButtons(idx);
      }
    }
    gameLoop.removePlayer(playerId);
  };

  const buildLocalPlayersList = (selfPlayerId: string | null): QuickMenuLocalPlayer[] => {
    return Array.from(gameLoop.playerManager.players.values())
      .sort((a, b) => a.playerNumber - b.playerNumber)
      .map((p) => ({
        id: p.id,
        name: p.name,
        playerNumber: p.playerNumber,
        color: p.color,
        deviceLabel: p.isKeyboard
          ? "Keyboard & Mouse"
          : p.deviceInfo || `Controller #${(p.slotIndex ?? 0) + 1}`,
        isSelf: selfPlayerId === p.id,
      }));
  };

  const handleQuickMenuRespawn = (targetChar: Character | null, fallbackPlayerId: string): void => {
    if (!targetChar || targetChar.isDying || (targetChar as any).isAwaitingRespawn) return;
    if (activeGameMode === "online" && onlineClient.status === "connected") {
      if (targetChar.onZeroEnergyDeath) {
        targetChar.onZeroEnergyDeath();
      } else {
        ClientActionDispatcher.dispatchZeroEnergyDeath(
          (act) => onlineClient.queueReliableAction(act),
          false,
          targetChar.playerId || fallbackPlayerId,
          gameLoop.currentTick
        );
      }
      targetChar.dieAndRespawn(arena, undefined, 0);
    } else {
      targetChar.dieAndRespawn(arena, undefined, 0);
    }
  };

  const buildQuickMenuMapItems = (): QuickMenuMapItem[] => {
    return MAP_DEFINITIONS.map((m) => ({
      id: m.id,
      shortTitle: m.shortTitle,
      icon: m.icon,
      sizeLabel: m.sizeLabel,
      badge: m.badge,
      description: m.description,
      accent: m.accent,
      previewSvg: renderMapPreviewSvg(m),
      isActive: m.id === activeMapId,
    }));
  };

  const buildQuickMenuLivePermissions = (
    selfPlayerId: string | null,
    targetChar: Character | null
  ): QuickMenuLivePermissions => {
    const activePlayers = Array.from(gameLoop.playerManager.players.values());
    const oldestLocal = gameLoop.playerManager.getOldestLocalPlayer();
    const isOldestLocal =
      !oldestLocal || (selfPlayerId !== null && oldestLocal.id === selfPlayerId);
    const oldestLocalLabel = oldestLocal?.name || "Player 1";

    const canRemovePlayers = activePlayers.length > 0 && isOldestLocal;
    const removePlayersBlockedReason = canRemovePlayers
      ? undefined
      : `Only ${oldestLocalLabel} (oldest local player) can remove other players.`;

    let canChangeMap = isOldestLocal;
    let changeMapBlockedReason: string | undefined;
    if (activeGameMode === "online" && onlineClient.status === "connected") {
      const isOnlineHost = onlineClient.isRoomHost();
      canChangeMap = isOnlineHost && isOldestLocal;
      if (!isOnlineHost) {
        const hostLabel = onlineClient.hostName || "the room host";
        changeMapBlockedReason = `Only ${hostLabel} (oldest connected player) can change the map.`;
      } else if (!isOldestLocal) {
        changeMapBlockedReason = `Only ${oldestLocalLabel} (oldest local player) can change the map.`;
      }
    } else if (!isOldestLocal) {
      changeMapBlockedReason = `Only ${oldestLocalLabel} (oldest local player) can change the map.`;
    }

    const canRespawn = Boolean(
      targetChar && !targetChar.isDying && !(targetChar as any).isAwaitingRespawn
    );
    const canSwitchToOnline = !offlineModeController.isMultiplayerLocked();
    const switchToOnlineBlockedReason = canSwitchToOnline
      ? undefined
      : offlineModeController.isPendingUpdateRefresh()
        ? "Back online — refresh to update and enable Online Mode"
        : "Offline — connect to the internet to play Online Mode";

    return {
      currentMode: activeGameMode,
      currentMapTitle: getMapDefinition(activeMapId).shortTitle,
      canChangeMap,
      changeMapBlockedReason,
      canRemovePlayers,
      removePlayersBlockedReason,
      canRemoveSelf: Boolean(selfPlayerId && gameLoop.playerManager.players.has(selfPlayerId)),
      canRespawn,
      canSwitchToOnline,
      switchToOnlineBlockedReason,
    };
  };

  const handleQuickMenuSelectMap = (mapId: string): void => {
    if (activeGameMode === "online" && onlineClient.status === "connected") {
      setCachedMapId(mapId);
      activeLocalMapId = mapId;
      onlineClient.requestMapChange(mapId);
    } else {
      applyMapToWorld(mapId, { cachePreference: true });
    }
  };

  const openQuickMenuForGamepad = (slotIndex: number): void => {
    const quickMenu = ControllerQuickMenu.getInstance();
    if (CharacterSelectModal.getInstance().isOpenForGamepad(slotIndex)) return;
    if (!quickMenu.canOpenNowForGamepad(slotIndex)) return;

    const gpKey = `gamepad-${slotIndex}`;
    const gpEntry = gameLoop.playerManager.players.get(gpKey);
    const touchEntry = gameLoop.playerManager.isTouchPrimarySession
      ? gameLoop.playerManager.getTouchSessionEntry() ?? undefined
      : undefined;
    const activePlayers = Array.from(gameLoop.playerManager.players.values());
    const targetEntry =
      gpEntry ||
      touchEntry ||
      (activePlayers.length === 1 ? activePlayers[0] : null);
    const targetChar = targetEntry?.character || null;
    const scopeToViewportPlayerId = targetEntry ? targetEntry.id : null;
    const selfPlayerId = targetEntry ? targetEntry.id : null;

    if (targetEntry) {
      ControlMapOverlay.getInstance().close(targetEntry.id);
    } else {
      ControlMapOverlay.getInstance().close(gpKey);
    }

    const perms = buildQuickMenuLivePermissions(selfPlayerId, targetChar);
    const playerLabel = targetEntry
      ? `${targetEntry.name} (Controller #${slotIndex + 1})`
      : `Controller #${slotIndex + 1}`;

    quickMenu.open({
      playerId: gpKey,
      scopeToViewportPlayerId,
      playerNumber: targetEntry?.playerNumber,
      inputSource: "gamepad",
      gamepadSlotIndex: slotIndex,
      currentMode: perms.currentMode,
      canRespawn: perms.canRespawn,
      canRemoveSelf: perms.canRemoveSelf,
      canRemovePlayers: perms.canRemovePlayers,
      removePlayersBlockedReason: perms.removePlayersBlockedReason,
      canChangeMap: perms.canChangeMap,
      changeMapBlockedReason: perms.changeMapBlockedReason,
      currentMapTitle: perms.currentMapTitle,
      canSwitchToOnline: perms.canSwitchToOnline,
      switchToOnlineBlockedReason: perms.switchToOnlineBlockedReason,
      selfPlayerId,
      playerLabel,
      onSwitchMode: (targetMode) => {
        setGameMode(targetMode);
      },
      onRespawn: () => {
        handleQuickMenuRespawn(targetChar, targetEntry?.id || gpKey);
      },
      onRemoveSelf: () => {
        if (selfPlayerId) {
          removeLocalPlayerCleanly(selfPlayerId);
        }
      },
      getLocalPlayers: () => buildLocalPlayersList(selfPlayerId),
      onRemovePlayer: (pid) => {
        removeLocalPlayerCleanly(pid);
      },
      getAvailableMaps: () => buildQuickMenuMapItems(),
      onSelectMap: (mapId) => {
        handleQuickMenuSelectMap(mapId);
      },
      onOpenMoreMenus: () => {
        setMobileMenuOpen(true);
      },
      resolveLivePermissions: () => buildQuickMenuLivePermissions(selfPlayerId, targetChar),
      onClose: () => {
        inputManager.suppressHeldGamepadButtons(slotIndex);
      },
    });
  };

  const openQuickMenuForKeyboard = (): void => {
    const quickMenu = ControllerQuickMenu.getInstance();
    if (isAnyDomMenuOverlayOpen()) return;
    const charSelect = CharacterSelectModal.getInstance();
    if (
      charSelect.isOpen("keyboard") ||
      (gameLoop.playerManager.players.size <= 1 && charSelect.isOpen())
    ) {
      return;
    }
    if (!quickMenu.canOpenNowForKeyboard()) return;

    const kbEntry = gameLoop.playerManager.players.get("keyboard");
    const touchEntry = gameLoop.playerManager.isTouchPrimarySession
      ? gameLoop.playerManager.getTouchSessionEntry() ?? undefined
      : undefined;
    const activePlayers = Array.from(gameLoop.playerManager.players.values());
    const targetEntry =
      kbEntry ||
      touchEntry ||
      (activePlayers.length === 1 ? activePlayers[0] : null);
    const targetChar = targetEntry?.character || null;
    const scopeToViewportPlayerId = targetEntry ? targetEntry.id : null;
    const selfPlayerId = targetEntry ? targetEntry.id : null;

    if (targetEntry) {
      ControlMapOverlay.getInstance().close(targetEntry.id);
    } else {
      ControlMapOverlay.getInstance().close("keyboard");
    }

    inputManager.clearHeldInputs();
    inputManager.suppressKeysUntilRelease(["Enter", "NumpadEnter"]);

    const perms = buildQuickMenuLivePermissions(selfPlayerId, targetChar);
    const playerLabel = targetEntry ? `${targetEntry.name} (Keyboard)` : "Keyboard";

    quickMenu.open({
      playerId: "keyboard",
      scopeToViewportPlayerId,
      playerNumber: targetEntry?.playerNumber,
      inputSource: "keyboard",
      gamepadSlotIndex: null,
      currentMode: perms.currentMode,
      canRespawn: perms.canRespawn,
      canRemoveSelf: perms.canRemoveSelf,
      canRemovePlayers: perms.canRemovePlayers,
      removePlayersBlockedReason: perms.removePlayersBlockedReason,
      canChangeMap: perms.canChangeMap,
      changeMapBlockedReason: perms.changeMapBlockedReason,
      currentMapTitle: perms.currentMapTitle,
      canSwitchToOnline: perms.canSwitchToOnline,
      switchToOnlineBlockedReason: perms.switchToOnlineBlockedReason,
      selfPlayerId,
      playerLabel,
      onSwitchMode: (targetMode) => {
        setGameMode(targetMode);
      },
      onRespawn: () => {
        handleQuickMenuRespawn(targetChar, targetEntry?.id || "keyboard");
      },
      onRemoveSelf: () => {
        if (selfPlayerId) {
          removeLocalPlayerCleanly(selfPlayerId);
        }
      },
      getLocalPlayers: () => buildLocalPlayersList(selfPlayerId),
      onRemovePlayer: (pid) => {
        removeLocalPlayerCleanly(pid);
      },
      getAvailableMaps: () => buildQuickMenuMapItems(),
      onSelectMap: (mapId) => {
        handleQuickMenuSelectMap(mapId);
      },
      onOpenMoreMenus: () => {
        setMobileMenuOpen(true);
      },
      resolveLivePermissions: () => buildQuickMenuLivePermissions(selfPlayerId, targetChar),
      onClose: () => {
        inputManager.clearHeldInputs();
        inputManager.suppressKeysUntilRelease(["Enter", "NumpadEnter", "Space", "Escape"]);
      },
    });
  };

  inputManager.onGamepadMenuPressed = (slotIndex: number) => {
    openQuickMenuForGamepad(slotIndex);
  };

  // Controller D-Pad Up (button 12) cycles Compass -> Minimap -> Off (per player in split-screen)
  inputManager.onGamepadDpadUpPressed = (slotIndex: number) => {
    if (CharacterSelectModal.getInstance().isOpenForGamepad(slotIndex)) return;
    const playersMap = gameLoop.playerManager.players;
    const isSplit = playersMap.size > 1;
    const gpKey = `gamepad-${slotIndex}`;
    const entry = playersMap.get(gpKey);
    const playerKey = isSplit && entry?.character ? (entry.character.playerId || entry.character.id) : "primary";
    radarSettingsStore.cycleModeForPlayer(playerKey);
  };

  // Controller Left Center / View / Back button (button 8) toggles per-viewport Graphical Control Map
  inputManager.onGamepadControlMapPressed = (slotIndex: number) => {
    if (CharacterSelectModal.getInstance().isOpenForGamepad(slotIndex)) return;
    const gpKey = `gamepad-${slotIndex}`;
    const resolveLive = () => {
      const playersMap = gameLoop.playerManager.players;
      const activeArr = Array.from(playersMap.values());
      const liveEntry = playersMap.get(gpKey) || (activeArr.length <= 1 ? activeArr[0] || null : null);
      const liveChar = liveEntry?.character || (activeArr.length === 0 ? gameLoop.character || character : null);
      if (!liveChar) return null;
      return {
        character: liveChar,
        device: "gamepad" as const,
        playerNumber: liveEntry?.playerNumber ?? liveChar.playerNumber ?? 1,
        playerColor: liveEntry?.color ?? liveChar.playerColor ?? liveChar.color,
        gamepadSlotIndex: slotIndex,
      };
    };
    const initial = resolveLive();
    if (!initial) return;
    const gpEntry = gameLoop.playerManager.players.get(gpKey);
    const activePlayers = Array.from(gameLoop.playerManager.players.values());
    const targetEntry = gpEntry || (activePlayers.length <= 1 ? activePlayers[0] || null : null);
    const pid = targetEntry?.id || gpKey;
    ControlMapOverlay.getInstance().toggle({
      playerId: pid,
      character: initial.character,
      device: "gamepad",
      playerNumber: initial.playerNumber,
      playerColor: initial.playerColor,
      gamepadSlotIndex: slotIndex,
      resolveLiveTarget: resolveLive,
    });
  };

  // Helper to toggle Graphical Control Map for the keyboard or primary single player
  const togglePrimaryControlMap = () => {
    const playersMap = gameLoop.playerManager.players;
    const activePlayers = Array.from(playersMap.values());
    const kbEntry = playersMap.get("keyboard");
    const targetEntry = kbEntry || (activePlayers.length <= 1 ? activePlayers[0] || null : null);
    if (!targetEntry && activePlayers.length >= 2) return;
    const targetChar = targetEntry?.character || energyHud.getTargetCharacter() || gameLoop.character || character;
    if (!targetChar) return;
    const pid = targetEntry?.id || targetChar.playerId || "keyboard";
    if (CharacterSelectModal.getInstance().isOpen(pid)) return;
    const resolveLive = () => {
      const pMap = gameLoop.playerManager.players;
      const activeArr = Array.from(pMap.values());
      const liveEntry = pMap.get("keyboard") || (activeArr.length <= 1 ? activeArr[0] || null : null);
      const liveChar = liveEntry?.character || energyHud.getTargetCharacter() || gameLoop.character || character;
      if (!liveChar) return null;
      const liveDevice = liveEntry
        ? activeArr.length === 1
          ? energyHud.getDeviceForCharacter(liveChar)
          : liveEntry.isKeyboard
            ? "keyboardMouse"
            : "gamepad"
        : energyHud.getDeviceForCharacter(liveChar);
      return {
        character: liveChar,
        device: liveDevice,
        playerNumber: liveEntry?.playerNumber ?? liveChar.playerNumber ?? 1,
        playerColor: liveEntry?.color ?? liveChar.playerColor ?? liveChar.color,
      };
    };
    const initial = resolveLive();
    if (!initial) return;
    ControlMapOverlay.getInstance().toggle({
      playerId: pid,
      character: initial.character,
      device: initial.device,
      playerNumber: initial.playerNumber,
      playerColor: initial.playerColor,
      resolveLiveTarget: resolveLive,
    });
  };

  // Keyboard Tab toggles the Graphical Control Map scoped to that player's viewport
  window.addEventListener(
    "keydown",
    (e) => {
      if (e.code !== "Tab" || e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      e.preventDefault();
      if (e.repeat) return;
      togglePrimaryControlMap();
    },
    { capture: true }
  );

  // Keyboard Enter / NumpadEnter opens the Quick Menu scoped to keyboard's split-screen viewport
  window.addEventListener(
    "keydown",
    (e) => {
      if ((e.code !== "Enter" && e.code !== "NumpadEnter") || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.tagName === "BUTTON" ||
          target.tagName === "A" ||
          target.isContentEditable ||
          Boolean(target.closest("#dev-panel, .modal-overlay, .view-settings-panel")))
      ) {
        return;
      }
      if (ControllerQuickMenu.getInstance().isOpenForKeyboard()) return;
      if (isAnyDomMenuOverlayOpen()) return;
      const charSelect = CharacterSelectModal.getInstance();
      if (charSelect.isOpen("keyboard") || (gameLoop.playerManager.players.size <= 1 && charSelect.isOpen())) return;
      if (!ControllerQuickMenu.getInstance().canOpenNowForKeyboard()) return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      openQuickMenuForKeyboard();
    },
    { capture: true }
  );

  // Relay Client Telemetry & Callbacks (Boomerang Mode)

  relayClient.onStatsChange = (stats) => {
    if (relayBadgeStatus) {
      relayBadgeStatus.textContent = stats.status;
      relayBadgeStatus.className = `relay-badge-status ${stats.status}`;
    }

    if (relayConnectBtn) {
      relayConnectBtn.textContent = stats.status === "connected" ? "Disconnect" : "Connect";
    }

    if (serverPhysicsStats) {
      if (stats.serverMode === "physics_sim") {
        serverPhysicsStats.textContent = `Tick: #${stats.serverTick} (Live 60Hz)`;
        serverPhysicsStats.style.color = "#4ade80";
      } else {
        serverPhysicsStats.textContent = `Off (Pos Echo)`;
        serverPhysicsStats.style.color = "#94a3b8";
      }
    }

    const dot = relayStatusPill?.querySelector(".status-dot");
    if (dot) {
      dot.className = `status-dot ${stats.status}`;
    }

    const mobileRelayStatus = document.getElementById("mobile-relay-status");
    const mobilePingDisplay = document.getElementById("mobile-ping-display");
    if (activeGameMode === "boomerang") {
      mobileRelayStatus?.classList.remove("hidden");
      if (mobilePingDisplay) {
        mobilePingDisplay.textContent = stats.status === "connected" ? `${Math.round(stats.lastRttMs)} ms` : stats.status;
      }
      const mobileDot = mobileRelayStatus?.querySelector(".status-dot");
      if (mobileDot) mobileDot.className = `status-dot ${stats.status}`;
    } else {
      mobileRelayStatus?.classList.add("hidden");
    }

    const pingText = stats.status === "connected" ? `${Math.round(stats.lastRttMs)} ms` : stats.status;
    if (relayPingDisplay) relayPingDisplay.textContent = pingText;
    if (rttCurrent) {
      rttCurrent.textContent = stats.status === "connected" ? `${Math.round(stats.lastRttMs)} ms` : "-- ms";
      if (stats.lastRttMs < 70) rttCurrent.style.color = "#22c55e";
      else if (stats.lastRttMs < 140) rttCurrent.style.color = "#f59e0b";
      else rttCurrent.style.color = "#ef4444";
    }

    // Update Persistent Top-Left Ping HUD if in boomerang mode
    if (activeGameMode === "boomerang") {
      if (persistentPingVal) {
        persistentPingVal.textContent = stats.status === "connected" ? `${Math.round(stats.lastRttMs)} ms` : stats.status;
        if (stats.lastRttMs < 70) persistentPingVal.style.color = "#22c55e";
        else if (stats.lastRttMs < 140) persistentPingVal.style.color = "#f59e0b";
        else persistentPingVal.style.color = "#ef4444";
      }
      persistentPingHud?.classList.remove("hidden");
    }

    if (rttSub) {
      rttSub.textContent = `min: ${Math.round(stats.minRttMs)} ms | max: ${Math.round(stats.maxRttMs)} ms | avg: ${Math.round(stats.avgRttMs)} ms`;
    }

    if (packetCounts) {
      let jitterText = "";
      if (stats.serverMode === "physics_sim") {
        const dilText = stats.serverClockSync ? ` (${stats.serverClockSync.dilationFactor.toFixed(3)}x)` : "";
        jitterText = ` | Jitter: ${stats.serverJitterDepth ?? 0}f${dilText}`;
      }
      packetCounts.textContent = `Sent: ${stats.packetsSent} | Echoed: ${stats.packetsReceived}${jitterText}`;
    }
  };

  const updateServerModeUi = () => {
    if (!relayToggleServerModeBtn) return;
    if (relayClient.serverMode === "physics_sim") {
      relayToggleServerModeBtn.textContent = "🤖 Sim: Physics";
      relayToggleServerModeBtn.className = "btn-server-mode-toggle active";
      relayToggleServerModeBtn.title = "Authoritative 60Hz Physics Simulation running over relay input stream";
    } else {
      relayToggleServerModeBtn.textContent = "📡 Sim: Pos Echo";
      relayToggleServerModeBtn.className = "btn-server-mode-toggle echo";
      relayToggleServerModeBtn.title = "Raw positional snapshot echo (no server physics simulation)";
    }
  };
  updateServerModeUi();

  relayToggleServerModeBtn?.addEventListener("click", () => {
    relayClient.serverMode = relayClient.serverMode === "physics_sim" ? "echo_snapshot" : "physics_sim";
    updateServerModeUi();
    if (relayClient.serverMode === "physics_sim") {
      relayClient.syncServerWorld(arena, gameLoop?.allCharacters || [character], gameLoop?.objects || objects);
    }
    relayClient.onStatsChange?.(relayClient.getStats());
  });

  const relayResyncWorldBtn = document.getElementById("relay-resync-world-btn");
  relayResyncWorldBtn?.addEventListener("click", () => {
    relayClient.syncServerWorld(arena, gameLoop?.allCharacters || [character], gameLoop?.objects || objects);
    if (relayResyncWorldBtn) {
      const orig = relayResyncWorldBtn.textContent;
      relayResyncWorldBtn.textContent = "✅ Synced";
      setTimeout(() => {
        relayResyncWorldBtn.textContent = orig;
      }, 1000);
    }
  });

  relayConnectBtn?.addEventListener("click", () => {
    if (relayClient.status === "connected") {
      relayClient.disconnect();
    } else {
      if (relayUrlInput) relayClient.url = relayUrlInput.value.trim();
      relayClient.connect();
    }
  });

  relayToggleGhostsBtn?.addEventListener("click", () => {
    relayClient.showGhostClones = !relayClient.showGhostClones;
    gameLoop.showGhostClones = relayClient.showGhostClones;
    if (relayClient.showGhostClones) {
      relayToggleGhostsBtn.textContent = "👻 Ghosts: ON";
      relayToggleGhostsBtn.className = "btn-ghost-toggle active";
    } else {
      relayToggleGhostsBtn.textContent = "👻 Ghosts: OFF";
      relayToggleGhostsBtn.className = "btn-ghost-toggle off";
    }
  });

  const relayToggleLerpBtn = document.getElementById("relay-toggle-lerp-btn") as HTMLButtonElement | null;
  const relayLerpRateInput = document.getElementById("relay-lerp-rate-input") as HTMLInputElement | null;

  // Restore saved lerp settings
  try {
    const savedLerp = localStorage.getItem("pcg_ghost_lerp");
    if (savedLerp !== null) {
      relayClient.lerpGhosts = savedLerp === "true";
    }
    const savedRate = localStorage.getItem("pcg_ghost_lerp_rate");
    if (savedRate !== null) {
      const parsed = parseFloat(savedRate);
      if (!isNaN(parsed) && parsed >= 0) {
        // Migration: If user previously had 2000%/s or old default 100%/s
        if (parsed >= 1000) {
          // 2000 %/s converted to ~33.3 %/frame
          relayClient.ghostLerpRatePercent = Math.round((parsed / 60) * 10) / 10;
        } else if (parsed === 100) {
          // Old default was 100 %/s which was 1.6 %/frame; modernize to 35%
          relayClient.ghostLerpRatePercent = 35.0;
        } else {
          relayClient.ghostLerpRatePercent = Math.min(100.0, parsed);
        }
      }
    } else {
      relayClient.ghostLerpRatePercent = 35.0;
    }
  } catch { }

  const updateLerpUi = () => {
    if (relayToggleLerpBtn) {
      if (relayClient.lerpGhosts) {
        relayToggleLerpBtn.textContent = "⚡ Lerp: ON";
        relayToggleLerpBtn.className = "btn-lerp-toggle active";
      } else {
        relayToggleLerpBtn.textContent = "⚡ Lerp: OFF";
        relayToggleLerpBtn.className = "btn-lerp-toggle off";
      }
    }
    if (relayLerpRateInput) {
      relayLerpRateInput.value = relayClient.ghostLerpRatePercent.toString();
    }
  };

  updateLerpUi();

  relayToggleLerpBtn?.addEventListener("click", () => {
    relayClient.lerpGhosts = !relayClient.lerpGhosts;
    updateLerpUi();
    try {
      localStorage.setItem("pcg_ghost_lerp", relayClient.lerpGhosts ? "true" : "false");
    } catch { }
  });

  const handleRateChange = () => {
    if (!relayLerpRateInput) return;
    const val = parseFloat(relayLerpRateInput.value);
    if (!isNaN(val) && val >= 0) {
      const clamped = Math.min(100.0, val);
      relayClient.ghostLerpRatePercent = clamped;
      try {
        localStorage.setItem("pcg_ghost_lerp_rate", clamped.toString());
      } catch { }
    }
  };

  relayLerpRateInput?.addEventListener("input", handleRateChange);
  relayLerpRateInput?.addEventListener("change", handleRateChange);

  // Setup Split Client Sims Toggle (Phase 9 side-by-side view)
  const relayToggleSplitSimsBtn = document.getElementById("relay-toggle-split-sims-btn") as HTMLButtonElement | null;
  const relayToggleSplitSimsBodyBtn = document.getElementById("relay-toggle-split-sims-body-btn") as HTMLButtonElement | null;

  try {
    const savedSplit = localStorage.getItem("pcg_split_client_sims");
    if (savedSplit !== null && gameLoop) {
      gameLoop.splitClientSimsEnabled = savedSplit === "true";
    }
  } catch { }

  const updateSplitSimsUi = () => {
    const enabled = gameLoop?.splitClientSimsEnabled ?? false;
    const btns = [relayToggleSplitSimsBtn, relayToggleSplitSimsBodyBtn];
    for (const b of btns) {
      if (!b) continue;
      if (enabled) {
        b.textContent = "👥 Split Sims: ON";
        b.className = "btn-split-toggle active";
        b.title = "Separate client prediction sims & side-by-side split screen active (requires 2+ players in multiplayer)";
      } else {
        b.textContent = "👥 Split Sims: OFF";
        b.className = "btn-split-toggle off";
        b.title = "Run separate client prediction sims for each local player and split canvas side-by-side (requires 2+ players)";
      }
    }
  };
  updateSplitSimsUi();

  const handleToggleSplitSims = () => {
    if (!gameLoop) return;
    gameLoop.splitClientSimsEnabled = !gameLoop.splitClientSimsEnabled;
    updateSplitSimsUi();
    try {
      localStorage.setItem("pcg_split_client_sims", gameLoop.splitClientSimsEnabled ? "true" : "false");
    } catch { }
  };

  relayToggleSplitSimsBtn?.addEventListener("click", handleToggleSplitSims);
  relayToggleSplitSimsBodyBtn?.addEventListener("click", handleToggleSplitSims);

  relayUrlInput?.addEventListener("change", () => {
    relayClient.url = relayUrlInput.value.trim();
    if (relayClient.status === "connected") {
      relayClient.connect();
    }
  });

  btnPresetPostman?.addEventListener("click", () => {
    const url = "wss://ws.postman-echo.com/raw";
    if (relayUrlInput) relayUrlInput.value = url;
    relayClient.url = url;
    relayClient.connect();
  });

  btnPresetOrg?.addEventListener("click", () => {
    const url = "wss://echo.websocket.org";
    if (relayUrlInput) relayUrlInput.value = url;
    relayClient.url = url;
    relayClient.connect();
  });

  rate30Btn?.addEventListener("click", () => {
    relayClient.sendRateHz = 30;
    rate30Btn.classList.add("active");
    rate60Btn?.classList.remove("active");
  });

  rate60Btn?.addEventListener("click", () => {
    relayClient.sendRateHz = 60;
    rate60Btn.classList.add("active");
    rate30Btn?.classList.remove("active");
  });

  // 8. Setup Inspector Sidebar Toggle & Auto-Responsive Layout
  // Default to open on desktop/laptop (>= 950px), or restore saved user preference
  let startSidebarOpen = true;
  const isMobileOrTouch = window.matchMedia("(pointer: coarse)").matches;
  try {
    const saved = localStorage.getItem("pcg_sidebar_open");
    if (isMobileOrTouch) {
      startSidebarOpen = false;
    } else if (saved !== null) {
      startSidebarOpen = saved === "true";
    } else if (window.innerWidth < 950) {
      startSidebarOpen = false;
    }
  } catch {
    startSidebarOpen = !isMobileOrTouch && window.innerWidth >= 950;
  }
  setSidebarOpen(bootGameMode === "online" ? false : startSidebarOpen);

  toggleSidebarBtn?.addEventListener("click", () => {
    if (activeGameMode === "online") return;
    const isCollapsed = devContainer.classList.contains("collapsed");
    setSidebarOpen(isCollapsed);
  });

  quickSidebarTab?.addEventListener("click", () => {
    if (activeGameMode === "online") return;
    setSidebarOpen(true);
  });

  devContainer.addEventListener("click", (e) => {
    const target = e.target as HTMLElement | null;
    if (target && target.closest("#btn-close-dev-panel")) {
      setSidebarOpen(false);
    }
    if (target && target.closest("#btn-dev-mobile-mode")) {
      setDevMobilePreview(!isDevMobilePreview);
    }
    if (target && target.closest("#btn-dev-view-settings")) {
      const isOpen = !viewSettingsPanel?.classList.contains("hidden");
      setViewSettingsOpen(!isOpen);
    }
  });

  // 8b. Setup View Settings Floating Panel & Vertical Visuals Mode
  HeaderAudioControls.init();
  const toggleViewSettingsBtn = document.getElementById("toggle-view-settings-btn");
  const viewSettingsPanel = document.getElementById("view-settings-panel");
  const btnCloseViewSettings = document.getElementById("btn-close-view-settings");
  const visualOptionBtns = document.querySelectorAll<HTMLButtonElement>(".visual-option-btn");
  const mobileVisualBtns = document.querySelectorAll<HTMLButtonElement>(".mobile-visual-btn");

  const setViewSettingsOpen = (open: boolean) => {
    if (!viewSettingsPanel) return;
    if (open) {
      viewSettingsPanel.classList.remove("hidden");
      toggleViewSettingsBtn?.classList.add("active");
    } else {
      viewSettingsPanel.classList.add("hidden");
      toggleViewSettingsBtn?.classList.remove("active");
    }
  };

  toggleViewSettingsBtn?.addEventListener("click", () => {
    const isOpen = !viewSettingsPanel?.classList.contains("hidden");
    setViewSettingsOpen(!isOpen);
  });

  const openControlsBuilder = () => {
    const targetChar =
      gameLoop?.primaryCharacter ||
      gameLoop?.players.get("keyboard")?.character ||
      (devPanel.selectedEntity instanceof Character ? devPanel.selectedEntity : null) ||
      character;
    if (targetChar) {
      ControlsInspector.openModal(devPanel, targetChar);
    }
  };
  document.getElementById("btn-open-controls-builder")?.addEventListener("click", openControlsBuilder);
  document.getElementById("mobile-btn-controls-builder")?.addEventListener("click", () => {
    document.getElementById("mobile-expanded-menu")?.classList.add("hidden");
    openControlsBuilder();
  });

  btnCloseViewSettings?.addEventListener("click", () => {
    setViewSettingsOpen(false);
  });

  // Apply saved or default view settings (worldConfig.viewSettings provides shared/pushed defaults;
  // localStorage preserves local tweaks until a newer worldConfig.viewSettings snapshot is pushed)
  const validModes: VerticalVisualMode[] = ["bigger", "hover", "both"];
  const cfgView = worldConfig.viewSettings;
  const cfgViewSig = cfgView ? JSON.stringify(cfgView) : "";
  let useConfigViewDefaults = false;
  try {
    if (cfgViewSig && localStorage.getItem("pcg_view_settings_world_sig") !== cfgViewSig) {
      useConfigViewDefaults = true;
      localStorage.setItem("pcg_view_settings_world_sig", cfgViewSig);
    }
  } catch {
    // Ignore localStorage errors
  }

  let savedMode: VerticalVisualMode =
    cfgView?.verticalVisuals && validModes.includes(cfgView.verticalVisuals)
      ? cfgView.verticalVisuals
      : "hover";
  try {
    if (!useConfigViewDefaults) {
      if (localStorage.getItem("pcg_view_default_ortho_v1") !== "true") {
        localStorage.setItem("pcg_vertical_visuals", savedMode);
        localStorage.setItem("pcg_view_default_ortho_v1", "true");
      }
      const stored = localStorage.getItem("pcg_vertical_visuals") as VerticalVisualMode;
      if (stored && validModes.includes(stored)) {
        savedMode = stored;
      }
    }
  } catch {
    // Ignore localStorage errors
  }

  const applyVisualMode = (mode: VerticalVisualMode) => {
    renderer.setVerticalVisualMode(mode);
    try {
      localStorage.setItem("pcg_vertical_visuals", mode);
    } catch {
      // Ignore localStorage errors
    }
    visualOptionBtns.forEach((btn) => {
      if (btn.getAttribute("data-mode") === mode) {
        btn.classList.add("active");
      } else {
        btn.classList.remove("active");
      }
    });
    mobileVisualBtns.forEach((btn) => {
      if (btn.getAttribute("data-visual-mode") === mode) {
        btn.classList.add("active");
      } else {
        btn.classList.remove("active");
      }
    });
  };

  applyVisualMode(savedMode);

  visualOptionBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      const mode = btn.getAttribute("data-mode") as VerticalVisualMode;
      if (mode && validModes.includes(mode)) {
        applyVisualMode(mode);
      }
    });
  });

  mobileVisualBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      const mode = btn.getAttribute("data-visual-mode") as VerticalVisualMode;
      if (mode && validModes.includes(mode)) {
        applyVisualMode(mode);
      }
    });
  });

  // Visual Wall Height & Isometric Depth Slider (0.0 to 1.0)
  const slideVisualWallHeight = document.getElementById("slide-visual-wall-height") as HTMLInputElement | null;
  const valVisualWallHeight = document.getElementById("val-visual-wall-height");
  const mobileSlideWallHeight = document.getElementById("mobile-slide-wall-height") as HTMLInputElement | null;
  const mobileValWallHeight = document.getElementById("mobile-val-wall-height");

  let savedVisualWallHeight =
    typeof cfgView?.visualAltitudeScale === "number" && cfgView.visualAltitudeScale >= 0 && cfgView.visualAltitudeScale <= 1.0
      ? cfgView.visualAltitudeScale
      : 0.5;
  try {
    if (!useConfigViewDefaults) {
      const storedH = localStorage.getItem("pcg_visual_wall_height");
      if (storedH !== null) {
        const parsedH = parseFloat(storedH);
        // If user had old default 1.0, update to new default 0.5; if custom, respect it
        if (!isNaN(parsedH) && parsedH >= 0 && parsedH <= 1.0 && parsedH !== 1.0) {
          savedVisualWallHeight = parsedH;
        } else if (parsedH === 1.0) {
          savedVisualWallHeight = 0.5;
        }
      }
    }
  } catch {
    // Ignore localStorage error
  }

  const applyVisualWallHeight = (scale: number) => {
    renderer.setVisualAltitudeScale(scale);
    if (slideVisualWallHeight) slideVisualWallHeight.value = scale.toFixed(2);
    if (valVisualWallHeight) valVisualWallHeight.textContent = scale.toFixed(2);
    if (mobileSlideWallHeight) mobileSlideWallHeight.value = scale.toFixed(2);
    if (mobileValWallHeight) mobileValWallHeight.textContent = scale.toFixed(2);
    try {
      localStorage.setItem("pcg_visual_wall_height", scale.toString());
    } catch {
      // Ignore localStorage error
    }
  };

  applyVisualWallHeight(savedVisualWallHeight);

  slideVisualWallHeight?.addEventListener("input", () => {
    const val = parseFloat(slideVisualWallHeight.value);
    if (!isNaN(val)) {
      applyVisualWallHeight(val);
    }
  });

  mobileSlideWallHeight?.addEventListener("input", () => {
    const val = parseFloat(mobileSlideWallHeight.value);
    if (!isNaN(val)) {
      applyVisualWallHeight(val);
    }
  });

  // Camera Velocity Look-Ahead Toggle, Strength & Lerp Speed Sliders
  const chkCameraLookAhead = document.getElementById("chk-camera-lookahead") as HTMLInputElement | null;
  const slideCameraLookAhead = document.getElementById("slide-camera-lookahead") as HTMLInputElement | null;
  const valCameraLookAhead = document.getElementById("val-camera-lookahead");
  const slideCameraLookAheadLerp = document.getElementById("slide-camera-lookahead-lerp") as HTMLInputElement | null;
  const valCameraLookAheadLerp = document.getElementById("val-camera-lookahead-lerp");
  const cameraLookAheadSliderRow = document.getElementById("camera-lookahead-slider-row");
  const mobileChkCameraLookAhead = document.getElementById("mobile-chk-camera-lookahead") as HTMLInputElement | null;
  const mobileSlideCameraLookAhead = document.getElementById("mobile-slide-camera-lookahead") as HTMLInputElement | null;
  const mobileValCameraLookAhead = document.getElementById("mobile-val-camera-lookahead");
  const mobileSlideCameraLookAheadLerp = document.getElementById("mobile-slide-camera-lookahead-lerp") as HTMLInputElement | null;
  const mobileValCameraLookAheadLerp = document.getElementById("mobile-val-camera-lookahead-lerp");

  let savedLookAheadEnabled =
    typeof cfgView?.cameraLookAheadEnabled === "boolean" ? cfgView.cameraLookAheadEnabled : true;
  let savedLookAheadStrength =
    typeof cfgView?.cameraLookAheadStrength === "number" && cfgView.cameraLookAheadStrength >= 0 && cfgView.cameraLookAheadStrength <= 1.0
      ? cfgView.cameraLookAheadStrength
      : 0.5;
  let savedLookAheadLerp =
    typeof cfgView?.cameraLookAheadLerpSpeed === "number" && cfgView.cameraLookAheadLerpSpeed >= 0.01 && cfgView.cameraLookAheadLerpSpeed <= 1.0
      ? cfgView.cameraLookAheadLerpSpeed
      : 0.14;
  try {
    if (!useConfigViewDefaults) {
      const storedEnabled = localStorage.getItem("pcg_camera_lookahead_enabled");
      if (storedEnabled !== null) {
        savedLookAheadEnabled = storedEnabled === "true";
      }
      const storedStrength = localStorage.getItem("pcg_camera_lookahead_strength");
      if (storedStrength !== null) {
        const parsedS = parseFloat(storedStrength);
        if (!isNaN(parsedS) && parsedS >= 0 && parsedS <= 1.0) {
          savedLookAheadStrength = parsedS;
        }
      }
      const storedLerp = localStorage.getItem("pcg_camera_lookahead_lerp");
      if (storedLerp !== null) {
        const parsedL = parseFloat(storedLerp);
        if (!isNaN(parsedL) && parsedL >= 0.01 && parsedL <= 1.0) {
          savedLookAheadLerp = parsedL;
        }
      }
    }
  } catch {
    // Ignore localStorage error
  }

  const applyCameraLookAhead = (enabled: boolean, strength: number, lerpSpeed?: number) => {
    const clampedStrength = Math.max(0.05, Math.min(1.0, strength));
    const clampedLerp = Math.max(0.02, Math.min(1.0, lerpSpeed ?? renderer.viewSettings.cameraLookAheadLerpSpeed));
    renderer.setCameraLookAhead(enabled, clampedStrength, clampedLerp);
    const labelText = enabled ? `${Math.round(clampedStrength * 100)}%` : "OFF";
    const lerpLabel = `${Math.round(clampedLerp * 100)}%`;
    if (chkCameraLookAhead) chkCameraLookAhead.checked = enabled;
    if (slideCameraLookAhead) {
      slideCameraLookAhead.value = clampedStrength.toFixed(2);
      slideCameraLookAhead.disabled = !enabled;
    }
    if (slideCameraLookAheadLerp) {
      slideCameraLookAheadLerp.value = clampedLerp.toFixed(2);
      slideCameraLookAheadLerp.disabled = !enabled;
    }
    if (cameraLookAheadSliderRow) {
      cameraLookAheadSliderRow.style.opacity = enabled ? "1" : "0.45";
    }
    if (valCameraLookAhead) valCameraLookAhead.textContent = labelText;
    if (valCameraLookAheadLerp) valCameraLookAheadLerp.textContent = lerpLabel;

    if (mobileChkCameraLookAhead) mobileChkCameraLookAhead.checked = enabled;
    if (mobileSlideCameraLookAhead) {
      mobileSlideCameraLookAhead.value = clampedStrength.toFixed(2);
      mobileSlideCameraLookAhead.disabled = !enabled;
    }
    if (mobileSlideCameraLookAheadLerp) {
      mobileSlideCameraLookAheadLerp.value = clampedLerp.toFixed(2);
      mobileSlideCameraLookAheadLerp.disabled = !enabled;
    }
    if (mobileValCameraLookAhead) mobileValCameraLookAhead.textContent = labelText;
    if (mobileValCameraLookAheadLerp) mobileValCameraLookAheadLerp.textContent = lerpLabel;

    try {
      localStorage.setItem("pcg_camera_lookahead_enabled", String(enabled));
      localStorage.setItem("pcg_camera_lookahead_strength", clampedStrength.toString());
      localStorage.setItem("pcg_camera_lookahead_lerp", clampedLerp.toString());
    } catch {
      // Ignore localStorage error
    }
  };

  applyCameraLookAhead(savedLookAheadEnabled, savedLookAheadStrength, savedLookAheadLerp);

  chkCameraLookAhead?.addEventListener("change", () => {
    const curStrength = slideCameraLookAhead ? parseFloat(slideCameraLookAhead.value) : renderer.viewSettings.cameraLookAheadStrength;
    const curLerp = slideCameraLookAheadLerp ? parseFloat(slideCameraLookAheadLerp.value) : renderer.viewSettings.cameraLookAheadLerpSpeed;
    applyCameraLookAhead(chkCameraLookAhead.checked, isNaN(curStrength) ? 0.5 : curStrength, isNaN(curLerp) ? 0.14 : curLerp);
  });

  slideCameraLookAhead?.addEventListener("input", () => {
    const val = parseFloat(slideCameraLookAhead.value);
    if (!isNaN(val)) {
      applyCameraLookAhead(chkCameraLookAhead ? chkCameraLookAhead.checked : true, val);
    }
  });

  slideCameraLookAheadLerp?.addEventListener("input", () => {
    const val = parseFloat(slideCameraLookAheadLerp.value);
    if (!isNaN(val)) {
      const curStrength = slideCameraLookAhead ? parseFloat(slideCameraLookAhead.value) : renderer.viewSettings.cameraLookAheadStrength;
      applyCameraLookAhead(chkCameraLookAhead ? chkCameraLookAhead.checked : true, isNaN(curStrength) ? 0.5 : curStrength, val);
    }
  });

  mobileChkCameraLookAhead?.addEventListener("change", () => {
    const curStrength = mobileSlideCameraLookAhead ? parseFloat(mobileSlideCameraLookAhead.value) : renderer.viewSettings.cameraLookAheadStrength;
    const curLerp = mobileSlideCameraLookAheadLerp ? parseFloat(mobileSlideCameraLookAheadLerp.value) : renderer.viewSettings.cameraLookAheadLerpSpeed;
    applyCameraLookAhead(mobileChkCameraLookAhead.checked, isNaN(curStrength) ? 0.5 : curStrength, isNaN(curLerp) ? 0.14 : curLerp);
  });

  mobileSlideCameraLookAhead?.addEventListener("input", () => {
    const val = parseFloat(mobileSlideCameraLookAhead.value);
    if (!isNaN(val)) {
      applyCameraLookAhead(mobileChkCameraLookAhead ? mobileChkCameraLookAhead.checked : true, val);
    }
  });

  mobileSlideCameraLookAheadLerp?.addEventListener("input", () => {
    const val = parseFloat(mobileSlideCameraLookAheadLerp.value);
    if (!isNaN(val)) {
      const curStrength = mobileSlideCameraLookAhead ? parseFloat(mobileSlideCameraLookAhead.value) : renderer.viewSettings.cameraLookAheadStrength;
      applyCameraLookAhead(mobileChkCameraLookAhead ? mobileChkCameraLookAhead.checked : true, isNaN(curStrength) ? 0.5 : curStrength, val);
    }
  });

  // HUD Opacity Slider (Default 70%, scoped exclusively to status screen HUD stat bars)
  const slideHudOpacity = (document.getElementById("slide-hud-opacity") || document.getElementById("slide-ui-opacity")) as HTMLInputElement | null;
  const valHudOpacity = document.getElementById("val-hud-opacity") || document.getElementById("val-ui-opacity");

  const applyHudOpacity = (opacity: number) => {
    const clamped = Math.max(0.1, Math.min(1.0, opacity));
    document.documentElement.style.setProperty("--hud-opacity", clamped.toString());
    document.documentElement.style.setProperty("--hud-opacity-pct", `${Math.round(clamped * 100)}%`);
    // Ensure all other menus, sidebars, and dialogs remain fully opaque (1.0)
    document.documentElement.style.setProperty("--ui-opacity", "1.0");
    document.documentElement.style.setProperty("--ui-opacity-pct", "100%");
    if (slideHudOpacity) slideHudOpacity.value = clamped.toFixed(2);
    if (valHudOpacity) valHudOpacity.textContent = `${Math.round(clamped * 100)}%`;
    try {
      localStorage.setItem("pcg_hud_opacity", clamped.toString());
    } catch {
      // Ignore localStorage error
    }
  };

  let savedHudOpacity =
    typeof cfgView?.hudOpacity === "number" && cfgView.hudOpacity >= 0.1 && cfgView.hudOpacity <= 1.0
      ? cfgView.hudOpacity
      : 0.70;
  let currentHudOpacity = savedHudOpacity;
  try {
    if (!useConfigViewDefaults) {
      const storedO = localStorage.getItem("pcg_hud_opacity") || localStorage.getItem("pcg_ui_opacity");
      if (storedO !== null) {
        const parsedO = parseFloat(storedO);
        if (!isNaN(parsedO) && parsedO >= 0.1 && parsedO <= 1.0) {
          savedHudOpacity = parsedO;
        }
      }
    }
  } catch {
    // Ignore localStorage error
  }

  const applyHudOpacityWithState = (opacity: number) => {
    currentHudOpacity = Math.max(0.1, Math.min(1.0, opacity));
    renderer.viewSettings.hudOpacity = currentHudOpacity;
    applyHudOpacity(currentHudOpacity);
  };

  applyHudOpacityWithState(savedHudOpacity);

  slideHudOpacity?.addEventListener("input", () => {
    const val = parseFloat(slideHudOpacity.value);
    if (!isNaN(val)) {
      applyHudOpacityWithState(val);
    }
  });

  // Separate Performance & Heat Controls (Defaults: 60 FPS and 100% resolution)
  const fpsCapBtns = document.querySelectorAll<HTMLButtonElement>(".fps-cap-btn");
  const mobileFpsCapBtns = document.querySelectorAll<HTMLButtonElement>(".mobile-fps-cap-btn");
  const valFpsCap = document.getElementById("val-fps-cap");
  const mobileValFpsCap = document.getElementById("mobile-val-fps-cap");

  const resScaleBtns = document.querySelectorAll<HTMLButtonElement>(".res-scale-btn");
  const mobileResScaleBtns = document.querySelectorAll<HTMLButtonElement>(".mobile-res-scale-btn");
  const valResScale = document.getElementById("val-res-scale");
  const mobileValResScale = document.getElementById("mobile-val-res-scale");

  const applyRenderFpsCap = (fps: number) => {
    const chosen = validFpsCaps.includes(fps) ? fps : 60;
    currentRenderFpsCap = chosen;
    gameLoop?.setRenderFpsCap(chosen);
    fpsCapBtns.forEach((btn) => btn.classList.toggle("active", Number(btn.dataset.fps) === chosen));
    mobileFpsCapBtns.forEach((btn) => btn.classList.toggle("active", Number(btn.dataset.fps) === chosen));
    const label = `${chosen} FPS`;
    if (valFpsCap) valFpsCap.textContent = label;
    if (mobileValFpsCap) mobileValFpsCap.textContent = label;
    try {
      localStorage.setItem("pcg_render_fps_cap", String(chosen));
    } catch { }
  };

  const applyResolutionScale = (scaleVal: number) => {
    const chosen = validResScales.includes(scaleVal) ? scaleVal : 1.0;
    currentResolutionScale = chosen;
    fitCanvas();
    resScaleBtns.forEach((btn) => btn.classList.toggle("active", Number(btn.dataset.resScale) === chosen));
    mobileResScaleBtns.forEach((btn) => btn.classList.toggle("active", Number(btn.dataset.resScale) === chosen));
    const label = `${Math.round(chosen * 100)}%`;
    if (valResScale) valResScale.textContent = label;
    if (mobileValResScale) mobileValResScale.textContent = label;
    try {
      localStorage.setItem("pcg_render_res_scale", String(chosen));
    } catch { }
  };

  applyRenderFpsCap(currentRenderFpsCap);
  applyResolutionScale(currentResolutionScale);

  fpsCapBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      const fps = Number(btn.dataset.fps);
      if (!isNaN(fps)) applyRenderFpsCap(fps);
    });
  });
  mobileFpsCapBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      const fps = Number(btn.dataset.fps);
      if (!isNaN(fps)) applyRenderFpsCap(fps);
    });
  });
  resScaleBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      const scaleVal = Number(btn.dataset.resScale);
      if (!isNaN(scaleVal)) applyResolutionScale(scaleVal);
    });
  });
  mobileResScaleBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      const scaleVal = Number(btn.dataset.resScale);
      if (!isNaN(scaleVal)) applyResolutionScale(scaleVal);
    });
  });

  // Listen for worldConfig hot-reload / reset view settings updates
  window.addEventListener("pcg-apply-view-settings", (e: Event) => {
    const vs = (e as CustomEvent).detail;
    if (!vs || typeof vs !== "object") return;
    if (vs.verticalVisuals && validModes.includes(vs.verticalVisuals)) {
      applyVisualMode(vs.verticalVisuals);
    }
    if (typeof vs.visualAltitudeScale === "number") {
      applyVisualWallHeight(vs.visualAltitudeScale);
    }
    if (
      typeof vs.cameraLookAheadEnabled === "boolean" ||
      typeof vs.cameraLookAheadStrength === "number" ||
      typeof vs.cameraLookAheadLerpSpeed === "number"
    ) {
      applyCameraLookAhead(
        typeof vs.cameraLookAheadEnabled === "boolean" ? vs.cameraLookAheadEnabled : renderer.viewSettings.cameraLookAheadEnabled,
        typeof vs.cameraLookAheadStrength === "number" ? vs.cameraLookAheadStrength : renderer.viewSettings.cameraLookAheadStrength,
        typeof vs.cameraLookAheadLerpSpeed === "number" ? vs.cameraLookAheadLerpSpeed : renderer.viewSettings.cameraLookAheadLerpSpeed
      );
    }
    if (typeof vs.hudOpacity === "number") {
      applyHudOpacityWithState(vs.hudOpacity);
    }
    try {
      localStorage.setItem("pcg_view_settings_world_sig", JSON.stringify(vs));
    } catch { }
  });

  // Save View Settings into worldConfig.json so they can be pushed via DevPanel "Push Data"
  const btnSaveViewSettings = document.getElementById("btn-save-view-settings") as HTMLButtonElement | null;
  const viewSettingsSaveStatus = document.getElementById("view-settings-save-status");
  btnSaveViewSettings?.addEventListener("click", async () => {
    const payload = {
      verticalVisuals: renderer.viewSettings.verticalVisuals,
      visualAltitudeScale: renderer.viewSettings.visualAltitudeScale,
      cameraLookAheadEnabled: renderer.viewSettings.cameraLookAheadEnabled,
      cameraLookAheadStrength: renderer.viewSettings.cameraLookAheadStrength,
      cameraLookAheadLerpSpeed: renderer.viewSettings.cameraLookAheadLerpSpeed,
      hudOpacity: currentHudOpacity,
    };
    if (btnSaveViewSettings) btnSaveViewSettings.disabled = true;
    if (viewSettingsSaveStatus) {
      viewSettingsSaveStatus.textContent = "Saving...";
      viewSettingsSaveStatus.style.color = "#94a3b8";
    }
    const { DevConfigPersistence } = await import("./ui/devpanel/DevConfigPersistence.js");
    const result = await DevConfigPersistence.persistViewSettingsDelta(devPanel, payload);
    if (btnSaveViewSettings) btnSaveViewSettings.disabled = false;
    if (result.ok) {
      try {
        localStorage.setItem("pcg_view_settings_world_sig", JSON.stringify(payload));
      } catch { }
      if (viewSettingsSaveStatus) {
        viewSettingsSaveStatus.textContent = "✅ Saved! Ready to Push Data";
        viewSettingsSaveStatus.style.color = "#4ade80";
      }
    } else if (viewSettingsSaveStatus) {
      viewSettingsSaveStatus.textContent = `❌ ${result.error || "Save failed"}`;
      viewSettingsSaveStatus.style.color = "#f87171";
    }
  });

  // View Settings remains open while testing gameplay modes; close via '✕', 'V', 'Esc', or toggle button

  // Phone Connect Modal Logic
  const btnPhoneConnect = document.getElementById("btn-phone-connect");
  const phoneModal = document.getElementById("phone-modal");
  const btnClosePhoneModal = document.getElementById("btn-close-phone-modal");
  const qrCanvas = document.getElementById("qr-canvas") as HTMLCanvasElement | null;
  const phoneUrlInput = document.getElementById("phone-url-input") as HTMLInputElement | null;
  const btnCopyPhoneUrl = document.getElementById("btn-copy-phone-url");
  const phoneModalTip = document.getElementById("phone-modal-tip");

  const setPhoneModalOpen = async (open: boolean) => {
    if (!phoneModal) return;
    if (open) {
      phoneModal.classList.remove("hidden");
      btnPhoneConnect?.classList.add("active");
      setViewSettingsOpen(false);

      // Persistent worldwide URL requested by user - NEVER display any random link
      const persistentUrl = buildUrlWithGameMode("https://pcg-arena-teal.loca.lt", activeGameMode);

      try {
        const res = await fetch("/tunnel.json?" + Date.now());
        if (res.ok) {
          const data = await res.json();
          if (data.active) {
            if (phoneModalTip) {
              phoneModalTip.innerHTML = `<span>🟢 <b>Live Worldwide Tunnel Active!</b> Open <code>${persistentUrl}</code> from anywhere in the country.</span>`;
            }
          } else {
            if (phoneModalTip) {
              phoneModalTip.innerHTML = `<span>🌐 <b>Permanent Link:</b> <code>${persistentUrl}</code><br/>💡 Toggle <b>Public</b> in the app header or run <code>npm run share</code> to activate.</span>`;
            }
          }
        }
      } catch {
        // Keep persistentUrl
      }

      if (phoneUrlInput) {
        phoneUrlInput.value = persistentUrl;
      }

      if (qrCanvas) {
        QRCode.toCanvas(qrCanvas, persistentUrl, {
          width: 180,
          margin: 1,
          color: {
            dark: "#0f172a",
            light: "#ffffff",
          },
        }).catch((err) => console.error("QR render error:", err));
      }
    } else {
      phoneModal.classList.add("hidden");
      btnPhoneConnect?.classList.remove("active");
    }
  };

  // Full Controls & Mechanics Modal Logic
  const btnControlsGuide = document.getElementById("btn-controls-guide");
  const controlsModal = document.getElementById("controls-modal");
  const btnCloseControlsModal = document.getElementById("btn-close-controls-modal");

  const renderControlsModalContent = () => {
    const targetChar = energyHud.getTargetCharacter() || gameLoop?.character || character;
    const subtitleEl = document.getElementById("controls-modal-creature-subtitle");
    const kbmRowsEl = document.getElementById("controls-modal-kbm-rows");
    const padRowsEl = document.getElementById("controls-modal-gamepad-rows");
    if (subtitleEl && targetChar) {
      const cName = targetChar.name && targetChar.name.trim() ? targetChar.name.trim() : "Active Character";
      subtitleEl.textContent = `Showing active bindings for ${cName}`;
    }
    if (kbmRowsEl && targetChar) {
      kbmRowsEl.innerHTML = renderLegendItemsHtml(
        buildDynamicControlLegend(targetChar, "keyboardMouse"),
        "modal"
      );
    }
    if (padRowsEl && targetChar) {
      padRowsEl.innerHTML = renderLegendItemsHtml(
        buildDynamicControlLegend(targetChar, "gamepad"),
        "modal"
      );
    }
  };

  subscribeControlSchemaRevision(() => {
    if (controlsModal && !controlsModal.classList.contains("hidden")) {
      renderControlsModalContent();
    }
  });

  const setControlsModalOpen = (open: boolean) => {
    if (!controlsModal) return;
    if (open) {
      renderControlsModalContent();
      controlsModal.classList.remove("hidden");
      btnControlsGuide?.classList.add("active");
    } else {
      controlsModal.classList.add("hidden");
      btnControlsGuide?.classList.remove("active");
    }
  };

  btnControlsGuide?.addEventListener("click", () => {
    togglePrimaryControlMap();
  });

  const mobileBtnControlMap = document.getElementById("mobile-btn-control-map");
  mobileBtnControlMap?.addEventListener("click", () => {
    setMobileMenuOpen(false);
    togglePrimaryControlMap();
  });

  btnCloseControlsModal?.addEventListener("click", () => {
    setControlsModalOpen(false);
  });

  controlsModal?.addEventListener("click", (e) => {
    if (e.target === controlsModal) {
      setControlsModalOpen(false);
    }
  });

  // Public Worldwide Link Widget Handlers
  const persistentWorldwideUrl = "https://pcg-arena-teal.loca.lt";
  const btnPublicUrlDisplay = document.getElementById("btn-public-url-display") as HTMLButtonElement | null;
  const btnCopyPublicUrl = document.getElementById("btn-copy-public-url") as HTMLButtonElement | null;
  const publicStatusDot = document.getElementById("public-status-dot");
  const btnCopyRoomUrl = document.getElementById("btn-copy-room-url");

  const copyPublicLink = async (triggerBtn?: HTMLElement | null, explicitMode?: GameModeType) => {
    try {
      const shareUrl = buildUrlWithGameMode(persistentWorldwideUrl, explicitMode ?? activeGameMode);
      await navigator.clipboard.writeText(shareUrl);
      if (btnPublicUrlDisplay) {
        const originalText = btnPublicUrlDisplay.textContent;
        btnPublicUrlDisplay.textContent = "✅ Copied!";
        btnPublicUrlDisplay.classList.add("copied");
        setTimeout(() => {
          btnPublicUrlDisplay.textContent = originalText;
          btnPublicUrlDisplay.classList.remove("copied");
        }, 1500);
      }
      if (btnCopyPublicUrl) {
        btnCopyPublicUrl.textContent = "✅ Copied!";
        btnCopyPublicUrl.classList.add("copied");
        setTimeout(() => {
          btnCopyPublicUrl.textContent = "📋 Copy";
          btnCopyPublicUrl.classList.remove("copied");
        }, 1500);
      }
      if (triggerBtn && triggerBtn !== btnCopyPublicUrl && triggerBtn !== btnPublicUrlDisplay) {
        triggerBtn.textContent = "✅ Copied!";
        setTimeout(() => {
          triggerBtn.textContent = "📋 Copy";
        }, 1500);
      }
    } catch {
      // Fallback
    }
  };

  btnPublicUrlDisplay?.addEventListener("click", () => copyPublicLink());
  btnCopyPublicUrl?.addEventListener("click", () => copyPublicLink());
  btnCopyRoomUrl?.addEventListener("click", () => copyPublicLink(btnCopyRoomUrl, "boomerang"));

  // Periodic Tunnel Status Checker
  const checkTunnelStatus = async () => {
    try {
      const res = await fetch("/tunnel.json?" + Date.now());
      if (res.ok) {
        const data = await res.json();
        if (publicStatusDot) {
          if (data.active) {
            publicStatusDot.className = "status-dot";
            publicStatusDot.setAttribute("title", "Public tunnel is online & accessible nationwide");
          } else {
            publicStatusDot.className = "status-dot connecting";
            publicStatusDot.setAttribute("title", "Public tunnel is in standby");
          }
        }
        const mobilePublicDot = document.getElementById("mobile-public-dot");
        if (mobilePublicDot) {
          mobilePublicDot.className = data.active ? "status-dot" : "status-dot connecting";
        }
      }
    } catch {
      // Offline / error
    }
  };

  checkTunnelStatus();
  setInterval(checkTunnelStatus, 4000);

  btnPhoneConnect?.addEventListener("click", () => {
    const isOpen = !phoneModal?.classList.contains("hidden");
    setPhoneModalOpen(!isOpen);
  });

  btnClosePhoneModal?.addEventListener("click", () => {
    setPhoneModalOpen(false);
  });

  btnCopyPhoneUrl?.addEventListener("click", async () => {
    if (phoneUrlInput?.value) {
      await navigator.clipboard.writeText(phoneUrlInput.value);
      btnCopyPhoneUrl.textContent = "Copied!";
      setTimeout(() => {
        btnCopyPhoneUrl.textContent = "Copy";
      }, 1500);
    }
  });

  // Close Phone Modal if clicking outside
  document.addEventListener("pointerdown", (e) => {
    const target = e.target as HTMLElement | null;
    if (
      phoneModal &&
      !phoneModal.classList.contains("hidden") &&
      target &&
      !phoneModal.contains(target) &&
      !btnPhoneConnect?.contains(target)
    ) {
      setPhoneModalOpen(false);
    }
  });

  window.addEventListener("keydown", (e) => {
    if (
      (e.code === "Backquote" || (e.code === "KeyI" && !e.ctrlKey && !e.metaKey && !e.altKey)) &&
      !(e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement)
    ) {
      if (activeGameMode === "online") return;
      const isCollapsed = devContainer.classList.contains("collapsed");
      setSidebarOpen(isCollapsed);
    }

    if (
      e.code === "KeyV" &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      !(e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement)
    ) {
      const isOpen = !viewSettingsPanel?.classList.contains("hidden");
      setViewSettingsOpen(!isOpen);
    }

    if (e.code === "F11") {
      e.preventDefault();
      toggleFullscreen();
    }

    if (
      e.code === "KeyM" &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      !(e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement)
    ) {
      if (e.shiftKey && activeGameMode === "boomerang") {
        if (relayHud?.classList.contains("hidden")) {
          toggleRelayHudVisibility(true);
        } else if (!relayHudCard?.classList.contains("collapsed")) {
          toggleRelayHudMinimize(true);
        } else {
          toggleRelayHudVisibility(false);
        }
      } else if (!e.shiftKey) {
        radarSettingsStore.cycleModeForPlayer("primary");
      }
    }

    if (
      e.code === "KeyO" &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      !(e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement)
    ) {
      if (activeGameMode === "online") {
        if (onlineHud?.classList.contains("hidden")) {
          toggleOnlineHudVisibility(true);
        } else if (!onlineHudCard?.classList.contains("collapsed")) {
          toggleOnlineHudMinimize(true);
        } else {
          toggleOnlineHudVisibility(false);
        }
      }
    }

    if (e.code === "Escape") {
      setMobileMenuOpen(false);
      setViewSettingsOpen(false);
      setPhoneModalOpen(false);
      feedbackPanel.close();
      setControlsModalOpen(false);
      if (onlineUsernamePrompt.isOpen()) {
        onlineUsernamePrompt.confirmActive("Escape");
      }
      if (relayHud && !relayHud.classList.contains("hidden")) {
        toggleRelayHudVisibility(false);
      }
      if (onlineHud && !onlineHud.classList.contains("hidden")) {
        toggleOnlineHudVisibility(false);
      }
    }

    if (e.code === "KeyH") {
      const isInput = (e.target as HTMLElement)?.tagName === "INPUT" || (e.target as HTMLElement)?.tagName === "TEXTAREA";
      if (!isInput) {
        e.preventDefault();
        const isOpen = !controlsModal?.classList.contains("hidden");
        setControlsModalOpen(!isOpen);
      }
    }
  });

  // Setup Mobile Landscape Menu & Hamburger Button
  const mobileMenuBtn = document.getElementById("mobile-menu-btn");
  const mobileExpandedMenu = document.getElementById("mobile-expanded-menu");
  const btnCloseMobileMenu = document.getElementById("btn-close-mobile-menu");
  const mobileBtnCopyUrl = document.getElementById("mobile-btn-copy-url");
  const mobileBtnQr = document.getElementById("mobile-btn-qr");
  const mobileBtnPlayers = document.getElementById("mobile-btn-players");
  const mobilePlayersBadge = document.getElementById("mobile-players-badge");

  const setMobileMenuOpen = (open: boolean) => {
    if (!mobileExpandedMenu) return;
    if (open) {
      mobileExpandedMenu.classList.remove("hidden");
      mobileMenuBtn?.classList.add("active");
      if (mobilePlayersBadge && gameLoop) {
        const count = gameLoop.players.size;
        mobilePlayersBadge.textContent = `${count} Active`;
      }
      const mobChar = energyHud.getTargetCharacter() || gameLoop?.character || character;
      energyHud.syncMobileLegend(mobChar, energyHud.getDeviceForCharacter(mobChar));
    } else {
      mobileExpandedMenu.classList.add("hidden");
      mobileMenuBtn?.classList.remove("active");
    }
  };

  const openQuickMenuForMobileBurger = (): void => {
    const quickMenu = ControllerQuickMenu.getInstance();
    if (mobileExpandedMenu && !mobileExpandedMenu.classList.contains("hidden")) {
      setMobileMenuOpen(false);
      return;
    }
    if (quickMenu.isOpen("mobile-burger")) {
      quickMenu.close("mobile-burger");
      return;
    }
    if (!quickMenu.canOpenNow("mobile-burger")) return;

    gameLoop.playerManager.touchControlsRuntime.clearAllTouches();
    const playersMap = gameLoop.playerManager.players;
    const touchEntry = gameLoop.playerManager.getTouchSessionEntry() || playersMap.get("touch");
    const oldestEntry = gameLoop.playerManager.getOldestLocalPlayer();
    const kbEntry = playersMap.get("keyboard");
    const firstEntry = playersMap.values().next().value;
    const targetEntry = touchEntry || oldestEntry || kbEntry || firstEntry || null;
    const targetChar = targetEntry?.character || null;
    const selfPlayerId = targetEntry ? targetEntry.id : null;

    if (targetEntry) {
      ControlMapOverlay.getInstance().close(targetEntry.id);
    }

    const perms = buildQuickMenuLivePermissions(selfPlayerId, targetChar);
    const playerLabel = targetEntry
      ? `${targetEntry.name}${targetEntry.isTouch ? " (Touch)" : targetEntry.isKeyboard ? " (Keyboard)" : ""}`
      : "Mobile";

    quickMenu.open({
      playerId: "mobile-burger",
      scopeToViewportPlayerId: null,
      playerNumber: targetEntry?.playerNumber,
      inputSource: "touch",
      dockSide: "right",
      gamepadSlotIndex: null,
      currentMode: perms.currentMode,
      canRespawn: perms.canRespawn,
      canRemoveSelf: perms.canRemoveSelf,
      canRemovePlayers: perms.canRemovePlayers,
      removePlayersBlockedReason: perms.removePlayersBlockedReason,
      canChangeMap: perms.canChangeMap,
      changeMapBlockedReason: perms.changeMapBlockedReason,
      currentMapTitle: perms.currentMapTitle,
      canSwitchToOnline: perms.canSwitchToOnline,
      switchToOnlineBlockedReason: perms.switchToOnlineBlockedReason,
      selfPlayerId,
      playerLabel,
      onSwitchMode: (targetMode) => {
        setGameMode(targetMode);
      },
      onRespawn: () => {
        handleQuickMenuRespawn(targetChar, targetEntry?.id || "touch");
      },
      onRemoveSelf: () => {
        if (selfPlayerId) {
          removeLocalPlayerCleanly(selfPlayerId);
        }
      },
      getLocalPlayers: () => buildLocalPlayersList(selfPlayerId),
      onRemovePlayer: (pid) => {
        removeLocalPlayerCleanly(pid);
      },
      getAvailableMaps: () => buildQuickMenuMapItems(),
      onSelectMap: (mapId) => {
        handleQuickMenuSelectMap(mapId);
      },
      onOpenMoreMenus: () => {
        setMobileMenuOpen(true);
      },
      resolveLivePermissions: () => buildQuickMenuLivePermissions(selfPlayerId, targetChar),
      onClose: () => {
        mobileMenuBtn?.classList.remove("active");
      },
    });
    mobileMenuBtn?.classList.add("active");
  };

  mobileMenuBtn?.addEventListener("click", () => {
    openQuickMenuForMobileBurger();
  });

  btnCloseMobileMenu?.addEventListener("click", () => {
    setMobileMenuOpen(false);
  });

  mobileExpandedMenu?.addEventListener("click", (e) => {
    if (e.target === mobileExpandedMenu) {
      setMobileMenuOpen(false);
    }
  });

  mobileMenuReconnectBtn?.addEventListener("click", () => {
    setMobileMenuOpen(false);
  });

  mobileBtnCopyUrl?.addEventListener("click", () => {
    copyPublicLink(mobileBtnCopyUrl);
  });

  mobileBtnQr?.addEventListener("click", () => {
    setMobileMenuOpen(false);
    setPhoneModalOpen(true);
  });

  mobileBtnPlayers?.addEventListener("click", () => {
    setMobileMenuOpen(false);
    playersPanel.toggle();
  });

  mobileBtnInspector?.addEventListener("click", () => {
    if (activeGameMode === "online") return;
    setMobileMenuOpen(false);
    const isCollapsed = devContainer.classList.contains("collapsed");
    setSidebarOpen(isCollapsed);
  });

  const mobileBtnRelayHud = document.getElementById("mobile-btn-relay-hud");
  mobileBtnRelayHud?.addEventListener("click", () => {
    setMobileMenuOpen(false);
    if (activeGameMode !== "boomerang") {
      setGameMode("boomerang");
    } else {
      toggleRelayHudVisibility(true);
      toggleRelayHudMinimize(false);
    }
  });

  // Keep mobile players badge up to date on player changes
  const prevOnPlayersChanged = gameLoop.onPlayersChanged;
  gameLoop.onPlayersChanged = () => {
    prevOnPlayersChanged?.();
    if (mobilePlayersBadge && gameLoop) {
      const count = gameLoop.players.size;
      mobilePlayersBadge.textContent = `${count} Active`;
    }
    // Synchronize authoritative server simulation with all players whenever players join or leave
    if (activeGameMode === "boomerang" && gameLoop) {
      relayClient.syncServerWorld(arena, gameLoop.allCharacters, gameLoop.objects);
    } else if (activeGameMode === "local") {
      refreshLocalLeaderboard();
    }
  };

  // Connect Game Loop to Ghost Clones and Network Telemetry Dispatch
  gameLoop.getGhostSnapshot = (dt: number) => {
    if (activeGameMode === "boomerang") {
      relayClient.updateGhostLerp(dt);
      return relayClient.getLatestGhost();
    }
    return null;
  };
  gameLoop.getShowGhostClones = () => {
    if (activeGameMode === "boomerang") return relayClient.showGhostClones;
    return false;
  };
  gameLoop.showGhostClones = relayClient.showGhostClones;

  gameLoop.onReliableAction = (action) => {
    if (activeGameMode === "boomerang") {
      relayClient.queueReliableAction(action);
    } else if (activeGameMode === "online") {
      onlineClient.queueReliableAction(action);
    }
  };

  relayClient.onClockSync = (sync) => {
    if (activeGameMode === "boomerang") {
      gameLoop.applyClockSync(sync);
    }
  };
  relayClient.onWorldSnapshotReceived = (snapshot) => {
    if (activeGameMode === "boomerang" && gameLoop) {
      gameLoop.reconcileWorldSnapshot(snapshot);
    }
  };

  gameLoop.onPhysicsTick = (dt, nowMs) => {
    if (activeGameMode === "boomerang") {
      // 1. Advance the independent authoritative server physics simulation by dt at full 60Hz
      relayClient.stepServerPhysics(dt);

      // 2. Stream client input packets and world telemetry across the WAN relay loopback
      relayClient.sendInput(gameLoop.lastInputs, gameLoop.currentTick, gameLoop.allCharacters, gameLoop.objects, nowMs);
    } else if (activeGameMode === "online") {
      onlineSession.sendTickTelemetry();
    }
  };

  offlineModeController.setCallbacks({
    getActiveMode: () => activeGameMode,
    forceLocalMode: () => setGameMode("local"),
  });

  const isInitiallyOnline = await initialOnlinePromise;
  if (bootGameMode !== "local" && isInitiallyOnline) {
    setGameMode(bootGameMode);
  } else {
    if (bootGameMode !== "local" && !isInitiallyOnline) {
      setGameMode("local");
    } else {
      refreshLocalLeaderboard();
    }
  }
  gameLoop.start();

  // Start background Railway live deployment notifier (never forces a reload)
  new DeployNotifier();

  // Wire top-right mobile 3-state radar switch (Off -> Compass -> Map) with tap & drag-slide support
  const mobileRadarSwitch = document.getElementById("mobile-radar-switch-btn");
  if (mobileRadarSwitch) {
    const thumbEl = mobileRadarSwitch.querySelector<HTMLElement>(".mobile-radar-thumb");
    const segBtns = Array.from(mobileRadarSwitch.querySelectorAll<HTMLButtonElement>("[data-radar-mode]"));
    let activePointerId: number | null = null;
    let startX = 0;
    let hasDragged = false;
    let downMode: RadarDisplayMode | null = null;

    const getVisibleSegments = () => {
      const visibleBtns: HTMLButtonElement[] = [];
      const visibleModes: RadarDisplayMode[] = [];
      for (const btn of segBtns) {
        const m = btn.dataset.radarMode as RadarDisplayMode | undefined;
        if (m && radarSettingsStore.isModeAllowed(m)) {
          visibleBtns.push(btn);
          visibleModes.push(m);
        }
      }
      return { visibleBtns, visibleModes };
    };

    const getNotchMetrics = (visibleBtns: HTMLButtonElement[]) => {
      const firstSeg = visibleBtns[0];
      const lastSeg = visibleBtns[visibleBtns.length - 1];
      const segW = firstSeg?.offsetWidth || 36;
      const minLeft = firstSeg && firstSeg.offsetLeft > 0 ? firstSeg.offsetLeft : 3;
      const measuredSpan =
        firstSeg && lastSeg && lastSeg.offsetLeft > firstSeg.offsetLeft
          ? lastSeg.offsetLeft - firstSeg.offsetLeft
          : Math.max(0, (visibleBtns.length - 1) * segW);
      return { minLeft, span: measuredSpan, segW };
    };

    const setThumbPx = (x: number) => {
      if (!thumbEl) return;
      thumbEl.style.transform = `translate3d(${x.toFixed(1)}px, 0, 0)`;
    };

    const syncRadarSwitch = () => {
      const anyAllowed = radarSettingsStore.isAnyModeAllowed();
      mobileRadarSwitch.classList.toggle("radar-disabled", !anyAllowed);
      mobileRadarSwitch.setAttribute("aria-hidden", String(!anyAllowed));

      segBtns.forEach((btn) => {
        const m = btn.dataset.radarMode as RadarDisplayMode | undefined;
        const allowed = Boolean(m && radarSettingsStore.isModeAllowed(m));
        btn.classList.toggle("hidden", !allowed);
        btn.disabled = !allowed;
      });

      if (!anyAllowed) return;

      const { visibleBtns, visibleModes } = getVisibleSegments();
      const mode = radarSettingsStore.getModeForPlayer("primary");
      visibleBtns.forEach((btn) => {
        const isActive = btn.dataset.radarMode === mode;
        btn.classList.toggle("active", isActive);
        btn.setAttribute("aria-pressed", String(isActive));
      });
      if (!hasDragged) {
        const idx = Math.max(0, visibleModes.indexOf(mode));
        const { minLeft, span } = getNotchMetrics(visibleBtns);
        const activeBtn = visibleBtns[idx];
        const denom = Math.max(1, visibleBtns.length - 1);
        const targetX =
          activeBtn && activeBtn.offsetLeft > 0
            ? activeBtn.offsetLeft - minLeft
            : visibleBtns.length <= 1
            ? 0
            : idx * (span / denom);
        setThumbPx(targetX);
      }
    };

    mobileRadarSwitch.addEventListener("touchstart", (e) => {
      e.stopPropagation();
    }, { passive: true });

    mobileRadarSwitch.addEventListener("pointerdown", (e) => {
      if (!radarSettingsStore.isAnyModeAllowed()) return;
      if (e.pointerType === "mouse" && e.button !== 0) return;
      e.stopPropagation();
      activePointerId = e.pointerId;
      startX = e.clientX;
      hasDragged = false;
      const hitBtn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>("[data-radar-mode]");
      const hitMode = (hitBtn?.dataset.radarMode as RadarDisplayMode | undefined) ?? null;
      downMode = hitMode && radarSettingsStore.isModeAllowed(hitMode) ? hitMode : null;
      try {
        mobileRadarSwitch.setPointerCapture(e.pointerId);
      } catch {}
    });

    mobileRadarSwitch.addEventListener("pointermove", (e) => {
      if (activePointerId === null || e.pointerId !== activePointerId) return;
      if (!radarSettingsStore.isAnyModeAllowed()) return;
      e.stopPropagation();
      const dx = e.clientX - startX;
      if (!hasDragged && Math.abs(dx) >= 5) {
        hasDragged = true;
        mobileRadarSwitch.classList.add("dragging");
      }
      if (!hasDragged) return;

      const { visibleBtns, visibleModes } = getVisibleSegments();
      if (visibleModes.length === 0) return;

      const rect = mobileRadarSwitch.getBoundingClientRect();
      const { minLeft, span, segW } = getNotchMetrics(visibleBtns);
      const localX = e.clientX - rect.left - minLeft - segW * 0.5;
      setThumbPx(Math.max(0, Math.min(span, localX)));

      const frac = (e.clientX - rect.left) / Math.max(1, rect.width);
      const idx = Math.max(0, Math.min(visibleModes.length - 1, Math.floor(frac * visibleModes.length)));
      const nextMode = visibleModes[idx];
      if (radarSettingsStore.getModeForPlayer("primary") !== nextMode) {
        radarSettingsStore.setModeForPlayer(nextMode, "primary");
        try {
          navigator.vibrate?.(8);
        } catch {}
      }
    });

    const endDrag = (e: PointerEvent, canceled: boolean) => {
      if (activePointerId === null || e.pointerId !== activePointerId) return;
      e.stopPropagation();
      try {
        if (mobileRadarSwitch.hasPointerCapture(e.pointerId)) {
          mobileRadarSwitch.releasePointerCapture(e.pointerId);
        }
      } catch {}
      const didDrag = hasDragged;
      const tapMode = downMode;
      activePointerId = null;
      hasDragged = false;
      downMode = null;
      mobileRadarSwitch.classList.remove("dragging");
      if (!didDrag && !canceled && radarSettingsStore.isAnyModeAllowed()) {
        if (tapMode) {
          radarSettingsStore.setModeForPlayer(tapMode, "primary");
        } else {
          radarSettingsStore.cycleModeForPlayer("primary");
        }
      }
      syncRadarSwitch();
    };

    mobileRadarSwitch.addEventListener("pointerup", (e) => endDrag(e, false));
    mobileRadarSwitch.addEventListener("pointercancel", (e) => endDrag(e, true));

    radarSettingsStore.subscribe(syncRadarSwitch);
    syncRadarSwitch();
  }

  console.log("🚀 Power Creature Game Prototype 1 (Phase 1.1) running!");
}

window.addEventListener("DOMContentLoaded", bootstrap);
