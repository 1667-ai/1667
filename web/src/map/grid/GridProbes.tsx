import { forwardRef } from "react";
import { GROUP_COLOR_COUNT } from "./grid-colors.js";

/** Hidden elements whose computed `color` is each group color and the accent:
 * what `useGridPalette` reads for the canvas. */
export const GridProbes = forwardRef<HTMLDivElement>(function GridProbes(_props, ref) {
  return (
    <div ref={ref} className="grid-probes" aria-hidden="true">
      {Array.from({ length: GROUP_COLOR_COUNT }, (_, index) => <span key={index} className={`grid-probe grid-g${index}`} />)}
      <span className="grid-probe grid-probe-accent" />
    </div>
  );
});
