// Entity behaviours (Unity-style components): runtime side. An Actor is a live entity driven by the behaviours its
// EntityDef lists (src/behaviours.ts holds their parameter schemas). Each behaviour reads its parameters from the
// actor's current def every frame, so edits made in the Inspector apply right away, even while playing.
// Behaviours talk to each other through `actor.get(Type)` (like Unity's GetComponent) and to the world (props,
// collisions, thrown objects) through the ActorWorld interface that VillageLevel implements.
// Every scene instance (PlacedProp) whose entity has runtime behaviours gets an Actor; the actor's position IS the
// instance's position. The player is just an instance of an entity with PlayerInput (scenes may have none).

import { actionDurationMs, actionFrameStartMs, Animator, DIG_IMPACT_FRAME, STRIKE_HIT_FRAME, THROW_RELEASE_FRAME } from './animator';
import type { TileCollisionGrid } from './collision';
import { getBehaviourParams, hasBehaviour, type BehaviourParams, type BehaviourType } from './behaviours';
import type { EntityDef, FacingDir } from './entities';
import type { FireflySystem } from './fireflies';
import { isDown } from './input';
import { getItemDef, isItemId, type ItemDef, type ItemId } from './items';
import type { PlacedProp } from './level';
import { playSfx, playVowelO } from './sfx';
import { applyVariable, compareVariable, getVariable, type VariableCompareOp, type VariableStores } from './variables';

const TILE = 16;

/** Axis-aligned box in world px (x0/y0 inclusive top-left, x1/y1 bottom-right). */
export interface WorldBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** What behaviours need from the world they live in (implemented by VillageLevel). */
export interface ActorWorld {
  readonly collisionGrid: TileCollisionGrid;
  readonly collisionsEnabled: boolean;
  readonly worldWidth: number;
  readonly worldHeight: number;
  /** False while build mode is on: Space / E place and cycle builds instead of attacking or lifting. */
  readonly attackEnabled: boolean;
  /** True while a sequence plays: pauses the NPC being spoken to. */
  readonly sequenceActive: boolean;
  /** True while a sequence that locks the player plays (SequenceDef.lockPlayer): freezes player controls. */
  readonly playerLocked: boolean;
  /** The scene prop that initiated the active sequence (if any), so its Wander pauses while talking. */
  readonly sequenceSpeakerProp: PlacedProp | null;
  /** Starts `sequenceId` (triggered by E on an entity with Trigger Sequence). Returns true if opened. */
  startSequence(sequenceId: string, sourceProp: PlacedProp | null): boolean;
  /** The player (first instance driven by PlayerInput), or null when the scene has none. */
  readonly player: Actor | null;
  /** Prop in `box` closest to (fromX, fromY), optionally only those passing `accept`. */
  findPropInBox(box: WorldBox, fromX: number, fromY: number, accept?: (p: PlacedProp) => boolean): PlacedProp | null;
  /**
   * Moves a prop to (nx, ny) carrying its collision cells along; refused (false) if its feet or footprint would enter
   * another solid or the player's feet box.
   */
  tryMoveProp(prop: PlacedProp, nx: number, ny: number): boolean;
  /** Knocks a prop out (smoke cloud). */
  destroyProp(prop: PlacedProp): void;
  /** Removes a prop from the world to carry it; returns its definition. */
  pickUpProp(prop: PlacedProp): EntityDef | null;
  /** The scene's shared firefly system (created on first use, when the first Firefly joins). */
  readonly fireflies: FireflySystem;
  /** Launches a thrown object from ground position (x, y) at height z. */
  launchThrown(stamp: EntityDef, x: number, y: number, z: number, vx: number, vy: number, vz: number, gravity: number): void;
  /** Global + scene game variables (Pickup, Gate). */
  readonly variableStores: VariableStores;
  /** Starts `sequenceId` now, or right after the one playing ends. */
  queueSequence(sequenceId: string): void;
  /** New instance of entity `entityId` with its bottom-center at (x, y) (e.g. a dropped heart). */
  spawnEntity(entityId: string, x: number, y: number): PlacedProp | null;
  /** Removes a prop without killing it (collected pickup, opened gate); `puff` = smoke cloud. */
  consumeProp(prop: PlacedProp, puff: boolean): void;
  /** The player ran out of hearts (the game flow respawns them). */
  onPlayerDefeated(): void;
  /** Moves the player to spawn point `spawnId` of scene `sceneId` (fade out / in). */
  requestTravel(sceneId: string, spawnId: number): void;
  /** Every scene instance (read only), e.g. to find instances of an entity. */
  readonly placedProps: readonly PlacedProp[];
}

/** Instance of base entity `entityId` (other than `self`) whose feet are closest to (x, y), with its distance. */
function nearestInstanceOf(
  world: ActorWorld, entityId: string, self: PlacedProp, x: number, y: number,
): { prop: PlacedProp; dist: number } | null {
  if (!entityId) return null;
  let best: PlacedProp | null = null;
  let bestDist = Infinity;
  for (const p of world.placedProps) {
    if (p === self || p.baseId !== entityId || p.actor?.get(Health)?.dead) continue;
    const d = Math.hypot(p.x - x, p.y - y);
    if (d < bestDist) {
      bestDist = d;
      best = p;
    }
  }
  return best ? { prop: best, dist: bestDist } : null;
}

export abstract class Behaviour<T extends BehaviourType = BehaviourType> {
  abstract readonly type: T;
  constructor(readonly actor: Actor) {}

  /** Current parameters, read from the actor's def (live Inspector edits). */
  get params(): BehaviourParams<T> {
    return getBehaviourParams(this.actor.def, this.type)!;
  }

  /** Back to the initial state (scene load, Play / Reset). */
  reset(): void {}
  update(_dt: number): void {}
}

/** Box of half size `half` centered `reach` px in front of the actor's feet, in its facing direction. */
function frontBox(a: Actor, reach: number, half: number): WorldBox {
  let hx = a.x;
  let hy = a.feetCenterY;
  if (a.dir === 'left') hx -= reach;
  else if (a.dir === 'right') hx += reach;
  else if (a.dir === 'up') hy -= reach;
  else hy += reach;
  return { x0: hx - half, y0: hy - half, x1: hx + half, y1: hy + half };
}

// ---------------------------------------------------------------------------
// Behaviours
// ---------------------------------------------------------------------------

export const INVENTORY_SLOTS = 10;

export interface InventorySnapshot {
  slots: (ItemId | null)[];
  selected: number;
}

const SLOT_KEYS: readonly [string, string][] = [
  ['Digit1', 'Numpad1'],
  ['Digit2', 'Numpad2'],
  ['Digit3', 'Numpad3'],
  ['Digit4', 'Numpad4'],
  ['Digit5', 'Numpad5'],
  ['Digit6', 'Numpad6'],
  ['Digit7', 'Numpad7'],
  ['Digit8', 'Numpad8'],
  ['Digit9', 'Numpad9'],
  ['Digit0', 'Numpad0'],
];

function readSlotKeyMask(): number {
  let mask = 0;
  for (let i = 0; i < SLOT_KEYS.length; i++) {
    const [d, n] = SLOT_KEYS[i];
    if (isDown(d) || isDown(n)) mask |= 1 << i;
  }
  return mask;
}

/** Pure simulation state for a 10-slot hotbar inventory (no DOM / UI). */
export class Inventory extends Behaviour<'inventory'> {
  readonly type = 'inventory';
  readonly slots: (ItemId | null)[] = Array(INVENTORY_SLOTS).fill(null);
  selected = 0;

  reset(): void {
    const p = this.params;
    const raw = [p.slot1, p.slot2, p.slot3, p.slot4, p.slot5, p.slot6, p.slot7, p.slot8, p.slot9, p.slot10];
    for (let i = 0; i < INVENTORY_SLOTS; i++) {
      const id = raw[i];
      this.slots[i] = isItemId(id) ? id : null;
    }
    this.selected = 0;
  }

  select(index: number): void {
    if (index >= 0 && index < INVENTORY_SLOTS) this.selected = index;
  }

  get selectedId(): ItemId | null {
    return this.slots[this.selected] ?? null;
  }

  get selectedItem(): ItemDef | null {
    return getItemDef(this.selectedId);
  }

  setSlot(index: number, id: ItemId | null): void {
    if (index >= 0 && index < INVENTORY_SLOTS) this.slots[index] = id;
  }

  snapshot(): InventorySnapshot {
    return { slots: [...this.slots], selected: this.selected };
  }

  restore(snap: InventorySnapshot): void {
    for (let i = 0; i < INVENTORY_SLOTS; i++) {
      this.slots[i] = snap.slots[i] ?? null;
    }
    this.select(snap.selected);
  }
}

/** Keyboard controller: feeds Locomotion, selects Inventory slots, and triggers Attack / Lift & Throw. */
export class PlayerInput extends Behaviour<'playerInput'> {
  readonly type = 'playerInput';
  private attackHeld = false;
  private liftHeld = false;
  private digitHeld = 0;

  reset(): void {
    this.attackHeld = false;
    this.liftHeld = false;
    this.digitHeld = 0;
  }

  update(): void {
    const a = this.actor;
    const digitMask = readSlotKeyMask();
    if (a.world.playerLocked) {
      a.get(Locomotion)?.setInput(0, 0);
      // Keep held flags synced so the E / Space press that ends the sequence doesn't trigger an action right after
      this.attackHeld = isDown('Space');
      this.liftHeld = isDown('KeyE');
      this.digitHeld = digitMask;
      return;
    }

    let mx = 0, my = 0;
    if (isDown('KeyA') || isDown('ArrowLeft')) mx -= 1;
    if (isDown('KeyD') || isDown('ArrowRight')) mx += 1;
    if (isDown('KeyW') || isDown('ArrowUp')) my -= 1;
    if (isDown('KeyS') || isDown('ArrowDown')) my += 1;
    // Plant your feet while celebrating a placed build
    if (a.get(Builder)?.busy) mx = my = 0;
    a.get(Locomotion)?.setInput(mx, my, isDown('ShiftLeft') || isDown('ShiftRight'));

    const enabled = a.world.attackEnabled;
    // Select inventory slot on fresh digit press (1-9, 0); disabled during build mode where 1-9 pick build items
    if (enabled) {
      const inv = a.get(Inventory);
      if (inv) {
        for (let i = 0; i < INVENTORY_SLOTS; i++) {
          const bit = 1 << i;
          if ((digitMask & bit) !== 0 && (this.digitHeld & bit) === 0) inv.select(i);
        }
      }
    }
    this.digitHeld = digitMask;

    const attackDown = enabled && isDown('Space');
    const liftDown = enabled && isDown('KeyE');
    const attackPressed = attackDown && !this.attackHeld;
    const liftPressed = liftDown && !this.liftHeld;
    this.attackHeld = attackDown;
    this.liftHeld = liftDown;

    const carry = a.get(CarryThrow);
    if (carry?.carried) {
      // Wait for the lift animation to finish before allowing a throw
      if (carry.lifting) return;
      // While carrying, E or Space throws (no attacking with a boulder overhead)
      if (attackPressed || liftPressed) carry.throwCarried();
      return;
    }

    // E interacts with an entity carrying Trigger Sequence in front of the player before attempting Lift & Throw
    if (liftPressed) {
      const interactBox = frontBox(a, 13, 8);
      const talkTarget = a.world.findPropInBox(interactBox, a.x, a.feetCenterY, (p) => {
        if (p === a.prop) return false;
        const dlgId = getBehaviourParams(p.stamp, 'triggerSequence')?.sequence;
        return !!dlgId;
      });
      if (talkTarget) {
        const dlgId = getBehaviourParams(talkTarget.stamp, 'triggerSequence')!.sequence;
        if (talkTarget.actor) {
          talkTarget.actor.face(a.x - talkTarget.x, a.y - talkTarget.y);
          talkTarget.actor.moving = false;
        }
        if (a.world.startSequence(dlgId, talkTarget)) {
          a.get(Locomotion)?.setInput(0, 0);
          return;
        }
      }
    }

    const attack = a.get(Attack);
    const role: AttackActionRole = a.get(Inventory)?.selectedItem?.action === 'dig' ? 'dig' : 'strike';
    if (attack && attackDown) attack.holdSwing(role);
    // Only a fresh press hits (holding Space doesn't keep destroying things)
    if (attack && attackPressed) attack.strike(role);
    if (carry && liftPressed) carry.tryLift();
  }
}

/** Velocity-based movement with acceleration / braking and axis-separated AABB collisions at the feet. */
export class Locomotion extends Behaviour<'locomotion'> {
  readonly type = 'locomotion';
  vx = 0;
  vy = 0;
  /** Multiplier on max speed set by other behaviours (e.g. carrying something). */
  speedScale = 1;
  /** Moving at Run speed this frame (a controller asked to run and Run speed > 0); the run animation plays. */
  running = false;
  private inputX = 0;
  private inputY = 0;
  private runInput = false;

  /** Desired direction for this frame (any length; normalized here), set by a controller; `run` uses Run speed. */
  setInput(x: number, y: number, run = false): void {
    this.inputX = x;
    this.inputY = y;
    this.runInput = run;
  }

  reset(): void {
    this.vx = this.vy = 0;
    this.inputX = this.inputY = 0;
    this.runInput = false;
    this.running = false;
    this.speedScale = 1;
  }

  update(dt: number): void {
    const a = this.actor;
    const p = this.params;
    const len = Math.hypot(this.inputX, this.inputY);
    let tx = 0, ty = 0;
    this.running = len > 0 && this.runInput && p.runSpeed > 0;
    if (len > 0) {
      const speed = (this.running ? p.runSpeed : p.maxSpeed) * this.speedScale;
      tx = (this.inputX / len) * speed;
      ty = (this.inputY / len) * speed;
      a.dir = this.inputX < 0 ? 'left' : this.inputX > 0 ? 'right' : this.inputY < 0 ? 'up' : 'down';
    }

    // Steer the velocity toward the target at the acceleration (input) or braking (no input) rate
    const rate = len > 0 ? p.acceleration : p.deceleration;
    const dvx = tx - this.vx;
    const dvy = ty - this.vy;
    const dl = Math.hypot(dvx, dvy);
    const step = rate * dt;
    if (dl <= step) {
      this.vx = tx;
      this.vy = ty;
    } else {
      this.vx += (dvx / dl) * step;
      this.vy += (dvy / dl) * step;
    }

    const dx = this.vx * dt;
    const dy = this.vy * dt;
    if (dx !== 0 || dy !== 0) {
      const w = a.world;
      if (w.collisionsEnabled) {
        const res = w.collisionGrid.moveAabb({ x: a.x, y: a.y - p.feetHalfH, halfW: p.feetHalfW, halfH: p.feetHalfH }, dx, dy);
        a.x = res.x;
        a.y = res.y + p.feetHalfH;
        if (res.hitX) this.vx = 0;
        if (res.hitY) this.vy = 0;
      } else {
        a.x += dx;
        a.y += dy;
      }
    }

    // Walk cycle while steering or still sliding to a stop
    a.moving = len > 0 || Math.hypot(this.vx, this.vy) > 4;
    a.animTime = a.moving ? a.animTime + dt : 0;
  }
}

export type AttackActionRole = 'strike' | 'dig';

/** Melee swing (or tool dig) in front of the feet. */
export class Attack extends Behaviour<'attack'> {
  readonly type = 'attack';
  /** Seconds left of the swing pose. */
  swingTimer = 0;
  /** Which action animation plays for the active swing ('strike' or 'dig'). */
  swingRole: AttackActionRole = 'strike';
  /** Counts strikes (each press that swings), so the Animator restarts the action animation on a new one. */
  swingId = 0;
  /** Seconds until the pending hit/dig lands, or -1. */
  private hitIn = -1;
  private pendingRole: AttackActionRole = 'strike';

  reset(): void {
    this.swingTimer = 0;
    this.swingRole = 'strike';
    this.pendingRole = 'strike';
    this.hitIn = -1;
  }

  /** Drops a hit that hasn't landed yet (lifting something, a build celebration). */
  cancelHit(): void {
    this.hitIn = -1;
  }

  get hitBox(): WorldBox {
    const p = this.params;
    return frontBox(this.actor, p.reach, p.hitBoxHalf);
  }

  /** Keeps the swing pose up (held Space). */
  holdSwing(role: AttackActionRole = 'strike'): void {
    this.swingTimer = this.params.swingTime;
    if (this.hitIn < 0) this.swingRole = role;
  }

  /**
   * Swings (or digs): the effect lands when the action animation reaches its impact frame (STRIKE_HIT_FRAME /
   * DIG_IMPACT_FRAME, at once for entities without one). One action at a time: a press while pending is ignored.
   */
  strike(role: AttackActionRole = 'strike'): void {
    if (this.hitIn >= 0) return;
    this.swingRole = role;
    this.pendingRole = role;
    this.swingId++;
    const frame = role === 'dig' ? DIG_IMPACT_FRAME : STRIKE_HIT_FRAME;
    const delay = actionFrameStartMs(this.actor.def, role, this.actor.dir, frame) / 1000;
    if (delay > 0) this.hitIn = delay;
    else if (role === 'dig') this.digImpact();
    else this.hit();
  }

  /** Ground dig impact (audio feedback without damaging or breaking props). */
  private digImpact(): void {
    playSfx('swing');
  }

  /**
   * One hit on the closest prop in the hit box: damages it if it has Health, otherwise knocks it out (only
   * Breakable ones when Targets is "Health / Breakable only").
   */
  private hit(): void {
    const a = this.actor;
    const p = this.params;
    const onlyHealth = p.targets === 'health';
    playSfx('swing');
    const target = a.world.findPropInBox(this.hitBox, a.x, a.feetCenterY, (q) => {
      if (q === a.prop) return false;
      const h = q.actor?.get(Health);
      if (h) return !h.dead;
      return !onlyHealth || hasBehaviour(q.stamp, 'breakable');
    });
    if (!target) return;
    const health = target.actor?.get(Health);
    if (health) health.damage(p.damage, a.x, a.y);
    else {
      playSfx('hit');
      a.world.destroyProp(target);
    }
  }

  update(dt: number): void {
    if (this.swingTimer > 0) this.swingTimer = Math.max(0, this.swingTimer - dt);
    if (this.hitIn >= 0) {
      this.hitIn -= dt;
      if (this.hitIn <= 0) {
        this.hitIn = -1;
        if (this.pendingRole === 'dig') this.digImpact();
        else this.hit();
      }
    }
  }
}

/** Seconds the swing pose is shown after a throw. */
const THROW_POSE_TIME = 0.22;

/** Lifts entities with the Throwable behaviour, carries them overhead and throws them. */
export class CarryThrow extends Behaviour<'carryThrow'> {
  readonly type = 'carryThrow';
  /** Entity held overhead, or null. */
  carried: EntityDef | null = null;
  /** Seconds left of the throw pose. */
  throwPoseTimer = 0;
  /** Counts throws (each press that throws), so the Animator restarts the throw animation on a new one. */
  throwId = 0;
  /** Counts lifts, so the Animator restarts the lift animation on a new pickup. */
  liftId = 0;
  /** Seconds left in the lift wind-up animation. */
  liftTimer = 0;
  private liftDuration = 0;
  /** Seconds until the carried object leaves the hands (the throw animation's release frame), or -1. */
  private throwIn = -1;

  reset(): void {
    this.carried = null;
    this.throwPoseTimer = 0;
    this.liftTimer = 0;
    this.liftDuration = 0;
    this.throwIn = -1;
  }

  /** Lifting: playing the pickup animation before the object rests overhead. */
  get lifting(): boolean {
    return this.liftTimer > 0;
  }

  /** Progress (0..1) from ground pickup height to full overhead carry height. */
  get liftProgress(): number {
    return this.liftDuration > 0 ? Math.min(1, 1 - this.liftTimer / this.liftDuration) : 1;
  }

  /** Throwing: winding up to the release frame, or in the pose right after it. */
  get throwing(): boolean {
    return this.throwIn >= 0 || this.throwPoseTimer > 0;
  }

  get liftBox(): WorldBox {
    const p = this.params;
    return frontBox(this.actor, p.liftReach, p.liftBoxHalf);
  }

  tryLift(): void {
    const a = this.actor;
    const target = a.world.findPropInBox(this.liftBox, a.x, a.feetCenterY, (p) => p !== a.prop && hasBehaviour(p.stamp, 'throwable'));
    if (!target) return;
    this.carried = a.world.pickUpProp(target);
    this.liftId++;
    const ms = actionDurationMs(a.def, 'lift', a.dir);
    this.liftDuration = this.liftTimer = ms > 0 ? ms / 1000 : 0;
    const attack = a.get(Attack);
    if (attack) {
      attack.swingTimer = 0;
      attack.cancelHit();
    }
  }

  /**
   * Throws the carried object: it leaves the hands when the throw animation reaches its release frame
   * (THROW_RELEASE_FRAME, at once for entities without one). A press while lifting or throwing is ignored.
   */
  throwCarried(): void {
    if (!this.carried || this.lifting || this.throwIn >= 0) return;
    this.throwId++;
    const delay = actionFrameStartMs(this.actor.def, 'throw', this.actor.dir, THROW_RELEASE_FRAME) / 1000;
    if (delay > 0) this.throwIn = delay;
    else this.launch();
  }

  /** The carried object leaves the hands in the facing direction (a short arc; it lands as a prop again). */
  private launch(): void {
    const stamp = this.carried;
    if (!stamp) return;
    const a = this.actor;
    const p = this.params;
    const dx = a.dir === 'left' ? -1 : a.dir === 'right' ? 1 : 0;
    const dy = a.dir === 'up' ? -1 : a.dir === 'down' ? 1 : 0;
    a.world.launchThrown(stamp, a.x, a.y, p.carryHeight, dx * p.throwSpeed, dy * p.throwSpeed, p.throwUpSpeed, p.gravity);
    this.carried = null;
    this.throwPoseTimer = THROW_POSE_TIME;
  }

  update(dt: number): void {
    if (this.liftTimer > 0) this.liftTimer = Math.max(0, this.liftTimer - dt);
    if (this.throwPoseTimer > 0) this.throwPoseTimer = Math.max(0, this.throwPoseTimer - dt);
    if (this.throwIn >= 0) {
      this.throwIn -= dt;
      if (this.throwIn <= 0) {
        this.throwIn = -1;
        this.launch();
      }
    }
    const loco = this.actor.get(Locomotion);
    if (loco) loco.speedScale = this.lifting ? 0 : this.carried ? this.params.carrySpeedScale : 1;
  }
}

/** Build mode permission + the "build placed" celebration (jump, then arms raised). */
export class Builder extends Behaviour<'builder'> {
  readonly type = 'builder';
  /** Seconds left of the celebration (feet planted while > 0). */
  celebrateTimer = 0;

  reset(): void {
    this.celebrateTimer = 0;
  }

  get busy(): boolean {
    return this.celebrateTimer > 0;
  }

  /** Seconds since the celebration started (0 when not celebrating). */
  get celebrateElapsed(): number {
    return this.busy ? this.params.celebrateTime - this.celebrateTimer : 0;
  }

  /** Called after the actor placed a build. */
  celebrate(): void {
    this.celebrateTimer = this.params.celebrateTime;
    const attack = this.actor.get(Attack);
    if (attack) {
      attack.swingTimer = 0;
      attack.cancelHit();
    }
  }

  update(dt: number): void {
    if (this.celebrateTimer > 0) this.celebrateTimer = Math.max(0, this.celebrateTimer - dt);
  }
}

/** Idle pause -> walk to a random point near home -> idle ... (stops at solid cells / the player). */
export class Wander extends Behaviour<'wander'> {
  readonly type = 'wander';
  homeX = 0;
  homeY = 0;
  /** True while walking a leg toward (targetX, targetY). */
  walking = false;
  targetX = 0;
  targetY = 0;
  /** Seconds left in the current idle pause or walk leg. */
  private timer = 0;

  reset(): void {
    const a = this.actor;
    this.setHome(a.x, a.y);
    this.walking = false;
    this.timer = 0.5 + Math.random() * 2;
    a.animTime = Math.random() * 10;
    a.faceRight = Math.random() < 0.5;
  }

  /** New home (placed / dragged in the editor, or the spot next to the player after seeking them). */
  setHome(x: number, y: number): void {
    this.homeX = this.targetX = x;
    this.homeY = this.targetY = y;
  }

  /** Stops walking and stays idle around (x, y) for `seconds`. */
  lingerAt(x: number, y: number, seconds: number): void {
    this.setHome(x, y);
    this.walking = false;
    this.actor.moving = false;
    this.timer = seconds;
  }

  update(dt: number): void {
    const a = this.actor;
    const prop = a.prop;
    if (!prop || a.get(SeekPlayer)?.busy || a.get(EnemyChase)?.busy || a.get(FollowEntity)?.busy) return;
    if (a.world.sequenceActive && a.world.sequenceSpeakerProp === prop) {
      this.walking = false;
      a.moving = false;
      return;
    }
    const p = this.params;
    const w = a.world;
    this.timer -= dt;

    if (!this.walking) {
      if (this.timer > 0) return;
      const ang = Math.random() * Math.PI * 2;
      const d = p.radius * Math.sqrt(Math.random());
      this.targetX = Math.max(TILE, Math.min(w.worldWidth - TILE, this.homeX + Math.cos(ang) * d));
      this.targetY = Math.max(TILE, Math.min(w.worldHeight - TILE / 2, this.homeY + Math.sin(ang) * d));
      this.walking = true;
      a.moving = true;
      this.timer = 6; // give up on a leg after a few seconds
      a.animTime = 0;
      return;
    }

    const dx = this.targetX - a.x;
    const dy = this.targetY - a.y;
    const dist = Math.hypot(dx, dy);
    const step = p.speed * dt;
    let stop = dist <= step || this.timer <= 0;
    if (!stop) {
      if (!w.tryMoveProp(prop, a.x + (dx / dist) * step, a.y + (dy / dist) * step)) stop = true;
      else a.face(dx, dy);
    }
    if (stop) {
      this.walking = false;
      a.moving = false;
      this.timer = p.pauseMin + Math.random() * Math.max(0, p.pauseMax - p.pauseMin);
    }
  }
}

/** Within this distance (world px), being unable to step closer (the player is in the way) also counts as arrived. */
const SEEK_NEAR_DIST = 32;

/**
 * Walks straight up to the player once triggered (see VillageLevel.onDied), sliding along one axis when the
 * direct step is blocked; on arrival it hops in front of them, then wanders around that spot.
 */
export class SeekPlayer extends Behaviour<'seekPlayer'> {
  readonly type = 'seekPlayer';
  /** True while walking up to the player. */
  active = false;
  /** Seconds left of the celebration hops (0 = not hopping). */
  hopTimer = 0;
  private timer = 0;
  /** Times it has been sent to the player since the scene started (picks Sequence vs Sequence 2+). */
  private triggerCount = 0;

  reset(): void {
    this.active = false;
    this.hopTimer = 0;
    this.timer = 0;
    this.triggerCount = 0;
  }

  /** Seeking or hopping: Wander waits meanwhile. */
  get busy(): boolean {
    return this.active || this.hopTimer > 0;
  }

  /** True if the death of a `victimId` instance (any cause) should send this actor to the player. */
  matches(victimId: string): boolean {
    const id = this.params.whenDies;
    return id !== '' && id === victimId;
  }

  trigger(): void {
    this.triggerCount++;
    this.active = true;
    this.hopTimer = 0;
    this.timer = this.params.giveUpTime;
    this.actor.moving = true;
    this.actor.animTime = 0;
  }

  /** Seconds into the hops (for the hop arc). */
  get hopElapsed(): number {
    const p = this.params;
    return p.hops * p.hopTime - this.hopTimer;
  }

  update(dt: number): void {
    const a = this.actor;
    const prop = a.prop;
    const pl = a.world.player;
    const p = this.params;
    if (this.hopTimer > 0) {
      // Hopping in place in front of the player, still facing them; wander resumes once done
      const hopBefore = Math.floor(this.hopElapsed / p.hopTime);
      this.hopTimer = Math.max(0, this.hopTimer - dt);
      const hopAfter = Math.floor(this.hopElapsed / p.hopTime);
      if (hopAfter !== hopBefore && hopAfter < p.hops) sayHop(hopAfter);
      if (pl) a.face(pl.x - a.x, pl.y - a.y);
      return;
    }
    if (!this.active || !prop) return;
    if (!pl) {
      this.active = false;
      a.moving = false;
      return;
    }
    this.timer -= dt;

    const dx = pl.x - a.x;
    const dy = pl.y - a.y;
    const dist = Math.hypot(dx, dy);
    const step = p.speed * dt;
    const w = a.world;

    // Not there yet: step toward the player (sliding along one axis when the direct step is blocked)
    let moved = false;
    if (dist > p.arriveDist) {
      const ux = dx / dist;
      const uy = dy / dist;
      moved = w.tryMoveProp(prop, a.x + ux * step, a.y + uy * step)
        || (Math.abs(ux) > 0.01 && w.tryMoveProp(prop, a.x + Math.sign(ux) * step, a.y))
        || (Math.abs(uy) > 0.01 && w.tryMoveProp(prop, a.x, a.y + Math.sign(uy) * step));
    }

    // Arrived when close enough, or when already near and blocked: footprints snap to 8px cells and may not
    // enter the player's feet cells, so it can get stuck ~20px away without ever reaching arriveDist.
    const arrived = dist <= p.arriveDist || (!moved && dist <= SEEK_NEAR_DIST);
    if (arrived || this.timer <= 0) {
      a.face(dx, dy);
      if (arrived && p.hops > 0) {
        this.hopTimer = p.hops * p.hopTime; // celebrate in front of the player
        sayHop(0);
      }
      // Optional sequence on arrival, on top of the hops (Wander stays paused while this prop is the speaker)
      // First trigger: Sequence; later ones: Sequence 2+ (falls back to the first when empty)
      const sequence = this.triggerCount > 1 && p.sequenceRepeat ? p.sequenceRepeat : p.sequence;
      if (arrived && sequence && !w.sequenceActive) w.startSequence(sequence, prop);
      this.active = false;
      a.moving = false;
      // Linger a moment next to the player, then wander around there
      a.get(Wander)?.lingerAt(a.x, a.y, 3 + Math.random() * 2);
      return;
    }
    a.moving = moved;
    if (moved) a.face(dx, dy);
  }
}

/**
 * Thin handle into the scene's shared FireflySystem (src/fireflies.ts): joining on reset is all it does. The system
 * moves, twinkles and draws every firefly in one loop, and leaves the instance's x / y alone (it is the firefly's
 * home: dragging it in the editor or saving the scene works as for any prop).
 */
export class Firefly extends Behaviour<'firefly'> {
  readonly type = 'firefly';

  reset(): void {
    this.actor.world.fireflies.join(this);
  }
}

// ---------------------------------------------------------------------------
// Combat, pickups, gates and scene exits
// ---------------------------------------------------------------------------

/** Seconds a hit pushes the actor back. */
const KNOCK_TIME = 0.16;
/** Seconds of the red flash after a hit. */
const HURT_FLASH_TIME = 0.14;

/** Hearts, knockback, invulnerability blink; death (or the player's defeat) at zero. */
export class Health extends Behaviour<'health'> {
  readonly type = 'health';
  hp = 1;
  dead = false;
  /** Seconds of invulnerability left (blinking meanwhile). */
  invuln = 0;
  /** Seconds of the hurt flash left. */
  flash = 0;
  private knockVx = 0;
  private knockVy = 0;
  private knockT = 0;

  reset(): void {
    this.hp = this.params.maxHp;
    this.dead = false;
    this.invuln = 0;
    this.flash = 0;
    this.knockT = 0;
  }

  get maxHp(): number {
    return this.params.maxHp;
  }

  /** True while being pushed back by a hit (AI pauses meanwhile). */
  get knocked(): boolean {
    return this.knockT > 0;
  }

  /** Blink phase while invulnerable: true = skip drawing this frame. */
  get blinkHidden(): boolean {
    return this.invuln > 0 && !this.dead && Math.floor(this.invuln * 18) % 2 === 0;
  }

  heal(amount: number): void {
    if (this.dead) return;
    this.hp = Math.min(this.params.maxHp, this.hp + amount);
  }

  /** Sets the hearts directly (carried across scenes for the player). */
  setHp(hp: number): void {
    this.hp = Math.max(1, Math.min(this.params.maxHp, Math.round(hp)));
    this.dead = false;
  }

  /** Takes `amount` hearts from a hit coming from (fromX, fromY). Returns false if it was ignored (invulnerable). */
  damage(amount: number, fromX: number, fromY: number): boolean {
    if (this.dead || this.invuln > 0 || amount <= 0) return false;
    const a = this.actor;
    const p = this.params;
    const isPlayer = !!a.get(PlayerInput);
    this.hp -= amount;
    this.invuln = p.invulnTime;
    this.flash = HURT_FLASH_TIME;
    const dx = a.x - fromX;
    const dy = a.y - fromY;
    const d = Math.hypot(dx, dy) || 1;
    this.knockVx = (dx / d) * p.knockback;
    this.knockVy = (dy / d) * p.knockback;
    this.knockT = p.knockback > 0 ? KNOCK_TIME : 0;
    playSfx(isPlayer ? 'hurt' : 'hit');
    if (this.hp > 0) return true;

    this.hp = 0;
    this.dead = true;
    playSfx('die');
    if (isPlayer) {
      a.world.onPlayerDefeated();
      return true;
    }
    if (p.drop && Math.random() * 100 < p.dropChance) a.world.spawnEntity(p.drop, a.x, a.y);
    a.world.destroyProp(a.prop);
    return true;
  }

  update(dt: number): void {
    if (this.invuln > 0) this.invuln = Math.max(0, this.invuln - dt);
    if (this.flash > 0) this.flash = Math.max(0, this.flash - dt);
    if (this.knockT <= 0) return;
    this.knockT -= dt;
    const a = this.actor;
    const w = a.world;
    const dx = this.knockVx * dt;
    const dy = this.knockVy * dt;
    if (a.get(Locomotion)) {
      if (!w.collisionsEnabled) {
        a.x += dx;
        a.y += dy;
        return;
      }
      const res = w.collisionGrid.moveAabb({ x: a.x, y: a.y - a.halfH, halfW: a.halfW, halfH: a.halfH }, dx, dy);
      a.x = res.x;
      a.y = res.y + a.halfH;
    } else {
      w.tryMoveProp(a.prop, a.x + dx, a.y + dy);
    }
  }
}

/**
 * Steers actor `a` toward (tx, ty) at `speed` px/s: through Locomotion when it has it, otherwise by moving its prop
 * (sliding along one axis when the direct step is blocked). Returns false when it couldn't move at all.
 */
function steerActor(a: Actor, tx: number, ty: number, speed: number, dt: number): boolean {
  const dx = tx - a.x;
  const dy = ty - a.y;
  const dist = Math.hypot(dx, dy);
  const loco = a.get(Locomotion);
  if (dist < 1) {
    loco?.setInput(0, 0);
    if (!loco) a.moving = false;
    return false;
  }
  if (loco) {
    loco.speedScale = speed / Math.max(1, loco.params.maxSpeed);
    loco.setInput(dx, dy);
    return true;
  }
  const step = Math.min(dist, speed * dt);
  const ux = dx / dist;
  const uy = dy / dist;
  const w = a.world;
  const moved = w.tryMoveProp(a.prop, a.x + ux * step, a.y + uy * step)
    || (Math.abs(ux) > 0.01 && w.tryMoveProp(a.prop, a.x + Math.sign(ux) * step, a.y))
    || (Math.abs(uy) > 0.01 && w.tryMoveProp(a.prop, a.x, a.y + Math.sign(uy) * step));
  a.moving = moved;
  if (moved) a.face(dx, dy);
  return moved;
}

/** Stops steering (Locomotion brakes; a plain prop stops at once). */
function stopActor(a: Actor): void {
  const loco = a.get(Locomotion);
  if (loco) loco.setInput(0, 0);
  else a.moving = false;
}

type ChaseState = 'idle' | 'chase' | 'windup' | 'strike' | 'cooldown' | 'return';

/** Seconds the strike (lunge + hit window) lasts. */
const STRIKE_TIME = 0.22;
/** Feet distance at which touching an enemy hurts. */
const TOUCH_DIST = 9;

/** Melee enemy AI: idle patrol around home -> chase -> wind-up -> strike -> cooldown; back home when it loses the player. */
export class EnemyChase extends Behaviour<'enemyChase'> {
  readonly type = 'enemyChase';
  state: ChaseState = 'idle';
  private timer = 0;
  private homeX = 0;
  private homeY = 0;
  private patrolX = 0;
  private patrolY = 0;
  private lungeX = 0;
  private lungeY = 0;
  private struck = false;

  reset(): void {
    const a = this.actor;
    this.homeX = this.patrolX = a.x;
    this.homeY = this.patrolY = a.y;
    this.state = 'idle';
    this.timer = 0.5 + Math.random() * 1.5;
    this.struck = false;
  }

  /** Anything but idle patrolling (Wander waits). */
  get busy(): boolean {
    return this.state !== 'idle';
  }

  /** True during the wind-up (drawn blinking red). */
  get telegraphing(): boolean {
    return this.state === 'windup';
  }

  private steer(tx: number, ty: number, speed: number, dt: number): boolean {
    return steerActor(this.actor, tx, ty, speed, dt);
  }

  private stop(): void {
    stopActor(this.actor);
  }

  update(dt: number): void {
    const a = this.actor;
    const w = a.world;
    const p = this.params;
    if (a.get(Health)?.knocked) {
      this.stop();
      if (this.state === 'windup' || this.state === 'strike') {
        this.state = 'cooldown';
        this.timer = p.cooldown * 0.5;
      }
      return;
    }
    const pl = w.player;
    const plHealth = pl?.get(Health);
    const canFight = !!pl && !w.playerLocked && !(plHealth?.dead ?? false);
    const dx = canFight ? pl!.x - a.x : 0;
    const dy = canFight ? pl!.y - a.y : 0;
    const dist = canFight ? Math.hypot(dx, dy) : Infinity;
    this.timer -= dt;

    if (canFight && p.touchDamage === 'yes' && dist < TOUCH_DIST) plHealth?.damage(p.damage, a.x, a.y);

    switch (this.state) {
      case 'idle': {
        if (dist < p.aggroRadius) {
          this.state = 'chase';
          break;
        }
        // Short patrol legs around home
        if (this.timer <= 0) {
          const ang = Math.random() * Math.PI * 2;
          const r = 8 + Math.random() * 24;
          this.patrolX = this.homeX + Math.cos(ang) * r;
          this.patrolY = this.homeY + Math.sin(ang) * r;
          this.timer = 1.5 + Math.random() * 2.5;
        }
        if (Math.hypot(this.patrolX - a.x, this.patrolY - a.y) > 2 && this.timer > 0.8) this.steer(this.patrolX, this.patrolY, p.speed * 0.4, dt);
        else this.stop();
        break;
      }
      case 'chase':
        if (dist > p.loseRadius) {
          this.state = 'return';
        } else if (dist <= p.attackRange) {
          this.stop();
          a.face(dx, dy);
          this.state = 'windup';
          this.timer = p.windup;
          if (p.windup > 0) playSfx('windup');
        } else {
          this.steer(pl!.x, pl!.y, p.speed, dt);
        }
        break;
      case 'windup':
        this.stop();
        if (canFight) a.face(dx, dy);
        if (this.timer <= 0) {
          this.state = 'strike';
          this.timer = STRIKE_TIME;
          this.struck = false;
          const d = dist === Infinity || dist < 0.01 ? 1 : dist;
          this.lungeX = canFight ? (dx / d) * p.lunge : 0;
          this.lungeY = canFight ? (dy / d) * p.lunge : 0;
          const attack = a.get(Attack);
          if (attack) attack.swingTimer = STRIKE_TIME;
          playSfx('swing');
        }
        break;
      case 'strike': {
        this.stop();
        if (p.lunge > 0) {
          const ldx = this.lungeX * dt;
          const ldy = this.lungeY * dt;
          if (a.get(Locomotion) && w.collisionsEnabled) {
            const res = w.collisionGrid.moveAabb({ x: a.x, y: a.y - a.halfH, halfW: a.halfW, halfH: a.halfH }, ldx, ldy);
            a.x = res.x;
            a.y = res.y + a.halfH;
          } else if (!a.get(Locomotion)) {
            w.tryMoveProp(a.prop, a.x + ldx, a.y + ldy);
          }
        }
        // Hit window: the player within reach (a bit more than the wind-up range) gets hit once
        if (!this.struck && canFight && dist <= p.attackRange + 6) {
          this.struck = true;
          plHealth?.damage(p.damage, a.x, a.y);
        }
        if (this.timer <= 0) {
          this.state = 'cooldown';
          this.timer = p.cooldown;
        }
        break;
      }
      case 'cooldown':
        this.stop();
        if (this.timer <= 0) this.state = dist < p.loseRadius ? 'chase' : 'return';
        break;
      case 'return':
        if (dist < p.aggroRadius) {
          this.state = 'chase';
        } else if (Math.hypot(this.homeX - a.x, this.homeY - a.y) < 4 || this.timer < -6) {
          this.stop();
          this.state = 'idle';
          this.timer = 1;
        } else {
          this.steer(this.homeX, this.homeY, p.speed * 0.7, dt);
        }
        break;
    }
  }
}

/** Feet distance at which the player collects a pickup. */
const PICKUP_DIST = 10;

/** Collected when the player walks over it (heal / set variable, optional sequence), then removed. */
export class Pickup extends Behaviour<'pickup'> {
  readonly type = 'pickup';
  /** Collected (the prop is gone): a Gate on the same entity then stays quiet. */
  collected = false;

  reset(): void {
    this.collected = false;
  }

  update(): void {
    const a = this.actor;
    const w = a.world;
    const pl = w.player;
    if (!pl || w.playerLocked || Math.hypot(pl.x - a.x, pl.y - a.y) > PICKUP_DIST) return;
    const p = this.params;
    if (p.action === 'heal') {
      const h = pl.get(Health);
      if (h && h.hp >= h.maxHp && !p.sequence) return; // full: leave it for later
      h?.heal(p.amount);
      playSfx('heal');
    } else {
      if (p.variable) applyVariable(w.variableStores, p.variable, p.op === 'add' ? 'add' : 'set', p.value);
      playSfx('pickup');
    }
    this.collected = true;
    w.consumeProp(a.prop, false);
    if (p.sequence) w.queueSequence(p.sequence);
  }
}

/** Blocks the way until a variable condition holds, then vanishes (silently if it already held when the scene loaded). */
export class Gate extends Behaviour<'gate'> {
  readonly type = 'gate';
  private firstFrame = true;

  reset(): void {
    this.firstFrame = true;
  }

  update(): void {
    const p = this.params;
    const first = this.firstFrame;
    this.firstFrame = false;
    if (!p.variable || this.actor.get(Pickup)?.collected) return;
    const v = getVariable(this.actor.world.variableStores, p.variable);
    if (!compareVariable(v, p.op as VariableCompareOp, p.value)) return;
    if (!first) playSfx('door');
    this.actor.world.consumeProp(this.actor.prop, !first);
  }
}

/** Sends the player to another scene when their feet walk into its box (armed once they've been outside it). */
export class SceneExit extends Behaviour<'sceneExit'> {
  readonly type = 'sceneExit';
  private armed = false;

  reset(): void {
    this.armed = false;
  }

  update(): void {
    const a = this.actor;
    const w = a.world;
    const pl = w.player;
    const p = this.params;
    if (!pl || !p.scene) return;
    const halfW = (a.def.w * TILE) / 2;
    const inside = pl.x >= a.x - halfW && pl.x <= a.x + halfW && pl.y >= a.y - a.def.h * TILE && pl.y <= a.y + 2;
    if (!inside) {
      this.armed = true;
      return;
    }
    if (!this.armed || w.playerLocked) return;
    this.armed = false;
    w.requestTravel(p.scene, p.spawnId);
  }
}

/** Feet distance (px) at which a follower counts as next to its target. */
const FOLLOW_CLOSE_DIST = 10;
/** Seconds without real progress (blocked by the target's footprint or a wall) after which a follower stops. */
const FOLLOW_STALL_TIME = 0.25;

/**
 * Follows the nearest instance of an entity: once it is farther than Start distance, walks toward it until it is
 * within Stop distance (0 = as close as it can get, not just back inside Start distance), stops there, and waits
 * until it moves away again.
 */
export class FollowEntity extends Behaviour<'followEntity'> {
  readonly type = 'followEntity';
  /** True while walking toward the target. */
  following = false;
  private stall = 0;
  private lastX = 0;
  private lastY = 0;

  reset(): void {
    this.following = false;
    this.stall = 0;
  }

  /** Following: Wander waits meanwhile. */
  get busy(): boolean {
    return this.following;
  }

  private arrive(tx: number, ty: number): void {
    const a = this.actor;
    this.following = false;
    stopActor(a);
    a.face(tx - a.x, ty - a.y);
    // Wander (if any) idles around the new spot instead of walking back to where it was placed
    a.get(Wander)?.lingerAt(a.x, a.y, 1.5 + Math.random());
  }

  update(dt: number): void {
    const a = this.actor;
    const w = a.world;
    const p = this.params;
    const target = nearestInstanceOf(w, p.target, a.prop, a.x, a.y);
    if (!target || (w.sequenceActive && w.sequenceSpeakerProp === a.prop)) {
      if (this.following) {
        this.following = false;
        stopActor(a);
      }
      return;
    }
    const { prop: t, dist } = target;

    if (!this.following) {
      if (dist <= p.startDist * TILE) return;
      this.following = true;
      this.stall = 0;
      this.lastX = a.x;
      this.lastY = a.y;
      a.animTime = 0;
    }

    // Progress since last frame (Locomotion moves after this behaviour, so compare frame to frame)
    const progressed = Math.hypot(a.x - this.lastX, a.y - this.lastY);
    this.stall = progressed < p.speed * dt * 0.2 ? this.stall + dt : 0;
    this.lastX = a.x;
    this.lastY = a.y;

    const stopDist = Math.max(FOLLOW_CLOSE_DIST, Math.min(p.stopDist, p.startDist) * TILE);
    if (dist <= stopDist || this.stall >= FOLLOW_STALL_TIME) {
      this.arrive(t.x, t.y);
      return;
    }
    steerActor(a, t.x, t.y, p.speed, dt);
  }
}

/** Starts a sequence when an instance of an entity comes within Distance (once, or every time it comes back). */
export class ProximitySequence extends Behaviour<'proximitySequence'> {
  readonly type = 'proximitySequence';
  private armed = true;

  reset(): void {
    this.armed = true;
  }

  update(): void {
    const a = this.actor;
    const w = a.world;
    const p = this.params;
    if (!p.sequence) return;
    const near = nearestInstanceOf(w, p.entity, a.prop, a.x, a.y);
    const inside = !!near && near.dist <= p.distance * TILE;
    if (!inside) {
      if (p.repeat === 'yes') this.armed = true;
      return;
    }
    // Inside: fire once armed and nothing else is playing (stays armed meanwhile, so it fires right after)
    if (!this.armed || w.sequenceActive || w.playerLocked) return;
    this.armed = false;
    w.startSequence(p.sequence, a.prop);
  }
}

/** "O!" voiced at the start of each hop, slightly higher every hop. */
function sayHop(hop: number): void {
  playVowelO(110 * (1 + hop * 0.06));
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyBehaviour = Behaviour<any>;
type BehaviourClass = new (actor: Actor) => AnyBehaviour;

/** Runtime class per behaviour type, in update order (controllers first, movement last). */
const BEHAVIOUR_CLASSES: readonly [BehaviourType, BehaviourClass][] = [
  ['playerInput', PlayerInput],
  ['inventory', Inventory],
  ['enemyChase', EnemyChase],
  ['builder', Builder],
  ['attack', Attack],
  ['carryThrow', CarryThrow],
  ['seekPlayer', SeekPlayer],
  ['followEntity', FollowEntity],
  ['wander', Wander],
  ['proximitySequence', ProximitySequence],
  ['firefly', Firefly],
  ['pickup', Pickup],
  ['gate', Gate],
  ['sceneExit', SceneExit],
  ['health', Health],
  ['locomotion', Locomotion],
];

/** True if `def` has any behaviour with runtime code (its instances need an Actor). */
export function needsActor(def: EntityDef): boolean {
  return def.behaviours?.some((b) => BEHAVIOUR_CLASSES.some(([t]) => t === b.type)) ?? false;
}

// ---------------------------------------------------------------------------
// Actor
// ---------------------------------------------------------------------------

export class Actor {
  dir: FacingDir = 'down';
  /** Last horizontal facing (kept while walking up/down), for `sprite.mirrorRight` side-view sheets. */
  faceRight = false;
  moving = false;
  animTime = 0;
  /** Which sprite frames it shows (generic-sheet entities; src/animator.ts). */
  readonly animator: Animator = new Animator(this);
  private behaviours: AnyBehaviour[] = [];
  private typesKey = '';

  /** `prop` is the scene instance this actor drives: its x / y are the actor's position. */
  constructor(
    readonly world: ActorWorld,
    readonly prop: PlacedProp,
  ) {
    this.rebuild();
  }

  get def(): EntityDef {
    return this.prop.stamp;
  }

  get x(): number {
    return this.prop.x;
  }

  set x(v: number) {
    this.prop.x = v;
  }

  get y(): number {
    return this.prop.y;
  }

  set y(v: number) {
    this.prop.y = v;
  }

  /** Call after the instance's def was swapped (own copy / revert). Behaviour state survives unless the list changed. */
  defChanged(): void {
    this.rebuild();
  }

  /** Points the facing along (dx, dy). */
  face(dx: number, dy: number): void {
    this.dir = Math.abs(dx) > Math.abs(dy) ? (dx < 0 ? 'left' : 'right') : (dy < 0 ? 'up' : 'down');
    if (Math.abs(dx) > 0.01) this.faceRight = dx > 0;
  }

  private rebuild(): void {
    const types = new Set((this.def.behaviours ?? []).map((b) => b.type));
    const key = BEHAVIOUR_CLASSES.filter(([t]) => types.has(t)).map(([t]) => t).join(',');
    if (key === this.typesKey) return;
    if (this.typesKey !== '') this.moving = false; // e.g. Wander removed mid-walk
    this.typesKey = key;
    const kept = this.behaviours;
    const fresh: AnyBehaviour[] = [];
    this.behaviours = BEHAVIOUR_CLASSES
      .filter(([t]) => types.has(t))
      .map(([t, Cls]) => {
        const old = kept.find((b) => b.type === t);
        if (old) return old;
        const b = new Cls(this);
        fresh.push(b);
        return b;
      });
    // Behaviours added later (e.g. from the Inspector) start from their initial state
    for (const b of fresh) b.reset();
  }

  /** The behaviour of class `cls`, if the entity has it (Unity's GetComponent). */
  get<B extends AnyBehaviour>(cls: new (actor: Actor) => B): B | undefined {
    for (const b of this.behaviours) if (b instanceof cls) return b as B;
    return undefined;
  }

  /** Feet AABB half size (from Locomotion, or a small default for actors that can't move). */
  get halfW(): number {
    return this.get(Locomotion)?.params.feetHalfW ?? 5;
  }

  get halfH(): number {
    return this.get(Locomotion)?.params.feetHalfH ?? 4;
  }

  /** Y of the feet AABB center. */
  get feetCenterY(): number {
    return this.y - this.halfH;
  }

  /** Idle, facing down, with every behaviour reset (at the instance's current position). */
  reset(): void {
    this.dir = 'down';
    this.moving = false;
    this.animTime = 0;
    this.animator.reset();
    for (const b of this.behaviours) b.reset();
  }

  update(dt: number): void {
    const loco = this.get(Locomotion);
    if (!loco) this.animTime += dt; // Locomotion runs its own walk clock
    for (const b of this.behaviours) b.update(dt);
    if (loco) {
      // Stay inside the world
      const w = this.world;
      this.x = Math.max(this.halfW, Math.min(w.worldWidth - this.halfW, this.x));
      this.y = Math.max(this.halfH * 2, Math.min(w.worldHeight, this.y));
    }
  }
}
