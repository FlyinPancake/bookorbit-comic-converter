"""The previews must have the same bytes as the pages of a full KCC conversion."""

import os
import subprocess
import sys
import zipfile
from pathlib import Path

import pytest

from comic_converter.settings import ConversionSettings

SETTINGS = {
    "defaults": {},
    "manga, both": {"spreads": "both", "right_to_left": True, "crop": "margins"},
    "rotate, grey": {"spreads": "rotate", "colour": False, "crop": "off", "gamma": 1.8},
    "everything": {
        "device": "KoS",
        "crop_strength": 2.0,
        "reduce_rainbow": True,
        "contrast": "all",
        "size": "enlarge",
        "background": "black",
        "jpeg_quality": 70,
    },
    "stretched": {"size": "stretch", "contrast": "off", "background": "white"},
}


def convert(source: Path, settings: ConversionSettings, folder: Path) -> list[bytes]:
    out, temp = folder / "out", folder / "temp"
    out.mkdir()
    # KCC starts by deleting every KCC-* folder in the temp folder, including those of a conversion
    # that is still running. So each one needs a temp folder of its own.
    temp.mkdir()
    kcc = Path(sys.executable).with_name("kcc-c2e")
    command = [str(kcc), *settings.kcc_args(), "--output", str(out), str(source)]
    env = os.environ | {"TMPDIR": str(temp)}
    subprocess.run(command, check=True, capture_output=True, env=env)
    [book] = out.iterdir()
    with zipfile.ZipFile(book) as archive:
        names = sorted(n for n in archive.namelist() if "/Images/kcc-" in n)
        return [archive.read(name) for name in names]


@pytest.mark.parametrize("values", SETTINGS.values(), ids=SETTINGS.keys())
@pytest.mark.parametrize("kind", ["cbz", "cbr", "scanned_pdf", "drawn_pdf"])
def test_previews_match_a_full_conversion(kind, values, client, upload, request, tmp_path):
    source = request.getfixturevalue(kind)
    expected = convert(source, ConversionSettings(**values), tmp_path)

    comic = upload(source).json()
    previewed = []
    for number in range(1, len(comic["pages"]) + 1):
        url = f"/api/comics/{comic['id']}"
        response = client.post(f"{url}/pages/{number}/preview", json=values)
        assert response.status_code == 200, response.text
        preview = response.json()
        for index in range(len(preview["outputs"])):
            previewed.append(client.get(f"{url}/previews/{preview['key']}/{index}").content)

    assert len(previewed) == len(expected)
    differing = [i for i, (a, b) in enumerate(zip(previewed, expected, strict=True)) if a != b]
    assert differing == []
