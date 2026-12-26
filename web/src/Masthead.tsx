import { useLayoutEffect, useRef } from "react";

const NARROWEST = 50;
const WIDEST = 150;

/** A heading whose letters get wider or narrower until the text fills the room it has. */
export function Masthead({ children, title }: { children: string; title?: string }) {
  const heading = useRef<HTMLHeadingElement>(null);

  useLayoutEffect(() => {
    const element = heading.current!;
    const text = element.firstElementChild as HTMLElement;
    const fit = () => {
      const room = element.clientWidth;
      let [low, high] = [NARROWEST, WIDEST];
      while (high - low > 1) {
        const middle = (low + high) / 2;
        text.style.fontStretch = `${middle}%`;
        if (text.offsetWidth <= room) low = middle;
        else high = middle;
      }
      text.style.fontStretch = `${low}%`;
    };
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    void document.fonts.ready.then(fit);
    return () => observer.disconnect();
  }, [children]);

  return (
    <h1 ref={heading} className="masthead" title={title}>
      <span>{children}</span>
    </h1>
  );
}
