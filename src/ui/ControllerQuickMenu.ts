/**
 * ControllerQuickMenu: Compact dark-glassmorphic quick menu triggered by the controller
 * Menu / Burger / Start button (Standard Gamepad API button index 9) OR keyboard Enter.
 * Supports per-player multi-instance rendering scoped strictly to the opening player's
 * split-screen viewport pane (matching Renderer.renderSplitScreen / ViewportLayout).
 * Actions: Switch Mode (Online/Local), Change Map (gallery), Respawn, Remove Self,
 * Remove Players (sub-view), Resume.
 */

import { CharacterSelectModal } from "./CharacterSelectModal.js";
import { DeployNotifier } from "./DeployNotifier.js";
import { getPlayerViewportRect, type PlayerViewportRect } from "./ViewportLayout.js";
import { musicMixer } from "../audio/MusicMixer.js";

export interface QuickMenuLocalPlayer {
  id: string;
  name: string;
  playerNumber: number;
  color: string;
  deviceLabel: string;
  isSelf: boolean;
}

export interface QuickMenuMapItem {
  id: string;
  shortTitle: string;
  icon: string;
  sizeLabel: string;
  badge: string;
  description: string;
  accent: string;
  previewSvg: string;
  isActive: boolean;
}

export interface QuickMenuLivePermissions {
  currentMode: "local" | "boomerang" | "online";
  currentMapTitle: string;
  canChangeMap: boolean;
  changeMapBlockedReason?: string;
  canRemovePlayers: boolean;
  removePlayersBlockedReason?: string;
  canRemoveSelf: boolean;
  canRespawn: boolean;
  canSwitchToOnline?: boolean;
  switchToOnlineBlockedReason?: string;
}

export interface ControllerQuickMenuOptions {
  /** Unique key for this menu instance (e.g. "keyboard", "gamepad-0"). */
  playerId: string;
  /** Active player ID to scope the overlay rect to via getPlayerViewportRect, or null for full canvas. */
  scopeToViewportPlayerId?: string | null;
  playerNumber?: number;
  inputSource: "keyboard" | "gamepad" | "touch";
  dockSide?: "center" | "right";
  gamepadSlotIndex?: number | null;
  currentMode: "local" | "boomerang" | "online";
  canRespawn: boolean;
  canRemoveSelf: boolean;
  canRemovePlayers: boolean;
  removePlayersBlockedReason?: string;
  canChangeMap: boolean;
  changeMapBlockedReason?: string;
  currentMapTitle: string;
  canSwitchToOnline?: boolean;
  switchToOnlineBlockedReason?: string;
  selfPlayerId?: string | null;
  playerLabel?: string;
  onSwitchMode: (targetMode: "local" | "online") => void;
  onRespawn: () => void;
  onRemoveSelf: () => void;
  getLocalPlayers: () => QuickMenuLocalPlayer[];
  onRemovePlayer: (playerId: string) => void;
  getAvailableMaps: () => QuickMenuMapItem[];
  onSelectMap: (mapId: string) => void;
  onOpenMoreMenus?: () => void;
  resolveLivePermissions?: () => QuickMenuLivePermissions;
  onClose?: () => void;
}

type QuickMenuItemId =
  | "switch_mode"
  | "change_map"
  | "select_map_target"
  | "respawn"
  | "remove_self"
  | "remove_players"
  | "remove_player_target"
  | "toggle_mute"
  | "adjust_volume"
  | "refresh_page"
  | "more_menus"
  | "back"
  | "resume";

interface QuickMenuItem {
  id: QuickMenuItemId;
  icon: string;
  title: string;
  subtitle: string;
  accent: string;
  disabled?: boolean;
  badgeColor?: string;
  badgeText?: string;
  trailingLabel?: string;
  trailingTone?: "danger" | "active" | "locked";
  previewSvg?: string;
  sizeLabel?: string;
  targetPlayerId?: string;
  targetMapId?: string;
}

interface ActiveQuickMenu {
  key: string;
  options: ControllerQuickMenuOptions;
  containerEl: HTMLElement;
  cardEl: HTMLElement | null;
  view: "main" | "remove_players" | "change_map";
  items: QuickMenuItem[];
  selectedIndex: number;
  lastRect: PlayerViewportRect | null;
  lastDensity: "full" | "split" | "compact" | null;
  openedAt: number;
  lastNavDir: number;
  nextNavRepeatAt: number;
  lastHorizDir: number;
  nextHorizRepeatAt: number;
  awaitingConfirmRelease: boolean;
  prevConfirmPressed: boolean;
  awaitingCancelRelease: boolean;
  prevCancelPressed: boolean;
  awaitingMenuRelease: boolean;
  prevMenuPressed: boolean;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function getFullCanvasRect(): PlayerViewportRect {
  const wrapper = (document.getElementById("canvas-wrapper") ||
    document.querySelector(".canvas-wrapper")) as HTMLElement | null;
  const canvas = document.getElementById("game-canvas") as HTMLCanvasElement | null;

  const left = canvas ? canvas.offsetLeft : 0;
  const top = canvas ? canvas.offsetTop : 0;
  const width =
    canvas && canvas.offsetWidth > 0
      ? canvas.offsetWidth
      : wrapper && wrapper.clientWidth > 0
        ? wrapper.clientWidth
        : window.innerWidth;
  const height =
    canvas && canvas.offsetHeight > 0
      ? canvas.offsetHeight
      : wrapper && wrapper.clientHeight > 0
        ? wrapper.clientHeight
        : window.innerHeight;

  return {
    left,
    top,
    width,
    height,
    mode: "single",
    slotIndex: 0,
  };
}

export class ControllerQuickMenu {
  private static instance: ControllerQuickMenu | null = null;

  private activeMenus: Map<string, ActiveQuickMenu> = new Map();
  private closedAtByKey: Map<string, number> = new Map();
  private closedAtByGamepad: Map<number, number> = new Map();
  private keyboardClosedAt: number = 0;
  private lastClosedAt: number = 0;

  private keyListener: ((e: KeyboardEvent) => void) | null = null;
  private resizeListener: (() => void) | null = null;
  private mixerUnsubscribe: (() => void) | null = null;
  private pollRafId: number | null = null;

  public static getInstance(): ControllerQuickMenu {
    if (!ControllerQuickMenu.instance) {
      ControllerQuickMenu.instance = new ControllerQuickMenu();
    }
    return ControllerQuickMenu.instance;
  }

  public isOpen(menuKey?: string): boolean {
    if (menuKey !== undefined) {
      return this.activeMenus.has(menuKey);
    }
    return this.activeMenus.size > 0;
  }

  public isOpenForGamepad(slotIndex: number): boolean {
    for (const menu of this.activeMenus.values()) {
      if (menu.options.inputSource === "gamepad" && menu.options.gamepadSlotIndex === slotIndex) {
        return true;
      }
    }
    return false;
  }

  public isOpenForKeyboard(): boolean {
    for (const menu of this.activeMenus.values()) {
      if (menu.options.inputSource === "keyboard") {
        return true;
      }
    }
    return false;
  }

  /**
   * Returns true while any menu is open OR during a short post-close grace window
   * so releasing confirm/cancel/menu as the overlay closes never leaks into gameplay actions.
   */
  public isSuppressingGameplayInput(now: number = performance.now()): boolean {
    return this.activeMenus.size > 0 || (this.lastClosedAt > 0 && now - this.lastClosedAt < 220);
  }

  public isSuppressingGameplayInputForGamepad(slotIndex: number, now: number = performance.now()): boolean {
    if (this.isOpenForGamepad(slotIndex)) return true;
    const closedAt = this.closedAtByGamepad.get(slotIndex) ?? 0;
    return closedAt > 0 && now - closedAt < 220;
  }

  public isSuppressingGameplayInputForKeyboard(now: number = performance.now()): boolean {
    if (this.isOpenForKeyboard()) return true;
    return this.keyboardClosedAt > 0 && now - this.keyboardClosedAt < 220;
  }

  public canOpenNow(menuKey?: string, now: number = performance.now()): boolean {
    if (menuKey !== undefined) {
      if (this.activeMenus.has(menuKey)) return false;
      const closedAt = this.closedAtByKey.get(menuKey) ?? 0;
      return closedAt === 0 || now - closedAt >= 240;
    }
    return !this.isOpen() && (this.lastClosedAt === 0 || now - this.lastClosedAt >= 240);
  }

  public canOpenNowForKeyboard(now: number = performance.now()): boolean {
    return !this.isOpenForKeyboard() && (this.keyboardClosedAt === 0 || now - this.keyboardClosedAt >= 240);
  }

  public canOpenNowForGamepad(slotIndex: number, now: number = performance.now()): boolean {
    if (this.isOpenForGamepad(slotIndex)) return false;
    const closedAt = this.closedAtByGamepad.get(slotIndex) ?? 0;
    return closedAt === 0 || now - closedAt >= 240;
  }

  public refreshOpenMenus(): void {
    for (const menu of Array.from(this.activeMenus.values())) {
      this.syncLivePermissions(menu);
      this.syncMenuRect(menu);
      this.renderMenuContent(menu);
    }
  }

  private syncLivePermissions(menu: ActiveQuickMenu): void {
    const live = menu.options.resolveLivePermissions?.();
    if (!live) return;
    menu.options.currentMode = live.currentMode;
    menu.options.currentMapTitle = live.currentMapTitle;
    menu.options.canChangeMap = live.canChangeMap;
    menu.options.changeMapBlockedReason = live.changeMapBlockedReason;
    menu.options.canRemovePlayers = live.canRemovePlayers;
    menu.options.removePlayersBlockedReason = live.removePlayersBlockedReason;
    menu.options.canRemoveSelf = live.canRemoveSelf;
    menu.options.canRespawn = live.canRespawn;
    menu.options.canSwitchToOnline = live.canSwitchToOnline;
    menu.options.switchToOnlineBlockedReason = live.switchToOnlineBlockedReason;
  }

  private readGamepadForMenu(menu: ActiveQuickMenu): Gamepad | null {
    if (menu.options.inputSource !== "gamepad") return null;
    if (typeof navigator === "undefined" || typeof navigator.getGamepads !== "function") {
      return null;
    }
    const slotIndex = menu.options.gamepadSlotIndex;
    if (typeof slotIndex !== "number") return null;
    const gamepads = navigator.getGamepads();
    const gp = gamepads[slotIndex];
    return gp && gp.connected ? gp : null;
  }

  private isButtonDown(gp: Gamepad | null, idx: number): boolean {
    if (!gp) return false;
    const b = gp.buttons[idx];
    if (!b) return false;
    return typeof b === "object" ? b.pressed || b.value > 0.35 : Number(b) > 0.35;
  }

  private readVerticalNavDir(gp: Gamepad | null, prevDir: number): number {
    if (!gp) return 0;
    let dir = 0;
    let inDeadzone = true;
    const dpadUp = Boolean(gp.buttons[12]?.pressed);
    const dpadDown = Boolean(gp.buttons[13]?.pressed);
    const stickY = gp.axes[1] ?? 0;

    if (dpadUp || stickY < -0.45) {
      dir = -1;
      inDeadzone = false;
    } else if (dpadDown || stickY > 0.45) {
      dir = 1;
      inDeadzone = false;
    } else if (Math.abs(stickY) >= 0.25) {
      inDeadzone = false;
    }
    if (dir !== 0) return dir;
    return inDeadzone ? 0 : prevDir;
  }

  private readHorizontalNavDir(gp: Gamepad | null, prevDir: number): number {
    if (!gp) return 0;
    let dir = 0;
    let inDeadzone = true;
    const dpadLeft = Boolean(gp.buttons[14]?.pressed);
    const dpadRight = Boolean(gp.buttons[15]?.pressed);
    const stickX = gp.axes[0] ?? 0;

    if (dpadLeft || stickX < -0.45) {
      dir = -1;
      inDeadzone = false;
    } else if (dpadRight || stickX > 0.45) {
      dir = 1;
      inDeadzone = false;
    } else if (Math.abs(stickX) >= 0.25) {
      inDeadzone = false;
    }
    if (dir !== 0) return dir;
    return inDeadzone ? 0 : prevDir;
  }

  public open(options: ControllerQuickMenuOptions): void {
    const key = options.playerId;
    if (this.activeMenus.has(key)) {
      this.close(key);
      return;
    }

    const now = performance.now();
    const overlay = document.createElement("div");
    overlay.className = "controller-quick-menu-overlay";
    overlay.dataset.menuKey = key;
    const isRightDocked = options.dockSide === "right";
    overlay.style.cssText = `
      position: absolute;
      box-sizing: border-box;
      overflow: hidden;
      padding: ${isRightDocked
        ? "max(10px, env(safe-area-inset-top)) max(12px, env(safe-area-inset-right)) max(10px, env(safe-area-inset-bottom)) 10px"
        : "10px"};
      background: rgba(8, 12, 24, 0.72);
      backdrop-filter: blur(5px);
      display: flex;
      align-items: center;
      justify-content: ${isRightDocked ? "flex-end" : "center"};
      z-index: 1050;
      user-select: none;
    `;

    const wrapper = document.getElementById("canvas-wrapper") || document.body;
    wrapper.appendChild(overlay);

    const menu: ActiveQuickMenu = {
      key,
      options,
      containerEl: overlay,
      cardEl: null,
      view: "main",
      items: [],
      selectedIndex: 0,
      lastRect: null,
      lastDensity: null,
      openedAt: now,
      lastNavDir: 0,
      nextNavRepeatAt: 0,
      lastHorizDir: 0,
      nextHorizRepeatAt: 0,
      awaitingConfirmRelease: false,
      prevConfirmPressed: false,
      awaitingCancelRelease: false,
      prevCancelPressed: false,
      awaitingMenuRelease: false,
      prevMenuPressed: false,
    };

    if (options.inputSource === "gamepad") {
      const gp = this.readGamepadForMenu(menu);
      const initConfirm = this.isButtonDown(gp, 0);
      const initCancel = this.isButtonDown(gp, 1);
      const initMenu = this.isButtonDown(gp, 9);
      menu.awaitingConfirmRelease = initConfirm;
      menu.prevConfirmPressed = initConfirm;
      menu.awaitingCancelRelease = initCancel;
      menu.prevCancelPressed = initCancel;
      menu.awaitingMenuRelease = initMenu;
      menu.prevMenuPressed = initMenu;
      menu.lastNavDir = this.readVerticalNavDir(gp, 0);
      menu.nextNavRepeatAt = menu.lastNavDir !== 0 ? now + 340 : 0;
      menu.lastHorizDir = this.readHorizontalNavDir(gp, 0);
      menu.nextHorizRepeatAt = menu.lastHorizDir !== 0 ? now + 320 : 0;
    }

    // Click backdrop to close only this menu instance
    overlay.addEventListener("mousedown", (e) => {
      if (e.target === overlay) {
        e.preventDefault();
        e.stopPropagation();
        this.close(menu.key);
      }
    });
    overlay.addEventListener("touchstart", (e) => {
      if (e.target === overlay) {
        e.preventDefault();
        e.stopPropagation();
        this.close(menu.key);
      }
    }, { passive: false });

    this.activeMenus.set(key, menu);
    this.syncMenuRect(menu);
    this.renderMenuContent(menu);
    this.ensureLoopsRunning();
  }

  private buildItems(menu: ActiveQuickMenu): QuickMenuItem[] {
    const opts = menu.options;

    if (menu.view === "remove_players") {
      const players = opts.getLocalPlayers();
      const playerItems: QuickMenuItem[] = players.map((p) => ({
        id: "remove_player_target",
        icon: "",
        badgeColor: p.color || "#f43f5e",
        badgeText: `P${p.playerNumber}`,
        title: `${p.name}${p.isSelf ? " (You)" : ""}`,
        subtitle: p.deviceLabel,
        trailingLabel: "✕ Remove",
        trailingTone: "danger",
        accent: p.color || "#f43f5e",
        disabled: !opts.canRemovePlayers,
        targetPlayerId: p.id,
      }));
      playerItems.push({
        id: "back",
        icon: "←",
        title: "Back",
        subtitle: "Return to Quick Menu",
        accent: "#94a3b8",
      });
      return playerItems;
    }

    if (menu.view === "change_map") {
      const maps = opts.getAvailableMaps();
      const mapItems: QuickMenuItem[] = maps.map((m) => ({
        id: "select_map_target",
        icon: m.icon,
        title: m.shortTitle,
        subtitle: m.description,
        accent: m.accent || "#38bdf8",
        previewSvg: m.previewSvg,
        sizeLabel: m.sizeLabel,
        trailingLabel: m.isActive ? "ACTIVE" : !opts.canChangeMap ? "🔒" : undefined,
        trailingTone: m.isActive ? "active" : !opts.canChangeMap ? "locked" : undefined,
        disabled: !opts.canChangeMap,
        targetMapId: m.id,
      }));
      mapItems.push({
        id: "back",
        icon: "←",
        title: "Back",
        subtitle: "Return to Quick Menu",
        accent: "#94a3b8",
      });
      return mapItems;
    }

    const isOnline = opts.currentMode === "online";
    const targetMode: "local" | "online" = isOnline ? "local" : "online";
    const onlineBlocked = targetMode === "online" && opts.canSwitchToOnline === false;
    const localPlayerCount = opts.getLocalPlayers().length;
    const removePlayersSubtitle = !opts.canRemovePlayers
      ? opts.removePlayersBlockedReason || "Only the oldest local player can remove other players"
      : localPlayerCount > 0
        ? `Remove any local player (${localPlayerCount} active)`
        : "No active local players to remove";

    return [
      {
        id: "switch_mode",
        icon: targetMode === "online" ? "🌐" : "🏠",
        title: targetMode === "online" ? "Switch to Online Mode" : "Switch to Local Mode",
        subtitle: onlineBlocked
          ? opts.switchToOnlineBlockedReason || "Offline — connect to the internet to play online"
          : targetMode === "online"
            ? "Connect to the live multiplayer arena"
            : "Disconnect and return to offline sandbox",
        trailingLabel: onlineBlocked ? "🔒 Offline" : undefined,
        trailingTone: onlineBlocked ? "locked" : undefined,
        disabled: onlineBlocked,
        accent: targetMode === "online" ? "#22d3ee" : "#f59e0b",
      },
      {
        id: "change_map",
        icon: "🗺️",
        title: "Change Map",
        subtitle: opts.canChangeMap
          ? `Current: ${opts.currentMapTitle}`
          : `Current: ${opts.currentMapTitle} (View only)`,
        trailingLabel: opts.canChangeMap ? undefined : "🔒 View",
        trailingTone: opts.canChangeMap ? undefined : "locked",
        accent: "#38bdf8",
      },
      {
        id: "respawn",
        icon: "🔄",
        title: "Respawn",
        subtitle: opts.canRespawn
          ? "Respawn your character & choose creature"
          : "Spawn into the arena first to respawn",
        accent: "#a855f7",
        disabled: !opts.canRespawn,
      },
      {
        id: "remove_self",
        icon: "🚪",
        title: "Remove Self",
        subtitle: opts.canRemoveSelf
          ? "Remove your character & disconnect your device"
          : "No active character connected for this device",
        accent: "#f43f5e",
        disabled: !opts.canRemoveSelf,
      },
      {
        id: "remove_players",
        icon: "👥",
        title: "Remove Players",
        subtitle: removePlayersSubtitle,
        trailingLabel: opts.canRemovePlayers ? undefined : "🔒 Host",
        trailingTone: opts.canRemovePlayers ? undefined : "locked",
        accent: "#fb923c",
        disabled: !opts.canRemovePlayers || localPlayerCount === 0,
      },
      (() => {
        const muted = musicMixer.isMuted();
        const volPct = Math.round(musicMixer.getMasterVolume() * 100);
        return {
          id: "toggle_mute" as const,
          icon: muted ? "🔇" : "🔊",
          title: muted ? "Unmute Audio" : "Mute Audio",
          subtitle: muted ? "Audio is muted — press to unmute" : `Master volume: ${volPct}%`,
          trailingLabel: muted ? "MUTED" : "ON",
          trailingTone: muted ? ("danger" as const) : ("active" as const),
          accent: muted ? "#f43f5e" : "#22d3ee",
        };
      })(),
      (() => {
        const muted = musicMixer.isMuted();
        const volPct = Math.round(musicMixer.getMasterVolume() * 100);
        const volHint =
          opts.inputSource === "touch"
            ? "Drag slider or tap − / +"
            : opts.inputSource === "keyboard"
              ? "← / → to adjust · Enter to step"
              : "◀ / ▶ to adjust · (A) to step";
        return {
          id: "adjust_volume" as const,
          icon: muted || volPct === 0 ? "🔇" : volPct <= 50 ? "🔉" : "🔊",
          title: "Volume",
          subtitle: volHint,
          accent: "#38bdf8",
        };
      })(),
      {
        id: "refresh_page",
        icon: "🔁",
        title: "Refresh Page",
        subtitle: "Reload the app to pick up updates or reset PWA",
        accent: "#38bdf8",
      },
      ...(opts.onOpenMoreMenus
        ? [
          {
            id: "more_menus" as const,
            icon: "🛠️",
            title: "More Menus & Settings",
            subtitle: "Panels, view settings, controls builder, feedback & share",
            accent: "#38bdf8",
          },
        ]
        : []),
      {
        id: "resume",
        icon: "▶",
        title: "Resume Game",
        subtitle: "Close menu and return to play",
        accent: "#94a3b8",
      },
    ];
  }

  private renderMenuContent(menu: ActiveQuickMenu): void {
    const opts = menu.options;
    const density = menu.lastDensity || "full";
    const isCompact = density === "compact";
    const isSplit = density === "split";

    menu.items = this.buildItems(menu);
    if (menu.selectedIndex >= menu.items.length) {
      menu.selectedIndex = Math.max(0, menu.items.length - 1);
    }
    if (menu.selectedIndex < 0) {
      menu.selectedIndex = 0;
    }

    const isOnline = opts.currentMode === "online";
    const modeBadgeBg = isOnline ? "rgba(34, 211, 238, 0.16)" : "rgba(245, 158, 11, 0.16)";
    const modeBadgeBorder = isOnline ? "rgba(34, 211, 238, 0.55)" : "rgba(245, 158, 11, 0.55)";
    const modeBadgeColor = isOnline ? "#67e8f9" : "#fcd34d";
    const modeBadgeText = isOnline
      ? "🌐 ONLINE"
      : opts.currentMode === "boomerang"
        ? "🪃 BOOMERANG"
        : "🏠 LOCAL";

    const isRemoveView = menu.view === "remove_players";
    const isChangeMapView = menu.view === "change_map";

    const cardPadding = isCompact ? "10px 11px" : isSplit ? "13px" : "16px 18px";
    const cardGap = isCompact ? "6px" : isSplit ? "8px" : "10px";
    const cardWidth = isChangeMapView
      ? isCompact
        ? "min(370px, 100%)"
        : "min(450px, 100%)"
      : isCompact
        ? "min(330px, 100%)"
        : "min(380px, 100%)";
    const itemPad = isCompact ? "6px 9px" : isSplit ? "8px 11px" : "9px 12px";
    const itemTitleSize = isCompact ? "0.78rem" : isSplit ? "0.86rem" : "0.91rem";
    const itemSubSize = isCompact ? "0.61rem" : "0.68rem";
    const iconSize = isCompact ? "1.05rem" : "1.28rem";
    const iconWidth = isCompact ? "24px" : "28px";
    const headerTitleSize = isCompact ? "0.86rem" : "1.0rem";
    const previewSize = isCompact ? 42 : 52;

    const headerTitle = isChangeMapView
      ? "🗺️ Change Map"
      : isRemoveView
        ? "👥 Remove Players"
        : "☰ Quick Menu";
    const headerSubtitle = isChangeMapView
      ? `Current: ${opts.currentMapTitle}`
      : isRemoveView
        ? "Select a local player to remove their character & device"
        : opts.playerLabel
          ? opts.playerLabel
          : "";

    const localPlayerCount = isRemoveView ? menu.items.length - 1 : 0;
    const emptyPlayersHtml =
      isRemoveView && localPlayerCount === 0
        ? `<div style="text-align: center; font-size: ${itemSubSize}; color: #64748b; padding: 10px 6px; border: 1px dashed rgba(148,163,184,0.22); border-radius: 8px;">No active local players remaining.</div>`
        : "";

    const lockBannerHtml =
      isChangeMapView && !opts.canChangeMap
        ? `<div style="
            font-size: ${itemSubSize};
            color: #fcd34d;
            background: rgba(245, 158, 11, 0.14);
            border: 1px solid rgba(245, 158, 11, 0.45);
            border-radius: 8px;
            padding: ${isCompact ? "5px 8px" : "7px 10px"};
            line-height: 1.25;
          ">🔒 ${escapeHtml(opts.changeMapBlockedReason || "Only the oldest connected player can change the map.")}</div>`
        : isRemoveView && !opts.canRemovePlayers
          ? `<div style="
              font-size: ${itemSubSize};
              color: #fcd34d;
              background: rgba(245, 158, 11, 0.14);
              border: 1px solid rgba(245, 158, 11, 0.45);
              border-radius: 8px;
              padding: ${isCompact ? "5px 8px" : "7px 10px"};
              line-height: 1.25;
            ">🔒 ${escapeHtml(opts.removePlayersBlockedReason || "Only the oldest local player can remove other players.")}</div>`
          : "";

    const itemsHtml = menu.items
      .map((item, idx) => {
        const leadingHtml = item.previewSvg
          ? `<span style="
              display: block;
              width: ${previewSize}px;
              height: ${previewSize}px;
              flex-shrink: 0;
              border-radius: 7px;
              border: 1.5px solid ${escapeHtml(item.accent)}88;
              overflow: hidden;
              background: #0f172a;
              box-shadow: 0 2px 8px rgba(0,0,0,0.45);
            ">${item.previewSvg}</span>`
          : item.badgeText
            ? `<span style="
                display: inline-flex;
                align-items: center;
                justify-content: center;
                min-width: ${isCompact ? "28px" : "34px"};
                height: ${isCompact ? "22px" : "26px"};
                padding: 0 5px;
                border-radius: 6px;
                background: ${escapeHtml(item.badgeColor || "#f43f5e")};
                color: #0b1120;
                font-size: ${isCompact ? "0.68rem" : "0.76rem"};
                font-weight: 900;
                flex-shrink: 0;
                box-shadow: 0 0 8px ${escapeHtml(item.badgeColor || "#f43f5e")}66;
              ">${escapeHtml(item.badgeText)}</span>`
            : `<span style="font-size: ${iconSize}; width: ${iconWidth}; text-align: center; flex-shrink: 0;">${item.icon}</span>`;

        const trailingBg =
          item.trailingTone === "active"
            ? "rgba(34, 211, 238, 0.18)"
            : item.trailingTone === "locked"
              ? "rgba(245, 158, 11, 0.14)"
              : "rgba(244, 63, 94, 0.16)";
        const trailingBorder =
          item.trailingTone === "active"
            ? "rgba(34, 211, 238, 0.55)"
            : item.trailingTone === "locked"
              ? "rgba(245, 158, 11, 0.45)"
              : "rgba(244, 63, 94, 0.45)";
        const trailingColor =
          item.trailingTone === "active"
            ? "#67e8f9"
            : item.trailingTone === "locked"
              ? "#fcd34d"
              : "#fda4af";

        const trailingHtml = item.trailingLabel
          ? `<span style="
              font-size: ${isCompact ? "0.58rem" : "0.65rem"};
              font-weight: 800;
              padding: ${isCompact ? "2px 6px" : "3px 7px"};
              border-radius: 6px;
              background: ${trailingBg};
              border: 1px solid ${trailingBorder};
              color: ${trailingColor};
              flex-shrink: 0;
              white-space: nowrap;
            ">${escapeHtml(item.trailingLabel)}</span>`
          : "";

        const sizePillHtml = item.sizeLabel
          ? `<span style="
              font-size: ${isCompact ? "0.55rem" : "0.61rem"};
              font-weight: 700;
              padding: 1px 5px;
              border-radius: 4px;
              background: rgba(148, 163, 184, 0.16);
              color: #cbd5e1;
              margin-left: 6px;
              flex-shrink: 0;
            ">${escapeHtml(item.sizeLabel)}</span>`
          : "";

        const mutedNow = musicMixer.isMuted();
        const volPctNow = Math.round(musicMixer.getMasterVolume() * 100);
        const volumeControlsHtml =
          item.id === "adjust_volume"
            ? `<div class="cqm-vol-controls" role="group" aria-label="Volume Controls">
                <button type="button" class="cqm-vol-btn cqm-vol-down" aria-label="Decrease Volume" title="Decrease Volume">−</button>
                <input type="range" class="cqm-vol-slider" min="0" max="100" step="1" value="${volPctNow}" aria-label="Master Volume" />
                <button type="button" class="cqm-vol-btn cqm-vol-up" aria-label="Increase Volume" title="Increase Volume">+</button>
                <span class="cqm-vol-pct${mutedNow ? " is-muted" : ""}">${mutedNow ? "MUTE" : `${volPctNow}%`}</span>
              </div>`
            : "";

        const isVolumeRow = item.id === "adjust_volume";
        const itemTag = isVolumeRow ? "div" : "button";
        const itemAttrs = isVolumeRow ? 'role="button" tabindex="0"' : 'type="button"';
        const contentTag = isVolumeRow ? "div" : "span";

        return `
          <${itemTag}
            ${itemAttrs}
            class="cqm-item${isVolumeRow ? " cqm-item-volume" : ""}"
            data-index="${idx}"
            data-action="${item.id}"
            ${item.disabled ? 'data-disabled="true"' : ""}
            style="
              width: 100%;
              display: flex;
              align-items: center;
              gap: ${isCompact ? "8px" : "10px"};
              text-align: left;
              padding: ${itemPad};
              border-radius: 9px;
              border: 2px solid rgba(148, 163, 184, 0.22);
              background: rgba(15, 23, 42, 0.75);
              color: ${item.disabled ? "#94a3b8" : "#f8fafc"};
              cursor: ${item.disabled ? "not-allowed" : "pointer"};
              opacity: ${item.disabled ? (item.previewSvg ? "0.78" : "0.55") : "1"};
              transition: transform 0.12s ease, border-color 0.12s ease, box-shadow 0.12s ease, background 0.12s ease;
              font-family: inherit;
              box-sizing: border-box;
            "
          >
            ${leadingHtml}
            <${contentTag} style="display: flex; flex-direction: column; gap: 2px; flex: 1; min-width: 0;">
              <span style="display: flex; align-items: center; min-width: 0;">
                <span class="cqm-item-title" style="font-size: ${itemTitleSize}; font-weight: 700; letter-spacing: 0.2px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${escapeHtml(item.title)}</span>
                ${sizePillHtml}
              </span>
              <span class="cqm-item-subtitle" style="font-size: ${itemSubSize}; color: #94a3b8; line-height: 1.22; overflow: hidden; text-overflow: ellipsis;">${escapeHtml(item.subtitle)}</span>
              ${volumeControlsHtml}
            </${contentTag}>
            ${trailingHtml}
          </${itemTag}>
        `;
      })
      .join("");

    const isSubView = isRemoveView || isChangeMapView;
    const footerHtml =
      opts.inputSource === "touch"
        ? `<span>Tap an option · Tap outside to close</span>`
        : opts.inputSource === "keyboard"
          ? `<span><strong style="color: #cbd5e1;">↑↓ / WS</strong> Navigate</span>
             <span><strong style="color: #cbd5e1;">Enter / Space</strong> Select</span>
             <span><strong style="color: #cbd5e1;">Esc</strong> ${isSubView ? "Back" : "Close"}</span>`
          : `<span><strong style="color: #cbd5e1;">↕</strong> Navigate</span>
             <span><strong style="color: #cbd5e1;">(A)</strong> Select</span>
             <span><strong style="color: #cbd5e1;">(B)</strong> ${isSubView ? "Back" : "Close"}</span>
             <span><strong style="color: #cbd5e1;">☰</strong> Close</span>`;

    menu.containerEl.innerHTML = `
      <div class="cqm-card" style="
        width: ${cardWidth};
        max-height: 100%;
        overflow-y: auto;
        box-sizing: border-box;
        background: rgba(15, 23, 42, 0.94);
        border: 1px solid rgba(148, 163, 184, 0.3);
        border-radius: ${isCompact ? "11px" : "14px"};
        padding: ${cardPadding};
        box-shadow: 0 18px 50px rgba(0, 0, 0, 0.6), 0 0 0 1px rgba(255, 255, 255, 0.05) inset;
        display: flex;
        flex-direction: column;
        gap: ${cardGap};
      ">
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; padding-bottom: ${isCompact ? "5px" : "7px"}; border-bottom: 1px solid rgba(148, 163, 184, 0.18);">
          <div style="display: flex; flex-direction: column; gap: 1px; min-width: 0;">
            <div style="font-size: ${headerTitleSize}; font-weight: 800; color: #f8fafc; letter-spacing: 0.4px;">
              ${headerTitle}
            </div>
            ${headerSubtitle ? `<div style="font-size: ${isCompact ? "0.61rem" : "0.67rem"}; color: #94a3b8; overflow: hidden; text-overflow: ellipsis;">${escapeHtml(headerSubtitle)}</div>` : ""}
          </div>
          <div style="display: flex; align-items: center; gap: 6px; flex-shrink: 0;">
            <span style="
              font-size: ${isCompact ? "0.57rem" : "0.65rem"};
              font-weight: 800;
              letter-spacing: 0.5px;
              padding: ${isCompact ? "2px 6px" : "3px 8px"};
              border-radius: 999px;
              background: ${modeBadgeBg};
              border: 1px solid ${modeBadgeBorder};
              color: ${modeBadgeColor};
              flex-shrink: 0;
            ">${modeBadgeText}</span>
            ${opts.inputSource === "touch"
              ? `<button type="button" class="cqm-close-btn" aria-label="Close Quick Menu" style="
                  width: ${isCompact ? "26px" : "30px"};
                  height: ${isCompact ? "26px" : "30px"};
                  border-radius: 8px;
                  border: 1px solid rgba(148, 163, 184, 0.35);
                  background: rgba(30, 41, 59, 0.85);
                  color: #e2e8f0;
                  font-size: 0.82rem;
                  font-weight: 800;
                  cursor: pointer;
                  display: inline-flex;
                  align-items: center;
                  justify-content: center;
                ">✕</button>`
              : ""}
          </div>
        </div>

        ${lockBannerHtml}

        <div style="display: flex; flex-direction: column; gap: ${isCompact ? "5px" : "6px"};">
          ${emptyPlayersHtml}
          ${itemsHtml}
        </div>

        <div style="display: flex; flex-wrap: wrap; justify-content: center; gap: ${isCompact ? "6px 10px" : "6px 12px"}; padding-top: ${isCompact ? "4px" : "6px"}; border-top: 1px solid rgba(148, 163, 184, 0.14); font-size: ${isCompact ? "0.60rem" : "0.68rem"}; color: #94a3b8;">
          ${footerHtml}
        </div>
      </div>
    `;

    menu.cardEl = menu.containerEl.querySelector(".cqm-card") as HTMLElement | null;

    menu.containerEl.querySelector(".cqm-close-btn")?.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.close(menu.key);
    });

    const buttons = menu.containerEl.querySelectorAll(".cqm-item");
    buttons.forEach((btn, idx) => {
      btn.addEventListener("mouseenter", () => {
        menu.selectedIndex = idx;
        this.updateItemStyles(menu);
      });
      btn.addEventListener("click", (e) => {
        const target = e.target as HTMLElement | null;
        if (target?.closest(".cqm-vol-controls")) {
          e.stopPropagation();
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        menu.selectedIndex = idx;
        this.activateSelected(menu);
      });
    });

    const volControls = menu.containerEl.querySelector(".cqm-vol-controls");
    if (volControls) {
      const stopBubble = (e: Event) => e.stopPropagation();
      volControls.addEventListener("mousedown", stopBubble);
      volControls.addEventListener("touchstart", stopBubble, { passive: true });
      volControls.addEventListener("pointerdown", stopBubble);
      volControls.addEventListener("click", stopBubble);

      const volSlider = volControls.querySelector(".cqm-vol-slider") as HTMLInputElement | null;
      volSlider?.addEventListener("input", (e) => {
        e.stopPropagation();
        const pct = Number(volSlider.value);
        musicMixer.setMasterVolume(pct / 100, pct > 0);
      });
      volSlider?.addEventListener("keydown", (e) => {
        e.stopPropagation();
      });

      volControls.querySelector(".cqm-vol-down")?.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        musicMixer.stepMasterVolume(-0.05);
      });
      volControls.querySelector(".cqm-vol-up")?.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        musicMixer.stepMasterVolume(0.05);
      });
    }

    this.updateItemStyles(menu);
  }

  private syncAudioDom(menu: ActiveQuickMenu): void {
    const muted = musicMixer.isMuted();
    const volPct = Math.round(musicMixer.getMasterVolume() * 100);

    const muteItemIdx = menu.items.findIndex((i) => i.id === "toggle_mute");
    if (muteItemIdx !== -1) {
      const muteItem = menu.items[muteItemIdx];
      muteItem.icon = muted ? "🔇" : "🔊";
      muteItem.title = muted ? "Unmute Audio" : "Mute Audio";
      muteItem.subtitle = muted ? "Audio is muted — press to unmute" : `Master volume: ${volPct}%`;
      muteItem.trailingLabel = muted ? "MUTED" : "ON";
      muteItem.trailingTone = muted ? "danger" : "active";
      muteItem.accent = muted ? "#f43f5e" : "#22d3ee";

      const muteBtn = menu.containerEl.querySelector('.cqm-item[data-action="toggle_mute"]') as HTMLElement | null;
      if (muteBtn) {
        const iconEl = muteBtn.children[0] as HTMLElement | undefined;
        if (iconEl) iconEl.textContent = muteItem.icon;
        const titleEl = muteBtn.querySelector(".cqm-item-title");
        if (titleEl) titleEl.textContent = muteItem.title;
        const subEl = muteBtn.querySelector(".cqm-item-subtitle");
        if (subEl) subEl.textContent = muteItem.subtitle;
        const trailingEl = muteBtn.children[2] as HTMLElement | undefined;
        if (trailingEl) {
          trailingEl.textContent = muteItem.trailingLabel;
          trailingEl.style.background = muted ? "rgba(244, 63, 94, 0.16)" : "rgba(34, 211, 238, 0.18)";
          trailingEl.style.borderColor = muted ? "rgba(244, 63, 94, 0.45)" : "rgba(34, 211, 238, 0.55)";
          trailingEl.style.color = muted ? "#fda4af" : "#67e8f9";
        }
      }
    }

    const volItemIdx = menu.items.findIndex((i) => i.id === "adjust_volume");
    if (volItemIdx !== -1) {
      const volItem = menu.items[volItemIdx];
      volItem.icon = muted || volPct === 0 ? "🔇" : volPct <= 50 ? "🔉" : "🔊";

      const volBtn = menu.containerEl.querySelector('.cqm-item[data-action="adjust_volume"]') as HTMLElement | null;
      if (volBtn) {
        const iconEl = volBtn.children[0] as HTMLElement | undefined;
        if (iconEl) iconEl.textContent = volItem.icon;
        const slider = volBtn.querySelector(".cqm-vol-slider") as HTMLInputElement | null;
        if (slider && document.activeElement !== slider) {
          slider.value = String(volPct);
        }
        const pctEl = volBtn.querySelector(".cqm-vol-pct");
        if (pctEl) {
          pctEl.textContent = muted ? "MUTE" : `${volPct}%`;
          pctEl.classList.toggle("is-muted", muted);
        }
      }
    }

    this.updateItemStyles(menu);
  }

  private syncMenuRect(menu: ActiveQuickMenu): void {
    const scopeId = menu.options.scopeToViewportPlayerId;
    const isRightDocked = menu.options.dockSide === "right";
    const rect: PlayerViewportRect = isRightDocked
      ? (() => {
        const wrapper = (document.getElementById("canvas-wrapper") ||
          document.querySelector(".canvas-wrapper")) as HTMLElement | null;
        return {
          left: 0,
          top: 0,
          width: wrapper && wrapper.clientWidth > 0 ? wrapper.clientWidth : window.innerWidth,
          height: wrapper && wrapper.clientHeight > 0 ? wrapper.clientHeight : window.innerHeight,
          mode: "single",
          slotIndex: 0,
        };
      })()
      : scopeId && scopeId.length > 0
        ? getPlayerViewportRect(scopeId, menu.options.playerNumber)
        : getFullCanvasRect();

    const prev = menu.lastRect;
    const rectChanged =
      !prev ||
      prev.left !== rect.left ||
      prev.top !== rect.top ||
      prev.width !== rect.width ||
      prev.height !== rect.height ||
      prev.mode !== rect.mode;

    if (!rectChanged) return;

    menu.lastRect = rect;
    const s = menu.containerEl.style;
    s.left = `${rect.left}px`;
    s.top = `${rect.top}px`;
    s.width = `${rect.width}px`;
    s.height = `${rect.height}px`;

    const density: "full" | "split" | "compact" =
      rect.mode === "quad" || rect.height < 420 || rect.width < 430
        ? "compact"
        : rect.mode === "split2" || rect.width < 640
          ? "split"
          : "full";

    menu.containerEl.dataset.density = density;
    if (menu.lastDensity !== null && menu.lastDensity !== density) {
      menu.lastDensity = density;
      this.renderMenuContent(menu);
    } else {
      menu.lastDensity = density;
    }
  }

  private moveSelection(menu: ActiveQuickMenu, delta: number): void {
    if (menu.items.length === 0) return;
    menu.selectedIndex = (menu.selectedIndex + delta + menu.items.length) % menu.items.length;
    this.updateItemStyles(menu);
  }

  private updateItemStyles(menu: ActiveQuickMenu): void {
    const buttons = menu.containerEl.querySelectorAll(".cqm-item");
    buttons.forEach((btn, idx) => {
      const el = btn as HTMLElement;
      const item = menu.items[idx];
      if (!item) return;
      const isSelected = idx === menu.selectedIndex;
      el.style.borderColor = isSelected ? item.accent : "rgba(148, 163, 184, 0.22)";
      el.style.background = isSelected ? "rgba(30, 41, 59, 0.96)" : "rgba(15, 23, 42, 0.75)";
      el.style.boxShadow = isSelected
        ? `0 0 16px ${item.accent}44, inset 0 0 10px ${item.accent}22`
        : "none";
      el.style.transform = isSelected ? "translateX(2px) scale(1.01)" : "translateX(0) scale(1.0)";
    });
  }

  private activateSelected(menu: ActiveQuickMenu): void {
    this.syncLivePermissions(menu);
    const item = menu.items[menu.selectedIndex];
    const opts = menu.options;
    if (!item) return;

    if (item.id === "change_map") {
      menu.view = "change_map";
      menu.selectedIndex = 0;
      this.renderMenuContent(menu);
      return;
    }

    if (item.id === "back") {
      menu.view = "main";
      menu.selectedIndex = 0;
      this.renderMenuContent(menu);
      return;
    }

    if (item.id === "select_map_target") {
      if (!opts.canChangeMap) return;
      const targetMapId = item.targetMapId;
      if (!targetMapId) return;
      this.close(menu.key);
      opts.onSelectMap(targetMapId);
      return;
    }

    if (item.disabled) return;

    if (item.id === "switch_mode") {
      const targetMode: "local" | "online" = opts.currentMode === "online" ? "local" : "online";
      this.close(menu.key);
      opts.onSwitchMode(targetMode);
    } else if (item.id === "respawn") {
      this.close(menu.key);
      opts.onRespawn();
    } else if (item.id === "remove_self") {
      this.close(menu.key);
      opts.onRemoveSelf();
    } else if (item.id === "remove_players") {
      if (!opts.canRemovePlayers) return;
      menu.view = "remove_players";
      menu.selectedIndex = 0;
      this.renderMenuContent(menu);
    } else if (item.id === "remove_player_target") {
      if (!opts.canRemovePlayers) return;
      const targetId = item.targetPlayerId;
      if (!targetId) return;
      const removingSelf = Boolean(opts.selfPlayerId && targetId === opts.selfPlayerId);
      if (removingSelf) {
        this.close(menu.key);
        opts.onRemovePlayer(targetId);
      } else {
        opts.onRemovePlayer(targetId);
        if (this.activeMenus.get(menu.key) === menu) {
          this.syncLivePermissions(menu);
          this.syncMenuRect(menu);
          this.renderMenuContent(menu);
        }
      }
    } else if (item.id === "toggle_mute") {
      musicMixer.toggleMute();
      this.syncAudioDom(menu);
    } else if (item.id === "adjust_volume") {
      musicMixer.cycleVolumePreset();
      this.syncAudioDom(menu);
    } else if (item.id === "refresh_page") {
      this.close(menu.key);
      DeployNotifier.triggerReload();
    } else if (item.id === "more_menus") {
      this.close(menu.key);
      opts.onOpenMoreMenus?.();
    } else {
      this.close(menu.key);
    }
  }

  private ensureLoopsRunning(): void {
    if (!this.keyListener) {
      this.keyListener = (e: KeyboardEvent) => {
        let kbMenu: ActiveQuickMenu | null = null;
        for (const m of this.activeMenus.values()) {
          if (m.options.inputSource === "keyboard") {
            kbMenu = m;
            break;
          }
        }
        if (!kbMenu) return;

        const isSubView = kbMenu.view === "remove_players" || kbMenu.view === "change_map";

        if (e.code === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          if (isSubView) {
            kbMenu.view = "main";
            kbMenu.selectedIndex = 0;
            this.renderMenuContent(kbMenu);
          } else {
            this.close(kbMenu.key);
          }
        } else if (e.code === "Backspace") {
          if (isSubView) {
            e.preventDefault();
            e.stopPropagation();
            kbMenu.view = "main";
            kbMenu.selectedIndex = 0;
            this.renderMenuContent(kbMenu);
          }
        } else if (e.code === "ArrowUp" || e.code === "KeyW") {
          e.preventDefault();
          e.stopPropagation();
          this.moveSelection(kbMenu, -1);
        } else if (e.code === "ArrowDown" || e.code === "KeyS") {
          e.preventDefault();
          e.stopPropagation();
          this.moveSelection(kbMenu, 1);
        } else if (e.code === "ArrowLeft" || e.code === "KeyA") {
          if (kbMenu.items[kbMenu.selectedIndex]?.id === "adjust_volume") {
            e.preventDefault();
            e.stopPropagation();
            musicMixer.stepMasterVolume(-0.05);
          }
        } else if (e.code === "ArrowRight" || e.code === "KeyD") {
          if (kbMenu.items[kbMenu.selectedIndex]?.id === "adjust_volume") {
            e.preventDefault();
            e.stopPropagation();
            musicMixer.stepMasterVolume(0.05);
          }
        } else if (e.code === "Enter" || e.code === "NumpadEnter" || e.code === "Space") {
          e.preventDefault();
          e.stopPropagation();
          if (e.repeat || performance.now() - kbMenu.openedAt < 80) return;
          this.activateSelected(kbMenu);
        }
      };
      window.addEventListener("keydown", this.keyListener, { capture: true });
    }

    if (!this.resizeListener) {
      this.resizeListener = () => {
        for (const menu of this.activeMenus.values()) {
          this.syncMenuRect(menu);
        }
      };
      window.addEventListener("resize", this.resizeListener);
    }

    if (!this.mixerUnsubscribe) {
      this.mixerUnsubscribe = musicMixer.subscribe(() => {
        for (const menu of this.activeMenus.values()) {
          if (menu.view === "main") {
            this.syncAudioDom(menu);
          }
        }
      });
    }

    if (this.pollRafId === null) {
      const tick = () => {
        if (this.activeMenus.size === 0) {
          this.pollRafId = null;
          return;
        }
        const now = performance.now();
        const isHiddenOrUnfocused =
          typeof document !== "undefined" && (document.hidden || !document.hasFocus());
        const charSelect = CharacterSelectModal.getInstance();

        for (const menu of Array.from(this.activeMenus.values())) {
          if (this.activeMenus.get(menu.key) !== menu) continue;

          this.syncMenuRect(menu);

          if (menu.options.inputSource === "gamepad") {
            const slotIdx = menu.options.gamepadSlotIndex;
            if (typeof slotIdx === "number" && charSelect.isOpenForGamepad(slotIdx)) {
              this.close(menu.key);
              continue;
            }
            const gp = this.readGamepadForMenu(menu);
            if (isHiddenOrUnfocused) {
              menu.prevMenuPressed = this.isButtonDown(gp, 9);
              menu.prevCancelPressed = this.isButtonDown(gp, 1);
              menu.prevConfirmPressed = this.isButtonDown(gp, 0);
              menu.lastNavDir = 0;
              menu.nextNavRepeatAt = 0;
              menu.lastHorizDir = 0;
              menu.nextHorizRepeatAt = 0;
              continue;
            }

            // 1. Menu / Burger button (button 9) toggles menu closed on fresh press
            const menuDown = this.isButtonDown(gp, 9);
            if (menu.awaitingMenuRelease) {
              if (!menuDown) menu.awaitingMenuRelease = false;
              menu.prevMenuPressed = menuDown;
            } else {
              const cleanMenuEdge = menuDown && !menu.prevMenuPressed && now - menu.openedAt >= 150;
              menu.prevMenuPressed = menuDown;
              if (cleanMenuEdge) {
                this.close(menu.key);
                continue;
              }
            }

            // 2. B / Circle (button 1) returns from sub-view or closes menu on fresh press
            const cancelDown = this.isButtonDown(gp, 1);
            if (menu.awaitingCancelRelease) {
              if (!cancelDown) menu.awaitingCancelRelease = false;
              menu.prevCancelPressed = cancelDown;
            } else {
              const cleanCancelEdge = cancelDown && !menu.prevCancelPressed && now - menu.openedAt >= 120;
              menu.prevCancelPressed = cancelDown;
              if (cleanCancelEdge) {
                if (menu.view === "remove_players" || menu.view === "change_map") {
                  menu.view = "main";
                  menu.selectedIndex = 0;
                  this.renderMenuContent(menu);
                } else {
                  this.close(menu.key);
                }
                continue;
              }
            }

            // 3. A / Cross (button 0) activates selected option on fresh press
            const confirmDown = this.isButtonDown(gp, 0);
            if (menu.awaitingConfirmRelease) {
              if (!confirmDown) menu.awaitingConfirmRelease = false;
              menu.prevConfirmPressed = confirmDown;
            } else {
              const cleanConfirmEdge = confirmDown && !menu.prevConfirmPressed && now - menu.openedAt >= 120;
              menu.prevConfirmPressed = confirmDown;
              if (cleanConfirmEdge) {
                this.activateSelected(menu);
                continue;
              }
            }

            // 4. Vertical D-Pad / Left Stick navigation with smooth repeat
            const navDir = this.readVerticalNavDir(gp, menu.lastNavDir);
            if (navDir !== 0) {
              if (navDir !== menu.lastNavDir) {
                this.moveSelection(menu, navDir);
                menu.nextNavRepeatAt = now + 340;
              } else if (now >= menu.nextNavRepeatAt) {
                this.moveSelection(menu, navDir);
                menu.nextNavRepeatAt = now + 150;
              }
            } else {
              menu.nextNavRepeatAt = 0;
            }
            menu.lastNavDir = navDir;

            // 5. Horizontal D-Pad / Left Stick adjusts volume when Volume row is selected
            const horizDir = this.readHorizontalNavDir(gp, menu.lastHorizDir);
            if (horizDir !== 0 && menu.items[menu.selectedIndex]?.id === "adjust_volume") {
              if (horizDir !== menu.lastHorizDir) {
                musicMixer.stepMasterVolume(horizDir * 0.05);
                menu.nextHorizRepeatAt = now + 320;
              } else if (now >= menu.nextHorizRepeatAt) {
                musicMixer.stepMasterVolume(horizDir * 0.05);
                menu.nextHorizRepeatAt = now + 110;
              }
            } else {
              menu.nextHorizRepeatAt = 0;
            }
            menu.lastHorizDir = horizDir;
          } else {
            if (charSelect.isOpen("keyboard")) {
              this.close(menu.key);
              continue;
            }
          }
        }

        if (this.activeMenus.size > 0) {
          this.pollRafId = window.requestAnimationFrame(tick);
        } else {
          this.pollRafId = null;
        }
      };
      this.pollRafId = window.requestAnimationFrame(tick);
    }
  }

  private teardownLoopsIfEmpty(): void {
    if (this.activeMenus.size > 0) return;
    if (this.keyListener) {
      window.removeEventListener("keydown", this.keyListener, { capture: true });
      this.keyListener = null;
    }
    if (this.resizeListener) {
      window.removeEventListener("resize", this.resizeListener);
      this.resizeListener = null;
    }
    if (this.mixerUnsubscribe) {
      this.mixerUnsubscribe();
      this.mixerUnsubscribe = null;
    }
    if (this.pollRafId !== null) {
      window.cancelAnimationFrame(this.pollRafId);
      this.pollRafId = null;
    }
  }

  public close(menuKey?: string): void {
    if (menuKey === undefined) {
      for (const k of Array.from(this.activeMenus.keys())) {
        this.close(k);
      }
      return;
    }

    const menu = this.activeMenus.get(menuKey);
    if (!menu) return;

    this.activeMenus.delete(menuKey);
    const now = performance.now();
    this.closedAtByKey.set(menuKey, now);
    this.lastClosedAt = now;
    if (menu.options.inputSource === "gamepad" && typeof menu.options.gamepadSlotIndex === "number") {
      this.closedAtByGamepad.set(menu.options.gamepadSlotIndex, now);
    } else if (menu.options.inputSource === "keyboard") {
      this.keyboardClosedAt = now;
    }

    menu.containerEl.remove();
    this.teardownLoopsIfEmpty();
    menu.options.onClose?.();
  }

  public closeByPlayerId(playerId: string): void {
    for (const [k, menu] of Array.from(this.activeMenus.entries())) {
      if (
        k === playerId ||
        menu.options.selfPlayerId === playerId ||
        menu.options.scopeToViewportPlayerId === playerId
      ) {
        this.close(k);
      }
    }
  }
}
