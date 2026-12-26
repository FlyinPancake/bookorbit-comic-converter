"""Settings saved for the comics in BookOrbit, in DATA_DIR/converter.db.

A comic uses the settings of its series, unless it was given its own.
"""

import sqlite3
import threading
from pathlib import Path
from typing import Literal

from pydantic import ValidationError

from .settings import ConversionSettings

Scope = Literal["series", "book"]


class SavedSettings:
    def __init__(self, data_dir: Path):
        self._lock = threading.Lock()
        self._db = sqlite3.connect(
            data_dir / "converter.db", check_same_thread=False, autocommit=True
        )
        self._db.execute(
            "CREATE TABLE IF NOT EXISTS saved_settings"
            " (owner TEXT PRIMARY KEY, settings TEXT NOT NULL)"
        )

    def close(self) -> None:
        self._db.close()

    def get(self, book: dict) -> dict:
        """The settings are None if none were saved yet."""
        with self._lock:
            own = self._read(_owner(book, "book"))
            if own or not book.get("series_id"):
                return {"scope": "book", "settings": own}
            return {"scope": "series", "settings": self._read(_owner(book, "series"))}

    def save(self, book: dict, scope: Scope, settings: ConversionSettings) -> None:
        with self._lock:
            self._db.execute(
                "INSERT OR REPLACE INTO saved_settings VALUES (?, ?)",
                (_owner(book, scope), settings.model_dump_json()),
            )
            if scope == "series":
                self._forget(book)

    def use_series(self, book: dict) -> None:
        """Drops the settings that this comic has of its own."""
        with self._lock:
            self._forget(book)

    def _forget(self, book: dict) -> None:
        self._db.execute("DELETE FROM saved_settings WHERE owner = ?", (_owner(book, "book"),))

    def _read(self, owner: str) -> ConversionSettings | None:
        query = "SELECT settings FROM saved_settings WHERE owner = ?"
        row = self._db.execute(query, (owner,)).fetchone()
        try:
            return ConversionSettings.model_validate_json(row[0]) if row else None
        except ValidationError:
            return None  # Saved by a version of the app that had other options.


def _owner(book: dict, scope: Scope) -> str:
    return f"{scope}:{book['series_id' if scope == 'series' else 'book_id']}"
