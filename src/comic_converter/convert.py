"""Converts one comic with KCC. The job queue runs this as a process of its own:

    python -m comic_converter.convert SOURCE OUT_DIR TITLE SETTINGS_JSON

It writes one JSON object per line to stdout: {"done": 3} as pages finish, with "check": 12 if the
crop of that page cuts something off, or {"error": "..."}.
Everything KCC prints goes to stderr. TMPDIR must be a folder of its own, because KCC starts by
deleting the working folders of any other conversion it finds there.
"""

import json
import os
import signal
import sys
import threading
import traceback
from pathlib import Path

from kindlecomicconverter import comic2ebook, shared

from .kcc_worker import ComicError, convert_page, kcc_options, remove_links
from .settings import ConversionSettings


def main() -> int:
    source, out_dir, title, settings_json = sys.argv[1:]
    progress = os.fdopen(os.dup(1), "w", buffering=1)
    os.dup2(2, 1)
    threading.Thread(target=_stop_with_parent, daemon=True).start()
    # Let previews and everything else on the machine go first.
    os.nice(10)

    def report(**event) -> None:
        print(json.dumps(event), file=progress)

    try:
        settings = ConversionSettings.model_validate_json(settings_json)
        kcc_options(settings)  # Refuses an unknown device with a readable message.
        _patch_kcc(report)
        arguments = [*settings.kcc_args(), "--output", out_dir]
        if title:
            arguments.append(f"--title={title}")
        comic2ebook.main([*arguments, source])
    except (Exception, SystemExit) as error:
        traceback.print_exc()
        report(error=_explain(error))
        return 1
    return 0


def _stop_with_parent() -> None:
    """The queue holds the other end of stdin open, so end of file means that it is gone."""
    os.read(0, 1)
    os.killpg(os.getpgrp(), signal.SIGKILL)


def _patch_kcc(report) -> None:
    tick = comic2ebook.imgFileProcessingTick
    convert_folder = comic2ebook.imgDirectoryProcessing
    numbers = {}
    done = 0

    def counting_tick(result):
        nonlocal done
        tick(result["output"])
        done += 1
        report(done=done, **({"check": numbers[result["page"]]} if result["cut"] else {}))

    def convert_numbered_folder(path, *args):
        pages = (os.path.join(folder, name) for folder, _, names in os.walk(path) for name in names)
        numbers.update((page, number) for number, page in enumerate(pages, 1))
        return convert_folder(path, *args)

    comic2ebook.imgFileProcessing = convert_page
    comic2ebook.imgFileProcessingTick = counting_tick
    comic2ebook.imgDirectoryProcessing = convert_numbered_folder

    unpack = comic2ebook.getWorkFolder

    def unpack_without_links(*args, **options):
        folder = unpack(*args, **options)
        remove_links(Path(folder))
        return folder

    comic2ebook.getWorkFolder = unpack_without_links

    # KCC leaves the first page uncropped, and finds it by walking folders in whatever order the
    # file system lists them. Sorted, it is always the first page of the first chapter.
    walk = os.walk

    def sorted_walk(top, topdown=True, onerror=None, followlinks=False):
        for folder, folders, files in walk(top, topdown, onerror, followlinks):
            if topdown:
                folders[:], files = shared.walkSort(folders, files)
            yield folder, folders, files

    os.walk = sorted_walk


def _explain(error: BaseException) -> str:
    text = str(error)
    if isinstance(error, ComicError):
        return text
    if "disk space" in text or isinstance(error, OSError) and error.errno == 28:
        return "There is not enough disk space to convert this comic."
    if text.startswith("('One of workers crashed") and len(error.args) > 1:
        return f"KCC could not convert a page: {error.args[1]}"
    if isinstance(error, SystemExit):
        return "KCC could not start. Check that the 7z command is installed."
    return f"KCC could not convert this comic: {text}"


if __name__ == "__main__":
    sys.exit(main())
