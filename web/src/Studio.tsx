import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import {
  type Comic,
  comicTitle,
  coverUrl,
  type LibraryComic,
  getPreview,
  type Options,
  type Preview,
  type Settings,
  thumbnailUrl,
} from "./api";
import { usePageColour } from "./colour";
import { Filmstrip, type Shown } from "./Filmstrip";
import { Back } from "./icons";
import { ConvertBar, type JobList, JobsButton, latestJob } from "./Jobs";
import { Masthead } from "./Masthead";
import { useRealSize } from "./RealSize";
import { SettingsPanel } from "./SettingsPanel";
import { Stage } from "./Stage";
import { useStored } from "./storage";
import { type SettingsState, useBookSettings, useFileSettings } from "./useSettings";

const TYPING = "input:not([type=radio], [type=checkbox]), select, textarea, dialog";

interface Props {
  comic: Comic;
  options: Options;
  library: LibraryComic[];
  onRefreshLibrary: () => Promise<void>;
  jobs: JobList;
  onError: (message: string) => void;
  onOpenFile: () => void;
  /** Missing when BookOrbit is not set up. */
  onLibrary?: () => void;
}

export function Studio(props: Props) {
  const { comic, options } = props;
  const defaults = useMemo(
    () => ({ ...options.defaults, right_to_left: comic.right_to_left }),
    [options, comic],
  );
  return comic.book ? (
    <BookStudio {...props} defaults={defaults} />
  ) : (
    <FileStudio {...props} defaults={defaults} />
  );
}

type WithDefaults = Props & { defaults: Settings };

const BookStudio = (props: WithDefaults) => (
  <Desk {...props} state={useBookSettings(props.comic, props.defaults, props.onError)} />
);

const FileStudio = (props: WithDefaults) => (
  <Desk {...props} state={useFileSettings(props.comic, props.defaults)} />
);

function Desk({
  comic,
  options,
  library,
  onRefreshLibrary,
  jobs,
  defaults,
  state,
  onOpenFile,
  onLibrary,
}: WithDefaults & { state: SettingsState }) {
  const { settings } = state;
  const book = library.find((other) => other.book_id === comic.book?.book_id);
  usePageColour(book?.cover_version ? coverUrl(book) : thumbnailUrl(comic.id, 1));
  // BookOrbit rewrites a CBZ when its metadata changes, which gives the comic a new id.
  const owner = comic.book ? `book:${comic.book.book_id}` : comic.id;
  const [pinned, setPinned] = useStored<number[]>(`pinned:${owner}`, []);
  const [page, setPage] = useState(1);
  const [shown, setShown] = useState<Shown>("all");
  const realSize = useRealSize();
  const last = comic.pages.length;
  const toCheck = latestJob(jobs, comic)?.to_check.filter((number) => number <= last) ?? [];
  const groups = { all: null, pinned: pinned.filter((pin) => pin <= last), toCheck };
  // A group can become empty while it is shown.
  const group = groups[shown]?.length ? groups[shown] : null;
  const pages = group ?? comic.pages.map((_, index) => index + 1);
  const previous = pages.filter((number) => number < page).at(-1);
  const next = pages.find((number) => number > page);
  const { preview, error, busy } = usePreview(comic, page, settings);
  const device =
    options.devices.find((candidate) => candidate.id === settings.device) ?? options.devices[0]!;

  // The library may have been scrolled down. The braces matter: newer browsers return a promise
  // from scrollTo, and React would call it as the cleanup function.
  useLayoutEffect(() => {
    window.scrollTo(0, 0);
  }, []);

  const togglePin = () =>
    setPinned((pins) =>
      pins.includes(page) ? pins.filter((pin) => pin !== page) : [...pins, page].sort((a, b) => a - b),
    );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (event.ctrlKey || event.metaKey || event.altKey || target.closest(TYPING)) return;
      // Arrow keys move between radio buttons, so leave them alone there.
      if (target.matches("[type=radio]") && event.key.startsWith("Arrow")) return;
      if (event.key === "ArrowRight") setPage(next ?? page);
      else if (event.key === "ArrowLeft") setPage(previous ?? page);
      else if (event.key === "p") togglePin();
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <div className="studio">
      <header className="bar">
        {onLibrary && (
          <button type="button" onClick={onLibrary}>
            <Back />
            Library
          </button>
        )}
        <Masthead title={comic.name}>{comicTitle(comic)}</Masthead>
        <JobsButton list={jobs} />
        {!onLibrary && (
          <button type="button" onClick={onOpenFile}>
            Open another comic
          </button>
        )}
      </header>
      <Stage
        comic={comic}
        page={page}
        device={device}
        preview={preview}
        error={error}
        busy={busy}
        rightToLeft={settings.right_to_left}
        pixelsPerMm={realSize.pixelsPerMm}
      />
      <Filmstrip
        comic={comic}
        page={page}
        pages={pages}
        previous={previous}
        next={next}
        shown={group ? shown : "all"}
        pinned={groups.pinned}
        toCheck={toCheck}
        realSize={realSize}
        onShow={setShown}
        onSelect={setPage}
        onTogglePin={togglePin}
      />
      <SettingsPanel
        settings={settings}
        defaults={defaults}
        devices={options.devices}
        rotatedAnyway={
          settings.spreads === "split" &&
          !!preview?.outputs.some((output) => output.part === "rotated")
        }
        series={state.series}
        onChange={state.change}
      >
        <ConvertBar
          comic={comic}
          settings={settings}
          library={library}
          list={jobs}
          onRefreshLibrary={onRefreshLibrary}
          onCheck={() => {
            setShown("toCheck");
            setPage(toCheck[0]!);
          }}
        />
      </SettingsPanel>
    </div>
  );
}

/** Keeps showing the last preview of a page while its settings change, and drops it on a new page. */
function usePreview(comic: Comic, page: number, settings: Settings) {
  const [result, setResult] = useState<{ page: number; preview?: Preview; error?: string }>();
  const [busy, setBusy] = useState(true);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setBusy(true);
    const timer = setTimeout(async () => {
      try {
        const preview = await getPreview(comic.id, page, settings, signal);
        if (signal.aborted) return;
        setResult({ page, preview });
        setBusy(false);
        // Get the next page ready, since that is where people usually go.
        if (page < comic.pages.length) {
          await getPreview(comic.id, page + 1, settings, signal).catch(() => {});
        }
      } catch (e) {
        if (signal.aborted) return;
        setResult({ page, error: (e as Error).message });
        setBusy(false);
      }
    }, 120);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [comic, page, settings]);

  const current = result?.page === page ? result : undefined;
  return { preview: current?.preview, error: current?.error, busy };
}
