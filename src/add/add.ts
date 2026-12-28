import { createHash } from "node:crypto";
import { createMatcher } from "@/catalog/match";
import type { Proposal } from "@/catalog/proposals";
import type { StructuredCall } from "@/claude/client";
import type { UsageTally } from "@/claude/usage";
import { CliError } from "@/errors";
import { isMapDrop, mapRecipe } from "@/map/mapRecipe";
import { normalizeRecipes } from "@/normalize/normalize";
import type { CatalogEntry } from "@/schema/catalog";
import type { ReviewedRecipe } from "@/schema/reviewed";
import { manual } from "@/sources/manual";
import type { ManualRaw } from "@/sources/manual/raw";
import { formatInstructions } from "@/steps/steps";
import { isNumberedSteps } from "@/steps/words";
import { validateApproved } from "@/validate/validate";
import { extractRecipe } from "./extract";
import { formatRecipe } from "./format";
import { findDuplicate, mergeLines } from "./merge";

const MAX_TEXT = 20_000;
/** Merging can leave a line for Claude, and Claude's answer can reveal another duplicate. */
const MAX_ROUNDS = 3;

/** The files `ingest:add` works on; in memory in tests. */
export type AddStore = {
  raws(): ManualRaw[];
  saveRaw(raw: ManualRaw): void;
  recipes(): ReviewedRecipe[];
  saveRecipe(recipe: ReviewedRecipe): void;
  catalog(): CatalogEntry[];
  proposals(): Proposal[];
  saveCatalog(catalog: CatalogEntry[], proposals: Proposal[]): void;
};

export type AddOptions = {
  store: AddStore;
  call: StructuredCall;
  tally: UsageTally;
  /** Asks the person a yes/no question. Without a terminal it always answers no. */
  confirm: (question: string) => Promise<boolean>;
  log: (line: string) => void;
  /** Overwrite the recipe that has the same title, keeping its id so a load updates it. */
  replace: boolean;
};

/**
 * Adds one recipe from plain text (SPEC §5.8): split, map, normalize, number the steps, then
 * ask the person to approve it. Progress is saved along the way, and running it again with the
 * same text continues where it stopped. Never touches a database.
 */
export async function addRecipe(input: string, options: AddOptions): Promise<ReviewedRecipe> {
  const { store, call, tally, confirm, log } = options;
  const text = input.replace(/^\uFEFF/, "");
  if (text.trim() === "") throw new CliError("The file is empty.");
  if (text.length > MAX_TEXT) throw new CliError(`The file has ${text.length} characters; the limit is ${MAX_TEXT}. One file holds one recipe.`);

  let raw = store.raws().find((r) => r.text === text) ?? (await extractNew(text, options));
  const previous = store.recipes().find((r) => r.sourceId === raw.id);
  if (previous?.status === "approved") {
    log(`"${previous.title}" is already added and approved.`);
    return previous;
  }
  if (previous?.status === "dropped" && !isMapDrop(previous)) {
    throw new CliError(`"${previous.title}" was dropped in review: ${previous.dropReason ?? "no reason given"}.`);
  }

  let recipe = mapRecipe(manual.name, manual.toSourceRecipe(raw), createMatcher(store.catalog()), previous);
  store.saveRecipe(recipe);

  for (let round = 0; round < MAX_ROUNDS; round++) {
    for (let same = findDuplicate(recipe.lines); same; same = findDuplicate(recipe.lines)) {
      const shown = same.map((i) => `"${`${recipe.lines[i]?.sourceName} ${recipe.lines[i]?.sourceMeasure}`.trim()}"`).join(" and ");
      if (!(await confirm(`${shown} are both ${recipe.lines[same[0] ?? 0]?.ingredient}. Merge them into one line?`))) {
        log("Not added: CookFlow stores each ingredient once per recipe. Run the command again to merge them.");
        return recipe;
      }
      ({ raw, recipe } = mergeLines(raw, recipe, same));
      store.saveRaw(raw);
      store.saveRecipe(recipe);
    }
    if (!recipe.lines.some((l) => l.quantity === null && l.method === null)) break;
    log("Matching ingredients with Claude...");
    const result = await normalizeRecipes(
      { recipes: [recipe], catalog: store.catalog(), proposals: store.proposals() },
      {
        call,
        tally,
        log,
        save: (state) => {
          store.saveCatalog(state.catalog, state.proposals);
          for (const r of state.recipes) store.saveRecipe(r);
        },
      },
    );
    recipe = result.recipes[0] ?? recipe;
  }
  if (findDuplicate(recipe.lines)) {
    log("Two lines are still the same ingredient. Run the command again to merge them.");
    return recipe;
  }

  if (!isNumberedSteps(recipe.instructions)) {
    log("Numbering the steps with Claude...");
    const { instructions } = raw;
    const result = await formatInstructions([recipe], {
      call,
      tally,
      log,
      original: () => instructions,
      save: (recipes) => recipes.forEach((r) => store.saveRecipe(r)),
    });
    recipe = result.recipes[0] ?? recipe;
  }

  log(formatRecipe(recipe, store.catalog()));
  return approve(recipe, raw, options);
}

async function extractNew(text: string, { store, call, tally, log, replace }: AddOptions): Promise<ManualRaw> {
  log("Splitting the text with Claude...");
  const { recipe, unused } = await extractRecipe(text, { call, tally, log });
  const sameTitle = store.raws().find((r) => r.title === recipe.title);
  if (sameTitle && !replace) {
    throw new CliError(`"${recipe.title}" was already added from a different text. To overwrite it, run the command again with --replace.`);
  }
  if (!sameTitle && replace) throw new CliError(`--replace: no added recipe is called "${recipe.title}".`);
  const id = sameTitle?.id ?? createHash("sha256").update(text).digest("hex").slice(0, 12);
  const raw: ManualRaw = { id, ...recipe, merges: [] };
  store.saveRaw(raw);
  // The old mapping belongs to the old text.
  if (sameTitle) store.saveRecipe(mapRecipe(manual.name, manual.toSourceRecipe(raw), createMatcher(store.catalog())));
  if (unused.length > 0) log(`Left out of the recipe:\n${unused.map((l) => `  ${l}`).join("\n")}`);
  return raw;
}

/** Reviews the new ingredients, then the recipe. Anything but a yes leaves it pending. */
async function approve(recipe: ReviewedRecipe, raw: ManualRaw, { store, confirm, log }: AddOptions): Promise<ReviewedRecipe> {
  const unmapped = recipe.lines.filter((l) => l.ingredient === null || l.quantity === null);
  if (unmapped.length > 0) {
    log(`Pending: fix ${unmapped.map((l) => `"${l.sourceName}"`).join(", ")} in data/manual/recipes.json (set "method": "manual"), then run the command again.`);
    return recipe;
  }

  const used = new Set(recipe.lines.map((l) => l.ingredient));
  const reviewed = new Set<string>();
  for (const entry of store.catalog().filter((e) => !e.reviewed && used.has(e.name))) {
    const kind = `measured in ${entry.unit}${entry.isStaple ? ", a staple (tracked as have / don't have, not by amount)" : ""}`;
    if (!(await confirm(`New ingredient "${entry.name}", ${kind}. Correct? (the unit can't change after loading)`))) {
      log(`Pending: fix "${entry.name}" in data/ingredients.json and set "reviewed": true, then run the command again.`);
      return recipe;
    }
    reviewed.add(entry.name);
  }

  const catalog = store.catalog().map((e) => (reviewed.has(e.name) ? { ...e, reviewed: true } : e));
  const approved: ReviewedRecipe = { ...recipe, status: "approved", dropReason: null };
  const problems = validateApproved(manual.name, [approved], catalog, () => manual.toSourceRecipe(raw));
  if (problems.length > 0) {
    throw new CliError(`Can't be approved yet:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
  }
  if (raw.unlisted.length > 0) {
    log(`Warning: the method uses ${raw.unlisted.map((u) => `"${u}"`).join(", ")}, but the ingredient list doesn't have it. The planner won't know the recipe needs it.`);
    log("To add it, answer no, edit the text, and run the command again with --replace.");
  }
  if (!(await confirm(`Approve "${recipe.title}"?`))) {
    log("Pending: edit data/manual/recipes.json if something is wrong, then run the command again.");
    return recipe;
  }
  if (reviewed.size > 0) store.saveCatalog(catalog, store.proposals());
  store.saveRecipe(approved);
  return approved;
}
