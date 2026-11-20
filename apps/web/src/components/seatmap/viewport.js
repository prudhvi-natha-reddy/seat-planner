/**
 * Camera maths for the seat map, in world (SVG) units. A "box" is the visible viewBox
 * { x, y, w, h }. We always keep the box at the SAME aspect ratio as the element, so one world unit
 * maps to the same number of pixels on both axes and drag/pinch maths stays a simple ratio.
 * Pure functions only, so they are unit-tested without a browser.
 */
export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** Bounding box of points, grown by `r` (e.g. a seat's radius) on every side. */
export function boundsOf(points, r = 0) {
  if (!points.length) return { x: 0, y: 0, w: 1, h: 1 };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { x: minX - r, y: minY - r, w: maxX - minX + 2 * r, h: maxY - minY + 2 * r };
}

/** Smallest box with the given aspect (width / height) that contains `content` plus padding. */
export function fitBox(content, aspect, pad = 0) {
  let x = content.x - pad;
  let y = content.y - pad;
  let w = content.w + 2 * pad;
  let h = content.h + 2 * pad;
  if (w / h > aspect) {
    const nh = w / aspect;
    y -= (nh - h) / 2;
    h = nh;
  } else {
    const nw = h * aspect;
    x -= (nw - w) / 2;
    w = nw;
  }
  return { x, y, w, h };
}

/** Zoom by `factor` (< 1 zooms in) keeping world point (px, py) fixed on screen. */
export function zoomAt(box, factor, px, py, { minW, maxW }) {
  const w = clamp(box.w * factor, minW, maxW);
  const f = w / box.w;
  return { x: px - (px - box.x) * f, y: py - (py - box.y) * f, w, h: box.h * f };
}

export const panBy = (box, dx, dy) => ({ ...box, x: box.x - dx, y: box.y - dy });

export const centerOn = (box, x, y) => ({ ...box, x: x - box.w / 2, y: y - box.h / 2 });

/** Keep the box's centre inside the content so the map can never be dragged out of sight. */
export function clampToContent(box, content) {
  const cx = clamp(box.x + box.w / 2, content.x, content.x + content.w);
  const cy = clamp(box.y + box.h / 2, content.y, content.y + content.h);
  return centerOn(box, cx, cy);
}

/** Same centre and width, new aspect (used when the element is resized or rotated). */
export function withAspect(box, aspect) {
  const h = box.w / aspect;
  return { x: box.x, y: box.y + (box.h - h) / 2, w: box.w, h };
}

export const contains = (box, x, y, margin = 0) =>
  x >= box.x + margin &&
  x <= box.x + box.w - margin &&
  y >= box.y + margin &&
  y <= box.y + box.h - margin;

export const lerpBox = (a, b, t) => ({
  x: a.x + (b.x - a.x) * t,
  y: a.y + (b.y - a.y) * t,
  w: a.w + (b.w - a.w) * t,
  h: a.h + (b.h - a.h) * t,
});

export const easeOutCubic = (t) => 1 - (1 - t) ** 3;
