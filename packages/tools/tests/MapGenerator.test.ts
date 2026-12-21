// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { MapGenerator } from "../src/MapGenerator.js";

describe("MapGenerator Tool & Universal IO Ingest", () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
  });

  afterEach(() => {
    container.remove();
  });

  it("clears only on the second click and never opens a blocking confirm dialog", () => {
    const confirmSpy = vi.fn(() => true);
    vi.stubGlobal("confirm", confirmSpy);
    vi.useFakeTimers();
    const mapGen = new MapGenerator({ parent: container });
    mapGen.loadMapString("WWWW\nW..W\nWWWW");
    const button = container.querySelector<HTMLButtonElement>("#mapgen-btn-clear")!;

    button.click();
    expect(button.textContent).toContain("nochmal");
    expect(mapGen.getMapString()).toBe("WWWW\nW..W\nWWWW");

    button.click();
    expect(button.textContent).toBe("Clear Map");
    expect(mapGen.getMapString()).not.toContain("W");
    expect(confirmSpy).not.toHaveBeenCalled();

    mapGen.dispose();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("disarms the clear button when the second click does not come in time", () => {
    vi.useFakeTimers();
    const mapGen = new MapGenerator({ parent: container });
    mapGen.loadMapString("WWWW\nW..W\nWWWW");
    const button = container.querySelector<HTMLButtonElement>("#mapgen-btn-clear")!;

    button.click();
    vi.advanceTimersByTime(3100);
    expect(button.textContent).toBe("Clear Map");
    button.click(); // arms again instead of clearing
    expect(mapGen.getMapString()).toBe("WWWW\nW..W\nWWWW");

    mapGen.dispose();
    vi.useRealTimers();
  });

  it("caps oversized resize dimensions and clears pending disarm timer on dispose", () => {
    vi.useFakeTimers();
    const mapGen = new MapGenerator({ parent: container });
    const wInput = container.querySelector<HTMLInputElement>("#mapgen-w")!;
    const hInput = container.querySelector<HTMLInputElement>("#mapgen-h")!;
    const resizeBtn = container.querySelector<HTMLButtonElement>("#mapgen-btn-resize")!;
    const clearBtn = container.querySelector<HTMLButtonElement>("#mapgen-btn-clear")!;

    wInput.value = "9999";
    hInput.value = "5000";
    resizeBtn.click();
    expect(wInput.value).toBe("256");
    expect(hInput.value).toBe("256");

    clearBtn.click();
    expect(clearBtn.textContent).toContain("nochmal");
    mapGen.dispose();
    vi.advanceTimersByTime(5000);
    // Timer was cleared on dispose, so button text stayed armed instead of mutating disposed DOM.
    expect(clearBtn.textContent).toContain("nochmal");
    vi.useRealTimers();
  });

  it("restores the original export label after rapid double-clicks and clears the timer on unmount/dispose", () => {
    vi.useFakeTimers();
    const mapGen = new MapGenerator({ parent: container });
    const exportBtn = container.querySelector<HTMLButtonElement>("#mapgen-btn-export")!;
    const originalLabel = exportBtn.textContent;

    exportBtn.click();
    expect(exportBtn.textContent).toContain("kopiert");
    vi.advanceTimersByTime(500);
    exportBtn.click();
    vi.advanceTimersByTime(1600);
    expect(exportBtn.textContent).toBe(originalLabel);

    exportBtn.click();
    expect(exportBtn.textContent).toContain("kopiert");
    mapGen.unmount();
    vi.advanceTimersByTime(2000);
    expect(exportBtn.textContent).toContain("kopiert");

    mapGen.dispose();
    vi.useRealTimers();
  });
});
