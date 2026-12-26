import { describe, expect, it } from "vitest";
import type { StructuredCall } from "@/claude/client";
import { UsageTally } from "@/claude/usage";
import type { Proposal } from "@/catalog/proposals";
import type { CatalogEntry } from "@/schema/catalog";
import type { ReviewedRecipe } from "@/schema/reviewed";
import { manual } from "@/sources/manual";
import type { ManualRaw } from "@/sources/manual/raw";
import { validateApproved } from "@/validate/validate";
import { entry } from "../../test/builders";
import { addRecipe, type AddStore } from "./add";
import { extractReply, type ExtractReply } from "./extract";

const usage = { model: "claude-opus-5-5", inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 };

const TEXT = "Onion soup\n1 onion\n1/2 red onion\n2 leeks\nChop. Fry.";
const extraction: ExtractReply = {
  title: "Onion soup",
  servings: null,
  vegetarian: true,
  ingredients: [
    { line: 2, name: "onion", measure: "1" },
    { line: 3, name: "red onion", measure: "1/2" },
    { line: 4, name: "leeks", measure: "2" },
  ],
  instructions: [{ first: 5, last: 5 }],
  unlisted: [],
};

/** Answers the three prompts in turn; `leeks` becomes a new catalog ingredient. */
function fakeClaude(extract: ExtractReply[] = [extraction]) {
  const calls: string[] = [];
  const call = (async ({ user, schema }: { user: string; schema: unknown }) => {
    if (schema === extractReply) {
      calls.push("extract");
      return { output: extract.length > 1 ? extract.shift() : extract[0], usage };
    }
    if (user.startsWith("<title>")) {
      calls.push("steps");
      return { output: { steps: ["Chop.", "Fry."] }, usage };
    }
    calls.push("normalize");
    const ids = user.split("\n").filter((l) => l.startsWith("{")).map((l) => (JSON.parse(l) as { id?: number }).id);
    const lines = ids
      .filter((id) => id !== undefined)
      .map((id) => ({ id, result: "new", ingredient: "leek", unit: "whole", isStaple: false, quantity: 2, note: "2 leeks" }));
    return { output: { lines }, usage };
  }) as StructuredCall;
  return { call, calls };
}

function memoryStore() {
  const data = {
    raws: [] as ManualRaw[],
    recipes: [] as ReviewedRecipe[],
    catalog: [entry("onion", "whole", { aliases: ["red onion"] })] as CatalogEntry[],
    proposals: [] as Proposal[],
  };
  const store: AddStore = {
    raws: () => data.raws,
    saveRaw: (raw) => void (data.raws = [...data.raws.filter((r) => r.id !== raw.id), raw]),
    recipes: () => data.recipes,
    saveRecipe: (recipe) => void (data.recipes = [...data.recipes.filter((r) => r.sourceId !== recipe.sourceId), recipe]),
    catalog: () => data.catalog,
    proposals: () => data.proposals,
    saveCatalog: (catalog, proposals) => void Object.assign(data, { catalog, proposals }),
  };
  return { store, data };
}

const run = (text: string, store: AddStore, call: StructuredCall, answer: (question: string) => boolean = () => true, replace = false) =>
  addRecipe(text, { store, call, tally: new UsageTally(), confirm: async (q) => answer(q), log: () => {}, replace });

describe("addRecipe", () => {
  it("merges duplicates, reviews new ingredients, and approves a recipe that validates", async () => {
    const { store, data } = memoryStore();
    const added = await run(TEXT, store, fakeClaude().call);
    expect(added).toMatchObject({ source: "manual", status: "approved", instructions: "1. Chop.\n2. Fry.", tags: ["vegetarian"] });
    expect(added.lines).toMatchObject([
      { sourceName: "onion / red onion", sourceMeasure: "1 + 1/2", ingredient: "onion", quantity: 1.5, method: "manual" },
      { sourceName: "leeks", ingredient: "leek", quantity: 2, method: "claude" },
    ]);
    expect(data.catalog.find((e) => e.name === "leek")?.reviewed).toBe(true);
    const raw = data.raws[0]!;
    expect(raw).toMatchObject({ text: TEXT, merges: [[0, 1]] });
    expect(validateApproved("manual", data.recipes, data.catalog, () => manual.toSourceRecipe(raw))).toEqual([]);
  });

  it("approves nothing when every answer is no, and picks up from there without asking Claude again", async () => {
    const { store, data } = memoryStore();
    const claude = fakeClaude();
    expect((await run(TEXT, store, claude.call, () => false)).status).toBe("dropped");
    expect((await run(TEXT, store, claude.call, (q) => q.includes("Merge"))).status).toBe("pending");
    expect(data.catalog.find((e) => e.name === "leek")?.reviewed).toBe(false);
    expect((await run(TEXT, store, claude.call)).status).toBe("approved");
    await run(TEXT, store, claude.call);
    expect(claude.calls).toEqual(["extract", "normalize", "steps"]);
  });

  it("warns about foods missing from the ingredient list, also when resumed", async () => {
    const { store } = memoryStore();
    const { call } = fakeClaude([{ ...extraction, unlisted: ["Butter"] }]);
    const text = TEXT.replace("Fry.", "Fry in butter.");
    for (const answer of [false, true]) {
      const logs: string[] = [];
      await addRecipe(text, { store, call, tally: new UsageTally(), confirm: async (q) => answer || !q.startsWith("Approve"), log: (l) => logs.push(l), replace: false });
      expect(logs.join("\n")).toContain('the method uses "Butter"');
    }
  });

  it("asks once more after a rejected split, then gives up without saving", async () => {
    const bad = { ...extraction, title: "Soupe" };
    const retried = memoryStore();
    expect((await run(TEXT, retried.store, fakeClaude([bad, extraction]).call)).status).toBe("approved");
    const failed = memoryStore();
    await expect(run(TEXT, failed.store, fakeClaude([bad]).call)).rejects.toThrow("nothing saved");
    expect(failed.data.raws).toEqual([]);
  });

  it("refuses an edited text with the same title unless --replace, which keeps the id", async () => {
    const { store, data } = memoryStore();
    const first = await run(TEXT, store, fakeClaude().call);
    const edited = TEXT.replace("2 leeks", "2 leeks ");
    await expect(run(edited, store, fakeClaude().call)).rejects.toThrow("--replace");
    const second = await run(edited, store, fakeClaude().call, undefined, true);
    expect(second).toMatchObject({ sourceId: first.sourceId, status: "approved" });
    expect(data.recipes).toHaveLength(1);
    expect(data.raws).toHaveLength(1);
  });
});
