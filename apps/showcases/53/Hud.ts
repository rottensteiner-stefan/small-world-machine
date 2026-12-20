import { hudNote, hudSection, ShowcaseSettingsPanel } from "../shared/ShowcaseSettingsPanel.js";
import type { FrameTelemetrySource } from "../shared/ShowcaseSettingsPanel.js";

export type CameraPresetKey = "wide" | "hangar" | "crown" | "waterline" | "trench";
export type AtmosphereKey = "storm" | "twilight" | "redAlert";

export const CAMERA_PRESETS: readonly CameraPresetKey[] = [
  "wide",
  "hangar",
  "crown",
  "waterline",
  "trench",
];

export const ATMOSPHERE_KEYS: readonly AtmosphereKey[] = ["storm", "twilight", "redAlert"];

export interface OceanTuningState {
  waveScale: number;
  windSpeed: number;
  choppiness: number;
  caustics: number;
  foamCoverage: number;
}

export type OceanGeometryType = "radial" | "quadtree";

export interface FortressHudState {
  cameraPreset: CameraPresetKey;
  atmosphere: AtmosphereKey;
  reflection: boolean;
  bloom: boolean;
  fog: boolean;
  hbao: boolean;
  hiDpi: boolean;
  searchlights: boolean;
  ascii: boolean;
  oceanGeometry: OceanGeometryType;
  oceanParams: OceanTuningState;
}

export interface FortressHudActions {
  setCameraPreset(preset: CameraPresetKey): void;
  setAtmosphere(atmosphere: AtmosphereKey): void;
  toggleReflection(): void;
  toggleBloom(): void;
  toggleFog(): void;
  toggleHbao(): void;
  toggleHiDpi(): void;
  toggleSearchlights(): void;
  toggleAscii(): void;
  triggerLightning(): void;
  resetView(): void;
  setOceanGeometry(type: OceanGeometryType): void;
  setWaveScale(value: number): void;
  setWindSpeed(value: number): void;
  setChoppiness(value: number): void;
  setCaustics(value: number): void;
  setFoamCoverage(value: number): void;
}

const CAMERA_LABELS: Record<CameraPresetKey, string> = {
  wide: "Monumental",
  hangar: "Hangar Bay",
  crown: "Command Crown",
  waterline: "Waterline",
  trench: "Basalt Trench",
};

const ATMOSPHERE_LABELS: Record<AtmosphereKey, string> = {
  storm: "Wassermond Storm",
  twilight: "Deep Twilight",
  redAlert: "Red Alert",
};

interface OceanSliderSpec {
  readonly key: keyof OceanTuningState;
  readonly sliderId: string;
  readonly labelId: string;
  readonly apply: (actions: FortressHudActions, value: number) => void;
}

interface OceanSliderBinding {
  readonly key: keyof OceanTuningState;
  readonly slider: HTMLInputElement | null;
  readonly label: HTMLElement | null;
}

const OCEAN_SLIDER_SPECS: readonly OceanSliderSpec[] = [
  {
    key: "waveScale",
    sliderId: "slWaveScale",
    labelId: "valWaveScale",
    apply: (actions, value): void => actions.setWaveScale(value),
  },
  {
    key: "windSpeed",
    sliderId: "slWindSpeed",
    labelId: "valWindSpeed",
    apply: (actions, value): void => actions.setWindSpeed(value),
  },
  {
    key: "choppiness",
    sliderId: "slChoppiness",
    labelId: "valChoppiness",
    apply: (actions, value): void => actions.setChoppiness(value),
  },
  {
    key: "caustics",
    sliderId: "slCaustics",
    labelId: "valCaustics",
    apply: (actions, value): void => actions.setCaustics(value),
  },
  {
    key: "foamCoverage",
    sliderId: "slFoamCoverage",
    labelId: "valFoamCoverage",
    apply: (actions, value): void => actions.setFoamCoverage(value),
  },
];

/** Controls and telemetry drawer for Showcase 53 (Dark Fortress). */
export class Hud {
  private readonly _drawer: ShowcaseSettingsPanel;
  private readonly _readout: HTMLElement;
  private readonly _oceanSliders: readonly OceanSliderBinding[];
  private _hovering: boolean = false;

  constructor(
    engine: FrameTelemetrySource,
    private readonly _actions: FortressHudActions,
  ) {
    const camButtons = CAMERA_PRESETS.map(
      (key, idx) =>
        `<button id="btnCam_${key}" class="btn-preset" title="Key ${idx + 1}">${CAMERA_LABELS[key]}</button>`,
    ).join("");
    const atmoButtons = ATMOSPHERE_KEYS.map(
      (key) =>
        `<button id="btnAtmo_${key}" class="btn-preset" title="Key L cycles">${ATMOSPHERE_LABELS[key]}</button>`,
    ).join("");

    this._drawer = new ShowcaseSettingsPanel({
      id: "fortress-hud",
      title: "Dark Fortress",
      icon: "🏰",
      open: false,
      footerIcon: "⚙",
      buttonId: "fortressInspectorBtn",
      engine,
      body: `
        ${hudSection(
          "🎥 Camera Angle",
          "1–5 · R reset",
          `<div class="preset-group two-col">${camButtons}</div>`,
        )}
        ${hudSection(
          "🌩 Wassermond Atmosphere",
          "L cycles",
          `<div class="preset-group two-col">${atmoButtons}</div>
          <div class="preset-group two-col" style="margin-top:6px;">
            <button id="btnReflection" class="btn-preset" title="Planar sea reflection">Sea Reflection</button>
            <button id="btnBloom" class="btn-preset" title="HDR bloom on crimson visor & slits">HDR Bloom</button>
            <button id="btnFog" class="btn-preset" title="Volumetric / horizon storm mist">Storm Fog</button>
            <button id="btnSearchlights" class="btn-preset" title="Sweeping imperial spotlights">Searchlights</button>
            <button id="btnHbao" class="btn-preset" title="Screen-space HBAO (heavy GPU cost on laptops)">HBAO AO</button>
            <button id="btnHiDpi" class="btn-preset" title="Render at 1.5× Retina resolution">HiDPI 1.5×</button>
            <button id="btnLightning" class="btn-preset" title="Key F">⚡ Lightning (F)</button>
            <button id="btnResetView" class="btn-preset" title="Key R">Reset View</button>
            <button id="btnAscii" class="btn-preset" style="grid-column:span 2;" title="Key T">ASCII Mode (T)</button>
          </div>`,
        )}
        ${hudSection(
          "🌊 Ocean & Surf",
          "Live tuning",
          `<div class="preset-group two-col" style="margin-bottom:8px;">
            <button id="btnOceanGeom_radial" class="btn-preset" title="Concentric radial grid snapped to camera">Radial Polar Grid</button>
            <button id="btnOceanGeom_quadtree" class="btn-preset" title="CDLOD hierarchical quadtree ocean">CDLOD Quadtree</button>
          </div>
          <div class="settings-row">
            <label for="slWaveScale">Wave Scale</label>
            <input type="range" id="slWaveScale" min="0" max="2.2" step="0.05" value="1.05" />
            <span class="val-label" id="valWaveScale">1.05</span>
          </div>
          <div class="settings-row">
            <label for="slWindSpeed">Wind Speed</label>
            <input type="range" id="slWindSpeed" min="0.2" max="2.4" step="0.05" value="1.28" />
            <span class="val-label" id="valWindSpeed">1.28</span>
          </div>
          <div class="settings-row">
            <label for="slChoppiness">Choppiness</label>
            <input type="range" id="slChoppiness" min="0" max="2.0" step="0.05" value="1.15" />
            <span class="val-label" id="valChoppiness">1.15</span>
          </div>
          <div class="settings-row">
            <label for="slCaustics">Caustics</label>
            <input type="range" id="slCaustics" min="0" max="1.5" step="0.05" value="0.52" />
            <span class="val-label" id="valCaustics">0.52</span>
          </div>
          <div class="settings-row">
            <label for="slFoamCoverage">Foam Coverage</label>
            <input type="range" id="slFoamCoverage" min="0" max="1.0" step="0.02" value="0.36" />
            <span class="val-label" id="valFoamCoverage">0.36</span>
          </div>`,
        )}
        ${hudSection(
          "🕹 Flight Controls",
          "Click to look",
          `<div class="hud-note"><b>Click</b> canvas for mouse look (Esc releases) &bull; <b>WASD</b>/Arrows fly &bull; <b>Space/E</b> up &bull; <b>C/Q</b> down &bull; <b>Shift</b> boost &bull; <b>Wheel</b> speed &bull; <b>1–5</b> views &bull; <b>F</b> lightning &bull; <b>T</b> ASCII</div>`,
        )}
        ${hudNote('<div id="fortressReadout" style="opacity:0.85;">Loading Wassermond assets...</div>')}
      `,
    });

    this._readout = this._drawer.query<HTMLElement>("#fortressReadout")!;
    const d = this._drawer;
    d.root.addEventListener("pointerenter", (): void => {
      this._hovering = true;
    });
    d.root.addEventListener("pointerleave", (): void => {
      this._hovering = false;
    });

    for (const key of CAMERA_PRESETS) {
      d.query(`#btnCam_${key}`)?.addEventListener("click", (): void =>
        this._actions.setCameraPreset(key),
      );
    }
    for (const key of ATMOSPHERE_KEYS) {
      d.query(`#btnAtmo_${key}`)?.addEventListener("click", (): void =>
        this._actions.setAtmosphere(key),
      );
    }

    d.query("#btnReflection")?.addEventListener("click", (): void =>
      this._actions.toggleReflection(),
    );
    d.query("#btnBloom")?.addEventListener("click", (): void => this._actions.toggleBloom());
    d.query("#btnFog")?.addEventListener("click", (): void => this._actions.toggleFog());
    d.query("#btnHbao")?.addEventListener("click", (): void => this._actions.toggleHbao());
    d.query("#btnHiDpi")?.addEventListener("click", (): void => this._actions.toggleHiDpi());
    d.query("#btnSearchlights")?.addEventListener("click", (): void =>
      this._actions.toggleSearchlights(),
    );
    d.query("#btnAscii")?.addEventListener("click", (): void => this._actions.toggleAscii());
    d.query("#btnLightning")?.addEventListener("click", (): void =>
      this._actions.triggerLightning(),
    );
    d.query("#btnResetView")?.addEventListener("click", (): void => this._actions.resetView());
    d.query("#btnOceanGeom_radial")?.addEventListener("click", (): void =>
      this._actions.setOceanGeometry("radial"),
    );
    d.query("#btnOceanGeom_quadtree")?.addEventListener("click", (): void =>
      this._actions.setOceanGeometry("quadtree"),
    );

    this._oceanSliders = OCEAN_SLIDER_SPECS.map((spec): OceanSliderBinding => {
      const slider = d.query<HTMLInputElement>(`#${spec.sliderId}`);
      const label = d.query<HTMLElement>(`#${spec.labelId}`);
      slider?.addEventListener("input", (): void => {
        const value = Number(slider.value);
        if (label) {
          label.textContent = value.toFixed(2);
        }
        spec.apply(this._actions, value);
      });
      return { key: spec.key, slider, label };
    });
  }

  public isHovered(): boolean {
    return this._hovering && this._drawer.isOpen;
  }

  public handleKey(event: KeyboardEvent): boolean {
    return this._drawer.handleKey(event);
  }

  public sync(state: FortressHudState, statsText: string): void {
    const d = this._drawer;
    for (const key of CAMERA_PRESETS) {
      d.query(`#btnCam_${key}`)?.classList.toggle("active", state.cameraPreset === key);
    }
    for (const key of ATMOSPHERE_KEYS) {
      d.query(`#btnAtmo_${key}`)?.classList.toggle("active", state.atmosphere === key);
    }
    d.query("#btnReflection")?.classList.toggle("active", state.reflection);
    d.query("#btnBloom")?.classList.toggle("active", state.bloom);
    d.query("#btnFog")?.classList.toggle("active", state.fog);
    d.query("#btnHbao")?.classList.toggle("active", state.hbao);
    d.query("#btnHiDpi")?.classList.toggle("active", state.hiDpi);
    d.query("#btnSearchlights")?.classList.toggle("active", state.searchlights);
    d.query("#btnAscii")?.classList.toggle("active", state.ascii);
    d.query("#btnOceanGeom_radial")?.classList.toggle("active", state.oceanGeometry === "radial");
    d.query("#btnOceanGeom_quadtree")?.classList.toggle(
      "active",
      state.oceanGeometry === "quadtree",
    );

    for (const binding of this._oceanSliders) {
      const formatted = state.oceanParams[binding.key].toFixed(2);
      if (binding.label && binding.label.textContent !== formatted) {
        binding.label.textContent = formatted;
        if (binding.slider) {
          binding.slider.value = formatted;
        }
      }
    }

    if (this._readout.textContent !== statsText) {
      this._readout.textContent = statsText;
    }
  }

  public dispose(): void {
    this._drawer.dispose();
  }
}
