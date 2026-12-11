const KEY = "product-ops.sidebar.v1";

export type SidebarPrefs = {
  personalHidden: boolean;
  order: string[];
  hidden: string[];
  known: string[];
};

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

export function emptyPrefs(): SidebarPrefs {
  return { personalHidden: false, order: [], hidden: [], known: [] };
}

export function readPrefs(): SidebarPrefs {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return emptyPrefs();
    const parsed = JSON.parse(raw) as Partial<SidebarPrefs>;
    return {
      personalHidden: parsed.personalHidden === true,
      order: strings(parsed.order),
      hidden: strings(parsed.hidden),
      known: strings(parsed.known),
    };
  } catch {
    return emptyPrefs();
  }
}

export function writePrefs(prefs: SidebarPrefs) {
  localStorage.setItem(KEY, JSON.stringify(prefs));
}
