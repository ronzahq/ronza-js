/**
 * Pages that show passwords, payment details or other people's data, told by their names.
 *
 * A chat agent's script should not run on such a page unless the person who owns the website decides that it
 * should, so the installer leaves these pages out of its plan and names them. The guess is made from the path alone
 * and it is allowed to be wrong: a page that is left out by mistake costs nothing, because it is named in the plan
 * and the person can add the line to it by hand (or run again with `--include-sensitive-pages`). A page that got
 * the script by mistake would be the costly one.
 *
 * The one list of words is here. A word counts only as a whole part of a name: a path is split at `/`, and each
 * name at `_`, `-`, `.`, any other character that is not a letter or a digit, and where a capital letter starts a
 * new word (`resetPassword`). So `reset_password.pug`, `frontend_login.pug` and `account/update_card_details.pug`
 * are such pages, and `cardboard.html`, `discard.html`, `resetting-style.html` and `passwordless-guide.html` are
 * not: a longer word that only contains one of these is another word.
 */

/** Signing in and out, signing up, passwords and second factors; paying; and the screens of people who run the website. */
const SENSITIVE_WORDS: ReadonlySet<string> = new Set([
    'login', 'signin', 'logout', 'signup', 'register', 'registration', 'password', 'passwd', 'reset', 'forgot', '2fa', 'mfa', 'otp', 'verify',
    'checkout', 'payment', 'payments', 'pay', 'card', 'billing', 'invoice', 'invoices', 'subscription',
    'admin', 'administrator', 'superuser', 'superusers', 'impersonate', 'backend',
]);

/** Words that are too common in the names of ordinary pages (`account.html` of a bank's brochure, `dashboard.html` of a product tour) to count there: they count as the name of a folder only. */
const SENSITIVE_FOLDER_WORDS: ReadonlySet<string> = new Set(['dashboard', 'account']);

/** `sign-in`, `sign_up`, `SignIn`: two parts that are one of the words together. */
const SECOND_PART_OF_SIGN = new Set(['in', 'up', 'out']);

/** The parts of one name, in lower case: `resetPassword.pug` is `reset`, `password`, `pug`. */
function partsOfName(name: string): string[] {
    return name
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((part) => part !== '');
}

function hasASensitiveWord(parts: readonly string[], alsoFolderWords: boolean): boolean {
    return parts.some((part, index) => SENSITIVE_WORDS.has(part)
        || (alsoFolderWords && SENSITIVE_FOLDER_WORDS.has(part))
        || (part === 'sign' && SECOND_PART_OF_SIGN.has(parts[index + 1] ?? '')));
}

/** True for a page or a template whose path says that it is a sign-in, payment or administrator page. `file` is a project path with forward slashes. */
export function isSensitivePage(file: string): boolean {
    const names = file.split('/').filter((name) => name !== '');
    return names.some((name, index) => hasASensitiveWord(partsOfName(name), index < names.length - 1));
}
