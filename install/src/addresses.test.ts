import { describe, expect, it } from 'vitest';
import { isDeveloperMachineAddress, sameAddress } from './addresses.ts';

describe('an address on a developer\'s own machine or network', () => {
    it('is localhost, a name under it, the loopback addresses and the private networks', () => {
        const local = [
            'http://localhost:5173', 'http://localhost', 'https://app.localhost:3000', 'http://127.0.0.1:8080', 'http://127.12.0.9', 'http://[::1]:4321',
            'http://0.0.0.0:3000', 'http://10.0.0.5:3000', 'http://172.16.0.1', 'http://172.31.255.254:8000', 'http://192.168.1.20:3000', 'HTTP://LOCALHOST:5173',
            'http://acme.test', 'https://shop.acme.test:8443', 'http://my-laptop.local:3000', 'https://acme.local',
        ];
        for (const address of local) expect(isDeveloperMachineAddress(address), address).toBe(true);
    });

    it('is nothing else', () => {
        const elsewhere = [
            'https://www.acme.example', 'https://localhost.acme.example', 'https://notlocalhost', 'http://172.15.0.1', 'http://172.32.0.1', 'http://192.169.1.1',
            'http://11.0.0.1', 'http://128.0.0.1', 'http://[2001:db8::1]', 'https://10.example', 'not an address', '',
            'https://test', 'https://local', 'https://acme.test.example', 'https://acme.local.example', 'https://contest', 'https://www.thelocal',
        ];
        for (const address of elsewhere) expect(isDeveloperMachineAddress(address), address).toBe(false);
    });
});

describe('two addresses of one website', () => {
    it('are the same whatever their letter case or a closing slash', () => {
        expect(sameAddress('https://WWW.Acme.example/', 'https://www.acme.example')).toBe(true);
        expect(sameAddress('https://www.acme.example:443', 'https://www.acme.example')).toBe(true);
        expect(sameAddress('https://www.acme.example', 'http://www.acme.example')).toBe(false);
        expect(sameAddress('https://www.acme.example', 'https://shop.acme.example')).toBe(false);
        expect(sameAddress('not an address', 'not an address')).toBe(true);
    });
});
