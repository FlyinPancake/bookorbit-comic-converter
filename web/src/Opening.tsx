import { useEffect, useState } from "react";
import { coverUrl, fileSize, getDownloaded, type LibraryComic } from "./api";
import { usePageColour } from "./colour";
import { Cover } from "./Library";

/** Covers the page while a comic opens. A comic from BookOrbit is downloaded first. */
export function Opening({
  name,
  comic,
  onCancel,
}: {
  name: string;
  comic?: LibraryComic;
  onCancel: () => void;
}) {
  const [downloaded, setDownloaded] = useState<number | null>(null);
  const id = comic?.book_id;
  usePageColour(comic?.cover_version ? coverUrl(comic) : undefined);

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
    <div className="opening">
      <div>
        {comic && <Cover comic={comic} large />}
        <div>
          <p role="status">Opening {name}</p>
          <progress
            value={downloading ? downloaded : undefined}
            max={downloading ? total : undefined}
            aria-label={downloading ? "Download from BookOrbit" : `Opening ${name}`}
          />
          <p className="detail">
            {downloading
              ? `Downloaded ${fileSize(downloaded)} of ${fileSize(total)}`
              : downloaded !== null
                ? "Unpacking the pages"
                : ""}
          </p>
          <button type="button" onClick={onCancel}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
