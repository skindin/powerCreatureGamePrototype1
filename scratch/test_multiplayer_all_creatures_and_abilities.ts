import fs from "node:fs";
import http from "node:http";
import WebSocket from "ws";
import { UniversalRoomManager } from "../src/server/UniversalRoomManager.js";
import { ServerGameSimulation } from "../src/server/ServerGameSimulation.js";
import { ServerObjectSync } from "../src/server/sync/ServerObjectSync.js";
import { OnlineRoomClient } from "../src/network/OnlineRoomClient.js";
import { OnlineSessionManager } from "../src/network/OnlineSessionManager.js";
import { CollisionResolver } from "../src/engine/physics/CollisionResolver.js";
import { DamageSolverModule } from "../src/engine/DamageSolverModule.js";
import { DamageAuraModule } from "../src/engine/DamageAuraModule.js";
import { HudOverlayPass } from "../src/engine/rendering/HudOverlayPass.js";
import { Character } from "../src/character/Character.js";
import { GameObject } from "../src/engine/GameObject.js";
import { Arena } from "../src/engine/Arena.js";
import { ConsumableModule } from "../src/engine/ConsumableModule.js";
import { BulletManager } from "../src/engine/bullet/BulletManager.js";
import { ObjectBallisticsReconciler } from "../src/network/reconcilers/ObjectBallisticsReconciler.js";
import { LocalPlayerNetReconciler } from "../src/network/reconcilers/LocalPlayerNetReconciler.js";
import { RemotePlayerNetReconciler } from "../src/network/reconcilers/RemotePlayerNetReconciler.js";
import { PlayerManager } from "../src/engine/PlayerManager.js";
import { ServerCharacterSync } from "../src/server/sync/ServerCharacterSync.js";
import { TelekinesisCapability } from "../src/character/capabilities/TelekinesisCapability.js";
import { GrappleCapability } from "../src/character/capabilities/GrappleCapability.js";
import { HealthModule } from "../src/character/HealthModule.js";
import { prefabManager } from "../src/engine/prefab/PrefabManager.js";
import { GhostSnapshot } from "../src/network/RelayClient.js";

function assert(condition: boolean, msg: string): void {
  if (!condition) {
    console.error(`❌ FAILED: ${msg}`);
    process.exit(1);
  }
  console.log(`✅ ${msg}`);
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitUntil(pred: () => boolean, timeoutMs = 2000, label = "condition"): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (pred()) return;
    await wait(15);
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

async function runTest(): Promise<void> {
  console.log("🧪 Starting Comprehensive All-Creatures & Abilities Multiplayer Test...");
  (globalThis as any).WebSocket = WebSocket;

  const server = http.createServer((_req, res) => {
    res.writeHead(200);
    res.end("OK");
  });
  const roomManager = UniversalRoomManager.attach(server);
  roomManager.start();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const port = (server.address() as any).port;
  const wsUrl = `ws://127.0.0.1:${port}/ws`;

  let latestSnapA: GhostSnapshot | null = null;
  let latestSnapB: GhostSnapshot | null = null;
  const grabResultsA: any[] = [];
  const grabResultsB: any[] = [];

  const clientA = new OnlineRoomClient("SpeedBallUser");
  clientA.getLocalPlayers = () => [
    { localPlayerId: "keyboard", name: "SpeedBallUser", prefabId: "prefab_speed_ball" },
  ];
  let joinedA = false;
  clientA.onJoined = () => { joinedA = true; };
  clientA.onSnapshotReceived = (snap) => { latestSnapA = snap; };
  clientA.onGrabResult = (res) => { grabResultsA.push(res); };

  const clientB = new OnlineRoomClient("FlyerUser");
  clientB.getLocalPlayers = () => [
    { localPlayerId: "keyboard", name: "FlyerUser", prefabId: "prefab_flyer_character" },
  ];
  let joinedB = false;
  clientB.onJoined = () => { joinedB = true; };
  clientB.onSnapshotReceived = (snap) => { latestSnapB = snap; };
  clientB.onGrabResult = (res) => { grabResultsB.push(res); };

  clientA.connect(wsUrl);
  clientB.connect(wsUrl);

  await waitUntil(() => joinedA && joinedB, 2000, "both clients joined");
  const sim = roomManager.simulation;
  const sCharA = sim.characters.get(clientA.clientId!)!;
  const sCharB = sim.characters.get(clientB.clientId!)!;

  // =========================================================================
  // 1. All 4 Creature Archetypes, switch_character & Privacy Filtering
  // =========================================================================
  assert(sCharA.prefabId === "prefab_speed_ball", `Server A joined with prefab_speed_ball (got ${sCharA.prefabId})`);
  assert(sCharA.locomotionMode === "roll", `Server A locomotionMode is roll (got ${sCharA.locomotionMode})`);
  assert(Boolean(sCharA.rollMovementModule?.enabled), "Server A has RollMovementModule enabled");
  assert(sCharB.prefabId === "prefab_flyer_character", `Server B joined with prefab_flyer_character (got ${sCharB.prefabId})`);
  assert(Boolean(sCharB.flightModule), "Server B has FlightModule attached");
  assert(Boolean(sCharB.telekinesisModule?.enabled), "Server B has TelekinesisModule enabled");

  await waitUntil(() => Boolean(latestSnapA && latestSnapB), 1500, "initial ghost snapshots");
  const bGhostOnA = latestSnapA!.characters!.find((c) => c.id === clientB.clientId);
  const aGhostOnA = latestSnapA!.characters!.find((c) => c.id === clientA.clientId);
  assert(bGhostOnA?.prefabId === "prefab_flyer_character", "Client A ghost for B carries prefab_flyer_character");
  assert(
    bGhostOnA?.flightEnabled === Boolean(sCharB.flightModule?.enabled),
    "Client A ghost for B mirrors configured flightEnabled"
  );
  assert(
    bGhostOnA?.currentEnergyJoules === undefined && bGhostOnA?.currentStaminaSeconds === undefined,
    "Energy & stamina telemetry for remote player B is stripped (private) on Client A snapshot"
  );
  assert(
    typeof aGhostOnA?.currentEnergyJoules === "number" && typeof aGhostOnA?.currentStaminaSeconds === "number",
    "Client A receives its own private energy & stamina telemetry"
  );

  // =========================================================================
  // 2. Speed Ball Rolling (angX/angY/angZ, isBraking) & Hummingbird Flight (no false jump)
  // =========================================================================
  const localCharA = prefabManager.get("prefab_speed_ball")!.instantiate({ ...sCharA.position }, sim.arena) as Character;
  localCharA.playerId = clientA.clientId!;
  localCharA.locomotionMode = "roll";
  localCharA.velocity.x = 6.0;
  localCharA.isBraking = true;
  if (localCharA.rollModule) {
    localCharA.rollModule.angularVelocity = { x: 0.5, y: -5.2, z: 0.2 };
  }

  const initialStaminaB = sCharB.getEnergyBus("bus_main")!.getCurrentStamina(sCharB.properties);
  if (sCharB.flightModule) {
    sCharB.flightModule.enabled = true;
  }
  const localCharB = prefabManager.get("prefab_flyer_character")!.instantiate({ ...sCharB.position }, sim.arena) as Character;
  localCharB.playerId = clientB.clientId!;
  localCharB.position.z = 1.5;
  localCharB.verticalVelocity = 3.5;
  localCharB.isFlightAscendHeld = true;
  if (localCharB.flightModule) {
    localCharB.flightModule.enabled = true;
    localCharB.flightModule.isActivelyFlying = true;
  }

  for (let i = 0; i < 6; i++) {
    clientA.sendPlayerInput(
      {
        tick: 10 + i,
        playerId: clientA.clientId!,
        moveX: 1,
        moveY: 0,
        isSprinting: false,
        isJumpHeld: false,
        isGrabHeld: false,
        isDrop: false,
        isThrow: false,
        isAiming: false,
        isLockHeld: false,
        facingAngle: 0,
        locomotionMode: "roll",
        isBraking: true,
        timestamp: Date.now(),
      } as any,
      localCharA,
      []
    );
    clientB.sendPlayerInput(
      {
        tick: 10 + i,
        playerId: clientB.clientId!,
        moveX: 0,
        moveY: 0,
        isSprinting: false,
        isJumpHeld: false,
        isGrabHeld: false,
        isDrop: false,
        isThrow: false,
        isAiming: false,
        isLockHeld: false,
        facingAngle: 0,
        flightEnabled: true,
        isFlightAscendHeld: true,
        timestamp: Date.now(),
      } as any,
      localCharB,
      []
    );
    await wait(16);
  }

  await waitUntil(
    () =>
      Boolean(sCharA.isBraking) &&
      Math.abs(sCharA.rollModule?.angularVelocity.y ?? 0) > 0.5 &&
      Boolean(sCharB.flightModule?.isActivelyFlying),
    1500,
    "Speed Ball roll telemetry and Flyer flight state synced"
  );
  const afterStaminaB = sCharB.getEnergyBus("bus_main")!.getCurrentStamina(sCharB.properties);
  assert(
    afterStaminaB >= initialStaminaB - 200,
    `Flying Flyer with vz=3.5 did not trigger false jump() burst drain (${initialStaminaB} -> ${afterStaminaB})`
  );

  await wait(35);
  const aGhostOnB = latestSnapB!.characters!.find((c) => c.id === clientA.clientId);
  assert(
    aGhostOnB?.isBraking === true && Math.abs(aGhostOnB?.angY ?? 0) > 0.5,
    `Remote ghost reflects Speed Ball braking and angular velocity (angY=${aGhostOnB?.angY})`
  );

  // Switch Client A -> Bulker (prefab_grower_character)
  clientA.sendSwitchCharacter("keyboard", "prefab_grower_character", { x: 8, y: 10, z: 0 });
  await waitUntil(() => sCharA.prefabId === "prefab_grower_character", 1500, "switch to prefab_grower_character");
  assert(Boolean(sCharA.energyGrowthModule?.enabled), "Bulker has EnergyGrowthModule enabled after switch_character");
  assert(Boolean(sCharA.vomitModule?.enabled), "Bulker has VomitModule enabled after switch_character");

  // =========================================================================
  // 3. Unified Grabs: Heavy Grapple+Shove+Release, Telekinesis+Levitation+Fling+Release, & Char Carry/Throw
  // =========================================================================
  // 3a. Heavy Boulder -> Grapple + Shove + Release
  const heavyBoulder = new GameObject({
    id: "heavy_boulder",
    name: "Heavy Boulder",
    position: { x: sCharA.position.x + 0.8, y: sCharA.position.y, z: 0 },
    mass: 15.0,
    colliderRadius: 0.45,
  });
  sim.objects.push(heavyBoulder);

  clientA.queueReliableAction({
    actionId: "act_grab_boulder",
    type: "pickup",
    tick: sim.currentTick,
    timestamp: Date.now(),
    playerId: clientA.clientId!,
    targetObjectId: "heavy_boulder",
  });

  await waitUntil(() => sCharA.grappledTarget === heavyBoulder, 1500, "Bulker grappled heavy boulder");
  assert(sCharA.heldObject === null, "Heavy boulder attached as grappledTarget instead of overhead heldObject");
  const grappleResult = grabResultsA.find((g) => g.targetObjectId === "heavy_boulder");
  assert(grappleResult?.grabMode === "grapple", `grab_result reported grabMode="grapple" (got ${grappleResult?.grabMode})`);

  clientA.queueReliableAction({
    actionId: "act_shove_boulder",
    type: "shove" as any,
    tick: sim.currentTick,
    timestamp: Date.now(),
    playerId: clientA.clientId!,
    targetObjectId: "heavy_boulder",
    shoveAngle: 0,
    shoveCharge: 1.0,
  } as any);
  await waitUntil(() => heavyBoulder.velocity.x > 1.0, 1500, "Shove imparted velocity to boulder");
  assert(heavyBoulder.velocity.x > 1.0, `Shove propelled boulder vx=${heavyBoulder.velocity.x.toFixed(2)}`);

  clientA.queueReliableAction({
    actionId: "act_release_boulder",
    type: "grapple_release" as any,
    tick: sim.currentTick,
    timestamp: Date.now(),
    playerId: clientA.clientId!,
    targetObjectId: "heavy_boulder",
  } as any);
  await waitUntil(() => sCharA.grappledTarget === null && (heavyBoulder as any).grappledBy === null, 1500, "grapple_release");

  // 3b. Telekinesis grab + levitation telemetry + fling + release
  sCharB.position.x = 18;
  sCharB.position.y = 10;
  sCharB.position.z = 0;
  const tkRock = new GameObject({
    id: "tk_rock",
    name: "TK Rock",
    position: { x: 21.0, y: 10.0, z: 0 }, // 3.0u away: beyond pickup/grapple reach, within telekinesis reach
    mass: 0.85,
    colliderRadius: 0.25,
  });
  sim.objects.push(tkRock);

  clientB.queueReliableAction({
    actionId: "act_tk_grab",
    type: "pickup",
    tick: sim.currentTick,
    timestamp: Date.now(),
    playerId: clientB.clientId!,
    targetObjectId: "tk_rock",
  });
  await waitUntil(() => sCharB.telekineticTarget === tkRock, 1500, "Flyer telekinetically grabbed rock");
  assert((tkRock as any).telekinesedBy === sCharB, "tkRock.telekinesedBy points to server Flyer character");
  const tkGrabRes = grabResultsB.find((g) => g.targetObjectId === "tk_rock");
  assert(tkGrabRes?.grabMode === "telekinesis", `grab_result reported grabMode="telekinesis" (got ${tkGrabRes?.grabMode})`);

  // Bounded TK levitation telemetry from caster
  const localTkRock = new GameObject({
    id: "tk_rock",
    name: "TK Rock",
    position: { x: 20.5, y: 10.0, z: 2.2 },
    velocity: { x: 0, y: 0 },
    verticalVelocity: 0.4,
    mass: 0.85,
    colliderRadius: 0.25,
  });
  localTkRock.position.z = 2.2;
  (localTkRock as any).telekinesedBy = localCharB;
  localCharB.telekineticTarget = localTkRock;
  clientB.sendPlayerInput(
    {
      tick: sim.currentTick + 1,
      playerId: clientB.clientId!,
      moveX: 0,
      moveY: 0,
      isSprinting: false,
      isJumpHeld: false,
      isGrabHeld: false,
      isDrop: false,
      isThrow: false,
      isAiming: false,
      isLockHeld: false,
      facingAngle: 0,
      timestamp: Date.now(),
    },
    localCharB,
    [localTkRock]
  );
  await waitUntil(() => tkRock.position.z > 1.8, 1500, "bounded TK levitation Z synced to server");
  assert(tkRock.position.z > 1.8, `Server accepted caster TK levitation z=${tkRock.position.z.toFixed(2)}`);

  clientB.queueReliableAction({
    actionId: "act_tk_fling",
    type: "tk_fling" as any,
    tick: sim.currentTick,
    timestamp: Date.now(),
    playerId: clientB.clientId!,
    targetObjectId: "tk_rock",
    aimX: 28,
    aimY: 10,
    launchVx: 10,
    launchVy: 0,
    launchVz: 3,
    tkPowerScale: 1.0,
  } as any);
  await waitUntil(() => sCharB.telekineticTarget === null && tkRock.isInFlight && tkRock.velocity.x > 2.0, 1500, "tk_fling executed");
  assert(tkRock.velocity.x > 2.0 && tkRock.isInFlight, "tk_fling launched rock into ballistic flight and released TK lock");

  // Re-grab & tk_release (reset recoil velocity on Flyer & place rock cleanly in TK reach)
  sCharB.position.x = 18.0;
  sCharB.position.y = 10.0;
  sCharB.position.z = 0;
  sCharB.velocity.x = 0;
  sCharB.velocity.y = 0;
  if (sCharB.hasVerticalVelocity) sCharB.verticalVelocity = 0;
  tkRock.isInFlight = false;
  tkRock.lastThrower = null;
  tkRock.originalThrower = null;
  tkRock.velocity.x = 0;
  tkRock.velocity.y = 0;
  tkRock.position.x = 20.5;
  tkRock.position.y = 10.0;
  tkRock.position.z = 0;
  clientB.queueReliableAction({
    actionId: "act_tk_regrab",
    type: "pickup",
    tick: sim.currentTick,
    timestamp: Date.now(),
    playerId: clientB.clientId!,
    targetObjectId: "tk_rock",
  });
  await waitUntil(() => sCharB.telekineticTarget === tkRock, 1500, "tk re-grab");
  clientB.queueReliableAction({
    actionId: "act_tk_release",
    type: "tk_release" as any,
    tick: sim.currentTick,
    timestamp: Date.now(),
    playerId: clientB.clientId!,
    targetObjectId: "tk_rock",
  } as any);
  await waitUntil(() => sCharB.telekineticTarget === null && (tkRock as any).telekinesedBy === null, 1500, "tk_release");

  // 3c. Character-on-Character Lift & Throw
  sCharA.baseMass = 6.0;
  sCharA.mass = 6.0;
  sCharA.strengthProp.set(2.0, sCharA.properties);
  sCharB.position.x = sCharA.position.x + 0.7;
  sCharB.position.y = sCharA.position.y;
  sCharB.position.z = 0;
  sCharB.velocity.x = 0;
  sCharB.velocity.y = 0;

  clientA.queueReliableAction({
    actionId: "act_lift_charB",
    type: "pickup",
    tick: sim.currentTick,
    timestamp: Date.now(),
    playerId: clientA.clientId!,
    targetObjectId: clientB.clientId!,
  });
  await waitUntil(() => sCharA.heldObject === sCharB && sCharB.isHeld, 1500, "Bulker picked up Flyer character overhead");
  assert(sCharA.heldObject === sCharB && sCharB.heldBy === sCharA, "Character-on-character overhead hold verified");

  clientA.queueReliableAction({
    actionId: "act_throw_charB",
    type: "throw",
    tick: sim.currentTick,
    timestamp: Date.now(),
    playerId: clientA.clientId!,
    targetObjectId: clientB.clientId!,
    aimX: sCharA.position.x + 8,
    aimY: sCharA.position.y,
    launchVx: 9,
    launchVy: 0,
    launchVz: 4,
  } as any);
  await waitUntil(() => sCharA.heldObject === null && !sCharB.isHeld && sCharB.velocity.x > 1.5, 1500, "Bulker threw Flyer character");
  assert(sCharB.velocity.x > 1.5 && !sCharB.isHeld, `Thrown character airborne with vx=${sCharB.velocity.x.toFixed(2)}`);

  // =========================================================================
  // 4. Bulker Grappled Apple Consumption + Growth + Vomit Glob + Zero-Energy Death Isolation
  // =========================================================================
  const bigApple = new GameObject({
    id: "big_grapple_apple",
    name: "Giant Apple",
    position: { x: sCharA.position.x + 0.9, y: sCharA.position.y, z: 0 },
    mass: 15.0, // heavy so Bulker grapples rather than lifts
    colliderRadius: 0.4,
    consumableModule: new ConsumableModule({
      tag: "food",
      totalEnergyJoules: 4000,
      remainingEnergyJoules: 4000,
      consumeRateWatts: 2000,
    }),
  });
  sim.objects.push(bigApple);

  clientA.queueReliableAction({
    actionId: "act_grapple_apple",
    type: "pickup",
    tick: sim.currentTick,
    timestamp: Date.now(),
    playerId: clientA.clientId!,
    targetObjectId: "big_grapple_apple",
  });
  await waitUntil(() => sCharA.grappledTarget === bigApple, 1500, "Bulker grappled heavy consumable");

  const radiusBeforeEat = sCharA.colliderRadius;
  const energyBeforeEat = sCharA.energyPool!.getCurrentEnergy(sCharA.properties);
  const localApple = new GameObject({
    id: "big_grapple_apple",
    name: "Giant Apple",
    position: { ...bigApple.position },
    mass: 15.0,
    colliderRadius: 0.4,
    consumableModule: new ConsumableModule({
      tag: "food",
      totalEnergyJoules: 4000,
      remainingEnergyJoules: 1000,
      consumeRateWatts: 2000,
    }),
  });
  (localApple as any).grappledBy = localCharA;
  localCharA.grappledTarget = localApple;
  localCharA.isUsingItem = true;
  sim.syncObjectsFromPacket(
    [
      {
        id: "big_grapple_apple",
        x: bigApple.position.x,
        y: bigApple.position.y,
        z: 0,
        vx: 0,
        vy: 0,
        isHeld: false,
        grappledBy: clientA.clientId!,
        remainingEnergyJoules: 1000,
        totalEnergyJoules: 4000,
      },
    ],
    clientA.clientId!
  );
  const energyAfterEat = sCharA.energyPool!.getCurrentEnergy(sCharA.properties);
  assert(
    energyAfterEat > energyBeforeEat + 2500,
    `Grappled consumable energy credited to Bulker (${energyBeforeEat} -> ${energyAfterEat})`
  );
  sim.step(1 / 60);
  assert(sCharA.colliderRadius >= radiusBeforeEat, `Bulker EnergyGrowth updated colliderRadius=${sCharA.colliderRadius.toFixed(3)}`);
  sim.settleClientConsumedObject(clientA.clientId!, "big_grapple_apple");
  assert(
    !sim.objects.some((o) => o.id === "big_grapple_apple") && sCharA.grappledTarget === null,
    "Depleted grappled apple deleted cleanly and released grapple"
  );

  // Vomit glob replication + 1s ObjectBallisticsReconciler grace window
  clientA.queueReliableAction({
    actionId: "act_vomit_1",
    type: "vomit" as any,
    tick: sim.currentTick,
    timestamp: Date.now(),
    playerId: clientA.clientId!,
    globId: "vomit_glob_test_1",
    spawnX: sCharA.position.x + 0.6,
    spawnY: sCharA.position.y,
    spawnZ: 0.4,
    vx: 4.5,
    vy: 0,
    vz: 2.0,
    expelledEnergy: 1200,
    globRadius: 0.24,
    globMass: 0.5,
    color: "#84cc16",
    tag: "food",
    consumeRateWatts: 1000,
  } as any);
  await waitUntil(() => sim.objects.some((o) => o.id === "vomit_glob_test_1"), 1500, "server spawned vomit glob");
  const serverGlob = sim.objects.find((o) => o.id === "vomit_glob_test_1")!;
  assert(Boolean(serverGlob.consumableModule), "Server vomit glob is consumable");

  // Verify fresh local vomit_glob_ survival in ObjectBallisticsReconciler before server snapshot includes it
  const freshGlob = new GameObject({
    id: "vomit_glob_local_pending",
    name: "Pending Glob",
    position: { x: 4, y: 4, z: 0.2 },
    consumableModule: new ConsumableModule({ tag: "food", totalEnergyJoules: 500, remainingEnergyJoules: 500 }),
  });
  (freshGlob as any)._localCreatedAtMs = Date.now();
  const mockLoop: any = {
    enableAuthoritativeObjectSync: true,
    lastAppliedObjectSeq: 0,
    deletedConsumableIds: new Set<string>(),
    objects: [freshGlob],
    arena: { entities: [freshGlob], walls: [], wallHeight: 1.0 },
    players: new Map(),
    allCharacters: [],
  };
  ObjectBallisticsReconciler.syncAuthoritativeObjects(mockLoop, [], "client_test", 1);
  assert(mockLoop.objects.includes(freshGlob), "ObjectBallisticsReconciler preserved fresh <1000ms local vomit_glob_ before server echo");

  // Zero-Energy Death + DeathRespawnEvent Isolation
  sCharB.healthModule!.reset(sCharB.properties);
  const bPosBeforeDeathA = { ...sCharB.position };
  clientA.queueReliableAction({
    actionId: "act_zed_a",
    type: "zero_energy_death" as any,
    tick: sim.currentTick,
    timestamp: Date.now(),
    playerId: clientA.clientId!,
  } as any);
  await waitUntil(
    () => Array.from(sim.pendingDeathRespawnEvents.values()).some((p) => p.event.targetEntityId === clientA.clientId),
    1500,
    "DeathRespawnEvent queued for zero_energy_death"
  );
  const pendingEventA = Array.from(sim.pendingDeathRespawnEvents.values()).find(
    (p) => p.event.targetEntityId === clientA.clientId
  )!.event;

  // Verify Client B's LocalPlayerNetReconciler ignores A's death event and never falls back to primaryCharacter
  const mockCharBPrimary = new Character({ id: "b_primary", x: bPosBeforeDeathA.x, y: bPosBeforeDeathA.y, playerId: clientB.clientId! });
  const mockLoopB: any = {
    allCharacters: [mockCharBPrimary],
    players: new Map([["keyboard", { id: "keyboard", character: mockCharBPrimary }]]),
    primaryCharacter: mockCharBPrimary,
    arena: new Arena(),
    interpolator: { clearEntity: () => {} },
    historyBuffer: { clear: () => {} },
  };
  LocalPlayerNetReconciler.processDeathRespawnEvents(mockLoopB, clientB, new Set<string>(), [pendingEventA]);
  assert(
    Math.hypot(mockCharBPrimary.position.x - bPosBeforeDeathA.x, mockCharBPrimary.position.y - bPosBeforeDeathA.y) < 0.001,
    "Client B did not erroneously respawn its own primaryCharacter from Client A's DeathRespawnEvent"
  );

  // =========================================================================
  // 5. Laser Goat (prefab_player) + Rapid Blaster Gun + Server Bullet Damage + isVisualOnly Replication
  // =========================================================================
  clientA.sendSwitchCharacter("keyboard", "prefab_player", { x: 7.5, y: 7.5, z: 0 });
  await waitUntil(() => sCharA.prefabId === "prefab_player", 1500, "switched Client A to prefab_player");

  sCharB.isHeld = false;
  sCharB.heldBy = null;
  sCharB.position.x = 8.8;
  sCharB.position.y = 7.5;
  sCharB.position.z = 0;
  sCharB.velocity.x = 0;
  sCharB.velocity.y = 0;
  if (sCharB.hasVerticalVelocity) sCharB.verticalVelocity = 0;
  if (sCharB.flightModule) sCharB.flightModule.isActivelyFlying = false;
  const hpBeforeShot = sCharB.healthModule!.getCurrentHp(sCharB.properties);

  const blaster = prefabManager.spawn("prefab_blaster", { x: 7.8, y: 7.5, z: 0 }, sim.arena, sim.objects)!;
  blaster.id = "blaster_test_1";
  clientA.queueReliableAction({
    actionId: "act_grab_blaster",
    type: "pickup",
    tick: sim.currentTick,
    timestamp: Date.now(),
    playerId: clientA.clientId!,
    targetObjectId: "blaster_test_1",
  });
  await waitUntil(() => sCharA.heldObject === blaster, 1500, "Laser Goat picked up Rapid Blaster");

  // Re-anchor stationary target just before shot
  sCharB.position.x = 8.8;
  sCharB.position.y = 7.5;
  sCharB.position.z = 0;
  sCharB.velocity.x = 0;
  sCharB.velocity.y = 0;
  clientA.queueReliableAction({
    actionId: "act_fire_1",
    type: "fire_bullet" as any,
    tick: sim.currentTick,
    timestamp: Date.now(),
    playerId: clientA.clientId!,
    gunId: "blaster_test_1",
    aimX: sCharB.position.x,
    aimY: sCharB.position.y,
    bulletId: "srv_bullet_1",
    x: 8.1,
    y: 7.5,
    z: 0.45,
    vx: 28,
    vy: 0,
    vz: 0.5,
  } as any);

  await waitUntil(
    () => (latestSnapB?.bulletShotEvents?.some((b) => b.bulletId === "srv_bullet_1") ?? false),
    1500,
    "Remote client received BulletShotEvent"
  );
  const shotEv = latestSnapB!.bulletShotEvents!.find((b) => b.bulletId === "srv_bullet_1")!;
  assert(Boolean(shotEv), "BulletShotEvent broadcasted to remote client B");
  assert((blaster.gunModule?.heat ?? 0) > 0, `Server Blaster heat incremented to ${blaster.gunModule?.heat.toFixed(3)}`);

  // Step server simulation so authoritative bullet hits sCharB
  await waitUntil(
    () => sCharB.healthModule!.getCurrentHp(sCharB.properties) < hpBeforeShot,
    1500,
    "Server authoritative bullet damaged Client B"
  );
  const hpAfterShot = sCharB.healthModule!.getCurrentHp(sCharB.properties);
  assert(hpAfterShot < hpBeforeShot, `Server bullet inflicted real damage (${hpBeforeShot} -> ${hpAfterShot})`);

  // Verify client BulletManager replicated bullet is strictly visual-only
  const clientBM = new BulletManager();
  const visualBullet = clientBM.spawnReplicatedBullet(shotEv, true);
  assert(visualBullet.isVisualOnly === true, "Replicated bullet on remote client has isVisualOnly=true");
  const dummyTarget = new Character({ id: clientB.clientId!, x: shotEv.x + 0.1, y: shotEv.y, color: "#06b6d4" });
  const hpTargetBefore = dummyTarget.healthModule!.getCurrentHp(dummyTarget.properties);
  clientBM.update(1 / 60, new Arena(), [dummyTarget], []);
  assert(
    dummyTarget.healthModule!.getCurrentHp(dummyTarget.properties) === hpTargetBefore,
    "Client visual-only bullet does not locally mutate HP on collision"
  );

  // =========================================================================
  // 6. Online Character Grabbing End-to-End (Canonical IDs, Uncontested Arbiter, TK Levitation, Victim & Dummy Protection)
  // =========================================================================
  assert(
    sCharA.id === clientA.clientId && sCharB.id === clientB.clientId,
    `Server characters use canonical serverCharId as id (${sCharA.id}, ${sCharB.id})`
  );

  const syntheticRemoteB = new Character({ id: "obj_random_local_999", x: 12, y: 12 });
  syntheticRemoteB.serverCharId = clientB.clientId!;
  syntheticRemoteB.playerId = clientB.clientId!;
  assert(
    PlayerManager.getNetworkEntityId(syntheticRemoteB) === clientB.clientId,
    "PlayerManager.getNetworkEntityId resolves remote Character to canonical serverCharId"
  );

  // Release Blaster from sCharA and switch B to Bulker (heavy) to test uncontested pkt.isGrabHeld grapple arbitration
  sCharA.releaseAllGrabs(sim.arena);
  localCharA.grappledTarget = null;
  localCharA.heldObject = null;
  localCharA.telekineticTarget = null;
  localCharA.isUsingItem = false;
  clientB.sendSwitchCharacter("keyboard", "prefab_grower_character", { x: 8.6, y: 7.5, z: 0 });
  await waitUntil(() => sCharB.prefabId === "prefab_grower_character", 1500, "switch B to prefab_grower_character");
  sCharA.position.x = 7.6;
  sCharA.position.y = 7.5;
  sCharA.position.z = 0;
  localCharA.position.x = 7.6;
  localCharA.position.y = 7.5;
  localCharA.position.z = 0;
  localCharA.velocity.x = 0;
  localCharA.velocity.y = 0;
  sCharB.position.x = 8.6;
  sCharB.position.y = 7.5;
  sCharB.position.z = 0;
  grabResultsA.length = 0;

  for (let i = 1; i <= 2; i++) {
    clientA.sendPlayerInput(
      {
        tick: sim.currentTick + i,
        playerId: clientA.clientId!,
        moveX: 0,
        moveY: 0,
        isSprinting: false,
        isJumpHeld: false,
        isGrabHeld: i === 1,
        grabTargetObjectId: clientB.clientId!,
        isDrop: false,
        isThrow: false,
        isAiming: false,
        isLockHeld: false,
        facingAngle: 0,
        timestamp: Date.now(),
      } as any,
      localCharA,
      []
    );
    await wait(16);
  }
  await waitUntil(
    () => sCharA.grappledTarget === sCharB,
    1500,
    `Uncontested pkt.isGrabHeld attached heavy remote character into grappledTarget (A.pos=${JSON.stringify(sCharA.position)}, B.pos=${JSON.stringify(sCharB.position)}, A.pickup=${sCharA.pickupModule?.enabled}, A.grapple=${sCharA.grappleModule?.enabled}, A.grappled=${sCharA.grappledTarget?.id}, A.held=${sCharA.heldObject?.id}, B.held=${sCharB.isHeld}, B.dying=${sCharB.isDying}, B.await=${(sCharB as any).isAwaitingRespawn}, jb=${JSON.stringify(sim.jitterBuffer.getStats(clientA.clientId!))}, grabRes=${JSON.stringify(grabResultsA)})`
  );
  assert(sCharA.heldObject === null, "Laser Goat did not illegally lift heavy Bulker into heldObject");
  const charGrappleRes = grabResultsA.find((g) => g.targetObjectId === clientB.clientId);
  assert(
    charGrappleRes?.grabMode === "grapple",
    `Uncontested character grab emitted grab_result with canonical ID & grabMode="grapple" (got ${charGrappleRes?.grabMode})`
  );
  sCharA.releaseAllGrabs(sim.arena);

  // Test Telekinetic levitation of a remote player character + ServerCharacterSync victim protection
  clientB.sendSwitchCharacter("keyboard", "prefab_flyer_character", { x: 15.0, y: 12.0, z: 0 });
  await waitUntil(() => sCharB.prefabId === "prefab_flyer_character", 1500, "switch B back to prefab_flyer_character");
  sCharA.position.x = 18.0;
  sCharA.position.y = 12.0;
  sCharA.position.z = 0;
  sCharB.position.x = 15.0;
  sCharB.position.y = 12.0;
  sCharB.position.z = 0;
  const grabbedTkChar = TelekinesisCapability.grabTarget(sCharB, sCharA);
  assert(grabbedTkChar && sCharB.telekineticTarget === sCharA, "Flyer acquired telekineticTarget on Character A");
  sCharA.position.z = 2.0;
  // Simulate trailing ground telemetry from victim client A while telekinetically levitated
  ServerCharacterSync.syncCharacterFromPacket(sim, {
    id: clientA.clientId!,
    x: 18.0,
    y: 12.0,
    z: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    isGrounded: true,
    surfaceZ: 0,
  });
  assert(
    sCharA.position.z >= 1.9,
    `ServerCharacterSync preserved levitated victim Z=${sCharA.position.z.toFixed(2)} against trailing ground packet`
  );
  TelekinesisCapability.releaseTarget(sCharB);

  // Verify LocalPlayerNetReconciler attaches incoming telekinesedBy & blends Z upward even while moving
  const victimLocalChar = new Character({ id: clientA.clientId!, x: 18.0, y: 12.0, playerId: clientA.clientId! });
  victimLocalChar.serverCharId = clientA.clientId!;
  const casterRemoteChar = new Character({ id: clientB.clientId!, x: 15.0, y: 12.0, playerId: clientB.clientId! });
  casterRemoteChar.serverCharId = clientB.clientId!;
  const mockVictimLoop: any = {
    allCharacters: [victimLocalChar, casterRemoteChar],
    players: new Map([["keyboard", { id: "keyboard", character: victimLocalChar }]]),
    playerManager: { players: new Map([["keyboard", { id: "keyboard", character: victimLocalChar }]]), baseCharacter: victimLocalChar },
    primaryCharacter: victimLocalChar,
    arena: new Arena(),
  };
  victimLocalChar.isActivelyWalking = true;
  const tkGhostForVictim: any = {
    id: clientA.clientId!,
    x: 18.0,
    y: 12.0,
    z: 2.0,
    vx: 0,
    vy: 0,
    vz: 0.5,
    telekinesedBy: clientB.clientId!,
  };
  LocalPlayerNetReconciler.reconcileLocalCharacterStats(mockVictimLoop, clientA, tkGhostForVictim);
  LocalPlayerNetReconciler.reconcileLocalCharacterPushes(mockVictimLoop, clientA, [tkGhostForVictim]);
  assert(
    (victimLocalChar as any).telekinesedBy === casterRemoteChar && casterRemoteChar.telekineticTarget === victimLocalChar,
    "LocalPlayerNetReconciler attached incoming telekinesedBy relation"
  );
  assert(
    victimLocalChar.position.z > 0.5,
    `LocalPlayerNetReconciler blended telekinetically levitated local Z=${victimLocalChar.position.z.toFixed(2)}`
  );

  // Verify RemotePlayerNetReconciler.syncDummyCharacter protects locally controlled dummy from server snap
  const localCarrier = new Character({ id: clientA.clientId!, x: 5, y: 5, playerId: clientA.clientId! });
  localCarrier.serverCharId = clientA.clientId!;
  const dummyObj = new Character({ id: "dummy-1", x: 12.0, y: 12.0, controllerType: "none", role: "dummy" });
  localCarrier.telekineticTarget = dummyObj;
  (dummyObj as any).telekinesedBy = localCarrier;
  const mockDummyLoop: any = {
    allCharacters: [localCarrier, dummyObj],
    players: new Map([["keyboard", { id: "keyboard", character: localCarrier }]]),
    playerManager: { dummyCharacters: [dummyObj], baseCharacter: localCarrier },
    arena: new Arena(),
  };
  RemotePlayerNetReconciler.syncDummyCharacter(mockDummyLoop, {
    id: "dummy-1",
    x: 5.0,
    y: 5.0,
    z: 0,
    vx: 0,
    vy: 0,
    telekinesedBy: null,
  });
  assert(
    Math.hypot(dummyObj.position.x - 12.0, dummyObj.position.y - 12.0) < 0.001,
    "RemotePlayerNetReconciler preserved locally telekinesed dummy position without server snap"
  );

  // =========================================================================
  // 7. Strict Server-Only HP Authority, Speed Ball Collision Smoothing & Grapple Sync
  // =========================================================================

  // 7A. Zero Client HP Authority (Local Player & Objects in Online Mode)
  const hpClientChar = new Character({ id: clientA.clientId!, x: 6.0, y: 6.0, playerId: clientA.clientId! });
  hpClientChar.serverCharId = clientA.clientId!;
  (hpClientChar as any)._isInOnlineMode = true;
  hpClientChar.healthModule!.isServerAuthoritativeOnly = true;
  const initCharHp = hpClientChar.healthModule!.getCurrentHp(hpClientChar.properties);

  // Attempt client-side local damage, heal, and passive regen update -> MUST NOT mutate HP!
  hpClientChar.healthModule!.takeDamage(35, hpClientChar.properties, { id: "local_collision", name: "💢", type: "instant", amount: 35, color: "#f87171", isHeal: false });
  assert(
    Math.abs(hpClientChar.healthModule!.getCurrentHp(hpClientChar.properties) - initCharHp) < 0.0001,
    "Online client character ignores local collision/laser takeDamage without fromServer"
  );
  hpClientChar.healthModule!.currentHpProp.set(50, hpClientChar.properties);
  hpClientChar.healthModule!.heal(25, hpClientChar.properties, { id: "local_heal", name: "🍎", type: "instant", amount: 25, color: "#22c55e", isHeal: true });
  hpClientChar.healthModule!.update(0.5, hpClientChar, new Arena());
  assert(
    Math.abs(hpClientChar.healthModule!.getCurrentHp(hpClientChar.properties) - 50) < 0.0001,
    "Online client character ignores local heal() and passive regen update()"
  );

  const hpTestLoop: any = {
    allCharacters: [hpClientChar],
    players: new Map([["keyboard", { id: "keyboard", character: hpClientChar }]]),
    playerManager: { players: new Map([["keyboard", { id: "keyboard", character: hpClientChar }]]), baseCharacter: hpClientChar },
    primaryCharacter: hpClientChar,
    arena: new Arena(),
    objects: [],
    enableAuthoritativeObjectSync: true,
    lastAppliedObjectSeq: 0,
    deletedConsumableIds: new Set<string>(),
  };

  // Authoritative server snapshot reduces HP by 22 (50 -> 28)
  LocalPlayerNetReconciler.reconcileLocalCharacterStats(hpTestLoop, clientA, {
    id: clientA.clientId!,
    x: 6.0,
    y: 6.0,
    z: 0,
    vx: 0,
    vy: 0,
    currentHp: 28,
    maxHp: 100,
    grappledTargetId: null,
    telekineticTargetId: null,
  } as any);
  assert(
    Math.abs(hpClientChar.healthModule!.getCurrentHp(hpClientChar.properties) - 28) < 0.001,
    `LocalPlayerNetReconciler strictly adopted server currentHp=28 (got ${hpClientChar.healthModule!.getCurrentHp(hpClientChar.properties)})`
  );
  assert(
    hpClientChar.healthModule!._activeModifiers.has("server_damage"),
    "Server HP drop triggered live HUD server_damage modifier"
  );

  // Authoritative server snapshot heals HP (28 -> 34.5, smaller than old 15 HP deadzone!)
  LocalPlayerNetReconciler.reconcileLocalCharacterStats(hpTestLoop, clientA, {
    id: clientA.clientId!,
    x: 6.0,
    y: 6.0,
    z: 0,
    vx: 0,
    vy: 0,
    currentHp: 34.5,
    maxHp: 100,
    grappledTargetId: null,
    telekineticTargetId: null,
  } as any);
  assert(
    Math.abs(hpClientChar.healthModule!.getCurrentHp(hpClientChar.properties) - 34.5) < 0.001,
    `LocalPlayerNetReconciler strictly adopted small server heal 28 -> 34.5 (got ${hpClientChar.healthModule!.getCurrentHp(hpClientChar.properties)})`
  );

  // World object with HealthModule in online mode: ignores local damage, adopts server HP
  const crateObj = new GameObject({
    id: "hp_crate_1",
    name: "Crate",
    position: { x: 10, y: 10, z: 0 },
    healthModule: new HealthModule({ maxHp: 80, currentHp: 80 }),
  });
  hpTestLoop.objects.push(crateObj);
  ObjectBallisticsReconciler.syncAuthoritativeObjects(
    hpTestLoop,
    [{ id: "hp_crate_1", x: 10, y: 10, z: 0, vx: 0, vy: 0, currentHp: 65, maxHp: 80 } as any],
    clientA.clientId!,
    1
  );
  assert(crateObj.healthModule!.isServerAuthoritativeOnly === true, "ObjectBallisticsReconciler locked object HP to server-only");
  assert(Math.abs(crateObj.healthModule!.getCurrentHp(crateObj.properties) - 65) < 0.01, "Object adopted authoritative server HP=65");
  crateObj.healthModule!.takeDamage(40, crateObj.properties, { id: "local_punch", name: "👊", type: "instant", amount: 40, color: "#f87171", isHeal: false });
  assert(Math.abs(crateObj.healthModule!.getCurrentHp(crateObj.properties) - 65) < 0.01, "Online object ignored local client takeDamage");

  // 7B. Speed Ball High-Speed Remote Collision Stability (Zero RTT Bounce Reversal / Backward Pull)
  const speedBall = prefabManager.get("prefab_speed_ball")!.instantiate({ x: 12.0, y: 12.0, z: 0 }, hpTestLoop.arena) as Character;
  speedBall.id = clientA.clientId!;
  speedBall.playerId = clientA.clientId!;
  speedBall.serverCharId = clientA.clientId!;
  speedBall.locomotionMode = "roll";
  speedBall.velocity.x = -18.5; // Just bounced elastically off a remote player
  speedBall.velocity.y = 2.0;
  speedBall.lastCollisionTime = performance.now();
  const speedLoop: any = {
    allCharacters: [speedBall],
    players: new Map([["keyboard", { id: "keyboard", character: speedBall }]]),
    primaryCharacter: speedBall,
    arena: new Arena(),
  };
  const trailingServerRoll: any = {
    id: clientA.clientId!,
    x: 11.2, // 0.8u trailing server ghost from pre-bounce frame
    y: 12.0,
    z: 0,
    vx: 20.0, // Pre-bounce or old server knockback velocity
    vy: 0,
    isUnderKnockback: true,
    currentHp: 100,
    maxHp: 100,
  };
  LocalPlayerNetReconciler.reconcileLocalCharacterStats(speedLoop, clientA, trailingServerRoll);
  LocalPlayerNetReconciler.reconcileLocalCharacterPushes(speedLoop, clientA, [trailingServerRoll]);
  assert(
    speedBall.velocity.x < -15.0,
    `Speed Ball preserved post-bounce vx=${speedBall.velocity.x.toFixed(2)} instead of flipping to trailing +20`
  );
  assert(
    speedBall.position.x > 11.95,
    `Speed Ball avoided backward 0.35 RTT collision yank (x=${speedBall.position.x.toFixed(3)})`
  );

  // 7C. Grapple Tolerance on Server + Immediate Client Detach When Server Breaks Grapple
  const heavyStone = new GameObject({ id: "stone_grapple_test", name: "Heavy Stone", position: { x: 0, y: 0, z: 0 }, mass: 20 });
  sCharA.releaseAllGrabs(sim.arena);
  sCharA.position.x = 7.0;
  sCharA.position.y = 7.0;
  sCharA.position.z = 0;
  const reachA = sCharA.grappleModule!.getGrappleReach(sCharA.properties);
  // Place stone right inside 1.4x latency grab zone (~1.38x reach)
  heavyStone.position.x = 7.0 + reachA * 1.38;
  heavyStone.position.y = 7.0;
  heavyStone.position.z = 0;
  (sCharA as any).isServerEntity = true;
  (heavyStone as any).isServerEntity = true;
  assert(sCharA.grappleModule!.grapple(sCharA, heavyStone), "Server attached grapple on heavy stone at 1.38x reach");
  for (let t = 0; t < 10; t++) {
    GrappleCapability.updateGrapple(sCharA, 1 / 60, sim.arena);
  }
  assert(sCharA.grappledTarget === heavyStone, "Server grapple remained intact instead of snapping on tick 1");

  // Client side: client has phantom stretched grapple to remote Character B while server already broke it
  const grapplerLocal = new Character({ id: clientA.clientId!, x: 5.0, y: 5.0, playerId: clientA.clientId! });
  grapplerLocal.serverCharId = clientA.clientId!;
  const remoteTargetB = new Character({ id: clientB.clientId!, x: 9.0, y: 5.0, playerId: clientB.clientId! });
  remoteTargetB.serverCharId = clientB.clientId!;
  grapplerLocal.grappleModule!.grapple(grapplerLocal, remoteTargetB);
  (grapplerLocal as any)._grappleAttachedAtMs = performance.now() - 450; // Past 320ms attach grace
  const grappleBreakLoop: any = {
    allCharacters: [grapplerLocal, remoteTargetB],
    players: new Map([["keyboard", { id: "keyboard", character: grapplerLocal }]]),
    primaryCharacter: grapplerLocal,
    objects: [],
    arena: new Arena(),
  };
  LocalPlayerNetReconciler.reconcileLocalCharacterStats(grappleBreakLoop, clientA, {
    id: clientA.clientId!,
    x: 5.0,
    y: 5.0,
    z: 0,
    vx: 0,
    vy: 0,
    grappledTargetId: null,
    telekineticTargetId: null,
  } as any);
  assert(
    grapplerLocal.grappledTarget === null && (remoteTargetB as any).grappledBy === null,
    "LocalPlayerNetReconciler immediately detached phantom stretched grapple when server reported grappledTargetId=null"
  );

  // 7D. Bird (prefab_flyer_character) Vertical & Horizontal Flight Smoothness
  clientA.sendSwitchCharacter("keyboard", "prefab_flyer_character", { x: 20.0, y: 20.0, z: 0 });
  await waitUntil(() => sCharA.prefabId === "prefab_flyer_character", 1500, "switch Client A to prefab_flyer_character");
  sCharA.knockbackUntilTime = 0;
  sCharA.lastCollisionTime = performance.now(); // Simulate recent non-knockback graze while flying
  sCharA.isHeld = false;
  sCharA.heldBy = null;
  (sCharA as any).grappledBy = null;
  (sCharA as any).telekinesedBy = null;
  sCharA.isInFlight = false;
  sCharA.flightModule!.enabled = true;
  sCharA.flightModule!.isActivelyFlying = true;
  sCharA.position.x = 20.0;
  sCharA.position.y = 20.0;
  sCharA.position.z = 2.0;
  sCharA.velocity.x = 10.0;
  sCharA.velocity.y = 0;
  sCharA.verticalVelocity = 0.3;

  // Step 2 ticks with synced client flight telemetry & queued horizontal flight input
  for (let i = 1; i <= 2; i++) {
    const clientX = 20.0 + i * (10.0 / 60);
    const clientZ = 2.0 + i * (0.3 / 60);
    sim.queueInput({
      tick: sim.currentTick + 1,
      playerId: clientA.clientId!,
      moveX: 1,
      moveY: 0,
      isSprinting: false,
      isJumpHeld: false,
      isGrabHeld: false,
      isDrop: false,
      isThrow: false,
      isAiming: false,
      isLockHeld: false,
      timestamp: Date.now(),
    });
    ServerCharacterSync.syncCharacterFromPacket(sim, {
      id: clientA.clientId!,
      x: clientX,
      y: 20.0,
      z: clientZ,
      vx: 10.0,
      vy: 0,
      vz: 0.3,
      surfaceZ: 0,
      isGrounded: false,
      isAboveWalls: true,
      flightEnabled: true,
      isActivelyFlying: true,
    });
    sim.step(1 / 60);
    assert(
      Math.abs(sCharA.position.x - clientX) < 0.02 && Math.abs(sCharA.position.z - clientZ) < 0.02,
      `Bird server position stayed anchored to client telemetry without double-step/wave jitter (got x=${sCharA.position.x.toFixed(3)} vs ${clientX.toFixed(3)}, z=${sCharA.position.z.toFixed(3)} vs ${clientZ.toFixed(3)}, vx=${sCharA.velocity.x.toFixed(2)}, vz=${sCharA.verticalVelocity.toFixed(2)}, awaiting=${(sCharA as any).isAwaitingRespawn}, coll=${sCharA.lastCollisionTime}, held=${sCharA.isHeld}, inFlight=${sCharA.isInFlight})`
    );
    assert(
      sCharA.flightModule!.appliedWaveOffsetZ === 0,
      "Server-synced Bird skipped out-of-phase server stability wave injection"
    );
  }

  // Simulate 2 starved ticks on server (no queued input packets) -> must NOT slam 60 u/s^2 horizontal air-brakes!
  (sCharA as any)._freshClientFlightState = null;
  sim.step(1 / 60);
  sim.step(1 / 60);
  assert(
    sCharA.velocity.x >= 8.5,
    `Starved server ticks retained Bird horizontal cruise velocity without air-brake jitter (vx=${sCharA.velocity.x.toFixed(2)})`
  );

  // Local Bird descending/coasting in LocalPlayerNetReconciler must NOT snap backward to trailing server snapshot
  const localBird = prefabManager.get("prefab_flyer_character")!.instantiate({ x: 9.8, y: 12.0, z: 1.6 }, hpTestLoop.arena) as Character;
  localBird.id = clientA.clientId!;
  localBird.playerId = clientA.clientId!;
  localBird.serverCharId = clientA.clientId!;
  localBird.flightModule!.enabled = true;
  localBird.flightModule!.isActivelyFlying = false; // e.g. descending/coasting
  localBird.isFlightDescendHeld = true;
  localBird.verticalVelocity = -2.0;
  localBird.velocity.x = 6.0;
  const birdLoop: any = {
    allCharacters: [localBird],
    players: new Map([["keyboard", { id: "keyboard", character: localBird }]]),
    primaryCharacter: localBird,
    arena: new Arena(),
  };
  LocalPlayerNetReconciler.reconcileLocalCharacterPushes(birdLoop, clientA, [
    {
      id: clientA.clientId!,
      x: 9.0,
      y: 12.0,
      z: 2.2,
      vx: 6.0,
      vy: 0,
      vz: -1.5,
      flightEnabled: true,
      isActivelyFlying: false,
    },
  ]);
  assert(
    localBird.position.x > 9.75 && localBird.position.z < 1.65,
    `Local descending Bird did not snap backward in X or Z (x=${localBird.position.x.toFixed(2)}, z=${localBird.position.z.toFixed(2)})`
  );

  // =========================================================================
  // 8. Goat Wall-Top Support + Laser Same-Elevation Aiming + Tethered Player Movement
  // =========================================================================

  // 8A. Goat Wall-Top Support (no server/client Z fall-through while lasering on wall top)
  const testWall = { id: "wall_test_top", x: 10, y: 10, width: 4, height: 4, wallHeight: 1.0 } as any;
  const wallArena = new Arena(30, 30, 1.0);
  wallArena.walls = [testWall];

  clientA.sendSwitchCharacter("keyboard", "prefab_player", { x: 12.0, y: 12.0, z: 1.0 });
  await waitUntil(() => sCharA.prefabId === "prefab_player", 1500, "switch A back to prefab_player (Laser Goat)");
  const origWalls = sim.arena.walls;
  sim.arena.walls = [testWall];
  sCharA.position.x = 12.0;
  sCharA.position.y = 12.0;
  sCharA.position.z = 1.0;
  sCharA.isDismountFreefall = true; // Simulate stale server dismount flag
  if (sCharA.climbingModule) sCharA.climbingModule.isDismountFreefall = true;
  ServerCharacterSync.syncCharacterFromPacket(sim, {
    id: clientA.clientId!,
    x: 12.0,
    y: 12.0,
    z: 1.0,
    vx: 0,
    vy: 0,
    vz: 0,
    surfaceZ: 1.0,
    isGrounded: true,
    isLaserAiming: true,
    isLaserFiring: true,
  });
  assert(
    !sCharA.isDismountFreefall && sCharA.standingWall === testWall && sCharA.position.z >= 1.0,
    `ServerCharacterSync cleared stale dismount freefall and kept Laser Goat standing on wall top (z=${sCharA.position.z.toFixed(2)})`
  );
  sim.arena.walls = origWalls;

  const localWallGoat = prefabManager.get("prefab_player")!.instantiate({ x: 12.0, y: 12.0, z: 1.0 }, wallArena) as Character;
  localWallGoat.id = clientA.clientId!;
  localWallGoat.playerId = clientA.clientId!;
  localWallGoat.serverCharId = clientA.clientId!;
  localWallGoat.standingWall = testWall;
  localWallGoat.supportingSurfaceHeight = 1.0;
  localWallGoat.isLaserAiming = true;
  localWallGoat.isLaserFiring = true;
  const wallLoop: any = {
    allCharacters: [localWallGoat],
    players: new Map([["keyboard", { id: "keyboard", character: localWallGoat }]]),
    primaryCharacter: localWallGoat,
    arena: wallArena,
  };
  LocalPlayerNetReconciler.reconcileLocalCharacterPushes(wallLoop, clientA, [
    {
      id: clientA.clientId!,
      x: 12.12,
      y: 12.0,
      z: 0.35, // Trailing server snapshot falsely below wall height
      vx: 0,
      vy: 0,
      vz: -5.0,
    },
  ]);
  assert(
    localWallGoat.position.z >= 1.0 && Math.abs(localWallGoat.position.x - 12.0) < 0.01,
    `LocalPlayerNetReconciler prevented Goat from falling through wall top or drifting while firing laser (x=${localWallGoat.position.x.toFixed(2)}, z=${localWallGoat.position.z.toFixed(2)})`
  );

  // 8B. Laser Same-Elevation Aiming (hoverScale=0 honored, fallback uses startZ plane, screen-to-plane match)
  const rayNoHover = localWallGoat.laserModule!.calculateLaserRay(localWallGoat, 17.0, 12.0, wallArena, 0);
  assert(
    Math.abs(rayNoHover.endpoint.y - 12.0) < 0.001 && Math.abs(rayNoHover.endpoint.z - 1.0) < 0.001,
    `Laser ray with hoverScale=0 aimed strictly horizontally at shooter elevation z=1.0 (y=${rayNoHover.endpoint.y.toFixed(3)}, z=${rayNoHover.endpoint.z.toFixed(3)})`
  );
  localWallGoat.facingAngle = 0;
  localWallGoat.laserModule!.update(1 / 60, localWallGoat, wallArena, null, true, false, [], undefined, 1.0);
  assert(
    localWallGoat.laserModule!.currentEndpoint !== null &&
      Math.abs(localWallGoat.laserModule!.currentEndpoint.y - 12.0) < 0.001 &&
      Math.abs(localWallGoat.laserModule!.currentEndpoint.z - 1.0) < 0.001,
    `Laser null-target fallback aimed cleanly at shooter elevation z=1.0 (y=${localWallGoat.laserModule!.currentEndpoint?.y.toFixed(3)})`
  );
  // With visual hoverScale=0.5, a screen point visually horizontal at (startX + 5, startY - startZ * 0.5) maps to world y=startY, z=1.0
  const rayWithHover = localWallGoat.laserModule!.calculateLaserRay(localWallGoat, 17.0, 11.5, wallArena, 0.5);
  assert(
    Math.abs(rayWithHover.endpoint.y - 12.0) < 0.001 && Math.abs(rayWithHover.endpoint.z - 1.0) < 0.001,
    `Laser screen-space target at visual eye-level (y=11.5) mapped to same elevation (world y=${rayWithHover.endpoint.y.toFixed(3)}, z=${rayWithHover.endpoint.z.toFixed(3)})`
  );

  // 8C. Seamless Consolidated Movement for Tethered Players (Grapple & Telekinesis)
  clientA.sendSwitchCharacter("keyboard", "prefab_player", { x: 5.0, y: 20.5, z: 0 });
  clientB.sendSwitchCharacter("keyboard", "prefab_grower_character", { x: 6.0, y: 20.5, z: 0 });
  await waitUntil(
    () => sCharA.prefabId === "prefab_player" && sCharB.prefabId === "prefab_grower_character",
    1500,
    "setup Laser Goat A & heavy Bulker B for tethered movement test"
  );
  sCharA.releaseAllGrabs(sim.arena);
  sCharB.releaseAllGrabs(sim.arena);
  sCharA.position.x = 5.0;
  sCharA.position.y = 20.5;
  sCharA.position.z = 0;
  sCharB.position.x = 6.0;
  sCharB.position.y = 20.5;
  sCharB.position.z = 0;
  sCharA.grappleModule!.grapple(sCharA, sCharB);

  const startBx = sCharB.position.x;
  for (let t = 1; t <= 35; t++) {
    // Player A runs left (-X), tensioning the grapple tether to pull Player B left;
    // Client B sends stale idle (x=6.0, vx=0) telemetry every tick!
    sim.queueInput({
      tick: sim.currentTick + 1,
      playerId: clientA.clientId!,
      moveX: -1,
      moveY: 0,
      isSprinting: false,
      isJumpHeld: false,
      isGrabHeld: true,
      isDrop: false,
      isThrow: false,
      isAiming: false,
      isLockHeld: false,
      timestamp: Date.now(),
    });
    sim.queueInput({
      tick: sim.currentTick + 1,
      playerId: clientB.clientId!,
      moveX: 0,
      moveY: 0,
      isSprinting: false,
      isJumpHeld: false,
      isGrabHeld: false,
      isDrop: false,
      isThrow: false,
      isAiming: false,
      isLockHeld: false,
      timestamp: Date.now(),
    });
    ServerCharacterSync.syncCharacterFromPacket(sim, {
      id: clientB.clientId!,
      x: 6.0,
      y: 20.5,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      isGrounded: true,
    });
    sim.step(1 / 60);
  }
  const draggedDeltaX = sCharB.position.x - startBx;
  assert(
    sCharA.grappledTarget === sCharB && draggedDeltaX < -0.8,
    `Grapple tether smoothly pulled heavy remote Player B ${draggedDeltaX.toFixed(2)}u despite stale idle client telemetry (grappled=${sCharA.grappledTarget?.id})`
  );
  sCharA.releaseAllGrabs(sim.arena);

  // Telekinesis drag of a remote Bird player fighting with ground telemetry & active FlightModule
  clientA.sendSwitchCharacter("keyboard", "prefab_flyer_character", { x: 5.0, y: 20.5, z: 0 });
  clientB.sendSwitchCharacter("keyboard", "prefab_flyer_character", { x: 7.0, y: 20.5, z: 0 });
  await waitUntil(
    () => sCharA.prefabId === "prefab_flyer_character" && sCharB.prefabId === "prefab_flyer_character",
    1500,
    "setup Bird A & Bird B for TK player movement test"
  );
  sCharA.position.x = 5.0;
  sCharA.position.y = 20.5;
  sCharA.position.z = 0;
  sCharB.position.x = 7.0;
  sCharB.position.y = 20.5;
  sCharB.position.z = 0;
  assert(TelekinesisCapability.grabTarget(sCharA, sCharB), "Bird A telekinetically grabbed Bird B");
  sCharA.telekinesisModule!.targetHoldZ = 2.0;

  const tkStartBx = sCharB.position.x;
  for (let t = 1; t <= 35; t++) {
    // Bird A holds aim +3.5u right while Bird B sends stale ground telemetry (x=7.0, z=0, vx=0, flightEnabled=true)
    sim.queueInput({
      tick: sim.currentTick + 1,
      playerId: clientA.clientId!,
      moveX: 0,
      moveY: 0,
      isSprinting: false,
      isJumpHeld: false,
      isGrabHeld: true,
      isDrop: false,
      isThrow: false,
      isAiming: true,
      aimX: 10.5,
      aimY: 20.5,
      isLockHeld: false,
      timestamp: Date.now(),
    });
    sim.queueInput({
      tick: sim.currentTick + 1,
      playerId: clientB.clientId!,
      moveX: 0,
      moveY: 0,
      isSprinting: false,
      isJumpHeld: false,
      isGrabHeld: false,
      isDrop: false,
      isThrow: false,
      isAiming: false,
      isLockHeld: false,
      timestamp: Date.now(),
    });
    ServerCharacterSync.syncCharacterFromPacket(sim, {
      id: clientB.clientId!,
      x: 7.0,
      y: 20.5,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      isGrounded: true,
      flightEnabled: true,
      isActivelyFlying: true,
    });
    sim.step(1 / 60);
  }
  const tkDraggedDeltaX = sCharB.position.x - tkStartBx;
  assert(
    sCharA.telekineticTarget === sCharB && sCharB.position.z > 0.5 && tkDraggedDeltaX > 1.2,
    `Telekinesis lifted (z=${sCharB.position.z.toFixed(2)}) and dragged Flight-enabled Player B +${tkDraggedDeltaX.toFixed(2)}u seamlessly`
  );
  TelekinesisCapability.releaseTarget(sCharA);

  // =========================================================================
  // 9. Server/Client 30x30 Wall Parity, High-Speed Object Wall Stop & TK/Grapple Wall Clamping
  // =========================================================================

  // 9A. Server 30x30 Arena cols/rows Sync & room_joined Arena Delivery
  const worldCfg = JSON.parse(fs.readFileSync("src/config/worldConfig.json", "utf8"));
  const paritySim = new ServerGameSimulation();
  paritySim.initializeFromConfig(worldCfg);
  const expectedWallCount = (worldCfg.arena.tileGrid as number[][]).reduce(
    (sum, row) => sum + row.reduce((rSum, cell) => rSum + (cell === 1 ? 1 : 0), 0),
    0
  );
  assert(
    paritySim.arena.width === 30 &&
      paritySim.arena.height === 30 &&
      paritySim.arena.cols === 30 &&
      paritySim.arena.rows === 30,
    `ServerGameSimulation updated cols=${paritySim.arena.cols} and rows=${paritySim.arena.rows} to match 30x30 worldConfig`
  );
  assert(
    paritySim.arena.walls.length === expectedWallCount,
    `Server rebuilt all ${paritySim.arena.walls.length}/${expectedWallCount} walls from 30x30 tileGrid (no 20x14 truncation)`
  );
  const outerQuadrantWalls = paritySim.arena.walls.filter((w) => w.x >= 20 && w.y >= 14);
  assert(
    outerQuadrantWalls.length > 0,
    `Server arena includes ${outerQuadrantWalls.length} walls in outer quadrant (x >= 20, y >= 14)`
  );

  // Verify OnlineRoomClient forwards authoritative server arena in room_joined
  const parityPort = (server.address() as any).port;
  let joinedArenaPayload: any = null;
  const parityClient = new OnlineRoomClient("Parity Tester");
  parityClient.onJoined = (info) => {
    joinedArenaPayload = info.arena ?? null;
  };
  parityClient.connect(`ws://127.0.0.1:${parityPort}/ws`);
  await waitUntil(() => joinedArenaPayload !== null, 1500, "client receives room_joined arena payload");
  assert(
    joinedArenaPayload.width === sim.arena.width &&
      joinedArenaPayload.height === sim.arena.height &&
      Array.isArray(joinedArenaPayload.tileGrid) &&
      joinedArenaPayload.tileGrid.length === sim.arena.rows,
    `OnlineRoomClient forwarded server arena (${joinedArenaPayload.tileGrid?.[0]?.length}x${joinedArenaPayload.tileGrid?.length}) via onJoined`
  );
  parityClient.disconnect();

  // 9B. High-Speed Freebody Object Wall Stop (Zero Tunneling Through 1-Unit Walls)
  const testWallArena = new Arena(30, 30, 1.0);
  testWallArena.tileGrid[18][24] = 1; // 1x1 wall at x=[24,25], y=[18,19], wallHeight=1.0
  testWallArena.rebuildWalls();
  const quadWall = testWallArena.walls.find((w) => w.x === 24 && w.y === 18);
  assert(Boolean(quadWall), "Built 1x1 wall at (24,18) in 30x30 arena");

  const fastRock = new GameObject({
    id: "fast_rock_wall_test",
    name: "Fast Rock",
    position: { x: 23.4, y: 18.5, z: 0 },
    velocity: { x: 45.0, y: 0 }, // 45 u/s = 0.75 u/tick, would cross wall midpoint (24.5) in 2 ticks without swept wall CCD
    mass: 1.0,
    colliderRadius: 0.22,
    bounceMod: 0.2,
  });
  let maxRockX = fastRock.position.x;
  for (let t = 0; t < 10; t++) {
    fastRock.updatePosition(1 / 60, testWallArena);
    if (fastRock.position.x > maxRockX) maxRockX = fastRock.position.x;
    assert(
      fastRock.position.x <= 24.0 - fastRock.colliderRadius + 0.02,
      `Tick ${t + 1}: high-speed rock did not phase through wall (x=${fastRock.position.x.toFixed(3)})`
    );
  }
  assert(
    maxRockX <= 24.0 - fastRock.colliderRadius + 0.02,
    `High-speed rock max X (${maxRockX.toFixed(3)}) stayed cleanly on entry side of wall`
  );

  // Also ensure an object dropping onto wall top from z > wallHeight still lands cleanly on wall top
  const topDropRock = new GameObject({
    id: "top_drop_rock_test",
    name: "Top Drop Rock",
    position: { x: 24.5, y: 18.5, z: 1.02 },
    velocity: { x: 0, y: 0 },
    verticalVelocity: -3.0,
    mass: 1.0,
    colliderRadius: 0.22,
    hasGravity: true,
    hasVerticalPosition: true,
  });
  topDropRock.updatePosition(1 / 60, testWallArena);
  assert(
    topDropRock.standingWall?.id === quadWall!.id && topDropRock.position.z >= 0.99,
    `Object dropping onto wall top landed cleanly on wall top (z=${topDropRock.position.z.toFixed(3)}, standing=${topDropRock.standingWall?.id})`
  );

  // 9C. Server TK & Grapple Wall Clamping
  const clampSim = new ServerGameSimulation({ arenaWidth: 30, arenaHeight: 30, wallHeight: 1.0 });
  clampSim.arena.tileGrid[18][24] = 1;
  clampSim.arena.rebuildWalls();

  const clampCaster = prefabManager.get("prefab_flyer_character")!.instantiate(
    { x: 22.8, y: 18.5, z: 0 },
    clampSim.arena
  ) as Character;
  clampCaster.id = "clamp_caster";
  clampCaster.playerId = "clamp_caster";
  clampSim.characters.set("clamp_caster", clampCaster);

  const wallClampTkRock = new GameObject({
    id: "tk_wall_rock",
    name: "TK Rock",
    position: { x: 23.5, y: 18.5, z: 0.2 },
    colliderRadius: 0.25,
    mass: 1.0,
  });
  clampSim.objects.push(wallClampTkRock);
  assert(TelekinesisCapability.grabTarget(clampCaster, wallClampTkRock), "Clamp caster grabbed TK rock");

  // Send malicious/cursor-across-wall client telemetry trying to push TK rock directly to far side (x = 25.5)
  ServerObjectSync.syncObjectsFromPacket(
    clampSim,
    [
      {
        id: "tk_wall_rock",
        x: 25.5,
        y: 18.5,
        z: 0.2,
        vx: 20,
        vy: 0,
        vz: 0,
        telekinesedBy: "clamp_caster",
      } as any,
    ],
    "clamp_caster"
  );
  assert(
    wallClampTkRock.position.x <= 24.0 - wallClampTkRock.colliderRadius + 0.02,
    `ServerObjectSync prevented TK rock from phasing across wall (x=${wallClampTkRock.position.x.toFixed(3)})`
  );
  TelekinesisCapability.releaseTarget(clampCaster);

  const clampGrappler = new Character({
    id: "clamp_grappler",
    playerId: "clamp_grappler",
    x: 23.9,
    y: 18.5,
  });
  clampSim.characters.set("clamp_grappler", clampGrappler);

  const wallClampGrappleRock = new GameObject({
    id: "grapple_wall_rock",
    name: "Grapple Rock",
    position: { x: 23.5, y: 18.5, z: 0.2 },
    colliderRadius: 0.25,
    mass: 20.0,
  });
  clampSim.objects.push(wallClampGrappleRock);
  clampGrappler.grappleModule!.grappleReachProp.set(4.0, clampGrappler.properties);
  assert(clampGrappler.grappleModule!.grapple(clampGrappler, wallClampGrappleRock), "Clamp grappler grappled heavy rock");

  ServerObjectSync.syncObjectsFromPacket(
    clampSim,
    [
      {
        id: "grapple_wall_rock",
        x: 25.5,
        y: 18.5,
        z: 0.2,
        vx: 15,
        vy: 0,
        vz: 0,
        grappledBy: "clamp_grappler",
      } as any,
    ],
    "clamp_grappler"
  );
  assert(
    wallClampGrappleRock.position.x <= 24.0 - wallClampGrappleRock.colliderRadius + 0.02,
    `ServerObjectSync prevented grappled rock from phasing across wall (x=${wallClampGrappleRock.position.x.toFixed(3)})`
  );
  clampGrappler.releaseAllGrabs(clampSim.arena);

  // 9D. Telekinetic Throw-Aim Holds Held Player Frozen in Place (Zero Horizontal Pull Toward Throw Reticle)
  sCharA.releaseAllGrabs(sim.arena);
  sCharB.releaseAllGrabs(sim.arena);
  sCharA.position.x = 5.0;
  sCharA.position.y = 20.5;
  sCharA.position.z = 0;
  sCharA.velocity.x = 0;
  sCharA.velocity.y = 0;
  sCharA.verticalVelocity = 0;
  sCharB.position.x = 7.0;
  sCharB.position.y = 20.5;
  sCharB.position.z = 1.5;
  sCharB.velocity.x = 0;
  sCharB.velocity.y = 0;
  sCharB.verticalVelocity = 0;
  assert(TelekinesisCapability.grabTarget(sCharA, sCharB), "9D: Bird A telekinetically grabbed Bird B");
  sCharA.telekinesisModule!.targetHoldZ = 1.5;

  for (let t = 1; t <= 20; t++) {
    sim.queueInput({
      tick: sim.currentTick + 1,
      playerId: clientA.clientId!,
      moveX: 0,
      moveY: 0,
      isSprinting: false,
      isJumpHeld: false,
      isGrabHeld: true,
      isDrop: false,
      isThrow: false,
      isAiming: true,
      aimX: 12.0,
      aimY: 25.0,
      isLockHeld: false,
      isTelekineticObjectControl: true,
      tkFrozenX: 7.0,
      tkFrozenY: 20.5,
      timestamp: Date.now(),
    } as any);
    sim.queueInput({
      tick: sim.currentTick + 1,
      playerId: clientB.clientId!,
      moveX: 0,
      moveY: 0,
      isSprinting: false,
      isJumpHeld: false,
      isGrabHeld: false,
      isDrop: false,
      isThrow: false,
      isAiming: false,
      isLockHeld: false,
      timestamp: Date.now(),
    });
    sim.step(1 / 60);
  }
  const frozenDrift = Math.hypot(sCharB.position.x - 7.0, sCharB.position.y - 20.5);
  assert(
    frozenDrift < 0.35,
    `9D: Held TK player stayed frozen near (7.0, 20.5) while aiming throw toward (12.0, 25.0) (pos=(${sCharB.position.x.toFixed(2)}, ${sCharB.position.y.toFixed(2)}), drift=${frozenDrift.toFixed(3)})`
  );

  for (let t = 1; t <= 20; t++) {
    sim.queueInput({
      tick: sim.currentTick + 1,
      playerId: clientA.clientId!,
      moveX: 0,
      moveY: 0,
      isSprinting: false,
      isJumpHeld: false,
      isGrabHeld: true,
      isDrop: false,
      isThrow: false,
      isAiming: true,
      aimX: 9.5,
      aimY: 20.5,
      isLockHeld: false,
      isTelekineticObjectControl: false,
      isTelekineticElevationControl: false,
      timestamp: Date.now(),
    } as any);
    sim.queueInput({
      tick: sim.currentTick + 1,
      playerId: clientB.clientId!,
      moveX: 0,
      moveY: 0,
      isSprinting: false,
      isJumpHeld: false,
      isGrabHeld: false,
      isDrop: false,
      isThrow: false,
      isAiming: false,
      isLockHeld: false,
      timestamp: Date.now(),
    });
    sim.step(1 / 60);
  }
  assert(
    sCharA.telekineticFrozenPos === null && sCharB.position.x > 8.0,
    `9D: Releasing throw-aim cleared telekineticFrozenPos and resumed dragging held player toward cursor (x=${sCharB.position.x.toFixed(2)})`
  );
  TelekinesisCapability.releaseTarget(sCharA);

  // 9E. Speed Ball Server-Authoritative Wall & Boundary Impact Damage (Post-Bounce Client Telemetry Race)
  const wallDmgSim = new ServerGameSimulation();
  wallDmgSim.initializeFromConfig(worldCfg);
  wallDmgSim.arena.tileGrid[18][24] = 1; // Ensure 1x1 wall at (24,18)
  wallDmgSim.arena.rebuildWalls();

  const speedBallPrefab = wallDmgSim.prefabManager.get("prefab_speed_ball") || prefabManager.get("prefab_speed_ball")!;
  const sBall = speedBallPrefab.instantiate({ x: 23.25, y: 18.5, z: 0 }, wallDmgSim.arena) as Character;
  sBall.id = "wall_dmg_speed_ball";
  sBall.playerId = "wall_dmg_speed_ball";
  (sBall as any).isServerEntity = true;
  wallDmgSim.characters.clear();
  wallDmgSim.characters.set("wall_dmg_speed_ball", sBall);

  const initBallMaxHp = sBall.healthModule!.getMaxHp(sBall.properties);
  sBall.healthModule!.currentHpProp.set(initBallMaxHp, sBall.properties);
  sBall.lastCollisionTime = 0;
  sBall.position.x = 23.25;
  sBall.position.y = 18.5;
  sBall.position.z = 0;
  sBall.velocity.x = 26.0;
  sBall.velocity.y = 0;

  // 9E-1: Client resolved internal wall bounce first and sends post-bounce (-X) telemetry
  ServerCharacterSync.syncCharacterFromPacket(wallDmgSim, {
    id: "wall_dmg_speed_ball",
    x: 23.45,
    y: 18.5,
    z: 0,
    vx: -22.1,
    vy: 0,
    vz: 0,
    isGrounded: true,
    locomotionMode: "roll",
  });
  const hpAfterWallBounce = sBall.healthModule!.getCurrentHp(sBall.properties);
  assert(
    hpAfterWallBounce < initBallMaxHp - 1.0,
    `9E-1: Speed Ball took server-authoritative wall impact damage from post-bounce telemetry (${initBallMaxHp.toFixed(1)} -> ${hpAfterWallBounce.toFixed(1)})`
  );

  // Next tick telemetry must NOT double-damage for the same wall bounce
  ServerCharacterSync.syncCharacterFromPacket(wallDmgSim, {
    id: "wall_dmg_speed_ball",
    x: 23.08,
    y: 18.5,
    z: 0,
    vx: -21.8,
    vy: 0,
    vz: 0,
    isGrounded: true,
    locomotionMode: "roll",
  });
  assert(
    Math.abs(sBall.healthModule!.getCurrentHp(sBall.properties) - hpAfterWallBounce) < 0.001,
    "9E-1b: Follow-up post-bounce packet did not duplicate wall impact damage"
  );

  // Wait past DamageSolverModule's 60ms impactCooldownMs before boundary test
  await wait(75);

  // 9E-2: Outer arena boundary bounce (right wall x = 30) via post-bounce client telemetry
  sBall.healthModule!.currentHpProp.set(initBallMaxHp, sBall.properties);
  sBall.lastCollisionTime = 0;
  sBall.knockbackUntilTime = 0;
  sBall.position.x = 29.2;
  sBall.position.y = 10.0;
  sBall.position.z = 0;
  sBall.velocity.x = 26.0;
  sBall.velocity.y = 0;
  ServerCharacterSync.syncCharacterFromPacket(wallDmgSim, {
    id: "wall_dmg_speed_ball",
    x: 29.4,
    y: 10.0,
    z: 0,
    vx: -22.1,
    vy: 0,
    vz: 0,
    isGrounded: true,
    locomotionMode: "roll",
  });
  const hpAfterBoundaryBounce = sBall.healthModule!.getCurrentHp(sBall.properties);
  assert(
    hpAfterBoundaryBounce < initBallMaxHp - 1.0,
    `9E-2: Speed Ball took server-authoritative outer boundary damage (${initBallMaxHp.toFixed(1)} -> ${hpAfterBoundaryBounce.toFixed(1)})`
  );

  await wait(75);

  // 9E-3: Normal braking in open space near wall deals ZERO damage
  sBall.healthModule!.currentHpProp.set(initBallMaxHp, sBall.properties);
  sBall.lastCollisionTime = 0;
  sBall.knockbackUntilTime = 0;
  sBall.position.x = 22.0;
  sBall.position.y = 18.5;
  sBall.position.z = 0;
  sBall.velocity.x = 12.0;
  sBall.velocity.y = 0;
  ServerCharacterSync.syncCharacterFromPacket(wallDmgSim, {
    id: "wall_dmg_speed_ball",
    x: 22.18,
    y: 18.5,
    z: 0,
    vx: 11.0,
    vy: 0,
    vz: 0,
    isGrounded: true,
    locomotionMode: "roll",
  });
  assert(
    Math.abs(sBall.healthModule!.getCurrentHp(sBall.properties) - initBallMaxHp) < 0.001,
    "9E-3: Normal deceleration near wall dealt zero false wall damage"
  );

  // 9F. Priority Reliable Grapple Connect & Disconnect (Retransmitted Until Recipient ACKs)
  clientA.sendSwitchCharacter("keyboard", "prefab_player", { x: 5.0, y: 20.5, z: 0 });
  clientB.sendSwitchCharacter("keyboard", "prefab_grower_character", { x: 6.0, y: 20.5, z: 0 });
  await waitUntil(
    () => sCharA.prefabId === "prefab_player" && sCharB.prefabId === "prefab_grower_character",
    1500,
    "switch A to prefab_player & B to heavy prefab_grower_character for 9F grapple event test"
  );
  sCharA.releaseAllGrabs(sim.arena);
  sCharB.releaseAllGrabs(sim.arena);
  sim.syncGrappleTransitions();
  sim.pendingGrappleEvents.clear();
  sCharA.position.x = 5.0;
  sCharA.position.y = 20.5;
  sCharA.position.z = 0;
  sCharA.velocity.x = 0;
  sCharA.velocity.y = 0;
  sCharA.verticalVelocity = 0;
  sCharB.position.x = 6.0;
  sCharB.position.y = 20.5;
  sCharB.position.z = 0;
  sCharB.velocity.x = 0;
  sCharB.velocity.y = 0;
  sCharB.verticalVelocity = 0;

  const prevOnGrappleA = clientA.onGrappleStateEvents;
  const prevOnGrappleB = clientB.onGrappleStateEvents;
  let allowAckB = false;
  let trackDisconnect9F = false;
  const recvCountsA = new Map<string, number>();
  const recvCountsB = new Map<string, number>();
  let firstConnectEvB: any = null;
  let firstDisconnectEvB: any = null;

  clientA.onGrappleStateEvents = (events) => {
    for (const ev of events) {
      recvCountsA.set(ev.eventId, (recvCountsA.get(ev.eventId) ?? 0) + 1);
      clientA.acknowledgeGrappleEvent(ev.eventId);
    }
  };
  const seqBeforeConnect = sim.nextGrappleEventSeq;
  clientB.onGrappleStateEvents = (events) => {
    for (const ev of events) {
      recvCountsB.set(ev.eventId, (recvCountsB.get(ev.eventId) ?? 0) + 1);
      if (ev.action === "connect" && ev.seq > seqBeforeConnect && !firstConnectEvB) firstConnectEvB = ev;
      if (ev.action === "disconnect" && trackDisconnect9F && !firstDisconnectEvB) firstDisconnectEvB = ev;
      if (allowAckB) {
        clientB.acknowledgeGrappleEvent(ev.eventId);
      }
    }
  };

  // Trigger authoritative grapple connect on server
  assert(sCharA.grappleModule!.grapple(sCharA, sCharB), "9F: Server attached grapple from A to B");
  sim.syncGrappleTransitions();

  await waitUntil(() => firstConnectEvB !== null, 1500, "9F: Client B received priority grapple connect event");
  await waitUntil(
    () => (recvCountsB.get(firstConnectEvB.eventId) ?? 0) >= 2,
    1500,
    "9F: Server retransmitted unacknowledged grapple connect event to Client B"
  );
  assert(
    sim.pendingGrappleEvents.has(firstConnectEvB.eventId),
    "9F: Server retained connect event while Client B had not yet acknowledged"
  );
  await waitUntil(
    () => Boolean(sim.pendingGrappleEvents.get(firstConnectEvB.eventId)?.acks.has(clientA.clientId!)),
    1500,
    "9F: Server recorded Client A acknowledgment for grapple connect event"
  );
  allowAckB = true;
  clientB.acknowledgeGrappleEvent(firstConnectEvB.eventId);
  await waitUntil(
    () => !sim.pendingGrappleEvents.has(firstConnectEvB.eventId),
    1500,
    "9F: Server cleared grapple connect event after all recipients acknowledged"
  );

  // Trigger authoritative grapple disconnect on server while Client B again withholds ACK initially
  allowAckB = false;
  firstDisconnectEvB = null;
  trackDisconnect9F = true;
  assert(sCharA.grappledTarget === sCharB, "9F: Grapple stayed attached prior to explicit disconnect");
  GrappleCapability.releaseGrapple(sCharA);
  sim.syncGrappleTransitions();

  await waitUntil(() => firstDisconnectEvB !== null, 1500, "9F: Client B received priority grapple disconnect event");
  await waitUntil(
    () => (recvCountsB.get(firstDisconnectEvB.eventId) ?? 0) >= 2,
    1500,
    "9F: Server retransmitted unacknowledged grapple disconnect event to Client B"
  );
  assert(
    sim.pendingGrappleEvents.has(firstDisconnectEvB.eventId),
    "9F: Server retained disconnect event while Client B had not yet acknowledged"
  );
  allowAckB = true;
  clientB.acknowledgeGrappleEvent(firstDisconnectEvB.eventId);
  await waitUntil(
    () => !sim.pendingGrappleEvents.has(firstDisconnectEvB.eventId),
    1500,
    "9F: Server cleared grapple disconnect event after all recipients acknowledged"
  );

  // Client -> Server reliable grapple_release priority action receives immediate ACK
  clientA.queueReliableAction({
    actionId: `test-grapple-release-${Date.now()}`,
    type: "grapple_release" as any,
    tick: sim.currentTick,
    timestamp: performance.now(),
    playerId: clientA.clientId!,
    targetObjectId: clientB.clientId!,
  });
  await waitUntil(
    () => clientA.unacknowledgedActions.size === 0,
    1500,
    "9F: Client A received immediate priority reliable_action_ack for grapple_release"
  );

  clientA.onGrappleStateEvents = prevOnGrappleA;
  clientB.onGrappleStateEvents = prevOnGrappleB;

  // 9G. Local Mode Collision Damage & Online -> Local Mode Switch
  const prevWindow = (globalThis as any).window;
  (globalThis as any).window = { addEventListener: () => {} };
  try {
    const localArena = new Arena(30, 30, 1.0);
    localArena.tileGrid[18][24] = 1;
    localArena.rebuildWalls();

    const localBall = prefabManager.get("prefab_speed_ball")!.instantiate({ x: 23.25, y: 18.5, z: 0 }, localArena) as Character;
    const localCrate = new GameObject({
      id: "local_dmg_crate",
      name: "Crate",
      position: { x: 10.0, y: 10.0, z: 0 },
      colliderRadius: 0.4,
      mass: 2.0,
      healthModule: new HealthModule({ maxHp: 100, currentHp: 100 }),
      damageSolverModule: new DamageSolverModule({ damageThresholdHp: 0, impactSusceptibility: 1.0, selfImpactWeight: 1.0 }),
    });
    const thrownLocalRock = new GameObject({
      id: "local_dmg_rock",
      name: "Thrown Rock",
      position: { x: 9.25, y: 10.0, z: 0 },
      velocity: { x: 28.0, y: 0 },
      colliderRadius: 0.35,
      mass: 2.0,
    });
    thrownLocalRock.isInFlight = true;

    const mockLocalPlayers = new Map<string, any>([
      ["keyboard", { id: "keyboard", playerNumber: 1, color: "#38bdf8", name: "LocalBall", character: localBall }],
    ]);
    const mockLocalLoop: any = {
      activeMode: "local",
      arena: localArena,
      allCharacters: [localBall],
      objects: [localCrate, thrownLocalRock],
      players: mockLocalPlayers,
      primaryCharacter: localBall,
      interpolator: { clearEntity: () => {} },
      playerManager: {
        isOnlineMode: false,
        players: mockLocalPlayers,
        baseCharacter: localBall,
      },
    };
    const dummyClient = new OnlineRoomClient("LocalUser");
    dummyClient.connect = () => {};
    dummyClient.disconnect = () => {};
    const localDom: any = {};
    const localSession = new OnlineSessionManager(dummyClient, localDom);
    localSession.setGameLoop(mockLocalLoop, localBall);

    // Simulate joining & changing prefab in Local Mode
    mockLocalLoop.playerManager.onPlayerJoined?.({
      id: "keyboard",
      playerNumber: 1,
      color: "#38bdf8",
      name: "LocalBall",
      character: localBall,
    });
    mockLocalLoop.playerManager.onPlayerPrefabChanged?.(
      { id: "keyboard", playerNumber: 1, color: "#38bdf8", name: "LocalBall", character: localBall },
      "prefab_speed_ball"
    );

    assert(
      (localBall as any)._isInOnlineMode === false && localBall.healthModule!.isServerAuthoritativeOnly === false,
      "9G-1: Joining and switching prefab in Local Mode kept _isInOnlineMode=false & isServerAuthoritativeOnly=false"
    );

    const ballInitHp = localBall.healthModule!.getMaxHp(localBall.properties);
    localBall.healthModule!.currentHpProp.set(ballInitHp, localBall.properties);
    localBall.velocity.x = 26.0;
    localBall.velocity.y = 0;
    localBall.updatePosition(1 / 60, localArena);
    assert(
      localBall.healthModule!.getCurrentHp(localBall.properties) < ballInitHp - 1.0,
      `9G-2: Local Mode Speed Ball took real wall collision damage (${ballInitHp.toFixed(1)} -> ${localBall.healthModule!.getCurrentHp(localBall.properties).toFixed(1)})`
    );

    CollisionResolver.resolveEntityCollisions([localCrate, thrownLocalRock], localArena, 1 / 60, null, "dynamic");
    assert(
      localCrate.healthModule!.getCurrentHp(localCrate.properties) < 99.0,
      `9G-3: Local Mode object took real collision damage (100.0 -> ${localCrate.healthModule!.getCurrentHp(localCrate.properties).toFixed(1)})`
    );

    // Verify Online -> Local transition unlocks HP authority cleanly
    mockLocalLoop.activeMode = "online";
    localSession.connect();
    assert(
      localBall.healthModule!.isServerAuthoritativeOnly === true && localCrate.healthModule!.isServerAuthoritativeOnly === true,
      "9G-4: Switching to Online Mode locked entities to server-only HP authority"
    );
    localSession.disconnect();
    mockLocalLoop.activeMode = "local";
    assert(
      localBall.healthModule!.isServerAuthoritativeOnly === false && localCrate.healthModule!.isServerAuthoritativeOnly === false,
      "9G-5: Switching back to Local Mode unlocked entity HP for local collision damage"
    );
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as any).window;
    } else {
      (globalThis as any).window = prevWindow;
    }
  }

  // Clean shutdown
  // 9H. Bird Hovering Steady Energy Depletion (Zero Wave Spike + Wave Telemetry Sync + Latency-Aware Reconciliation)
  {
    const hoverArena = new Arena(30, 30, 1.0);
    const dtHover = 1 / 60;

    // 1. Local Bird hover: steady 19.50 J/tick and no t=0 stability wave spike
    const localHoverBird = prefabManager.get("prefab_flyer_character")!.instantiate({ x: 10, y: 10, z: 2.5 }, hoverArena) as Character;
    localHoverBird.position.z = 2.5;
    let prevLocalE = localHoverBird.energyPool!.getCurrentEnergy(localHoverBird.properties);
    let minLocalDrain = Infinity;
    let maxLocalDrain = -Infinity;
    let maxAbsWaveVz = 0;

    for (let t = 0; t < 300; t++) {
      localHoverBird.updateCharacter(dtHover, { x: 0, y: 0 }, false, null, hoverArena, false, [localHoverBird]);
      const waveVzAbs = Math.abs(localHoverBird.flightModule!.appliedWaveVz);
      if (waveVzAbs > maxAbsWaveVz) maxAbsWaveVz = waveVzAbs;
      const curE = localHoverBird.energyPool!.getCurrentEnergy(localHoverBird.properties);
      const drain = prevLocalE - curE;
      if (drain < minLocalDrain) minLocalDrain = drain;
      if (drain > maxLocalDrain) maxLocalDrain = drain;
      prevLocalE = curE;
    }
    assert(
      maxAbsWaveVz < 0.5,
      `9H-1: Local Bird stability wave had no initial impulse spike (max|waveVz|=${maxAbsWaveVz.toFixed(3)})`
    );
    assert(
      minLocalDrain >= 19.45 && maxLocalDrain <= 19.55,
      `9H-2: Local Bird hover energy drain stayed constant (min=${minLocalDrain.toFixed(4)}, max=${maxLocalDrain.toFixed(4)} J/tick)`
    );

    // 2. Online Bird hover with ~180ms RTT snapshot delay: no freeze or backward snap
    const hoverSim = new ServerGameSimulation({ arenaWidth: 30, arenaHeight: 30, wallHeight: 1.0 });
    const sHoverBird = prefabManager.get("prefab_flyer_character")!.instantiate({ x: 10, y: 10, z: 2.5 }, hoverSim.arena) as Character;
    sHoverBird.id = "hover-bird-srv";
    sHoverBird.playerId = "hover-bird";
    sHoverBird.position.z = 2.5;
    (sHoverBird as any).isServerEntity = true;
    hoverSim.characters.set("hover-bird", sHoverBird);

    const cHoverBird = prefabManager.get("prefab_flyer_character")!.instantiate({ x: 10, y: 10, z: 2.5 }, hoverSim.arena) as Character;
    cHoverBird.id = "hover-bird-cli";
    cHoverBird.playerId = "hover-bird";
    cHoverBird.serverCharId = "hover-bird";
    cHoverBird.position.z = 2.5;

    const hoverLoop: any = {
      arena: hoverSim.arena,
      players: new Map([["keyboard", { id: "keyboard", playerNumber: 1, color: "#a855f7", name: "Bird", character: cHoverBird }]]),
      primaryCharacter: cHoverBird,
    };
    const hoverNetClient: any = {
      clientId: "hover-bird",
      assignedColor: "#a855f7",
      pingMs: 180,
    };

    const delayedServerEnergy: number[] = [];
    const delayedServerStamina: number[] = [];
    let prevServerE = sHoverBird.energyPool!.getCurrentEnergy(sHoverBird.properties);
    let prevClientE = cHoverBird.energyPool!.getCurrentEnergy(cHoverBird.properties);
    let minServerDrain = Infinity;
    let maxServerDrain = -Infinity;
    let minClientDrain = Infinity;
    let freezeOrReversalTicks = 0;

    for (let t = 0; t < 300; t++) {
      cHoverBird.updateCharacter(dtHover, { x: 0, y: 0 }, false, null, hoverSim.arena, false, [cHoverBird]);

      ServerCharacterSync.syncCharacterFromPacket(hoverSim, {
        id: "hover-bird",
        x: cHoverBird.position.x,
        y: cHoverBird.position.y,
        z: cHoverBird.position.z,
        vx: cHoverBird.velocity.x,
        vy: cHoverBird.velocity.y,
        vz: cHoverBird.verticalVelocity,
        surfaceZ: cHoverBird.supportingSurfaceHeight ?? 0,
        isGrounded: false,
        isActivelyFlying: cHoverBird.flightModule!.isActivelyFlying,
        flightEnabled: cHoverBird.flightModule!.enabled,
        flightWaveVz: cHoverBird.flightModule!.appliedWaveVz,
        flightWaveOffsetZ: cHoverBird.flightModule!.appliedWaveOffsetZ,
      });

      hoverSim.step(dtHover);

      const sE = sHoverBird.energyPool!.getCurrentEnergy(sHoverBird.properties);
      const sStam = sHoverBird.energyPool!.getCurrentStamina(sHoverBird.properties);
      const sDrain = prevServerE - sE;
      if (t >= 1) {
        if (sDrain < minServerDrain) minServerDrain = sDrain;
        if (sDrain > maxServerDrain) maxServerDrain = sDrain;
      }
      prevServerE = sE;

      delayedServerEnergy.push(sE);
      delayedServerStamina.push(sStam);

      // Apply server telemetry from 11 ticks ago (~183ms RTT lag) every 3 ticks (20Hz snapshot rate)
      if (delayedServerEnergy.length > 11 && t % 3 === 0) {
        const idx = delayedServerEnergy.length - 12;
        LocalPlayerNetReconciler.reconcileLocalCharacterStats(hoverLoop, hoverNetClient, {
          id: "hover-bird",
          x: sHoverBird.position.x,
          y: sHoverBird.position.y,
          z: sHoverBird.position.z,
          vx: sHoverBird.velocity.x,
          vy: sHoverBird.velocity.y,
          currentEnergyJoules: delayedServerEnergy[idx],
          currentStaminaSeconds: delayedServerStamina[idx],
          isExhausted: false,
        });
      }

      const cE = cHoverBird.energyPool!.getCurrentEnergy(cHoverBird.properties);
      const cDrain = prevClientE - cE;
      if (t >= 1) {
        if (cDrain < minClientDrain) minClientDrain = cDrain;
        if (cDrain < 15.0) {
          freezeOrReversalTicks++;
        }
      }
      prevClientE = cE;
    }

    assert(
      minServerDrain >= 19.25 && maxServerDrain <= 19.75,
      `9H-3: Server Bird hover energy drain matched steady hover rate (min=${minServerDrain.toFixed(4)}, max=${maxServerDrain.toFixed(4)} J/tick)`
    );
    assert(
      freezeOrReversalTicks === 0 && minClientDrain >= 15.0,
      `9H-4: Client Bird hover energy depleted smoothly every tick under 180ms RTT with zero freezes/reversals (freezeTicks=${freezeOrReversalTicks}, minClientDrain=${minClientDrain.toFixed(4)} J/tick)`
    );
  }

  // 9I. No Character Reappears After Death Until Player Selects Next Character
  {
    // Prepare clean online state for Client A and Client B on live WebSocket server
    sCharA.releaseAllGrabs(sim.arena);
    sCharB.releaseAllGrabs(sim.arena);
    clientA.sendSwitchCharacter("keyboard", "prefab_player", { x: 11.0, y: 11.0, z: 0 });
    clientB.sendSwitchCharacter("keyboard", "prefab_player", { x: 14.0, y: 14.0, z: 0 });
    await waitUntil(
      () => !sCharA.isDying && !sCharB.isDying && sCharA.prefabId === "prefab_player" && sCharB.prefabId === "prefab_player",
      1500,
      "9I: switch both server players to Laser Goat"
    );
    sCharA.position.x = 11.0;
    sCharA.position.y = 11.0;
    sCharA.position.z = 0;

    // Kill sCharA authoritatively on the server
    sCharA.healthModule!.takeDamage(9999, sCharA.properties, {
      id: "test_kill",
      name: "💥",
      type: "instant",
      amount: 9999,
      color: "#ef4444",
      isHeal: false,
      fromServer: true,
    });

    // Advance server while streaming stale alive telemetry from Client A
    for (let t = 0; t < 25; t++) {
      sim.step(1 / 60);
      ServerCharacterSync.syncCharacterFromPacket(sim, {
        id: clientA.clientId!,
        x: 11.0 + t * 0.1,
        y: 11.0,
        z: 0,
        vx: 5,
        vy: 0,
        isDying: false,
      });
    }

    assert(
      sCharA.isDying === true && (sCharA as any).isAwaitingCharacterSelect === true,
      "9I-1: Dead server player stayed in isDying & isAwaitingCharacterSelect without auto-respawning"
    );
    assert(
      sCharA.healthModule!.getCurrentHp(sCharA.properties) <= 0.001,
      "9I-1b: Dead server player stayed at 0 HP even while stale telemetry arrived"
    );

    // Wait for Client B snapshot reporting Client A as isDying=true
    await waitUntil(
      () => Boolean(latestSnapB?.characters?.find((gc) => gc.id === clientA.clientId)?.isDying),
      1500,
      "9I-2: Client B received isDying=true snapshot for dead Client A"
    );
    const snapAOnB = latestSnapB!.characters!.find((gc) => gc.id === clientA.clientId)!;

    // Verify Client B RemotePlayerNetReconciler & processDeathRespawnEvents keep remote A hidden/dying (no respawn!)
    const testArenaB = new Arena(30, 30, 1.0);
    const bInputMgr: any = {
      isKeyboardActive: true,
      gamepadSlots: new Map(),
      devPanel: null,
      canLockAim: null,
      pollGamepadSlots: () => {},
    };
    const pmB = new PlayerManager({ arena: testArenaB, inputManager: bInputMgr });
    const clearedEntitiesB: string[] = [];
    const loopB: any = {
      arena: testArenaB,
      playerManager: pmB,
      players: pmB.players,
      allCharacters: pmB.allCharacters,
      objects: [],
      interpolator: { clearEntity: (id: string) => clearedEntitiesB.push(id) },
      historyBuffer: { clear: () => {} },
    };
    RemotePlayerNetReconciler.syncRemoteCharacterState(loopB, snapAOnB);
    loopB.allCharacters = pmB.allCharacters;
    const remAOnB = pmB.remotePlayers.get(clientA.clientId!)!;
    assert(remAOnB && remAOnB.isDying === true, "9I-3: Client B remote character for A is marked isDying=true");

    LocalPlayerNetReconciler.processDeathRespawnEvents(loopB, clientB, new Set<string>(), [
      {
        eventId: `test-remote-death-9i-${Date.now()}`,
        targetEntityId: clientA.clientId!,
        tick: sim.currentTick,
        respawnX: 22.5,
        respawnY: 22.5,
        respawnZ: 0,
        maxHp: 115,
      },
    ]);
    assert(
      remAOnB.isDying === true && Math.hypot(remAOnB.position.x - 11.0, remAOnB.position.y - 11.0) < 0.5,
      "9I-4: Client B processDeathRespawnEvents did NOT respawn dead remote Client A"
    );

    // Verify dead character is ignored by collisions, bullets, laser, melee, and damage aura
    const probeArena = new Arena(30, 30, 1.0);
    const deadLocal = prefabManager.get("prefab_player")!.instantiate({ x: 10.0, y: 10.0, z: 0 }, probeArena) as Character;
    deadLocal.id = "dead_local_9i";
    deadLocal.playerId = "dead_local_9i";
    deadLocal.dieAndRespawn(probeArena);
    assert(
      deadLocal.isDying === true && (deadLocal as any).isAwaitingCharacterSelect === true,
      "9I-5: Local player death stayed in isDying=true & isAwaitingCharacterSelect=true without reappearing"
    );

    // CollisionResolver skips dead character
    const ramBall = new GameObject({
      id: "ram_ball_9i",
      name: "Ram",
      position: { x: 10.1, y: 10.0, z: 0 },
      velocity: { x: -20, y: 0 },
      mass: 2.0,
      colliderRadius: 0.4,
    });
    const deadBeforeX = deadLocal.position.x;
    const ramBeforeVx = ramBall.velocity.x;
    CollisionResolver.resolveEntityCollisions([deadLocal, ramBall], probeArena, 1 / 60, null, "dynamic");
    assert(
      deadLocal.position.x === deadBeforeX && ramBall.velocity.x === ramBeforeVx,
      "9I-6: CollisionResolver completely skipped dead player character"
    );

    // BulletManager, Laser, Melee, DamageAura skip dead character
    const testBm = new BulletManager();
    testBm.spawnReplicatedBullet(
      {
        bulletId: "b_dead_9i",
        tick: 1,
        shooterId: "other_shooter",
        x: 9.8,
        y: 10.0,
        z: 0.4,
        vx: 30,
        vy: 0,
        vz: 0,
        damage: 25,
        bulletMass: 0.05,
        bulletSpeed: 30,
        color: "#38bdf8",
      },
      false
    );
    testBm.update(1 / 60, probeArena, [deadLocal], []);
    assert(testBm.bullets.length === 1, "9I-7: BulletManager passed cleanly through dead character without hitting it");

    const laserHitsOnDead = deadLocal.laserModule!.findIntersectingEntities(
      { x: 8, y: 10, z: 0.5 },
      { x: 12, y: 10, z: 0.5 },
      0.5,
      [deadLocal]
    );
    assert(laserHitsOnDead.length === 0, "9I-8: LaserModule skipped dead character during ray intersection");

    const attackerLocal = prefabManager.get("prefab_player")!.instantiate({ x: 9.5, y: 10.0, z: 0 }, probeArena) as Character;
    attackerLocal.meleeModule!.lastPunchTime = 0;
    const meleeHitDead = attackerLocal.meleeModule!.executePunch(attackerLocal, 1, 0, [deadLocal], probeArena, 10000);
    assert(
      !meleeHitDead || meleeHitDead.hitTargets.length === 0,
      "9I-9: MeleeModule skipped dead character"
    );

    const auraHolder = new GameObject({
      id: "aura_holder_9i",
      position: { x: 10.0, y: 10.0, z: 0 },
      damageAuraModule: new DamageAuraModule({ damageRadius: 3.0, damageRate: 100, enabled: true }),
    });
    deadLocal.healthModule!.lastDamageTime = 0;
    auraHolder.damageAuraModule!.update(1 / 60, auraHolder, [deadLocal]);
    assert(
      deadLocal.healthModule!.lastDamageTime === 0,
      "9I-10: DamageAuraModule skipped dead character"
    );

    // Dummy still auto-respawns immediately on death
    const dummyAuto = new Character({
      id: "dummy_9i",
      name: "Dummy 9I",
      x: 15,
      y: 15,
      controllerType: "none",
      role: "dummy",
    });
    dummyAuto.dieAndRespawn(probeArena, { x: 22.5, y: 22.5, z: 0 });
    assert(
      dummyAuto.isDying === false && dummyAuto.position.x === 22.5 && dummyAuto.position.y === 22.5,
      "9I-11: Dummy character still auto-respawns immediately"
    );

    // Choosing next character via switch_character clears isDying and spawns newly selected prefab on server & remote client
    clientA.sendSwitchCharacter("keyboard", "prefab_speed_ball", { x: 22.5, y: 7.5, z: 0 });
    await waitUntil(
      () => !sCharA.isDying && sCharA.prefabId === "prefab_speed_ball" && Math.hypot(sCharA.position.x - 22.5, sCharA.position.y - 7.5) < 0.25,
      1500,
      "9I-12: Server respawned Client A ONLY after switch_character selection"
    );
    await waitUntil(
      () => {
        const gc = latestSnapB?.characters?.find((c) => c.id === clientA.clientId);
        return Boolean(gc && gc.isDying === false && gc.prefabId === "prefab_speed_ball");
      },
      1500,
      "9I-13: Client B snapshot updated with Client A respawned prefab_speed_ball"
    );
    const snapAliveAOnB = latestSnapB!.characters!.find((gc) => gc.id === clientA.clientId)!;
    RemotePlayerNetReconciler.syncRemoteCharacterState(loopB, snapAliveAOnB);
    assert(
      remAOnB.isDying === false &&
        remAOnB.prefabId === "prefab_speed_ball" &&
        Math.hypot(remAOnB.position.x - 22.5, remAOnB.position.y - 7.5) < 0.5,
      `9I-14: Client B remote character for A respawned cleanly at chosen spawn (${remAOnB.position.x.toFixed(2)}, ${remAOnB.position.y.toFixed(2)})`
    );
  }

  // 9J. Player Name Tags Never Show Creature Archetype Names (Always "Player 1", "Player 2", etc.)
  {
    const arena9j = new Arena(30, 30, 1.0);
    const mockInput9j: any = {
      isKeyboardActive: false,
      hasGameViewFocus: false,
      isKeyboardSuspended: false,
      gamepadSlots: new Map(),
      devPanel: null,
      canLockAim: null,
      updateCanvasCursorClass: () => {},
      pollGamepadSlots: () => {},
    };
    const pm9j = new PlayerManager({ arena: arena9j, inputManager: mockInput9j });
    const spawnedGoat = pm9j.spawnPlayerWithPrefab("keyboard", "prefab_player", 1);
    assert(
      spawnedGoat.name === "Player 1" && spawnedGoat.hasCustomName === false,
      `9J-1: spawnPlayerWithPrefab kept player name as "Player 1" instead of "Laser Goat" (got "${spawnedGoat.name}")`
    );

    const spawnedFlyer = pm9j.spawnPlayerWithPrefab("gamepad-0", "prefab_flyer_character", 2);
    assert(
      spawnedFlyer.name === "Player 2" && spawnedFlyer.hasCustomName === false,
      `9J-2: Second player spawn with Telepath Hummingbird kept name as "Player 2" (got "${spawnedFlyer.name}")`
    );

    // Server ignores creature archetype names sent inside player_input packets
    const initialNameA = sCharA.name;
    for (const archName of ["Laser Goat", "Speed Ball", "Bulker", "Telepath Hummingbird"]) {
      clientA.sendPlayerInput(
        {
          playerId: clientA.clientId!,
          playerName: archName,
          tick: sim.currentTick + 1,
          moveX: 0,
          moveY: 0,
          isSprinting: false,
          isJumpHeld: false,
          isAiming: false,
        },
        {
          id: clientA.clientId!,
          name: archName,
          position: { x: sCharA.position.x, y: sCharA.position.y, z: sCharA.position.z },
          velocity: { x: 0, y: 0 },
        }
      );
    }
    await wait(80);
    assert(
      !/Laser Goat|Speed Ball|Bulker|Telepath Hummingbird/i.test(sCharA.name) && sCharA.name === initialNameA,
      `9J-3: Server ignored creature archetype names in player_input (sCharA.name="${sCharA.name}")`
    );

    // HudOverlayPass.drawCharacterNameTag always renders "Player 1" / "Player 2" even on remote clients
    const renderedLabels: string[] = [];
    const mockCtx: any = {
      save: () => {},
      restore: () => {},
      beginPath: () => {},
      roundRect: () => {},
      fill: () => {},
      stroke: () => {},
      measureText: (txt: string) => ({ width: txt.length * 7 }),
      fillText: (txt: string) => renderedLabels.push(txt),
      font: "",
      textAlign: "",
      textBaseline: "",
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
    };
    const fakeView: any = { verticalVisuals: "hover", visualAltitudeScale: 0.5 };
    const localProbe = new Character({ id: "p1_probe", playerId: "keyboard", playerNumber: 1, name: "Laser Goat" });
    localProbe.hasCustomName = true;
    localProbe.name = "Laser Goat";
    const remoteProbe = new Character({
      id: "p2_probe",
      playerId: "client_remote_2",
      playerNumber: 2,
      name: "Telepath Hummingbird",
      controllerType: "remote",
      role: "remote_player",
    });
    remoteProbe.hasCustomName = true;
    remoteProbe.name = "Telepath Hummingbird";

    HudOverlayPass.drawCharacterNameTag(mockCtx, localProbe, arena9j, 40, fakeView, () => 1, false);
    HudOverlayPass.drawCharacterNameTag(mockCtx, remoteProbe, arena9j, 40, fakeView, () => 1, true);
    assert(
      renderedLabels[0] === "Player 1 ☢️" && renderedLabels[1] === "Player 2 ☢️",
      `9J-4a: HudOverlayPass blocked archetype names into "Player 1 ☢️" and "Player 2 ☢️" (got [${renderedLabels.join(", ")}])`
    );

    localProbe.name = "TealFox";
    remoteProbe.name = "SkyAce";
    HudOverlayPass.drawCharacterNameTag(mockCtx, localProbe, arena9j, 40, fakeView, () => 1, false);
    HudOverlayPass.drawCharacterNameTag(mockCtx, remoteProbe, arena9j, 40, fakeView, () => 1, true);
    assert(
      renderedLabels[2] === "TealFox ☢️" && renderedLabels[3] === "SkyAce ☢️",
      `9J-4b: HudOverlayPass rendered entered custom usernames "TealFox ☢️" and "SkyAce ☢️" on local & remote name tags (got [${renderedLabels.slice(2).join(", ")}])`
    );
  }

  // 9K. Online Kills Leaderboard: Intuitive Kill Attribution (All Sources), Score Reset on Death, Disconnect Removal, Top-10 Cap
  {
    const reviveVictim = (victim: Character, x: number, y: number, prefabId = "prefab_player") => {
      roomManager.applyPrefabToServerCharacter(victim, prefabId);
      victim.position.x = x;
      victim.position.y = y;
      victim.position.z = 0;
      victim.velocity.x = 0;
      victim.velocity.y = 0;
      victim.verticalVelocity = 0;
      victim.healthModule?.reset(victim.properties);
    };

    // Reset both players into clean alive state
    reviveVictim(sCharA, 10.0, 10.0, "prefab_player");
    reviveVictim(sCharB, 12.0, 10.0, "prefab_player");
    sim.playerKills.set(sCharA.playerId, 0);
    sim.playerKills.set(sCharB.playerId, 0);

    // 1. Direct Laser Blast Kill (A kills B -> A: 1, B: 0)
    assert(sCharB.healthModule !== null, "9K-0: Victim has HealthModule");
    sCharB.healthModule!.takeDamage(200, sCharB.properties, {
      id: "laser_blast",
      name: "🔥",
      type: "continuous",
      rate: 100,
      color: "#06b6d4",
      attackerId: sCharA.playerId,
    });
    sim.step(1 / 60);
    assert(
      (sim.playerKills.get(sCharA.playerId) ?? 0) === 1 && (sim.playerKills.get(sCharB.playerId) ?? 0) === 0,
      `9K-1: Laser kill credited Player 1 (A=${sim.playerKills.get(sCharA.playerId)}, B=${sim.playerKills.get(sCharB.playerId)})`
    );

    // 2. Direct Bullet Kill via BulletManager (A shoots B -> A: 2, B: 0)
    reviveVictim(sCharB, 14.0, 10.0);
    sCharB.healthModule!.currentHpProp.set(10, sCharB.properties);
    sim.bulletManager.clear();
    sim.bulletManager.spawnReplicatedBullet(
      {
        bulletId: "test_bullet_9k",
        tick: sim.currentTick,
        x: 13.0,
        y: 10.0,
        z: 0.3,
        vx: 60,
        vy: 0,
        vz: 0,
        damage: 40,
        bulletMass: 0.05,
        bulletSpeed: 60,
        color: "#f59e0b",
        shooterId: sCharA.playerId,
      },
      false
    );
    sim.step(1 / 60);
    assert(
      (sim.playerKills.get(sCharA.playerId) ?? 0) === 2 && (sim.playerKills.get(sCharB.playerId) ?? 0) === 0,
      `9K-2: Bullet kill credited Player 1 (A=${sim.playerKills.get(sCharA.playerId)}, B=${sim.playerKills.get(sCharB.playerId)})`
    );

    // 3. Direct Melee Punch Kill (A punches B -> A: 3, B: 0)
    reviveVictim(sCharB, 10.8, 10.0);
    sCharA.position.x = 10.0;
    sCharA.position.y = 10.0;
    sCharA.position.z = 0;
    sCharA.facingAngle = 0;
    if (sCharA.energyPool) {
      sCharA.energyPool.reset(sCharA.properties);
    }
    if (sCharA.meleeModule) {
      sCharA.meleeModule.lastAttackTime = 0;
      sCharA.meleeModule.maxForceProp.set(600, sCharA.properties);
    }
    sCharB.healthModule!.currentHpProp.set(5, sCharB.properties);
    sCharA.melee(sim.arena, [sCharB], 1, 0);
    sim.step(1 / 60);
    assert(
      (sim.playerKills.get(sCharA.playerId) ?? 0) === 3 && (sim.playerKills.get(sCharB.playerId) ?? 0) === 0,
      `9K-3: Melee punch kill credited Player 1 (A=${sim.playerKills.get(sCharA.playerId)}, B=${sim.playerKills.get(sCharB.playerId)})`
    );

    // 4. Held / Thrown Damage Aura Object Kill (A's thrown aura orb kills B -> A: 4, B: 0)
    reviveVictim(sCharB, 16.0, 16.0);
    sCharB.healthModule!.currentHpProp.set(5, sCharB.properties);
    const { DamageAuraModule } = await import("../src/engine/DamageAuraModule.js");
    const auraOrb = new GameObject({
      id: "aura_orb_9k",
      name: "Toxic Orb",
      position: { x: 15.5, y: 16.0, z: 0.25 },
      velocity: { x: 6.0, y: 0 },
      mass: 0.4,
      colliderRadius: 0.25,
      damageAuraModule: new DamageAuraModule({ damageRadius: 2.0, damageRate: 600.0 }),
    });
    auraOrb.originalThrower = sCharA;
    auraOrb.lastThrower = sCharA;
    auraOrb.isInFlight = true;
    sim.objects.push(auraOrb);
    sim.step(1 / 60);
    assert(
      (sim.playerKills.get(sCharA.playerId) ?? 0) === 4 && (sim.playerKills.get(sCharB.playerId) ?? 0) === 0,
      `9K-4: Thrown Damage Aura object kill credited thrower Player 1 (A=${sim.playerKills.get(sCharA.playerId)})`
    );
    sim.objects = sim.objects.filter((o) => o !== auraOrb);

    // 5. Indirect Wall-Crash Kill from Grapple Shove (A shoves B toward arena west wall -> B crashes wall & dies -> A: 5)
    reviveVictim(sCharB, 0.8, 12.0);
    reviveVictim(sCharA, 1.8, 12.0);
    sCharB.healthModule!.currentHpProp.set(5, sCharB.properties);
    sCharA.grappledTarget = sCharB;
    (sCharB as any).grappledBy = sCharA;
    const { GrappleCapability } = await import("../src/character/capabilities/GrappleCapability.js");
    const shoved = GrappleCapability.executeShove(sCharA, Math.PI, 1.0);
    assert(shoved === true, "9K-5a: Grapple shove launched victim toward wall");
    sCharB.velocity.x = -35;
    sCharB.velocity.y = 0;
    for (let t = 0; t < 15 && !sCharB.isDying; t++) {
      sim.step(1 / 60);
    }
    assert(
      sCharB.isDying && (sim.playerKills.get(sCharA.playerId) ?? 0) === 5,
      `9K-5b: Shove-into-wall environmental kill credited Player 1 (isDying=${sCharB.isDying}, A=${sim.playerKills.get(sCharA.playerId)})`
    );

    // 6. Thrown Rock Collision Kill (Rock thrown by A hits B in open clearing -> A: 6)
    reviveVictim(sCharB, 15.0, 7.0);
    sCharB.healthModule!.currentHpProp.set(5, sCharB.properties);
    const deathRock = new GameObject({
      id: "rock_9k",
      name: "Heavy Rock",
      position: { x: 13.8, y: 7.0, z: 0.25 },
      velocity: { x: 30, y: 0 },
      mass: 2.0,
      colliderRadius: 0.3,
    });
    deathRock.originalThrower = sCharA;
    deathRock.lastThrower = sCharA;
    deathRock.isInFlight = true;
    sim.objects.push(deathRock);
    for (let t = 0; t < 10 && !sCharB.isDying; t++) {
      sim.step(1 / 60);
    }
    assert(
      sCharB.isDying && (sim.playerKills.get(sCharA.playerId) ?? 0) === 6,
      `9K-6: Thrown rock kill credited Player 1 (isDying=${sCharB.isDying}, A=${sim.playerKills.get(sCharA.playerId)})`
    );
    sim.objects = sim.objects.filter((o) => o !== deathRock);

    // 7. Speed Ball High-Speed Ramming Kill (A in Speed Ball slams B -> A: 7)
    reviveVictim(sCharA, 14.0, 18.0, "prefab_speed_ball");
    reviveVictim(sCharB, 14.9, 18.0, "prefab_player");
    sCharB.healthModule!.currentHpProp.set(5, sCharB.properties);
    if (sCharA.damageSolverModule) sCharA.damageSolverModule.selfImpactWeightProp.set(1.0, sCharA.properties);
    sCharA.velocity.x = 35;
    sCharA.velocity.y = 0;
    sCharA.applyKnockbackWindow(400);
    for (let t = 0; t < 8 && !sCharB.isDying; t++) {
      sim.step(1 / 60);
    }
    assert(
      sCharB.isDying && (sim.playerKills.get(sCharA.playerId) ?? 0) === 7,
      `9K-7: High-speed ramming kill credited Player 1 (isDying=${sCharB.isDying}, A=${sim.playerKills.get(sCharA.playerId)})`
    );

    // 8. Victim kills Killer -> Killer's score resets to 0! Victim gets +1!
    reviveVictim(sCharB, 20.0, 20.0, "prefab_player");
    reviveVictim(sCharA, 22.0, 20.0, "prefab_player");
    sCharA.healthModule!.currentHpProp.set(5, sCharA.properties);
    sCharA.healthModule!.takeDamage(50, sCharA.properties, {
      id: "laser_blast",
      name: "🔥",
      type: "continuous",
      rate: 50,
      color: "#06b6d4",
      attackerId: sCharB.playerId,
    });
    sim.step(1 / 60);
    assert(
      sCharA.isDying &&
        (sim.playerKills.get(sCharA.playerId) ?? -1) === 0 &&
        (sim.playerKills.get(sCharB.playerId) ?? -1) === 1,
      `9K-8: Score reset on death & killer credited (A=${sim.playerKills.get(sCharA.playerId)}, B=${sim.playerKills.get(sCharB.playerId)})`
    );

    // 9. Self-kill resets victim's score to 0 and awards NO kill to anyone
    reviveVictim(sCharA, 20.0, 20.0, "prefab_player");
    reviveVictim(sCharB, 0.8, 15.0, "prefab_player");
    sCharB.healthModule!.currentHpProp.set(5, sCharB.properties);
    if (sCharB.damageSolverModule) sCharB.damageSolverModule.selfImpactWeightProp.set(1.0, sCharB.properties);
    sCharB.velocity.x = -30;
    for (let t = 0; t < 15 && !sCharB.isDying; t++) {
      sim.step(1 / 60);
    }
    assert(
      sCharB.isDying &&
        (sim.playerKills.get(sCharB.playerId) ?? -1) === 0 &&
        (sim.playerKills.get(sCharA.playerId) ?? -1) === 0,
      `9K-9: Self-crash reset B to 0 without crediting A (A=${sim.playerKills.get(sCharA.playerId)}, B=${sim.playerKills.get(sCharB.playerId)})`
    );

    // 10. Disconnect Removal & Live WebSocket Leaderboard Snapshot Sync
    reviveVictim(sCharB, 14.0, 14.0, "prefab_player");
    sCharB.healthModule!.takeDamage(500, sCharB.properties, {
      id: "laser_blast",
      name: "🔥",
      type: "continuous",
      rate: 100,
      attackerId: sCharA.playerId,
    });
    sim.step(1 / 60);

    const clientC = new OnlineRoomClient("Player C Handle");
    await new Promise<void>((resolve, reject) => {
      const to = setTimeout(() => reject(new Error("9K-10: clientC join timeout")), 3000);
      clientC.onJoined = () => {
        clearTimeout(to);
        resolve();
      };
      clientC.connect(wsUrl);
    });
    await wait(80);
    await waitUntil(
      () => {
        const lb = latestSnapA?.leaderboard;
        return Boolean(
          lb &&
            lb.some((e) => e.id === clientA.clientId && e.kills === 1 && e.rank === 1) &&
            lb.some((e) => e.id === clientC.clientId) &&
            !lb.some((e) => e.id === "dummy-1")
        );
      },
      1500,
      "9K-10: Client A received authoritative leaderboard with rank 1 (1 kill), Player C present, and dummy excluded"
    );

    const clientCId = clientC.clientId!;
    clientC.disconnect();
    await waitUntil(
      () => Boolean(latestSnapA?.leaderboard && !latestSnapA.leaderboard.some((e) => e.id === clientCId)),
      2000,
      "9K-11: Disconnecting clientC immediately removed Player C from broadcast leaderboard"
    );

    // 11. Top-10 Cap & Deterministic Sorting on >10 Players
    const { ServerGameSimulation } = await import("../src/server/ServerGameSimulation.js");
    const capSim = new ServerGameSimulation({ arenaWidth: 30, arenaHeight: 30, wallHeight: 1.0 });
    for (let i = 1; i <= 12; i++) {
      const id = `c_top_${i}`;
      const ch = new Character({
        id,
        playerId: id,
        playerNumber: i,
        name: "Laser Goat",
        x: 5 + (i % 6),
        y: 5 + Math.floor(i / 6),
      });
      // Ensure prototype player names are never leaked as creature archetype names even if mutated
      ch.hasCustomName = false;
      capSim.characters.set(id, ch);
      capSim.registerPlayerForLeaderboard(id);
      // Player 12 has 12 kills, Player 11 has 11 kills, ..., Player 1 has 1 kill
      capSim.playerKills.set(id, i);
    }
    const dummyCap = new Character({
      id: "dummy-1",
      playerId: "dummy-1",
      role: "dummy",
      controllerType: "none",
      x: 10,
      y: 10,
    });
    capSim.characters.set("dummy-1", dummyCap);

    const top10 = capSim.getLeaderboard(10);
    const topSnap = capSim.getGhostSnapshot(0);
    assert(
      top10.length === 10 && topSnap.leaderboard?.length === 10,
      `9K-12: Leaderboard strictly capped at top 10 entries (got ${top10.length} / snap=${topSnap.leaderboard?.length})`
    );
    assert(
      top10[0].id === "c_top_12" &&
        top10[0].kills === 12 &&
        top10[0].rank === 1 &&
        top10[0].name === "Player 12" &&
        top10[9].id === "c_top_3" &&
        top10[9].kills === 3 &&
        top10[9].rank === 10 &&
        top10.every((e) => e.id !== "dummy-1" && /^Player \d+$/.test(e.name)),
      `9K-13: Leaderboard sorted descending with rank 1..10, excludes dummy, and uses Player N names (first=${JSON.stringify(top10[0])}, last=${JSON.stringify(top10[9])})`
    );
  }

  // 9L. End-to-End Priority Grapple Connect & Break (All Clients + Late Joiner + Stale Snapshot Lockout)
  {
    const { ClientActionDispatcher } = await import("../src/network/ClientActionDispatcher.js");
    const { GrappleCapability } = await import("../src/character/capabilities/GrappleCapability.js");
    const { shouldDeferSnapshotGrapple } = await import("../src/network/GrappleSyncGuard.js");

    roomManager.applyPrefabToServerCharacter(sCharA, "prefab_player");
    roomManager.applyPrefabToServerCharacter(sCharB, "prefab_grower_character");
    sCharA.releaseAllGrabs(sim.arena);
    sCharB.releaseAllGrabs(sim.arena);
    sCharA.position.x = 15.0;
    sCharA.position.y = 7.0;
    sCharA.position.z = 0;
    sCharA.velocity.x = 0;
    sCharA.velocity.y = 0;
    sCharB.position.x = 15.9;
    sCharB.position.y = 7.0;
    sCharB.position.z = 0;
    sCharB.velocity.x = 0;
    sCharB.velocity.y = 0;
    sim.syncGrappleTransitions();
    sim.pendingGrappleEvents.clear();

    const clientC = new OnlineRoomClient("Observer C");
    await new Promise<void>((resolve, reject) => {
      const to = setTimeout(() => reject(new Error("9L: clientC join timeout")), 3000);
      clientC.onJoined = () => {
        clearTimeout(to);
        resolve();
      };
      clientC.connect(wsUrl);
    });
    await wait(60);

    const prevOnGrappleA9L = clientA.onGrappleStateEvents;
    const prevOnGrappleB9L = clientB.onGrappleStateEvents;
    let allowAckC = false;
    const recvC = new Map<string, number>();
    let connectEvA: any = null;
    let connectEvB: any = null;
    let connectEvC: any = null;
    let disconnectEvA: any = null;
    let disconnectEvB: any = null;
    let disconnectEvC: any = null;
    const seqStart9L = sim.nextGrappleEventSeq;

    clientA.onGrappleStateEvents = (events) => {
      for (const ev of events) {
        if (ev.seq <= seqStart9L) continue;
        if (ev.action === "connect" && !connectEvA) connectEvA = ev;
        if (ev.action === "disconnect" && !disconnectEvA) disconnectEvA = ev;
        clientA.acknowledgeGrappleEvent(ev.eventId);
      }
    };
    clientB.onGrappleStateEvents = (events) => {
      for (const ev of events) {
        if (ev.seq <= seqStart9L) continue;
        if (ev.action === "connect" && !connectEvB) connectEvB = ev;
        if (ev.action === "disconnect" && !disconnectEvB) disconnectEvB = ev;
        clientB.acknowledgeGrappleEvent(ev.eventId);
      }
    };
    clientC.onGrappleStateEvents = (events) => {
      for (const ev of events) {
        if (ev.seq <= seqStart9L) continue;
        recvC.set(ev.eventId, (recvC.get(ev.eventId) ?? 0) + 1);
        if (ev.action === "connect" && !connectEvC) connectEvC = ev;
        if (ev.action === "disconnect" && !disconnectEvC) disconnectEvC = ev;
        if (allowAckC) {
          clientC.acknowledgeGrappleEvent(ev.eventId);
        }
      }
    };

    // 1. Client A sends priority grapple_connect action -> server attaches, ACKs action, and broadcasts connect until A/B/C all ACK
    ClientActionDispatcher.dispatchGrappleConnect(
      (act) => clientA.queueReliableAction(act),
      false,
      "keyboard",
      sim.currentTick + 1,
      sCharB.playerId
    );

    await waitUntil(
      () => sCharA.grappledTarget === sCharB && (sCharB as any).grappledBy === sCharA && clientA.unackedActionsCount === 0,
      1500,
      "9L-1: Priority grapple_connect attached grapple on server and cleared reliable action ACK"
    );

    await waitUntil(
      () => connectEvA !== null && connectEvB !== null && connectEvC !== null,
      1500,
      "9L-2: All 3 clients received priority grapple connect event"
    );
    await waitUntil(
      () => (recvC.get(connectEvC.eventId) ?? 0) >= 2,
      1500,
      "9L-3: Server retransmitted unacknowledged grapple connect to Client C until ACKed"
    );
    assert(
      sim.pendingGrappleEvents.has(connectEvC.eventId),
      "9L-3b: Server retained grapple connect event while Client C had not acknowledged"
    );
    allowAckC = true;
    clientC.acknowledgeGrappleEvent(connectEvC.eventId);
    await waitUntil(
      () => !sim.pendingGrappleEvents.has(connectEvC.eventId),
      1500,
      "9L-3c: Server cleared grapple connect event after all 3 clients acknowledged"
    );

    // 2. Late joiner Client D joining mid-grapple receives targeted active grapple connect priority event
    const clientD = new OnlineRoomClient("Late Joiner D");
    let connectEvD: any = null;
    let allowAckD = false;
    const recvD = new Map<string, number>();
    let disconnectEvD: any = null;
    clientD.onGrappleStateEvents = (events) => {
      for (const ev of events) {
        recvD.set(ev.eventId, (recvD.get(ev.eventId) ?? 0) + 1);
        if (ev.action === "connect" && ev.grapplerId === sCharA.playerId && ev.targetId === sCharB.playerId) {
          connectEvD = ev;
        }
        if (ev.action === "disconnect" && ev.grapplerId === sCharA.playerId) {
          disconnectEvD = ev;
        }
        if (allowAckD) {
          clientD.acknowledgeGrappleEvent(ev.eventId);
        }
      }
    };
    await new Promise<void>((resolve, reject) => {
      const to = setTimeout(() => reject(new Error("9L-4: clientD join timeout")), 3000);
      clientD.onJoined = () => {
        clearTimeout(to);
        resolve();
      };
      clientD.connect(wsUrl);
    });

    await waitUntil(() => connectEvD !== null, 1500, "9L-4a: Late joiner Client D received active grapple connect event");
    await waitUntil(
      () => (recvD.get(connectEvD.eventId) ?? 0) >= 2,
      1500,
      "9L-4b: Server retransmitted targeted active grapple connect to late joiner D until ACK"
    );
    allowAckD = true;
    clientD.acknowledgeGrappleEvent(connectEvD.eventId);
    await waitUntil(
      () => !sim.pendingGrappleEvents.has(connectEvD.eventId),
      1500,
      "9L-4c: Server cleared late-joiner grapple connect event once Client D acknowledged"
    );

    // 3. Priority grapple_release breaks grapple and guarantees ALL 4 clients acknowledge disconnect
    allowAckC = false;
    allowAckD = false;
    ClientActionDispatcher.dispatchGrappleRelease(
      (act) => clientA.queueReliableAction(act),
      false,
      "keyboard",
      sim.currentTick + 1,
      sCharB.playerId
    );

    await waitUntil(
      () => sCharA.grappledTarget === null && (sCharB as any).grappledBy === null && clientA.unackedActionsCount === 0,
      1500,
      "9L-5: Priority grapple_release cleanly broke grapple on server"
    );
    await waitUntil(
      () => disconnectEvA !== null && disconnectEvB !== null && disconnectEvC !== null && disconnectEvD !== null,
      1500,
      "9L-6: All 4 connected clients received priority grapple disconnect command"
    );
    assert(
      sim.pendingGrappleEvents.has(disconnectEvC.eventId),
      "9L-6b: Server retained grapple disconnect event while C and D had not yet acknowledged"
    );
    allowAckC = true;
    allowAckD = true;
    clientC.acknowledgeGrappleEvent(disconnectEvC.eventId);
    clientD.acknowledgeGrappleEvent(disconnectEvD.eventId);
    await waitUntil(
      () => !sim.pendingGrappleEvents.has(disconnectEvC.eventId),
      1500,
      "9L-7: Server cleared grapple disconnect event after ALL 4 clients acknowledged"
    );

    // 4. Stale snapshot lockout & remote interpolation immunity
    const mockLoop9L: any = {
      _currentSnapshotSeq: 500,
      _authoritativeGrappleEvents: new Map([
        ["pA", { seq: 10, tick: 500, action: "disconnect", targetId: "pB", appliedAtMs: performance.now() }],
      ]),
    };
    assert(
      shouldDeferSnapshotGrapple(mockLoop9L, "pA", { serverCharId: "pA", playerId: "pA" }, "connect", 499) === true &&
        shouldDeferSnapshotGrapple(mockLoop9L, "pA", { serverCharId: "pA", playerId: "pA" }, "connect", 502) === false,
      "9L-8: shouldDeferSnapshotGrapple locks out stale pre-disconnect connect snapshots while accepting newer ticks"
    );

    const remGrappler9L = new Character({
      id: "rem_g_9l",
      playerId: "rem_g_9l",
      controllerType: "remote",
      role: "remote_player",
      x: 10,
      y: 10,
    });
    (remGrappler9L as any)._isInOnlineMode = true;
    (remGrappler9L as any).isRemotePlayer = true;
    const remVictim9L = new Character({
      id: "rem_v_9l",
      playerId: "rem_v_9l",
      controllerType: "remote",
      role: "remote_player",
      x: 20,
      y: 10,
    });
    remGrappler9L.grappledTarget = remVictim9L;
    (remVictim9L as any).grappledBy = remGrappler9L;
    GrappleCapability.updateGrapple(remGrappler9L, 1 / 60, sim.arena);
    assert(
      remGrappler9L.grappledTarget === remVictim9L,
      "9L-9: Online remote player did not locally break grapple via distance interpolation lag (waits for authoritative disconnect)"
    );

    clientA.onGrappleStateEvents = prevOnGrappleA9L;
    clientB.onGrappleStateEvents = prevOnGrappleB9L;
    clientC.disconnect();
    clientD.disconnect();
    await wait(60);
  }

  // 9M. Custom Username End-to-End Multiplayer Sync (Join, Prefab Switch, Live Rename, Archetype Rejection, Name Tag & Leaderboard)
  {
    const { PlayerManager } = await import("../src/engine/PlayerManager.js");
    const { HudOverlayPass } = await import("../src/engine/rendering/HudOverlayPass.js");
    const { Arena } = await import("../src/engine/Arena.js");

    // 1. Client joining with custom username "TealFox" preserves username through join & creature prefab switch
    const customClient = new OnlineRoomClient("TealFox");
    customClient.hasCustomName = true;
    await new Promise<void>((resolve, reject) => {
      const to = setTimeout(() => reject(new Error("9M-1: customClient join timeout")), 3000);
      customClient.onJoined = () => {
        clearTimeout(to);
        resolve();
      };
      customClient.connect(wsUrl);
    });

    const sCustomChar = sim.characters.get(customClient.clientId!)!;
    assert(
      Boolean(sCustomChar) && sCustomChar.name === "TealFox" && sCustomChar.hasCustomName === true,
      `9M-1: Joining with custom username set server char name="TealFox" & hasCustomName=true (got "${sCustomChar?.name}", hasCustomName=${sCustomChar?.hasCustomName})`
    );

    // Switch creature prefab (to Laser Goat preset prefab_player / prefab_speed_ball) -> username MUST remain "TealFox"
    customClient.sendSwitchCharacter("keyboard", "prefab_speed_ball");
    await waitUntil(
      () => sCustomChar.prefabId === "prefab_speed_ball",
      1500,
      "9M-2a: Server applied prefab_speed_ball switch"
    );
    assert(
      sCustomChar.name === "TealFox" && sCustomChar.hasCustomName === true,
      `9M-2b: Creature prefab switch preserved custom username "TealFox" instead of Speed Ball (got "${sCustomChar.name}")`
    );

    await waitUntil(
      () =>
        Boolean(
          latestSnapA?.characters?.some((c) => c.id === sCustomChar.playerId && c.name === "TealFox") &&
            latestSnapA?.leaderboard?.some((e) => e.id === sCustomChar.playerId && e.name === "TealFox")
        ),
      1500,
      "9M-3: Broadcast snapshot & leaderboard displayed custom username \"TealFox\""
    );

    // 2. Live rename_player on clientB (which started without custom name) -> updates hasCustomName=true, leaderboard, and remote name tag
    const prevNameB = sCharB.name;
    clientB.renamePlayer("NovaRunner", "keyboard");
    await waitUntil(
      () =>
        sCharB.name === "NovaRunner" &&
        sCharB.hasCustomName === true &&
        Boolean(latestSnapA?.leaderboard?.some((e) => e.id === sCharB.playerId && e.name === "NovaRunner")),
      1500,
      `9M-4: Live rename_player updated sCharB.hasCustomName=true & leaderboard to "NovaRunner" (prev="${prevNameB}", cur="${sCharB.name}", hasCustom=${sCharB.hasCustomName})`
    );

    const arena9m = new Arena({ width: 30, height: 30, wallHeight: 1.0 });
    const mockInput9m: any = {
      isKeyboardActive: false,
      hasGameViewFocus: true,
      isKeyboardSuspended: false,
      gamepadSlots: new Map(),
      onKeyboardJoin: null,
      onGamepadJoin: null,
      onGamepadDisconnected: null,
      canLockAim: null,
      updateCanvasCursorClass: () => {},
      pollGamepadSlots: () => {},
    };
    const pm9m = new PlayerManager({ arena: arena9m, inputManager: mockInput9m });
    const snapCharB = latestSnapA!.characters.find((c) => c.id === sCharB.playerId)!;
    const syncedRemoteB = pm9m.syncRemoteCharacter(snapCharB);
    const drawnTags9m: string[] = [];
    const mockCtx9m: any = {
      save: () => {},
      restore: () => {},
      beginPath: () => {},
      roundRect: () => {},
      fill: () => {},
      stroke: () => {},
      measureText: (txt: string) => ({ width: txt.length * 7 }),
      fillText: (txt: string) => drawnTags9m.push(txt),
      font: "",
      textAlign: "",
      textBaseline: "",
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
    };
    HudOverlayPass.drawCharacterNameTag(
      mockCtx9m,
      syncedRemoteB,
      arena9m,
      40,
      { verticalVisuals: "hover", visualAltitudeScale: 0.5 } as any,
      () => 1,
      true
    );
    assert(
      syncedRemoteB.name === "NovaRunner" &&
        syncedRemoteB.hasCustomName === true &&
        drawnTags9m[0] === "NovaRunner 💪",
      `9M-5: Remote sync + HudOverlayPass rendered live-renamed username "NovaRunner 💪" (synced="${syncedRemoteB.name}", tag="${drawnTags9m[0]}")`
    );

    // 3. Attempting rename_player with creature archetype name "Laser Goat" falls back to "Player N"
    clientB.renamePlayer("Laser Goat", "keyboard");
    await waitUntil(
      () => sCharB.name === `Player ${sCharB.playerNumber}` && sCharB.hasCustomName === false,
      1500,
      `9M-6: Server sanitized archetype rename "Laser Goat" back to "Player ${sCharB.playerNumber}" (got "${sCharB.name}", hasCustom=${sCharB.hasCustomName})`
    );
    await waitUntil(
      () => Boolean(latestSnapA?.leaderboard?.some((e) => e.id === sCharB.playerId && e.name === `Player ${sCharB.playerNumber}`)),
      1500,
      `9M-7: Leaderboard also sanitized back to "Player ${sCharB.playerNumber}"`
    );

    customClient.disconnect();
    await wait(60);
  }

  // 9N. Spawn Confirmation Lock & Monotonic spawnEpoch (No Position Glitching on Connect or Respawn)
  {
    const { ServerCharacterSync } = await import("../src/server/sync/ServerCharacterSync.js");
    const { LocalPlayerNetReconciler } = await import("../src/network/reconcilers/LocalPlayerNetReconciler.js");
    const { PlayerManager } = await import("../src/engine/PlayerManager.js");
    const { Arena } = await import("../src/engine/Arena.js");

    // 1. Initial Connect Spawn Lock: freshly joined client starts awaitingSpawnConfirmation=true with spawnEpoch=1
    const spawnClient = new OnlineRoomClient("SpawnTester");
    let spawnRegInfo: any = null;
    spawnClient.onPlayerRegistered = (info) => {
      spawnRegInfo = info;
    };
    let latestConfirmedInfo: any = null;
    spawnClient.onSpawnConfirmed = (info) => {
      latestConfirmedInfo = info;
    };
    await new Promise<void>((resolve, reject) => {
      const to = setTimeout(() => reject(new Error("9N-1: spawnClient join timeout")), 3000);
      spawnClient.onJoined = () => {
        clearTimeout(to);
        resolve();
      };
      spawnClient.connect(wsUrl);
    });

    const sSpawnChar = sim.characters.get(spawnClient.clientId!)!;
    assert(
      Boolean(sSpawnChar) &&
        (sSpawnChar as any).spawnEpoch === 1 &&
        (sSpawnChar as any).awaitingSpawnConfirmation === true &&
        spawnRegInfo?.spawnPos !== undefined,
      `9N-1: Initial connect initialized server spawnEpoch=1 & awaitingSpawnConfirmation=true (epoch=${(sSpawnChar as any)?.spawnEpoch}, awaiting=${(sSpawnChar as any)?.awaitingSpawnConfirmation})`
    );

    const initialAuthX = sSpawnChar.position.x;
    const initialAuthY = sSpawnChar.position.y;
    // Stale/unconfirmed client packet with spawnEpoch: 0 and faraway coordinates (25, 25) MUST be rejected
    ServerCharacterSync.syncCharacterFromPacket(sim, {
      id: sSpawnChar.playerId,
      x: 25.0,
      y: 25.0,
      z: 0,
      vx: 3.0,
      vy: 0,
      spawnEpoch: 0,
    });
    assert(
      Math.hypot(sSpawnChar.position.x - initialAuthX, sSpawnChar.position.y - initialAuthY) < 0.01 &&
        (sSpawnChar as any).awaitingSpawnConfirmation === true,
      `9N-2: Server rejected unconfirmed initial packet (epoch=0) and held authoritative spawn (${initialAuthX.toFixed(2)}, ${initialAuthY.toFixed(2)})`
    );

    // Matching confirmed spawnEpoch=1 unlocks movement authority
    ServerCharacterSync.syncCharacterFromPacket(sim, {
      id: sSpawnChar.playerId,
      x: initialAuthX + 0.3,
      y: initialAuthY,
      z: 0,
      vx: 2.0,
      vy: 0,
      spawnEpoch: 1,
    });
    assert(
      (sSpawnChar as any).awaitingSpawnConfirmation === false &&
        Math.abs(sSpawnChar.position.x - (initialAuthX + 0.3)) < 0.01,
      `9N-3: Matching spawnEpoch=1 unlocked server position authority cleanly`
    );

    // 2. Death Revokes Position Authority Immediately & Telemetry While Dead Is Ignored
    const preDeathX = 11.2;
    const preDeathY = 11.2;
    sSpawnChar.position.x = preDeathX;
    sSpawnChar.position.y = preDeathY;
    sSpawnChar.dieAndRespawn(sim.arena);
    const epochAfterDeath = (sSpawnChar as any).spawnEpoch;
    assert(
      sSpawnChar.isDying === true &&
        (sSpawnChar as any).awaitingSpawnConfirmation === true &&
        epochAfterDeath > 1,
      `9N-4: Death revoked position authority (isDying=${sSpawnChar.isDying}, epoch=${epochAfterDeath})`
    );

    // Rogue/in-flight telemetry claiming isDying=false & faraway position cannot un-kill or move dead char
    ServerCharacterSync.syncCharacterFromPacket(sim, {
      id: sSpawnChar.playerId,
      x: 24.0,
      y: 24.0,
      z: 0,
      vx: 5.0,
      vy: 0,
      isDying: false,
      spawnEpoch: 1,
    });
    assert(
      sSpawnChar.isDying === true && Math.hypot(sSpawnChar.position.x - preDeathX, sSpawnChar.position.y - preDeathY) < 0.01,
      "9N-5: Dead character ignored client telemetry attempting to clear isDying or move"
    );

    // 3. Respawn Handshake (`spawn_confirmed`): server picks spawnPos, increments spawnEpoch, and locks until client matches new epoch
    latestConfirmedInfo = null;
    spawnClient.sendSwitchCharacter("keyboard", "prefab_speed_ball");
    await waitUntil(
      () => latestConfirmedInfo !== null && !sSpawnChar.isDying && sSpawnChar.prefabId === "prefab_speed_ball",
      1500,
      "9N-6: Client received spawn_confirmed and server spawned new prefab"
    );

    const confirmedEpoch = latestConfirmedInfo.spawnEpoch;
    const confirmedPos = latestConfirmedInfo.spawnPos;
    const serverAuthPos = (sSpawnChar as any).authoritativeSpawnPos;
    assert(
      confirmedEpoch > epochAfterDeath &&
        (sSpawnChar as any).awaitingSpawnConfirmation === true &&
        serverAuthPos &&
        Math.hypot(confirmedPos.x - serverAuthPos.x, confirmedPos.y - serverAuthPos.y) < 0.01,
      `9N-7: Server issued spawn_confirmed (epoch=${confirmedEpoch}, epochAfterDeath=${epochAfterDeath}, awaiting=${(sSpawnChar as any).awaitingSpawnConfirmation}, confirmed=(${confirmedPos.x.toFixed(2)},${confirmedPos.y.toFixed(2)}), serverAuth=(${serverAuthPos?.x?.toFixed(2)},${serverAuthPos?.y?.toFixed(2)}))`
    );

    // Stale packet from BEFORE respawn (with old spawnEpoch=1 and old death coordinates (11.2, 11.2)) must be rejected!
    ServerCharacterSync.syncCharacterFromPacket(sim, {
      id: sSpawnChar.playerId,
      x: preDeathX,
      y: preDeathY,
      z: 0,
      vx: 4.0,
      vy: 0,
      spawnEpoch: 1,
    });
    assert(
      Math.hypot(sSpawnChar.position.x - confirmedPos.x, sSpawnChar.position.y - confirmedPos.y) < 0.5 &&
        (sSpawnChar as any).awaitingSpawnConfirmation === true,
      `9N-8: Server rejected stale old-epoch packet from death coordinates (still locked at (${confirmedPos.x.toFixed(2)}, ${confirmedPos.y.toFixed(2)}))`
    );

    // Client-side LocalPlayerNetReconciler rejects stale pre-respawn snapshots (spawnEpoch < confirmedSpawnEpoch)
    const mockArena9n = new Arena(30, 30, 1.0);
    const mockInput9n: any = {
      isKeyboardActive: true,
      hasGameViewFocus: true,
      isKeyboardSuspended: false,
      gamepadSlots: new Map(),
      onKeyboardJoin: null,
      onGamepadJoin: null,
      onGamepadDisconnected: null,
      canLockAim: null,
      updateCanvasCursorClass: () => {},
      pollGamepadSlots: () => {},
    };
    const pm9n = new PlayerManager({ arena: mockArena9n, inputManager: mockInput9n });
    const localProbeChar = pm9n.spawnKeyboardPlayer();
    localProbeChar.serverCharId = spawnClient.clientId!;
    localProbeChar.position.x = confirmedPos.x;
    localProbeChar.position.y = confirmedPos.y;
    localProbeChar.position.z = confirmedPos.z ?? 0;
    localProbeChar.isDying = false;
    (localProbeChar as any).awaitingServerSpawnConfirm = false;
    (localProbeChar as any).isAwaitingRespawn = false;
    (localProbeChar as any).confirmedSpawnEpoch = confirmedEpoch;
    const mockLoop9n: any = {
      arena: mockArena9n,
      playerManager: pm9n,
      players: pm9n.players,
      primaryCharacter: localProbeChar,
      allCharacters: pm9n.allCharacters,
      objects: [],
      interpolator: { clearEntity: () => {} },
      historyBuffer: { clear: () => {} },
    };

    LocalPlayerNetReconciler.reconcileLocalCharacterPushes(mockLoop9n, spawnClient, [
      {
        id: spawnClient.clientId!,
        x: preDeathX,
        y: preDeathY,
        z: 0,
        vx: 0,
        vy: 0,
        spawnEpoch: 1,
      },
    ]);
    assert(
      Math.hypot(localProbeChar.position.x - confirmedPos.x, localProbeChar.position.y - confirmedPos.y) < 0.01,
      "9N-9: Client LocalPlayerNetReconciler rejected stale pre-respawn snapshot (did not snap back to death spot)"
    );

    // Sending packet with matching confirmedEpoch unlocks server authority smoothly from confirmedPos
    ServerCharacterSync.syncCharacterFromPacket(sim, {
      id: sSpawnChar.playerId,
      x: confirmedPos.x + 0.4,
      y: confirmedPos.y,
      z: 0,
      vx: 2.5,
      vy: 0,
      spawnEpoch: confirmedEpoch,
    });
    assert(
      (sSpawnChar as any).awaitingSpawnConfirmation === false &&
        Math.abs(sSpawnChar.position.x - (confirmedPos.x + 0.4)) < 0.01,
      `9N-10: Packet with confirmed spawnEpoch=${confirmedEpoch} unlocked server authority cleanly`
    );

    spawnClient.disconnect();
    await wait(60);
  }

  // 9O. Food & Held Item Anti-Teleport / Exclusive Ownership in Online Mode
  {
    const { ServerCharacterSync } = await import("../src/server/sync/ServerCharacterSync.js");
    const { ServerObjectSync } = await import("../src/server/sync/ServerObjectSync.js");
    const { ServerReliableActionProcessor } = await import("../src/server/sync/ServerReliableActionProcessor.js");
    const { RemotePlayerNetReconciler } = await import("../src/network/reconcilers/RemotePlayerNetReconciler.js");
    const { ObjectBallisticsReconciler } = await import("../src/network/reconcilers/ObjectBallisticsReconciler.js");
    const { PlayerManager } = await import("../src/engine/PlayerManager.js");
    const { Arena } = await import("../src/engine/Arena.js");

    roomManager.applyPrefabToServerCharacter(sCharA, "prefab_player");
    roomManager.applyPrefabToServerCharacter(sCharB, "prefab_player");
    sCharA.releaseAllGrabs(sim.arena);
    sCharB.releaseAllGrabs(sim.arena);
    sCharA.position.x = 12.0;
    sCharA.position.y = 12.0;
    sCharA.position.z = 0;
    (sCharA as any).awaitingSpawnConfirmation = false;
    (sCharA as any).isRespawnLocked = false;

    sCharB.position.x = 12.5;
    sCharB.position.y = 12.0;
    sCharB.position.z = 0;
    (sCharB as any).awaitingSpawnConfirmation = false;
    (sCharB as any).isRespawnLocked = false;

    const apple9o = prefabManager.spawn("prefab_apple", { x: 12.2, y: 12.0, z: 0 }, sim.arena, sim.objects)!;
    apple9o.id = `apple_9o_${Date.now()}`;

    // 1. Authoritative pickup by Player A + immediate trailing pre-ACK telemetry (isHolding: false) must NOT drop apple!
    roomManager.handleAuthoritativeGrab(sCharA.playerId, apple9o.id);
    assert(
      sCharA.heldObject === apple9o && apple9o.heldBy === sCharA && apple9o.isHeld === true,
      "9O-1: Server granted apple hold exclusively to Player A"
    );

    ServerCharacterSync.syncCharacterFromPacket(sim, {
      id: sCharA.playerId,
      x: 12.0,
      y: 12.0,
      z: 0,
      vx: 0,
      vy: 0,
      isHolding: false,
      heldObjectId: null,
      spawnEpoch: (sCharA as any).spawnEpoch ?? 1,
    });
    assert(
      sCharA.heldObject === apple9o && apple9o.heldBy === sCharA && apple9o.isHeld === true,
      "9O-2: Pre-ACK trailing telemetry (isHolding=false) did NOT drop newly grabbed apple on server"
    );

    // 2. Player B cannot steal Player A's held apple via handleAuthoritativeGrab, pickup action, raw telemetry, or depletion!
    roomManager.handleAuthoritativeGrab(sCharB.playerId, apple9o.id);
    ServerReliableActionProcessor.processReliableActions(
      sim,
      [
        {
          actionId: `9o-steal-act-${Date.now()}`,
          type: "pickup",
          tick: sim.currentTick,
          timestamp: performance.now(),
          playerId: sCharB.playerId,
          targetObjectId: apple9o.id,
        },
      ],
      new Set(),
      []
    );
    ServerObjectSync.syncObjectsFromPacket(
      sim,
      [
        {
          id: apple9o.id,
          x: sCharB.position.x,
          y: sCharB.position.y,
          z: 0.9,
          vx: 0,
          vy: 0,
          isHeld: true,
          heldBy: sCharB.playerId,
          remainingEnergyJoules: 0,
        },
      ],
      sCharB.playerId
    );
    assert(
      sCharA.heldObject === apple9o &&
        sCharB.heldObject === null &&
        apple9o.heldBy === sCharA &&
        !sim.deletedObjectIds.has(apple9o.id),
      "9O-3: Player B could not steal or delete Player A's held apple across grab/action/telemetry channels"
    );

    // 3. Unrecognized playerId in ServerReliableActionProcessor must NOT fall back to Player 1 (sCharA) and drop their apple!
    ServerReliableActionProcessor.processReliableActions(
      sim,
      [
        {
          actionId: `9o-ghost-drop-${Date.now()}`,
          type: "drop",
          tick: sim.currentTick,
          timestamp: performance.now(),
          playerId: "nonexistent_stranger_id",
          targetObjectId: apple9o.id,
        },
      ],
      new Set(),
      []
    );
    assert(
      sCharA.heldObject === apple9o && apple9o.heldBy === sCharA,
      "9O-4: Unrecognized playerId drop action did NOT hijack Player 1 or drop Player A's apple"
    );

    // 4. Even when apple rests unheld on the ground, raw object telemetry CANNOT teleport it into Player B's hand!
    sCharA.pickupModule?.drop(sCharA);
    assert(apple9o.isHeld === false && apple9o.heldBy === null, "9O-5a: Apple dropped cleanly onto ground");
    ServerObjectSync.syncObjectsFromPacket(
      sim,
      [
        {
          id: apple9o.id,
          x: sCharB.position.x,
          y: sCharB.position.y,
          z: 0.9,
          vx: 0,
          vy: 0,
          isHeld: true,
          heldBy: sCharB.playerId,
        },
      ],
      sCharB.playerId
    );
    assert(
      apple9o.isHeld === false && apple9o.heldBy === null && sCharB.heldObject === null,
      "9O-5b: Raw object telemetry could not initiate ungranted hold on ground apple"
    );

    // 5. Client remote-holder handoff clears previous remote holder (no two-hand ghosting)
    const arena9o = new Arena(30, 30, 1.0);
    const mockInput9o: any = {
      isKeyboardActive: false,
      hasGameViewFocus: false,
      isKeyboardSuspended: false,
      gamepadSlots: new Map(),
      onKeyboardJoin: null,
      onGamepadJoin: null,
      onGamepadDisconnected: null,
      canLockAim: null,
      updateCanvasCursorClass: () => {},
      pollGamepadSlots: () => {},
    };
    const pm9o = new PlayerManager({ arena: arena9o, inputManager: mockInput9o });
    const clientApple = prefabManager.spawn("prefab_apple", { x: 12.2, y: 12.0, z: 0 }, arena9o)!;
    clientApple.id = apple9o.id;
    const loop9o: any = {
      arena: arena9o,
      playerManager: pm9o,
      players: pm9o.players,
      allCharacters: pm9o.allCharacters,
      objects: [clientApple],
      deletedConsumableIds: new Set<string>(),
      enableAuthoritativeObjectSync: true,
      lastAppliedObjectSeq: 0,
      devPanel: { isEditMode: false },
      interpolator: { clearEntity: () => {} },
      historyBuffer: { clear: () => {} },
    };
    const remA9o = pm9o.syncRemoteCharacter({ id: "rem_a_9o", playerNumber: 1, x: 10, y: 10, z: 0 });
    const remB9o = pm9o.syncRemoteCharacter({ id: "rem_b_9o", playerNumber: 2, x: 16, y: 10, z: 0 });
    loop9o.allCharacters = pm9o.allCharacters;

    RemotePlayerNetReconciler.syncRemoteCharacterState(loop9o, {
      id: "rem_a_9o",
      x: 10,
      y: 10,
      z: 0,
      vx: 0,
      vy: 0,
      heldObjectId: clientApple.id,
      isHolding: true,
    });
    assert(remA9o.heldObject === clientApple && clientApple.heldBy === remA9o, "9O-6a: Remote A holds apple on client");

    RemotePlayerNetReconciler.syncRemoteCharacterState(loop9o, {
      id: "rem_b_9o",
      x: 16,
      y: 10,
      z: 0,
      vx: 0,
      vy: 0,
      heldObjectId: clientApple.id,
      isHolding: true,
    });
    ObjectBallisticsReconciler.syncAuthoritativeObjects(
      loop9o,
      [
        {
          id: clientApple.id,
          x: 16,
          y: 10,
          z: 0.9,
          vx: 0,
          vy: 0,
          isHeld: true,
          heldBy: "rem_b_9o",
        },
      ],
      "local_obs",
      10
    );
    assert(
      remA9o.heldObject === null && remB9o.heldObject === clientApple && clientApple.heldBy === remB9o,
      "9O-6b: Handoff to Remote B cleared Remote A heldObject cleanly without multi-holder tug-of-war"
    );

    // 9O-7: Remote gamepad player ("client_remote_B:gamepad-0") picking up appleB must NEVER hijack local "gamepad-0" holding appleA
    {
      const localGpChar = new Character("local_gp_9o", 10, 10);
      localGpChar.playerId = "gamepad-0";
      localGpChar.serverCharId = "client_local_A:gamepad-0";
      const remGpChar = new Character("rem_gp_9o", 20, 10);
      remGpChar.playerId = "client_remote_B:gamepad-0";
      remGpChar.serverCharId = "client_remote_B:gamepad-0";

      const appleA = new GameObject("appleA_9o7", 10.5, 10, 0.5, 1.0, 0, "food");
      const appleB = new GameObject("appleB_9o7", 20.5, 10, 0.5, 1.0, 0, "food");
      localGpChar.heldObject = appleA;
      appleA.isHeld = true;
      appleA.heldBy = localGpChar;

      const remotePlayersMap = new Map<string, Character>([["client_remote_B:gamepad-0", remGpChar]]);
      const playersMap = new Map<string, any>([["gamepad-0", { id: "gamepad-0", character: localGpChar }]]);
      const fakeLoop: any = {
        arena: sim.arena,
        objects: [appleA, appleB],
        players: playersMap,
        playerManager: {
          baseCharacter: localGpChar,
          remotePlayers: remotePlayersMap,
        },
        get allCharacters() {
          return [localGpChar, remGpChar];
        },
      };
      const fakeClient: any = {
        clientId: "client_local_A",
        getServerCharId: (lid: string) => (lid === "gamepad-0" ? "client_local_A:gamepad-0" : null),
      };
      const fakeSession = Object.create(OnlineSessionManager.prototype);
      fakeSession.gameLoop = fakeLoop;
      fakeSession.client = fakeClient;
      fakeSession.onlineHud = null;
      fakeSession.pendingServerDeletes = new Map();
      fakeSession.handleGrabResult({
        type: "grab_result",
        playerId: "client_remote_B:gamepad-0",
        targetObjectId: appleB.id,
        grabMode: "pickup",
      });

      assert(
        localGpChar.heldObject === appleA && appleA.heldBy === localGpChar,
        "9O-7a: Remote client_remote_B:gamepad-0 grab_result leaves local gamepad-0 holding appleA intact"
      );
      assert(
        remGpChar.heldObject === appleB && appleB.heldBy === remGpChar,
        "9O-7b: Remote client_remote_B:gamepad-0 grab_result attaches appleB exclusively to remote character"
      );

      // Verify ObjectBallisticsReconciler also keeps both holds intact when receiving snapshot for appleB held by client_remote_B:gamepad-0
      ObjectBallisticsReconciler.syncAuthoritativeObjects(
        fakeLoop,
        [
          { id: appleA.id, x: 10.5, y: 10, z: 0.9, vx: 0, vy: 0, isHeld: true, heldBy: "client_local_A:gamepad-0" },
          { id: appleB.id, x: 20.5, y: 10, z: 0.9, vx: 0, vy: 0, isHeld: true, heldBy: "client_remote_B:gamepad-0" },
        ],
        "client_local_A",
        11
      );
      assert(
        localGpChar.heldObject === appleA && appleA.heldBy === localGpChar && remGpChar.heldObject === appleB && appleB.heldBy === remGpChar,
        "9O-7c: ObjectBallisticsReconciler preserves simultaneous local gamepad-0 hold and remote client_remote_B:gamepad-0 hold"
      );
    }

    // 9O-8: UniversalRoomManager.handleAuthoritativeGrab must NOT match another client's suffix-matching character
    {
      const savedSimChars = Array.from(sim.allCharacters);
      const foreignGpChar = new Character("foreign_gp_9o8", 12, 10);
      foreignGpChar.playerId = "client_other_Z:gamepad-0";
      const obj9o8 = new GameObject("obj_9o8", 12.2, 10, 0.5, 1.0, 0, "food");
      sim.objects.push(obj9o8);
      sim.characters.set("client_other_Z:gamepad-0", foreignGpChar);
      // Querying unprefixed "gamepad-0" must NOT match "client_other_Z:gamepad-0"
      roomManager.handleAuthoritativeGrab("gamepad-0", obj9o8.id);
      assert(
        foreignGpChar.heldObject === null && !obj9o8.isHeld,
        "9O-8: Server handleAuthoritativeGrab refuses cross-client suffix match on unprefixed 'gamepad-0'"
      );
      sim.characters.delete("client_other_Z:gamepad-0");
      sim.objects = sim.objects.filter((o) => o !== obj9o8);
      void savedSimChars;
    }

    sCharA.releaseAllGrabs(sim.arena);
    sCharB.releaseAllGrabs(sim.arena);
    sim.objects = sim.objects.filter((o) => o !== apple9o);
  }

  // 9P. Online Item Swap: Drop Held Item at Player Drop Location Without Double-Dropping Newly Swapped Item
  {
    roomManager.applyPrefabToServerCharacter(sCharA, "prefab_player");
    sCharA.releaseAllGrabs(sim.arena);
    sCharA.position.x = 10.0;
    sCharA.position.y = 10.0;
    sCharA.position.z = 0;
    sCharA.velocity.x = 0;
    sCharA.velocity.y = 0;
    sCharA.facingAngle = Math.PI; // Facing left: drop spot is (~9.35, 10)
    (sCharA as any).awaitingSpawnConfirmation = false;
    (sCharA as any).isRespawnLocked = false;
    (sCharA as any).isAwaitingCharacterSelect = false;
    (sCharA as any)._lastServerDropTime = 0;
    (sCharA as any)._lastServerPickupTime = 0;

    const apple9p = prefabManager.spawn("prefab_apple", { x: 9.4, y: 10.0, z: 0 }, sim.arena, sim.objects)!;
    apple9p.id = `apple_9p_${Date.now()}`;
    const rock9p = new GameObject({
      id: `rock_9p_${Date.now()}`,
      name: "LightRock9P",
      position: { x: 11.1, y: 10.0, z: 0 },
      mass: 0.4,
      colliderRadius: 0.25,
      color: "#94a3b8",
    });
    sim.objects.push(rock9p);
    sim.arena.entities = [...sim.allCharacters, ...sim.objects];

    // Hold apple9p initially
    roomManager.handleAuthoritativeGrab(sCharA.playerId, apple9p.id);
    assert(
      sCharA.heldObject === apple9p && apple9p.isHeld,
      "9P-0: Initial hold established on apple9p before swap"
    );

    // Client performs online swap: reliable drop(apple9p at ~9.35, 10) + grab_request(rock9p) + reliable pickup(rock9p)
    // followed by a streamed player_input packet carrying isSwap: true
    sim.processReliableActions([
      {
        actionId: `9p-drop-a-${Date.now()}`,
        type: "drop",
        tick: sim.currentTick,
        timestamp: performance.now(),
        playerId: sCharA.playerId,
        targetObjectId: apple9p.id,
        dropX: 9.35,
        dropY: 10.0,
        dropZ: 0.45,
        dropVx: 0,
        dropVy: 0,
        dropVz: 0,
      } as any,
    ]);
    roomManager.handleAuthoritativeGrab(sCharA.playerId, rock9p.id);
    sim.processReliableActions([
      {
        actionId: `9p-pick-b-${Date.now()}`,
        type: "pickup",
        tick: sim.currentTick,
        timestamp: performance.now(),
        playerId: sCharA.playerId,
        targetObjectId: rock9p.id,
      },
    ]);
    sim.queueInput({
      playerId: sCharA.playerId,
      tick: sim.currentTick + 1,
      moveX: 0,
      moveY: 0,
      isSprinting: false,
      isJumpHeld: false,
      isGrabHeld: false,
      isLockHeld: false,
      isAiming: false,
      facingAngle: Math.PI,
      isSwap: true,
      grabTargetObjectId: rock9p.id,
    } as any);

    for (let i = 0; i < 5; i++) {
      sim.step(1 / 60);
    }

    assert(
      sCharA.heldObject === rock9p && rock9p.isHeld && rock9p.heldBy === sCharA,
      "9P-1a: After online swap, server character holds new item rock9p (no double-drop by jitter-buffered isSwap)"
    );
    assert(
      !apple9p.isHeld && apple9p.heldBy === null && apple9p.position.x < 10.0 && Math.abs(apple9p.position.y - 10.0) < 0.35,
      `9P-1b: Previously held apple9p dropped cleanly near player drop location (x=${apple9p.position.x.toFixed(2)}, y=${apple9p.position.y.toFixed(2)}), NOT at rock9p's spot (11.1, 10)`
    );

    // 9P-2: Move character to (18, 10) and drop rock9p -> drops near (18, 10) instead of snapping back to (11.1, 10)
    sCharA.position.x = 18.0;
    sCharA.position.y = 10.0;
    sCharA.facingAngle = 0;
    sim.step(1 / 60);
    sim.processReliableActions([
      {
        actionId: `9p-drop-b-${Date.now()}`,
        type: "drop",
        tick: sim.currentTick,
        timestamp: performance.now(),
        playerId: sCharA.playerId,
        targetObjectId: rock9p.id,
        dropX: 18.65,
        dropY: 10.0,
        dropZ: 0.45,
        dropVx: 0,
        dropVy: 0,
        dropVz: 0,
      } as any,
    ]);
    assert(
      sCharA.heldObject === null && !rock9p.isHeld && rock9p.position.x > 17.5,
      `9P-2: Dropping swapped rock9p drops at new player drop location (x=${rock9p.position.x.toFixed(2)}), not origin (11.1)`
    );

    // 9P-3: Re-grab rock9p, then send stale drop action targeting apple9p -> must NOT drop rock9p
    (sCharA as any)._lastServerPickupTime = 0;
    roomManager.handleAuthoritativeGrab(sCharA.playerId, rock9p.id);
    sim.processReliableActions([
      {
        actionId: `9p-stale-drop-a-${Date.now()}`,
        type: "drop",
        tick: sim.currentTick,
        timestamp: performance.now(),
        playerId: sCharA.playerId,
        targetObjectId: apple9p.id,
      },
    ]);
    assert(
      sCharA.heldObject === rock9p && rock9p.heldBy === sCharA,
      "9P-3: Stale drop(apple9p) action does NOT drop newly swapped rock9p"
    );

    // 9P-4: During 1-RTT online swap window, droppedA must NOT collide with unheld targetB or deflect off it
    {
      const swapChar = new Character({ id: "swap_char_9p4", x: 10, y: 10, colliderRadius: 0.44 });
      const droppedA = new GameObject({ id: "droppedA_9p4", position: { x: 10.65, y: 10, z: 0.45 }, colliderRadius: 0.3, mass: 1.0 });
      const targetB = new GameObject({ id: "targetB_9p4", position: { x: 10.90, y: 10, z: 0 }, colliderRadius: 0.3, mass: 1.0 });
      droppedA.wakeUp();
      targetB.wakeUp();
      const ignoreUntil = performance.now() + 250;
      (droppedA as any)._swapIgnoreTargetId = targetB.id;
      (droppedA as any)._swapIgnoreUntilMs = ignoreUntil;
      (targetB as any)._swapIgnorePartnerId = droppedA.id;
      (targetB as any)._swapIgnoreUntilMs = ignoreUntil;
      (targetB as any)._swapIgnoreCharId = swapChar.id;

      CollisionResolver.resolveEntityCollisions([swapChar, droppedA, targetB], sim.arena, 1 / 60);
      assert(
        Math.hypot(targetB.position.x - 10.90, targetB.position.y - 10) < 0.001 &&
        Math.hypot(targetB.velocity.x, targetB.velocity.y) < 0.001,
        "9P-4a: 1-RTT swap ignore prevents dropped item/char from colliding with or moving unheld swap target"
      );
      assert(
        droppedA.position.x >= 10.65 && droppedA.velocity.x >= 0,
        "9P-4b: 1-RTT swap ignore prevents dropped item from bouncing backwards off unheld swap target"
      );
    }

    // 9P-5: Server telekineticTarget release via reliable drop applies bounded client drop coordinates cleanly
    {
      roomManager.applyPrefabToServerCharacter(sCharA, "prefab_flyer_character");
      sCharA.releaseAllGrabs(sim.arena);
      sCharA.position.x = 12.0;
      sCharA.position.y = 12.0;
      sCharA.position.z = 0;
      const tkObj = new GameObject({
        id: `tk_obj_9p5_${Date.now()}`,
        position: { x: 14.0, y: 12.0, z: 0.5 },
        mass: 1.0,
        colliderRadius: 0.3,
      });
      sim.objects.push(tkObj);
      TelekinesisCapability.grabTarget(sCharA, tkObj);
      sim.processReliableActions([
        {
          actionId: `9p-tk-drop-${Date.now()}`,
          type: "drop",
          tick: sim.currentTick,
          timestamp: performance.now(),
          playerId: sCharA.playerId,
          targetObjectId: tkObj.id,
          dropX: 15.2,
          dropY: 13.4,
          dropZ: 1.2,
          dropVx: 0.5,
          dropVy: -0.25,
          dropVz: 0,
        } as any,
      ]);
      assert(
        sCharA.telekineticTarget === null &&
        !(tkObj as any).telekinesedBy &&
        Math.hypot(tkObj.position.x - 15.2, tkObj.position.y - 13.4) < 0.05 &&
        Math.abs(tkObj.position.z - 1.2) < 0.05,
        `9P-5: Telekinetic drop applies bounded client drop coordinates (${tkObj.position.x.toFixed(2)}, ${tkObj.position.y.toFixed(2)}, ${tkObj.position.z.toFixed(2)})`
      );
      sim.objects = sim.objects.filter((o) => o !== tkObj);
    }

    sCharA.releaseAllGrabs(sim.arena);
    sim.objects = sim.objects.filter((o) => o !== apple9p && o !== rock9p);
  }

  // 9Q. Melee Punch Reliability (DamageSolver Cooldown Bypass, Prop Non-Dilution, Lag-Comp & Anti-Double-Fire)
  {
    roomManager.applyPrefabToServerCharacter(sCharA, "prefab_player");
    roomManager.applyPrefabToServerCharacter(sCharB, "prefab_player");
    sCharA.releaseAllGrabs(sim.arena);
    sCharB.releaseAllGrabs(sim.arena);
    sCharA.position.x = 10.0;
    sCharA.position.y = 10.0;
    sCharA.position.z = 0;
    sCharA.velocity.x = 0;
    sCharA.velocity.y = 0;
    sCharA.facingAngle = 0;
    (sCharA as any).awaitingSpawnConfirmation = false;
    (sCharA as any).isRespawnLocked = false;
    sCharA.resetDynamicValues();

    sCharB.position.x = 10.9;
    sCharB.position.y = 10.0;
    sCharB.position.z = 0;
    sCharB.velocity.x = 0;
    sCharB.velocity.y = 0;
    (sCharB as any).awaitingSpawnConfirmation = false;
    (sCharB as any).isRespawnLocked = false;
    sCharB.resetDynamicValues();

    // 9Q-1: Body-bump 60ms DamageSolver cooldown must NOT swallow an immediate melee punch
    sCharA.meleeModule!.lastPunchTime = 0;
    sCharB.dispatchImpact({
      absorbedShock: 80,
      impactSpeed: 5,
      otherEntity: sCharA,
      normalX: 1,
      normalY: 0,
    });
    const hpAfterBump = sCharB.healthModule!.getCurrentHp(sCharB.properties);
    sCharA.melee(sim.arena, [sCharB], 1, 0);
    const dmgAfterBump = hpAfterBump - sCharB.healthModule!.getCurrentHp(sCharB.properties);
    assert(
      dmgAfterBump > 12,
      `9Q-1: Melee punch within 60ms of body bump bypasses collision cooldown and deals full damage (${dmgAfterBump.toFixed(2)} HP)`
    );

    // 9Q-2: Multiple ground apples inside melee OBB must NOT dilute character punch damage
    sCharB.position.x = 10.9;
    sCharB.position.y = 10.0;
    sCharB.velocity.x = 0;
    sCharB.velocity.y = 0;
    sCharB.resetDynamicValues();
    sCharA.meleeModule!.lastPunchTime = 0;
    const apples9q = [
      prefabManager.spawn("prefab_apple", { x: 10.6, y: 9.9, z: 0 }, sim.arena, sim.objects)!,
      prefabManager.spawn("prefab_apple", { x: 10.7, y: 10.1, z: 0 }, sim.arena, sim.objects)!,
      prefabManager.spawn("prefab_apple", { x: 10.8, y: 9.8, z: 0 }, sim.arena, sim.objects)!,
      prefabManager.spawn("prefab_apple", { x: 10.85, y: 10.15, z: 0 }, sim.arena, sim.objects)!,
    ];
    const maxHp9q = sCharB.healthModule!.getCurrentHp(sCharB.properties);
    sCharA.melee(sim.arena, [sCharB, ...apples9q], 1, 0);
    const dmgWithProps = maxHp9q - sCharB.healthModule!.getCurrentHp(sCharB.properties);
    assert(
      dmgWithProps > 12,
      `9Q-2: 4 ground apples in punch hitbox did NOT dilute character punch damage (${dmgWithProps.toFixed(2)} HP)`
    );
    sim.objects = sim.objects.filter((o) => !apples9q.includes(o));

    // 9Q-3: Online reliable punch jitter tolerance (30ms early) + lag-comp hitTargetIds (1.8m) + trailing isMeleeRequested anti-double-fire
    sCharA.position.x = 10.0;
    sCharA.position.y = 10.0;
    sCharA.facingAngle = 0;
    sCharA.resetDynamicValues();
    sCharB.position.x = 11.8;
    sCharB.position.y = 10.0;
    sCharB.velocity.x = 0;
    sCharB.velocity.y = 0;
    sCharB.resetDynamicValues();
    const cooldownMs9q = 1000 / sCharA.meleeModule!.getPunchFrequency(sCharA.properties);
    sCharA.meleeModule!.lastPunchTime = performance.now() - (cooldownMs9q - 30);

    sim.processReliableActions([
      {
        actionId: `9q-rel-punch-${Date.now()}`,
        type: "punch" as any,
        tick: sim.currentTick,
        timestamp: performance.now(),
        playerId: sCharA.playerId,
        aimX: 13.0,
        aimY: 10.0,
        dirX: 1,
        dirY: 0,
        hitTargetIds: [sCharB.playerId],
      } as any,
    ]);
    const hpAfterReliablePunch = sCharB.healthModule!.getCurrentHp(sCharB.properties);
    const dmgReliablePunch = maxHp9q - hpAfterReliablePunch;
    assert(
      dmgReliablePunch > 12,
      `9Q-3a: Reliable punch (30ms early jitter + 1.8m lag-comp target) connected and dealt ${dmgReliablePunch.toFixed(2)} HP`
    );

    // Put sCharB close again and stream trailing jitter-buffered isMeleeRequested -> must NOT double-punch
    sCharB.position.x = 10.9;
    sCharB.velocity.x = 0;
    sCharB.velocity.y = 0;
    sCharA.meleeModule!.lastPunchTime = 0; // Even if cooldown elapsed, _lastServerPunchTime guard blocks duplicate jitter punch
    sim.queueInput({
      playerId: sCharA.playerId,
      tick: sim.currentTick + 1,
      moveX: 0,
      moveY: 0,
      isSprinting: false,
      isJumpHeld: false,
      isGrabHeld: false,
      isLockHeld: false,
      isAiming: false,
      isMeleeRequested: true,
      meleeAimDirX: 1,
      meleeAimDirY: 0,
    } as any);
    sim.step(1 / 60);
    const hpAfterTrailingStep = sCharB.healthModule!.getCurrentHp(sCharB.properties);
    assert(
      Math.abs(hpAfterTrailingStep - hpAfterReliablePunch) < 0.5,
      `9Q-3b: Trailing jitter-buffered isMeleeRequested did NOT double-punch after reliable punch`
    );

    sCharA.releaseAllGrabs(sim.arena);
    sCharB.releaseAllGrabs(sim.arena);
  }

  // 9R. Telekinesis Cursor Tracking Beyond Max Reach (Floating & Grounded Sweep Without Stalling)
  {
    const arena9r = new Arena(24, 24, 1.0);
    arena9r.walls = [];

    const tkChar9r = new Character({
      id: "tk_char_9r",
      playerId: "tk_char_9r",
      x: 12,
      y: 12,
      colliderRadius: 0.4,
    });
    roomManager.applyPrefabToServerCharacter(tkChar9r, "prefab_flyer_character");
    tkChar9r.position.x = 12;
    tkChar9r.position.y = 12;
    tkChar9r.position.z = 0;
    tkChar9r.velocity.x = 0;
    tkChar9r.velocity.y = 0;
    tkChar9r.verticalVelocity = 0;
    if (tkChar9r.energyPool) {
      tkChar9r.energyPool.infiniteEnergy = true;
      tkChar9r.energyPool.reset(tkChar9r.properties);
    }
    if (tkChar9r.telekinesisModule) {
      tkChar9r.telekinesisModule.telekinesisReachProp.set(7.5, tkChar9r.properties);
      tkChar9r.telekinesisModule.maxMoveSpeedProp.set(13.5, tkChar9r.properties);
      tkChar9r.telekinesisModule.maxPowerProp.set(5000, tkChar9r.properties);
      tkChar9r.telekinesisModule.stabilityProp.set(0.9, tkChar9r.properties);
    }

    const tkObj9r = new GameObject({
      id: "tk_obj_9r",
      name: "TkRock9R",
      position: { x: 15, y: 12, z: 0 },
      mass: 0.5,
      colliderRadius: 0.28,
    });
    arena9r.entities = [tkChar9r, tkObj9r];

    const dt9r = 1 / 60;
    const expectedHoldR = 7.5 * 0.92; // 6.9m
    const angleDiffDeg = (a: number, b: number) => {
      let d = ((a - b + Math.PI) % (2 * Math.PI)) - Math.PI;
      if (d < -Math.PI) d += 2 * Math.PI;
      return (Math.abs(d) * 180) / Math.PI;
    };
    const stepTk9r = (cursorX: number, cursorY: number, ticks: number) => {
      const aim = { x: cursorX, y: cursorY };
      for (let i = 0; i < ticks; i++) {
        TelekinesisCapability.actuate(tkChar9r, aim, dt9r, arena9r);
        tkObj9r.updatePosition(dt9r, arena9r);
        tkChar9r.position.x = 12;
        tkChar9r.position.y = 12;
        tkChar9r.position.z = 0;
        tkChar9r.velocity.x = 0;
        tkChar9r.velocity.y = 0;
        tkChar9r.verticalVelocity = 0;
      }
    };

    // 1. Floating TK cursor far outside reach (18m) swept across 0° -> 45° -> 90°
    const grabbed9r = TelekinesisCapability.grabTarget(tkChar9r, tkObj9r);
    assert(grabbed9r === true && tkChar9r.telekineticTarget === tkObj9r, "9R-0: Grabbed floating TK target");

    stepTk9r(30, 12, 90);
    const r0 = Math.hypot(tkObj9r.position.x - 12, tkObj9r.position.y - 12);
    const ang0 = Math.atan2(tkObj9r.position.y - 12, tkObj9r.position.x - 12);
    assert(
      tkChar9r.telekineticTarget === tkObj9r &&
        Math.abs(r0 - expectedHoldR) <= 0.6 &&
        angleDiffDeg(ang0, 0) < 10,
      `9R-1a: Floating TK cursor at 0° (18m > reach) clamped at r=${r0.toFixed(2)}m (expected ~${expectedHoldR.toFixed(2)}m), errDeg=${angleDiffDeg(ang0, 0).toFixed(1)}°`
    );

    const a45 = Math.PI / 4;
    stepTk9r(12 + 18 * Math.cos(a45), 12 + 18 * Math.sin(a45), 90);
    const r45 = Math.hypot(tkObj9r.position.x - 12, tkObj9r.position.y - 12);
    const ang45 = Math.atan2(tkObj9r.position.y - 12, tkObj9r.position.x - 12);
    assert(
      tkChar9r.telekineticTarget === tkObj9r &&
        Math.abs(r45 - expectedHoldR) <= 0.6 &&
        angleDiffDeg(ang45, a45) < 10,
      `9R-1b: Floating TK cursor swept outside reach to 45° followed smoothly (r=${r45.toFixed(2)}m, errDeg=${angleDiffDeg(ang45, a45).toFixed(1)}°)`
    );

    stepTk9r(12, 30, 90);
    const r90 = Math.hypot(tkObj9r.position.x - 12, tkObj9r.position.y - 12);
    const ang90 = Math.atan2(tkObj9r.position.y - 12, tkObj9r.position.x - 12);
    assert(
      tkChar9r.telekineticTarget === tkObj9r &&
        Math.abs(r90 - expectedHoldR) <= 0.6 &&
        angleDiffDeg(ang90, Math.PI / 2) < 10,
      `9R-1c: Floating TK cursor swept outside reach to 90° followed smoothly (r=${r90.toFixed(2)}m, errDeg=${angleDiffDeg(ang90, Math.PI / 2).toFixed(1)}°)`
    );

    // 2. Grounded TK hold cursor far outside reach swept 0° -> 60°
    tkChar9r.telekinesisModule!.isGroundedHold = true;
    tkObj9r.position.z = 0;
    tkObj9r.verticalVelocity = 0;
    stepTk9r(30, 12, 90);
    const a60 = Math.PI / 3;
    stepTk9r(12 + 18 * Math.cos(a60), 12 + 18 * Math.sin(a60), 100);
    const r60 = Math.hypot(tkObj9r.position.x - 12, tkObj9r.position.y - 12);
    const ang60 = Math.atan2(tkObj9r.position.y - 12, tkObj9r.position.x - 12);
    assert(
      tkChar9r.telekineticTarget === tkObj9r &&
        Math.abs(r60 - expectedHoldR) <= 0.8 &&
        angleDiffDeg(ang60, a60) < 12,
      `9R-2: Grounded TK hold swept outside reach to 60° followed smoothly (r=${r60.toFixed(2)}m, errDeg=${angleDiffDeg(ang60, a60).toFixed(1)}°)`
    );

    TelekinesisCapability.releaseTarget(tkChar9r);
  }

  // 9S. Controller Cursor Preset Anchor Mode ("Stick to Player" vs "Stick to Screen") & Edge Clamping
  {
    const { InputManager } = await import("../src/ui/InputManager.js");
    const { ModularBlockEvaluator } = await import("../src/input/schema/ModularBlockEvaluator.js");

    const arena9s = new Arena(24, 24, 1.0);
    const char9s = new Character({
      id: "char_9s",
      playerId: "gamepad-0",
      x: 3.0,
      y: 10.0,
      colliderRadius: 0.4,
    });
    roomManager.applyPrefabToServerCharacter(char9s, "prefab_player");
    char9s.position.x = 3.0;
    char9s.position.y = 10.0;
    char9s.position.z = 0;

    // Build mock InputManager backed by real InputManager prototype methods
    const input9s = Object.create(InputManager.prototype) as InstanceType<typeof InputManager>;
    (input9s as any).arena = arena9s;
    (input9s as any).gamepadSlots = new Map();
    (input9s as any).gamepadViewports = new Map();
    (input9s as any).keyboardViewport = { x: 0, y: 0, width: 800, height: 600, scale: 50, offsetX: 0, offsetY: 0 }; // world [0, 16] x [0, 12]
    (input9s as any).telekineticVirtualMouseActive = false;
    (input9s as any).lockedAimPos = null;
    (input9s as any).recordedMousePos = { x: 6, y: 10 };
    (input9s as any).actualMousePos = { x: 6, y: 10 };
    (input9s as any).mousePos = { x: 6, y: 10 };
    (input9s as any).isKeyboardSprintActive = false;
    (input9s as any).isQKeyDepressed = false;
    (input9s as any).isEKeyDepressed = false;
    (input9s as any).isAltHeld = false;
    (input9s as any).isRightMouseDown = false;
    (input9s as any).isMiddleMouseDown = false;
    (input9s as any).isMouseDown = false;
    (input9s as any).isTelekineticObjectControl = false;
    (input9s as any).getActiveKeys = () => [];
    (input9s as any).recomputeMouseWorldPos = () => {};
    (input9s as any).endTelekineticObjectControl = () => {};
    (input9s as any).beginTelekineticObjectControl = () => {};

    const slot9s: any = {
      connected: true,
      index: 0,
      id: "MockPad",
      buttons: [],
      buttonValues: [],
      prevButtons: [],
      movementVector: { x: 0, y: 0 },
      aimStickVector: { x: 0, y: 0 },
      aimPos: { x: 6.0, y: 10.0 },
      aimOffset: { x: 3.0, y: 0.0 },
      aimOffsetInitialized: true,
      pinToScreen: false,
      stickToPlayer: true,
      lastPlayerAnchorPos: { x: 3.0, y: 10.0 },
    };
    input9s.gamepadSlots.set(0, slot9s);
    input9s.syncGamepadViewportPosFromWorldPos(0, slot9s.aimPos);

    const blocks9s: any[] = [
      {
        type: "cursor",
        id: "block-cursor-9s",
        enabled: true,
        stick: "rightStick",
        controlMode: "freeCursor",
        activationMode: "always",
        defaultAimMode: "cursor",
        anchorMode: "screen",
        followCharacter: false,
        cursorSpeed: 17,
        maxDistance: 0,
        cursorPresets: [
          {
            id: "preset_player",
            name: "Player Locked",
            controlMode: "freeCursor",
            anchorMode: "player",
            followCharacter: true,
            maxDistance: 0,
          },
          {
            id: "preset_screen",
            name: "Screen Locked",
            controlMode: "freeCursor",
            anchorMode: "screen",
            followCharacter: false,
            maxDistance: 0,
          },
        ],
      },
      {
        type: "laser",
        id: "block-laser-9s",
        enabled: true,
        aimTrigger: { code: "GamepadLT", requireCleanPress: false },
        fireTrigger: { code: "GamepadRT", requireCleanPress: false },
        aimInputModeOverride: "cursor",
        cursorPresetId: "preset_player",
      },
    ];

    const makeExecCtx9s = (aimingLaser: boolean): any => ({
      character: char9s,
      arena: arena9s,
      dt: 1 / 60,
      schema: { id: "s9s", name: "S9S", activeDevice: "gamepad", gamepad: { blocks: blocks9s }, keyboardMouse: { blocks: [] } },
      isHoldingItem: false,
      heldItemIsEdible: false,
      heldItemHasPrimaryAbility: false,
      targetInReach: null,
      isGrounded: true,
      isClimbing: false,
      facingAngle: 0,
      mouseAimPos: { ...slot9s.aimPos },
      reticleAimPos: { ...slot9s.aimPos },
      isKeyDown: () => false,
      isMouseButtonDown: () => false,
      isGamepadButtonDown: (_s: number, btn: number) => aimingLaser && btn === 6,
      getGamepadButtonValue: (_s: number, btn: number) => (aimingLaser && btn === 6 ? 1.0 : 0.0),
      getGamepadAxis: () => ({ x: 0, y: 0 }),
      gamepadStates: {
        slotIndex: 0,
        isDown: (btn: number) => aimingLaser && btn === 6,
        justPressed: () => false,
        justReleased: () => false,
        getValue: (btn: number) => (aimingLaser && btn === 6 ? 1.0 : 0.0),
        leftStick: { x: 0, y: 0 },
        rightStick: { x: 0, y: 0 },
      },
    });

    // 1. Initialize in Stick to Player mode (via preset_player) and walk near map edge while camera is stationary
    ModularBlockEvaluator.evaluateBlocks(blocks9s, makeExecCtx9s(true), input9s);
    assert(
      slot9s.stickToPlayer === true && slot9s.pinToScreen === false,
      `9S-1: Preset with anchorMode="player" enabled stickToPlayer (stickToPlayer=${slot9s.stickToPlayer}, pinToScreen=${slot9s.pinToScreen})`
    );

    char9s.position.x = 5.0;
    char9s.position.y = 11.0;
    // Simulate render-frame viewport refresh + zero-lag cursor sync + physics evaluation
    input9s.setKeyboardViewport({ x: 0, y: 0, width: 800, height: 600, scale: 50, offsetX: 0, offsetY: 0 });
    input9s.syncGamepadStickToPlayer(0, char9s.position, input9s.getGamepadViewport(0), arena9s);
    ModularBlockEvaluator.evaluateBlocks(blocks9s, makeExecCtx9s(true), input9s);
    assert(
      Math.hypot(slot9s.aimPos.x - 8.0, slot9s.aimPos.y - 11.0) < 0.001,
      `9S-2: Stick to Player preserved exact relative offset (+3, 0) near stationary map edge -> (${slot9s.aimPos.x.toFixed(2)}, ${slot9s.aimPos.y.toFixed(2)})`
    );

    // 2. Walk toward the left screen/map edge so cursor hits boundary and clamps instead of leaving screen/arena
    char9s.position.x = 2.5;
    char9s.position.y = 10.0;
    slot9s.aimPos = { x: 0.5, y: 10.0 };
    slot9s.lastPlayerAnchorPos = { x: 2.5, y: 10.0 };
    char9s.position.x = 1.0;
    input9s.syncGamepadStickToPlayer(0, char9s.position, input9s.getGamepadViewport(0), arena9s);
    ModularBlockEvaluator.evaluateBlocks(blocks9s, makeExecCtx9s(true), input9s);
    assert(
      Math.abs(slot9s.aimPos.x - 0.2) < 0.01 && slot9s.aimPos.x >= 0.1,
      `9S-3: Stick to Player clamped cursor inside screen/map left edge (x=${slot9s.aimPos.x.toFixed(3)}) instead of going off-map`
    );

    // 3. Walk right while camera also pans right: recomputeGamepadAimPos must NOT pre-clamp & drift offset inward
    char9s.position.x = 3.0;
    char9s.position.y = 6.0;
    slot9s.aimPos = { x: 1.5, y: 6.0 }; // 0.3m inside left view edge (viewMinX = 1.2m when offsetX = -50)
    slot9s.lastPlayerAnchorPos = { x: 3.0, y: 6.0 };
    input9s.syncGamepadViewportPosFromWorldPos(0, slot9s.aimPos);
    // Shift camera right by 1.0m (offsetX = -100 => viewMinX = 2.2m) AND move character right by 1.0m to x=4.0
    char9s.position.x = 4.0;
    input9s.setKeyboardViewport({ x: 0, y: 0, width: 800, height: 600, scale: 50, offsetX: -100, offsetY: 0 });
    input9s.syncGamepadStickToPlayer(0, char9s.position, input9s.getGamepadViewport(0), arena9s);
    ModularBlockEvaluator.evaluateBlocks(blocks9s, makeExecCtx9s(true), input9s);
    assert(
      Math.hypot(slot9s.aimPos.x - 2.5, slot9s.aimPos.y - 6.0) < 0.001,
      `9S-4: Stick to Player kept exact (-1.5, 0) relative offset across camera pan without pre-clamp drift (got ${slot9s.aimPos.x.toFixed(3)}, ${slot9s.aimPos.y.toFixed(3)})`
    );

    // 4. Switch to Stick to Screen preset (preset_screen) -> stationary camera near edge leaves cursor pinned on screen
    blocks9s[1].cursorPresetId = "preset_screen";
    ModularBlockEvaluator.evaluateBlocks(blocks9s, makeExecCtx9s(true), input9s);
    const screenPinnedBefore = { x: slot9s.aimPos.x, y: slot9s.aimPos.y };
    char9s.position.x = 6.0;
    char9s.position.y = 7.0;
    input9s.setKeyboardViewport({ x: 0, y: 0, width: 800, height: 600, scale: 50, offsetX: -100, offsetY: 0 });
    input9s.syncGamepadStickToPlayer(0, char9s.position, input9s.getGamepadViewport(0), arena9s);
    ModularBlockEvaluator.evaluateBlocks(blocks9s, makeExecCtx9s(true), input9s);
    assert(
      slot9s.pinToScreen === true &&
        slot9s.stickToPlayer === false &&
        Math.hypot(slot9s.aimPos.x - screenPinnedBefore.x, slot9s.aimPos.y - screenPinnedBefore.y) < 0.001,
      `9S-5: Stick to Screen preset stayed pinned on stationary screen (${slot9s.aimPos.x.toFixed(2)}, ${slot9s.aimPos.y.toFixed(2)}) despite player walking`
    );
  }

  // 9T. Locomotion Switcher Automatically Applies Roll Brake When Switching Out of Rolling Until Spinning Stops
  {
    const arena9t = new Arena(24, 24, 1.0);
    arena9t.walls = [];
    const dt9t = 1 / 60;

    // 9T-1: Speed Ball switching Roll -> Walk automatically brakes until rolling & spinning stop, then walks
    const ball9t = new Character({
      id: "ball_9t",
      playerId: "ball_9t",
      x: 6,
      y: 12,
      colliderRadius: 0.4,
    });
    roomManager.applyPrefabToServerCharacter(ball9t, "prefab_speed_ball");
    ball9t.position.x = 6;
    ball9t.position.y = 12;
    ball9t.position.z = 0;
    ball9t.supportingSurfaceHeight = 0;
    const ballR = Math.max(0.1, ball9t.colliderRadius);
    const brakeResExpected = ball9t.rollMovementModule!.brakeRollResistanceProp.get(ball9t.properties);
    const freeResExpected = ball9t.rollMovementModule!.freeRollResistanceProp.get(ball9t.properties);
    ball9t.velocity.x = 12.0;
    ball9t.velocity.y = 0;
    ball9t.rollModule!.angularVelocity.x = 0;
    ball9t.rollModule!.angularVelocity.y = 12.0 / ballR;
    ball9t.rollModule!.angularVelocity.z = 0;
    ball9t.isBraking = false;

    const switchedMode = ball9t.cycleLocomotionMode();
    assert(
      switchedMode === "walk" &&
        ball9t.locomotionMode === "walk" &&
        ball9t.locomotionStanceModule?.isAutoBrakingFromRoll === true,
      `9T-1a: Switching Roll -> Walk armed isAutoBrakingFromRoll (mode=${switchedMode}, autoBrake=${ball9t.locomotionStanceModule?.isAutoBrakingFromRoll})`
    );

    // Tick 1 with manual isBraking=false: auto-brake must engage roll brake and prevent walking while rolling
    ball9t.updateCharacter(dt9t, { x: 1, y: 0 }, false, null, arena9t, false);
    ball9t.updatePosition(dt9t, arena9t);
    assert(
      ball9t.isBraking === true &&
        ball9t.rollMovementModule!.isBraking === true &&
        Math.abs(ball9t.rollModule!.rollResistance - brakeResExpected) < 0.01 &&
        ball9t.isActivelyWalking === false,
      `9T-1b: First tick after Roll -> Walk engaged brake (char.isBraking=${ball9t.isBraking}, rollMod.isBraking=${ball9t.rollMovementModule!.isBraking}, res=${ball9t.rollModule!.rollResistance.toFixed(1)}, walking=${ball9t.isActivelyWalking})`
    );

    // Step until stopped (allow up to 90 ticks with automatic brake vs free coasting)
    let ticksToStop = 0;
    for (let i = 0; i < 90; i++) {
      ball9t.isBraking = false;
      ball9t.updateCharacter(dt9t, { x: 1, y: 0 }, false, null, arena9t, false);
      ball9t.updatePosition(dt9t, arena9t);
      ticksToStop++;
      if (!ball9t.locomotionStanceModule?.isAutoBrakingFromRoll && ball9t.locomotionStanceModule?.isRollDisabledByWalkStance) {
        break;
      }
    }
    const finalSpin9t = ball9t.rollModule!.angularSpeed;
    assert(
      ball9t.locomotionStanceModule?.isAutoBrakingFromRoll === false &&
        ball9t.locomotionStanceModule?.isRollDisabledByWalkStance === true &&
        ball9t.isBraking === false &&
        ball9t.rollMovementModule!.isBraking === false &&
        ball9t.rollModule!.enabled === false &&
        finalSpin9t <= 0.25 &&
        ball9t.isActivelyWalking === true,
      `9T-1c: After ${ticksToStop} ticks of auto-braking, spin stopped (${finalSpin9t.toFixed(3)}), brake released, roll disabled, and walk engaged`
    );

    // 9T-2: Switching back to Roll mid-brake immediately cancels auto-brake and restores freeRollResistance
    ball9t.locomotionMode = "roll";
    ball9t.velocity.x = 12.0;
    ball9t.velocity.y = 0;
    ball9t.rollModule!.angularVelocity.y = 12.0 / ballR;
    ball9t.locomotionMode = "walk";
    ball9t.isBraking = false;
    ball9t.updateCharacter(dt9t, { x: 0, y: 0 }, false, null, arena9t, false);
    assert(ball9t.locomotionStanceModule?.isAutoBrakingFromRoll === true, "9T-2a: Re-armed auto-brake on Roll -> Walk");
    ball9t.locomotionMode = "roll";
    ball9t.isBraking = false;
    ball9t.updateCharacter(dt9t, { x: 1, y: 0 }, false, null, arena9t, false);
    assert(
      ball9t.locomotionStanceModule?.isAutoBrakingFromRoll === false &&
        ball9t.rollMovementModule!.isBraking === false &&
        Math.abs(ball9t.rollModule!.rollResistance - freeResExpected) < 0.01,
      `9T-2b: Switching back to Roll cancelled auto-brake and restored freeRollResistance (${ball9t.rollModule!.rollResistance.toFixed(2)})`
    );

    // 9T-3: Switching Roll -> Fly mid-air damps residual spin automatically until spin stops
    ball9t.locomotionStanceModule!.supportedModes = ["walk", "roll", "fly"];
    ball9t.position.z = 2.0;
    ball9t.supportingSurfaceHeight = 0;
    ball9t.velocity.x = 0;
    ball9t.velocity.y = 0;
    ball9t.rollModule!.angularVelocity.x = 0;
    ball9t.rollModule!.angularVelocity.y = 18.0;
    ball9t.rollModule!.angularVelocity.z = 6.0;
    ball9t.locomotionMode = "fly";
    assert(ball9t.locomotionStanceModule?.isAutoBrakingFromRoll === true, "9T-3a: Switching Roll -> Fly armed airborne spin auto-brake");

    for (let i = 0; i < 120; i++) {
      ball9t.isBraking = false;
      ball9t.updateCharacter(dt9t, { x: 0, y: 0 }, false, null, arena9t, false);
      if (!ball9t.locomotionStanceModule?.isAutoBrakingFromRoll) break;
    }
    assert(
      ball9t.locomotionStanceModule?.isAutoBrakingFromRoll === false &&
        ball9t.rollModule!.angularSpeed <= 0.25 &&
        ball9t.rollMovementModule!.isBraking === false &&
        ball9t.isBraking === false,
      `9T-3b: Switching Roll -> Fly braked airborne spin to rest (spin=${ball9t.rollModule!.angularSpeed.toFixed(3)}) and released brake`
    );
  }

  // 9U. Online Gun Spawner Replication, Phantom Local Gun Pruning & Multi-Client Pickup
  {
    const { SceneSpawner } = await import("../src/engine/spawner/SceneSpawner.js");
    const { GunModule } = await import("../src/engine/GunModule.js");

    // 9U-1: Offline-spawned / phantom client guns (both spawner_-prefixed and legacy obj- IDs) are pruned on online sync
    const arena9u = new Arena(24, 24, 1.0);
    const localSpawner9u = new SceneSpawner({
      id: "spawner_gun_default",
      name: "Gun Spawner",
      prefabId: "prefab_blaster",
      maxCount: 2,
    });
    const localObjs9u: GameObject[] = [];
    const localSpawnerGun = localSpawner9u.spawnNow(arena9u, localObjs9u, sim.prefabManager)!;
    assert(
      Boolean(localSpawnerGun) &&
        localSpawnerGun.id.startsWith("spawner_spawner_gun_default_") &&
        localSpawnerGun.isRuntimeSpawned === true,
      `9U-1a: SceneSpawner assigned spawner_ ID prefix & isRuntimeSpawned=true (id=${localSpawnerGun?.id})`
    );
    const legacyPhantomGun = new GameObject({
      id: "obj-phantom1",
      name: "Rapid Blaster",
      prefabId: "prefab_blaster",
      position: { x: 8, y: 8, z: 0 },
      mass: 0.55,
      colliderRadius: 0.22,
      gunModule: new GunModule({ enabled: true }),
    });
    localObjs9u.push(legacyPhantomGun);
    arena9u.entities = [...localObjs9u];
    const mockLoop9u: any = {
      enableAuthoritativeObjectSync: true,
      lastAppliedObjectSeq: 0,
      deletedConsumableIds: new Set<string>(),
      objects: localObjs9u,
      arena: arena9u,
      allCharacters: [],
      players: new Map(),
      inputManager: null,
      devPanel: { isEditMode: false },
      maxObjectDrift: 0,
    };
    ObjectBallisticsReconciler.syncAuthoritativeObjects(mockLoop9u, [], clientA.clientId!, 1);
    assert(
      !mockLoop9u.objects.includes(localSpawnerGun) &&
        !mockLoop9u.objects.includes(legacyPhantomGun) &&
        !arena9u.entities.includes(localSpawnerGun) &&
        !arena9u.entities.includes(legacyPhantomGun),
      "9U-1b: ObjectBallisticsReconciler pruned both spawner_-prefixed and legacy obj- phantom guns missing from server"
    );

    // 9U-2: Server-spawned gun replicates to BOTH clientA & clientB and can be picked up cleanly
    const serverGunSpawner = sim.sceneSpawnerManager.get("spawner_gun_default")!;
    assert(Boolean(serverGunSpawner), "9U-2a: Server has spawner_gun_default configured");
    const prevCount9u = serverGunSpawner.getActiveCount(sim.objects);
    if (prevCount9u >= serverGunSpawner.maxCount) {
      serverGunSpawner.maxCount = prevCount9u + 1;
    }
    const serverGun = serverGunSpawner.spawnNow(sim.arena, sim.objects, sim.prefabManager)!;
    assert(
      Boolean(serverGun) &&
        serverGun.id.startsWith("spawner_") &&
        serverGun.prefabId === "prefab_blaster" &&
        Boolean(serverGun.gunModule?.enabled),
      `9U-2b: Server spawner created authoritative gun (${serverGun?.id}, prefab=${serverGun?.prefabId})`
    );
    sim.arena.entities = [...sim.allCharacters, ...sim.objects];

    await waitUntil(
      () =>
        Boolean(latestSnapA?.objects?.some((o) => o.id === serverGun.id)) &&
        Boolean(latestSnapB?.objects?.some((o) => o.id === serverGun.id)),
      2000,
      "9U-2c: Both clientA and clientB received server-spawned gun in snapshots"
    );

    const makeClientLoop = () => {
      const a = new Arena(sim.arena.width, sim.arena.height, sim.arena.tileSize);
      const objs: GameObject[] = [];
      a.entities = [];
      return {
        enableAuthoritativeObjectSync: true,
        lastAppliedObjectSeq: 0,
        deletedConsumableIds: new Set<string>(),
        objects: objs,
        arena: a,
        allCharacters: [] as Character[],
        players: new Map(),
        inputManager: null,
        devPanel: { isEditMode: false },
        maxObjectDrift: 0,
      };
    };
    const clientLoopA9u: any = makeClientLoop();
    const clientLoopB9u: any = makeClientLoop();
    ObjectBallisticsReconciler.syncAuthoritativeObjects(clientLoopA9u, latestSnapA!.objects, clientA.clientId!, 1);
    ObjectBallisticsReconciler.syncAuthoritativeObjects(clientLoopB9u, latestSnapB!.objects, clientB.clientId!, 1);

    const clientAGun = clientLoopA9u.objects.find((o: GameObject) => o.id === serverGun.id);
    const clientBGun = clientLoopB9u.objects.find((o: GameObject) => o.id === serverGun.id);
    assert(
      Boolean(clientAGun && clientBGun) &&
        clientAGun.prefabId === "prefab_blaster" &&
        clientBGun.prefabId === "prefab_blaster" &&
        Boolean(clientAGun.gunModule?.enabled && clientBGun.gunModule?.enabled),
      "9U-2d: Both clients instantiated synced server gun with GunModule enabled"
    );

    // Move sCharA next to serverGun and pick it up authoritatively
    roomManager.applyPrefabToServerCharacter(sCharA, "prefab_player");
    sCharA.releaseAllGrabs(sim.arena);
    (sCharA as any)._lastServerPickupTime = 0;
    sCharA.position.x = serverGun.position.x + 0.4;
    sCharA.position.y = serverGun.position.y;
    sCharA.position.z = serverGun.position.z;
    roomManager.handleAuthoritativeGrab(sCharA.playerId, serverGun.id);
    assert(
      sCharA.heldObject === serverGun && serverGun.isHeld === true && serverGun.heldBy === sCharA,
      "9U-2e: Player successfully picked up server-spawned gun on server"
    );

    sCharA.releaseAllGrabs(sim.arena);
    sim.objects = sim.objects.filter((o) => o !== serverGun);
    sim.arena.entities = [...sim.allCharacters, ...sim.objects];
  }

  // 9V. Saving Energy-Scaled Properties (e.g. Bulker Stamina Regen Rate & Starting Scale) Persists Across Refresh
  {
    const { PrefabManager } = await import("../src/engine/prefab/PrefabManager.js");
    const { EnergyGrowthModule } = await import("../src/character/EnergyGrowthModule.js");
    const { EnergyGrowthCapability } = await import("../src/character/capabilities/EnergyGrowthCapability.js");
    const { serializePrefab } = await import("../src/config/WorldConfig.js");

    const pm9v = new PrefabManager();
    pm9v.loadFromConfig(JSON.parse(JSON.stringify(sim.prefabManager.getAll().map(serializePrefab))));
    const bulkerPrefab = pm9v.get("prefab_grower_character")!;
    assert(Boolean(bulkerPrefab), "9V-0: Loaded Bulker prefab for save/refresh persistence test");

    const liveBulker = bulkerPrefab.instantiate({ x: 10, y: 10, z: 0 }, sim.arena) as Character;
    EnergyGrowthCapability.tick(liveBulker);

    // 9V-1: Edit stamina regen rate on live scaled Bulker to 600 W, sync + save prefab, then reload from JSON
    const canonicalRegenPath = "energyPool.staminaRegenRate";
    liveBulker.energyPool!.staminaRegenRateProp.set(600, liveBulker.properties);
    const syncedBaseRegen = EnergyGrowthModule.syncSavedPropertyToGrowthBase(
      liveBulker,
      bulkerPrefab.archetype as Character,
      canonicalRegenPath,
      600,
      [liveBulker]
    );
    bulkerPrefab.setProperty(canonicalRegenPath, syncedBaseRegen, [liveBulker]);
    EnergyGrowthCapability.tick(liveBulker);

    const savedPrefabJson = JSON.parse(JSON.stringify(serializePrefab(bulkerPrefab)));
    const pmReloaded = new PrefabManager();
    pmReloaded.loadFromConfig([savedPrefabJson]);
    const reloadedBulker = pmReloaded.get("prefab_grower_character")!.instantiate({ x: 12, y: 12, z: 0 }, sim.arena) as Character;
    EnergyGrowthCapability.tick(reloadedBulker);

    const reloadedRegen = reloadedBulker.energyPool!.staminaRegenRateProp.get(reloadedBulker.properties);
    assert(
      Math.abs(reloadedRegen - 600) < 0.25,
      `9V-1: Saved staminaRegenRate=600 persisted across prefab serialize+refresh round-trip (base=${syncedBaseRegen.toFixed(2)}, reloaded=${reloadedRegen.toFixed(2)})`
    );

    // 9V-2: Updating startingScaleMultiplier (e.g. 1.4x) persists & initializes starting energy fraction on reload
    reloadedBulker.energyGrowthModule!.startingScaleMultiplier = 1.4;
    const archReloaded = pmReloaded.get("prefab_grower_character")!.archetype as Character;
    archReloaded.energyGrowthModule = new EnergyGrowthModule(reloadedBulker.energyGrowthModule!.toConfig());
    const savedStartJson = JSON.parse(JSON.stringify(serializePrefab(pmReloaded.get("prefab_grower_character")!)));
    const pmReloadedStart = new PrefabManager();
    pmReloadedStart.loadFromConfig([savedStartJson]);
    const restartedBulker = pmReloadedStart.get("prefab_grower_character")!.instantiate({ x: 14, y: 14, z: 0 }, sim.arena) as Character;
    restartedBulker.energyGrowthModule!.applyStartingScaleToEnergyPool(restartedBulker);
    EnergyGrowthCapability.tick(restartedBulker);

    const expectedFrac = restartedBulker.energyGrowthModule!.getStartingEnergyFraction();
    const expectedStartJ = expectedFrac * restartedBulker.energyPool!.getMaxEnergy(restartedBulker.properties);
    const actualStartJ = restartedBulker.energyPool!.getCurrentEnergy(restartedBulker.properties);
    assert(
      restartedBulker.energyGrowthModule!.startingScaleMultiplier === 1.4 &&
        Math.abs(actualStartJ - expectedStartJ) < 1.0,
      `9V-2: Saved startingScaleMultiplier=1.4 persisted on reload and initialized EnergyPool (${actualStartJ.toFixed(1)}J vs ${expectedStartJ.toFixed(1)}J)`
    );

    // 9V-3: Changing energy dramatically + unsaved live tweaks + syncing energyGrowth settings never leaks scaled stats or baseValues into saved JSON
    const { EntityModuleLifecycle } = await import("../src/ui/devpanel/EntityModuleLifecycle.js");
    const pf9v3 = pm9v.get("prefab_grower_character")!;
    const arch9v3 = pf9v3.archetype as Character;
    const origBaseMass = arch9v3.mass;
    const origBaseHp = arch9v3.healthModule!.getMaxHp(arch9v3.properties);
    const origBaseWalkForce = arch9v3.walkingModule!.maxWalkForceProp.get(arch9v3.properties);
    const origBaseStaminaCap = arch9v3.energyPool!.maxStaminaProp.get(arch9v3.properties);
    const live9v3 = pf9v3.instantiate({ x: 11, y: 11, z: 0 }, sim.arena) as Character;
    live9v3.energyGrowthModule!.applyStartingScaleToEnergyPool(live9v3);
    EnergyGrowthCapability.tick(live9v3);

    // Pump energy to 100% (2.75x scale) and also modify an unrelated property without saving it
    live9v3.energyPool!.setCurrentEnergy(live9v3.energyPool!.getMaxEnergy(live9v3.properties), live9v3.properties);
    EnergyGrowthCapability.tick(live9v3);
    live9v3.walkingModule!.maxWalkForceProp.set(999, live9v3.properties);
    EnergyGrowthCapability.tick(live9v3);

    // Sync ONLY energyGrowth config (as DevConfigPersistence.savePrefab / saveModuleToPrefab("energyGrowth") does)
    live9v3.energyGrowthModule!.startingScaleMultiplier = 1.25;
    EntityModuleLifecycle.syncModule(live9v3, arch9v3, "energyGrowth");
    const ser9v3 = JSON.parse(JSON.stringify(serializePrefab(pf9v3)));
    const pm9v3Reload = new PrefabManager();
    pm9v3Reload.loadFromConfig([ser9v3]);
    const arch9v3Reload = pm9v3Reload.get("prefab_grower_character")!.archetype as Character;
    assert(
      (ser9v3.archetype.energyGrowthModule as any).baseValues === undefined &&
        Math.abs(arch9v3Reload.mass - origBaseMass) < 0.001 &&
        Math.abs(arch9v3Reload.healthModule!.getMaxHp(arch9v3Reload.properties) - origBaseHp) < 0.01 &&
        Math.abs(arch9v3Reload.walkingModule!.maxWalkForceProp.get(arch9v3Reload.properties) - origBaseWalkForce) < 0.01 &&
        Math.abs(arch9v3Reload.energyPool!.maxStaminaProp.get(arch9v3Reload.properties) - origBaseStaminaCap) < 0.01 &&
        arch9v3Reload.energyGrowthModule!.startingScaleMultiplier === 1.25,
      `9V-3: Saving energyGrowth config at 2.75x scale never leaked scaled stats or baseValues (mass=${arch9v3Reload.mass}, hp=${arch9v3Reload.healthModule!.getMaxHp(arch9v3Reload.properties)}, walkForce=${arch9v3Reload.walkingModule!.maxWalkForceProp.get(arch9v3Reload.properties)})`
    );

    // 9V-4: Toggling energyGrowth OFF restores 1.0x unscaled base values onto the live character
    live9v3.walkingModule!.maxWalkForceProp.set(origBaseWalkForce * Math.pow(2.75, 2 / 3), live9v3.properties);
    live9v3.energyGrowthModule!.baseValues["walk.maxWalkForce"] = origBaseWalkForce;
    live9v3.energyGrowthModule!.enabled = false;
    live9v3.energyGrowthModule!.restoreBaseValues(live9v3);
    assert(
      Math.abs(live9v3.mass - origBaseMass) < 0.001 &&
        Math.abs(live9v3.healthModule!.getMaxHp(live9v3.properties) - origBaseHp) < 0.05 &&
        Math.abs(live9v3.energyPool!.maxStaminaProp.get(live9v3.properties) - origBaseStaminaCap) < 0.5 &&
        Math.abs(live9v3.walkingModule!.maxWalkForceProp.get(live9v3.properties) - origBaseWalkForce) < 0.05,
      `9V-4: Disabling energyGrowth restored 1.0x base stats onto live character (mass=${live9v3.mass.toFixed(2)}, hp=${live9v3.healthModule!.getMaxHp(live9v3.properties).toFixed(1)})`
    );

    // 9V-5: syncUnscaledArchetypePropertyToLiveInstances never divides an unscaled archetype edit by live character's scale
    const live9v5 = pf9v3.instantiate({ x: 13, y: 13, z: 0 }, sim.arena) as Character;
    EnergyGrowthCapability.tick(live9v5);
    live9v5.energyPool!.setCurrentEnergy(live9v5.energyPool!.getMaxEnergy(live9v5.properties), live9v5.properties);
    EnergyGrowthCapability.tick(live9v5);
    EnergyGrowthModule.syncUnscaledArchetypePropertyToLiveInstances(arch9v3, "mass", 2.0, [live9v5]);
    pf9v3.setProperty("mass", 2.0, [live9v5]);
    EnergyGrowthCapability.tick(live9v5);
    assert(
      Math.abs(arch9v3.mass - 2.0) < 0.001 &&
        Math.abs(live9v5.energyGrowthModule!.baseValues["mass"] - 2.0) < 0.001 &&
        Math.abs(live9v5.mass - 2.0 * live9v5.energyGrowthModule!.maxScaleMultiplier) < 0.02,
      `9V-5: Unscaled archetype mass edit stayed 2.0 on archetype and scaled live instance cleanly (arch=${arch9v3.mass}, live=${live9v5.mass.toFixed(2)})`
    );

    // 9V-6: Live-editing pickupReach compensates for radiusDelta so baseValues["pickupReach"] does not drift
    const baseReachBefore = live9v5.energyGrowthModule!.baseValues["pickupReach"];
    const scaledReachBefore = live9v5.pickupModule!.pickupReachProp.get(live9v5.properties);
    const radiusDelta9v6 = live9v5.colliderRadius - live9v5.energyGrowthModule!.baseValues["colliderRadius"];
    assert(
      Math.abs(scaledReachBefore - (baseReachBefore + radiusDelta9v6)) < 0.02,
      "9V-6a: Initial pickupReach equals baseReach + radiusDelta"
    );
    live9v5.pickupModule!.pickupReachProp.set(scaledReachBefore + 0.5, live9v5.properties);
    EnergyGrowthCapability.tick(live9v5);
    assert(
      Math.abs(live9v5.energyGrowthModule!.baseValues["pickupReach"] - (baseReachBefore + 0.5)) < 0.02,
      `9V-6b: Live pickupReach +0.5 edit subtracted radiusDelta cleanly (expected=${(baseReachBefore + 0.5).toFixed(2)}, got=${live9v5.energyGrowthModule!.baseValues["pickupReach"].toFixed(2)})`
    );

    // 9V-7: Pre-tick computeBaseValueForLiveEdit returns unscaled liveValue verbatim when lastAppliedValues has not ticked yet
    const preTickChar = pf9v3.instantiate({ x: 15, y: 15, z: 0 }, sim.arena) as Character;
    preTickChar.energyPool!.setCurrentEnergy(preTickChar.energyPool!.getMaxEnergy(preTickChar.properties), preTickChar.properties);
    const preTickBase = preTickChar.energyGrowthModule!.computeBaseValueForLiveEdit(preTickChar, "stamina.regenRate", 300);
    assert(
      Math.abs(preTickBase - 300) < 0.001,
      `9V-7: Pre-tick computeBaseValueForLiveEdit preserved unscaled 300 without dividing by live scale (got=${preTickBase})`
    );

    // 9V-8: Load gate — scaling stays dormant (live values == saved values) until stored energy first changes
    {
      const gateArch = pf9v3.archetype as Character;
      const gateChar = pf9v3.instantiate({ x: 16, y: 16, z: 0 }, sim.arena) as Character;
      gateChar.energyGrowthModule!.startingScaleMultiplier = 2.5; // starting energy far from 1.0x
      const savedMass = gateArch.mass;
      const savedHp = gateArch.healthModule!.getMaxHp(gateArch.properties);
      const savedWalkForce = gateArch.walkingModule!.maxWalkForceProp.get(gateArch.properties);
      const savedRegen = gateArch.energyPool!.staminaRegenRateProp.get(gateArch.properties);
      for (let i = 0; i < 10; i++) EnergyGrowthCapability.tick(gateChar);
      const eg8 = gateChar.energyGrowthModule!;
      assert(
        eg8.isAwaitingFirstEnergyChange === true &&
          Math.abs(gateChar.mass - savedMass) < 0.001 &&
          Math.abs(gateChar.healthModule!.getMaxHp(gateChar.properties) - savedHp) < 0.001 &&
          Math.abs(gateChar.walkingModule!.maxWalkForceProp.get(gateChar.properties) - savedWalkForce) < 0.001 &&
          Math.abs(gateChar.energyPool!.staminaRegenRateProp.get(gateChar.properties) - savedRegen) < 0.001 &&
          Object.keys(eg8.lastAppliedValues).length === 0,
        `9V-8a: Loaded values untouched while energy unchanged (mass=${gateChar.mass}, walkForce=${gateChar.walkingModule!.maxWalkForceProp.get(gateChar.properties)})`
      );

      // Saving a property while gated persists the exact edited value (no division by scale)
      gateChar.energyPool!.staminaRegenRateProp.set(450, gateChar.properties);
      const gatedBase = EnergyGrowthModule.syncSavedPropertyToGrowthBase(gateChar, gateArch, "energyPool.staminaRegenRate", 450, [gateChar]);
      assert(Math.abs(gatedBase - 450) < 0.001, `9V-8b: Saving while gated persisted exact value (got=${gatedBase})`);

      // First energy change arms scaling
      const pool8 = gateChar.energyPool!;
      pool8.setCurrentEnergy(pool8.getCurrentEnergy(gateChar.properties) - 500, gateChar.properties);
      EnergyGrowthCapability.tick(gateChar);
      const m8 = eg8.currentVolumeMultiplier;
      assert(
        eg8.isAwaitingFirstEnergyChange === false &&
          Math.abs(m8 - 1.0) > 0.05 &&
          Math.abs(gateChar.mass - savedMass * m8) < 0.01,
        `9V-8c: First energy change armed scaling (M=${m8.toFixed(2)}, mass=${gateChar.mass.toFixed(2)} = ${savedMass} × M)`
      );
    }
  }

  // 9W. Stamina Exhaustion Recovery Threshold, Alert Clearing & Online Max-Stamina Sync
  {
    const { PrefabManager } = await import("../src/engine/prefab/PrefabManager.js");
    const { EnergyPool } = await import("../src/character/EnergyPool.js");
    const { serializePrefab, serializeCharacter, applyCharacterConfig } = await import("../src/config/WorldConfig.js");

    // 9W-1: Exhaustion clears and stamina alert clears at exact recoveryThreshold across all 4 main creatures
    const pm9w = new PrefabManager();
    pm9w.loadFromConfig(JSON.parse(JSON.stringify(sim.prefabManager.getAll().map(serializePrefab))));
    const dt = 1 / 60;

    for (const prefabId of ["prefab_player", "prefab_speed_ball", "prefab_grower_character", "prefab_flyer_character"]) {
      const pf = pm9w.get(prefabId)!;
      const char = pf.instantiate({ x: 10, y: 10, z: 0 }, sim.arena) as Character;
      const pool = char.energyPool!;
      pool.setCurrentStamina(0, char.properties);
      pool.isExhausted = true;
      pool.notifyInsufficientEnergy({
        abilityId: "flight",
        demandedAmount: 500,
        isBurst: false,
        unit: "W/s",
        registry: char.properties,
      });
      assert(
        pool.isExhausted && pool.lastInsufficientAlert !== null,
        `9W-1a (${prefabId}): Exhausted state and alert set when depleted`
      );

      const maxS = pool.getMaxStamina(char.properties);
      const regen = pool.getStaminaRegenRate(char.properties);
      const threshold = maxS * pool.recoveryThresholdRatio;
      let recoveredAtStamina = -1;
      let stayedExhaustedBelow = true;
      for (let t = 0; t < 3600; t++) {
        pool.beginTick();
        pool.update(dt, char.properties);
        const curS = pool.getCurrentStamina(char.properties);
        if (curS < threshold - 0.001) {
          if (!pool.isExhausted) {
            stayedExhaustedBelow = false;
            break;
          }
        } else {
          recoveredAtStamina = curS;
          assert(
            stayedExhaustedBelow,
            `9W-1b (${prefabId}): Stayed exhausted across all ticks strictly below threshold (${threshold.toFixed(2)})`
          );
          assert(
            pool.isExhausted === false && pool.lastInsufficientAlert === null,
            `9W-1c (${prefabId}): Cleared exhaustion & stale alert right at red threshold (${curS.toFixed(2)} >= ${threshold.toFixed(2)})`
          );
          break;
        }
      }
      assert(
        recoveredAtStamina >= threshold - 0.001 && recoveredAtStamina <= threshold + regen * dt + 0.01,
        `9W-1d (${prefabId}): Recovered within 1 tick of threshold (at=${recoveredAtStamina.toFixed(2)}, thresh=${threshold.toFixed(2)})`
      );

      pool.beginTick();
      const grantedAfter = pool.requestPower(100, dt, char.properties, false, "laser_blast", true);
      assert(
        grantedAfter > 99.0,
        `9W-1e (${prefabId}): Ability requestPower succeeded immediately on next tick after crossing red line (granted=${grantedAfter.toFixed(1)}W)`
      );
    }

    // 9W-2: Multi-ability same-tick requestPower does not double-subtract livePowerDraw * dt
    {
      const multiPool = new EnergyPool({ baseMaxStamina: 5000, maxStamina: 5000, currentStamina: 120, baseMaxEnergy: 10000, maxEnergy: 10000, currentEnergy: 10000 });
      multiPool.beginTick();
      const stepDt = 1 / 60;
      const w1 = 3000; // 50 J over 1/60s
      const w2 = 3000; // 50 J over 1/60s
      const g1 = multiPool.requestPower(w1, stepDt, undefined, false, "flight", true);
      const g2 = multiPool.requestPower(w2, stepDt, undefined, false, "telekinesis", true);
      assert(
        Math.abs(g1 - w1) < 1.0 &&
          Math.abs(g2 - w2) < 1.0 &&
          !multiPool.isExhausted &&
          Math.abs(multiPool.getCurrentStamina() - 20) < 0.5,
        `9W-2: Multi-ability same-tick requestPower drew 50J + 50J from 120J without double-subtraction (g1=${g1.toFixed(1)}, g2=${g2.toFixed(1)}, rem=${multiPool.getCurrentStamina().toFixed(2)}J, exhausted=${multiPool.isExhausted})`
      );
    }

    // 9W-3: Online LocalPlayerNetReconciler syncs maxStaminaSeconds & recoveryThresholdRatio cleanly and clears alert when recovered
    {
      const pfLocal = pm9w.get("prefab_player")!;
      const localChar = pfLocal.instantiate({ x: 10, y: 10, z: 0 }, sim.arena) as Character;
      localChar.playerId = clientA.clientId!;
      (localChar as any).serverCharId = clientA.clientId!;
      localChar.energyPool!.maxStaminaProp.set(5000, localChar.properties);
      localChar.energyPool!.setCurrentStamina(0, localChar.properties);
      localChar.energyPool!.isExhausted = true;
      localChar.energyPool!.notifyInsufficientEnergy({
        abilityId: "sprint",
        demandedAmount: 650,
        isBurst: false,
        unit: "W/s",
        registry: localChar.properties,
      });

      const mockLoop9W: any = {
        arena: sim.arena,
        players: new Map([["keyboard", { id: "keyboard", character: localChar, color: "#f59e0b" }]]),
        playerManager: { baseCharacter: localChar, players: new Map([["keyboard", { id: "keyboard", character: localChar, color: "#f59e0b" }]]) },
        allCharacters: [localChar],
        objects: [],
      };

      // Server has 9000 J max stamina, 0.20 threshold, still exhausted at 1500 J (< 1800 J)
      LocalPlayerNetReconciler.reconcileLocalCharacterStats(mockLoop9W, clientA, {
        id: clientA.clientId!,
        x: 10,
        y: 10,
        z: 0,
        vx: 0,
        vy: 0,
        color: "#f59e0b",
        radius: 0.44,
        maxStaminaSeconds: 9000,
        currentStaminaSeconds: 1500,
        recoveryThresholdRatio: 0.20,
        isExhausted: true,
      } as any);

      const syncedMax = localChar.energyPool!.getMaxStamina(localChar.properties);
      const syncedCur = localChar.energyPool!.getCurrentStamina(localChar.properties);
      assert(
        Math.abs(syncedMax - 9000) < 1.0 &&
          localChar.energyPool!.isExhausted === true &&
          syncedCur < syncedMax * localChar.energyPool!.recoveryThresholdRatio,
        `9W-3a: Local client adopted server maxStamina=9000 while staying below recovery threshold while server exhausted (max=${syncedMax}, cur=${syncedCur.toFixed(1)}, exhausted=${localChar.energyPool!.isExhausted})`
      );

      // Server crosses 1800 J threshold and sets isExhausted: false
      LocalPlayerNetReconciler.reconcileLocalCharacterStats(mockLoop9W, clientA, {
        id: clientA.clientId!,
        x: 10,
        y: 10,
        z: 0,
        vx: 0,
        vy: 0,
        color: "#f59e0b",
        radius: 0.44,
        maxStaminaSeconds: 9000,
        currentStaminaSeconds: 1850,
        recoveryThresholdRatio: 0.20,
        isExhausted: false,
      } as any);

      assert(
        localChar.energyPool!.isExhausted === false && localChar.energyPool!.lastInsufficientAlert === null,
        `9W-3b: Local client cleared exhaustion and stale alert immediately when server reported isExhausted=false`
      );
    }

    // 9W-4: WorldConfig serializeCharacter + applyCharacterConfig round-trips recoveryThresholdRatio
    {
      const pfRound = pm9w.get("prefab_player")!;
      const charA = pfRound.instantiate({ x: 5, y: 5, z: 0 }, sim.arena) as Character;
      charA.energyPool!.recoveryThresholdRatio = 0.35;
      const serialized = JSON.parse(JSON.stringify(serializeCharacter(charA)));
      const charB = new Character({ id: "round_9w4", x: 5, y: 5 });
      applyCharacterConfig(charB, serialized);
      assert(
        Math.abs(charB.energyPool!.recoveryThresholdRatio - 0.35) < 0.001,
        `9W-4: WorldConfig serialized & restored recoveryThresholdRatio=${charB.energyPool!.recoveryThresholdRatio}`
      );
    }
  }

  // 9X. Telepath Standalone Telepunch Module (Empty-Handed Gate, Focal Offset + Outward Wave, 3-Layer Vertical Span, Bullet Deflection & Online Sync)
  {
    const { PrefabManager } = await import("../src/engine/prefab/PrefabManager.js");
    const { BulletManager } = await import("../src/engine/bullet/BulletManager.js");
    const { TelepunchCapability } = await import("../src/character/capabilities/TelepunchCapability.js");
    const { TelepunchModule } = await import("../src/character/TelepunchModule.js");
    const { ClientActionDispatcher } = await import("../src/network/ClientActionDispatcher.js");
    const { serializePrefab, serializeCharacter, applyCharacterConfig } = await import("../src/config/WorldConfig.js");

    const pm9x = new PrefabManager();
    pm9x.loadFromConfig(JSON.parse(JSON.stringify(sim.prefabManager.getAll().map(serializePrefab))));

    const flyerPrefab = pm9x.get("prefab_flyer_character")!;
    const playerPrefab = pm9x.get("prefab_player")!;

    // 9X-1: Telepath starts with MeleeModule disabled & standalone TelepunchModule enabled + empty-handed gate
    {
      const telepath = flyerPrefab.instantiate({ x: 10, y: 10, z: 0 }, sim.arena) as Character;
      const targetRock = new GameObject({
        id: "rock_9x1",
        name: "Rock9X1",
        position: { x: 11.4, y: 10, z: 0 },
        velocity: { x: 0, y: 0 },
        mass: 1.5,
        colliderRadius: 0.3,
        hasRigidbody: true,
        hasCollider: true,
        hasVerticalPosition: true,
        hasGravity: true,
      });
      const heldApple = new GameObject({
        id: "apple_9x1",
        name: "Apple9X1",
        position: { x: 10.6, y: 10, z: 0.4 },
        mass: 0.35,
        colliderRadius: 0.25,
        hasRigidbody: true,
        hasCollider: true,
        hasVerticalPosition: true,
      });

      assert(
        Boolean(telepath.meleeModule) &&
          telepath.meleeModule!.enabled === false &&
          Boolean(telepath.telepunchModule) &&
          telepath.telepunchModule!.enabled === true &&
          Math.abs(telepath.telepunchModule!.getStartOffset(telepath.properties) - 0.75) < 0.01 &&
          telepath.telepunchModule!.verticalLayerSpan === 1 &&
          telepath.telepunchModule!.requireEmptyHanded === true &&
          telepath.telepunchModule!.deflectBullets === true,
        `9X-1a: Telepath initialized with disabled meleeModule and standalone TelepunchModule (offset=${telepath.telepunchModule?.getStartOffset(telepath.properties)}, layers=3, requireEmpty=${telepath.telepunchModule?.requireEmptyHanded})`
      );

      // Gate while telekineticTarget is active
      telepath.telekineticTarget = heldApple;
      (heldApple as any).telekinesedBy = telepath;
      const stamBeforeTk = telepath.energyPool!.getCurrentStamina(telepath.properties);
      const wTk = telepath.telepunch({ x: 1, y: 0 }, sim.arena, performance.now(), { bypassCooldown: true });
      assert(
        wTk === null &&
          telepath.telepunchModule!.activeWaves.length === 0 &&
          Math.abs(telepath.energyPool!.getCurrentStamina(telepath.properties) - stamBeforeTk) < 0.001,
        "9X-1b: Telepunch blocked and spent 0 stamina while telekineticTarget is held"
      );

      // Gate while heldObject is active
      telepath.telekineticTarget = null;
      (heldApple as any).telekinesedBy = null;
      telepath.heldObject = heldApple;
      heldApple.isHeld = true;
      heldApple.heldBy = telepath;
      const wHeld = telepath.telepunch({ x: 1, y: 0 }, sim.arena, performance.now(), { bypassCooldown: true });
      assert(
        wHeld === null && telepath.telepunchModule!.activeWaves.length === 0,
        "9X-1c: Telepunch blocked while holding an object in hands"
      );

      // Empty-handed releases the gate immediately
      telepath.heldObject = null;
      heldApple.isHeld = false;
      heldApple.heldBy = null;
      const t0 = performance.now();
      const wFree = telepath.telepunch({ x: 1, y: 0 }, sim.arena, t0, { bypassCooldown: true });
      for (let i = 1; i <= 10; i++) {
        TelepunchCapability.actuate(telepath, 1 / 60, [targetRock], sim.arena, null, t0 + i * 16.67);
      }
      assert(
        wFree !== null && targetRock.velocity.x > 1.0,
        `9X-1d: Telepunch fired immediately once empty-handed and pushed rock outward (rock vx=${targetRock.velocity.x.toFixed(2)})`
      );
    }

    // 9X-2: Focal offset + outward radiating propagation, projectile reversal, moderate damage, and rear exclusion
    {
      const telepath = flyerPrefab.instantiate({ x: 10, y: 10, z: 0 }, sim.arena) as Character;
      const incomingRock = new GameObject({
        id: "rock_9x2",
        name: "IncomingRock",
        position: { x: 12.2, y: 10.6, z: 0 }, // further out in +X arc
        velocity: { x: -12, y: 0 },
        mass: 1.2,
        colliderRadius: 0.28,
        hasRigidbody: true,
        hasCollider: true,
        hasVerticalPosition: true,
        hasGravity: true,
      });
      const nearEnemy = playerPrefab.instantiate({ x: 11.4, y: 10.2, z: 0 }, sim.arena) as Character;
      const farEnemy = playerPrefab.instantiate({ x: 12.8, y: 10.0, z: 0 }, sim.arena) as Character;
      const rearBystander = playerPrefab.instantiate({ x: 8.8, y: 10.0, z: 0 }, sim.arena) as Character;
      const farHpBefore = farEnemy.healthModule!.getCurrentHp(farEnemy.properties);
      const rearHpBefore = rearBystander.healthModule!.getCurrentHp(rearBystander.properties);

      const tStart = performance.now();
      const wave = telepath.telepunch({ x: 1, y: 0 }, sim.arena, tStart, { bypassCooldown: true })!;
      assert(
        Math.abs(wave.originX - (telepath.position.x + 0.75)) < 0.01 &&
          Math.abs(wave.originY - telepath.position.y) < 0.01 &&
          Math.abs(farEnemy.velocity.x) < 0.001,
        `9X-2a: Wave originated at short focal offset (${wave.originX.toFixed(2)}, ${wave.originY.toFixed(2)}) before hitting distant targets`
      );

      // Step 2 frames: hits nearEnemy (~0.65m from origin) before farEnemy (~2.05m from origin)
      const entities9x2 = [incomingRock, nearEnemy, farEnemy, rearBystander];
      TelepunchCapability.actuate(telepath, 1 / 60, entities9x2, sim.arena, null, tStart + 16.67);
      TelepunchCapability.actuate(telepath, 1 / 60, entities9x2, sim.arena, null, tStart + 33.33);
      assert(
        nearEnemy.velocity.x > 1.0 && Math.abs(farEnemy.velocity.x) < 0.001,
        `9X-2b: Near enemy hit as wave expands before reaching far enemy (nearVx=${nearEnemy.velocity.x.toFixed(2)}, farVx=${farEnemy.velocity.x.toFixed(2)})`
      );

      // Continue propagating wave across full travel duration
      for (let step = 3; step <= 16; step++) {
        TelepunchCapability.actuate(telepath, 1 / 60, entities9x2, sim.arena, null, tStart + step * 16.67);
      }
      const damageTaken = farHpBefore - farEnemy.healthModule!.getCurrentHp(farEnemy.properties);
      assert(
        incomingRock.velocity.x > 2.0 &&
          farEnemy.velocity.x > 1.5 &&
          damageTaken > 0.5 &&
          damageTaken < 25.0 &&
          Math.abs(rearBystander.velocity.x) < 0.001 &&
          Math.abs(rearBystander.healthModule!.getCurrentHp(rearBystander.properties) - rearHpBefore) < 0.001,
        `9X-2c: Outward wave reversed rock (vx=${incomingRock.velocity.x.toFixed(2)}), pushed far enemy (vx=${farEnemy.velocity.x.toFixed(2)}, dmg=${damageTaken.toFixed(2)}), and spared rear bystander`
      );
    }

    // 9X-3: 3-Layer vertical span (layer below, current layer, layer above) + bullet deflection, excluding layer +3
    {
      const localBm = new BulletManager();
      const telepath = flyerPrefab.instantiate({ x: 10, y: 10, z: 1.0 }, sim.arena) as Character; // hovering at layer 1
      const layer0Target = playerPrefab.instantiate({ x: 11.7, y: 10.0, z: 0.0 }, sim.arena) as Character; // layer below
      const layer1Target = playerPrefab.instantiate({ x: 11.7, y: 10.4, z: 1.0 }, sim.arena) as Character; // same layer
      const layer2Target = playerPrefab.instantiate({ x: 11.7, y: 9.6, z: 2.0 }, sim.arena) as Character;  // layer above
      const layer3Target = playerPrefab.instantiate({ x: 11.7, y: 10.0, z: 3.0 }, sim.arena) as Character; // 2 layers above (excluded)

      localBm.bullets.push(
        {
          id: "b_9x3_z0",
          x: 11.8,
          y: 10.1,
          z: 0.2, // layer below
          vx: -20,
          vy: 0,
          vz: 0,
          damage: 12,
          bulletMass: 0.05,
          bulletSpeed: 20,
          color: "#f59e0b",
          shooterId: "enemy_shooter",
          lifeTime: 0.1,
          maxLifeTime: 4.0,
          trail: [],
        },
        {
          id: "b_9x3_z2",
          x: 11.8,
          y: 9.9,
          z: 2.0, // layer above
          vx: -20,
          vy: 0,
          vz: 0,
          damage: 12,
          bulletMass: 0.05,
          bulletSpeed: 20,
          color: "#f59e0b",
          shooterId: "enemy_shooter",
          lifeTime: 0.1,
          maxLifeTime: 4.0,
          trail: [],
        },
        {
          id: "b_9x3_z3",
          x: 11.8,
          y: 10.0,
          z: 3.0, // outside 3-layer span
          vx: -20,
          vy: 0,
          vz: 0,
          damage: 12,
          bulletMass: 0.05,
          bulletSpeed: 20,
          color: "#f59e0b",
          shooterId: "enemy_shooter",
          lifeTime: 0.1,
          maxLifeTime: 4.0,
          trail: [],
        }
      );

      const tStart = performance.now();
      telepath.telepunch({ x: 1, y: 0 }, sim.arena, tStart, { bypassCooldown: true });
      const layerTargets = [layer0Target, layer1Target, layer2Target, layer3Target];
      for (let step = 1; step <= 14; step++) {
        TelepunchCapability.actuate(telepath, 1 / 60, layerTargets, sim.arena, localBm, tStart + step * 16.67);
      }

      const bZ0 = localBm.bullets.find((b) => b.id === "b_9x3_z0")!;
      const bZ2 = localBm.bullets.find((b) => b.id === "b_9x3_z2")!;
      const bZ3 = localBm.bullets.find((b) => b.id === "b_9x3_z3")!;
      const expectedTeleId = telepath.playerId || telepath.id;
      assert(
        layer0Target.velocity.x > 1.5 &&
          layer1Target.velocity.x > 1.5 &&
          layer2Target.velocity.x > 1.5 &&
          Math.abs(layer3Target.velocity.x) < 0.001 &&
          bZ0.vx > 10 &&
          bZ0.shooterId === expectedTeleId &&
          bZ0.color === "#c084fc" &&
          bZ2.vx > 10 &&
          bZ2.shooterId === expectedTeleId &&
          Math.abs(bZ3.vx - -20) < 0.01,
        `9X-3: 3-layer Telepunch hit z=0 (${layer0Target.velocity.x.toFixed(2)}), z=1 (${layer1Target.velocity.x.toFixed(2)}), z=2 (${layer2Target.velocity.x.toFixed(2)}), spared z=3 (${layer3Target.velocity.x.toFixed(2)}), and deflected bullets on layers 0 & 2 while sparing z=3`
      );
    }

    // 9X-4: Server authoritative Telepunch rejects while holding TK target and propagates wave + deflects bullets on adjacent layer when empty-handed
    {
      roomManager.applyPrefabToServerCharacter(sCharB, "prefab_flyer_character");
      roomManager.applyPrefabToServerCharacter(sCharA, "prefab_player");
      sCharA.releaseAllGrabs(sim.arena);
      sCharB.releaseAllGrabs(sim.arena);
      sCharB.position.x = 12.0;
      sCharB.position.y = 10.0;
      sCharB.position.z = 1.0; // Telepath hovering 1 layer up
      if (sCharB.flightModule) {
        sCharB.flightModule.enabled = true;
        sCharB.flightModule.isActivelyFlying = true;
      }
      sCharA.position.x = 13.6;
      sCharA.position.y = 9.3;
      sCharA.position.z = 0.0; // Opponent 1 layer below
      sCharA.velocity.x = 0;
      sCharA.velocity.y = 0;

      const tkHeldRock = new GameObject({
        id: "rock_9x4_tk",
        name: "TkRock9X4",
        position: { x: 11.2, y: 10.0, z: 1.0 },
        mass: 0.8,
        colliderRadius: 0.25,
        hasRigidbody: true,
        hasCollider: true,
        hasVerticalPosition: true,
      });
      sim.objects.push(tkHeldRock);
      sCharB.telekineticTarget = tkHeldRock;
      (tkHeldRock as any).telekinesedBy = sCharB;
      sim.arena.entities = [...sim.allCharacters, ...sim.objects];

      sCharB.telepunchModule!.lastFireTime = -9999;
      const tpTimeBeforeTk = sCharB.telepunchModule!.lastVisualTime;
      ClientActionDispatcher.dispatchTelepunch(
        (act) => clientB.queueReliableAction(act),
        false,
        "keyboard",
        sim.currentTick + 1,
        14.0,
        10.0,
        { x: 1, y: 0 },
        { x: sCharB.position.x + 0.75, y: sCharB.position.y, z: sCharB.position.z }
      );
      await wait(90);
      assert(
        sCharB.telepunchModule!.lastVisualTime === tpTimeBeforeTk && Math.abs(sCharA.velocity.x) < 0.05,
        "9X-4a: Server ignored Telepunch while holding telekinetic target"
      );

      // Release TK target, inject a server bullet on layer above (z=2.0), and dispatch Telepunch
      sCharB.releaseAllGrabs(sim.arena);
      sCharB.position.z = 1.0;
      sCharB.verticalVelocity = 0;
      sim.bulletManager.clear();
      sim.bulletManager.bullets.push({
        id: "srv_bullet_9x4",
        x: 13.4,
        y: 10.3,
        z: 2.0,
        vx: -18,
        vy: 0,
        vz: 0,
        damage: 10,
        bulletMass: 0.05,
        bulletSpeed: 18,
        color: "#f59e0b",
        shooterId: sCharA.playerId,
        lifeTime: 0.1,
        maxLifeTime: 4.0,
        trail: [],
      });

      sCharB.telepunchModule!.lastFireTime = -9999;
      (sCharB as any)._lastServerTelepunchTime = 0;
      ClientActionDispatcher.dispatchTelepunch(
        (act) => clientB.queueReliableAction(act),
        false,
        "keyboard",
        sim.currentTick + 1,
        14.0,
        10.0,
        { x: 1, y: 0 },
        { x: sCharB.position.x + 0.75, y: sCharB.position.y, z: sCharB.position.z }
      );
      await waitUntil(
        () =>
          sCharB.telepunchModule!.lastVisualTime > tpTimeBeforeTk &&
          sCharA.velocity.x > 1.0 &&
          Boolean(sim.bulletManager.bullets.find((b) => b.id === "srv_bullet_9x4" && b.vx > 10)),
        1500,
        "9X-4b: Server executed Telepunch once empty-handed, pushed opponent on layer below, and deflected bullet on layer above"
      );
      await waitUntil(
        () => Boolean(latestSnapA?.characters?.find((c) => c.id === sCharB.id && (c.lastTelepunchTime ?? 0) > tpTimeBeforeTk)),
        1000,
        "9X-4c: Telemetry broadcasted lastTelepunchTime to remote client"
      );

      sim.bulletManager.clear();
      sim.objects = sim.objects.filter((o) => o !== tkHeldRock);
      sim.arena.entities = [...sim.allCharacters, ...sim.objects];
    }

    // 9X-5: WorldConfig serializeCharacter + applyCharacterConfig preserves hasTelepunch and all TelepunchModule fields
    {
      const tele = flyerPrefab.instantiate({ x: 5, y: 5, z: 0 }, sim.arena) as Character;
      tele.telepunchModule!.startOffsetProp.set(0.9, tele.properties);
      tele.telepunchModule!.arcAngleDegProp.set(150, tele.properties);
      tele.telepunchModule!.damageMultiplierProp.set(0.35, tele.properties);
      tele.telepunchModule!.verticalLayerSpan = 2;
      const serialized = JSON.parse(JSON.stringify(serializeCharacter(tele)));
      const restored = new Character({ id: "round_9x5", x: 5, y: 5 });
      applyCharacterConfig(restored, serialized);
      assert(
        serialized.hasTelepunch === true &&
          restored.telepunchModule !== null &&
          Math.abs(restored.telepunchModule.getStartOffset(restored.properties) - 0.9) < 0.01 &&
          Math.abs(restored.telepunchModule.getArcAngleDeg(restored.properties) - 150) < 0.01 &&
          Math.abs(restored.telepunchModule.getDamageMultiplier(restored.properties) - 0.35) < 0.01 &&
          restored.telepunchModule.verticalLayerSpan === 2 &&
          restored.telepunchModule.requireEmptyHanded === true &&
          restored.telepunchModule.deflectBullets === true,
        "9X-5: WorldConfig serialized & restored hasTelepunch and all TelepunchModule fields"
      );
    }

    // 9X-6: Discrete 3-layer cylinder uniformity when hovering high inside Layer 2, focal overlap, wall-clock drift resilience, and smooth ease-out deceleration
    {
      // 9X-6a: Telepath hovering high in Layer 2 (z=1.82 -> previously failed |0 - 1.82| <= 1.5!) pushes Layer 1, 2, and 3 targets at the SAME outer X=13.8 and spares Layer 4 (z=3.0)
      const telepath = flyerPrefab.instantiate({ x: 10, y: 10, z: 1.82 }, sim.arena) as Character;
      const makeRock = (id: string, x: number, y: number, z: number) =>
        new GameObject({
          id,
          name: id,
          position: { x, y, z },
          velocity: { x: 0, y: 0 },
          mass: 1.2,
          colliderRadius: 0.28,
          hasRigidbody: true,
          hasCollider: true,
          hasVerticalPosition: true,
          hasGravity: true,
        });

      const rL1 = makeRock("rock_9x6_l1", 13.8, 10.0, 0.0);
      const rL2Lo = makeRock("rock_9x6_l2lo", 13.8, 10.0, 1.0);
      const rL2Hi = makeRock("rock_9x6_l2hi", 13.8, 10.0, 1.92);
      const rL3Lo = makeRock("rock_9x6_l3lo", 13.8, 10.0, 2.0);
      const rL3Hi = makeRock("rock_9x6_l3hi", 13.8, 10.0, 2.85);
      const rL4 = makeRock("rock_9x6_l4", 13.8, 10.0, 3.0);

      // Focal overlap rock on Layer 1 slightly behind focal origin (originX = 10.75, rock at 10.60, radius=0.30)
      const rFocal = makeRock("rock_9x6_focal", 10.60, 10.0, 0.0);
      // Distant Layer 1 rock tested under simulated +2000ms wall-clock hitch
      const rDistant = makeRock("rock_9x6_distant", 14.2, 10.0, 0.0);

      const entities9x6 = [rL1, rL2Lo, rL2Hi, rL3Lo, rL3Hi, rL4, rFocal, rDistant];
      const tStart = performance.now();
      const wave = telepath.telepunch({ x: 1, y: 0 }, sim.arena, tStart, { bypassCooldown: true })!;
      assert(
        wave.originLayer === 2 && wave.minLayer === 1 && wave.maxLayer === 3,
        `9X-6a(meta): Hovering at z=1.82 spans discrete 3-layer cylinder L${wave.minLayer}..L${wave.maxLayer} (originLayer=${wave.originLayer})`
      );

      // Step 25 frames (~0.42s) while injecting +2000ms wall-clock jump to verify dt-driven sweep cannot miss targets
      for (let step = 1; step <= 25; step++) {
        TelepunchCapability.actuate(telepath, 1 / 60, entities9x6, sim.arena, null, tStart + 2000 + step * 16.67);
      }

      assert(
        rL1.velocity.x > 1.0 &&
          rL2Lo.velocity.x > 1.0 &&
          rL2Hi.velocity.x > 1.0 &&
          rL3Lo.velocity.x > 1.0 &&
          rL3Hi.velocity.x > 1.0 &&
          Math.abs(rL4.velocity.x) < 0.001,
        `9X-6a: Uniform 3-layer cylinder pushed L1 (vx=${rL1.velocity.x.toFixed(2)}), L2 (vx=${rL2Lo.velocity.x.toFixed(2)}/${rL2Hi.velocity.x.toFixed(2)}), L3 (vx=${rL3Lo.velocity.x.toFixed(2)}/${rL3Hi.velocity.x.toFixed(2)}) and spared L4 (vx=${rL4.velocity.x.toFixed(2)})`
      );

      assert(
        rFocal.velocity.x > 1.0 && rDistant.velocity.x > 1.0,
        `9X-6b: Focal-overlap rock (vx=${rFocal.velocity.x.toFixed(2)}) and distant rock under +2000ms clock hitch (vx=${rDistant.velocity.x.toFixed(2)}) both pushed reliably`
      );

      // 9X-6c: Ease-out deceleration (strictly decreasing radial step deltas), gentle visual tail drift, and clean expiration
      const m0 = TelepunchModule.evaluateWaveMotion(0.0, 6.75, 13.0);
      const m1 = TelepunchModule.evaluateWaveMotion(m0.activeDurationSec * 0.25, 6.75, 13.0);
      const m2 = TelepunchModule.evaluateWaveMotion(m0.activeDurationSec * 0.50, 6.75, 13.0);
      const m3 = TelepunchModule.evaluateWaveMotion(m0.activeDurationSec * 0.75, 6.75, 13.0);
      const mEnd = TelepunchModule.evaluateWaveMotion(m0.activeDurationSec, 6.75, 13.0);
      const mTail = TelepunchModule.evaluateWaveMotion(m0.activeDurationSec + m0.fadeTailSec * 0.5, 6.75, 13.0);
      const d1 = m1.physicsDist - m0.physicsDist;
      const d2 = m2.physicsDist - m1.physicsDist;
      const d3 = m3.physicsDist - m2.physicsDist;
      const d4 = mEnd.physicsDist - m3.physicsDist;

      // Advance wave to past totalDurationSec and confirm clean cleanup
      const remainingSteps = Math.ceil((wave.totalDurationSec - wave.ageSec + 0.05) * 60);
      for (let s = 0; s < remainingSteps; s++) {
        TelepunchCapability.actuate(telepath, 1 / 60, entities9x6, sim.arena, null, tStart + 3000 + s * 16.67);
      }

      assert(
        d1 > d2 &&
          d2 > d3 &&
          d3 > d4 &&
          Math.abs(mEnd.physicsDist - 6.75) < 0.001 &&
          mTail.physicsDist === mEnd.physicsDist &&
          mTail.visualDist > mEnd.physicsDist &&
          telepath.telepunchModule!.activeWaves.length === 0,
        `9X-6c: Wave eased out smoothly (deltas ${d1.toFixed(2)}>${d2.toFixed(2)}>${d3.toFixed(2)}>${d4.toFixed(2)}), drifted visually in fade tail (${mTail.visualDist.toFixed(2)} > ${mEnd.physicsDist.toFixed(2)}), and cleaned up cleanly`
      );
    }
  }

  // 9Y. Split-Screen Remote Player Visibility Consistency, Authoritative RTT, Weak-Connection Warning & Server Auto-Kick
  {
    const { Renderer } = await import("../src/engine/Renderer.js");

    // 9Y-1: Split-screen (2P & 3P quadrants) renders remote online players consistently, and cold-buffer sync updates position immediately
    {
      const noopGrad = () => ({ addColorStop: () => {} });
      const fakeCtx = new Proxy(
        {
          canvas: { width: 1200, height: 800 },
          measureText: (txt: string) => ({ width: (txt?.length || 1) * 7 }),
          createLinearGradient: noopGrad,
          createRadialGradient: noopGrad,
        } as any,
        {
          get(target, prop) {
            if (prop in target) return target[prop];
            return () => {};
          },
          set(target, prop, value) {
            target[prop] = value;
            return true;
          },
        }
      ) as CanvasRenderingContext2D;

      const renderer = new Renderer(fakeCtx);
      const localP1 = new Character({ id: "p1", playerId: "keyboard", playerNumber: 1, x: 5, y: 5 });
      const localP2 = new Character({ id: "p2", playerId: "gamepad-0", playerNumber: 2, x: 7, y: 5 });
      const localP3 = new Character({ id: "p3", playerId: "gamepad-1", playerNumber: 3, x: 9, y: 5 });
      const remotePhone = new Character({
        id: "client_phone_1",
        playerId: "client_phone_1",
        playerNumber: 4,
        x: 11,
        y: 6,
        controllerType: "remote",
        role: "remote_player",
      });
      (remotePhone as any).isRemotePlayer = true;
      remotePhone.serverCharId = "client_phone_1";

      const seenSceneCharCounts: Character[][] = [];
      let waitingQuadrantChars: Character[] = [];
      const origRenderScene = (renderer as any).renderArenaScene.bind(renderer);
      (renderer as any).renderArenaScene = function (...args: any[]) {
        seenSceneCharCounts.push([...args[1]]);
        return origRenderScene.apply(this, args);
      };
      (renderer as any).drawViewportHeader = () => {};
      (renderer as any).renderWaitingQuadrant = (_arena: any, _vp: any, chars: Character[]) => {
        waitingQuadrantChars = [...chars];
      };

      // Mock drawFloorGrid/WallRoofPass/etc. or intercept before draw? origRenderScene runs cleanly with Proxy ctx!
      const view1 = { playerNumber: 1, playerName: "P1", playerColor: "#f59e0b", isKeyboard: true, character: localP1 };
      const view2 = { playerNumber: 2, playerName: "P2", playerColor: "#06b6d4", isKeyboard: false, character: localP2 };
      const view3 = { playerNumber: 3, playerName: "P3", playerColor: "#a855f7", isKeyboard: false, character: localP3 };
      const remoteOvr = new Map([[remotePhone.playerId, { x: 11.5, y: 6.2, z: 0, facingAngle: 0, isClimbing: false }]]);

      renderer.renderSplitScreen(
        sim.arena,
        [view1, view2],
        [],
        null,
        remoteOvr,
        undefined,
        false,
        null,
        null,
        [localP1, localP2, remotePhone]
      );
      assert(
        seenSceneCharCounts.length === 2 &&
          seenSceneCharCounts.every((chars) => chars.includes(remotePhone) && chars.includes(localP1) && chars.includes(localP2)),
        "9Y-1a: 2-player split-screen passed remote phone player to BOTH viewports"
      );

      seenSceneCharCounts.length = 0;
      renderer.renderSplitScreen(
        sim.arena,
        [view1, view2, view3],
        [],
        null,
        remoteOvr,
        undefined,
        false,
        null,
        null,
        [localP1, localP2, localP3, remotePhone]
      );
      assert(
        seenSceneCharCounts.length === 3 &&
          seenSceneCharCounts.every((chars) => chars.includes(remotePhone)) &&
          waitingQuadrantChars.includes(remotePhone),
        "9Y-1b: 3-player quadrant split-screen passed remote phone player to all 3 viewports and waiting minimap"
      );

      // Cold-buffer fallback in RemotePlayerNetReconciler.syncRemoteCharacterState
      const coldPm = new PlayerManager({
        arena: sim.arena,
        inputManager: { isKeyboardActive: false, isTouchActive: false } as any,
        character: localP1,
      });
      const { RemoteEntityInterpolator } = await import("../src/engine/physics/RemoteEntityInterpolator.js");
      const coldLoop: any = {
        arena: sim.arena,
        playerManager: coldPm,
        interpolator: new RemoteEntityInterpolator(),
        players: coldPm.players,
        objects: [],
        get allCharacters() {
          return coldPm.allCharacters;
        },
      };
      RemotePlayerNetReconciler.syncRemoteCharacterState(coldLoop, {
        id: "client_phone_cold",
        x: 12,
        y: 12,
        z: 0,
        vx: 0,
        vy: 0,
        facingAngle: 0,
      } as any);
      RemotePlayerNetReconciler.syncRemoteCharacterState(coldLoop, {
        id: "client_phone_cold",
        x: 15.25,
        y: 13.75,
        z: 1.0,
        vx: 4.0,
        vy: 1.5,
        facingAngle: 0.4,
      } as any);
      const syncedColdChar = coldPm.remotePlayers.get("client_phone_cold")!;
      assert(
        Math.abs(syncedColdChar.position.x - 15.25) < 0.01 &&
          Math.abs(syncedColdChar.position.y - 13.75) < 0.01 &&
          Math.abs(syncedColdChar.position.z - 1.0) < 0.01,
        `9Y-1c: Cold interpolator buffer updated remote player position immediately (${syncedColdChar.position.x.toFixed(2)}, ${syncedColdChar.position.y.toFixed(2)}, z=${syncedColdChar.position.z.toFixed(2)})`
      );
    }

    // 9Y-2: Server RTT measurement ignores cross-clock clientTimestamp and uses server_ping -> server_pong
    const srvClientB = roomManager.clients.get(clientB.clientId!)!;
    {
      srvClientB.lastPingMs = 0;
      srvClientB.smoothedPingMs = 0;
      srvClientB.pendingServerPingId = null;
      srvClientB.pendingServerPingSentAt = null;
      (clientB as any).ws.send(JSON.stringify({ type: "ping", clientTimestamp: 12345 }));
      await wait(60);
      assert(
        srvClientB.smoothedPingMs < 1000,
        `9Y-2a: Client ping with mismatched clock timestamp did not corrupt server RTT (smoothedPingMs=${srvClientB.smoothedPingMs})`
      );

      roomManager.evaluateClientConnections(Date.now());
      await waitUntil(() => srvClientB.pendingServerPingId === null && srvClientB.smoothedPingMs > 0, 1000, "server_ping/server_pong RTT probe");
      assert(
        srvClientB.smoothedPingMs > 0 && srvClientB.smoothedPingMs < 250,
        `9Y-2b: Server server_ping -> server_pong measured valid RTT (${srvClientB.smoothedPingMs} ms)`
      );
    }

    // 9Y-3: Poor connection triggers warning banner state on client and recovers cleanly when connection improves
    const savedHealthCfg = { ...roomManager.connectionHealthConfig };
    {
      roomManager.connectionHealthConfig = {
        ...savedHealthCfg,
        warnPingMs: 120,
        kickPingMs: 350,
        warnSilenceMs: 2500,
        kickSilenceMs: 6000,
        kickGraceMs: 450,
      };
      const t0 = Date.now();
      srvClientB.lastSeen = t0;
      srvClientB.smoothedPingMs = 210;
      srvClientB.lastPingMs = 210;
      srvClientB.pendingServerPingSentAt = null;
      roomManager.evaluateClientConnections(t0);

      await waitUntil(
        () => clientB.connectionQuality === "poor" && Boolean(clientB.connectionWarningReason),
        1000,
        "9Y-3a: Client B received poor-connection warning"
      );
      assert(
        clientB.status === "connected" &&
          clientB.connectionQuality === "poor" &&
          roomManager.clients.has(clientB.clientId!),
        `9Y-3a: Poor connection warned Client B ("${clientB.connectionWarningReason}") without kicking`
      );

      // Connection recovers
      srvClientB.smoothedPingMs = 25;
      srvClientB.lastPingMs = 25;
      srvClientB.lastSeen = Date.now();
      roomManager.evaluateClientConnections(Date.now());
      await waitUntil(
        () => clientB.connectionQuality === "good" && clientB.connectionWarningReason === null,
        1000,
        "9Y-3b: Client B connection quality recovered to good"
      );
      assert(
        clientB.connectionQuality === "good",
        "9Y-3b: Client B recovered from poor warning back to good"
      );
    }

    // 9Y-4: Critical connection shows countdown warning and then kicks client & evicts character from all views
    {
      const kickedClientBId = clientB.clientId!;
      let kickedInfo: { code: string; reason: string; pingMs: number } | null = null;
      let leftIdsOnA: string[] = [];
      clientB.onKicked = (info) => { kickedInfo = info; };
      const prevOnLeft = clientA.onPlayerLeft;
      clientA.onPlayerLeft = (cid) => {
        leftIdsOnA.push(cid);
        prevOnLeft?.(cid);
      };

      const tCrit = Date.now();
      srvClientB.lastSeen = tCrit;
      srvClientB.smoothedPingMs = 520;
      srvClientB.lastPingMs = 520;
      srvClientB.pendingServerPingSentAt = null;
      srvClientB.criticalSinceMs = null;

      // 1st critical evaluation starts grace period & warns client with countdown
      roomManager.evaluateClientConnections(tCrit);
      await waitUntil(
        () => clientB.connectionQuality === "critical" && (clientB.kickCountdownMs ?? 0) > 0,
        1000,
        "9Y-4a: Client B received critical warning with kick countdown"
      );
      assert(
        clientB.connectionQuality === "critical" && roomManager.clients.has(kickedClientBId),
        `9Y-4a: Critical warning active before grace expires ("${clientB.connectionWarningReason}")`
      );

      // Re-apply simulated high lag right before grace expires & trigger kick check
      srvClientB.lastSeen = tCrit + 550;
      srvClientB.smoothedPingMs = 520;
      srvClientB.lastPingMs = 520;
      roomManager.evaluateClientConnections(tCrit + 550);

      await waitUntil(
        () =>
          kickedInfo !== null &&
          clientB.status === "disconnected" &&
          !sim.characters.has(kickedClientBId) &&
          leftIdsOnA.some((id) => id === kickedClientBId || id.startsWith(`${kickedClientBId}:`)),
        1500,
        "9Y-4b: Server kicked degraded Client B, notified client with reason, and evicted character from room"
      );
      assert(
        (kickedInfo as any)?.code === "poor_connection" &&
          Boolean(clientB.lastKickReason) &&
          !roomManager.clients.has(kickedClientBId) &&
          !sim.characters.has(kickedClientBId),
        `9Y-4b: Server evicted degraded Client B cleanly (reason="${(kickedInfo as any)?.reason}")`
      );

      roomManager.connectionHealthConfig = savedHealthCfg;
    }
  }

  // 9Z. Player Display Name Policy — Reject Controller / Hardware / Remote Names & Preserve User Handles
  {
    const { isReservedOrArchetypeName, resolvePlayerDisplayName } = await import("../src/engine/PlayerNamePolicy.js");

    // 9Z-1: Reject Backbone One, Nintendo/Xbox/DualSense controllers, "Remote ...", etc. and preserve real user handles
    const disallowedNames = [
      "Backbone One",
      "Backbone One (Standard Gamep…",
      "Nintendo Switch Pro Controller",
      "Siri Remote",
      "Remote Player 2",
      "Remote",
      "Xbox Wireless Controller (Vendor: 045e Product: 02ea)",
      "Controller #1",
      "8BitDo Pro 2 Gamepad",
    ];
    for (const bad of disallowedNames) {
      assert(
        isReservedOrArchetypeName(bad, prefabManager) === true &&
          resolvePlayerDisplayName(bad, 2, prefabManager) === "Player 2",
        `9Z-1a: Rejected hardware/remote name "${bad}" -> "Player 2"`
      );
    }
    for (const good of ["Alex", "SkyWolf", "Sam99"]) {
      assert(
        isReservedOrArchetypeName(good, prefabManager) === false &&
          resolvePlayerDisplayName(good, 2, prefabManager) === good,
        `9Z-1b: Preserved genuine user-entered handle "${good}"`
      );
    }

    // 9Z-2: PlayerManager never uses gamepad.id ("Backbone One") when spawning controller players, and server enforces it
    const namePm = new PlayerManager({
      arena: sim.arena,
      inputManager: {
        isKeyboardActive: true,
        isKeyboardSuspended: false,
        hasGameViewFocus: true,
        gamepadSlots: new Map(),
        updateCanvasCursorClass: () => {},
      } as any,
    });
    namePm.spawnPlayerWithPrefab("keyboard", "prefab_player", 1);
    const padChar1 = namePm.spawnPlayerWithPrefab("gamepad-0", "prefab_player", 2, 0, "Backbone One (Standard Gamepad)");
    const padChar2 = namePm.spawnGamepadPlayer(1, "Backbone One");
    const padEntry1 = namePm.players.get("gamepad-0")!;
    const padEntry2 = namePm.players.get("gamepad-1")!;
    assert(
      padChar1.name === "Player 2" &&
        padChar1.hasCustomName === false &&
        padEntry1.name === "Player 2" &&
        padChar2.name === "Player 3" &&
        padChar2.hasCustomName === false &&
        padEntry2.name === "Player 3",
      `9Z-2a: Spawning controller players with Backbone One assigned "${padChar1.name}" & "${padChar2.name}" instead of hardware name`
    );

    const expectedSrvName = `Player ${sCharA.playerNumber || 1}`;
    clientA.renamePlayer("Backbone One", "keyboard");
    await waitUntil(() => sCharA.name === expectedSrvName, 1000, "9Z-2b: Server rejected Backbone One rename");
    assert(
      sCharA.name === expectedSrvName && sCharA.hasCustomName === false,
      `9Z-2b: Server rejected controller name rename -> "${sCharA.name}"`
    );
  }

  // 9AA. Dynamic Per-Viewport Control Legends, Unset Hiding, & Per-Variable Visibility Toggles
  {
    const {
      buildDynamicControlLegend,
      renderLegendItemsHtml,
    } = await import("../src/input/schema/ControlLegendBuilder.js");
    const { serializeCharacter, applyCharacterConfig } = await import("../src/config/WorldConfig.js");

    const spawnCreatureCopy = (prefabId: string): Character => {
      const p = prefabManager.get(prefabId);
      assert(Boolean(p && p.archetype instanceof Character), `9AA: Prefab "${prefabId}" exists`);
      const ch = new Character({ x: 5, y: 5, name: p!.name });
      applyCharacterConfig(ch, serializeCharacter(p!.archetype as Character));
      ch.prefabId = prefabId;
      return ch;
    };

    const laserGoat = spawnCreatureCopy("prefab_player");
    const speedBall = spawnCreatureCopy("prefab_speed_ball");
    const telepath = spawnCreatureCopy("prefab_flyer_character");
    const bulker = spawnCreatureCopy("prefab_grower_character");

    // 9AA-1: Distinct creatures produce distinct character- & device-accurate legends
    const goatKbm = buildDynamicControlLegend(laserGoat, "keyboardMouse");
    const goatPad = buildDynamicControlLegend(laserGoat, "gamepad");
    const ballKbm = buildDynamicControlLegend(speedBall, "keyboardMouse");
    const ballPad = buildDynamicControlLegend(speedBall, "gamepad");
    const teleKbm = buildDynamicControlLegend(telepath, "keyboardMouse");
    const bulkKbm = buildDynamicControlLegend(bulker, "keyboardMouse");

    assert(
      goatKbm.some((i) => i.blockType === "laser" && i.varKey === "fireTrigger") &&
        !ballKbm.some((i) => i.blockType === "laser") &&
        !teleKbm.some((i) => i.blockType === "laser"),
      `9AA-1a: Laser controls shown on Laser Goat but omitted on Speed Ball / Telepath`
    );
    assert(
      ballKbm.some((i) => i.blockType === "rollMovement" && i.varKey === "brake") &&
        !goatKbm.some((i) => i.blockType === "rollMovement" && i.varKey === "brake"),
      `9AA-1b: Roll Brake shown on Speed Ball but omitted on Laser Goat`
    );
    assert(
      teleKbm.some((i) => i.blockType === "telekinesis" || i.blockType === "flight" || i.blockType === "telepunch") &&
        bulkKbm.some((i) => i.blockType === "melee" || i.blockType === "grapple"),
      `9AA-1c: Telepath shows TK/Flight/Telepunch & Bulker shows Melee/Grapple`
    );
    assert(
      goatKbm.some((i) => i.device === "keyboardMouse" && i.keys.includes("WASD")) &&
        goatPad.some((i) => i.device === "gamepad" && (i.keys.includes("L-Stick") || i.keys.includes("R-Stick"))) &&
        ballPad.some((i) => i.device === "gamepad"),
      `9AA-1d: Keyboard vs Gamepad legends adapt to active device channel`
    );

    // 9AA-2: All currently unset input variables are strictly hidden
    const unsetTestChar = spawnCreatureCopy("prefab_player");
    unsetTestChar.controlSchema!.keyboardMouse.blocks = [
      {
        type: "walkSprint",
        id: "b_walk",
        enabled: true,
        mode: "wasd",
        moveKeys: { upKey: null, downKey: null, leftKey: null, rightKey: null },
        sprint: { code: null, mode: "hold" },
      },
      {
        type: "melee",
        id: "b_melee",
        enabled: true,
        punch: { code: null },
      },
      {
        type: "laser",
        id: "b_laser",
        enabled: true,
        aimTrigger: { code: null },
        aimMode: "rawDirection",
        fireTrigger: { code: null },
        powerLevel: { source: "none" },
      },
      {
        type: "throw",
        id: "b_throw",
        enabled: true,
        mode: "aimAndFire",
        aimTrigger: { code: null },
        fireTrigger: { code: null },
        cancelTrigger: { code: null },
        throwOverrideTrigger: { code: null },
        arcModulation: { source: "none" },
      },
      {
        type: "facing",
        id: "b_facing",
        enabled: true,
        mode: "fromMovement",
      },
    ];
    unsetTestChar.controlSchema!.gamepad.blocks = [
      {
        type: "cursor",
        id: "gp_cursor",
        enabled: true,
        stick: "none",
        activationMode: "always",
        modeToggleTrigger: { code: null },
        activationTrigger: { code: null },
        recenterTrigger: { code: null },
      },
      {
        type: "throw",
        id: "gp_throw",
        enabled: true,
        mode: "triggerPullForce",
        chargeTrigger: { code: null },
      },
    ];
    const unsetKbmItems = buildDynamicControlLegend(unsetTestChar, "keyboardMouse");
    const unsetPadItems = buildDynamicControlLegend(unsetTestChar, "gamepad");
    assert(
      unsetKbmItems.length === 0 && unsetPadItems.length === 0,
      `9AA-2: Unset inputs (null slots, empty moveKeys, arcModulation=none, powerLevel=none, cursor.stick=none, triggerPullForce without trigger) are all hidden (kbm=${unsetKbmItems.length}, pad=${unsetPadItems.length})`
    );

    // 9AA-3: Toggling visibility per control variable (slots, moveKeys, mouse, scroll, joysticks, triggerPullForce)
    const togChar = spawnCreatureCopy("prefab_player");
    togChar.controlSchema!.keyboardMouse.blocks = [
      {
        type: "walkSprint",
        id: "t_walk",
        enabled: true,
        mode: "walkToMouse",
        forwardTrigger: { code: "MouseRight" },
        reverseKey: "KeyS",
        sprint: { code: "ShiftLeft", mode: "hold", showInLegend: false },
      },
      {
        type: "laser",
        id: "t_laser",
        enabled: true,
        aimTrigger: { code: "MouseRight", gateButtons: ["AltLeft"] },
        aimMode: "mouseWorldPos",
        fireTrigger: { code: "MouseLeft" },
        powerLevel: { source: "mouseWheel" },
      },
      {
        type: "throw",
        id: "t_throw",
        enabled: true,
        mode: "aimAndFire",
        aimTrigger: { code: "MouseRight" },
        fireTrigger: { code: "MouseLeft" },
        arcModulation: { source: "mouseWheel" },
      },
      {
        type: "facing",
        id: "t_facing",
        enabled: true,
        mode: "mouseWorldPos",
      },
    ];
    togChar.controlSchema!.gamepad.blocks = [
      {
        type: "walkSprint",
        id: "gp_t_walk",
        enabled: true,
        mode: "analogStick",
      },
      {
        type: "cursor",
        id: "gp_t_cursor",
        enabled: true,
        stick: "rightStick",
        activationMode: "always",
        modeToggleTrigger: { code: "GamepadRS" },
      },
      {
        type: "throw",
        id: "gp_t_throw",
        enabled: true,
        mode: "triggerPullForce",
        chargeTrigger: { code: "GamepadRT" },
      },
    ];

    const initialKbm = buildDynamicControlLegend(togChar, "keyboardMouse");
    const initialPad = buildDynamicControlLegend(togChar, "gamepad");
    assert(
      !initialKbm.some((i) => i.id === "t_walk:sprint") &&
        initialKbm.some((i) => i.id === "t_walk:walkToMouse") &&
        initialKbm.some((i) => i.id === "t_walk:reverseKey") &&
        initialKbm.some((i) => i.id === "t_laser:powerLevel" && i.keys.includes("Scroll")) &&
        initialKbm.some((i) => i.id === "t_throw:arcModulation" && i.keys.includes("Scroll")) &&
        initialKbm.some((i) => i.id === "t_facing:mouseAim" && i.keys.includes("Mouse")),
      `9AA-3a: KBM mouse/scroll/reverseKey visible when enabled and slot showInLegend=false hidden`
    );
    assert(
      initialPad.some((i) => i.id === "gp_t_walk:analogStick" && i.keys.includes("L-Stick")) &&
        initialPad.some((i) => i.id === "gp_t_cursor:cursorStick" && i.keys.includes("R-Stick")) &&
        initialPad.some((i) => i.id === "gp_t_throw:triggerPullForce" && i.keys.includes("RT Pull")),
      `9AA-3b: Gamepad joysticks (L-Stick, R-Stick) and triggerPullForce appear before hiding`
    );

    // Hide mouse, scroll, joysticks, and triggerPullForce
    (togChar.controlSchema!.keyboardMouse.blocks![0] as any).legendVisibility = { walkToMouse: false, reverseKey: false };
    (togChar.controlSchema!.keyboardMouse.blocks![1] as any).legendVisibility = { mouseAim: false, powerLevel: false };
    (togChar.controlSchema!.keyboardMouse.blocks![2] as any).legendVisibility = { arcModulation: false };
    (togChar.controlSchema!.keyboardMouse.blocks![3] as any).legendVisibility = { mouseAim: false };
    (togChar.controlSchema!.gamepad.blocks![0] as any).legendVisibility = { analogStick: false };
    (togChar.controlSchema!.gamepad.blocks![1] as any).legendVisibility = { cursorStick: false };
    (togChar.controlSchema!.gamepad.blocks![2] as any).legendVisibility = { triggerPullForce: false };

    const hiddenKbm = buildDynamicControlLegend(togChar, "keyboardMouse");
    const hiddenPad = buildDynamicControlLegend(togChar, "gamepad");
    assert(
      !hiddenKbm.some((i) =>
        i.id === "t_walk:walkToMouse" ||
        i.id === "t_walk:reverseKey" ||
        i.id === "t_laser:powerLevel" ||
        i.id === "t_throw:arcModulation" ||
        i.id === "t_facing:mouseAim"
      ),
      `9AA-3c: Toggling legendVisibility=false hides mouse, reverseKey, and scroll wheel inputs`
    );
    assert(
      !hiddenPad.some((i) =>
        i.id === "gp_t_walk:analogStick" ||
        i.id === "gp_t_cursor:cursorStick" ||
        i.id === "gp_t_throw:triggerPullForce"
      ),
      `9AA-3d: Toggling legendVisibility=false hides L-Stick, R-Stick, and triggerPullForce inputs`
    );

    // 9AA-4: Serialization & ControlBlockInheritance round-trip + HTML strip rendering
    const rehydrated = new Character({ x: 5, y: 5, name: "Roundtrip" });
    applyCharacterConfig(rehydrated, serializeCharacter(togChar));
    const rehydratedKbm = buildDynamicControlLegend(rehydrated, "keyboardMouse");
    const rehydratedPad = buildDynamicControlLegend(rehydrated, "gamepad");
    assert(
      !rehydratedKbm.some((i) => i.id === "t_walk:sprint" || i.id === "t_throw:arcModulation") &&
        !rehydratedPad.some((i) => i.id === "gp_t_cursor:cursorStick" || i.id === "gp_t_throw:triggerPullForce"),
      `9AA-4a: showInLegend and legendVisibility persist cleanly across serializeCharacter -> applyCharacterConfig`
    );

    // Check inheritance from a prefab propagates legendVisibility & showInLegend
    const { ControlBlockInheritance } = await import("../src/input/schema/ControlBlockInheritance.js");
    const inheritedChild = new Character({ x: 5, y: 5, name: "Child" });
    const speedBallPrefab = prefabManager.get("prefab_speed_ball")!;
    const gpParentBlocks = ControlBlockInheritance.ensureMutablePrefabBlocksForDevice(speedBallPrefab, "gamepad");
    const targetRollBlk = gpParentBlocks.find((b) => b.type === "rollMovement");
    const savedRollVis = targetRollBlk?.legendVisibility ? { ...targetRollBlk.legendVisibility } : undefined;
    if (targetRollBlk) {
      targetRollBlk.legendVisibility = {
        analogStick: false,
        moveKeys: false,
        stickDirection: false,
        walkToMouse: false,
      };
    }
    inheritedChild.controlSchema = {
      name: "ChildInherited",
      keyboardMouse: { ...togChar.controlSchema!.keyboardMouse, blocks: [] },
      gamepad: {
        ...togChar.controlSchema!.gamepad,
        blocks: [
          {
            type: "rollMovement",
            id: "child_roll",
            enabled: true,
            inheritFromPrefabId: "prefab_speed_ball",
          } as any,
        ],
      },
      touch: togChar.controlSchema!.touch,
    };
    if (speedBall.rollMovementModule) {
      inheritedChild.rollMovementModule = speedBall.rollMovementModule;
    }
    const inheritedPad = buildDynamicControlLegend(inheritedChild, "gamepad");
    assert(
      !inheritedPad.some((i) =>
        i.blockType === "rollMovement" &&
        (i.varKey === "analogStick" || i.varKey === "moveKeys" || i.varKey === "stickDirection" || i.varKey === "walkToMouse")
      ),
      `9AA-4b: ControlBlockInheritance propagates parent legendVisibility=false to inheriting child character (got ${JSON.stringify(inheritedPad)})`
    );
    if (targetRollBlk) {
      targetRollBlk.legendVisibility = savedRollVis;
    }

    const htmlStrip = renderLegendItemsHtml(goatKbm, "strip");
    assert(
      htmlStrip.includes("ctrl-legend-chip") && htmlStrip.includes("WASD") && !htmlStrip.includes("<script"),
      `9AA-4c: renderLegendItemsHtml("strip") emits clean key-badge chips`
    );
  }

  // 9AB. Online vs Local Parity for Healing Energy Mod & Health/Damage Mod Bars (No Missing Bars / No Flicker)
  {
    const { HealthRegenCapability } = await import("../src/character/capabilities/HealthRegenCapability.js");
    const { LocalPlayerNetReconciler } = await import("../src/network/reconcilers/LocalPlayerNetReconciler.js");
    const { ConsumableModule } = await import("../src/engine/ConsumableModule.js");
    const { DamageAuraModule } = await import("../src/engine/DamageAuraModule.js");

    const makeModTestChar = (isOnline: boolean): Character => {
      const ch = new Character({
        id: isOnline ? "char_9ab_online" : "char_9ab_local",
        x: 6,
        y: 6,
        name: "ModTest",
      });
      ch.healthModule!.maxHpProp.set(100, ch.properties);
      ch.healthModule!.currentHpProp.set(50, ch.properties);
      ch.healthModule!.maxHealRateProp.set(5, ch.properties);
      ch.healthModule!.joulesPerHpProp.set(25, ch.properties);
      ch.healthModule!.consumesEnergy = true;
      ch.healthModule!.maxPowerProp.set(300, ch.properties);
      ch.healthModule!.allowPartialPower = true;
      (ch as any)._isInOnlineMode = isOnline;
      ch.healthModule!.isServerAuthoritativeOnly = isOnline;
      return ch;
    };

    // 9AB-1: Online local player emits identical health_regen energy allocation AND non-flickering passive_heal HP mod
    const localModChar = makeModTestChar(false);
    const onlineModChar = makeModTestChar(true);
    const testArena = new Arena();
    const dt = 1 / 60;

    let passiveHealMissingTicks = 0;
    let healthRegenMissingTicks = 0;
    const onlineMockLoop: any = {
      allCharacters: [onlineModChar],
      players: new Map([["keyboard", { id: "keyboard", character: onlineModChar, color: "#f59e0b", playerNumber: 1 }]]),
      playerManager: { players: new Map([["keyboard", { id: "keyboard", character: onlineModChar }]]), baseCharacter: onlineModChar },
      primaryCharacter: onlineModChar,
      arena: testArena,
      objects: [],
    };

    for (let tick = 0; tick < 12; tick++) {
      // Simulate both local and online 60Hz ticks
      for (const ch of [localModChar, onlineModChar]) {
        ch.energyPool!.beginTick();
        HealthRegenCapability.registerDemand(ch);
        HealthRegenCapability.actuate(ch, dt, testArena);
        ch.energyPool!.update(dt, ch.properties);
      }

      // Every 3rd tick (~20Hz), simulate authoritative server heal snapshot arriving on online client
      if (tick % 3 === 0) {
        LocalPlayerNetReconciler.reconcileLocalCharacterStats(onlineMockLoop, clientA, {
          id: "char_9ab_online",
          x: 6,
          y: 6,
          z: 0,
          vx: 0,
          vy: 0,
          currentHp: 50 + (tick / 3 + 1) * 0.25,
          maxHp: 100,
        } as any);
      }

      const onlineEnergyMods = onlineModChar.energyPool!.getActiveAllocations(onlineModChar.properties);
      const onlineHpMods = onlineModChar.healthModule!.getActiveModifiers(onlineModChar.properties);
      if (!onlineEnergyMods.some((a) => a.id === "health_regen" && a.grantedWatts > 100)) {
        healthRegenMissingTicks++;
      }
      if (!onlineHpMods.some((m) => m.id === "passive_heal" && m.isHeal && m.rateOrAmount > 4.5)) {
        passiveHealMissingTicks++;
      }
    }

    const localRegenAlloc = localModChar.energyPool!.getActiveAllocations(localModChar.properties).find((a) => a.id === "health_regen");
    const onlineRegenAlloc = onlineModChar.energyPool!.getActiveAllocations(onlineModChar.properties).find((a) => a.id === "health_regen");
    const onlineHasDupServerHeal = onlineModChar.healthModule!.getActiveModifiers(onlineModChar.properties).some((m) => m.id === "server_heal");

    assert(
      healthRegenMissingTicks === 0 &&
        localRegenAlloc !== undefined &&
        onlineRegenAlloc !== undefined &&
        Math.abs(localRegenAlloc.grantedWatts - onlineRegenAlloc.grantedWatts) < 0.5,
      `9AB-1a: Online local player shows health_regen energy mod block continuously matching local mode (missing=${healthRegenMissingTicks}, localW=${localRegenAlloc?.grantedWatts?.toFixed(1)}, onlineW=${onlineRegenAlloc?.grantedWatts?.toFixed(1)})`
    );
    assert(
      passiveHealMissingTicks === 0 && !onlineHasDupServerHeal,
      `9AB-1b: Online passive_heal HP mod stays active on every 60Hz tick without flickering or duplicate server_heal (missing=${passiveHealMissingTicks}, dupServerHeal=${onlineHasDupServerHeal})`
    );

    // Reaching full HP from server clears both passive_heal and health_regen
    LocalPlayerNetReconciler.reconcileLocalCharacterStats(onlineMockLoop, clientA, {
      id: "char_9ab_online",
      x: 6,
      y: 6,
      z: 0,
      vx: 0,
      vy: 0,
      currentHp: 100,
      maxHp: 100,
    } as any);
    onlineModChar.energyPool!.beginTick();
    HealthRegenCapability.registerDemand(onlineModChar);
    HealthRegenCapability.actuate(onlineModChar, dt, testArena);
    onlineModChar.energyPool!.update(dt, onlineModChar.properties);
    assert(
      !onlineModChar.healthModule!.getActiveModifiers(onlineModChar.properties).some((m) => m.id === "passive_heal") &&
        !onlineModChar.energyPool!.getActiveAllocations(onlineModChar.properties).some((a) => a.id === "health_regen"),
      `9AB-1c: Passive heal and health_regen clear cleanly once server HP reaches maxHp`
    );

    // 9AB-2: External server_heal (when maxHealRate=0) stays steady between 20Hz snapshots via graceTicks (no flicker) and expires cleanly afterward
    const extChar = makeModTestChar(true);
    extChar.healthModule!.maxHealRateProp.set(0, extChar.properties);
    extChar.healthModule!.currentHpProp.set(40, extChar.properties);
    const extLoop: any = {
      allCharacters: [extChar],
      players: new Map([["keyboard", { id: "keyboard", character: extChar, color: "#f59e0b", playerNumber: 1 }]]),
      playerManager: { players: new Map([["keyboard", { id: "keyboard", character: extChar }]]), baseCharacter: extChar },
      primaryCharacter: extChar,
      arena: testArena,
      objects: [],
    };
    LocalPlayerNetReconciler.reconcileLocalCharacterStats(extLoop, clientA, {
      id: "char_9ab_online",
      x: 6,
      y: 6,
      z: 0,
      vx: 0,
      vy: 0,
      currentHp: 42,
      maxHp: 100,
    } as any);
    let droppedBeforeNextSnap = false;
    for (let t = 0; t < 4; t++) {
      extChar.healthModule!.update(dt, extChar, testArena);
      if (!extChar.healthModule!.getActiveModifiers(extChar.properties).some((m) => m.id === "server_heal")) {
        droppedBeforeNextSnap = true;
      }
    }
    for (let t = 0; t < 10; t++) {
      extChar.healthModule!.update(dt, extChar, testArena);
    }
    assert(
      !droppedBeforeNextSnap &&
        !extChar.healthModule!.getActiveModifiers(extChar.properties).some((m) => m.id === "server_heal"),
      `9AB-2: External server_heal persists without 20Hz flicker across intermediate frames and expires after grace window`
    );

    // 9AB-3: Online Consumable heal, DamageAura continuous damage, and Infinite Energy mod blocks all appear accurately
    const onlineFxChar = makeModTestChar(true);
    onlineFxChar.healthModule!.currentHpProp.set(60, onlineFxChar.properties);
    const apple = new GameObject({
      id: "apple_9ab",
      name: "Apple",
      position: { x: 6, y: 6, z: 0 },
      consumableModule: new ConsumableModule({ remainingEnergyJoules: 1000, consumeRateWatts: 200, healRate: 8 }),
    });
    const auraSource = new GameObject({
      id: "aura_9ab",
      name: "Poison",
      position: { x: 6.5, y: 6, z: 0 },
      damageAuraModule: new DamageAuraModule({ damageRadius: 3.0, damageRate: 12.0 }),
    });

    onlineFxChar.energyPool!.infiniteEnergy = true;
    onlineFxChar.energyPool!.beginTick();
    onlineFxChar.energyPool!.requestPower(200, dt, onlineFxChar.properties, false, "sprint", true);
    onlineFxChar.energyPool!.requestInstantBurst({ abilityId: "jump", demandedJoules: 150, registry: onlineFxChar.properties });
    apple.consumableModule!.consume(dt, onlineFxChar, apple, [apple], testArena, 1.0);
    auraSource.damageAuraModule!.update(dt, auraSource, [onlineFxChar]);
    onlineFxChar.healthModule!.update(dt, onlineFxChar, testArena);
    onlineFxChar.energyPool!.update(dt, onlineFxChar.properties);

    const fxHpMods = onlineFxChar.healthModule!.getActiveModifiers(onlineFxChar.properties);
    const fxEnergyMods = onlineFxChar.energyPool!.getActiveAllocations(onlineFxChar.properties);
    assert(
      Math.abs(onlineFxChar.healthModule!.getCurrentHp(onlineFxChar.properties) - 60) < 0.001 &&
        fxHpMods.some((m) => m.id === "consumable_nutrition" && m.isHeal) &&
        fxHpMods.some((m) => m.id === "damage_aura" && !m.isHeal) &&
        fxEnergyMods.some((a) => a.id === "sprint" && a.grantedWatts === 200) &&
        fxEnergyMods.some((a) => a.id === "jump" && a.isBurst),
      `9AB-3: Online consumable heal mod, damage aura mod, and Infinite Energy mod blocks all appear without mutating authoritative HP`
    );
  }

  // 9AC. Character Name Tag Follows Real Live Object Position (Not Lagged Incoming Snapshot Data)
  {
    const { Renderer } = await import("../src/engine/Renderer.js");
    const { HudOverlayPass } = await import("../src/engine/rendering/HudOverlayPass.js");
    const { GameLoop } = await import("../src/engine/GameLoop.js");

    const drawTextCalls: Array<{ text: string; x: number; y: number }> = [];
    const fakeCtx = new Proxy(
      {
        canvas: { width: 1000, height: 700 },
        measureText: (t: string) => ({ width: t.length * 6 }),
        createRadialGradient: () => ({ addColorStop: () => {} }),
        createLinearGradient: () => ({ addColorStop: () => {} }),
        fillText: (text: string, x: number, y: number) => {
          drawTextCalls.push({ text: String(text), x, y });
        },
        save: () => {},
        restore: () => {},
        beginPath: () => {},
        closePath: () => {},
        arc: () => {},
        rect: () => {},
        roundRect: () => {},
        fill: () => {},
        stroke: () => {},
        fillRect: () => {},
        strokeRect: () => {},
        clearRect: () => {},
        moveTo: () => {},
        lineTo: () => {},
        translate: () => {},
        scale: () => {},
        rotate: () => {},
        clip: () => {},
        setLineDash: () => {},
      } as any,
      {
        get(target, prop) {
          if (prop in target) return (target as any)[prop];
          return () => {};
        },
        set(target, prop, value) {
          (target as any)[prop] = value;
          return true;
        },
      }
    ) as CanvasRenderingContext2D;

    const renderer = new Renderer(fakeCtx);
    const ppu = 50;
    const carrier = new Character({ id: "local_p1", playerId: "keyboard", playerNumber: 1, x: 15, y: 12, name: "Carrier" });
    const grabbedRem = new Character({
      id: "rem_held_1",
      playerId: "rem_held_1",
      playerNumber: 2,
      x: 2,
      y: 2,
      name: "HeldFriend",
      controllerType: "remote",
      role: "remote_player",
    });
    (grabbedRem as any).isRemotePlayer = true;
    grabbedRem.serverCharId = "rem_held_1";
    carrier.heldObject = grabbedRem;
    grabbedRem.isHeld = true;
    grabbedRem.heldBy = carrier;

    const expectedHeldPos = carrier.calculateHeldObjectPosition(sim.arena);
    const staleRemoteOvr = new Map([
      [grabbedRem.playerId, { x: 2.0, y: 2.0, z: 0, facingAngle: 0, isClimbing: false }],
    ]);

    const seenTagEffPos = new Map<string, { x: number; y: number; z: number } | undefined>();
    const origDrawNameTag = HudOverlayPass.drawCharacterNameTag;
    HudOverlayPass.drawCharacterNameTag = function (
      ctxArg,
      charArg,
      arenaArg,
      ppuArg,
      vsArg,
      altFnArg,
      isRemArg,
      effPosArg
    ) {
      seenTagEffPos.set(charArg.id, effPosArg ? { ...effPosArg } : undefined);
      return origDrawNameTag.call(this, ctxArg, charArg, arenaArg, ppuArg, vsArg, altFnArg, isRemArg, effPosArg);
    };

    try {
      renderer.renderArenaScene(
        sim.arena,
        [carrier, grabbedRem],
        [],
        ppu,
        null,
        false,
        null,
        null,
        false,
        null,
        null,
        [],
        null,
        false,
        carrier,
        staleRemoteOvr,
        false
      );

      const tagCall = drawTextCalls.find((t) => t.text.startsWith("HeldFriend"));
      const effPassed = seenTagEffPos.get(grabbedRem.id);
      assert(
        effPassed !== undefined &&
          Math.abs(effPassed.x - expectedHeldPos.x) < 0.001 &&
          Math.abs(effPassed.y - expectedHeldPos.y) < 0.001 &&
          Math.abs(effPassed.z - expectedHeldPos.z) < 0.001 &&
          tagCall !== undefined &&
          Math.abs(tagCall.x - expectedHeldPos.x * ppu) < 1.0 &&
          Math.abs(grabbedRem.position.x - 2.0) < 0.001,
        `9AC-1: Grabbed remote character nametag rendered at held object pos (${expectedHeldPos.x.toFixed(2)}, ${expectedHeldPos.y.toFixed(2)}, z=${expectedHeldPos.z.toFixed(2)}) instead of stale override (tagX=${tagCall?.x?.toFixed(1)}, eff=${JSON.stringify(effPassed)})`
      );

      // 9AC-2: GameLoop.shouldSkipRemoteRenderOverride skips raw interpolator overrides for held, grappled, TK'd, and recently thrown remote characters
      const freeRem = new Character({ id: "rem_free", playerId: "rem_free", playerNumber: 3, x: 8, y: 8, controllerType: "remote", role: "remote_player" });
      const grappledRem = new Character({ id: "rem_grap", playerId: "rem_grap", playerNumber: 4, x: 9, y: 8, controllerType: "remote", role: "remote_player" });
      const tkRem = new Character({ id: "rem_tk", playerId: "rem_tk", playerNumber: 5, x: 10, y: 8, controllerType: "remote", role: "remote_player" });
      const thrownRem = new Character({ id: "rem_thrown", playerId: "rem_thrown", playerNumber: 6, x: 11, y: 8, controllerType: "remote", role: "remote_player" });
      carrier.grappledTarget = grappledRem;
      grappledRem.grappledBy = carrier;
      carrier.telekineticTarget = tkRem;
      tkRem.telekinesedBy = carrier;
      thrownRem.isInFlight = true;
      thrownRem.lastThrower = carrier;

      const fakeLoop: any = {
        players: new Map([["keyboard", { id: "keyboard", character: carrier }]]),
        baseCharacter: carrier,
        allCharacters: [carrier, grabbedRem, freeRem, grappledRem, tkRem, thrownRem],
      };
      const skipHeld = GameLoop.prototype.shouldSkipRemoteRenderOverride.call(fakeLoop, grabbedRem, 1000);
      const skipGrap = GameLoop.prototype.shouldSkipRemoteRenderOverride.call(fakeLoop, grappledRem, 1000);
      const skipTk = GameLoop.prototype.shouldSkipRemoteRenderOverride.call(fakeLoop, tkRem, 1000);
      const skipThrown = GameLoop.prototype.shouldSkipRemoteRenderOverride.call(fakeLoop, thrownRem, 1000);
      const skipFree = GameLoop.prototype.shouldSkipRemoteRenderOverride.call(fakeLoop, freeRem, 1000);
      assert(
        skipHeld && skipGrap && skipTk && skipThrown && !skipFree,
        `9AC-2: GameLoop skips lagged overrides for held=${skipHeld}, grappled=${skipGrap}, tk=${skipTk}, thrown=${skipThrown}, while keeping free=${skipFree}`
      );

      // 9AC-3: Remote carrier moved via remoteOverrides holding another character keeps victim nametag attached to carrier's rendered position
      const remoteCarrier = new Character({ id: "rem_carrier", playerId: "rem_carrier", playerNumber: 7, x: 5, y: 5, name: "RemCarrier", controllerType: "remote", role: "remote_player" });
      (remoteCarrier as any).isRemotePlayer = true;
      const remoteVictim = new Character({ id: "rem_victim", playerId: "rem_victim", playerNumber: 8, x: 1, y: 1, name: "CarriedGuest", controllerType: "remote", role: "remote_player" });
      (remoteVictim as any).isRemotePlayer = true;
      remoteCarrier.heldObject = remoteVictim;
      remoteVictim.isHeld = true;
      remoteVictim.heldBy = remoteCarrier;

      drawTextCalls.length = 0;
      seenTagEffPos.clear();
      const remOvr2 = new Map([
        [remoteCarrier.playerId, { x: 18.0, y: 14.0, z: 0, facingAngle: 0, isClimbing: false }],
        [remoteVictim.playerId, { x: 1.0, y: 1.0, z: 0, facingAngle: 0, isClimbing: false }],
      ]);
      const origPosSaved = { x: remoteCarrier.position.x, y: remoteCarrier.position.y, z: remoteCarrier.position.z };
      remoteCarrier.position.x = 18.0;
      remoteCarrier.position.y = 14.0;
      const expectedRemoteCarriedPos = remoteCarrier.calculateHeldObjectPosition(sim.arena);
      remoteCarrier.position.x = origPosSaved.x;
      remoteCarrier.position.y = origPosSaved.y;

      renderer.renderArenaScene(
        sim.arena,
        [remoteCarrier, remoteVictim],
        [],
        ppu,
        null,
        false,
        null,
        null,
        false,
        null,
        null,
        [],
        null,
        false,
        null,
        remOvr2,
        false
      );

      const victimEff = seenTagEffPos.get(remoteVictim.id);
      const victimTagCall = drawTextCalls.find((t) => t.text.startsWith("CarriedGuest"));
      assert(
        victimEff !== undefined &&
          Math.abs(victimEff.x - expectedRemoteCarriedPos.x) < 0.001 &&
          Math.abs(victimEff.y - expectedRemoteCarriedPos.y) < 0.001 &&
          victimTagCall !== undefined &&
          Math.abs(victimTagCall.x - expectedRemoteCarriedPos.x * ppu) < 1.0,
        `9AC-3: Victim held by remote carrier renders nametag at carrier's interpolated pos (${expectedRemoteCarriedPos.x.toFixed(2)}, ${expectedRemoteCarriedPos.y.toFixed(2)}) instead of raw victim pos (tagX=${victimTagCall?.x?.toFixed(1)})`
      );
    } finally {
      HudOverlayPass.drawCharacterNameTag = origDrawNameTag;
    }
  }

  // 9AD. Character Emojis (☢️, 🛞, 💪, 🪄) & Character Emoji Suffix in Name Tags
  {
    const { DEFAULT_CHARACTER_ICONS, PrefabManager, resolveCharacterIcon } = await import("../src/engine/prefab/PrefabManager.js");
    const { HudOverlayPass } = await import("../src/engine/rendering/HudOverlayPass.js");
    const { Renderer } = await import("../src/engine/Renderer.js");
    const fs = await import("fs");

    const freshPm = new PrefabManager();
    const worldCfgRaw = JSON.parse(fs.readFileSync("src/config/worldConfig.json", "utf8"));
    const cfgGoat = worldCfgRaw.prefabs.find((p: any) => p.id === "prefab_player");
    const cfgBall = worldCfgRaw.prefabs.find((p: any) => p.id === "prefab_speed_ball");
    const cfgBulker = worldCfgRaw.prefabs.find((p: any) => p.id === "prefab_grower_character");
    const cfgTele = worldCfgRaw.prefabs.find((p: any) => p.id === "prefab_flyer_character");

    assert(
      DEFAULT_CHARACTER_ICONS.prefab_player === "☢️" &&
        DEFAULT_CHARACTER_ICONS.prefab_speed_ball === "🛞" &&
        DEFAULT_CHARACTER_ICONS.prefab_grower_character === "💪" &&
        DEFAULT_CHARACTER_ICONS.prefab_flyer_character === "🪄" &&
        freshPm.get("prefab_player")?.icon === "☢️" &&
        freshPm.get("prefab_speed_ball")?.icon === "🛞" &&
        freshPm.get("prefab_grower_character")?.icon === "💪" &&
        freshPm.get("prefab_flyer_character")?.icon === "🪄" &&
        cfgGoat?.icon === "☢️" &&
        cfgBall?.icon === "🛞" &&
        cfgBulker?.icon === "💪" &&
        cfgTele?.icon === "🪄",
      "9AD-1: Default prefabs and worldConfig.json use ☢️ (Goat), 🛞 (Ball), 💪 (Bulker), 🪄 (Telepath)"
    );

    const renderedTexts: string[] = [];
    const tagCtx = new Proxy(
      {
        measureText: (t: string) => ({ width: t.length * 7 }),
        fillText: (text: string) => {
          renderedTexts.push(String(text));
        },
        save: () => {},
        restore: () => {},
        beginPath: () => {},
        roundRect: () => {},
        fill: () => {},
        stroke: () => {},
      } as any,
      {
        get(target, prop) {
          if (prop in target) return (target as any)[prop];
          return () => {};
        },
        set(target, prop, value) {
          (target as any)[prop] = value;
          return true;
        },
      }
    ) as CanvasRenderingContext2D;

    const cGoat = new Character({ id: "c_goat", playerId: "p1", playerNumber: 1, name: "Alex", x: 5, y: 5 });
    cGoat.prefabId = "prefab_player";
    const cBall = new Character({ id: "c_ball", playerId: "p2", playerNumber: 2, name: "Speed Ball", hasCustomName: false, x: 6, y: 5 });
    cBall.prefabId = "prefab_speed_ball";
    const cBulker = new Character({ id: "c_bulker", playerId: "p3", playerNumber: 3, name: "Bulker", hasCustomName: false, x: 7, y: 5 });
    cBulker.prefabId = "prefab_grower_character";
    const cTele = new Character({ id: "c_tele", playerId: "p4", playerNumber: 4, name: "Mia", x: 8, y: 5 });
    cTele.prefabId = "prefab_flyer_character";
    const cDummy = new Character({ id: "dummy-1", playerId: "dummy-1", role: "dummy", controllerType: "none", name: "Sparring Dummy", x: 9, y: 5 });

    const vs = { verticalVisuals: "hover" as const, visualAltitudeScale: 0.7 };
    for (const ch of [cGoat, cBall, cBulker, cTele, cDummy]) {
      HudOverlayPass.drawCharacterNameTag(tagCtx, ch, sim.arena, 50, vs, Renderer.getAltitudeScale, false);
    }

    assert(
      resolveCharacterIcon(cGoat, freshPm) === "☢️" &&
        resolveCharacterIcon(cBall, freshPm) === "🛞" &&
        resolveCharacterIcon(cBulker, freshPm) === "💪" &&
        resolveCharacterIcon(cTele, freshPm) === "🪄" &&
        renderedTexts.includes("Alex ☢️") &&
        renderedTexts.includes("Player 2 🛞") &&
        renderedTexts.includes("Player 3 💪") &&
        renderedTexts.includes("Mia 🪄") &&
        renderedTexts.includes("Sparring Dummy"),
      `9AD-2: Name tags display character emoji suffix after player name (got ${JSON.stringify(renderedTexts)})`
    );
  }

  // 9AE. Online Consumable Monotonic Eat Sync (No Lag Rollback / Pie Glitching Backwards)
  {
    const { GameObject } = await import("../src/engine/GameObject.js");
    const { ConsumableModule } = await import("../src/engine/ConsumableModule.js");
    const { ConsumeModule } = await import("../src/character/ConsumeModule.js");
    const { ConsumableNetReconciler } = await import("../src/network/reconcilers/ConsumableNetReconciler.js");
    const { ServerObjectSync } = await import("../src/server/sync/ServerObjectSync.js");

    // 9AE-1: Client reconciler must never roll finite consumables backwards across overhead hold, grapple, or telekinesis
    const modes: Array<"held" | "grapple" | "telekinesis"> = ["held", "grapple", "telekinesis"];
    for (const mode of modes) {
      const eater = new Character({ id: `eater_${mode}`, playerId: `eater_${mode}`, x: 5, y: 5 });
      eater.consumeModule = new ConsumeModule({ enabled: true, consumptionSpeedMultiplier: 2, acceptedTags: ["food"] });
      const apple = new GameObject({
        id: `apple_9ae_${mode}`,
        name: "Apple",
        position: { x: 5, y: 5, z: 0 },
        mass: 0.35,
        colliderRadius: 0.25,
        consumableModule: new ConsumableModule({
          tag: "food",
          totalEnergyJoules: 4000,
          remainingEnergyJoules: 4000,
          consumeRateWatts: 5000,
          unlimited: false,
        }),
      });
      apple.consumableModule!.initialMass = 0.35;

      if (mode === "held") {
        eater.heldObject = apple;
        apple.isHeld = true;
        apple.heldBy = eater;
      } else if (mode === "grapple") {
        eater.grappledTarget = apple;
        (apple as any).grappledBy = eater;
      } else {
        eater.telekineticTarget = apple;
        (apple as any).telekinesedBy = eater;
      }

      const fakeLoop9ae = {
        players: new Map([["keyboard", { id: "keyboard", character: eater }]]),
        allCharacters: [eater],
        objects: [apple],
        primaryCharacter: eater,
        arena: sim.arena,
        deletedConsumableIds: new Set<string>(),
      } as any;

      eater.isUsingItem = true;
      eater.consumeModule.consume(0.1, eater, apple, fakeLoop9ae.objects, sim.arena);
      const afterEatRem = apple.consumableModule!.getRemainingEnergy(apple.properties);
      // Pause eating & age _lastEatTime beyond 1500ms while _lastLocalConsumeMs remains stamped
      eater.isUsingItem = false;
      (eater as any)._lastEatTime = performance.now() - 3000;

      // Lagging higher snapshot arrives (e.g. 3800 J when client is at 3000 J): must NOT roll backwards
      const laggingSnap = {
        id: apple.id,
        x: apple.position.x,
        y: apple.position.y,
        z: apple.position.z,
        vx: 0,
        vy: 0,
        vz: 0,
        remainingEnergyJoules: 3800,
        unlimited: false,
      } as any;
      ConsumableNetReconciler.syncConsumableObject(fakeLoop9ae, apple, laggingSnap, true);
      const afterLagRem = apple.consumableModule!.getRemainingEnergy(apple.properties);
      assert(
        Math.abs(afterLagRem - afterEatRem) < 0.01 && afterEatRem < 4000,
        `9AE-1 (${mode}): Ignored lagging upward snapshot (stayed at ${afterLagRem.toFixed(1)} J, refused 3800 J)`
      );

      // Lower authoritative snapshot must still advance forward
      ConsumableNetReconciler.syncConsumableObject(
        fakeLoop9ae,
        apple,
        { ...laggingSnap, remainingEnergyJoules: 1500 },
        true
      );
      const afterLowerRem = apple.consumableModule!.getRemainingEnergy(apple.properties);
      assert(
        Math.abs(afterLowerRem - 1500) < 0.01,
        `9AE-1 (${mode}): Adopted lower authoritative remaining energy (got ${afterLowerRem})`
      );

      // Authoritative depletion triggers finishConsumption & clears telekinesis/grapple/hold references
      const depleted = ConsumableNetReconciler.syncConsumableObject(
        fakeLoop9ae,
        apple,
        { ...laggingSnap, remainingEnergyJoules: 0 },
        true
      );
      assert(
        depleted &&
          eater.heldObject === null &&
          eater.grappledTarget === null &&
          eater.telekineticTarget === null,
        `9AE-1 (${mode}): Depletion cleaned up controller links cleanly`
      );
    }

    // 9AE-2: ServerObjectSync must never refill remainingEnergyJoules from lagging client packets
    const srvClientId = "srv_9ae_client";
    const srvChar = new Character({ id: srvClientId, playerId: srvClientId, x: 6, y: 6 });
    const srvApple = new GameObject({
      id: "srv_apple_9ae",
      name: "Apple",
      position: { x: 6, y: 6, z: 0 },
      mass: 0.35,
      colliderRadius: 0.25,
      consumableModule: new ConsumableModule({
        tag: "food",
        totalEnergyJoules: 4000,
        remainingEnergyJoules: 2200,
        consumeRateWatts: 5000,
        unlimited: false,
      }),
    });
    srvApple.consumableModule!.initialMass = 0.35;
    srvChar.telekineticTarget = srvApple;
    (srvApple as any).telekinesedBy = srvChar;
    const poolBefore9ae = srvChar.energyPool.getCurrentEnergy(srvChar.properties);
    const maxPool9ae = srvChar.energyPool.getMaxEnergy(srvChar.properties);
    srvChar.energyPool.currentEnergyProp.set(Math.max(0, maxPool9ae - 3000), srvChar.properties);
    const reducedPoolBefore = srvChar.energyPool.getCurrentEnergy(srvChar.properties);

    const fakeSim9ae = {
      deletedObjectIds: new Set<string>(),
      objects: [srvApple],
      allCharacters: [srvChar],
      characters: new Map([[srvClientId, srvChar]]),
      arena: sim.arena,
      prefabManager: sim.prefabManager,
      triggerObjectDeletion: (id: string) => fakeSim9ae.deletedObjectIds.add(id),
    } as any;

    ServerObjectSync.syncObjectsFromPacket(
      fakeSim9ae,
      [
        {
          id: srvApple.id,
          x: 6,
          y: 6,
          z: 0,
          vx: 0,
          vy: 0,
          vz: 0,
          telekinesedBy: srvClientId,
          remainingEnergyJoules: 3400,
        } as any,
      ],
      srvClientId
    );
    const remAfterStale = srvApple.consumableModule!.getRemainingEnergy(srvApple.properties);
    assert(
      Math.abs(remAfterStale - 2200) < 0.01,
      `9AE-2: Server rejected lagging higher client remainingEnergyJoules=3400 (kept ${remAfterStale})`
    );

    ServerObjectSync.syncObjectsFromPacket(
      fakeSim9ae,
      [
        {
          id: srvApple.id,
          x: 6,
          y: 6,
          z: 0,
          vx: 0,
          vy: 0,
          vz: 0,
          telekinesedBy: srvClientId,
          remainingEnergyJoules: 1600,
        } as any,
      ],
      srvClientId
    );
    const remAfterAdvance = srvApple.consumableModule!.getRemainingEnergy(srvApple.properties);
    const poolAfterAdvance = srvChar.energyPool.getCurrentEnergy(srvChar.properties);
    assert(
      Math.abs(remAfterAdvance - 1600) < 0.01 &&
        Math.abs(poolAfterAdvance - Math.min(maxPool9ae, reducedPoolBefore + 600)) < 0.5 &&
        poolBefore9ae >= 0,
      `9AE-2: Server accepted forward depletion (1600 J) and credited +600 J to eater energyPool`
    );
  }

  // 9AF. Physics & Network Jitter Prevention Guards
  {
    const { RemotePlayerNetReconciler } = await import("../src/network/reconcilers/RemotePlayerNetReconciler.js");
    const { LocalPlayerNetReconciler } = await import("../src/network/reconcilers/LocalPlayerNetReconciler.js");
    const { GameLoop } = await import("../src/engine/GameLoop.js");

    // 9AF-1: Smooth interpDelayMs slewing prevents renderTime jumps when pingMs spikes & under TCP bursts
    const burstTimes: number[] = [];
    const mockInterpLoop = {
      interpolator: {
        interpDelayMs: 60,
        pushSnapshot: (_seq: number, _samples: any[], t: number) => {
          burstTimes.push(t);
        },
      },
    } as any;
    const mockPingClient = { pingMs: 240 } as any;
    RemotePlayerNetReconciler.pushInterpolatorSamples(
      mockInterpLoop,
      mockPingClient,
      { seq: 1 } as any,
      []
    );
    const delayAfter1Spike = mockInterpLoop.interpolator.interpDelayMs;
    assert(
      delayAfter1Spike > 60 && delayAfter1Spike <= 61.5,
      `9AF-1: interpDelayMs slewed smoothly from 60ms -> ${delayAfter1Spike}ms on 240ms ping spike (step <= 1.5ms)`
    );

    let prevRenderTime = burstTimes[0] - mockInterpLoop.interpolator.interpDelayMs;
    let renderTimeReversed = false;
    for (let s = 2; s <= 6; s++) {
      RemotePlayerNetReconciler.pushInterpolatorSamples(
        mockInterpLoop,
        mockPingClient,
        { seq: s } as any,
        []
      );
      const curRenderTime = burstTimes[burstTimes.length - 1] - mockInterpLoop.interpolator.interpDelayMs;
      if (curRenderTime < prevRenderTime - 0.05) {
        renderTimeReversed = true;
      }
      prevRenderTime = curRenderTime;
    }
    assert(
      !renderTimeReversed,
      `9AF-1b: Back-to-back TCP burst samples kept renderTime monotonically non-decreasing (endDelay=${mockInterpLoop.interpolator.interpDelayMs}ms)`
    );

    // 9AF-2: LocalPlayerNetReconciler rejects 45ms hitch false-snap, ignores sub-0.025u idle drift, and protects coasting momentum
    const idleChar = new Character({ id: "idle_9af", playerId: "idle_9af", x: 10.0, y: 10.0 });
    idleChar.serverCharId = "idle_9af";
    idleChar.isActivelyWalking = false;
    (idleChar as any)._lastVoluntaryMoveTime = performance.now() - 2000;
    const origDocument = (globalThis as any).document;
    (globalThis as any).document = { hidden: false };
    try {
      const mockHitchLoop = {
        playerManager: { players: new Map([["keyboard", { id: "keyboard", character: idleChar }]]) },
        players: new Map([["keyboard", { id: "keyboard", character: idleChar }]]),
        primaryCharacter: idleChar,
        arena: sim.arena,
        lastTime: performance.now() - 45,
      } as any;

      // Sub-0.025u quantization offset must not budge idle character
      LocalPlayerNetReconciler.reconcileLocalCharacterPushes(
        mockHitchLoop,
        { clientId: "idle_9af", pingMs: 50 } as any,
        [{ id: "idle_9af", x: 10.015, y: 10.015, z: 0, vx: 0, vy: 0, isGrounded: true } as any]
      );
      assert(
        Math.abs(idleChar.position.x - 10.0) < 0.0001 && Math.abs(idleChar.position.y - 10.0) < 0.0001,
        `9AF-2a: Ignored sub-0.025u idle quantization drift (pos=${idleChar.position.x.toFixed(4)}, ${idleChar.position.y.toFixed(4)})`
      );

      // 45ms frame hitch must NOT hard-snap to dist=0.8u (requires >= 250ms or hidden tab)
      LocalPlayerNetReconciler.reconcileLocalCharacterPushes(
        mockHitchLoop,
        { clientId: "idle_9af", pingMs: 50 } as any,
        [{ id: "idle_9af", x: 10.8, y: 10.0, z: 0, vx: 0, vy: 0, isGrounded: true } as any]
      );
      assert(
        idleChar.position.x > 10.0 && idleChar.position.x < 10.5,
        `9AF-2b: 45ms frame hitch used smooth blend instead of hard background snap (posX=${idleChar.position.x.toFixed(3)})`
      );

      // Coasting character after recent movement must not be yanked back
      const coastChar = new Character({ id: "coast_9af", playerId: "coast_9af", x: 12.0, y: 10.0 });
      coastChar.serverCharId = "coast_9af";
      coastChar.velocity.x = 2.0;
      (coastChar as any)._lastVoluntaryMoveTime = performance.now() - 350;
      const mockCoastLoop = {
        ...mockHitchLoop,
        playerManager: { players: new Map([["keyboard", { id: "keyboard", character: coastChar }]]) },
        players: new Map([["keyboard", { id: "keyboard", character: coastChar }]]),
        primaryCharacter: coastChar,
      } as any;
      LocalPlayerNetReconciler.reconcileLocalCharacterPushes(
        mockCoastLoop,
        { clientId: "coast_9af", pingMs: 120 } as any,
        [{ id: "coast_9af", x: 11.4, y: 10.0, z: 0, vx: 1.5, vy: 0, isGrounded: true } as any]
      );
      assert(
        Math.abs(coastChar.position.x - 12.0) < 0.0001 && Math.abs(coastChar.velocity.x - 2.0) < 0.0001,
        `9AF-2c: Coasting deceleration preserved without trailing server rollback (posX=${coastChar.position.x}, vx=${coastChar.velocity.x})`
      );

      // 9AF-2d: Full stop -> external push within 600ms must NOT re-arm isCoastingFromMove
      const pushedStopChar = new Character({ id: "push_9af", playerId: "push_9af", x: 10.0, y: 10.0 });
      pushedStopChar.serverCharId = "push_9af";
      pushedStopChar.velocity.x = 0;
      (pushedStopChar as any)._lastVoluntaryMoveTime = performance.now() - 350;
      const mockPushLoop = {
        ...mockHitchLoop,
        playerManager: { players: new Map([["keyboard", { id: "keyboard", character: pushedStopChar }]]) },
        players: new Map([["keyboard", { id: "keyboard", character: pushedStopChar }]]),
        primaryCharacter: pushedStopChar,
      } as any;
      LocalPlayerNetReconciler.reconcileLocalCharacterPushes(
        mockPushLoop,
        { clientId: "push_9af", pingMs: 50 } as any,
        [{ id: "push_9af", x: 10.6, y: 10.0, z: 0, vx: 2.5, vy: 0, isGrounded: true } as any]
      );
      const posAfterFirstPush = pushedStopChar.position.x;
      LocalPlayerNetReconciler.reconcileLocalCharacterPushes(
        mockPushLoop,
        { clientId: "push_9af", pingMs: 50 } as any,
        [{ id: "push_9af", x: 11.2, y: 10.0, z: 0, vx: 2.5, vy: 0, isGrounded: true } as any]
      );
      assert(
        (pushedStopChar as any)._hasSettledAfterMove === true &&
          posAfterFirstPush > 10.0 &&
          pushedStopChar.position.x > posAfterFirstPush + 0.05,
        `9AF-2d: Stopped player pushed within 600ms continued converging cleanly (${posAfterFirstPush.toFixed(3)} -> ${pushedStopChar.position.x.toFixed(3)})`
      );
    } finally {
      if (origDocument === undefined) {
        delete (globalThis as any).document;
      } else {
        (globalThis as any).document = origDocument;
      }
    }

    // 9AF-3: shouldSkipRemoteRenderOverride skips lagged overrides during active collision (<200ms) and resumes once clear
    const nowCol = 5000;
    const collidingRemote = new Character({ id: "col_rem", playerId: "col_rem", x: 8, y: 8 });
    collidingRemote.lastCollisionTime = nowCol - 50;
    const clearRemote = new Character({ id: "clr_rem", playerId: "clr_rem", x: 9, y: 8 });
    clearRemote.lastCollisionTime = nowCol - 350;
    const fakeLoop9af = {
      players: new Map(),
      baseCharacter: null,
      allCharacters: [collidingRemote, clearRemote],
    } as any;
    const skipColliding = GameLoop.prototype.shouldSkipRemoteRenderOverride.call(fakeLoop9af, collidingRemote, nowCol);
    const skipCleared = GameLoop.prototype.shouldSkipRemoteRenderOverride.call(fakeLoop9af, clearRemote, nowCol);
    assert(
      skipColliding === true && skipCleared === false,
      `9AF-3: Skipped lagged override during active collision (${skipColliding}) and resumed after 200ms (${skipCleared})`
    );
  }

  // 9AG. Thrown-Object Online Jitter, Frame Accumulator Symmetry, Consumable In-Flight Guard, Backpressure & HUD Cache
  {
    const { GameLoop } = await import("../src/engine/GameLoop.js");
    const { ConsumableModule } = await import("../src/engine/ConsumableModule.js");
    const { ConsumableNetReconciler } = await import("../src/network/reconcilers/ConsumableNetReconciler.js");
    const { OnlineHudController } = await import("../src/network/OnlineHudController.js");
    const { OnlineSessionManager } = await import("../src/network/OnlineSessionManager.js");

    // 9AG-1: Paired VSync frame deltas preserve exact accumulator budget without alternating 2-tick/0-tick drift
    const origRaf = (globalThis as any).requestAnimationFrame;
    (globalThis as any).requestAnimationFrame = () => 0;
    try {
      let physicsSteps = 0;
      const fixedDt = 1 / 60;
      const fakeTickLoop: any = {
        isRunning: true,
        isPhysicsPaused: false,
        fixedDt,
        timeDilation: 1.0,
        targetTimeDilation: 1.0,
        timeDilationLerpRate: 0.1,
        accumulator: 0,
        lastTime: 1000,
        lastInspectorUpdateMs: 1000,
        devPanel: { container: null, updateInspector: () => {} },
        energyHud: null,
        syncKeyboardViewport: () => {},
        updatePhysics: () => {
          physicsSteps++;
        },
        onPhysicsTick: null,
        renderFrame: () => {},
      };
      let t = 1000;
      const frameDeltasMs: number[] = [];
      for (let i = 0; i < 6; i++) {
        // Asymmetric jitter pattern: old ±0.8ms snap threw away +0.6ms/+0.3ms while keeping -0.9ms, losing a full tick!
        frameDeltasMs.push(16.6667 + 0.6);
        frameDeltasMs.push(16.6667 - 0.9);
        frameDeltasMs.push(16.6667 + 0.3);
        frameDeltasMs.push(16.6667 + 0.0);
      }
      for (const dMs of frameDeltasMs) {
        t += dMs;
        (GameLoop.prototype as any).tick.call(fakeTickLoop, t);
      }
      assert(
        physicsSteps === 24 && fakeTickLoop.accumulator < 0.0001,
        `9AG-1: Unsnapped accumulator conserved exact simulation time across asymmetric jitter (${physicsSteps}/24 steps, rem=${fakeTickLoop.accumulator.toFixed(6)})`
      );
    } finally {
      if (origRaf === undefined) {
        delete (globalThis as any).requestAnimationFrame;
      } else {
        (globalThis as any).requestAnimationFrame = origRaf;
      }
    }

    // 9AG-2: Thrown in-flight consumable ignores lagging pre-bite energy/radius/mass rollback & skips unchanged writes
    const apple9ag = new GameObject({
      id: "apple_9ag",
      name: "Apple",
      x: 5,
      y: 5,
      mass: 0.4,
      colliderRadius: 0.25,
      consumableModule: new ConsumableModule({
        tag: "food",
        totalEnergyJoules: 4000,
        remainingEnergyJoules: 1000,
      }),
    });
    apple9ag.consumableModule!.initialColliderRadius = 0.25;
    apple9ag.consumableModule!.initialMass = 0.4;
    // Simulate having eaten 75% of the apple 3 seconds ago, then throwing it now
    (apple9ag as any)._lastLocalConsumeMs = performance.now() - 3000;
    const scaleAfterBite = apple9ag.consumableModule!.getScale(apple9ag.properties);
    apple9ag.colliderRadius = 0.25 * scaleAfterBite;
    apple9ag.mass = 0.4 * (scaleAfterBite ** 3);
    apple9ag.isInFlight = true;

    let mutSetCount = 0;
    const origSet = apple9ag.consumableModule!.remainingEnergyJoulesProp.set.bind(
      apple9ag.consumableModule!.remainingEnergyJoulesProp
    );
    apple9ag.consumableModule!.remainingEnergyJoulesProp.set = ((val: number, props: any) => {
      mutSetCount++;
      return origSet(val, props);
    }) as any;

    const mockLoop9ag: any = {
      players: new Map(),
      allCharacters: [],
      objects: [apple9ag],
      arena: sim.arena,
      primaryCharacter: null,
      deletedConsumableIds: new Set<string>(),
    };
    // Lagging server still reports 3500J (>1500ms after last bite, object is in flight)
    ConsumableNetReconciler.syncConsumableObject(
      mockLoop9ag,
      apple9ag,
      { id: "apple_9ag", x: 5, y: 5, z: 0.5, vx: 10, vy: 0, remainingEnergyJoules: 3500 } as any,
      false
    );
    assert(
      Math.abs(apple9ag.consumableModule!.getRemainingEnergy(apple9ag.properties) - 1000) < 0.01 &&
        mutSetCount === 0,
      `9AG-2a: Thrown partially-eaten consumable rejected lagging server upward rollback (${apple9ag.consumableModule!.getRemainingEnergy(apple9ag.properties)}J, sets=${mutSetCount})`
    );

    // Landed remote consumable with unchanged energy skips redundant applyEnergyAndScale writes
    apple9ag.isInFlight = false;
    ConsumableNetReconciler.syncConsumableObject(
      mockLoop9ag,
      apple9ag,
      { id: "apple_9ag", x: 6, y: 5, z: 0, vx: 0, vy: 0, remainingEnergyJoules: 1000 } as any,
      false
    );
    assert(
      mutSetCount === 0,
      `9AG-2b: Unchanged consumable snapshot performed 0 redundant property/mass writes (sets=${mutSetCount})`
    );

    // 9AG-3: UniversalRoomManager snapshotBackpressureLimitBytes >= 512KB avoids dropping 60Hz snapshots under high ping
    assert(
      roomManager.connectionHealthConfig.snapshotBackpressureLimitBytes === 512 * 1024,
      `9AG-3a: snapshotBackpressureLimitBytes raised to 512 KB (actual=${roomManager.connectionHealthConfig.snapshotBackpressureLimitBytes})`
    );
    const sentAt128Kb: number[] = [];
    const sentAt600Kb: number[] = [];
    const testRoom = new UniversalRoomManager();
    const mkFakeClient = (cid: string, buffered: number, sentArr: number[]): any => ({
      id: cid,
      ws: {
        readyState: 1, // WebSocket.OPEN
        bufferedAmount: buffered,
        send: () => sentArr.push(1),
      },
      lastPingMs: 220,
      snapshotSkipCount: 0,
      connectionQuality: "good",
      lastQualityNotifyMs: 0,
      pendingServerPingId: null,
      pendingServerPingSentAt: 0,
    });
    testRoom.clients.set("c128", mkFakeClient("c128", 128 * 1024, sentAt128Kb));
    testRoom.clients.set("c600", mkFakeClient("c600", 600 * 1024, sentAt600Kb));
    for (let i = 0; i < 4; i++) {
      (testRoom as any).broadcastSnapshot();
    }
    assert(
      sentAt128Kb.length === 4 && sentAt600Kb.length === 2,
      `9AG-3b: High-ping 128KB client received 4/4 snapshots; extreme 600KB client halved cleanly to 2/4 (sent128=${sentAt128Kb.length}, sent600=${sentAt600Kb.length})`
    );

    // 9AG-4: OnlineHudController signature cache & OnlineSessionManager reset on disconnect
    let rosterWrites = 0;
    let rosterChildrenCount = 0;
    const fakeRosterEl: any = {
      _html: "",
      get innerHTML() {
        return this._html;
      },
      set innerHTML(v: string) {
        this._html = v;
        rosterWrites++;
        if (v === "") rosterChildrenCount = 0;
      },
      appendChild: () => {
        rosterChildrenCount++;
      },
    };
    const origCreateEl = (globalThis as any).document?.createElement;
    if (!(globalThis as any).document) {
      (globalThis as any).document = { createElement: () => ({ style: {}, innerHTML: "" }) };
    } else if (!origCreateEl) {
      (globalThis as any).document.createElement = () => ({ style: {}, innerHTML: "" });
    }
    const fakeHudLoop: any = {
      activeMode: "online",
      players: new Map(),
      playerManager: { baseCharacter: { hasCustomName: false, name: "P1" } },
      allCharacters: [],
      objects: [],
      interpolator: { clearAll: () => {} },
      lastAppliedObjectSeq: 42,
      deletedConsumableIds: new Set(["old-1", "old-2"]),
    };
    const fakeClient9ag: any = {
      clientId: "c1",
      assignedColor: "#38bdf8",
      hasCustomName: false,
      playerName: "Player 1",
      unacknowledgedActions: new Map(),
      unacknowledgedGrappleAcks: new Set(),
      localPlayers: new Map(),
      disconnect: () => {},
    };
    const fakeDom9ag: any = {
      rosterList: fakeRosterEl,
      pingDisplay: { textContent: "" },
    };
    let pingWrites = 0;
    let pingTextVal = "";
    Object.defineProperty(fakeDom9ag.pingDisplay, "textContent", {
      get: () => pingTextVal,
      set: (v: string) => {
        pingTextVal = v;
        pingWrites++;
      },
    });
    const chars9ag = [{ id: "c1", playerNumber: 1, name: "Alpha", playerColor: "#38bdf8" }];
    OnlineHudController.updateRosterUI(fakeDom9ag, fakeClient9ag, fakeHudLoop, chars9ag);
    OnlineHudController.updateRosterUI(fakeDom9ag, fakeClient9ag, fakeHudLoop, chars9ag);
    const stats9ag: any = {
      status: "connected",
      pingMs: 185,
      playerNumber: 1,
      playerName: "Alpha",
      color: "#38bdf8",
      playerCount: 1,
      connectionQuality: "good",
    };
    OnlineHudController.updateStatsUI(fakeDom9ag, fakeClient9ag, fakeHudLoop, stats9ag);
    OnlineHudController.updateStatsUI(fakeDom9ag, fakeClient9ag, fakeHudLoop, stats9ag);

    const fakeSession9ag: any = {
      spawnAlignedPlayerIds: new Set(["keyboard"]),
      processedDeathRespawnEventIds: new Set(["d1"]),
      processedBulletIds: new Set(["b1"]),
      processedGrappleEventIds: new Set(["g1"]),
      latestGrappleSeqByGrappler: new Map([["c1", 5]]),
      lastAppliedSnapshotSeq: 99,
      dom: fakeDom9ag,
      gameLoop: fakeHudLoop,
      client: fakeClient9ag,
    };
    OnlineSessionManager.prototype.disconnect.call(fakeSession9ag);

    if (origCreateEl) {
      (globalThis as any).document.createElement = origCreateEl;
    } else if ((globalThis as any).document) {
      delete (globalThis as any).document;
    }

    assert(
      rosterWrites === 1 &&
        pingWrites === 1 &&
        fakeHudLoop.lastAppliedObjectSeq === -1 &&
        fakeHudLoop.deletedConsumableIds.size === 0 &&
        fakeSession9ag.processedBulletIds.size === 0,
      `9AG-4: Online HUD cached duplicate DOM updates (rosterWrites=${rosterWrites}, pingWrites=${pingWrites}) and disconnect reset seq=${fakeHudLoop.lastAppliedObjectSeq}/caches cleanly`
    );
  }

  // 9AH. High-Ping Thrown-Object Ballistics Reconciliation (Flight, Wall Bounce, Landing, Rollout, & Stop)
  {
    const { ObjectBallisticsReconciler } = await import("../src/network/reconcilers/ObjectBallisticsReconciler.js");

    const arena9ah = new Arena(30, 30, 1.0);
    const localThrower = new Character({
      id: "local_9ah",
      playerId: "keyboard",
      x: 5.0,
      y: 10.0,
      colliderRadius: 0.4,
    });
    localThrower.serverCharId = "c_local_9ah";

    const rock9ah = new GameObject({
      id: "rock_9ah",
      name: "Stone",
      x: 8.5,
      y: 10.0,
      mass: 1.5,
      colliderRadius: 0.3,
    });
    const fakeLoop9ah: any = {
      enableAuthoritativeObjectSync: true,
      devPanel: { isEditMode: false },
      lastAppliedObjectSeq: -1,
      deletedConsumableIds: new Set<string>(),
      objects: [rock9ah],
      allCharacters: [localThrower],
      players: new Map([["keyboard", { id: "keyboard", character: localThrower }]]),
      character: localThrower,
      primaryCharacter: localThrower,
      arena: arena9ah,
      inputManager: { draggedEntity: null },
      maxObjectDrift: 0,
    };

    // 9AH-1: Touchdown, <1.5 u/s friction rollout, and local putToSleep preserve originalThrower until authoritative server sleep
    rock9ah.isHeld = false;
    rock9ah.heldBy = null;
    rock9ah.lastThrower = localThrower;
    rock9ah.originalThrower = localThrower;
    rock9ah.isInFlight = true;
    rock9ah.position.x = 12.0;
    rock9ah.position.y = 10.0;
    rock9ah.position.z = 0.05;
    rock9ah.velocity.x = 1.1;
    rock9ah.velocity.y = 0.0;
    rock9ah.verticalVelocity = -2.0;

    // Step local physics across touchdown and <1.5 u/s ground friction rollout
    for (let t = 0; t < 15; t++) {
      rock9ah.updatePosition(1 / 60, arena9ah);
    }
    assert(
      rock9ah.isInFlight === false && rock9ah.originalThrower === localThrower,
      `9AH-1: Ground touchdown & <1.5 u/s rollout cleared isInFlight without wiping originalThrower (inFlight=${rock9ah.isInFlight}, hasOrig=${rock9ah.originalThrower === localThrower})`
    );

    // 9AH-2: High-ping mid-air throw lead (horizDist=8.5u > 4.5u) does not teleport backward
    rock9ah.isInFlight = true;
    rock9ah.position.x = 18.5;
    rock9ah.position.z = 1.1;
    rock9ah.velocity.x = 24.0;
    rock9ah.verticalVelocity = 1.5;
    ObjectBallisticsReconciler.syncAuthoritativeObjects(
      fakeLoop9ah,
      [{ id: "rock_9ah", x: 10.0, y: 10.0, z: 0.7, vx: 23.0, vy: 0, vz: 2.0, isGrounded: false, isHeld: false, isSleeping: false } as any],
      "c_local_9ah",
      2
    );
    assert(
      Math.abs(rock9ah.position.x - 18.5) < 0.001 && Math.abs(rock9ah.velocity.x - 24.0) < 0.001,
      `9AH-2: High-ping mid-air throw lead (8.5u) did not teleport backward (x=${rock9ah.position.x}, vx=${rock9ah.velocity.x})`
    );

    // 9AH-3: Landing transition & ground rollout resist Step 3 remote launch hand-off snap while lagging server is still >1.2 u/s
    rock9ah.isInFlight = false;
    rock9ah.lastThrower = null; // already >1.3u past thrower reach
    rock9ah.position.x = 20.2;
    rock9ah.position.z = 0;
    rock9ah.supportingSurfaceHeight = 0;
    rock9ah.velocity.x = 1.1; // <1.5 u/s locally while server is still airborne at 9.0 u/s!
    rock9ah.verticalVelocity = 0;
    ObjectBallisticsReconciler.syncAuthoritativeObjects(
      fakeLoop9ah,
      [{ id: "rock_9ah", x: 15.0, y: 10.0, z: 0.5, vx: 9.0, vy: 0, vz: -1.5, isGrounded: false, isHeld: false, isSleeping: false } as any],
      "c_local_9ah",
      3
    );
    assert(
      Math.abs(rock9ah.position.x - 20.2) < 0.001 &&
        Math.abs(rock9ah.position.z) < 0.001 &&
        Math.abs(rock9ah.velocity.x - 1.1) < 0.001,
      `9AH-3a: Landed slow rollout resisted Step 3 airborne teleport snap (x=${rock9ah.position.x}, z=${rock9ah.position.z}, vx=${rock9ah.velocity.x})`
    );

    // Server lands and rolls at 6.5 u/s (sObj.isGrounded=true, >1.2 u/s) across consecutive snapshots:
    // originalThrower must NOT be wiped on sObj.isGrounded so snapshot #5 doesn't trigger Step 3 snap!
    rock9ah.position.x = 21.8;
    rock9ah.velocity.x = 0.8;
    ObjectBallisticsReconciler.syncAuthoritativeObjects(
      fakeLoop9ah,
      [{ id: "rock_9ah", x: 18.0, y: 10.0, z: 0, vx: 6.5, vy: 0, vz: 0, isGrounded: true, isHeld: false, isSleeping: false } as any],
      "c_local_9ah",
      4
    );
    ObjectBallisticsReconciler.syncAuthoritativeObjects(
      fakeLoop9ah,
      [{ id: "rock_9ah", x: 18.4, y: 10.0, z: 0, vx: 6.0, vy: 0, vz: 0, isGrounded: true, isHeld: false, isSleeping: false } as any],
      "c_local_9ah",
      5
    );
    assert(
      Math.abs(rock9ah.position.x - 21.8) < 0.001 &&
        Math.abs(rock9ah.velocity.x - 0.8) < 0.001 &&
        rock9ah.originalThrower === localThrower,
      `9AH-3b: Consecutive grounded server rollout snapshots preserved local rollout & originalThrower (x=${rock9ah.position.x}, vx=${rock9ah.velocity.x})`
    );

    // 9AH-4: End-of-rollout local stop ( including local putToSleep) holds steady while server catches up, then snaps cleanly on server sleep
    rock9ah.position.x = 16.0;
    rock9ah.velocity.x = 0;
    rock9ah.velocity.y = 0;
    rock9ah.putToSleep();
    ObjectBallisticsReconciler.syncAuthoritativeObjects(
      fakeLoop9ah,
      [{ id: "rock_9ah", x: 15.4, y: 10.0, z: 0, vx: 3.0, vy: 0, vz: 0, isGrounded: true, isHeld: false, isSleeping: false } as any],
      "c_local_9ah",
      6
    );
    assert(
      Math.abs(rock9ah.position.x - 16.0) < 0.001 && Math.abs(rock9ah.velocity.x) < 0.001,
      `9AH-4a: Locally sleeping thrown object resisted trailing server rollout pull/snap (x=${rock9ah.position.x}, vx=${rock9ah.velocity.x})`
    );

    ObjectBallisticsReconciler.syncAuthoritativeObjects(
      fakeLoop9ah,
      [{ id: "rock_9ah", x: 15.96, y: 10.0, z: 0, vx: 0, vy: 0, vz: 0, isGrounded: true, isHeld: false, isSleeping: true } as any],
      "c_local_9ah",
      7
    );
    assert(
      Math.abs(rock9ah.position.x - 15.96) < 0.001 &&
        rock9ah.isSleeping === true &&
        rock9ah.originalThrower === null,
      `9AH-4b: Server sleep finalized rest coordinates and cleared originalThrower (x=${rock9ah.position.x.toFixed(3)}, sleeping=${rock9ah.isSleeping})`
    );
  }

  // 9AI. Bumpy-Roll 3D Orientation Quaternion Sync & Zero Post-Stop Rollout Drift (Throw, TK Fling, Shove)
  {
    const { ServerGameSimulation } = await import("../src/server/ServerGameSimulation.js");
    const { Arena } = await import("../src/engine/Arena.js");
    const { Character } = await import("../src/character/Character.js");
    const { GameObject } = await import("../src/engine/GameObject.js");
    const { RollModule } = await import("../src/engine/RollModule.js");
    const { CollisionResolver } = await import("../src/engine/physics/CollisionResolver.js");
    const { ClientActionDispatcher } = await import("../src/network/ClientActionDispatcher.js");
    const { TelekinesisCapability } = await import("../src/character/capabilities/TelekinesisCapability.js");
    const { GrappleCapability } = await import("../src/character/capabilities/GrappleCapability.js");
    const { ObjectBallisticsReconciler } = await import("../src/network/reconcilers/ObjectBallisticsReconciler.js");

    const makeBumpyStone = (id: string) =>
      new GameObject({
        id,
        name: "Bumpy Stone",
        position: { x: 4, y: 20, z: 0 },
        mass: 0.85,
        colliderRadius: 0.22,
        bounceMod: 0.15,
        staticGroundFrictionMod: 1.0,
        dynamicGroundFrictionMod: 1.0,
        rollModule: new RollModule({
          enabled: true,
          rollResistance: 0.45,
          bumpyRollEnabled: true,
          bumpiness: 0.28,
          seed: 100,
        }),
      });

    const extractRoll = (ent: any) =>
      ent?.rollModule
        ? {
            qx: ent.rollModule.orientation.x,
            qy: ent.rollModule.orientation.y,
            qz: ent.rollModule.orientation.z,
            qw: ent.rollModule.orientation.w,
            angX: ent.rollModule.angularVelocity.x,
            angY: ent.rollModule.angularVelocity.y,
            angZ: ent.rollModule.angularVelocity.z,
            lastContactRadius: ent.rollModule.lastContactRadius,
          }
        : undefined;

    // 9AI-1: Normal Throw with rotated 3D bumpy-roll quaternion finishes at bit-identical world coordinates
    {
      const cArena = new Arena(40, 40, 1.0);
      cArena.gravity = 30;
      const cStone = makeBumpyStone("stone_9ai_1");
      cStone.rollModule!.orientation = { x: 0.4, y: -0.3, z: 0.5, w: 0.707 };
      const cChar = new Character({ x: 4, y: 20, playerId: "p_9ai" });

      const sSim = new ServerGameSimulation({ arenaWidth: 40, arenaHeight: 40 });
      sSim.arena.gravity = 30;
      const sStone = makeBumpyStone("stone_9ai_1"); // starts with identity {0,0,0,1} on server before throw!
      sSim.objects = [sStone];
      const sChar = new Character({ x: 4, y: 20, playerId: "p_9ai" });
      sSim.characters.set("p_9ai", sChar);

      cChar.pickupModule!.pickup(cChar, cStone);
      sChar.pickupModule!.pickup(sChar, sStone);
      const thrownC = cChar.throwModule!.throwHeldObject(cChar, 11, 20, cArena)!;
      let throwAct: any = null;
      ClientActionDispatcher.dispatchThrow(
        (a) => {
          throwAct = a;
        },
        false,
        "p_9ai",
        1,
        cStone.id,
        11,
        20,
        false,
        { vx: thrownC.velocity.x, vy: thrownC.velocity.y, vz: thrownC.verticalVelocity },
        { x: thrownC.position.x, y: thrownC.position.y, z: thrownC.position.z },
        extractRoll(thrownC)
      );
      sSim.processReliableActions([throwAct]);

      for (let t = 0; t < 240; t++) {
        cChar.updateCharacter(1 / 60, { x: 0, y: 0 }, false, null, cArena, false, [cChar, cStone], false);
        cStone.updatePosition(1 / 60, cArena);
        CollisionResolver.resolveEntityCollisions([cChar, cStone], cArena, 1 / 60, null, "dynamic");
        sSim.step(1 / 60);
      }
      const rolloutDiff = Math.hypot(cStone.position.x - sStone.position.x, cStone.position.y - sStone.position.y);
      assert(
        rolloutDiff < 1e-6,
        `9AI-1: Normal throw bumpy-roll rollout converged bit-identically on client & server (diff=${rolloutDiff.toExponential(2)}, x=${cStone.position.x.toFixed(4)})`
      );
    }

    // 9AI-2: Telepath tk_fling with stamina rationing + rotated quaternion + server offset finishes bit-identically
    {
      const cArena = new Arena(40, 40, 1.0);
      cArena.gravity = 30;
      const cStone = makeBumpyStone("stone_9ai_2");
      cStone.position = { x: 6, y: 20, z: 1.5 };
      cStone.rollModule!.orientation = { x: -0.25, y: 0.6, z: -0.35, w: 0.67 };
      const cChar = prefabManager.get("prefab_flyer_character")!.instantiate({ x: 4, y: 20, z: 0 }, cArena) as any;
      cChar.playerId = "p_9ai_tk";
      cChar.energyPool.currentStaminaProp.set(220, cChar.properties);

      const sSim = new ServerGameSimulation({ arenaWidth: 40, arenaHeight: 40 });
      sSim.arena.gravity = 30;
      const sStone = makeBumpyStone("stone_9ai_2");
      sStone.position = { x: 5.7, y: 20.1, z: 1.72 };
      sSim.objects = [sStone];
      const sChar = prefabManager.get("prefab_flyer_character")!.instantiate({ x: 4, y: 20, z: 0 }, sSim.arena) as any;
      sChar.playerId = "p_9ai_tk";
      sSim.characters.set("p_9ai_tk", sChar);

      TelekinesisCapability.grabTarget(cChar, cStone);
      TelekinesisCapability.grabTarget(sChar, sStone);
      const flungC = TelekinesisCapability.flingTarget(cChar, { x: 14, y: 20 }, cArena, 1.0, { vx: 15, vy: 0, vz: 6 })!;
      let tkAct: any = null;
      ClientActionDispatcher.dispatchTkFling(
        (a) => {
          tkAct = a;
        },
        false,
        "p_9ai_tk",
        1,
        cStone.id,
        14,
        20,
        1.0,
        { vx: flungC.velocity.x, vy: flungC.velocity.y, vz: flungC.verticalVelocity },
        { x: flungC.position.x, y: flungC.position.y, z: flungC.position.z },
        extractRoll(flungC)
      );
      sSim.processReliableActions([tkAct]);

      for (let t = 0; t < 240; t++) {
        cChar.updateCharacter(1 / 60, { x: 0, y: 0 }, false, null, cArena, false, [cChar, cStone], false);
        cStone.updatePosition(1 / 60, cArena);
        CollisionResolver.resolveEntityCollisions([cChar, cStone], cArena, 1 / 60, null, "dynamic");
        sSim.step(1 / 60);
      }
      const tkDiff = Math.hypot(cStone.position.x - sStone.position.x, cStone.position.y - sStone.position.y);
      assert(
        tkDiff < 1e-6,
        `9AI-2: Telepath tk_fling bumpy-roll rollout converged bit-identically with stamina rationing (diff=${tkDiff.toExponential(2)})`
      );
    }

    // 9AI-3: Partial Grapple Shove (40% charge) + rotated quaternion + server offset finishes bit-identically
    {
      const cArena = new Arena(40, 40, 1.0);
      cArena.gravity = 30;
      const cStone = makeBumpyStone("stone_9ai_3");
      cStone.position = { x: 4.9, y: 20, z: 0 };
      cStone.rollModule!.orientation = { x: 0.3, y: 0.4, z: -0.5, w: 0.707 };
      const cChar = new Character({ x: 4, y: 20, playerId: "p_9ai_sh" });
      cChar.grappledTarget = cStone;
      (cStone as any).grappledBy = cChar;

      const sSim = new ServerGameSimulation({ arenaWidth: 40, arenaHeight: 40 });
      sSim.arena.gravity = 30;
      const sStone = makeBumpyStone("stone_9ai_3");
      sStone.position = { x: 4.75, y: 20.05, z: 0 };
      sSim.objects = [sStone];
      const sChar = new Character({ x: 4, y: 20, playerId: "p_9ai_sh" });
      sChar.grappledTarget = sStone;
      (sStone as any).grappledBy = sChar;
      sSim.characters.set("p_9ai_sh", sChar);

      GrappleCapability.executeShove(cChar, 0, 0.4);
      let shoveAct: any = null;
      ClientActionDispatcher.dispatchShove(
        (a) => {
          shoveAct = a;
        },
        false,
        "p_9ai_sh",
        1,
        cStone.id,
        0,
        0.4,
        { vx: cStone.velocity.x, vy: cStone.velocity.y, vz: cStone.verticalVelocity },
        { x: cStone.position.x, y: cStone.position.y, z: cStone.position.z },
        extractRoll(cStone)
      );
      sSim.processReliableActions([shoveAct]);

      for (let t = 0; t < 240; t++) {
        cChar.updateCharacter(1 / 60, { x: 0, y: 0 }, false, null, cArena, false, [cChar, cStone], false);
        cStone.updatePosition(1 / 60, cArena);
        CollisionResolver.resolveEntityCollisions([cChar, cStone], cArena, 1 / 60, null, "dynamic");
        sSim.step(1 / 60);
      }
      const shDiff = Math.hypot(cStone.position.x - sStone.position.x, cStone.position.y - sStone.position.y);
      assert(
        shDiff < 1e-6,
        `9AI-3: Partial grapple shove (40%) bumpy-roll rollout converged bit-identically (diff=${shDiff.toExponential(2)})`
      );

      // Verify ServerTelemetryBroadcaster & ObjectBallisticsReconciler sync resting orientation quaternion
      const snap9ai = sSim.getGhostSnapshot();
      const sGhostStone = snap9ai.objects!.find((o) => o.id === "stone_9ai_3")!;
      assert(
        sGhostStone.qx !== undefined && sGhostStone.qw !== undefined,
        "9AI-4a: Server GhostSnapshot broadcasts 3D orientation quaternion (qx..qw) for rollable objects"
      );
      const clientObserverStone = makeBumpyStone("stone_9ai_3");
      clientObserverStone.position = { ...sStone.position };
      const obsLoop: any = {
        enableAuthoritativeObjectSync: true,
        devPanel: { isEditMode: false },
        lastAppliedObjectSeq: 0,
        deletedConsumableIds: new Set<string>(),
        objects: [clientObserverStone],
        players: new Map(),
        allCharacters: [],
        arena: sSim.arena,
      };
      ObjectBallisticsReconciler.syncAuthoritativeObjects(obsLoop, [sGhostStone], "c_obs", 10);
      assert(
        Math.abs(clientObserverStone.rollModule!.orientation.x - sGhostStone.qx!) < 0.002 &&
          Math.abs(clientObserverStone.rollModule!.orientation.w - sGhostStone.qw!) < 0.002,
        "9AI-4b: ObjectBallisticsReconciler syncs resting 3D orientation quaternion from server snapshot"
      );
    }

    // 9AI-5: Live 100ms RTT snapshot stream MUST NOT clamp verticalVelocity on landing bounce or bumpy-roll hops
    // (previously caused 3.47m post-stop slide when 5b/5c zeroed client bounce vz while server trailed in the air!)
    {
      const cArena = new Arena(90, 40, 1.0);
      cArena.gravity = 30;
      const cStone = makeBumpyStone("stone_9ai_5");
      cStone.mass = 0.65;
      cStone.colliderRadius = 0.18;
      cStone.rollModule!.orientation = { x: 0.4, y: -0.3, z: 0.5, w: 0.707 };
      const cChar = new Character({ x: 4, y: 20, playerId: "keyboard" });

      const sSim = new ServerGameSimulation({ arenaWidth: 90, arenaHeight: 40 });
      sSim.arena.gravity = 30;
      const sStone = makeBumpyStone("stone_9ai_5");
      sStone.mass = 0.65;
      sStone.colliderRadius = 0.18;
      sSim.objects = [sStone];
      const sChar = new Character({ x: 4, y: 20, playerId: "client_9ai5" });
      sSim.characters.set("client_9ai5", sChar);

      cChar.pickupModule!.pickup(cChar, cStone);
      sChar.pickupModule!.pickup(sChar, sStone);
      const thrownC = cChar.throwModule!.throwHeldObject(cChar, 11, 20, cArena)!;
      let act5: any = null;
      ClientActionDispatcher.dispatchThrow(
        (a) => {
          act5 = a;
        },
        false,
        "client_9ai5",
        1,
        cStone.id,
        11,
        20,
        false,
        { vx: thrownC.velocity.x, vy: thrownC.velocity.y, vz: thrownC.verticalVelocity },
        { x: thrownC.position.x, y: thrownC.position.y, z: thrownC.position.z },
        extractRoll(thrownC)
      );

      const liveLoop: any = {
        enableAuthoritativeObjectSync: true,
        devPanel: { isEditMode: false },
        lastAppliedObjectSeq: 0,
        deletedConsumableIds: new Set<string>(),
        objects: [cStone],
        players: new Map([["keyboard", { id: "keyboard", character: cChar }]]),
        allCharacters: [cChar],
        character: cChar,
        primaryCharacter: cChar,
        arena: cArena,
        inputManager: { draggedEntity: null },
      };

      const snapQueue: Array<{ deliverTick: number; snap: any }> = [];
      let killedBounces = 0;
      let maxPostStopSlide = 0;
      let clientFirstStopX: number | null = null;
      let seq = 1;
      for (let t = 0; t < 900; t++) {
        cChar.updateCharacter(1 / 60, { x: 0, y: 0 }, false, null, cArena, false, [cChar, cStone], false);
        cStone.updatePosition(1 / 60, cArena);
        CollisionResolver.resolveEntityCollisions([cChar, cStone], cArena, 1 / 60, null, "dynamic");
        if (t === 3 && act5) {
          sSim.processReliableActions([act5]);
        }
        sSim.step(1 / 60);
        if (clientFirstStopX === null && cStone.isSleeping) {
          clientFirstStopX = cStone.position.x;
        }
        const snap = sSim.getGhostSnapshot(100, "client_9ai5");
        snap.seq = seq++;
        snapQueue.push({ deliverTick: t + 3, snap });
        while (snapQueue.length > 0 && snapQueue[0].deliverTick <= t) {
          const { snap: s } = snapQueue.shift()!;
          const prevVz = cStone.verticalVelocity;
          const prevX = cStone.position.x;
          ObjectBallisticsReconciler.syncAuthoritativeObjects(liveLoop, s.objects!, "client_9ai5", s.seq);
          if (prevVz > 0.1 && cStone.verticalVelocity <= 0) killedBounces++;
          const jump = Math.abs(cStone.position.x - prevX);
          if (jump > maxPostStopSlide) maxPostStopSlide = jump;
        }
      }
      const stopDelta = Math.abs(sStone.position.x - (clientFirstStopX ?? cStone.position.x));
      assert(
        killedBounces === 0 && stopDelta < 0.002 && maxPostStopSlide < 0.002,
        `9AI-5: Live 100ms RTT stream preserved bounces and finished with 0 post-stop slide (killedBounces=${killedBounces}, stopDelta=${stopDelta.toFixed(6)}m, maxJump=${maxPostStopSlide.toFixed(6)}m)`
      );
    }
  }

  // 9AJ. Character-Anchored Frozen Telekinesis (Throw Prep / Gun Shoot) on Gamepad & Mouse/Keyboard
  {
    const { ModularBlockEvaluator } = await import("../src/input/schema/ModularBlockEvaluator.js");
    const { Arena } = await import("../src/engine/Arena.js");
    const { GameObject } = await import("../src/engine/GameObject.js");
    const { GunModule } = await import("../src/engine/GunModule.js");
    const { TelekinesisCapability } = await import("../src/character/capabilities/TelekinesisCapability.js");

    const arena9aj = new Arena(24, 16, 1.0);
    const flyer9aj = prefabManager.get("prefab_flyer_character")!.instantiate({ x: 8, y: 8, z: 0 }, arena9aj) as any;
    flyer9aj.playerId = "p_9aj";
    const blaster9aj = new GameObject({
      id: "blaster_9aj",
      name: "Blaster",
      position: { x: 11, y: 8, z: 1.5 },
      gunModule: new GunModule({ enabled: true, fireRate: 6 }),
    });
    TelekinesisCapability.grabTarget(flyer9aj, blaster9aj);

    // 1. Gamepad with player-anchored cursor + camera clamped (lagging/edge viewport offset fixed while character moves +2.0m):
    // Freezing object control / shooting floating gun (GamepadRT = button index 7) MUST move telekineticFrozenPos by +2.0m with character!
    const gpVp = { x: 0, y: 0, width: 1000, height: 700, scale: 40, offsetX: 100, offsetY: 100 };
    const gpSlot: any = {
      aimPos: { x: 11, y: 8 },
      aimOffset: { x: 3, y: 0 },
      aimViewportPos: { x: 540, y: 420 },
      isActive: true,
    };
    const fakeInputGp: any = {
      gamepadSlots: new Map([[0, gpSlot]]),
      getGamepadViewport: () => gpVp,
      clampWorldPosToView: (p: any) => p,
      syncGamepadViewportPosFromWorldPos: () => {},
      getActiveKeys: () => [],
      actualMousePos: { x: 11, y: 8 },
      mousePos: { x: 11, y: 8 },
    };
    const gpBlocks = JSON.parse(JSON.stringify(flyer9aj.controlSchema.gamepad.blocks));
    let rtDown = true;
    let rtJustPressed = true;
    let rtJustReleased = false;
    const makeGpCtx = (): any => ({
      character: flyer9aj,
      arena: arena9aj,
      candidateEntities: [blaster9aj],
      dt: 1 / 60,
      isEditMode: false,
      isMouseButtonDown: () => false,
      gamepadStates: {
        slotIndex: 0,
        leftStick: { x: 0, y: 0 },
        rightStick: { x: 0, y: 0 },
        isDown: (b: number) => b === 7 && rtDown,
        justPressed: (b: number) => b === 7 && rtJustPressed,
        justReleased: (b: number) => b === 7 && rtJustReleased,
        getValue: (b: number) => (b === 7 && rtDown ? 1.0 : 0.0),
      },
      getGamepadAxis: () => ({ x: 0, y: 0 }),
      getGamepadButtonValue: (_s: number, b: number) => (b === 7 && rtDown ? 1.0 : 0.0),
      reticleAimPos: { ...gpSlot.aimPos },
      mouseAimPos: { ...gpSlot.aimPos },
    });

    ModularBlockEvaluator.evaluateBlocks(gpBlocks, makeGpCtx(), fakeInputGp);
    assert(
      flyer9aj.isTelekineticObjectControl === true &&
        Math.abs((flyer9aj.telekineticFrozenPos?.x ?? 0) - 11.0) < 0.01,
      `9AJ-1a: Gamepad RT engaged frozen telekinetic control at x=11.0 (got ${flyer9aj.telekineticFrozenPos?.x})`
    );
    // Character moves +2.0m while camera viewport offset stays clamped at 100px:
    flyer9aj.position.x = 10.0;
    rtJustPressed = false;
    ModularBlockEvaluator.evaluateBlocks(gpBlocks, makeGpCtx(), fakeInputGp);
    assert(
      Math.abs((flyer9aj.telekineticFrozenPos?.x ?? 0) - 13.0) < 0.01 &&
        Math.abs(gpSlot.aimPos.x - 13.0) < 0.01,
      `9AJ-1b: Gamepad player-anchored frozen TK target moved 1:1 with character (+2.0m -> x=13.0) despite clamped screen camera (got frozen=${flyer9aj.telekineticFrozenPos?.x}, aim=${gpSlot.aimPos.x})`
    );

    // 2. Keyboard & Mouse with frozenObjectAnchor = "player" (default on Telepath KBM):
    flyer9aj.isTelekineticObjectControl = false;
    flyer9aj.telekineticFrozenPos = null;
    flyer9aj.position.x = 8.0;
    blaster9aj.position.x = 11.0;
    let lmbDown = true;
    let lmbJustPressed = true;
    let lmbJustReleased = false;
    const fakeInputKbm: any = {
      keyboardViewport: gpVp,
      actualMousePos: { x: 11, y: 8 },
      mousePos: { x: 11, y: 8 },
      wantsKeyboardPlayerCursorLock: false,
      keyboardPlayerCursorVirtualActive: false,
      telekineticVirtualMouseActive: false,
      getActiveKeys: () => [],
      beginTelekineticObjectControl(pos: any) {
        this.telekineticVirtualMouseActive = true;
        this.actualMousePos = { ...pos };
        this.mousePos = { ...pos };
      },
      endTelekineticObjectControl() {
        this.telekineticVirtualMouseActive = false;
      },
      setKeyboardPlayerCursorMode(active: boolean) {
        this.wantsKeyboardPlayerCursorLock = active;
        this.keyboardPlayerCursorVirtualActive = active;
      },
      clampWorldPosToView: (p: any) => p,
      syncClientPosFromWorldPos: () => {},
    };
    const kbmBlocks = JSON.parse(JSON.stringify(flyer9aj.controlSchema.keyboardMouse.blocks));
    const makeKbmCtx = (): any => ({
      character: flyer9aj,
      arena: arena9aj,
      candidateEntities: [blaster9aj],
      dt: 1 / 60,
      isEditMode: false,
      isMouseButtonDown: (b: number) => b === 0 && lmbDown,
      mouseStates: {
        isDown: (b: number) => b === 0 && lmbDown,
        justPressed: (b: number) => b === 0 && lmbJustPressed,
        justReleased: (b: number) => b === 0 && lmbJustReleased,
      },
      getGamepadAxis: () => ({ x: 0, y: 0 }),
      mouseAimPos: { ...fakeInputKbm.actualMousePos },
    });
    ModularBlockEvaluator.evaluateBlocks(kbmBlocks, makeKbmCtx(), fakeInputKbm);
    flyer9aj.position.x = 10.5; // character moves +2.5m while camera gpVp stays clamped!
    lmbJustPressed = false;
    ModularBlockEvaluator.evaluateBlocks(kbmBlocks, makeKbmCtx(), fakeInputKbm);
    assert(
      Math.abs((flyer9aj.telekineticFrozenPos?.x ?? 0) - 13.5) < 0.01 &&
        Math.abs(fakeInputKbm.actualMousePos.x - 13.5) < 0.01,
      `9AJ-2a: KBM frozenObjectAnchor='player' locked frozen TK target & virtual reticle relative to character (+2.5m -> x=13.5, got frozen=${flyer9aj.telekineticFrozenPos?.x})`
    );

    // 3. KBM with Game Cursor module (anchorMode: "player") + frozenObjectAnchor: "inherit" shifts KBM cursor with character even outside freeze!
    lmbDown = false;
    lmbJustReleased = true;
    ModularBlockEvaluator.evaluateBlocks(kbmBlocks, makeKbmCtx(), fakeInputKbm);
    lmbJustReleased = false;
    const kbmTkBlk = kbmBlocks.find((b: any) => b.type === "telekinesis");
    kbmTkBlk.frozenObjectAnchor = "inherit";
    kbmBlocks.unshift({
      type: "cursor",
      id: "kbm_cursor_test",
      name: "Game Cursor",
      enabled: true,
      stick: "none",
      controlMode: "freeCursor",
      activationMode: "whenTelekinesis",
      anchorMode: "player",
      followCharacter: true,
      mouseSensitivity: 1.0,
    });
    fakeInputKbm.actualMousePos = { x: 13.5, y: 8.0 };
    ModularBlockEvaluator.evaluateBlocks(kbmBlocks, makeKbmCtx(), fakeInputKbm); // initializes _prevCursorCharPos at x=10.5
    flyer9aj.position.x = 12.0; // character moves +1.5m during free horizontal telekinesis!
    ModularBlockEvaluator.evaluateBlocks(kbmBlocks, makeKbmCtx(), fakeInputKbm);
    assert(
      fakeInputKbm.keyboardPlayerCursorVirtualActive === true &&
        Math.abs(fakeInputKbm.actualMousePos.x - 15.0) < 0.01,
      `9AJ-2b: KBM Game Cursor (anchorMode='player', whenTelekinesis) shifted KBM cursor +1.5m with character (got ${fakeInputKbm.actualMousePos.x})`
    );
  }

  clientA.disconnect();
  clientB.disconnect();
  roomManager.stop();
  await new Promise<void>((resolve) => server.close(() => resolve()));

  console.log("\n🎉 ALL COMPREHENSIVE MULTIPLAYER CREATURE & ABILITY TESTS PASSED 100%!");
  process.exit(0);
}

runTest().catch((err) => {
  console.error("❌ TEST CRASHED:", err);
  process.exit(1);
});
