// Issue #80 and the auto-mapping gaps found alongside it. An export whose energy column is headed in kilojoules
// ("Energy (kJ)") never auto-mapped, because no kJ spelling was among the
// calories aliases. Calories showed "(not in this file)" and, unless the user
// mapped the column by hand, every row imported without calories — while
// sniffEnergyUnit's header branch, written for exactly these headers, never
// ran. These tests drive the widget's real loadFile path (parse, autoMap,
// unit sniff) and then buildRows, so they check what would be sent.
//
// Same evaluation technique as import-time.test.ts: the real assembled widget
// script with only the `initWidget({…})` bootstrap cut off.
import { test, expect, afterAll } from "bun:test";

// render() and announce() look elements up by id; returning null makes them
// no-ops without pulling in a DOM.
const previousDocument = (globalThis as { document?: unknown }).document;
(globalThis as { document?: unknown }).document = {
    getElementById: () => null,
};
afterAll(() => {
    (globalThis as { document?: unknown }).document = previousDocument;
});

interface Widget {
    S: {
        table: { headers: string[] } | null;
        mapping: Record<string, number>;
        energyUnit: string;
        rows: { calories?: number }[];
        errors: string[];
    };
    loadFile: (file: {
        name: string;
        arrayBuffer: () => Promise<ArrayBuffer>;
    }) => Promise<void>;
    buildRows: () => void;
}

async function freshImportWidget(): Promise<Widget> {
    const { getWidgetHtml } = await import("../../src/widgets");
    const html = await getWidgetHtml("import-meals");
    const script = html.slice(
        html.lastIndexOf("<script>") + "<script>".length,
        html.lastIndexOf("</script>"),
    );
    const boot = script.indexOf("initWidget({");
    if (boot === -1) throw new Error("import-meals bootstrap not found");
    const factory = new Function(
        `${script.slice(0, boot)}
         return { S, loadFile, buildRows };`,
    );
    return factory() as Widget;
}

/** Load `csv` through the widget exactly as a picked file would be. */
async function load(csv: string): Promise<Widget> {
    const w = await freshImportWidget();
    const bytes = new TextEncoder().encode(csv);
    await w.loadFile({
        name: "export.csv",
        arrayBuffer: async () => bytes.buffer as ArrayBuffer,
    });
    expect(w.S.errors).toEqual([]);
    return w;
}

/** Every field the widget auto-mapped, by the header it mapped it to. */
function mapped(w: Widget): Record<string, string> {
    return Object.fromEntries(
        Object.entries(w.S.mapping)
            .filter(([, i]) => i >= 0)
            .map(([k, i]) => [k, w.S.table!.headers[i]!]),
    );
}

/** The header the widget mapped calories to, or null when it mapped none. */
function caloriesHeader(w: Widget): string | null {
    const i = w.S.mapping.calories ?? -1;
    return i >= 0 ? w.S.table!.headers[i]! : null;
}

// 1046 kJ and 2092 kJ are 250 kcal and 500 kcal (1 kcal = 4.184 kJ).
for (const header of [
    "Energy (kJ)",
    "Energy (KJ)",
    "Energy kJ",
    "kJ",
    "Kilojoules",
    "Calories (kJ)",
    "Energie (kJ)",
    "kj",
]) {
    test(`"${header}" maps to calories, is read as kJ and converted`, async () => {
        const w = await load(
            `Date,Food,${header}\n2026-01-15,Porridge,1046\n2026-01-15,Pasta,2092\n`,
        );
        expect(caloriesHeader(w)).toBe(header);
        expect(w.S.energyUnit).toBe("kj");
        w.buildRows();
        expect(w.S.rows.map((r) => r.calories)).toEqual([250, 500]);
    });
}

// Small kJ values, below the magnitude heuristic's 2500 threshold: only the
// header can say kJ here, which is exactly the branch #80 left unreachable.
test("a kJ header wins over small values the magnitude guess would call kcal", async () => {
    const w = await load(
        "Date,Food,Energy (kJ)\n2026-01-15,Apple,397\n2026-01-15,Tea,8\n",
    );
    expect(w.S.energyUnit).toBe("kj");
    w.buildRows();
    expect(w.S.rows.map((r) => r.calories)).toEqual([95, 2]);
});

test("a file with both a kJ and a kcal column maps the kcal one, whichever comes first", async () => {
    for (const headers of [
        ["Energy (kJ)", "Energy (kcal)"],
        ["Energy (kcal)", "Energy (kJ)"],
    ]) {
        const kj = headers[0] === "Energy (kJ)" ? "1046" : "250";
        const kcal = headers[0] === "Energy (kJ)" ? "250" : "1046";
        const w = await load(
            `Date,Food,${headers.join(",")}\n2026-01-15,Porridge,${kj},${kcal}\n`,
        );
        expect(caloriesHeader(w)).toBe("Energy (kcal)");
        expect(w.S.energyUnit).toBe("kcal");
        w.buildRows();
        expect(w.S.rows[0]!.calories).toBe(250);
    }
});

// kcal headers map as kcal: the ones that mapped before (Energy (kcal),
// Calories, Energy, kcal, Calories (kcal)) and the new German ones.
for (const header of [
    "Energy (kcal)",
    "Calories",
    "Energy",
    "kcal",
    "Calories (kcal)",
    "Energie (kcal)",
    "Kalorien (kcal)",
]) {
    test(`"${header}" maps to calories as kcal`, async () => {
        const w = await load(
            `Date,Food,${header}\n2026-01-15,Porridge,250\n2026-01-15,Pasta,500\n`,
        );
        expect(caloriesHeader(w)).toBe(header);
        expect(w.S.energyUnit).toBe("kcal");
        w.buildRows();
        expect(w.S.rows.map((r) => r.calories)).toEqual([250, 500]);
    });
}

test("a file with no energy column still maps none", async () => {
    const w = await load("Date,Food,Protein (g)\n2026-01-15,Porridge,10\n");
    expect(caloriesHeader(w)).toBeNull();
});

// FDDB's German diary export: semicolon-delimited, energy only as "kj", next to
// a "kj_aktivitaeten" (activity) column that must not be taken for it. Column
// names as read by github.com/itobey/fddb-calories-exporter.
test("an FDDB-shaped export maps every column and converts its kJ", async () => {
    const w = await load(
        "datum_tag_monat_jahr_stunde_minute;bezeichnung;interne_id;kj_aktivitaeten;kj;fett_g;kh_g;protein_g;\n" +
            "15.01.2026 08:30;Haferflocken;123;0;1046;5;40;10;\n",
    );
    expect(mapped(w)).toEqual({
        logged_at: "datum_tag_monat_jahr_stunde_minute",
        description: "bezeichnung",
        calories: "kj",
        protein_g: "protein_g",
        carbs_g: "kh_g",
        fat_g: "fett_g",
    });
    expect(w.S.energyUnit).toBe("kj");
    w.buildRows();
    expect(w.S.rows).toEqual([
        {
            source_line: 2,
            logged_at: "2026-01-15 08:30",
            description: "Haferflocken",
            calories: 250,
            protein_g: 10,
            carbs_g: 40,
            fat_g: 5,
        },
    ]);
});

// FatSecret's Russian export (header row from a FatSecret CSV adapter's
// fixtures). Every one of these normalized to "" before, so none mapped.
test("FatSecret's Russian headers map, energy as kcal", async () => {
    const w = await load(
        "Метка,Калории (ккал),Жир (г),Н/жир (г),Углеводы (г),Клетчатка (г),Сахар (г),Белок (г),Натрий (мг),Холестерин (мг),Калий (мг)\n" +
            "15.01.2026,250,10,3,30,5,8,12,400,0,300\n",
    );
    expect(mapped(w)).toEqual({
        calories: "Калории (ккал)",
        fat_g: "Жир (г)",
        saturated_fat_g: "Н/жир (г)",
        carbs_g: "Углеводы (г)",
        fiber_g: "Клетчатка (г)",
        sugar_g: "Сахар (г)",
        protein_g: "Белок (г)",
        sodium_mg: "Натрий (мг)",
    });
    expect(w.S.energyUnit).toBe("kcal");
});

test("FatSecret's short-report headers map too", async () => {
    const w = await load(
        "Метка,Кал ( ккал),Жир( г),Углев( г),Белк( г)\n15.01.2026,250,10,30,12\n",
    );
    expect(mapped(w)).toEqual({
        calories: "Кал ( ккал)",
        fat_g: "Жир( г)",
        carbs_g: "Углев( г)",
        protein_g: "Белк( г)",
    });
});

// Fitbit's legacy export: Body, Foods and Activities tables in one file, each
// under a one-cell title. The title used to become the header, leaving one
// column. Now the Foods table is read: its "Calories In" outscores Body's
// weight columns, and Activities' "Calories Burned" (energy out) maps nothing.
test("a Fitbit export reads its Foods table, not Body or Activities", async () => {
    const w = await load(
        "Body,,,\nDate,Weight,BMI,Fat\n13/06/2018,80,24,20\n\n" +
            'Foods,,,\nDate,Calories In,,\n13/06/2018,100,,\n27/06/2018,"1,644",,\n\n' +
            "Activities,,,\nDate,Calories Burned,Steps,Distance\n13/06/2018,2500,9000,7\n",
    );
    expect(mapped(w)).toEqual({ logged_at: "Date", calories: "Calories In" });
    expect(w.S.energyUnit).toBe("kcal");
    w.buildRows();
    expect(w.S.rows).toEqual([
        { source_line: 7, logged_at: "2018-06-13", calories: 100 },
        { source_line: 8, logged_at: "2018-06-27", calories: 1644 },
    ]);
});
