import manifest from "./coverage.manifest.json";
import { APP_COMMANDS } from "./registry";

export type CoverageClass =
  "mcp_tool" | "session_boundary" | "ui_only" | "unsupported";

export interface CoverageEntry {
  action: string;
  classification: CoverageClass;
  reason?: string;
}

interface ManifestListEntry {
  action: string;
  reason?: string;
}

interface CoverageManifest {
  version: number;
  domains: Record<string, string>;
  ui_only: ManifestListEntry[];
  unsupported: ManifestListEntry[];
  session_boundary: string[];
}

const COVERAGE_CLASSES: readonly CoverageClass[] = [
  "mcp_tool",
  "session_boundary",
  "ui_only",
  "unsupported",
];

type CoverageCommand = { id: string };

function commandDomain(action: string): string {
  if (!action.startsWith("novels_")) return "";
  return action.slice("novels_".length).split("_")[0] ?? "";
}

export function getCoverageEntries(
  commands: readonly CoverageCommand[] = APP_COMMANDS,
  data: CoverageManifest = manifest
): CoverageEntry[] {
  const sessionBoundary = new Set(data.session_boundary);
  const tools = commands.map<CoverageEntry>((command) => ({
    action: command.id,
    classification: sessionBoundary.has(command.id)
      ? "session_boundary"
      : "mcp_tool",
  }));
  return [
    ...tools,
    ...data.ui_only.map<CoverageEntry>((entry) => ({
      action: entry.action,
      classification: "ui_only",
      reason: entry.reason,
    })),
    ...data.unsupported.map<CoverageEntry>((entry) => ({
      action: entry.action,
      classification: "unsupported",
      reason: entry.reason,
    })),
  ];
}

export function validateCoverage(
  commands: readonly CoverageCommand[] = APP_COMMANDS,
  data: CoverageManifest = manifest
): string[] {
  const errors: string[] = [];
  const seen = new Set<string>();
  const registered = new Set(commands.map((command) => command.id));
  const domains = new Map(Object.entries(data.domains));

  for (const [domain, classification] of domains) {
    if (!COVERAGE_CLASSES.includes(classification as CoverageClass)) {
      errors.push(
        `Invalid coverage class for domain ${domain}: ${classification}`
      );
    }
  }
  for (const action of data.session_boundary) {
    if (!registered.has(action)) {
      errors.push(`Session-boundary action is not registered: ${action}`);
    }
  }
  for (const command of commands) {
    const domain = commandDomain(command.id);
    if (!domain || !domains.has(domain)) {
      errors.push(`Registered action has no domain mapping: ${command.id}`);
    }
  }
  for (const entry of getCoverageEntries(commands, data)) {
    const key = `${entry.classification}:${entry.action}`;
    if (seen.has(key)) errors.push(`Duplicate coverage entry: ${key}`);
    seen.add(key);
    if (!entry.classification) {
      errors.push(`Unclassified action: ${entry.action}`);
    }
    if (
      (entry.classification === "ui_only" ||
        entry.classification === "unsupported") &&
      !entry.reason?.trim()
    ) {
      errors.push(
        `Missing reason for ${entry.classification} action: ${entry.action}`
      );
    }
  }
  return errors;
}
