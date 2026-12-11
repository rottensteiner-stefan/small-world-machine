// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { COLOR_PALETTES, Hud, type HudActions, type HudState } from "../Hud.js";

const DEFAULT_STATE: HudState = {
  colorIndex: 0,
  scale: 5.0,
  autoRotate: false,
  rotateSpeed: 1.0,
};

interface MockActions extends HudActions {
  setColorIndex: ReturnType<typeof vi.fn<(index: number) => void>>;
  setScale: ReturnType<typeof vi.fn<(scale: number) => void>>;
  setAutoRotate: ReturnType<typeof vi.fn<(enabled: boolean) => void>>;
  setRotateSpeed: ReturnType<typeof vi.fn<(speed: number) => void>>;
  reset: ReturnType<typeof vi.fn<() => void>>;
}

const createMockActions = (): MockActions => ({
  setColorIndex: vi.fn<(index: number) => void>(),
  setScale: vi.fn<(scale: number) => void>(),
  setAutoRotate: vi.fn<(enabled: boolean) => void>(),
  setRotateSpeed: vi.fn<(speed: number) => void>(),
  reset: vi.fn<() => void>(),
});

afterEach(() => {
  document.head.innerHTML = "";
  document.body.innerHTML = "";
});

describe("Showcase 3 Hud", () => {
  it("renders with 8 palette buttons and initial scale value", () => {
    const actions = createMockActions();
    const hud = new Hud(DEFAULT_STATE, actions);

    const drawer = document.getElementById("showcase3-hud");
    expect(drawer).not.toBeNull();

    const palettes = drawer!.querySelectorAll(".btn-palette");
    expect(palettes.length).toBe(8);
    expect(palettes[0]!.classList.contains("active")).toBe(true);

    const scaleLabel = drawer!.querySelector("#valScale");
    expect(scaleLabel?.textContent).toBe("5.0×");

    hud.dispose();
  });

  it("syncColor updates active button class and active color label", () => {
    const actions = createMockActions();
    const hud = new Hud(DEFAULT_STATE, actions);

    hud.syncColor(3);

    const drawer = document.getElementById("showcase3-hud")!;
    const activePalette = drawer.querySelector(".btn-palette.active");
    expect(activePalette?.getAttribute("data-index")).toBe("3");

    const colorLabel = drawer.querySelector("#valColorLabel");
    expect(colorLabel?.textContent).toContain("Racing Red");
    expect(colorLabel?.textContent).toContain("0.375");

    hud.dispose();
  });

  it("syncScale updates scale label and active preset button", () => {
    const actions = createMockActions();
    const hud = new Hud(DEFAULT_STATE, actions);

    hud.syncScale(8.0);

    const drawer = document.getElementById("showcase3-hud")!;
    const scaleLabel = drawer.querySelector("#valScale");
    expect(scaleLabel?.textContent).toBe("8.0×");

    const activePreset = drawer.querySelector(".btn-scale-preset.active");
    expect(activePreset?.getAttribute("data-scale")).toBe("8.0");

    hud.dispose();
  });

  it("handles keyboard shortcuts for colors (1–8), scale ([ / ]), auto-rotate (Space), and reset (R)", () => {
    const actions = createMockActions();
    const hud = new Hud(DEFAULT_STATE, actions);

    // Digit4 -> index 3 (Racing Red)
    const handled4 = hud.handleKey(new KeyboardEvent("keydown", { code: "Digit4" }));
    expect(handled4).toBe(true);
    expect(actions.setColorIndex).toHaveBeenCalledWith(3);

    // Digit8 -> index 7 (Sand)
    const handled8 = hud.handleKey(new KeyboardEvent("keydown", { code: "Digit8" }));
    expect(handled8).toBe(true);
    expect(actions.setColorIndex).toHaveBeenCalledWith(7);

    // BracketRight -> scale + 0.5
    const handledUp = hud.handleKey(new KeyboardEvent("keydown", { code: "BracketRight" }));
    expect(handledUp).toBe(true);
    expect(actions.setScale).toHaveBeenCalledWith(5.5);

    // BracketLeft -> scale - 0.5
    const handledDown = hud.handleKey(new KeyboardEvent("keydown", { code: "BracketLeft" }));
    expect(handledDown).toBe(true);
    expect(actions.setScale).toHaveBeenCalledWith(4.5);

    // Space -> toggle autoRotate
    const handledSpace = hud.handleKey(new KeyboardEvent("keydown", { code: "Space" }));
    expect(handledSpace).toBe(true);
    expect(actions.setAutoRotate).toHaveBeenCalledWith(true);

    // KeyR -> reset
    const handledReset = hud.handleKey(new KeyboardEvent("keydown", { code: "KeyR" }));
    expect(handledReset).toBe(true);
    expect(actions.reset).toHaveBeenCalledTimes(1);

    hud.dispose();
  });

  it("dispose removes drawer DOM, style, and footer button", () => {
    const actions = createMockActions();
    const hud = new Hud(DEFAULT_STATE, actions);

    expect(document.getElementById("showcase3-hud")).not.toBeNull();
    expect(document.getElementById("showcase3InspectorBtn")).not.toBeNull();

    hud.dispose();

    expect(document.getElementById("showcase3-hud")).toBeNull();
    expect(document.getElementById("showcase3InspectorBtn")).toBeNull();
  });

  it("has exactly 8 palette options matching Kenney texture layout", () => {
    expect(COLOR_PALETTES.length).toBe(8);
    for (let i = 0; i < 8; i++) {
      expect(COLOR_PALETTES[i]!.index).toBe(i);
      expect(COLOR_PALETTES[i]!.hex).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });
});
