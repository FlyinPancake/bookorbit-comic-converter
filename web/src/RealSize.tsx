import { type CSSProperties, type ReactNode, useState } from "react";
import { Dialog } from "./Dialog";
import { useStored } from "./storage";

/** Every bank card has this size, in millimetres. */
const CARD = { width: 85.6, height: 53.98 };
/** In CSS pixels per millimetre, from a large television to a small 4K monitor. */
const RANGE = { min: 1.5, max: 7.5, step: 0.01 };
/** What browsers assume. It is wrong on most screens. */
const ASSUMED = 96 / 25.4;

export interface RealSize {
  /** In CSS pixels. Undefined when the Kobo is drawn to fit the page instead. */
  pixelsPerMm?: number;
  turn: (on: boolean) => void;
  adjust: () => void;
  dialog: ReactNode;
}

/**
 * Browsers do not say how large a pixel is, so the user finds out with a bank card. This browser
 * keeps the answer in the pixels of the screen itself, so that it holds at every zoom level.
 */
export function useRealSize(): RealSize {
  const [{ on, density }, store] = useStored("real-size", { on: false, density: 0 });
  const [adjusting, setAdjusting] = useState(false);
  const adjusted = density > 0;
  return {
    pixelsPerMm: on && adjusted ? density / devicePixelRatio : undefined,
    turn: (next) => {
      if (next && !adjusted) setAdjusting(true);
      else store({ on: next, density });
    },
    adjust: () => setAdjusting(true),
    dialog: adjusting && (
      <Adjust
        initial={adjusted ? density / devicePixelRatio : ASSUMED}
        onSave={(pixelsPerMm) => store({ on: true, density: pixelsPerMm * devicePixelRatio })}
        onClose={() => setAdjusting(false)}
      />
    ),
  };
}

function Adjust({
  initial,
  onSave,
  onClose,
}: {
  initial: number;
  onSave: (pixelsPerMm: number) => void;
  onClose: () => void;
}) {
  const { min, max } = RANGE;
  const [scale, setScale] = useState(Math.min(max, Math.max(min, initial)));
  return (
    <Dialog title="Real size" className="jobs real-size" onClose={onClose}>
      <p>
        Hold a bank card against the drawn one, with their top left corners together. Move the slider
        until both are the same size.
      </p>
      <input
        type="range"
        aria-label="Size of the card"
        {...RANGE}
        value={scale}
        style={{ "--filled": (scale - min) / (max - min) } as CSSProperties}
        onChange={(event) => setScale(event.target.valueAsNumber)}
      />
      <div className="card-room">
        <div
          className="card"
          style={{
            width: CARD.width * scale,
            height: CARD.height * scale,
            borderRadius: 3.18 * scale,
          }}
        />
      </div>
      <p className="note">
        The left and right arrow keys move the slider in small steps. This browser remembers the
        size. Press "Adjust" if you change to another monitor.
      </p>
      <div className="actions">
        <button
          type="button"
          className="primary"
          onClick={(event) => {
            onSave(scale);
            event.currentTarget.closest("dialog")!.close();
          }}
        >
          Show real size
        </button>
      </div>
    </Dialog>
  );
}
