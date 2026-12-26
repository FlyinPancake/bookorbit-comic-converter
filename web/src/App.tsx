import { useCallback, useEffect, useRef, useState } from "react";
import {
  type Comic,
  getComic,
  getLibrary,
  getOptions,
  type Library,
  type LibraryComic,
  openBook,
  openComic,
  type Options,
} from "./api";
import { type JobList, JobsButton, useJobs } from "./Jobs";
import { LibraryPage } from "./Library";
import { Opening } from "./Opening";
import { Studio } from "./Studio";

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
  const [dragging, setDragging] = useState(false);
  const jobs = useJobs(setError);
  const picker = useRef<HTMLInputElement>(null);

  useEffect(() => {
    getOptions().then(setOptions, (e: Error) => setError(e.message));
  }, []);

  // The address holds the open comic, so that reload, back and forward work.
  useEffect(() => {
    const followUrl = async () => {
      const id = comicInUrl();
      setComic(undefined);
      if (!id) return;
      setOpening({ name: "the last comic" });
      try {
        const found = await getComic(id);
        if (comicInUrl() === id) setComic(found);
      } catch (e) {
        setError((e as Error).message);
        goHome("replaceState");
      } finally {
        setOpening(undefined);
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
  const added = jobs.jobs.filter((job) => job.upload === "done").length;
  useEffect(() => {
    if (atHome || added) void refreshLibrary();
  }, [atHome, added, refreshLibrary]);

  const open = useCallback(
    async (name: string, load: () => Promise<Comic>, fromLibrary?: LibraryComic) => {
      setError("");
      setOpening({ name, comic: fromLibrary });
      try {
        const opened = await load();
        if (comicInUrl() !== opened.id) history.pushState(null, "", `#${opened.id}`);
        setComic(opened);
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setOpening(undefined);
      }
    },
    [],
  );
  const openFile = (file: File | undefined) => {
    if (file && !opening) void open(file.name, () => openComic(file));
  };

  const pick = () => picker.current?.click();

  return (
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
        accept=".cbz,.cbr"
        hidden
        onChange={(event) => {
          openFile(event.target.files?.[0]);
          event.target.value = "";
        }}
      />
      {comic && options ? (
        <Studio
          key={comic.id}
          comic={comic}
          options={options}
          library={library?.comics ?? []}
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
          onOpen={(chosen) => void open(chosen.title, () => openBook(chosen), chosen)}
          onOpenFile={pick}
          onRetry={() => void refreshLibrary()}
        />
      )}
      {error && (
        <div className="notice" role="alert">
          <p>{error}</p>
          <button type="button" onClick={() => setError("")}>
            Dismiss
          </button>
        </div>
      )}
      {opening && <Opening name={opening.name} comic={opening.comic} />}
      {dragging && !opening && <div className="cover">Drop the comic to open it</div>}
    </div>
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
          Open a CBZ or CBR, adjust how its pages are cropped and split, and compare each page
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
