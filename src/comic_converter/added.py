"""The files that this app added to BookOrbit, in DATA_DIR/converter.db.

The app replaces any other file only if the user confirms it. The list outlives the jobs, which are
removed after a while.
"""

import sqlite3
import threading
import time
from pathlib import Path

from pydantic import ValidationError

from .settings import ConversionSettings


class AddedFiles:
    def __init__(self, data_dir: Path):
        """The jobs table must exist, because the first version of the app kept the files there."""
        self._lock = threading.Lock()
        self._db = sqlite3.connect(
            data_dir / "converter.db", check_same_thread=False, autocommit=True
        )
        tables = {name for (name,) in self._db.execute("SELECT name FROM sqlite_master")}
        if "added_files" not in tables:
            self._db.executescript(
                "BEGIN;"
                "CREATE TABLE added_files (file_id INTEGER PRIMARY KEY, book_id INTEGER NOT NULL,"
                " settings TEXT NOT NULL, added_at REAL NOT NULL);"
                "INSERT OR REPLACE INTO added_files"
                " SELECT upload_file_id, book_id, settings, finished_at FROM jobs"
                " WHERE upload = 'done' AND upload_file_id IS NOT NULL AND book_id IS NOT NULL;"
                "COMMIT;"
            )

    def close(self) -> None:
        self._db.close()

    def add(self, book_id: int, file_id: int, settings_json: str) -> None:
        with self._lock:
            self._db.execute(
                "INSERT OR REPLACE INTO added_files VALUES (?, ?, ?, ?)",
                (file_id, book_id, settings_json, time.time()),
            )

    def of_book(self, book_id: int) -> set[int]:
        with self._lock:
            query = "SELECT file_id FROM added_files WHERE book_id = ?"
            return {file_id for (file_id,) in self._db.execute(query, (book_id,))}

    def settings(self) -> dict[int, ConversionSettings | None]:
        """The settings that each file was converted with, or None if this app cannot read them."""
        with self._lock:
            rows = self._db.execute("SELECT file_id, settings FROM added_files").fetchall()
        return {file_id: _read(settings) for file_id, settings in rows}


def _read(settings: str) -> ConversionSettings | None:
    try:
        return ConversionSettings.model_validate_json(settings)
    except ValidationError:
        return None
