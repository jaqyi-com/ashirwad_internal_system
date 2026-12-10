import axios from 'axios';
import * as SecureStore from 'expo-secure-store';

export const BASE_URL = 'https://ashirwad-ims-api.vercel.app/api';

/** Smaller copy of a product image stored by the API (other URLs are returned unchanged). */
export const thumbUrl = (url?: string | null, width = 160) =>
  url && /\/api\/products\/images\/[a-z0-9]+$/i.test(url) ? `${url}?w=${width}` : url || undefined;

const api = axios.create({
  baseURL: BASE_URL,
  timeout: 15000,
  headers: { 'Content-Type': 'application/json' },
});

// Attach JWT token to every request
api.interceptors.request.use(async (config) => {
  try {
    const token = await SecureStore.getItemAsync('auth_token');
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
  } catch (_) {}
  return config;
});

// One renewal at a time: requests that fail together wait for the same new token.
let renewing: Promise<string> | null = null;
export function renewSession(): Promise<string> {
  if (!renewing) {
    renewing = (async () => {
      const refreshToken = await SecureStore.getItemAsync('refresh_token');
      if (!refreshToken) throw Object.assign(new Error('Not signed in'), { response: { status: 401 } });
      const { data } = await axios.post(`${BASE_URL}/auth/refresh`, { refreshToken }, { timeout: 15000 });
      await SecureStore.setItemAsync('auth_token', data.accessToken);
      await SecureStore.setItemAsync('refresh_token', data.refreshToken);
      return data.accessToken as string;
    })().finally(() => { setTimeout(() => { renewing = null; }, 0); });
  }
  return renewing;
}

export async function clearSession() {
  await SecureStore.deleteItemAsync('auth_token');
  await SecureStore.deleteItemAsync('refresh_token');
}

// On 401, renew the session once and retry; sign out only if renewal is refused.
api.interceptors.response.use(
  (res) => res,
  async (err) => {
    const original = err.config;
    if (err.response?.status === 401 && original && !original._retry && !String(original.url).includes('/auth/')) {
      original._retry = true;
      try {
        const token = await renewSession();
        original.headers.Authorization = `Bearer ${token}`;
        return api(original);
      } catch (e: any) {
        if (e?.response?.status === 401) await clearSession();
      }
    }
    return Promise.reject(err);
  }
);

export default api;
