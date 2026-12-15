// In-game Debug Suite (__DEBUG__ builds only — completely stripped from production builds).

import { Wander } from './actor';
import { collisionHudText } from './collisionDebug';
import type { Camera2D } from './camera';
import type { PlacedProp, VillageLevel } from './level';
import {
  cloneLightingSettings,
  deleteCustomLightingPreset,
  loadLightingPresets,
  overwriteLightingPreset,
  revertBuiltinLightingPreset,
  saveLightingPresetAs,
  type LightingPreset,
} from './lightingPresets';
import { BackgroundInspector } from './backgroundInspector';
import { VariablesInspector } from './variablesInspector';
import { installDockResizers } from './dockResize';
import { EntityBrowser } from './entityBrowser';
import { SceneEntityInspector } from './sceneEntityInspector';
import { SceneOutliner } from './sceneOutliner';
import type { DrawCallRecord, FrameStats, GodrayBlend, GodrayMode, SpriteBatcher } from './spriteBatcher';

const SHADER_PRESETS: Record<string, { label: string; transform: (base: string) => string }> = {
  moonlight: {
    label: 'Moonlight',
    transform: (base) => base.replace(
      'return col;',
      `// Cool moonlight + warm lantern glow around screen center
  let centerDist = length((in.clipPos.xy - g.screenSize * 0.5) / (g.zoom * 85.0));
  let lantern = pow(max(0.0, 1.0 - centerDist), 1.6);
  let nightRgb = col.rgb * vec3f(0.32, 0.45, 0.78) + col.rgb * vec3f(1.15, 0.78, 0.35) * lantern;
  return vec4f(nightRgb, col.a);`,
    ),
  },
  wind: {
    label: 'Wind',
    transform: (base) => base.replace(
      'let worldPos = s.pos + rotated;',
      `// Gentle breeze swaying top corners of taller sprites
  let swayMask = (1.0 - corner.y) * clamp((s.size.y - 16.0) / 32.0, 0.0, 1.0);
  let wind = sin(g.time * 2.8 + s.pos.x * 0.05 + s.pos.y * 0.03) * 2.2 * swayMask;
  let worldPos = s.pos + rotated + vec2f(wind, 0.0);`,
    ),
  },
  crt: {
    label: 'CRT',
    transform: (base) => base.replace(
      'return col;',
      `// Subtle scanlines + vignette
  let scan = 0.90 + 0.10 * sin(in.clipPos.y * 1.5708);
  let uvScreen = in.clipPos.xy / g.screenSize - vec2f(0.5);
  let vig = clamp(1.12 - dot(uvScreen, uvScreen) * 0.9, 0.5, 1.0);
  return vec4f(col.rgb * scan * vig, col.a);`,
    ),
  },
};

type PanelTab = 'lighting' | 'entities' | 'variables' | 'background' | 'debug' | 'inspector' | 'shader';

/** Open sub-tab of the Variables tab (Scene / Global), kept between reloads. */
const VARIABLES_SUBTAB_KEY = 'jueguin.scene.variablesSubtab.v1';

function rgbToHex(rgb: [number, number, number]): string {
  const c = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, '0');
  return `#${c(rgb[0])}${c(rgb[1])}${c(rgb[2])}`;
}

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  return [
    parseInt(h.slice(0, 2), 16) / 255,
    parseInt(h.slice(2, 4), 16) / 255,
    parseInt(h.slice(4, 6), 16) / 255,
  ];
}

/** Hooks into the Scene editor session (src/sceneSession.ts). */
export interface DebugPanelHooks {
  /** Something saved in the scene file changed (lighting, entities). */
  onSceneEdited: () => void;
  /** True while the scene is stopped (edit mode), false while playing or paused. */
  isEditing: () => boolean;
}

/** World-px pick box around the player sprite (16x16, bottom-center on the feet). */

export class DebugPanel {
  orbitSun = false;
  readonly entities: SceneEntityInspector;
  readonly background: BackgroundInspector;
  readonly sceneVariables: VariablesInspector;
  readonly globalVariables: VariablesInspector;
  /** Both variable sub-tabs at once (the scene session refreshes / checks them together). */
  readonly variables = {
    refresh: (): void => {
      this.sceneVariables.refresh();
      this.globalVariables.refresh();
    },
    problem: (): string => this.sceneVariables.problem() || this.globalVariables.problem(),
  };
  /** Preset the scene lighting was last picked from (saved as SceneLighting.preset). */
  presetId = 'default';

  private readonly root: HTMLElement;
  private activeTab: PanelTab = 'entities';
  /** Set while undo / redo restores the selection: that is not the user picking something, so no tab switch. */
  private keepTab = false;
  private collapsed = false;

  private selectedStep: number | null = null;
  private clipLaterDraws = true;
  private readonly imageCache = new Map<string, HTMLImageElement>();
  private readonly scratchCanvas = document.createElement('canvas');

  private elFps!: HTMLElement;
  private elSprites!: HTMLElement;
  private elDrawCalls!: HTMLElement;
  private elSwitches!: HTMLElement;
  private elVram!: HTMLElement;

  private elStepSlider!: HTMLInputElement;
  private elStepLabel!: HTMLElement;
  private elBtnAll!: HTMLButtonElement;
  private elDetailPane!: HTMLElement;

  private elSunSlider!: HTMLInputElement;
  private elSunVal!: HTMLElement;
  private elPresetSelect!: HTMLSelectElement;
  private lightingPresets: LightingPreset[] = [];
  private fpsSmooth = 60;
  private cpuSmooth = 0.2;
  private lastMetricsUiMs = 0;

  private elPipelineSelect!: HTMLSelectElement;
  private elShaderEditor!: HTMLTextAreaElement;
  private elAutoCompile!: HTMLInputElement;
  private elShaderStatus!: HTMLElement;
  private elFollowChk!: HTMLInputElement;
  private compileTimer: number | null = null;
  private isMiddlePanning = false;
  private panLastX = 0;
  private panLastY = 0;
  /** What the left mouse button is dragging in the viewport (an entity instance). */
  private drag: { kind: 'prop'; prop: PlacedProp } | null = null;
  private dragMoved = false;
  private dragOffsetX = 0;
  private dragOffsetY = 0;
  /** Mouse position in world px while over the game canvas (null when outside), for the collision debug HUD. */
  private mouseWorld: { x: number; y: number } | null = null;

  constructor(
    private readonly batcher: SpriteBatcher,
    private readonly camera: Camera2D,
    private readonly level: VillageLevel,
    private readonly hooks: DebugPanelHooks,
    private readonly signal?: AbortSignal,
  ) {
    this.root = document.querySelector<HTMLElement>('#debug-root')!;
    this.buildUi();
    this.entities = new SceneEntityInspector(
      this.root.querySelector<HTMLElement>('#tab-entities')!,
      level,
      camera,
      { onEdited: () => this.hooks.onSceneEdited(), isEditing: () => this.hooks.isEditing() },
      batcher,
      signal,
    );
    const varHooks = { onEdited: () => this.hooks.onSceneEdited(), isEditing: () => this.hooks.isEditing() };
    this.sceneVariables = new VariablesInspector(this.root.querySelector<HTMLElement>('#vars-scene')!, level, 'scene', varHooks, signal);
    this.globalVariables = new VariablesInspector(this.root.querySelector<HTMLElement>('#vars-global')!, level, 'global', varHooks, signal);
    // Variables tab: Scene / Global sub-tabs
    const subBtns = [...this.root.querySelectorAll<HTMLButtonElement>('[data-vars-sub]')];
    const showVarsSub = (sub: string) => {
      const which = sub === 'global' ? 'global' : 'scene';
      for (const b of subBtns) b.classList.toggle('active', b.dataset.varsSub === which);
      this.root.querySelector('#vars-scene')!.classList.toggle('hidden', which !== 'scene');
      this.root.querySelector('#vars-global')!.classList.toggle('hidden', which !== 'global');
      localStorage.setItem(VARIABLES_SUBTAB_KEY, which);
    };
    for (const b of subBtns) b.addEventListener('click', () => showVarsSub(b.dataset.varsSub ?? 'scene'), { signal });
    showVarsSub(localStorage.getItem(VARIABLES_SUBTAB_KEY) ?? 'scene');
    this.background = new BackgroundInspector(
      this.root.querySelector<HTMLElement>('#tab-background')!,
      level,
      { onEdited: () => this.hooks.onSceneEdited(), isEditing: () => this.hooks.isEditing() },
    );
    // Left dock (instances) and bottom dock (entity thumbnails to add), each collapsible like this panel
    new SceneOutliner(
      document.querySelector<HTMLElement>('#outliner-root')!,
      level,
      this.entities,
      (collapsed) => document.body.classList.toggle('outliner-collapsed', collapsed),
      signal,
    );
    new EntityBrowser(
      document.querySelector<HTMLElement>('#browser-root')!,
      level,
      this.entities,
      camera,
      document.querySelector<HTMLCanvasElement>('#game')!,
      (collapsed) => document.body.classList.toggle('browser-collapsed', collapsed),
      signal,
    );
    installDockResizers(signal);
    this.loadPipelineIntoEditor(this.elPipelineSelect.value);
    // A new selection (e.g. a base entity clicked in the browser) brings the Entities tab forward
    let lastSel: unknown = null;
    this.entities.onChange(() => {
      const sel = this.entities.selection;
      const key = sel ? (sel.kind === 'prop' ? sel.prop : sel.def) : null;
      if (key === lastSel) return;
      lastSel = key;
      if (key && !this.keepTab && this.activeTab !== 'entities' && this.isOpen) this.switchTab('entities');
    });

    window.addEventListener('keydown', (e) => {
      if (e.code === 'F1') {
        e.preventDefault();
        this.toggleCollapse();
      } else if (e.code === 'F2') {
        e.preventDefault();
        this.setCollisionDebug(!this.level.showColliders);
      }
    }, { signal: this.signal });
  }

  /** Runs `fn` (e.g. restoring the selection on undo / redo) without bringing the Entities tab forward. */
  keepTabWhile(fn: () => void): void {
    this.keepTab = true;
    try {
      fn();
    } finally {
      this.keepTab = false;
    }
  }

  get isOpen(): boolean {
    return !this.collapsed;
  }

  /** The Background tab paints the viewport only while it is the visible tab. */
  private syncBackgroundActive(): void {
    this.background.active = this.activeTab === 'background' && !this.collapsed;
    if (!this.background.active) this.background.endStroke();
  }

  private toggleCollapse(): void {
    this.collapsed = !this.collapsed;
    this.root.classList.toggle('collapsed', this.collapsed);
    document.body.classList.toggle('inspector-collapsed', this.collapsed);
    this.syncBackgroundActive();
    if (this.collapsed) {
      this.isMiddlePanning = false;
      document.querySelector<HTMLCanvasElement>('#game')!.style.cursor = '';
    }
  }

  private setCollisionDebug(on: boolean): void {
    this.level.showColliders = on;
    const chk = this.root.querySelector<HTMLInputElement>('#opt-colliders');
    if (chk) chk.checked = on;
  }

  /** HUD lines for the collision debug mode (empty when it's off). */
  collisionHudText(): string {
    return collisionHudText(this.level, this.mouseWorld);
  }

  setFollowPlayer(follow: boolean): void {
    this.camera.followPlayer = follow;
    if (this.elFollowChk) this.elFollowChk.checked = follow;
  }

  /** Shows a scene's lighting in the Lighting tab (after a scene load / Stop / Discard). */
  setSceneLighting(presetId: string): void {
    this.presetId = presetId;
    this.lightingPresets = loadLightingPresets();
    this.rebuildPresetOptions();
    this.syncLightingUiFromSettings();
  }

  private switchTab(tab: PanelTab): void {
    this.activeTab = tab;
    this.root.querySelectorAll<HTMLButtonElement>('.dbg-tab').forEach((b) => {
      b.classList.toggle('active', b.dataset.tab === tab);
    });
    for (const t of ['lighting', 'entities', 'variables', 'background', 'debug', 'inspector', 'shader'] as const) {
      this.root.querySelector(`#tab-${t}`)!.classList.toggle('hidden', tab !== t);
    }
    this.syncBackgroundActive();
    if (tab !== 'inspector') {
      this.batcher.wantShadowReadback = false;
    }
  }

  private buildUi(): void {
    const lt = this.batcher.lighting;
    const range = (id: string, min: number, max: number, step: number, value: number, valTxt: string, label: string, title = '') => `
      <div class="slider-row">
        <span class="s-lbl"${title ? ` title="${title}"` : ''}>${label}</span>
        <input id="${id}" type="range" min="${min}" max="${max}" step="${step}" value="${value}" />
        <span id="${id}-val" class="mono" style="min-width:38px;text-align:right;">${valTxt}</span>
      </div>`;
    this.root.innerHTML = `
      <div class="dbg-header">
        <div class="dbg-title">
          <span>Inspector</span>
          <span class="dbg-hint">F1</span>
        </div>
        <div class="dbg-header-actions">
          <button id="dbg-collapse" class="dbg-btn mini" title="Collapse (F1)">&ndash;</button>
        </div>
      </div>

      <div class="dbg-body">
        <div class="dbg-tabs">
          <button data-tab="entities" class="dbg-tab active">Entities</button>
          <button data-tab="variables" class="dbg-tab" title="Scene and global variables: defaults, and live values while playing">Variables</button>
          <button data-tab="background" class="dbg-tab">Background</button>
          <button data-tab="lighting" class="dbg-tab">Lighting</button>
          <button data-tab="debug" class="dbg-tab">Debug</button>
          <button data-tab="inspector" class="dbg-tab">Performance</button>
          <button data-tab="shader" class="dbg-tab">WGSL</button>
        </div>

        <!-- TAB: BACKGROUND (ground terrain / tiles / collision painting, src/backgroundInspector.ts) -->
        <section id="tab-background" class="dbg-pane hidden"></section>

        <!-- TAB: SCENE LIGHTING (saved in the scene file) -->
        <section id="tab-lighting" class="dbg-pane hidden">
          <div class="dbg-sec">
            <div class="sec-title">
              <span>Scene Lighting</span>
              <label class="chk-row sec-toggle" title="Master switch: ambient, lights, shadows and AO">
                <input id="lt-enabled" type="checkbox" ${lt.enabled ? 'checked' : ''} />
                <span>Enabled</span>
              </label>
            </div>
            <div class="row-between">
              <span class="muted" style="min-width:52px;">Preset</span>
              <select id="lt-preset" style="flex:1;" title="Apply a preset to this scene's lighting"></select>
            </div>
            <div class="btn-row">
              <button id="lt-preset-save" class="dbg-btn mini" title="Overwrite the selected preset with the current lighting">Save</button>
              <button id="lt-preset-saveas" class="dbg-btn mini" title="Save the current lighting as a new preset (or overwrite the one with that name)">Save as&hellip;</button>
              <button id="lt-preset-revert" class="dbg-btn mini" title="Restore the built-in values of this preset">Revert</button>
              <button id="lt-preset-del" class="dbg-btn mini" title="Delete the selected custom preset">Delete</button>
            </div>
            <div id="lt-preset-note" class="muted" style="font-size:10.5px;"></div>
          </div>

          <div class="dbg-sec">
            <div class="sec-title"><span>Ambient &amp; Directional Light</span></div>

            <label class="chk-row sub-head"><input id="lt-amb-on" type="checkbox" ${lt.ambientEnabled ? 'checked' : ''} /><span>Ambient light</span></label>
            <div id="lt-amb-body" class="sub-body">
              <div class="slider-row">
                <span class="s-lbl" title="Scene-wide ambient light — affects everything">Color</span>
                <input id="lt-ambient" type="color" value="${rgbToHex(lt.ambientColor)}" />
                <input id="lt-amb-int" type="range" min="0" max="1.5" step="0.02" value="${lt.ambientIntensity}" />
                <span id="lt-amb-int-val" class="mono" style="min-width:34px;text-align:right;">${lt.ambientIntensity.toFixed(2)}</span>
              </div>
            </div>

            <label class="chk-row sub-head"><input id="lt-dir-on" type="checkbox" ${lt.directEnabled ? 'checked' : ''} /><span>Directional light</span></label>
            <div id="lt-dir-body" class="sub-body">
              <div class="row-between">
                <span class="muted">Mode</span>
                <select id="sh-mode">
                  <option value="directional" selected>Directional Sun</option>
                  <option value="point">Point Light (Mouse)</option>
                </select>
              </div>
              <div class="slider-row">
                <span class="s-lbl" title="Direct light color — affects lit areas only">Direct</span>
                <input id="lt-color" type="color" value="${rgbToHex(lt.lightColor)}" />
                <input id="lt-intensity" type="range" min="0" max="2" step="0.02" value="${lt.lightIntensity}" />
                <span id="lt-intensity-val" class="mono" style="min-width:34px;text-align:right;">${lt.lightIntensity.toFixed(2)}</span>
              </div>
              <div class="slider-row">
                <span class="s-lbl" title="Shadow color — affects shadowed areas only">Shadow tint</span>
                <input id="lt-shadow-color" type="color" value="${rgbToHex(lt.shadowColor)}" />
                <input id="lt-shadow-int" type="range" min="0" max="2" step="0.02" value="${lt.shadowIntensity}" />
                <span id="lt-shadow-int-val" class="mono" style="min-width:34px;text-align:right;">${lt.shadowIntensity.toFixed(2)}</span>
              </div>
              <div id="sh-dir-controls" style="display:flex;flex-direction:column;gap:5px;">
                ${range('sh-angle', 0, 360, 1, lt.sunAngleDeg, `${lt.sunAngleDeg}&deg;`, 'Cast angle')}
                ${range('sh-len', 0.1, 1.6, 0.05, lt.sunLength, lt.sunLength.toFixed(2), 'Length', 'Shadow length (sun elevation)')}
                <label class="chk-row"><input id="sh-orbit" type="checkbox" data-nodirty /><span>Orbit sun automatically (preview)</span></label>
              </div>
              <div id="sh-point-controls" style="display:none;flex-direction:column;gap:5px;">
                ${range('sh-height', 35, 220, 5, lt.pointLightHeight, `${lt.pointLightHeight}px`, 'Light Z')}
              </div>
            </div>
          </div>

          <div class="dbg-sec">
            <div class="sec-title"><span>Shadows &amp; Shading</span></div>
            ${range('lt-norm-str', 0, 2.5, 0.05, lt.normalStrength, `${lt.normalStrength.toFixed(2)}&times;`, 'Normal str', 'Normal map relief strength (0 = flat)')}
            ${range('sh-sao', 0, 1, 0.05, lt.spriteAoStrength, `${Math.round(lt.spriteAoStrength * 100)}%`, 'Sprite AO')}
            ${range('sh-sao-h', 2, 40, 1, lt.spriteAoHeight, `${lt.spriteAoHeight}px`, 'AO height')}
            ${range('sh-boost', 0, 3, 0.05, lt.contactBoost, `${Math.round(lt.contactBoost * 100)}%`, 'Contact AO', 'Extra darkening in tight ground crevices')}
            ${range('sh-depth', 0, 1.6, 0.05, lt.volumeDepthScale, `${lt.volumeDepthScale.toFixed(2)}&times;`, 'Volume depth')}
            ${range('sh-blur', 0, 7, 0.25, lt.blurRadius, `${lt.blurRadius.toFixed(2)}px`, 'Blur radius')}
            ${range('sh-contact', 0, 1, 0.05, lt.contactHardening, `${Math.round(lt.contactHardening * 100)}%`, 'Contact sharp')}
            <label class="chk-row"><input id="sh-quant" type="checkbox" ${lt.pixelQuantize ? 'checked' : ''} /><span>Pixel-grid quantized penumbra</span></label>
            <label class="chk-row"><input id="lt-norm-flipy" type="checkbox" ${lt.flipNormalY ? 'checked' : ''} /><span>Flip normal Y (DirectX)</span></label>
          </div>

          <div class="dbg-sec">
            <div class="sec-title">
              <span>God Rays</span>
              <label class="chk-row sec-toggle" title="Light shafts along the main light (needs lighting on)">
                <input id="gr-on" type="checkbox" ${lt.godraysEnabled ? 'checked' : ''} />
                <span>Enabled</span>
              </label>
            </div>
            <div id="gr-body" class="sub-body">
              <div class="row-between">
                <span class="muted">Technique</span>
                <select id="gr-mode" title="Silhouette smear: the objects' silhouettes streaked along the light, then blurred. Volumetric: lit air, shafts end at each object's top. Directional blur: the shadow smeared along the light.">
                  <option value="silhouette">Silhouette smear</option>
                  <option value="volumetric">Volumetric (height-aware)</option>
                  <option value="blur">Directional blur</option>
                </select>
              </div>
              <div class="row-between">
                <span class="muted">Blend</span>
                <select id="gr-blend" title="How the rays are blended over the frame">
                  <option value="alpha">Alpha</option>
                  <option value="additive">Additive</option>
                  <option value="screen">Screen</option>
                  <option value="multiply">Multiply</option>
                </select>
              </div>
              <div class="slider-row">
                <span class="s-lbl" title="Color of the rays">Color</span>
                <input id="gr-color" type="color" value="${rgbToHex(lt.godrayColor)}" />
                <input id="gr-alpha" type="range" min="0" max="1" step="0.01" value="${lt.godrayAlpha}" title="Alpha: opacity where the rays are fully on" />
                <span id="gr-alpha-val" class="mono" style="min-width:34px;text-align:right;">${Math.round(lt.godrayAlpha * 100)}%</span>
              </div>
              ${range('gr-height', 8, 240, 4, lt.godrayHeight, `${lt.godrayHeight}px`, 'Length', 'Silhouette / blur: ray length. Volumetric: height of the lit air column.')}
              <div class="row-between">
                <span class="muted">Direction</span>
                <select id="gr-align" title="Silhouette smear: Shadow = same angle as the ground shadows. Light ray = the 3D light ray as seen on screen (steeper: it also climbs with height).">
                  <option value="shadow">Match shadow</option>
                  <option value="ray">3D light ray</option>
                </select>
              </div>
              ${range('gr-angle', -90, 90, 1, lt.godrayAngle, `${lt.godrayAngle}&deg;`, 'Angle offset', 'Silhouette smear: extra rotation of the direction, clockwise')}
              ${range('gr-blur', 0, 16, 0.5, lt.godrayBlur, `${lt.godrayBlur}px`, 'Blur', 'Final softening of the rays')}
              ${range('gr-dust', 0, 1, 0.05, lt.godrayDust, `${Math.round(lt.godrayDust * 100)}%`, 'Dust', 'Volumetric / directional blur only: drifting dust that breaks the air into separate shafts')}
              <label class="chk-row" title="Draw the other part: the objects' streaks instead of the light between them (silhouette), the shadowed air (volumetric / blur)"><input id="gr-invert" type="checkbox" ${lt.godrayInvert ? 'checked' : ''} /><span>Invert</span></label>
            </div>
          </div>
        </section>

        <!-- TAB: SCENE ENTITY INSTANCES (src/sceneEntityInspector.ts) -->
        <section id="tab-entities" class="dbg-pane"></section>

        <!-- TAB: VARIABLES, sub-tabs Scene / Global (defaults / live values, src/variablesInspector.ts) -->
        <section id="tab-variables" class="dbg-pane hidden">
          <div class="var-subtabs">
            <button data-vars-sub="scene" class="dbg-btn mini" title="Variables of this scene (scene:name), saved in its scene file">Scene</button>
            <button data-vars-sub="global" class="dbg-btn mini" title="Variables of the whole game, saved in variables.json">Global</button>
          </div>
          <div id="vars-scene"></div>
          <div id="vars-global" class="hidden"></div>
        </section>

        <!-- TAB: DEBUG (camera, collisions, buffer views, batcher benchmark) -->
        <section id="tab-debug" class="dbg-pane hidden">
          <div class="dbg-sec">
            <div class="sec-title"><span>Camera &amp; World</span></div>
            <label class="chk-row"><input id="opt-follow" type="checkbox" ${this.camera.followPlayer ? 'checked' : ''} /><span>Follow player (MMB pans, C locks)</span></label>
            <label class="chk-row"><input id="opt-snap" type="checkbox" checked /><span>Pixel-perfect snap</span></label>
            <label class="chk-row"><input id="opt-ysort" type="checkbox" checked /><span>Y-Sort world layer</span></label>
            <label class="chk-row"><input id="opt-collisions" type="checkbox" checked /><span>Tile grid collisions (AABB)</span></label>
            <label class="chk-row"><input id="opt-colliders" type="checkbox" /><span>Collision debug (F2)</span></label>
            <div style="font-size:11px;opacity:0.7;line-height:1.45;">
              red = solid &middot; magenta = ghost (no prop there) &middot; orange = wrong owner &middot; yellow outline = missing &middot;
              white = drawn sprite &middot; cyan box = collision-mask area when it differs &middot; cyan dot = roamer probe &middot;
              green / red = player feet (red = stuck) &middot; yellow = hit box. Hover a cell for details.
            </div>
            <button id="opt-rebuild-grid" class="dbg-btn mini" title="Re-stamp the grid from the props' current positions (dragging a prop also does this)">Rebuild collision grid</button>
            <label class="chk-row"><input id="opt-bounds" type="checkbox" /><span>Quad wireframe overlay</span></label>
          </div>

          <div class="dbg-sec">
            <div class="sec-title"><span>Lighting Buffers</span></div>
            <label class="chk-row"><input id="sh-raw" type="checkbox" /><span>Show raw shadow buffer (R/G/B)</span></label>
            <label class="chk-row"><input id="lt-norm-vis" type="checkbox" /><span>Show normal map buffer</span></label>
          </div>

          <div class="dbg-sec">
            <div class="sec-title"><span>Batcher Benchmark</span></div>
            <label class="chk-row">
              <input id="opt-layersplit" type="checkbox" checked />
              <span>Split batches on layer boundaries</span>
            </label>
            <label class="chk-row">
              <input id="opt-unbatched" type="checkbox" />
              <span>Disable Level A instancing (1 draw/sprite)</span>
            </label>

            <div class="slider-row" style="margin-top:2px;">
              <span class="s-lbl">Extra walkers</span>
              <input id="opt-stress" type="range" min="0" max="3000" step="25" value="0" />
              <span id="opt-stress-val" class="mono" style="min-width:38px;text-align:right;">0</span>
            </div>
            <div class="btn-row">
              <button data-stress="0" class="dbg-btn mini">0</button>
              <button data-stress="100" class="dbg-btn mini">100</button>
              <button data-stress="500" class="dbg-btn mini">500</button>
              <button data-stress="2000" class="dbg-btn mini">2000</button>
            </div>
          </div>
        </section>
        <!-- TAB: PERFORMANCE (frame metrics + draw call inspector) -->
        <section id="tab-inspector" class="dbg-pane hidden">
          <div class="dbg-sec">
            <div class="sec-title"><span>Frame</span></div>
            <div class="dbg-metrics">
              <div class="metric"><span class="m-lbl">FPS / CPU</span><span id="m-fps" class="m-val">--</span></div>
              <div class="metric"><span class="m-lbl">Sprites</span><span id="m-sprites" class="m-val">--</span></div>
              <div class="metric"><span class="m-lbl">Draws</span><span id="m-draws" class="m-val">--</span></div>
              <div class="metric"><span class="m-lbl">Swaps</span><span id="m-swaps" class="m-val">--</span></div>
              <div class="metric"><span class="m-lbl">Buffer</span><span id="m-vram" class="m-val">--</span></div>
            </div>
          </div>

          <div class="dbg-sec">
            <div class="sec-title">
              <span>Step Scrubber</span>
              <div class="btn-row">
                <button id="step-prev" class="dbg-btn mini" title="Previous draw call">&lsaquo;</button>
                <button id="step-next" class="dbg-btn mini" title="Next draw call">&rsaquo;</button>
                <button id="step-all" class="dbg-btn mini active">All</button>
              </div>
            </div>
            <div class="slider-row">
              <input id="step-slider" type="range" min="0" max="10" value="10" />
              <span id="step-label" class="mono" style="min-width:92px;text-align:right;">All</span>
            </div>
            <label class="chk-row">
              <input id="chk-clip" type="checkbox" checked />
              <span>Clip subsequent draw calls</span>
            </label>
          </div>

          <div id="dc-detail" class="dc-detail"></div>
        </section>

        <!-- TAB 4: LIVE WGSL EDITOR -->
        <section id="tab-shader" class="dbg-pane hidden">
          <div class="dbg-sec">
            <div class="row-between">
              <select id="wgsl-pipeline" style="flex:1;"></select>
              <label class="chk-row">
                <input id="wgsl-auto" type="checkbox" checked />
                <span>Auto</span>
              </label>
            </div>
            <div class="btn-row" id="wgsl-presets">
              <span class="muted" style="font-size:11px;">Presets:</span>
              <button data-preset="reset" class="dbg-btn mini">Reset</button>
              <button data-preset="moonlight" class="dbg-btn mini">Moonlight</button>
              <button data-preset="wind" class="dbg-btn mini">Wind</button>
              <button data-preset="crt" class="dbg-btn mini">CRT</button>
            </div>
          </div>

          <div class="wgsl-wrap">
            <textarea id="wgsl-editor" class="wgsl-editor" spellcheck="false"></textarea>
            <div class="row-between">
              <div id="wgsl-status" class="wgsl-status">Ready (Ctrl+Enter to compile)</div>
              <div class="btn-row">
                <button id="wgsl-copy-status" class="dbg-btn mini">Copy</button>
                <button id="wgsl-compile-btn" class="dbg-btn mini active">Compile</button>
              </div>
            </div>
          </div>
        </section>
      </div>
    `;

    this.elFps = this.root.querySelector('#m-fps')!;
    this.elSprites = this.root.querySelector('#m-sprites')!;
    this.elDrawCalls = this.root.querySelector('#m-draws')!;
    this.elSwitches = this.root.querySelector('#m-swaps')!;
    this.elVram = this.root.querySelector('#m-vram')!;

    this.elStepSlider = this.root.querySelector('#step-slider')!;
    this.elStepLabel = this.root.querySelector('#step-label')!;
    this.elBtnAll = this.root.querySelector('#step-all')!;
    this.elDetailPane = this.root.querySelector('#dc-detail')!;

    this.elSunSlider = this.root.querySelector('#sh-angle')!;
    this.elSunVal = this.root.querySelector('#sh-angle-val')!;
    this.elPresetSelect = this.root.querySelector('#lt-preset')!;

    this.lightingPresets = loadLightingPresets();
    this.rebuildPresetOptions();
    this.syncSubSectionStates();

    this.elPipelineSelect = this.root.querySelector('#wgsl-pipeline')!;
    this.elShaderEditor = this.root.querySelector('#wgsl-editor')!;
    this.elAutoCompile = this.root.querySelector('#wgsl-auto')!;
    this.elShaderStatus = this.root.querySelector('#wgsl-status')!;
    this.elFollowChk = this.root.querySelector('#opt-follow')!;

    for (const p of this.batcher.getPipelineIds()) {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = `${p.id} (${p.shaderLabel})`;
      this.elPipelineSelect.appendChild(opt);
    }

    this.wireEvents();
  }

  private rebuildPresetOptions(): void {
    this.elPresetSelect.innerHTML = '';
    for (const p of this.lightingPresets) {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = p.builtIn ? (p.overridden ? `${p.name} (edited)` : p.name) : `${p.name} *`;
      this.elPresetSelect.appendChild(opt);
    }
    if (!this.lightingPresets.some((p) => p.id === this.presetId)) this.presetId = 'default';
    this.elPresetSelect.value = this.presetId;
    this.updatePresetButtons();
  }

  private updatePresetButtons(): void {
    const active = this.lightingPresets.find((p) => p.id === this.presetId);
    const q = (id: string) => this.root.querySelector<HTMLButtonElement>(id)!;
    q('#lt-preset-revert').disabled = !active?.builtIn || !active.overridden;
    q('#lt-preset-del').disabled = !active || !!active.builtIn;
    q('#lt-preset-save').disabled = !active;
    const note = this.root.querySelector<HTMLElement>('#lt-preset-note')!;
    note.textContent = !active
      ? ''
      : active.builtIn
        ? active.overridden
          ? 'Built-in preset with your saved values (Revert restores the originals).'
          : 'Built-in preset. Save overwrites it (Revert restores it later).'
        : 'Custom preset (stored in this browser).';
  }

  private applyLightingPreset(id: string): void {
    const preset = this.lightingPresets.find((p) => p.id === id);
    if (!preset) return;
    const lt = this.batcher.lighting;
    const keepPoint = { x: lt.pointLightX, y: lt.pointLightY };
    Object.assign(lt, cloneLightingSettings(preset.settings));
    // The mouse-driven point light stays where it is; buffer views are debug toggles, not preset values
    lt.pointLightX = keepPoint.x;
    lt.pointLightY = keepPoint.y;
    lt.showRawMask = this.root.querySelector<HTMLInputElement>('#sh-raw')!.checked;
    lt.showNormals = this.root.querySelector<HTMLInputElement>('#lt-norm-vis')!.checked;
    this.presetId = id;
    this.updatePresetButtons();
    this.syncLightingUiFromSettings();
    this.hooks.onSceneEdited();
  }

  private syncLightingUiFromSettings(): void {
    const lt = this.batcher.lighting;
    const setVal = (sel: string, val: string) => {
      const el = this.root.querySelector<HTMLInputElement | HTMLSelectElement>(sel);
      if (el) el.value = val;
    };
    const setChk = (sel: string, checked: boolean) => {
      const el = this.root.querySelector<HTMLInputElement>(sel);
      if (el) el.checked = checked;
    };
    const setTxt = (sel: string, txt: string) => {
      const el = this.root.querySelector<HTMLElement>(sel);
      if (el) el.textContent = txt;
    };

    setChk('#lt-enabled', lt.enabled);
    setChk('#lt-amb-on', lt.ambientEnabled);
    setChk('#lt-dir-on', lt.directEnabled);
    this.syncSubSectionStates();
    setVal('#lt-ambient', rgbToHex(lt.ambientColor));
    setVal('#lt-amb-int', String(lt.ambientIntensity));
    setTxt('#lt-amb-int-val', lt.ambientIntensity.toFixed(2));

    setVal('#sh-boost', String(lt.contactBoost));
    setTxt('#sh-boost-val', `${Math.round(lt.contactBoost * 100)}%`);

    setVal('#lt-color', rgbToHex(lt.lightColor));
    setVal('#lt-intensity', String(lt.lightIntensity));
    setTxt('#lt-intensity-val', lt.lightIntensity.toFixed(2));

    setVal('#lt-shadow-color', rgbToHex(lt.shadowColor));
    setVal('#lt-shadow-int', String(lt.shadowIntensity));
    setTxt('#lt-shadow-int-val', lt.shadowIntensity.toFixed(2));

    setVal('#sh-mode', lt.mode);
    const dirControls = this.root.querySelector<HTMLElement>('#sh-dir-controls');
    const ptControls = this.root.querySelector<HTMLElement>('#sh-point-controls');
    if (dirControls) dirControls.style.display = lt.mode === 'directional' ? 'flex' : 'none';
    if (ptControls) ptControls.style.display = lt.mode === 'point' ? 'flex' : 'none';

    setVal('#sh-angle', String(lt.sunAngleDeg));
    setTxt('#sh-angle-val', `${Math.round(lt.sunAngleDeg)}°`);
    setVal('#sh-len', String(lt.sunLength));
    setTxt('#sh-len-val', lt.sunLength.toFixed(2));
    setVal('#sh-height', String(lt.pointLightHeight));
    setTxt('#sh-height-val', `${lt.pointLightHeight}px`);

    setVal('#sh-depth', String(lt.volumeDepthScale));
    setTxt('#sh-depth-val', `${lt.volumeDepthScale.toFixed(2)}×`);
    setVal('#sh-blur', String(lt.blurRadius));
    setTxt('#sh-blur-val', `${lt.blurRadius.toFixed(2)}px`);
    setVal('#sh-contact', String(lt.contactHardening));
    setTxt('#sh-contact-val', `${Math.round(lt.contactHardening * 100)}%`);

    setChk('#sh-quant', lt.pixelQuantize);
    setChk('#sh-raw', lt.showRawMask);

    setVal('#lt-norm-str', String(lt.normalStrength));
    setTxt('#lt-norm-str-val', `${lt.normalStrength.toFixed(2)}×`);
    setChk('#lt-norm-flipy', lt.flipNormalY);
    setChk('#lt-norm-vis', lt.showNormals);

    setVal('#sh-sao', String(lt.spriteAoStrength));
    setTxt('#sh-sao-val', `${Math.round(lt.spriteAoStrength * 100)}%`);
    setVal('#sh-sao-h', String(lt.spriteAoHeight));
    setTxt('#sh-sao-h-val', `${lt.spriteAoHeight}px`);

    setChk('#gr-on', lt.godraysEnabled);
    setVal('#gr-mode', lt.godrayMode);
    setVal('#gr-blend', lt.godrayBlend);
    setVal('#gr-blur', String(lt.godrayBlur));
    setTxt('#gr-blur-val', `${lt.godrayBlur}px`);
    setChk('#gr-invert', lt.godrayInvert);
    setVal('#gr-align', lt.godrayAlign);
    setVal('#gr-angle', String(lt.godrayAngle));
    setTxt('#gr-angle-val', `${lt.godrayAngle}°`);
    setVal('#gr-color', rgbToHex(lt.godrayColor));
    setVal('#gr-alpha', String(lt.godrayAlpha));
    setTxt('#gr-alpha-val', `${Math.round(lt.godrayAlpha * 100)}%`);
    setVal('#gr-height', String(lt.godrayHeight));
    setTxt('#gr-height-val', `${lt.godrayHeight}px`);
    setVal('#gr-dust', String(lt.godrayDust));
    setTxt('#gr-dust-val', `${Math.round(lt.godrayDust * 100)}%`);
  }

  /** Dims the Ambient / Directional controls while that light is switched off. */
  private syncSubSectionStates(): void {
    const lt = this.batcher.lighting;
    this.root.querySelector('#lt-amb-body')!.classList.toggle('off', !lt.ambientEnabled);
    this.root.querySelector('#lt-dir-body')!.classList.toggle('off', !lt.directEnabled);
    this.root.querySelector('#gr-body')!.classList.toggle('off', !lt.godraysEnabled);
  }

  private applyInspectorState(): void {
    this.elBtnAll.classList.toggle('active', this.selectedStep === null);
    if (this.selectedStep === null) {
      this.batcher.stepLimit = null;
      this.batcher.wantShadowReadback = false;
      return;
    }
    this.batcher.stepLimit = this.clipLaterDraws ? this.selectedStep : null;
  }

  private wireEvents(): void {
    this.root.querySelector('#dbg-collapse')!.addEventListener('click', () => this.toggleCollapse());

    this.root.querySelectorAll<HTMLButtonElement>('.dbg-tab').forEach((btn) => {
      btn.addEventListener('click', () => this.switchTab(btn.dataset.tab as PanelTab));
    });

    this.elStepSlider.addEventListener('input', () => {
      this.selectedStep = Number(this.elStepSlider.value);
      this.applyInspectorState();
    });

    this.elBtnAll.addEventListener('click', () => {
      this.selectedStep = null;
      this.elStepSlider.value = this.elStepSlider.max;
      this.applyInspectorState();
    });

    this.root.querySelector('#step-prev')!.addEventListener('click', () => {
      const total = this.batcher.lastStats.totalBatches;
      const cur = this.selectedStep === null ? total + 1 : this.selectedStep;
      this.selectedStep = Math.max(0, cur - 1);
      this.elStepSlider.value = String(this.selectedStep);
      this.applyInspectorState();
    });

    this.root.querySelector('#step-next')!.addEventListener('click', () => {
      const total = this.batcher.lastStats.totalBatches;
      if (this.selectedStep === null) {
        this.selectedStep = total > 0 ? 1 : 0;
      } else if (this.selectedStep < total) {
        this.selectedStep++;
      } else {
        this.selectedStep = null;
      }
      this.elStepSlider.value = String(this.selectedStep ?? total);
      this.applyInspectorState();
    });

    const chkClip = this.root.querySelector<HTMLInputElement>('#chk-clip')!;
    chkClip.addEventListener('change', () => {
      this.clipLaterDraws = chkClip.checked;
      this.applyInspectorState();
    });

    this.elDetailPane.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-edit-pipeline]');
      if (!btn) return;
      this.loadPipelineIntoEditor(btn.dataset.editPipeline!);
      this.switchTab('shader');
    });

    const bindChk = (sel: string, fn: (checked: boolean) => void) => {
      const el = this.root.querySelector<HTMLInputElement>(sel)!;
      el.addEventListener('change', () => fn(el.checked));
    };

    const bindRange = (sel: string, valSel: string, fmt: (n: number) => string, fn: (n: number) => void) => {
      const el = this.root.querySelector<HTMLInputElement>(sel)!;
      const vEl = this.root.querySelector<HTMLElement>(valSel)!;
      el.addEventListener('input', () => {
        const n = Number(el.value);
        fn(n);
        vEl.textContent = fmt(n);
      });
    };

    // --- Scene lighting (every edit in this tab marks the scene dirty, except [data-nodirty] / preset picks) ---
    const lt = this.batcher.lighting;
    const lightingPane = this.root.querySelector<HTMLElement>('#tab-lighting')!;
    const markDirty = (e: Event) => {
      const t = e.target as HTMLElement;
      if (t.id === 'lt-preset' || t.hasAttribute('data-nodirty')) return;
      this.hooks.onSceneEdited();
    };
    lightingPane.addEventListener('input', markDirty);
    lightingPane.addEventListener('change', markDirty);

    const dirControls = this.root.querySelector<HTMLElement>('#sh-dir-controls')!;
    const ptControls = this.root.querySelector<HTMLElement>('#sh-point-controls')!;
    const modeSelect = this.root.querySelector<HTMLSelectElement>('#sh-mode')!;

    this.elPresetSelect.addEventListener('change', () => {
      this.applyLightingPreset(this.elPresetSelect.value);
    });

    this.root.querySelector('#lt-preset-save')!.addEventListener('click', () => {
      const current = this.lightingPresets.find((p) => p.id === this.presetId);
      if (!current) return;
      if (current.builtIn && !window.confirm(`Overwrite the built-in preset "${current.name}" with the current lighting?\n(Revert restores its original values.)`)) return;
      this.lightingPresets = overwriteLightingPreset(current.id, this.batcher.lighting);
      this.rebuildPresetOptions();
    });

    this.root.querySelector('#lt-preset-saveas')!.addEventListener('click', () => {
      const current = this.lightingPresets.find((p) => p.id === this.presetId);
      const name = window.prompt('Preset name:', current && !current.builtIn ? current.name : 'Custom Preset');
      if (!name || !name.trim()) return;
      const existing = this.lightingPresets.find((p) => p.name.toLowerCase() === name.trim().toLowerCase());
      if (existing && !window.confirm(`A preset named "${existing.name}" exists. Overwrite it?`)) return;
      const res = saveLightingPresetAs(name, this.batcher.lighting);
      this.lightingPresets = res.presets;
      this.presetId = res.savedId;
      this.rebuildPresetOptions();
      this.hooks.onSceneEdited(); // the scene now refers to this preset
    });

    this.root.querySelector('#lt-preset-revert')!.addEventListener('click', () => {
      const current = this.lightingPresets.find((p) => p.id === this.presetId);
      if (!current?.builtIn || !current.overridden) return;
      if (!window.confirm(`Restore the original values of "${current.name}" and apply them to this scene?`)) return;
      this.lightingPresets = revertBuiltinLightingPreset(current.id);
      this.rebuildPresetOptions();
      this.applyLightingPreset(current.id);
    });

    this.root.querySelector('#lt-preset-del')!.addEventListener('click', () => {
      const current = this.lightingPresets.find((p) => p.id === this.presetId);
      if (!current || current.builtIn) return;
      if (!window.confirm(`Delete the preset "${current.name}"? The scene keeps its current lighting.`)) return;
      this.lightingPresets = deleteCustomLightingPreset(current.id);
      this.presetId = 'default';
      this.rebuildPresetOptions();
      this.hooks.onSceneEdited();
    });

    bindChk('#lt-enabled', (v) => { lt.enabled = v; });
    bindChk('#lt-amb-on', (v) => { lt.ambientEnabled = v; this.syncSubSectionStates(); });
    bindChk('#lt-dir-on', (v) => { lt.directEnabled = v; this.syncSubSectionStates(); });

    const elLightColor = this.root.querySelector<HTMLInputElement>('#lt-color')!;
    elLightColor.addEventListener('input', () => { lt.lightColor = hexToRgb(elLightColor.value); });
    bindRange('#lt-intensity', '#lt-intensity-val', (n) => n.toFixed(2), (n) => { lt.lightIntensity = n; });

    const elShadowColor = this.root.querySelector<HTMLInputElement>('#lt-shadow-color')!;
    elShadowColor.addEventListener('input', () => { lt.shadowColor = hexToRgb(elShadowColor.value); });
    bindRange('#lt-shadow-int', '#lt-shadow-int-val', (n) => n.toFixed(2), (n) => { lt.shadowIntensity = n; });

    const elAmbColor = this.root.querySelector<HTMLInputElement>('#lt-ambient')!;
    elAmbColor.addEventListener('input', () => { lt.ambientColor = hexToRgb(elAmbColor.value); });
    bindRange('#lt-amb-int', '#lt-amb-int-val', (n) => n.toFixed(2), (n) => { lt.ambientIntensity = n; });

    modeSelect.addEventListener('change', () => {
      lt.mode = modeSelect.value as 'directional' | 'point';
      dirControls.style.display = lt.mode === 'directional' ? 'flex' : 'none';
      ptControls.style.display = lt.mode === 'point' ? 'flex' : 'none';
    });

    bindRange('#sh-angle', '#sh-angle-val', (n) => `${Math.round(n)}°`, (n) => { lt.sunAngleDeg = n; });
    bindRange('#sh-len', '#sh-len-val', (n) => n.toFixed(2), (n) => { lt.sunLength = n; });
    bindChk('#sh-orbit', (v) => { this.orbitSun = v; });
    bindRange('#sh-height', '#sh-height-val', (n) => `${n}px`, (n) => { lt.pointLightHeight = n; });
    bindRange('#sh-depth', '#sh-depth-val', (n) => `${n.toFixed(2)}×`, (n) => { lt.volumeDepthScale = n; });
    bindRange('#sh-blur', '#sh-blur-val', (n) => `${n.toFixed(2)}px`, (n) => { lt.blurRadius = n; });
    bindRange('#sh-contact', '#sh-contact-val', (n) => `${Math.round(n * 100)}%`, (n) => { lt.contactHardening = n; });
    bindRange('#sh-boost', '#sh-boost-val', (n) => `${Math.round(n * 100)}%`, (n) => { lt.contactBoost = n; });
    bindRange('#lt-norm-str', '#lt-norm-str-val', (n) => `${n.toFixed(2)}×`, (n) => { lt.normalStrength = n; });
    bindChk('#lt-norm-flipy', (v) => { lt.flipNormalY = v; });
    bindRange('#sh-sao', '#sh-sao-val', (n) => `${Math.round(n * 100)}%`, (n) => { lt.spriteAoStrength = n; });
    bindRange('#sh-sao-h', '#sh-sao-h-val', (n) => `${n}px`, (n) => { lt.spriteAoHeight = n; });
    bindChk('#sh-quant', (v) => { lt.pixelQuantize = v; });

    bindChk('#gr-on', (v) => { lt.godraysEnabled = v; this.syncSubSectionStates(); });
    const grMode = this.root.querySelector<HTMLSelectElement>('#gr-mode')!;
    grMode.value = lt.godrayMode;
    grMode.addEventListener('change', () => { lt.godrayMode = grMode.value as GodrayMode; });
    const grBlend = this.root.querySelector<HTMLSelectElement>('#gr-blend')!;
    grBlend.value = lt.godrayBlend;
    grBlend.addEventListener('change', () => { lt.godrayBlend = grBlend.value as GodrayBlend; });
    bindRange('#gr-blur', '#gr-blur-val', (n) => `${n}px`, (n) => { lt.godrayBlur = n; });
    bindChk('#gr-invert', (v) => { lt.godrayInvert = v; });
    const grAlign = this.root.querySelector<HTMLSelectElement>('#gr-align')!;
    grAlign.value = lt.godrayAlign;
    grAlign.addEventListener('change', () => { lt.godrayAlign = grAlign.value === 'ray' ? 'ray' : 'shadow'; });
    bindRange('#gr-angle', '#gr-angle-val', (n) => `${n}°`, (n) => { lt.godrayAngle = n; });
    const grColor = this.root.querySelector<HTMLInputElement>('#gr-color')!;
    grColor.addEventListener('input', () => { lt.godrayColor = hexToRgb(grColor.value); });
    bindRange('#gr-alpha', '#gr-alpha-val', (n) => `${Math.round(n * 100)}%`, (n) => { lt.godrayAlpha = n; });
    bindRange('#gr-height', '#gr-height-val', (n) => `${n}px`, (n) => { lt.godrayHeight = n; });
    bindRange('#gr-dust', '#gr-dust-val', (n) => `${Math.round(n * 100)}%`, (n) => { lt.godrayDust = n; });

    // --- Debug tab ---
    bindChk('#sh-raw', (v) => { lt.showRawMask = v; });
    bindChk('#lt-norm-vis', (v) => { lt.showNormals = v; });

    // --- Viewport mouse: wheel zoom (toward the cursor), MMB pan, left-click select + drag of entity instances ---
    const gameCanvas = document.querySelector<HTMLCanvasElement>('#game')!;
    const sig = this.signal;
    window.addEventListener('wheel', (e) => {
      if (e.target !== gameCanvas) return;
      const next = Math.max(1, Math.min(6, this.camera.zoom + (e.deltaY < 0 ? 0.5 : -0.5)));
      if (next === this.camera.zoom) return;
      const rect = gameCanvas.getBoundingClientRect();
      this.camera.zoomAt(
        next,
        e.clientX - rect.left - rect.width * 0.5,
        e.clientY - rect.top - rect.height * 0.5,
      );
    }, { passive: true, signal: sig });

    const clientToWorld = (clientX: number, clientY: number) => {
      const rect = gameCanvas.getBoundingClientRect();
      const cssX = clientX - rect.left - rect.width * 0.5;
      const cssY = clientY - rect.top - rect.height * 0.5;
      return {
        x: this.camera.x + cssX / this.camera.zoom,
        y: this.camera.y + cssY / this.camera.zoom,
      };
    };

    gameCanvas.addEventListener('mousedown', (e) => {
      if (e.button === 1 && this.isOpen) {
        e.preventDefault();
        this.isMiddlePanning = true;
        this.panLastX = e.clientX;
        this.panLastY = e.clientY;
        gameCanvas.style.cursor = 'grabbing';
        return;
      }
      // Background tab open: the left / right buttons paint the ground instead of selecting entities
      if (this.background.active && this.hooks.isEditing() && (e.button === 0 || e.button === 2)) {
        e.preventDefault();
        this.background.beginStroke(clientToWorld(e.clientX, e.clientY), e.button, { x: e.clientX, y: e.clientY }, e.shiftKey);
        return;
      }
      if (e.button !== 0) return;
      const w = clientToWorld(e.clientX, e.clientY);
      const hit = this.level.pickPropAt(w.x, w.y);
      if (hit) {
        e.preventDefault();
        this.drag = { kind: 'prop', prop: hit };
        this.dragOffsetX = hit.x - w.x;
        this.dragOffsetY = hit.y - w.y;
        this.entities.select({ kind: 'prop', prop: hit });
      } else {
        this.entities.select(null);
        return;
      }
      this.dragMoved = false;
      gameCanvas.style.cursor = 'grabbing';
      if (this.activeTab !== 'entities' && this.isOpen) this.switchTab('entities');
    }, { signal: sig });

    gameCanvas.addEventListener('contextmenu', (e) => {
      if (this.background.active) e.preventDefault();
    }, { signal: sig });

    gameCanvas.addEventListener('auxclick', (e) => {
      if (e.button === 1 && this.isOpen) e.preventDefault();
    }, { signal: sig });

    const endDrag = () => {
      this.drag = null;
      gameCanvas.style.cursor = '';
    };

    window.addEventListener('mousemove', (e) => {
      this.mouseWorld = e.target === gameCanvas ? clientToWorld(e.clientX, e.clientY) : null;
      this.background.setHover(this.mouseWorld, e.shiftKey);
      if (this.background.stroking) {
        if ((e.buttons & 3) === 0) this.background.endStroke();
        else this.background.strokeTo(clientToWorld(e.clientX, e.clientY), e.shiftKey);
        return;
      }
      if (lt.mode === 'point' && e.target === gameCanvas) {
        const w = clientToWorld(e.clientX, e.clientY);
        lt.pointLightX = w.x;
        lt.pointLightY = w.y;
      }

      if (this.drag) {
        if ((e.buttons & 1) === 0) {
          endDrag();
          return;
        }
        const w = clientToWorld(e.clientX, e.clientY);
        let nx = w.x + this.dragOffsetX;
        let ny = w.y + this.dragOffsetY;
        if (e.shiftKey) {
          nx = Math.round(nx / 8) * 8;
          ny = Math.round(ny / 8) * 8;
        }
        if (this.drag.kind === 'prop') {
          const p = this.drag.prop;
          if (p.x === nx && p.y === ny) return;
          p.x = nx;
          p.y = ny;
          p.actor?.get(Wander)?.setHome(nx, ny);
          this.level.rebuildCollisionGrid();
        }
        if (!this.dragMoved) {
          this.dragMoved = true;
          this.hooks.onSceneEdited();
        }
        this.entities.refreshTransform();
        return;
      }

      if (this.isMiddlePanning) {
        if (!this.isOpen || (e.buttons & 4) === 0) {
          this.isMiddlePanning = false;
          gameCanvas.style.cursor = '';
          return;
        }
        const dx = e.clientX - this.panLastX;
        const dy = e.clientY - this.panLastY;
        this.panLastX = e.clientX;
        this.panLastY = e.clientY;
        if (dx !== 0 || dy !== 0) {
          this.camera.panByCssDelta(dx, dy);
          this.elFollowChk.checked = false;
        }
        return;
      }

      if (e.target === gameCanvas) {
        const w = clientToWorld(e.clientX, e.clientY);
        gameCanvas.style.cursor = this.level.pickPropAt(w.x, w.y) ? 'grab' : '';
      }
    }, { signal: sig });

    window.addEventListener('mouseup', (e) => {
      if (this.background.stroking && (e.button === 0 || e.button === 2)) this.background.endStroke();
      if (e.button === 0 && this.drag) endDrag();
      if (e.button === 1 && this.isMiddlePanning) {
        this.isMiddlePanning = false;
        gameCanvas.style.cursor = '';
      }
    }, { signal: sig });

    window.addEventListener('keydown', (e) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.code === 'KeyC') {
        this.setFollowPlayer(true);
      } else if (e.code === 'Delete' && this.hooks.isEditing()) {
        this.entities.deleteSelected();
      }
    }, { signal: sig });

    bindChk('#opt-follow', (v) => this.setFollowPlayer(v));
    bindChk('#opt-snap', (v) => { this.camera.pixelSnap = v; });
    bindChk('#opt-ysort', (v) => { this.level.enableYSort = v; });
    bindChk('#opt-collisions', (v) => { this.level.collisionsEnabled = v; });
    bindChk('#opt-colliders', (v) => { this.level.showColliders = v; });
    this.root.querySelector('#opt-rebuild-grid')!.addEventListener('click', () => this.level.rebuildCollisionGrid());
    bindChk('#opt-bounds', (v) => { this.batcher.showQuadBounds = v; });
    bindChk('#opt-layersplit', (v) => { this.batcher.splitByLayer = v; });
    bindChk('#opt-unbatched', (v) => { this.batcher.forceIndividualDraws = v; });

    const stressSlider = this.root.querySelector<HTMLInputElement>('#opt-stress')!;
    const stressVal = this.root.querySelector<HTMLElement>('#opt-stress-val')!;
    const applyStress = (n: number) => {
      this.level.setStressCount(n);
      stressSlider.value = String(this.level.getStressCount());
      stressVal.textContent = String(this.level.getStressCount());
    };
    stressSlider.addEventListener('input', () => applyStress(Number(stressSlider.value)));
    this.root.querySelectorAll<HTMLButtonElement>('button[data-stress]').forEach((b) => {
      b.addEventListener('click', () => applyStress(Number(b.dataset.stress)));
    });

    this.elPipelineSelect.addEventListener('change', () => {
      this.loadPipelineIntoEditor(this.elPipelineSelect.value);
    });

    this.elShaderEditor.addEventListener('keydown', (e) => {
      if (e.key === 'Tab') {
        e.preventDefault();
        const start = this.elShaderEditor.selectionStart;
        const end = this.elShaderEditor.selectionEnd;
        const val = this.elShaderEditor.value;
        this.elShaderEditor.value = val.slice(0, start) + '  ' + val.slice(end);
        this.elShaderEditor.selectionStart = this.elShaderEditor.selectionEnd = start + 2;
        this.scheduleAutoCompile();
      } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        this.compileCurrentShader();
      }
    });

    this.elShaderEditor.addEventListener('input', () => this.scheduleAutoCompile());
    this.root.querySelector('#wgsl-compile-btn')!.addEventListener('click', () => this.compileCurrentShader());
    this.root.querySelector('#wgsl-copy-status')!.addEventListener('click', () => {
      navigator.clipboard.writeText(this.elShaderStatus.textContent ?? '');
    });

    this.root.querySelectorAll<HTMLButtonElement>('#wgsl-presets button[data-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const presetKey = btn.dataset.preset!;
        const pipeId = this.elPipelineSelect.value;
        const { initial } = this.batcher.getPipelineSource(pipeId);

        if (presetKey === 'reset') {
          this.elShaderEditor.value = initial;
        } else if (pipeId !== 'sprite-alpha') {
          this.elPipelineSelect.value = 'sprite-alpha';
          const base = this.batcher.getPipelineSource('sprite-alpha').initial;
          this.elShaderEditor.value = SHADER_PRESETS[presetKey].transform(base);
        } else {
          this.elShaderEditor.value = SHADER_PRESETS[presetKey].transform(initial);
        }
        this.compileCurrentShader();
      });
    });
  }

  private scheduleAutoCompile(): void {
    if (!this.elAutoCompile.checked) return;
    if (this.compileTimer !== null) window.clearTimeout(this.compileTimer);
    this.compileTimer = window.setTimeout(() => this.compileCurrentShader(), 220);
  }

  loadPipelineIntoEditor(pipelineId: string): void {
    this.elPipelineSelect.value = pipelineId;
    const { current } = this.batcher.getPipelineSource(pipelineId);
    this.elShaderEditor.value = current;
    this.elShaderStatus.className = 'wgsl-status';
    this.elShaderStatus.textContent = `${pipelineId} · ${current.split('\n').length} lines`;
  }

  async compileCurrentShader(): Promise<void> {
    const pipeId = this.elPipelineSelect.value;
    const code = this.elShaderEditor.value;
    const res = await this.batcher.updatePipelineShaderAsync(pipeId, code);

    if (res.ok) {
      this.elShaderStatus.className = 'wgsl-status';
      const warnCount = res.messages.length;
      this.elShaderStatus.textContent = `Compiled "${pipeId}" in ${res.compileMs.toFixed(1)} ms${warnCount ? ` (${warnCount} warning)` : ''}`;
    } else {
      this.elShaderStatus.className = 'wgsl-status err';
      const errLines = res.messages
        .map((m) => `Line ${m.lineNum}:${m.linePos} — ${m.message}`)
        .join('\n');
      this.elShaderStatus.textContent = `Compile error (previous pipeline active):\n${errLines}`;
    }
  }

  private getCachedImage(url: string): HTMLImageElement {
    let img = this.imageCache.get(url);
    if (!img) {
      img = new Image();
      img.src = url;
      this.imageCache.set(url, img);
    }
    return img;
  }

  update(dt: number, stats: FrameStats): void {
    if (this.orbitSun && this.batcher.lighting.mode === 'directional') {
      this.batcher.lighting.sunAngleDeg = (this.batcher.lighting.sunAngleDeg + dt * 28) % 360;
      const rounded = Math.round(this.batcher.lighting.sunAngleDeg);
      this.elSunSlider.value = String(rounded);
      this.elSunVal.textContent = `${rounded}°`;
    }

    const instFps = 1 / Math.max(dt, 1e-5);
    this.fpsSmooth = this.fpsSmooth * 0.88 + instFps * 0.12;
    this.cpuSmooth = this.cpuSmooth * 0.88 + stats.cpuRecordMs * 0.12;

    const nowMs = performance.now();
    if (nowMs - this.lastMetricsUiMs >= 120) {
      this.lastMetricsUiMs = nowMs;
      this.elFps.textContent = `${Math.round(this.fpsSmooth)} / ${this.cpuSmooth.toFixed(2)}ms`;
    }
    this.elSprites.textContent = `${stats.totalSprites}`;
    this.elDrawCalls.textContent = stats.executedDrawCalls === stats.totalBatches
      ? `${stats.executedDrawCalls}`
      : `${stats.executedDrawCalls}/${stats.totalBatches}`;
    this.elSwitches.textContent = `${stats.pipelineSwitches}p · ${stats.bindGroupSwitches}bg`;
    this.elVram.textContent = `${(stats.bufferBytesUsed / 1024).toFixed(1)}K`;

    const maxBatches = stats.totalBatches;
    if (Number(this.elStepSlider.max) !== maxBatches) {
      this.elStepSlider.max = String(maxBatches);
      if (this.selectedStep === null) {
        this.elStepSlider.value = String(maxBatches);
      } else if (this.selectedStep > maxBatches) {
        this.selectedStep = maxBatches;
        this.elStepSlider.value = String(maxBatches);
        this.applyInspectorState();
      }
    }

    if (this.selectedStep === null) {
      this.elStepLabel.textContent = `All (${maxBatches}/${maxBatches})`;
    } else if (this.selectedStep === 0) {
      this.elStepLabel.textContent = `Clear (0/${maxBatches})`;
    } else {
      const dc = stats.drawCalls[this.selectedStep - 1];
      const pTag = dc ? `P${dc.passIndex} ` : '';
      this.elStepLabel.textContent = `${pTag}#${this.selectedStep - 1} (${this.selectedStep}/${maxBatches})`;
    }

    if (this.activeTab === 'inspector' && !this.collapsed) {
      this.renderActiveStepDetail(stats);
    } else {
      this.batcher.wantShadowReadback = false;
    }
  }

  private renderActiveStepDetail(stats: FrameStats): void {
    const mode = this.selectedStep === null
      ? 'all'
      : this.selectedStep === 0
        ? 'clear'
        : 'dc';

    if (this.elDetailPane.dataset.mode !== mode) {
      this.elDetailPane.dataset.mode = mode;
      if (mode === 'all') {
        this.elDetailPane.innerHTML = `
          <div class="dbg-sec">
            <div class="sec-title"><span>Frame Pass Summary</span></div>
            <div class="kv-grid" id="pass-kv"></div>
          </div>
          <div class="dbg-sec">
            <div class="sec-title"><span>Shared @group(0) Bindings</span></div>
            <div class="kv-grid">
              <span class="kv-k">@binding(0)</span><span class="kv-v"><code>Globals</code> uniform (96 B)</span>
              <span class="kv-k">@binding(1)</span><span class="kv-v" id="pass-storage-desc"></span>
              <span class="kv-k">@binding(2)</span><span class="kv-v"><code>nearestSampler</code></span>
              <span class="kv-k">@binding(3)</span><span class="kv-v"><code>shadowBlurredAtlas</code> (Pass 3)</span>
              <span class="kv-k">@binding(4)</span><span class="kv-v" id="pass-lights-desc"></span>
              <span class="kv-k">@binding(5)</span><span class="kv-v"><code>shadowItems[]</code> (Pass 1)</span>
            </div>
          </div>
        `;
      } else if (mode === 'clear') {
        this.elDetailPane.innerHTML = `
          <div class="dbg-sec">
            <div class="sec-title"><span>Step 0 · RenderPass Clear</span></div>
            <div class="dc-cmd">Pass 1: clear rgba(0,0,0,0) · Pass 2: clear #1c2e21</div>
            <div class="kv-grid" style="margin-top:4px;">
              <span class="kv-k">Pass 1 Target</span><span class="kv-v"><code>shadowMaskTex</code> (rgba8unorm)</span>
              <span class="kv-k">Pass 2 Target</span><span class="kv-v"><code>swapchain</code></span>
              <span class="kv-k">Draws</span><span class="kv-v">0 of ${stats.totalBatches}</span>
            </div>
          </div>
        `;
      } else {
        this.elDetailPane.innerHTML = `
          <div class="dbg-sec">
            <div class="row-between">
              <span id="dc-b-title" style="font-weight:600;font-size:12px;">DC #0</span>
              <span id="dc-b-pass" class="tag">PASS 1</span>
            </div>
            <div id="dc-b-cmd" class="dc-cmd"></div>
          </div>

          <div class="dbg-sec">
            <div class="sec-title"><span>Batch &amp; State</span></div>
            <div class="kv-grid">
              <span class="kv-k">Pass</span><span id="dc-kv-passname" class="kv-v"></span>
              <span class="kv-k">Flush reason</span><span id="dc-kv-reason" class="kv-v"></span>
              <span class="kv-k">Pipeline</span><span id="dc-kv-pipestate" class="kv-v"></span>
              <span class="kv-k">BindGroup(1)</span><span id="dc-kv-bgstate" class="kv-v"></span>
              <span class="kv-k">Instances</span><span id="dc-kv-inst" class="kv-v"></span>
              <span class="kv-k">Geometry</span><span id="dc-kv-geom" class="kv-v"></span>
              <span class="kv-k">Storage slice</span><span id="dc-kv-bytes" class="kv-v"></span>
              <span class="kv-k">World Y span</span><span id="dc-kv-yspan" class="kv-v"></span>
            </div>
          </div>

          <div class="dbg-sec">
            <div class="sec-title">
              <span>Shader Pipeline</span>
              <button id="dc-edit-shader" data-edit-pipeline="" class="dbg-btn mini" style="text-transform:none;letter-spacing:0;">Open WGSL &rarr;</button>
            </div>
            <div class="kv-grid">
              <span class="kv-k">ID</span><span id="dc-kv-pipe" class="kv-v"></span>
              <span class="kv-k">Source</span><span id="dc-kv-shader" class="kv-v"></span>
              <span class="kv-k">Blend</span><span id="dc-kv-blend" class="kv-v"></span>
              <span class="kv-k">Format</span><span id="dc-kv-format" class="kv-v"></span>
            </div>
          </div>

          <div class="dbg-sec">
            <div class="sec-title">
              <span>@group(1) Texture</span>
              <span id="dc-tex-uvcount" class="mono muted" style="text-transform:none;letter-spacing:0;font-weight:400;"></span>
            </div>
            <div id="dc-kv-tex" class="mono muted" style="margin-bottom:4px;"></div>
            <div class="tex-preview-stage">
              <canvas id="dc-tex-canvas"></canvas>
            </div>
          </div>
        `;
      }
    }

    if (mode === 'all') {
      this.batcher.wantShadowReadback = false;
      const uniquePipelines = new Set(stats.drawCalls.map((d) => d.shaderLabel));
      const uniqueTextures = new Set(stats.drawCalls.map((d) => d.textureName));
      this.elDetailPane.querySelector('#pass-kv')!.innerHTML = `
        <span class="kv-k">Passes</span><span class="kv-v">${stats.pass1Batches > 0 ? `3 (${stats.pass1Batches} cast + ${stats.pass2Batches} blur + ${stats.pass3Batches} scene)` : `1 (${stats.pass3Batches} scene)`}</span>
        <span class="kv-k">Lights</span><span class="kv-v">${stats.activeLights} · Atlas ${stats.shadowAtlasSize}</span>
        <span class="kv-k">Draw calls</span><span class="kv-v">${stats.totalBatches} (${stats.totalSprites} sprites)</span>
        <span class="kv-k">Vertices</span><span class="kv-v">${stats.verticesDrawn.toLocaleString()} (${Math.round(stats.verticesDrawn / 3).toLocaleString()} tris)</span>
        <span class="kv-k">State swaps</span><span class="kv-v">${stats.pipelineSwitches} pipeline · ${stats.bindGroupSwitches} bind group</span>
        <span class="kv-k">Shaders</span><span class="kv-v">${[...uniquePipelines].map((s) => `<code>${s}</code>`).join(', ') || '—'}</span>
        <span class="kv-k">Textures</span><span class="kv-v">${[...uniqueTextures].map((t) => `<code>${t}</code>`).join(', ') || '—'}</span>
      `;
      this.elDetailPane.querySelector('#pass-storage-desc')!.innerHTML =
        `<code>SpriteInstance[${stats.totalSprites}]</code> (${(stats.bufferBytesUsed / 1024).toFixed(1)} KB)`;
      this.elDetailPane.querySelector('#pass-lights-desc')!.innerHTML =
        `<code>LightData[${stats.activeLights}]</code> (${(stats.activeLights * 64)} B)`;
      return;
    }

    if (mode === 'clear') {
      this.batcher.wantShadowReadback = false;
      return;
    }

    const dcIndex = Math.min(stats.drawCalls.length - 1, Math.max(0, (this.selectedStep ?? 1) - 1));
    const dc: DrawCallRecord | undefined = stats.drawCalls[dcIndex];
    if (!dc) return;

    const lastInst = dc.firstInstance + dc.instanceCount - 1;
    this.elDetailPane.querySelector('#dc-b-title')!.textContent = `DC #${dc.index} · ${dc.layerName}`;
    this.elDetailPane.querySelector('#dc-b-pass')!.textContent = `PASS ${dc.passIndex}`;
    this.elDetailPane.querySelector('#dc-b-cmd')!.textContent =
      `pass${dc.passIndex}.draw(${dc.vertsPerInstance}, ${dc.instanceCount}, 0, ${dc.firstInstance})`;

    this.elDetailPane.querySelector('#dc-kv-passname')!.textContent = dc.passName;
    this.elDetailPane.querySelector('#dc-kv-reason')!.textContent = dc.flushReason;
    this.elDetailPane.querySelector('#dc-kv-pipestate')!.textContent = dc.pipelineSwitched
      ? `setPipeline("${dc.pipelineId}")`
      : `reused (${dc.pipelineId})`;
    this.elDetailPane.querySelector('#dc-kv-bgstate')!.textContent = dc.bindGroupSwitched
      ? `setBindGroup(1, "${dc.textureName}")`
      : 'reused';
    this.elDetailPane.querySelector('#dc-kv-inst')!.textContent =
      `${dc.instanceCount} [${dc.firstInstance}..${lastInst}]`;
    this.elDetailPane.querySelector('#dc-kv-geom')!.textContent =
      `${dc.vertexCount.toLocaleString()} verts (${dc.vertsPerInstance}v/inst)`;
    this.elDetailPane.querySelector('#dc-kv-bytes')!.textContent =
      `+${dc.byteOffset} B (${(dc.byteLength / 1024).toFixed(2)} KB)`;
    this.elDetailPane.querySelector('#dc-kv-yspan')!.textContent = dc.isGpuTarget
      ? 'fullscreen NDC [-1..1]'
      : `${dc.yMin.toFixed(0)}..${dc.yMax.toFixed(0)} px`;

    const editBtn = this.elDetailPane.querySelector<HTMLButtonElement>('#dc-edit-shader')!;
    editBtn.dataset.editPipeline = dc.pipelineId;

    this.elDetailPane.querySelector('#dc-kv-pipe')!.innerHTML = `<code>${dc.pipelineId}</code>`;
    this.elDetailPane.querySelector('#dc-kv-shader')!.innerHTML = `<code>${dc.shaderLabel}</code>`;
    this.elDetailPane.querySelector('#dc-kv-blend')!.textContent = dc.blendMode === 'max'
      ? 'max(src, dst)'
      : dc.blendMode === 'replace'
        ? 'replace (no blend)'
        : dc.blendMode === 'additive'
          ? 'additive (src*a + dst)'
          : 'alpha (src*a + dst*(1-a))';
    this.elDetailPane.querySelector('#dc-kv-format')!.textContent = `${dc.targetFormat} · triangle-list`;
    this.elDetailPane.querySelector('#dc-kv-tex')!.textContent =
      `${dc.textureName} (${dc.textureSize}) · Normal: ${dc.normalMapName}`;

    const canvas = this.elDetailPane.querySelector<HTMLCanvasElement>('#dc-tex-canvas')!;
    const ctx = canvas.getContext('2d')!;

    if (dc.isGpuTarget) {
      this.batcher.wantShadowReadback = true;
      this.elDetailPane.querySelector('#dc-tex-uvcount')!.textContent = 'GPU target (R=mask, G=height, B=AO)';
      const preview = this.batcher.shadowPreviewImageData;
      if (preview) {
        if (this.scratchCanvas.width !== preview.width || this.scratchCanvas.height !== preview.height) {
          this.scratchCanvas.width = preview.width;
          this.scratchCanvas.height = preview.height;
        }
        this.scratchCanvas.getContext('2d')!.putImageData(preview, 0, 0);
        const scale = Math.min(350 / preview.width, 142 / preview.height);
        const cw = Math.max(1, Math.round(preview.width * scale));
        const ch = Math.max(1, Math.round(preview.height * scale));
        if (canvas.width !== cw || canvas.height !== ch) {
          canvas.width = cw;
          canvas.height = ch;
        }
        ctx.imageSmoothingEnabled = true;
        ctx.clearRect(0, 0, cw, ch);
        ctx.drawImage(this.scratchCanvas, 0, 0, cw, ch);
      }
      return;
    }

    this.batcher.wantShadowReadback = false;
    this.elDetailPane.querySelector('#dc-tex-uvcount')!.textContent =
      `${dc.uvSamples.length}${dc.uvSamples.length >= 64 ? '+' : ''} UVs`;

    const img = this.getCachedImage(dc.textureUrl);
    if (img.complete && img.naturalWidth > 0) {
      const fit = Math.min(350 / img.naturalWidth, 142 / img.naturalHeight, 4);
      const scale = fit >= 1.5 ? Math.floor(fit) : fit;
      const cw = Math.max(1, Math.round(img.naturalWidth * scale));
      const ch = Math.max(1, Math.round(img.naturalHeight * scale));
      if (canvas.width !== cw || canvas.height !== ch) {
        canvas.width = cw;
        canvas.height = ch;
      }
      ctx.imageSmoothingEnabled = scale < 1;
      ctx.clearRect(0, 0, cw, ch);
      ctx.drawImage(img, 0, 0, cw, ch);

      ctx.strokeStyle = 'rgba(250, 204, 21, 0.85)';
      ctx.fillStyle = 'rgba(250, 204, 21, 0.12)';
      ctx.lineWidth = 1;
      for (const [u0, v0, u1, v1] of dc.uvSamples) {
        const rx = u0 * cw;
        const ry = v0 * ch;
        const rw = Math.max(2, (u1 - u0) * cw);
        const rh = Math.max(2, (v1 - v0) * ch);
        ctx.fillRect(rx, ry, rw, rh);
        ctx.strokeRect(rx + 0.5, ry + 0.5, Math.max(1, rw - 1), Math.max(1, rh - 1));
      }
    }
  }
}
