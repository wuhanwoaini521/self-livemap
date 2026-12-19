import { UiIcon } from "./UiIcon";
import { useEffect, useLayoutEffect, useRef, type PointerEvent, type ReactNode } from "react";

const stops = ["collapsed", "half", "full"] as const;
export type Snap = typeof stops[number];

export function Drawer({ snap, onSnap, onInset, count, children, detail }: {
  snap: Snap; onSnap: (snap: Snap) => void; onInset: (height: number) => void;
  count: number; children: ReactNode; detail: boolean;
}) {
  const sheet = useRef<HTMLElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    scroll.current?.scrollTo(0, 0);
  }, [detail]);
  const drag = useRef<{ y: number; height: number; moved: boolean } | null>(null);
  useEffect(() => {
    const node = sheet.current!;
    const update = () => onInset(window.innerWidth < 900 ? node.offsetHeight : 0);
    const observer = new ResizeObserver(() => {
      if (!drag.current && !node.getAnimations().length) update();
    });
    observer.observe(node);
    node.addEventListener("transitionend", update);
    window.addEventListener("resize", update);
    update();
    return () => {
      observer.disconnect();
      node.removeEventListener("transitionend", update);
      window.removeEventListener("resize", update);
    };
  }, [onInset]);
  function finish(event: PointerEvent<HTMLButtonElement>) {
    const start = drag.current;
    if (!start) return;
    const dy = start.y - event.clientY;
    sheet.current!.style.removeProperty("height");
    sheet.current!.removeAttribute("data-dragging");
    drag.current = null;
    if (event.type === "pointercancel") return;
    if (start.moved) {
      const step = Math.abs(dy) > innerHeight * .55 ? 2 : Math.abs(dy) > 30 ? 1 : 0;
      onSnap(stops[Math.max(0, Math.min(2, stops.indexOf(snap) + step * Math.sign(dy)))]);
    }
  }
  const suppressClick = useRef(false);
  return <aside className="decision-sheet" ref={sheet} data-snap={snap} aria-label="选房工作台">
    <button className="sheet-handle" aria-label="切换抽屉高度" onPointerDown={event => {
      if (!event.isPrimary || event.button !== 0) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      suppressClick.current = false;
      drag.current = { y: event.clientY, height: sheet.current!.offsetHeight, moved: false };
    }} onPointerMove={event => {
      const start = drag.current;
      if (!start || !event.isPrimary) return;
      const dy = start.y - event.clientY;
      if (Math.abs(dy) < 5 && !start.moved) return;
      start.moved = suppressClick.current = true;
      sheet.current!.dataset.dragging = "true";
      sheet.current!.style.height = start.height + dy + "px";
    }} onPointerUp={finish} onPointerCancel={finish}
      onClick={event => {
        if (!event.detail || !suppressClick.current) onSnap(stops[(stops.indexOf(snap) + 1) % 3]);
      }}>
      <i /><strong className="sheet-title">{count ? count + " 个候选小区" : "住这儿 · 日常路线对比"}</strong>
      <span className="sheet-action">{snap === "full" ? "收起看地图" : snap === "half" ? "展开列表" : "查看列表"}<UiIcon name="arrow" /></span>
    </button>
    <div className="decision-scroll" ref={scroll}>{children}</div>
  </aside>;
}
