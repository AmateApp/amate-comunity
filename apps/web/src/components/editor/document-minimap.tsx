"use client";


import { useT } from "@/i18n/client";
import { useEffect, useRef, useState } from "react";

type Overview = { visible: boolean; progress: number };
const ticks = Array.from({ length: 9 }, (_, index) => index);
const bound = (value: number) => Math.max(0, Math.min(1, value));

/** A quiet progress rail, without duplicating document content. */
export function DocumentMinimap() {
  const t = useT();
  const [overview, setOverview] = useState<Overview>({ visible: false, progress: 0 });
  const rail = useRef<HTMLDivElement>(null);
  const geometry = useRef({ top: 0, height: 0 });
  const dragging = useRef(false);
  useEffect(() => {
    const paper = rail.current?.closest<HTMLElement>("[data-reading-page]");
    const content = rail.current?.closest<HTMLElement>("[data-reading-extent]");
    if (!paper || !content) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const rect = paper.getBoundingClientRect();
      const top = rect.top + window.scrollY;
      // Conversations and subpages are outside the document's reading extent.
      const height = content.getBoundingClientRect().bottom - rect.top;
      const viewport = window.innerHeight;
      geometry.current = { top, height };
      const visible = height > viewport;
      const progress = bound((window.scrollY - top) / Math.max(1, height - viewport));
      setOverview(previous => previous.visible === visible && previous.progress === progress ? previous : { visible, progress });
    };
    const queue = () => { if (!frame) frame = requestAnimationFrame(measure); };
    const observer = new ResizeObserver(queue);
    observer.observe(paper);
    observer.observe(content);
    window.addEventListener("scroll", queue, { passive: true });
    window.addEventListener("resize", queue);
    queue();
    return () => {
      cancelAnimationFrame(frame); observer.disconnect();
      window.removeEventListener("scroll", queue); window.removeEventListener("resize", queue);
    };
  }, []);

  function scrollTo(top: number) {
    const page = geometry.current;
    window.scrollTo({ top: Math.max(0, Math.min(page.top + page.height - window.innerHeight, Math.max(page.top, top))), behavior: "auto" });
  }
  function navigate(clientY: number, track: HTMLElement) {
    const first = track.firstElementChild!.getBoundingClientRect();
    const last = track.lastElementChild!.getBoundingClientRect();
    const start = first.top + first.height / 2;
    const end = last.top + last.height / 2;
    const progress = bound((clientY - start) / Math.max(1, end - start));
    scrollTo(geometry.current.top + progress * (geometry.current.height - window.innerHeight));
  }
  const activeTick = Math.round(overview.progress * (ticks.length - 1));
  return <div ref={rail} hidden={!overview.visible} data-reading-control="" className="document-minimap" role="slider" tabIndex={0} aria-label={t("Posición en el documento")} aria-orientation="vertical" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(overview.progress * 100)} aria-valuetext={t("{{value0}} % del documento", { value0: Math.round(overview.progress * 100) })} title={t("Mapa del documento · arrastra o usa las flechas")}
    onPointerDown={event => { if (event.button !== 0) return; event.preventDefault(); event.currentTarget.focus({ preventScroll: true }); dragging.current = true; event.currentTarget.setPointerCapture(event.pointerId); navigate(event.clientY, event.currentTarget); }}
    onPointerMove={event => { if (dragging.current) navigate(event.clientY, event.currentTarget); }}
    onPointerUp={event => { dragging.current = false; if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); }}
    onPointerCancel={() => { dragging.current = false; }} onLostPointerCapture={() => { dragging.current = false; }}
    onKeyDown={event => {
      const step = window.innerHeight * (event.key.startsWith("Page") ? 1 : 0.1);
      const target = event.key === "Home" ? geometry.current.top : event.key === "End" ? geometry.current.top + geometry.current.height : event.key === "ArrowDown" || event.key === "PageDown" ? window.scrollY + step : event.key === "ArrowUp" || event.key === "PageUp" ? window.scrollY - step : null;
      if (target !== null) { event.preventDefault(); scrollTo(target); }
    }}>
    {ticks.map(index => <span key={index} className="document-minimap-tick" data-active={index === activeTick} aria-hidden="true" />)}
  </div>;
}
