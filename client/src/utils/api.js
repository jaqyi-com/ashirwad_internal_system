import axios from 'axios';
import { useLoadingStore } from '../store/loadingStore';

const api = axios.create({
  baseURL: '/api',
});

// ── Short-lived cache for lists many screens ask for (customers, products…) ──
// Same request within a few seconds → answered from memory, and identical requests
// made at the same time share one network call. Any save/delete clears it.
const CACHEABLE = /^\/(customers|products|suppliers|categories|coatings|company|accounts)(\?|$)/;
const TTL_MS = 60_000;
const cache = new Map(); // key → { at, promise }
const keyOf = (config) => `${config.url}?${new URLSearchParams(Object.entries(config.params || {}).filter(([, v]) => v !== undefined && v !== null)).toString()}`;
export const clearApiCache = () => cache.clear();

const defaultAdapter = axios.getAdapter(axios.defaults.adapter);
api.defaults.adapter = (config) => {
  const method = (config.method || 'get').toLowerCase();
  if (method !== 'get') {
    cache.clear();
    return defaultAdapter(config);
  }
  if (!CACHEABLE.test(config.url || '') || config.noCache) return defaultAdapter(config);
  const key = keyOf(config);
  const hit = cache.get(key);
  // A copy each time, so a screen that sorts or edits its list can't change another's.
  if (hit && Date.now() - hit.at < TTL_MS) return hit.promise.then((res) => ({ ...res, data: structuredClone(res.data), config }));
  const promise = defaultAdapter(config);
  // axios parses JSON after the adapter, so keep the raw text and let each caller parse its own copy.
  cache.set(key, { at: Date.now(), promise });
  promise.then((res) => { if (res.status >= 400) cache.delete(key); }, () => cache.delete(key));
  return promise;
};

// Attach token & start loading bar
api.interceptors.request.use(
  (config) => {
    useLoadingStore.getState().startLoading();
    const token = localStorage.getItem('accessToken');
    if (token) config.headers.Authorization = `Bearer ${token}`;
    return config;
  },
  (error) => {
    useLoadingStore.getState().stopLoading();
    return Promise.reject(error);
  }
);

// Auto-refresh on 401 & stop loading bar on response/error
api.interceptors.response.use(
  (res) => {
    useLoadingStore.getState().stopLoading();
    return res;
  },
  async (error) => {
    const original = error.config;
    if (error.response?.status === 401 && !original._retry && !original.url?.startsWith('/auth/login')) {
      original._retry = true;
      try {
        const accessToken = await renewSession();
        original.headers.Authorization = `Bearer ${accessToken}`;
        return api(original);
      } catch {
        useLoadingStore.getState().stopLoading();
        localStorage.removeItem('accessToken');
        localStorage.removeItem('refreshToken');
        window.location.href = '/login';
      }
    }
    useLoadingStore.getState().stopLoading();
    return Promise.reject(error);
  }
);

// One renewal at a time: requests that fail together all wait for the same new token.
let renewing = null;
export function renewSession() {
  if (!renewing) {
    renewing = (async () => {
      const refreshToken = localStorage.getItem('refreshToken');
      if (!refreshToken) throw new Error('Not signed in');
      const { data } = await axios.post('/api/auth/refresh', { refreshToken });
      localStorage.setItem('accessToken', data.accessToken);
      localStorage.setItem('refreshToken', data.refreshToken);
      return data.accessToken;
    })().finally(() => { setTimeout(() => { renewing = null; }, 0); });
  }
  return renewing;
}

export default api;
