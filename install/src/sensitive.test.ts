import { describe, expect, it } from 'vitest';
import { isSensitivePage } from './sensitive.ts';

describe('a page that shows passwords, payment details or other people\'s data, told by its name', () => {
    it('is one whose path has one of the words as a whole part of a name', () => {
        const sensitive = [
            'views/reset_password.pug', 'views/backend/administrator/users.pug', 'views/frontend_login.pug', 'views/account/update_card_details.pug',
            'login.html', 'sign-in.html', 'pages/sign_up/index.html', 'signup.html', 'src/pages/logout.astro', 'register.html', 'registration/done.html',
            'forgot-password.html', 'forgot.html', 'account/2fa.html', 'mfa.html', 'otp.html', 'verify-email.html', 'checkout/index.html', 'payment.html',
            'payments/history.html', 'pay.html', 'card.html', 'billing.html', 'invoice.html', 'invoices/2026.html', 'subscription.html', 'admin/index.html',
            'superuser.html', 'superusers/list.html', 'tools/impersonate.html', 'backend/index.html', 'views/resetPassword.pug', 'src/pages/AdminUsers.astro',
            'dashboard/index.html', 'account/index.html', 'views/account/settings.pug', 'LOGIN.HTML',
        ];
        for (const file of sensitive) expect(isSensitivePage(file), file).toBe(true);
    });

    it('is not one whose name only contains such a word inside a longer one', () => {
        const ordinary = [
            'cardboard.html', 'discard.html', 'resetting-style.html', 'passwordless-guide.html', 'payroll.html', 'invoiced.html', 'administration-of-coffee.html',
            'index.html', 'about.html', 'pricing.html', 'views/frontend/page-01.pug', 'blog/how-we-verified-our-beans.html', 'signal.html', 'signature.html',
        ];
        for (const file of ordinary) expect(isSensitivePage(file), file).toBe(false);
    });

    it('takes dashboard and account for such a word only as the name of a folder', () => {
        expect(isSensitivePage('dashboard.html')).toBe(false);
        expect(isSensitivePage('blog/account.html')).toBe(false);
        expect(isSensitivePage('views/dashboard/home.pug')).toBe(true);
        expect(isSensitivePage('account/profile.html')).toBe(true);
    });
});
