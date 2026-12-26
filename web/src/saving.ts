/**
 * Settings are saved shortly after the last change, so that dragging a slider saves once.
 * Requests that depend on saved settings wait for `flushSaves`.
 */
let waiting: (() => Promise<void>) | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
let last = Promise.resolve();

/** `save` must handle its own errors. It replaces a save that has not started. */
export function saveSoon(save: () => Promise<void>) {
  waiting = save;
  clearTimeout(timer);
  timer = setTimeout(flushSaves, 400);
}

export function dropWaitingSave() {
  waiting = undefined;
  clearTimeout(timer);
}

export function flushSaves(): Promise<void> {
  const save = waiting;
  dropWaitingSave();
  if (save) last = last.then(save);
  return last;
}
