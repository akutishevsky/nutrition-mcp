import type { MealItemValues } from "./meal-items.js";
import { decodeEscapeSequences } from "./normalize.js";

// How text a meal-planning partner may have written is shown. Pure, with no
// Supabase import, because the listing, search, digest and widget builders all
// use it. Text the model reads gets shownDescription/shownItems: one line in
// double quotes, so it reads as data. Structured and widget payloads get
// lineDescription/lineItems: the same one line without the quotes. A row that
// is not marked passes through all four untouched.

/** Text another person may have written, as one line: escape sequences
 *  decoded the way the store decodes them, and line breaks, control characters
 *  and everything invisible gone (bidi controls, tags, variation selectors,
 *  fillers). Joiners and the emoji/text selectors stay, because emoji and some
 *  scripts need them. */
export function oneLine(text: string): string {
    let out = text;
    // Until nothing changes: the store decodes escapes once more on the way
    // in, so what is left must not decode to a line break.
    for (let pass = 0; pass < ONE_LINE_PASSES; pass++) {
        const next = visibleLine(decodeEscapeSequences(out));
        if (next === out) return out;
        out = next;
    }
    return visibleLine(out.replaceAll("\\", ""));
}

// An escaped backslash can hide another escape, one layer per pass, so a chain
// of them would cost a pass per layer: quadratic, on the one thread every user
// shares. Nothing typed nests this deep, so past it the backslashes go, and
// with them anything left to decode.
const ONE_LINE_PASSES = 4;

// Default_Ignorable_Code_Point holds the fillers (U+034F, U+115F, U+3164, …)
// and variation selectors \p{Cf} does not; U+2800 is a blank Braille cell.
const INVISIBLE =
    // eslint-disable-next-line no-misleading-character-class -- lone joiners are the target
    /(?![\u200C\u200D\uFE0E\uFE0F])[\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]/gu;

function visibleLine(text: string): string {
    return text
        .replace(INVISIBLE, "")
        .replace(/[\s\p{Cc}]+/gu, " ")
        .trim();
}

// Under clipDescription's 200 with the quotes on, so a compact line never
// loses the closing one.
const QUOTE_CLIP = 190;

/** oneLine in double quotes; quotes inside become single ones, so the text
 *  cannot end its own quotation. */
export function quoted(text: string, max = QUOTE_CLIP): string {
    const chars = Array.from(oneLine(text).replace(/"/g, "'"));
    return `"${chars.length > max ? `${chars.slice(0, max).join("")}…` : chars.join("")}"`;
}

// Compared in lower case and without a final dot. A list, not a pattern: a
// script without spaces, or words joined by dots, fits a whole sentence into
// one "word". A unit missing here is only shown in quotes.
const PLAIN_UNITS = new Set(
    [
        "% g gr gram grams gm kg mg mcg µg μg ug l dl cl ml liter liters litre litres",
        "oz fl.oz floz lb lbs pound pounds kcal cal kj cm mm in",
        "cup cups glass glasses tbsp tbs tsp tablespoon tablespoons teaspoon teaspoons",
        "pc pcs piece pieces slice slices serving servings portion portions unit units",
        "egg eggs clove cloves bowl bowls plate plates bottle bottles can cans pinch handful scoop scoops",
        // de, nl
        "el tl stk stück scheibe scheiben tasse tassen glas prise stuk stuks plak plakken kop kopje portie",
        // es, fr, it
        "ud uds unidad unidades pieza piezas taza tazas vaso vasos cda cdta cucharada cucharadas cucharadita cucharaditas rebanada rebanadas porción porciones",
        "pièce pièces tranche tranches tasse verre verres càs càc portion portions",
        "pz pezzo pezzi fetta fette tazza tazze bicchiere bicchieri cucchiaio cucchiai cucchiaino cucchiaini porzione porzioni",
        // pl, tr, uk
        "szt sztuka sztuki sztuk łyżka łyżki łyżek łyżeczka łyżeczki łyżeczek szklanka szklanki szklanek plaster plastry porcja porcje",
        "adet dilim bardak kaşık porsiyon gram",
        "г гр кг мг мкг л мл шт штука штуки штук ст.л ч.л склянка склянки чашка чашки скибка скибки порція порції ккал",
        // ja
        "グラム 個 枚 本 杯 切れ 大さじ 小さじ カップ 人前",
    ].flatMap((line) => line.split(" ")),
);

/** A unit the other person wrote. A known one ("g", "ml", "%") stands as it
 *  is; anything else could read as a sentence of this server's, so it is
 *  quoted like a name. */
export function quotedUnit(unit: string): string {
    const text = oneLine(unit);
    const key = text.normalize("NFC").toLowerCase().replace(/\.$/, "");
    return PLAIN_UNITS.has(key) ? text : quoted(text);
}

/** Items whose names and units came from the other person, safe to print. */
export function quotedItems(
    items: readonly MealItemValues[],
): MealItemValues[] {
    return items.map((i) => ({
        ...i,
        name: quoted(i.name),
        unit: i.unit === null ? null : quotedUnit(i.unit),
    }));
}

/** The marks on a meal, saved meal or planned meal. partner_text is a planned
 *  meal the user planned from a partner's text, which is not the same as the
 *  partner putting it on the plan. */
export interface PartnerMarks {
    added_by_partner?: boolean | null;
    partner_text?: boolean | null;
}

/** Whether the row's description and ingredients may be a partner's text. */
export function isPartnerText(row: PartnerMarks): boolean {
    return row.added_by_partner === true || row.partner_text === true;
}

/** A row's description for text the model reads. */
export function shownDescription(
    row: PartnerMarks & { description: string },
): string {
    return isPartnerText(row) ? quoted(row.description) : row.description;
}

/** A row's ingredients for text the model reads. */
export function shownItems<T extends readonly MealItemValues[] | undefined>(
    row: PartnerMarks,
    items: T,
): T | MealItemValues[] {
    return items && isPartnerText(row) ? quotedItems(items) : items;
}

/** A row's description for a structured or widget payload. */
export function lineDescription(
    row: PartnerMarks & { description: string },
): string {
    return isPartnerText(row) ? oneLine(row.description) : row.description;
}

/** A row's ingredients for a structured or widget payload. */
export function lineItems<T extends readonly MealItemValues[] | undefined>(
    row: PartnerMarks,
    items: T,
): T | MealItemValues[] {
    if (!items || !isPartnerText(row)) return items;
    return items.map((i) => ({
        ...i,
        name: oneLine(i.name),
        unit: i.unit === null ? null : oneLine(i.unit) || null,
    }));
}

/** lineItems over the map getMealItems returns, for the meals given. The same
 *  map when none of them is marked. */
export function lineItemsByMeal(
    meals: readonly (PartnerMarks & { id: string })[],
    items: Map<string, MealItemValues[]>,
): Map<string, MealItemValues[]> {
    const marked = meals.filter((m) => items.has(m.id) && isPartnerText(m));
    if (marked.length === 0) return items;
    const out = new Map(items);
    for (const m of marked) out.set(m.id, lineItems(m, items.get(m.id)!));
    return out;
}
