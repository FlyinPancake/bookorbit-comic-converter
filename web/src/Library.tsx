import { type MouseEvent, type ReactNode, useState } from "react";
import { coverUrl, fileSize, type Library, type LibraryComic } from "./api";
import { usePageColour } from "./colour";
import { Done, Problem } from "./icons";
import { isActive, type JobList, JobsButton } from "./Jobs";
import { Masthead } from "./Masthead";

/** More panels than this get too narrow to recognise a cover. */
const PANELS = 4;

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
  /** The cover is the element that was clicked. It moves to the next screen. */
  onOpen: (comic: LibraryComic, cover: HTMLElement) => void;
  onOpenFile: () => void;
  onRetry: () => void;
}) {
  const [show, setShow] = useState<keyof typeof groups>("all");
  // A PDF may be an ordinary book. It counts as a comic once this app has converted it.
  const isComic = (comic: LibraryComic) => comic.format !== "pdf" || comic.added_by_app;
  const listed = library?.comics ?? [];
  const comics = listed.filter(isComic);
  const unconverted = comics.filter((comic) => !comic.kobo_format);
  const groups = {
    all: comics,
    unconverted,
    outdated: comics.filter((comic) => comic.outdated),
    pdfs: listed.filter((comic) => !isComic(comic)),
  };
  // The last comic of a group may have left it.
  const group = groups[show].length || show === "unconverted" ? show : "all";
  const shown = groups[group];
  // The page takes the colour of the comic that was pointed at last.
  const [pointed, setPointed] = useState<LibraryComic>();
  const colourful = [pointed, ...unconverted, ...comics].find((comic) => comic?.cover_version);
  usePageColour(colourful && coverUrl(colourful));
  const actions = (comic: LibraryComic) => ({
    onPointerEnter: () => setPointed(comic),
    onFocus: () => setPointed(comic),
    onClick: (event: MouseEvent<HTMLElement>) =>
      onOpen(comic, event.currentTarget.querySelector<HTMLElement>(".art")!),
  });

  return (
    <div className="library">
      <header className="bar">
        <Masthead>Comics in BookOrbit</Masthead>
        <JobsButton list={jobs} />
        <button type="button" onClick={onOpenFile}>
          Open a file
        </button>
      </header>
      <main>
        {error ? (
          <div className="message" role="alert">
            <p>{error}</p>
            <button type="button" className="primary" onClick={onRetry}>
              Try again
            </button>
          </div>
        ) : !library ? (
          <>
            <p className="hidden" role="status">
              Loading your comics
            </p>
            <ul aria-hidden="true">
              {Array.from({ length: 8 }, (_, index) => (
                <li key={index} className="book">
                  <span className="art loading" />
                </li>
              ))}
            </ul>
          </>
        ) : listed.length === 0 ? (
          <p className="message">
            BookOrbit has no CBZ, CBR or PDF files in a library with one folder per book.
          </p>
        ) : (
          <>
            {unconverted.length > 0 && (
              <section className="splash" aria-labelledby="splash-title">
                <h2 id="splash-title">
                  {unconverted.length === 1
                    ? "1 comic is not converted yet"
                    : `${unconverted.length} comics are not converted yet`}
                </h2>
                <div className="panels">
                  {unconverted.slice(0, PANELS).map((comic) => (
                    <button
                      key={comic.book_id}
                      type="button"
                      className="panel"
                      {...actions(comic)}
                    >
                      <Cover key={comic.cover_version} comic={comic} large />
                      <span className="caption">
                        <strong>{comic.title}</strong>
                        <span>{describe(comic, jobs) ?? file(comic)}</span>
                      </span>
                    </button>
                  ))}
                </div>
              </section>
            )}
            <fieldset className="filter">
              <legend className="hidden">Show</legend>
              <div className="choices">
                {(Object.keys(groups) as (keyof typeof groups)[])
                  .filter((name) => groups[name].length || name === "all" || name === "unconverted")
                  .map((name) => (
                    <label key={name}>
                      <input
                        type="radio"
                        name="show"
                        checked={group === name}
                        onChange={() => setShow(name)}
                      />
                      <span>
                        {GROUPS[name]} {groups[name].length}
                      </span>
                    </label>
                  ))}
              </div>
            </fieldset>
            {group === "outdated" && (
              <p className="hint">
                Their settings changed after they were converted. Open one to convert it again, or
                to convert its series again.
              </p>
            )}
            {group === "pdfs" && (
              <p className="hint">
                These may be comics or ordinary books. The app cannot tell, so open the ones that
                are comics. A PDF moves to your comics once you have converted and added it.
              </p>
            )}
            {shown.length === 0 && (
              <p className="message">
                {group === "all" ? "There are no comics yet." : "Every comic has been converted."}
              </p>
            )}
            <ul>
              {shown.map((comic) => (
                <li key={comic.book_id}>
                  <button type="button" className="book" {...actions(comic)}>
                    <Cover key={comic.cover_version} comic={comic} />
                    <span
                      className="state"
                      data-done={(!comic.outdated && comic.kobo_format) || undefined}
                    >
                      {describe(comic, jobs) ?? "Not converted"}
                    </span>
                    <strong title={comic.title}>{comic.title}</strong>
                    <span className="details">
                      {comic.series && !startsWith(comic.title, comic.series) && (
                        <span title={comic.series}>{comic.series}</span>
                      )}
                      <span>{file(comic)}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </main>
    </div>
  );
}

const GROUPS = {
  all: "All",
  unconverted: "Not converted",
  outdated: "Old settings",
  pdfs: "PDFs",
};

const file = (comic: LibraryComic) =>
  comic.format.toUpperCase() + (comic.bytes ? `, ${fileSize(comic.bytes)}` : "");

/** What happened to a comic so far. Its latest conversion may be further than BookOrbit knows. */
function describe(comic: LibraryComic, { jobs }: JobList): ReactNode {
  const job = jobs.find((candidate) => candidate.book_id === comic.book_id);
  if (job?.status === "queued") return "Waiting to convert";
  if (job && isActive(job)) {
    return job.pages_done > 0 ? `Converted ${job.pages_done} of ${job.pages}` : "Converting";
  }
  if (job?.upload === "running") return "Adding to BookOrbit";
  if (job?.upload === "failed" && comic.added_by_app) return <Failed>Could not be replaced</Failed>;
  if (job?.status === "done" && !job.upload && job.to_check.length) {
    return <Failed>Has pages to check</Failed>;
  }
  if (comic.outdated) return "Has old settings";
  if (comic.kobo_format) {
    return (
      <>
        <Done />
        Has {comic.kobo_format === "epub" ? "an EPUB" : "a KEPUB"}
      </>
    );
  }
  if (job?.upload === "failed") return <Failed>Could not be added</Failed>;
  if (job?.status === "failed") return <Failed>Conversion failed</Failed>;
  if (job?.status === "done" && job.upload !== "done") return "Converted, not added yet";
  return null;
}

const Failed = ({ children }: { children: string }) => (
  <>
    <Problem />
    {children}
  </>
);

export function Cover({ comic, large }: { comic: LibraryComic; large?: boolean }) {
  const [missing, setMissing] = useState(comic.cover_version === null);
  return (
    <span
      className="art"
      // The small cover is there at once, and shows until the large one has loaded.
      style={large && !missing ? { backgroundImage: `url("${coverUrl(comic)}")` } : undefined}
    >
      {missing ? (
        // A large cover has the title next to it already.
        !large && <span aria-hidden="true">{comic.title}</span>
      ) : (
        <img src={coverUrl(comic, large)} alt="" loading="lazy" onError={() => setMissing(true)} />
      )}
    </span>
  );
}

const startsWith = (title: string, series: string) =>
  title.toLowerCase().startsWith(series.toLowerCase());
