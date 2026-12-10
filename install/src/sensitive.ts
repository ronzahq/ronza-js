/**
 * Sign-in, payment and administrator pages: pages that show passwords, payment details or other people's data.
 *
 * A chat agent's script should not run on such a page unless the person who owns the website decides that it
 * should, so the installer leaves these pages out of its plan and names them, each with the reason. The whole rule
 * is in this file. A page is one of them by what it IS:
 *
 *   1. What is in it, whatever it is called. A password field, a payment card field or a one-time-code field makes
 *      a page a sign-in or payment page: a home page that holds the login form is one.
 *   2. A name that leaves no doubt (`STRONG_WORDS` below, and pairs such as `reset-password`), as a whole part of
 *      a folder or file name. A path is split at `/`, and each name at `_`, `-`, `.`, any other character that is
 *      not a letter or a digit, and where a capital letter starts a new word (`resetPassword`). So `login.html`,
 *      `frontend_login.pug` and `admin/users.html` are such pages, and `designing.html` is not.
 *
 * Words that ordinary pages have in their names too are deliberately NOT in the list: password, passwd, reset,
 * forgot, verify, card, pay, payment, payments, billing, invoice, invoices, subscription, account, dashboard. A page
 * called `password-generator/index.html`, `css-cookbook/card.html` or `landing/subscription.astro` is a demo or a
 * marketing page far more often than a payment page. Such a page is left out only when rule 1 finds a field in it,
 * and then the field is the reason.
 *
 * The guess is allowed to be wrong in one direction: a page left out by mistake costs nothing, because it is named
 * in the plan with its reason and the person can add the line by hand (or run again with
 * `--include-sensitive-pages`). A page that got the script by mistake would be the costly one.
 */

/** What a page is said to be, for each word that says it by itself. */
const STRONG_WORDS: ReadonlyMap<string, string> = new Map([
    ...['login', 'signin', 'logout', 'signup', 'register', 'registration', '2fa', 'mfa', 'otp'].map((word) => [word, 'sign-in'] as const),
    ['checkout', 'checkout'],
    ...['admin', 'administrator', 'superuser', 'superusers', 'impersonate', 'backend'].map((word) => [word, 'administrator'] as const),
]);

/** Two parts that are one of the words together, however they are joined: `sign-in`, `sign_up`, `SignIn`, `reset-password`, `passwordReset`. */
const STRONG_PAIRS: ReadonlySet<string> = new Set([
    'sign in', 'sign up', 'sign out', 'log in', 'log out',
    'reset password', 'forgot password', 'change password', 'password reset',
]);

/** The parts of one name, in lower case: `resetPassword.pug` is `reset`, `password`, `pug`. */
function partsOfName(name: string): string[] {
    return name
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((part) => part !== '');
}

/** Rule 2: the reason a page is a sign-in, checkout or administrator page by its path alone ("its name says sign-in"), or null. `file` is a project path with forward slashes. */
export function whySensitiveByName(file: string): string | null {
    const parts = file.split('/').flatMap(partsOfName);
    for (let index = 0; index < parts.length; index += 1) {
        const what = STRONG_WORDS.get(parts[index]) ?? (STRONG_PAIRS.has(`${parts[index]} ${parts[index + 1] ?? ''}`) ? 'sign-in' : undefined);
        if (what !== undefined) return `its name says ${what}`;
    }
    return null;
}

/** An attribute's value as HTML, Pug and JSX write it: `="x"`, `='x'`, `=x`, `={"x"}`. */
const VALUE_OPENS = '\\s*=\\s*(?:\\{\\s*)?["\'`]?';
const PASSWORD_FIELD = new RegExp(`\\btype${VALUE_OPENS}password(?![\\w-])`, 'i');
/** A browser fills a payment card into fields marked `autocomplete="cc-number"`, `cc-exp`, `cc-csc` and the like. */
const CARD_AUTOCOMPLETE = new RegExp(`\\bautocomplete${VALUE_OPENS}cc-`, 'i');
/** A field whose name or id is the card's number or its security code, in any casing and with any separator. */
const CARD_FIELD_NAME = new RegExp(`\\b(?:name|id)${VALUE_OPENS}(?:card[\\s_-]?number|cc[\\s_-]?number|cvc|cvv)(?![\\w-])`, 'i');
const ONE_TIME_CODE_FIELD = new RegExp(`\\bautocomplete${VALUE_OPENS}one-time-code(?![\\w-])`, 'i');

/** Rule 1: the reason a page is a sign-in or payment page by what is in it ("it has a password field"), or null. Works on HTML, Pug, Astro and JSX alike. */
export function whySensitiveByContent(source: string): string | null {
    if (PASSWORD_FIELD.test(source)) return 'it has a password field';
    if (CARD_AUTOCOMPLETE.test(source) || CARD_FIELD_NAME.test(source)) return 'it has a payment card field';
    if (ONE_TIME_CODE_FIELD.test(source)) return 'it has a one-time-code field';
    return null;
}

/**
 * Why a page or a template is a sign-in, payment or administrator page, in a few words, or null for an ordinary
 * page. The name is asked first, because it is the reason a person recognises at once; then what is in the page.
 * `source` is the file's text, or null when it could not be read: the name then decides alone.
 */
export function whySensitive(file: string, source: string | null): string | null {
    return whySensitiveByName(file) ?? (source === null ? null : whySensitiveByContent(source));
}

/** What the form around each kind of field is called. */
const FORM_OF_A_FIELD: Readonly<Record<string, string>> = {
    'it has a password field': 'a sign-in form',
    'it has a payment card field': 'a payment form',
    'it has a one-time-code field': 'a one-time code form',
};

/**
 * The form a file holds, by rule 1: the reason ("it has a password field") and what the form is called ("a sign-in
 * form"), or null. This is asked of a file that many pages share (a layout, a partial). Such a file is not a
 * sign-in page: it puts a sign-in form on ordinary pages (a login box in the header). So it is not left alone like
 * a page; a person is told, and asked.
 */
export function formInAFile(source: string): { readonly why: string; readonly form: string } | null {
    const why = whySensitiveByContent(source);
    return why === null ? null : { why, form: FORM_OF_A_FIELD[why] ?? 'a sign-in form' };
}
