# BookOrbit comic converter: plan

A web app that lists the comics in a BookOrbit library, previews how KCC (Kindle Comic Converter) will change their pages, and adds the converted file to the same book so BookOrbit can sync it to a Kobo Libra Colour.

BookOrbit's Kobo sync sends only EPUB and KEPUB files. CBZ, CBR and PDF comics never reach the device.

## Scope of the first version

- Sources: CBZ, CBR and PDF from libraries that are `book_per_folder`.
- Output: KEPUB for the Kobo Libra Colour (1264 × 1680). The device is a setting, but only this one is tested.
- One user on a home network. The app has no login of its own, so it must sit behind the reverse proxy's authentication.

Not included: Kindle formats, webtoon mode, panel-by-panel reading, editing metadata, and changes to BookOrbit itself. Webtoon mode is out because KCC stitches pages together there, so a page cannot be previewed on its own.

## What was checked

Checked on 2026-12-26 against KCC commit `3b971ab`, the BookOrbit main branch, and the homelab stack, which pins BookOrbit 3.13.0. The API key docs and the attach endpoint also exist in the 3.13.0 tag. The other BookOrbit behaviour below was read from main.

| Question | Result |
| --- | --- |
| Can KCC process one page the same way it does in a full conversion? | Yes. For CBZ and RAR files, every page was byte-identical to the full conversion with five sets of settings. `tests/test_parity.py` checks this. The pages were synthetic. |
| Is it fast enough to adjust settings live? | One page took 0.24 to 0.46 s and a spread took 1.14 s on the 32-thread desktop. The server has not been measured. |
| Does KCC run without its desktop GUI? | The 13.0.4 release does not, because its command line code imports PySide6. Main dropped that on purpose ([#1546](https://github.com/ciromattia/kcc/pull/1546)), so the app pins commit `3b971ab` until a release includes it. KCC also needs the `7z` command. |
| Can the app talk to BookOrbit without a password? | Yes, with an API key that can be limited to one library. |
| Can a converted file join an existing book? | Yes, with `POST /api/v1/books/:id/files`, but only in a `book_per_folder` library. BookOrbit rejects the call in a `book_per_file` library. |
| Which file does Kobo sync send? | The book's primary file. The default priority is EPUB, KEPUB, PDF, CBZ, CBR, so an added KEPUB becomes primary unless the library's order was changed. |

## Design

### BookOrbit access

The app uses the API for everything and does not mount the comics folder. BookOrbit then does all writes to the library, and the container needs no matching user ids or SELinux labels for it.

1. List libraries, series and books, and mark each comic as not converted, converted, or outdated.
2. Download a source file into a local cache with a size limit.
3. Upload the result to the same book.

The key needs read and write access, the download and upload permissions, and access to the listed libraries only. Its owner needs editor access to them. Replacing an earlier conversion also needs the delete permission. The app deletes file ids that it recorded as its own uploads. It deletes another KEPUB or EPUB only if the user confirmed that file's id, and it never deletes an original. The table `added_files` holds them with their settings, because old jobs are removed.

All BookOrbit calls live in one module, because an update may change the API.

The app refuses to convert from a `book_per_file` library, because BookOrbit cannot attach the result there.

BookOrbit keeps reading progress per file. Progress in the KEPUB does not carry over to the original.

### Preview

The preview shows the original page beside every page KCC makes from it. A spread can become two halves, a rotated page, or both. The user can flip through pages and pin the difficult ones, such as spreads, dark pages and pages with page numbers.

The preview runs KCC's own `imgFileProcessing` function and shows the resulting image files. A test compares them with a full conversion on every KCC upgrade, because that function is internal to KCC.

KCC treats the first page differently, so the preview must tell it which page is first.

The preview cannot show the screen's muted colours. A rough simulation can come later.

### Settings

Shown first: reading direction, spread handling, cropping mode and strength, colour or greyscale, gamma, and rainbow removal for colour e-ink. An advanced section holds upscaling, stretching, border colour, contrast and JPEG quality.

Settings are saved per series, with an optional override per book. There is no library default yet.

### Jobs

KCC keeps its options in a module-level global, so each conversion runs in its own process, one book at a time. It also starts by deleting every `KCC-*` folder in the temp folder, so each conversion needs its own `TMPDIR`. Previews use a separate small process pool, so a running conversion does not block them.

KCC leaves a coloured first page uncropped, and with chapter folders it takes the first page of whichever folder the file system lists first. The app sorts the folders, so it is always the first page of the first chapter, as in the preview.

SQLite stores settings, jobs and added files. A book is outdated when the saved settings differ from those of the KEPUB that the app added. A changed source file does not count, because BookOrbit rewrites a CBZ when its metadata changes.

### Pages to check

KCC crops at most a tenth of the page from each side, so the size of the crop says little about whether it went wrong. The app instead looks along each edge of the crop. It flags a page if at least three separate marks are drawn on both sides of an edge and go on for at least 0.5% of the page. The paper colour is the most common one in the part that was cut off.

Measured on a trade paperback of 187 pages and two scanned books of 131 and 132 pages:

| Crop strength | Pages flagged |
| --- | --- |
| 1, the default | 0, 0 and 0 |
| 2 | 5, 8 and 10 |

Ten of the pages flagged at strength 2 were looked at. Nine lost a part of a letter or drawing, and one lost only a strip of coloured background. The rule misses a single large drawing across the edge.

### Stack

- Backend: Python 3.14 and FastAPI, because KCC is a Python package. KCC is pinned to a commit.
- Frontend: React, TypeScript and Vite with Bun, as in `bookorbit-desktop`.
- Tasks in `mise.toml`.
- One container image, deployed as a stack in `homelab-iac/cakechonker`.

## Milestones

### 0. Device test (done)

A real comic was converted, added to its book in BookOrbit as `.kepub`, and read on the Libra Colour. It reads well, and the reading position shows up in BookOrbit. So the app uploads `.kepub`, which BookOrbit sends to the Kobo unchanged.

The `.epub` route was not tested. BookOrbit would run its own KEPUB conversion on it first, up to a default limit of 100 MB.

### 1. Preview (built)

Open a local CBZ or CBR, change settings, and compare pages.

Done when: previews match the full conversion for both formats, and a setting change shows up within about a second on the server.

### 2. Conversion (built)

Add the job queue, progress, cancelling, and a download of the finished file.

Done when: a downloaded file reads correctly on the Kobo, and a broken archive gives a readable error without stopping the queue.

### 3. BookOrbit (built)

Browse the library, open a book in the preview, and upload the result.

The first real upload was checked on 2026-12-26. BookOrbit made the KEPUB the primary file, returned the same bytes on download, and left the CBZ unchanged.

Converting a comic again replaces the KEPUB that the app added before. BookOrbit refuses two files with the same name in one book, so the names alternate between `Name.kepub` and `Name (2).kepub`. The app uploads the new file, checks its size in BookOrbit, records it, and only then deletes the old one. This was checked on 2026-12-26 against a local BookOrbit 3.13.0: the new file became the primary one, and the comic did not change. Whether the Kobo then downloads the new version was not checked.

The BookOrbit server rewrites a CBZ when its metadata changes, which changes the file's hash. So the app downloads that version again, but keeps the settings and pins under the book's id.

Done when: a comic goes from BookOrbit through the preview to the Kobo without touching a file by hand, and converting it again leaves one KEPUB on the book.

### 4. Series (built)

Save settings per series and queue every book that is not converted.

A queued book is downloaded when its turn comes, into the job's own folder. So a long series does not push out the comics that are open for a preview.

"Convert the series" can also redo the books that were converted with other settings. A book with pages to check is converted, but not added by itself.

Done when: volume 2 converts with the settings chosen for volume 1.

### 5. Deployment (done)

The homelab stack runs it with 4 conversion processes, 2 preview processes and 2 GB of memory. The stack is in the `homelab-iac` repository, behind the Authentik login.

Done when: a comic goes from BookOrbit to the Kobo through the deployed app.

## Risks

- **API changes.** Test the BookOrbit module against each new version before updating the server.
- **Memory on upload.** BookOrbit writes uploads to `/tmp` first, and the homelab stack mounts that as tmpfs. A large file uses that much RAM for a moment.
- **Reconversion.** BookOrbit offers a book to the Kobo again when its file changes, but it cannot make the Kobo drop a copy that it already has. The app says what to do in that case.
- **Native support.** BookOrbit may add CBZ support ([issue 764](https://github.com/bookorbit/bookorbit/issues/764)). The preview and CBR support would still be useful.

## PDF comics

- **Telling comics from other PDFs.** The library lists PDFs separately, and you pick the comics by hand. Books that also have an EPUB are left out. A PDF counts as a comic once the app has added its KEPUB.
- **Preview accuracy.** KCC decides once per PDF whether to take out the images or draw the pages. The size of a drawn page depends on the device and the cropping setting. So the app notes the decision when it opens a PDF, and lets KCC draw the page again for each preview. `tests/test_parity.py` covers both kinds.
- **Speed.** With 4 CPUs, 2 GB of memory and 2 preview processes, a scan of 132 pages opened in 3 s and converted in 12 s. The same scan with a text layer has to be drawn. It opened in 22 s and converted in 21 s, with a peak of 1.6 GB. Twice as many pages did not need more memory.
- **Limit.** If KCC takes out the images, it skips pages without one. Such a page is normally blank.
