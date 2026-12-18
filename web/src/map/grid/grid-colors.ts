import { useEffect, useLayoutEffect, useState, type RefObject } from "react";

/** The group colors are `--grid-g0` to `--grid-g7` in `map-grid.css`. */
export const GROUP_COLOR_COUNT = 8;

/** Group colors and the accent, as resolved CSS colors, for the canvas. */
export interface GridPalette {
  readonly groups: readonly string[];
  readonly accent: string;
}

const FALLBACK: GridPalette = {
  groups: Array.from({ length: GROUP_COLOR_COUNT }, () => "#888888"),
  accent: "#4b45c9"
};

/** Bumps when the theme or palette changes, so the canvas can redraw: the
 * `data-theme` and `data-palette` attributes, and the OS setting. */
export function useThemeVersion(): number {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const bump = (): void => setVersion((value) => value + 1);
    const observer = new MutationObserver(bump);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-palette"] });
    const scheme = matchMedia("(prefers-color-scheme: dark)");
    scheme.addEventListener("change", bump);
    return () => {
      observer.disconnect();
      scheme.removeEventListener("change", bump);
    };
  }, []);
  return version;
}

/** The canvas cannot read `light-dark()` custom properties, so hidden probes
 * (`.grid-probe` with a group class) carry each color and the browser
 * resolves it for the current theme. */
export function useGridPalette(probesRef: RefObject<HTMLElement | null>, version: number): GridPalette {
  const [palette, setPalette] = useState<GridPalette>(FALLBACK);
  useLayoutEffect(() => {
    const probes = probesRef.current;
    if (probes === null) return;
    const colorOf = (selector: string): string | null => {
      const probe = probes.querySelector(selector);
      return probe === null ? null : getComputedStyle(probe).color;
    };
    setPalette({
      groups: Array.from({ length: GROUP_COLOR_COUNT }, (_, index) => colorOf(`.grid-g${index}`) ?? FALLBACK.groups[index]!),
      accent: colorOf(".grid-probe-accent") ?? FALLBACK.accent
    });
  }, [probesRef, version]);
  return palette;
}
