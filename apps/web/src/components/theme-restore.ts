"use client";

import { useLayoutEffect } from "react";
import { THEME_STORAGE_KEY } from "@/lib/theme";

export function ThemeRestore() {
  useLayoutEffect(() => {
    // A client render after a hydration error can reset the root attributes.
    try {
      const theme = localStorage.getItem(THEME_STORAGE_KEY);
      if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
    } catch {
      // The system theme applies when browser storage is unavailable.
    }
  }, []);
  return null;
}
