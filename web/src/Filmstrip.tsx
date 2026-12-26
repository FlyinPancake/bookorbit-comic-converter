import { useEffect, useRef, useState } from "react";
import { type Comic, thumbnailUrl } from "./api";
import { Back, Forward, Pin } from "./icons";

export function Filmstrip({
  comic,
  page,
  pinned,
  onSelect,
  onTogglePin,
}: {
  comic: Comic;
  page: number;
  pinned: number[];
  onSelect: (page: number) => void;
  onTogglePin: () => void;
}) {
  const [onlyPinned, setOnlyPinned] = useState(false);
  const strip = useRef<HTMLOListElement>(null);
  const showPinned = onlyPinned && pinned.length > 0;
  const pages = showPinned ? pinned : comic.pages.map((_, index) => index + 1);
  const isPinned = pinned.includes(page);

  useEffect(() => {
    strip.current
      ?.querySelector("[aria-current]")
      ?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [page, showPinned]);

  return (
    <nav className="filmstrip" aria-label="Pages">
      <div className="page-bar">
        <button
          type="button"
          onClick={() => onSelect(page - 1)}
          disabled={page === 1}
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
          onClick={() => onSelect(page + 1)}
          disabled={page === comic.pages.length}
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
              checked={onlyPinned}
              onChange={(event) => setOnlyPinned(event.target.checked)}
            />
            Show only pinned ({pinned.length})
          </label>
        )}
      </div>
      <ol ref={strip}>
        {pages.map((number) => {
          const { width, height, damaged } = comic.pages[number - 1]!;
          return (
            <li key={number}>
              <button
                type="button"
                aria-current={number === page || undefined}
                aria-label={`Page ${number}${pinned.includes(number) ? ", pinned" : ""}`}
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
              <span aria-hidden="true">{number}</span>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
