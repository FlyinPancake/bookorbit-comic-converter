import { useEffect, useMemo, useState } from "react";
import {
  type Comic,
  getPreview,
  type Options,
  type Preview,
  type Settings,
} from "./api";
import { Filmstrip } from "./Filmstrip";
import { ConvertBar, type JobList, JobsButton } from "./Jobs";
import { SettingsPanel } from "./SettingsPanel";
import { Stage } from "./Stage";
import { useStored } from "./storage";

const TYPING = "input:not([type=radio], [type=checkbox]), select, textarea, dialog";

export function Studio({
  comic,
  options,
  jobs,
  onOpenAnother,
}: {
  comic: Comic;
  options: Options;
  jobs: JobList;
  onOpenAnother: () => void;
}) {
  const defaults = useMemo(
    () => ({ ...options.defaults, right_to_left: comic.right_to_left }),
    [options, comic],
  );
  const [settings, setSettings] = useStored<Settings>(`settings:${comic.id}`, defaults);
  const [pinned, setPinned] = useStored<number[]>(`pinned:${comic.id}`, []);
  const [page, setPage] = useState(1);
  const { preview, error, busy } = usePreview(comic, page, settings);
  const device =
    options.devices.find((candidate) => candidate.id === settings.device) ?? options.devices[0]!;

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
      if (event.key === "ArrowRight") setPage((n) => Math.min(n + 1, comic.pages.length));
      else if (event.key === "ArrowLeft") setPage((n) => Math.max(n - 1, 1));
      else if (event.key === "p") togglePin();
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const title = comic.series
    ? [comic.series, comic.number && `#${comic.number}`].filter(Boolean).join(" ")
    : comic.name;

  return (
    <div className="studio">
      <header>
        <h1 title={comic.name}>{title}</h1>
        <JobsButton list={jobs} />
        <button type="button" onClick={onOpenAnother}>
          Open another comic
        </button>
      </header>
      <Stage
        comic={comic}
        page={page}
        device={device}
        preview={preview}
        error={error}
        busy={busy}
        rightToLeft={settings.right_to_left}
      />
      <Filmstrip
        comic={comic}
        page={page}
        pinned={pinned}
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
        onChange={(change) => setSettings((current) => ({ ...current, ...change }))}
      >
        <ConvertBar comic={comic} settings={settings} list={jobs} />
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
