import shutil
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


def forget_uploads(folder):
    with sqlite3.connect(folder / "converter.db") as db:
        db.execute("UPDATE jobs SET upload = NULL, upload_error = NULL, upload_file_id = NULL")
        db.execute("DELETE FROM added_files")
        db.execute("DELETE FROM saved_settings")
    db.close()


@pytest.fixture
def connected(data, server):
    folder, _ = data
    forget_uploads(folder)
    with start(folder, server) as client:
        yield client


def upload(client, job_id, confirmed=()):
    body = {"confirmed": list(confirmed)} if confirmed else None
    response = client.post(f"/api/jobs/{job_id}/upload", json=body)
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


@pytest.mark.parametrize("kind", ["kepub", "epub"])
def test_never_replaces_a_file_that_the_app_did_not_add(connected, server, data, kind):
    server.files(2)[0]["format"] = kind
    before = [*server.files(2)]
    job = upload(connected, data[1][1])
    assert job["upload"] == "failed" and "this app did not add" in job["upload_error"]
    assert (server.received, server.files(2)) == ([], before)


@pytest.mark.parametrize("kind", ["kepub", "epub"])
@pytest.mark.parametrize("same_size", [True, False])
def test_replaces_another_file_once_it_is_confirmed(connected, server, data, kind, same_size):
    job_id = data[1][1]
    other = server.files(2)[0]
    other["format"] = kind
    if same_size:
        other["sizeBytes"] = get(connected, job_id)["bytes"]
    listed = connected.get(f"/api/jobs/{job_id}/other-files").json()
    assert listed == [{"id": 20, "name": f"File.{kind}", "bytes": other["sizeBytes"]}]
    job = upload(connected, job_id, [20])
    assert (job["upload"], job["replaced"], job["upload_error"]) == ("done", True, None)
    assert [(file["id"], file["format"]) for file in server.files(2)] == [
        (21, "cbr"),
        (900, "kepub"),
    ]
    written = [r for r in server.requests if r.startswith("DELETE") or r.endswith("/files")]
    assert written == ["POST /books/2/files", "DELETE /books/files/20"]
    # From now on it is a file of this app.
    assert connected.get(f"/api/jobs/{job_id}/other-files").json() == []


def test_a_file_that_appeared_after_the_confirmation_is_kept(connected, server, data):
    server.files(2).append({"id": 25, "format": "epub", "sizeBytes": 7})
    before = [*server.files(2)]
    job = upload(connected, data[1][1], [20])
    assert job["upload"] == "failed" and "an EPUB that this app did not add" in job["upload_error"]
    assert (server.received, server.files(2)) == ([], before)


def test_a_confirmation_never_covers_the_comic_or_another_book(connected, server, data):
    others = [*server.files(1)]
    job = upload(connected, data[1][1], [20, 21, 10])
    assert job["upload"] == "done"
    assert [file["id"] for file in server.files(2)] == [21, 900]
    assert server.files(1) == others


def test_a_confirmed_file_also_needs_a_key_that_may_delete(connected, server, data):
    server.permissions.remove("library_delete_books")
    job = upload(connected, data[1][1], [20])
    assert job["upload"] == "failed" and "may not delete files" in job["upload_error"]
    assert server.received == []


def test_a_confirmed_file_that_could_not_be_deleted_needs_a_new_confirmation(
    connected, server, data
):
    job_id = data[1][1]
    delete = server.delete
    server.delete = lambda _: httpx.Response(500)
    job = upload(connected, job_id, [20])
    assert job["upload"] == "failed" and "old one could not be deleted" in job["upload_error"]
    server.delete = delete
    assert "this app did not add" in upload(connected, job_id)["upload_error"]
    listed = connected.get(f"/api/jobs/{job_id}/other-files").json()
    assert [file["id"] for file in listed] == [20]
    assert upload(connected, job_id, [20])["replaced"] is True
    assert [file["id"] for file in server.files(2)] == [21, 900]
    assert len(server.received) == 1


def again(client, job_id):
    """Stands for a new conversion of the same comic, with a file of another size."""
    path = client.app.state.jobs.root / str(job_id) / "book.epub"
    path.write_bytes(path.read_bytes() + b"\0")
    client.app.state.jobs._db.execute(
        "UPDATE jobs SET upload = NULL, upload_file_id = NULL, bytes = bytes + 1 WHERE id = ?",
        (job_id,),
    )


def kepubs(server, number=1):
    return [(f["id"], f["filename"]) for f in server.files(number) if f["format"] == "kepub"]


def test_replaces_its_own_file_and_leaves_the_comic(connected, server, data):
    job_id = data[1][0]
    assert upload(connected, job_id)["replaced"] is False
    for expected in ((901, "File (2).kepub"), (902, "File.kepub")):
        again(connected, job_id)
        server.requests.clear()
        job = upload(connected, job_id)
        assert (job["upload"], job["replaced"], job["upload_error"]) == ("done", True, None)
        assert kepubs(server) == [expected]
        assert [file["format"] for file in server.files(1)] == ["cbz", "kepub"]
        written = [r for r in server.requests if not r.startswith("GET ")]
        assert written == ["POST /books/1/files", f"DELETE /books/files/{expected[0] - 1}"]


def test_a_key_that_may_not_delete_uploads_nothing(connected, server, data):
    job_id = data[1][0]
    upload(connected, job_id)
    again(connected, job_id)
    server.permissions.remove("library_delete_books")
    job = upload(connected, job_id)
    assert job["upload"] == "failed" and "may not delete files" in job["upload_error"]
    assert len(server.received) == 1


def test_the_old_file_stays_until_the_new_one_is_there(connected, server, data):
    job_id = data[1][0]
    upload(connected, job_id)
    again(connected, job_id)
    receive = server.receive

    def store_only_a_part(*args):
        response = receive(*args)
        server.files(1)[-1]["sizeBytes"] -= 5
        return response

    server.receive = store_only_a_part
    job = upload(connected, job_id)
    assert job["upload"] == "failed" and "old one was not deleted" in job["upload_error"]
    assert not any(request.startswith("DELETE") for request in server.requests)


@pytest.mark.parametrize("deleted", [True, False])
def test_a_failed_delete_can_be_tried_again(connected, server, data, deleted):
    job_id = data[1][0]
    upload(connected, job_id)
    again(connected, job_id)
    delete = server.delete

    def lose_reply(file_id):
        if deleted:
            delete(file_id)
        raise httpx.ReadTimeout("no answer")

    server.delete = lose_reply
    job = upload(connected, job_id)
    if deleted:
        assert (job["upload"], job["replaced"]) == ("done", True)
    else:
        assert "old one could not be deleted" in job["upload_error"]
        assert [file_id for file_id, _ in kepubs(server)] == [900, 901]
        server.delete = delete
        assert upload(connected, job_id)["replaced"] is True
    assert [file_id for file_id, _ in kepubs(server)] == [901]
    assert len(server.received) == 2


def test_an_interrupted_replacement_does_not_upload_twice(connected, server, data):
    job_id = data[1][0]
    upload(connected, job_id)
    again(connected, job_id)
    # The new file arrived, and the app stopped before it could note that.
    size = len(connected.get(f"/api/jobs/{job_id}/file").content)
    file = {"id": 950, "format": "kepub", "sizeBytes": size, "filename": "File (2).kepub"}
    server.files(1).append(file)
    assert upload(connected, job_id)["upload_file_id"] == 950
    assert kepubs(server) == [(950, "File (2).kepub")]
    assert len(server.received) == 1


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
    return client.post("/api/comics", params={"name": cbz.name}, content=cbz.read_bytes())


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
            assert (job["to_check"], job["replaced"]) == ([], False)


def test_files_added_by_the_first_version_can_be_replaced(data, server, tmp_path):
    folder, [job_id, _] = data
    shutil.copytree(folder, tmp_path, dirs_exist_ok=True)
    forget_uploads(tmp_path)
    with start(tmp_path, server) as client:
        upload(client, job_id)
    # That version kept the file's id only with the conversion.
    with sqlite3.connect(tmp_path / "converter.db") as db:
        db.execute("DROP TABLE added_files")
    db.close()
    with start(tmp_path, server) as client:
        [comic] = [c for c in client.get("/api/library").json()["comics"] if c["book_id"] == 1]
        assert comic["added_by_app"]
        # Removing the conversion does not make the app forget the file.
        assert client.delete(f"/api/jobs/{job_id}").status_code == 204
        [comic] = [c for c in client.get("/api/library").json()["comics"] if c["book_id"] == 1]
        assert comic["added_by_app"]
