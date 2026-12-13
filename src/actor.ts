// Entity behaviours (Unity-style components): runtime side. An Actor is a live entity driven by the behaviours its
// EntityDef lists (src/behaviours.ts holds their parameter schemas). Each behaviour reads its parameters from the
// actor's current def every frame, so edits made in the Inspector apply right away, even while playing.
// Behaviours talk to each other through `actor.get(Type)` (like Unity's GetComponent) and to the world (props,
// collisions, thrown objects) through the ActorWorld interface that VillageLevel implements.
// Every scene instance (PlacedProp) whose entity has runtime behaviours gets an Actor; the actor's position IS the
// instance's position. The player is just an instance of an entity with PlayerInput (scenes may have none).

import type { TileCollisionGrid } from './collision';
import { getBehaviourParams, hasBehaviour, type BehaviourParams, type BehaviourType } from './behaviours';
import type { EntityDef, FacingDir } from './entities';
import type { FireflySystem } from './fireflies';
import { isDown } from './input';
import type { PlacedProp } from './level';
import { playVowelO } from './sfx';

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

/** Keyboard controller: feeds Locomotion and triggers Attack / Lift & Throw. */
export class PlayerInput extends Behaviour<'playerInput'> {
  readonly type = 'playerInput';
  private attackHeld = false;
  private liftHeld = false;

  reset(): void {
    this.attackHeld = false;
    this.liftHeld = false;
  }

  update(): void {
    const a = this.actor;
    if (a.world.playerLocked) {
      a.get(Locomotion)?.setInput(0, 0);
      // Keep held flags synced so the E / Space press that ends the sequence doesn't trigger an action right after
      this.attackHeld = isDown('Space');
      this.liftHeld = isDown('KeyE');
      return;
    }

    let mx = 0, my = 0;
    if (isDown('KeyA') || isDown('ArrowLeft')) mx -= 1;
    if (isDown('KeyD') || isDown('ArrowRight')) mx += 1;
    if (isDown('KeyW') || isDown('ArrowUp')) my -= 1;
    if (isDown('KeyS') || isDown('ArrowDown')) my += 1;
    // Plant your feet while celebrating a placed build
    if (a.get(Builder)?.busy) mx = my = 0;
    a.get(Locomotion)?.setInput(mx, my);

    const enabled = a.world.attackEnabled;
    const attackDown = enabled && isDown('Space');
    const liftDown = enabled && isDown('KeyE');
    const attackPressed = attackDown && !this.attackHeld;
    const liftPressed = liftDown && !this.liftHeld;
    this.attackHeld = attackDown;
    this.liftHeld = liftDown;

    const carry = a.get(CarryThrow);
    if (carry?.carried) {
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
    if (attack && attackDown) attack.holdSwing();
    // Only a fresh press hits (holding Space doesn't keep destroying things)
    if (attack && attackPressed) attack.strike();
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
  private inputX = 0;
  private inputY = 0;

  /** Desired direction for this frame (any length; normalized here), set by a controller. */
  setInput(x: number, y: number): void {
    this.inputX = x;
    this.inputY = y;
  }

  reset(): void {
    this.vx = this.vy = 0;
    this.inputX = this.inputY = 0;
    this.speedScale = 1;
  }

  update(dt: number): void {
    const a = this.actor;
    const p = this.params;
    const len = Math.hypot(this.inputX, this.inputY);
    let tx = 0, ty = 0;
    if (len > 0) {
      const speed = p.maxSpeed * this.speedScale;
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

/** Melee swing in front of the feet. */
export class Attack extends Behaviour<'attack'> {
  readonly type = 'attack';
  /** Seconds left of the swing pose. */
  swingTimer = 0;

  reset(): void {
    this.swingTimer = 0;
  }

  get hitBox(): WorldBox {
    const p = this.params;
    return frontBox(this.actor, p.reach, p.hitBoxHalf);
  }

  /** Keeps the swing pose up (held Space). */
  holdSwing(): void {
    this.swingTimer = this.params.swingTime;
  }

  /** One hit: knocks out the closest prop in the hit box. */
  strike(): void {
    const a = this.actor;
    const target = a.world.findPropInBox(this.hitBox, a.x, a.feetCenterY, (p) => p !== a.prop);
    if (target) a.world.destroyProp(target);
  }

  update(dt: number): void {
    if (this.swingTimer > 0) this.swingTimer = Math.max(0, this.swingTimer - dt);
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

  reset(): void {
    this.carried = null;
    this.throwPoseTimer = 0;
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
    const attack = a.get(Attack);
    if (attack) attack.swingTimer = 0;
  }

  /** Throws the carried object in the facing direction (a short arc; it lands as a prop again). */
  throwCarried(): void {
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
    if (this.throwPoseTimer > 0) this.throwPoseTimer = Math.max(0, this.throwPoseTimer - dt);
    const loco = this.actor.get(Locomotion);
    if (loco) loco.speedScale = this.carried ? this.params.carrySpeedScale : 1;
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
    if (attack) attack.swingTimer = 0;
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
    if (!prop || a.get(SeekPlayer)?.busy) return;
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
  ['builder', Builder],
  ['attack', Attack],
  ['carryThrow', CarryThrow],
  ['seekPlayer', SeekPlayer],
  ['wander', Wander],
  ['firefly', Firefly],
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
