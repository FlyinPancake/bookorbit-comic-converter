import { type CSSProperties, useLayoutEffect, useRef, useState } from "react";
import {
  type Comic,
  type Device,
  originalUrl,
  type Output,
  outputUrl,
  type Preview,
} from "./api";
import { Dialog } from "./Dialog";
import { Frame, measure } from "./Frame";
import { Problem } from "./icons";

/*
  Everything is drawn in units of the screen's height, so the original, which is as tall as the
  screen, and each device stay in proportion.
*/
const CAPTION = 60;
const GAP = 28;
const SMALLEST = 200;
// Below this width the page scrolls, so the stage's height does not limit anything. See style.css.
const NARROW = "(max-width: 800px)";
// Every Kobo is larger than a phone, so there is no real size there. See style.css.
const PHONE = "(max-width: 600px)";

interface Zoomed {
  url: string;
  label: string;
  /** Shows it as a screen without colours does. */
  grey?: boolean;
}

export function Stage({
  comic,
  page,
  device,
  preview,
  error,
  busy,
  rightToLeft,
  pixelsPerMm,
}: {
  comic: Comic;
  page: number;
  device: Device;
  preview?: Preview;
  error?: string;
  busy: boolean;
  rightToLeft: boolean;
  /** Draws the Kobo at its real size instead of making it fit. */
  pixelsPerMm?: number;
}) {
  const stage = useRef<HTMLElement>(null);
  const [area, setArea] = useState({ width: 900, height: 600 });
  const [zoomed, setZoomed] = useState<Zoomed>();

  useLayoutEffect(() => {
    const element = stage.current!;
    const observer = new ResizeObserver(() => {
      const style = getComputedStyle(element);
      setArea({
        width: element.clientWidth - 2 * parseFloat(style.paddingLeft),
        height: matchMedia(NARROW).matches
          ? Infinity
          : element.clientHeight - 2 * parseFloat(style.paddingTop),
      });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const source = comic.pages[page - 1]!;
  const measured = measure(device);
  const { look, bottom } = measured;
  const [deviceWidth, deviceHeight] = look.body.map((length) => length / look.screen) as [
    number,
    number,
  ];
  const originalWidth = source.damaged ? 0.65 : source.width / source.height;
  const devices = preview?.outputs.length ?? 1;
  const real = pixelsPerMm !== undefined && !matchMedia(PHONE).matches;
  const { size, stacked } = real
    ? place(area, originalWidth, deviceWidth, devices, look.screen * pixelsPerMm)
    : fit(area, originalWidth, deviceWidth, deviceHeight, devices);
  const scale = size / look.screen;

  const crop = preview?.crop;
  const cut = preview && new Intl.ListFormat("en").format(preview.cut);
  const original = originalUrl(comic.id, page);

  return (
    <main
      ref={stage}
      className="stage"
      style={{ "--size": `${size}px`, "--gap": `${GAP}px` } as CSSProperties}
      data-real={real || undefined}
      aria-busy={busy}
    >
      <div className={stacked ? "sheets stacked" : "sheets"}>
        <figure
          style={{
            width: originalWidth * size,
            // In a row, the device's frame would put the two captions at different heights.
            paddingBlock: stacked ? undefined : `${look.top * scale}px 0`,
          }}
        >
          <div
            className="original"
            style={{ height: size, marginBottom: stacked ? undefined : bottom * scale }}
          >
            {source.damaged ? (
              <p className="problem">This page is damaged, so KCC cannot convert the comic.</p>
            ) : (
              <button
                type="button"
                className="enlarge"
                aria-label={`Enlarge original page ${page}`}
                onClick={() => setZoomed({ url: original, label: `Original page ${page}` })}
              >
                <img key={original} src={original} alt={`Original page ${page}`} />
                {crop && (
                  <span
                    className="crop"
                    style={{
                      left: `${(crop.left / source.width) * 100}%`,
                      top: `${(crop.top / source.height) * 100}%`,
                      width: `${((crop.right - crop.left) / source.width) * 100}%`,
                      height: `${((crop.bottom - crop.top) / source.height) * 100}%`,
                    }}
                  />
                )}
              </button>
            )}
          </div>
          <figcaption>
            <strong>Original page {page}</strong>
            <span>
              {source.damaged
                ? "Cannot be read"
                : `${source.width} × ${source.height}${crop && !cut ? ", shaded area is cropped" : ""}`}
            </span>
            {cut && (
              <span className="cut">
                <Problem />
                Crop may cut something off at the {cut}
              </span>
            )}
          </figcaption>
        </figure>

        <div className="devices">
          {(preview?.outputs ?? [undefined]).map((output, index) => {
            const url = preview && output && outputUrl(comic.id, preview, index);
            const label = output ? partLabel(output, rightToLeft) : "On your Kobo";
            return (
              <figure key={index} style={{ width: deviceWidth * size }}>
                <Frame measured={measured} scale={scale}>
                  <div
                    className="screen"
                    data-stale={busy || undefined}
                    data-black={output?.black_background || undefined}
                    data-grey={!look.colour || undefined}
                  >
                    {output && url && (
                      <button
                        type="button"
                        className="enlarge"
                        aria-label={`Enlarge converted page: ${label}`}
                        onClick={() => setZoomed({ url, label, grey: !look.colour })}
                      >
                        <img src={url} alt={`Converted page ${page}, ${label}`} />
                      </button>
                    )}
                    {error && !source.damaged && <p className="problem">{error}</p>}
                  </div>
                </Frame>
                <figcaption>
                  <strong>{real ? `${label}, real size` : label}</strong>
                  <span>{output ? describe(output, device) : busy ? "Converting…" : ""}</span>
                </figcaption>
              </figure>
            );
          })}
        </div>
      </div>
      {zoomed && <Zoom {...zoomed} onClose={() => setZoomed(undefined)} />}
    </main>
  );
}

/** Finds the largest screen height at which everything fits, in one row or with the original on top. */
function fit(
  area: { width: number; height: number },
  original: number,
  device: number,
  deviceHeight: number,
  devices: number,
) {
  const alone = area.width / Math.max(original, device);
  if (area.height === Infinity) return { size: Math.floor(Math.min(alone, 520)), stacked: true };
  const row = Math.min(
    (area.width - GAP * devices) / (original + device * devices),
    (area.height - CAPTION) / deviceHeight,
  );
  const stack = Math.min(
    (area.width - GAP * (devices - 1)) / Math.max(original, device * devices),
    (area.height - 2 * CAPTION - GAP) / (1 + deviceHeight),
  );
  const best = Math.max(row, stack);
  if (best >= SMALLEST) return { size: Math.floor(best), stacked: stack > row };
  // Too small to judge, so let the stage scroll down instead.
  return { size: Math.floor(Math.min(alone, SMALLEST)), stacked: true };
}

/** At a given size, everything goes in one row if there is room, and scrolls if there is not. */
function place(
  area: { width: number },
  original: number,
  device: number,
  devices: number,
  size: number,
) {
  return { size, stacked: (original + device * devices) * size + GAP * devices > area.width };
}

function partLabel(output: Output, rightToLeft: boolean) {
  switch (output.part) {
    case "whole":
      return "On your Kobo";
    case "first_half":
      return rightToLeft ? "First, the right half" : "First, the left half";
    case "second_half":
      return rightToLeft ? "Then the left half" : "Then the right half";
    case "rotated":
      return "Rotated, turn your Kobo";
  }
}

function describe(output: Output, device: Device) {
  const scale = Math.min(device.width / output.width, device.height / output.height);
  const filled = (output.width * output.height * scale ** 2) / (device.width * device.height);
  const colour = output.colour ? "colour" : "greyscale";
  const size = `${output.width} × ${output.height}, ${colour}, ${Math.round(output.bytes / 1024)} KB`;
  return `Fills ${Math.round(filled * 100)}% of the screen\n${size}`;
}

function Zoom({ url, label, grey, onClose }: Zoomed & { onClose: () => void }) {
  const [width, setWidth] = useState<number>();
  return (
    <Dialog
      title={label}
      detail="One image pixel per screen pixel"
      className="zoom"
      onClose={onClose}
    >
      <div tabIndex={0} data-grey={grey || undefined}>
        <img
          src={url}
          alt={label}
          style={{ width }}
          onLoad={(event) => setWidth(event.currentTarget.naturalWidth / devicePixelRatio)}
        />
      </div>
    </Dialog>
  );
}
