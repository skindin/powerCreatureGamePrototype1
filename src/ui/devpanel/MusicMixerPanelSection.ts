import { musicMixer, type MixerTrackSnapshot } from "../../audio/MusicMixer.js";
import type { DevPanel } from "../DevPanel.js";
import { DevConfigPersistence } from "./DevConfigPersistence.js";

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const whole = Math.floor(sec);
  const mins = Math.floor(whole / 60);
  const rem = whole % 60;
  return `${mins}:${rem.toString().padStart(2, "0")}`;
}

function stopKeyPropagation(el: Element): void {
  el.addEventListener("keydown", (e) => e.stopPropagation());
  el.addEventListener("keyup", (e) => e.stopPropagation());
}

/**
 * Isolated DevPanel section for the Web Audio API Sequential Music Playlist Player.
 * Supports file picker selection, drag-and-drop import, sequential playback with
 * auto-advance, shuffle-on-load, playlist looping, optional single-track loop,
 * track reordering, seek/volume controls, and project persistence for exe Push Data.
 */
export class MusicMixerPanelSection {
  private static boundPanels = new WeakSet<DevPanel>();
  private static draggingSeekIds = new Set<string>();
  private static tickTimers = new WeakMap<DevPanel, ReturnType<typeof setInterval>>();
  private static statusTimer: ReturnType<typeof setTimeout> | null = null;

  public static bindStaticControls(panel: DevPanel): void {
    if (MusicMixerPanelSection.boundPanels.has(panel)) return;
    MusicMixerPanelSection.boundPanels.add(panel);

    const container = (panel as any).container as HTMLElement;
    const section = container.querySelector("#music-mixer-section") as HTMLElement | null;
    const dropzone = container.querySelector("#music-mixer-dropzone") as HTMLElement | null;
    const fileInput = container.querySelector("#input-music-mixer-files") as HTMLInputElement | null;
    const btnSelectFiles = container.querySelector("#btn-mixer-select-files") as HTMLButtonElement | null;

    const btnMasterMute = container.querySelector("#btn-mixer-master-mute") as HTMLButtonElement | null;
    const masterVolSlider = container.querySelector("#slide-mixer-master-vol") as HTMLInputElement | null;
    const btnPrev = container.querySelector("#btn-mixer-prev") as HTMLButtonElement | null;
    const btnPlayAll = container.querySelector("#btn-mixer-play-all") as HTMLButtonElement | null;
    const btnPauseAll = container.querySelector("#btn-mixer-pause-all") as HTMLButtonElement | null;
    const btnNext = container.querySelector("#btn-mixer-next") as HTMLButtonElement | null;
    const btnStopAll = container.querySelector("#btn-mixer-stop-all") as HTMLButtonElement | null;
    const btnClearAll = container.querySelector("#btn-mixer-clear-all") as HTMLButtonElement | null;
    const btnPlaylistLoop = container.querySelector("#btn-mixer-playlist-loop") as HTMLButtonElement | null;
    const btnShuffle = container.querySelector("#btn-mixer-shuffle") as HTMLButtonElement | null;
    const btnAutoPlay = container.querySelector("#btn-mixer-autoplay") as HTMLButtonElement | null;
    const btnSaveProject = container.querySelector("#btn-mixer-save-project") as HTMLButtonElement | null;

    btnSaveProject?.addEventListener("click", async () => {
      if (btnSaveProject.disabled) return;
      btnSaveProject.disabled = true;
      btnSaveProject.textContent = "⏳ Saving...";
      const res = await DevConfigPersistence.saveMusicMixerToProject(panel);
      if (res.ok) {
        MusicMixerPanelSection.showStatus(
          container,
          res.uploaded && res.uploaded > 0
            ? `Saved ${res.uploaded} audio file${res.uploaded === 1 ? "" : "s"} & playlist config! Click Push Data in header.`
            : "Saved playlist config to project! Click Push Data in header.",
          false
        );
      } else if (res.error) {
        MusicMixerPanelSection.showStatus(container, `Save failed: ${res.error}`, true);
      }
      MusicMixerPanelSection.syncMasterControls(container, panel);
    });

    if (masterVolSlider) {
      stopKeyPropagation(masterVolSlider);
      masterVolSlider.addEventListener("input", () => {
        const pct = Number(masterVolSlider.value);
        musicMixer.setMasterVolume(pct / 100, pct > 0);
      });
    }

    btnMasterMute?.addEventListener("click", () => {
      musicMixer.toggleMute();
    });

    btnPrev?.addEventListener("click", () => {
      musicMixer.prevTrack();
    });

    btnPlayAll?.addEventListener("click", () => {
      musicMixer.playAll();
    });

    btnPauseAll?.addEventListener("click", () => {
      musicMixer.pauseAll();
    });

    btnNext?.addEventListener("click", () => {
      musicMixer.nextTrack();
    });

    btnStopAll?.addEventListener("click", () => {
      musicMixer.stopAll();
    });

    btnClearAll?.addEventListener("click", () => {
      musicMixer.clearTracks();
      MusicMixerPanelSection.showStatus(container, "Cleared all tracks", false);
    });

    btnPlaylistLoop?.addEventListener("click", () => {
      musicMixer.setPlaylistLoop(!musicMixer.getPlaylistLoop());
    });

    btnShuffle?.addEventListener("click", () => {
      musicMixer.setShuffleEnabled(!musicMixer.isShuffleEnabled());
    });

    btnAutoPlay?.addEventListener("click", () => {
      musicMixer.setPlaylistAutoPlay(!musicMixer.isPlaylistAutoPlay());
    });

    const handleFiles = (files: FileList | File[] | null | undefined) => {
      if (!files || files.length === 0) return;
      const { added, skipped } = musicMixer.addFiles(files);
      if (added > 0 && skipped > 0) {
        MusicMixerPanelSection.showStatus(
          container,
          `Added ${added} track${added === 1 ? "" : "s"} (${skipped} unsupported skipped)`,
          false
        );
      } else if (added > 0) {
        MusicMixerPanelSection.showStatus(
          container,
          `Added ${added} track${added === 1 ? "" : "s"}`,
          false
        );
      } else if (skipped > 0) {
        MusicMixerPanelSection.showStatus(
          container,
          `Skipped ${skipped} unsupported file${skipped === 1 ? "" : "s"} (use MP3, WAV, OGG, FLAC, M4A, AAC, WebM)`,
          true
        );
      }
    };

    btnSelectFiles?.addEventListener("click", (e) => {
      e.stopPropagation();
      fileInput?.click();
    });

    dropzone?.addEventListener("click", (e) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest("button") || target?.closest("input")) return;
      fileInput?.click();
    });

    dropzone?.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        e.stopPropagation();
        fileInput?.click();
      }
    });

    fileInput?.addEventListener("change", () => {
      handleFiles(fileInput.files);
      fileInput.value = "";
    });

    // Drag-and-drop support (prevent tab navigation when dropping audio files)
    let dragDepth = 0;
    const setDragOver = (active: boolean) => {
      dropzone?.classList.toggle("drag-over", active);
    };

    if (dropzone) {
      dropzone.addEventListener("dragenter", (e) => {
        e.preventDefault();
        e.stopPropagation();
        dragDepth++;
        setDragOver(true);
      });
      dropzone.addEventListener("dragover", (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (e.dataTransfer) {
          e.dataTransfer.dropEffect = "copy";
        }
        setDragOver(true);
      });
      dropzone.addEventListener("dragleave", (e) => {
        e.preventDefault();
        e.stopPropagation();
        dragDepth = Math.max(0, dragDepth - 1);
        if (dragDepth === 0) setDragOver(false);
      });
      dropzone.addEventListener("drop", (e) => {
        e.preventDefault();
        e.stopPropagation();
        dragDepth = 0;
        setDragOver(false);
        handleFiles(e.dataTransfer?.files);
      });
    }

    if (section) {
      section.addEventListener("dragover", (e) => {
        e.preventDefault();
      });
      section.addEventListener("drop", (e) => {
        if (dropzone && e.target instanceof Node && dropzone.contains(e.target)) return;
        e.preventDefault();
        dragDepth = 0;
        setDragOver(false);
        handleFiles(e.dataTransfer?.files);
      });
    }

    // Event delegation on track list for lightweight, stable controls
    const tracksEl = container.querySelector("#music-mixer-tracks") as HTMLElement | null;
    if (tracksEl) {
      tracksEl.addEventListener("click", (e) => {
        const btn = (e.target as HTMLElement | null)?.closest("button[data-mixer-action]") as HTMLButtonElement | null;
        if (!btn) return;
        const action = btn.dataset.mixerAction;
        const trackId = btn.dataset.trackId;
        if (!trackId) return;

        if (action === "play") {
          musicMixer.toggleTrackPlay(trackId);
        } else if (action === "restart") {
          musicMixer.restartTrack(trackId);
        } else if (action === "loop") {
          const track = musicMixer.getTracks().find((t) => t.id === trackId);
          if (track) musicMixer.setTrackLoop(trackId, !track.loop);
        } else if (action === "up") {
          musicMixer.moveTrack(trackId, -1);
        } else if (action === "down") {
          musicMixer.moveTrack(trackId, 1);
        } else if (action === "remove") {
          musicMixer.removeTrack(trackId);
        }
      });

      tracksEl.addEventListener("input", (e) => {
        const input = e.target as HTMLInputElement | null;
        if (!input) return;
        const trackId = input.dataset.trackId;
        if (!trackId) return;

        if (input.classList.contains("mixer-track-vol-slider")) {
          const val = Number(input.value);
          musicMixer.setTrackVolume(trackId, val / 100);
          const pctEl = tracksEl.querySelector(`.mixer-track-vol-val[data-track-id="${trackId}"]`);
          if (pctEl) pctEl.textContent = `${Math.round(val)}%`;
        } else if (input.classList.contains("mixer-track-seek-slider")) {
          MusicMixerPanelSection.draggingSeekIds.add(trackId);
          const sec = Number(input.value);
          const timeEl = tracksEl.querySelector(`.mixer-track-time[data-track-id="${trackId}"]`);
          const track = musicMixer.getTracks().find((t) => t.id === trackId);
          if (timeEl && track) {
            timeEl.textContent = `${formatTime(sec)} / ${formatTime(track.duration)}`;
          }
        }
      });

      tracksEl.addEventListener("change", (e) => {
        const input = e.target as HTMLInputElement | null;
        if (!input || !input.classList.contains("mixer-track-seek-slider")) return;
        const trackId = input.dataset.trackId;
        if (!trackId) return;
        MusicMixerPanelSection.draggingSeekIds.delete(trackId);
        musicMixer.seekTrack(trackId, Number(input.value));
      });

      tracksEl.addEventListener("pointerup", (e) => {
        const input = e.target as HTMLInputElement | null;
        if (input?.dataset.trackId && input.classList.contains("mixer-track-seek-slider")) {
          MusicMixerPanelSection.draggingSeekIds.delete(input.dataset.trackId);
        }
      });

      tracksEl.addEventListener("pointercancel", (e) => {
        const input = e.target as HTMLInputElement | null;
        if (input?.dataset.trackId && input.classList.contains("mixer-track-seek-slider")) {
          MusicMixerPanelSection.draggingSeekIds.delete(input.dataset.trackId);
        }
      });

      stopKeyPropagation(tracksEl);
    }

    musicMixer.subscribe((reason) => {
      MusicMixerPanelSection.syncMasterControls(container, panel);
      if (reason === "tracks") {
        MusicMixerPanelSection.renderTracks(container);
      }
      MusicMixerPanelSection.syncPlaybackTimer(panel, container);
    });
  }

  public static render(panel: DevPanel): void {
    const container = (panel as any).container as HTMLElement;
    MusicMixerPanelSection.syncMasterControls(container, panel);
    MusicMixerPanelSection.renderTracks(container);
    MusicMixerPanelSection.syncPlaybackTimer(panel, container);
  }

  private static showStatus(container: HTMLElement, msg: string, isError: boolean): void {
    const statusEl = container.querySelector("#music-mixer-status") as HTMLElement | null;
    if (!statusEl) return;
    statusEl.textContent = msg;
    statusEl.classList.toggle("is-error", isError);
    statusEl.classList.remove("hidden");
    if (MusicMixerPanelSection.statusTimer) {
      clearTimeout(MusicMixerPanelSection.statusTimer);
    }
    MusicMixerPanelSection.statusTimer = setTimeout(() => {
      statusEl.classList.add("hidden");
      MusicMixerPanelSection.statusTimer = null;
    }, 3500);
  }

  private static syncMasterControls(container: HTMLElement, panel?: DevPanel): void {
    const muted = musicMixer.isMuted();
    const volPct = Math.round(musicMixer.getMasterVolume() * 100);
    const total = musicMixer.getTrackCount();
    const current = musicMixer.getCurrentTrack();
    const isPlaying = musicMixer.hasAnyPlaying();
    const hasUnsaved = musicMixer.hasUnsavedProjectChanges();
    const isOnlineLocked = Boolean(panel?.isOnlineLocked);
    const playlistLoop = musicMixer.getPlaylistLoop();
    const shuffle = musicMixer.isShuffleEnabled();
    const autoPlay = musicMixer.isPlaylistAutoPlay();

    const saveBtn = container.querySelector("#btn-mixer-save-project") as HTMLButtonElement | null;
    if (saveBtn) {
      saveBtn.disabled = isOnlineLocked;
      saveBtn.classList.toggle("has-unsaved", !isOnlineLocked && hasUnsaved);
      saveBtn.textContent = hasUnsaved ? "💾 Save Music Mixer *" : "💾 Save Music Mixer";
    }

    const badgeEl = container.querySelector("#badge-music-mixer-count") as HTMLElement | null;
    if (badgeEl) {
      if (total === 0) {
        badgeEl.textContent = "0 tracks";
      } else if (isPlaying && current) {
        badgeEl.textContent = `▶ ${current.queuePosition}/${total}`;
      } else {
        badgeEl.textContent = `${total} track${total === 1 ? "" : "s"}`;
      }
    }

    const muteBtn = container.querySelector("#btn-mixer-master-mute") as HTMLButtonElement | null;
    if (muteBtn) {
      muteBtn.textContent = muted ? "🔇 Muted" : "🔊 Mute";
      muteBtn.classList.toggle("is-muted", muted);
    }

    const volSlider = container.querySelector("#slide-mixer-master-vol") as HTMLInputElement | null;
    if (volSlider && document.activeElement !== volSlider) {
      volSlider.value = String(volPct);
    }

    const volVal = container.querySelector("#val-mixer-master-vol") as HTMLElement | null;
    if (volVal) {
      volVal.textContent = muted ? `Muted (${volPct}%)` : `${volPct}%`;
    }

    const btnPlaylistLoop = container.querySelector("#btn-mixer-playlist-loop") as HTMLButtonElement | null;
    if (btnPlaylistLoop) {
      btnPlaylistLoop.classList.toggle("is-active", playlistLoop);
      btnPlaylistLoop.setAttribute("aria-pressed", String(playlistLoop));
    }

    const btnShuffle = container.querySelector("#btn-mixer-shuffle") as HTMLButtonElement | null;
    if (btnShuffle) {
      btnShuffle.classList.toggle("is-active", shuffle);
      btnShuffle.setAttribute("aria-pressed", String(shuffle));
    }

    const btnAutoPlay = container.querySelector("#btn-mixer-autoplay") as HTMLButtonElement | null;
    if (btnAutoPlay) {
      btnAutoPlay.classList.toggle("is-active", autoPlay);
      btnAutoPlay.setAttribute("aria-pressed", String(autoPlay));
    }

    const hasTracks = total > 0;
    const btnPrev = container.querySelector("#btn-mixer-prev") as HTMLButtonElement | null;
    const btnPlayAll = container.querySelector("#btn-mixer-play-all") as HTMLButtonElement | null;
    const btnPauseAll = container.querySelector("#btn-mixer-pause-all") as HTMLButtonElement | null;
    const btnNext = container.querySelector("#btn-mixer-next") as HTMLButtonElement | null;
    const btnStopAll = container.querySelector("#btn-mixer-stop-all") as HTMLButtonElement | null;
    const btnClearAll = container.querySelector("#btn-mixer-clear-all") as HTMLButtonElement | null;

    if (btnPrev) btnPrev.disabled = !hasTracks;
    if (btnPlayAll) btnPlayAll.disabled = !hasTracks || isPlaying;
    if (btnPauseAll) btnPauseAll.disabled = !isPlaying;
    if (btnNext) btnNext.disabled = !hasTracks;
    if (btnStopAll) btnStopAll.disabled = !hasTracks;
    if (btnClearAll) btnClearAll.disabled = !hasTracks;
  }

  private static renderTracks(container: HTMLElement): void {
    const tracksEl = container.querySelector("#music-mixer-tracks") as HTMLElement | null;
    if (!tracksEl) return;

    const tracks = musicMixer.getTracks();
    if (tracks.length === 0) {
      tracksEl.innerHTML = `
        <div class="music-mixer-empty">
          No tracks in playlist. Select audio files or drag &amp; drop them above.
        </div>
      `;
      return;
    }

    const shuffle = musicMixer.isShuffleEnabled();
    tracksEl.innerHTML = tracks
      .map((t, idx) => MusicMixerPanelSection.renderTrackCard(t, idx, tracks.length, shuffle))
      .join("");
  }

  private static renderTrackCard(
    track: MixerTrackSnapshot,
    idx: number,
    totalCount: number,
    shuffle: boolean
  ): string {
    const safeId = escapeHtml(track.id);
    const safeName = escapeHtml(track.name);
    const safeFile = escapeHtml(track.fileName);
    const volPct = Math.round(track.volume * 100);
    const currentSec = musicMixer.getTrackCurrentTime(track.id);
    const isReady = track.status === "ready";
    const queueLabel = shuffle ? `Q${track.queuePosition}` : `#${idx + 1}`;
    const queueTitle = shuffle
      ? `Position ${track.queuePosition} in current shuffled queue`
      : `Track #${idx + 1} in playlist`;

    const timeLabel =
      track.status === "loading"
        ? "Decoding..."
        : track.status === "error"
          ? "Error"
          : `${formatTime(currentSec)} / ${formatTime(track.duration)}`;

    const errorHtml =
      track.status === "error" && track.errorMessage
        ? `<div class="music-mixer-track-error">${escapeHtml(track.errorMessage)}</div>`
        : "";

    return `
      <div class="music-mixer-track-card ${track.isPlaying ? "is-playing" : ""} ${track.isCurrent && !track.isPlaying ? "is-current" : ""}" data-track-id="${safeId}">
        <div class="music-mixer-track-top">
          <div class="music-mixer-track-title" title="${safeFile}">
            <span class="music-mixer-track-dot"></span>
            <span class="mixer-queue-idx" title="${queueTitle}">${queueLabel}</span>
            <span class="music-mixer-track-name">${safeName}</span>
            <span class="${track.isSavedToProject ? "mixer-saved-pill" : "mixer-unsaved-pill"}" title="${track.isSavedToProject ? "Saved to project (public/audio/mixer)" : "Local only — click Save Music Mixer to persist & push"}">${track.isSavedToProject ? "Saved" : "Local"}</span>
          </div>
          <span class="music-mixer-track-time mixer-track-time" data-track-id="${safeId}">${timeLabel}</span>
        </div>

        <div class="music-mixer-track-actions">
          <button type="button" class="mixer-chip-btn mixer-play-btn ${track.isPlaying ? "is-active" : ""}" data-mixer-action="play" data-track-id="${safeId}" ${isReady ? "" : "disabled"} title="${track.isPlaying ? "Pause" : "Play this track"}">
            ${track.isPlaying ? "⏸" : "▶"}
          </button>
          <button type="button" class="mixer-chip-btn" data-mixer-action="restart" data-track-id="${safeId}" ${isReady ? "" : "disabled"} title="Restart from beginning">
            ⏮
          </button>
          <button type="button" class="mixer-chip-btn mixer-loop-btn ${track.loop ? "is-active" : ""}" data-mixer-action="loop" data-track-id="${safeId}" title="Repeat this single track continuously (OFF advances to next song)">
            🔁 1
          </button>
          <button type="button" class="mixer-chip-btn mixer-order-btn" data-mixer-action="up" data-track-id="${safeId}" ${idx === 0 ? "disabled" : ""} title="Move track up">
            ▲
          </button>
          <button type="button" class="mixer-chip-btn mixer-order-btn" data-mixer-action="down" data-track-id="${safeId}" ${idx >= totalCount - 1 ? "disabled" : ""} title="Move track down">
            ▼
          </button>
          <button type="button" class="mixer-chip-btn mixer-remove-btn" data-mixer-action="remove" data-track-id="${safeId}" title="Remove track">
            ✕
          </button>
        </div>

        ${errorHtml}

        <div class="music-mixer-slider-row">
          <span class="music-mixer-slider-label">Seek</span>
          <input
            type="range"
            class="mixer-range mixer-track-seek-slider"
            data-track-id="${safeId}"
            min="0"
            max="${isReady ? track.duration.toFixed(2) : "1"}"
            step="0.1"
            value="${isReady ? currentSec.toFixed(2) : "0"}"
            ${isReady ? "" : "disabled"}
          />
        </div>

        <div class="music-mixer-slider-row">
          <span class="music-mixer-slider-label">Vol</span>
          <input
            type="range"
            class="mixer-range mixer-track-vol-slider"
            data-track-id="${safeId}"
            min="0"
            max="100"
            step="1"
            value="${volPct}"
          />
          <span class="music-mixer-slider-val mixer-track-vol-val" data-track-id="${safeId}">${volPct}%</span>
        </div>
      </div>
    `;
  }

  private static syncPlaybackTimer(panel: DevPanel, container: HTMLElement): void {
    const existing = MusicMixerPanelSection.tickTimers.get(panel);
    const shouldRun = musicMixer.hasAnyPlaying();

    if (!shouldRun) {
      if (existing) {
        clearInterval(existing);
        MusicMixerPanelSection.tickTimers.delete(panel);
      }
      return;
    }

    if (existing) return;
    const timer = setInterval(() => {
      if (!musicMixer.hasAnyPlaying()) {
        clearInterval(timer);
        MusicMixerPanelSection.tickTimers.delete(panel);
        return;
      }
      const tracksEl = container.querySelector("#music-mixer-tracks") as HTMLElement | null;
      if (!tracksEl) return;
      for (const track of musicMixer.getTracks()) {
        if (!track.isPlaying || track.status !== "ready") continue;
        if (MusicMixerPanelSection.draggingSeekIds.has(track.id)) continue;
        const sec = musicMixer.getTrackCurrentTime(track.id);
        const timeEl = tracksEl.querySelector(`.mixer-track-time[data-track-id="${track.id}"]`);
        if (timeEl) {
          timeEl.textContent = `${formatTime(sec)} / ${formatTime(track.duration)}`;
        }
        const seekEl = tracksEl.querySelector(
          `.mixer-track-seek-slider[data-track-id="${track.id}"]`
        ) as HTMLInputElement | null;
        if (seekEl && document.activeElement !== seekEl) {
          seekEl.value = sec.toFixed(2);
        }
      }
    }, 250);
    MusicMixerPanelSection.tickTimers.set(panel, timer);
  }
}
