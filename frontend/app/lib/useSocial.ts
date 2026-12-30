import { useCallback, useEffect, useRef, useState } from "react";
import { deviceSeed, type diceRecord } from "./diceRecord";

export type User = { id: string; username: string; rating: number };
export type FriendMatch = {
  lobby_code: string;
  game_id: string;
  opponent: string;
  score: number;
  opponent_score: number;
  match_length: number;
  your_turn: boolean;
  action: "move" | "double" | "resignation" | "finished";
};
type Directory = {
  user: User | null;
  friends: User[];
  incoming: User[];
  outgoing: User[];
  invites: { lobby_code: string; host: User; match_length: number; by_turn?: boolean }[];
  sent: { lobby_code: string; friend: User; match_length: number; by_turn: boolean }[];
  matches: FriendMatch[];
  recent: FriendMatch[];
  opponents: {
    user: User;
    wins: number;
    losses: number;
    points_for: number;
    points_against: number;
  }[];
};
const empty: Directory = {
  user: null, friends: [], incoming: [], outgoing: [], invites: [], opponents: [],
  sent: [], matches: [], recent: [],
};
type Request = <T>(path: string, init?: RequestInit) => Promise<T>;
export type Social = ReturnType<typeof useSocial>;

export function useSocial(apiBase: string, api: Request, inLobby: boolean, ledger: ReturnType<typeof diceRecord>) {
  const key = "tolleh_session_v1:" + apiBase;
  const [token, setToken] = useState<string | null>(null);
  const [directory, setDirectory] = useState(empty);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const version = useRef(0);

  const restoreSession = useCallback((next: string | null, user: User | null = null) => {
    version.current++;
    setDirectory({ ...empty, user });
    setLoading(!!next && !user);
    setToken(next);
    setError(null);
    setSyncError(null);
  }, []);

  const changeSession = useCallback((next: string | null, user: User | null = null) => {
    restoreSession(next, user);
    try {
      if (next) window.localStorage.setItem(key, next);
      else window.localStorage.removeItem(key);
    } catch {
      // Sign-in also works in memory if browser storage is disabled.
    }
  }, [key, restoreSession]);

  useEffect(() => {
    try {
      restoreSession(window.localStorage.getItem(key));
    } catch {
      setLoading(false);
    }
    const changed = (event: StorageEvent) => {
      if (event.key === key || event.key === null) restoreSession(event.newValue);
    };
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, [restoreSession, key]);

  // Attach a session only to account and online-play requests. Guest games
  // and computer analysis still work independently of account availability.
  const online = useCallback(async <T,>(path: string, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    if (token) headers.set("Authorization", "Bearer " + token);
    const current = version.current;
    try {
      return await api<T>(path, { ...init, headers });
    } catch (e) {
      if (token && current === version.current && (e as { status?: number }).status === 401) {
        changeSession(null);
        setError("Session expired. Sign in again.");
      }
      throw e;
    }
  }, [token, api, changeSession]);

  useEffect(() => {
    if (!inLobby || !token || busy) return;
    let active = true;
    let pending = false;
    const refresh = async () => {
      if (document.hidden || pending) return;
      pending = true;
      const current = version.current;
      try {
        const data = await online<Directory>("/social");
        if (active && version.current === current) {
          setDirectory({ ...empty, ...data });
          setSyncError(null);
        }
      } catch (e) {
        if (active && version.current === current) {
          setSyncError(e instanceof Error ? e.message : "Couldn’t refresh friends. Retrying…");
        }
      } finally {
        if (active && version.current === current) setLoading(false);
        pending = false;
      }
    };
    void refresh();
    const timer = window.setInterval(refresh, 5000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [inLobby, token, busy, online]);

  // When busy clears, resume polling with an immediate fresh snapshot.
  async function act(action: () => Promise<unknown>) {
    if (busy) return false;
    setBusy(true);
    setError(null);
    try {
      await action();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn’t update your account.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function prepareDice() {
    const response = await api<{ commitment: string }>("/dice/commit", { method: "POST" });
    if (!/^[0-9a-f]{64}$/.test(response.commitment)) throw new Error("Invalid dice commitment.");
    return { commitment: response.commitment, client_seed: deviceSeed() };
  }

  return {
    ...directory, loading, busy, online, error: error ?? syncError,
    prepareDice, ledger,
    inviteByTurn: (friend: User, matchLength: number) => act(async () => {
      const dice = await prepareDice();
      const room = await online<{ lobby_code: string }>("/lobbies", {
        method: "POST",
        body: JSON.stringify({ friend_id: friend.id, match_length: matchLength, by_turn: true, dice }),
      });
      ledger.rememberHost(room.lobby_code, dice);
    }),
    clearError: () => setError(null),
    signIn: (register: boolean, username: string, password: string) => act(async () => {
      const session = await api<{ token: string; user: User }>(
        register ? "/accounts/register" : "/accounts/login",
        { method: "POST", body: JSON.stringify({ username, password }) },
      );
      changeSession(session.token, session.user);
    }),
    signOut: () => act(async () => {
      await online("/accounts/logout", { method: "POST" });
      changeSession(null);
    }),
    request: (username: string) => act(() => online("/friends", {
      method: "POST", body: JSON.stringify({ username }),
    })),
    accept: (id: string) => act(() => online(`/friends/${id}/accept`, { method: "POST" })),
    remove: (id: string) => act(() => online(`/friends/${id}`, { method: "DELETE" })),
    decline: (code: string) => act(() => online(`/lobbies/${code}/invite`, { method: "DELETE" })),
  };
}
