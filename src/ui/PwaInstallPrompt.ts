/**
 * PwaInstallPrompt
 * Cross-platform PWA install prompt toast and iOS manual install guide.
 * Strictly stays hidden whenever the app is already running as an installed PWA.
 */

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

const DISMISS_STORAGE_KEY = "pcg_pwa_install_dismissed_at";
const DISMISS_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

export function isRunningAsPwa(): boolean {
  try {
    return Boolean(
      (window.navigator as any).standalone === true ||
      window.matchMedia?.("(display-mode: standalone)").matches ||
      window.matchMedia?.("(display-mode: fullscreen)").matches ||
      window.matchMedia?.("(display-mode: minimal-ui)").matches ||
      window.matchMedia?.("(display-mode: window-controls-overlay)").matches ||
      document.referrer.startsWith("android-app://")
    );
  } catch {
    return false;
  }
}

function isIosDevice(): boolean {
  try {
    const ua = navigator.userAgent || "";
    const isStandardIos = /iPad|iPhone|iPod/.test(ua);
    const isIpadOs = navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;
    return (isStandardIos || isIpadOs) && !(window as any).MSStream;
  } catch {
    return false;
  }
}

function isIosTopBarBrowser(): boolean {
  const ua = navigator.userAgent || "";
  return /CriOS|EdgiOS|FxiOS/i.test(ua);
}

function wasRecentlyDismissed(): boolean {
  try {
    const raw = localStorage.getItem(DISMISS_STORAGE_KEY);
    if (!raw) return false;
    const ts = Number(raw);
    if (!Number.isFinite(ts) || ts <= 0) return false;
    return Date.now() - ts < DISMISS_COOLDOWN_MS;
  } catch {
    return false;
  }
}

function recordDismissal(): void {
  try {
    localStorage.setItem(DISMISS_STORAGE_KEY, String(Date.now()));
  } catch {}
}

export class PwaInstallPrompt {
  private deferredPrompt: BeforeInstallPromptEvent | null = null;
  private toastEl: HTMLElement | null = null;
  private modalEl: HTMLElement | null = null;
  private showTimer: number | null = null;
  private readonly isIos: boolean;
  private readonly mobileInstallBtn: HTMLElement | null;

  constructor() {
    this.isIos = isIosDevice();
    this.mobileInstallBtn = document.getElementById("mobile-btn-install-pwa");

    // Never show install prompts or buttons when already launched as an installed PWA
    if (isRunningAsPwa()) {
      this.setMobileButtonVisible(false);
      return;
    }

    this.bindEvents();

    // iOS never fires beforeinstallprompt; offer the manual Share -> Add to Home Screen flow
    if (this.isIos) {
      this.setMobileButtonVisible(true);
      if (!wasRecentlyDismissed()) {
        this.scheduleToast(2500);
      }
    }
  }

  private getMountContainer(): HTMLElement {
    return (
      (document.fullscreenElement as HTMLElement) ||
      document.getElementById("app-layout") ||
      document.body
    );
  }

  private setMobileButtonVisible(visible: boolean): void {
    if (this.mobileInstallBtn) {
      this.mobileInstallBtn.classList.toggle("hidden", !visible);
    }
  }

  private scheduleToast(delayMs: number): void {
    if (this.showTimer !== null) {
      window.clearTimeout(this.showTimer);
    }
    this.showTimer = window.setTimeout(() => {
      this.showTimer = null;
      if (!isRunningAsPwa() && !wasRecentlyDismissed()) {
        this.showToast();
      }
    }, delayMs);
  }

  private bindEvents(): void {
    window.addEventListener("beforeinstallprompt", (event: Event) => {
      if (isRunningAsPwa()) return;
      event.preventDefault();
      this.deferredPrompt = event as BeforeInstallPromptEvent;
      this.setMobileButtonVisible(true);
      if (!wasRecentlyDismissed()) {
        this.scheduleToast(2000);
      }
    });

    window.addEventListener("appinstalled", () => {
      this.deferredPrompt = null;
      this.cleanupAll();
    });

    const handleDisplayModeChange = () => {
      if (isRunningAsPwa()) {
        this.deferredPrompt = null;
        this.cleanupAll();
      }
    };

    window.matchMedia?.("(display-mode: standalone)")?.addEventListener?.("change", handleDisplayModeChange);
    window.matchMedia?.("(display-mode: fullscreen)")?.addEventListener?.("change", handleDisplayModeChange);

    const handleFsChange = () => {
      const mount = this.getMountContainer();
      if (this.toastEl && this.toastEl.parentElement !== mount) {
        mount.appendChild(this.toastEl);
      }
      if (this.modalEl && this.modalEl.parentElement !== mount) {
        mount.appendChild(this.modalEl);
      }
    };

    document.addEventListener("fullscreenchange", handleFsChange);
    document.addEventListener("webkitfullscreenchange", handleFsChange);
    document.addEventListener("mozfullscreenchange", handleFsChange);
    document.addEventListener("MSFullscreenChange", handleFsChange);

    this.mobileInstallBtn?.addEventListener("click", () => {
      const mobileMenu = document.getElementById("mobile-expanded-menu");
      mobileMenu?.classList.add("hidden");
      this.triggerInstall();
    });
  }

  public showToast(): void {
    if (isRunningAsPwa() || this.toastEl) return;

    const subtitle = this.isIos
      ? "Play fullscreen from your Home Screen"
      : "Add to your device for fullscreen play";

    const toast = document.createElement("div");
    toast.id = "pwa-install-toast";
    toast.className = "pwa-install-toast";
    toast.setAttribute("role", "status");
    toast.setAttribute("aria-live", "polite");
    toast.innerHTML = `
      <div class="pwa-install-toast-content">
        <img src="/icon-192.png" alt="Power Creature" class="pwa-install-toast-icon" />
        <div class="pwa-install-toast-body">
          <div class="pwa-install-toast-title">Install Power Creature</div>
          <div class="pwa-install-toast-desc">${subtitle}</div>
        </div>
        <div class="pwa-install-toast-actions">
          <button type="button" class="pwa-install-toast-btn" id="btn-pwa-toast-install">Install</button>
          <button type="button" class="pwa-install-toast-close" id="btn-pwa-toast-dismiss" aria-label="Dismiss install prompt" title="Dismiss">✕</button>
        </div>
      </div>
    `;

    this.getMountContainer().appendChild(toast);
    this.toastEl = toast;

    toast.querySelector("#btn-pwa-toast-install")?.addEventListener("click", () => {
      this.triggerInstall();
    });

    toast.querySelector("#btn-pwa-toast-dismiss")?.addEventListener("click", () => {
      recordDismissal();
      this.hideToast();
    });
  }

  private hideToast(): void {
    if (!this.toastEl) return;
    const el = this.toastEl;
    this.toastEl = null;
    el.classList.add("closing");
    window.setTimeout(() => {
      el.remove();
    }, 260);
  }

  public async triggerInstall(): Promise<void> {
    if (isRunningAsPwa()) {
      this.cleanupAll();
      return;
    }

    if (this.deferredPrompt) {
      const promptEvent = this.deferredPrompt;
      this.deferredPrompt = null;
      try {
        await promptEvent.prompt();
        const choice = await promptEvent.userChoice;
        if (choice.outcome === "accepted") {
          this.cleanupAll();
        } else {
          this.hideToast();
        }
      } catch {
        this.hideToast();
      }
      return;
    }

    if (this.isIos) {
      this.hideToast();
      this.showIosGuideModal();
    }
  }

  private showIosGuideModal(): void {
    if (isRunningAsPwa()) return;
    if (this.modalEl) {
      this.modalEl.classList.remove("hidden");
      return;
    }

    const shareLocation = isIosTopBarBrowser()
      ? "top-right address bar"
      : "bottom Safari toolbar (or top bar on iPad)";

    const shareSvg = `
      <svg class="pwa-inline-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M12 3v12" />
        <path d="m7 8 5-5 5 5" />
        <path d="M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6" />
      </svg>
    `;

    const addSvg = `
      <svg class="pwa-inline-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <rect x="3" y="3" width="18" height="18" rx="4" />
        <path d="M12 8v8" />
        <path d="M8 12h8" />
      </svg>
    `;

    const modal = document.createElement("div");
    modal.id = "pwa-ios-guide-modal";
    modal.className = "view-settings-panel";
    modal.innerHTML = `
      <div class="view-settings-card pwa-ios-modal-card" role="dialog" aria-modal="true" aria-labelledby="pwa-ios-modal-title">
        <div class="view-settings-header">
          <div class="view-settings-title">
            <img src="/icon-192.png" alt="Power Creature" class="pwa-ios-modal-icon" />
            <span id="pwa-ios-modal-title">Install on iPhone / iPad</span>
          </div>
          <button type="button" id="btn-close-pwa-ios-modal" class="btn-close-panel" title="Close (Esc)">✕</button>
        </div>
        <div class="pwa-ios-modal-body">
          <p class="pwa-ios-modal-intro">iOS installs web apps from the Share menu:</p>
          <ol class="pwa-ios-steps">
            <li>
              <span class="pwa-step-num">1</span>
              <span class="pwa-step-text">Tap the <span class="pwa-icon-chip">${shareSvg} Share</span> button in the ${shareLocation}.</span>
            </li>
            <li>
              <span class="pwa-step-num">2</span>
              <span class="pwa-step-text">Scroll down and tap <span class="pwa-icon-chip">${addSvg} Add to Home Screen</span>.</span>
            </li>
            <li>
              <span class="pwa-step-num">3</span>
              <span class="pwa-step-text">Tap <strong>Add</strong> in the top right, then launch <strong>Power Creature</strong> from your Home Screen.</span>
            </li>
          </ol>
          <div class="pwa-ios-modal-footer">
            <button type="button" id="btn-pwa-ios-got-it" class="pwa-install-toast-btn pwa-ios-got-it-btn">Got it</button>
          </div>
        </div>
      </div>
    `;

    const closeModal = () => {
      modal.classList.add("hidden");
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !modal.classList.contains("hidden")) {
        closeModal();
      }
    };

    modal.querySelector("#btn-close-pwa-ios-modal")?.addEventListener("click", closeModal);
    modal.querySelector("#btn-pwa-ios-got-it")?.addEventListener("click", closeModal);
    modal.addEventListener("click", (event) => {
      if (event.target === modal) {
        closeModal();
      }
    });
    document.addEventListener("keydown", handleKeyDown);

    this.getMountContainer().appendChild(modal);
    this.modalEl = modal;
  }

  private cleanupAll(): void {
    if (this.showTimer !== null) {
      window.clearTimeout(this.showTimer);
      this.showTimer = null;
    }
    this.hideToast();
    if (this.modalEl) {
      this.modalEl.classList.add("hidden");
    }
    this.setMobileButtonVisible(false);
  }
}
