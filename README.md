# BookOrbit comic converter

Shows how a CBZ, CBR or PDF will look on a Kobo Libra Colour after [KCC](https://github.com/ciromattia/kcc) converts it. You change the crop, spread and colour settings, compare each page with the original, and then convert the comic to a KEPUB. The other Kobos that KCC knows are in the settings, and the preview draws [each one to scale](docs/devices.md).

Tick "Real size" to see the Kobo as large as it is in your hand. The first time, you match a drawn bank card to a real one, because a browser cannot know the size of your monitor.

It can open comics from a [BookOrbit](https://github.com/bookorbit/bookorbit) library and add the KEPUB to the same book, so that BookOrbit syncs it to the Kobo. See [the plan](docs/plan.md) for what comes next.

## Run it

You need [mise](https://mise.jdx.dev/getting-started.html), and the `7z` command.

```sh
mise install
mise run setup
mise run start
```

Then open <http://127.0.0.1:8000>. For development, `mise run dev` reloads on changes and serves the UI on <http://127.0.0.1:5174>. `mise run check` runs the linters and tests. The CBR tests are skipped without the `rar` command.

The app has no login, so do not expose it without one in front.

| Variable | Default | Meaning |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Address to listen on |
| `PORT` | `8000` | Port to listen on |
| `DATA_DIR` | `data` | Where opened and converted comics are kept. It holds the 10 most recently opened comics, up to 20 GB, and the last 20 conversions. It deletes older ones, except the latest file of a BookOrbit comic that was not added to its book yet. It also holds the saved settings, and the list of files that the app added to BookOrbit. |
| `CONVERT_WORKERS` | 8, or the CPU count if lower | Processes KCC uses for the comic it is converting |
| `PREVIEW_WORKERS` | 4, or the CPU count if lower | Pages converted at the same time |

## Run it in a container

```sh
docker build -t comic-converter .
docker run --rm -p 127.0.0.1:8000:8000 -v comic-converter:/data comic-converter
```

The image runs as user 65532 and writes only to `/data` and `/tmp`, so the rest of the filesystem can be read-only. If you mount a folder on `/data`, that user must own it. `/api/health` answers without a login or BookOrbit, for monitoring.

With `CONVERT_WORKERS=4` and `PREVIEW_WORKERS=2`, a memory limit of 2 GB is enough for a 2 GB comic.

Pushing a tag such as `v0.1.0` publishes the image to `ghcr.io`.

## Connect it to BookOrbit

Without these settings, the app only opens files from your computer.

| Variable | Meaning |
| --- | --- |
| `BOOKORBIT_URL` | The address of BookOrbit, such as `https://books.example.com` |
| `BOOKORBIT_API_KEY_FILE` | A file that contains the API key |
| `BOOKORBIT_API_KEY` | The API key itself, if you do not use a file |
| `BOOKORBIT_LIBRARY` | The names of the libraries to list, separated by commas, such as `Comics,Books`. Without it, the app lists every library that the key can read. It skips libraries that do not have one folder per book. |

Limit the API key to these libraries, with read and write access and the permissions to download, upload and delete books. Without the permission to delete, everything works except replacing a KEPUB. The browser never receives the key.

### What it changes in BookOrbit

The app changes BookOrbit only when you press "Add to BookOrbit", "Replace in BookOrbit" or "Convert and add to BookOrbit", or when you confirm "Replace anyway".

- If the book has no KEPUB or EPUB, the app adds the new KEPUB.
- If the book has a KEPUB that this app added, the app uploads the new one, checks that BookOrbit has all of it, and then deletes the old one. BookOrbit keeps the reading position with the file, so it may be lost.
- If the book has any other KEPUB or EPUB, the app refuses until you press "Replace anyway". It then names the files that it would delete and asks you to confirm. BookOrbit deletes them from its disk, and the app cannot bring them back. "Convert the series" never replaces such files.

It never changes or deletes the comic itself. If you delete `DATA_DIR`, the app no longer knows which files it added, so it asks before it replaces them.

### Finding a comic

The search box looks in the titles, series and authors. It ignores accents and punctuation, so "oriasgyemant" finds "Az Óriásgyémánt Elrablása".

You can group the library by series or by author, and sort it by series, title, date added or size. A comic that is the only one of its series or author goes to "Everything else". Each browser remembers the grouping and the order.

These filters show comics by their state:

- "Not converted": the comic has no KEPUB or EPUB.
- "Converted here": this app added the KEPUB.
- "Converted elsewhere": the KEPUB or EPUB came from somewhere else.
- "Old settings": the settings changed after the conversion.
- "Needs a look": a conversion or upload failed, or there are pages to check.

In the list of conversions, press a title to open its comic.

### Settings of a series

Settings for a BookOrbit comic are saved in `DATA_DIR` for its whole series, unless you choose "Only this comic". "Convert the series" converts every comic in the series that has no KEPUB or EPUB yet. It can also redo the comics that the app converted with other settings than the current ones. The library lists those under "Old settings".

### PDFs

The app cannot tell a comic from an ordinary PDF, so the library lists PDFs separately. It leaves out books that also have an EPUB or another e-book format. A PDF moves to the comics once you have added its KEPUB.

KCC takes the images out of a PDF that has only one image on each page. It draws the pages of any other PDF, which takes longer.

## Pages to check

KCC sometimes crops too much. After a conversion, the app lists the pages where letters or drawings go on across the edge of the crop. A comic with such pages is not added to BookOrbit by itself, so that you can look at them first.

The check compares the edges of the crop only. It does not notice when a page has nothing but one large drawing across the edge, or when the colours came out badly.

It was written against BookOrbit 3.13.0.
