import { z } from "zod";
import { sourceLine } from "@/schema/sourceRecipe";

/**
 * One recipe a person added with `ingest:add` (SPEC §5.8). `text` is the file as they wrote
 * it; the other fields are pieces of it that Claude picked out and code checked against it.
 */
export const manualRaw = z
  .strictObject({
    id: z.string().regex(/^[a-f0-9]{12}$/, "12 hex characters"),
    text: z.string().min(1),
    title: z.string().min(1),
    servings: z.int().positive().nullable(),
    vegetarian: z.boolean(),
    lines: z.array(sourceLine).min(1),
    instructions: z.string().min(1),
    /** Foods the method uses that the ingredient list doesn't have; shown before approval. */
    unlisted: z.array(z.string()).default([]),
    /** Groups of `lines` indexes that are the same ingredient, joined into one line on conversion. */
    merges: z.array(z.array(z.int().nonnegative()).min(2)),
  })
  .superRefine((raw, ctx) => {
    const seen = new Set<number>();
    for (const i of raw.merges.flat()) {
      if (i >= raw.lines.length) ctx.addIssue({ code: "custom", path: ["merges"], message: `there is no line ${i}` });
      if (seen.has(i)) ctx.addIssue({ code: "custom", path: ["merges"], message: `line ${i} is merged twice` });
      seen.add(i);
    }
  });

export type ManualRaw = z.infer<typeof manualRaw>;
