import { createContext, useEffect, useState, useContext } from "react";
import { api } from "../services/api";
import type { Doc, Page } from "../types/records";
import { Wait } from "../components/ui";
export const Context = createContext({
  notify: (_s: string) => {
    void _s;
  },
  revision: 0,
});
export function useData<T>(path: string) {
  const { revision } = useContext(Context);
  const [state, set] = useState<{ data?: T; error?: string }>({});
  useEffect(() => {
    let alive = true;
    set({});
    if (path)
      api<T>(path)
        .then((data) => alive && set({ data }))
        .catch((e) => alive && set({ error: e.message }));
    return () => {
      alive = false;
    };
  }, [path, revision]);
  return state;
}
export function useAction() {
  const [error, set] = useState(""),
    [busy, toggle] = useState(false);
  async function run(fn: () => Promise<void>) {
    toggle(true);
    set("");
    try {
      await fn();
    } catch (e) {
      set((e as Error).message);
    } finally {
      toggle(false);
    }
  }
  return {
    run,
    busy,
    message: error ? (
      <Wait error={error} />
    ) : busy ? (
      <p role="status">Saving…</p>
    ) : null,
  };
}
export function useChoices(path: string) {
  const [refresh, setRefresh] = useState(0);
  const [rows, set] = useState<Doc[]>([]),
    [error, fail] = useState(""),
    [loaded, ready] = useState(false);
  useEffect(() => {
    let active = true;
    async function load() {
      let page = 1;
      const all: Doc[] = [];
      while (active) {
        const result = await api<Page>(
          path + (path.includes("?") ? "&" : "?") + "limit=100&page=" + page++,
        );
        all.push(...result.rows);
        if (!result.rows.length || all.length >= result.count) break;
      }
      if (active) {
        set(all);
        ready(true);
      }
    }
    ready(false);
    fail("");
    load().catch((e) => {
      if (active) fail(e.message);
    });
    return () => {
      active = false;
    };
  }, [path, refresh]);
  return { rows, error, loaded, reload: () => setRefresh((n) => n + 1) };
}
