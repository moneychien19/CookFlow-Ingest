import { statusFor } from "@/map/mapRecipe";
import type { ReviewedLine, ReviewedRecipe } from "@/schema/reviewed";
import { lineGroups, manual } from "@/sources/manual";
import type { ManualRaw } from "@/sources/manual/raw";

/** Indexes of the lines that share an ingredient, for the first ingredient listed twice, or null. */
export function findDuplicate(lines: ReviewedLine[]): number[] | null {
  for (const { ingredient } of lines) {
    if (ingredient === null) continue;
    const same = lines.flatMap((l, i) => (l.ingredient === ingredient ? [i] : []));
    if (same.length > 1) return same;
  }
  return null;
}

/**
 * Joins lines of the same ingredient into one (the SPEC §5.4 duplicate, kept instead of
 * dropped). The raw record remembers which lines were joined, so validation still compares
 * the recipe with the raw cache. Quantities are added up; if one is missing, the joined line
 * goes to Claude with its full measure ("1 + a handful").
 */
export function mergeLines(raw: ManualRaw, recipe: ReviewedRecipe, indexes: number[]): { raw: ManualRaw; recipe: ReviewedRecipe } {
  const groups = lineGroups(raw);
  const joined = indexes.flatMap((i) => groups[i] ?? []);
  const merges = [...raw.merges.filter((g) => !g.some((i) => joined.includes(i))), joined];
  const merged: ManualRaw = { ...raw, merges };

  const first = Math.min(...indexes);
  const parts = indexes.flatMap((i) => recipe.lines[i] ?? []);
  const quantities = parts.flatMap((l) => (l.quantity === null ? [] : [l.quantity]));
  const complete = quantities.length === parts.length;
  const source = manual.toSourceRecipe(merged).lines[first];
  const line: ReviewedLine = {
    sourceName: source?.name ?? "",
    sourceMeasure: source?.measure ?? "",
    ingredient: parts[0]?.ingredient ?? null,
    quantity: complete ? Math.round(quantities.reduce((a, b) => a + b, 0) * 100) / 100 : null,
    method: complete ? "manual" : null,
    note: complete ? `merged ${parts.length} lines: ${quantities.join(" + ")}` : `merged ${parts.length} lines, not all had a quantity`,
  };
  const lines = recipe.lines.flatMap((l, i) => (i === first ? [line] : indexes.includes(i) ? [] : [l]));
  return { raw: merged, recipe: { ...recipe, ...statusFor(lines), lines } };
}
