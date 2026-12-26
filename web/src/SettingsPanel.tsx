import { type ReactNode, useId } from "react";
import type { Device, Settings } from "./api";
import type { SettingsState } from "./useSettings";

type Change = (change: Partial<Settings>) => void;

export function SettingsPanel({
  settings,
  defaults,
  devices,
  rotatedAnyway,
  series,
  onChange,
  children,
}: {
  settings: Settings;
  defaults: Settings;
  devices: Device[];
  rotatedAnyway: boolean;
  series: SettingsState["series"];
  onChange: Change;
  children: ReactNode;
}) {
  const changed = (Object.keys(defaults) as (keyof Settings)[]).some(
    (key) => settings[key] !== defaults[key],
  );
  return (
    <aside className="settings" aria-label="Conversion settings">
      <div className="controls">
      {series && (
        <Choice
          label="Save these settings for"
          value={series.scope}
          options={{ series: "Whole series", book: "Only this comic" }}
          onChange={series.setScope}
          hint={series.name}
        />
      )}
      <Choice
        label="Reading direction"
        value={settings.right_to_left ? "rtl" : "ltr"}
        options={{ ltr: "Left to right", rtl: "Right to left" }}
        onChange={(value) => onChange({ right_to_left: value === "rtl" })}
      />
      <Choice
        label="Double-page spreads"
        value={settings.spreads}
        options={{ split: "Split", rotate: "Rotate", both: "Both" }}
        onChange={(spreads) => onChange({ spreads })}
        hint={rotatedAnyway && "This page is too wide to split, so KCC rotates it."}
      />
      <Choice
        label="Crop"
        value={settings.crop}
        options={{
          off: "Off",
          margins: "Margins",
          margins_and_numbers: "Margins and numbers",
        }}
        onChange={(crop) => onChange({ crop })}
        hint="KCC removes at most a tenth of the page from each side."
      />
      <Slider
        label="Crop strength"
        value={settings.crop_strength}
        min={0}
        max={3}
        step={0.1}
        disabled={settings.crop === "off"}
        onChange={(crop_strength) => onChange({ crop_strength })}
        hint="Raise it if dirty or grey margins stay on the page."
      />
      <Choice
        label="Colour"
        value={settings.colour ? "colour" : "grey"}
        options={{ colour: "Keep colour", grey: "Greyscale" }}
        onChange={(value) => onChange({ colour: value === "colour" })}
      />
      <label className="check">
        <input
          type="checkbox"
          checked={settings.reduce_rainbow}
          onChange={(event) => onChange({ reduce_rainbow: event.target.checked })}
        />
        <span>
          Reduce rainbow patterns
          <small>Softens fine dots that show false colours on colour e-ink.</small>
        </span>
      </label>
      <Slider
        label="Gamma"
        value={settings.gamma}
        min={0.4}
        max={2.4}
        step={0.1}
        onChange={(gamma) => onChange({ gamma })}
        hint="Higher is darker."
      />

      <details>
        <summary>More settings</summary>
        <Choice
          label="Small pages"
          value={settings.size}
          options={{ shrink: "Keep size", enlarge: "Enlarge", stretch: "Stretch" }}
          onChange={(size) => onChange({ size })}
          hint="Stretch also distorts large pages to fill the screen."
        />
        <Choice
          label="Contrast boost"
          value={settings.contrast}
          options={{ off: "Off", greyscale: "Greyscale pages", all: "All pages" }}
          onChange={(contrast) => onChange({ contrast })}
        />
        <Choice
          label="Page background"
          value={settings.background}
          options={{ auto: "Automatic", white: "White", black: "Black" }}
          onChange={(background) => onChange({ background })}
        />
        <Slider
          label="JPEG quality"
          value={settings.jpeg_quality}
          min={40}
          max={95}
          step={5}
          onChange={(jpeg_quality) => onChange({ jpeg_quality })}
        />
        <label className="field">
          <span>Device</span>
          <select
            value={settings.device}
            onChange={(event) => onChange({ device: event.target.value })}
          >
            {devices.map((device) => (
              <option key={device.id} value={device.id}>
                {device.name}
              </option>
            ))}
          </select>
        </label>
      </details>

      <button type="button" disabled={!changed} onClick={() => onChange(defaults)}>
        Reset settings
      </button>
      </div>
      {children}
    </aside>
  );
}

function Choice<T extends string>({
  label,
  value,
  options,
  hint,
  onChange,
}: {
  label: string;
  value: T;
  options: Record<T, string>;
  hint?: ReactNode;
  onChange: (value: T) => void;
}) {
  const name = useId();
  return (
    <fieldset>
      <legend>{label}</legend>
      <div className="choices">
        {(Object.entries(options) as [T, string][]).map(([key, text]) => (
          <label key={key}>
            <input
              type="radio"
              name={name}
              checked={key === value}
              onChange={() => onChange(key)}
            />
            <span>{text}</span>
          </label>
        ))}
      </div>
      {hint && <small>{hint}</small>}
    </fieldset>
  );
}

function Slider({
  label,
  hint,
  value,
  onChange,
  ...range
}: {
  label: string;
  hint?: string;
  value: number;
  min: number;
  max: number;
  step: number;
  disabled?: boolean;
  onChange: (value: number) => void;
}) {
  return (
    <label className="field">
      <span>
        {label} <output>{range.step < 1 ? value.toFixed(1) : value}</output>
      </span>
      <input
        type="range"
        value={value}
        onChange={(event) => onChange(event.target.valueAsNumber)}
        {...range}
      />
      {hint && <small>{hint}</small>}
    </label>
  );
}
