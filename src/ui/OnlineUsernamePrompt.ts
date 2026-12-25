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
  allowCancel?: boolean;
  onSubmit: (submittedName: string, isCustom: boolean) => void;
  onCancel?: () => void;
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
  private static readonly CANCEL_SUPPRESS_MS = 240;
  private dom: OnlineUsernamePromptDOM;
  private queue: OnlineUsernamePromptRequest[] = [];
  private activeRequest: OnlineUsernamePromptRequest | null = null;
  private batchTotal: number = 0;
  private batchIndex: number = 0;
  private pollRafId: number | null = null;
  private activeOpenedAt: number = 0;
  private awaitingGamepadConfirmRelease: boolean = false;
  private prevGamepadConfirmPressed: boolean = false;
  private awaitingGamepadCancelRelease: boolean = false;
  private prevGamepadCancelPressed: boolean = false;
  private cancelClosedAtByGamepad: Map<number, number> = new Map();
  private keyboardCancelClosedAt: number = 0;
  private windowKeyListener: ((e: KeyboardEvent) => void) | null = null;
  private focusedControl: "input" | "done" = "input";
  private lastGamepadNavX: number = 0;
  private lastGamepadNavY: number = 0;

  constructor(dom: OnlineUsernamePromptDOM) {
    this.dom = dom;
    this.bindEvents();
  }

  private bindEvents(): void {
    this.dom.submitBtn?.addEventListener("click", () => {
      this.submitActive();
    });
    this.dom.submitBtn?.addEventListener("focus", () => {
      this.setFocusedControl("done", false);
    });
    this.dom.submitBtn?.addEventListener("mouseenter", () => {
      this.setFocusedControl("done", false);
    });
    this.dom.submitBtn?.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        e.stopPropagation();
        this.submitActive(e.code);
      } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
        e.preventDefault();
        e.stopPropagation();
        this.setFocusedControl("input", true);
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (this.activeRequest?.allowCancel) {
          e.stopImmediatePropagation();
          if ((this.activeRequest.targetGamepadIndex ?? null) === null && !e.repeat) {
            this.cancelActive("Escape");
          }
        } else {
          this.submitActive("Escape");
        }
      }
    });
    this.dom.closeBtn?.addEventListener("click", () => {
      if (this.activeRequest?.allowCancel) {
        this.cancelActive();
      } else {
        this.submitActive();
      }
    });
    this.dom.input?.addEventListener("focus", () => {
      this.setFocusedControl("input", false);
    });
    this.dom.input?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        this.submitActive("Enter");
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (this.activeRequest?.allowCancel) {
          e.stopImmediatePropagation();
          if ((this.activeRequest.targetGamepadIndex ?? null) === null && !e.repeat) {
            this.cancelActive("Escape");
          }
        } else {
          this.submitActive("Escape");
        }
      } else if (
        e.key === "ArrowRight" &&
        this.dom.input &&
        this.dom.input.selectionStart === this.dom.input.value.length &&
        this.dom.input.selectionEnd === this.dom.input.value.length
      ) {
        e.preventDefault();
        e.stopPropagation();
        this.setFocusedControl("done", true);
      }
    });
  }

  private setFocusedControl(control: "input" | "done", focusDom: boolean = true): void {
    this.focusedControl = control;
    if (this.dom.input) {
      if (control === "input") {
        this.dom.input.style.borderColor = "#38bdf8";
        this.dom.input.style.boxShadow = "0 0 0 2px rgba(56, 189, 248, 0.45)";
      } else {
        this.dom.input.style.borderColor = "rgba(56, 189, 248, 0.4)";
        this.dom.input.style.boxShadow = "none";
      }
    }
    if (this.dom.submitBtn) {
      if (control === "done") {
        this.dom.submitBtn.style.boxShadow =
          "0 0 0 2px rgba(255, 255, 255, 0.9), 0 0 12px rgba(56, 189, 248, 0.65)";
        this.dom.submitBtn.style.filter = "brightness(1.12)";
      } else {
        this.dom.submitBtn.style.boxShadow = "none";
        this.dom.submitBtn.style.filter = "none";
      }
    }
    if (focusDom) {
      if (control === "input") {
        this.dom.input?.focus();
      } else {
        this.dom.input?.blur();
        this.dom.submitBtn?.focus();
      }
    }
  }

  public isOpen(): boolean {
    return Boolean(
      this.activeRequest &&
      this.dom.modal &&
      !this.dom.modal.classList.contains("hidden")
    );
  }

  public isOpenForKeyboard(): boolean {
    return this.isOpen() && (this.activeRequest?.targetGamepadIndex ?? null) === null;
  }

  public isOpenForGamepad(slotIndex: number): boolean {
    return this.isOpen() && this.activeRequest?.targetGamepadIndex === slotIndex;
  }

  public isSuppressingGameplayInputForKeyboard(): boolean {
    if (this.isOpenForKeyboard()) return true;
    return performance.now() - this.keyboardCancelClosedAt < OnlineUsernamePrompt.CANCEL_SUPPRESS_MS;
  }

  public isSuppressingGameplayInputForGamepad(slotIndex: number): boolean {
    if (this.isOpenForGamepad(slotIndex)) return true;
    const closedAt = this.cancelClosedAtByGamepad.get(slotIndex) ?? -Infinity;
    return performance.now() - closedAt < OnlineUsernamePrompt.CANCEL_SUPPRESS_MS;
  }

  public isSuppressingCancelButton(slotIndex: number): boolean {
    return this.isSuppressingGameplayInputForGamepad(slotIndex);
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
    this.activeOpenedAt = performance.now();
    const hasGamepad = Boolean(this.readActiveGamepad(req.targetGamepadIndex));
    if (this.dom.hintEl) {
      const cancelSuffix = req.allowCancel
        ? typeof req.targetGamepadIndex === "number"
          ? " · (B) Cancel"
          : " · Esc Cancel"
        : "";
      this.dom.hintEl.textContent =
        hasGamepad || typeof req.targetGamepadIndex === "number"
          ? `Left Stick / D-Pad: Switch field & Done · (A) / Enter: Select${cancelSuffix}`
          : `Press Enter or Done to continue${cancelSuffix}`;
    }

    this.refreshStepBadgeAndButton();

    if (this.dom.input) {
      this.dom.input.value = req.defaultUsername;
      this.dom.input.placeholder = req.defaultUsername;
    }

    this.dom.modal.classList.remove("hidden");
    this.setFocusedControl("input", false);

    const focusTarget = this.dom.input;
    requestAnimationFrame(() => {
      if (this.activeRequest !== req || !focusTarget) return;
      focusTarget.focus();
      focusTarget.select();
      this.setFocusedControl("input", false);
    });

    this.startWindowKeyListener();
    this.startGamepadPoll(req);
  }

  private startWindowKeyListener(): void {
    this.stopWindowKeyListener();
    if (typeof window === "undefined") return;
    this.windowKeyListener = (e: KeyboardEvent) => {
      const req = this.activeRequest;
      if (!req) return;
      if (e.key !== "Escape" && e.code !== "Escape") return;
      if (!req.allowCancel) return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      if ((req.targetGamepadIndex ?? null) === null && !e.repeat) {
        this.cancelActive("Escape");
      }
    };
    window.addEventListener("keydown", this.windowKeyListener, { capture: true });
  }

  private stopWindowKeyListener(): void {
    if (this.windowKeyListener && typeof window !== "undefined") {
      window.removeEventListener("keydown", this.windowKeyListener, { capture: true });
    }
    this.windowKeyListener = null;
  }

  private cancelActive(cancelKey?: string, gamepadIndexOverride?: number | null): void {
    const req = this.activeRequest;
    if (!req) return;

    this.activeRequest = null;
    this.stopGamepadPoll();

    const effectiveGamepadIndex =
      gamepadIndexOverride !== undefined ? gamepadIndexOverride : (req.targetGamepadIndex ?? null);
    if (typeof effectiveGamepadIndex === "number") {
      this.cancelClosedAtByGamepad.set(effectiveGamepadIndex, performance.now());
    } else {
      this.keyboardCancelClosedAt = performance.now();
    }

    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("online-username-cancelled", {
          detail: {
            targetGamepadIndex: effectiveGamepadIndex,
            cancelKey: cancelKey ?? null,
          },
        })
      );
    }

    try {
      req.onCancel?.();
    } finally {
      this.showNext();
    }
  }

  public confirmActive(confirmKey?: string, gamepadIndexOverride?: number | null): void {
    this.submitActive(confirmKey, gamepadIndexOverride);
  }

  private submitActive(confirmKey?: string, gamepadIndexOverride?: number | null): void {
    const req = this.activeRequest;
    if (!req) return;

    const rawInput = this.dom.input ? this.dom.input.value.trim() : "";
    const finalRaw = rawInput.length > 0 ? rawInput : req.defaultUsername;
    const isCustom = !isReservedOrArchetypeName(finalRaw, prefabManager);

    this.activeRequest = null;
    this.stopGamepadPoll();

    const effectiveGamepadIndex =
      gamepadIndexOverride !== undefined ? gamepadIndexOverride : (req.targetGamepadIndex ?? null);

    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("online-username-confirmed", {
          detail: {
            targetGamepadIndex: effectiveGamepadIndex,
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

  private readActiveGamepad(targetSlot: number | null | undefined): Gamepad | null {
    if (typeof navigator === "undefined" || typeof navigator.getGamepads !== "function") {
      return null;
    }
    const pads = navigator.getGamepads();
    if (typeof targetSlot === "number") {
      const gp = pads[targetSlot];
      return gp && gp.connected ? gp : null;
    }
    for (let i = 0; i < pads.length; i++) {
      const gp = pads[i];
      if (gp && gp.connected) return gp;
    }
    return null;
  }

  private readGamepadNavAxes(
    gp: Gamepad | null,
    prevX: number,
    prevY: number
  ): { dx: number; dy: number } {
    if (!gp) return { dx: 0, dy: 0 };

    const dpadLeft = Boolean(gp.buttons[14]?.pressed);
    const dpadRight = Boolean(gp.buttons[15]?.pressed);
    const dpadUp = Boolean(gp.buttons[12]?.pressed);
    const dpadDown = Boolean(gp.buttons[13]?.pressed);
    const stickX = gp.axes[0] ?? 0;
    const stickY = gp.axes[1] ?? 0;

    let dx = 0;
    let xNeutral = true;
    if (dpadLeft || stickX < -0.45) {
      dx = -1;
      xNeutral = false;
    } else if (dpadRight || stickX > 0.45) {
      dx = 1;
      xNeutral = false;
    } else if (Math.abs(stickX) >= 0.25) {
      xNeutral = false;
    }
    const finalDx = dx !== 0 ? dx : xNeutral ? 0 : prevX;

    let dy = 0;
    let yNeutral = true;
    if (dpadUp || stickY < -0.45) {
      dy = -1;
      yNeutral = false;
    } else if (dpadDown || stickY > 0.45) {
      dy = 1;
      yNeutral = false;
    } else if (Math.abs(stickY) >= 0.25) {
      yNeutral = false;
    }
    const finalDy = dy !== 0 ? dy : yNeutral ? 0 : prevY;

    return { dx: finalDx, dy: finalDy };
  }

  private readExactTargetGamepad(targetSlot: number | null | undefined): Gamepad | null {
    if (typeof targetSlot !== "number") return null;
    if (typeof navigator === "undefined" || typeof navigator.getGamepads !== "function") {
      return null;
    }
    const gp = navigator.getGamepads()[targetSlot];
    return gp && gp.connected ? gp : null;
  }

  private startGamepadPoll(req: OnlineUsernamePromptRequest): void {
    this.stopGamepadPoll();
    this.startWindowKeyListener();

    const initialGp = this.readActiveGamepad(req.targetGamepadIndex);
    const initiallyDown = Boolean(initialGp && initialGp.buttons[0]?.pressed);
    const initialCancelGp = this.readExactTargetGamepad(req.targetGamepadIndex);
    const initiallyCancelDown = Boolean(initialCancelGp && initialCancelGp.buttons[1]?.pressed);
    const initNav = this.readGamepadNavAxes(initialGp, 0, 0);
    this.awaitingGamepadConfirmRelease = initiallyDown;
    this.prevGamepadConfirmPressed = initiallyDown;
    this.awaitingGamepadCancelRelease = initiallyCancelDown;
    this.prevGamepadCancelPressed = initiallyCancelDown;
    this.lastGamepadNavX = initNav.dx;
    this.lastGamepadNavY = initNav.dy;

    const tick = () => {
      if (this.activeRequest !== req) {
        this.pollRafId = null;
        return;
      }

      const cancelGp = this.readExactTargetGamepad(req.targetGamepadIndex);
      if (cancelGp) {
        const cancelDown = Boolean(cancelGp.buttons[1]?.pressed);
        if (this.awaitingGamepadCancelRelease) {
          if (!cancelDown) {
            this.awaitingGamepadCancelRelease = false;
          }
          this.prevGamepadCancelPressed = cancelDown;
        } else {
          const cleanCancelEdge =
            Boolean(req.allowCancel) &&
            cancelDown &&
            !this.prevGamepadCancelPressed &&
            performance.now() - this.activeOpenedAt >= 150;
          this.prevGamepadCancelPressed = cancelDown;
          if (cleanCancelEdge) {
            this.cancelActive(undefined, req.targetGamepadIndex ?? null);
            return;
          }
        }
      } else {
        this.awaitingGamepadCancelRelease = false;
        this.prevGamepadCancelPressed = false;
      }

      const gp = this.readActiveGamepad(req.targetGamepadIndex);
      if (gp) {
        if (this.dom.hintEl && typeof req.targetGamepadIndex !== "number") {
          const cancelSuffix = req.allowCancel ? " · Esc Cancel" : "";
          this.dom.hintEl.textContent =
            `Left Stick / D-Pad: Switch field & Done · (A) / Enter: Select${cancelSuffix}`;
        }

        const nav = this.readGamepadNavAxes(gp, this.lastGamepadNavX, this.lastGamepadNavY);
        if (nav.dx !== 0 && nav.dx !== this.lastGamepadNavX) {
          this.setFocusedControl(nav.dx > 0 ? "done" : "input", true);
        } else if (nav.dy !== 0 && nav.dy !== this.lastGamepadNavY) {
          this.setFocusedControl(this.focusedControl === "input" ? "done" : "input", true);
        }
        this.lastGamepadNavX = nav.dx;
        this.lastGamepadNavY = nav.dy;

        const down = Boolean(gp.buttons[0]?.pressed);
        if (this.awaitingGamepadConfirmRelease) {
          if (!down) {
            this.awaitingGamepadConfirmRelease = false;
          }
        } else if (down && !this.prevGamepadConfirmPressed) {
          if (this.focusedControl === "done") {
            this.submitActive(undefined, gp.index);
            return;
          } else {
            this.dom.input?.focus();
            this.dom.input?.click();
          }
        }
        this.prevGamepadConfirmPressed = down;
      } else {
        this.awaitingGamepadConfirmRelease = false;
        this.prevGamepadConfirmPressed = false;
        this.lastGamepadNavX = 0;
        this.lastGamepadNavY = 0;
      }

      this.pollRafId = requestAnimationFrame(tick);
    };

    this.pollRafId = requestAnimationFrame(tick);
  }

  private stopGamepadPoll(): void {
    this.stopWindowKeyListener();
    if (this.pollRafId !== null) {
      cancelAnimationFrame(this.pollRafId);
      this.pollRafId = null;
    }
    this.awaitingGamepadConfirmRelease = false;
    this.prevGamepadConfirmPressed = false;
    this.awaitingGamepadCancelRelease = false;
    this.prevGamepadCancelPressed = false;
    this.lastGamepadNavX = 0;
    this.lastGamepadNavY = 0;
  }
}
