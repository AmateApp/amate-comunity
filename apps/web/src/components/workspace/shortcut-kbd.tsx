"use client";

import { useSyncExternalStore } from "react";
import { Kbd } from "@/components/ui/kbd";
import { cn } from "@/lib/utils";
import { isMacPlatform, shortcutLabel, type ShortcutId } from "@/lib/shortcuts";

const subscribe = () => () => {};
export const clientIsMac = () => isMacPlatform((navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform || navigator.platform || navigator.userAgent);

export function useIsMac() {
  return useSyncExternalStore(subscribe, clientIsMac, () => true);
}

/** Visual hint only: the button carries `aria-keyshortcuts`, so the hint stays out of its accessible name. */
export function ShortcutKbd({ id, className }: { id: ShortcutId; className?: string }) {
  const mac = useIsMac();
  return <Kbd aria-hidden="true" className={cn("shortcut-kbd", className)}>{shortcutLabel(id, mac)}</Kbd>;
}
