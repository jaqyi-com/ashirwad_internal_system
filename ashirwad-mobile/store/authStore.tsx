import React, { createContext, useContext, useEffect, useState } from 'react';
import * as SecureStore from 'expo-secure-store';
import api, { renewSession, clearSession } from '../services/api';

interface User {
  id: number;
  name: string;
  email: string;
  role: string;
}

interface AuthContextType {
  user: User | null;
  token: string | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType>({} as AuthContextType);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser]   = useState<User | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  // Restore session on app start. Signed-in users stay signed in: the session is renewed
  // on every start, and a lost connection never signs anyone out.
  useEffect(() => {
    (async () => {
      try {
        const stored = await SecureStore.getItemAsync('auth_token');
        if (!stored) return;
        setToken(stored);
        try { setToken(await renewSession()); } catch (_) { /* offline, or an older login without a renewal key */ }
        const { data } = await api.get('/users/me');
        setUser(data);
      } catch (e: any) {
        if (e?.response?.status === 401) { await clearSession(); setToken(null); }
        else {
          // Offline: keep the user signed in with what we know.
          const cached = await SecureStore.getItemAsync('auth_user');
          if (cached) setUser(JSON.parse(cached));
        }
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  useEffect(() => {
    if (user) SecureStore.setItemAsync('auth_user', JSON.stringify(user)).catch(() => {});
  }, [user]);

  const login = async (email: string, password: string) => {
    const { data } = await api.post('/auth/login', { email, password });
    await SecureStore.setItemAsync('auth_token', data.accessToken);
    if (data.refreshToken) await SecureStore.setItemAsync('refresh_token', data.refreshToken);
    setToken(data.accessToken);
    setUser(data.user);
  };

  const logout = async () => {
    const refreshToken = await SecureStore.getItemAsync('refresh_token');
    api.post('/auth/logout', { refreshToken }).catch(() => {});
    await clearSession();
    await SecureStore.deleteItemAsync('auth_user');
    setToken(null);
    setUser(null);
  };

  return (
    <AuthContext.Provider value={{ user, token, loading, login, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => useContext(AuthContext);
