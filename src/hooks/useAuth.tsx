import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { authClient, hasNeonAuthUrl } from "@/lib/auth-client";
import { prewarmBackend, setAccessTokenGetter } from "@/lib/api";

export type AuthUser = {
  id: string;
  email: string;
  name?: string | null | undefined;
  image?: string | null | undefined;
  emailVerified?: boolean | undefined;
};

type AuthState = {
  user: AuthUser | null;
  loading: boolean;
  signOut: () => Promise<void>;
  refreshSession: () => Promise<void>;
  getAccessToken: () => Promise<string | null>;
};

const AuthContext = createContext<AuthState>({
  user: null,
  loading: true,
  signOut: async () => {},
  refreshSession: async () => {},
  getAccessToken: async () => null,
});

// Small cache so parallel queries on page load share a single token lookup.
let cachedToken: { value: string; expiresAt: number } | null = null;

function decodeJwtExpMs(token: string): number {
  try {
    const part = token.split(".")[1];
    if (!part) return Date.now() + 60_000;
    const json = JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/"))) as { exp?: number };
    return typeof json.exp === "number" ? json.exp * 1000 : Date.now() + 60_000;
  } catch {
    return Date.now() + 60_000;
  }
}

export async function fetchAccessToken(): Promise<string | null> {
  if (!hasNeonAuthUrl) return null;
  if (cachedToken && cachedToken.expiresAt > Date.now() + 30_000) {
    return cachedToken.value;
  }

  try {
    const sessionRes = await authClient.getSession();
    const fromSession = (sessionRes.data?.session as { token?: string } | undefined)?.token;
    if (fromSession && fromSession.split(".").length === 3) {
      cachedToken = { value: fromSession, expiresAt: decodeJwtExpMs(fromSession) };
      return fromSession;
    }

    const tokenRes = await authClient.token();
    const jwt = tokenRes.data?.token;
    if (jwt && jwt.split(".").length === 3) {
      cachedToken = { value: jwt, expiresAt: decodeJwtExpMs(jwt) };
      return jwt;
    }
  } catch {
    cachedToken = null;
  }
  return null;
}

setAccessTokenGetter(fetchAccessToken);

export function AuthProvider({ children }: { children: ReactNode }) {
  const sessionHook = authClient.useSession();
  const [fallbackLoading, setFallbackLoading] = useState(!hasNeonAuthUrl ? false : true);

  useEffect(() => {
    setAccessTokenGetter(fetchAccessToken);
    prewarmBackend();
  }, []);

  useEffect(() => {
    if (!hasNeonAuthUrl) {
      setFallbackLoading(false);
      return;
    }
    if (!sessionHook.isPending) {
      setFallbackLoading(false);
    }
  }, [sessionHook.isPending]);

  const user: AuthUser | null = useMemo(() => {
    const raw = sessionHook.data?.user;
    if (!raw || !hasNeonAuthUrl) return null;
    return {
      id: raw.id,
      email: raw.email,
      name: raw.name,
      image: raw.image,
      emailVerified: raw.emailVerified,
    };
  }, [sessionHook.data?.user]);

  useEffect(() => {
    if (!user) {
      cachedToken = null;
    }
  }, [user]);

  const refreshSession = useCallback(async () => {
    cachedToken = null;
    if (typeof sessionHook.refetch === "function") {
      await sessionHook.refetch();
    }
  }, [sessionHook]);

  const signOut = useCallback(async () => {
    cachedToken = null;
    if (hasNeonAuthUrl) {
      await authClient.signOut();
    }
    if (typeof sessionHook.refetch === "function") {
      await sessionHook.refetch();
    }
  }, [sessionHook]);

  const value = useMemo<AuthState>(
    () => ({
      user,
      loading: hasNeonAuthUrl ? sessionHook.isPending && fallbackLoading : false,
      signOut,
      refreshSession,
      getAccessToken: fetchAccessToken,
    }),
    [user, sessionHook.isPending, fallbackLoading, signOut, refreshSession],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  return useContext(AuthContext);
}
