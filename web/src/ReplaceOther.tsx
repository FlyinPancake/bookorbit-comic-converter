import { useEffect, useState } from "react";
import { fileSize, getOtherFiles, type Job, type OtherFile } from "./api";
import { Dialog } from "./Dialog";
import type { JobList } from "./Jobs";

/** Offers to replace a KEPUB or EPUB that this app did not add, and asks before it does. */
export function ReplaceOther({ job, list }: { job: Job; list: JobList }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <small>BookOrbit already has a file for the Kobo that this app did not add.</small>
      <button type="button" onClick={() => setOpen(true)}>
        Replace anyway
      </button>
      {open && <ConfirmDialog job={job} list={list} onClose={() => setOpen(false)} />}
    </>
  );
}

function ConfirmDialog({ job, list, onClose }: { job: Job; list: JobList; onClose: () => void }) {
  const [files, setFiles] = useState<OtherFile[]>();
  const [error, setError] = useState("");

  useEffect(() => {
    getOtherFiles(job.id).then(setFiles, (problem: Error) => setError(problem.message));
  }, [job.id]);

  const name = list.nameOf(job);
  const them = files?.length === 1 ? "it" : "them";
  // The server deletes only the files that are shown here.
  const upload = () => {
    void list.upload(
      job,
      files!.map((file) => file.id),
    );
    onClose();
  };

  return (
    <Dialog
      title={files && files.length > 1 ? `Replace ${files.length} files?` : "Replace this file?"}
      className="jobs"
      onClose={onClose}
    >
      {error && <p role="alert">{error}</p>}
      {!files && !error && <p role="status">Asking BookOrbit which files {name} has.</p>}
      {files?.length === 0 && (
        <>
          <p>The other file of {name} is no longer in BookOrbit, so nothing will be deleted.</p>
          <div className="actions">
            <button type="button" className="primary" onClick={upload}>
              Add to BookOrbit
            </button>
          </div>
        </>
      )}
      {!!files?.length && (
        <>
          <p>
            The new KEPUB of {name} takes the place of{" "}
            {files.length === 1 ? "this file" : "these files"}:
          </p>
          <ul className="compact">
            {files.map((file) => (
              <li key={file.id}>
                <span>{file.name}</span>
                <small>{fileSize(file.bytes)}</small>
              </li>
            ))}
          </ul>
          <p>
            BookOrbit deletes {them} from its disk for good, and this app cannot bring {them} back.
            You may lose your reading position too. The comic itself stays.
          </p>
          <div className="actions">
            <button type="button" className="primary" onClick={upload}>
              Delete and replace
            </button>
            <button type="button" onClick={onClose}>
              Keep {them}
            </button>
          </div>
        </>
      )}
    </Dialog>
  );
}
