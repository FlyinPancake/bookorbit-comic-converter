import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type Comic,
  comicTitle,
  getComic,
  getLibrary,
  getOptions,
  type Job,
  type Library,
  type LibraryComic,
  openBook,
  openComic,
  type Options,
} from "./api";
import { everything } from "./filter";
import { type JobList, JobsButton, useJobs } from "./Jobs";
import { LibraryPage } from "./Library";
import { Notice, NoticeContext } from "./Notice";
import { Opening } from "./Opening";
import { Studio } from "./Studio";
import { transition } from "./transition";

const comicInUrl = () => location.hash.slice(1);

const goHome = (change: "pushState" | "replaceState") =>
  history[change](null, "", location.pathname);

export function App() {
  const [options, setOptions] = useState<Options>();
  const [comic, setComic] = useState<Comic>();
  const [opening, setOpening] = useState<{ name: string; comic?: LibraryComic }>();
  const [library, setLibrary] = useState<Library>();
  const [libraryError, setLibraryError] = useState("");
  const [error, setError] = useState("");
  const [filter, setFilter] = useState(everything);
  const [dragging, setDragging] = useState(false);
  const queue = useJobs(library, setError);
  const picker = useRef<HTMLInputElement>(null);
  // Counts what was opened, so that a comic that was cancelled does not appear after all.
  const attempt = useRef(0);
  const notice = useMemo(() => ({ message: error, dismiss: () => setError("") }), [error]);

  useEffect(() => {
    getOptions().then(setOptions, (e: Error) => setError(e.message));
  }, []);

  useEffect(() => {
    document.title = comic ? `${comicTitle(comic)} | Comic converter` : "Comic converter";
  }, [comic]);

  // The address holds the open comic, so that reload, back and forward work.
  useEffect(() => {
    const followUrl = async () => {
      const id = comicInUrl();
      const mine = ++attempt.current;
      setComic(undefined);
      setOpening(undefined);
      if (!id) return;
      setOpening({ name: "the last comic" });
      try {
        const found = await getComic(id);
        if (attempt.current === mine) setComic(found);
      } catch (e) {
        if (attempt.current !== mine) return;
        setError((e as Error).message);
        goHome("replaceState");
      } finally {
        if (attempt.current === mine) setOpening(undefined);
      }
    };
    void followUrl();
    window.addEventListener("popstate", followUrl);
    return () => window.removeEventListener("popstate", followUrl);
  }, []);

  const refreshLibrary = useCallback(async () => {
    setLibraryError("");
    try {
      setLibrary(await getLibrary());
    } catch (e) {
      setLibraryError((e as Error).message);
    }
  }, []);

  // Coming back from a comic also checks for changes in BookOrbit.
  // So does each file that was added, because its comic then has a KEPUB.
  const atHome = !comic;
  const added = queue.jobs.filter((job) => job.upload === "done").length;
  useEffect(() => {
    if (atHome || added) void refreshLibrary();
  }, [atHome, added, refreshLibrary]);

  const open = useCallback(
    async (
      name: string,
      load: () => Promise<Comic>,
      fromLibrary?: LibraryComic,
      cover?: HTMLElement,
    ) => {
      const mine = ++attempt.current;
      setError("");
      if (cover) cover.style.viewTransitionName = "opened-cover";
      transition(() => {
        // Only one element at a time may have the name.
        if (cover) cover.style.viewTransitionName = "";
        setOpening({ name, comic: fromLibrary });
      });
      try {
        const opened = await load();
        if (attempt.current !== mine) return;
        if (comicInUrl() !== opened.id) history.pushState(null, "", `#${opened.id}`);
        transition(() => {
          setOpening(undefined);
          setComic(opened);
        });
      } catch (e) {
        if (attempt.current !== mine) return;
        setError((e as Error).message);
        setOpening(undefined);
      }
    },
    [],
  );
  // The server still finishes a download, so opening the same comic again continues with it.
  const cancelOpening = () => {
    attempt.current++;
    setOpening(undefined);
    if (!comic && comicInUrl()) goHome("replaceState");
  };
  const openFile = (file: File | undefined) => {
    if (file && !opening) void open(file.name, () => openComic(file));
  };

  const opener = (job: Job) => {
    const book = library?.comics.find((other) => other.book_id === job.book_id);
    if (!book && !job.comic_id) return undefined;
    return () => {
      // Opening it again would go back to its first page.
      if (comic && (comic.id === job.comic_id || (book && comic.book?.book_id === book.book_id)))
        return;
      const load = () => (book ? openBook(book) : getComic(job.comic_id));
      void open(queue.nameOf(job), load, book);
    };
  };
  const jobs: JobList = { ...queue, opener };

  const pick = () => picker.current?.click();

  return (
    <NoticeContext value={notice}>
      <div
        className="app"
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragging(false);
        }}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          openFile(event.dataTransfer.files[0]);
        }}
      >
        <input
          ref={picker}
          type="file"
          accept=".cbz,.cbr,.pdf"
          hidden
          onChange={(event) => {
            openFile(event.target.files?.[0]);
            event.target.value = "";
          }}
        />
        <div inert={!!opening}>
          {comic && options ? (
            <Studio
              key={comic.id}
              comic={comic}
              options={options}
              library={library?.comics ?? []}
              onRefreshLibrary={refreshLibrary}
              jobs={jobs}
              onError={setError}
              onOpenFile={pick}
              onLibrary={
                library?.connected === false
                  ? undefined
                  : () => {
                      goHome("pushState");
                      setComic(undefined);
                    }
              }
            />
          ) : comic ? null : library?.connected === false ? (
            <Welcome jobs={jobs} onOpenFile={options && pick} />
          ) : (
            <LibraryPage
              library={library}
              error={libraryError}
              jobs={jobs}
              filter={filter}
              onFilter={setFilter}
              onOpen={(chosen, cover) =>
                void open(chosen.title, () => openBook(chosen), chosen, cover)
              }
              onOpenFile={pick}
              onRetry={() => void refreshLibrary()}
            />
          )}
        </div>
        <Notice />
        {opening && (
          <Opening name={opening.name} comic={opening.comic} onCancel={cancelOpening} />
        )}
        {dragging && !opening && <div className="drop">Drop the comic to open it</div>}
      </div>
    </NoticeContext>
  );
}

/** The home page when BookOrbit is not set up. */
function Welcome({ jobs, onOpenFile }: { jobs: JobList; onOpenFile?: () => void }) {
  return (
    <main className="welcome">
      {/* A Libra Colour with a page still in blue pencil. In millimetres. */}
      <svg className="blank-device" viewBox="0 0 144.6 161" aria-hidden="true">
        <rect className="body" width="144.6" height="161" rx="7" />
        <rect className="paper" x="8" y="9.4" width="107" height="142.2" />
        <path
          className="pencil"
          d="M17 19h89v36H17zM17 60h51v40H17zM73 60h33v40H73zM17 105h33v37H17zM55 105h51v37H55z"
        />
        <rect className="key" x="127" y="55" width="6" height="23" rx="3" />
        <rect className="key" x="127" y="83" width="6" height="23" rx="3" />
      </svg>
      <div>
        <h1>See a comic on your Kobo before you convert it</h1>
        <p>
          Open a CBZ, CBR or PDF, adjust how its pages are cropped and split, and compare each page
          with the original.
        </p>
        <button type="button" className="primary" onClick={onOpenFile} disabled={!onOpenFile}>
          Open a comic
        </button>
        <p className="quiet">You can also drop a file anywhere on this page.</p>
        <JobsButton list={jobs} />
      </div>
    </main>
  );
}
