import type { ReactNode } from "react";

/** One set of icons, drawn on a 16 pixel grid in the colour of the text around them. */
const icon = (shape: ReactNode) => () => (
  <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
    {shape}
  </svg>
);

export const Back = icon(<path d="M10 3 5 8l5 5" />);
export const Forward = icon(<path d="m6 3 5 5-5 5" />);
export const Done = icon(<path d="m3 8.5 3.5 3.5L13 4.5" />);
export const Problem = icon(<path d="M8 2 1.5 13.5h13zM8 6.5v3M8 11.6v.1" />);
export const Search = icon(<path d="M7 2.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9zM10.3 10.3 14 14" />);
export const Pin = icon(<path d="M4.5 2.5h7v11L8 10.8l-3.5 2.7z" />);
