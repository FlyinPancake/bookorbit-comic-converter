import sqlite3
import threading
import time

import httpx
import pytest
from fastapi.testclient import TestClient

from comic_converter.app import create_app
from comic_converter.bookorbit import BookOrbit

from .test_jobs import add, get, wait_for
from .test_library import KEY, FakeBookOrbit


@pytest.fixture
def server(cbz):
    return FakeBookOrbit(cbz.read_bytes())


def start(data_dir, server):
    bookorbit = BookOrbit("http://books.test", KEY, transport=httpx.MockTransport(server))
    return TestClient(create_app(data_dir, bookorbit))


def convert(client, book_id):
    comic = client.post(f"/api/library/{book_id}/open").json()
    return wait_for(client, add(client, comic)["id"], "done", "failed")


@pytest.fixture(scope="module")
def data(cbz, tmp_path_factory):
    """Two finished conversions, made once. Tests start the app on it and reset the uploads."""
    folder = tmp_path_factory.mktemp("uploads")
    with start(folder, FakeBookOrbit(cbz.read_bytes())) as client:
        jobs = [convert(client, 1), convert(client, 2)]
    return folder, [job["id"] for job in jobs]


@pytest.fixture
def connected(data, server):
    folder, _ = data
    with sqlite3.connect(folder / "converter.db") as db:
        db.execute("UPDATE jobs SET upload = NULL, upload_error = NULL, upload_file_id = NULL")
    db.close()
    with start(folder, server) as client:
        yield client


def upload(client, job_id):
    response = client.post(f"/api/jobs/{job_id}/upload")
    assert response.status_code == 200, response.text
    deadline = time.monotonic() + 10
    while (job := get(client, job_id))["upload"] == "running" and time.monotonic() < deadline:
        time.sleep(0.02)
    return job


def test_adds_the_finished_file_to_its_book(connected, server, data):
    job_id = data[1][0]
    assert server.received == []  # converting alone adds nothing
    job = upload(connected, job_id)
    assert (job["upload"], job["upload_error"], job["upload_file_id"]) == ("done", None, 900)
    converted = connected.get(f"/api/jobs/{job_id}/file").content
    assert server.received == [(1, "File.kepub", converted)]
    [listed] = [c for c in connected.get("/api/library").json()["comics"] if c["book_id"] == 1]
    assert listed["kobo_format"] == "kepub"
    # It cannot be added twice.
    assert connected.post(f"/api/jobs/{job_id}/upload").status_code == 409
    assert len(server.received) == 1


def test_never_adds_a_second_kepub(connected, server, data):
    job = upload(connected, data[1][1])
    assert job["upload"] == "failed" and "already has a KEPUB" in job["upload_error"]
    assert server.received == []


@pytest.mark.parametrize(
    ("answer", "message"),
    [
        (httpx.Response(409, json={"message": "A file named X exists"}), "A file named X exists."),
        (httpx.Response(413, text="<html>"), "the file is too large."),
        (httpx.Response(403), "missing a permission"),
        (httpx.Response(502), "error 502"),
        (httpx.Response(201, text="?"), "cannot read"),
    ],
)
def test_a_refused_file_can_be_tried_again(connected, server, data, answer, message):
    receive = server.receive
    server.receive = lambda *_: answer
    job = upload(connected, data[1][0])
    assert job["upload"] == "failed" and message in job["upload_error"]
    server.receive = receive
    assert upload(connected, data[1][0])["upload"] == "done"


@pytest.mark.parametrize("arrived", [True, False])
def test_a_lost_reply_does_not_hide_whether_the_file_arrived(connected, server, data, arrived):
    receive = server.receive

    def lose_reply(*args):
        if arrived:
            receive(*args)
        raise httpx.ReadTimeout("no answer")

    server.receive = lose_reply
    job = upload(connected, data[1][0])
    assert job["upload"] == ("done" if arrived else "failed")
    assert job["upload_file_id"] == (900 if arrived else None)


def test_trying_again_finds_a_file_that_already_arrived(connected, server, data):
    job_id = data[1][0]
    upload(connected, job_id)
    connected.app.state.jobs._db.execute("UPDATE jobs SET upload = 'failed'")
    job = upload(connected, job_id)
    assert (job["upload"], job["upload_file_id"]) == ("done", 900)
    assert len(server.received) == 1


def test_a_file_cannot_be_removed_during_its_upload_and_the_app_can_stop(data, connected, server):
    folder, [job_id, _] = data
    arrived, release = threading.Event(), threading.Event()

    def hang(*_):
        arrived.set()
        release.wait(20)
        return httpx.Response(502)

    server.receive = hang
    assert connected.post(f"/api/jobs/{job_id}/upload").json()["upload"] == "running"
    assert arrived.wait(10)
    job = get(connected, job_id)
    assert job["uploaded_bytes"] == job["bytes"]
    assert connected.delete(f"/api/jobs/{job_id}").status_code == 409
    try:
        started = time.monotonic()
        connected.app.state.jobs.close()
        assert time.monotonic() - started < 5
        with start(folder, server) as again:
            job = get(again, job_id)
            assert job["upload"] == "failed" and "app stopped" in job["upload_error"]
    finally:
        release.set()


def test_only_comics_from_bookorbit_can_be_added(client, upload_file):
    comic = upload_file.json()
    job = wait_for(client, add(client, comic)["id"], "done", "failed")
    assert job["book_id"] is None
    assert client.post(f"/api/jobs/{job['id']}/upload").status_code == 404


@pytest.fixture
def upload_file(client, cbz):
    return client.post("/api/comics", params={"name": "a.cbz"}, content=cbz.read_bytes())


def test_a_database_from_before_uploads_still_works(tmp_path, server):
    with sqlite3.connect(tmp_path / "converter.db") as db:
        db.execute(
            "CREATE TABLE jobs (id INTEGER PRIMARY KEY AUTOINCREMENT, comic_id TEXT NOT NULL,"
            " name TEXT NOT NULL, title TEXT NOT NULL, settings TEXT NOT NULL,"
            " pages INTEGER NOT NULL, status TEXT NOT NULL, error TEXT, bytes INTEGER,"
            " created_at REAL NOT NULL, finished_at REAL)"
        )
        db.execute(
            "INSERT INTO jobs (comic_id, name, title, settings, pages, status, created_at)"
            " VALUES ('0123456789abcdef', 'Old.cbz', '', '{}', 5, 'cancelled', 1)"
        )
    db.close()
    for _ in range(2):
        with start(tmp_path, server) as client:
            [job] = client.get("/api/jobs").json()
            assert (job["name"], job["book_id"], job["upload"]) == ("Old.cbz", None, None)
