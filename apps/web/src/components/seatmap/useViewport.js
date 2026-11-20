import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import {
  centerOn,
  clamp,
  clampToContent,
  contains,
  easeOutCubic,
  fitBox,
  lerpBox,
  withAspect,
  zoomAt,
} from "./viewport.js";

const PAD = 24;
const MIN_VIEW_W = 200; // most zoomed in: about 6 seats across
const ANIMATION_MS = 260;
const SEAT_UNITS = 22; // a seat's diameter in world units
const READABLE_SEAT_PX = 18; // the first view aims for seats about this big on screen

const prefersReducedMotion = () =>
  typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/**
 * Owns the SVG's viewBox. During gestures the viewBox is written straight to the DOM instead of
 * React state: panning would otherwise re-render the whole map 60 times a second.
 * `content` must be referentially stable while the geometry is unchanged.
 */
export function useViewport(svgRef, content) {
  const boxRef = useRef(null);
  const frame = useRef(0);

  const api = useMemo(() => {
    const aspect = () => {
      const r = svgRef.current?.getBoundingClientRect();
      return r && r.width && r.height ? r.width / r.height : 1;
    };
    const fitTarget = () => fitBox(content, aspect(), PAD);
    /**
     * First view, aiming for readable seats (about 18 px), stage at the top:
     *  - small venue: the whole venue fits with seats at least that big, so show all of it;
     *  - big, tall venue: showing all of it would make seats a few pixels wide, so zoom in, but
     *    never further than the venue's full width (nothing is cut off sideways).
     */
    const initialTarget = () => {
      const r = svgRef.current?.getBoundingClientRect();
      const full = fitTarget();
      const fullWidth = content.w + 2 * PAD;
      if (!r?.width || full.w <= fullWidth) return full; // already shows everything at full width
      const readable = (SEAT_UNITS * r.width) / READABLE_SEAT_PX;
      const w = clamp(readable, fullWidth, full.w);
      if (w >= full.w) return full;
      const h = w / aspect();
      return { x: content.x + content.w / 2 - w / 2, y: content.y - PAD, w, h };
    };
    const limits = () => ({ minW: MIN_VIEW_W, maxW: Math.max(MIN_VIEW_W, fitTarget().w * 1.3) });
    const apply = (b) => {
      boxRef.current = b;
      svgRef.current?.setAttribute("viewBox", `${b.x} ${b.y} ${b.w} ${b.h}`);
    };
    const cancel = () => cancelAnimationFrame(frame.current);
    const animateTo = (target) => {
      cancel();
      const from = boxRef.current;
      if (!from || prefersReducedMotion()) return apply(target);
      const start = performance.now();
      const step = (now) => {
        const t = Math.min(1, (now - start) / ANIMATION_MS);
        apply(lerpBox(from, target, easeOutCubic(t)));
        if (t < 1) frame.current = requestAnimationFrame(step);
      };
      frame.current = requestAnimationFrame(step);
      return undefined;
    };
    const current = () => boxRef.current ?? initialTarget();

    return {
      box: current,
      content,
      limits,
      apply: (b) => apply(clampToContent(b, content)),
      cancel,
      /** Jump (no animation) to the first view. */
      reset: () => apply(initialTarget()),
      /** Animate to the whole venue (the "show everything" button). */
      fit: () => animateTo(fitTarget()),
      /** factor < 1 zooms in, around the centre of the view. */
      zoomBy(factor) {
        const b = current();
        animateTo(
          clampToContent(zoomAt(b, factor, b.x + b.w / 2, b.y + b.h / 2, limits()), content),
        );
      },
      /** Zoom in on a world point and centre it. */
      zoomAround(x, y, magnify) {
        const b = current();
        const { minW, maxW } = limits();
        const w = clamp(b.w / magnify, minW, maxW);
        animateTo(centerOn({ ...b, w, h: (b.h * w) / b.w }, x, y));
      },
      zoomToBox: (box) => animateTo(fitBox(box, aspect(), PAD)),
      /** Pan (keeping zoom) so a world point is comfortably inside the view. */
      ensureVisible(x, y) {
        const b = current();
        if (!contains(b, x, y, b.w * 0.08)) animateTo(clampToContent(centerOn(b, x, y), content));
      },
      resize() {
        if (boxRef.current) apply(withAspect(boxRef.current, aspect()));
      },
    };
  }, [svgRef, content]);

  useLayoutEffect(() => {
    api.reset();
  }, [api]);

  useEffect(() => {
    const el = svgRef.current;
    if (!el) return undefined;
    const ro = new ResizeObserver(() => api.resize());
    ro.observe(el);
    return () => {
      ro.disconnect();
      api.cancel(); // never leave an animation frame running after unmount
    };
  }, [api, svgRef]);

  return api;
}
