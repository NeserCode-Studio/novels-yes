export const APP_PAGES = [
  "home",
  "library",
  "outline",
  "editor",
  "codex",
  "mcp",
  "trash",
] as const;

export type AppPage = (typeof APP_PAGES)[number];

export const APP_PAGE_PATHS: Record<AppPage, string> = {
  home: "/",
  library: "/library",
  outline: "/outline",
  editor: "/editor",
  codex: "/codex",
  mcp: "/mcp",
  trash: "/trash",
};

export const APP_PAGE_LABEL_KEYS: Record<AppPage, string> = {
  home: "Command.turnto.home",
  library: "Library.title",
  outline: "Outline.page.title",
  editor: "Editor.page.title",
  codex: "Codex.library.title",
  mcp: "Mcp.page.title",
  trash: "Trash.title",
};
