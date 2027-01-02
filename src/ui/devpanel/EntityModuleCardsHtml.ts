import { Character, type CharacterRole } from "../../character/Character.js";
import type { GameObject } from "../../engine/GameObject.js";
import { CONSUMABLE_EFFECT_CATALOG, getConsumableEffectMeta } from "../../engine/ConsumableModule.js";
import type { DevPanel } from "../DevPanel.js";

/**
 * Isolated HTML renderer for Entity Behavior Cards and the "Add Behavior" catalog
 * in the DevPanel Inspector.
 */
export interface BehaviorCategoryDef {
  id: string;
  label: string;
  icon: string;
  moduleIds: readonly string[];
}

export const BEHAVIOR_CATEGORIES: readonly BehaviorCategoryDef[] = [
  {
    id: "movement",
    label: "Movement",
    icon: "🏃",
    moduleIds: ["walking", "rollMovement", "locomotionStance", "jump", "flight", "climbing", "wallEdgeAssist"],
  },
  {
    id: "attack",
    label: "Attack & Combat",
    icon: "⚔️",
    moduleIds: ["melee", "laser", "telepunch", "slam", "vomit", "gun", "damageAura"],
  },
  {
    id: "interaction",
    label: "Object Interaction",
    icon: "✋",
    moduleIds: ["pickup", "grapple", "throw", "telekinesis", "consume", "consumable"],
  },
  {
    id: "energy",
    label: "Energy & Vitality",
    icon: "⚡",
    moduleIds: ["energyPool", "energyGrowth", "health", "damageSolver", "zeroEnergyDeath"],
  },
  {
    id: "physics",
    label: "Core Physics",
    icon: "⚙️",
    moduleIds: ["rigidbody", "collider", "friction", "bounce", "roll", "verticalPosition", "gravity"],
  },
  {
    id: "misc",
    label: "Role & Misc",
    icon: "🧩",
    moduleIds: ["character", "spawner"],
  },
];
export class EntityModuleCardsHtml {
  public static renderCardsAndCatalog(
    panel: DevPanel,
    e: GameObject,
    container: HTMLElement,
    addBtn: HTMLButtonElement,
    dropdown: HTMLElement
  ): void {
    const isChar = e instanceof Character;
    const char = isChar ? (e as Character) : null;

    const hasRigidbodyModule = Boolean(e.rigidbodyModule);
    const rbEnabled = Boolean(e.rigidbodyModule?.enabled);

    const hasColliderModule = Boolean(e.colliderModule);
    const colEnabled = Boolean(e.colliderModule?.enabled);

    const hasMass = e.hasMass;
    const massEnabled = Boolean(e.hasRigidbody && e.rigidbodyModule?.enabled && e.mass > 0);

    const hasFrictionModule = Boolean(e.frictionModule);
    const fricEnabled = Boolean(e.frictionModule?.enabled);

    const hasBounceModule = Boolean(e.bounceModule);
    const bounceEnabled = Boolean(e.bounceModule?.enabled);

    const hasVertPosModule = Boolean(e.verticalPositionModule);
    const vertPosEnabled = Boolean(e.verticalPositionModule?.enabled);

    const hasGravityModule = Boolean(e.gravityModule);
    const gravEnabled = Boolean(e.gravityModule?.enabled);

    const hasRollModule = Boolean(e.rollModule);
    const rollEnabled = Boolean(e.rollModule?.enabled);

    const hasWalkingModule = isChar && Boolean(char?.walkingModule);
    const walkEnabled = isChar && Boolean(char?.walkingModule?.enabled);

    const hasRollMovementModule = isChar && Boolean(char?.rollMovementModule);
    const rollMovementEnabled = isChar && Boolean(char?.rollMovementModule?.enabled);

    const hasLocomotionStanceModule = isChar && Boolean(char?.locomotionStanceModule);
    const stanceEnabled = isChar && Boolean(char?.locomotionStanceModule?.enabled);

    const hasPickupModule = isChar && Boolean(char?.pickupModule);
    const pickupEnabled = isChar && Boolean(char?.pickupModule?.enabled);

    const hasGrappleModule = isChar && Boolean(char?.grappleModule);
    const grappleEnabled = isChar && Boolean(char?.grappleModule?.enabled);

    const hasThrowModule = isChar && Boolean(char?.throwModule);
    const throwEnabled = isChar && Boolean(char?.throwModule?.enabled);

    const hasJumpModule = isChar && Boolean(char?.jumpModule);
    const jumpEnabled = isChar && Boolean(char?.jumpModule?.enabled);

    const hasEdgeAssistModule = isChar && Boolean(char?.wallEdgeAssistModule);
    const edgeAssistEnabled = isChar && Boolean(char?.wallEdgeAssistModule?.enabled);

    const hasClimbingModule = isChar && Boolean(char?.climbingModule);
    const climbEnabled = isChar && Boolean(char?.climbingModule?.enabled);

    const hasHealthModule = Boolean(e.healthModule);
    const healthEnabled = Boolean(e.healthModule?.enabled);

    const hasDamageAuraModule = Boolean(e.damageAuraModule);
    const damageAuraEnabled = Boolean(e.damageAuraModule?.enabled);

    const hasDamageSolverModule = Boolean(e.damageSolverModule);
    const damageSolverEnabled = Boolean(e.damageSolverModule?.enabled);

    const hasCharModule = Boolean(e.characterModule) || isChar;
    const charModuleEnabled = Boolean(e.characterModule?.enabled ?? true);

    const hasEnergyPool = isChar && Boolean(char?.energyPool);
    const energyPoolEnabled = isChar && Boolean(char?.energyPool?.enabled);

    const hasConsumableModule = Boolean(e.consumableModule);
    const consumableEnabled = Boolean(e.consumableModule?.enabled);

    const hasGunModule = Boolean(e.gunModule);
    const gunEnabled = Boolean(e.gunModule?.enabled);

    const hasConsumeModule = isChar && Boolean(char?.consumeModule);
    const consumeEnabled = isChar && Boolean(char?.consumeModule?.enabled);

    const hasLaserModule = isChar && Boolean(char?.laserModule);
    const laserEnabled = isChar && Boolean(char?.laserModule?.enabled);

    const hasMeleeModule = isChar && Boolean(char?.meleeModule);
    const meleeEnabled = isChar && Boolean(char?.meleeModule?.enabled);

    const hasTelepunchModule = isChar && Boolean(char?.telepunchModule);
    const telepunchEnabled = isChar && Boolean(char?.telepunchModule?.enabled);

    const hasSlamModule = isChar && Boolean(char?.slamModule);
    const slamEnabled = isChar && Boolean(char?.slamModule?.enabled);

    const hasEnergyGrowthModule = isChar && Boolean(char?.energyGrowthModule);
    const energyGrowthEnabled = isChar && Boolean(char?.energyGrowthModule?.enabled);

    const hasVomitModule = isChar && Boolean(char?.vomitModule);
    const vomitEnabled = isChar && Boolean(char?.vomitModule?.enabled);

    const hasZeroEnergyDeathModule = isChar && Boolean(char?.zeroEnergyDeathModule);
    const zeroEnergyDeathEnabled = isChar && Boolean(char?.zeroEnergyDeathModule?.enabled);

    const hasFlightModule = isChar && Boolean(char?.flightModule);
    const flightEnabled = isChar && Boolean(char?.flightModule?.enabled);

    const hasTelekinesisModule = isChar && Boolean(char?.telekinesisModule);
    const telekinesisEnabled = isChar && Boolean(char?.telekinesisModule?.enabled);

    const hasSpawnerModule = Boolean(e.spawnerModule);
    const spawnerEnabled = Boolean(e.spawnerModule?.enabled);

    let html = "";
    let attachedCount = 0;
    const cardHtmlById = new Map<string, string>();

    const renderToggleBtn = (modId: string, isEnabled: boolean) => `
      <div style="display: flex; align-items: center; gap: 6px;">
        <button class="btn-save-module prop-save-btn" data-module-id="${modId}" title="Save module to Prefab & Project" style="padding: 2px 7px; font-size: 0.75rem; border-radius: 4px; background: rgba(56, 189, 248, 0.15); border: 1px solid rgba(56, 189, 248, 0.4); color: #38bdf8; cursor: pointer;">💾</button>
        <button class="btn-toggle-module ${isEnabled ? "active" : "disabled"}" data-module-id="${modId}" title="${isEnabled ? "Disable" : "Enable"} this behavior">
          ${isEnabled ? "✓ Enabled" : "✕ Disabled"}
        </button>
        <button class="btn-remove-module" data-module-id="${modId}" title="Remove behavior from object">✕ Remove</button>
      </div>
    `;

    const renderToggleRow = (checkboxId: string, label: string, isChecked: boolean, title: string = "Save setting to project") => {
      const saveBtnId = `btn-save-${checkboxId.replace(/^check-/, "")}`;
      return `
        <div class="toggle-row" style="margin-top: 5px; margin-bottom: 4px; display: flex; align-items: center; justify-content: space-between;">
          <span style="font-size: 0.8rem; color: #cbd5e1;">${label}</span>
          <div style="display: flex; align-items: center; gap: 6px;">
            <input type="checkbox" id="${checkboxId}" ${isChecked ? "checked" : ""}>
            <button type="button" class="prop-save-btn" id="${saveBtnId}" title="${title}">💾</button>
          </div>
        </div>
      `;
    };

    const isCollapsed = (id: string) => (panel as any).isSectionCollapsed(id);

    // 0. Character Module
    if (hasCharModule) {
      attachedCount++;
      const currentRole: CharacterRole = e.characterModule?.role ?? (char ? char.role : "local_player");
      cardHtmlById.set("character", `
        <div class="module-card ${!charModuleEnabled ? "module-disabled" : ""}" data-module-id="character">
          ${panel.renderModuleHeader("character", "👤 Character Module", renderToggleBtn("character", charModuleEnabled))}
          <div id="collapse-body-mod-character" style="display: ${isCollapsed("mod-character") ? "none" : "block"};">
          ${!charModuleEnabled ? `<div class="module-dep-warning">⚠️ Inactive: Character Module is disabled</div>` : ""}
          <div style="font-size: 0.76rem; color: #94a3b8; margin: 4px 0 6px 0;">
            Classifies entity role: Local/Remote Player, Local/Remote AI, or Inert Dummy.
          </div>
          <div class="slider-group" style="margin-top: 6px;">
            <div class="slider-label">
              <span>Entity Role</span>
              <span id="badge-char-role" class="badge" style="background: rgba(56, 189, 248, 0.2); color: #38bdf8; font-size: 0.68rem;">${currentRole.toUpperCase()}</span>
            </div>
            <select id="select-char-role" class="dev-select" style="width: 100%;">
              <option value="local_player" ${currentRole === "local_player" ? "selected" : ""}>Local Player (Human Keyboard/Gamepad)</option>
              <option value="local_ai" ${currentRole === "local_ai" ? "selected" : ""}>Local AI (Autonomous Bot)</option>
              <option value="remote_player" ${currentRole === "remote_player" ? "selected" : ""}>Remote Player (Network Client)</option>
              <option value="remote_ai" ${currentRole === "remote_ai" ? "selected" : ""}>Remote AI (Server Bot)</option>
              <option value="dummy" ${currentRole === "dummy" ? "selected" : ""}>Dummy (Inert Physical Target)</option>
            </select>
          </div>
          <div style="margin-top: 10px; padding-top: 8px; border-top: 1px solid rgba(255, 255, 255, 0.08);">
            <button id="btn-open-character-controls" class="btn-secondary-action" type="button" style="width: 100%; padding: 6px 10px; font-weight: 600; font-size: 0.76rem; color: #38bdf8; border-color: rgba(56, 189, 248, 0.4); background: rgba(56, 189, 248, 0.08); display: flex; align-items: center; justify-content: center; gap: 6px;">
              <span>🎮</span> Configure Controls Schema
            </button>
          </div>
          </div>
        </div>
      `);
    }

    // 1. Rigidbody Module
    if (hasRigidbodyModule) {
      attachedCount++;
      const vertPosWarning = !hasVertPosModule
        ? `<div class="module-dep-warning" style="margin-top: 4px;">⚠️ Requires Vertical Position behavior</div>`
        : (!vertPosEnabled ? `<div class="module-dep-warning" style="margin-top: 4px;">⚠️ Inactive: Vertical Position behavior is disabled</div>` : "");

      cardHtmlById.set("rigidbody", `
        <div class="module-card ${!rbEnabled ? "module-disabled" : ""}" data-module-id="rigidbody">
          ${panel.renderModuleHeader("rigidbody", "⚙️ Rigidbody", renderToggleBtn("rigidbody", rbEnabled))}
          <div id="collapse-body-mod-rigidbody" style="display: ${isCollapsed("mod-rigidbody") ? "none" : "block"};">
          ${!rbEnabled ? `<div class="module-dep-warning">⚠️ Inactive: Rigidbody behavior is disabled</div>` : ""}
          <div style="font-size: 0.78rem; color: #94a3b8; margin: 4px 0 8px 0; display: flex; justify-content: space-between;">
            <span>Linear Velocity (vx, vy):</span>
            <span id="val-entity-linear-vel" style="font-family: monospace; color: #cbd5e1;">(${e.velocity.x.toFixed(2)}, ${e.velocity.y.toFixed(2)}) u/s</span>
          </div>
          <div class="slider-group" style="margin-bottom: 8px;">
            <div class="slider-label">
              <span>Collision Mode</span>
              <span id="badge-rb-collision-mode" class="badge" style="background: rgba(56, 189, 248, 0.2); color: #38bdf8; font-size: 0.68rem;">${e.collisionMode.toUpperCase()}</span>
            </div>
            <select id="select-rb-collision-mode" class="dev-select" style="width: 100%;">
              <option value="dynamic" ${e.collisionMode === "dynamic" ? "selected" : ""}>Dynamic (Follows Velocity)</option>
              <option value="discrete" ${e.collisionMode === "discrete" ? "selected" : ""}>Force Discrete</option>
              <option value="continuous" ${e.collisionMode === "continuous" ? "selected" : ""}>Force Continuous Swept</option>
            </select>
          </div>
          <div class="toggle-subrow" style="margin-top: 8px; display: flex; align-items: center; justify-content: space-between;">
            <label style="font-size: 0.8rem; color: #e2e8f0;">Vertical Velocity</label>
            <button id="toggle-mod-vert-vel" class="btn-toggle ${e.hasVerticalVelocity && vertPosEnabled ? "active" : ""}" ${!vertPosEnabled ? 'disabled style="opacity: 0.5; cursor: not-allowed;"' : ""}>
              ${e.hasVerticalVelocity && vertPosEnabled ? "Enabled" : "Disabled"}
            </button>
          </div>
          ${vertPosWarning}
          <div id="group-mod-vert-vel" style="display: ${e.hasVerticalVelocity && vertPosEnabled ? "block" : "none"}; margin-top: 6px;">
            <div class="slider-group">
              <div class="slider-label">
                <span>Vertical Velocity (u/s)</span>
                <span id="val-entity-vert-vel">${e.verticalVelocity.toFixed(2)}</span>
              </div>
              <input type="range" id="slide-entity-vert-vel" min="-12" max="12" step="0.2" value="${e.verticalVelocity}">
            </div>
          </div>
          <div style="margin-top: 8px; border-top: 1px solid rgba(148, 163, 184, 0.15); padding-top: 6px;">
            <div id="prop-socket-mass"></div>
          </div>
          </div>
        </div>
      `);
    }

    // 2. Collider Module
    if (hasColliderModule) {
      attachedCount++;
      cardHtmlById.set("collider", `
        <div class="module-card ${!colEnabled ? "module-disabled" : ""}" data-module-id="collider">
          ${panel.renderModuleHeader("collider", "🛡️ Collider", renderToggleBtn("collider", colEnabled))}
          <div id="collapse-body-mod-collider" style="display: ${isCollapsed("mod-collider") ? "none" : "block"};">
          ${!colEnabled ? `<div class="module-dep-warning">⚠️ Inactive: Collider behavior is disabled (passes through objects)</div>` : ""}
          <div id="prop-socket-collider-radius"></div>
          </div>
        </div>
      `);
    }

    // 4. Friction Module
    if (hasFrictionModule) {
      attachedCount++;
      const fricMassWarning = !hasMass
        ? `<div class="module-dep-warning">⚠️ Requires Rigidbody Mass (no normal force calculation)</div>`
        : (!massEnabled ? `<div class="module-dep-warning">⚠️ Inactive: Mass is zero or disabled</div>` : "");

      cardHtmlById.set("friction", `
        <div class="module-card ${!fricEnabled ? "module-disabled" : ""}" data-module-id="friction">
          ${panel.renderModuleHeader("friction", "🛝 Friction", renderToggleBtn("friction", fricEnabled))}
          <div id="collapse-body-mod-friction" style="display: ${isCollapsed("mod-friction") ? "none" : "block"};">
          ${!fricEnabled ? `<div class="module-dep-warning">⚠️ Inactive: Friction behavior is disabled</div>` : ""}
          ${fricMassWarning}
          <div id="prop-socket-static-fric"></div>
          <div id="prop-socket-dynamic-fric"></div>
          </div>
        </div>
      `);
    }

    // 5. Bounciness Module
    if (hasBounceModule) {
      attachedCount++;
      const bounceMassWarning = !hasMass
        ? `<div class="module-dep-warning">⚠️ Requires Rigidbody Mass (no restitution calculation)</div>`
        : (!massEnabled ? `<div class="module-dep-warning">⚠️ Inactive: Mass is zero or disabled</div>` : "");

      const bounceVertWarning = e.bounceModule?.verticalBounce && (!e.hasVerticalVelocity || !vertPosEnabled)
        ? `<div class="module-dep-warning">⚠️ Vertical bounce inactive without Vertical Velocity / Vertical Position</div>`
        : "";

      cardHtmlById.set("bounce", `
        <div class="module-card ${!bounceEnabled ? "module-disabled" : ""}" data-module-id="bounce">
          ${panel.renderModuleHeader("bounce", "🏀 Bounciness", renderToggleBtn("bounce", bounceEnabled))}
          <div id="collapse-body-mod-bounce" style="display: ${isCollapsed("mod-bounce") ? "none" : "block"};">
          ${!bounceEnabled ? `<div class="module-dep-warning">⚠️ Inactive: Bounciness behavior is disabled</div>` : ""}
          ${bounceMassWarning}
          <div id="prop-socket-bounce"></div>
          <div style="margin-top: 6px;">
            ${renderToggleRow("check-mod-vert-bounce", "Vertical Bounce", Boolean(e.bounceModule?.verticalBounce), "Save Vertical Bounce to project")}
          </div>
          ${bounceVertWarning}
          </div>
        </div>
      `);
    }

    // 6. Vertical Position Module
    if (hasVertPosModule) {
      attachedCount++;
      cardHtmlById.set("verticalPosition", `
        <div class="module-card ${!vertPosEnabled ? "module-disabled" : ""}" data-module-id="verticalPosition">
          ${panel.renderModuleHeader("verticalPosition", "↕️ Vertical Position", renderToggleBtn("verticalPosition", vertPosEnabled))}
          <div id="collapse-body-mod-verticalPosition" style="display: ${isCollapsed("mod-verticalPosition") ? "none" : "block"};">
          ${!vertPosEnabled ? `<div class="module-dep-warning">⚠️ Inactive: Vertical Position behavior is disabled</div>` : ""}
          <div class="slider-group">
            <div class="slider-label">
              <span>Elevation (z)</span>
              <span id="val-entity-elevation">${e.position.z.toFixed(2)}</span>
            </div>
            <input type="range" id="slide-entity-elevation" min="0.0" max="4.0" step="0.05" value="${e.position.z}">
          </div>
          </div>
        </div>
      `);
    }

    // 7. Gravity Module
    if (hasGravityModule) {
      attachedCount++;
      const gravVertWarning = !hasVertPosModule
        ? `<div class="module-dep-warning">⚠️ Requires Vertical Position behavior</div>`
        : (!vertPosEnabled ? `<div class="module-dep-warning">⚠️ Inactive: Vertical Position behavior is disabled</div>` : "");

      cardHtmlById.set("gravity", `
        <div class="module-card ${!gravEnabled ? "module-disabled" : ""}" data-module-id="gravity">
          ${panel.renderModuleHeader("gravity", "🪐 Gravity", renderToggleBtn("gravity", gravEnabled))}
          <div id="collapse-body-mod-gravity" style="display: ${isCollapsed("mod-gravity") ? "none" : "block"};">
          ${!gravEnabled ? `<div class="module-dep-warning">⚠️ Inactive: Gravity behavior is disabled</div>` : ""}
          ${gravVertWarning}
          <div style="margin-top: 6px;">
            <div id="scrub-container-mod-gravity"></div>
            <div class="module-global-warning">
              <span>🌐</span>
              <span><strong>Global Variable:</strong> Changing gravity modifies world gravitational acceleration across the entire arena and all entities.</span>
            </div>
          </div>
          </div>
        </div>
      `);
    }

    // 8. Roll Module
    if (hasRollModule) {
      attachedCount++;
      const rollFricWarning = !hasFrictionModule
        ? `<div class="module-dep-warning">ℹ️ Spin not resisted without Friction behavior</div>`
        : (!fricEnabled ? `<div class="module-dep-warning">ℹ️ Spin not resisted: Friction behavior is disabled</div>` : "");

      cardHtmlById.set("roll", `
        <div class="module-card ${!rollEnabled ? "module-disabled" : ""}" data-module-id="roll">
          ${panel.renderModuleHeader("roll", "🔄 Roll", renderToggleBtn("roll", rollEnabled))}
          <div id="collapse-body-mod-roll" style="display: ${isCollapsed("mod-roll") ? "none" : "block"};">
          ${!rollEnabled ? `<div class="module-dep-warning">⚠️ Inactive: Roll behavior is disabled</div>` : ""}
          ${rollFricWarning}
          <div id="prop-socket-roll-resist"></div>
          ${renderToggleRow("check-roll-bumpy-enabled", "Bumpy Roll (Hop on Bumps)", Boolean(e.rollModule?.bumpyRollEnabled), "Save Bumpy Roll to project")}
          <div id="prop-socket-roll-bumpiness" style="display: ${e.rollModule?.bumpyRollEnabled ? "block" : "none"};"></div>
          </div>
        </div>
      `);
    }

    // Character Abilities
    if (isChar && char) {
      if (hasWalkingModule) {
        attachedCount++;
        const walkFricWarning = !hasFrictionModule
          ? `<div class="module-dep-warning">⚠️ Requires Friction behavior (feet slip without ground traction)</div>`
          : (!fricEnabled ? `<div class="module-dep-warning">⚠️ Inactive: Friction behavior is disabled</div>` : "");

        cardHtmlById.set("walking", `
          <div class="module-card ${!walkEnabled ? "module-disabled" : ""}" data-module-id="walking">
            ${panel.renderModuleHeader("walking", "🚶 Walking Ability", renderToggleBtn("walking", walkEnabled))}
            <div id="collapse-body-mod-walking" style="display: ${isCollapsed("mod-walking") ? "none" : "block"};">
            ${!walkEnabled ? `<div class="module-dep-warning">⚠️ Inactive: Walking Ability is disabled</div>` : ""}
            ${walkFricWarning}
            ${renderToggleRow("check-walk-in-air", "Air Control (Walk in Air)", Boolean(char.walkingModule?.walkInAir), "Save Air Control to project")}
            ${renderToggleRow("check-can-sprint", "Can Sprint (Shift / Gamepad)", Boolean(char.walkingModule?.canSprint), "Save Can Sprint to project")}
            <div id="prop-socket-walk-force"></div>
            <div id="prop-socket-walk-speed"></div>
            <div id="prop-socket-walk-power-cap"></div>
            <div id="prop-socket-sprint-speed"></div>
            <div id="prop-socket-sprint-power-cap"></div>
            <div id="prop-socket-air-fric"></div>
            ${renderToggleRow("check-walk-energy", "Walk Consumes Energy", Boolean(char.walkingModule?.walkConsumesEnergy), "Save Walk Consumes Energy to project")}
            <div id="field-walk-partial-power" style="display: ${char.walkingModule?.walkConsumesEnergy ? "block" : "none"}; padding-left: 8px;">
              ${renderToggleRow("check-walk-partial-power", "Allow Partial Power", Boolean(char.walkingModule?.walkAllowPartialPower), "Save Walk Partial Power to project")}
            </div>
            ${renderToggleRow("check-sprint-energy", "Sprint Consumes Energy", Boolean(char.walkingModule?.sprintConsumesEnergy), "Save Sprint Consumes Energy to project")}
            <div id="field-sprint-partial-power" style="display: ${char.walkingModule?.sprintConsumesEnergy ? "block" : "none"}; padding-left: 8px;">
              ${renderToggleRow("check-sprint-partial-power", "Allow Partial Power", Boolean(char.walkingModule?.sprintAllowPartialPower), "Save Sprint Partial Power to project")}
            </div>
            </div>
          </div>
        `);
      }


      if (hasRollMovementModule && char.rollMovementModule) {
        attachedCount++;
        cardHtmlById.set("rollMovement", `
          <div class="module-card ${!rollMovementEnabled ? "module-disabled" : ""}" data-module-id="rollMovement">
            ${panel.renderModuleHeader("rollMovement", "🌀 Roll Movement Ability", renderToggleBtn("rollMovement", rollMovementEnabled))}
            <div id="collapse-body-mod-rollMovement" style="display: ${isCollapsed("mod-rollMovement") ? "none" : "block"};">
            ${!rollMovementEnabled ? `<div class="module-dep-warning">⚠️ Inactive: Roll Movement Ability is disabled</div>` : ""}
            <div id="prop-socket-roll-base-accel"></div>
            <div id="prop-socket-roll-sprint-accel"></div>
            <div id="prop-socket-roll-max-speed"></div>
            ${renderToggleRow("check-roll-enforce-max-speed", "Enforce Max Roll Speed", Boolean(char.rollMovementModule.enforceMaxRollSpeed), "Save Enforce Max Roll Speed to project")}
            <div id="prop-socket-roll-sprint-speed"></div>
            ${renderToggleRow("check-roll-enforce-max-sprint-speed", "Enforce Max Sprint Speed", Boolean(char.rollMovementModule.enforceMaxSprintSpeed), "Save Enforce Max Sprint Speed to project")}
            <div id="prop-socket-roll-free-resistance"></div>
            <div id="prop-socket-roll-brake-resistance"></div>
            <div id="prop-socket-roll-bounce"></div>
            <div id="prop-socket-roll-brake-bounce"></div>
            <div id="prop-socket-roll-anti-drift-resistance"></div>
            <div id="prop-socket-roll-power-cap"></div>
            <div id="prop-socket-roll-sprint-power-cap"></div>
            ${renderToggleRow("check-roll-energy", "Roll Consumes Energy", Boolean(char.rollMovementModule.rollConsumesEnergy), "Save Roll Consumes Energy to project")}
            <div id="field-roll-partial-power" style="display: ${char.rollMovementModule.rollConsumesEnergy ? "block" : "none"}; padding-left: 8px;">
              ${renderToggleRow("check-roll-partial-power", "Allow Partial Power", Boolean(char.rollMovementModule.rollAllowPartialPower), "Save Roll Partial Power to project")}
            </div>
            ${renderToggleRow("check-roll-sprint-energy", "Sprint Consumes Energy", Boolean(char.rollMovementModule.sprintConsumesEnergy), "Save Sprint Consumes Energy to project")}
            <div id="field-roll-sprint-partial-power" style="display: ${char.rollMovementModule.sprintConsumesEnergy ? "block" : "none"}; padding-left: 8px;">
              ${renderToggleRow("check-roll-sprint-partial-power", "Allow Partial Power (Sprint)", Boolean(char.rollMovementModule.sprintAllowPartialPower), "Save Sprint Partial Power to project")}
            </div>
            ${renderToggleRow("check-roll-brake-energy", "Brake Consumes Energy", Boolean(char.rollMovementModule.brakeConsumesEnergy), "Save Brake Consumes Energy to project")}
            <div id="field-roll-brake-partial-power" style="display: ${char.rollMovementModule.brakeConsumesEnergy ? "block" : "none"}; padding-left: 8px;">
              ${renderToggleRow("check-roll-brake-partial-power", "Allow Partial Power (Brake)", Boolean(char.rollMovementModule.brakeAllowPartialPower), "Save Brake Partial Power to project")}
            </div>
            </div>
          </div>
        `);
      }

      if (hasLocomotionStanceModule && char.locomotionStanceModule) {
        attachedCount++;
        const activeMode = char.locomotionMode;
        cardHtmlById.set("locomotionStance", `
          <div class="module-card ${!stanceEnabled ? "module-disabled" : ""}" data-module-id="locomotionStance">
            ${panel.renderModuleHeader("locomotionStance", "🔄 Locomotion Stance Manager", renderToggleBtn("locomotionStance", stanceEnabled))}
            <div id="collapse-body-mod-locomotionStance" style="display: ${isCollapsed("mod-locomotionStance") ? "none" : "block"};">
            ${!stanceEnabled ? `<div class="module-dep-warning">⚠️ Inactive: Locomotion Stance Manager is disabled</div>` : ""}
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; background: rgba(0,0,0,0.25); padding: 6px 10px; border-radius: 4px;">
              <span style="font-size: 0.72rem; color: #94a3b8; font-weight: 600;">Active Stance:</span>
              <div style="display: flex; gap: 6px; align-items: center;">
                <span id="badge-active-stance" style="font-size: 0.72rem; font-weight: 800; color: #38bdf8; background: rgba(56,189,248,0.15); border: 1px solid #38bdf8; padding: 2px 8px; border-radius: 4px; text-transform: uppercase;">
                  ${activeMode}
                </span>
                <button id="btn-dev-cycle-stance" class="btn-secondary-action" type="button" style="font-size: 0.68rem; padding: 2px 8px; background: rgba(255,255,255,0.06); border: 1px solid rgba(148,163,184,0.3); color: #fff; border-radius: 3px; cursor: pointer;">
                  🔄 Switch Stance
                </button>
              </div>
            </div>
            <div style="display: flex; flex-direction: column; gap: 6px; font-size: 0.70rem; color: #cbd5e1;">
              <span style="font-weight: 600; color: #94a3b8;">Supported Stances:</span>
              <div style="display: flex; gap: 12px;">
                <label style="display: flex; align-items: center; gap: 4px; cursor: pointer;">
                  <input type="checkbox" id="check-stance-support-walk" ${char.locomotionStanceModule.supportedModes.includes("walk") ? "checked" : ""} />
                  <span>🏃 Walk</span>
                </label>
                <label style="display: flex; align-items: center; gap: 4px; cursor: pointer;">
                  <input type="checkbox" id="check-stance-support-roll" ${char.locomotionStanceModule.supportedModes.includes("roll") ? "checked" : ""} />
                  <span>🌀 Roll</span>
                </label>
                <label style="display: flex; align-items: center; gap: 4px; cursor: pointer;">
                  <input type="checkbox" id="check-stance-support-fly" ${char.locomotionStanceModule.supportedModes.includes("fly") ? "checked" : ""} />
                  <span>🦅 Fly</span>
                </label>
              </div>
            </div>
            <div style="margin-top: 8px; padding-top: 6px; border-top: 1px dashed rgba(148,163,184,0.2);">
              ${renderToggleRow("check-stance-walk-while-rolling", "Allow Walking While Rolling", Boolean(char.locomotionStanceModule.canWalkWhileRolling), "Allow character to engage walking locomotion while actively rolling")}
              ${renderToggleRow("check-stance-auto-walk-no-energy", "Auto-Walk When Out of Roll Energy", Boolean(char.locomotionStanceModule.autoWalkWhenOutOfRollEnergy), "Automatically switch from roll to walk (with auto-brake) on horizontal move when out of energy, and return to roll once energy recovers")}
            </div>
            </div>
          </div>
        `);
      }

      if (hasPickupModule) {
        attachedCount++;
        cardHtmlById.set("pickup", `
          <div class="module-card ${!pickupEnabled ? "module-disabled" : ""}" data-module-id="pickup">
            ${panel.renderModuleHeader("pickup", "✋ Pickup Ability", renderToggleBtn("pickup", pickupEnabled))}
            <div id="collapse-body-mod-pickup" style="display: ${isCollapsed("mod-pickup") ? "none" : "block"};">
            ${!pickupEnabled ? `<div class="module-dep-warning">⚠️ Inactive: Pickup Ability is disabled</div>` : ""}
            <div id="prop-socket-pickup-reach"></div>
            <div id="prop-socket-pickup-power-cap"></div>
            <div id="prop-socket-pickup-max-rel-vel"></div>
            ${renderToggleRow("check-pickup-enforce-max-rel-vel", "Enforce Max Grab Rel. Velocity", Boolean(char.pickupModule?.enforceMaxGrabRelativeVelocity), "Save Enforce Max Grab Relative Velocity to project")}
            ${renderToggleRow("check-pickup-energy", "Consumes Energy", Boolean(char.pickupModule?.consumesEnergy), "Save Pickup Consumes Energy to project")}
            <div id="field-pickup-partial-power" style="display: ${char.pickupModule?.consumesEnergy ? "block" : "none"}; padding-left: 8px;">
              ${renderToggleRow("check-pickup-partial-power", "Allow Partial Power", Boolean(char.pickupModule?.allowPartialPower), "Save Pickup Partial Power to project")}
            </div>
            </div>
          </div>
        `);
      }

      if (hasGrappleModule) {
        attachedCount++;
        cardHtmlById.set("grapple", `
          <div class="module-card ${!grappleEnabled ? "module-disabled" : ""}" data-module-id="grapple">
            ${panel.renderModuleHeader("grapple", "🪢 Grapple & Shove Ability", renderToggleBtn("grapple", grappleEnabled))}
            <div id="collapse-body-mod-grapple" style="display: ${isCollapsed("mod-grapple") ? "none" : "block"};">
            ${!grappleEnabled ? `<div class="module-dep-warning">⚠️ Inactive: Grapple & Shove Ability is disabled</div>` : ""}
            <div style="font-size: 0.76rem; color: #94a3b8; margin: 4px 0 6px 0;">
              Grapples heavy objects and other characters with grounded physics. Pressing Throw during a grapple shoves the target with momentum recoil.
            </div>
            <div id="prop-socket-grapple-reach"></div>
            <div id="prop-socket-grapple-shove-impulse"></div>
            <div id="prop-socket-grapple-breakout-ratio"></div>
            <div id="prop-socket-grapple-power-cap"></div>
            <div id="prop-socket-grapple-max-rel-vel"></div>
            ${renderToggleRow("check-grapple-enforce-max-rel-vel", "Enforce Max Grab Rel. Velocity", Boolean(char.grappleModule?.enforceMaxGrabRelativeVelocity), "Save Enforce Max Grab Relative Velocity to project")}
            ${renderToggleRow("check-grapple-energy", "Consumes Energy", Boolean(char.grappleModule?.consumesEnergy), "Save Grapple Consumes Energy to project")}
            <div id="field-grapple-partial-power" style="display: ${char.grappleModule?.consumesEnergy ? "block" : "none"}; padding-left: 8px;">
              ${renderToggleRow("check-grapple-partial-power", "Allow Partial Power", Boolean(char.grappleModule?.allowPartialPower), "Save Grapple Partial Power to project")}
            </div>
            </div>
          </div>
        `);
      }

      if (hasThrowModule) {
        attachedCount++;

        cardHtmlById.set("throw", `
          <div class="module-card ${!throwEnabled ? "module-disabled" : ""}" data-module-id="throw">
            ${panel.renderModuleHeader("throw", "⚾ Throw Ability", renderToggleBtn("throw", throwEnabled))}
            <div id="collapse-body-mod-throw" style="display: ${isCollapsed("mod-throw") ? "none" : "block"};">
            ${!throwEnabled ? `<div class="module-dep-warning">⚠️ Inactive: Throw Ability is disabled</div>` : ""}
            <div id="prop-socket-throw-force"></div>
            <div id="prop-socket-throw-max-height"></div>
            <div id="prop-socket-throw-power-cap"></div>
            ${renderToggleRow("check-throw-energy", "Consumes Energy", Boolean(char.throwModule?.consumesEnergy), "Save Throw Consumes Energy to project")}
            </div>
          </div>
        `);
      }

      if (hasJumpModule) {
        attachedCount++;
        const jumpVertWarning = !hasVertPosModule
          ? `<div class="module-dep-warning">⚠️ Requires Vertical Position (3D Z-axis)</div>`
          : (!vertPosEnabled ? `<div class="module-dep-warning">⚠️ Inactive: Vertical Position behavior is disabled</div>` : "");

        cardHtmlById.set("jump", `
          <div class="module-card ${!jumpEnabled ? "module-disabled" : ""}" data-module-id="jump">
            ${panel.renderModuleHeader("jump", "🦘 Jump Ability", renderToggleBtn("jump", jumpEnabled))}
            <div id="collapse-body-mod-jump" style="display: ${isCollapsed("mod-jump") ? "none" : "block"};">
            ${!jumpEnabled ? `<div class="module-dep-warning">⚠️ Inactive: Jump Ability is disabled</div>` : ""}
            ${jumpVertWarning}
            <div id="prop-socket-jump-strength"></div>
            <div id="prop-socket-jump-max-speed"></div>
            <div id="prop-socket-jump-power-cap"></div>
            ${renderToggleRow("check-jump-require-vz-lte-zero", "Require Vz <= 0", Boolean(char.jumpRequireNonPositiveVelocity), "Save Jump Require Vz <= 0 to project")}
            ${renderToggleRow("check-jump-energy", "Consumes Energy", Boolean(char.jumpConsumesEnergy), "Save Jump Consumes Energy to project")}
            <div id="field-jump-partial-power" style="display: ${char.jumpConsumesEnergy ? "block" : "none"}; padding-left: 8px;">
              ${renderToggleRow("check-jump-partial-power", "Allow Partial Power", Boolean(char.jumpAllowPartialPower), "Save Jump Partial Power to project")}
            </div>
            </div>
          </div>
        `);
      }

      if (hasEdgeAssistModule) {
        attachedCount++;
        cardHtmlById.set("wallEdgeAssist", `
          <div class="module-card ${!edgeAssistEnabled ? "module-disabled" : ""}" data-module-id="wallEdgeAssist">
            ${panel.renderModuleHeader("wallEdgeAssist", "🛡️ Wall Edge Assist", renderToggleBtn("wallEdgeAssist", edgeAssistEnabled))}
            <div id="collapse-body-mod-wallEdgeAssist" style="display: ${isCollapsed("mod-wallEdgeAssist") ? "none" : "block"};">
            ${!edgeAssistEnabled ? `<div class="module-dep-warning">⚠️ Inactive: Wall Edge Assist is disabled</div>` : ""}
            <div class="toggle-row" style="margin-bottom: 8px;">
              <label style="font-size: 0.8rem;">Prevent Walk-Off</label>
              <button id="toggle-edge-walkoff" class="btn-toggle ${char.wallEdgeAssistModule?.preventWalkOff ? "active" : ""}">
                ${char.wallEdgeAssistModule?.preventWalkOff ? "Active" : "Inactive"}
              </button>
            </div>
            <div id="prop-socket-edge-hang"></div>
            </div>
          </div>
        `);
      }

      if (hasClimbingModule) {
        attachedCount++;
        const climbVertWarning = !hasVertPosModule
          ? `<div class="module-dep-warning">⚠️ Requires Vertical Position (3D Z-axis)</div>`
          : (!vertPosEnabled ? `<div class="module-dep-warning">⚠️ Inactive: Vertical Position behavior is disabled</div>` : "");

        cardHtmlById.set("climbing", `
          <div class="module-card ${!climbEnabled ? "module-disabled" : ""}" data-module-id="climbing">
            ${panel.renderModuleHeader("climbing", "🧗 Climbing Ability", renderToggleBtn("climbing", climbEnabled))}
            <div id="collapse-body-mod-climbing" style="display: ${isCollapsed("mod-climbing") ? "none" : "block"};">
            ${!climbEnabled ? `<div class="module-dep-warning">⚠️ Inactive: Climbing Ability is disabled</div>` : ""}
            ${climbVertWarning}
            <div class="toggle-row" style="margin-bottom: 8px;">
              <label style="font-size: 0.8rem;">Sideways Climb</label>
              <button id="toggle-climb-sideways" class="btn-toggle ${char.climbingModule?.horizontalClimb ? "active" : ""}">
                ${char.climbingModule?.horizontalClimb ? "Active" : "Inactive"}
              </button>
            </div>
            <div id="prop-socket-climb-adhesion"></div>
            <div id="prop-socket-climb-speed"></div>
            <div id="prop-socket-climb-power-cap"></div>
            ${renderToggleRow("check-climb-energy", "Consumes Energy", Boolean(char.climbingModule?.consumesEnergy), "Save Climb Consumes Energy to project")}
            <div id="field-climb-partial-power" style="display: ${char.climbingModule?.consumesEnergy ? "block" : "none"}; padding-left: 8px;">
              ${renderToggleRow("check-climb-partial-power", "Allow Partial Power", Boolean(char.climbingModule?.allowPartialPower), "Save Climb Partial Power to project")}
            </div>
            </div>
          </div>
        `);
      }
    }

    // Health & Vitality Module
    if (hasHealthModule && e.healthModule) {
      attachedCount++;
      const hm = e.healthModule;
      cardHtmlById.set("health", `
        <div class="module-card ${!healthEnabled ? "module-disabled" : ""}" data-module-id="health">
          ${panel.renderModuleHeader("health", "❤️ Health & Vitality", renderToggleBtn("health", healthEnabled))}
          <div id="collapse-body-mod-health" style="display: ${isCollapsed("mod-health") ? "none" : "block"};">
          ${!healthEnabled ? `<div class="module-dep-warning">⚠️ Inactive: Health & Vitality is disabled</div>` : ""}
          <div style="font-size: 0.78rem; color: #94a3b8; margin: 4px 0 6px 0; display: flex; justify-content: space-between;">
            <span>Current Status:</span>
            <span id="val-entity-health-status" style="font-family: monospace; font-weight: 600; color: ${hm.currentHp < hm.maxHp * 0.3 ? "#ef4444" : (hm.currentHp < hm.maxHp * 0.6 ? "#f59e0b" : "#22c55e")};">
              ${hm.currentHp.toFixed(1)} / ${hm.maxHp.toFixed(1)} HP (${((hm.currentHp / Math.max(0.1, hm.maxHp)) * 100).toFixed(0)}%)
            </span>
          </div>

          <div id="prop-socket-health-cur"></div>
          <div id="prop-socket-health-max"></div>
          <div id="prop-socket-health-healrate"></div>
          <div id="prop-socket-health-joulesperhp"></div>
          <div id="prop-socket-health-power-cap"></div>

          ${renderToggleRow("check-health-energy", "Healing Consumes Energy", Boolean(hm.consumesEnergy), "Save Healing Consumes Energy to project")}
          <div id="field-health-partial-power" style="display: ${hm.consumesEnergy ? "block" : "none"}; padding-left: 8px;">
            ${renderToggleRow("check-health-partial-power", "Allow Partial Power", Boolean(hm.allowPartialPower), "Save Health Partial Power to project")}
          </div>
          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 4px; margin-top: 8px;">
            <button id="btn-health-sub10" class="btn-secondary-action" style="padding: 4px; font-size: 0.75rem; color: #ef4444; border-color: rgba(239, 68, 68, 0.4);">
              -10 Dmg
            </button>
            <button id="btn-health-add10" class="btn-secondary-action" style="padding: 4px; font-size: 0.75rem; color: #22c55e; border-color: rgba(34, 197, 94, 0.4);">
              +10 Heal
            </button>
            <button id="btn-health-kill" class="btn-secondary-action" style="padding: 4px; font-size: 0.75rem; color: #dc2626; border-color: rgba(220, 38, 38, 0.4);">
              💀 Kill (0 HP)
            </button>
            <button id="btn-health-full" class="btn-secondary-action" style="padding: 4px; font-size: 0.75rem; color: #38bdf8; border-color: rgba(56, 189, 248, 0.4);">
              ✨ Full HP
            </button>
          </div>
          </div>
        </div>
      `);
    }

    // Damage Aura Module
    if (hasDamageAuraModule && e.damageAuraModule) {
      attachedCount++;
      cardHtmlById.set("damageAura", `
        <div class="module-card ${!damageAuraEnabled ? "module-disabled" : ""}" data-module-id="damageAura">
          ${panel.renderModuleHeader("damageAura", "☣️ Damage Aura", renderToggleBtn("damageAura", damageAuraEnabled))}
          <div id="collapse-body-mod-damageAura" style="display: ${isCollapsed("mod-damageAura") ? "none" : "block"};">
          ${!damageAuraEnabled ? `<div class="module-dep-warning">⚠️ Inactive: Damage Aura is disabled</div>` : ""}
          <div style="font-size: 0.76rem; color: #94a3b8; margin: 4px 0 6px 0;">
            Radiates continuous damage in a 3D spherical radius to all entities with a Health behavior.
          </div>
          <div id="prop-socket-aura-radius"></div>
          <div id="prop-socket-aura-rate"></div>
          </div>
        </div>
      `);
    }

    // Damage Solver & Armor Module
    if (hasDamageSolverModule && e.damageSolverModule) {
      attachedCount++;
      const healthWarning = !hasHealthModule
        ? `<div class="module-dep-warning">⚠️ Inactive: Requires Health & Vitality behavior</div>`
        : "";
      cardHtmlById.set("damageSolver", `
        <div class="module-card ${!damageSolverEnabled ? "module-disabled" : ""}" data-module-id="damageSolver">
          ${panel.renderModuleHeader("damageSolver", "🛡️ Damage Solver & Armor", renderToggleBtn("damageSolver", damageSolverEnabled))}
          <div id="collapse-body-mod-damageSolver" style="display: ${isCollapsed("mod-damageSolver") ? "none" : "block"};">
          ${!damageSolverEnabled ? `<div class="module-dep-warning">⚠️ Inactive: Damage Solver is disabled</div>` : ""}
          ${healthWarning}
          <div style="font-size: 0.76rem; color: #94a3b8; margin: 4px 0 6px 0;">
            Converts physical impacts, wall collisions, and collisions with freebodies into shock damage.
          </div>
          <div id="prop-socket-impact-susceptibility"></div>
          <div id="prop-socket-piercing-multiplier"></div>
          <div id="prop-socket-min-shock-thresh"></div>
          <div id="prop-socket-self-impact-weight"></div>
          <div style="margin-top: 8px; border-top: 1px solid rgba(148, 163, 184, 0.15); padding-top: 6px;">
            <div id="scrub-container-mod-collision-damage-scale"></div>
            <div class="module-global-warning">
              <span>🌐</span>
              <span><strong>Global Variable:</strong> Changing collision damage scale alters HP shock damage for collisions across all entities in the arena.</span>
            </div>
          </div>
          </div>
        </div>
      `);
    }

    // Consume Module
    if (hasConsumeModule && char && char.consumeModule) {
      attachedCount++;
      cardHtmlById.set("consume", `
        <div class="module-card ${!consumeEnabled ? "module-disabled" : ""}" data-module-id="consume">
          ${panel.renderModuleHeader("consume", "🍴 Consume Ability", renderToggleBtn("consume", consumeEnabled))}
          <div id="collapse-body-mod-consume" style="display: ${isCollapsed("mod-consume") ? "none" : "block"};">
          ${!consumeEnabled ? `<div class="module-dep-warning">⚠️ Inactive: Item consumption is disabled</div>` : ""}
          <div style="font-size: 0.76rem; color: #94a3b8; margin: 4px 0 6px 0;">
            Governs this character's ability to consume physical items. The character will only consume held items whose tags match their accepted list.
          </div>

          <div id="prop-socket-consume-speed-multiplier"></div>
          <div id="prop-socket-consume-tags" style="margin-top: 6px;"></div>
          </div>
        </div>
      `);
    }

    // Laser Blast Module
    if (hasLaserModule && char && char.laserModule) {
      attachedCount++;
      const lm = char.laserModule;
      const curPower = lm.actualPowerWatts;
      const isFiring = lm.isFiring;
      const isAiming = lm.isAiming;
      const stateStr = isFiring ? "🔥 FIRING" : (isAiming ? "🎯 AIMING" : "💤 IDLE");
      const stateColor = isFiring ? "#f43f5e" : (isAiming ? "#06b6d4" : "#94a3b8");

      cardHtmlById.set("laser", `
        <div class="module-card ${!laserEnabled ? "module-disabled" : ""}" data-module-id="laser">
          ${panel.renderModuleHeader("laser", "☢️ Laser Blast", renderToggleBtn("laser", laserEnabled))}
          <div id="collapse-body-mod-laser" style="display: ${isCollapsed("mod-laser") ? "none" : "block"};">
          ${!laserEnabled ? `<div class="module-dep-warning">⚠️ Inactive: Laser ability is disabled</div>` : ""}
          <div style="font-size: 0.76rem; color: #94a3b8; margin: 4px 0 6px 0;">
            Continuous straight-line laser blast. Hold <strong>Left Ctrl</strong> (or Gamepad <strong>LB</strong>) to aim; hold <strong>Left Click</strong> (or pull Gamepad <strong>Right Trigger</strong>) to fire. Trigger pull depth scales power continuously (0&ndash;100%). Scroll wheel tunes damage rate on keyboard.
          </div>

          <div style="display: flex; justify-content: space-between; align-items: center; background: rgba(15, 23, 42, 0.6); padding: 5px 8px; border-radius: 4px; margin-bottom: 6px; border: 1px solid rgba(6, 182, 212, 0.2);">
            <span style="font-size: 0.76rem; font-weight: 600; color: #e2e8f0;">State: <span id="label-laser-state" style="color: ${stateColor}; font-weight: 700;">${stateStr}</span></span>
            <span style="font-size: 0.76rem; font-weight: 600; color: #06b6d4;">Power: <span id="label-laser-power">${curPower.toFixed(0)} W</span></span>
          </div>

          <div id="prop-socket-laser-damage-rate"></div>
          <div id="prop-socket-laser-max-damage-rate"></div>
          <div id="prop-socket-laser-thickness"></div>
          <div id="prop-socket-laser-max-power"></div>
          <div id="prop-socket-laser-kickback-mult"></div>

          ${renderToggleRow("check-laser-consumes-energy", "Consumes Energy", Boolean(lm.consumesEnergy), "Save Laser Consumes Energy to project")}
          <div id="field-laser-partial-power" style="display: ${lm.consumesEnergy ? "block" : "none"}; padding-left: 8px;">
            ${renderToggleRow("check-laser-partial-power", "Allow Partial Power", Boolean(lm.allowPartialPower), "Save Laser Partial Power to project")}
          </div>
          </div>
        </div>
      `);
    }

    // Melee Module
    if (hasMeleeModule && char && char.meleeModule) {
      attachedCount++;
      const mm = char.meleeModule;
      cardHtmlById.set("melee", `
        <div class="module-card ${!meleeEnabled ? "module-disabled" : ""}" data-module-id="melee">
          ${panel.renderModuleHeader("melee", "🥊 Melee Attack", renderToggleBtn("melee", meleeEnabled))}
          <div id="collapse-body-mod-melee" style="display: ${isCollapsed("mod-melee") ? "none" : "block"};">
          ${!meleeEnabled ? `<div class="module-dep-warning">⚠️ Inactive: Melee attack is disabled</div>` : ""}
          <div style="font-size: 0.76rem; color: #94a3b8; margin: 4px 0 6px 0;">
            Rapid burst physical punch attack with Newton's 3rd Law momentum knockback, recoil exchange, and force-based damage shock. Trigger: <b>Ctrl + Right Click</b> (Keyboard) or <b>X button</b> (Gamepad) in facing direction.
          </div>

          <div id="prop-socket-melee-max-force"></div>
          <div id="prop-socket-melee-frequency"></div>
          <div id="prop-socket-melee-reach"></div>
          <div id="prop-socket-melee-width"></div>
          <div id="prop-socket-melee-max-power"></div>

          ${renderToggleRow("check-melee-consumes-energy", "Consumes Energy", Boolean(mm.consumesEnergy), "Save Melee Consumes Energy to project")}
          <div id="field-melee-partial-power" style="display: ${mm.consumesEnergy ? "block" : "none"}; padding-left: 8px;">
            ${renderToggleRow("check-melee-partial-power", "Allow Partial Power", Boolean(mm.allowPartialPower), "Save Melee Partial Power to project")}
          </div>
          </div>
        </div>
      `);
    }

    // Telepunch Module
    if (hasTelepunchModule && char && char.telepunchModule) {
      attachedCount++;
      const tp = char.telepunchModule;
      cardHtmlById.set("telepunch", `
        <div class="module-card ${!telepunchEnabled ? "module-disabled" : ""}" data-module-id="telepunch">
          ${panel.renderModuleHeader("telepunch", "🔮 Telepunch (Psychokinetic Wave)", renderToggleBtn("telepunch", telepunchEnabled))}
          <div id="collapse-body-mod-telepunch" style="display: ${isCollapsed("mod-telepunch") ? "none" : "block"};">
          ${!telepunchEnabled ? `<div class="module-dep-warning">⚠️ Inactive: Telepunch wave is disabled</div>` : ""}
          <div style="font-size: 0.76rem; color: #94a3b8; margin: 4px 0 6px 0;">
            Radiates a psychokinetic force wave originating in front of the character across vertical layers (below, current, above) to push entities and deflect bullets.
          </div>

          <div id="prop-socket-telepunch-start-offset"></div>
          <div id="prop-socket-telepunch-max-range"></div>
          <div id="prop-socket-telepunch-wave-speed"></div>
          <div id="prop-socket-telepunch-arc-deg"></div>
          <div id="prop-socket-telepunch-impact-force"></div>
          <div id="prop-socket-telepunch-max-power"></div>
          <div id="prop-socket-telepunch-frequency"></div>
          <div id="prop-socket-telepunch-damage-mult"></div>
          <div id="prop-socket-telepunch-kickback-mult"></div>

          <div class="slider-group" style="margin-top: 6px; margin-bottom: 6px;">
            <div class="slider-label" style="display: flex; align-items: center; justify-content: space-between;">
              <span>Vertical Layer Span</span>
              <button type="button" class="prop-save-btn" id="btn-save-telepunch-layer-span" title="Save Telepunch Layer Span to project">💾</button>
            </div>
            <select id="select-telepunch-layer-span" class="dev-select" style="width: 100%; margin-top: 3px;">
              <option value="0" ${tp.verticalLayerSpan === 0 ? "selected" : ""}>0 (Current Layer Only — 1 layer)</option>
              <option value="1" ${tp.verticalLayerSpan === 1 ? "selected" : ""}>1 (±1 Layer — 3 layers total)</option>
              <option value="2" ${tp.verticalLayerSpan === 2 ? "selected" : ""}>2 (±2 Layers — 5 layers total)</option>
            </select>
          </div>

          ${renderToggleRow("check-telepunch-require-empty-handed", "Require Empty-Handed", Boolean(tp.requireEmptyHanded), "Save Require Empty-Handed to project")}
          ${renderToggleRow("check-telepunch-deflect-bullets", "Deflect Incoming Bullets", Boolean(tp.deflectBullets), "Save Deflect Incoming Bullets to project")}
          ${renderToggleRow("check-telepunch-consumes-energy", "Consumes Energy", Boolean(tp.consumesEnergy), "Save Telepunch Consumes Energy to project")}
          <div id="field-telepunch-partial-power" style="display: ${tp.consumesEnergy ? "block" : "none"}; padding-left: 8px;">
            ${renderToggleRow("check-telepunch-partial-power", "Allow Partial Power", Boolean(tp.allowPartialPower), "Save Telepunch Partial Power to project")}
          </div>
          </div>
        </div>
      `);
    }

    // Ground Slam Module
    if (hasSlamModule && char && char.slamModule) {
      attachedCount++;
      const sm = char.slamModule;
      cardHtmlById.set("slam", `
        <div class="module-card ${!slamEnabled ? "module-disabled" : ""}" data-module-id="slam">
          ${panel.renderModuleHeader("slam", "💥 Ground Slam", renderToggleBtn("slam", slamEnabled))}
          <div id="collapse-body-mod-slam" style="display: ${isCollapsed("mod-slam") ? "none" : "block"};">
          ${!slamEnabled ? `<div class="module-dep-warning">⚠️ Inactive: Ground Slam is disabled</div>` : ""}
          <div style="font-size: 0.76rem; color: #94a3b8; margin: 4px 0 6px 0;">
            Hold Slam while falling after a jump until touchdown to unleash a radial ground shockwave combining downward momentum (mass × speed) with an energy-backed ground punch.
          </div>

          <div id="prop-socket-slam-max-force"></div>
          <div id="prop-socket-slam-max-power"></div>
          <div id="prop-socket-slam-momentum-scale"></div>
          <div id="prop-socket-slam-base-radius"></div>
          <div id="prop-socket-slam-max-radius"></div>
          <div id="prop-socket-slam-radius-scale"></div>
          <div id="prop-socket-slam-outward-knockback"></div>
          <div id="prop-socket-slam-upward-launch"></div>
          <div id="prop-socket-slam-damage-mult"></div>
          <div id="prop-socket-slam-min-height"></div>
          <div id="prop-socket-slam-ground-tol"></div>
          <div id="prop-socket-slam-cooldown"></div>

          ${renderToggleRow("check-slam-consumes-energy", "Consumes Energy", Boolean(sm.consumesEnergy), "Save Slam Consumes Energy to project")}
          <div id="field-slam-partial-power" style="display: ${sm.consumesEnergy ? "block" : "none"}; padding-left: 8px;">
            ${renderToggleRow("check-slam-partial-power", "Allow Partial Power", Boolean(sm.allowPartialPower), "Save Slam Partial Power to project")}
          </div>
          </div>
        </div>
      `);
    }

    // Consumable Module
    if (hasConsumableModule && e.consumableModule) {
      attachedCount++;
      const cm = e.consumableModule;
      const overallRatio = cm.getRemainingRatio(e.properties);
      const consumablePct = Math.min(100, Math.max(0, overallRatio * 100));
      const overallStatusText = cm.unlimited
        ? "♾️ Unlimited"
        : (cm.getEnabledEffects().length === 0 ? "No active properties" : `${consumablePct.toFixed(0)}% remaining`);

      const attachedEffectTypes = new Set(cm.effects.map((ef) => ef.type));
      const unattachedEffects = CONSUMABLE_EFFECT_CATALOG.filter((m) => !attachedEffectTypes.has(m.type));

      const effectsHtml = cm.effects.length === 0
        ? `
          <div style="font-size: 0.74rem; color: #94a3b8; padding: 8px; background: rgba(15, 23, 42, 0.55); border: 1px dashed rgba(148, 163, 184, 0.3); border-radius: 5px; text-align: center; margin: 6px 0;">
            No consumable properties added yet.<br>
            Click <strong>➕ Add Property</strong> below to add Energy, Health, or Stamina.
          </div>
        `
        : cm.effects.map((ef) => {
            const meta = getConsumableEffectMeta(ef.type);
            const curAmt = ef.getRemainingAmount(e.properties, cm.unlimited);
            const totalAmt = ef.getTotalAmount(e.properties);
            const efPct = cm.unlimited ? 100 : (totalAmt > 0 ? Math.min(100, Math.max(0, (curAmt / totalAmt) * 100)) : 0);
            const statusText = cm.unlimited
              ? `♾️ Unlimited (${ef.getRate(e.properties).toFixed(0)} ${meta.rateUnit})`
              : `${curAmt.toFixed(0)} / ${totalAmt.toFixed(0)} ${meta.unit} (${efPct.toFixed(0)}%)`;
            return `
              <div class="consumable-effect-subcard" data-effect-type="${ef.type}" style="margin-top: 6px; padding: 7px 8px; border-radius: 5px; border: 1px solid ${meta.color}44; background: rgba(15, 23, 42, 0.58); opacity: ${ef.enabled ? "1" : "0.55"};">
                <div style="display: flex; align-items: center; justify-content: space-between; gap: 6px; margin-bottom: 4px;">
                  <span style="font-size: 0.78rem; font-weight: 700; color: ${meta.color};">${meta.icon} ${meta.label}</span>
                  <div style="display: flex; align-items: center; gap: 4px;">
                    <button type="button" class="btn-toggle-module btn-toggle-consumable-effect ${ef.enabled ? "active" : "disabled"}" data-effect-type="${ef.type}" style="padding: 1px 6px; font-size: 0.68rem;">
                      ${ef.enabled ? "✓ On" : "✕ Off"}
                    </button>
                    <button type="button" class="btn-remove-module btn-remove-consumable-effect" data-effect-type="${ef.type}" style="padding: 1px 6px; font-size: 0.68rem;" title="Remove ${meta.label} property">✕</button>
                  </div>
                </div>
                <div style="display: flex; justify-content: space-between; font-size: 0.72rem; color: #cbd5e1; margin-bottom: 2px;">
                  <span>${meta.description}</span>
                </div>
                <div style="margin: 4px 0 6px 0;">
                  <div style="display: flex; justify-content: space-between; font-size: 0.72rem; font-weight: 600; color: #e2e8f0; margin-bottom: 2px;">
                    <span>Remaining</span>
                    <span id="label-consumable-effect-status-${ef.type}">${statusText}</span>
                  </div>
                  <div style="background: rgba(15, 23, 42, 0.85); border: 1px solid ${meta.color}40; border-radius: 4px; height: 7px; overflow: hidden;">
                    <div id="bar-consumable-effect-fill-${ef.type}" style="background: ${meta.gradient}; height: 100%; width: ${efPct}%; transition: width 0.1s ease;"></div>
                  </div>
                </div>
                <div id="prop-socket-consumable-effect-${ef.type}-total"></div>
                <div id="prop-socket-consumable-effect-${ef.type}-remaining"></div>
                <div id="prop-socket-consumable-effect-${ef.type}-rate"></div>
              </div>
            `;
          }).join("");

      const addEffectMenuHtml = unattachedEffects.length === 0
        ? `
          <div style="margin-top: 8px;">
            <button type="button" id="btn-add-consumable-effect" class="btn-secondary-action" disabled style="width: 100%; padding: 5px 8px; font-size: 0.74rem; opacity: 0.6;">
              ✓ All Properties Added
            </button>
          </div>
        `
        : `
          <div style="margin-top: 8px; position: relative;">
            <button type="button" id="btn-add-consumable-effect" class="btn-secondary-action" style="width: 100%; padding: 5px 8px; font-size: 0.74rem; color: #38bdf8; border-color: rgba(56, 189, 248, 0.45); background: rgba(56, 189, 248, 0.08);">
              ➕ Add Property (${unattachedEffects.length} available)
            </button>
            <div id="dropdown-add-consumable-effect" style="display: none; margin-top: 4px; background: rgba(15, 23, 42, 0.96); border: 1px solid rgba(56, 189, 248, 0.35); border-radius: 5px; overflow: hidden;">
              ${unattachedEffects.map((m) => `
                <button type="button" class="btn-add-consumable-effect-item" data-effect-type="${m.type}" style="width: 100%; display: flex; align-items: center; gap: 8px; padding: 6px 8px; background: transparent; border: none; border-bottom: 1px solid rgba(148, 163, 184, 0.12); color: #e2e8f0; cursor: pointer; text-align: left;">
                  <span style="font-size: 0.95rem;">${m.icon}</span>
                  <div style="display: flex; flex-direction: column;">
                    <span style="font-size: 0.76rem; font-weight: 700; color: ${m.color};">${m.label}</span>
                    <span style="font-size: 0.68rem; color: #94a3b8;">${m.description}</span>
                  </div>
                </button>
              `).join("")}
            </div>
          </div>
        `;

      cardHtmlById.set("consumable", `
        <div class="module-card ${!consumableEnabled ? "module-disabled" : ""}" data-module-id="consumable">
          ${panel.renderModuleHeader("consumable", "🍎 Consumable", renderToggleBtn("consumable", consumableEnabled))}
          <div id="collapse-body-mod-consumable" style="display: ${isCollapsed("mod-consumable") ? "none" : "block"};">
          ${!consumableEnabled ? `<div class="module-dep-warning">⚠️ Inactive: Consumable ingestion is disabled</div>` : ""}
          <div style="font-size: 0.76rem; color: #94a3b8; margin: 4px 0 6px 0;">
            Consumable physical item. Attach modular properties (Energy, Health, Stamina) that transfer into characters with matching accepted tags when consumed.
          </div>

          <div id="prop-socket-consumable-tag" style="margin-bottom: 6px;"></div>

          <div style="margin: 6px 0; display: flex; align-items: center; justify-content: space-between;">
            <label for="chk-consumable-unlimited" style="font-size: 0.78rem; font-weight: 600; color: #e2e8f0; cursor: pointer;">
              ♾️ Unlimited (Never Depletes)
            </label>
            <input type="checkbox" id="chk-consumable-unlimited" ${cm.unlimited ? "checked" : ""} style="cursor: pointer; accent-color: #ec4899; width: 16px; height: 16px;" />
          </div>

          <div style="margin: 6px 0;">
            <div style="display: flex; justify-content: space-between; font-size: 0.78rem; font-weight: 600; color: #e2e8f0; margin-bottom: 2px;">
              <span>Overall Remaining</span>
              <span id="label-consumable-status">${overallStatusText}</span>
            </div>
            <div style="background: rgba(15, 23, 42, 0.8); border: 1px solid rgba(34, 197, 94, 0.3); border-radius: 4px; height: 9px; overflow: hidden;">
              <div id="bar-consumable-fill" style="background: linear-gradient(90deg, #16a34a, #22c55e); height: 100%; width: ${consumablePct}%; transition: width 0.1s ease;"></div>
            </div>
          </div>

          <div style="margin-top: 8px; padding-top: 6px; border-top: 1px solid rgba(148, 163, 184, 0.16);">
            <div style="font-size: 0.72rem; font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em; color: #94a3b8; margin-bottom: 2px;">
              Consumable Properties (${cm.effects.length})
            </div>
            ${effectsHtml}
            ${addEffectMenuHtml}
          </div>
          </div>
        </div>
      `);
    }

    // Gun Module
    if (hasGunModule && e.gunModule) {
      attachedCount++;
      const gm = e.gunModule;
      const heatPct = Math.min(100, Math.max(0, gm.heat * 100));

      cardHtmlById.set("gun", `
        <div class="module-card ${!gunEnabled ? "module-disabled" : ""}" data-module-id="gun">
          ${panel.renderModuleHeader("gun", "🔫 Gun Weapon", renderToggleBtn("gun", gunEnabled))}
          <div id="collapse-body-mod-gun" style="display: ${isCollapsed("mod-gun") ? "none" : "block"};">
          ${!gunEnabled ? `<div class="module-dep-warning">⚠️ Inactive: Weapon firing is disabled</div>` : ""}
          <div style="font-size: 0.76rem; color: #94a3b8; margin: 4px 0 6px 0;">
            Ballistic firearm with high-speed projectile physics, continuous overheat capacity, shooter recoil kickback, and target knockback.
          </div>

          <div style="margin: 6px 0;">
            <div style="display: flex; justify-content: space-between; font-size: 0.78rem; font-weight: 600; color: #e2e8f0; margin-bottom: 2px;">
              <span>Overheat Status</span>
              <span id="label-gun-heat-status" style="color: ${gm.isOverheated ? "#ef4444" : "#f59e0b"}; font-weight: 700;">
                ${gm.isOverheated ? "🔥 OVERHEATED" : `${heatPct.toFixed(0)}% Heat`}
              </span>
            </div>
            <div style="background: rgba(15, 23, 42, 0.8); border: 1px solid rgba(245, 158, 11, 0.3); border-radius: 4px; height: 10px; overflow: hidden;">
              <div id="bar-gun-heat-fill" style="background: linear-gradient(90deg, #f59e0b, #ef4444); height: 100%; width: ${heatPct}%; transition: width 0.1s ease;"></div>
            </div>
          </div>

          <div style="padding: 6px 8px; margin: 6px 0; background: rgba(15, 23, 42, 0.6); border-radius: 4px; border: 1px solid rgba(148, 163, 184, 0.2); display: flex; justify-content: space-between; align-items: center;">
            <span style="font-size: 0.72rem; color: #94a3b8; font-weight: 600;">CALCULATED DPS</span>
            <span id="label-gun-dps" style="font-size: 0.85rem; color: #38bdf8; font-weight: 700;">${gm.dps.toFixed(1)} DPS</span>
          </div>

          <div id="prop-socket-gun-fire-rate"></div>
          <div id="prop-socket-gun-damage-per-bullet"></div>
          <div id="prop-socket-gun-bullet-speed"></div>
          <div id="prop-socket-gun-firing-seconds"></div>
          <div id="prop-socket-gun-cooldown-time"></div>
          <div id="prop-socket-gun-cooldown-delay"></div>
          <div id="prop-socket-gun-bullet-mass"></div>
          <div id="prop-socket-gun-turn-speed"></div>
          <div id="prop-socket-gun-aim-tolerance"></div>
          </div>
        </div>
      `);
    }

    // Spawner Module
    if (hasSpawnerModule && e.spawnerModule) {
      attachedCount++;
      const sm = e.spawnerModule;

      cardHtmlById.set("spawner", `
        <div class="module-card ${!spawnerEnabled ? "module-disabled" : ""}" data-module-id="spawner">
          ${panel.renderModuleHeader("spawner", "📦 Spawner (Clone On Pickup)", renderToggleBtn("spawner", spawnerEnabled))}
          <div id="collapse-body-mod-spawner" style="display: ${isCollapsed("mod-spawner") ? "none" : "block"};">
          ${!spawnerEnabled ? `<div class="module-dep-warning">⚠️ Inactive: Spawner replication is disabled</div>` : ""}
          <div style="font-size: 0.76rem; color: #94a3b8; margin: 4px 0 6px 0;">
            Dispenses an identical clone directly into the character's hands upon pickup, while this spawner stays put at its location with its spawner behavior intact.
          </div>
          <div style="font-size: 0.76rem; color: #cbd5e1; margin-top: 4px;">
            <div><strong>Spawn Anchor:</strong> (${sm.spawnPosition.x.toFixed(2)}, ${sm.spawnPosition.y.toFixed(2)}, ${sm.spawnPosition.z.toFixed(2)})</div>
            <div><strong>Total Clones Spawned:</strong> <span style="color: #22c55e; font-weight: 600;">${sm.spawnCount}</span></div>
          </div>
          </div>
        </div>
      `);
    }

    // Energy Pool Module
    if (hasEnergyPool && char?.energyPool) {
      attachedCount++;
      const ep = char.energyPool;
      const curEnergy = ep.getCurrentEnergy(char.properties);
      const maxEnergy = ep.getMaxEnergy(char.properties);
      const energyPct = maxEnergy > 0 ? Math.min(100, Math.max(0, (curEnergy / maxEnergy) * 100)) : 0;
      const curStamina = ep.getCurrentStamina(char.properties);
      const maxStamina = ep.getMaxStamina(char.properties);
      const staminaPct = maxStamina > 0 ? Math.min(100, Math.max(0, (curStamina / maxStamina) * 100)) : 0;
      const curWatts = ep.getCurrentWattage(char.properties);
      const lowWarnPct = Number((ep.lowEnergyWarningPercent ?? 10).toFixed(1));
      const lowWarnJoules = Math.round((lowWarnPct / 100) * maxEnergy);

      cardHtmlById.set("energyPool", `
        <div class="module-card ${!energyPoolEnabled ? "module-disabled" : ""}" data-module-id="energyPool">
          ${panel.renderModuleHeader("energyPool", "⚡ Energy Pool & Stamina", renderToggleBtn("energyPool", energyPoolEnabled))}
          <div id="collapse-body-mod-energyPool" style="display: ${isCollapsed("mod-energyPool") ? "none" : "block"};">
          ${!energyPoolEnabled ? `<div class="module-dep-warning">⚠️ Inactive: Energy Pool is disabled</div>` : ""}
          <div id="warn-energy-exhausted" class="module-dep-warning" style="color: #ef4444; border-color: rgba(239, 68, 68, 0.4); display: ${ep.isExhausted ? "block" : "none"};">⚠️ Exhausted! Stamina depleted below recovery threshold (${(ep.recoveryThresholdRatio * 100).toFixed(0)}%)</div>
          <div style="font-size: 0.76rem; color: #94a3b8; margin: 4px 0 6px 0;">
            Consolidated biochemical energy store (Joules) and burst stamina. Food calories do not regenerate; burst stamina replenishes when resting.
          </div>

          <div style="margin: 6px 0;">
            <div style="display: flex; justify-content: space-between; font-size: 0.78rem; font-weight: 600; color: #e2e8f0; margin-bottom: 2px;">
              <span>Caloric Energy Reservoir</span>
              <span id="label-energy-pool-status">${curEnergy.toFixed(0)} / ${maxEnergy.toFixed(0)} J (${energyPct.toFixed(0)}%)</span>
            </div>
            <div style="background: rgba(15, 23, 42, 0.8); border: 1px solid rgba(234, 179, 8, 0.3); border-radius: 4px; height: 10px; overflow: hidden;">
              <div id="bar-energy-pool-fill" style="background: linear-gradient(90deg, #ca8a04, #eab308); height: 100%; width: ${energyPct}%; transition: width 0.1s ease;"></div>
            </div>
          </div>

          <div style="margin: 6px 0;">
            <div style="display: flex; justify-content: space-between; font-size: 0.78rem; font-weight: 600; color: #e2e8f0; margin-bottom: 2px;">
              <span>Stamina Reservoir</span>
              <span id="label-energy-stamina-status">${curStamina.toFixed(0)} / ${maxStamina.toFixed(0)} J (${staminaPct.toFixed(0)}%)</span>
            </div>
            <div style="background: rgba(15, 23, 42, 0.8); border: 1px solid rgba(56, 189, 248, 0.3); border-radius: 4px; height: 10px; overflow: hidden;">
              <div id="bar-energy-stamina-fill" style="background: linear-gradient(90deg, #0284c7, #38bdf8); height: 100%; width: ${staminaPct}%; transition: width 0.1s ease;"></div>
            </div>
          </div>

          <div style="margin: 6px 0; padding: 4px 8px; background: rgba(15, 23, 42, 0.5); border: 1px solid rgba(56, 189, 248, 0.2); border-radius: 4px; display: flex; justify-content: space-between; align-items: center;">
            <span style="font-size: 0.75rem; color: #94a3b8;">Current Power Draw:</span>
            <span id="label-energy-wattage" style="font-size: 0.82rem; font-weight: 700; color: ${curWatts > 0 ? "#38bdf8" : "#64748b"};">${curWatts.toFixed(0)} Watts</span>
          </div>

          <div id="prop-socket-energy-cur"></div>
          <div id="prop-socket-energy-max"></div>
          <div id="prop-socket-energy-stamina-cur"></div>
          <div id="prop-socket-energy-stamina-max"></div>
          <div id="prop-socket-energy-stamina-regen"></div>
          <div class="toggle-row" style="margin-top: 4px; margin-bottom: 4px;">
            <span style="font-size: 0.8rem; color: #cbd5e1;">Regenerate Stamina While Using Energy</span>
            <input type="checkbox" id="check-energy-regen-while-active" ${ep.regenStaminaWhileUsingEnergy ? "checked" : ""}>
          </div>
          <div id="prop-socket-energy-efficiency"></div>

          <div style="margin-top: 6px; padding: 4px 0;">
            <div style="display: flex; justify-content: space-between; font-size: 0.78rem; color: #cbd5e1; margin-bottom: 4px;">
              <span>Exhaustion Recovery Threshold</span>
              <span id="label-energy-recovery-thresh" style="font-family: monospace; font-weight: 600; color: #38bdf8;">${(ep.recoveryThresholdRatio * 100).toFixed(0)}%</span>
            </div>
            <input type="range" id="slider-energy-recovery-thresh" min="0.05" max="0.80" step="0.05" value="${ep.recoveryThresholdRatio}" style="width: 100%;">
          </div>

          <div class="toggle-row" style="margin-top: 6px; margin-bottom: 4px;">
            <span style="font-size: 0.8rem; color: #cbd5e1;">Low Energy Warning Flash</span>
            <input type="checkbox" id="check-energy-low-warning" ${ep.lowEnergyWarningEnabled ? "checked" : ""}>
          </div>
          <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-top: 2px; margin-bottom: 6px;">
            <span style="font-size: 0.78rem; color: #cbd5e1;">
              Low Energy Threshold
              <span id="label-energy-low-warning-joules" style="font-size: 0.72rem; color: #94a3b8; font-family: monospace;">(${lowWarnJoules} J)</span>
            </span>
            <div style="display: flex; align-items: center; gap: 4px;">
              <input type="number" id="input-energy-low-warning-pct" min="0" max="100" step="1" value="${lowWarnPct}" style="width: 62px; padding: 2px 6px; background: rgba(15, 23, 42, 0.85); color: #f8fafc; border: 1px solid rgba(148, 163, 184, 0.35); border-radius: 4px; font-family: monospace; font-size: 0.78rem; text-align: right;">
              <span style="font-size: 0.78rem; color: #94a3b8; font-family: monospace;">%</span>
            </div>
          </div>

          <div class="toggle-row" style="margin-top: 6px; margin-bottom: 2px;">
            <span style="font-size: 0.8rem; color: #cbd5e1;">Infinite Energy (Godmode)</span>
            <input type="checkbox" id="check-energy-infinite" ${ep.infiniteEnergy ? "checked" : ""}>
          </div>
          <div class="toggle-row" style="margin-top: 4px; margin-bottom: 4px;">
            <span style="font-size: 0.8rem; color: #cbd5e1;">Debug Auto-Refill on Empty</span>
            <input type="checkbox" id="check-energy-autorefill" ${ep.debugAutoRefillOnEmpty ? "checked" : ""}>
          </div>

          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 4px; margin-top: 8px;">
            <button id="btn-energy-sub100" class="btn-secondary-action" style="padding: 4px; font-size: 0.75rem; color: #eab308; border-color: rgba(234, 179, 8, 0.4);">
              -100 J
            </button>
            <button id="btn-energy-refill" class="btn-secondary-action" style="padding: 4px; font-size: 0.75rem; color: #22c55e; border-color: rgba(34, 197, 94, 0.4);">
              ⚡ Refill (100%)
            </button>
          </div>
          </div>
        </div>
      `);
    }

    // Scale With Energy (Energy Growth) Module
    if (hasEnergyGrowthModule && char?.energyGrowthModule) {
      attachedCount++;
      const eg = char.energyGrowthModule;
      cardHtmlById.set("energyGrowth", `
        <div class="module-card ${!energyGrowthEnabled ? "module-disabled" : ""}" data-module-id="energyGrowth">
          ${panel.renderModuleHeader("energyGrowth", "📈 Scale With Energy", renderToggleBtn("energyGrowth", energyGrowthEnabled))}
          <div id="collapse-body-mod-energyGrowth" style="display: ${isCollapsed("mod-energyGrowth") ? "none" : "block"};">
            ${!energyGrowthEnabled ? `<div class="module-dep-warning">⚠️ Inactive: Scale With Energy is disabled</div>` : ""}
            ${!hasEnergyPool ? `<div class="module-dep-warning">⚠️ Requires Energy Pool & Stamina behavior</div>` : ""}
            <div style="font-size: 0.76rem; color: #94a3b8; margin: 4px 0 6px 0;">
              Continuously scales mass, collider size, visual sprite, and connected ability properties between Min and Max multipliers based on stored caloric energy.
            </div>
            <div style="margin: 6px 0; padding: 6px 8px; background: rgba(15, 23, 42, 0.65); border: 1px solid rgba(34, 197, 94, 0.3); border-radius: 4px; display: flex; justify-content: space-between; align-items: center;">
              <span style="font-size: 0.75rem; color: #94a3b8;">Current Scale Multiplier:</span>
              <span id="label-energy-growth-live" style="font-size: 0.82rem; font-weight: 700; color: #22c55e;">${eg.currentMassScale.toFixed(2)}x Mass / ${eg.currentRadiusScale.toFixed(2)}x Width</span>
            </div>
            <div id="energy-growth-inspector-root"></div>
          </div>
        </div>
      `);
    }

    // Projectile Vomit Module
    if (hasVomitModule && char?.vomitModule) {
      attachedCount++;
      cardHtmlById.set("vomit", `
        <div class="module-card ${!vomitEnabled ? "module-disabled" : ""}" data-module-id="vomit">
          ${panel.renderModuleHeader("vomit", "🤮 Projectile Vomit", renderToggleBtn("vomit", vomitEnabled))}
          <div id="collapse-body-mod-vomit" style="display: ${isCollapsed("mod-vomit") ? "none" : "block"};">
            ${!vomitEnabled ? `<div class="module-dep-warning">⚠️ Inactive: Projectile Vomit is disabled</div>` : ""}
            ${!hasEnergyPool ? `<div class="module-dep-warning">⚠️ Requires Energy Pool & Stamina behavior</div>` : ""}
            <div style="font-size: 0.76rem; color: #94a3b8; margin: 4px 0 6px 0;">
              Expels stored food energy as a ballistic physical consumable glob, shrinking the character immediately and applying recoil. Trigger with <b>V</b> (Keyboard) or <b>LB</b> (Gamepad).
            </div>
            <div id="vomit-inspector-root"></div>
          </div>
        </div>
      `);
    }

    // Zero-Energy Death Module
    if (hasZeroEnergyDeathModule && char?.zeroEnergyDeathModule) {
      attachedCount++;
      cardHtmlById.set("zeroEnergyDeath", `
        <div class="module-card ${!zeroEnergyDeathEnabled ? "module-disabled" : ""}" data-module-id="zeroEnergyDeath">
          ${panel.renderModuleHeader("zeroEnergyDeath", "💀 Zero-Energy Death", renderToggleBtn("zeroEnergyDeath", zeroEnergyDeathEnabled))}
          <div id="collapse-body-mod-zeroEnergyDeath" style="display: ${isCollapsed("mod-zeroEnergyDeath") ? "none" : "block"};">
            ${!zeroEnergyDeathEnabled ? `<div class="module-dep-warning">⚠️ Inactive: Zero-Energy Death is disabled</div>` : ""}
            ${!hasEnergyPool ? `<div class="module-dep-warning">⚠️ Requires Energy Pool & Stamina behavior</div>` : ""}
            <div style="font-size: 0.76rem; color: #94a3b8; margin: 4px 0 6px 0;">
              Kills the character immediately once their stored energy pool reaches 0 J.
            </div>
          </div>
        </div>
      `);
    }

    // Flight & Hover Module
    if (hasFlightModule && char?.flightModule) {
      attachedCount++;
      const fm = char.flightModule;
      cardHtmlById.set("flight", `
        <div class="module-card ${!flightEnabled ? "module-disabled" : ""}" data-module-id="flight">
          ${panel.renderModuleHeader("flight", "🦅 Flight & Hover", renderToggleBtn("flight", flightEnabled))}
          <div id="collapse-body-mod-flight" style="display: ${isCollapsed("mod-flight") ? "none" : "block"};">
            ${!flightEnabled ? `<div class="module-dep-warning">⚠️ Inactive: Flight & Hover is disabled</div>` : ""}
            ${!hasVertPosModule ? `<div class="module-dep-warning">⚠️ Requires Vertical Position behavior</div>` : ""}
            <div style="font-size: 0.76rem; color: #94a3b8; margin: 4px 0 6px 0;">
              Combines 0-energy momentum transfer/redirection (braking & glide) with minimal-energy Equivalence-Principle hover and 3D thrust.
            </div>
            <div id="prop-socket-flight-max-power"></div>
            <div id="prop-socket-flight-horiz-speed"></div>
            <div id="prop-socket-flight-ascent-speed"></div>
            <div id="prop-socket-flight-sink-speed"></div>
            <div id="prop-socket-flight-max-alt"></div>
            <div id="prop-socket-flight-anchor-range"></div>
            <div id="prop-socket-flight-stability"></div>
            <div id="prop-socket-flight-min-energy"></div>
            ${renderToggleRow("check-flight-consumes-energy", "Consumes Energy", fm.consumesEnergy, "Save Flight Consumes Energy to project")}
            ${renderToggleRow("check-flight-partial-power", "Allow Partial Power", fm.allowPartialPower, "Save Flight Allow Partial Power to project")}
            <div style="margin-top: 8px; padding-top: 8px; border-top: 1px dashed rgba(168, 85, 247, 0.35);">
              <div style="font-size: 0.74rem; font-weight: 700; color: #d8b4fe; margin-bottom: 4px;">💨 Self-Throw Dash</div>
              ${renderToggleRow("check-flight-dash-enabled", "Enable Self-Throw Dash", fm.dashEnabled, "Save Self-Throw Dash Enabled to project")}
              <div id="prop-socket-flight-dash-horiz"></div>
              <div id="prop-socket-flight-dash-upward"></div>
              <div id="prop-socket-flight-dash-max-power"></div>
              <div id="prop-socket-flight-dash-cooldown"></div>
              <div id="prop-socket-flight-dash-min-energy"></div>
              ${renderToggleRow("check-flight-dash-consumes-energy", "Dash Consumes Energy", fm.dashConsumesEnergy, "Save Dash Consumes Energy to project")}
              ${renderToggleRow("check-flight-dash-partial-power", "Dash Allow Partial Power", fm.dashAllowPartialPower, "Save Dash Allow Partial Power to project")}
              ${renderToggleRow("check-flight-dash-anchor", "Require Ground Anchor to Dash", fm.dashRequireGroundAnchor, "Save Dash Require Ground Anchor to project")}
              ${renderToggleRow("check-flight-dash-ground-or-flight", "Require Ground or Active Flight to Dash", fm.dashRequireGroundOrActiveFlight, "Save Dash Require Ground or Active Flight to project")}
            </div>
          </div>
        </div>
      `);
    }

    // Telekinesis & Remote Grab Module
    if (hasTelekinesisModule && char?.telekinesisModule) {
      attachedCount++;
      const tm = char.telekinesisModule;
      cardHtmlById.set("telekinesis", `
        <div class="module-card ${!telekinesisEnabled ? "module-disabled" : ""}" data-module-id="telekinesis">
          ${panel.renderModuleHeader("telekinesis", "🔮 Telekinesis & Remote Grab", renderToggleBtn("telekinesis", telekinesisEnabled))}
          <div id="collapse-body-mod-telekinesis" style="display: ${isCollapsed("mod-telekinesis") ? "none" : "block"};">
            ${!telekinesisEnabled ? `<div class="module-dep-warning">⚠️ Inactive: Telekinesis is disabled</div>` : ""}
            <div style="font-size: 0.76rem; color: #94a3b8; margin: 4px 0 6px 0;">
              Remotely grabs, levitates, moves, flings, and shoots objects/guns at range using 0-energy momentum transfer + power-capped momentum creation.
            </div>
            <div id="prop-socket-tk-max-power"></div>
            <div id="prop-socket-tk-reach"></div>
            <div id="prop-socket-tk-move-speed"></div>
            <div id="prop-socket-tk-hover-height"></div>
            <div id="prop-socket-tk-anchor-range"></div>
            <div id="prop-socket-tk-stability"></div>
            <div id="prop-socket-tk-min-energy"></div>
            ${renderToggleRow("check-tk-consumes-energy", "Consumes Energy", tm.consumesEnergy, "Save Telekinesis Consumes Energy to project")}
            ${renderToggleRow("check-tk-partial-power", "Allow Partial Power", tm.allowPartialPower, "Save Telekinesis Allow Partial Power to project")}
          </div>
        </div>
      `);
    }

    if (attachedCount === 0 || cardHtmlById.size === 0) {
      html = `
        <div class="empty-behaviors-msg">
          No physical behaviors attached to this object.<br>
          Click <strong>Add Behavior</strong> below to add one.
        </div>
      `;
    } else {
      const consumedIds = new Set<string>();
      const sectionsHtml: string[] = [];
      for (const cat of BEHAVIOR_CATEGORIES) {
        const catCards: string[] = [];
        for (const modId of cat.moduleIds) {
          const card = cardHtmlById.get(modId);
          if (card) {
            catCards.push(card);
            consumedIds.add(modId);
          }
        }
        if (cat.id === "misc") {
          for (const [modId, card] of cardHtmlById.entries()) {
            if (!consumedIds.has(modId)) {
              catCards.push(card);
              consumedIds.add(modId);
            }
          }
        }
        if (catCards.length === 0) continue;
        const collapseId = `behaviors-cat-${cat.id}`;
        const catCollapsed = isCollapsed(collapseId);
        const arrow = catCollapsed ? "▶" : "▼";
        sectionsHtml.push(`
          <div class="behavior-category-section" data-category-id="${cat.id}" style="margin-bottom: 8px; border: 1px solid rgba(148, 163, 184, 0.16); border-radius: 6px; background: rgba(15, 23, 42, 0.45); padding: 4px 6px;">
            <div class="collapsible-section-header behavior-category-header" data-collapse-id="${collapseId}" style="display: flex; align-items: center; justify-content: space-between; cursor: pointer; user-select: none; padding: 4px 4px;">
              <div style="display: flex; align-items: center; gap: 6px;">
                <span class="collapse-icon" style="font-size: 0.68rem; color: #94a3b8;">${arrow}</span>
                <span style="font-size: 0.78rem; font-weight: 700; color: #e2e8f0; letter-spacing: 0.01em;">${cat.icon} ${cat.label}</span>
              </div>
              <span style="font-size: 0.64rem; font-weight: 700; color: #94a3b8; background: rgba(148, 163, 184, 0.14); border-radius: 999px; padding: 1px 7px;">${catCards.length}</span>
            </div>
            <div id="collapse-body-${collapseId}" data-display-type="flex" style="display: ${catCollapsed ? "none" : "flex"}; flex-direction: column; gap: 6px; padding-left: 6px; margin-top: 4px;">
              ${catCards.join("")}
            </div>
          </div>
        `);
      }
      html = sectionsHtml.join("");
    }

    container.innerHTML = html;

    interface ModuleInfo {
      id: string;
      name: string;
      icon: string;
      description: string;
      isAttached: boolean;
    }

    const allModules: ModuleInfo[] = [
      { id: "rigidbody", name: "Rigidbody", icon: "⚙️", description: "Linear velocity, mass, vertical velocity, motion integration & collision mode", isAttached: hasRigidbodyModule },
      { id: "collider", name: "Collider", icon: "🛡️", description: "Solid physical bounds & collision with walls and entities", isAttached: hasColliderModule },
      { id: "friction", name: "Friction", icon: "🛝", description: "Ground friction, stopping resistance, and deceleration", isAttached: hasFrictionModule },
      { id: "bounce", name: "Bounciness", icon: "🏀", description: "Elastic restitution on collisions and impacts", isAttached: hasBounceModule },
      { id: "verticalPosition", name: "Vertical Position", icon: "↕️", description: "3D elevation (z-axis) and spatial altitude coordinates", isAttached: hasVertPosModule },
      { id: "gravity", name: "Gravity", icon: "🪐", description: "Downward gravitational acceleration toward ground", isAttached: hasGravityModule },
      { id: "roll", name: "Roll", icon: "🔄", description: "3D angular rotation and rolling resistance", isAttached: hasRollModule },
      { id: "health", name: "Health & Vitality", icon: "❤️", description: "Hit points, passive health regeneration, and death / respawn loop", isAttached: hasHealthModule },
      { id: "damageAura", name: "Damage Aura", icon: "☣️", description: "Radiates continuous damage in a 3D spherical radius to living entities", isAttached: hasDamageAuraModule },
      { id: "damageSolver", name: "Damage Solver & Armor", icon: "🛡️", description: "Converts blunt physical impacts and wall collisions into HP damage", isAttached: hasDamageSolverModule },
      { id: "consumable", name: "Consumable", icon: "🍎", description: "Consumable physical item with customizable tag and energy/healing payload", isAttached: hasConsumableModule },
      { id: "gun", name: "Gun Weapon", icon: "🔫", description: "Ballistic firearm with recoil, damage, fire rate, and overheat", isAttached: hasGunModule },
      { id: "spawner", name: "Spawner (Clone On Pickup)", icon: "📦", description: "Clones the item at its initial spawn position upon pickup for infinite supplies", isAttached: hasSpawnerModule },
      { id: "character", name: "Character Module", icon: "👤", description: "Classifies entity role: Local/Remote Player, Local/Remote AI, or Inert Dummy", isAttached: hasCharModule },
    ];

    if (isChar) {
      allModules.push(
        { id: "walking", name: "Walking Ability", icon: "🚶", description: "Propulsion acceleration, muscle strength, and maximum ground speed", isAttached: hasWalkingModule },
        { id: "rollMovement", name: "Roll Movement Ability", icon: "🌀", description: "Physics-driven rolling torque locomotion with roll brake and sprint", isAttached: hasRollMovementModule },
        { id: "locomotionStance", name: "Locomotion Stance Manager", icon: "🔄", description: "Switch between walking, rolling, and flying locomotion modes", isAttached: hasLocomotionStanceModule },
        { id: "pickup", name: "Pickup Ability", icon: "✋", description: "3D sphere reach to pick up and swap freebodies", isAttached: hasPickupModule },
        { id: "grapple", name: "Grapple & Shove Ability", icon: "🪢", description: "Grapples heavy objects and other characters with grounded physics", isAttached: hasGrappleModule },
        { id: "throw", name: "Throw Ability", icon: "⚾", description: "Ballistic parabolic trajectory projection & launch", isAttached: hasThrowModule },
        { id: "jump", name: "Jump Ability", icon: "🦘", description: "Vertical leap triggered with Space / Gamepad (A)", isAttached: hasJumpModule },
        { id: "wallEdgeAssist", name: "Wall Edge Assist", icon: "🛡️", description: "Ledge guardrail preventing accidental walk-off on wall tops", isAttached: hasEdgeAssistModule },
        { id: "climbing", name: "Climbing Ability", icon: "🧗", description: "Wall mounting, adhesive grip, and vertical climb traversal", isAttached: hasClimbingModule },
        { id: "consume", name: "Consume Ability", icon: "🍴", description: "Consumes physical items matching accepted tags", isAttached: hasConsumeModule },
        { id: "laser", name: "Laser Blast", icon: "☢️", description: "Continuous straight-line laser blast ability consuming energy", isAttached: hasLaserModule },
        { id: "melee", name: "Melee Attack", icon: "🥊", description: "Physical punch with knockback, recoil, and force-based shock damage", isAttached: hasMeleeModule },
        { id: "telepunch", name: "Telepunch (Psychokinetic Wave)", icon: "🔮", description: "Radiating 3-layer psychokinetic wave originating in front of caster", isAttached: hasTelepunchModule },
        { id: "slam", name: "Ground Slam", icon: "💥", description: "Airborne falling shockwave combining mass × downward momentum with a ground punch", isAttached: hasSlamModule },
        { id: "energyPool", name: "Energy Pool & Stamina", icon: "⚡", description: "Consolidated biochemical energy reservoir (Joules) and burst stamina", isAttached: hasEnergyPool },
        { id: "energyGrowth", name: "Scale With Energy", icon: "📈", description: "Scales mass, collider, sprite, and connected ability properties with stored energy", isAttached: hasEnergyGrowthModule },
        { id: "vomit", name: "Projectile Vomit", icon: "🤮", description: "Expels stored energy as a ballistic consumable glob, shrinking the character", isAttached: hasVomitModule },
        { id: "zeroEnergyDeath", name: "Zero-Energy Death", icon: "💀", description: "Kills the character immediately once their stored energy reaches zero", isAttached: hasZeroEnergyDeathModule },
        { id: "flight", name: "Flight & Hover", icon: "🦅", description: "Equivalence-principle hover, 0-energy momentum transfer/glide, and 3D flight", isAttached: hasFlightModule },
        { id: "telekinesis", name: "Telekinesis & Remote Grab", icon: "🔮", description: "Remotely levitate, move, fling, and shoot objects/guns at range", isAttached: hasTelekinesisModule }
      );
    }

    const unattached = allModules.filter((m) => !m.isAttached);

    if (unattached.length === 0) {
      addBtn.innerHTML = `<span>✓</span> All Behaviors Added`;
      addBtn.disabled = true;
      dropdown.style.display = "none";
      dropdown.innerHTML = "";
    } else {
      addBtn.innerHTML = `<span>➕</span> Add Behavior (${unattached.length} available)`;
      addBtn.disabled = false;
      const unattachedById = new Map(unattached.map((m) => [m.id, m]));
      const consumedUnattached = new Set<string>();
      const dropdownSections: string[] = [];
      const renderItem = (m: ModuleInfo) => `
        <button class="add-behavior-item" data-module-id="${m.id}" type="button">
          <span class="add-behavior-item-icon">${m.icon}</span>
          <div style="display: flex; flex-direction: column; text-align: left;">
            <span style="font-weight: 600; font-size: 0.82rem; color: #e2e8f0;">${m.name}</span>
            <span class="add-behavior-item-desc">${m.description}</span>
          </div>
        </button>
      `;
      for (const cat of BEHAVIOR_CATEGORIES) {
        const catItems: ModuleInfo[] = [];
        for (const modId of cat.moduleIds) {
          const info = unattachedById.get(modId);
          if (info) {
            catItems.push(info);
            consumedUnattached.add(modId);
          }
        }
        if (cat.id === "misc") {
          for (const [modId, info] of unattachedById.entries()) {
            if (!consumedUnattached.has(modId)) {
              catItems.push(info);
              consumedUnattached.add(modId);
            }
          }
        }
        if (catItems.length === 0) continue;
        dropdownSections.push(
          `<div style="font-size: 0.65rem; font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em; color: #94a3b8; padding: 6px 8px 2px 8px; border-top: 1px solid rgba(148,163,184,0.14);">${cat.icon} ${cat.label}</div>` +
          catItems.map(renderItem).join("")
        );
      }
      dropdown.innerHTML = dropdownSections.join("");
    }
  }
}

