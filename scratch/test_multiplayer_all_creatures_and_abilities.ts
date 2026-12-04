import http from "node:http";
import WebSocket from "ws";
import { UniversalRoomManager } from "../src/server/UniversalRoomManager.js";
import { OnlineRoomClient } from "../src/network/OnlineRoomClient.js";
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
  assert(Boolean(sCharB.flightModule?.enabled), "Server B has FlightModule enabled");
  assert(Boolean(sCharB.telekinesisModule?.enabled), "Server B has TelekinesisModule enabled");

  await waitUntil(() => Boolean(latestSnapA && latestSnapB), 1500, "initial ghost snapshots");
  const bGhostOnA = latestSnapA!.characters!.find((c) => c.id === clientB.clientId);
  const aGhostOnA = latestSnapA!.characters!.find((c) => c.id === clientA.clientId);
  assert(bGhostOnA?.prefabId === "prefab_flyer_character", "Client A ghost for B carries prefab_flyer_character");
  assert(bGhostOnA?.flightEnabled === true, "Client A ghost for B carries flightEnabled=true");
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

  // Clean shutdown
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
