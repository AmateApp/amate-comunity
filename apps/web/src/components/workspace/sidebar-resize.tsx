"use client";


import { useT } from "@/i18n/client";
import { useCallback, useEffect, useRef, useState } from "react";

const storageKey = "amate:sidebar-width";
const minimum = 268;
const maximum = 480;
const defaultWidth = 320;
const clamp = (width: number, limit: number) => Math.max(minimum, Math.min(limit, width));

export function useSidebarWidth() {
  const [preferred, setPreferred] = useState(defaultWidth);
  const [limit, setLimit] = useState(maximum);
  useEffect(() => {
    const resize = () => setLimit(Math.max(minimum, Math.min(maximum, window.innerWidth - 480)));
    const read = () => {
      try {
        const value = localStorage.getItem(storageKey);
        const width = value === null ? defaultWidth : Number(value);
        setPreferred(Number.isFinite(width) && width >= minimum && width <= maximum ? width : defaultWidth);
      } catch { /* Resizing also works without persistent storage. */ }
    };
    const sync = (event: StorageEvent) => { if (event.key === storageKey || event.key === null) read(); };
    resize(); read();
    window.addEventListener("resize", resize);
    window.addEventListener("storage", sync);
    return () => { window.removeEventListener("resize", resize); window.removeEventListener("storage", sync); };
  }, []);
  const changeWidth = useCallback((width: number) => {
    const next = Math.round(clamp(width, limit));
    setPreferred(next);
    try { localStorage.setItem(storageKey, String(next)); } catch { /* Keep this tab's preference. */ }
  }, [limit]);
  return { width: clamp(preferred, limit), limit, changeWidth };
}

export function SidebarResizeHandle({ width, limit, onChange }: { width: number; limit: number; onChange: (width: number) => void }) {
  const t = useT();
  const origin = useRef<{ x: number; width: number } | null>(null);
  const [resizing, setResizing] = useState(false);
  const finish = () => { origin.current = null; setResizing(false); };
  return <div className="sidebar-resize-handle" role="separator" tabIndex={0} aria-label={t("Ancho de la barra lateral")} aria-orientation="vertical" aria-controls="main-content" aria-valuemin={minimum} aria-valuemax={limit} aria-valuenow={width} aria-valuetext={t("{{value0}} píxeles", { value0: width })} data-resizing={resizing} title={t("Arrastra para ajustar el ancho. También puedes usar las flechas.")}
    onPointerDown={event => {
      if (event.button !== 0) return;
      event.preventDefault(); event.currentTarget.focus();
      origin.current = { x: event.clientX, width };
      event.currentTarget.setPointerCapture(event.pointerId); setResizing(true);
    }}
    onPointerMove={event => { if (origin.current) onChange(origin.current.width + event.clientX - origin.current.x); }}
    onPointerUp={event => { finish(); if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); }}
    onPointerCancel={finish} onLostPointerCapture={finish}
    onKeyDown={event => {
      const step = event.shiftKey ? 50 : 10;
      const next = event.key === "ArrowLeft" ? width - step : event.key === "ArrowRight" ? width + step : event.key === "Home" ? minimum : event.key === "End" ? limit : null;
      if (next !== null) { event.preventDefault(); onChange(next); }
    }} />;
}
