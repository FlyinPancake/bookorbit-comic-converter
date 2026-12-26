import time
import zipfile

import psutil
import pytest
from fastapi.testclient import TestClient

from comic_converter import jobs as jobs_module
from comic_converter.app import create_app

from .conftest import draw_page


@pytest.fixture
def comic(upload, cbz):
    return upload(cbz).json()


def add(client, comic, **settings):
    response = client.post("/api/jobs", json={"comic_id": comic["id"], "settings": settings})
    assert response.status_code == 201, response.text
    return response.json()


def get(client, job_id):
    return next((job for job in client.get("/api/jobs").json() if job["id"] == job_id), None)


def wait_for(client, job_id, *statuses, seconds=40):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        job = get(client, job_id)
        if job["status"] in statuses:
            return job
        time.sleep(0.05)
    raise AssertionError(f"still {job['status']}: {job}")


def book_pages(content, tmp_path):
    path = tmp_path / "book.epub"
    path.write_bytes(content)
    with zipfile.ZipFile(path) as book:
        # Folder names were padded with zeros by KCC, so they sort in reading order.
        names = sorted(n for n in book.namelist() if "/Images/" in n and "kcc-" in n)
        return [book.read(name) for name in names], book.read("OEBPS/content.opf").decode()


def previewed_pages(client, comic, **settings):
    base = f"/api/comics/{comic['id']}"
    pages = []
    for number in range(1, len(comic["pages"]) + 1):
        preview = client.post(f"{base}/pages/{number}/preview", json=settings).json()
        for index in range(len(preview["outputs"])):
            pages.append(client.get(f"{base}/previews/{preview['key']}/{index}").content)
    return pages


def test_converts_a_comic_to_exactly_what_was_previewed(client, comic, tmp_path):
    job = wait_for(client, add(client, comic, spreads="both")["id"], "done", "failed")
    assert (job["status"], job["error"]) == ("done", None)

    kepub = client.get(f"/api/jobs/{job['id']}/file")
    epub = client.get(f"/api/jobs/{job['id']}/file", params={"extension": "epub"})
    assert "Test%20007.kepub" in kepub.headers["content-disposition"]
    assert "Test%20007.epub" in epub.headers["content-disposition"]
    assert kepub.content == epub.content
    assert len(kepub.content) == job["bytes"]

    pages, metadata = book_pages(kepub.content, tmp_path)
    assert pages == previewed_pages(client, comic, spreads="both")
    assert "<dc:title>Test Series #007</dc:title>" in metadata

    left_over = {path.name for path in (client.app.state.jobs.root / str(job["id"])).iterdir()}
    assert left_over == {"book.epub", "log.txt"}


def test_chapter_folders_convert_as_previewed(client, upload, tmp_path):
    """KCC alone could leave the first page of chapter 2 uncropped instead of chapter 1's."""
    path = tmp_path / "My chapters.cbz"
    with zipfile.ZipFile(path, "w") as book:
        for number, name in enumerate(["Chapter 10/1.jpg", "Chapter 2/1.jpg", "Chapter 1/1.jpg"]):
            draw_page(number).save(tmp_path / "page.jpg")
            book.write(tmp_path / "page.jpg", name)
    comic = upload(path).json()
    job = wait_for(client, add(client, comic)["id"], "done", "failed")
    pages, metadata = book_pages(client.get(f"/api/jobs/{job['id']}/file").content, tmp_path)
    assert pages == previewed_pages(client, comic)
    # There is no ComicInfo.xml, so the title comes from the file name.
    assert "<dc:title>My chapters</dc:title>" in metadata


def converter_processes(client, job_id):
    temp = str(client.app.state.jobs.root / str(job_id) / "temp")
    found = []
    for process in psutil.process_iter():
        try:
            if process.environ().get("TMPDIR") == temp:
                found.append(process)
        except psutil.NoSuchProcess, psutil.AccessDenied:
            pass
    return found


@pytest.fixture
def long_comic(upload, tmp_path):
    """Takes several seconds, so that a test can interrupt it."""
    draw_page(3, width=2800).save(tmp_path / "page.jpg")
    with zipfile.ZipFile(tmp_path / "long.cbz", "w") as book:
        for number in range(150):
            book.write(tmp_path / "page.jpg", f"{number}.jpg")
    return upload(tmp_path / "long.cbz").json()


def test_cancelling_stops_every_process_and_the_queue_goes_on(client, long_comic, comic):
    running = add(client, long_comic)["id"]
    waiting = add(client, long_comic)["id"]
    last = add(client, comic)["id"]
    deadline = time.monotonic() + 30
    while not (get(client, running)["pages_done"]) and time.monotonic() < deadline:
        time.sleep(0.05)
    assert 0 < get(client, running)["pages_done"] < 150
    assert len(converter_processes(client, running)) > 1

    assert client.delete(f"/api/jobs/{running}").status_code == 409
    assert client.post(f"/api/jobs/{waiting}/cancel").json()["status"] == "cancelled"
    assert client.post(f"/api/jobs/{running}/cancel").json()["status"] == "cancelled"
    assert client.post(f"/api/jobs/{running}/cancel").status_code == 409
    assert client.get(f"/api/jobs/{running}/file").status_code == 409

    assert wait_for(client, last, "done", "failed")["status"] == "done"
    assert get(client, running)["status"] == "cancelled"
    assert converter_processes(client, running) == []
    folder = client.app.state.jobs.root / str(running)
    assert {path.name for path in folder.iterdir()} == {"log.txt"}

    assert client.delete(f"/api/jobs/{running}").status_code == 204
    assert get(client, running) is None and not folder.exists()


def test_a_restart_runs_unfinished_jobs_again(cbz, tmp_path):
    with TestClient(create_app(tmp_path)) as first:
        comic = first.post("/api/comics", params={"name": "a.cbz"}, content=cbz.read_bytes()).json()
        job_id = add(first, comic)["id"]
        wait_for(first, job_id, "running")
    assert converter_processes(first, job_id) == []
    with TestClient(create_app(tmp_path)) as second:
        assert wait_for(second, job_id, "done", "failed")["status"] == "done"


def test_a_failed_job_says_why_and_does_not_block_the_queue(client, comic):
    failing = add(client, comic, device="KoNope")["id"]
    working = add(client, comic)["id"]
    job = wait_for(client, failing, "done", "failed")
    assert (job["status"], job["error"]) == ("failed", "KCC does not know the device KoNope.")
    assert wait_for(client, working, "done", "failed")["status"] == "done"


def test_a_stalled_conversion_is_stopped(client, long_comic, monkeypatch):
    monkeypatch.setattr(jobs_module, "STALLED_AFTER_SECONDS", 0.05)
    job = wait_for(client, add(client, long_comic)["id"], "done", "failed")
    assert job["status"] == "failed" and "progress" in job["error"]


def test_refuses_a_comic_with_a_damaged_page(client, upload, tmp_path):
    (tmp_path / "2.png").write_bytes(b"broken")
    draw_page(1, width=100, height=150).save(tmp_path / "1.png")
    with zipfile.ZipFile(tmp_path / "bad.cbz", "w") as book:
        for name in ("1.png", "2.png"):
            book.write(tmp_path / name, name)
    comic = upload(tmp_path / "bad.cbz").json()
    response = client.post("/api/jobs", json={"comic_id": comic["id"], "settings": {}})
    assert response.status_code == 409 and "Page 2" in response.json()["detail"]


def test_unknown_jobs_and_comics_are_not_found(client):
    assert client.post("/api/jobs/99999/cancel").status_code == 404
    assert client.get("/api/jobs/99999/file").status_code == 404
    body = {"comic_id": "0123456789abcdef", "settings": {}}
    assert client.post("/api/jobs", json=body).status_code == 404


def test_only_recent_results_are_kept(client, comic, monkeypatch):
    monkeypatch.setattr(jobs_module, "FINISHED_KEPT", 1)
    old = wait_for(client, add(client, comic)["id"], "done", "failed")["id"]
    new = wait_for(client, add(client, comic)["id"], "done", "failed")["id"]
    deadline = time.monotonic() + 5
    while get(client, old) and time.monotonic() < deadline:
        time.sleep(0.05)
    assert [job["id"] for job in client.get("/api/jobs").json()] == [new]


def test_an_unexpected_error_stops_the_conversion_it_happened_in(client, long_comic, monkeypatch):
    started = []

    def no_more_threads(queue, stalled):
        started.append(psutil.Process(queue._process.pid))
        raise RuntimeError("can't start new thread")

    monkeypatch.setattr(jobs_module.JobQueue, "_watch", no_more_threads)
    job = wait_for(client, add(client, long_comic)["id"], "failed")
    assert "failed unexpectedly" in job["error"]
    assert len(started) == 1 and not started[0].is_running()
