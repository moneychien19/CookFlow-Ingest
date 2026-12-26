import { describe, expect, it } from "vitest";
import { checkExtraction, type ExtractReply } from "./extract";

const text = "番茄炒蛋\n2人份\n\n材料\n番茄 2 顆\n3 顆雞蛋，打散\n鹽、糖各 1 小匙\n\n作法\n1. 番茄切塊。\n2. 炒熟。\n照片：小明";
const good: ExtractReply = {
  title: "番茄炒蛋",
  servings: 2,
  vegetarian: true,
  ingredients: [
    { line: 5, name: "番茄", measure: "2 顆" },
    { line: 6, name: "雞蛋", measure: "3 顆 打散" },
    { line: 7, name: "鹽", measure: "1 小匙" },
    { line: 7, name: "糖", measure: "1 小匙" },
  ],
  instructions: [{ first: 10, last: 11 }],
  unlisted: [],
};
const problems = (source: string, reply: ExtractReply) => {
  const result = checkExtraction(source, reply);
  return result.ok ? [] : result.problems;
};
const oneLine = (line: string, name: string, measure: string) =>
  problems(`Dish\n${line}\nCook.`, { title: "Dish", servings: null, vegetarian: false, ingredients: [{ line: 2, name, measure }], instructions: [{ first: 3, last: 3 }], unlisted: [] });

describe("checkExtraction", () => {
  it("cuts the method from the text and lists the lines it left out", () => {
    const result = checkExtraction(text, good);
    expect(result).toMatchObject({ ok: true, unused: ["2人份", "材料", "作法", "照片：小明"] });
    expect(result.ok && result.recipe.instructions).toBe("1. 番茄切塊。\n2. 炒熟。");
    expect(result.ok && result.recipe.lines).toHaveLength(4);
  });

  it.each([
    ["1.5 cups rice", "rice", "1.5 cups"],
    ["1. 2 onions, chopped", "onions", "2 chopped"],
    ["1½ onions", "onions", "1½"],
  ])("accepts %j", (line, name, measure) => {
    expect(oneLine(line, name, measure)).toEqual([]);
  });

  it.each([
    ["a translated name", "番茄 2 顆", "tomato", "2 顆"],
    ["a changed amount", "12 eggs", "eggs", "1"],
    ["a lost fraction", "1 1/2 cups rice", "rice", "1 cups"],
    ["a lost unicode fraction", "1½ cups rice", "rice", "1 cups"],
    ["an invented amount", "salt", "salt", "1 tsp"],
  ])("rejects %s", (_, line, name, measure) => {
    expect(oneLine(line, name, measure)).not.toEqual([]);
  });

  it("keeps unlisted foods only if the method has them and the list doesn't", () => {
    const source = text.replace("炒熟。", "加蔥花炒熟。");
    const result = checkExtraction(source, { ...good, unlisted: ["蔥花", "蔥花", "番茄", "米酒", ""] });
    expect(result).toMatchObject({ ok: true, recipe: { unlisted: ["蔥花"] } });
  });

  it("rejects a missing method, a title that isn't there, and line numbers out of range", () => {
    expect(problems(text, { ...good, instructions: [] })).toEqual(["no cooking method"]);
    expect(problems(text, { ...good, title: "Tomato eggs" })).toEqual(['title "Tomato eggs" isn\'t in the text']);
    expect(problems(text, { ...good, instructions: [{ first: 10, last: 99 }] })).toHaveLength(1);
  });
});
