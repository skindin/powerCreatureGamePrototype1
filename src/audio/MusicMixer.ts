/**
 * MusicMixer: Browser-safe Web Audio API multi-track mixer with gapless looping,
 * per-track volume/mute/solo/seek, master volume/mute, localStorage master persistence,
 * and IndexedDB track persistence.
 */

import type { SerializedMusicMixerConfig, SerializedMusicTrackConfig } from "../config/WorldConfig.js";

export type MixerChangeReason = "master" | "tracks";

export interface MixerTrackSnapshot {
  id: string;
  name: string;
  fileName: string;
  sizeBytes: number;
  duration: number;
  volume: number;
  muted: boolean;
  solo: boolean;
  loop: boolean;
  autoPlay: boolean;
  isPlaying: boolean;
  status: "loading" | "ready" | "error";
  errorMessage?: string;
  persistedUrl?: string;
  isSavedToProject: boolean;
}

interface InternalTrack {
  id: string;
  name: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  duration: number;
  volume: number;
  muted: boolean;
  solo: boolean;
  loop: boolean;
  autoPlay: boolean;
  pendingAutoPlay: boolean;
  isPlaying: boolean;
  status: "loading" | "ready" | "error";
  errorMessage?: string;
  persistedUrl?: string;
  rawBlob?: Blob;
  audioBuffer: AudioBuffer | null;
  sourceNode: AudioBufferSourceNode | null;
  gainNode: GainNode | null;
  startedAtCtxTime: number;
  pauseOffsetSec: number;
}

interface PersistedMasterState {
  volume: number;
  muted: boolean;
}

interface PersistedTrackRecord {
  id: string;
  name: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  volume: number;
  muted: boolean;
  solo: boolean;
  loop: boolean;
  blob: Blob;
  addedAt: number;
}

const MASTER_STORAGE_KEY = "pcg_music_mixer_master_v1";
const IDB_NAME = "pcg_music_mixer_db_v1";
const IDB_STORE = "tracks";
const AUDIO_EXT_REGEX = /\.(mp3|wav|ogg|flac|m4a|aac|opus|webm|aiff|aif)$/i;
const VOLUME_PRESETS = [0.25, 0.5, 0.75, 1.0, 0.0];

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

function isBrowserEnv(): boolean {
  return typeof window !== "undefined" && typeof document !== "undefined";
}

function generateTrackId(): string {
  return `trk_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function stripFileExtension(fileName: string): string {
  const idx = fileName.lastIndexOf(".");
  if (idx <= 0) return fileName;
  return fileName.slice(0, idx);
}

function isSupportedAudioFile(file: File): boolean {
  if (file.type && file.type.startsWith("audio/")) return true;
  return AUDIO_EXT_REGEX.test(file.name);
}

export class MusicMixer {
  private static instance: MusicMixer | null = null;

  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private unlockBound: boolean = false;
  private masterVolume: number = 0.75;
  private masterMuted: boolean = false;
  private tracks: InternalTrack[] = [];
  private listeners: Set<(reason: MixerChangeReason) => void> = new Set();
  private idbPromise: Promise<IDBDatabase | null> | null = null;
  private restored: boolean = false;
  private hasStoredMasterState: boolean = false;
  private hasUnsavedChanges: boolean = false;

  private constructor() {
    if (!isBrowserEnv()) return;
    this.loadMasterState();
    this.bindGestureUnlock();
    void this.restorePersistedTracks();
  }

  public static getInstance(): MusicMixer {
    if (!MusicMixer.instance) {
      MusicMixer.instance = new MusicMixer();
    }
    return MusicMixer.instance;
  }

  private loadMasterState(): void {
    try {
      const raw = window.localStorage.getItem(MASTER_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<PersistedMasterState>;
      if (typeof parsed.volume === "number" && Number.isFinite(parsed.volume)) {
        this.masterVolume = clamp01(parsed.volume);
      }
      if (typeof parsed.muted === "boolean") {
        this.masterMuted = parsed.muted;
      }
      this.hasStoredMasterState = true;
    } catch {
      // Ignore storage errors
    }
  }

  private saveMasterState(): void {
    if (!isBrowserEnv()) return;
    try {
      const payload: PersistedMasterState = {
        volume: this.masterVolume,
        muted: this.masterMuted,
      };
      window.localStorage.setItem(MASTER_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage errors
    }
  }

  private ensureAudioContext(): AudioContext | null {
    if (!isBrowserEnv()) return null;
    if (!this.ctx) {
      const AudioCtxCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtxCtor) return null;
      try {
        this.ctx = new AudioCtxCtor();
        this.masterGain = this.ctx.createGain();
        this.masterGain.gain.value = this.masterMuted ? 0 : this.masterVolume;
        this.masterGain.connect(this.ctx.destination);
      } catch {
        this.ctx = null;
        this.masterGain = null;
        return null;
      }
    }
    return this.ctx;
  }

  private bindGestureUnlock(): void {
    if (!isBrowserEnv() || this.unlockBound) return;
    this.unlockBound = true;
    const events: (keyof WindowEventMap)[] = ["pointerdown", "keydown", "touchstart", "click"];
    const unlock = () => {
      const ctx = this.ensureAudioContext();
      if (ctx && ctx.state === "suspended") {
        void ctx.resume().then(() => {
          this.startPendingAutoPlayTracks();
        }).catch(() => {});
      } else if (ctx && ctx.state === "running") {
        this.startPendingAutoPlayTracks();
      }
      const stillPending = this.tracks.some((t) => t.pendingAutoPlay && t.status !== "error");
      if (ctx && ctx.state === "running" && !stillPending) {
        for (const ev of events) {
          window.removeEventListener(ev, unlock, true);
        }
        this.unlockBound = false;
      }
    };
    for (const ev of events) {
      window.addEventListener(ev, unlock, { capture: true, passive: true });
    }
  }

  private ensureContextRunning(): AudioContext | null {
    const ctx = this.ensureAudioContext();
    if (!ctx) return null;
    if (ctx.state === "suspended") {
      void ctx.resume().catch(() => {});
    }
    return ctx;
  }

  private applyMasterGain(): void {
    if (!this.ctx || !this.masterGain) return;
    const target = this.masterMuted ? 0 : this.masterVolume;
    try {
      this.masterGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.015);
    } catch {
      this.masterGain.gain.value = target;
    }
  }

  private applyAllTrackGains(): void {
    if (!this.ctx) return;
    const anySolo = this.tracks.some((t) => t.solo);
    for (const track of this.tracks) {
      if (!track.gainNode) continue;
      const effective = anySolo
        ? track.solo && !track.muted
          ? track.volume
          : 0
        : track.muted
          ? 0
          : track.volume;
      try {
        track.gainNode.gain.setTargetAtTime(effective, this.ctx.currentTime, 0.015);
      } catch {
        track.gainNode.gain.value = effective;
      }
    }
  }

  private notify(reason: MixerChangeReason): void {
    for (const fn of this.listeners) {
      try {
        fn(reason);
      } catch {
        // Prevent listener errors from breaking mixer state updates
      }
    }
  }

  public subscribe(fn: (reason: MixerChangeReason) => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  // --- Master Audio Controls ---

  public getMasterVolume(): number {
    return this.masterVolume;
  }

  public isMuted(): boolean {
    return this.masterMuted;
  }

  public setMasterVolume(vol: number, unmuteIfPositive: boolean = true): void {
    const next = clamp01(vol);
    let changed = Math.abs(next - this.masterVolume) > 0.0001;
    this.masterVolume = next;
    if (unmuteIfPositive && next > 0 && this.masterMuted) {
      this.masterMuted = false;
      changed = true;
    }
    if (!changed) return;
    this.applyMasterGain();
    this.saveMasterState();
    this.hasUnsavedChanges = true;
    this.notify("master");
  }

  public setMuted(muted: boolean): void {
    const next = Boolean(muted);
    if (next === this.masterMuted) return;
    this.masterMuted = next;
    this.applyMasterGain();
    this.saveMasterState();
    this.hasUnsavedChanges = true;
    this.notify("master");
  }

  public toggleMute(): void {
    this.setMuted(!this.masterMuted);
  }

  public stepMasterVolume(delta: number): void {
    const next = clamp01(Math.round((this.masterVolume + delta) * 100) / 100);
    if (delta > 0 && this.masterMuted) {
      this.masterMuted = false;
    }
    this.masterVolume = next;
    this.applyMasterGain();
    this.saveMasterState();
    this.hasUnsavedChanges = true;
    this.notify("master");
  }

  public cycleVolumePreset(): void {
    if (this.masterMuted) {
      this.masterMuted = false;
      if (this.masterVolume <= 0) {
        this.masterVolume = 0.5;
      }
      this.applyMasterGain();
      this.saveMasterState();
      this.notify("master");
      return;
    }
    const current = this.masterVolume;
    let next = VOLUME_PRESETS[0];
    for (const preset of VOLUME_PRESETS) {
      if (preset === 0) continue;
      if (preset > current + 0.02) {
        next = preset;
        this.setMasterVolume(next, true);
        return;
      }
    }
    this.setMasterVolume(0, false);
  }

  // --- Track Queries ---

  public getTracks(): MixerTrackSnapshot[] {
    return this.tracks.map((t) => ({
      id: t.id,
      name: t.name,
      fileName: t.fileName,
      sizeBytes: t.sizeBytes,
      duration: t.duration,
      volume: t.volume,
      muted: t.muted,
      solo: t.solo,
      loop: t.loop,
      autoPlay: t.autoPlay,
      isPlaying: t.isPlaying,
      status: t.status,
      errorMessage: t.errorMessage,
      persistedUrl: t.persistedUrl,
      isSavedToProject: Boolean(t.persistedUrl),
    }));
  }

  public hasUnsavedProjectChanges(): boolean {
    return this.hasUnsavedChanges || this.tracks.some((t) => !t.persistedUrl && t.status === "ready");
  }

  public getUnsavedUploadTracks(): Array<{ id: string; fileName: string; mimeType: string; blob: Blob }> {
    const result: Array<{ id: string; fileName: string; mimeType: string; blob: Blob }> = [];
    for (const t of this.tracks) {
      if (!t.persistedUrl && t.rawBlob && t.status === "ready") {
        result.push({
          id: t.id,
          fileName: t.fileName,
          mimeType: t.mimeType,
          blob: t.rawBlob,
        });
      }
    }
    return result;
  }

  public setTrackPersistedUrl(id: string, url: string): void {
    const track = this.findTrack(id);
    if (!track) return;
    track.persistedUrl = url;
    this.notify("tracks");
  }

  public serializeForWorldConfig(): SerializedMusicMixerConfig {
    const tracks: SerializedMusicTrackConfig[] = this.tracks
      .filter((t) => Boolean(t.persistedUrl))
      .map((t) => ({
        id: t.id,
        name: t.name,
        fileName: t.fileName,
        url: t.persistedUrl!,
        volume: Number(t.volume.toFixed(4)),
        muted: t.muted,
        solo: t.solo,
        loop: t.loop,
        autoPlay: t.autoPlay,
      }));
    return {
      masterVolume: Number(this.masterVolume.toFixed(4)),
      masterMuted: this.masterMuted,
      tracks,
    };
  }

  public markSavedToProject(): void {
    this.hasUnsavedChanges = false;
    this.notify("master");
    this.notify("tracks");
  }

  public getTrackCount(): number {
    return this.tracks.length;
  }

  public getPlayingCount(): number {
    let count = 0;
    for (const t of this.tracks) {
      if (t.isPlaying) count++;
    }
    return count;
  }

  public hasAnyPlaying(): boolean {
    return this.tracks.some((t) => t.isPlaying);
  }

  public getTrackCurrentTime(id: string): number {
    const track = this.findTrack(id);
    if (!track || track.duration <= 0) return 0;
    if (!track.isPlaying || !this.ctx) {
      return Math.max(0, Math.min(track.duration, track.pauseOffsetSec));
    }
    const elapsed = Math.max(0, this.ctx.currentTime - track.startedAtCtxTime);
    const total = track.pauseOffsetSec + elapsed;
    if (track.loop) {
      return total % track.duration;
    }
    return Math.min(track.duration, total);
  }

  private findTrack(id: string): InternalTrack | undefined {
    return this.tracks.find((t) => t.id === id);
  }

  // --- Track File Loading ---

  public addFiles(files: FileList | File[]): { added: number; skipped: number } {
    if (!isBrowserEnv()) return { added: 0, skipped: 0 };
    const list = Array.from(files);
    let added = 0;
    let skipped = 0;

    for (const file of list) {
      if (!isSupportedAudioFile(file)) {
        skipped++;
        continue;
      }
      added++;
      const track: InternalTrack = {
        id: generateTrackId(),
        name: stripFileExtension(file.name) || file.name,
        fileName: file.name,
        mimeType: file.type || "audio/mpeg",
        sizeBytes: file.size,
        duration: 0,
        volume: 0.8,
        muted: false,
        solo: false,
        loop: true,
        autoPlay: false,
        pendingAutoPlay: false,
        isPlaying: false,
        status: "loading",
        rawBlob: file,
        audioBuffer: null,
        sourceNode: null,
        gainNode: null,
        startedAtCtxTime: 0,
        pauseOffsetSec: 0,
      };
      this.tracks.push(track);
      this.hasUnsavedChanges = true;
      this.notify("tracks");
      void this.decodeAndPersistNewTrack(track, file);
    }

    return { added, skipped };
  }

  private async decodeAndPersistNewTrack(track: InternalTrack, blob: Blob): Promise<void> {
    await this.decodeTrackBlob(track, blob);
    if (track.status === "ready") {
      await this.persistTrackRecord({
        id: track.id,
        name: track.name,
        fileName: track.fileName,
        mimeType: track.mimeType,
        sizeBytes: track.sizeBytes,
        volume: track.volume,
        muted: track.muted,
        solo: track.solo,
        loop: track.loop,
        blob,
        addedAt: Date.now(),
      });
    }
  }

  private async decodeTrackBlob(track: InternalTrack, blob: Blob): Promise<void> {
    const ctx = this.ensureAudioContext();
    if (!ctx) {
      track.status = "error";
      track.errorMessage = "Web Audio API unavailable";
      this.notify("tracks");
      return;
    }

    try {
      const arrayBuf = await blob.arrayBuffer();
      const buffer = await ctx.decodeAudioData(arrayBuf.slice(0));
      // Guard if track was removed while decoding
      if (!this.tracks.includes(track)) return;
      track.audioBuffer = buffer;
      track.duration = buffer.duration;
      track.status = "ready";
      track.errorMessage = undefined;
      if (!track.gainNode && this.masterGain) {
        track.gainNode = ctx.createGain();
        track.gainNode.connect(this.masterGain);
        this.applyAllTrackGains();
      }
      this.notify("tracks");
    } catch (err) {
      if (!this.tracks.includes(track)) return;
      track.status = "error";
      track.errorMessage = err instanceof Error ? err.message : "Could not decode audio file";
      this.notify("tracks");
    }
  }

  // --- Playback & Per-Track Controls ---

  private detachSourceNode(track: InternalTrack): void {
    const node = track.sourceNode;
    if (!node) return;
    track.sourceNode = null;
    try {
      node.onended = null;
      node.stop();
    } catch {
      // Ignore if already stopped
    }
    try {
      node.disconnect();
    } catch {
      // Ignore disconnect errors
    }
  }

  private startSourceAt(track: InternalTrack, offsetSec: number): void {
    if (!track.audioBuffer || track.status !== "ready") return;
    const ctx = this.ensureContextRunning();
    if (!ctx || !this.masterGain) return;

    if (!track.gainNode) {
      track.gainNode = ctx.createGain();
      track.gainNode.connect(this.masterGain);
    }
    this.applyAllTrackGains();
    this.detachSourceNode(track);

    const safeDuration = Math.max(0.01, track.duration);
    const clampedOffset = track.loop
      ? ((offsetSec % safeDuration) + safeDuration) % safeDuration
      : Math.max(0, Math.min(safeDuration, offsetSec));

    const source = ctx.createBufferSource();
    source.buffer = track.audioBuffer;
    source.loop = track.loop;
    source.loopStart = 0;
    source.loopEnd = track.audioBuffer.duration;
    source.connect(track.gainNode);

    source.onended = () => {
      if (track.sourceNode !== source) return;
      track.sourceNode = null;
      track.isPlaying = false;
      track.pauseOffsetSec = 0;
      this.notify("tracks");
    };

    track.sourceNode = source;
    track.pauseOffsetSec = clampedOffset;
    track.startedAtCtxTime = ctx.currentTime;
    track.isPlaying = true;
    source.start(0, clampedOffset);
  }

  public playTrack(id: string): void {
    const track = this.findTrack(id);
    if (!track || track.status !== "ready" || track.isPlaying) return;
    let startOffset = track.pauseOffsetSec;
    if (!track.loop && startOffset >= track.duration - 0.05) {
      startOffset = 0;
    }
    this.startSourceAt(track, startOffset);
    this.notify("tracks");
  }

  private startPendingAutoPlayTracks(): void {
    if (!this.ctx || this.ctx.state !== "running") return;
    let changed = false;
    for (const track of this.tracks) {
      if (track.pendingAutoPlay && track.status === "ready" && !track.isPlaying) {
        track.pendingAutoPlay = false;
        this.startSourceAt(track, track.pauseOffsetSec);
        changed = true;
      }
    }
    if (changed) this.notify("tracks");
  }

  public pauseTrack(id: string): void {
    const track = this.findTrack(id);
    if (!track) return;
    track.pendingAutoPlay = false;
    if (!track.isPlaying) return;
    const current = this.getTrackCurrentTime(id);
    this.detachSourceNode(track);
    track.isPlaying = false;
    track.pauseOffsetSec = current;
    this.notify("tracks");
  }

  public toggleTrackPlay(id: string): void {
    const track = this.findTrack(id);
    if (!track) return;
    if (track.isPlaying) {
      this.pauseTrack(id);
    } else {
      track.pendingAutoPlay = false;
      this.playTrack(id);
    }
  }

  public stopTrack(id: string): void {
    const track = this.findTrack(id);
    if (!track) return;
    track.pendingAutoPlay = false;
    this.detachSourceNode(track);
    track.isPlaying = false;
    track.pauseOffsetSec = 0;
    this.notify("tracks");
  }

  public restartTrack(id: string): void {
    const track = this.findTrack(id);
    if (!track || track.status !== "ready") return;
    if (track.isPlaying) {
      this.startSourceAt(track, 0);
    } else {
      track.pauseOffsetSec = 0;
    }
    this.notify("tracks");
  }

  public seekTrack(id: string, sec: number): void {
    const track = this.findTrack(id);
    if (!track || track.status !== "ready" || track.duration <= 0) return;
    const target = Math.max(0, Math.min(track.duration, sec));
    if (track.isPlaying) {
      this.startSourceAt(track, target);
    } else {
      track.pauseOffsetSec = target;
    }
    this.notify("tracks");
  }

  public setTrackLoop(id: string, loop: boolean): void {
    const track = this.findTrack(id);
    if (!track || track.loop === loop) return;
    track.loop = loop;
    if (track.sourceNode) {
      track.sourceNode.loop = loop;
    }
    this.hasUnsavedChanges = true;
    void this.updatePersistedTrackMeta(track);
    this.notify("tracks");
  }

  public setTrackAutoPlay(id: string, autoPlay: boolean): void {
    const track = this.findTrack(id);
    if (!track || track.autoPlay === autoPlay) return;
    track.autoPlay = autoPlay;
    if (!autoPlay) track.pendingAutoPlay = false;
    this.hasUnsavedChanges = true;
    this.notify("tracks");
  }

  public setTrackVolume(id: string, vol: number): void {
    const track = this.findTrack(id);
    if (!track) return;
    track.volume = clamp01(vol);
    this.applyAllTrackGains();
    this.hasUnsavedChanges = true;
    void this.updatePersistedTrackMeta(track);
    this.notify("master");
  }

  public toggleTrackMute(id: string): void {
    const track = this.findTrack(id);
    if (!track) return;
    track.muted = !track.muted;
    this.applyAllTrackGains();
    this.hasUnsavedChanges = true;
    void this.updatePersistedTrackMeta(track);
    this.notify("tracks");
  }

  public toggleTrackSolo(id: string): void {
    const track = this.findTrack(id);
    if (!track) return;
    track.solo = !track.solo;
    this.applyAllTrackGains();
    this.hasUnsavedChanges = true;
    void this.updatePersistedTrackMeta(track);
    this.notify("tracks");
  }

  public removeTrack(id: string): void {
    const idx = this.tracks.findIndex((t) => t.id === id);
    if (idx === -1) return;
    const [track] = this.tracks.splice(idx, 1);
    this.detachSourceNode(track);
    if (track.gainNode) {
      try {
        track.gainNode.disconnect();
      } catch {
        // Ignore
      }
      track.gainNode = null;
    }
    track.audioBuffer = null;
    this.applyAllTrackGains();
    this.hasUnsavedChanges = true;
    void this.deletePersistedTrack(id);
    this.notify("tracks");
  }

  // --- Master Transport ---

  public playAll(): void {
    let changed = false;
    for (const track of this.tracks) {
      if (track.status === "ready" && !track.isPlaying) {
        let startOffset = track.pauseOffsetSec;
        if (!track.loop && startOffset >= track.duration - 0.05) {
          startOffset = 0;
        }
        this.startSourceAt(track, startOffset);
        changed = true;
      }
    }
    if (changed) this.notify("tracks");
  }

  public pauseAll(): void {
    let changed = false;
    for (const track of this.tracks) {
      if (track.isPlaying) {
        const current = this.getTrackCurrentTime(track.id);
        this.detachSourceNode(track);
        track.isPlaying = false;
        track.pauseOffsetSec = current;
        changed = true;
      }
    }
    if (changed) this.notify("tracks");
  }

  public stopAll(): void {
    let changed = false;
    for (const track of this.tracks) {
      if (track.isPlaying || track.pauseOffsetSec > 0) {
        this.detachSourceNode(track);
        track.isPlaying = false;
        track.pauseOffsetSec = 0;
        changed = true;
      }
    }
    if (changed) this.notify("tracks");
  }

  public clearTracks(): void {
    if (this.tracks.length === 0) return;
    for (const track of this.tracks) {
      this.detachSourceNode(track);
      if (track.gainNode) {
        try {
          track.gainNode.disconnect();
        } catch {
          // Ignore
        }
        track.gainNode = null;
      }
      track.audioBuffer = null;
    }
    this.tracks = [];
    this.hasUnsavedChanges = true;
    void this.clearPersistedTracks();
    this.notify("tracks");
  }

  public async loadFromWorldConfig(
    cfg?: SerializedMusicMixerConfig | null,
    options?: { replaceAll?: boolean }
  ): Promise<void> {
    if (!isBrowserEnv()) return;
    const replaceAll = Boolean(options?.replaceAll);

    if (replaceAll) {
      for (const track of this.tracks) {
        this.detachSourceNode(track);
        if (track.gainNode) {
          try {
            track.gainNode.disconnect();
          } catch { }
          track.gainNode = null;
        }
        track.audioBuffer = null;
      }
      this.tracks = [];
      if (cfg) {
        this.masterVolume = clamp01(cfg.masterVolume);
        this.masterMuted = Boolean(cfg.masterMuted);
        this.applyMasterGain();
        this.saveMasterState();
      }
      this.hasUnsavedChanges = false;
      this.notify("master");
      this.notify("tracks");
    } else if (cfg && !this.hasStoredMasterState) {
      this.masterVolume = clamp01(cfg.masterVolume);
      this.masterMuted = Boolean(cfg.masterMuted);
      this.applyMasterGain();
      this.notify("master");
    }

    if (!cfg || !Array.isArray(cfg.tracks) || cfg.tracks.length === 0) {
      return;
    }

    const toFetch: Array<{ track: InternalTrack; url: string }> = [];
    for (const saved of cfg.tracks) {
      if (!saved || !saved.id || !saved.url) continue;
      if (!replaceAll && this.tracks.some((t) => t.id === saved.id || t.persistedUrl === saved.url)) {
        continue;
      }
      const autoPlay = Boolean(saved.autoPlay);
      const track: InternalTrack = {
        id: saved.id,
        name: saved.name || saved.fileName || "Track",
        fileName: saved.fileName || saved.name || "audio",
        mimeType: "audio/mpeg",
        sizeBytes: 0,
        duration: 0,
        volume: typeof saved.volume === "number" ? clamp01(saved.volume) : 0.8,
        muted: Boolean(saved.muted),
        solo: Boolean(saved.solo),
        loop: saved.loop !== false,
        autoPlay,
        pendingAutoPlay: autoPlay,
        isPlaying: false,
        status: "loading",
        persistedUrl: saved.url,
        audioBuffer: null,
        sourceNode: null,
        gainNode: null,
        startedAtCtxTime: 0,
        pauseOffsetSec: 0,
      };
      this.tracks.push(track);
      toFetch.push({ track, url: saved.url });
    }

    if (toFetch.length > 0) {
      this.notify("tracks");
      const anyAuto = toFetch.some((i) => i.track.pendingAutoPlay);
      if (anyAuto) {
        this.bindGestureUnlock();
      }
      await Promise.all(
        toFetch.map(async ({ track, url }) => {
          try {
            const resp = await fetch(url, { cache: "no-cache" });
            if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
            const blob = await resp.blob();
            if (!this.tracks.includes(track)) return;
            track.mimeType = blob.type || track.mimeType;
            track.sizeBytes = blob.size;
            track.rawBlob = blob;
            await this.decodeTrackBlob(track, blob);
            if (track.status === "ready" && track.pendingAutoPlay) {
              if (this.ctx && this.ctx.state === "running") {
                this.startPendingAutoPlayTracks();
              } else {
                this.bindGestureUnlock();
              }
            }
          } catch (err) {
            if (!this.tracks.includes(track)) return;
            track.status = "error";
            track.pendingAutoPlay = false;
            track.errorMessage = err instanceof Error ? err.message : "Failed to load saved audio";
            this.notify("tracks");
          }
        })
      );
    }
  }

  // --- IndexedDB Persistence (non-blocking, best effort) ---

  private openDb(): Promise<IDBDatabase | null> {
    if (!isBrowserEnv() || typeof window.indexedDB === "undefined") {
      return Promise.resolve(null);
    }
    if (this.idbPromise) return this.idbPromise;

    this.idbPromise = new Promise<IDBDatabase | null>((resolve) => {
      try {
        const req = window.indexedDB.open(IDB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(IDB_STORE)) {
            db.createObjectStore(IDB_STORE, { keyPath: "id" });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    return this.idbPromise;
  }

  private async persistTrackRecord(record: PersistedTrackRecord): Promise<void> {
    const db = await this.openDb();
    if (!db) return;
    try {
      await new Promise<void>((resolve) => {
        const tx = db.transaction(IDB_STORE, "readwrite");
        tx.objectStore(IDB_STORE).put(record);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    } catch {
      // Ignore persistence errors
    }
  }

  private async updatePersistedTrackMeta(track: InternalTrack): Promise<void> {
    const db = await this.openDb();
    if (!db) return;
    try {
      await new Promise<void>((resolve) => {
        const tx = db.transaction(IDB_STORE, "readwrite");
        const store = tx.objectStore(IDB_STORE);
        const getReq = store.get(track.id);
        getReq.onsuccess = () => {
          const existing = getReq.result as PersistedTrackRecord | undefined;
          if (existing) {
            existing.volume = track.volume;
            existing.muted = track.muted;
            existing.solo = track.solo;
            existing.loop = track.loop;
            store.put(existing);
          }
        };
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    } catch {
      // Ignore persistence errors
    }
  }

  private async deletePersistedTrack(id: string): Promise<void> {
    const db = await this.openDb();
    if (!db) return;
    try {
      await new Promise<void>((resolve) => {
        const tx = db.transaction(IDB_STORE, "readwrite");
        tx.objectStore(IDB_STORE).delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    } catch {
      // Ignore
    }
  }

  private async clearPersistedTracks(): Promise<void> {
    const db = await this.openDb();
    if (!db) return;
    try {
      await new Promise<void>((resolve) => {
        const tx = db.transaction(IDB_STORE, "readwrite");
        tx.objectStore(IDB_STORE).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    } catch {
      // Ignore
    }
  }

  public async restorePersistedTracks(): Promise<void> {
    if (!isBrowserEnv() || this.restored) return;
    this.restored = true;
    const db = await this.openDb();
    if (!db) return;
    try {
      const records = await new Promise<PersistedTrackRecord[]>((resolve) => {
        const tx = db.transaction(IDB_STORE, "readonly");
        const req = tx.objectStore(IDB_STORE).getAll();
        req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
        req.onerror = () => resolve([]);
      });
      if (records.length === 0) return;
      records.sort((a, b) => (a.addedAt ?? 0) - (b.addedAt ?? 0));

      const toDecode: Array<{ track: InternalTrack; blob: Blob }> = [];
      for (const rec of records) {
        if (!rec || !rec.id || !rec.blob) continue;
        if (this.tracks.some((t) => t.id === rec.id)) continue;
        const track: InternalTrack = {
          id: rec.id,
          name: rec.name || rec.fileName || "Track",
          fileName: rec.fileName || rec.name || "audio",
          mimeType: rec.mimeType || "audio/mpeg",
          sizeBytes: rec.sizeBytes || rec.blob.size || 0,
          duration: 0,
          volume: typeof rec.volume === "number" ? clamp01(rec.volume) : 0.8,
          muted: Boolean(rec.muted),
          solo: Boolean(rec.solo),
          loop: rec.loop !== false,
          autoPlay: false,
          pendingAutoPlay: false,
          isPlaying: false,
          status: "loading",
          rawBlob: rec.blob,
          audioBuffer: null,
          sourceNode: null,
          gainNode: null,
          startedAtCtxTime: 0,
          pauseOffsetSec: 0,
        };
        this.tracks.push(track);
        toDecode.push({ track, blob: rec.blob });
      }

      if (toDecode.length > 0) {
        this.notify("tracks");
        for (const item of toDecode) {
          void this.decodeTrackBlob(item.track, item.blob);
        }
      }
    } catch {
      // Ignore restore errors
    }
  }
}

export const musicMixer = MusicMixer.getInstance();
