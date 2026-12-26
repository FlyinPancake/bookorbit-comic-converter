import type { Job, LibraryComic } from "./api";

/** What to show of the library. It is kept while a comic is open, but not after a reload. */
export interface Filter {
  query: string;
  kind: "comics" | "pdfs";
  state: State;
}
export type State = "all" | "unconverted" | "here" | "elsewhere" | "outdated" | "trouble";

/** How to lay the comics out. The browser remembers it. */
export interface Arrangement {
  group: "none" | "series" | "author";
  sort: "series" | "title" | "added" | "size";
}

export const everything: Filter = { query: "", kind: "comics", state: "all" };

/** A PDF may be an ordinary book. It counts as a comic once this app has converted it. */
export const kindOf = (comic: LibraryComic): Filter["kind"] =>
  comic.format === "pdf" && !comic.added_by_app ? "pdfs" : "comics";

/** What went wrong with the latest conversion, or what to look at before it is added. */
export function troubleOf(comic: LibraryComic, jobs: Job[]) {
  const job = jobs.find((candidate) => candidate.book_id === comic.book_id);
  if (job?.upload === "failed") {
    return comic.kobo_format ? "Could not be replaced" : "Could not be added";
  }
  if (job?.status === "done" && !job.upload && job.to_check.length) return "Has pages to check";
  if (job?.status === "failed" && !comic.kobo_format) return "Conversion failed";
  return undefined;
}

export function isIn(state: State, comic: LibraryComic, jobs: Job[]) {
  switch (state) {
    case "all":
      return true;
    case "unconverted":
      return !comic.kobo_format;
    case "here":
      return comic.added_by_app;
    case "elsewhere":
      return !!comic.kobo_format && !comic.added_by_app;
    case "outdated":
      return comic.outdated;
    case "trouble":
      return !!troubleOf(comic, jobs);
  }
}

/** Without accents and punctuation, so that "oriasgyemant" and "spiderman" find their comics. */
const plain = (text: string) =>
  text
    .normalize("NFD")
    .replace(/[^\p{L}\p{N}\s]/gu, "")
    .toLowerCase();

/** Every word has to be somewhere in the title, the series or the authors. */
export function matcher(query: string) {
  const words = plain(query).split(/\s+/).filter(Boolean);
  return (comic: LibraryComic) => {
    const text = plain([comic.title, comic.series, ...comic.authors].join(" "));
    return words.every((word) => text.includes(word));
  };
}

const { compare } = new Intl.Collator(undefined, { numeric: true });

/** The library comes in the order of the series. */
function sorted(comics: LibraryComic[], sort: Arrangement["sort"]) {
  switch (sort) {
    case "series":
      return comics;
    case "title":
      return comics.toSorted((a, b) => compare(a.title, b.title));
    case "added":
      return comics.toSorted((a, b) => (b.added_at ?? "").localeCompare(a.added_at ?? ""));
    case "size":
      return comics.toSorted((a, b) => (b.bytes ?? 0) - (a.bytes ?? 0));
  }
}

const groupOf = (comic: LibraryComic, by: Arrangement["group"]) =>
  by === "series" ? comic.series : by === "author" ? comic.authors[0] : null;

export interface Group {
  /** Missing for the comics that share their series or author with no other. */
  name?: string;
  comics: LibraryComic[];
}

/** `all` decides what is a group, so that a search does not break a series up. */
export function arrange(shown: LibraryComic[], all: LibraryComic[], by: Arrangement): Group[] {
  const sizes = Map.groupBy(all, (comic) => groupOf(comic, by.group));
  const groups = Map.groupBy(sorted(shown, by.sort), (comic) => {
    const name = groupOf(comic, by.group);
    return name && sizes.get(name)!.length > 1 ? name : undefined;
  });
  const rest = groups.get(undefined);
  groups.delete(undefined);
  return [
    ...[...groups].map(([name, comics]) => ({ name, comics })),
    ...(rest ? [{ comics: rest }] : []),
  ];
}
