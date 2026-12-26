import { flushSaves } from "./saving";

export interface Device {
  id: string;
  name: string;
  width: number;
  height: number;
}

export interface Settings {
  device: string;
  right_to_left: boolean;
  spreads: "split" | "rotate" | "both";
  crop: "off" | "margins" | "margins_and_numbers";
  crop_strength: number;
  colour: boolean;
  reduce_rainbow: boolean;
  gamma: number;
  contrast: "off" | "greyscale" | "all";
  size: "shrink" | "enlarge" | "stretch";
  background: "auto" | "white" | "black";
  jpeg_quality: number;
}

export interface Options {
  devices: Device[];
  defaults: Settings;
}

export interface Page {
  width: number;
  height: number;
  damaged: boolean;
}

export interface Comic {
  id: string;
  name: string;
  series: string | null;
  number: string | null;
  right_to_left: boolean;
  pages: Page[];
  /** Set when the comic was opened from BookOrbit. */
  book?: { book_id: number; title: string; series_id?: number | null; series?: string | null };
  saved?: Saved;
}

export type Scope = "series" | "book";

/** Settings on the server. They are null until something was changed. */
export interface Saved {
  scope: Scope;
  settings: Settings | null;
}

export interface LibraryComic {
  book_id: number;
  title: string;
  series_id: number | null;
  series: string | null;
  authors: string[];
  /** When BookOrbit found it, as an ISO date. */
  added_at: string | null;
  format: "cbz" | "cbr" | "pdf";
  bytes: number | null;
  /** The format that BookOrbit can already send to a Kobo. */
  kobo_format: "kepub" | "epub" | null;
  /** Whether this app added that file. It never replaces any other. */
  added_by_app: boolean;
  /** Whether that file was converted with settings other than the saved ones. */
  outdated: boolean;
  cover_version: string | null;
}

export interface Library {
  connected: boolean;
  /** Whether the API key may delete the files that this app replaces. */
  can_replace: boolean;
  comics: LibraryComic[];
}

export interface Output {
  part: "whole" | "first_half" | "second_half" | "rotated";
  width: number;
  height: number;
  bytes: number;
  colour: boolean;
  black_background: boolean;
}

export interface Crop {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface Preview {
  key: string;
  outputs: Output[];
  crop: Crop | null;
  /** The sides where the crop runs through letters or drawings. */
  cut: (keyof Crop)[];
}

export interface Job {
  id: number;
  /** Empty if the comic was converted without being opened. */
  comic_id: string;
  name: string;
  settings: Settings;
  /** Zero until the comic was downloaded. */
  pages: number;
  downloaded_bytes: number;
  pages_done: number;
  status: "queued" | "running" | "done" | "failed" | "cancelled";
  error: string | null;
  bytes: number | null;
  finished_at: number | null;
  /** The BookOrbit book this comic came from. */
  book_id: number | null;
  upload: "running" | "done" | "failed" | null;
  upload_error: string | null;
  add_when_done: boolean;
  uploaded_bytes: number;
  /** Whether the upload replaced an earlier KEPUB or EPUB. */
  replaced: boolean;
  /** The pages where the crop may cut something off. */
  to_check: number[];
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new Error("The converter is not responding. Check that it is running.");
  }
  if (response.status === 204) return undefined as T;
  if (response.ok) return response.json();
  const body = await response.json().catch(() => null);
  throw new Error(
    typeof body?.detail === "string"
      ? body.detail
      : `The converter returned error ${response.status}.`,
  );
}

export const getOptions = () => request<Options>("/api/options");

export async function getComic(id: string) {
  await flushSaves();
  return request<Comic>(`/api/comics/${id}`);
}

export const saveSettings = (comic: string, scope: Scope, settings: Settings) =>
  request<Saved>(`/api/comics/${comic}/settings`, {
    ...json({ scope, settings }),
    method: "PUT",
    // Lets the request finish if the page is closed right after a change.
    keepalive: true,
  });

/** Drops the settings that a comic has of its own. */
export const dropOwnSettings = (comic: string) =>
  request<Saved>(`/api/comics/${comic}/settings`, { method: "DELETE" });

export const openComic = (file: File) =>
  request<Comic>(`/api/comics?name=${encodeURIComponent(file.name)}`, {
    method: "POST",
    body: file,
  });

export async function getLibrary() {
  // Which comics are outdated depends on the saved settings.
  await flushSaves();
  return request<Library>("/api/library");
}

export async function openBook(comic: LibraryComic) {
  await flushSaves();
  return request<Comic>(`/api/library/${comic.book_id}/open`, { method: "POST" });
}

export async function convertBooks(book_ids: number[], add_when_done: boolean) {
  await flushSaves();
  return request<Job[]>("/api/library/convert", json({ book_ids, add_when_done }));
}

export const getDownloaded = (book: number) =>
  request<{ bytes: number | null }>(`/api/library/${book}/download`);

export const coverUrl = (comic: LibraryComic, large = false) =>
  `/api/library/${comic.book_id}/cover?v=${encodeURIComponent(comic.cover_version ?? "")}${large ? "&large=true" : ""}`;

export const getPreview = (
  comic: string,
  page: number,
  settings: Settings,
  signal: AbortSignal,
) =>
  request<Preview>(`/api/comics/${comic}/pages/${page}/preview`, {
    ...json(settings),
    signal,
  });

const json = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

export const getJobs = () => request<Job[]>("/api/jobs");

export const addJob = (comic_id: string, settings: Settings) =>
  request<Job>("/api/jobs", json({ comic_id, settings }));

export const cancelJob = (id: number) =>
  request<Job>(`/api/jobs/${id}/cancel`, { method: "POST" });

export interface OtherFile {
  id: number;
  name: string;
  bytes: number;
}

/** The KEPUBs and EPUBs of the job's book that this app did not add. */
export const getOtherFiles = (id: number) =>
  request<OtherFile[]>(`/api/jobs/${id}/other-files`);

/** `confirmed` are the ids of other files that the user agreed to delete. */
export const uploadJob = (id: number, confirmed: number[]) =>
  request<Job>(`/api/jobs/${id}/upload`, json({ confirmed }));

export const removeJob = (id: number) =>
  request<void>(`/api/jobs/${id}`, { method: "DELETE" });

export const jobFileUrl = (job: Job, extension: "kepub" | "epub") =>
  `/api/jobs/${job.id}/file?extension=${extension}`;

export const fileSize = (bytes: number) =>
  bytes >= 1024 ** 3
    ? `${(bytes / 1024 ** 3).toFixed(1)} GB`
    : `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`;

export const originalUrl = (comic: string, page: number) =>
  `/api/comics/${comic}/pages/${page}/original`;

export const thumbnailUrl = (comic: string, page: number) =>
  `/api/comics/${comic}/pages/${page}/thumbnail`;

export const outputUrl = (comic: string, preview: Preview, index: number) =>
  `/api/comics/${comic}/previews/${preview.key}/${index}`;

export const comicTitle = (comic: Comic) =>
  comic.book?.title ??
  (comic.series
    ? [comic.series, comic.number && `#${comic.number}`].filter(Boolean).join(" ")
    : withoutExtension(comic.name));

export const withoutExtension = (name: string) => name.replace(/\.(cb[zr]|pdf)$/i, "");
