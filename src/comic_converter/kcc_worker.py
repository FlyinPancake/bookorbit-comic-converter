"""Everything that touches KCC. These functions run in worker processes, never in the web process.

KCC keeps its options in module globals and patches Pillow on import, so the web process does not
import it. The functions take and return plain values that can cross a process boundary.
"""

import os
import shutil
import tempfile
import xml.etree.ElementTree as ET
from contextlib import contextmanager
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pymupdf
from kindlecomicconverter import comic2ebook, image, shared
from PIL import Image

from .settings import ConversionSettings

# KCC sets this only when it converts a whole comic, but reads it whenever it opens a PDF.
comic2ebook.GUI = None

THUMBNAIL_HEIGHT = 240
# How much darker or lighter than the paper something must be to count as drawn, out of 255.
INK = 60
# A page is worth checking if this many separate marks run across one side of its crop.
MARKS = 3
# The suffix KCC gives each page it makes, see image.ComicPage.
PART_BY_SUFFIX = {
    "-kcc-x": "whole",
    "-kcc-b": "first_half",
    "-kcc-c": "second_half",
    "-kcc-d": "rotated",
}


class ComicError(Exception):
    """A problem with the comic itself. The message is shown to the user."""


def list_devices() -> list[dict]:
    return [
        {"id": key, "name": name, "width": size[0], "height": size[1]}
        for key, (name, size, _palette, _gamma) in image.ProfileData.ProfilesKobo.items()
    ]


def kcc_options(settings: ConversionSettings):
    if settings.device not in image.ProfileData.ProfilesKobo:
        raise ComicError(f"KCC does not know the device {settings.device}.")
    return comic2ebook.checkOptions(comic2ebook.makeParser().parse_args(settings.kcc_args()))


def extract(source: str, pages_dir: str, processes: int = 1) -> dict:
    """Unpacks a comic into `pages_dir` with KCC's own steps, so page order matches a conversion.

    KCC takes the images out of a scanned PDF. It draws the pages of any other PDF, at a size that
    depends on the settings. These pages are then `rendered`, and a preview has to draw its own.
    """
    # KCC unpacks into the temp folder. Keep that on the same disk as the result.
    tempfile.tempdir = str(Path(pages_dir).parent)
    options = kcc_options(ConversionSettings())
    if source.lower().endswith(".pdf"):
        _refuse_locked(source)
    try:
        with _pdf_processes(processes) as tasks:
            work_dir = comic2ebook.getWorkFolder(source, options)
    except (OSError, UserWarning) as error:
        if "disk space" in str(error):
            raise ComicError("There is not enough disk space to unpack this comic.") from error
        raise ComicError("This file could not be unpacked. It may be damaged.") from error

    try:
        images = Path(work_dir, "OEBPS", "Images")
        remove_links(images)
        info = _read_comic_info(images / "ComicInfo.xml")
        try:
            comic2ebook.removeNonImages(str(images))
        except RuntimeError as error:
            raise ComicError("There are no images in this file.") from error
        comic2ebook.sanitizeTree(str(images), options)

        pages = []
        for folder, folders, files in os.walk(images):
            # KCC orders the finished book with the same function.
            folders[:], files = shared.walkSort(folders, files)
            for name in files:
                path = Path(folder, name)
                pages.append({"file": str(path.relative_to(images)), **_measure(path)})
        shutil.move(images, pages_dir)
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)
    if not pages:
        raise ComicError("There are no images in this file.")
    return {"pages": pages, "rendered": comic2ebook.render_page in tasks, **info}


def _refuse_locked(source: str) -> None:
    try:
        with pymupdf.open(source) as document:
            locked = document.needs_pass
    except pymupdf.FileDataError as error:
        raise ComicError("This PDF could not be opened. It may be damaged.") from error
    if locked:
        raise ComicError("This PDF needs a password, so KCC cannot read it.")


@contextmanager
def _pdf_processes(count: int):
    """Limits how many processes KCC starts to read a PDF, and gives the tasks it ran in them."""
    pool, cpu_count = comic2ebook.Pool, comic2ebook.cpu_count
    tasks = []

    @contextmanager
    def limited_pool():
        def run(task, work):
            tasks.append(task)
            return processes.map(task, work)

        with pool(count) as processes:
            yield SimpleNamespace(map=run)

    comic2ebook.Pool, comic2ebook.cpu_count = limited_pool, lambda: count
    try:
        yield tasks
    finally:
        comic2ebook.Pool, comic2ebook.cpu_count = pool, cpu_count


def remove_links(folder: Path) -> None:
    """An archive can hold links that point outside it."""
    for path in folder.rglob("*"):
        if path.is_symlink():
            path.unlink()


def _measure(path: Path) -> dict:
    try:
        with Image.open(path) as page:
            return {"width": page.width, "height": page.height, "damaged": False}
    except OSError, ValueError:
        return {"width": 0, "height": 0, "damaged": True}


def _read_comic_info(path: Path) -> dict:
    info = {"series": None, "number": None, "right_to_left": False}
    try:
        root = ET.parse(path).getroot()
    except OSError, ET.ParseError:
        return info
    info["series"] = (root.findtext("Series") or "").strip() or None
    info["number"] = (root.findtext("Number") or root.findtext("Volume") or "").strip() or None
    info["right_to_left"] = root.findtext("Manga") == "YesAndRightToLeft"
    return info


def render_preview(
    page: str, number: int, settings: ConversionSettings, out_dir: str, pdf: str | None = None
) -> dict:
    """Converts one page. The files in `out_dir` have the bytes a full conversion would give them.

    `pdf` is the comic itself, if KCC draws its pages. KCC treats the first page as a cover and
    does not crop it when it has colour.
    """
    options = kcc_options(settings)
    source = Path(out_dir, Path(page).name)
    scale = 1.0
    if pdf:
        _draw_pdf_page(pdf, number, options, source)
        with Image.open(page) as shown, Image.open(source) as drawn:
            scale = shown.width / drawn.width
    else:
        shutil.copyfile(page, source)

    with _record_crop() as crops:
        result = _convert_page([source.name, out_dir, options, number == 1])
    if isinstance(result, tuple):  # KCC reports a failure as (message, traceback)
        raise ComicError(f"KCC could not convert this page: {result[0]}")

    outputs = []
    for name, flags in sorted(result):
        path = Path(out_dir, name)
        part = PART_BY_SUFFIX[path.stem[-len("-kcc-x") :]]
        with Image.open(path) as converted:
            outputs.append(
                {
                    "file": name,
                    "part": part,
                    "width": converted.width,
                    "height": converted.height,
                    "bytes": path.stat().st_size,
                    "colour": converted.mode != "L",
                    "black_background": "BlackBackground" in flags,
                }
            )
    crop, cut = None, []
    if crops:
        box, cut = crops[-1]
        # The box is shown over the page as it was opened.
        crop = {side: round(edge * scale) for side, edge in box.items()}
    return {"outputs": outputs, "crop": crop, "cut": cut}


def _draw_pdf_page(pdf: str, number: int, options, target: Path) -> None:
    """Lets KCC work out the size, but draws only one page instead of all of them."""

    def draw(source, folder, *size):
        with pymupdf.open(source) as document:
            # KCC gives each process a share of the pages. With this many, a share is one page.
            shares = document.page_count + 1
        comic2ebook.render_page((number - 1, shares, source, folder, *size))

    draw_all = comic2ebook.mupdf_pdf_process_pages_parallel
    comic2ebook.mupdf_pdf_process_pages_parallel = draw
    tempfile.tempdir = str(target.parent)
    try:
        comic2ebook.getWorkFolder(pdf, options, workdir=str(target.parent))
    except UserWarning as error:
        raise ComicError("KCC could not draw this page.") from error
    finally:
        comic2ebook.mupdf_pdf_process_pages_parallel = draw_all
    os.replace(target.with_name(f"p-{number - 1}.png"), target)


# KCC's own function. A conversion puts `convert_page` in its place.
_convert_page = comic2ebook.imgFileProcessing


def convert_page(work: list) -> dict:
    """Runs in KCC's processes during a conversion, and also reports whether the crop looks bad."""
    with _record_crop() as crops:
        output = _convert_page(work)
    name, folder = work[:2]
    return {
        "page": os.path.join(folder, name),
        "cut": bool(crops and crops[-1][1]),
        "output": output,
    }


class _record_crop:
    """Notes the box KCC crops a page to and the sides where it cuts something, see `cut_sides`."""

    def __enter__(self) -> list[tuple[dict, list[str]]]:
        self.original = original = image.ComicPageParser.maybeCrop
        crops = []

        def maybe_crop(parser, box, minimum):
            before = parser.image
            original(parser, box, minimum)
            if parser.image is not before:
                left, top, right, bottom = (round(edge) for edge in box)
                crop = {"left": left, "top": top, "right": right, "bottom": bottom}
                crops.append((crop, cut_sides(before, **crop)))

        image.ComicPageParser.maybeCrop = maybe_crop
        return crops

    def __exit__(self, *_):
        image.ComicPageParser.maybeCrop = self.original


def cut_sides(page: Image.Image, left: int, top: int, right: int, bottom: int) -> list[str]:
    """The sides where a crop runs through letters or drawings.

    Next to a panel's border there is only paper outside the crop. But when several separate marks
    go on across it, they lose a part.
    """
    grey = np.asarray(page.convert("L"), dtype=np.int16)
    height, width = grey.shape
    inside = max(2, round(min(width, height) * 0.002))
    outside = max(3, round(min(width, height) * 0.005))
    rows, columns = grey[top:bottom], grey[:, left:right].T
    # Each strip has one row per position along the side. Its first column is next to the crop.
    strips = {
        "left": (rows[:, :left][:, ::-1], rows[:, left : left + inside]),
        "right": (rows[:, right:], rows[:, right - inside : right]),
        "top": (columns[:, :top][:, ::-1], columns[:, top : top + inside]),
        "bottom": (columns[:, bottom:], columns[:, bottom - inside : bottom]),
    }
    return [side for side, strip in strips.items() if _marks(*strip, outside) >= MARKS]


def _marks(lost: np.ndarray, kept: np.ndarray, reach: int) -> int:
    """Counts the marks that go from the kept edge at least `reach` pixels into the lost strip."""
    if lost.shape[0] == 0 or lost.shape[1] < reach:
        return 0
    paper = np.bincount(lost.ravel()).argmax()
    across = (np.abs(lost[:, :reach] - paper) > INK).all(1) & (np.abs(kept - paper) > INK).all(1)
    return int(across[0]) + int(np.count_nonzero(across[1:] & ~across[:-1]))


def make_thumbnail(page: str, target: str) -> None:
    with Image.open(page) as source:
        source.draft("RGB", (THUMBNAIL_HEIGHT * 4, THUMBNAIL_HEIGHT * 2))
        thumbnail = source.convert("RGB")
    thumbnail.thumbnail((THUMBNAIL_HEIGHT * 4, THUMBNAIL_HEIGHT))
    _save(thumbnail, target, "JPEG", quality=80)


def make_browser_copy(page: str, target: str) -> None:
    """For source formats that browsers do not show, such as TIFF and JPEG 2000."""
    with Image.open(page) as source:
        _save(source.convert("RGB"), target, "PNG")


def _save(picture: Image.Image, target: str, kind: str, **options) -> None:
    # Two requests can make the same file at once, so a reader must never see half of one.
    with tempfile.NamedTemporaryFile(dir=Path(target).parent, delete=False) as partial:
        picture.save(partial, kind, **options)
    os.replace(partial.name, target)
