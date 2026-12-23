"use client";

import { useCallback, useEffect, useState } from "react";

export function useBlockEditorsPreference(userId: string | undefined, documentId: string | undefined) {
  const key = userId && documentId ? `amate:block-editors:${userId}:${documentId}` : "";
  const [preference, setPreference] = useState({ key: "", enabled: false });
  useEffect(() => {
    if (!key) return;
    function readPreference() {
      let enabled = false;
      try { enabled = localStorage.getItem(key) === "true"; } catch { /* The preference still works when storage is unavailable. */ }
      setPreference({ key, enabled });
    }
    readPreference();
    const onStorage = (event: StorageEvent) => { if (event.key === key || event.key === null) readPreference(); };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [key]);
  const setEnabled = useCallback((enabled: boolean) => {
    if (!key) return;
    setPreference({ key, enabled });
    try { localStorage.setItem(key, String(enabled)); } catch { /* Keep the current tab's choice. */ }
  }, [key]);
  return [preference.key === key && preference.enabled, setEnabled] as const;
}
