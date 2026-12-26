import threading
import time
import zipfile

import httpx
import pytest
from fastapi.testclient import TestClient
from PIL import ImageDraw

from comic_converter import jobs as jobs_module
from comic_converter.app import create_app
from comic_converter.bookorbit import BookOrbit
from comic_converter.settings import ConversionSettings

from .conftest import draw_page
from .test_jobs import get, wait_for
from .test_library import KEY, FakeBookOrbit
from .test_upload import upload


@pytest.fixture(scope="module")
def small_cbz(tmp_path_factory):
    """Two pages that read right to left, so that conversions are quick."""
    folder = tmp_path_factory.mktemp("small")
    draw_page(1, width=700, height=1000).save(folder / "page.jpg")
    with zipfile.ZipFile(folder / "small.cbz", "w") as book:
        for number in (1, 2):
            book.write(folder / "page.jpg", f"{number}.jpg")
        book.writestr("ComicInfo.xml", "<ComicInfo><Manga>YesAndRightToLeft</Manga></ComicInfo>")
    return folder / "small.cbz"


@pytest.fixture
def server(small_cbz):
    """Books 1 to 4 are one series, and book 2 already has a KEPUB. Book 9 is in no series."""
    server = FakeBookOrbit(small_cbz.read_bytes())
    server.books = [server.book(n, f"Volume {n}", ["cbz"]) for n in (4, 1, 3, 9)]
    server.books.insert(1, server.book(2, "Volume 2", ["kepub", "cbz"]))
    server.books[-1]["seriesId"] = server.books[-1]["seriesName"] = None
    return server


@pytest.fixture
def app(server, tmp_path):
    def start():
        bookorbit = BookOrbit("http://books.test", KEY, transport=httpx.MockTransport(server))
        return TestClient(create_app(tmp_path, bookorbit))

    return start


@pytest.fixture
def connected(app):
    with app() as client:
        yield client


def open_book(client, number):
    return client.post(f"/api/library/{number}/open").json()


def save(client, comic, scope, **settings):
    url = f"/api/comics/{comic['id']}/settings"
    return client.put(url, json={"scope": scope, "settings": settings})


def convert(client, *book_ids, add=False):
    body = {"book_ids": book_ids, "add_when_done": add}
    response = client.post("/api/library/convert", json=body)
    assert response.status_code == 201, response.text
    return response.json()


def give_each_book_its_own_file(server, small_cbz):
    """Two books with the same content would be the same opened comic."""
    answer = server.__call__

    def by_file(request):
        path = request.url.path
        if path.endswith("/download"):
            file_id = path.split("/")[-2]
            return httpx.Response(200, content=small_cbz.read_bytes() + file_id.encode())
        return answer(request)

    return by_file


def test_lists_a_series_in_reading_order(connected):
    titles = [comic["title"] for comic in connected.get("/api/library").json()["comics"]]
    assert titles == ["Volume 1", "Volume 2", "Volume 3", "Volume 4", "Volume 9"]


def test_settings_follow_the_series_until_a_comic_gets_its_own(server, small_cbz, tmp_path):
    transport = httpx.MockTransport(give_each_book_its_own_file(server, small_cbz))

    def start():
        return TestClient(create_app(tmp_path, BookOrbit("http://b", KEY, transport=transport)))

    with start() as client:
        first, second = open_book(client, 1), open_book(client, 2)
        assert first["id"] != second["id"]
        assert first["saved"] == {"scope": "series", "settings": None}
        assert save(client, first, "series", gamma=1.4).json()["settings"]["gamma"] == 1.4
        assert open_book(client, 2)["saved"]["settings"]["gamma"] == 1.4

        saved = save(client, second, "book", gamma=2.0).json()
        assert (saved["scope"], saved["settings"]["gamma"]) == ("book", 2.0)
        save(client, first, "series", gamma=1.6)
        assert open_book(client, 2)["saved"]["settings"]["gamma"] == 2.0

    # They are still there after a restart.
    with start() as client:
        assert client.get(f"/api/comics/{first['id']}").json()["saved"]["settings"]["gamma"] == 1.6
        saved = client.delete(f"/api/comics/{second['id']}/settings").json()
        assert (saved["scope"], saved["settings"]["gamma"]) == ("series", 1.6)
        # Saving for the series also ends a comic's own settings.
        save(client, second, "book", gamma=2.0)
        save(client, second, "series", gamma=1.2)
        assert open_book(client, 2)["saved"]["scope"] == "series"
        assert open_book(client, 1)["saved"]["settings"]["gamma"] == 1.2


def test_a_comic_without_a_series_keeps_its_own_settings(connected):
    comic = open_book(connected, 9)
    assert comic["saved"] == {"scope": "book", "settings": None}
    assert save(connected, comic, "series", gamma=1.4).status_code == 409
    assert save(connected, comic, "book", gamma=1.4).status_code == 200
    assert open_book(connected, 9)["saved"]["settings"]["gamma"] == 1.4


def test_a_file_has_no_settings_on_the_server(client, cbz):
    params = {"name": cbz.name}
    comic = client.post("/api/comics", params=params, content=cbz.read_bytes()).json()
    assert "saved" not in comic
    assert save(client, comic, "book").status_code == 409


def test_converts_the_rest_of_a_series_without_opening_it(connected, server, tmp_path):
    save(connected, open_book(connected, 1), "series", gamma=1.4, right_to_left=False)
    opened = {path.name for path in (tmp_path / "comics").iterdir()}
    # Book 2 has a KEPUB by now, and book 3 was asked for twice.
    jobs = convert(connected, 1, 2, 3, 3, 4, add=True)
    assert [job["book_id"] for job in jobs] == [1, 3, 4]
    for job in jobs:
        job = wait_for(connected, job["id"], "done", "failed")
        assert (job["status"], job["error"], job["pages"]) == ("done", None, 2)
        assert (job["settings"]["gamma"], job["settings"]["right_to_left"]) == (1.4, False)
        assert job["name"] == "File.cbz"
    deadline = time.monotonic() + 10
    while len(server.received) < 3 and time.monotonic() < deadline:
        time.sleep(0.02)
    assert [number for number, *_ in server.received] == [1, 3, 4]
    # Comics that are open for a preview are not pushed out.
    assert {path.name for path in (tmp_path / "comics").iterdir()} == opened


def test_only_adds_to_bookorbit_when_asked(connected, server):
    [job] = convert(connected, 1)
    job = wait_for(connected, job["id"], "done", "failed")
    assert (job["upload"], job["add_when_done"], server.received) == (None, False, [])
    # Nothing was saved for the series, so the comic decides which way it reads.
    assert job["settings"] == {**ConversionSettings().model_dump(), "right_to_left": True}


def test_a_failed_download_does_not_stop_the_queue(connected, server):
    server.comic, good = b"<html>sign in</html>", server.comic
    [bad] = convert(connected, 1)
    job = wait_for(connected, bad["id"], "done", "failed")
    assert job["status"] == "failed" and "not a CBZ or CBR" in job["error"]
    server.comic = good
    [next_job] = convert(connected, 3)
    assert wait_for(connected, next_job["id"], "done", "failed")["status"] == "done"


class SlowDownload(httpx.SyncByteStream):
    def __init__(self):
        self.started, self.release = threading.Event(), threading.Event()

    def __iter__(self):
        while True:
            self.started.set()
            yield b"PK\x03\x04" + b"x" * 1024 * 1024
            self.release.wait(0.05)


@pytest.fixture
def slow(server):
    stream = SlowDownload()
    server.download = lambda: httpx.Response(200, stream=stream)
    return stream


def test_a_download_can_be_cancelled_and_removed_at_once(connected, server, slow):
    [job] = convert(connected, 1)
    assert slow.started.wait(10)
    assert convert(connected, 1) == []  # It is already in the queue.
    assert connected.post(f"/api/jobs/{job['id']}/cancel").json()["status"] == "cancelled"
    # The queue used to end here for good, because the job was gone when it cleaned up.
    assert connected.delete(f"/api/jobs/{job['id']}").status_code == 204
    del server.download
    [after] = convert(connected, 3)
    assert wait_for(connected, after["id"], "done", "failed")["status"] == "done"
    assert not (connected.app.state.jobs.root / str(job["id"])).exists()


def test_a_restart_during_a_download_starts_it_again(app, server, slow):
    with app() as client:
        [job] = convert(client, 1)
        assert slow.started.wait(10)
    del server.download
    with app() as client:
        assert wait_for(client, job["id"], "done", "failed")["status"] == "done"


def test_files_waiting_to_be_added_are_kept(connected, monkeypatch):
    monkeypatch.setattr(jobs_module, "FINISHED_KEPT", 0)
    first = convert(connected, 1, 3, 4)
    for job in first:
        wait_for(connected, job["id"], "done", "failed")
    [again] = convert(connected, 1)
    wait_for(connected, again["id"], "done", "failed")
    deadline = time.monotonic() + 5
    while get(connected, first[0]["id"]) and time.monotonic() < deadline:
        time.sleep(0.05)
    # Only the older file of book 1 was replaced by a newer one.
    left = [job["id"] for job in connected.get("/api/jobs").json()]
    assert left == [again["id"], first[2]["id"], first[1]["id"]]


def library(client):
    return {comic["book_id"]: comic for comic in client.get("/api/library").json()["comics"]}


def test_converts_only_outdated_comics_again(connected, server):
    comic = open_book(connected, 1)
    save(connected, comic, "series", gamma=1.4)
    for job in convert(connected, 1, 3, add=True):
        wait_for(connected, job["id"], "done", "failed")
        while get(connected, job["id"])["upload"] != "done":
            time.sleep(0.02)
    listed = library(connected)
    assert [listed[n]["added_by_app"] for n in (1, 2, 3, 4)] == [True, False, True, False]
    assert not any(comic["outdated"] for comic in listed.values())
    assert convert(connected, 1, 2, 3) == []

    # Book 3 keeps its settings. Book 2 has a KEPUB from somewhere else, so it stays as it is.
    connected.app.state.saved.save(listed[3], "book", ConversionSettings(gamma=1.4))
    save(connected, comic, "series", gamma=2.0)
    listed = library(connected)
    assert [n for n, comic in listed.items() if comic["outdated"]] == [1]
    server.permissions.remove("library_delete_books")
    assert connected.get("/api/library").json()["can_replace"] is False
    assert convert(connected, 1, 2, 3) == []

    server.permissions.append("library_delete_books")
    [again] = convert(connected, 1, 2, 3, add=True)
    job = wait_for(connected, again["id"], "done", "failed")
    while (job := get(connected, again["id"]))["upload"] == "running":
        time.sleep(0.02)
    assert (job["upload"], job["replaced"], job["settings"]["gamma"]) == ("done", True, 2.0)
    assert not library(connected)[1]["outdated"]
    # Going back to the first settings makes the new file outdated instead.
    save(connected, comic, "series", gamma=1.4)
    assert library(connected)[1]["outdated"]


def test_a_comic_with_pages_to_check_is_not_added_by_itself(connected, server, tmp_path):
    page = draw_page(1, width=1400, height=2150)
    draw = ImageDraw.Draw(page)
    draw.rectangle((0, 0, 1400, 2150), fill="white")
    draw.rectangle((200, 200, 1200, 1900), fill=(90, 140, 200), outline="black", width=7)
    page.save(tmp_path / "plain.png")
    for y in range(400, 1600, 200):
        draw.rectangle((1190, y, 1290, y + 3), fill=(170, 170, 170))
    page.save(tmp_path / "cut.png")
    with zipfile.ZipFile(tmp_path / "comic.cbz", "w") as book:
        # The chapters are not in the order in which the archive lists them.
        for name in ("Chapter 10/1", "Chapter 2/2", "Chapter 2/10", "Chapter 1/1"):
            kind = "cut" if name in ("Chapter 2/10", "Chapter 10/1") else "plain"
            book.write(tmp_path / f"{kind}.png", f"{name}.png")
    server.comic = (tmp_path / "comic.cbz").read_bytes()

    comic = open_book(connected, 1)
    url = f"/api/comics/{comic['id']}/pages"
    for strength, expected in ((1.0, [[], [], [], []]), (2.0, [[], [], ["right"], ["right"]])):
        previews = [
            connected.post(f"{url}/{n}/preview", json={"crop_strength": strength}).json()
            for n in (1, 2, 3, 4)
        ]
        assert [preview["cut"] for preview in previews] == expected

    save(connected, comic, "series", crop_strength=2.0)
    [job] = convert(connected, 1, add=True)
    job = wait_for(connected, job["id"], "done", "failed")
    assert (job["to_check"], job["upload"], server.received) == ([3, 4], None, [])
    # Someone looked at the pages and still wants it.
    assert upload(connected, job["id"])["upload"] == "done"

    save(connected, comic, "series", crop_strength=1.0)
    [job] = convert(connected, 1)
    assert wait_for(connected, job["id"], "done", "failed")["to_check"] == []
