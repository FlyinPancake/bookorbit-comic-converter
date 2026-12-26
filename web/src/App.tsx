import { useCallback, useEffect, useRef, useState } from "react";
import { type Comic, getComic, getOptions, openComic, type Options } from "./api";
import { JobsButton, useJobs } from "./Jobs";
import { Studio } from "./Studio";

const comicInUrl = () => location.hash.slice(1);

export function App() {
  const [options, setOptions] = useState<Options>();
  const [comic, setComic] = useState<Comic>();
  const [opening, setOpening] = useState(comicInUrl() ? "the last comic" : "");
  const [error, setError] = useState("");
  const [dragging, setDragging] = useState(false);
  const jobs = useJobs(setError);
  const picker = useRef<HTMLInputElement>(null);

  useEffect(() => {
    getOptions().then(setOptions, (e: Error) => setError(e.message));
    const id = comicInUrl();
    if (!id) return;
    getComic(id)
      .then(setComic, (e: Error) => setError(e.message))
      .finally(() => setOpening(""));
  }, []);

  const open = useCallback(async (file: File | undefined) => {
    if (!file) return;
    setError("");
    setOpening(file.name);
    try {
      const opened = await openComic(file);
      history.replaceState(null, "", `#${opened.id}`);
      setComic(opened);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setOpening("");
    }
  }, []);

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
        void open(event.dataTransfer.files[0]);
      }}
    >
      <input
        ref={picker}
        type="file"
        accept=".cbz,.cbr"
        hidden
        onChange={(event) => {
          void open(event.target.files?.[0]);
          event.target.value = "";
        }}
      />
      {comic && options ? (
        <Studio key={comic.id} comic={comic} options={options} jobs={jobs} onOpenAnother={pick} />
      ) : (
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
            <button type="button" className="primary" onClick={pick} disabled={!options}>
              Open a comic
            </button>
            <p className="quiet">You can also drop a file anywhere on this page.</p>
            <JobsButton list={jobs} />
          </div>
        </main>
      )}
      {error && (
        <div className="notice" role="alert">
          <p>{error}</p>
          <button type="button" onClick={() => setError("")}>
            Dismiss
          </button>
        </div>
      )}
      {opening && (
        <div className="cover" role="status">
          Opening {opening}…
        </div>
      )}
      {dragging && !opening && <div className="cover">Drop the comic to open it</div>}
    </div>
  );
}
