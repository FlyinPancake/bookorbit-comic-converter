import { useLayoutEffect, useRef, useState } from "react";
import { type Comic, fileSize, type LibraryComic } from "./api";
import { isActive, type JobList } from "./Jobs";

/** Offers to convert every comic of the series that has no KEPUB or EPUB yet. */
export function ConvertSeries({
  comic,
  library,
  list,
}: {
  comic: Comic;
  library: LibraryComic[];
  list: JobList;
}) {
  const [open, setOpen] = useState(false);
  const book = comic.book;
  if (!book?.series_id) return null;
  const waiting = library.filter(
    (other) =>
      other.series_id === book.series_id &&
      !other.kobo_format &&
      !list.jobs.some((job) => isActive(job) && job.book_id === other.book_id),
  );
  // The button above already converts this comic on its own.
  if (!open && !waiting.some((other) => other.book_id !== book.book_id)) return null;
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Convert the series
      </button>
      {open && (
        <SeriesDialog
          series={book.series!}
          comics={waiting}
          list={list}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

function SeriesDialog({
  series,
  comics,
  list,
  onClose,
}: {
  series: string;
  comics: LibraryComic[];
  list: JobList;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [adding, setAdding] = useState(false);
  useLayoutEffect(() => {
    dialog.current!.showModal();
  }, []);

  const convert = async (addWhenDone: boolean) => {
    setAdding(true);
    await list.convertBooks(
      comics.map((comic) => comic.book_id),
      addWhenDone,
    );
    onClose();
  };

  const total = comics.reduce((sum, comic) => sum + (comic.bytes ?? 0), 0);
  return (
    <dialog ref={dialog} className="jobs" onClose={onClose} aria-labelledby="series-title">
      <header>
        <h2 id="series-title">
          Convert {comics.length} {comics.length === 1 ? "comic" : "comics"}
        </h2>
        <button type="button" onClick={() => dialog.current!.close()}>
          Close
        </button>
      </header>
      <p>
        These comics in {series} have no KEPUB or EPUB yet. They use the settings of the series,
        except for comics that have their own.
      </p>
      <ul className="compact">
        {comics.map((comic) => (
          <li key={comic.book_id}>
            <span>{comic.title}</span>
            {comic.bytes ? <span className="quiet">{fileSize(comic.bytes)}</span> : null}
          </li>
        ))}
      </ul>
      <div className="job-actions">
        <button
          type="button"
          className="primary"
          disabled={adding || comics.length === 0}
          onClick={() => void convert(true)}
        >
          Convert and add to BookOrbit
        </button>
        <button
          type="button"
          disabled={adding || comics.length === 0}
          onClick={() => void convert(false)}
        >
          Only convert
        </button>
      </div>
      <p className="quiet">The app downloads {fileSize(total)} from BookOrbit, one comic at a time.</p>
    </dialog>
  );
}
