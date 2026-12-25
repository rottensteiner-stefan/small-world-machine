import {
  ShowcaseSettingsPanel,
  type FrameTelemetrySource,
  hudNote,
  hudSection,
  hudSlider,
  hudSwitch,
} from "../shared/ShowcaseSettingsPanel.js";
import { bindRange } from "../shared/hudBindings.js";

/** Curated liquid presets synchronized across the containment basin and overflow puddles. */
export type HideoutFluidId = "brine" | "oil" | "biolum" | "blood" | "acid";

export interface HideoutFluidChoice {
  readonly id: HideoutFluidId;
  readonly label: string;
}

export const HIDEOUT_FLUID_CHOICES: readonly HideoutFluidChoice[] = [
  { id: "brine", label: "Abyssal Brine" },
  { id: "oil", label: "Crude Bio-Oil" },
  { id: "biolum", label: "Bioluminescent" },
  { id: "blood", label: "Iron Rust / Blood" },
  { id: "acid", label: "Sulfuric Vent Acid" },
];

/** Complete UI-synchronized depth hideout state. */
export interface HideoutHudState {
  fluidId: HideoutFluidId;
  waveSpeed: number;
  causticStrength: number;
  dripIntensity: number;

  oceanLightColor: string;
  oceanLightIntensity: number;
  basinLightColor: string;
  basinLightIntensity: number;
  portLightColor: string;
  portLightIntensity: number;
  ambientColor: string;
  ambientIntensity: number;

  cratesEnabled: boolean;
  crateInterval: number;
  gearSpeedScale: number;
  ceilingDropsEnabled: boolean;
}

/** Callbacks invoked by the HUD when user changes controls. */
export interface HideoutHudActions {
  onFluidChange(fluidId: HideoutFluidId): void;
  onWaveSpeed(value: number): void;
  onCausticStrength(value: number): void;
  onDripIntensity(value: number): void;

  onOceanLightColor(hex: string): void;
  onOceanLightIntensity(value: number): void;
  onBasinLightColor(hex: string): void;
  onBasinLightIntensity(value: number): void;
  onPortLightColor(hex: string): void;
  onPortLightIntensity(value: number): void;
  onAmbientColor(hex: string): void;
  onAmbientIntensity(value: number): void;

  onCratesEnabled(enabled: boolean): void;
  onCrateInterval(value: number): void;
  onDropCrateNow(): void;
  onGearSpeedScale(value: number): void;
  onCeilingDropsEnabled(enabled: boolean): void;
  onResetAll(): void;
  onToggleOpen?(open: boolean): void;
}

const STYLE_ID = "hideoutHud12Style";
const HUD_STYLE = `
  #hideout-12-hud .hid-color-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 6px;
  }
  #hideout-12-hud .hid-color-row label {
    font-size: 11px;
    color: #cbd5e1;
    flex: 1;
  }
  #hideout-12-hud .hid-color-val {
    font-family: var(--font-mono, "JetBrains Mono", monospace);
    font-size: 10px;
    color: #94a3b8;
    min-width: 56px;
    text-align: right;
  }
  #hideout-12-hud input[type="color"] {
    width: 32px;
    height: 20px;
    border: 1px solid rgba(148, 163, 184, 0.35);
    border-radius: 4px;
    padding: 0;
    background: transparent;
    cursor: pointer;
  }
  #hideout-12-hud .hid-actions {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 6px;
    margin-top: 8px;
  }
`;

/** Constructor options for Showcase 12 HUD. */
export interface HideoutHudOptions {
  initialState: HideoutHudState;
  actions: HideoutHudActions;
  engine?: FrameTelemetrySource;
}

/**
 * Depth & Fluid Inspector drawer for Showcase 12 (Underwater Hideout).
 */
export class Hud {
  private readonly _drawer: ShowcaseSettingsPanel;
  private readonly _style: HTMLStyleElement;
  private readonly _fluidSelect: HTMLSelectElement;

  constructor(options: HideoutHudOptions) {
    const { initialState, actions, engine } = options;
    document.getElementById(STYLE_ID)?.remove();
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = HUD_STYLE;
    document.head.appendChild(style);
    this._style = style;

    const fluidOptions = HIDEOUT_FLUID_CHOICES.map(
      (f) => `<option value="${f.id}">${f.label}</option>`,
    ).join("");

    const colorRow = (id: string, label: string): string => `
      <div class="hid-color-row">
        <label for="${id}">${label}</label>
        <span id="${id}_val" class="hid-color-val"></span>
        <input id="${id}" type="color" />
      </div>`;

    this._drawer = new ShowcaseSettingsPanel({
      id: "hideout-12-hud",
      title: "Depth Hideout Lab",
      icon: "🌊",
      open: false,
      footerIcon: "⚙",
      buttonId: "hideoutInspectorBtn",
      shieldKeys: true,
      engine,
      onToggle: actions.onToggleOpen,
      body: [
        hudSection(
          "🧪 Liquid & Puddles",
          "Basin + Overflow",
          `
          <div class="settings-row">
            <label for="st12SelFluid">Fluid Type</label>
            <select id="st12SelFluid">${fluidOptions}</select>
          </div>
          ${hudSlider("st12SlWaveSpeed", "Wave Speed", 0, 2.0, 0.05)}
          ${hudSlider("st12SlCaustics", "Caustic Glow", 0, 2.0, 0.05)}
          ${hudSlider("st12SlDrips", "Puddle Drip Ripples", 0, 1.0, 0.05)}
        `,
        ),
        hudSection(
          "💡 Abyssal Lighting",
          "Colors & Output",
          `
          ${colorRow("st12ColBasin", "Basin Overhead Color")}
          ${hudSlider("st12SlBasinInt", "Basin Overhead Power", 0, 14, 0.2)}
          ${colorRow("st12ColOcean", "Ocean Key Color")}
          ${hudSlider("st12SlOceanInt", "Ocean Key Power", 0, 4, 0.05)}
          ${colorRow("st12ColPort", "Porthole / Lamp Color")}
          ${hudSlider("st12SlPortInt", "Porthole Base Power", 0, 25, 0.5)}
          ${colorRow("st12ColAmb", "Ambient Fill Color")}
          ${hudSlider("st12SlAmbInt", "Ambient Fill Power", 0, 3, 0.05)}
        `,
        ),
        hudSection(
          "⚙️ Hideout Mechanics",
          "Depths & Machinery",
          `
          ${hudSwitch("st12SwCrates", "Teleporting Crates")}
          ${hudSlider("st12SlCrateInt", "Crate Interval", 1.5, 10.0, 0.25)}
          ${hudSlider("st12SlGearSpeed", "Steampunk Gears", -2.0, 2.0, 0.1)}
          ${hudSwitch("st12SwDrops", "Ceiling Water Drops")}
          <div class="hid-actions">
            <button id="st12BtnDrop" class="btn-preset">📦 Drop Crate Now</button>
            <button id="st12BtnReset" class="btn-preset">↺ Reset View & All</button>
          </div>
        `,
        ),
        hudNote(
          "Click canvas for mouse-look (<kbd>WASD</kbd> move, <kbd>Q/E</kbd> rise/dive). Press <kbd>I</kbd> or <kbd>H</kbd> to toggle panel.",
        ),
      ].join(""),
    });

    this._fluidSelect = this._drawer.query<HTMLSelectElement>("#st12SelFluid")!;
    this._fluidSelect.addEventListener("change", () =>
      actions.onFluidChange(this._fluidSelect.value as HideoutFluidId),
    );

    const range = (id: string, fmt: (v: number) => string, fn: (v: number) => void): void => {
      bindRange(
        this._drawer.query<HTMLInputElement>(`#${id}`),
        this._drawer.query<HTMLElement>(`#${id}_val`),
        fmt,
        fn,
      );
    };
    range("st12SlWaveSpeed", (v) => `${v.toFixed(2)}×`, actions.onWaveSpeed);
    range("st12SlCaustics", (v) => v.toFixed(2), actions.onCausticStrength);
    range("st12SlDrips", (v) => v.toFixed(2), actions.onDripIntensity);
    range("st12SlBasinInt", (v) => v.toFixed(1), actions.onBasinLightIntensity);
    range("st12SlOceanInt", (v) => v.toFixed(2), actions.onOceanLightIntensity);
    range("st12SlPortInt", (v) => v.toFixed(1), actions.onPortLightIntensity);
    range("st12SlAmbInt", (v) => v.toFixed(2), actions.onAmbientIntensity);
    range("st12SlCrateInt", (v) => `${v.toFixed(2)} s`, actions.onCrateInterval);
    range("st12SlGearSpeed", (v) => `${v.toFixed(1)}×`, actions.onGearSpeedScale);

    const bindColor = (id: string, fn: (hex: string) => void): void => {
      const input = this._drawer.query<HTMLInputElement>(`#${id}`);
      const label = this._drawer.query<HTMLElement>(`#${id}_val`);
      input?.addEventListener("input", () => {
        if (label) label.textContent = input.value.toUpperCase();
        fn(input.value);
      });
    };
    bindColor("st12ColBasin", actions.onBasinLightColor);
    bindColor("st12ColOcean", actions.onOceanLightColor);
    bindColor("st12ColPort", actions.onPortLightColor);
    bindColor("st12ColAmb", actions.onAmbientColor);

    const bindCheck = (id: string, fn: (checked: boolean) => void): void => {
      const input = this._drawer.query<HTMLInputElement>(`#${id}`);
      input?.addEventListener("change", () => fn(input.checked));
    };
    bindCheck("st12SwCrates", actions.onCratesEnabled);
    bindCheck("st12SwDrops", actions.onCeilingDropsEnabled);

    this._drawer.query("#st12BtnDrop")?.addEventListener("click", () => actions.onDropCrateNow());
    this._drawer.query("#st12BtnReset")?.addEventListener("click", () => actions.onResetAll());

    this.sync(initialState);
  }

  /** Updates all HUD controls to mirror current scene values. */
  public sync(state: HideoutHudState): void {
    this._fluidSelect.value = state.fluidId;
    this._setSlider("st12SlWaveSpeed", state.waveSpeed, `${state.waveSpeed.toFixed(2)}×`);
    this._setSlider("st12SlCaustics", state.causticStrength, state.causticStrength.toFixed(2));
    this._setSlider("st12SlDrips", state.dripIntensity, state.dripIntensity.toFixed(2));

    this._setColor("st12ColBasin", state.basinLightColor);
    this._setSlider(
      "st12SlBasinInt",
      state.basinLightIntensity,
      state.basinLightIntensity.toFixed(1),
    );
    this._setColor("st12ColOcean", state.oceanLightColor);
    this._setSlider(
      "st12SlOceanInt",
      state.oceanLightIntensity,
      state.oceanLightIntensity.toFixed(2),
    );
    this._setColor("st12ColPort", state.portLightColor);
    this._setSlider("st12SlPortInt", state.portLightIntensity, state.portLightIntensity.toFixed(1));
    this._setColor("st12ColAmb", state.ambientColor);
    this._setSlider("st12SlAmbInt", state.ambientIntensity, state.ambientIntensity.toFixed(2));

    this._setCheck("st12SwCrates", state.cratesEnabled);
    this._setSlider("st12SlCrateInt", state.crateInterval, `${state.crateInterval.toFixed(2)} s`);
    this._setSlider("st12SlGearSpeed", state.gearSpeedScale, `${state.gearSpeedScale.toFixed(1)}×`);
    this._setCheck("st12SwDrops", state.ceilingDropsEnabled);
  }

  /** Consumes I / H drawer toggle shortcuts. */
  public handleKey(event: KeyboardEvent): boolean {
    return this._drawer.handleKey(event);
  }

  public dispose(): void {
    this._drawer.dispose();
    this._style.remove();
  }

  private _setSlider(id: string, value: number, text: string): void {
    const input = this._drawer.query<HTMLInputElement>(`#${id}`);
    const label = this._drawer.query<HTMLElement>(`#${id}_val`);
    if (input) input.value = String(value);
    if (label) label.textContent = text;
  }

  private _setColor(id: string, hex: string): void {
    const input = this._drawer.query<HTMLInputElement>(`#${id}`);
    const label = this._drawer.query<HTMLElement>(`#${id}_val`);
    if (input) input.value = hex;
    if (label) label.textContent = hex.toUpperCase();
  }

  private _setCheck(id: string, checked: boolean): void {
    const input = this._drawer.query<HTMLInputElement>(`#${id}`);
    if (input) input.checked = checked;
  }
}
