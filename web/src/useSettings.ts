import { useEffect, useRef, useState } from "react";
import { type Comic, dropOwnSettings, saveSettings, type Scope, type Settings } from "./api";
import { dropWaitingSave, flushSaves, saveSoon } from "./saving";
import { useStored } from "./storage";

export interface SettingsState {
  settings: Settings;
  change: (change: Partial<Settings>) => void;
  /** Missing when the comic is not part of a series in BookOrbit. */
  series?: { name: string; scope: Scope; setScope: (scope: Scope) => void };
}

/** Settings of a comic opened as a file. This browser keeps them. */
export function useFileSettings(comic: Comic, defaults: Settings): SettingsState {
  const [settings, setSettings] = useStored<Settings>(`settings:${comic.id}`, defaults);
  return {
    settings,
    change: (change) => setSettings((current) => ({ ...current, ...change })),
  };
}

/** Settings of a comic from BookOrbit. The server keeps them, for the series or for this comic. */
export function useBookSettings(
  comic: Comic,
  defaults: Settings,
  onError: (message: string) => void,
): SettingsState {
  const [scope, setScope] = useState<Scope>(comic.saved?.scope ?? "book");
  const [settings, setSettings] = useState(comic.saved?.settings ?? defaults);
  const latest = useRef(settings);

  useEffect(() => {
    const flush = () => void flushSaves();
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, []);

  const show = (next: Settings) => {
    latest.current = next;
    setSettings(next);
  };
  const save = (target: Scope, next: Settings) =>
    saveSoon(() =>
      saveSettings(comic.id, target, next).then(
        () => {},
        (error: Error) => onError(`Your settings were not saved. ${error.message}`),
      ),
    );

  const change = (part: Partial<Settings>) => {
    show({ ...latest.current, ...part });
    save(scope, latest.current);
  };

  const changeScope = async (next: Scope) => {
    if (next === "book") {
      // A change made for the series just before this still belongs to the series.
      void flushSaves();
      setScope("book");
      save("book", latest.current);
      void flushSaves();
      return;
    }
    dropWaitingSave();
    try {
      await flushSaves();
      const saved = await dropOwnSettings(comic.id);
      setScope("series");
      show(saved.settings ?? defaults);
    } catch (error) {
      onError((error as Error).message);
    }
  };

  return {
    settings,
    change,
    series:
      comic.book?.series_id && comic.book.series
        ? { name: comic.book.series, scope, setScope: (next) => void changeScope(next) }
        : undefined,
  };
}
