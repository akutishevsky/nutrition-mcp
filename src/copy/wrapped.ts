// Typed UI copy for Nutrition Wrapped, the yearly recap page (public/wrapped.html
// and public/{locale}/wrapped.html, rendered by scripts/gen-wrapped.ts and
// driven by public/wrapped.js).
//
// UI text only, never model-facing: nothing here reaches a tool description,
// a tool result or SERVER_INSTRUCTIONS. Plain text throughout — the generator
// inlines the locale's whole object into the page as JSON
// (`<script type="application/json" id="wrapped-strings">`) and wrapped.js
// only ever sets it with textContent (or draws it on a canvas), so no field
// may carry markup or entities. `{name}` tokens are filled in by wrapped.js;
// a translation must keep every token verbatim. Month and weekday names, the
// hour of day and every number come from Intl in the browser, not from here.
//
// Count-sensitive strings are PluralForms (src/copy/chrome.ts), picked in the
// browser with Intl.PluralRules; only `other` is required.
//
// The product name stays "Wrapped" in every locale ("Nutrition Wrapped").
//
// Do not promise anything the server does not do: the stats are computed on
// request from the visitor's own meals and are not stored, and the share
// picture is drawn in the browser.

import type { SiteLocale } from "../routes.js";
import type { PluralForms } from "./chrome.js";
import { mergeLocaleCopy } from "./merge.js";
import { translationOverlays } from "./translations.js";

export interface WrappedDoc {
    meta: {
        /** `<title>` (the generator appends " — Nutrition MCP"). */
        title: string;
        description: string;
        ogDescription: string;
    };
    /** Shown inside <noscript>: the recap is built by wrapped.js. */
    noScript: string;

    /** The signed-out page (static, indexable). */
    teaser: {
        eyebrow: string;
        title: string;
        lead: string;
        signIn: string;
        /** Under the sign-in button. */
        smallPrint: string;
        /** The sample card beside the hero. */
        sampleLabel: string;
        sampleTitle: string;
        /** Under the sample's 312 days. Picked by that number at build time
         * (Intl.PluralRules in scripts/gen-wrapped.ts). */
        sampleDays: PluralForms;
        /** Beside the sample's 1,046 meals. Picked by that number. */
        sampleMeals: PluralForms;
        /** Beside the sample's 41-day streak. Picked by that number. */
        sampleStreak: PluralForms;
        sampleTopFood: string;
        /** A made-up top food for the sample card. */
        sampleTopFoodName: string;
        /** "What's inside" list under the hero. */
        featuresTitle: string;
        features: string[];
    };

    /** Shown on the teaser inside Instagram, TikTok and other in-app
     * browsers, where Google sign-in and saving a picture often fail. */
    inApp: {
        title: string;
        text: string;
        howTo: string;
    };

    /** While the stats load (aria-live status). */
    loading: string;

    error: {
        title: string;
        unavailable: string;
        rateLimited: string;
        generic: string;
        retry: string;
    };

    notEnough: {
        title: string;
        /** `{days}` logged so far, `{min}` needed. Picked by `{days}`. */
        body: PluralForms;
        /** The same for a year that has ended: `{days}` logged in `{year}`,
         * `{min}` needed. Picked by `{days}`. */
        bodyClosed: PluralForms;
        hint: string;
        /** Under the meter for a year that has ended. `{nextYear}`. */
        hintClosed: string;
        dashboard: string;
    };

    story: {
        /** aria-label of the full-screen recap. */
        ariaLabel: string;
        close: string;
        /** Progress dot: `{n}` of `{total}`. */
        dotLabel: string;
        /** Small hint on the first screen. */
        advanceHint: string;
        /** Next-screen button label. */
        next: string;
    };

    intro: {
        eyebrow: string;
        /** `{year}`. */
        title: string;
        /** A year still in progress. `{year}`. */
        titlePartial: string;
        lead: string;
        leadPartial: string;
    };

    days: {
        eyebrow: string;
        /** Under the big number. Picked by the number of days. */
        label: PluralForms;
        /** `{n}` days in a row. */
        streak: PluralForms;
        /** `{month}` (a month name). */
        bestMonth: string;
    };

    meals: {
        eyebrow: string;
        label: PluralForms;
        /** `{description}` and `{date}`. */
        first: string;
        /** `{n}` meals a day, on average over logged days (1 decimal). */
        perDay: string;
    };

    totals: {
        eyebrow: string;
        /** Under the big calorie number. */
        caloriesLabel: string;
        protein: string;
        water: string;
        carbs: string;
        fat: string;
        caffeine: string;
        fiber: string;
        /** `{n}` cups of coffee (about 95 mg each). */
        coffee: PluralForms;
        /** `{kcal}` and `{protein}` per logged day. */
        perDay: string;
        /** Unit symbols. */
        kcal: string;
        kg: string;
        g: string;
        liters: string;
    };

    topFoods: {
        eyebrow: string;
        title: string;
        /** `{n}` times. */
        times: PluralForms;
    };

    habits: {
        eyebrow: string;
        title: string;
        hourLabel: string;
        weekdayLabel: string;
        /** Plain line under the two tiles. */
        note: string;
    };

    goals: {
        eyebrow: string;
        label: PluralForms;
        /** `{pct}` percent of logged days. */
        share: string;
        chartLabel: string;
        /** `{month}`. */
        best: string;
    };

    weight: {
        eyebrow: string;
        /** The trend went down, up, or stayed within 0.1 of a unit. */
        down: string;
        up: string;
        flat: string;
        /** `{start}` and `{end}`, both with their unit. */
        fromTo: string;
        note: string;
    };

    share: {
        eyebrow: string;
        title: string;
        lead: string;
        share: string;
        download: string;
        /** Feedback after a download. */
        saved: string;
        /** Feedback after the share sheet completed. */
        shared: string;
        /** Title handed to the share sheet. `{year}`. */
        shareTitle: string;
        /** Shown while the picture is drawn. */
        preparing: string;
        /** Shown when the browser could not draw the picture. */
        cardError: string;
        /** Button under cardError that draws it again. */
        cardRetry: string;
        /** Shown on iPhone and iPad. */
        iosHint: string;
        /** alt of the preview image. `{year}`. */
        imageAlt: string;
        replay: string;
        dashboard: string;
    };

    /** Shown after the recap is closed. */
    done: {
        title: string;
        lead: string;
        replay: string;
        dashboard: string;
    };

    /** Text drawn on the share picture. Keep these short (a label that
     * does not fit its tile is shrunk, then cut with an ellipsis). The
     * count labels are picked by the number drawn above them. */
    card: {
        title: string;
        soFar: string;
        days: PluralForms;
        meals: PluralForms;
        streak: PluralForms;
        calories: string;
        protein: string;
        water: string;
        goalDays: PluralForms;
        topFood: string;
    };
}

export const WRAPPED_EN: WrappedDoc = {
    meta: {
        title: "Nutrition Wrapped — your year in food",
        description:
            "Nutrition Wrapped turns a year of meals logged with Nutrition MCP into a short story: days logged, streaks, favorite foods, totals and a picture to share.",
        ogDescription:
            "Your year in nutrition, wrapped: days logged, streaks, favorite foods and a picture to share.",
    },
    noScript:
        "Nutrition Wrapped is put together in your browser, so it needs JavaScript turned on.",

    teaser: {
        eyebrow: "Nutrition Wrapped",
        title: "Your year in food, wrapped",
        lead: "Every meal you logged with your AI assistant adds up to a story. Sign in to see your days logged, longest streak, favorite foods and yearly totals, then share it as a picture.",
        signIn: "Sign in to see yours",
        smallPrint:
            "Your stats are computed when you open the page and never stored. The picture is made in your browser.",
        sampleLabel: "Sample",
        sampleTitle: "Nutrition Wrapped",
        sampleDays: { one: "day logged", other: "days logged" },
        sampleMeals: { one: "meal", other: "meals" },
        sampleStreak: { one: "day streak", other: "day streak" },
        sampleTopFood: "Most logged",
        sampleTopFoodName: "Greek yogurt with berries",
        featuresTitle: "What's inside",
        features: [
            "How many days you logged, and your longest streak",
            "Your most logged foods",
            "Yearly totals for calories, protein and water",
            "When you usually eat, and your busiest day of the week",
            "Days on your calorie goal and your weight trend, if you track them",
        ],
    },

    inApp: {
        title: "Open this in your browser",
        text: "In-app browsers often block signing in and saving pictures.",
        howTo: "Tap the menu (… or ⋮) and choose Open in browser.",
    },

    loading: "Putting your year together…",

    error: {
        title: "Your Wrapped didn't load",
        unavailable: "The service is busy right now. Try again in a moment.",
        rateLimited:
            "Too many requests in a row. Wait a minute, then try again.",
        generic: "Something went wrong while loading your stats.",
        retry: "Try again",
    },

    notEnough: {
        title: "Your story is still being written",
        body: {
            one: "You've logged meals on {days} day so far. Wrapped needs at least {min} days to tell a story.",
            other: "You've logged meals on {days} days so far. Wrapped needs at least {min} days to tell a story.",
        },
        bodyClosed: {
            one: "You logged meals on {days} day in {year}. Wrapped needs at least {min} days to tell a story.",
            other: "You logged meals on {days} days in {year}. Wrapped needs at least {min} days to tell a story.",
        },
        hint: "Keep logging with your assistant and check back soon.",
        hintClosed:
            "Keep logging with your assistant. Your {nextYear} Wrapped opens in December.",
        dashboard: "Open your dashboard",
    },

    story: {
        ariaLabel: "Your Nutrition Wrapped",
        close: "Close",
        dotLabel: "Screen {n} of {total}",
        advanceHint: "Tap or scroll",
        next: "Next",
    },

    intro: {
        eyebrow: "Nutrition Wrapped",
        title: "Your {year} Wrapped",
        titlePartial: "Your {year} so far",
        lead: "A look back at a year of meals, logged one conversation at a time.",
        leadPartial:
            "The year isn't over yet, but here's how it's going so far.",
    },

    days: {
        eyebrow: "Showing up",
        label: { one: "day logged", other: "days logged" },
        streak: {
            one: "Longest streak: {n} day",
            other: "Longest streak: {n} days in a row",
        },
        bestMonth: "Your most consistent month: {month}",
    },

    meals: {
        eyebrow: "Meals",
        label: { one: "meal logged", other: "meals logged" },
        first: "It all started with {description} on {date}.",
        perDay: "About {n} meals on a logged day",
    },

    totals: {
        eyebrow: "Adding it all up",
        caloriesLabel: "calories logged",
        protein: "protein",
        water: "water",
        carbs: "carbs",
        fat: "fat",
        caffeine: "caffeine",
        fiber: "fiber",
        coffee: {
            one: "about {n} cup of coffee",
            other: "about {n} cups of coffee",
        },
        perDay: "That's about {kcal} kcal and {protein} g of protein on a logged day.",
        kcal: "kcal",
        kg: "kg",
        g: "g",
        liters: "L",
    },

    topFoods: {
        eyebrow: "On repeat",
        title: "Your most logged foods",
        times: { one: "{n} time", other: "{n} times" },
    },

    habits: {
        eyebrow: "Your rhythm",
        title: "When you eat",
        hourLabel: "Most meals around",
        weekdayLabel: "Busiest day",
        note: "Based on the times your meals were logged.",
    },

    goals: {
        eyebrow: "Goals",
        label: {
            one: "day on your calorie goal",
            other: "days on your calorie goal",
        },
        share: "{pct}% of the days you logged",
        chartLabel: "Days logged by month",
        best: "Best month: {month}",
    },

    weight: {
        eyebrow: "Weight trend",
        down: "Your trend went down",
        up: "Your trend went up",
        flat: "Your trend held steady",
        fromTo: "From {start} to {end}, smoothed over daily weigh-ins.",
        note: "Trend weight evens out day-to-day swings.",
    },

    share: {
        eyebrow: "That's a wrap",
        title: "Share your year",
        lead: "Here's your year on one picture, ready for your story or a group chat.",
        share: "Share",
        download: "Download picture",
        saved: "Picture saved",
        shared: "Shared",
        shareTitle: "My Nutrition Wrapped {year}",
        preparing: "Drawing your picture…",
        cardError: "Your picture couldn't be drawn in this browser.",
        cardRetry: "Draw it again",
        iosHint:
            "You can also press and hold the picture to save it to Photos.",
        imageAlt: "Your Nutrition Wrapped {year} picture",
        replay: "Watch again",
        dashboard: "Open dashboard",
    },

    done: {
        title: "Your Wrapped is ready",
        lead: "Watch it again any time this year.",
        replay: "Watch again",
        dashboard: "Open dashboard",
    },

    card: {
        title: "Nutrition Wrapped",
        soFar: "so far",
        days: { one: "day logged", other: "days logged" },
        meals: { one: "meal", other: "meals" },
        streak: { one: "day streak", other: "day streak" },
        calories: "kcal",
        protein: "kg protein",
        water: "L water",
        goalDays: { one: "goal day", other: "goal days" },
        topFood: "Most logged",
    },
};

export const WRAPPED: Record<SiteLocale, WrappedDoc> = mergeLocaleCopy<
    SiteLocale,
    WrappedDoc
>(WRAPPED_EN, translationOverlays("wrapped"));

export function wrappedFor(locale: SiteLocale): WrappedDoc {
    return WRAPPED[locale] ?? WRAPPED_EN;
}
