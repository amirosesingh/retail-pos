const RECENT_BANKS_KEY = "pos.recent-banks";

/** Card machines used recently on this terminal, offered as datalist hints. */
export function readRecentBanks(): string[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(RECENT_BANKS_KEY);
    const list = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(list) ? list.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

export function rememberBanks(names: string[]) {
  if (typeof window === "undefined") return;
  const clean = names.map((n) => n.trim()).filter(Boolean);
  if (clean.length === 0) return;
  const merged = [...new Set([...clean, ...readRecentBanks()])].slice(0, 8);
  try {
    window.localStorage.setItem(RECENT_BANKS_KEY, JSON.stringify(merged));
  } catch {
    /* private mode — suggestions are a nicety, never a blocker */
  }
}
