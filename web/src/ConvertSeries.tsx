import { useState } from "react";
import { type Comic, fileSize, type LibraryComic } from "./api";
import { Dialog } from "./Dialog";
import { isActive, type JobList } from "./Jobs";

/** Offers to convert the comics of the series that have no KEPUB or EPUB yet, or an outdated one. */
export function ConvertSeries({
  comic,
  library,
  list,
  onRefresh,
}: {
  comic: Comic;
  library: LibraryComic[];
  list: JobList;
  /** Fetches the library again, because a change of settings makes comics outdated. */
  onRefresh: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const book = comic.book;
  if (!book?.series_id) return null;
  const candidates = library.filter(
    (other) =>
      other.series_id === book.series_id &&
      (!other.kobo_format || other.added_by_app) &&
      !list.jobs.some((job) => isActive(job) && job.book_id === other.book_id),
  );
  // The button above already converts this comic on its own.
  if (!open && !candidates.some((other) => other.book_id !== book.book_id)) return null;
  return (
    <>
      <button type="button" onClick={() => void onRefresh().then(() => setOpen(true))}>
        Convert the series
      </button>
      {open && (
        <SeriesDialog
          series={book.series!}
          unconverted={candidates.filter((other) => !other.kobo_format)}
          outdated={candidates.filter((other) => other.outdated)}
          list={list}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

function SeriesDialog({
  series,
  unconverted,
  outdated,
  list,
  onClose,
}: {
  series: string;
  unconverted: LibraryComic[];
  outdated: LibraryComic[];
  list: JobList;
  onClose: () => void;
}) {
  const [adding, setAdding] = useState(false);
  // Replacing files is only the default if there is nothing else to do.
  const [again, setAgain] = useState(unconverted.length === 0);
  const comics = again && list.canReplace ? [...unconverted, ...outdated] : unconverted;

  const convert = async (addWhenDone: boolean) => {
    setAdding(true);
    await list.convertBooks(
      comics.map((comic) => comic.book_id),
      addWhenDone,
    );
    onClose();
  };

  if (unconverted.length + outdated.length === 0) {
    return (
      <Dialog title="Nothing to convert" className="jobs" onClose={onClose}>
        <p>Every comic in {series} is converted with its current settings.</p>
      </Dialog>
    );
  }

  const total = comics.reduce((sum, comic) => sum + (comic.bytes ?? 0), 0);
  return (
    <Dialog
      title={
        comics.length === 0
          ? "Convert the series"
          : `Convert ${comics.length} ${comics.length === 1 ? "comic" : "comics"}`
      }
      className="jobs"
      onClose={onClose}
    >
      <p>
        The comics in {series} use the settings of the series, except for comics that have their
        own.
      </p>
      {outdated.length > 0 && !list.canReplace && (
        <p className="note">
          {outdated.length === 1 ? "1 comic has" : `${outdated.length} comics have`} a KEPUB with
          old settings. This app cannot replace old files, because its API key may not delete.
        </p>
      )}
      {outdated.length > 0 && list.canReplace && (
        <label className="check">
          <input
            type="checkbox"
            checked={again}
            onChange={(event) => setAgain(event.target.checked)}
          />
          <span>
            {outdated.length === 1
              ? "Redo 1 comic that has a KEPUB with old settings"
              : `Redo ${outdated.length} comics that have a KEPUB with old settings`}
            <small>
              The new KEPUB replaces the old one in BookOrbit, which may lose your reading position
              in it.
            </small>
          </span>
        </label>
      )}
      {comics.length > 0 && (
        <>
          <ul className="compact">
            {comics.map((comic) => (
              <li key={comic.book_id}>
                <span>{comic.title}</span>
                <small>
                  {[comic.outdated && "old settings", comic.bytes && fileSize(comic.bytes)]
                    .filter(Boolean)
                    .join(", ")}
                </small>
              </li>
            ))}
          </ul>
          <div className="actions">
            <button
              type="button"
              className="primary"
              disabled={adding}
              onClick={() => void convert(true)}
            >
              Convert and add to BookOrbit
            </button>
            <button
              type="button"
              disabled={adding}
              onClick={() => void convert(false)}
            >
              Only convert
            </button>
          </div>
          <p className="note">
            The app downloads {fileSize(total)} from BookOrbit, one comic at a time. It does not add a
            comic by itself if the crop may cut something off, so that you can look at it first.
          </p>
        </>
      )}
    </Dialog>
  );
}
