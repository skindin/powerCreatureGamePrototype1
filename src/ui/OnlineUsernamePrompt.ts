import { isReservedOrArchetypeName } from "../engine/PlayerNamePolicy.js";
import { prefabManager } from "../engine/prefab/PrefabManager.js";

export interface OnlineUsernamePromptRequest {
  key: string;
  localPlayerId: string | null;
  localJoinOrder: number;
  onlineConnectionOrder: number;
  assignedColor: string;
  deviceLabel?: string;
  defaultUsername: string;
  targetGamepadIndex?: number | null;
  title?: string;
  description?: string;
  onSubmit: (submittedName: string, isCustom: boolean) => void;
}

export interface OnlineUsernamePromptDOM {
  modal: HTMLElement | null;
  closeBtn: HTMLElement | null;
  input: HTMLInputElement | null;
  submitBtn: HTMLElement | null;
  titleEl: HTMLElement | null;
  stepBadgeEl: HTMLElement | null;
  metaEl: HTMLElement | null;
  colorDotEl: HTMLElement | null;
  connectionBadgeEl: HTMLElement | null;
  localDetailEl: HTMLElement | null;
  descEl: HTMLElement | null;
  hintEl: HTMLElement | null;
}

const COLOR_DISPLAY_NAMES: Record<string, string> = {
  "#f59e0b": "Amber Gold",
  "#06b6d4": "Cyan",
  "#10b981": "Emerald",
  "#a855f7": "Violet",
  "#f43f5e": "Rose",
  "#3b82f6": "Blue",
};

export function formatOrdinal(n: number): string {
  const num = Math.max(1, Math.floor(n));
  const mod100 = num % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${num}th`;
  switch (num % 10) {
    case 1:
      return `${num}st`;
    case 2:
      return `${num}nd`;
    case 3:
      return `${num}rd`;
    default:
      return `${num}th`;
  }
}

export function getColorDisplayName(hex: string): string {
  const norm = (hex || "").trim().toLowerCase();
  return COLOR_DISPLAY_NAMES[norm] || hex.toUpperCase();
}

/**
 * Manages sequential one-at-a-time username prompting for local players
 * joining/connecting to an online room.
 */
export class OnlineUsernamePrompt {
  private dom: OnlineUsernamePromptDOM;
  private queue: OnlineUsernamePromptRequest[] = [];
  private activeRequest: OnlineUsernamePromptRequest | null = null;
  private batchTotal: number = 0;
  private batchIndex: number = 0;
  private pollRafId: number | null = null;
  private awaitingGamepadConfirmRelease: boolean = false;
  private prevGamepadConfirmPressed: boolean = false;

  constructor(dom: OnlineUsernamePromptDOM) {
    this.dom = dom;
    this.bindEvents();
  }

  private bindEvents(): void {
    this.dom.submitBtn?.addEventListener("click", () => {
      this.submitActive();
    });
    this.dom.closeBtn?.addEventListener("click", () => {
      this.submitActive();
    });
    this.dom.input?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        this.submitActive("Enter");
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        this.submitActive("Escape");
      }
    });
  }

  public isOpen(): boolean {
    return Boolean(
      this.activeRequest &&
      this.dom.modal &&
      !this.dom.modal.classList.contains("hidden")
    );
  }

  public hasPending(key?: string): boolean {
    if (!key) return Boolean(this.activeRequest || this.queue.length > 0);
    if (this.activeRequest?.key === key) return true;
    return this.queue.some((q) => q.key === key);
  }

  public enqueue(req: OnlineUsernamePromptRequest): void {
    this.enqueueBatch([req]);
  }

  public enqueueBatch(reqs: OnlineUsernamePromptRequest[]): void {
    const added: OnlineUsernamePromptRequest[] = [];
    for (const req of reqs) {
      if (this.hasPending(req.key)) continue;
      added.push(req);
    }
    if (added.length === 0) return;

    if (!this.activeRequest && this.queue.length === 0) {
      this.batchTotal = added.length;
      this.batchIndex = 0;
    } else {
      this.batchTotal += added.length;
    }

    this.queue.push(...added);
    if (!this.activeRequest) {
      this.showNext();
    } else {
      this.refreshStepBadgeAndButton();
    }
  }

  public cancelAll(): void {
    this.queue = [];
    this.activeRequest = null;
    this.batchTotal = 0;
    this.batchIndex = 0;
    this.stopGamepadPoll();
    this.dom.modal?.classList.add("hidden");
  }

  private showNext(): void {
    const next = this.queue.shift() || null;
    this.activeRequest = next;
    if (!next) {
      this.batchTotal = 0;
      this.batchIndex = 0;
      this.stopGamepadPoll();
      this.dom.modal?.classList.add("hidden");
      return;
    }

    this.batchIndex++;
    this.renderActiveRequest(next);
  }

  private refreshStepBadgeAndButton(): void {
    if (!this.activeRequest) return;
    const total = Math.max(this.batchTotal, this.batchIndex + this.queue.length);
    if (this.dom.stepBadgeEl) {
      if (total > 1) {
        this.dom.stepBadgeEl.textContent = `${this.batchIndex} of ${total}`;
        this.dom.stepBadgeEl.classList.remove("hidden");
      } else {
        this.dom.stepBadgeEl.classList.add("hidden");
      }
    }
    if (this.dom.submitBtn) {
      this.dom.submitBtn.textContent = this.queue.length > 0 ? "Done → Next" : "Done";
    }
  }

  private renderActiveRequest(req: OnlineUsernamePromptRequest): void {
    if (!this.dom.modal) {
      const fallbackRaw = req.defaultUsername.trim() || `Player ${req.localJoinOrder}`;
      const isCustom = !isReservedOrArchetypeName(fallbackRaw, prefabManager);
      this.activeRequest = null;
      req.onSubmit(fallbackRaw, isCustom);
      this.showNext();
      return;
    }

    const color = req.assignedColor || "#f59e0b";
    const colorName = getColorDisplayName(color);
    const connNum = Math.max(1, req.onlineConnectionOrder);
    const joinNum = Math.max(1, req.localJoinOrder);

    if (this.dom.titleEl) {
      this.dom.titleEl.textContent = req.title || "Online Username";
    }
    if (this.dom.colorDotEl) {
      this.dom.colorDotEl.style.background = color;
      this.dom.colorDotEl.style.boxShadow = `0 0 8px ${color}`;
    }
    if (this.dom.metaEl) {
      this.dom.metaEl.style.borderColor = `${color}66`;
    }
    if (this.dom.connectionBadgeEl) {
      this.dom.connectionBadgeEl.textContent = `Online #${connNum} (P${connNum}${connNum === 1 ? " · Host" : ""})`;
      this.dom.connectionBadgeEl.style.color = color;
    }
    if (this.dom.localDetailEl) {
      const deviceSuffix = req.deviceLabel ? ` · ${req.deviceLabel}` : "";
      this.dom.localDetailEl.textContent = `Local #${joinNum} (${formatOrdinal(joinNum)} joined${deviceSuffix}) · ${colorName}`;
    }
    if (this.dom.descEl) {
      this.dom.descEl.textContent =
        req.description ||
        `Enter a username for this player, or press Done to use "${req.defaultUsername}":`;
    }
    if (this.dom.hintEl) {
      this.dom.hintEl.textContent =
        typeof req.targetGamepadIndex === "number"
          ? "Press Enter, Done, or Controller (A) to continue"
          : "Press Enter or Done to continue";
    }

    this.refreshStepBadgeAndButton();

    if (this.dom.input) {
      this.dom.input.value = req.defaultUsername;
      this.dom.input.placeholder = req.defaultUsername;
    }

    this.dom.modal.classList.remove("hidden");

    const focusTarget = this.dom.input;
    requestAnimationFrame(() => {
      if (this.activeRequest !== req || !focusTarget) return;
      focusTarget.focus();
      focusTarget.select();
    });

    this.startGamepadPoll(req);
  }

  public confirmActive(confirmKey?: string): void {
    this.submitActive(confirmKey);
  }

  private submitActive(confirmKey?: string): void {
    const req = this.activeRequest;
    if (!req) return;

    const rawInput = this.dom.input ? this.dom.input.value.trim() : "";
    const finalRaw = rawInput.length > 0 ? rawInput : req.defaultUsername;
    const isCustom = !isReservedOrArchetypeName(finalRaw, prefabManager);

    this.activeRequest = null;
    this.stopGamepadPoll();

    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("online-username-confirmed", {
          detail: {
            targetGamepadIndex: req.targetGamepadIndex ?? null,
            confirmKey: confirmKey ?? null,
          },
        })
      );
    }

    try {
      req.onSubmit(finalRaw, isCustom);
    } finally {
      this.showNext();
    }
  }

  private readGamepadConfirm(slotIndex: number): boolean {
    if (typeof navigator === "undefined" || typeof navigator.getGamepads !== "function") {
      return false;
    }
    const gp = navigator.getGamepads()[slotIndex];
    return Boolean(gp && gp.connected && gp.buttons[0]?.pressed);
  }

  private startGamepadPoll(req: OnlineUsernamePromptRequest): void {
    this.stopGamepadPoll();
    if (typeof req.targetGamepadIndex !== "number") return;

    const slotIndex = req.targetGamepadIndex;
    const initiallyDown = this.readGamepadConfirm(slotIndex);
    this.awaitingGamepadConfirmRelease = initiallyDown;
    this.prevGamepadConfirmPressed = initiallyDown;

    const tick = () => {
      if (this.activeRequest !== req) {
        this.pollRafId = null;
        return;
      }
      const down = this.readGamepadConfirm(slotIndex);
      if (this.awaitingGamepadConfirmRelease) {
        if (!down) {
          this.awaitingGamepadConfirmRelease = false;
        }
      } else if (down && !this.prevGamepadConfirmPressed) {
        this.submitActive();
        return;
      }
      this.prevGamepadConfirmPressed = down;
      this.pollRafId = requestAnimationFrame(tick);
    };

    this.pollRafId = requestAnimationFrame(tick);
  }

  private stopGamepadPoll(): void {
    if (this.pollRafId !== null) {
      cancelAnimationFrame(this.pollRafId);
      this.pollRafId = null;
    }
    this.awaitingGamepadConfirmRelease = false;
    this.prevGamepadConfirmPressed = false;
  }
}
