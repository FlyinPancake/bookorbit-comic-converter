import { useEffect, useState } from "react";
import { getDownloaded, type LibraryComic } from "./api";
import { fileSize } from "./Library";

/** Covers the page while a comic opens. A comic from BookOrbit is downloaded first. */
export function Opening({ name, comic }: { name: string; comic?: LibraryComic }) {
  const [downloaded, setDownloaded] = useState<number | null>(null);
  const id = comic?.book_id;

  useEffect(() => {
    if (id === undefined) return;
    // A failed check is not worth a message. The request that opens the comic reports problems.
    const check = () => getDownloaded(id).then(({ bytes }) => setDownloaded(bytes), () => {});
    const timer = setInterval(check, 500);
    return () => clearInterval(timer);
  }, [id]);

  const total = comic?.bytes ?? 0;
  const downloading = downloaded !== null && downloaded < total;
  return (
    <div className="cover">
      <div>
        <p role="status">Opening {name}…</p>
        {downloading && (
          <>
            <progress value={downloaded} max={total} aria-label="Download from BookOrbit" />
            <p className="detail">
              Downloaded {fileSize(downloaded)} of {fileSize(total)}
            </p>
          </>
        )}
        {downloaded !== null && !downloading && <p className="detail">Unpacking the pages</p>}
      </div>
    </div>
  );
}
