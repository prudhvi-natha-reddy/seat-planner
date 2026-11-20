import { useLayoutEffect, useRef } from "react";

/**
 * A ref that always holds the latest value. Lets event handlers read fresh data without being
 * re-created, which keeps them referentially stable for React.memo'd children.
 */
export function useLatest(value) {
  const ref = useRef(value);
  useLayoutEffect(() => {
    ref.current = value;
  });
  return ref;
}
