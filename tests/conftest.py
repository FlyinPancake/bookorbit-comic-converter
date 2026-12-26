import os
import random
import shutil
import subprocess
import zipfile
from pathlib import Path

import pymupdf
import pytest
from fastapi.testclient import TestClient
from PIL import Image, ImageDraw

from comic_converter.app import create_app

WIDTH, HEIGHT = 1400, 2150
COMIC_INFO = """<?xml version="1.0"?>
<ComicInfo><Series>Test Series</Series><Number>7</Number>
<Manga>YesAndRightToLeft</Manga></ComicInfo>
"""


def draw_page(number: int, *, width=WIDTH, height=HEIGHT, colour=True) -> Image.Image:
    """Panels on white paper, with wide margins and a page number for KCC to crop."""
    rng = random.Random(number)
    page = Image.new("RGB", (width, height), "white")
    draw = ImageDraw.Draw(page)
    for x in range(110, width - 600, 600):
        for y in range(130, height - 650, 620):
            shade = rng.randrange(30, 220)
            fill = tuple(rng.randrange(256) for _ in range(3)) if colour else (shade,) * 3
            draw.rectangle((x, y, x + 570, y + 590), fill=fill, outline="black", width=7)
            draw.ellipse((x + 90, y + 60, x + 480, y + 220), fill="white", outline="black", width=5)
    draw.text((width // 2, height - 60), str(number), fill="black", font_size=34)
    return page


@pytest.fixture(scope="session")
def page_files(tmp_path_factory) -> Path:
    """Colour, greyscale and a double-page spread, plus files that KCC must ignore."""
    folder = tmp_path_factory.mktemp("pages")
    draw_page(1).save(folder / "page 1.jpg")
    draw_page(2, colour=False).save(folder / "page 2.jpg")
    draw_page(3, width=WIDTH * 2).save(folder / "page 3.png")
    # Sorts after page 3 only if numbers are compared as numbers.
    draw_page(10).save(folder / "page 10.jpg")
    # Wide enough that KCC rotates it even when spreads are split.
    draw_page(11, width=HEIGHT * 2).save(folder / "page 11.jpg")
    (folder / "ComicInfo.xml").write_text(COMIC_INFO)
    (folder / "notes.txt").write_text("not a page")
    return folder


@pytest.fixture(scope="session")
def cbz(page_files, tmp_path_factory) -> Path:
    path = tmp_path_factory.mktemp("cbz") / "Test 007.cbz"
    with zipfile.ZipFile(path, "w") as archive:
        for file in page_files.iterdir():
            archive.write(file, file.name)
    return path


@pytest.fixture(scope="session")
def cbr(page_files, tmp_path_factory) -> Path:
    if not shutil.which("rar"):
        pytest.skip("making a CBR needs the rar command")
    path = tmp_path_factory.mktemp("cbr") / "Test 007.cbr"
    files = [str(file) for file in page_files.iterdir()]
    subprocess.run(["rar", "a", "-ep", "-idq", str(path), *files], check=True)
    assert path.read_bytes().startswith(b"Rar!")
    return path


@pytest.fixture(scope="session")
def scanned_pdf(page_files, tmp_path_factory) -> Path:
    """One image per page and nothing else, so KCC takes the images out."""
    path = tmp_path_factory.mktemp("scan") / "Scan.pdf"
    with pymupdf.open() as document:
        for name in ("page 1.jpg", "page 2.jpg", "page 3.png", "page 10.jpg"):
            with Image.open(page_files / name) as image:
                page = document.new_page(width=image.width / 4, height=image.height / 4)
            page.insert_image(page.rect, filename=page_files / name)
        document.save(path)
    return path


@pytest.fixture(scope="session")
def drawn_pdf(tmp_path_factory) -> Path:
    """Text and shapes, so KCC draws the pages. There are more pages than processes."""
    path = tmp_path_factory.mktemp("drawn") / "Drawn.pdf"
    with pymupdf.open() as document:
        for number in range(1, 8):
            page = document.new_page(width=842 if number == 4 else 420, height=595)
            page.draw_rect((60, 80, 300, 400), color=(0, 0, 0), fill=(0.2, 0.1 * number, 0.7))
            page.insert_text((70, 450), f"This is page {number}", fontsize=20)
            page.insert_text((200, 580), str(number), fontsize=9)
        document.save(path)
    return path


@pytest.fixture(scope="session", autouse=True)
def no_real_bookorbit():
    """A developer may have these set for their own server."""
    for name in ("BOOKORBIT_URL", "BOOKORBIT_API_KEY", "BOOKORBIT_API_KEY_FILE"):
        os.environ.pop(name, None)


@pytest.fixture(scope="session")
def client(tmp_path_factory):
    with TestClient(create_app(tmp_path_factory.mktemp("data"))) as client:
        yield client


@pytest.fixture
def upload(client):
    def send(path: Path, name: str | None = None):
        name = name or path.name
        return client.post("/api/comics", params={"name": name}, content=path.read_bytes())

    return send
