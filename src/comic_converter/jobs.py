"""The conversion queue. One comic converts at a time. A finished file can then be downloaded, or
added to the BookOrbit book that the comic came from.

DATA_DIR/converter.db       the jobs
DATA_DIR/jobs/<id>/
  source.cbz                removed when the job ends
  temp/                     KCC's working files, removed when the job ends
  log.txt                   what KCC printed
  book.epub                 the result
"""

import io
import json
import logging
import os
import shutil
import signal
import sqlite3
import subprocess
import sys
import threading
import time
from pathlib import Path

from .bookorbit import BookOrbit, BookOrbitError
from .settings import ConversionSettings
from .store import NotFound

log = logging.getLogger(__name__)

FINISHED_KEPT = 20
# KCC waits forever if one of its processes is killed, for example when memory runs out.
STALLED_AFTER_SECONDS = 600
SCHEMA = """
CREATE TABLE IF NOT EXISTS jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  comic_id TEXT NOT NULL,
  name TEXT NOT NULL,
  title TEXT NOT NULL,
  settings TEXT NOT NULL,
  pages INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'done', 'failed', 'cancelled')),
  error TEXT,
  bytes INTEGER,
  created_at REAL NOT NULL,
  finished_at REAL,
  book_id INTEGER,
  upload TEXT CHECK (upload IN ('running', 'done', 'failed')),
  upload_error TEXT,
  upload_file_id INTEGER
)
"""
# Added after the first version of the table.
NEW_COLUMNS = {
    "book_id": "INTEGER",
    "upload": "TEXT CHECK (upload IN ('running', 'done', 'failed'))",
    "upload_error": "TEXT",
    "upload_file_id": "INTEGER",
}


class JobConflict(Exception):
    """The job or comic is not in a state that allows this."""


class _Stopped(Exception):
    pass


class _Upload(io.BufferedReader):
    """An open file that reports how much of it was read, and stops when the app does."""

    def __init__(self, path: Path, on_read):
        super().__init__(io.FileIO(path))
        self._on_read = on_read

    def read(self, size=-1):
        chunk = super().read(size)
        self._on_read(self.tell())
        return chunk


class JobQueue:
    def __init__(self, data_dir: Path, processes: int, bookorbit: BookOrbit | None = None):
        self.root = data_dir.resolve() / "jobs"
        self.root.mkdir(parents=True, exist_ok=True)
        self._processes = processes
        # Guards everything below, and wakes the queue when a job is added.
        self._changed = threading.Condition(threading.RLock())
        self._closing = False
        self._process: subprocess.Popen | None = None
        self._pages_done = 0
        self._bookorbit = bookorbit
        self._upload_turn = threading.Lock()
        self._uploaded: dict[int, int] = {}
        self._db = sqlite3.connect(
            data_dir / "converter.db", check_same_thread=False, autocommit=True
        )
        self._db.row_factory = sqlite3.Row
        self._db.execute(SCHEMA)
        columns = {row["name"] for row in self._db.execute("PRAGMA table_info(jobs)")}
        for name, kind in NEW_COLUMNS.items():
            if name not in columns:
                self._db.execute(f"ALTER TABLE jobs ADD COLUMN {name} {kind}")
        # These were running when the app stopped.
        self._db.execute("UPDATE jobs SET status = 'queued' WHERE status = 'running'")
        self._db.execute(
            "UPDATE jobs SET upload = 'failed', upload_error = ? WHERE upload = 'running'",
            ("The app stopped during the upload. Try again.",),
        )
        self._thread = threading.Thread(target=self._loop, name="conversions")
        self._thread.start()

    def close(self) -> None:
        """Stops the running conversion. It starts again from the beginning next time."""
        with self._changed:
            self._closing = True
            self._kill()
            self._changed.notify_all()
        self._thread.join()
        self._db.close()

    def list(self) -> list[dict]:
        with self._changed:
            rows = self._db.execute("SELECT * FROM jobs ORDER BY id DESC").fetchall()
            return [self._describe(row) for row in rows]

    def add(self, comic: dict, source: Path, settings: ConversionSettings) -> dict:
        damaged = [i for i, page in enumerate(comic["pages"], 1) if page["damaged"]]
        if damaged:
            raise JobConflict(f"Page {damaged[0]} is damaged, so KCC cannot convert this comic.")
        # KCC names the book from ComicInfo.xml if it can. Otherwise it would use our file name.
        book = comic.get("book")
        name = book["name"] if book else comic["name"]
        title = "" if comic["series"] else Path(name).stem
        with self._changed:
            job_id = self._db.execute(
                "INSERT INTO jobs"
                " (comic_id, name, title, settings, pages, status, created_at, book_id)"
                " VALUES (?, ?, ?, ?, ?, 'queued', ?, ?)",
                (
                    comic["id"],
                    name,
                    title,
                    settings.model_dump_json(),
                    len(comic["pages"]),
                    time.time(),
                    book["book_id"] if book else None,
                ),
            ).lastrowid
            folder = self.root / str(job_id)
            try:
                # A leftover folder can only come from a database that was deleted.
                shutil.rmtree(folder, ignore_errors=True)
                folder.mkdir()
                # The comic may be closed before the queue gets to it, so the job keeps a link.
                _link_or_copy(source, folder / source.name)
            except OSError:
                self._db.execute("DELETE FROM jobs WHERE id = ?", (job_id,))
                raise
            self._changed.notify_all()
            return self._describe(self._row(job_id))

    def cancel(self, job_id: int) -> dict:
        with self._changed:
            status = self._row(job_id)["status"]
            if status not in ("queued", "running"):
                raise JobConflict("This conversion has already ended.")
            self._finish(job_id, "cancelled")
            if status == "running":
                self._kill()
            else:
                self._clean(job_id)
            return self._describe(self._row(job_id))

    def remove(self, job_id: int) -> None:
        with self._changed:
            row = self._row(job_id)
            if row["status"] in ("queued", "running"):
                raise JobConflict("Cancel this conversion before you remove it.")
            if row["upload"] == "running":
                raise JobConflict("Wait until this file has been added to BookOrbit.")
            self._db.execute("DELETE FROM jobs WHERE id = ?", (job_id,))
            shutil.rmtree(self.root / str(job_id), ignore_errors=True)

    def file(self, job_id: int) -> tuple[Path, str]:
        with self._changed:
            row = self._row(job_id)
            if row["status"] != "done":
                raise JobConflict("This conversion has no file to download.")
            return self.root / str(job_id) / "book.epub", Path(row["name"]).stem

    def upload(self, job_id: int) -> dict:
        """Starts adding a finished file to its book. `list` shows how it goes."""
        if not self._bookorbit:
            raise NotFound("BookOrbit is not set up.")
        with self._changed:
            path, stem = self.file(job_id)
            row = self._row(job_id)
            if row["book_id"] is None:
                raise JobConflict("This comic was not opened from BookOrbit.")
            if row["upload"] in ("running", "done"):
                raise JobConflict("This file has already been added to BookOrbit.")
            self._db.execute(
                "UPDATE jobs SET upload = 'running', upload_error = NULL WHERE id = ?", (job_id,)
            )
            # A daemon, so that a server that never answers cannot keep the app from stopping.
            threading.Thread(
                target=self._upload,
                args=(job_id, row["book_id"], path, f"{stem}.kepub"),
                name=f"upload-{job_id}",
                daemon=True,
            ).start()
            return self._describe(self._row(job_id))

    def _upload(self, job_id: int, book_id: int, path: Path, name: str) -> None:
        def on_read(size: int) -> None:
            if self._closing:
                raise _Stopped
            self._uploaded[job_id] = size

        file_id = error = None
        # One at a time, because BookOrbit may hold each upload in memory until it is complete.
        with self._upload_turn:
            try:
                with _Upload(path, on_read) as file:
                    file_id = self._bookorbit.add_kepub(book_id, name, file)
            except BookOrbitError as problem:
                error = str(problem)
            except _Stopped:
                return
            except Exception:
                log.exception("Upload of conversion %s failed", job_id)
                error = "The upload failed. The log has details."
        with self._changed:
            self._uploaded.pop(job_id, None)
            if self._closing:
                return
            self._db.execute(
                "UPDATE jobs SET upload = ?, upload_error = ?, upload_file_id = ? WHERE id = ?",
                ("failed" if error else "done", error, file_id, job_id),
            )

    def _row(self, job_id: int) -> sqlite3.Row:
        row = self._db.execute("SELECT * FROM jobs WHERE id = ?", (job_id,)).fetchone()
        if row is None:
            raise NotFound("There is no such conversion.")
        return row

    def _describe(self, row: sqlite3.Row) -> dict:
        job = dict(row)
        del job["title"]
        job["settings"] = json.loads(job["settings"])
        job["pages_done"] = self._pages_done if job["status"] == "running" else 0
        job["uploaded_bytes"] = self._uploaded.get(job["id"], 0)
        return job

    def _finish(self, job_id: int, status: str, error: str | None = None, size: int | None = None):
        """Records how a job ended, unless it was cancelled first."""
        self._db.execute(
            "UPDATE jobs SET status = ?, error = ?, bytes = ?, finished_at = ?"
            " WHERE id = ? AND status IN ('queued', 'running')",
            (status, error, size, time.time(), job_id),
        )

    def _loop(self) -> None:
        while True:
            with self._changed:
                while not self._closing and not (job := self._next()):
                    self._changed.wait()
                if self._closing:
                    return
                self._pages_done = 0
                self._db.execute("UPDATE jobs SET status = 'running' WHERE id = ?", (job["id"],))
            try:
                error, size = self._convert(job)
            except Exception:
                log.exception("Conversion %s failed", job["id"])
                error, size = "The conversion could not be started. The log has details.", None
            with self._changed:
                if self._closing:
                    return
                self._finish(job["id"], "failed" if error else "done", error, size)
                self._clean(job["id"])
                self._remove_old()

    def _next(self) -> sqlite3.Row | None:
        query = "SELECT * FROM jobs WHERE status = 'queued' ORDER BY id LIMIT 1"
        return self._db.execute(query).fetchone()

    def _convert(self, job: sqlite3.Row) -> tuple[str | None, int | None]:
        """Returns what went wrong, or else the size of the finished file."""
        folder = self.root / str(job["id"])
        [source] = folder.glob("source.*")
        temp = folder / "temp"
        shutil.rmtree(temp, ignore_errors=True)
        out = temp / "out"
        out.mkdir(parents=True)

        command = [sys.executable, "-m", "comic_converter.convert"]
        command += [str(source), str(out), job["title"], job["settings"]]
        # KCC starts one process per CPU, and Python takes the CPU count from this variable.
        env = os.environ | {"TMPDIR": str(temp), "PYTHON_CPU_COUNT": str(self._processes)}
        error = None
        with open(folder / "log.txt", "wb") as output:
            with self._changed:
                if self._closing or self._row(job["id"])["status"] != "running":
                    return None, None
                process = self._process = subprocess.Popen(
                    command,
                    stdin=subprocess.PIPE,
                    stdout=subprocess.PIPE,
                    stderr=output,
                    env=env,
                    text=True,
                    # A process group of its own, so that killing it also stops KCC's processes.
                    start_new_session=True,
                )
            stalled = threading.Event()
            watchdog = self._watch(stalled)
            for line in process.stdout:
                watchdog.cancel()
                watchdog = self._watch(stalled)
                event = json.loads(line)
                error = event.get("error", error)
                self._pages_done = event.get("done", self._pages_done)
            code = process.wait()
            watchdog.cancel()
            process.stdin.close()
            process.stdout.close()
            with self._changed:
                self._process = None

        if stalled.is_set():
            return "The conversion stopped making progress, possibly because memory ran out.", None
        if error:
            return error, None
        books = list(out.iterdir())
        if code or len(books) != 1:
            log.error("Conversion %s ended with code %s, see %s", job["id"], code, output.name)
            return "The conversion stopped unexpectedly. Its log has details.", None
        size = books[0].stat().st_size
        os.replace(books[0], folder / "book.epub")
        return None, size

    def _watch(self, stalled: threading.Event) -> threading.Timer:
        def stop():
            stalled.set()
            with self._changed:
                self._kill()

        timer = threading.Timer(STALLED_AFTER_SECONDS, stop)
        timer.daemon = True
        timer.start()
        return timer

    def _kill(self) -> None:
        if self._process and self._process.poll() is None:
            try:
                os.killpg(self._process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass

    def _clean(self, job_id: int) -> None:
        folder = self.root / str(job_id)
        row = self._db.execute("SELECT status FROM jobs WHERE id = ?", (job_id,)).fetchone()
        if row is None:
            # It was cancelled and removed while the conversion was still stopping.
            shutil.rmtree(folder, ignore_errors=True)
            return
        shutil.rmtree(folder / "temp", ignore_errors=True)
        for source in folder.glob("source.*"):
            source.unlink()
        if row["status"] != "done":
            (folder / "book.epub").unlink(missing_ok=True)

    def _remove_old(self) -> None:
        query = (
            "SELECT id FROM jobs WHERE status NOT IN ('queued', 'running')"
            " AND upload IS NOT 'running'"
            " ORDER BY finished_at DESC LIMIT -1 OFFSET ?"
        )
        for row in self._db.execute(query, (FINISHED_KEPT,)).fetchall():
            self.remove(row["id"])


def _link_or_copy(source: Path, target: Path) -> None:
    try:
        os.link(source, target)
    except OSError:
        shutil.copyfile(source, target)
