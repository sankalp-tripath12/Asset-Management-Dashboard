/**
 * Centralized frontend API configuration and authenticated fetch helper.
 */

export const getApiBaseUrl = () => {
    const raw = import.meta.env.VITE_API_URL || import.meta.env.REACT_APP_API_URL || '';
    return raw.trim().replace(/\/+$/, '');
};

export const API_BASE_URL = getApiBaseUrl();

export function getStoredUser() {
    try {
        const raw = window.localStorage.getItem('user');
        return raw ? JSON.parse(raw) : null;
    } catch {
        return null;
    }
}

export function getAuthToken() {
    const user = getStoredUser();
    return user && typeof user.token === 'string' ? user.token : null;
}

export function getAuthHeaders(extraHeaders = {}) {
    const headers = { ...extraHeaders };
    const token = getAuthToken();
    if (token && !headers.Authorization && !headers.authorization) {
        headers.Authorization = `Bearer ${token}`;
    }
    return headers;
}

export function apiUrl(path) {
    const base = getApiBaseUrl();
    const normalizedPath = path.startsWith('/') ? path : `/${path}`;
    return `${base}${normalizedPath}`;
}

function isApiRequest(input, baseUrl) {
    if (!baseUrl) return false;
    const url = typeof input === 'string' ? input : (input && input.url ? input.url : '');
    return url.startsWith(baseUrl);
}

/**
 * Fetch wrapper that attaches Authorization Bearer token for API requests
 * and clears stale sessions on 401 responses (excluding /auth/login).
 */
export async function apiFetch(input, init = {}) {
    const baseUrl = getApiBaseUrl();
    const url = typeof input === 'string' ? input : (input && input.url ? input.url : '');
    const targetApi = isApiRequest(input, baseUrl);
    const nextInit = { ...init };

    if (targetApi && !url.includes('/auth/login')) {
        const token = getAuthToken();
        if (token) {
            const headers = new Headers(init.headers || (typeof input !== 'string' && input.headers ? input.headers : undefined));
            if (!headers.has('Authorization')) {
                headers.set('Authorization', `Bearer ${token}`);
            }
            nextInit.headers = headers;
        }
    }

    const response = await window.fetch(input, nextInit);

    if (targetApi && response.status === 401 && !url.includes('/auth/login')) {
        try {
            window.localStorage.removeItem('user');
        } catch {
            // ignore storage access issues
        }
        if (window.location.pathname !== '/login') {
            window.location.href = '/login';
        }
    }

    return response;
}

let interceptorInstalled = false;

/**
 * Installs a scoped fetch interceptor so all existing components targeting
 * REACT_APP_API_URL automatically include the Bearer token without modifying
 * every legacy dialog and table component.
 */
export function installAuthFetchInterceptor() {
    if (interceptorInstalled || typeof window === 'undefined' || !window.fetch) {
        return;
    }

    const originalFetch = window.fetch.bind(window);
    window.fetch = (input, init = {}) => {
        const baseUrl = getApiBaseUrl();
        const url = typeof input === 'string' ? input : (input && input.url ? input.url : '');

        if (!isApiRequest(input, baseUrl)) {
            return originalFetch(input, init);
        }

        const nextInit = { ...init };
        if (!url.includes('/auth/login')) {
            const token = getAuthToken();
            if (token) {
                const headers = new Headers(init.headers || (typeof input !== 'string' && input.headers ? input.headers : undefined));
                if (!headers.has('Authorization')) {
                    headers.set('Authorization', `Bearer ${token}`);
                }
                nextInit.headers = headers;
            }
        }

        return originalFetch(input, nextInit).then((response) => {
            if (response.status === 401 && !url.includes('/auth/login')) {
                try {
                    window.localStorage.removeItem('user');
                } catch {
                    // ignore storage access issues
                }
                if (window.location.pathname !== '/login') {
                    window.location.href = '/login';
                }
            }
            return response;
        });
    };

    interceptorInstalled = true;
}
