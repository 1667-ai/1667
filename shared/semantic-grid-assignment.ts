/** Minimum-cost assignment of `rowCount` rows to `columnCount` >= rowCount
 *  columns (shortest augmenting paths, O(rows^2 * columns)). `cost` is
 *  row-major, rowCount * columnCount. Returns the column of each row. */
export class GridAssignmentSolver {
  private readonly u: Float64Array;
  private readonly v: Float64Array;
  private readonly p: Int32Array;
  private readonly way: Int32Array;
  private readonly minv: Float64Array;
  private readonly used: Uint8Array;

  constructor(maxSize: number) {
    this.u = new Float64Array(maxSize + 1);
    this.v = new Float64Array(maxSize + 1);
    this.p = new Int32Array(maxSize + 1);
    this.way = new Int32Array(maxSize + 1);
    this.minv = new Float64Array(maxSize + 1);
    this.used = new Uint8Array(maxSize + 1);
  }

  solve(cost: Float64Array, rowCount: number, columnCount: number, result: Int32Array): void {
    const { u, v, p, way, minv, used } = this;
    u.fill(0, 0, rowCount + 1);
    v.fill(0, 0, columnCount + 1);
    p.fill(0, 0, columnCount + 1);
    for (let row = 1; row <= rowCount; row += 1) {
      p[0] = row;
      let column0 = 0;
      minv.fill(Infinity, 0, columnCount + 1);
      used.fill(0, 0, columnCount + 1);
      do {
        used[column0] = 1;
        const row0 = p[column0]!;
        let delta = Infinity;
        let column1 = 0;
        const base = (row0 - 1) * columnCount - 1;
        const rowPotential = u[row0]!;
        for (let column = 1; column <= columnCount; column += 1) {
          if (used[column] === 1) continue;
          const reduced = cost[base + column]! - rowPotential - v[column]!;
          if (reduced < minv[column]!) { minv[column] = reduced; way[column] = column0; }
          if (minv[column]! < delta) { delta = minv[column]!; column1 = column; }
        }
        // A cost that is not finite would never end the search: give up and keep the identity.
        if (!Number.isFinite(delta)) { for (let r = 0; r < rowCount; r += 1) result[r] = r; return; }
        for (let column = 0; column <= columnCount; column += 1) {
          if (used[column] === 1) { u[p[column]!]! += delta; v[column]! -= delta; } else minv[column]! -= delta;
        }
        column0 = column1;
      } while (p[column0] !== 0);
      do {
        const column1 = way[column0]!;
        p[column0] = p[column1]!;
        column0 = column1;
      } while (column0 !== 0);
    }
    for (let column = 1; column <= columnCount; column += 1) if (p[column]! > 0) result[p[column]! - 1] = column - 1;
  }
}
