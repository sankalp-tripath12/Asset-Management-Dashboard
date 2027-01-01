import { vi } from 'vitest';
import { apiFetch, apiUrl, getApiBaseUrl, getAuthHeaders, getAuthToken } from '../utils/api';

describe('API configuration and auth helper', () => {
    const originalUrl = import.meta.env.VITE_API_URL;
    const originalFetch = window.fetch;

    beforeEach(() => {
        window.localStorage.clear();
        import.meta.env.VITE_API_URL = 'https://api.example.com/';
    });

    afterEach(() => {
        import.meta.env.VITE_API_URL = originalUrl;
        window.fetch = originalFetch;
        window.localStorage.clear();
    });

    test('normalizes trailing slash from VITE_API_URL', () => {
        expect(getApiBaseUrl()).toBe('https://api.example.com');
        expect(apiUrl('/assets')).toBe('https://api.example.com/assets');
        expect(apiUrl('shipments')).toBe('https://api.example.com/shipments');
    });

    test('returns Authorization Bearer header when token is stored', () => {
        expect(getAuthToken()).toBeNull();
        expect(getAuthHeaders()).toEqual({});

        window.localStorage.setItem('user', JSON.stringify({ token: 'abc.def.ghi', firstName: 'Jane' }));
        expect(getAuthToken()).toBe('abc.def.ghi');
        expect(getAuthHeaders({ Accept: 'application/json' })).toEqual({
            Accept: 'application/json',
            Authorization: 'Bearer abc.def.ghi'
        });
    });

    test('apiFetch attaches Bearer token to API calls and omits it on /auth/login', async () => {
        window.localStorage.setItem('user', JSON.stringify({ token: 'jwt-123' }));
        const calls = [];
        window.fetch = vi.fn(async (url, init) => {
            calls.push({ url, auth: init && init.headers ? init.headers.get('Authorization') : null });
            return { ok: true, status: 200 };
        });

        await apiFetch('https://api.example.com/assets');
        await apiFetch('https://api.example.com/auth/login', { method: 'POST' });

        expect(calls[0].auth).toBe('Bearer jwt-123');
        expect(calls[1].auth).toBeNull();
    });
});
