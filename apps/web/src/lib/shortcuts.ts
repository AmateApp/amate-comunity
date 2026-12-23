// Single-modifier shortcuts avoid browser commands such as Cmd/Ctrl+N.
// Option/Alt characters keep their normal meaning inside editable fields.
export type ShortcutId = "search" | "newPage" | "newFolder" | "importMarkdown";
const SHORTCUTS: Record<ShortcutId, { code: string; key: string }> = {
  search: { code: "KeyK", key: "K" },
  newPage: { code: "KeyN", key: "N" },
  newFolder: { code: "KeyC", key: "C" },
  importMarkdown: { code: "KeyI", key: "I" },
};
type KeyEvent = Pick<KeyboardEvent, "code" | "key" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey"> & { isComposing?: boolean; getModifierState?: (key: string) => boolean };
export function matchShortcut(event: KeyEvent, mac: boolean): ShortcutId | null {
  if (event.code === 'KeyK' && (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)
      && !event.altKey && !event.shiftKey && !event.isComposing) return 'search';
  if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing || event.getModifierState?.("AltGraph")) return null;
  for (const [id, shortcut] of Object.entries(SHORTCUTS) as [ShortcutId, (typeof SHORTCUTS)[ShortcutId]][]) {
    if (shortcut.code !== event.code) continue;
    if (!mac && event.key.length === 1 && event.key.toUpperCase() !== shortcut.key) return null;
    return id;
  }
  return null;
}
export function shortcutLabel(id: ShortcutId, mac: boolean): string {
  if (id === "search") return mac ? "⌘K" : "Ctrl+K";
  return mac ? `⌥${SHORTCUTS[id].key}` : `Alt+${SHORTCUTS[id].key}`;
}
export function ariaShortcut(id: ShortcutId): string { if (id === "search") return "Meta+K Control+K Alt+K"; return `Alt+${SHORTCUTS[id].key}`; }
export function isMacPlatform(platform: string): boolean {
  return /mac|iphone|ipad|ipod/i.test(platform);
}
