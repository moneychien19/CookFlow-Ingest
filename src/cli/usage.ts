/** The `npm run ingest:<stage>` commands (SPEC §4). */
const STAGES = {
  add: "npm run ingest:add -- <file> [--replace]",
  fetch: "npm run ingest:fetch -- <source> [--limit <n>]",
  map: "npm run ingest:map -- <source>",
  normalize: "npm run ingest:normalize -- <source> [--limit <recipes>] [--max-requests <n>]",
  steps: "npm run ingest:steps -- <source> [--only <id,id,...>] [--limit <recipes>] [--max-requests <n>]",
  load: "npm run ingest:load -- <source> [--prod] [--dry-run]",
  report: "npm run ingest:report -- <source>",
} as const;

export type Stage = keyof typeof STAGES;

export function usage(stage: Stage): string {
  return `Usage: ${STAGES[stage]}`;
}

/** Placeholder for stages that aren't built yet: prints usage and exits 1. */
export function notImplemented(stage: Stage): never {
  console.error(`ingest:${stage} isn't implemented yet.\n${usage(stage)}`);
  process.exit(1);
}
