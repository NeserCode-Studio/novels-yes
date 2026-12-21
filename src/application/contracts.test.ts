import { describe, expect, it } from "vitest";

import { APP_COMMAND_REGISTRY } from "./registry";
import { APP_PAGE_LABEL_KEYS, APP_PAGE_PATHS, APP_PAGES } from "@/shared/pages";
import { OUTLINE_NODE_TOOL_PROFILES } from "@/shared/outline-tools";
import { describeMcpTool } from "@/mcp/presentation";

const NAVIGATE_ENUM = [
  ...APP_PAGES,
  "settings",
];

const PROFILE_FIELDS: Record<string, string[]> = {
  volume: ["title", "preface", "plot_summary", "collapsed"],
  chapter: ["title", "status", "synopsis", "plot_summary"],
  scene: ["title", "synopsis", "plot_summary", "collapsed"],
};

function updateCommand(toolName: string) {
  const command = APP_COMMAND_REGISTRY.get(toolName);
  if (!command) throw new Error(`missing command ${toolName}`);
  return command;
}

function parseUpdate(toolName: string, input: Record<string, unknown>) {
  return updateCommand(toolName).input.safeParse({
    node_id: "11111111-1111-4111-8111-111111111111",
    ...input,
  });
}

const VALUE: Record<string, unknown> = {
  title: "新标题",
  status: "draft",
  synopsis: "简介",
  plot_summary: "剧情梗概",
  preface: "卷首语",
  collapsed: true,
};

describe("navigation contract", () => {
  it("每个固定页面都有路径与标题键", () => {
    for (const page of APP_PAGES) {
      expect(APP_PAGE_PATHS[page]).toBeTruthy();
      expect(APP_PAGE_LABEL_KEYS[page]).toBeTruthy();
    }
    expect(APP_PAGE_PATHS.outline).toBe("/outline");
    expect(new Set(Object.keys(APP_PAGE_PATHS))).toEqual(new Set(APP_PAGES));
  });

  it("novels_navigate 接受全部固定页面并拒绝任意路由", () => {
    const navigate = APP_COMMAND_REGISTRY.get("novels_navigate");
    expect(navigate).toBeDefined();
    for (const target of NAVIGATE_ENUM) {
      expect(navigate!.input.safeParse({ target }).success).toBe(true);
    }
    expect(navigate!.input.safeParse({ target: "/outline" }).success).toBe(
      false
    );
    expect(navigate!.input.safeParse({ target: "unknown" }).success).toBe(
      false
    );
  });

  it("describeMcpTool 将 outline 页面识别为固定页面", () => {
    expect(
      describeMcpTool("novels_navigate", { target: "outline" }).page
    ).toBe("outline");
    expect(
      describeMcpTool("novels_navigate", { target: "settings" }).page
    ).toBeNull();
    expect(
      describeMcpTool("novels_navigate", { target: "/outline" }).page
    ).toBeNull();
  });
});

describe("outline node profile contract", () => {
  it("profile 字段与对应 update 工具输入一致", () => {
    for (const [type, profile] of Object.entries(OUTLINE_NODE_TOOL_PROFILES)) {
      expect([...profile.writableFields].sort()).toEqual(
        [...PROFILE_FIELDS[type]].sort()
      );
      for (const field of profile.writableFields) {
        const result = parseUpdate(profile.updateTool, {
          [field]: VALUE[field],
        });
        expect(
          result.success,
          `${profile.updateTool} should accept ${field}`
        ).toBe(true);
      }
      const profileFields = new Set(profile.writableFields);
      for (const field of Object.keys(VALUE)) {
        if (profileFields.has(field)) continue;
        const result = parseUpdate(profile.updateTool, {
          [field]: VALUE[field],
        });
        expect(
          result.success,
          `${profile.updateTool} should reject ${field}`
        ).toBe(false);
      }
      expect(parseUpdate(profile.updateTool, {}).success).toBe(false);
    }
  });

  it("OUTLINE_NODE_COMMANDS 暴露了每个 profile 的读写工具", () => {
    for (const profile of Object.values(OUTLINE_NODE_TOOL_PROFILES)) {
      expect(APP_COMMAND_REGISTRY.get(profile.readTool)).toBeDefined();
      expect(APP_COMMAND_REGISTRY.get(profile.updateTool)).toBeDefined();
      expect(APP_COMMAND_REGISTRY.get(profile.createTool)).toBeDefined();
    }
  });
});
