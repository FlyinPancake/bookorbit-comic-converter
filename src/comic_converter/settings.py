"""Conversion settings, and how they translate to KCC's command line."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class ConversionSettings(BaseModel):
    model_config = ConfigDict(extra="forbid")

    device: str = Field("KoLC", pattern=r"^Ko[A-Z0-9a-z]+$")
    right_to_left: bool = False
    spreads: Literal["split", "rotate", "both"] = "split"
    crop: Literal["off", "margins", "margins_and_numbers"] = "margins_and_numbers"
    crop_strength: float = Field(1.0, ge=0, le=3)
    colour: bool = True
    reduce_rainbow: bool = False
    gamma: float = Field(1.0, ge=0.1, le=3)
    contrast: Literal["off", "greyscale", "all"] = "greyscale"
    size: Literal["shrink", "enlarge", "stretch"] = "shrink"
    background: Literal["auto", "white", "black"] = "auto"
    jpeg_quality: int = Field(85, ge=40, le=95)

    def kcc_args(self) -> list[str]:
        """The `kcc-c2e` arguments. A preview and a full conversion must both use these."""
        args = ["--profile", self.device, "--format", "EPUB"]
        args += ["--splitter", str(("split", "rotate", "both").index(self.spreads))]
        args += ["--cropping", str(("off", "margins", "margins_and_numbers").index(self.crop))]
        args += ["--croppingpower", str(self.crop_strength)]
        args += ["--gamma", str(self.gamma)]
        args += ["--jpeg-quality", str(self.jpeg_quality)]
        if self.right_to_left:
            args.append("--manga-style")
        if self.colour:
            args.append("--forcecolor")
        if self.reduce_rainbow:
            args.append("--eraserainbow")
        if self.contrast == "off":
            args.append("--noautocontrast")
        elif self.contrast == "all":
            args.append("--colorautocontrast")
        if self.size == "enlarge":
            args.append("--upscale")
        elif self.size == "stretch":
            args.append("--stretch")
        if self.background != "auto":
            args.append(f"--{self.background}borders")
        return args
