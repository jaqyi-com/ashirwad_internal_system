import axios from 'axios';
import { useLoadingStore } from '../store/loadingStore';

const api = axios.create({
  baseURL: '/api',
});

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
