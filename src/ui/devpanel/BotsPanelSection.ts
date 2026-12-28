import {
  botScriptRegistry,
  getBotController,
  type BotActionKey,
  type BotController,
} from "../../ai/index.js";
import { Character } from "../../character/Character.js";
import { prefabManager } from "../../engine/prefab/PrefabManager.js";
import type { DevPanel } from "../DevPanel.js";

const TOGGLE_ACTIONS: readonly BotActionKey[] = [
  "move",
  "sprint",
  "jump",
  "aim",
  "pickup",
  "throw",
  "consume",
  "melee",
  "laser",
];

const RAD_TO_DEG = 180 / Math.PI;
const DEG_TO_RAD = Math.PI / 180;

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function stopKeyPropagation(el: Element): void {
  el.addEventListener("keydown", (e) => e.stopPropagation());
  el.addEventListener("keyup", (e) => e.stopPropagation());
}

/**
 * Isolated DevPanel section for spawning AI bots, selecting/editing runtime scripts,
 * tuning Developer-side awareness & skill limits, and previewing live observations.
 */
export class BotsPanelSection {
  private static boundPanels = new WeakSet<DevPanel>();
  private static editorScriptId = "chaser";
  private static editorDrafts = new Map<string, string>();
  private static editorLastMessage: { text: string; isError: boolean } | null = null;
  private static lastDebugSerializeMs = 0;

  private static getPlayerManager(panel: DevPanel): any | null {
    return panel.getGameLoop?.()?.playerManager ?? null;
  }

  public static bindStaticControls(panel: DevPanel): void {
    if (BotsPanelSection.boundPanels.has(panel)) return;
    BotsPanelSection.boundPanels.add(panel);

    const container = (panel as any).container as HTMLElement;

    container.querySelector("#btn-spawn-bot")?.addEventListener("click", () => {
      const pm = BotsPanelSection.getPlayerManager(panel);
      if (!pm || typeof pm.spawnBot !== "function") return;

      const prefabSel = container.querySelector("#bot-spawn-prefab-select") as HTMLSelectElement | null;
      const scriptSel = container.querySelector("#bot-spawn-script-select") as HTMLSelectElement | null;
      const prefabId = prefabSel?.value || undefined;
      const scriptId = scriptSel?.value || "chaser";

      const bot: Character = pm.spawnBot({ prefabId, scriptId });
      panel.updateSelectorOptions(false);
      BotsPanelSection.renderBots(panel);

      // Select newly spawned bot so user can immediately see its stats/modules
      panel.setSelectedEntity(bot, true);
    });

    container.querySelector("#btn-clear-bots")?.addEventListener("click", () => {
      const pm = BotsPanelSection.getPlayerManager(panel);
      if (!pm || !Array.isArray(pm.botCharacters)) return;
      const copy = [...pm.botCharacters];
      for (const bot of copy) {
        pm.removeBotCharacter(bot);
      }
      panel.updateSelectorOptions(false);
      BotsPanelSection.renderBots(panel);
    });

    botScriptRegistry.subscribe(() => {
      BotsPanelSection.renderBots(panel);
    });
  }

  public static renderBots(panel: DevPanel): void {
    const container = (panel as any).container as HTMLElement;
    const pm = BotsPanelSection.getPlayerManager(panel);
    const bots: Character[] = pm && Array.isArray(pm.botCharacters) ? pm.botCharacters : [];

    const badgeEl = container.querySelector("#badge-bots-count") as HTMLElement | null;
    if (badgeEl) badgeEl.textContent = String(bots.length);

    // Populate spawn dropdowns
    const prefabSel = container.querySelector("#bot-spawn-prefab-select") as HTMLSelectElement | null;
    if (prefabSel) {
      const prev = prefabSel.value;
      const charPrefabs = prefabManager
        .getAll()
        .filter((p) => p.archetype instanceof Character);
      let opts = `<option value="">Default Character</option>`;
      for (const p of charPrefabs) {
        const sel = p.id === prev ? "selected" : "";
        opts += `<option value="${escapeHtml(p.id)}" ${sel}>${escapeHtml(p.icon)} ${escapeHtml(p.name)}</option>`;
      }
      prefabSel.innerHTML = opts;
    }

    const scripts = botScriptRegistry.list();
    const scriptSel = container.querySelector("#bot-spawn-script-select") as HTMLSelectElement | null;
    if (scriptSel) {
      const prev = scriptSel.value || (botScriptRegistry.has("chaser") ? "chaser" : scripts[0]?.id || "idle");
      let opts = "";
      for (const s of scripts) {
        const sel = s.id === prev ? "selected" : "";
        opts += `<option value="${escapeHtml(s.id)}" ${sel}>${escapeHtml(s.name)}</option>`;
      }
      scriptSel.innerHTML = opts;
    }

    const listEl = container.querySelector("#bots-list") as HTMLElement | null;
    if (listEl) {
      BotsPanelSection.renderBotCards(panel, listEl, bots, scripts);
    }

    const editorContainer = container.querySelector("#bot-script-editor-container") as HTMLElement | null;
    if (editorContainer) {
      BotsPanelSection.renderScriptEditor(editorContainer, scripts);
    }
  }

  private static renderBotCards(
    panel: DevPanel,
    listEl: HTMLElement,
    bots: Character[],
    scripts: ReturnType<typeof botScriptRegistry.list>
  ): void {
    if (bots.length === 0) {
      listEl.innerHTML = `
        <div style="text-align: center; color: var(--text-muted); font-size: 0.74rem; padding: 10px 0;">
          No active bots. Pick a script above and click "+ Spawn Bot" to test live.
        </div>
      `;
      return;
    }

    let html = "";
    for (const bot of bots) {
      const ctrl = getBotController(bot);
      if (!ctrl) continue;
      const profile = ctrl.getProfile();
      const aw = profile.awareness;
      const sk = profile.skills;
      const lim = sk.inputLimits;

      let scriptOpts = "";
      for (const s of scripts) {
        const sel = s.id === ctrl.scriptId ? "selected" : "";
        scriptOpts += `<option value="${escapeHtml(s.id)}" ${sel}>${escapeHtml(s.name)}</option>`;
      }

      const visionVal = Number.isFinite(aw.visionRadius) ? Math.min(30, aw.visionRadius) : 30;
      const fovDeg = Math.round(aw.fieldOfViewRad * RAD_TO_DEG);
      const aimNoiseDeg = Number((lim.aimNoiseRad * RAD_TO_DEG).toFixed(1));
      const turnCapDeg =
        lim.aimMaxTurnRateRadPerSec === null ? 0 : Math.round(lim.aimMaxTurnRateRadPerSec * RAD_TO_DEG);
      const moveNoiseDeg = Math.round(lim.moveNoiseRad * RAD_TO_DEG);

      let actionCheckboxes = "";
      for (const key of TOGGLE_ACTIONS) {
        const checked = lim.allowedActions[key] ? "checked" : "";
        actionCheckboxes += `
          <label style="display:flex;align-items:center;gap:3px;font-size:0.68rem;color:#cbd5e1;cursor:pointer;">
            <input type="checkbox" class="bot-action-toggle" data-bot-id="${escapeHtml(bot.id)}" data-action-key="${key}" ${checked} />
            <span>${key}</span>
          </label>
        `;
      }

      html += `
        <div class="behavior-card" data-bot-card-id="${escapeHtml(bot.id)}" style="border: 1px solid rgba(56, 189, 248, 0.35); background: rgba(15, 23, 42, 0.55); margin-bottom: 8px; border-radius: 6px; padding: 8px;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:6px;">
            <div style="display:flex;align-items:center;gap:6px;min-width:0;flex:1;">
              <input type="checkbox" class="bot-enabled-toggle" data-bot-id="${escapeHtml(bot.id)}" ${ctrl.enabled ? "checked" : ""} title="Enable / Pause Bot" style="cursor:pointer;" />
              <strong style="font-size:0.78rem;color:#e0f2fe;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(bot.name)}</strong>
              <span id="bot-status-${escapeHtml(bot.id)}" style="font-size:0.65rem;padding:1px 5px;border-radius:3px;background:rgba(16,185,129,0.2);color:#6ee7b7;white-space:nowrap;">OK</span>
            </div>
            <div style="display:flex;align-items:center;gap:3px;flex-shrink:0;">
              <button class="btn-secondary-action btn-bot-inspect" data-bot-id="${escapeHtml(bot.id)}" style="padding:2px 5px;font-size:0.67rem;" title="Select bot in Entity Inspector">Inspect</button>
              <button class="btn-secondary-action btn-bot-reset" data-bot-id="${escapeHtml(bot.id)}" style="padding:2px 5px;font-size:0.67rem;" title="Reset bot memory & quarantine">↺</button>
              <button class="btn-icon-subtle btn-bot-delete" data-bot-id="${escapeHtml(bot.id)}" style="color:#f87171;padding:2px 5px;font-size:0.74rem;" title="Remove Bot">🗑️</button>
            </div>
          </div>

          <div style="display:flex;align-items:center;gap:6px;margin-bottom:6px;">
            <label style="font-size:0.71rem;color:#94a3b8;flex:0 0 42px;">Script:</label>
            <select class="dev-select bot-script-select" data-bot-id="${escapeHtml(bot.id)}" style="flex:1;padding:2px 6px;font-size:0.73rem;">
              ${scriptOpts}
            </select>
          </div>

          <details style="margin-bottom:4px;border-top:1px dashed rgba(148,163,184,0.2);padding-top:4px;">
            <summary style="font-size:0.71rem;color:#7dd3fc;cursor:pointer;user-select:none;">Awareness (Observation Filter)</summary>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px 8px;margin-top:6px;">
              <label style="font-size:0.68rem;color:#cbd5e1;display:flex;justify-content:space-between;align-items:center;gap:4px;">
                Vision
                <input type="number" class="dev-input bot-aw-num" data-bot-id="${escapeHtml(bot.id)}" data-field="visionRadius" min="0" max="30" step="0.5" value="${visionVal}" style="width:52px;padding:1px 4px;font-size:0.68rem;" />
              </label>
              <label style="font-size:0.68rem;color:#cbd5e1;display:flex;justify-content:space-between;align-items:center;gap:4px;">
                FOV (°)
                <input type="number" class="dev-input bot-aw-num" data-bot-id="${escapeHtml(bot.id)}" data-field="fieldOfViewDeg" min="30" max="360" step="10" value="${fovDeg}" style="width:52px;padding:1px 4px;font-size:0.68rem;" />
              </label>
              <label style="font-size:0.68rem;color:#cbd5e1;display:flex;justify-content:space-between;align-items:center;gap:4px;">
                Pos Noise
                <input type="number" class="dev-input bot-aw-num" data-bot-id="${escapeHtml(bot.id)}" data-field="positionNoiseRadius" min="0" max="3" step="0.1" value="${aw.positionNoiseRadius}" style="width:52px;padding:1px 4px;font-size:0.68rem;" />
              </label>
            </div>
            <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:3px 6px;margin-top:6px;">
              <label style="font-size:0.67rem;color:#cbd5e1;display:flex;align-items:center;gap:3px;cursor:pointer;"><input type="checkbox" class="bot-aw-bool" data-bot-id="${escapeHtml(bot.id)}" data-field="requireLineOfSight" ${aw.requireLineOfSight ? "checked" : ""} />LOS</label>
              <label style="font-size:0.67rem;color:#cbd5e1;display:flex;align-items:center;gap:3px;cursor:pointer;"><input type="checkbox" class="bot-aw-bool" data-bot-id="${escapeHtml(bot.id)}" data-field="seeCharacters" ${aw.seeCharacters ? "checked" : ""} />Chars</label>
              <label style="font-size:0.67rem;color:#cbd5e1;display:flex;align-items:center;gap:3px;cursor:pointer;"><input type="checkbox" class="bot-aw-bool" data-bot-id="${escapeHtml(bot.id)}" data-field="seeConsumables" ${aw.seeConsumables ? "checked" : ""} />Food</label>
              <label style="font-size:0.67rem;color:#cbd5e1;display:flex;align-items:center;gap:3px;cursor:pointer;"><input type="checkbox" class="bot-aw-bool" data-bot-id="${escapeHtml(bot.id)}" data-field="seeObjects" ${aw.seeObjects ? "checked" : ""} />Objs</label>
              <label style="font-size:0.67rem;color:#cbd5e1;display:flex;align-items:center;gap:3px;cursor:pointer;"><input type="checkbox" class="bot-aw-bool" data-bot-id="${escapeHtml(bot.id)}" data-field="seeEntityHealth" ${aw.seeEntityHealth ? "checked" : ""} />HP</label>
              <label style="font-size:0.67rem;color:#cbd5e1;display:flex;align-items:center;gap:3px;cursor:pointer;"><input type="checkbox" class="bot-aw-bool" data-bot-id="${escapeHtml(bot.id)}" data-field="seeNearbyWalls" ${aw.seeNearbyWalls ? "checked" : ""} />Walls</label>
            </div>
          </details>

          <details style="margin-bottom:4px;border-top:1px dashed rgba(148,163,184,0.2);padding-top:4px;">
            <summary style="font-size:0.71rem;color:#fcd34d;cursor:pointer;user-select:none;">Play Skills &amp; Input Limits</summary>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px 8px;margin-top:6px;">
              <label style="font-size:0.68rem;color:#cbd5e1;display:flex;justify-content:space-between;align-items:center;gap:4px;">
                Aim Noise (°)
                <input type="number" class="dev-input bot-sk-num" data-bot-id="${escapeHtml(bot.id)}" data-field="aimNoiseDeg" min="0" max="45" step="0.5" value="${aimNoiseDeg}" style="width:52px;padding:1px 4px;font-size:0.68rem;" />
              </label>
              <label style="font-size:0.68rem;color:#cbd5e1;display:flex;justify-content:space-between;align-items:center;gap:4px;" title="0 = unlimited">
                Turn Cap (°/s)
                <input type="number" class="dev-input bot-sk-num" data-bot-id="${escapeHtml(bot.id)}" data-field="turnCapDeg" min="0" max="720" step="15" value="${turnCapDeg}" style="width:52px;padding:1px 4px;font-size:0.68rem;" />
              </label>
              <label style="font-size:0.68rem;color:#cbd5e1;display:flex;justify-content:space-between;align-items:center;gap:4px;">
                Move Noise (°)
                <input type="number" class="dev-input bot-sk-num" data-bot-id="${escapeHtml(bot.id)}" data-field="moveNoiseDeg" min="0" max="45" step="1" value="${moveNoiseDeg}" style="width:52px;padding:1px 4px;font-size:0.68rem;" />
              </label>
              <label style="font-size:0.68rem;color:#cbd5e1;display:flex;justify-content:space-between;align-items:center;gap:4px;">
                Speed Scale
                <input type="number" class="dev-input bot-sk-num" data-bot-id="${escapeHtml(bot.id)}" data-field="moveSpeedScale" min="0.1" max="1" step="0.05" value="${lim.moveSpeedScale}" style="width:52px;padding:1px 4px;font-size:0.68rem;" />
              </label>
              <label style="font-size:0.68rem;color:#cbd5e1;display:flex;justify-content:space-between;align-items:center;gap:4px;">
                Think (ms)
                <input type="number" class="dev-input bot-sk-num" data-bot-id="${escapeHtml(bot.id)}" data-field="decisionIntervalMs" min="0" max="500" step="10" value="${sk.decisionIntervalMs}" style="width:52px;padding:1px 4px;font-size:0.68rem;" />
              </label>
              <label style="font-size:0.68rem;color:#cbd5e1;display:flex;justify-content:space-between;align-items:center;gap:4px;">
                Latency (ms)
                <input type="number" class="dev-input bot-sk-num" data-bot-id="${escapeHtml(bot.id)}" data-field="inputLatencyMs" min="0" max="500" step="10" value="${lim.inputLatencyMs}" style="width:52px;padding:1px 4px;font-size:0.68rem;" />
              </label>
            </div>
            <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:3px 6px;margin-top:6px;">
              ${actionCheckboxes}
            </div>
          </details>

          <details class="bot-debug-details" data-bot-id="${escapeHtml(bot.id)}" style="border-top:1px dashed rgba(148,163,184,0.2);padding-top:4px;">
            <summary style="font-size:0.71rem;color:#c4b5fd;cursor:pointer;user-select:none;">Live Observation &amp; Intent</summary>
            <div style="margin-top:4px;font-size:0.65rem;color:#94a3b8;">Observation:</div>
            <pre id="bot-obs-preview-${escapeHtml(bot.id)}" style="max-height:110px;overflow:auto;background:rgba(2,6,23,0.85);padding:4px 6px;border-radius:4px;font-size:0.62rem;color:#a5f3fc;margin:2px 0 4px 0;white-space:pre-wrap;word-break:break-word;"></pre>
            <div style="font-size:0.65rem;color:#94a3b8;">Intent:</div>
            <pre id="bot-intent-preview-${escapeHtml(bot.id)}" style="max-height:80px;overflow:auto;background:rgba(2,6,23,0.85);padding:4px 6px;border-radius:4px;font-size:0.62rem;color:#fde68a;margin:2px 0 0 0;white-space:pre-wrap;word-break:break-word;"></pre>
          </details>
        </div>
      `;
    }

    listEl.innerHTML = html;

    const findBotAndCtrl = (id: string): { bot: Character; ctrl: BotController } | null => {
      const bot = bots.find((b) => b.id === id);
      if (!bot) return null;
      const ctrl = getBotController(bot);
      return ctrl ? { bot, ctrl } : null;
    };

    listEl.querySelectorAll(".bot-enabled-toggle").forEach((el) => {
      el.addEventListener("change", (ev) => {
        const input = ev.currentTarget as HTMLInputElement;
        const found = findBotAndCtrl(input.dataset.botId || "");
        if (found) found.ctrl.enabled = input.checked;
      });
    });

    listEl.querySelectorAll(".btn-bot-inspect").forEach((el) => {
      el.addEventListener("click", (ev) => {
        const btn = ev.currentTarget as HTMLButtonElement;
        const found = findBotAndCtrl(btn.dataset.botId || "");
        if (found) panel.setSelectedEntity(found.bot, true);
      });
    });

    listEl.querySelectorAll(".btn-bot-reset").forEach((el) => {
      el.addEventListener("click", (ev) => {
        const btn = ev.currentTarget as HTMLButtonElement;
        const found = findBotAndCtrl(btn.dataset.botId || "");
        if (found) found.ctrl.reset();
      });
    });

    listEl.querySelectorAll(".btn-bot-delete").forEach((el) => {
      el.addEventListener("click", (ev) => {
        const btn = ev.currentTarget as HTMLButtonElement;
        const pm = BotsPanelSection.getPlayerManager(panel);
        if (pm) {
          pm.removeBotCharacter(btn.dataset.botId || "");
          panel.updateSelectorOptions(false);
          BotsPanelSection.renderBots(panel);
        }
      });
    });

    listEl.querySelectorAll(".bot-script-select").forEach((el) => {
      el.addEventListener("change", (ev) => {
        const sel = ev.currentTarget as HTMLSelectElement;
        const found = findBotAndCtrl(sel.dataset.botId || "");
        if (found) found.ctrl.setScriptId(sel.value);
      });
    });

    listEl.querySelectorAll(".bot-aw-num").forEach((el) => {
      stopKeyPropagation(el);
      el.addEventListener("input", (ev) => {
        const input = ev.currentTarget as HTMLInputElement;
        const found = findBotAndCtrl(input.dataset.botId || "");
        if (!found) return;
        const val = parseFloat(input.value);
        if (!Number.isFinite(val)) return;
        const field = input.dataset.field;
        if (field === "visionRadius") {
          found.ctrl.updateProfile({ awareness: { visionRadius: Math.max(0, val) } });
        } else if (field === "fieldOfViewDeg") {
          found.ctrl.updateProfile({ awareness: { fieldOfViewRad: val * DEG_TO_RAD } });
        } else if (field === "positionNoiseRadius") {
          found.ctrl.updateProfile({ awareness: { positionNoiseRadius: Math.max(0, val) } });
        }
      });
    });

    listEl.querySelectorAll(".bot-aw-bool").forEach((el) => {
      el.addEventListener("change", (ev) => {
        const input = ev.currentTarget as HTMLInputElement;
        const found = findBotAndCtrl(input.dataset.botId || "");
        if (!found) return;
        const field = input.dataset.field as
          | "requireLineOfSight"
          | "seeCharacters"
          | "seeConsumables"
          | "seeObjects"
          | "seeEntityHealth"
          | "seeNearbyWalls";
        found.ctrl.updateProfile({ awareness: { [field]: input.checked } });
      });
    });

    listEl.querySelectorAll(".bot-sk-num").forEach((el) => {
      stopKeyPropagation(el);
      el.addEventListener("input", (ev) => {
        const input = ev.currentTarget as HTMLInputElement;
        const found = findBotAndCtrl(input.dataset.botId || "");
        if (!found) return;
        const val = parseFloat(input.value);
        if (!Number.isFinite(val)) return;
        const field = input.dataset.field;
        if (field === "aimNoiseDeg") {
          found.ctrl.updateProfile({ skills: { inputLimits: { aimNoiseRad: Math.max(0, val) * DEG_TO_RAD } } });
        } else if (field === "turnCapDeg") {
          found.ctrl.updateProfile({
            skills: {
              inputLimits: { aimMaxTurnRateRadPerSec: val <= 0 ? null : val * DEG_TO_RAD },
            },
          });
        } else if (field === "moveNoiseDeg") {
          found.ctrl.updateProfile({ skills: { inputLimits: { moveNoiseRad: Math.max(0, val) * DEG_TO_RAD } } });
        } else if (field === "moveSpeedScale") {
          found.ctrl.updateProfile({ skills: { inputLimits: { moveSpeedScale: Math.max(0, Math.min(1, val)) } } });
        } else if (field === "decisionIntervalMs") {
          found.ctrl.updateProfile({ skills: { decisionIntervalMs: Math.max(0, val) } });
        } else if (field === "inputLatencyMs") {
          found.ctrl.updateProfile({ skills: { inputLimits: { inputLatencyMs: Math.max(0, val) } } });
        }
      });
    });

    listEl.querySelectorAll(".bot-action-toggle").forEach((el) => {
      el.addEventListener("change", (ev) => {
        const input = ev.currentTarget as HTMLInputElement;
        const found = findBotAndCtrl(input.dataset.botId || "");
        const key = input.dataset.actionKey as BotActionKey | undefined;
        if (!found || !key) return;
        found.ctrl.updateProfile({ skills: { inputLimits: { allowedActions: { [key]: input.checked } } } });
      });
    });
  }

  private static renderScriptEditor(
    editorContainer: HTMLElement,
    scripts: ReturnType<typeof botScriptRegistry.list>
  ): void {
    if (!botScriptRegistry.has(BotsPanelSection.editorScriptId)) {
      BotsPanelSection.editorScriptId = botScriptRegistry.has("chaser")
        ? "chaser"
        : scripts[0]?.id || "idle";
    }

    const activeEntry = botScriptRegistry.getEntry(BotsPanelSection.editorScriptId);
    const activeId = activeEntry?.descriptor.id || "idle";
    const draft =
      BotsPanelSection.editorDrafts.get(activeId) ?? activeEntry?.descriptor.source ?? "";

    let scriptOpts = "";
    for (const s of scripts) {
      const sel = s.id === activeId ? "selected" : "";
      scriptOpts += `<option value="${escapeHtml(s.id)}" ${sel}>${escapeHtml(s.name)}</option>`;
    }

    const statusMsg = BotsPanelSection.editorLastMessage;
    const statusColor = statusMsg ? (statusMsg.isError ? "#f87171" : "#4ade80") : "#94a3b8";
    const statusText = statusMsg
      ? statusMsg.text
      : activeEntry?.compileError
        ? `Error: ${activeEntry.compileError}`
        : `v${activeEntry?.version ?? 1} ready`;

    editorContainer.innerHTML = `
      <details style="margin-top:8px;border-top:1px solid rgba(56,189,248,0.25);padding-top:8px;">
        <summary style="font-size:0.74rem;font-weight:600;color:#7dd3fc;cursor:pointer;user-select:none;">📝 Runtime Script Editor</summary>
        <div style="display:flex;gap:6px;margin-top:6px;align-items:center;">
          <select id="bot-editor-script-select" class="dev-select" style="flex:1;padding:2px 6px;font-size:0.73rem;">
            ${scriptOpts}
          </select>
          <button id="btn-bot-new-script" class="btn-secondary-action" style="padding:3px 7px;font-size:0.70rem;">+ New</button>
        </div>
        <textarea id="bot-editor-source" spellcheck="false" style="width:100%;height:150px;margin-top:6px;padding:6px;font-family:monospace;font-size:0.68rem;line-height:1.35;background:rgba(2,6,23,0.9);color:#e2e8f0;border:1px solid rgba(56,189,248,0.3);border-radius:4px;resize:vertical;box-sizing:border-box;">${escapeHtml(draft)}</textarea>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-top:4px;">
          <span id="bot-editor-status" style="font-size:0.66rem;color:${statusColor};overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(statusText)}</span>
          <button id="btn-bot-apply-script" class="btn-secondary-action" style="padding:3px 9px;font-size:0.70rem;color:#38bdf8;border-color:rgba(56,189,248,0.45);flex-shrink:0;">Apply / Hot-Reload</button>
        </div>
      </details>
    `;

    const selEl = editorContainer.querySelector("#bot-editor-script-select") as HTMLSelectElement | null;
    const textEl = editorContainer.querySelector("#bot-editor-source") as HTMLTextAreaElement | null;
    const statusEl = editorContainer.querySelector("#bot-editor-status") as HTMLElement | null;

    if (textEl) {
      stopKeyPropagation(textEl);
      textEl.addEventListener("input", () => {
        BotsPanelSection.editorDrafts.set(activeId, textEl.value);
      });
    }

    selEl?.addEventListener("change", () => {
      BotsPanelSection.editorScriptId = selEl.value;
      BotsPanelSection.editorLastMessage = null;
      BotsPanelSection.renderScriptEditor(editorContainer, botScriptRegistry.list());
    });

    editorContainer.querySelector("#btn-bot-new-script")?.addEventListener("click", () => {
      let n = 1;
      while (botScriptRegistry.has(`custom_${n}`)) n++;
      const id = `custom_${n}`;
      const starter = `// Custom Bot ${n}\n// Use obs (read-only), controls (rate/noise limited), and memory.\ncontrols.stop();\n`;
      const res = botScriptRegistry.register({
        id,
        name: `Custom ${n}`,
        source: starter,
      });
      BotsPanelSection.editorScriptId = id;
      BotsPanelSection.editorDrafts.set(id, starter);
      BotsPanelSection.editorLastMessage = res.ok
        ? { text: `Created ${id} (v1)`, isError: false }
        : { text: res.error, isError: true };
      BotsPanelSection.renderScriptEditor(editorContainer, botScriptRegistry.list());
      // Keep the editor open after clicking + New
      const det = editorContainer.querySelector("details");
      if (det) det.open = true;
    });

    editorContainer.querySelector("#btn-bot-apply-script")?.addEventListener("click", () => {
      if (!textEl) return;
      const source = textEl.value;
      BotsPanelSection.editorDrafts.set(activeId, source);
      const res = botScriptRegistry.updateSource(activeId, source);
      const updated = botScriptRegistry.getEntry(activeId);
      if (res.ok) {
        BotsPanelSection.editorLastMessage = {
          text: `Hot-reloaded v${updated?.version ?? 1}`,
          isError: false,
        };
      } else {
        BotsPanelSection.editorLastMessage = {
          text: res.error,
          isError: true,
        };
      }
      if (statusEl && BotsPanelSection.editorLastMessage) {
        statusEl.textContent = BotsPanelSection.editorLastMessage.text;
        statusEl.style.color = BotsPanelSection.editorLastMessage.isError ? "#f87171" : "#4ade80";
      }
      // Keep the editor open after hot-reload triggers subscriber re-render
      const det = editorContainer.querySelector("details");
      if (det) det.open = true;
    });
  }

  public static updateBotsTelemetry(panel: DevPanel): void {
    const container = (panel as any).container as HTMLElement;
    const pm = BotsPanelSection.getPlayerManager(panel);
    const bots: Character[] = pm && Array.isArray(pm.botCharacters) ? pm.botCharacters : [];

    const badgeEl = container.querySelector("#badge-bots-count") as HTMLElement | null;
    if (badgeEl) badgeEl.textContent = String(bots.length);
    if (bots.length === 0) return;

    const now = performance.now();
    const shouldUpdateJson = now - BotsPanelSection.lastDebugSerializeMs >= 220;
    if (shouldUpdateJson) {
      BotsPanelSection.lastDebugSerializeMs = now;
    }

    for (const bot of bots) {
      const ctrl = getBotController(bot);
      if (!ctrl) continue;

      const statusEl = container.querySelector(`#bot-status-${CSS.escape(bot.id)}`) as HTMLElement | null;
      if (statusEl) {
        if (!ctrl.enabled) {
          statusEl.textContent = "PAUSED";
          statusEl.style.color = "#cbd5e1";
          statusEl.style.background = "rgba(100,116,139,0.25)";
        } else if (ctrl.isQuarantined) {
          statusEl.textContent = `QUARANTINED`;
          statusEl.title = ctrl.lastError || "";
          statusEl.style.color = "#fca5a5";
          statusEl.style.background = "rgba(239,68,68,0.25)";
        } else if (ctrl.compileError) {
          statusEl.textContent = "COMPILE ERR";
          statusEl.title = ctrl.compileError;
          statusEl.style.color = "#fca5a5";
          statusEl.style.background = "rgba(239,68,68,0.25)";
        } else if (ctrl.lastError) {
          statusEl.textContent = "ERR";
          statusEl.title = ctrl.lastError;
          statusEl.style.color = "#fdba74";
          statusEl.style.background = "rgba(249,115,22,0.25)";
        } else {
          statusEl.textContent = `OK · ${ctrl.lastDurationMs.toFixed(2)}ms`;
          statusEl.title = "";
          statusEl.style.color = "#6ee7b7";
          statusEl.style.background = "rgba(16,185,129,0.2)";
        }
      }

      if (!shouldUpdateJson) continue;
      const detailsEl = container.querySelector(
        `details.bot-debug-details[data-bot-id="${CSS.escape(bot.id)}"]`
      ) as HTMLDetailsElement | null;
      if (!detailsEl || !detailsEl.open) continue;

      const obsEl = container.querySelector(`#bot-obs-preview-${CSS.escape(bot.id)}`) as HTMLElement | null;
      if (obsEl) {
        obsEl.textContent = ctrl.lastObservation
          ? JSON.stringify(ctrl.lastObservation, null, 2)
          : "(no tick yet)";
      }

      const intentEl = container.querySelector(`#bot-intent-preview-${CSS.escape(bot.id)}`) as HTMLElement | null;
      if (intentEl) {
        intentEl.textContent = ctrl.lastIntent
          ? JSON.stringify(ctrl.lastIntent, null, 2)
          : "(no intent yet)";
      }
    }
  }
}
