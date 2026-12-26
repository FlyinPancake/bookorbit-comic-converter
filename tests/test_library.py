import hashlib
import json
import re

import httpx
import pytest
from fastapi.testclient import TestClient

from comic_converter.app import create_app
from comic_converter.bookorbit import BookOrbit
from comic_converter.store import _prune

KEY = "bok_test_key"


class FakeBookOrbit:
    """Answers like BookOrbit 3.13.0, from field names seen in a real server's replies."""

    def __init__(self, comic: bytes):
        self.comic = comic
        self.requests: list[str] = []
        self.received: list[tuple[int, str, bytes]] = []
        self.failure: int | Exception | None = None
        self.permissions = ["library_download", "library_upload", "library_delete_books"]
        self.libraries = [
            {"id": 5, "name": "Comics", "organizationMode": "book_per_folder"},
            {"id": 6, "name": "Loose", "organizationMode": "book_per_file"},
        ]
        self.books = [
            self.book(1, "Not converted", ["cbz"]),
            self.book(2, "Converted", ["kepub", "cbr"]),
            self.book(3, "Only a PDF", ["pdf"]),
            self.book(5, "An ordinary book", ["epub", "pdf"]),
            self.book(4, "Missing from disk", ["cbz"], status="missing"),
        ]

    def book(self, number, title, formats, status="present"):
        return {
            "id": number,
            "title": title,
            "status": status,
            "seriesId": 70,
            "seriesName": "A series",
            "seriesIndex": str(number),
            "authors": ["An author"],
            "addedAt": f"2026-10-0{number}T13:08:12.362Z",
            "hasCover": number != 2,
            "coverVersion": "v1",
            "files": [
                {"id": number * 10 + i, "format": kind, "sizeBytes": len(self.comic)}
                for i, kind in enumerate(formats)
            ],
        }

    def receive(self, number: int, request: httpx.Request) -> httpx.Response:
        """A book gets a file. Tests replace this to make an upload go wrong."""
        head, _, rest = request.content.partition(b"\r\n\r\n")
        content = rest.rsplit(b"\r\n--", 1)[0]
        name = re.search(rb'filename="(.*?)"', head)[1].decode()
        self.received.append((number, name, content))
        files = self.files(number)
        # BookOrbit refuses a name that the book already has.
        if name in {self.filename(file) for file in files}:
            return httpx.Response(409, json={"message": f"A file named {name} already exists"})
        file = {
            "id": 899 + len(self.received),
            "format": name.rsplit(".")[-1],
            "sizeBytes": len(content),
            "filename": name,
        }
        files.append(file)
        return httpx.Response(201, json={**file, "role": "primary"})

    def delete(self, file_id: int) -> httpx.Response:
        if "library_delete_books" not in self.permissions:
            return httpx.Response(403)
        for book in self.books:
            for file in book["files"]:
                if file["id"] == file_id:
                    book["files"].remove(file)
                    return httpx.Response(204)
        return httpx.Response(404)

    def files(self, number: int) -> list[dict]:
        return next(book["files"] for book in self.books if book["id"] == number)

    def filename(self, file: dict) -> str:
        return file.get("filename") or f"File.{file['format']}"

    def download(self) -> httpx.Response:
        return httpx.Response(200, content=self.comic)

    def __call__(self, request: httpx.Request) -> httpx.Response:
        assert request.headers["authorization"] == f"Bearer {KEY}"
        path = request.url.path.removeprefix("/api/v1")
        self.requests.append(f"{request.method} {path}")
        if isinstance(self.failure, Exception):
            raise self.failure
        if self.failure:
            return httpx.Response(self.failure)
        match path.strip("/").split("/"):
            case ["auth", "me"]:
                return httpx.Response(200, json={"permissions": self.permissions})
            case ["libraries"]:
                return httpx.Response(200, json=self.libraries)
            case ["libraries", "5", "books"]:
                page = json.loads(request.content)["pagination"]
                start = page["page"] * page["size"]
                items = self.books[start : start + page["size"]]
                return httpx.Response(200, json={"items": items, "total": len(self.books)})
            case ["books", "files", file_id] if request.method == "DELETE":
                return self.delete(int(file_id))
            case ["books", "files", _file, "download"]:
                return self.download()
            case ["books", _book, "thumbnail"]:
                return httpx.Response(200, content=b"a cover")
            case ["books", _book, "cover"]:
                return httpx.Response(200, content=b"a large cover")
            case ["books", number, "files"]:
                return self.receive(int(number), request)
            case ["books", number]:
                book = next(b for b in self.books if b["id"] == int(number))
                digest = hashlib.md5(self.comic).hexdigest()
                files = [
                    {**file, "filename": self.filename(file), "fileHash": digest}
                    for file in book["files"]
                ]
                return httpx.Response(200, json={**book, "files": files})
        raise AssertionError(f"unexpected request: {path}")


@pytest.fixture
def server(cbz):
    return FakeBookOrbit(cbz.read_bytes())


@pytest.fixture
def connected(server, tmp_path):
    bookorbit = BookOrbit("http://books.test/", KEY, transport=httpx.MockTransport(server))
    with TestClient(create_app(tmp_path, bookorbit)) as client:
        yield client


def test_lists_only_comics_that_can_be_converted_in_place(connected, server):
    library = connected.get("/api/library").json()
    assert library["connected"] is True
    listed = [(comic["title"], comic["kobo_format"]) for comic in library["comics"]]
    assert listed == [("Not converted", None), ("Converted", "kepub"), ("Only a PDF", None)]
    assert [comic["cover_version"] for comic in library["comics"]] == ["v1", None, "v1"]
    first = library["comics"][0]
    assert (first["authors"], first["added_at"]) == (["An author"], "2026-10-01T13:08:12.362Z")
    # Nothing was converted by this app yet, so it may not replace the KEPUB of the second book.
    assert not any(comic["added_by_app"] or comic["outdated"] for comic in library["comics"])
    assert "POST /libraries/6/books" not in server.requests


def test_reads_every_page_of_a_large_library(connected, server):
    server.books = [server.book(n, f"Book {n}", ["cbz"]) for n in range(1, 402)]
    assert len(connected.get("/api/library").json()["comics"]) == 401


def test_can_be_limited_to_some_libraries(server):
    def comics(name):
        return BookOrbit("http://b", KEY, name, httpx.MockTransport(server)).comics()

    server.libraries.append({"id": 9, "name": "Books", "organizationMode": "book_per_folder"})
    assert len(comics("Comics")) == 3
    with pytest.raises(Exception, match="no library called Nope"):
        comics("Comics, Nope")
    with pytest.raises(AssertionError, match="libraries/9/books"):
        comics("Comics, Books")


def test_opens_a_book_and_downloads_each_version_once(connected, server, cbz, tmp_path):
    def downloads():
        return sum(request.endswith("/download") for request in server.requests)

    comic = connected.post("/api/library/1/open").json()
    assert len(comic["pages"]) == 5
    assert (comic["book"]["book_id"], comic["book"]["file_id"]) == (1, 10)
    assert connected.get(f"/api/comics/{comic['id']}").json() == comic
    assert connected.post("/api/library/1/open").json() == comic
    assert downloads() == 1

    # BookOrbit rewrites a CBZ when its metadata is edited.
    server.comic = cbz.read_bytes() + b"\0"
    assert connected.post("/api/library/1/open").json()["id"] != comic["id"]
    assert downloads() == 2
    assert [p.name for p in (tmp_path / "comics").iterdir() if p.name.startswith(".")] == []


def test_a_comic_opened_as_a_file_first_is_linked_to_its_book(connected, cbz):
    params = {"name": "mine.cbz"}
    uploaded = connected.post("/api/comics", params=params, content=cbz.read_bytes()).json()
    assert "book" not in uploaded
    opened = connected.post("/api/library/1/open").json()
    assert (opened["id"], opened["book"]["book_id"]) == (uploaded["id"], 1)


def test_covers_are_passed_on(connected):
    response = connected.get("/api/library/1/cover", params={"v": "v1"})
    assert response.content == b"a cover" and "immutable" in response.headers["cache-control"]
    large = connected.get("/api/library/1/cover", params={"v": "v1", "large": True})
    assert large.content == b"a large cover"


@pytest.mark.parametrize(
    ("failure", "message"),
    [
        (401, "refused the API key"),
        (403, "missing a permission"),
        (404, "no longer has this book"),
        (500, "error 500"),
        (302, "error 302"),
        (httpx.ConnectError(f"no route, key {KEY}"), "not responding"),
    ],
)
def test_problems_are_explained_without_showing_the_key(connected, server, failure, message):
    server.failure = failure
    for response in (connected.get("/api/library"), connected.post("/api/library/1/open")):
        assert response.status_code == 502
        assert message in response.json()["detail"]
        assert KEY not in response.text


def test_only_reads_from_bookorbit(connected, server):
    connected.get("/api/library")
    connected.post("/api/library/1/open")
    connected.get("/api/library/1/cover")
    written = [r for r in server.requests if not r.startswith("GET ")]
    assert set(written) == {"POST /libraries/5/books"}  # a search


def test_a_download_that_is_not_a_comic_is_refused(connected, server):
    server.comic = b"<html>please sign in</html>"
    assert connected.post("/api/library/1/open").status_code == 415


def test_works_without_bookorbit(client):
    library = {"connected": False, "can_replace": False, "comics": []}
    assert client.get("/api/library").json() == library
    assert client.post("/api/library/1/open").status_code == 404


def test_the_key_can_come_from_a_file(monkeypatch, tmp_path):
    (tmp_path / "key").write_text(f"{KEY}\n")
    monkeypatch.setenv("BOOKORBIT_URL", "http://books.test")
    assert BookOrbit.from_environment() is None
    monkeypatch.setenv("BOOKORBIT_API_KEY_FILE", str(tmp_path / "key"))
    bookorbit = BookOrbit.from_environment()
    assert bookorbit._http.headers["authorization"] == f"Bearer {KEY}"


def test_large_comics_push_out_old_ones_but_the_newest_stays(tmp_path):
    import os

    for age, name in enumerate(["newest", "middle", "oldest"]):
        (tmp_path / name).mkdir()
        (tmp_path / name / "file").write_bytes(b"x" * 100)
        os.utime(tmp_path / name, (1000 - age, 1000 - age))
    _prune(tmp_path, 10, 200)
    assert sorted(p.name for p in tmp_path.iterdir()) == ["middle", "newest"]
    _prune(tmp_path, 10, 50)
    assert [p.name for p in tmp_path.iterdir()] == ["newest"]
