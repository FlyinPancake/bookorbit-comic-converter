# BookOrbit comic converter

[![CI](https://github.com/FlyinPancake/bookorbit-comic-converter/actions/workflows/ci.yml/badge.svg)](https://github.com/FlyinPancake/bookorbit-comic-converter/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/tag/FlyinPancake/bookorbit-comic-converter?label=release)](https://github.com/FlyinPancake/bookorbit-comic-converter/tags)

A web app that converts CBZ, CBR and PDF comics to KEPUB with [KCC](https://github.com/ciromattia/kcc), and shows each page as it will look on your Kobo before you convert.

![A page of Mooncakes next to its preview on a Kobo Libra Colour, with the settings on the right](docs/images/preview.webp)

It can read comics from a [BookOrbit](https://github.com/bookorbit/bookorbit) library and add the KEPUB to the same book. BookOrbit syncs EPUB and KEPUB files to a Kobo, but not CBZ, CBR or PDF.

- **Preview.** KCC converts the page you are looking at, so the preview and the finished file match. You see it next to the original, with the cropped area marked.
- **Settings.** Change the crop, double-page spreads, reading direction, colour and gamma, and the preview follows. Settings are saved for a series or for one comic.
- **15 Kobo profiles.** Each one is [drawn to scale](docs/devices.md), and you can show it at its real size on your monitor. Only the Libra Colour was tested with a real device.
- **Whole series.** Convert every comic in a series that has no KEPUB yet, and add them to BookOrbit when they are done.
- **Crop warnings.** After a conversion, the app lists the pages where the crop may cut something off.

[The guide](docs/guide.md) explains the library, the filters and the settings.

## Quick start

```sh
docker run --rm -p 127.0.0.1:8000:8000 -v comic-converter:/data \
  ghcr.io/flyinpancake/bookorbit-comic-converter:0.5.0
```

Open <http://127.0.0.1:8000> and drop a comic on the page.

> [!WARNING]
> The app has no login. Put one in front of it before you make it reachable for others.

## Connect it to BookOrbit

![The library, with the comics that are not converted yet at the top](docs/images/library.webp)

Create an API key in BookOrbit and set these variables. Without them, the app only opens files from your computer.

| Variable | Meaning |
| --- | --- |
| `BOOKORBIT_URL` | The address of BookOrbit, such as `https://books.example.com` |
| `BOOKORBIT_API_KEY_FILE` | A file that contains the API key |
| `BOOKORBIT_API_KEY` | The API key itself, if you do not use a file |
| `BOOKORBIT_LIBRARY` | The libraries to list, separated by commas, such as `Comics,Books`. Without it, the app lists every library that the key can read. |

- Limit the key to these libraries. It needs read and write access, and the permissions to download, upload and delete books. Without the permission to delete, everything works except replacing a KEPUB.
- The libraries must have one folder per book. The app skips the others.
- The browser never receives the key.
- The app was written against BookOrbit 3.13.0.

### What it changes in BookOrbit

The app never changes or deletes the comic itself. It adds or replaces a KEPUB only when you press a button that says so.

| The book has | What happens |
| --- | --- |
| No KEPUB or EPUB | The app adds the new KEPUB. |
| A KEPUB that this app added | The app uploads the new one, checks that BookOrbit has all of it, and then deletes the old one. You may lose your reading position, because BookOrbit keeps it with the file. |
| Any other KEPUB or EPUB | The app refuses until you press "Replace anyway". It then names the files that it would delete and asks you to confirm. BookOrbit deletes them from its disk, and the app cannot bring them back. |

"Convert the series" never replaces files that this app did not add. If you delete `DATA_DIR`, the app no longer knows which files it added, so it asks before it replaces them.

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Address to listen on |
| `PORT` | `8000` | Port to listen on |
| `DATA_DIR` | `data` | Where the app keeps comics, conversions, saved settings, and the list of files that it added to BookOrbit |
| `CONVERT_WORKERS` | 8, or the CPU count if lower | Processes KCC uses for the comic it is converting |
| `PREVIEW_WORKERS` | 4, or the CPU count if lower | Pages converted at the same time for the preview |

**Disk.** `DATA_DIR` holds the 10 most recently opened comics, up to 20 GB, and the last 20 conversions. The app deletes older ones, except the latest file of a BookOrbit comic that was not added to its book yet.

**Memory.** With `CONVERT_WORKERS=4` and `PREVIEW_WORKERS=2`, a limit of 2 GB is enough for a 2 GB comic.

**Container.** The image runs as user 65532 and writes only to `/data` and `/tmp`, so the rest of the filesystem can be read-only. If you mount a folder on `/data`, that user must own it. `/api/health` answers without BookOrbit, for monitoring.

## Development

You need [mise](https://mise.jdx.dev/getting-started.html) and the `7z` command.

| Command | What it does |
| --- | --- |
| `mise install` | Installs Bun and uv |
| `mise run setup` | Installs the dependencies |
| `mise run start` | Builds the UI and serves everything on <http://127.0.0.1:8000> |
| `mise run dev` | Reloads on changes and serves the UI on <http://127.0.0.1:5174> |
| `mise run check` | Runs the linters and tests. The CBR tests are skipped without the `rar` command. |

Pushing a tag such as `v0.1.0` publishes the image to `ghcr.io`. [The plan](docs/plan.md) explains the design and what comes next.

## License

[AGPL-3.0](LICENSE). You may use, change and share the app. If you share a changed version, or let others use it over a network, you must offer them its source code under the same license.

The app uses [PyMuPDF](https://github.com/pymupdf/PyMuPDF), which is under the AGPL, and [KCC](https://github.com/ciromattia/kcc), which is under the ISC license. The comics in the screenshots belong to their owners and are not covered by this license.
