// In-game Debug Suite (__DEBUG__ builds only — completely stripped from production builds).

import { collisionHudText } from './collisionDebug';
import type { Camera2D } from './camera';
import { LEVEL_LIST, type LevelId, type PlacedProp, type VillageLevel } from './level';
import {
  cloneLightingSettings,
  deleteCustomLightingPreset,
  loadLightingPresets,
  saveCustomLightingPreset,
  type LightingPreset,
} from './lightingPresets';
import type { DrawCallRecord, FrameStats, SpriteBatcher } from './spriteBatcher';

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

type PanelTab = 'lighting' | 'scene' | 'inspector' | 'shader';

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

export class DebugPanel {
  paused = false;
  orbitSun = false;

  private readonly root: HTMLElement;
  private activeTab: PanelTab = 'lighting';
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
  private elPresetDelBtn!: HTMLButtonElement;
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
  private draggedProp: PlacedProp | null = null;
  private dragOffsetX = 0;
  private dragOffsetY = 0;
  /** Mouse position in world px while over the game canvas (null when outside), for the collision debug HUD. */
  private mouseWorld: { x: number; y: number } | null = null;

  constructor(
    private readonly batcher: SpriteBatcher,
    private readonly camera: Camera2D,
    private readonly level: VillageLevel,
    private readonly signal?: AbortSignal,
  ) {
    this.root = document.querySelector<HTMLElement>('#debug-root')!;
    this.buildUi();
    this.loadPipelineIntoEditor(this.elPipelineSelect.value);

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

  get isOpen(): boolean {
    return !this.collapsed;
  }

  private toggleCollapse(): void {
    this.collapsed = !this.collapsed;
    this.root.classList.toggle('collapsed', this.collapsed);
    if (this.collapsed) {
      this.isMiddlePanning = false;
      document.querySelector<HTMLCanvasElement>('#game')!.style.cursor = '';
      this.setFollowPlayer(true);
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

  private setFollowPlayer(follow: boolean): void {
    this.camera.followPlayer = follow;
    if (this.elFollowChk) this.elFollowChk.checked = follow;
  }

  private switchTab(tab: PanelTab): void {
    this.activeTab = tab;
    this.root.querySelectorAll<HTMLButtonElement>('.dbg-tab').forEach((b) => {
      b.classList.toggle('active', b.dataset.tab === tab);
    });
    this.root.querySelector('#tab-lighting')!.classList.toggle('hidden', tab !== 'lighting');
    this.root.querySelector('#tab-scene')!.classList.toggle('hidden', tab !== 'scene');
    this.root.querySelector('#tab-inspector')!.classList.toggle('hidden', tab !== 'inspector');
    this.root.querySelector('#tab-shader')!.classList.toggle('hidden', tab !== 'shader');
    if (tab !== 'inspector') {
      this.batcher.wantShadowReadback = false;
    }
  }

  private buildUi(): void {
    const lt = this.batcher.lighting;
    const ff = this.level.fireflyLights;
    this.root.innerHTML = `
      <div class="dbg-header">
        <div class="dbg-title">
          <span>Inspector</span>
          <span class="dbg-hint">F1</span>
        </div>
        <div class="dbg-header-actions">
          <select id="dbg-level" title="Select level" style="padding:2px 5px;font-size:11px;">
            ${LEVEL_LIST.map((lv) => `<option value="${lv.id}"${lv.id === this.level.currentLevelId ? ' selected' : ''}>${lv.name}</option>`).join('')}
          </select>
          <a class="dbg-link" href="/entities.html">Entities</a>
          <a class="dbg-link" href="/catalog.html">Catalog</a>
          <button id="dbg-collapse" class="dbg-btn mini" title="Collapse (F1)">&ndash;</button>
        </div>
      </div>

      <div class="dbg-metrics">
        <div class="metric"><span class="m-lbl">FPS / CPU</span><span id="m-fps" class="m-val">--</span></div>
        <div class="metric"><span class="m-lbl">Sprites</span><span id="m-sprites" class="m-val">--</span></div>
        <div class="metric"><span class="m-lbl">Draws</span><span id="m-draws" class="m-val">--</span></div>
        <div class="metric"><span class="m-lbl">Swaps</span><span id="m-swaps" class="m-val">--</span></div>
        <div class="metric"><span class="m-lbl">Buffer</span><span id="m-vram" class="m-val">--</span></div>
      </div>

      <div class="dbg-body">
        <div class="dbg-tabs">
          <button data-tab="lighting" class="dbg-tab active">Lighting</button>
          <button data-tab="scene" class="dbg-tab">Scene</button>
          <button data-tab="inspector" class="dbg-tab">Draw Calls</button>
          <button data-tab="shader" class="dbg-tab">WGSL</button>
        </div>

        <!-- TAB 1: LIGHTING (Scene Ambient + Per-Light Direct/Shadow + AO) -->
        <section id="tab-lighting" class="dbg-pane">
          <div class="dbg-sec">
            <div class="sec-title">
              <span>Scene Lighting</span>
              <label class="chk-row" style="text-transform:none;letter-spacing:0;font-weight:400;">
                <input id="lt-enabled" type="checkbox" ${lt.enabled ? 'checked' : ''} />
                <span>Enabled</span>
              </label>
            </div>

            <div class="row-between">
              <span class="muted" style="min-width:52px;">Preset</span>
              <select id="lt-preset" style="flex:1;"></select>
              <button id="lt-preset-save" class="dbg-btn mini" title="Save current lighting as a preset">Save</button>
              <button id="lt-preset-del" class="dbg-btn mini" title="Delete selected custom preset" disabled>Del</button>
            </div>

            <div class="slider-row">
              <span class="s-lbl" title="Scene-wide ambient light — affects everything">Ambient</span>
              <input id="lt-ambient" type="color" value="${rgbToHex(lt.ambientColor)}" />
              <input id="lt-amb-int" type="range" min="0" max="1.5" step="0.02" value="${lt.ambientIntensity}" />
              <span id="lt-amb-int-val" class="mono" style="min-width:34px;text-align:right;">${lt.ambientIntensity.toFixed(2)}</span>
            </div>

            <div class="slider-row">
              <span class="s-lbl">Contact AO</span>
              <input id="sh-boost" type="range" min="0" max="1" step="0.02" value="${lt.contactBoost}" />
              <span id="sh-boost-val" class="mono" style="min-width:38px;text-align:right;">${Math.round(lt.contactBoost * 100)}%</span>
            </div>
          </div>

          <div class="dbg-sec">
            <div class="sec-title"><span>Light #1</span></div>

            <div class="slider-row">
              <span class="s-lbl" title="Direct light color — affects lit areas only">Direct</span>
              <input id="lt-color" type="color" value="${rgbToHex(lt.lightColor)}" />
              <input id="lt-intensity" type="range" min="0" max="2" step="0.02" value="${lt.lightIntensity}" />
              <span id="lt-intensity-val" class="mono" style="min-width:34px;text-align:right;">${lt.lightIntensity.toFixed(2)}</span>
            </div>

            <div class="slider-row">
              <span class="s-lbl" title="Shadow color — affects shadowed areas only">Shadow</span>
              <input id="lt-shadow-color" type="color" value="${rgbToHex(lt.shadowColor)}" />
              <input id="lt-shadow-int" type="range" min="0" max="2" step="0.02" value="${lt.shadowIntensity}" />
              <span id="lt-shadow-int-val" class="mono" style="min-width:34px;text-align:right;">${lt.shadowIntensity.toFixed(2)}</span>
            </div>

            <div class="row-between">
              <span class="muted">Mode</span>
              <select id="sh-mode">
                <option value="directional" selected>Directional Sun</option>
                <option value="point">Point Light (Mouse)</option>
              </select>
            </div>

            <div id="sh-dir-controls" style="display:flex;flex-direction:column;gap:5px;">
              <div class="slider-row">
                <span class="s-lbl">Cast angle</span>
                <input id="sh-angle" type="range" min="0" max="360" step="1" value="${lt.sunAngleDeg}" />
                <span id="sh-angle-val" class="mono" style="min-width:38px;text-align:right;">${lt.sunAngleDeg}&deg;</span>
              </div>
              <div class="slider-row">
                <span class="s-lbl">Length</span>
                <input id="sh-len" type="range" min="0.1" max="1.6" step="0.05" value="${lt.sunLength}" />
                <span id="sh-len-val" class="mono" style="min-width:38px;text-align:right;">${lt.sunLength.toFixed(2)}</span>
              </div>
              <label class="chk-row"><input id="sh-orbit" type="checkbox" /><span>Orbit sun automatically</span></label>
            </div>

            <div id="sh-point-controls" style="display:none;flex-direction:column;gap:5px;">
              <div class="slider-row">
                <span class="s-lbl">Light Z</span>
                <input id="sh-height" type="range" min="35" max="220" step="5" value="${lt.pointLightHeight}" />
                <span id="sh-height-val" class="mono" style="min-width:38px;text-align:right;">${lt.pointLightHeight}px</span>
              </div>
            </div>

            <div class="slider-row">
              <span class="s-lbl">Volume depth</span>
              <input id="sh-depth" type="range" min="0" max="1.6" step="0.05" value="${lt.volumeDepthScale}" />
              <span id="sh-depth-val" class="mono" style="min-width:38px;text-align:right;">${lt.volumeDepthScale.toFixed(2)}&times;</span>
            </div>

            <div class="slider-row">
              <span class="s-lbl">Blur radius</span>
              <input id="sh-blur" type="range" min="0" max="7" step="0.25" value="${lt.blurRadius}" />
              <span id="sh-blur-val" class="mono" style="min-width:38px;text-align:right;">${lt.blurRadius.toFixed(2)}px</span>
            </div>

            <div class="slider-row">
              <span class="s-lbl">Contact sharp</span>
              <input id="sh-contact" type="range" min="0" max="1" step="0.05" value="${lt.contactHardening}" />
              <span id="sh-contact-val" class="mono" style="min-width:38px;text-align:right;">${Math.round(lt.contactHardening * 100)}%</span>
            </div>

            <label class="chk-row"><input id="sh-quant" type="checkbox" /><span>Pixel-grid quantized penumbra</span></label>
            <label class="chk-row"><input id="sh-raw" type="checkbox" /><span>Show raw shadow buffer (R/G/B)</span></label>
          </div>

          <div class="dbg-sec">
            <div class="sec-title">
              <span>Firefly Lights (N)</span>
              <div class="btn-row" style="text-transform:none;letter-spacing:0;font-weight:400;gap:8px;">
                <label class="chk-row"><input id="ff-enabled" type="checkbox" ${this.level.showFireflies ? 'checked' : ''} /><span>On</span></label>
                <label class="chk-row"><input id="ff-shadows" type="checkbox" ${ff.castShadows ? 'checked' : ''} /><span>Shadows</span></label>
              </div>
            </div>

            <div class="slider-row">
              <span class="s-lbl">Intensity</span>
              <input id="ff-int" type="range" min="0" max="3" step="0.05" value="${ff.intensity}" />
              <span id="ff-int-val" class="mono" style="min-width:38px;text-align:right;">${ff.intensity.toFixed(2)}</span>
            </div>

            <div class="slider-row">
              <span class="s-lbl" title="Shadow tint cast by firefly lights">Shadow</span>
              <input id="ff-shad-col" type="color" value="${rgbToHex(ff.shadowColor)}" />
              <input id="ff-shad-int" type="range" min="0" max="1.5" step="0.02" value="${ff.shadowIntensity}" />
              <span id="ff-shad-int-val" class="mono" style="min-width:34px;text-align:right;">${ff.shadowIntensity.toFixed(2)}</span>
            </div>

            <div class="slider-row">
              <span class="s-lbl">Radius</span>
              <input id="ff-radius" type="range" min="16" max="140" step="2" value="${ff.radius}" />
              <span id="ff-radius-val" class="mono" style="min-width:38px;text-align:right;">${ff.radius}px</span>
            </div>

            <div class="slider-row">
              <span class="s-lbl">Avg Z</span>
              <input id="ff-z" type="range" min="8" max="120" step="2" value="${ff.avgZ}" />
              <span id="ff-z-val" class="mono" style="min-width:38px;text-align:right;">${ff.avgZ}px</span>
            </div>

            <div class="slider-row">
              <span class="s-lbl">Z osc</span>
              <input id="ff-zamp" type="range" min="0" max="40" step="1" value="${ff.zAmp}" />
              <span id="ff-zamp-val" class="mono" style="min-width:38px;text-align:right;">&plusmn;${ff.zAmp}px</span>
            </div>

            <div class="slider-row">
              <span class="s-lbl">Speed</span>
              <input id="ff-speed" type="range" min="0" max="3" step="0.05" value="${ff.speedScale}" />
              <span id="ff-speed-val" class="mono" style="min-width:38px;text-align:right;">${ff.speedScale.toFixed(2)}&times;</span>
            </div>

            <div class="slider-row">
              <span class="s-lbl">Wind dir</span>
              <input id="ff-wind" type="range" min="0" max="360" step="1" value="${ff.windAngleDeg}" />
              <span id="ff-wind-val" class="mono" style="min-width:38px;text-align:right;">${ff.windAngleDeg}&deg;</span>
            </div>
          </div>

          <div class="dbg-sec">
            <div class="sec-title"><span>Normal Map &amp; Sprite AO</span></div>
            <div class="slider-row">
              <span class="s-lbl" title="Normal map relief strength (0 = flat)">Normal str</span>
              <input id="lt-norm-str" type="range" min="0" max="2.5" step="0.05" value="${lt.normalStrength}" />
              <span id="lt-norm-str-val" class="mono" style="min-width:38px;text-align:right;">${lt.normalStrength.toFixed(2)}&times;</span>
            </div>
            <div class="slider-row">
              <span class="s-lbl">Sprite AO</span>
              <input id="sh-sao" type="range" min="0" max="1" step="0.05" value="${lt.spriteAoStrength}" />
              <span id="sh-sao-val" class="mono" style="min-width:38px;text-align:right;">${Math.round(lt.spriteAoStrength * 100)}%</span>
            </div>
            <div class="slider-row">
              <span class="s-lbl">AO height</span>
              <input id="sh-sao-h" type="range" min="2" max="40" step="1" value="${lt.spriteAoHeight}" />
              <span id="sh-sao-h-val" class="mono" style="min-width:38px;text-align:right;">${lt.spriteAoHeight}px</span>
            </div>
            <label class="chk-row"><input id="lt-norm-flipy" type="checkbox" ${lt.flipNormalY ? 'checked' : ''} /><span>Flip normal Y (DirectX)</span></label>
            <label class="chk-row"><input id="lt-norm-vis" type="checkbox" ${lt.showNormals ? 'checked' : ''} /><span>Show normal map buffer</span></label>
          </div>
        </section>

        <!-- TAB 2: SCENE & BATCHER -->
        <section id="tab-scene" class="dbg-pane hidden">
          <div class="dbg-sec">
            <div class="sec-title"><span>Camera &amp; Scene</span></div>
            <div class="slider-row">
              <span class="s-lbl">Zoom</span>
              <input id="opt-zoom" type="range" min="1" max="6" step="0.5" value="${this.camera.zoom}" />
              <span id="opt-zoom-val" class="mono" style="min-width:38px;text-align:right;">${this.camera.zoom}&times;</span>
            </div>
            <label class="chk-row"><input id="opt-follow" type="checkbox" checked /><span>Follow player (MMB pans, C locks)</span></label>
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
            <label class="chk-row"><input id="opt-fireflies" type="checkbox" ${this.level.showFireflies ? 'checked' : ''} /><span>Additive fireflies pass</span></label>
            <label class="chk-row"><input id="opt-pause" type="checkbox" /><span>Pause simulation</span></label>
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

        <!-- TAB 3: DRAW CALL INSPECTOR -->
        <section id="tab-inspector" class="dbg-pane hidden">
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
    this.elPresetDelBtn = this.root.querySelector('#lt-preset-del')!;

    this.lightingPresets = loadLightingPresets();
    this.rebuildPresetOptions('default');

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

  private rebuildPresetOptions(selectedId: string): void {
    this.elPresetSelect.innerHTML = '';
    for (const p of this.lightingPresets) {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = p.builtIn ? p.name : `${p.name} *`;
      this.elPresetSelect.appendChild(opt);
    }
    this.elPresetSelect.value = selectedId;
    const active = this.lightingPresets.find((p) => p.id === selectedId);
    this.elPresetDelBtn.disabled = !active || !!active.builtIn;
  }

  private applyLightingPreset(id: string): void {
    const preset = this.lightingPresets.find((p) => p.id === id);
    if (!preset) return;
    Object.assign(this.batcher.lighting, cloneLightingSettings(preset.settings));
    this.elPresetDelBtn.disabled = !!preset.builtIn;
    this.syncLightingUiFromSettings();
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

    const levelSelect = this.root.querySelector<HTMLSelectElement>('#dbg-level')!;
    levelSelect.addEventListener('change', () => {
      this.level.setLevel(levelSelect.value as LevelId);
      this.camera.snapImmediate(this.level.player.x, this.level.player.y - 6);
      this.batcher.lighting.pointLightX = this.level.worldWidth * 0.5;
      this.batcher.lighting.pointLightY = this.level.worldHeight * 0.5;
    });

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

    // Lighting controls
    const lt = this.batcher.lighting;
    const dirControls = this.root.querySelector<HTMLElement>('#sh-dir-controls')!;
    const ptControls = this.root.querySelector<HTMLElement>('#sh-point-controls')!;
    const modeSelect = this.root.querySelector<HTMLSelectElement>('#sh-mode')!;

    this.elPresetSelect.addEventListener('change', () => {
      this.applyLightingPreset(this.elPresetSelect.value);
    });

    this.root.querySelector<HTMLButtonElement>('#lt-preset-save')!.addEventListener('click', () => {
      const current = this.lightingPresets.find((p) => p.id === this.elPresetSelect.value);
      const suggested = current && !current.builtIn ? current.name : 'Custom Preset';
      const name = window.prompt('Preset name:', suggested);
      if (!name || !name.trim()) return;
      const res = saveCustomLightingPreset(name, this.batcher.lighting);
      this.lightingPresets = res.presets;
      this.rebuildPresetOptions(res.savedId);
    });

    this.elPresetDelBtn.addEventListener('click', () => {
      const id = this.elPresetSelect.value;
      const current = this.lightingPresets.find((p) => p.id === id);
      if (!current || current.builtIn) return;
      this.lightingPresets = deleteCustomLightingPreset(id);
      this.rebuildPresetOptions('default');
      this.applyLightingPreset('default');
    });

    bindChk('#lt-enabled', (v) => { lt.enabled = v; });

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
    bindChk('#lt-norm-vis', (v) => { lt.showNormals = v; });
    bindRange('#sh-sao', '#sh-sao-val', (n) => `${Math.round(n * 100)}%`, (n) => { lt.spriteAoStrength = n; });
    bindRange('#sh-sao-h', '#sh-sao-h-val', (n) => `${n}px`, (n) => { lt.spriteAoHeight = n; });
    bindChk('#sh-quant', (v) => { lt.pixelQuantize = v; });
    bindChk('#sh-raw', (v) => { lt.showRawMask = v; });

    // Firefly multi-light controls
    const ff = this.level.fireflyLights;
    const elFfEnabled = this.root.querySelector<HTMLInputElement>('#ff-enabled')!;
    const elOptFireflies = this.root.querySelector<HTMLInputElement>('#opt-fireflies')!;
    elFfEnabled.addEventListener('change', () => {
      this.level.showFireflies = elFfEnabled.checked;
      elOptFireflies.checked = elFfEnabled.checked;
    });
    bindChk('#ff-shadows', (v) => { ff.castShadows = v; });
    bindRange('#ff-int', '#ff-int-val', (n) => n.toFixed(2), (n) => { ff.intensity = n; });
    const elFfShadCol = this.root.querySelector<HTMLInputElement>('#ff-shad-col')!;
    elFfShadCol.addEventListener('input', () => { ff.shadowColor = hexToRgb(elFfShadCol.value); });
    bindRange('#ff-shad-int', '#ff-shad-int-val', (n) => n.toFixed(2), (n) => { ff.shadowIntensity = n; });
    bindRange('#ff-radius', '#ff-radius-val', (n) => `${n}px`, (n) => { ff.radius = n; });
    bindRange('#ff-z', '#ff-z-val', (n) => `${n}px`, (n) => { ff.avgZ = n; });
    bindRange('#ff-zamp', '#ff-zamp-val', (n) => `±${n}px`, (n) => { ff.zAmp = n; });
    bindRange('#ff-speed', '#ff-speed-val', (n) => `${n.toFixed(2)}×`, (n) => { ff.speedScale = n; });
    bindRange('#ff-wind', '#ff-wind-val', (n) => `${Math.round(n)}°`, (n) => { ff.windAngleDeg = n; });

    // Scene & Camera controls
    const zoomEl = this.root.querySelector<HTMLInputElement>('#opt-zoom')!;
    const zoomVal = this.root.querySelector<HTMLElement>('#opt-zoom-val')!;
    zoomEl.addEventListener('input', () => {
      this.camera.zoom = Number(zoomEl.value);
      zoomVal.textContent = `${this.camera.zoom}×`;
    });

    const gameCanvas = document.querySelector<HTMLCanvasElement>('#game')!;
    const sig = this.signal;
    window.addEventListener('wheel', (e) => {
      if (e.target !== gameCanvas) return;
      const next = Math.max(1, Math.min(6, this.camera.zoom + (e.deltaY < 0 ? 0.5 : -0.5)));
      this.camera.zoom = next;
      zoomEl.value = String(next);
      zoomVal.textContent = `${next}×`;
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
      if (e.button === 0) {
        const w = clientToWorld(e.clientX, e.clientY);
        const hit = this.level.pickPropAt(w.x, w.y);
        if (hit) {
          e.preventDefault();
          this.draggedProp = hit;
          this.dragOffsetX = hit.x - w.x;
          this.dragOffsetY = hit.y - w.y;
          gameCanvas.style.cursor = 'grabbing';
        }
      }
    }, { signal: sig });

    gameCanvas.addEventListener('auxclick', (e) => {
      if (e.button === 1 && this.isOpen) e.preventDefault();
    }, { signal: sig });

    window.addEventListener('mousemove', (e) => {
      this.mouseWorld = e.target === gameCanvas ? clientToWorld(e.clientX, e.clientY) : null;
      if (lt.mode === 'point' && e.target === gameCanvas) {
        const w = clientToWorld(e.clientX, e.clientY);
        lt.pointLightX = w.x;
        lt.pointLightY = w.y;
      }

      if (this.draggedProp) {
        if ((e.buttons & 1) === 0) {
          this.draggedProp = null;
          gameCanvas.style.cursor = '';
          return;
        }
        const w = clientToWorld(e.clientX, e.clientY);
        let nx = w.x + this.dragOffsetX;
        let ny = w.y + this.dragOffsetY;
        if (e.shiftKey) {
          nx = Math.round(nx / 8) * 8;
          ny = Math.round(ny / 8) * 8;
        }
        this.draggedProp.x = nx;
        this.draggedProp.y = ny;
        this.level.rebuildCollisionGrid();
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
      if (e.button === 0 && this.draggedProp) {
        this.draggedProp = null;
        gameCanvas.style.cursor = '';
      }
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
      }
    }, { signal: sig });

    bindChk('#opt-follow', (v) => this.setFollowPlayer(v));
    bindChk('#opt-snap', (v) => { this.camera.pixelSnap = v; });
    bindChk('#opt-ysort', (v) => { this.level.enableYSort = v; });
    bindChk('#opt-collisions', (v) => { this.level.collisionsEnabled = v; });
    bindChk('#opt-colliders', (v) => { this.level.showColliders = v; });
    this.root.querySelector('#opt-rebuild-grid')!.addEventListener('click', () => this.level.rebuildCollisionGrid());
    bindChk('#opt-bounds', (v) => { this.batcher.showQuadBounds = v; });
    bindChk('#opt-fireflies', (v) => {
      this.level.showFireflies = v;
      elFfEnabled.checked = v;
    });
    bindChk('#opt-pause', (v) => { this.paused = v; });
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
    if (this.orbitSun && !this.paused && this.batcher.lighting.mode === 'directional') {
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
