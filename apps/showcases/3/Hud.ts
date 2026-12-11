import { ShowcaseSettingsPanel, isTypingTarget } from "../shared/ShowcaseSettingsPanel.js";

/** One selectable color column in colormap.webp (512x512 with 8 columns of 64px width). */
export interface ColorPalette {
  readonly index: number;
  readonly name: string;
  readonly hex: string;
}

export const COLOR_PALETTES: readonly ColorPalette[] = [
  { index: 0, name: "Emerald", hex: "#43ad7d" },
  { index: 1, name: "Yellow", hex: "#ffba4e" },
  { index: 2, name: "Orange", hex: "#ff8d44" },
  { index: 3, name: "Racing Red", hex: "#eb6246" },
  { index: 4, name: "Cobalt", hex: "#617dcf" },
  { index: 5, name: "Sky Blue", hex: "#a8c9f1" },
  { index: 6, name: "Purple", hex: "#8a5fd5" },
  { index: 7, name: "Sand", hex: "#f9d9b4" },
];

/** State model for the vehicle inspector HUD. */
export interface HudState {
  colorIndex: number;
  scale: number;
  autoRotate: boolean;
  rotateSpeed: number;
}

/** Actions triggered by HUD controls. */
export interface HudActions {
  setColorIndex(index: number): void;
  setScale(scale: number): void;
  setAutoRotate(enabled: boolean): void;
  setRotateSpeed(speed: number): void;
  reset(): void;
}

/**
 * Settings & Inspector drawer for Showcase 3 (OBJ & MTL Loader).
 * Provides palette switching through colormap.webp columns, vehicle scaling,
 * turntable auto-rotation, and keyboard navigation.
 */
export class Hud {
  private readonly _drawer: ShowcaseSettingsPanel;
  private readonly _style: HTMLStyleElement;
  private _state: HudState;

  constructor(
    initialState: HudState,
    private readonly _actions: HudActions,
  ) {
    this._state = { ...initialState };

    const style = document.createElement("style");
    style.textContent = `
      #showcase3-hud .btn-palette {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 5px 6px;
        justify-content: flex-start;
        font-size: 11px;
        position: relative;
        overflow: hidden;
      }
      #showcase3-hud .btn-palette.active {
        background: rgba(176, 0, 255, 0.35);
        border-color: #c084fc;
        box-shadow: 0 0 8px rgba(192, 132, 252, 0.4);
      }
      #showcase3-hud .btn-scale-preset.active {
        background: #b000ff;
        color: #fff;
        border-color: #b000ff;
      }
    `;
    document.head.appendChild(style);
    this._style = style;

    this._drawer = new ShowcaseSettingsPanel({
      id: "showcase3-hud",
      title: "Vehicle Inspector",
      icon: "🏎️",
      footerIcon: "⚙",
      buttonId: "showcase3InspectorBtn",
      body: `
        <!-- Section 1: Color Palette -->
        <div class="settings-section">
          <div class="section-title"><span>🎨 Colormap Palette</span><span style="font-size:9px;color:#64748b;">Keys 1–8</span></div>
          <div style="display:grid;grid-template-columns:repeat(2, 1fr);gap:6px;margin-bottom:8px;">
            ${COLOR_PALETTES.map(
              (p) => `
              <button
                class="btn-preset btn-palette ${p.index === this._state.colorIndex ? "active" : ""}"
                data-index="${p.index}"
                title="${p.name} (Key ${p.index + 1})"
              >
                <span style="display:inline-block;width:12px;height:12px;border-radius:50%;background:${p.hex};border:1px solid rgba(255,255,255,0.4);flex-shrink:0;box-shadow:0 0 4px ${p.hex}80;"></span>
                <span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:1;text-align:left;">${p.name}</span>
                <kbd style="font-size:8px;opacity:0.6;">${p.index + 1}</kbd>
              </button>
            `,
            ).join("")}
          </div>

          <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-bottom:8px;">
            <button id="btnPrevColor" class="btn-preset" style="font-size:11px;padding:5px;">◀ Previous Color</button>
            <button id="btnNextColor" class="btn-preset" style="font-size:11px;padding:5px;">Next Color ▶</button>
          </div>

          <div class="settings-row">
            <label>Active Palette</label>
            <span id="valColorLabel" class="val-label">${COLOR_PALETTES[this._state.colorIndex]?.name ?? "Color"} (${(this._state.colorIndex * 0.125).toFixed(3)})</span>
          </div>
        </div>

        <!-- Section 2: Vehicle Scale -->
        <div class="settings-section">
          <div class="section-title"><span>📐 Vehicle Scale</span><span style="font-size:9px;color:#64748b;">Keys [ / ]</span></div>
          <div class="settings-row" style="flex-direction:column;align-items:stretch;gap:6px;">
            <div style="display:flex;justify-content:space-between;align-items:center;">
              <label for="slScale">Scale Factor</label>
              <span id="valScale" class="val-label">${this._state.scale.toFixed(1)}×</span>
            </div>
            <input id="slScale" type="range" min="0.5" max="15.0" step="0.5" value="${this._state.scale}" />
          </div>

          <div class="preset-group five-col" style="margin-top:8px;margin-bottom:6px;">
            <button class="btn-preset btn-scale-preset" data-scale="1.0">1×</button>
            <button class="btn-preset btn-scale-preset" data-scale="3.0">3×</button>
            <button class="btn-preset btn-scale-preset" data-scale="5.0">5×</button>
            <button class="btn-preset btn-scale-preset" data-scale="8.0">8×</button>
            <button class="btn-preset btn-scale-preset" data-scale="12.0">12×</button>
          </div>

          <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;">
            <button id="btnScaleDown" class="btn-preset" style="font-size:11px;padding:5px;">− Smaller <kbd style="font-size:9px;">[</kbd></button>
            <button id="btnScaleUp" class="btn-preset" style="font-size:11px;padding:5px;">+ Larger <kbd style="font-size:9px;">]</kbd></button>
          </div>
        </div>

        <!-- Section 3: Turntable & Motion -->
        <div class="settings-section">
          <div class="section-title"><span>🔄 Turntable Motion</span><span style="font-size:9px;color:#64748b;">Space</span></div>
          <div class="settings-row">
            <label for="swAutoRotate">Auto-Rotate Turntable</label>
            <label class="settings-switch">
              <input type="checkbox" id="swAutoRotate" ${this._state.autoRotate ? "checked" : ""}>
              <span class="settings-switch-slider"></span>
            </label>
          </div>

          <div class="settings-row" style="flex-direction:column;align-items:stretch;gap:6px;margin-top:6px;">
            <div style="display:flex;justify-content:space-between;align-items:center;">
              <label for="slRotateSpeed">Rotation Speed</label>
              <span id="valRotateSpeed" class="val-label">${this._state.rotateSpeed.toFixed(1)}×</span>
            </div>
            <input id="slRotateSpeed" type="range" min="0.2" max="3.0" step="0.1" value="${this._state.rotateSpeed}" />
          </div>

          <button id="btnResetView" class="btn-preset" style="width:100%;margin-top:8px;font-size:11px;padding:6px;">↺ Reset View & Scale</button>
        </div>

        <!-- Section 4: Keyboard Shortcuts Legend -->
        <div class="settings-section hud-keys" style="line-height:1.8;">
          <kbd>1</kbd>–<kbd>8</kbd> Switch Palette · <kbd>[</kbd> / <kbd>]</kbd> Scale −/+ · <kbd>Space</kbd> Rotate · <kbd>I</kbd> HUD
        </div>
      `,
    });

    this._bind();
    this._syncScalePresets();
  }

  /** Sync active palette UI after state change. */
  public syncColor(index: number): void {
    this._state.colorIndex = index;
    const p = COLOR_PALETTES[index];
    const label = this._drawer.query("#valColorLabel");
    if (label && p) {
      label.textContent = `${p.name} (${(index * 0.125).toFixed(3)})`;
    }

    this._drawer.root.querySelectorAll(".btn-palette").forEach((btn) => {
      const idxAttr = btn.getAttribute("data-index");
      btn.classList.toggle("active", idxAttr === String(index));
    });
  }

  /** Sync scale UI after state change. */
  public syncScale(scale: number): void {
    this._state.scale = scale;
    const label = this._drawer.query("#valScale");
    if (label) label.textContent = `${scale.toFixed(1)}×`;

    const slider = this._drawer.query<HTMLInputElement>("#slScale");
    if (slider) slider.value = String(scale);

    this._syncScalePresets();
  }

  /** Sync turntable auto-rotation switch. */
  public syncAutoRotate(enabled: boolean): void {
    this._state.autoRotate = enabled;
    const sw = this._drawer.query<HTMLInputElement>("#swAutoRotate");
    if (sw) sw.checked = enabled;
  }

  /** Sync turntable rotation speed slider. */
  public syncRotateSpeed(speed: number): void {
    this._state.rotateSpeed = speed;
    const label = this._drawer.query("#valRotateSpeed");
    if (label) label.textContent = `${speed.toFixed(1)}×`;

    const slider = this._drawer.query<HTMLInputElement>("#slRotateSpeed");
    if (slider) slider.value = String(speed);
  }

  /** Handles key shortcuts: I/H (drawer), 1–8 (colors), [ / ] or -/+ (scale), Space (rotate). */
  public handleKey(event: KeyboardEvent): boolean {
    if (this._drawer.handleKey(event)) return true;
    if (isTypingTarget()) return false;

    // Palette keys: 1-8
    if (event.code.startsWith("Digit") && event.code.length === 6) {
      const num = parseInt(event.code.slice(5), 10);
      if (num >= 1 && num <= 8) {
        this._actions.setColorIndex(num - 1);
        return true;
      }
    }

    // Scale down: [ or -
    if (event.code === "BracketLeft" || event.key === "-" || event.code === "NumpadSubtract") {
      const newScale = Math.max(0.5, Math.round((this._state.scale - 0.5) * 10) / 10);
      this._actions.setScale(newScale);
      return true;
    }

    // Scale up: ] or + or =
    if (
      event.code === "BracketRight" ||
      event.key === "+" ||
      event.key === "=" ||
      event.code === "NumpadAdd"
    ) {
      const newScale = Math.min(15.0, Math.round((this._state.scale + 0.5) * 10) / 10);
      this._actions.setScale(newScale);
      return true;
    }

    // Toggle auto-rotate: Space
    if (event.code === "Space") {
      this._actions.setAutoRotate(!this._state.autoRotate);
      return true;
    }

    // Reset view: Key R
    if (event.code === "KeyR") {
      this._actions.reset();
      return true;
    }

    return false;
  }

  /** Disposes stylesheet and drawer DOM. */
  public dispose(): void {
    this._style.remove();
    this._drawer.dispose();
  }

  private _syncScalePresets(): void {
    const cur = this._state.scale;
    this._drawer.root.querySelectorAll(".btn-scale-preset").forEach((btn) => {
      const val = parseFloat(btn.getAttribute("data-scale") ?? "0");
      btn.classList.toggle("active", Math.abs(val - cur) < 0.05);
    });
  }

  private _bind(): void {
    const a = this._actions;

    // Palette buttons
    this._drawer.root.querySelectorAll<HTMLButtonElement>(".btn-palette").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = parseInt(btn.getAttribute("data-index") ?? "0", 10);
        a.setColorIndex(idx);
      });
    });

    // Previous / Next color buttons
    this._drawer.query<HTMLButtonElement>("#btnPrevColor")?.addEventListener("click", () => {
      const nextIdx = (this._state.colorIndex - 1 + 8) % 8;
      a.setColorIndex(nextIdx);
    });
    this._drawer.query<HTMLButtonElement>("#btnNextColor")?.addEventListener("click", () => {
      const nextIdx = (this._state.colorIndex + 1) % 8;
      a.setColorIndex(nextIdx);
    });

    // Scale slider
    const slScale = this._drawer.query<HTMLInputElement>("#slScale");
    slScale?.addEventListener("input", () => {
      const val = parseFloat(slScale.value);
      a.setScale(val);
    });

    // Scale presets
    this._drawer.root.querySelectorAll<HTMLButtonElement>(".btn-scale-preset").forEach((btn) => {
      btn.addEventListener("click", () => {
        const val = parseFloat(btn.getAttribute("data-scale") ?? "5.0");
        a.setScale(val);
      });
    });

    // Scale +/- buttons
    this._drawer.query<HTMLButtonElement>("#btnScaleDown")?.addEventListener("click", () => {
      const newScale = Math.max(0.5, Math.round((this._state.scale - 0.5) * 10) / 10);
      a.setScale(newScale);
    });
    this._drawer.query<HTMLButtonElement>("#btnScaleUp")?.addEventListener("click", () => {
      const newScale = Math.min(15.0, Math.round((this._state.scale + 0.5) * 10) / 10);
      a.setScale(newScale);
    });

    // Auto-rotate switch
    const swAuto = this._drawer.query<HTMLInputElement>("#swAutoRotate");
    swAuto?.addEventListener("change", () => {
      a.setAutoRotate(Boolean(swAuto.checked));
    });

    // Rotation speed slider
    const slSpeed = this._drawer.query<HTMLInputElement>("#slRotateSpeed");
    slSpeed?.addEventListener("input", () => {
      const val = parseFloat(slSpeed.value);
      a.setRotateSpeed(val);
    });

    // Reset button
    this._drawer.query<HTMLButtonElement>("#btnResetView")?.addEventListener("click", () => {
      a.reset();
    });
  }
}
