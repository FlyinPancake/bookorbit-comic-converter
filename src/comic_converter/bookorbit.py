"""Every call to BookOrbit's API. Written against BookOrbit 3.13.0.

BookOrbit does not promise a stable API, so nothing outside this module knows its URLs or fields.
"""

import os
from collections.abc import Callable
from pathlib import Path
from typing import BinaryIO

import httpx

SOURCE_FORMATS = ("cbz", "cbr")
KOBO_FORMATS = ("kepub", "epub")
PAGE_SIZE = 200


class BookOrbitError(Exception):
    """The message is shown to the user, so it must never contain the key."""


class BookOrbit:
    def __init__(
        self,
        url: str,
        api_key: str,
        library: str | None = None,
        transport: httpx.BaseTransport | None = None,
    ):
        self._library = library
        self._http = httpx.Client(
            base_url=f"{url.rstrip('/')}/api/v1",
            headers={"Authorization": f"Bearer {api_key}"},
            timeout=httpx.Timeout(60, connect=10),
            transport=transport,
        )

    @classmethod
    def from_environment(cls) -> BookOrbit | None:
        url = os.environ.get("BOOKORBIT_URL")
        key = os.environ.get("BOOKORBIT_API_KEY")
        key_file = os.environ.get("BOOKORBIT_API_KEY_FILE")
        if key_file and not key:
            key = Path(key_file).read_text().strip()
        if not url or not key:
            return None
        return cls(url, key, os.environ.get("BOOKORBIT_LIBRARY") or None)

    def close(self) -> None:
        self._http.close()

    def comics(self) -> list[dict]:
        """The books that have a CBZ or CBR, in series order."""
        libraries = self._json("GET", "/libraries")
        if self._library:
            libraries = [library for library in libraries if library["name"] == self._library]
            if not libraries:
                raise BookOrbitError(f"BookOrbit shows no library called {self._library}.")
        comics = []
        for library in libraries:
            # BookOrbit cannot add a converted file to a book in the other mode.
            if library["organizationMode"] != "book_per_folder":
                continue
            for book in self._books(library["id"]):
                file = _source_file(book["files"])
                if file and book["status"] == "present":
                    comics.append(_describe(book, file))
        return comics

    def _books(self, library_id: int):
        page = 0
        while True:
            query = {
                "sort": [{"field": "series", "dir": "asc"}],
                "pagination": {"page": page, "size": PAGE_SIZE},
            }
            result = self._json("POST", f"/libraries/{library_id}/books", json=query)
            yield from result["items"]
            page += 1
            if not result["items"] or page * PAGE_SIZE >= result["total"]:
                return

    def source(self, book_id: int) -> dict:
        """The comic file of a book, with a hash that changes when BookOrbit rewrites the file."""
        book = self._json("GET", f"/books/{book_id}")
        file = _source_file(book["files"])
        if not file:
            raise BookOrbitError("This book no longer has a CBZ or CBR.")
        return {
            "book_id": book_id,
            "title": book["title"] or file["filename"],
            "file_id": file["id"],
            "file_hash": file.get("fileHash"),
            "name": file["filename"] or f"{book_id}.{file['format']}",
            "bytes": file["sizeBytes"] or 0,
        }

    def cover(self, book_id: int) -> bytes:
        return self._request("GET", f"/books/{book_id}/thumbnail").content

    def download(self, file_id: int, target: BinaryIO, on_progress: Callable[[int], None]) -> None:
        try:
            with self._http.stream("GET", f"/books/files/{file_id}/download") as response:
                _check(response)
                for chunk in response.iter_bytes(1024 * 1024):
                    target.write(chunk)
                    on_progress(response.num_bytes_downloaded)
        except httpx.HTTPError as error:
            raise BookOrbitError("The download from BookOrbit was interrupted. Try again.") from (
                error
            )

    def _json(self, method: str, path: str, **options):
        try:
            return self._request(method, path, **options).json()
        except ValueError as error:
            raise BookOrbitError("BOOKORBIT_URL does not lead to a BookOrbit server.") from error

    def _request(self, method: str, path: str, **options) -> httpx.Response:
        try:
            response = self._http.request(method, path, **options)
        except httpx.HTTPError as error:
            raise BookOrbitError("BookOrbit is not responding.") from error
        _check(response)
        return response


def _check(response: httpx.Response) -> None:
    if response.is_success:
        return
    messages = {
        401: "BookOrbit refused the API key. It may have expired or been revoked.",
        403: "The API key is missing a permission. It needs library access and book downloads.",
        404: "BookOrbit no longer has this book.",
        429: "BookOrbit is limiting requests. Wait a minute and try again.",
    }
    code = response.status_code
    raise BookOrbitError(messages.get(code, f"BookOrbit answered with error {code}."))


def _source_file(files: list[dict]) -> dict | None:
    for wanted in SOURCE_FORMATS:
        for file in files:
            if file["format"] == wanted:
                return file
    return None


def _describe(book: dict, file: dict) -> dict:
    formats = {other["format"] for other in book["files"]}
    return {
        "book_id": book["id"],
        "title": book["title"] or "Untitled",
        "series": book["seriesName"],
        "format": file["format"],
        "bytes": file["sizeBytes"],
        "kobo_format": next((kind for kind in KOBO_FORMATS if kind in formats), None),
        "cover_version": book["coverVersion"] if book["hasCover"] else None,
    }
