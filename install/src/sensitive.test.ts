import { describe, expect, it } from 'vitest';
import { whySensitive, whySensitiveByContent, whySensitiveByName } from './sensitive.ts';

describe('a sign-in, payment or administrator page, told by its name', () => {
    it('is one whose path has a word that leaves no doubt, as a whole part of a name', () => {
        const signIn = [
            'login.html', 'views/frontend_login.pug', 'sign-in.html', 'pages/sign_up/index.html', 'signup.html', 'src/pages/logout.astro', 'register.html',
            'registration/done.html', 'account/2fa.html', 'mfa.html', 'otp.html', 'LOGIN.HTML', 'src/pages/SignIn.tsx',
            // Two words that are one thing together, however they are joined.
            'views/reset_password.pug', 'forgot-password.html', 'views/resetPassword.pug', 'src/pages/ChangePassword.tsx', 'password_reset.html', 'password/reset.html',
        ];
        for (const file of signIn) expect(whySensitiveByName(file), file).toBe('its name says sign-in');
        const administrator = ['admin/index.html', 'views/backend/administrator/users.pug', 'superuser.html', 'superusers/list.html', 'tools/impersonate.html', 'backend/index.html', 'src/pages/AdminUsers.astro'];
        for (const file of administrator) expect(whySensitiveByName(file), file).toBe('its name says administrator');
        expect(whySensitiveByName('checkout/index.html')).toBe('its name says checkout');
        expect(whySensitiveByName('shop/Checkout.tsx')).toBe('its name says checkout');
    });

    it('is not one whose name only has a word that ordinary pages have too', () => {
        const ordinary = [
            'password-generator/index.html', 'password-strength-background/index.html', 'verify-account-ui/index.html', 'css-cookbook/card.html', 'card--download.html',
            'src/pages/landing/subscription.astro', 'account/settings.html', 'dashboard/index.html', 'billing.html', 'payment.html', 'payments/history.html', 'pay.html',
            'invoice.html', 'invoices/2026.html', 'forgot.html', 'reset.html', 'verify-email.html', 'views/account/update_card_details.pug', 'passwd.html',
        ];
        for (const file of ordinary) expect(whySensitiveByName(file), file).toBeNull();
    });

    it('is not one whose name only contains such a word inside a longer one', () => {
        const ordinary = [
            'cardboard.html', 'discard.html', 'resetting-style.html', 'passwordless-guide.html', 'payroll.html', 'administration-of-coffee.html', 'index.html', 'about.html',
            'views/frontend/page-01.pug', 'signal.html', 'signature.html', 'designing-in-figma.html', 'blog/backends-compared.html', 'registered-trademarks.html',
        ];
        for (const file of ordinary) expect(whySensitiveByName(file), file).toBeNull();
    });
});

describe('a sign-in or payment page, told by what is in it', () => {
    it('is one with a password field, however the page is written', () => {
        const fields = [
            '<input type="password" name="password">', '<input type=\'password\'>', '<input name=pw type=password>', '<INPUT TYPE="PASSWORD">',
            'input(type=\'password\' name=\'pw\')', 'input(type="password", name="password")', '<input type="password" />', '<Input type={"password"} />',
            '<input\n    name="password"\n    type="password"\n/>',
        ];
        for (const field of fields) expect(whySensitiveByContent(`<form>\n${field}\n</form>\n`), field).toBe('it has a password field');
    });

    it('is one with a payment card field or a one-time-code field', () => {
        const card = [
            '<input autocomplete="cc-number">', '<input autoComplete="cc-exp" />', 'input(autocomplete=\'cc-csc\')', '<input name="cardNumber">', '<input id="card-number">',
            '<input name="card_number">', '<input name=\'cc-number\'>', '<input name="cvc">', '<input id="CVV">', '<input name="cardnumber" />',
        ];
        for (const field of card) expect(whySensitiveByContent(`<form>\n${field}\n</form>\n`), field).toBe('it has a payment card field');
        expect(whySensitiveByContent('<input autocomplete="one-time-code" inputmode="numeric">')).toBe('it has a one-time-code field');
    });

    it('is not one that only talks about such things, or has other fields', () => {
        const ordinary = [
            '<div class="card"><h2>A design pattern</h2></div>', '<p>Choose a strong password.</p>', '<input type="text" name="discard">', '<input name="cvcode">',
            '<input type="text" name="cardholder-notes">', '<input type="email" autocomplete="email">', '<a href="/password-generator">A password generator</a>',
            '<input type="text" id="generated-password" readonly>',
        ];
        for (const content of ordinary) expect(whySensitiveByContent(content), content).toBeNull();
    });
});

describe('a page judged by both its name and what is in it', () => {
    const SIGN_IN_FORM = 'html\n  body\n    form(action="/login", method="post")\n      input(type="text", name="username")\n      input(type="password", name="password")\n';
    const DEMO = '<!doctype html>\n<html>\n<body>\n<div class="card"><h2>A design pattern</h2></div>\n</body>\n</html>\n';

    it('is a sign-in page when it holds the sign-in form, whatever it is called', () => {
        expect(whySensitive('views/index.pug', SIGN_IN_FORM)).toBe('it has a password field');
        expect(whySensitive('views/login.pug', SIGN_IN_FORM)).toBe('its name says sign-in');
    });

    it('is an ordinary page when only its name has a weak word', () => {
        for (const file of ['password-generator/index.html', 'css-cookbook/card.html', 'card--download.html', 'verify-account-ui/index.html']) expect(whySensitive(file, DEMO), file).toBeNull();
        expect(whySensitive('billing/card.html', '<form><input autocomplete="cc-number"></form>')).toBe('it has a payment card field');
        expect(whySensitive('views/account/update_card_details.pug', 'form\n  input(name="cardNumber")\n')).toBe('it has a payment card field');
        // A file that cannot be read is judged by its name alone.
        expect(whySensitive('login.html', null)).toBe('its name says sign-in');
        expect(whySensitive('card.html', null)).toBeNull();
    });
});
