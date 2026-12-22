import { expect, it } from "vite-plus/test";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("./style.css", import.meta.url), "utf8");

// Compare unrounded WCAG relative luminance ratios in both CSS palettes.
function luminance(hex: string) {
  const channels = [0, 2, 4].map((offset) => {
    const value = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

it.each(["light", "dark"])("keeps editor text and controls legible in %s mode", (mode) => {
  const palette = new Map<string, number>();
  for (const [, name, light, dark] of css.matchAll(
    /--([\w-]+): light-dark\(#([\da-f]{6}), #([\da-f]{6})\)/g,
  )) {
    palette.set(name, luminance(mode === "light" ? light : dark));
  }
  function check(foreground: string, background: string, minimum: number) {
    const a = palette.get(foreground)! + 0.05;
    const b = palette.get(background)! + 0.05;
    expect(
      Math.max(a, b) / Math.min(a, b),
      foreground + " on " + background,
    ).toBeGreaterThanOrEqual(minimum);
  }
  for (const surface of [
    "panel",
    "toolbar",
    "viewer",
    "track",
    "field",
    "raised",
    "card",
    "control",
    "hover",
    "selected",
  ]) {
    for (const text of ["text", "strong", "secondary", "dim", "warning", "change"]) {
      check(text, surface, 7);
    }
    check("focus", surface, 3);
    check("border", surface, 3);
  }
  check("error", "error-bg", 7);
  check("timecode", "panel", 7);
  check("accent", "track", 3);
  check("focus", "border", 3);
});
