"""Opened comics on disk.

DATA_DIR/comics/<id>/
  source.cbz        the file as uploaded
  comic.json        name, pages and ComicInfo fields
  pages/            unpacked by KCC
  thumbs/, copies/  made on first use
  previews/<key>/   one page converted with one set of settings
"""

import hashlib
import json
import multiprocessing
import os
import re
import shutil
import tempfile
import threading
from concurrent.futures import ProcessPoolExecutor
from concurrent.futures.process import BrokenProcessPool
from pathlib import Path

from .settings import ConversionSettings

COMICS_KEPT = 10
COMICS_BYTES_KEPT = 20 * 1024**3
PREVIEWS_KEPT = 200
BROWSER_FORMATS = {".jpg", ".jpeg", ".png", ".gif", ".webp", ".avif", ".bmp"}
COMIC_FILES = (".cbz", ".cbr", ".pdf")
SIGNATURES = (b"PK\x03\x04", b"Rar!\x1a\x07")
ID_PATTERN = re.compile(r"^[0-9a-f]{16}$")


class NotFound(Exception):
    pass


class NotAComic(Exception):
    pass


class NotEnoughSpace(Exception):
    pass


def check_signature(path: Path, name: str) -> None:
    with open(path, "rb") as file:
        start = file.read(1024)
    if name.lower().endswith(".pdf"):
        # Some programs put other bytes before it, and PDF readers accept that.
        if b"%PDF-" not in start:
            raise NotAComic("This is not a PDF file, despite its name.")
    elif not start.startswith(SIGNATURES):
        raise NotAComic("This is not a CBZ or CBR file, despite its name.")


def check_space(folder: Path, comic_bytes: int) -> None:
    """The comic itself, KCC's copy and the unpacked pages all need room."""
    if shutil.disk_usage(folder).free < 3 * comic_bytes:
        raise NotEnoughSpace("There is not enough disk space to open this comic.")


class Workers:
    """A process pool that starts again after a worker dies, for example when memory runs out."""

    def __init__(self, count: int):
        self.count = count
        self._lock = threading.Lock()
        self._pool = self._start()

    def _start(self) -> ProcessPoolExecutor:
        context = multiprocessing.get_context("spawn")
        return ProcessPoolExecutor(self.count, mp_context=context)

    def run(self, name: str, *args):
        pool = self._pool
        try:
            return pool.submit(_call_worker, name, args).result()
        except BrokenProcessPool:
            with self._lock:
                if self._pool is pool:
                    self._pool = self._start()
            raise

    def close(self) -> None:
        self._pool.shutdown(cancel_futures=True)


def _call_worker(name: str, args: tuple):
    from . import kcc_worker

    return getattr(kcc_worker, name)(*args)


class ComicStore:
    def __init__(self, data_dir: Path, workers: Workers):
        self.root = data_dir.resolve() / "comics"
        self.root.mkdir(parents=True, exist_ok=True)
        self.workers = workers
        self._open_lock = threading.Lock()

    def new_upload(self):
        """A temporary file next to the comics, so that keeping it is only a rename."""
        return tempfile.NamedTemporaryFile(dir=self.root, prefix=".upload-", delete=False)

    def add(self, upload: Path, digest: str, name: str) -> dict:
        comic_id = digest[:16]
        folder = self.root / comic_id
        check_signature(upload, name)
        with self._open_lock:
            if (folder / "comic.json").exists():
                os.utime(folder)
                return self.get(comic_id)
            building = Path(tempfile.mkdtemp(dir=self.root, prefix=".new-"))
            try:
                source = building / f"source{Path(name).suffix.lower()}"
                os.replace(upload, source)
                result = self.unpack(source, building / "pages")
                comic = {"id": comic_id, "name": name, **result}
                (building / "comic.json").write_text(json.dumps(comic))
                for child in ("thumbs", "copies", "previews"):
                    (building / child).mkdir()
                building.chmod(0o755)
                os.replace(building, folder)
            finally:
                shutil.rmtree(building, ignore_errors=True)
            _prune(self.root, COMICS_KEPT, COMICS_BYTES_KEPT)
        return comic

    def unpack(self, source: Path, pages: Path) -> dict:
        return self.workers.run("extract", str(source), str(pages), self.workers.count)

    def get(self, comic_id: str) -> dict:
        try:
            return json.loads((self._folder(comic_id) / "comic.json").read_text())
        except FileNotFoundError as error:
            raise NotFound("This comic is no longer open. Open the file again.") from error

    def set_book(self, comic_id: str, book: dict) -> dict:
        """Notes which BookOrbit book this comic came from."""
        with self._open_lock:
            comic = {**self.get(comic_id), "book": book}
            path = self._folder(comic_id) / "comic.json"
            partial = path.with_name(".comic.json")
            partial.write_text(json.dumps(comic))
            os.replace(partial, path)
        return comic

    def find_book(self, book: dict) -> dict | None:
        """The comic opened from this exact version of a BookOrbit file, if it is still here."""
        version = ("file_id", "file_hash", "bytes")
        for path in self.root.glob("[!.]*/comic.json"):
            comic = json.loads(path.read_text())
            known = comic.get("book")
            if known and all(known[field] == book[field] for field in version):
                os.utime(path.parent)
                # The title can change in BookOrbit without a change to the file.
                return comic if known == book else self.set_book(comic["id"], book)
        return None

    def source(self, comic_id: str) -> Path:
        [source] = self._folder(comic_id).glob("source.*")
        return source

    def original(self, comic_id: str, number: int) -> Path:
        page = self._page(comic_id, number)
        if page.suffix.lower() in BROWSER_FORMATS:
            return page
        return self._derived("make_browser_copy", page, comic_id, f"copies/{number}.png")

    def thumbnail(self, comic_id: str, number: int) -> Path:
        page = self._page(comic_id, number)
        return self._derived("make_thumbnail", page, comic_id, f"thumbs/{number}.jpg")

    def preview(self, comic_id: str, number: int, settings: ConversionSettings) -> dict:
        page = self._page(comic_id, number)
        key = hashlib.sha256(f"{number}:{settings.model_dump_json()}".encode()).hexdigest()[:16]
        previews = self._folder(comic_id) / "previews"
        folder = previews / key
        if (folder / "preview.json").exists():
            os.utime(folder)
            return json.loads((folder / "preview.json").read_text())

        # Older versions of the app did not open PDFs, so their comics lack this field.
        pdf = str(self.source(comic_id)) if self.get(comic_id).get("rendered") else None
        building = Path(tempfile.mkdtemp(dir=previews, prefix=".new-"))
        try:
            result = self.workers.run(
                "render_preview", str(page), number, settings, str(building), pdf
            )
            result["key"] = key
            (building / "preview.json").write_text(json.dumps(result))
            try:
                os.replace(building, folder)
            except OSError:
                # Another request finished the same preview first.
                if not (folder / "preview.json").exists():
                    raise
        finally:
            shutil.rmtree(building, ignore_errors=True)
        _prune(previews, PREVIEWS_KEPT)
        return result

    def preview_file(self, comic_id: str, key: str, index: int) -> Path:
        if not ID_PATTERN.match(key):
            raise NotFound("There is no such preview.")
        folder = self._folder(comic_id) / "previews" / key
        try:
            outputs = json.loads((folder / "preview.json").read_text())["outputs"]
            return folder / outputs[index]["file"]
        except (FileNotFoundError, IndexError) as error:
            raise NotFound("There is no such preview.") from error

    def _folder(self, comic_id: str) -> Path:
        if not ID_PATTERN.match(comic_id):
            raise NotFound("There is no such comic.")
        return self.root / comic_id

    def _page(self, comic_id: str, number: int) -> Path:
        pages = self.get(comic_id)["pages"]
        if not 1 <= number <= len(pages):
            raise NotFound("There is no such page.")
        return self._folder(comic_id) / "pages" / pages[number - 1]["file"]

    def _derived(self, task: str, page: Path, comic_id: str, target: str) -> Path:
        path = self._folder(comic_id) / target
        if not path.exists():
            self.workers.run(task, str(page), str(path))
        return path


def _prune(folder: Path, keep: int, keep_bytes: int | None = None) -> None:
    """Deletes the least recently used folders. Names with a dot are still being written."""
    entries = [entry for entry in folder.iterdir() if not entry.name.startswith(".")]
    entries.sort(key=lambda entry: entry.stat().st_mtime, reverse=True)
    size = 0
    for index, entry in enumerate(entries):
        if keep_bytes is not None:
            size += sum(file.stat().st_size for file in entry.rglob("*") if file.is_file())
        # The newest one always stays, however large it is, because it was only just opened.
        if index >= keep or (index > 0 and keep_bytes is not None and size > keep_bytes):
            shutil.rmtree(entry, ignore_errors=True)
