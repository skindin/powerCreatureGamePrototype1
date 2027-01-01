import { musicMixer } from "../audio/MusicMixer.js";

/**
 * HeaderAudioControls: Compact Mute & Volume buttons inside `.top-bar-right`
 * (strictly shown on PC aspect ratios via CSS) with a fixed-position volume popover
 * mounted outside `.top-bar` so `overflow: hidden` never clips it.
 */
export class HeaderAudioControls {
  private static initialized = false;
  private static popoverOpen = false;

  public static init(): void {
    if (HeaderAudioControls.initialized || typeof document === "undefined") return;
    HeaderAudioControls.initialized = true;

    const wrapperEl = document.getElementById("header-audio-controls") as HTMLElement | null;
    const muteBtn = document.getElementById("btn-header-mute") as HTMLButtonElement | null;
    const muteIcon = document.getElementById("header-mute-icon") as HTMLElement | null;
    const volBtn = document.getElementById("btn-header-volume") as HTMLButtonElement | null;
    const volIcon = document.getElementById("header-vol-icon") as HTMLElement | null;
    const volText = document.getElementById("header-vol-text") as HTMLElement | null;

    const popover = document.getElementById("header-volume-popover") as HTMLElement | null;
    const popMuteBtn = document.getElementById("btn-header-pop-mute") as HTMLButtonElement | null;
    const popVolVal = document.getElementById("header-pop-vol-val") as HTMLElement | null;
    const popSlider = document.getElementById("slide-header-volume") as HTMLInputElement | null;
    const popStatus = document.getElementById("header-pop-tracks-status") as HTMLElement | null;
    const popPlayPauseBtn = document.getElementById("btn-header-pop-playpause") as HTMLButtonElement | null;
    const presetBtns = popover
      ? Array.from(popover.querySelectorAll<HTMLButtonElement>("button[data-vol-preset]"))
      : [];

    if (!muteBtn || !volBtn || !popover) return;

    const isHeaderVisible = (): boolean => {
      if (!wrapperEl) return false;
      return window.getComputedStyle(wrapperEl).display !== "none";
    };

    const positionPopover = () => {
      if (!HeaderAudioControls.popoverOpen) return;
      if (!isHeaderVisible()) {
        setPopoverOpen(false);
        return;
      }
      const rect = volBtn.getBoundingClientRect();
      const popWidth = popover.offsetWidth || 240;
      const top = Math.round(rect.bottom + 8);
      const preferredLeft = Math.round(rect.right - popWidth);
      const left = Math.max(8, Math.min(window.innerWidth - popWidth - 8, preferredLeft));
      popover.style.top = `${top}px`;
      popover.style.left = `${left}px`;
      popover.style.right = "auto";
    };

    const setPopoverOpen = (open: boolean) => {
      if (open && !isHeaderVisible()) return;
      HeaderAudioControls.popoverOpen = open;
      popover.classList.toggle("hidden", !open);
      volBtn.classList.toggle("active", open);
      volBtn.setAttribute("aria-expanded", String(open));
      if (open) {
        syncUi();
        positionPopover();
      }
    };

    const syncUi = () => {
      const muted = musicMixer.isMuted();
      const volPct = Math.round(musicMixer.getMasterVolume() * 100);
      const total = musicMixer.getTrackCount();
      const playing = musicMixer.getPlayingCount();

      const icon = muted || volPct === 0 ? "🔇" : volPct <= 50 ? "🔉" : "🔊";

      if (muteIcon) muteIcon.textContent = muted ? "🔇" : "🔊";
      muteBtn.classList.toggle("is-muted", muted);
      muteBtn.title = muted ? "Unmute Music" : "Mute Music (Build Notifications Stay On)";
      muteBtn.setAttribute("aria-pressed", String(muted));

      if (volIcon) volIcon.textContent = icon;
      if (volText) volText.textContent = muted ? "Muted" : `${volPct}%`;
      volBtn.classList.toggle("is-muted", muted);

      if (popMuteBtn) {
        popMuteBtn.textContent = muted ? "🔇 Unmute" : "🔊 Mute";
        popMuteBtn.classList.toggle("is-muted", muted);
      }

      if (popVolVal) {
        popVolVal.textContent = muted ? `Muted (${volPct}%)` : `${volPct}%`;
      }

      if (popSlider && document.activeElement !== popSlider) {
        popSlider.value = String(volPct);
      }

      for (const btn of presetBtns) {
        const preset = Number(btn.dataset.volPreset);
        btn.classList.toggle("active", !muted && Math.abs(volPct - preset) <= 1);
      }

      if (popStatus) {
        const current = musicMixer.getCurrentTrack();
        if (total === 0) {
          popStatus.textContent = "No mixer tracks loaded";
        } else if (playing > 0 && current) {
          popStatus.textContent = `▶ ${current.name} (${current.queuePosition}/${total})`;
        } else {
          popStatus.textContent = `${total} track${total === 1 ? "" : "s"} ready`;
        }
      }

      if (popPlayPauseBtn) {
        popPlayPauseBtn.classList.toggle("hidden", total === 0);
        popPlayPauseBtn.textContent = playing > 0 ? "⏸ Pause" : "▶ Play";
      }
    };

    muteBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      musicMixer.toggleMute();
    });

    volBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      setPopoverOpen(!HeaderAudioControls.popoverOpen);
    });

    popMuteBtn?.addEventListener("click", () => {
      musicMixer.toggleMute();
    });

    popPlayPauseBtn?.addEventListener("click", () => {
      if (musicMixer.hasAnyPlaying()) {
        musicMixer.pauseAll();
      } else {
        musicMixer.playAll();
      }
    });

    if (popSlider) {
      popSlider.addEventListener("keydown", (e) => e.stopPropagation());
      popSlider.addEventListener("keyup", (e) => e.stopPropagation());
      popSlider.addEventListener("input", () => {
        const pct = Number(popSlider.value);
        musicMixer.setMasterVolume(pct / 100, pct > 0);
      });
    }

    for (const btn of presetBtns) {
      btn.addEventListener("click", () => {
        const preset = Number(btn.dataset.volPreset);
        if (!Number.isFinite(preset)) return;
        musicMixer.setMasterVolume(preset / 100, preset > 0);
      });
    }

    document.addEventListener("pointerdown", (e) => {
      if (!HeaderAudioControls.popoverOpen) return;
      const target = e.target as Node | null;
      if (!target) return;
      if (popover.contains(target) || volBtn.contains(target)) return;
      setPopoverOpen(false);
    });

    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && HeaderAudioControls.popoverOpen) {
        setPopoverOpen(false);
      }
    });

    window.addEventListener("resize", () => {
      if (HeaderAudioControls.popoverOpen) {
        positionPopover();
      }
    });

    musicMixer.subscribe(() => {
      syncUi();
      if (HeaderAudioControls.popoverOpen && !isHeaderVisible()) {
        setPopoverOpen(false);
      }
    });

    syncUi();
  }
}
