/**
 * FpsHud: Lightweight live render FPS counter mounted inside `#canvas-status-hud`
 * so it shares a single flexbox row with Ping and Offline/No Internet status pills.
 */
export class FpsHud {
  private containerEl: HTMLElement | null;
  private valueEl: HTMLElement | null;
  private windowStartMs: number = 0;
  private frames: number = 0;
  private lastDisplayedFps: number = -1;
  private lastQuality: "good" | "poor" | "critical" | "" = "";

  constructor(
    containerId: string = "persistent-fps-hud",
    valueId: string = "persistent-fps-val"
  ) {
    if (typeof document === "undefined") {
      this.containerEl = null;
      this.valueEl = null;
      return;
    }

    this.containerEl = document.getElementById(containerId);
    this.valueEl = document.getElementById(valueId);

    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        this.reset();
      }
    });
  }

  public reset(): void {
    this.windowStartMs = 0;
    this.frames = 0;
  }

  public recordFrame(nowMs: number): void {
    if (!this.valueEl) return;

    if (this.windowStartMs === 0) {
      this.windowStartMs = nowMs;
      this.frames = 0;
      return;
    }

    this.frames++;
    const elapsed = nowMs - this.windowStartMs;

    // Ignore absurd pauses (tab switch / debugger breakpoint)
    if (elapsed > 5000) {
      this.windowStartMs = nowMs;
      this.frames = 0;
      return;
    }

    if (elapsed < 250) return;

    const fps = Math.max(0, Math.round((this.frames * 1000) / elapsed));
    this.windowStartMs = nowMs;
    this.frames = 0;

    if (fps !== this.lastDisplayedFps) {
      this.lastDisplayedFps = fps;
      this.valueEl.textContent = `${fps} FPS`;
    }

    const quality: "good" | "poor" | "critical" =
      fps >= 50 ? "good" : fps >= 30 ? "poor" : "critical";

    if (quality !== this.lastQuality && this.containerEl) {
      this.lastQuality = quality;
      this.containerEl.classList.toggle("quality-poor", quality === "poor");
      this.containerEl.classList.toggle("quality-critical", quality === "critical");
    }
  }
}
