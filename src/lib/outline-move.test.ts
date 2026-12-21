import { describe, expect, it } from "vitest";
import {
  computeIndexByPosition,
  computeMoveIndex,
  siblingsFor,
  siblingsForParent,
} from "./outline-move";

const nodes = [
  { id: "v1", type: "volume", parentId: null, order: 1 },
  { id: "c3", type: "chapter", parentId: null, order: 2 },
  { id: "v2", type: "volume", parentId: null, order: 0 },
  { id: "c1", type: "chapter", parentId: "v1", order: 1 },
  { id: "c2", type: "chapter", parentId: "v1", order: 0 },
  { id: "s1", type: "scene", parentId: "c2", order: 0 },
];

describe("outline-move", () => {
  it("顶层兄弟序列合并卷与游离章并排除场景", () => {
    expect(siblingsForParent(null, nodes).map((n) => n.id)).toEqual([
      "v2",
      "v1",
      "c3",
    ]);
    expect(siblingsFor(nodes[0], nodes).map((n) => n.id)).toEqual([
      "v2",
      "v1",
      "c3",
    ]);
  });

  it("卷内兄弟按 order 排序", () => {
    expect(siblingsForParent("v1", nodes).map((n) => n.id)).toEqual([
      "c2",
      "c1",
    ]);
  });

  it("computeMoveIndex 在移除自己后的列表里定位目标", () => {
    const siblings = [{ id: "a" }, { id: "b" }, { id: "c" }];
    expect(computeMoveIndex(siblings, "a", "c")).toBe(1);
    expect(computeMoveIndex(siblings, "c", "a")).toBe(0);
    expect(computeMoveIndex(siblings, "a", "a")).toBe(-1);
    expect(computeMoveIndex(siblings, "a", "missing")).toBe(-1);
  });

  it("computeIndexByPosition 返回第一个中心在拖拽中心下方的位置", () => {
    expect(computeIndexByPosition([10, 20, 30], 5)).toBe(0);
    expect(computeIndexByPosition([10, 20, 30], 15)).toBe(1);
    expect(computeIndexByPosition([10, 20, 30], 20)).toBe(2);
    expect(computeIndexByPosition([10, 20, 30], 35)).toBe(3);
    expect(computeIndexByPosition([], 0)).toBe(0);
  });
});
