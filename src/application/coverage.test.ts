import { describe, expect, it } from "vitest";

import manifest from "./coverage.manifest.json";
import { getCoverageEntries, validateCoverage } from "./coverage";
import { APP_COMMANDS } from "./registry";

describe("application coverage", () => {
  it("注册命令与 manifest 分类一致，没有未映射命令", () => {
    expect(validateCoverage()).toEqual([]);
  });

  it("覆盖条目按命令、ui_only、unsupported 分类且每项都有原因", () => {
    const entries = getCoverageEntries();
    const actions = new Set(entries.map((entry) => entry.action));
    for (const command of APP_COMMANDS) {
      expect(actions.has(command.id)).toBe(true);
    }
    for (const entry of entries) {
      if (entry.classification === "ui_only") {
        expect(entry.reason?.trim()).toBeTruthy();
      }
      if (entry.classification === "unsupported") {
        expect(entry.reason?.trim()).toBeTruthy();
      }
    }
  });

  it("新增已注册动作缺少域映射时校验失败", () => {
    const commands = [...APP_COMMANDS, { id: "novels_unmapped_tool" }];
    const errors = validateCoverage(commands);
    expect(errors.some((error) => error.includes("novels_unmapped_tool"))).toBe(
      true
    );
  });

  it("会话边界动作必须对应已注册命令", () => {
    const errors = validateCoverage(APP_COMMANDS, {
      ...manifest,
      session_boundary: [...manifest.session_boundary, "novels_ghost_open"],
    });
    expect(errors.some((error) => error.includes("novels_ghost_open"))).toBe(
      true
    );
  });

  it("ui_only 或 unsupported 缺少原因时校验失败", () => {
    const errors = validateCoverage(APP_COMMANDS, {
      ...manifest,
      ui_only: [...manifest.ui_only, { action: "custom skin", reason: "" }],
    });
    expect(errors.some((error) => error.includes("custom skin"))).toBe(true);
  });
});
