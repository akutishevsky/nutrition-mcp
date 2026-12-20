// Typed UI copy for the meal partner page (public/partner.html and
// public/{locale}/partner.html, rendered by scripts/gen-partner.ts and driven
// by public/partner.js): invite a partner, accept an invite, see the pairing,
// rename the partner, disconnect.
//
// UI text only, never model-facing. Plain text throughout: the generator
// inlines the locale's whole object into the page as JSON
// (`<script type="application/json" id="partner-strings">`) and partner.js
// only ever sets it with textContent, so no field may carry markup or
// entities. `{name}`-style tokens are filled in by partner.js; a translation
// must keep every token verbatim.
//
// The `shared` lists are the promise the page makes before someone accepts.
// They describe what getPartnerMealPlan (src/db/partners.ts) returns and what
// the migration 20261219120000_meal_partners.sql allows; change them only
// together with that code and the privacy policy.

import type { SiteLocale } from "../routes.js";
import { mergeLocaleCopy } from "./merge.js";
import { translationOverlays } from "./translations.js";

export interface PartnerDoc {
    meta: {
        /** `<title>`. */
        title: string;
        description: string;
    };
    /** Shown inside <noscript>: the page is built by partner.js. */
    noScript: string;
    /** The small line over the title; the page's h1 and the lead under it. */
    eyebrow: string;
    title: string;
    lead: string;
    loading: string;

    signedOut: {
        title: string;
        body: string;
        /** The same panel when the visitor came from an invite link. */
        inviteTitle: string;
        inviteBody: string;
        /** Added when the browser keeps nothing for this site, so the link
         * has to be opened a second time after sign-in. */
        openAgain: string;
        button: string;
    };

    /** Not paired, no live link: make one. */
    create: {
        title: string;
        body: string;
        nameLabel: string;
        nameHint: string;
        button: string;
        busy: string;
    };

    /** A link was made. `ready*` while this page still holds the link;
     * `waiting*` after a reload, when only its expiry is known. */
    invite: {
        readyTitle: string;
        readyBody: string;
        waitingTitle: string;
        waitingBody: string;
        linkLabel: string;
        copy: string;
        copied: string;
        copyFailed: string;
        share: string;
        /** The message handed to the phone's share sheet with the link. */
        shareText: string;
        /** `{date}` is a date with a time, in the browser's timezone. */
        expires: string;
        newLink: string;
        newLinkHint: string;
        cancel: string;
        /** Announced once the link is cancelled. */
        cancelled: string;
    };

    accept: {
        /** `{name}` is the name the inviter gave. */
        title: string;
        body: string;
        nameLabel: string;
        nameHint: string;
        button: string;
        busy: string;
        notNow: string;
        expires: string;
    };

    /** What each side sees, can do and cannot see. */
    shared: {
        title: string;
        see: { title: string; items: string[] };
        can: { title: string; items: string[] };
        private: { title: string; items: string[] };
    };

    paired: {
        /** `{name}` is the partner's name. */
        title: string;
        /** `{date}` is a long date. */
        since: string;
        /** Shown once, the first time the inviter opens the page after the
         * other person accepted. */
        newTitle: string;
        newBody: string;
        trySaying: string;
        /** Example chat messages, with their quotation marks. */
        examples: string[];
        dashboard: string;
        /** An invite link was opened while already paired. */
        inviteTitle: string;
        inviteBody: string;
        inviteDismiss: string;
    };

    rename: {
        button: string;
        label: string;
        hint: string;
        save: string;
        busy: string;
        cancel: string;
        /** Announced after a rename. */
        saved: string;
    };

    disconnect: {
        button: string;
        /** The inline confirm step. `{name}` is the partner's name. */
        title: string;
        body: string;
        confirm: string;
        busy: string;
        cancel: string;
        /** Announced after a disconnect. */
        done: string;
    };

    errors: {
        /** Unknown, expired, cancelled or used link. */
        invalidTitle: string;
        invalidBody: string;
        ownTitle: string;
        ownBody: string;
        /** Leaves an invite error for the normal page. */
        continue: string;
        /** The page could not load at all. */
        loadTitle: string;
        retry: string;
        unavailable: string;
        rateLimited: string;
        generic: string;
        /** Over the panels, after a button press was not carried out because the
         * browser has signed in again or the pairing has changed. */
        outdated: string;
        /** Under the name field. */
        nameRequired: string;
        nameInvalid: string;
    };
}

export const PARTNER_EN: PartnerDoc = {
    meta: {
        title: "Nutrition MCP — Meal partner",
        description:
            "Connect with one other person to see and plan meals together in Nutrition MCP.",
    },
    noScript:
        "This page needs JavaScript. Turn it on, then open the page again.",
    eyebrow: "Plan together",
    title: "Meal partner",
    lead: "Connect with one person you eat with. You see each other's meal plans and can add meals to them.",
    loading: "Loading…",

    signedOut: {
        title: "Sign in to plan together",
        body: "Use the account you connected to your AI assistant.",
        inviteTitle: "You have an invite",
        inviteBody:
            "Someone wants to plan meals with you. Sign in or create an account to see who it is. Nothing is shared until you accept.",
        openAgain:
            "Your browser isn't saving data for this site, so open the invite link again after you sign in.",
        button: "Sign in",
    },

    create: {
        title: "Invite your partner",
        body: "Make a link and send it to them. You're connected only after they accept.",
        nameLabel: "Your name",
        nameHint: "Your partner will see this name.",
        button: "Create invite link",
        busy: "Creating…",
    },

    invite: {
        readyTitle: "Your link is ready",
        readyBody:
            "Send it only to your partner. Copy it now: the link is shown just once.",
        waitingTitle: "Waiting for your partner",
        waitingBody:
            "Your invite link still works. We can't show it again, so make a new one if you lost it.",
        linkLabel: "Invite link",
        copy: "Copy link",
        copied: "Copied",
        copyFailed: "Couldn't copy. Select the link and copy it yourself.",
        share: "Share",
        shareText: "Let's plan our meals together on Nutrition MCP.",
        expires: "Works once, until {date}.",
        newLink: "Make a new link",
        newLinkHint: "Making a new link turns this one off.",
        cancel: "Cancel invite",
        cancelled: "Invite cancelled. The link no longer works.",
    },

    accept: {
        title: "{name} wants to plan meals with you",
        body: "Accept only if you know who sent you this link.",
        nameLabel: "Your name",
        nameHint: "{name} will see this name.",
        button: "Accept",
        busy: "Connecting…",
        notNow: "Not now",
        expires: "This invite works until {date}.",
    },

    shared: {
        title: "What you share",
        see: {
            title: "You both see",
            items: [
                "Planned meals: what, when, ingredients and nutrition",
                "Goals for calories, protein, carbs and fat",
            ],
        },
        can: {
            title: "You both can",
            items: [
                "Add meals to the other's plan",
                "Remove planned meals you added there",
            ],
        },
        private: {
            title: "Stays private",
            items: [
                "Meals you've logged, and your notes",
                "Weight, measurements, water, activity and sleep",
                "Saved meals, other goals and your email",
            ],
        },
    },

    paired: {
        title: "You're planning with {name}",
        since: "Connected since {date}",
        newTitle: "{name} accepted your invite",
        newBody:
            "You can now see each other's meal plans. Not who you expected? Disconnect below.",
        trySaying: "Try saying to your assistant",
        examples: [
            "“Plan chicken curry for both of us tomorrow at 7 pm”",
            "“What is my partner planning to eat this week?”",
        ],
        dashboard: "Go to dashboard",
        inviteTitle: "You already have a partner",
        inviteBody:
            "You opened an invite link, but you can have only one partner at a time. To use it, disconnect from {name} first.",
        inviteDismiss: "Ignore the invite",
    },

    rename: {
        button: "Change name",
        label: "What you call your partner",
        hint: "Only you see this name.",
        save: "Save",
        busy: "Saving…",
        cancel: "Cancel",
        saved: "Name saved.",
    },

    disconnect: {
        button: "Disconnect",
        title: "Disconnect from {name}?",
        body: "You'll stop seeing each other's plans and goals right away. Meals you planned for each other stay. To connect again, you'll need a new link.",
        confirm: "Yes, disconnect",
        busy: "Disconnecting…",
        cancel: "Stay connected",
        done: "You're disconnected.",
    },

    errors: {
        invalidTitle: "This invite doesn't work",
        invalidBody:
            "The link may have expired, been cancelled or been used already. Ask your partner for a new one.",
        ownTitle: "This is your own invite",
        ownBody:
            "Send the link to your partner. They need to open it and sign in with their own account.",
        continue: "Continue",
        loadTitle: "Couldn't load this page",
        retry: "Try again",
        unavailable:
            "We can't reach the server right now. Try again in a moment.",
        rateLimited: "Too many tries. Wait a minute, then try again.",
        generic: "Something went wrong. Try again.",
        outdated:
            "This page was out of date, so we reloaded it and changed nothing. Check it, then try again.",
        nameRequired: "Enter a name.",
        nameInvalid: "Use a name of 1 to 40 characters.",
    },
};

/** Every locale: the English copy with that locale's `partner` overlay. */
export const PARTNER: Record<SiteLocale, PartnerDoc> = mergeLocaleCopy<
    SiteLocale,
    PartnerDoc
>(PARTNER_EN, translationOverlays("partner"));

export function partnerFor(locale: SiteLocale): PartnerDoc {
    return PARTNER[locale] ?? PARTNER_EN;
}
