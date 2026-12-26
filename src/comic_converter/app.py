import hashlib
import logging
import os
from concurrent.futures.process import BrokenProcessPool
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal

import uvicorn
from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from .jobs import JobConflict, JobQueue
from .settings import ConversionSettings
from .store import ComicStore, NotFound, Workers

log = logging.getLogger(__name__)

MAX_UPLOAD_BYTES = 2 * 1024**3
SIGNATURES = (b"PK\x03\x04", b"Rar!\x1a\x07")
# A comic id and a preview key are both hashes of the content, so these files never change.
IMMUTABLE = {"Cache-Control": "private, max-age=31536000, immutable"}
WEB_DIR = Path(__file__).parents[2] / "web" / "dist"


class NewJob(BaseModel):
    comic_id: str
    settings: ConversionSettings


def create_app(data_dir: Path | None = None) -> FastAPI:
    data_dir = data_dir or Path(os.environ.get("DATA_DIR", "data"))
    worker_count = int(os.environ.get("PREVIEW_WORKERS", min(4, os.cpu_count() or 1)))
    convert_count = int(os.environ.get("CONVERT_WORKERS", min(8, os.cpu_count() or 1)))

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        app.state.workers = Workers(worker_count)
        app.state.store = ComicStore(data_dir, app.state.workers)
        app.state.jobs = JobQueue(data_dir, convert_count)
        yield
        app.state.jobs.close()
        app.state.workers.close()

    app = FastAPI(title="Comic converter", lifespan=lifespan)

    def store() -> ComicStore:
        return app.state.store

    def jobs() -> JobQueue:
        return app.state.jobs

    @app.exception_handler(NotFound)
    async def not_found(_request: Request, error: NotFound):
        return JSONResponse({"detail": str(error)}, 404)

    @app.exception_handler(JobConflict)
    async def job_conflict(_request: Request, error: JobConflict):
        return JSONResponse({"detail": str(error)}, 409)

    @app.exception_handler(BrokenProcessPool)
    async def worker_died(_request: Request, _error: BrokenProcessPool):
        detail = "The converter stopped unexpectedly, possibly out of memory. Try again."
        return JSONResponse({"detail": detail}, 503)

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
        if not name.lower().endswith((".cbz", ".cbr")):
            raise HTTPException(415, "Choose a CBZ or CBR file.")
        digest = hashlib.sha256()
        size = 0
        start = b""
        upload = store().new_upload()
        path = Path(upload.name)
        try:
            with upload:
                async for chunk in request.stream():
                    size += len(chunk)
                    if size > MAX_UPLOAD_BYTES:
                        raise HTTPException(413, "This file is larger than 2 GB.")
                    if len(start) < 8:
                        start += chunk[:8]
                    digest.update(chunk)
                    await run_in_threadpool(upload.write, chunk)
            if not start.startswith(SIGNATURES):
                raise HTTPException(415, "This is not a CBZ or CBR file, despite its name.")
            return await run_in_threadpool(_run, store().add, path, digest.hexdigest(), name)
        finally:
            path.unlink(missing_ok=True)

    @app.get("/api/comics/{comic_id}")
    def get_comic(comic_id: str):
        return store().get(comic_id)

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
    except NotFound, BrokenProcessPool:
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
