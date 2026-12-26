import { existsSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { addRecipe, type AddStore } from "@/add/add";
import { readProposals, writeProposals } from "@/catalog/proposals";
import { createStructuredCall } from "@/claude/client";
import { UsageTally } from "@/claude/usage";
import { CliError } from "@/errors";
import { readCatalog, readRecipes, writeCatalog, writeRecipes } from "@/io/dataFiles";
import { CATALOG_PATH, PROPOSALS_PATH, recipesPath } from "@/io/paths";
import { manual } from "@/sources/manual";
import { RawCache } from "@/sources/rawCache";
import { parseCliArgs } from "./args";
import { runCli } from "./run";

await runCli(async () => {
  const { file, replace } = parseCliArgs("add", process.argv.slice(2));
  const tally = new UsageTally();
  const recipe = await addRecipe(readText(file), {
    store: fileStore(),
    call: createStructuredCall(),
    tally,
    confirm,
    log: console.log,
    replace,
  });

  if (tally.requests > 0) console.log(tally.summary());
  if (recipe.status === "approved") {
    console.log(`\nApproved, saved in ${recipesPath(manual.name)}. No database was changed.`);
    console.log("Next, load it into dev: npm run ingest:load -- manual");
  } else {
    console.log("\nSaved, not approved.");
    if (!process.stdin.isTTY) console.log("Approving needs a terminal: run the same command in one.");
  }
});

function readText(file: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch (err) {
    throw new CliError(`${file}: can't read file (${(err as Error).message})`);
  }
}

async function confirm(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) return false;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^y(es)?$/i.test((await rl.question(`${question} [y/N] `)).trim());
  } finally {
    rl.close();
  }
}

function fileStore(): AddStore {
  const cache = new RawCache(manual);
  const path = recipesPath(manual.name);
  const recipes = () => (existsSync(path) ? readRecipes(path) : []);
  return {
    raws: () => cache.ids().map((id) => cache.read(id)),
    saveRaw: (raw) => cache.write(raw.id, raw),
    recipes,
    saveRecipe: (recipe) => writeRecipes(path, [...recipes().filter((r) => r.sourceId !== recipe.sourceId), recipe]),
    catalog: () => readCatalog(CATALOG_PATH),
    proposals: () => readProposals(PROPOSALS_PATH),
    saveCatalog: (catalog, proposals) => {
      writeCatalog(CATALOG_PATH, catalog);
      writeProposals(PROPOSALS_PATH, proposals);
    },
  };
}
