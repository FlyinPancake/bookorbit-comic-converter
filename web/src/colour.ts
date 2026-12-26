import { useEffect } from "react";

const BINS = 24;
/** Text on the colour is always black, so it is never dark. */
const LIGHTNESS = [0.72, 0.92] as const;
const known = new Map<string, Promise<string | undefined>>();

/** Colours the whole page after an image. An image without colour gives the usual yellow. */
export function usePageColour(url: string | undefined) {
  useEffect(() => {
    if (!url) return;
    let current = true;
    if (!known.has(url)) known.set(url, mainColour(url).catch(() => undefined));
    void known.get(url)!.then((colour) => {
      if (!current) return;
      const { style } = document.documentElement;
      if (colour) style.setProperty("--accent", colour);
      else style.removeProperty("--accent");
    });
    return () => {
      current = false;
    };
  }, [url]);
}

/** Finds the strongest hue of an image. Images without much colour have none. */
async function mainColour(url: string) {
  const image = new Image();
  image.src = url;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = 48;
  canvas.height = 72;
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);

  const bins = Array.from({ length: BINS }, () => ({ weight: 0, l: 0, a: 0, b: 0 }));
  for (let i = 0; i < data.length; i += 4) {
    const { l, a, b } = toOklab(data[i]!, data[i + 1]!, data[i + 2]!);
    const chroma = Math.hypot(a, b);
    if (chroma < 0.025 || l < 0.2) continue;
    // A small bright area says more about a cover than a large muddy one.
    const weight = chroma ** 1.8;
    const hue = (Math.atan2(b, a) / (2 * Math.PI) + 1) % 1;
    const bin = bins[Math.floor(hue * BINS)]!;
    bin.weight += weight;
    bin.l += l * weight;
    bin.a += a * weight;
    bin.b += b * weight;
  }
  const best = bins.reduce((left, right) => (right.weight > left.weight ? right : left));
  if (best.weight < 1) return undefined;
  const [l, a, b] = [best.l / best.weight, best.a / best.weight, best.b / best.weight];
  const angle = Math.atan2(b, a);
  const vivid = brightest(angle);
  // Halfway between the cover's own lightness and the one at which this hue is strongest.
  const lightness = (Math.max(LIGHTNESS[0], Math.min(LIGHTNESS[1], l)) + vivid) / 2;
  const hue = (angle * 180) / Math.PI;
  return `oklch(${lightness.toFixed(3)} ${strongest(lightness, angle).toFixed(3)} ${hue.toFixed(1)})`;
}

/** The highest chroma that a screen can show, up to one that is still pleasant to look at. */
function strongest(lightness: number, angle: number) {
  let chroma = 0.19;
  while (chroma > 0.02 && !onScreen(lightness, chroma, angle)) chroma -= 0.005;
  return chroma;
}

function brightest(angle: number) {
  let best: number = LIGHTNESS[0];
  for (let l = best; l <= LIGHTNESS[1]; l += 0.02) {
    if (strongest(l, angle) > strongest(best, angle)) best = l;
  }
  return best;
}

function onScreen(lightness: number, chroma: number, angle: number) {
  const a = chroma * Math.cos(angle);
  const b = chroma * Math.sin(angle);
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ].every((value) => value >= -0.0005 && value <= 1.0005);
}

/** See https://bottosson.github.io/posts/oklab */
function toOklab(red: number, green: number, blue: number) {
  const [r, g, b] = [red, green, blue].map((value) => {
    const part = value / 255;
    return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return {
    l: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  };
}
