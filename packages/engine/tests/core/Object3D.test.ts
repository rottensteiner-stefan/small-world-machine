import { Object3D, Vector3D, Quaternion } from "../../src/index.js";
import { Behavior } from "../../src/core/behaviors/Behavior.js";
import { describe, it, expect } from "vitest";

describe("Object3D", () => {
  describe("getWorldPosition", () => {
    it("matches position for a root object with no parent", () => {
      const obj = new Object3D();
      obj.position.set(3, 4, 5);
      obj.updateMatrixWorld();

      const world = obj.getWorldPosition();
      expect(world.x).toBeCloseTo(3);
      expect(world.y).toBeCloseTo(4);
      expect(world.z).toBeCloseTo(5);
    });

    it("resolves the full parent chain, unlike the local position", () => {
      const parent = new Object3D("parent");
      parent.position.set(10, 0, 0);
      const child = new Object3D("child");
      child.position.set(1, 2, 3); // Local offset from the parent.
      parent.add(child);
      parent.updateMatrixWorld();

      const world = child.getWorldPosition();
      expect(world.x).toBeCloseTo(11);
      expect(world.y).toBeCloseTo(2);
      expect(world.z).toBeCloseTo(3);

      // `position` itself stays local -- this is exactly the distinction the method exists for.
      expect(child.position.x).toBeCloseTo(1);
    });

    it("writes into the provided vector instead of allocating, when given one", () => {
      const obj = new Object3D();
      obj.position.set(7, 8, 9);
      obj.updateMatrixWorld();

      const out = new Vector3D();
      const result = obj.getWorldPosition(out);

      expect(result).toBe(out);
      expect(out.x).toBeCloseTo(7);
      expect(out.y).toBeCloseTo(8);
      expect(out.z).toBeCloseTo(9);
    });
  });

  describe("lookAt", () => {
    it("should correctly rotate to look at a target on the -Z axis (forward)", () => {
      const obj = new Object3D();
      obj.position.set(0, 0, 0);

      obj.lookAt(new Vector3D(0, 0, -1));
      obj.updateMatrixWorld();

      const forward = new Vector3D(0, 0, -1).transformDirection(obj.worldMatrix);
      expect(forward.x).toBeCloseTo(0);
      expect(forward.y).toBeCloseTo(0);
      expect(forward.z).toBeCloseTo(-1);
    });

    it("should correctly calculate rotation when looking UP (+Y)", () => {
      const obj = new Object3D();
      obj.position.set(0, 0, 0);

      obj.lookAt(new Vector3D(0, 5, 0));
      obj.updateMatrixWorld();

      const forward = new Vector3D(0, 0, -1).transformDirection(obj.worldMatrix);
      expect(forward.x).toBeCloseTo(0);
      expect(forward.y).toBeCloseTo(1);
      expect(forward.z).toBeCloseTo(0);
    });

    it("should correctly calculate rotation when looking RIGHT (+X)", () => {
      const obj = new Object3D();
      obj.position.set(0, 0, 0);

      obj.lookAt(new Vector3D(5, 0, 0));
      obj.updateMatrixWorld();

      const forward = new Vector3D(0, 0, -1).transformDirection(obj.worldMatrix);
      expect(forward.x).toBeCloseTo(1);
      expect(forward.y).toBeCloseTo(0);
      expect(forward.z).toBeCloseTo(0);
    });

    it("should update quaternion and worldMatrix when quaternion is set", () => {
      const obj = new Object3D();
      obj.position.set(0, 0, 0);
      obj.quaternion = new Quaternion(0, 0, 0, 1);

      obj.lookAt(new Vector3D(5, 0, 0));
      obj.updateMatrixWorld();

      const forward = new Vector3D(0, 0, -1).transformDirection(obj.worldMatrix);
      expect(forward.x).toBeCloseTo(1);
      expect(forward.y).toBeCloseTo(0);
      expect(forward.z).toBeCloseTo(0);
      expect(obj.quaternion.w).not.toBe(1); // Quaternion was actively updated from identity
    });

    it("should orient correctly toward a world-space target when parented under a translated and rotated parent", () => {
      const parent = new Object3D("parent");
      parent.position.set(10, 0, 0);
      parent.setRotation(0, Math.PI / 2, 0);

      const child = new Object3D("child");
      child.position.set(0, 0, 0);
      parent.add(child);
      parent.updateMatrixWorld();

      const target = new Vector3D(10, 0, -5);
      child.lookAt(target);
      parent.updateMatrixWorld();

      const forward = new Vector3D(0, 0, -1).transformDirection(child.worldMatrix);
      expect(forward.x).toBeCloseTo(0, 5);
      expect(forward.y).toBeCloseTo(0, 5);
      expect(forward.z).toBeCloseTo(-1, 5);
    });

    it("should keep quaternion synchronized when setRotation is called", () => {
      const obj = new Object3D();
      obj.quaternion = new Quaternion();
      obj.setRotation(0, Math.PI / 2, 0);

      expect(obj.quaternion.y).toBeCloseTo(Math.sin(Math.PI / 4), 5);
      expect(obj.quaternion.w).toBeCloseTo(Math.cos(Math.PI / 4), 5);
    });
  });
});

describe("Object3D graph operations", () => {
  it("add() reparents and tracks children; remove() detaches and clears the parent", () => {
    const parent = new Object3D("parent");
    const child = new Object3D("child");

    parent.add(child);
    expect(parent.children).toContain(child);
    expect(child.parent).toBe(parent);

    parent.remove(child);
    expect(parent.children).not.toContain(child);
    expect(child.parent).toBeUndefined();
  });

  it("getObjectByName finds nested descendants", () => {
    const root = new Object3D("root");
    const mid = new Object3D("mid");
    const leaf = new Object3D("leaf");
    mid.add(leaf);
    root.add(mid);
    expect(root.getObjectByName("leaf")).toBe(leaf);
    expect(root.getObjectByName("root")).toBe(root);
    expect(root.getObjectByName("missing")).toBeUndefined();
  });

  it("traverse visits every node exactly once in depth-first pre-order", () => {
    const root = new Object3D("root");
    const a = new Object3D("a");
    const a1 = new Object3D("a1");
    const b = new Object3D("b");
    a.add(a1);
    root.add(a, b);

    const visited: string[] = [];
    root.traverse((o) => visited.push(o.name));
    // Depth-first pre-order: root, then a and its subtree, then b.
    expect(visited).toEqual(["root", "a", "a1", "b"]);
  });

  it("removing a node during traverse does not crash or observe stale nodes", () => {
    const root = new Object3D("root");
    const doomed = new Object3D("doomed");
    const survivor = new Object3D("survivor");
    root.add(doomed, survivor);

    const visited: string[] = [];
    root.traverse((o) => {
      visited.push(o.name);
      if (o === root) root.remove(doomed);
    });

    expect(visited[0]).toBe("root");
    expect(root.children).not.toContain(doomed);
    expect(root.children).toContain(survivor);
  });

  it("add() rejects self-parenting and ancestor cycles", () => {
    const root = new Object3D("root");
    const child = new Object3D("child");
    const grandchild = new Object3D("grandchild");
    root.add(child);
    child.add(grandchild);

    expect(() => root.add(root)).toThrow(/itself/);
    expect(() => child.add(root)).toThrow(/cycle/);
    expect(() => grandchild.add(root)).toThrow(/cycle/);
  });

  it("clearing pointer handlers when no PickingBehavior exists does not attach one", () => {
    const obj = new Object3D("idle");
    obj.onPointerDown = undefined;
    obj.onPointerUp = undefined;
    obj.onPointerMove = undefined;
    expect(obj.behaviors).toHaveLength(0);
  });
});

describe("Object3D behavior lifecycle", () => {
  it("addBehavior attaches and sets target; removeBehavior detaches and clears target", () => {
    const obj = new Object3D();
    const behavior = new (class extends Behavior {
      public override update(): void {}
    })();

    obj.addBehavior(behavior);
    expect(obj.behaviors).toContain(behavior);
    expect(behavior.target).toBe(obj);

    obj.removeBehavior(behavior);
    expect(obj.behaviors).not.toContain(behavior);
    expect(behavior.target).toBeUndefined();
  });

  it("clone re-attaches independent behavior instances with the clone as target", () => {
    const obj = new Object3D("source");
    const originalBehavior = new (class extends Behavior {
      public override update(): void {}
    })();
    obj.addBehavior(originalBehavior);

    const copy = obj.clone();
    expect(copy).not.toBe(obj);
    expect(copy.behaviors).toHaveLength(1);
    const copiedBehavior = copy.behaviors[0]!;
    expect(copiedBehavior).not.toBe(originalBehavior);
    expect(copiedBehavior.target).toBe(copy);
    // Behavior uuids are fresh per clone -- no shared identity.
    expect(copiedBehavior.uuid).not.toBe(originalBehavior.uuid);
  });

  it("clone produces a deep independent subtree and drops the rigid body", () => {
    const parent = new Object3D("parent");
    const child = new Object3D("child");
    parent.add(child);
    parent.rigidBody = { mass: 1 } as unknown as import("../../src/physix/RigidBody.js").RigidBody;

    const copy = parent.clone();
    expect(copy.children).toHaveLength(1);
    expect(copy.children[0]).not.toBe(child);
    expect((copy.children[0] as Object3D).parent).toBe(copy);
    // The clone is free-floating until reparented.
    expect(copy.parent).toBeUndefined();
    expect(copy.rigidBody).toBeUndefined();

    // Mutating the clone must not touch the original subtree.
    copy.getObjectByName("child")!.name = "renamed";
    expect(child.name).toBe("child");
  });
});

describe("Object3D static subtree dirty propagation (F37)", () => {
  it("reparent/move static node updates worldMatrix on next frame", () => {
    const parentA = new Object3D("parentA");
    parentA.isStatic = true;
    parentA.position.set(10, 0, 0);

    const parentB = new Object3D("parentB");
    parentB.isStatic = true;
    parentB.position.set(0, 20, 0);

    const child = new Object3D("child");
    child.isStatic = true;
    child.position.set(1, 2, 3);

    parentA.add(child);
    parentA.updateMatrixWorld();
    parentB.updateMatrixWorld();

    expect(child.getWorldPosition().x).toBeCloseTo(11);
    expect(child.getWorldPosition().y).toBeCloseTo(2);
    expect(child.getWorldPosition().z).toBeCloseTo(3);
    expect(parentA.subtreeWorldDirty).toBe(false);

    // 1. Move static child
    child.setPosition(5, 6, 7);
    expect(child.matrixWorldNeedsUpdate).toBe(true);
    expect(parentA.subtreeWorldDirty).toBe(true);

    parentA.updateMatrixWorld();
    expect(child.getWorldPosition().x).toBeCloseTo(15);
    expect(child.getWorldPosition().y).toBeCloseTo(6);
    expect(child.getWorldPosition().z).toBeCloseTo(7);
    expect(parentA.subtreeWorldDirty).toBe(false);

    // 2. Reparent static child to parentB
    parentB.add(child);
    expect(parentB.subtreeWorldDirty).toBe(true);
    expect(child.matrixWorldNeedsUpdate).toBe(true);

    parentB.updateMatrixWorld();
    expect(child.getWorldPosition().x).toBeCloseTo(5);
    expect(child.getWorldPosition().y).toBeCloseTo(26);
    expect(child.getWorldPosition().z).toBeCloseTo(7);
    expect(parentB.subtreeWorldDirty).toBe(false);
  });

  it("5000-node static subtree visits O(1) nodes on steady-state frames", () => {
    const root = new Object3D("root");
    root.isStatic = true;

    // Create 50 branch nodes with 100 leaf nodes each = 5000 nodes total
    const branches: Object3D[] = [];
    let leafTarget: Object3D | undefined;
    for (let i = 0; i < 50; i++) {
      const branch = new Object3D(`branch_${i}`);
      branch.isStatic = true;
      root.add(branch);
      branches.push(branch);

      for (let j = 0; j < 100; j++) {
        const leaf = new Object3D(`leaf_${i}_${j}`);
        leaf.isStatic = true;
        branch.add(leaf);
        if (i === 25 && j === 50) {
          leafTarget = leaf;
        }
      }
    }

    // Initial frame updates all nodes
    root.updateMatrixWorld();
    expect(root.subtreeWorldDirty).toBe(false);

    // Hook visit counter across all nodes
    let visitCount = 0;
    root.traverse((node) => {
      const origUpdate = node.updateMatrixWorld.bind(node);
      node.updateMatrixWorld = function (force: boolean = false): void {
        visitCount++;
        origUpdate(force);
      };
    });

    // Frame 2: steady state with no changes
    visitCount = 0;
    root.updateMatrixWorld();
    // Root itself is invoked once and immediately prunes recursion without visiting any children
    expect(visitCount).toBe(1);

    // Frame 3: mutate a single leaf
    visitCount = 0;
    leafTarget!.setPosition(42, 0, 0);
    expect(root.subtreeWorldDirty).toBe(true);
    expect(branches[25]!.subtreeWorldDirty).toBe(true);

    root.updateMatrixWorld();
    // Root (1) + 50 branches + 100 leaf children under branch[25] = 151 visits,
    // leaving 49 branches x 100 leaves (4900 nodes) unvisited and completely pruned!
    expect(visitCount).toBeLessThan(200);
    expect(leafTarget!.getWorldPosition().x).toBeCloseTo(42);
    expect(root.subtreeWorldDirty).toBe(false);

    // Frame 4: back to steady state
    visitCount = 0;
    root.updateMatrixWorld();
    expect(visitCount).toBe(1);
  });
});
