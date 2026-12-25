import type { OnlineRoomClient, OnlineRoomStats } from "./OnlineRoomClient.js";
import type { GameLoop } from "../engine/GameLoop.js";
import { PLAYER_COLORS } from "../engine/PlayerManager.js";
import { isReservedOrArchetypeName, resolvePlayerDisplayName } from "../engine/PlayerNamePolicy.js";
import { prefabManager } from "../engine/prefab/PrefabManager.js";
import type { OnlineSessionDOMElements } from "./OnlineSessionManager.js";
import type { LeaderboardEntry } from "./RelayClient.js";

/**
 * Isolated DOM HUD Controller for Online Session status badges, ping pills, and player roster chips.
 */
export class OnlineHudController {
  public static updateStatsUI(
    dom: OnlineSessionDOMElements,
    client: OnlineRoomClient,
    gameLoop: GameLoop | null,
    stats: OnlineRoomStats
  ): void {
    const isOnlineMode = Boolean(gameLoop && gameLoop.activeMode === "online");
    const isDegradedOffline = stats.status === "disconnected" || stats.status === "error";
    const assignedColor = stats.color || client.assignedColor || PLAYER_COLORS[0];
    const statsSig = [
      stats.status,
      stats.pingMs,
      stats.playerNumber,
      stats.playerName,
      assignedColor,
      stats.playerCount,
      stats.connectionQuality,
      stats.connectionWarningReason ?? "",
      stats.lastKickReason ?? "",
      gameLoop?.activeMode ?? "",
    ].join("|");
    if (stats.status === "connected" && (dom as any)._lastStatsSig === statsSig) {
      return;
    }
    (dom as any)._lastStatsSig = statsSig;

    if (dom.badgeStatus) {
      dom.badgeStatus.textContent = stats.status;
      dom.badgeStatus.className = `relay-badge-status ${stats.status}`;
    }
    if (dom.connectBtn) {
      dom.connectBtn.textContent = stats.status === "connected" ? "Disconnect" : "Connect";
    }
    const dot = dom.statusPill?.querySelector(".status-dot");
    if (dot) {
      dot.className = `status-dot ${stats.status}`;
    }
    if (dom.pingDisplay) {
      dom.pingDisplay.textContent = stats.status === "connected" ? `${stats.pingMs} ms` : stats.status;
    }
    if (dom.playerBadge) {
      dom.playerBadge.textContent = `P${stats.playerNumber}`;
      dom.playerBadge.style.color = assignedColor;
      dom.playerBadge.style.background = `${assignedColor}33`;
    }
    if (dom.nameDisplay) {
      dom.nameDisplay.textContent = stats.playerName;
    }
    if (dom.myName) {
      dom.myName.textContent = stats.playerName;
    }
    if (dom.mySlot) {
      dom.mySlot.textContent = `P${stats.playerNumber} ${stats.playerNumber === 1 ? "(Host)" : ""}`;
      dom.mySlot.style.color = assignedColor;
      dom.mySlot.style.background = `${assignedColor}33`;
    }
    if (dom.rttCurrent) {
      dom.rttCurrent.textContent = stats.status === "connected" ? `${stats.pingMs} ms` : "-- ms";
      if (stats.pingMs < 70) dom.rttCurrent.style.color = "#22c55e";
      else if (stats.pingMs < 140) dom.rttCurrent.style.color = "#f59e0b";
      else dom.rttCurrent.style.color = "#ef4444";
    }

    if (dom.persistentPingVal) {
      dom.persistentPingVal.textContent = stats.status === "connected" ? `${stats.pingMs} ms` : stats.status;
      if (stats.pingMs < 70) dom.persistentPingVal.style.color = "#22c55e";
      else if (stats.pingMs < 140) dom.persistentPingVal.style.color = "#f59e0b";
      else dom.persistentPingVal.style.color = "#ef4444";
    }
    if (dom.persistentPingHud) {
      dom.persistentPingHud.classList.remove("quality-poor", "quality-critical");
      if (stats.status === "connected") {
        if (stats.connectionQuality === "critical") {
          dom.persistentPingHud.classList.add("quality-critical");
        } else if (stats.connectionQuality === "poor") {
          dom.persistentPingHud.classList.add("quality-poor");
        }
      }
    }
    if (dom.persistentPingHud && gameLoop && gameLoop.activeMode === "online") {
      dom.persistentPingHud.classList.remove("hidden");
    }

    if (dom.connectionBanner) {
      const textEl = dom.connectionBannerText || dom.connectionBanner.querySelector(".connection-banner-text");
      const reconnectEl = dom.connectionBannerReconnect || dom.connectionBanner.querySelector(".connection-banner-reconnect");
      const dismissEl = dom.connectionBannerDismiss || dom.connectionBanner.querySelector(".connection-banner-dismiss");
      if (isOnlineMode && isDegradedOffline) {
        dom.connectionBanner.className = "online-connection-banner kicked";
        if (textEl) {
          textEl.textContent = stats.lastKickReason || "Disconnected from online room";
        }
        reconnectEl?.classList.remove("hidden");
        dismissEl?.classList.remove("hidden");
      } else if (isOnlineMode && stats.status === "connecting") {
        dom.connectionBanner.className = "online-connection-banner hidden";
        reconnectEl?.classList.add("hidden");
        dismissEl?.classList.add("hidden");
      } else if (isOnlineMode && stats.status === "connected" && stats.connectionQuality !== "good") {
        dom.connectionBanner.className = `online-connection-banner ${stats.connectionQuality}`;
        if (textEl) {
          textEl.textContent =
            stats.connectionWarningReason ||
            (stats.connectionQuality === "critical"
              ? `Critical connection (${stats.pingMs} ms) — may disconnect soon`
              : `Unstable connection (${stats.pingMs} ms)`);
        }
        if (stats.connectionQuality === "critical") {
          reconnectEl?.classList.remove("hidden");
        } else {
          reconnectEl?.classList.add("hidden");
        }
        dismissEl?.classList.add("hidden");
      } else if (stats.lastKickReason) {
        dom.connectionBanner.className = "online-connection-banner kicked";
        if (textEl) textEl.textContent = stats.lastKickReason;
        reconnectEl?.classList.remove("hidden");
        dismissEl?.classList.remove("hidden");
      } else {
        dom.connectionBanner.className = "online-connection-banner hidden";
        reconnectEl?.classList.add("hidden");
        dismissEl?.classList.add("hidden");
      }
    }

    if (dom.mobileReconnectBtn) {
      const shouldShowFloatReconnect =
        isOnlineMode &&
        (isDegradedOffline || stats.status === "connecting" || stats.connectionQuality !== "good");
      dom.mobileReconnectBtn.classList.remove("is-disconnected", "is-connecting", "is-poor");
      if (shouldShowFloatReconnect) {
        dom.mobileReconnectBtn.classList.remove("hidden");
        if (stats.status === "connecting") {
          dom.mobileReconnectBtn.classList.add("is-connecting");
          dom.mobileReconnectBtn.disabled = true;
          if (dom.mobileReconnectBtnText) dom.mobileReconnectBtnText.textContent = "Connecting…";
        } else if (isDegradedOffline) {
          dom.mobileReconnectBtn.classList.add("is-disconnected");
          dom.mobileReconnectBtn.disabled = false;
          if (dom.mobileReconnectBtnText) dom.mobileReconnectBtnText.textContent = "Reconnect";
        } else {
          dom.mobileReconnectBtn.classList.add("is-poor");
          dom.mobileReconnectBtn.disabled = false;
          if (dom.mobileReconnectBtnText) dom.mobileReconnectBtnText.textContent = "Reconnect";
        }
      } else {
        dom.mobileReconnectBtn.classList.add("hidden");
        dom.mobileReconnectBtn.disabled = false;
      }
    }

    if (dom.mobileMenuReconnectBtn) {
      dom.mobileMenuReconnectBtn.classList.remove("is-disconnected");
      if (isOnlineMode) {
        dom.mobileMenuReconnectBtn.classList.remove("hidden");
        if (stats.status === "connecting") {
          dom.mobileMenuReconnectBtn.disabled = true;
          dom.mobileMenuReconnectBtn.textContent = "⏳ Connecting…";
        } else if (isDegradedOffline) {
          dom.mobileMenuReconnectBtn.classList.add("is-disconnected");
          dom.mobileMenuReconnectBtn.disabled = false;
          dom.mobileMenuReconnectBtn.textContent = "🔄 Reconnect to Online Room";
        } else {
          dom.mobileMenuReconnectBtn.disabled = false;
          dom.mobileMenuReconnectBtn.textContent = "🔄 Reconnect Connection";
        }
      } else {
        dom.mobileMenuReconnectBtn.classList.add("hidden");
        dom.mobileMenuReconnectBtn.disabled = false;
      }
    }
    if (dom.leaderboardHud) {
      if (gameLoop?.activeMode === "online" && stats.status === "connected") {
        dom.leaderboardHud.classList.remove("hidden");
      } else if (gameLoop?.activeMode !== "local") {
        dom.leaderboardHud.classList.add("hidden");
        if (dom.leaderboardBody) {
          dom.leaderboardBody.innerHTML = "";
          (dom.leaderboardBody as any)._lastSig = "";
        }
      }
    }

    if (dom.playersCount) {
      dom.playersCount.textContent = `${stats.playerCount} Connected`;
    }

    if (stats.status === "disconnected" || stats.status === "error") {
      if (gameLoop?.allCharacters) {
        for (const char of gameLoop.allCharacters) {
          (char as any)._isInOnlineMode = false;
        }
      }
      gameLoop?.playerManager.clearRemoteCharacters();
      gameLoop?.interpolator.clearAll();
      for (const obj of gameLoop?.objects || []) {
        if (
          obj.heldBy &&
          (obj.heldBy as any).playerId &&
          (obj.heldBy as any).playerId !== "keyboard" &&
          !gameLoop?.players.has((obj.heldBy as any).playerId)
        ) {
          obj.isHeld = false;
          obj.heldBy = null;
          obj.wakeUp();
        }
      }
      if (dom.rosterList) {
        if ((dom.rosterList as any)._lastSig !== "__disconnected__") {
          dom.rosterList.innerHTML = `<span style="color: #64748b; font-size: 0.78rem;">Not connected</span>`;
          (dom.rosterList as any)._lastSig = "__disconnected__";
        }
      }
      if (dom.playersCount) {
        dom.playersCount.textContent = `0 Connected`;
      }
    }
  }

  public static updateRosterUI(
    dom: OnlineSessionDOMElements,
    client: OnlineRoomClient,
    gameLoop: GameLoop | null,
    characters: any[]
  ): void {
    if (!dom.rosterList || !gameLoop) return;

    const entries: Array<{ isMe: boolean; chipColor: string; displayName: string }> = [];
    for (const c of characters) {
      if (c.isDummy || c.role === "dummy" || c.id === "dummy-1" || c.controllerType === "none") {
        continue;
      }
      const isMe =
        c.id === client.clientId ||
        (client.clientId !== null && c.id.startsWith(`${client.clientId}:`));
      const chipColor =
        c.playerColor || c.color || (isMe ? client.assignedColor : "#38bdf8") || "#38bdf8";

      const pNum = c.playerNumber || 1;
      let displayName = resolvePlayerDisplayName(c.name, pNum, prefabManager);
      if (isMe) {
        const localPlayerId = c.id.includes(":") ? c.id.split(":")[1] : "keyboard";
        const p = gameLoop.players.get(localPlayerId);
        const localChar =
          p?.character ||
          (localPlayerId === "keyboard"
            ? gameLoop.players.get("keyboard")?.character || gameLoop.playerManager.baseCharacter
            : null);
        if (localChar?.hasCustomName && localChar?.name && !isReservedOrArchetypeName(localChar.name, prefabManager)) {
          displayName = localChar.name.trim();
        } else if (
          localPlayerId === "keyboard" &&
          client.hasCustomName &&
          client.playerName &&
          !isReservedOrArchetypeName(client.playerName, prefabManager)
        ) {
          displayName = client.playerName.trim();
        }
      }
      entries.push({ isMe, chipColor, displayName });
    }

    const sig = entries
      .map((e) => `${e.isMe ? 1 : 0}:${e.chipColor}:${e.displayName}`)
      .join("|");
    if ((dom.rosterList as any)._lastSig === sig) {
      return;
    }
    (dom.rosterList as any)._lastSig = sig;
    dom.rosterList.innerHTML = "";

    for (const entry of entries) {
      const chip = document.createElement("div");
      chip.style.cssText = `display: flex; align-items: center; gap: 6px; background: rgba(15, 23, 42, 0.85); border: 1px solid ${
        entry.isMe ? `${entry.chipColor}bb` : "rgba(148, 163, 184, 0.25)"
      }; padding: 3px 8px; border-radius: 999px; font-size: 0.76rem; font-weight: 600;`;
      chip.innerHTML = `
        <span style="width: 8px; height: 8px; border-radius: 50%; background: ${entry.chipColor}; box-shadow: 0 0 6px ${entry.chipColor};"></span>
        <span style="color: ${entry.isMe ? entry.chipColor : "#f1f5f9"}; font-weight: ${
        entry.isMe ? "700" : "600"
      };">${entry.displayName} ${entry.isMe ? "(You)" : ""}</span>
      `;
      dom.rosterList.appendChild(chip);
    }
  }

  public static clearLeaderboardUI(
    dom: OnlineSessionDOMElements,
    hide: boolean = false
  ): void {
    if (hide && dom.leaderboardHud) {
      dom.leaderboardHud.classList.add("hidden");
    }
    if (dom.leaderboardBody) {
      dom.leaderboardBody.innerHTML = "";
      (dom.leaderboardBody as any)._lastSig = "";
    }
  }

  public static updateLocalLeaderboardUI(
    dom: OnlineSessionDOMElements,
    entries: LeaderboardEntry[]
  ): void {
    if (!dom.leaderboardHud || !dom.leaderboardBody) return;
    dom.leaderboardHud.classList.remove("hidden");
    OnlineHudController.renderLeaderboardEntries(dom, entries, () => false, "local");
  }

  public static updateLeaderboardUI(
    dom: OnlineSessionDOMElements,
    client: OnlineRoomClient,
    gameLoop: GameLoop | null,
    entries?: LeaderboardEntry[]
  ): void {
    if (!dom.leaderboardHud || !dom.leaderboardBody) return;
    if (!gameLoop || gameLoop.activeMode !== "online" || client.status !== "connected") {
      if (gameLoop?.activeMode !== "local") {
        dom.leaderboardHud.classList.add("hidden");
      }
      return;
    }

    dom.leaderboardHud.classList.remove("hidden");
    const isMe = (entry: LeaderboardEntry) =>
      entry.id === client.clientId ||
      (client.clientId !== null && entry.id.startsWith(`${client.clientId}:`));
    OnlineHudController.renderLeaderboardEntries(dom, entries ?? [], isMe, client.clientId || "");
  }

  public static renderLeaderboardEntries(
    dom: OnlineSessionDOMElements,
    entries: LeaderboardEntry[],
    isMeFn: (entry: LeaderboardEntry) => boolean,
    sigSuffix: string = ""
  ): void {
    if (!dom.leaderboardBody) return;

    const VISIBLE_LIMIT = 10;
    const visibleTop = entries.slice(0, VISIBLE_LIMIT);
    const visibleIds = new Set(visibleTop.map((e) => e.id));
    const outOfBoardSelf = entries.filter((e) => !visibleIds.has(e.id) && isMeFn(e));

    const sig =
      visibleTop.map((e) => `${e.rank}:${e.id}:${e.name}:${e.color}:${e.kills}`).join("|") +
      "||" +
      outOfBoardSelf.map((e) => `${e.rank}:${e.id}:${e.name}:${e.color}:${e.kills}`).join("|") +
      "|" +
      sigSuffix;
    if ((dom.leaderboardBody as any)._lastSig === sig) {
      return;
    }
    (dom.leaderboardBody as any)._lastSig = sig;
    dom.leaderboardBody.innerHTML = "";

    const appendRow = (entry: LeaderboardEntry, extraClasses: string[] = []) => {
      const tr = document.createElement("tr");
      if (isMeFn(entry)) tr.classList.add("lb-row-me");
      if (entry.rank <= 3) tr.classList.add(`lb-rank-${entry.rank}`);
      for (const cls of extraClasses) {
        tr.classList.add(cls);
      }

      const tdRank = document.createElement("td");
      tdRank.className = "lb-col-rank";
      tdRank.textContent = String(entry.rank);

      const tdName = document.createElement("td");
      const playerWrap = document.createElement("div");
      playerWrap.className = "leaderboard-player-cell";
      const dot = document.createElement("span");
      dot.className = "leaderboard-player-dot";
      dot.style.background = entry.color || "#38bdf8";
      const nameSpan = document.createElement("span");
      nameSpan.className = "leaderboard-player-name";
      nameSpan.textContent = resolvePlayerDisplayName(entry.name, entry.playerNumber || 1, prefabManager);
      playerWrap.appendChild(dot);
      playerWrap.appendChild(nameSpan);
      tdName.appendChild(playerWrap);

      const tdKills = document.createElement("td");
      tdKills.className = "lb-col-kills";
      tdKills.textContent = String(entry.kills);

      tr.appendChild(tdRank);
      tr.appendChild(tdName);
      tr.appendChild(tdKills);
      dom.leaderboardBody!.appendChild(tr);
    };

    for (const entry of visibleTop) {
      appendRow(entry);
    }

    if (outOfBoardSelf.length > 0) {
      if (outOfBoardSelf[0].rank > VISIBLE_LIMIT + 1) {
        const dividerTr = document.createElement("tr");
        dividerTr.className = "lb-row-divider";
        const dividerTd = document.createElement("td");
        dividerTd.colSpan = 3;
        dividerTd.textContent = "•••";
        dividerTr.appendChild(dividerTd);
        dom.leaderboardBody.appendChild(dividerTr);
      }
      outOfBoardSelf.forEach((entry, idx) => {
        const classes = idx === 0 ? ["lb-row-overflow-me", "lb-row-overflow-first"] : ["lb-row-overflow-me"];
        appendRow(entry, classes);
      });
    }
  }
}
