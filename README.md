# BookOrbit comic converter

Shows how a CBZ or CBR will look on a Kobo Libra Colour after [KCC](https://github.com/ciromattia/kcc) converts it. You change the crop, spread and colour settings, compare each page with the original, and then convert the comic to a KEPUB.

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
| `DATA_DIR` | `data` | Where opened and converted comics are kept. It holds the 10 most recently opened comics, up to 20 GB, and the last 20 conversions. It deletes older ones, except the latest file of a BookOrbit comic that was not added to its book yet. |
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
| `BOOKORBIT_LIBRARY` | The name of the library to list. Without it, the app lists every library that the key can read and that has one folder per book. |

Limit the API key to the comics library, with read and write access and the permissions to download and upload books. The browser never receives the key.

Settings for a BookOrbit comic are saved in `DATA_DIR` for its whole series, unless you choose "Only this comic". "Convert the series" converts every comic in the series that has no KEPUB or EPUB yet.

The app changes BookOrbit only when you press "Add to BookOrbit" or "Convert and add to BookOrbit". It never changes or deletes a file there. If the book already has a KEPUB or EPUB, the app refuses, so delete that file in BookOrbit first.

It was written against BookOrbit 3.13.0.
