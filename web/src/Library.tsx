import { type MouseEvent, type ReactNode, useState } from "react";
import { coverUrl, fileSize, type Library, type LibraryComic } from "./api";
import { usePageColour } from "./colour";
import {
  type Arrangement,
  arrange,
  everything,
  type Filter,
  isIn,
  kindOf,
  matcher,
  type State,
  troubleOf,
} from "./filter";
import { Done, Problem, Search } from "./icons";
import { isActive, type JobList, JobsButton } from "./Jobs";
import { Masthead } from "./Masthead";
import { useStored } from "./storage";

/** More panels than this get too narrow to recognise a cover. */
const PANELS = 4;

export function LibraryPage({
  library,
  error,
  jobs,
  filter,
  onFilter,
  onOpen,
  onOpenFile,
  onRetry,
}: {
  library: Library | undefined;
  error: string;
  jobs: JobList;
  filter: Filter;
  onFilter: (filter: Filter) => void;
  /** The cover is the element that was clicked. It moves to the next screen. */
  onOpen: (comic: LibraryComic, cover: HTMLElement) => void;
  onOpenFile: () => void;
  onRetry: () => void;
}) {
  const [by, setBy] = useStored<Arrangement>("library:arrangement", {
    group: "series",
    sort: "series",
  });
  const listed = library?.comics ?? [];
  const { query, kind } = filter;
  const otherKind = kind === "comics" ? "pdfs" : "comics";
  const found = listed.filter(matcher(query));
  const ofKind = listed.filter((comic) => kindOf(comic) === kind);
  const has = (state: State) => ofKind.some((comic) => isIn(state, comic, jobs.jobs));
  // The last comic with this state may have changed.
  const state = filter.state === "unconverted" || has(filter.state) ? filter.state : "all";
  const candidates = found.filter((comic) => kindOf(comic) === kind);
  const shown = candidates.filter((comic) => isIn(state, comic, jobs.jobs));
  const elsewhere = found.filter((comic) => kindOf(comic) === otherKind);
  const pdfs = (kind === "pdfs" ? candidates : elsewhere).length;
  const groups = arrange(shown, ofKind, by);
  const comics = listed.filter((comic) => kindOf(comic) === "comics");
  const unconverted = comics.filter((comic) => !comic.kobo_format);
  const unfiltered = !query.trim() && kind === "comics" && state === "all";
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
            <search className="tools">
              <label className="search">
                <Search />
                <input
                  type="search"
                  aria-label="Search"
                  placeholder="Title, series or author"
                  value={query}
                  onChange={(event) => onFilter({ ...filter, query: event.target.value })}
                />
              </label>
              <Choice
                label="Group by"
                value={by.group}
                options={{ series: "Series", author: "Author", none: "Nothing" }}
                onChange={(group) => setBy({ ...by, group })}
              />
              <Choice
                label="Sort by"
                value={by.sort}
                options={{
                  series: "Series",
                  title: "Title",
                  added: "Newest first",
                  size: "Largest first",
                }}
                onChange={(sort) => setBy({ ...by, sort })}
              />
              {listed.length > comics.length && (
                <Tabs
                  name="kind"
                  label="Kind"
                  value={kind}
                  options={[
                    ["comics", "Comics", found.length - pdfs],
                    ["pdfs", "PDFs", pdfs],
                  ]}
                  onChange={(kind) => onFilter({ ...filter, kind, state: "all" })}
                />
              )}
              <Tabs
                name="state"
                label="State"
                value={state}
                options={(Object.keys(STATES) as State[])
                  .filter((name) => name === "all" || name === "unconverted" || has(name))
                  .map((name) => [
                    name,
                    STATES[name],
                    candidates.filter((comic) => isIn(name, comic, jobs.jobs)).length,
                  ])}
                onChange={(state) => onFilter({ ...filter, state })}
              />
            </search>
            {unfiltered && unconverted.length > 0 && (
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
            <p className="hidden" role="status">
              {shown.length === 1 ? "1 result" : `${shown.length} results`}
            </p>
            {state === "outdated" && (
              <p className="hint">
                Their settings changed after they were converted. Open one to convert it again, or
                to convert its series again.
              </p>
            )}
            {state === "elsewhere" && (
              <p className="hint">
                This app did not add their KEPUB or EPUB. Convert one to replace that file. The app
                asks before it deletes anything.
              </p>
            )}
            {kind === "pdfs" && (
              <p className="hint">
                These may be comics or ordinary books. The app cannot tell, so open the ones that
                are comics. A PDF moves to your comics once you have converted and added it.
              </p>
            )}
            {shown.length === 0 && (
              <div className="message">
                <p>
                  {query.trim()
                    ? `No ${KINDS[kind]} here match "${query.trim()}".`
                    : state === "unconverted" && ofKind.length
                      ? `All ${KINDS[kind]} have been converted.`
                      : `There are no ${KINDS[kind]} here.`}
                </p>
                {elsewhere.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => onFilter({ ...filter, kind: otherKind, state: "all" })}
                  >
                    Show {elsewhere.length} in {KINDS[otherKind]}
                  </button>
                ) : (
                  (query || state !== "all") && (
                    <button type="button" onClick={() => onFilter({ ...everything, kind })}>
                      Clear the search and filters
                    </button>
                  )
                )}
              </div>
            )}
            {groups.map(({ name, comics }) => (
              <section key={name ?? ""} className="group" aria-label={name ?? "Other"}>
                {(name || groups.length > 1) && (
                  <h2>
                    <span>{name ?? "Everything else"}</span>
                    <small>{summary(comics, kind, state)}</small>
                  </h2>
                )}
                <ul>
                  {comics.map((comic) => (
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
                          <Origin comic={comic} heading={name} />
                          <span>{file(comic)}</span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </>
        )}
      </main>
    </div>
  );
}

const KINDS = { comics: "comics", pdfs: "PDFs" };

const STATES: Record<State, string> = {
  all: "All",
  unconverted: "Not converted",
  here: "Converted here",
  elsewhere: "Converted elsewhere",
  outdated: "Old settings",
  trouble: "Needs a look",
};

function Tabs<T extends string>({
  name,
  label,
  value,
  options,
  onChange,
}: {
  name: string;
  label: string;
  value: T;
  /** The value, its label and how many comics it has. */
  options: [T, string, number][];
  onChange: (value: T) => void;
}) {
  return (
    <fieldset className="tabs">
      <legend className="hidden">{label}</legend>
      <div className="choices">
        {options.map(([option, text, count]) => (
          <label key={option}>
            <input
              type="radio"
              name={name}
              checked={value === option}
              onChange={() => onChange(option)}
            />
            <span>
              {text} {count}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: Record<T, string>;
  onChange: (value: T) => void;
}) {
  return (
    <label className="choice">
      <span>{label}</span>
      <select value={value} onChange={(event) => onChange(event.target.value as T)}>
        {(Object.entries(options) as [T, string][]).map(([option, text]) => (
          <option key={option} value={option}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Such as "6 comics, 3 not converted". */
function summary(comics: LibraryComic[], kind: Filter["kind"], state: State) {
  const left = comics.filter((comic) => !comic.kobo_format).length;
  const noun = comics.length === 1 ? KINDS[kind].slice(0, -1) : KINDS[kind];
  const total = `${comics.length} ${noun}`;
  // Any other state says already whether they are converted.
  if (state !== "all") return total;
  return left === 0 ? `${total}, all converted` : `${total}, ${left} not converted`;
}

/** The series, or else the authors, unless the title or the heading says it already. */
function Origin({ comic, heading }: { comic: LibraryComic; heading?: string }) {
  const inSeries = comic.series && !startsWith(comic.title, comic.series);
  const text = inSeries && comic.series !== heading ? comic.series : comic.authors.join(", ");
  return text && text !== heading ? <span title={text}>{text}</span> : null;
}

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
  const trouble = troubleOf(comic, jobs);
  if (trouble) return <Failed>{trouble}</Failed>;
  if (comic.outdated) return "Has old settings";
  if (comic.kobo_format) {
    return (
      <>
        <Done />
        Has {comic.kobo_format === "epub" ? "an EPUB" : "a KEPUB"}
      </>
    );
  }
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
