# BookOrbit comic converter

Shows how a CBZ or CBR will look on a Kobo Libra Colour after [KCC](https://github.com/ciromattia/kcc) converts it. You change the crop, spread and colour settings, compare each page with the original, and then convert the comic to a KEPUB.

It cannot connect to BookOrbit yet, so you download the result and add it yourself. See [the plan](docs/plan.md).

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
| `DATA_DIR` | `data` | Where opened and converted comics are kept. It holds the 10 most recently opened comics and the last 20 conversions, and deletes older ones. |
| `CONVERT_WORKERS` | 8, or the CPU count if lower | Processes KCC uses for the comic it is converting |
| `PREVIEW_WORKERS` | 4, or the CPU count if lower | Pages converted at the same time |
