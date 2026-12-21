import type { OutlineNode } from "./schema";

export interface OutlineNodeToolProfile {
  readTool: string;
  updateTool: string;
  createTool: string;
  promptName: string;
  writableFields: readonly string[];
}

export const OUTLINE_NODE_TOOL_PROFILES: Record<
  OutlineNode["type"],
  OutlineNodeToolProfile
> = {
  volume: {
    readTool: "novels_volume_get",
    updateTool: "novels_volume_update",
    createTool: "novels_volume_create",
    promptName: "novels_volume_plan",
    writableFields: ["title", "preface", "plot_summary", "collapsed"],
  },
  chapter: {
    readTool: "novels_chapter_outline_get",
    updateTool: "novels_chapter_outline_update",
    createTool: "novels_chapter_create",
    promptName: "novels_chapter_outline_plan",
    writableFields: ["title", "status", "synopsis", "plot_summary"],
  },
  scene: {
    readTool: "novels_scene_get",
    updateTool: "novels_scene_update",
    createTool: "novels_scene_create",
    promptName: "novels_scene_plan",
    writableFields: ["title", "synopsis", "plot_summary", "collapsed"],
  },
};
