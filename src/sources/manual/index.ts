import { CliError } from "@/errors";
import type { SourceLine, SourceRecipe } from "@/schema/sourceRecipe";
import type { SourceAdapter } from "@/sources/types";
import { manualRaw, type ManualRaw } from "./raw";

/** For each line of the converted recipe, the indexes of the raw lines it's made of. */
export function lineGroups(raw: ManualRaw): number[][] {
  const groupOf = new Map(raw.merges.flatMap((group) => group.map((i) => [i, group.toSorted((a, b) => a - b)] as const)));
  return raw.lines.flatMap((_, i) => {
    const group = groupOf.get(i) ?? [i];
    return group[0] === i ? [group] : [];
  });
}

/** "onion" "1" and "red onion" "1/2" → "onion / red onion" "1 + 1/2". */
function joinLines(lines: SourceLine[]): SourceLine {
  if (lines.length === 1 && lines[0]) return lines[0];
  return {
    name: [...new Set(lines.map((l) => l.name))].join(" / "),
    measure: lines.map((l) => l.measure).filter((m) => m.trim() !== "").join(" + "),
  };
}

function toSourceRecipe(raw: ManualRaw): SourceRecipe {
  return {
    sourceId: raw.id,
    title: raw.title,
    instructions: raw.instructions,
    imageUrl: null,
    servings: raw.servings,
    tags: raw.vegetarian ? ["vegetarian"] : [],
    lines: lineGroups(raw).map((group) => joinLines(group.flatMap((i) => raw.lines[i] ?? []))),
  };
}

/** Recipes a person adds one at a time with `ingest:add`; there is nothing to fetch. */
export const manual: SourceAdapter<ManualRaw> = {
  name: "manual",
  rawSchema: manualRaw,
  fetch: () => {
    throw new CliError('Source "manual" has nothing to fetch. Add a recipe with: npm run ingest:add -- <file>');
  },
  toSourceRecipe,
};
