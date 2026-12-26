import { type ReactNode, useCallback, useEffect, useState } from "react";
import {
  addJob,
  cancelJob,
  type Comic,
  convertBooks,
  fileSize,
  getJobs,
  type Job,
  jobFileUrl,
  type Library,
  type LibraryComic,
  removeJob,
  type Settings,
  uploadJob,
  withoutExtension,
} from "./api";
import { ConvertSeries } from "./ConvertSeries";
import { Dialog } from "./Dialog";
import { Done, Problem } from "./icons";
import { ReplaceOther } from "./ReplaceOther";

export const isActive = (job: Job) => job.status === "queued" || job.status === "running";

export interface JobList {
  jobs: Job[];
  /** The title in BookOrbit if there is one, because file names can be cryptic. */
  nameOf: (job: Job) => string;
  /** The KEPUB or EPUB that the job's book has in BookOrbit already. */
  existing: (job: Job) => "none" | "replaceable" | "not allowed" | "foreign";
  /** Opens the job's comic. Missing when there is nothing left to open. */
  opener: (job: Job) => (() => void) | undefined;
  /** Whether the API key may delete the files that this app replaces. */
  canReplace: boolean;
  convert: (comic: Comic, settings: Settings) => Promise<void>;
  convertBooks: (books: number[], addWhenDone: boolean) => Promise<void>;
  cancel: (job: Job) => Promise<void>;
  remove: (job: Job) => Promise<void>;
  /** `confirmed` are the ids of files that this app did not add and that the user agreed to delete. */
  upload: (job: Job, confirmed?: number[]) => Promise<void>;
}

/** The queue, newest first. It is fetched again every second while something is converting or uploading. */
export function useJobs(
  library: Library | undefined,
  onError: (message: string) => void,
): Omit<JobList, "opener"> {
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

  const canReplace = library?.can_replace ?? false;
  const bookOf = (job: Job) => library?.comics.find((comic) => comic.book_id === job.book_id);

  return {
    jobs,
    nameOf: (job) => bookOf(job)?.title ?? withoutExtension(job.name),
    existing: (job) => {
      const book = bookOf(job);
      if (!book?.kobo_format) return "none";
      if (!book.added_by_app) return "foreign";
      return canReplace ? "replaceable" : "not allowed";
    },
    canReplace,
    convert: (comic, settings) => run(addJob(comic.id, settings)),
    convertBooks: (books, addWhenDone) => run(convertBooks(books, addWhenDone)),
    cancel: (job) => run(cancelJob(job.id)),
    remove: (job) => run(removeJob(job.id)),
    upload: (job, confirmed = []) => run(uploadJob(job.id, confirmed)),
  };
}

const jobsOf = (list: JobList, comic: Comic) =>
  list.jobs.filter(
    (job) => job.comic_id === comic.id || (comic.book && job.book_id === comic.book.book_id),
  );

export const latestJob = (list: JobList, comic: Comic) => jobsOf(list, comic)[0];

export function ConvertBar({
  comic,
  settings,
  library,
  list,
  onRefreshLibrary,
  onCheck,
}: {
  comic: Comic;
  settings: Settings;
  library: LibraryComic[];
  list: JobList;
  onRefreshLibrary: () => Promise<void>;
  /** Shows the pages where the crop may cut something off. */
  onCheck: () => void;
}) {
  const [adding, setAdding] = useState(false);
  const jobs = jobsOf(list, comic);
  const latest = jobs[0];
  const damaged = comic.pages.findIndex((page) => page.damaged) + 1;
  const alreadyQueued = jobs.some(
    (job) => isActive(job) && sameSettings(job.settings, settings),
  );
  const outdated = latest?.status === "done" && !sameSettings(latest.settings, settings);
  // A finished file that fits the settings needs no other conversion, so adding it comes first.
  const finished = latest?.status === "done" && !outdated;

  return (
    <section className="convert" aria-label="Convert">
      {latest && (
        <div className="job">
          <JobStatus job={latest} list={list} />
          {isActive(latest) && <CancelButton job={latest} list={list} />}
          <JobFiles job={latest} />
        </div>
      )}
      {!!latest?.to_check.length && (
        <button type="button" onClick={onCheck}>
          {latest.to_check.length === 1
            ? "Look at the page to check"
            : `Look at the ${latest.to_check.length} pages to check`}
        </button>
      )}
      {outdated && <small>You changed the settings after this conversion.</small>}
      {latest && canAdd(latest) && <AddButton job={latest} list={list} primary={finished} />}
      {!alreadyQueued && (
        <button
          type="button"
          className={finished ? undefined : "primary"}
          disabled={adding || damaged > 0}
          onClick={async () => {
            setAdding(true);
            await list.convert(comic, settings);
            setAdding(false);
          }}
        >
          {latest?.status === "done" ? "Convert again" : "Convert comic"}
        </button>
      )}
      <ConvertSeries comic={comic} library={library} list={list} onRefresh={onRefreshLibrary} />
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
  // The queue is worked through from the oldest, and the latest result matters most.
  const active = list.jobs.filter(isActive).reverse();
  const ended = list.jobs.filter((job) => !isActive(job));
  return (
    <Dialog title="Conversions" className="jobs" onClose={onClose}>
      {list.jobs.length === 0 && <p>There are no conversions.</p>}
      <JobGroup title="In progress" jobs={active} list={list} />
      <JobGroup title="Finished" jobs={ended} list={list} />
      {ended.some((job) => job.status === "done") && (
        <p className="note">
          KEPUB and EPUB are the same file with a different extension. BookOrbit sends a .kepub to
          your Kobo as it is, and converts an .epub again first.
        </p>
      )}
    </Dialog>
  );
}

function JobGroup({ title, jobs, list }: { title: string; jobs: Job[]; list: JobList }) {
  if (jobs.length === 0) return null;
  return (
    <section>
      <h3>{title}</h3>
      <ul>
        {jobs.map((job) => (
          <li key={job.id} className="job">
            <JobName job={job} list={list} />
            <JobStatus job={job} list={list} />
            {isActive(job) ? (
              <CancelButton job={job} list={list} />
            ) : (
              job.upload !== "running" && (
                <button
                  type="button"
                  aria-label={`Remove ${list.nameOf(job)}`}
                  onClick={() => list.remove(job)}
                >
                  Remove
                </button>
              )
            )}
            <JobFiles job={job}>{canAdd(job) && <AddButton job={job} list={list} />}</JobFiles>
          </li>
        ))}
      </ul>
    </section>
  );
}

function JobName({ job, list }: { job: Job; list: JobList }) {
  const open = list.opener(job);
  return (
    <strong>
      {open ? (
        <button
          type="button"
          className="link"
          onClick={(event) => {
            // The page behind the dialog cannot be used while the comic opens.
            event.currentTarget.closest("dialog")!.close();
            open();
          }}
        >
          {list.nameOf(job)}
        </button>
      ) : (
        list.nameOf(job)
      )}
    </strong>
  );
}

function JobStatus({ job, list }: { job: Job; list: JobList }) {
  const waiting = list.jobs.filter((other) => isActive(other) && other.id < job.id).length;
  const name = list.nameOf(job);
  return (
    <div className="job-status">
      <p data-problem={job.status === "failed" || undefined}>
        {job.status === "done" && <Done />}
        {job.status === "failed" && <Problem />}
        <span>{describe(job, waiting)}</span>
      </p>
      {job.status === "running" && (
        <progress
          value={job.pages_done || undefined}
          max={job.pages || undefined}
          aria-label={`Converting ${name}`}
        />
      )}
      {isActive(job) && job.add_when_done && (
        <small>It will be added to BookOrbit when it is done.</small>
      )}
      {job.to_check.length > 0 && (
        <p>
          <Problem />
          <span>
            The crop may cut something off on {pageList(job.to_check)}.
            {job.add_when_done && !job.upload && " So it was not added to BookOrbit yet."}
          </span>
        </p>
      )}
      {job.upload === "running" && (
        <>
          <p>
            Adding to BookOrbit, {fileSize(job.uploaded_bytes)} of {fileSize(job.bytes!)}
          </p>
          <progress
            value={job.uploaded_bytes}
            max={job.bytes!}
            aria-label={`Adding ${name} to BookOrbit`}
          />
        </>
      )}
      {job.upload === "failed" && (
        <p data-problem>
          <Problem />
          <span>{job.upload_error}</span>
        </p>
      )}
      {job.upload === "done" && (
        <p>
          <Done />
          <span>{job.replaced ? "Replaced the old file in BookOrbit" : "Added to BookOrbit"}</span>
        </p>
      )}
      {job.replaced && (
        <small>
          If your Kobo still shows the old version after a sync, remove the download there and
          download it again.
        </small>
      )}
    </div>
  );
}

const CancelButton = ({ job, list }: { job: Job; list: JobList }) => (
  <button
    type="button"
    aria-label={`Cancel ${list.nameOf(job)}`}
    onClick={() => list.cancel(job)}
  >
    Cancel
  </button>
);

const canAdd = (job: Job) =>
  job.status === "done" && !!job.book_id && job.upload !== "running" && job.upload !== "done";

function AddButton({
  job,
  list,
  primary = false,
}: {
  job: Job;
  list: JobList;
  primary?: boolean;
}) {
  const existing = list.existing(job);
  if (existing === "not allowed" || (existing === "foreign" && !list.canReplace)) {
    return (
      <small>
        This app cannot replace the file that BookOrbit already has, because its API key may not
        delete files.
      </small>
    );
  }
  if (existing === "foreign") return <ReplaceOther job={job} list={list} />;
  const replaces = existing === "replaceable";
  return (
    <>
      <button
        type="button"
        className={primary ? "primary" : undefined}
        onClick={() => list.upload(job)}
      >
        {job.upload === "failed"
          ? "Try again"
          : replaces
            ? "Replace in BookOrbit"
            : "Add to BookOrbit"}
      </button>
      {replaces && (
        <small>
          This deletes the KEPUB from the earlier conversion. BookOrbit may lose your reading
          position in it.
        </small>
      )}
    </>
  );
}

const PAGES_NAMED = 6;

/** Such as "page 4", "pages 4 and 9", or "pages 1, 2, 3, 4, 5, 6, and 20 more". */
function pageList(pages: number[]) {
  const names = pages.slice(0, PAGES_NAMED).map(String);
  if (pages.length > PAGES_NAMED) names.push(`${pages.length - PAGES_NAMED} more`);
  return `${pages.length === 1 ? "page" : "pages"} ${new Intl.ListFormat("en").format(names)}`;
}

function JobFiles({ job, children }: { job: Job; children?: ReactNode }) {
  if (job.status !== "done") return null;
  return (
    <div className="job-files">
      {children}
      <a href={jobFileUrl(job, "kepub")} download>
        Download KEPUB
      </a>
      <a href={jobFileUrl(job, "epub")} download>
        Download EPUB
      </a>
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
      const time = new Date(job.finished_at! * 1000);
      const clock = time.toLocaleTimeString([], { timeStyle: "short" });
      const day =
        time.toDateString() === new Date().toDateString()
          ? "today"
          : time.toLocaleDateString([], { dateStyle: "medium" });
      return `Converted ${day}, ${clock}, ${(job.bytes! / 1024 ** 2).toFixed(1)}\u00a0MB`;
    }
    case "failed":
      return job.error;
    case "cancelled":
      return "Cancelled";
  }
}
