import { createClient } from "@supabase/supabase-js";

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

if (!supabaseUrl || !supabaseAnonKey) {
  console.error(
    "Missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY in .env"
  );
}

// A request that hangs is worse than one that fails: nothing retries it and
// the screen just sits there. Give up after this long so the retry can run.
const REQUEST_TIMEOUT_MS = 10000;

function fetchWithTimeout(input, init = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
  if (init.signal) {
    if (init.signal.aborted) ctrl.abort();
    else init.signal.addEventListener("abort", () => ctrl.abort(), { once: true });
  }
  return fetch(input, { ...init, signal: ctrl.signal }).finally(() => clearTimeout(timer));
}

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  global: { fetch: fetchWithTimeout },
  realtime: { params: { eventsPerSecond: 10 } },
});

const PAGE_SIZE = 1000;

/**
 * Fetch ALL rows for a table+filter, paging past PostgREST's 1000-row cap.
 * Without this, high-volume sessions (30+ voters) silently lose votes because
 * Supabase returns only the first 1000 rows by default.
 */
export async function fetchAllRows(table, applyFilters) {
  let from = 0;
  const all = [];
  // eslint-disable-next-line no-constant-condition
  while (true) {
    const pageStart = from;
    // Ordered, so consecutive pages can't overlap or skip a row. Each page is
    // retried, so one slow request doesn't fail the whole tally.
    const { data, error } = await withRetry(
      () => applyFilters(supabase.from(table).select("*")).order("id").range(pageStart, pageStart + PAGE_SIZE - 1),
      3
    );
    if (error) throw error;
    if (!data || data.length === 0) break;
    all.push(...data);
    if (data.length < PAGE_SIZE) break;
    from += PAGE_SIZE;
  }
  return all;
}

/** Retry an async DB op a few times with backoff — survives high-load blips. */
export async function withRetry(fn, attempts = 4, baseDelay = 400) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      const result = await fn();
      if (result && result.error) {
        lastErr = result.error;
        // Unique-violation is a real conflict, not a transient failure
        if (result.error.code === "23505") return result;
      } else {
        return result;
      }
    } catch (e) {
      lastErr = e;
    }
    await new Promise((r) => setTimeout(r, baseDelay * Math.pow(2, i)));
  }
  return { error: lastErr };
}
