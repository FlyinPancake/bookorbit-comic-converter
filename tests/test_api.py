import zipfile

import pymupdf
import pytest

from comic_converter.store import _prune

from .conftest import HEIGHT, WIDTH, draw_page


@pytest.fixture
def comic(upload, cbz):
    response = upload(cbz)
    assert response.status_code == 201, response.text
    return response.json()


def preview(client, comic, number, **settings):
    response = client.post(f"/api/comics/{comic['id']}/pages/{number}/preview", json=settings)
    assert response.status_code == 200, response.text
    return response.json()


def test_opens_pages_in_reading_order_and_reads_comic_info(comic):
    sizes = [(page["width"], page["height"]) for page in comic["pages"]]
    single = (WIDTH, HEIGHT)
    assert sizes == [single, single, (WIDTH * 2, HEIGHT), single, (HEIGHT * 2, HEIGHT)]
    assert comic["right_to_left"] is True
    assert (comic["series"], comic["number"]) == ("Test Series", "7")


def test_opening_the_same_file_again_gives_the_same_comic(comic, upload, cbz):
    assert upload(cbz).json() == comic


def test_a_spread_becomes_the_parts_that_were_asked_for(client, comic):
    def parts(spreads):
        return [output["part"] for output in preview(client, comic, 3, spreads=spreads)["outputs"]]

    assert parts("split") == ["first_half", "second_half"]
    assert parts("rotate") == ["rotated"]
    assert parts("both") == ["first_half", "second_half", "rotated"]


def test_a_very_wide_page_is_rotated_even_when_splitting(client, comic):
    [output] = preview(client, comic, 5, spreads="split")["outputs"]
    assert output["part"] == "rotated"


def test_reports_the_crop_in_source_pixels(client, comic):
    crop = preview(client, comic, 2, crop="margins_and_numbers")["crop"]
    # The panels start at 110 × 130 and KCC removes at most a tenth of each side.
    assert 0 < crop["left"] <= 110 and 0 < crop["top"] <= 130
    assert crop["right"] < WIDTH and crop["bottom"] < HEIGHT
    assert preview(client, comic, 2, crop="off")["crop"] is None


def test_the_first_page_is_not_cropped_when_it_has_colour(client, comic):
    assert preview(client, comic, 1)["crop"] is None
    assert preview(client, comic, 4)["crop"] is not None


def test_greyscale_pages_are_detected(client, comic):
    assert preview(client, comic, 1)["outputs"][0]["colour"] is True
    assert preview(client, comic, 2)["outputs"][0]["colour"] is False
    assert preview(client, comic, 1, colour=False)["outputs"][0]["colour"] is False


def test_serves_originals_and_thumbnails(client, comic):
    base = f"/api/comics/{comic['id']}/pages"
    assert client.get(f"{base}/1/original").headers["content-type"] == "image/jpeg"
    assert client.get(f"{base}/3/original").headers["content-type"] == "image/png"
    assert client.get(f"{base}/3/thumbnail").headers["content-type"] == "image/jpeg"
    assert client.get(f"{base}/6/original").status_code == 404
    assert client.get(f"{base}/0/original").status_code == 404


def test_converts_source_formats_browsers_cannot_show(client, upload, tmp_path):
    page = tmp_path / "page.tiff"
    draw_page(1).save(page)
    comic = upload(archive(tmp_path / "tiff.cbz", page)).json()
    response = client.get(f"/api/comics/{comic['id']}/pages/1/original")
    assert response.headers["content-type"] == "image/png"


def test_keeps_chapter_folders_in_order(upload, tmp_path):
    path = tmp_path / "chapters.cbz"
    widths = {"Chapter 2/1.png": 20, "Chapter 10/1.png": 30, "Chapter 1/1.png": 10}
    with zipfile.ZipFile(path, "w") as book:
        for name, width in widths.items():
            draw_page(1, width=width, height=40).save(tmp_path / "x.png")
            book.write(tmp_path / "x.png", name)
    assert [page["width"] for page in upload(path).json()["pages"]] == [10, 20, 30]


def archive(path, *files):
    with zipfile.ZipFile(path, "w") as book:
        for file in files:
            book.write(file, file.name)
    return path


def test_refuses_files_that_are_not_comics(upload, tmp_path):
    text = tmp_path / "text.cbz"
    text.write_text("hello")
    assert upload(text).status_code == 415
    assert upload(text, "comic.pdf").status_code == 415

    damaged = tmp_path / "damaged.cbz"
    damaged.write_bytes(b"PK\x03\x04" + b"x" * 1000)
    response = upload(damaged)
    assert (response.status_code, "unpacked" in response.json()["detail"]) == (422, True)

    notes = tmp_path / "notes.txt"
    notes.write_text("hello")
    response = upload(archive(tmp_path / "notes.cbz", notes))
    assert (response.status_code, "no images" in response.json()["detail"]) == (422, True)


@pytest.mark.parametrize("target", ["{folder}/secret.png", "../../../../../secret.png"])
def test_links_in_an_archive_are_not_followed(target, upload, tmp_path):
    draw_page(1, width=50, height=50).save(tmp_path / "secret.png")
    page = tmp_path / "page.png"
    draw_page(1, width=10, height=10).save(page)
    path = archive(tmp_path / "links.cbz", page)
    link = zipfile.ZipInfo("a-link.png")
    link.create_system = 3
    link.external_attr = 0o120777 << 16
    with zipfile.ZipFile(path, "a") as book:
        book.writestr(link, target.format(folder=tmp_path))
    # Depending on the link, 7-Zip breaks it, which KCC refuses, or it is removed.
    response = upload(path)
    if response.status_code != 422:
        assert [p["width"] for p in response.json()["pages"]] == [10]


def test_a_damaged_page_does_not_stop_the_comic_from_opening(client, upload, tmp_path):
    good, bad = tmp_path / "1.png", tmp_path / "2.png"
    draw_page(1, width=100, height=150).save(good)
    bad.write_bytes(b"broken")
    comic = upload(archive(tmp_path / "bad-page.cbz", good, bad)).json()
    assert [page["damaged"] for page in comic["pages"]] == [False, True]
    response = client.post(f"/api/comics/{comic['id']}/pages/2/preview", json={})
    assert response.status_code == 422


def test_refuses_unknown_settings_and_devices(client, comic):
    url = f"/api/comics/{comic['id']}/pages/1/preview"
    assert client.post(url, json={"crop": "sideways"}).status_code == 422
    assert client.post(url, json={"output": "/etc"}).status_code == 422
    assert client.post(url, json={"device": "KoNope"}).status_code == 422


def test_unknown_ids_are_not_found(client):
    assert client.get("/api/comics/0123456789abcdef").status_code == 404
    assert client.get("/api/comics/..").status_code != 500
    assert client.get("/api/comics/not-an-id").status_code == 404
    assert client.get("/api/comics/0123456789abcdef/previews/%2e%2e/0").status_code == 404


def test_prune_keeps_the_most_recent_folders(tmp_path):
    import os

    for age, name in enumerate(["new", "middle", "old", ".new-unfinished"]):
        (tmp_path / name).mkdir()
        os.utime(tmp_path / name, (1000 - age, 1000 - age))
    _prune(tmp_path, 2)
    assert sorted(p.name for p in tmp_path.iterdir()) == [".new-unfinished", "middle", "new"]


def test_health(client):
    assert client.get("/api/health").json() == {"status": "ok"}


def test_opens_both_kinds_of_pdf(upload, scanned_pdf, drawn_pdf):
    scan, drawn = upload(scanned_pdf).json(), upload(drawn_pdf).json()
    assert (scan["rendered"], len(scan["pages"])) == (False, 4)
    assert (scan["pages"][0]["width"], scan["pages"][2]["width"]) == (1400, 2800)
    assert (drawn["rendered"], len(drawn["pages"])) == (True, 7)


def test_the_crop_of_a_drawn_pdf_fits_the_page_that_is_shown(client, upload, drawn_pdf):
    """KCC draws the page smaller for these settings than for the page that was opened."""
    comic = upload(drawn_pdf).json()
    page = comic["pages"][1]
    url = f"/api/comics/{comic['id']}/pages/2/preview"
    crops = [
        client.post(url, json={"device": device, "crop": "margins"}).json()["crop"]
        for device in ("KoLC", "KoC")
    ]
    for crop in crops:
        # The panel starts at 60 of 420 points from the left, and 80 of 595 from the top.
        assert crop["left"] / page["width"] < 60 / 420 + 0.01
        assert crop["right"] / page["width"] > 300 / 420 - 0.01
    assert abs(crops[0]["right"] - crops[1]["right"]) < page["width"] * 0.02


def test_pdfs_that_cannot_be_read_are_explained(upload, drawn_pdf, tmp_path):
    with pymupdf.open(drawn_pdf) as document:
        document.save(
            tmp_path / "locked.pdf", encryption=pymupdf.PDF_ENCRYPT_AES_256, user_pw="secret"
        )
    (tmp_path / "broken.pdf").write_bytes(b"%PDF-1.7\n" + b"nothing" * 50)
    (tmp_path / "page.pdf").write_bytes(b"<html>")
    for name, code, message in (
        ("locked.pdf", 422, "needs a password"),
        ("broken.pdf", 422, "damaged"),
        ("page.pdf", 415, "not a PDF file"),
    ):
        response = upload(tmp_path / name)
        assert (response.status_code, message in response.json()["detail"]) == (code, True), name
