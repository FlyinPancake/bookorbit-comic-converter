"""Everything that touches KCC. These functions run in worker processes, never in the web process.

KCC keeps its options in module globals and patches Pillow on import, so the web process does not
import it. The functions take and return plain values that can cross a process boundary.
"""

import os
import shutil
import tempfile
import xml.etree.ElementTree as ET
from pathlib import Path

from kindlecomicconverter import comic2ebook, image, shared
from PIL import Image

from .settings import ConversionSettings

THUMBNAIL_HEIGHT = 240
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


def extract(source: str, pages_dir: str) -> dict:
    """Unpacks a comic into `pages_dir` with KCC's own steps, so page order matches a conversion."""
    # KCC unpacks into the temp folder. Keep that on the same disk as the result.
    tempfile.tempdir = str(Path(pages_dir).parent)
    options = kcc_options(ConversionSettings())
    try:
        work_dir = comic2ebook.getWorkFolder(source, options)
    except (OSError, UserWarning) as error:
        if "disk space" in str(error):
            raise ComicError("There is not enough disk space to unpack this comic.") from error
        raise ComicError("This file could not be unpacked. It may be damaged.") from error

    try:
        images = Path(work_dir, "OEBPS", "Images")
        # An archive can hold links that point outside it.
        for path in images.rglob("*"):
            if path.is_symlink():
                path.unlink()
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
    return {"pages": pages, **info}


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


def render_preview(page: str, is_first: bool, settings: ConversionSettings, out_dir: str) -> dict:
    """Converts one page. The files in `out_dir` have the bytes a full conversion would give them.

    KCC treats the first page as a cover and does not crop it when it has colour. In a comic with
    chapter folders, KCC takes the first page of whichever folder the file system lists first, so
    there the uncropped page can be another chapter's first page.
    """
    options = kcc_options(settings)
    source = Path(page)
    shutil.copyfile(source, Path(out_dir, source.name))

    with _record_crop() as crops:
        result = comic2ebook.imgFileProcessing([source.name, out_dir, options, is_first])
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
    return {"outputs": outputs, "crop": crops[-1] if crops else None}


class _record_crop:
    """Notes the box KCC crops a page to, without changing the crop."""

    def __enter__(self) -> list[dict]:
        self.original = original = image.ComicPageParser.maybeCrop
        crops: list[dict] = []

        def maybe_crop(parser, box, minimum):
            before = parser.image
            original(parser, box, minimum)
            if parser.image is not before:
                left, top, right, bottom = (round(edge) for edge in box)
                crops.append({"left": left, "top": top, "right": right, "bottom": bottom})

        image.ComicPageParser.maybeCrop = maybe_crop
        return crops

    def __exit__(self, *_):
        image.ComicPageParser.maybeCrop = self.original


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
