import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  addJob,
  cancelJob,
  type Comic,
  convertBooks,
  fileSize,
  getJobs,
  type Job,
  jobFileUrl,
  removeJob,
  type LibraryComic,
  type Settings,
  uploadJob,
} from "./api";
import { ConvertSeries } from "./ConvertSeries";

export const isActive = (job: Job) => job.status === "queued" || job.status === "running";

export interface JobList {
  jobs: Job[];
  convert: (comic: Comic, settings: Settings) => Promise<void>;
  convertBooks: (books: number[], addWhenDone: boolean) => Promise<void>;
  cancel: (job: Job) => Promise<void>;
  remove: (job: Job) => Promise<void>;
  upload: (job: Job) => Promise<void>;
}

/** The queue, newest first. It is fetched again every second while something is converting or uploading. */
export function useJobs(onError: (message: string) => void): JobList {
  const [jobs, setJobs] = useState<Job[]>([]);
  const active = jobs.some((job) => isActive(job) || job.upload === "running");

  const refresh = useCallback(() => getJobs().then(setJobs), []);

  useEffect(() => {
    refresh().catch(() => {});
  }, [refresh]);

  useEffect(() => {
    if (!active) return;
    // A failed refresh is not worth a message. The next one may work.
    const timer = setInterval(() => refresh().catch(() => {}), 1000);
    return () => clearInterval(timer);
  }, [active, refresh]);

  const run = async (task: Promise<unknown>) => {
    try {
      await task;
    } catch (error) {
      onError((error as Error).message);
    }
    await refresh().catch(() => {});
  };

  return {
    jobs,
    convert: (comic, settings) => run(addJob(comic.id, settings)),
    convertBooks: (books, addWhenDone) => run(convertBooks(books, addWhenDone)),
    cancel: (job) => run(cancelJob(job.id)),
    remove: (job) => run(removeJob(job.id)),
    upload: (job) => run(uploadJob(job.id)),
  };
}

export function ConvertBar({
  comic,
  settings,
  library,
  list,
}: {
  comic: Comic;
  settings: Settings;
  library: LibraryComic[];
  list: JobList;
}) {
  const [adding, setAdding] = useState(false);
  const jobs = list.jobs.filter(
    (job) =>
      job.comic_id === comic.id || (comic.book && job.book_id === comic.book.book_id),
  );
  const latest = jobs[0];
  const damaged = comic.pages.findIndex((page) => page.damaged) + 1;
  const alreadyQueued = jobs.some(
    (job) => isActive(job) && sameSettings(job.settings, settings),
  );
  const outdated = latest?.status === "done" && !sameSettings(latest.settings, settings);

  return (
    <section className="convert" aria-label="Convert">
      {latest && <JobStatus job={latest} list={list} />}
      {outdated && <small>You changed the settings after this conversion.</small>}
      <button
        type="button"
        className="primary"
        disabled={adding || alreadyQueued || damaged > 0}
        onClick={async () => {
          setAdding(true);
          await list.convert(comic, settings);
          setAdding(false);
        }}
      >
        {latest?.status === "done" ? "Convert again" : "Convert comic"}
      </button>
      <ConvertSeries comic={comic} library={library} list={list} />
      {damaged > 0 && <small>Page {damaged} is damaged, so KCC cannot convert this comic.</small>}
    </section>
  );
}

const sameSettings = (a: Settings, b: Settings) =>
  (Object.keys(b) as (keyof Settings)[]).every((key) => a[key] === b[key]);

export function JobsButton({ list }: { list: JobList }) {
  const [open, setOpen] = useState(false);
  const active = list.jobs.filter(isActive).length;
  if (list.jobs.length === 0) return null;
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        {active ? `Conversions, ${active} left` : "Conversions"}
      </button>
      {open && <JobsDialog list={list} onClose={() => setOpen(false)} />}
    </>
  );
}

function JobsDialog({ list, onClose }: { list: JobList; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => dialog.current!.showModal(), []);
  return (
    <dialog ref={dialog} className="jobs" onClose={onClose} aria-labelledby="jobs-title">
      <header>
        <h2 id="jobs-title">Conversions</h2>
        <button type="button" onClick={() => dialog.current!.close()}>
          Close
        </button>
      </header>
      <p className="quiet">
        KEPUB and EPUB are the same file with a different extension. BookOrbit sends a .kepub to
        your Kobo as it is, and converts an .epub again first.
      </p>
      {list.jobs.length === 0 ? (
        <p>There are no conversions.</p>
      ) : (
        <ul>
          {list.jobs.map((job) => (
            <li key={job.id}>
              <strong>{job.name}</strong>
              <JobStatus job={job} list={list} removable />
            </li>
          ))}
        </ul>
      )}
    </dialog>
  );
}

function JobStatus({
  job,
  list,
  removable = false,
}: {
  job: Job;
  list: JobList;
  removable?: boolean;
}) {
  const waiting = list.jobs.filter((other) => isActive(other) && other.id < job.id).length;
  return (
    <div className="job" data-status={job.status}>
      <p>{describe(job, waiting)}</p>
      {isActive(job) && job.add_when_done && <p>It will be added to BookOrbit when it is done.</p>}
      {job.status === "running" && job.pages > 0 && (
        <progress value={job.pages_done} max={job.pages} aria-label={`Converting ${job.name}`} />
      )}
      {job.upload === "running" && (
        <>
          <p>
            Adding to BookOrbit, {fileSize(job.uploaded_bytes)} of {fileSize(job.bytes!)}
          </p>
          <progress
            value={job.uploaded_bytes}
            max={job.bytes!}
            aria-label={`Adding ${job.name} to BookOrbit`}
          />
        </>
      )}
      {job.upload === "failed" && <p className="failure">{job.upload_error}</p>}
      {job.upload === "done" && <p>Added to BookOrbit</p>}
      <div className="job-actions">
        {job.status === "done" && job.book_id && !["running", "done"].includes(job.upload ?? "") && (
          <button type="button" onClick={() => list.upload(job)}>
            {job.upload === "failed" ? "Try adding again" : "Add to BookOrbit"}
          </button>
        )}
        {isActive(job) && (
          <button type="button" onClick={() => list.cancel(job)}>
            Cancel
          </button>
        )}
        {job.status === "done" && (
          <>
            <a className="button" href={jobFileUrl(job, "kepub")} download>
              Download KEPUB
            </a>
            <a className="button" href={jobFileUrl(job, "epub")} download>
              Download EPUB
            </a>
          </>
        )}
        {removable && !isActive(job) && job.upload !== "running" && (
          <button type="button" aria-label={`Remove ${job.name}`} onClick={() => list.remove(job)}>
            Remove
          </button>
        )}
      </div>
    </div>
  );
}

function describe(job: Job, waiting: number) {
  switch (job.status) {
    case "queued":
      return waiting === 1 ? "Waiting for 1 other comic" : `Waiting for ${waiting} other comics`;
    case "running":
      if (job.pages === 0) {
        return job.downloaded_bytes
          ? `Downloading from BookOrbit, ${fileSize(job.downloaded_bytes)}`
          : "Getting the comic from BookOrbit";
      }
      if (job.pages_done === 0) return "Unpacking";
      if (job.pages_done >= job.pages) return "Building the book";
      return `Converted ${job.pages_done} of ${job.pages} pages`;
    case "done": {
      const time = new Date(job.finished_at! * 1000).toLocaleString([], {
        dateStyle: "medium",
        timeStyle: "short",
      });
      return `Converted ${time}, ${(job.bytes! / 1024 ** 2).toFixed(1)} MB`;
    }
    case "failed":
      return job.error;
    case "cancelled":
      return "Cancelled";
  }
}
