import { useEffect, useRef, useState } from "react";
import { remainingMs } from "../lib/clock.js";

/**
 * Milliseconds left until `expiresAt` (server time). Ticks 4x a second so the display never lags a
 * full second, stops ticking at zero, and always clears its interval on unmount (no leaked timers).
 * `onExpire` fires once when the countdown reaches zero.
 */
export function useCountdown(expiresAt, offsetMs, onExpire) {
  const [ms, setMs] = useState(() => (expiresAt ? remainingMs(expiresAt, offsetMs) : 0));
  const onExpireRef = useRef(onExpire);
  useEffect(() => {
    onExpireRef.current = onExpire;
  });

  useEffect(() => {
    if (!expiresAt) return undefined;
    let id = null;
    const update = () => {
      const left = remainingMs(expiresAt, offsetMs);
      setMs(left);
      if (left === 0) {
        if (id !== null) clearInterval(id);
        id = null;
        onExpireRef.current?.();
        return false;
      }
      return true;
    };
    if (update()) id = setInterval(update, 250);
    return () => {
      if (id !== null) clearInterval(id);
    };
  }, [expiresAt, offsetMs]);

  return ms;
}
