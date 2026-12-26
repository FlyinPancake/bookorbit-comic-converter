import type { CSSProperties, ReactNode } from "react";
import type { Device } from "./api";

/*
  What each Kobo looks like from the front, in millimetres. docs/devices.md says where the numbers
  come from. The right and bottom edges follow from the body, the screen and the other two edges.
*/
interface Look {
  body: [width: number, height: number];
  /** Height of the part of the screen that shows the page. */
  screen: number;
  left: number;
  top: number;
  /** Radius of the corners on the left and on the right. */
  corners: [left: number, right: number];
  /** On a flat front the glass covers everything. Otherwise the edge stands above the screen. */
  flat?: boolean;
  shell: "black" | "navy" | "charcoal";
  logo: "below" | "corner" | "above" | "side";
  /** Pressed into the plastic instead of printed. */
  pressed?: boolean;
  /** The older logo, underlined with an open book. */
  underlined?: boolean;
  /** Page buttons on the wide edge. `inset` is from the right edge to the middle of a button. */
  buttons?: { inset: number; width: number; height: number; centres: number[]; rocker?: boolean };
  /** Width of a separate grip along the right edge. */
  grip?: number;
  home?: boolean;
  /** Whether the screen shows colours. */
  colour?: boolean;
}

const CLARA: Look = {
  body: [112, 160],
  screen: 122.6,
  left: 10.6,
  top: 11.5,
  corners: [8, 8],
  shell: "black",
  logo: "below",
};
const LIBRA: Look = {
  body: [144.6, 161],
  screen: 142.2,
  left: 8.8,
  top: 9.4,
  corners: [5, 9],
  shell: "navy",
  logo: "side",
  buttons: { inset: 7.8, width: 4.7, height: 19.4, centres: [62.5, 98.5] },
};

const LOOKS: Record<string, Look> = {
  // KCC has one profile for the Mini and the Touch. This is the Touch.
  KoMT: {
    body: [114, 165],
    screen: 122,
    left: 11.3,
    top: 13.1,
    corners: [8, 8],
    shell: "black",
    logo: "above",
    underlined: true,
    home: true,
  },
  KoG: {
    body: [114, 157],
    screen: 122,
    left: 11.3,
    top: 10.7,
    corners: [8, 8],
    shell: "black",
    logo: "below",
    underlined: true,
  },
  KoGHD: {
    body: [114, 157],
    screen: 122.6,
    left: 11.6,
    top: 11.7,
    corners: [9, 9],
    shell: "charcoal",
    logo: "below",
    pressed: true,
    underlined: true,
  },
  KoA: {
    body: [114, 150],
    screen: 122.7,
    left: 11.6,
    top: 10.8,
    corners: [3, 3],
    flat: true,
    shell: "black",
    logo: "corner",
  },
  KoAHD: {
    body: [128.3, 175.7],
    screen: 138,
    left: 12.4,
    top: 14.5,
    corners: [5, 5],
    shell: "black",
    logo: "below",
    pressed: true,
  },
  KoAH2O: {
    body: [129, 179],
    screen: 137,
    left: 12.8,
    top: 16.2,
    corners: [5, 5],
    shell: "charcoal",
    logo: "below",
    pressed: true,
  },
  KoAO: {
    body: [138.5, 195.1],
    screen: 158.5,
    left: 9.8,
    top: 16.2,
    corners: [3, 3],
    flat: true,
    shell: "black",
    logo: "corner",
    pressed: true,
  },
  KoN: {
    body: [112.4, 159.3],
    screen: 122.7,
    left: 10.8,
    top: 13.7,
    corners: [7, 7],
    shell: "navy",
    logo: "below",
  },
  // The Clara HD, 2E and BW differ by 2 mm at most. This is the BW.
  KoC: CLARA,
  KoCC: { ...CLARA, colour: true },
  // The Libra H2O and the Libra 2 share a profile. This is the Libra 2, which has the same front.
  KoL: { ...LIBRA, body: [144.6, 161.6], left: 9.7 },
  KoLC: { ...LIBRA, colour: true },
  KoF: {
    body: [160, 177.7],
    screen: 162.6,
    left: 7.6,
    top: 7.4,
    corners: [5, 8],
    flat: true,
    shell: "charcoal",
    logo: "side",
    buttons: { inset: 9.8, width: 4.2, height: 69, centres: [88.8], rocker: true },
    grip: 24,
  },
  KoS: {
    body: [160.5, 181.4],
    screen: 162.6,
    left: 9.5,
    top: 9.4,
    corners: [4, 9],
    flat: true,
    shell: "navy",
    logo: "side",
    buttons: { inset: 7.7, width: 3.1, height: 22, centres: [65.8, 116] },
  },
  KoE: {
    body: [193, 227.5],
    screen: 209.5,
    left: 9,
    top: 9,
    corners: [3.5, 3.5],
    flat: true,
    shell: "black",
    logo: "side",
  },
};

export interface Measured {
  look: Look;
  screenWidth: number;
  right: number;
  bottom: number;
}

/** A device that a later KCC adds gets the frame of a Clara around its own screen. */
export function measure(device: Device): Measured {
  const ratio = device.width / device.height;
  const known = LOOKS[device.id];
  const look: Look = known ?? {
    ...CLARA,
    // Not known, so show what is in the file.
    colour: true,
    body: [CLARA.screen * ratio + 2 * CLARA.left, CLARA.body[1]],
  };
  const screenWidth = look.screen * ratio;
  return {
    look,
    screenWidth,
    right: look.body[0] - look.left - screenWidth,
    bottom: look.body[1] - look.top - look.screen,
  };
}

const LOGO = 17.4;
/** How far the edge around the screen slopes down to it. */
const SLOPE = 1.6;

/** Draws the Kobo around its screen. `scale` is in pixels per millimetre. */
export function Frame({
  measured,
  scale,
  children,
}: {
  measured: Measured;
  scale: number;
  children: ReactNode;
}) {
  const { look, screenWidth, right, bottom } = measured;
  const [width, height] = look.body;
  const [left, wide] = look.corners.map((radius) => `${radius * scale}px`);
  const edges = [look.top, right, bottom, look.left].map((edge) => `${edge * scale}px`);
  return (
    <div
      className="device"
      data-shell={look.shell}
      data-flat={look.flat}
      style={
        {
          height: height * scale,
          padding: edges.join(" "),
          borderRadius: `${left} ${wide} ${wide} ${left}`,
        } as CSSProperties
      }
    >
      <svg viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
        {look.grip && (
          <path
            className="grip"
            d={`M${width - look.grip} 0h${look.grip - look.corners[1]}a${look.corners[1]} ${look.corners[1]} 0 0 1 ${look.corners[1]} ${look.corners[1]}v${height - 2 * look.corners[1]}a${look.corners[1]} ${look.corners[1]} 0 0 1 ${-look.corners[1]} ${look.corners[1]}h${look.corners[1] - look.grip}z`}
          />
        )}
        {!look.flat && (
          <Slope x={look.left} y={look.top} width={screenWidth} height={look.screen} />
        )}
        {look.buttons && <Buttons {...look.buttons} x={width - look.buttons.inset} />}
        {look.home && (
          <rect
            className="home"
            x={width / 2 - 8.6}
            y={height - 13.6}
            width={17.2}
            height={3.2}
            rx={1}
          />
        )}
        <Logo measured={measured} />
      </svg>
      {children}
    </div>
  );
}

/** Light comes from the top left, so the slopes at the top and left are in the shade. */
function Slope(screen: { x: number; y: number; width: number; height: number }) {
  const [x0, y0] = [screen.x, screen.y];
  const [x1, y1] = [x0 + screen.width, y0 + screen.height];
  const [a, b, c, d] = [x0 - SLOPE, y0 - SLOPE, x1 + SLOPE, y1 + SLOPE];
  return (
    <g className="slope">
      <path data-side="top" d={`M${a} ${b}H${c}L${x1} ${y0}H${x0}z`} />
      <path data-side="left" d={`M${a} ${b}V${d}L${x0} ${y1}V${y0}z`} />
      <path data-side="right" d={`M${c} ${b}V${d}L${x1} ${y1}V${y0}z`} />
      <path data-side="bottom" d={`M${a} ${d}H${c}L${x1} ${y1}H${x0}z`} />
    </g>
  );
}

function Buttons({ x, width, height, centres, rocker }: NonNullable<Look["buttons"]> & { x: number }) {
  return centres.map((y) => (
    <g key={y} className="page-button">
      <rect
        x={x - width / 2}
        y={y - height / 2}
        width={width}
        height={height}
        rx={width / 2}
      />
      {/* The rocker sinks in the middle, between the two ends that you press. */}
      {rocker && (
        <path
          d={`M${x - width / 2} ${y - 11.5}h${width}M${x - width / 2} ${y + 11.5}h${width}`}
        />
      )}
    </g>
  ));
}

function Logo({ measured }: { measured: Measured }) {
  const { look, right, bottom } = measured;
  const [width, height] = look.body;
  const places = {
    below: `translate(${width / 2} ${height - bottom / 2})`,
    corner: `translate(${look.left + LOGO / 2} ${height - bottom / 2})`,
    above: `translate(${width / 2} ${look.top / 2}) scale(0.72)`,
    side: `translate(${width - Math.min(right / 2, 15.4)} ${height * 0.875}) rotate(-90)`,
  };
  return (
    <g className="logo" data-pressed={look.pressed} transform={places[look.logo]}>
      <text y={2.4} textAnchor="middle" textLength={LOGO} lengthAdjust="spacingAndGlyphs">
        kobo
      </text>
      {look.underlined && <path d="M-8 4.6h5.4q1.7 0 2.6 1.3q0.9-1.3 2.6-1.3h5.4" />}
    </g>
  );
}
