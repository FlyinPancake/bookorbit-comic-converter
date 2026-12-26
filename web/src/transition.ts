import { flushSync } from "react-dom";

/** Changes the page with a view transition, so that the chosen cover moves to its new place. */
export function transition(update: () => void) {
  if (!document.startViewTransition || matchMedia("(prefers-reduced-motion: reduce)").matches) {
    update();
    return;
  }
  // A transition that starts before the last one ended skips it, which is fine.
  document.startViewTransition(() => flushSync(update)).ready.catch(() => {});
}
