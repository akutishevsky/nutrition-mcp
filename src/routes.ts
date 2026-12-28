// Route and locale data for the public site — deliberately free of any
// import that reaches for Supabase credentials or has other side effects
// (unlike src/index.ts and src/export.ts), so this module is safe to import
// directly from src/index.ts, the site generators under scripts/, AND
// tests. Before this existed, src/alt-pages.test.ts had to regex-scrape
// ALT_PAGES out of src/index.ts's source text instead of importing it.

/** Non-English site locales, in the order the language switcher lists them. */
export const LOCALES = [
    "de",
    "es",
    "fr",
    "nl",
    "pl",
    "it",
    "uk",
    "ja",
    "tr",
    "zh",
] as const;
export type Locale = (typeof LOCALES)[number];

/** English plus every translated locale — every language the site ships in. */
export type SiteLocale = "en" | Locale;
export const SITE_LOCALES: readonly SiteLocale[] = ["en", ...LOCALES];

/** Each locale's own name for itself, for the language switcher. */
export const LOCALE_NAMES: Record<SiteLocale, string> = {
    en: "English",
    de: "Deutsch",
    es: "Español",
    fr: "Français",
    nl: "Nederlands",
    pl: "Polski",
    it: "Italiano",
    uk: "Українська",
    ja: "日本語",
    zh: "简体中文",
    tr: "Türkçe",
};

/**
 * The disclosure shown on every translated (non-English) page — AI
 * translation, no human review pass, with a link back to the English
 * original of the *same* page (built by the caller via
 * `pathFor("en", suffix)`, not embedded here, since this map has no access
 * to which page it's rendering on). Keyed by `Locale`, not `SiteLocale`:
 * English structurally can never have a notice about itself, so the type
 * itself rules out ever needing an `en` entry here.
 *
 * `Partial` for the same reason `src/copy/legal.ts`'s `PRIVACY`/`TERMS`
 * are: translation lands one locale at a time. Tighten to the full
 * `Record<Locale, ...>` alongside those once every locale is present.
 */
export const TRANSLATION_NOTICE: Partial<
    Record<Locale, { text: string; linkText: string }>
> = {
    de: {
        text: "Diese Seite wurde mit KI aus dem Englischen übersetzt und wurde nicht von einer Person überprüft.",
        linkText: "Original auf Englisch lesen",
    },
    es: {
        text: "Esta página fue traducida con IA a partir del inglés y no ha sido revisada por una persona.",
        linkText: "Leer el original en inglés",
    },
    fr: {
        text: "Cette page a été traduite avec l'IA à partir de l'anglais et n'a pas été relue par une personne.",
        linkText: "Lire l'original en anglais",
    },
    nl: {
        text: "Deze pagina is met AI vertaald vanuit het Engels en is niet door een mens gecontroleerd.",
        linkText: "Origineel in het Engels lezen",
    },
    pl: {
        text: "Ta strona została przetłumaczona przez sztuczną inteligencję z języka angielskiego i nie została sprawdzona przez człowieka.",
        linkText: "Przeczytaj oryginał po angielsku",
    },
    it: {
        text: "Questa pagina è stata tradotta con l'IA dall'inglese e non è stata rivista da una persona.",
        linkText: "Leggi l'originale in inglese",
    },
    uk: {
        text: "Цю сторінку перекладено за допомогою ШІ з англійської, і її не перевіряла людина.",
        linkText: "Читати оригінал англійською",
    },
    zh: {
        text: "本页由 AI 从英文翻译，未经人工审核。",
        linkText: "阅读英文原文",
    },
    ja: {
        text: "このページはAIによって英語から翻訳されており、人による確認は行われていません。",
        linkText: "英語の原文を読む",
    },
    tr: {
        text: "Bu sayfa yapay zekâ ile İngilizceden çevrildi ve bir kişi tarafından gözden geçirilmedi.",
        linkText: "İngilizce aslını oku",
    },
};

/**
 * The stronger notice the privacy policy and terms carry instead of
 * `TRANSLATION_NOTICE`: these are legal documents translated by AI with no
 * human review, so the translation says the English version is the one that
 * applies and links to it (same page, via `pathFor("en", suffix)`).
 */
export const LEGAL_TRANSLATION_NOTICE: Partial<
    Record<Locale, { text: string; linkText: string }>
> = {
    de: {
        text: "Diese Übersetzung wurde mit KI erstellt und kann Fehler enthalten. Maßgeblich ist die englische Fassung.",
        linkText: "Englische Fassung lesen",
    },
    es: {
        text: "Esta traducción se hizo con IA y puede contener errores. La versión en inglés es la que prevalece.",
        linkText: "Leer la versión en inglés",
    },
    fr: {
        text: "Cette traduction a été réalisée avec l'IA et peut contenir des erreurs. Seule la version anglaise fait foi.",
        linkText: "Lire la version anglaise",
    },
    nl: {
        text: "Deze vertaling is gemaakt met AI en kan fouten bevatten. De Engelse versie is leidend.",
        linkText: "Engelse versie lezen",
    },
    pl: {
        text: "To tłumaczenie powstało przy użyciu AI i może zawierać błędy. Wiążąca jest wersja angielska.",
        linkText: "Przeczytaj wersję angielską",
    },
    it: {
        text: "Questa traduzione è stata realizzata con l'IA e può contenere errori. Fa fede la versione inglese.",
        linkText: "Leggi la versione inglese",
    },
    uk: {
        text: "Цей переклад зроблено за допомогою ШІ, і він може містити помилки. Чинною є англійська версія.",
        linkText: "Читати англійську версію",
    },
    zh: {
        text: "本译文由 AI 生成，可能存在错误。正式条款以英文版为准。",
        linkText: "阅读英文原文",
    },
    ja: {
        text: "この翻訳はAIによるもので、誤りを含む可能性があります。正式な内容は英語版をご確認ください。",
        linkText: "英語版を読む",
    },
    tr: {
        text: "Bu çeviri yapay zekâ ile yapıldı ve hatalar içerebilir. Bağlayıcı olan İngilizce sürümdür.",
        linkText: "İngilizce sürümü oku",
    },
};

/** IETF BCP 47 tag for `<html lang>` — a bare 2-letter code for every locale
 * here, since none needs a region qualifier (no en-US vs en-GB split, etc). */
export const HTML_LANG: Record<SiteLocale, string> = {
    en: "en",
    de: "de",
    es: "es",
    fr: "fr",
    nl: "nl",
    pl: "pl",
    it: "it",
    uk: "uk",
    ja: "ja",
    zh: "zh",
    tr: "tr",
};

/** Open Graph's `og:locale` wants language_TERRITORY, not a bare tag. */
export const OG_LOCALE: Record<SiteLocale, string> = {
    en: "en_US",
    de: "de_DE",
    es: "es_ES",
    fr: "fr_FR",
    nl: "nl_NL",
    pl: "pl_PL",
    it: "it_IT",
    uk: "uk_UA",
    ja: "ja_JP",
    zh: "zh_CN",
    tr: "tr_TR",
};

// The SEO "alternative to X" comparison pages generated by
// scripts/gen-alternatives.ts. Route (no locale prefix) -> file under
// public/alternatives/. Every locale gets the same slug (see PAGE_ROUTES) —
// only the *file* changes per locale, resolved via public/{locale}/....
export const ALT_PAGES: Record<string, string> = {
    "/alternatives": "alternatives/index.html",
    "/myfitnesspal-mcp": "alternatives/myfitnesspal.html",
    "/cronometer-mcp": "alternatives/cronometer.html",
    "/lose-it-mcp": "alternatives/lose-it.html",
    "/macrofactor-mcp": "alternatives/macrofactor.html",
    "/yazio-mcp": "alternatives/yazio.html",
    "/lifesum-mcp": "alternatives/lifesum.html",
};

// Every page on the site that exists in every locale, as a path suffix
// ("" is the home page) -> file suffix under public/ (English, no prefix)
// or public/{locale}/ (every other locale). ALT_PAGES is spread in so it
// stays the single source of truth for the comparison pages — adding one
// there needs no second edit here.
export const PAGE_ROUTES: Record<string, string> = {
    "": "index.html",
    "/tools": "tools.html",
    "/privacy": "privacy.html",
    "/terms": "terms.html",
    // The Apple Health sync setup guide (scripts/gen-apple-health.ts).
    "/apple-health": "apple-health.html",
    // Nutrition Wrapped, the yearly recap (scripts/gen-wrapped.ts,
    // public/wrapped.js). Indexable, but see ANALYTICS_FREE_PAGES.
    "/wrapped": "wrapped.html",
    ...ALT_PAGES,
};

// PAGE_ROUTES suffixes whose pages load no analytics at all (no consent
// banner, no settings button, no gtag/Clarity loader). /wrapped is one
// static page whose signed-in view shows the visitor's own stats, and the
// session cookie is HttpOnly, so the page cannot know before paint whether
// to load analytics — it never does. The consent tests read this set.
export const ANALYTICS_FREE_PAGES: ReadonlySet<string> = new Set(["/wrapped"]);

// Where /dashboard/login may send a browser back to after sign-in: a fixed
// allowlist, never a URL. The key travels as `?return=<key>` and is bound
// into the start cookie's state hash (src/dashboard-auth.ts).
export const RETURN_TARGETS = {
    dashboard: "/dashboard",
    wrapped: "/wrapped",
    partner: "/partner",
} as const;
export type ReturnTarget = keyof typeof RETURN_TARGETS;

/** The site-relative path a sign-in returns to, e.g. ("de", "wrapped") ->
 * "/de/wrapped". */
export function returnPath(locale: SiteLocale, target: ReturnTarget): string {
    return pathFor(locale, RETURN_TARGETS[target]);
}

// Signed-in app pages, same shape as PAGE_ROUTES (path suffix -> file under
// public/ or public/{locale}/) and served in every locale the same way, but
// deliberately kept OUT of PAGE_ROUTES: they are noindex (meta tag and
// X-Robots-Tag header), carry no analytics, and have no sitemap entry or
// hreflang set, and every PAGE_ROUTES walker (sitemap, consent, hreflang
// tests) assumes the opposite. A signed-out visit is redirected to sign-in
// by src/index.ts before the file is read, except on SIGNED_OUT_APP_PAGES.
export const APP_PAGE_ROUTES: Record<string, string> = {
    // The web dashboard (scripts/gen-dashboard.ts, public/dashboard.js).
    "/dashboard": "dashboard.html",
    // Meal-planning partners (scripts/gen-partner.ts, public/partner.js).
    "/partner": "partner.html",
};

// APP_PAGE_ROUTES suffixes served to a signed-out visitor too, instead of the
// redirect to sign-in. A partner invite link carries its token in the URL
// fragment, which the server never sees: partner.js has to read it and put it
// away before it sends the visitor to sign in.
export const SIGNED_OUT_APP_PAGES: ReadonlySet<string> = new Set(["/partner"]);

export const SITE = "https://nutrition-mcp.com";

/** The site-relative path to a whole page (a PAGE_ROUTES key: "" for home,
 * "/tools", ...) in a given locale — "" + "de" -> "/de", "/tools" + "en"
 * -> "/tools". No trailing slash, matching every route registration. */
export function pathFor(locale: SiteLocale, suffix: string): string {
    const prefix = locale === "en" ? "" : `/${locale}`;
    return `${prefix}${suffix}` || "/";
}

/** The site-relative path to a same-page anchor on the locale's home page
 * — hashPath("de", "how") -> "/de#how", hashPath("en", "how") -> "/#how".
 * Deliberately not just `pathFor(locale, "/#" + id)`: that would insert an
 * extra "/" before the "#" for every non-English locale (prefix already
 * ends the path; the hash rides directly on it, not on a second slash). */
export function hashPath(locale: SiteLocale, id: string): string {
    return `${pathFor(locale, "")}#${id}`;
}

/** The canonical URL for a page suffix (see PAGE_ROUTES keys) in a given
 * locale. No trailing slash on any of them — matches every existing
 * canonical/route on the site ("https://nutrition-mcp.com", ".../tools").
 * Deliberately NOT built from pathFor(): pathFor falls back to "/" for the
 * empty (home) suffix because an <a href=""> would mean "this page", but
 * that fallback would leave the English home canonical as
 * "https://nutrition-mcp.com/" — a trailing slash the rest of the site's
 * canonicals don't have. */
export function urlFor(locale: SiteLocale, suffix: string): string {
    const prefix = locale === "en" ? "" : `/${locale}`;
    return `${SITE}${prefix}${suffix}`;
}
