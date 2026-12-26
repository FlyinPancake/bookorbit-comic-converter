import { useEffect, useRef } from "react";
import { type Comic, thumbnailUrl } from "./api";
import { Back, Forward, Pin, Problem } from "./icons";
import type { RealSize } from "./RealSize";

/** Which pages the strip shows. The arrow buttons and keys step through the same pages. */
export type Shown = "all" | "pinned" | "toCheck";

export function Filmstrip({
  comic,
  page,
  pages,
  previous,
  next,
  shown,
  pinned,
  toCheck,
  realSize,
  onShow,
  onSelect,
  onTogglePin,
}: {
  comic: Comic;
  page: number;
  pages: number[];
  previous?: number;
  next?: number;
  shown: Shown;
  pinned: number[];
  toCheck: number[];
  realSize: RealSize;
  onShow: (shown: Shown) => void;
  onSelect: (page: number) => void;
  onTogglePin: () => void;
}) {
  const strip = useRef<HTMLOListElement>(null);
  const isPinned = pinned.includes(page);

  useEffect(() => {
    strip.current
      ?.querySelector("[aria-current]")
      ?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [page, shown]);

  return (
    <nav className="filmstrip" aria-label="Pages">
      <div className="page-bar">
        <button
          type="button"
          onClick={() => onSelect(previous!)}
          disabled={!previous}
          aria-label="Previous page"
          title="Previous page (left arrow key)"
        >
          <Back />
        </button>
        <span className="position">
          Page {page} of {comic.pages.length}
        </span>
        <button
          type="button"
          onClick={() => onSelect(next!)}
          disabled={!next}
          aria-label="Next page"
          title="Next page (right arrow key)"
        >
          <Forward />
        </button>
        <button
          type="button"
          data-pinned={isPinned || undefined}
          onClick={onTogglePin}
          title="P key"
        >
          <Pin />
          {isPinned ? "Unpin page" : "Pin page"}
        </button>
        {pinned.length > 0 && (
          <label className="check">
            <input
              type="checkbox"
              checked={shown === "pinned"}
              onChange={(event) => onShow(event.target.checked ? "pinned" : "all")}
            />
            Show only pinned ({pinned.length})
          </label>
        )}
        {toCheck.length > 0 && (
          <label className="check">
            <input
              type="checkbox"
              checked={shown === "toCheck"}
              onChange={(event) => onShow(event.target.checked ? "toCheck" : "all")}
            />
            Show only pages to check ({toCheck.length})
          </label>
        )}
        <div className="real-size-switch">
          <label className="check">
            <input
              type="checkbox"
              checked={realSize.pixelsPerMm !== undefined}
              onChange={(event) => realSize.turn(event.target.checked)}
            />
            Real size
          </label>
          {realSize.pixelsPerMm !== undefined && (
            <button type="button" onClick={realSize.adjust}>
              Adjust
            </button>
          )}
        </div>
      </div>
      {realSize.dialog}
      <ol ref={strip}>
        {pages.map((number) => {
          const { width, height, damaged } = comic.pages[number - 1]!;
          const label = [
            `Page ${number}`,
            pinned.includes(number) && "pinned",
            toCheck.includes(number) && "to check",
          ];
          return (
            <li key={number}>
              <button
                type="button"
                aria-current={number === page || undefined}
                aria-label={label.filter(Boolean).join(", ")}
                data-pinned={pinned.includes(number) || undefined}
                style={{ aspectRatio: damaged ? "2 / 3" : `${width} / ${height}` }}
                onClick={() => onSelect(number)}
              >
                {damaged ? (
                  <span>Damaged</span>
                ) : (
                  <img src={thumbnailUrl(comic.id, number)} alt="" loading="lazy" />
                )}
              </button>
              <span aria-hidden="true">
                {toCheck.includes(number) && <Problem />}
                {number}
              </span>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
