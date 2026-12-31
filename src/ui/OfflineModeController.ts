/**
 * OfflineModeController
 * Manages offline startup detection, locking multiplayer modes while offline,
 * watching for connectivity restoration, and prompting users to refresh for
 * the latest build when returning online.
 */

import type { GameModeType } from "../network/GameModeUrl.js";
import { DeployNotifier } from "./DeployNotifier.js";

const CACHED_DEPLOY_ID_KEY = "pcg_cached_deploy_id";
const CACHED_COMMIT_KEY = "pcg_cached_commit";
const RECONNECT_POLL_INTERVAL_MS = 8000;

export interface OfflineModeOptions {
  getActiveMode?: () => GameModeType;
  forceLocalMode?: () => void;
}

interface ServerVersionProbeResult {
  ok: boolean;
  deployId?: string;
  commit?: string;
}

export class OfflineModeController {
  private multiplayerLocked = false;
  private bootedOffline = false;
  private pendingUpdateRefresh = false;
  private bootDeployId: string | null = null;
  private reconnectTimer: number | null = null;
  private autoHideToastTimer: number | null = null;
  private probeInFlight = false;
  private watcherBound = false;
  private onlineOfflineListenerBound = false;
  private fsListenerBound = false;

  private pillEl: HTMLElement | null = null;
  private toastEl: HTMLElement | null = null;
  private originalTitles = new Map<HTMLElement, string>();

  private getActiveMode: () => GameModeType;
  private forceLocalMode: () => void;

  constructor(options: OfflineModeOptions = {}) {
    this.getActiveMode = options.getActiveMode ?? (() => "local");
    this.forceLocalMode = options.forceLocalMode ?? (() => {});
    this.bindFullscreenReparenting();
  }

  public setCallbacks(options: OfflineModeOptions): void {
    if (options.getActiveMode) {
      this.getActiveMode = options.getActiveMode;
    }
    if (options.forceLocalMode) {
      this.forceLocalMode = options.forceLocalMode;
    }
  }

  private getMountContainer(): HTMLElement {
    return (
      (document.fullscreenElement as HTMLElement) ||
      document.getElementById("app-layout") ||
      document.body
    );
  }

  private getPillMountContainer(): HTMLElement {
    return (
      document.getElementById("canvas-status-hud") ||
      (document.querySelector(".canvas-wrapper") as HTMLElement) ||
      this.getMountContainer()
    );
  }

  private bindFullscreenReparenting(): void {
    if (this.fsListenerBound) return;
    this.fsListenerBound = true;

    const handleFsChange = () => {
      const mount = this.getMountContainer();
      if (this.toastEl && this.toastEl.parentElement !== mount) {
        mount.appendChild(this.toastEl);
      }
      const pillMount = this.getPillMountContainer();
      if (this.pillEl && this.pillEl.parentElement !== pillMount) {
        pillMount.appendChild(this.pillEl);
      }
    };

    document.addEventListener("fullscreenchange", handleFsChange);
    document.addEventListener("webkitfullscreenchange", handleFsChange);
    document.addEventListener("mozfullscreenchange", handleFsChange);
    document.addEventListener("MSFullscreenChange", handleFsChange);
  }

  private async probeServerVersion(timeoutMs: number): Promise<ServerVersionProbeResult> {
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = controller
      ? window.setTimeout(() => controller.abort(), timeoutMs)
      : null;

    try {
      const res = await fetch(`/api/version?_t=${Date.now()}`, {
        cache: "no-store",
        headers: { "Cache-Control": "no-cache" },
        signal: controller?.signal,
      });
      if (!res.ok) return { ok: false };
      const data = await res.json();
      const deployId = data?.deployId ? String(data.deployId) : undefined;
      const commit = data?.commit ? String(data.commit) : undefined;
      return { ok: true, deployId, commit };
    } catch {
      return { ok: false };
    } finally {
      if (timer !== null) {
        window.clearTimeout(timer);
      }
    }
  }

  private persistVersion(deployId?: string, commit?: string): void {
    try {
      if (deployId) {
        localStorage.setItem(CACHED_DEPLOY_ID_KEY, deployId);
      }
      if (commit) {
        localStorage.setItem(CACHED_COMMIT_KEY, commit);
      }
    } catch {}
  }

  public async checkInitialConnectivity(): Promise<boolean> {
    this.bindMidSessionOfflineListener();

    if (navigator.onLine === false) {
      this.enterOfflineState(true);
      return false;
    }

    const result = await this.probeServerVersion(2500);
    if (result.ok) {
      this.bootDeployId = result.deployId || null;
      this.persistVersion(result.deployId, result.commit);
      this.setMultiplayerLocked(false);
      this.removePill();
      return true;
    }

    this.enterOfflineState(true);
    return false;
  }

  public isMultiplayerLocked(): boolean {
    return this.multiplayerLocked;
  }

  public isPendingUpdateRefresh(): boolean {
    return this.pendingUpdateRefresh;
  }

  public isBootedOffline(): boolean {
    return this.bootedOffline;
  }

  public notifyBlockedMultiplayerAttempt(): void {
    if (this.pendingUpdateRefresh) {
      this.showReconnectToast(true);
      return;
    }
    this.pulsePill();
  }

  private enterOfflineState(isBoot: boolean): void {
    if (isBoot) {
      this.bootedOffline = true;
    }
    this.pendingUpdateRefresh = false;
    this.setMultiplayerLocked(true);
    this.showOfflinePill();
    this.startReconnectWatcher();
  }

  private bindMidSessionOfflineListener(): void {
    if (this.onlineOfflineListenerBound) return;
    this.onlineOfflineListenerBound = true;

    window.addEventListener("offline", () => {
      // Only lock cleanly when in local mode so active online matches keep their reconnect banner flow
      if (this.getActiveMode() === "local" && !this.multiplayerLocked) {
        this.enterOfflineState(false);
      }
    });
  }

  private getMultiplayerButtons(): HTMLButtonElement[] {
    const ids = [
      "tab-mode-online",
      "tab-mode-boomerang",
      "mobile-mode-online-btn",
      "mobile-mode-boomerang-btn",
    ];
    const buttons: HTMLButtonElement[] = [];
    for (const id of ids) {
      const el = document.getElementById(id) as HTMLButtonElement | null;
      if (el) buttons.push(el);
    }
    return buttons;
  }

  private setMultiplayerLocked(locked: boolean): void {
    this.multiplayerLocked = locked;
    document.documentElement.classList.toggle("app-offline-mode", locked);

    const buttons = this.getMultiplayerButtons();
    for (const btn of buttons) {
      if (!this.originalTitles.has(btn)) {
        this.originalTitles.set(btn, btn.getAttribute("title") || "");
      }
      btn.disabled = locked;
      btn.classList.toggle("mode-offline-disabled", locked);
      btn.setAttribute("aria-disabled", locked ? "true" : "false");
      if (locked) {
        btn.title = this.pendingUpdateRefresh
          ? "Back online — refresh to update and enable multiplayer"
          : "Offline — multiplayer is disabled until you reconnect";
      } else {
        const orig = this.originalTitles.get(btn) || "";
        if (orig) {
          btn.title = orig;
        } else {
          btn.removeAttribute("title");
        }
      }
    }

    if (locked && this.getActiveMode() !== "local") {
      this.forceLocalMode();
    }
  }

  private showOfflinePill(): void {
    if (!this.pillEl) {
      const pill = document.createElement("button");
      pill.id = "offline-status-pill";
      pill.type = "button";
      pill.className = "offline-status-pill";
      pill.addEventListener("click", () => {
        if (this.pendingUpdateRefresh) {
          DeployNotifier.triggerReload();
        } else {
          this.probeReconnection();
        }
      });
      this.pillEl = pill;
      this.getPillMountContainer().appendChild(pill);
    }

    this.pillEl.classList.remove("refresh-ready");
    this.pillEl.innerHTML = `<span class="offline-pill-dot"></span><span>📡 Offline · Local Only</span>`;
    this.pillEl.title = "No server connection. Tap to retry.";
  }

  private showRefreshReadyPill(): void {
    if (!this.pillEl) {
      this.showOfflinePill();
    }
    if (!this.pillEl) return;

    this.pillEl.classList.add("refresh-ready");
    this.pillEl.innerHTML = `<span class="offline-pill-dot ready"></span><span>🔄 Online · Refresh to Update</span>`;
    this.pillEl.title = "Connection restored. Tap to refresh for latest version and enable multiplayer.";
  }

  private pulsePill(): void {
    if (!this.pillEl) return;
    this.pillEl.classList.remove("pulse-attention");
    void this.pillEl.offsetWidth;
    this.pillEl.classList.add("pulse-attention");
    window.setTimeout(() => {
      this.pillEl?.classList.remove("pulse-attention");
    }, 650);
  }

  private removePill(): void {
    if (this.pillEl) {
      this.pillEl.remove();
      this.pillEl = null;
    }
  }

  private startReconnectWatcher(): void {
    if (!this.watcherBound) {
      this.watcherBound = true;
      window.addEventListener("online", () => {
        if (this.multiplayerLocked || this.pendingUpdateRefresh) {
          this.probeReconnection();
        }
      });
      document.addEventListener("visibilitychange", () => {
        if (
          document.visibilityState === "visible" &&
          (this.multiplayerLocked || this.pendingUpdateRefresh) &&
          navigator.onLine !== false
        ) {
          this.probeReconnection();
        }
      });
    }

    this.stopReconnectTimer();
    this.reconnectTimer = window.setInterval(() => {
      if (navigator.onLine !== false && (this.multiplayerLocked || this.pendingUpdateRefresh)) {
        this.probeReconnection();
      }
    }, RECONNECT_POLL_INTERVAL_MS);
  }

  private stopReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      window.clearInterval(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private async probeReconnection(): Promise<void> {
    if (this.probeInFlight) return;
    if (navigator.onLine === false) return;

    this.probeInFlight = true;
    try {
      const result = await this.probeServerVersion(3000);
      if (!result.ok) return;

      this.stopReconnectTimer();

      // Trigger background Service Worker check so fresh build assets download right away
      try {
        navigator.serviceWorker?.getRegistration().then((reg) => reg?.update()).catch(() => {});
      } catch {}

      let cachedDeployId: string | null = this.bootDeployId;
      if (!cachedDeployId) {
        try {
          cachedDeployId = localStorage.getItem(CACHED_DEPLOY_ID_KEY);
        } catch {}
      }

      const hasUpdate = Boolean(
        result.deployId && (!cachedDeployId || result.deployId !== cachedDeployId)
      );

      if (hasUpdate) {
        this.pendingUpdateRefresh = true;
        this.setMultiplayerLocked(true);
        this.showRefreshReadyPill();
        this.showReconnectToast(true);
      } else {
        this.persistVersion(result.deployId, result.commit);
        this.pendingUpdateRefresh = false;
        this.bootedOffline = false;
        this.setMultiplayerLocked(false);
        this.removePill();
        this.showReconnectToast(false);
      }
    } finally {
      this.probeInFlight = false;
    }
  }

  private clearAutoHideToast(): void {
    if (this.autoHideToastTimer !== null) {
      window.clearTimeout(this.autoHideToastTimer);
      this.autoHideToastTimer = null;
    }
  }

  private hideToast(): void {
    this.clearAutoHideToast();
    if (!this.toastEl) return;
    const el = this.toastEl;
    this.toastEl = null;
    el.classList.add("closing");
    window.setTimeout(() => {
      el.remove();
    }, 260);
  }

  private showReconnectToast(needsRefresh: boolean): void {
    this.clearAutoHideToast();
    if (this.toastEl) {
      this.toastEl.remove();
      this.toastEl = null;
    }

    const toast = document.createElement("div");
    toast.id = "offline-reconnect-toast";
    toast.className = `offline-reconnect-toast ${needsRefresh ? "needs-refresh" : "online-ready"}`;
    toast.setAttribute("role", "status");
    toast.setAttribute("aria-live", "polite");

    const title = needsRefresh
      ? "Back Online — Update Ready"
      : "Back Online — Multiplayer Enabled";
    const desc = needsRefresh
      ? "Refresh to load the latest changes and enable Online Multiplayer."
      : "Connection restored. You're up to date — refresh anytime or jump straight into Online Room.";
    const refreshLabel = needsRefresh ? "🔄 Refresh Now" : "🔄 Refresh";

    toast.innerHTML = `
      <div class="offline-toast-content">
        <span class="offline-toast-icon">${needsRefresh ? "🔄" : "🌐"}</span>
        <div class="offline-toast-body">
          <div class="offline-toast-title">${title}</div>
          <div class="offline-toast-desc">${desc}</div>
        </div>
        <div class="offline-toast-actions">
          <button type="button" class="offline-toast-btn refresh" id="btn-offline-toast-refresh">${refreshLabel}</button>
          <button type="button" class="offline-toast-close" id="btn-offline-toast-dismiss" aria-label="Dismiss" title="Dismiss">✕</button>
        </div>
      </div>
    `;

    this.getMountContainer().appendChild(toast);
    this.toastEl = toast;

    toast.querySelector("#btn-offline-toast-refresh")?.addEventListener("click", () => {
      DeployNotifier.triggerReload();
    });

    toast.querySelector("#btn-offline-toast-dismiss")?.addEventListener("click", () => {
      this.hideToast();
    });

    if (!needsRefresh) {
      this.autoHideToastTimer = window.setTimeout(() => {
        this.hideToast();
      }, 10000);
    }
  }
}
