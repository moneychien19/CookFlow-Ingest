import type { CatalogEntry } from "@/schema/catalog";
import type { ReviewedRecipe } from "@/schema/reviewed";

/** The mapped recipe as shown before the person approves it. */
export function formatRecipe(recipe: ReviewedRecipe, catalog: CatalogEntry[]): string {
  const units = new Map(catalog.map((e) => [e.name, e]));
  const lines = recipe.lines.map((l) => {
    const entry = l.ingredient ? units.get(l.ingredient) : undefined;
    const target = l.ingredient === null ? "?" : `${l.ingredient}, ${l.quantity ?? "?"} ${entry?.unit ?? ""}${entry?.isStaple ? " (staple)" : ""}`;
    return `  ${`${l.sourceName} ${l.sourceMeasure}`.trim()}  →  ${target}${l.note ? `   [${l.note}]` : ""}`;
  });
  return [
    `\n${recipe.title}`,
    `Servings: ${recipe.servings ?? "not given"}   Vegetarian: ${recipe.tags.includes("vegetarian") ? "yes" : "no"}`,
    "\nIngredients:",
    ...lines,
    "\nMethod:",
    ...recipe.instructions.split("\n").map((l) => `  ${l}`),
    "",
  ].join("\n");
}
