import { useState } from "react";
import { coverUrl, type Library, type LibraryComic } from "./api";
import { type JobList, JobsButton } from "./Jobs";

export function LibraryPage({
  library,
  error,
  jobs,
  onOpen,
  onOpenFile,
  onRetry,
}: {
  library: Library | undefined;
  error: string;
  jobs: JobList;
  onOpen: (comic: LibraryComic) => void;
  onOpenFile: () => void;
  onRetry: () => void;
}) {
  const [show, setShow] = useState<"all" | "unconverted">("all");
  const comics = library?.comics ?? [];
  const unconverted = comics.filter((comic) => !comic.kobo_format);
  const shown = show === "all" ? comics : unconverted;

  return (
    <main className="library">
      <header>
        <h1>Comics in BookOrbit</h1>
        <JobsButton list={jobs} />
        <button type="button" onClick={onOpenFile}>
          Open a file
        </button>
      </header>
      {error ? (
        <div className="message" role="alert">
          <p>{error}</p>
          <button type="button" className="primary" onClick={onRetry}>
            Try again
          </button>
        </div>
      ) : !library ? (
        <p className="message">Loading your comics…</p>
      ) : comics.length === 0 ? (
        <p className="message">
          BookOrbit has no CBZ or CBR comics in a library with one folder per book.
        </p>
      ) : (
        <>
          <fieldset className="filter">
            <legend className="hidden">Show</legend>
            <div className="choices">
              <label>
                <input
                  type="radio"
                  name="show"
                  checked={show === "all"}
                  onChange={() => setShow("all")}
                />
                <span>All {comics.length}</span>
              </label>
              <label>
                <input
                  type="radio"
                  name="show"
                  checked={show === "unconverted"}
                  onChange={() => setShow("unconverted")}
                />
                <span>Not converted {unconverted.length}</span>
              </label>
            </div>
          </fieldset>
          {shown.length === 0 && <p className="message">Every comic has been converted.</p>}
          <ul>
            {shown.map((comic) => (
              <li key={comic.book_id}>
                <button type="button" onClick={() => onOpen(comic)}>
                  <Cover key={comic.cover_version} comic={comic} />
                  <strong>{comic.title}</strong>
                  {comic.series && !startsWith(comic.title, comic.series) && (
                    <span>{comic.series}</span>
                  )}
                  <span>
                    {comic.format.toUpperCase()}
                    {comic.bytes ? `, ${fileSize(comic.bytes)}` : ""}
                  </span>
                  <span className="state" data-converted={comic.kobo_format ? "" : undefined}>
                    {comic.kobo_format
                      ? `Has ${comic.kobo_format === "epub" ? "an EPUB" : "a KEPUB"}`
                      : "Not converted"}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </main>
  );
}

function Cover({ comic }: { comic: LibraryComic }) {
  const [missing, setMissing] = useState(comic.cover_version === null);
  return (
    <span className="book-cover">
      {!missing && (
        <img src={coverUrl(comic)} alt="" loading="lazy" onError={() => setMissing(true)} />
      )}
    </span>
  );
}

const startsWith = (title: string, series: string) =>
  title.toLowerCase().startsWith(series.toLowerCase());

export const fileSize = (bytes: number) =>
  bytes >= 1024 ** 3
    ? `${(bytes / 1024 ** 3).toFixed(1)} GB`
    : `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`;
