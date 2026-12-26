import hashlib
import logging
import os
import threading
from collections import defaultdict
from concurrent.futures.process import BrokenProcessPool
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated, Literal

import uvicorn
from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .bookorbit import BookOrbit, BookOrbitError
from .jobs import JobConflict, JobQueue
from .saved import SavedSettings, Scope
from .settings import ConversionSettings
from .store import (
    COMIC_FILES,
    ComicStore,
    NotAComic,
    NotEnoughSpace,
    NotFound,
    Workers,
    check_space,
)

log = logging.getLogger(__name__)

MAX_UPLOAD_BYTES = 2 * 1024**3
# A comic id and a preview key are both hashes of the content, so these files never change.
IMMUTABLE = {"Cache-Control": "private, max-age=31536000, immutable"}
WEB_DIR = Path(__file__).parents[2] / "web" / "dist"


class NewJob(BaseModel):
    comic_id: str
    settings: ConversionSettings


class NewSettings(BaseModel):
    scope: Scope
    settings: ConversionSettings


class NewLibraryJobs(BaseModel):
    book_ids: Annotated[list[int], Field(min_length=1, max_length=1000)]
    # Whether each finished file is added to its book without asking again.
    add_when_done: bool


class Replacement(BaseModel):
    # Files that this app did not add, which the user agreed to delete.
    confirmed: Annotated[list[int], Field(max_length=100)] = []


def create_app(data_dir: Path | None = None, bookorbit: BookOrbit | None = None) -> FastAPI:
    data_dir = data_dir or Path(os.environ.get("DATA_DIR", "data"))
    worker_count = int(os.environ.get("PREVIEW_WORKERS", min(4, os.cpu_count() or 1)))
    convert_count = int(os.environ.get("CONVERT_WORKERS", min(8, os.cpu_count() or 1)))
    bookorbit = bookorbit or BookOrbit.from_environment()
    downloaded: dict[int, int] = {}
    book_locks: defaultdict[int, threading.Lock] = defaultdict(threading.Lock)

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        app.state.workers = Workers(worker_count)
        app.state.store = ComicStore(data_dir, app.state.workers)
        app.state.saved = SavedSettings(data_dir)
        app.state.jobs = JobQueue(data_dir, convert_count, app.state.store, bookorbit)
        yield
        app.state.jobs.close()
        app.state.saved.close()
        app.state.workers.close()
        if bookorbit:
            bookorbit.close()

    app = FastAPI(title="Comic converter", lifespan=lifespan)

    def store() -> ComicStore:
        return app.state.store

    def jobs() -> JobQueue:
        return app.state.jobs

    def saved() -> SavedSettings:
        return app.state.saved

    def with_settings(comic: dict) -> dict:
        """Adds the saved settings to a comic from BookOrbit."""
        book = comic.get("book")
        return {**comic, "saved": saved().get(book)} if book else comic

    def book_of(comic_id: str) -> dict:
        book = store().get(comic_id).get("book")
        if not book:
            raise HTTPException(409, "This comic was not opened from BookOrbit.")
        return book

    def library() -> BookOrbit:
        if not bookorbit:
            raise HTTPException(404, "BookOrbit is not set up.")
        return bookorbit

    def library_comics() -> list[dict]:
        comics = library().comics()
        converted = jobs().added.settings()
        for comic in comics:
            files = comic.pop("kobo_files")
            wanted = saved().get(comic)["settings"]
            comic["added_by_app"] = bool(files) and all(file in converted for file in files)
            # Without saved settings there is nothing to compare with.
            comic["outdated"] = bool(
                comic["added_by_app"] and wanted and converted[max(files)] != wanted
            )
        return comics

    @app.exception_handler(NotFound)
    async def not_found(_request: Request, error: NotFound):
        return JSONResponse({"detail": str(error)}, 404)

    @app.exception_handler(NotAComic)
    async def not_a_comic(_request: Request, error: NotAComic):
        return JSONResponse({"detail": str(error)}, 415)

    @app.exception_handler(NotEnoughSpace)
    async def disk_full(_request: Request, error: NotEnoughSpace):
        return JSONResponse({"detail": str(error)}, 507)

    @app.exception_handler(BookOrbitError)
    async def bookorbit_failed(_request: Request, error: BookOrbitError):
        return JSONResponse({"detail": str(error)}, 502)

    @app.exception_handler(JobConflict)
    async def job_conflict(_request: Request, error: JobConflict):
        return JSONResponse({"detail": str(error)}, 409)

    @app.exception_handler(BrokenProcessPool)
    async def worker_died(_request: Request, _error: BrokenProcessPool):
        detail = "The converter stopped unexpectedly, possibly out of memory. Try again."
        return JSONResponse({"detail": detail}, 503)

    @app.get("/api/health")
    def health():
        """Does not use the preview processes, so it also answers while they are busy."""
        return {"status": "ok"}

    @app.get("/api/options")
    def options():
        return {
            "devices": app.state.workers.run("list_devices"),
            "defaults": ConversionSettings(),
        }

    @app.post("/api/comics", status_code=201)
    async def open_comic(request: Request, name: str = Query(max_length=255)):
        """Takes the file as the raw request body."""
        name = Path(name).name
        if not name.lower().endswith(COMIC_FILES):
            raise HTTPException(415, "Choose a CBZ, CBR or PDF file.")
        digest = hashlib.sha256()
        size = 0
        upload = store().new_upload()
        path = Path(upload.name)
        try:
            with upload:
                async for chunk in request.stream():
                    size += len(chunk)
                    if size > MAX_UPLOAD_BYTES:
                        raise HTTPException(413, "This file is larger than 2 GB.")
                    digest.update(chunk)
                    await run_in_threadpool(upload.write, chunk)
            comic = await run_in_threadpool(_run, store().add, path, digest.hexdigest(), name)
            return with_settings(comic)
        finally:
            path.unlink(missing_ok=True)

    @app.get("/api/comics/{comic_id}")
    def get_comic(comic_id: str):
        return with_settings(store().get(comic_id))

    @app.put("/api/comics/{comic_id}/settings")
    def save_settings(comic_id: str, new: NewSettings):
        book = book_of(comic_id)
        if new.scope == "series" and not book.get("series_id"):
            raise HTTPException(409, "This comic is not part of a series in BookOrbit.")
        saved().save(book, new.scope, new.settings)
        return saved().get(book)

    @app.delete("/api/comics/{comic_id}/settings")
    def use_series_settings(comic_id: str):
        """Drops the comic's own settings and returns those of its series."""
        book = book_of(comic_id)
        saved().use_series(book)
        return saved().get(book)

    @app.get("/api/comics/{comic_id}/pages/{number}/original")
    def original(comic_id: str, number: int):
        return FileResponse(_run(store().original, comic_id, number), headers=IMMUTABLE)

    @app.get("/api/comics/{comic_id}/pages/{number}/thumbnail")
    def thumbnail(comic_id: str, number: int):
        return FileResponse(_run(store().thumbnail, comic_id, number), headers=IMMUTABLE)

    @app.post("/api/comics/{comic_id}/pages/{number}/preview")
    def preview(comic_id: str, number: int, settings: ConversionSettings):
        return _run(store().preview, comic_id, number, settings)

    @app.get("/api/comics/{comic_id}/previews/{key}/{index}")
    def preview_file(comic_id: str, key: str, index: int):
        return FileResponse(store().preview_file(comic_id, key, index), headers=IMMUTABLE)

    @app.get("/api/library")
    def list_library():
        if not bookorbit:
            return {"connected": False, "can_replace": False, "comics": []}
        return {
            "connected": True,
            "can_replace": bookorbit.can_delete(),
            "comics": library_comics(),
        }

    @app.get("/api/library/{book_id}/cover")
    def cover(book_id: int, large: bool = False):
        """The page adds the cover's version to the address, so a new cover is fetched again."""
        return Response(library().cover(book_id, large), media_type="image/jpeg", headers=IMMUTABLE)

    @app.post("/api/library/{book_id}/open")
    def open_book(book_id: int):
        # Opening a book twice, for example after a reload, waits for the first download.
        with book_locks[book_id]:
            book = library().source(book_id)
            known = store().find_book(book)
            if known:
                return with_settings(known)
            check_space(data_dir, book["bytes"])
            upload = store().new_upload()
            path = Path(upload.name)
            try:
                downloaded[book_id] = 0
                with upload:
                    library().download(
                        book["file_id"], upload, lambda size: downloaded.update({book_id: size})
                    )
                with open(path, "rb") as file:
                    digest = hashlib.file_digest(file, "sha256").hexdigest()
                comic = _run(store().add, path, digest, book["name"])
                return with_settings(store().set_book(comic["id"], book))
            finally:
                downloaded.pop(book_id, None)
                path.unlink(missing_ok=True)

    @app.get("/api/library/{book_id}/download")
    def download_progress(book_id: int):
        return {"bytes": downloaded.get(book_id)}

    @app.post("/api/library/convert", status_code=201)
    def convert_books(new: NewLibraryJobs):
        """Queues comics with their saved settings.

        It skips those that have a KEPUB or EPUB by now, unless it is this app's own and outdated.
        """
        chosen = set(new.book_ids)
        wanted = [comic for comic in library_comics() if comic["book_id"] in chosen]
        can_replace = any(comic["outdated"] for comic in wanted) and library().can_delete()
        books = [
            (comic, saved().get(comic)["settings"])
            for comic in wanted
            if not comic["kobo_format"] or (comic["outdated"] and can_replace)
        ]
        return jobs().add_books(books, new.add_when_done)

    @app.get("/api/jobs")
    def list_jobs():
        return jobs().list()

    @app.post("/api/jobs", status_code=201)
    def add_job(job: NewJob):
        comic = store().get(job.comic_id)
        return jobs().add(comic, store().source(job.comic_id), job.settings)

    @app.post("/api/jobs/{job_id}/cancel")
    def cancel_job(job_id: int):
        return jobs().cancel(job_id)

    @app.get("/api/jobs/{job_id}/other-files")
    def other_files(job_id: int):
        return jobs().other_kobo_files(job_id)

    @app.post("/api/jobs/{job_id}/upload")
    def upload_job(job_id: int, replacement: Replacement | None = None):
        return jobs().upload(job_id, replacement.confirmed if replacement else ())

    @app.delete("/api/jobs/{job_id}", status_code=204)
    def remove_job(job_id: int):
        jobs().remove(job_id)

    @app.get("/api/jobs/{job_id}/file")
    def job_file(job_id: int, extension: Literal["kepub", "epub"] = "kepub"):
        """The same file under either name. BookOrbit treats the two names differently."""
        path, stem = jobs().file(job_id)
        # Browsers may swap the .kepub extension for .epub if they are told that this is an EPUB.
        kind = "application/epub+zip" if extension == "epub" else "application/octet-stream"
        return FileResponse(path, media_type=kind, filename=f"{stem}.{extension}")

    if WEB_DIR.is_dir():
        app.mount("/", StaticFiles(directory=WEB_DIR, html=True))
    return app


def _run(task, *args):
    """Turns a problem with the comic into a readable response."""
    try:
        return task(*args)
    except NotFound, NotAComic, BrokenProcessPool:
        raise
    except Exception as error:
        # Matched by name, because importing the class would load KCC into the web process.
        if type(error).__name__ == "ComicError":
            raise HTTPException(422, str(error)) from error
        log.exception("Failed to process a comic")
        raise HTTPException(
            500, "This page could not be processed. The log has details."
        ) from error


def main() -> None:
    host = os.environ.get("HOST", "127.0.0.1")
    port = int(os.environ.get("PORT", "8000"))
    uvicorn.run(create_app(), host=host, port=port)
