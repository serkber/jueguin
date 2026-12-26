// Game flow: what ties scenes together while the game plays (production, or Play in the Scene editor).
//   - Scene travel: a Scene Exit behaviour or a Change scene sequence node asks for (scene, spawn id); the screen fades
//     to black, the scene loads, the travelling player (its entity def and hearts) appears on that Spawn Point, the
//     location title shows, and the screen fades back in.
//   - Respawn: when the player runs out of hearts, the scene they last entered reloads with them on the spawn point
//     they came in through (or where they started), hearts full.
//   - HUD: the player's hearts (top left) and a boss bar (top center) for an entity whose Health has Boss bar on.
//   - Music: each scene's `music` loops, cross-faded on travel.
// The HUD and the fade are DOM overlays on the game view (.dock-viewport), so they follow the editor docks.

import type { Camera2D } from './camera';
import { Health, Inventory } from './actor';
import { getBehaviourParams } from './behaviours';
import type { EntityDef } from './entities';
import { InventoryHud } from './inventoryHud';
import type { FacingDir, VillageLevel } from './level';
import { sceneLightingSettings } from './lightingPresets';
import { loadSceneData } from './scene';
import type { SpriteBatcher } from './spriteBatcher';

const HEART_URL = '/library/ninja-adventure/hud/heart.png';
/** Heart sheet: 5 frames of 16px, full -> empty. */
const HEART_EMPTY_FRAME = 4;
const HEART_SCALE = 3;
const FADE_SECONDS = 0.35;
const RESPAWN_DELAY = 0.9;
const MUSIC_VOLUME = 0.35;

const FLOW_CSS = `
.flow-overlay { pointer-events: none; z-index: 5; }
.flow-fade { position: absolute; inset: 0; background: #000; opacity: 0; transition: opacity ${FADE_SECONDS}s linear; }
.flow-hearts { position: absolute; left: 14px; top: 12px; display: flex; gap: 2px; }
.flow-heart {
  width: ${16 * HEART_SCALE}px; height: ${16 * HEART_SCALE}px; image-rendering: pixelated;
  background: url('${HEART_URL}') no-repeat; background-size: ${80 * HEART_SCALE}px ${16 * HEART_SCALE}px;
}
.flow-boss {
  position: absolute; left: 50%; top: 14px; transform: translateX(-50%); width: min(420px, 60%);
  font: 600 13px ui-monospace, Consolas, monospace; color: #f2e6e6; text-align: center; letter-spacing: 1px;
  text-shadow: 0 1px 0 #000;
}
.flow-boss-bar { margin-top: 4px; height: 8px; background: #2a1518; border: 1px solid #000; }
.flow-boss-fill { height: 100%; background: linear-gradient(#e04848, #a02030); transition: width 0.15s; }
`;

export interface GameFlowHooks {
  /** True while the game runs (always in production; Play in the editor). */
  isPlaying(): boolean;
  /** A new scene was entered (travel or respawn): close sequences, show the location title. */
  onSceneEntered(): void;
}

export class GameFlow {
  private readonly root: HTMLDivElement;
  private readonly fadeEl: HTMLDivElement;
  private readonly heartsEl: HTMLDivElement;
  private readonly inventoryHud: InventoryHud;
  private readonly bossEl: HTMLDivElement;
  private readonly bossNameEl: HTMLDivElement;
  private readonly bossFillEl: HTMLDivElement;
  private busy = false;
  /** Bumped by stop(): a travel in progress drops its result. */
  private generation = 0;
  /** Where the player respawns: the scene last entered and the spawn point used (null = start position). */
  private checkpoint: { sceneId: string; spawnId: number | null; x: number; y: number } | null = null;
  /** The travelling player's entity (taken from the scene where the game started). */
  private playerDef: EntityDef | null = null;
  private music: HTMLAudioElement | null = null;
  private musicUrl = '';
  private heartsKey = '';

  constructor(
    private readonly level: VillageLevel,
    private readonly batcher: SpriteBatcher,
    private readonly camera: Camera2D,
    private readonly hooks: GameFlowHooks,
    signal: AbortSignal,
  ) {
    if (!document.getElementById('flow-style')) {
      const style = document.createElement('style');
      style.id = 'flow-style';
      style.textContent = FLOW_CSS;
      document.head.appendChild(style);
    }
    this.root = div('dock-viewport flow-overlay');
    this.fadeEl = div('flow-fade');
    this.heartsEl = div('flow-hearts');
    this.bossEl = div('flow-boss');
    this.bossNameEl = div('');
    const bar = div('flow-boss-bar');
    this.bossFillEl = div('flow-boss-fill');
    bar.append(this.bossFillEl);
    this.bossEl.append(this.bossNameEl, bar);
    this.bossEl.style.display = 'none';
    this.root.append(this.heartsEl, this.bossEl, this.fadeEl);
    this.inventoryHud = new InventoryHud(this.root);
    document.body.append(this.root);
    // HMR / page teardown: no leftover overlay or music
    signal.addEventListener('abort', () => {
      this.stop();
      this.inventoryHud.dispose();
      this.root.remove();
    });

    level.onTravelRequest = (sceneId, spawnId) => {
      if (this.hooks.isPlaying()) void this.travel(sceneId, spawnId, false);
    };
    level.onPlayerDefeatedHook = () => {
      if (this.hooks.isPlaying()) void this.respawn();
    };
  }

  /** The game started (or restarted) in the loaded scene: remembers the player and the checkpoint, starts music. */
  sceneStarted(): void {
    this.generation++;
    this.busy = false;
    this.level.flowFrozen = false;
    this.fadeEl.style.opacity = '0';
    const pl = this.level.player;
    this.playerDef = pl?.def ?? this.playerDef;
    this.checkpoint = { sceneId: this.level.sceneId, spawnId: null, x: pl?.x ?? 0, y: pl?.y ?? 0 };
    this.playMusic(this.level.sceneMusic);
  }

  /** The game stopped (editor Stop): no HUD, no music, nothing pending. */
  stop(): void {
    this.generation++;
    this.busy = false;
    this.level.flowFrozen = false;
    this.fadeEl.style.opacity = '0';
    this.playMusic('');
    this.heartsEl.replaceChildren();
    this.heartsKey = '';
    this.inventoryHud.hide();
    this.bossEl.style.display = 'none';
  }

  /** Per frame: hearts and boss bar. */
  update(): void {
    const playing = this.hooks.isPlaying();
    const health = playing ? this.level.player?.get(Health) : undefined;
    const key = health ? `${health.hp}/${health.maxHp}` : '';
    if (key !== this.heartsKey) {
      this.heartsKey = key;
      this.heartsEl.replaceChildren();
      if (health) {
        for (let i = 0; i < health.maxHp; i++) {
          const h = div('flow-heart');
          const frame = i < health.hp ? 0 : HEART_EMPTY_FRAME;
          h.style.backgroundPosition = `-${frame * 16 * HEART_SCALE}px 0`;
          this.heartsEl.append(h);
        }
      }
    }

    this.inventoryHud.update(
      playing ? this.level.player?.get(Inventory) : undefined,
      playing && this.level.attackEnabled,
    );

    let boss: { name: string; hp: number; max: number } | null = null;
    if (playing) {
      for (const p of this.level.getProps()) {
        const h = p.actor?.get(Health);
        if (h && !h.dead && h.params.bossBar === 'yes') {
          boss = { name: p.stamp.name, hp: h.hp, max: h.maxHp };
          break;
        }
      }
    }
    this.bossEl.style.display = boss ? '' : 'none';
    if (boss) {
      if (this.bossNameEl.textContent !== boss.name) this.bossNameEl.textContent = boss.name;
      this.bossFillEl.style.width = `${(100 * boss.hp) / boss.max}%`;
    }
  }

  /** Fades out, loads `sceneId` with the player on Spawn Point `spawnId` (null = checkpoint position), fades in. */
  async travel(sceneId: string, spawnId: number | null, fullHearts: boolean): Promise<void> {
    if (this.busy) return;
    const gen = ++this.generation;
    this.busy = true;
    this.level.flowFrozen = true;
    const pl = this.level.player;
    const def = pl?.def ?? this.playerDef;
    const hp = pl?.get(Health)?.hp ?? null;
    const invSnap = pl?.get(Inventory)?.snapshot() ?? null;
    const dir = pl?.dir ?? 'down';

    await this.fade(1);
    if (gen !== this.generation) return;
    let data;
    try {
      data = await loadSceneData(sceneId);
    } catch (err) {
      console.error(`[GameFlow] Can't load scene '${sceneId}':`, err);
      await this.fade(0);
      this.level.flowFrozen = false;
      this.busy = false;
      return;
    }
    if (gen !== this.generation) return;

    const prevMusic = this.level.sceneMusic;
    this.level.loadScene(data);
    Object.assign(this.batcher.lighting, sceneLightingSettings(data.lighting));
    const spawn = spawnId !== null ? this.level.findSpawnPoint(spawnId) : null;
    if (spawnId !== null && !spawn) console.warn(`[GameFlow] Scene '${sceneId}' has no Spawn Point with id ${spawnId}`);
    const cp = this.checkpoint;
    const x = spawn?.x ?? (cp && cp.sceneId === sceneId && spawnId === null ? cp.x : this.level.player?.x ?? this.level.worldWidth / 2);
    const y = spawn?.y ?? (cp && cp.sceneId === sceneId && spawnId === null ? cp.y : this.level.player?.y ?? this.level.worldHeight / 2);
    const facing = spawn ? getBehaviourParams(spawn.stamp, 'spawnPoint')?.facing : undefined;
    const spawnDir: FacingDir =
      facing === 'down' || facing === 'up' || facing === 'left' || facing === 'right' ? facing : dir;
    const placed = def ? this.level.placePlayer(def, x, y, spawn ? spawnDir : 'down') : this.level.player;
    const h = placed?.get(Health);
    if (h) {
      if (fullHearts || hp === null) h.setHp(h.maxHp);
      else h.setHp(hp);
    }
    if (invSnap) placed?.get(Inventory)?.restore(invSnap);
    this.checkpoint = { sceneId, spawnId, x, y };
    this.camera.snapImmediate(x, y - 6);
    if (this.level.sceneMusic !== prevMusic || !this.music) this.playMusic(this.level.sceneMusic);
    this.hooks.onSceneEntered();

    await this.fade(0);
    if (gen !== this.generation) return;
    this.level.flowFrozen = false;
    this.busy = false;
  }

  /** The player ran out of hearts: short pause, then back to the checkpoint with full hearts. */
  private async respawn(): Promise<void> {
    if (this.busy || !this.checkpoint) return;
    this.level.flowFrozen = true;
    const gen = this.generation;
    await wait(RESPAWN_DELAY);
    if (gen !== this.generation) return;
    const cp = this.checkpoint;
    await this.travel(cp.sceneId, cp.spawnId, true);
  }

  private fade(to: 0 | 1): Promise<void> {
    this.fadeEl.style.opacity = String(to);
    return wait(FADE_SECONDS + 0.02);
  }

  private playMusic(url: string): void {
    if (url === this.musicUrl && this.music) return;
    this.musicUrl = url;
    const old = this.music;
    if (old) fadeAudio(old, 0, 0.6, () => old.pause());
    this.music = null;
    if (!url) return;
    const a = new Audio(url);
    a.loop = true;
    a.volume = 0;
    this.music = a;
    // Autoplay may be refused until the first key press: retry then
    const start = () => {
      void a.play().then(() => fadeAudio(a, MUSIC_VOLUME, 1.2), () => {
        window.addEventListener('keydown', () => { if (this.music === a) start(); }, { once: true });
      });
    };
    start();
  }
}

function div(cls: string): HTMLDivElement {
  const d = document.createElement('div');
  if (cls) d.className = cls;
  return d;
}

function wait(seconds: number): Promise<void> {
  return new Promise((r) => setTimeout(r, seconds * 1000));
}

function fadeAudio(a: HTMLAudioElement, to: number, seconds: number, done?: () => void): void {
  const from = a.volume;
  const t0 = performance.now();
  const step = () => {
    const k = Math.min(1, (performance.now() - t0) / (seconds * 1000));
    a.volume = from + (to - from) * k;
    if (k < 1) requestAnimationFrame(step);
    else done?.();
  };
  requestAnimationFrame(step);
}
