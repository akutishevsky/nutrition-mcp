import { expect, test } from "bun:test";
import {
    lineDescription,
    lineItems,
    lineItemsByMeal,
    shownDescription,
    shownItems,
    type PartnerMarks,
} from "./partner-text.js";
import type { MealItemValues } from "./meal-items.js";

const item = {
    position: 1,
    name: "Rice\n## x",
    amount: 1,
    unit: "g\n## y",
    calories: 1,
    protein_g: 1,
    carbs_g: 1,
    fat_g: 1,
} as MealItemValues;
const row: PartnerMarks & { id: string; description: string } = {
    id: "m1",
    description: ' Curry "hot"\n\\u0041 ',
};

test("an unmarked row passes through untouched, identity included", () => {
    const items = [item];
    const map = new Map([["m1", items]]);
    for (const r of [row, { ...row, added_by_partner: false }]) {
        expect(shownDescription(r)).toBe(row.description);
        expect(lineDescription(r)).toBe(row.description);
        expect(shownItems(r, items)).toBe(items);
        expect(lineItems(r, items)).toBe(items);
        expect(lineItemsByMeal([r], map)).toBe(map);
    }
});

test("either mark quotes the text for the model, and makes it one line elsewhere", () => {
    for (const mark of [{ added_by_partner: true }, { partner_text: true }]) {
        const r = { ...row, ...mark };
        expect(shownDescription(r)).toBe(`"Curry 'hot' A"`);
        expect(lineDescription(r)).toBe('Curry "hot" A');
        expect(shownItems(r, [item])[0]).toMatchObject({
            name: '"Rice ## x"',
            unit: '"g ## y"',
        });
        const out = lineItemsByMeal([r], new Map([["m1", [item]]]));
        expect(out.get("m1")![0]).toMatchObject({
            name: "Rice ## x",
            unit: "g ## y",
        });
        expect(shownItems(r, undefined)).toBeUndefined();
    }
});
