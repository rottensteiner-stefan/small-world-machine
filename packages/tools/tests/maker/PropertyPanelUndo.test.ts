// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { Object3D, StageZone, StageZoneMarker } from "@small-world-machine/engine";
import { PropertyPanel } from "../../src/maker/PropertyPanel.js";
import { UndoStack } from "../../src/maker/UndoStack.js";

function nameInput(container: HTMLElement): HTMLInputElement {
  const input = container.querySelector('input[type="text"]') as HTMLInputElement | null;
  if (!input) throw new Error("name input not rendered");
  return input;
}

function edit(input: HTMLInputElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

describe("PropertyPanel undo base + notifications", () => {
  it("edit A->B, undo, edit A->C, undo lands on A (not B); one notify per edit", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const undo = new UndoStack();
    const onPropertyChanged = vi.fn();
    const panel = new PropertyPanel(container, undo, { onPropertyChanged });
    const obj = new Object3D("A");
    panel.setSelection(obj);

    edit(nameInput(container), "B");
    expect(obj.name).toBe("B");
    expect(onPropertyChanged).toHaveBeenCalledTimes(1);

    undo.undo();
    expect(obj.name).toBe("A");

    onPropertyChanged.mockClear();
    edit(nameInput(container), "C");
    expect(obj.name).toBe("C");
    expect(onPropertyChanged).toHaveBeenCalledTimes(1);

    undo.undo();
    expect(obj.name).toBe("A");
  });

  it("zone point field edit 0.1->0.5, undo, edit 0.1->0.8, undo lands on 0.1 (not 0.5)", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const undo = new UndoStack();
    const panel = new PropertyPanel(container, undo);
    const marker = new StageZoneMarker(
      new StageZone({
        id: "z1",
        name: "Zone 1",
        points: [
          { u: 0.1, v: 0.2 },
          { u: 0.9, v: 0.2 },
          { u: 0.5, v: 0.8 },
        ],
      }),
    );
    panel.setSelection(marker);

    const uRow = Array.from(container.querySelectorAll(".tp-lblv")).find(
      (el) => el.querySelector(".tp-lblv_l")?.textContent === "U",
    );
    const uInput = uRow?.querySelector("input.tp-txtv_i") as HTMLInputElement | null;
    if (!uInput) throw new Error("zone point U input not rendered");

    edit(uInput, "0.5");
    expect(marker.zone.points[0]!.u).toBeCloseTo(0.5);

    undo.undo();
    expect(marker.zone.points[0]!.u).toBeCloseTo(0.1);

    edit(uInput, "0.8");
    expect(marker.zone.points[0]!.u).toBeCloseTo(0.8);

    undo.undo();
    expect(marker.zone.points[0]!.u).toBeCloseTo(0.1);
  });
});
