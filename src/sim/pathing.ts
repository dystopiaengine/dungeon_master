// Grid pathfinding: 4-directional Dijkstra with per-tile costs.
export interface DistMap {
  dist: Float64Array;
  prev: Int32Array;
  start: number;
}

const DX = [1, -1, 0, 0];
const DY = [0, 0, 1, -1];

/**
 * Dijkstra from `start`. `stepCost(i)` returns the cost to enter tile i, or Infinity if impassable.
 * Stops early once `maxDist` is exceeded.
 */
export function dijkstra(
  width: number,
  height: number,
  start: number,
  stepCost: (i: number) => number,
  maxDist = Infinity,
): DistMap {
  const n = width * height;
  const dist = new Float64Array(n).fill(Infinity);
  const prev = new Int32Array(n).fill(-1);
  dist[start] = 0;
  const heap = new MinHeap();
  heap.push(start, 0);
  while (heap.size > 0) {
    const [cur, d] = heap.pop();
    if (d > dist[cur]) continue;
    if (d > maxDist) break;
    const cx = cur % width;
    const cy = (cur - cx) / width;
    for (let k = 0; k < 4; k++) {
      const nx = cx + DX[k];
      const ny = cy + DY[k];
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const ni = ny * width + nx;
      const c = stepCost(ni);
      if (!isFinite(c)) continue;
      const nd = d + c;
      if (nd < dist[ni]) {
        dist[ni] = nd;
        prev[ni] = cur;
        heap.push(ni, nd);
      }
    }
  }
  return { dist, prev, start };
}

/** Path from the map's start to `target`, excluding the start tile. Null if unreachable. */
export function pathTo(map: DistMap, target: number): number[] | null {
  if (!isFinite(map.dist[target])) return null;
  const path: number[] = [];
  let cur = target;
  while (cur !== map.start) {
    path.push(cur);
    cur = map.prev[cur];
    if (cur < 0) return null;
  }
  return path.reverse();
}

class MinHeap {
  private items: number[] = [];
  private keys: number[] = [];
  get size(): number {
    return this.items.length;
  }
  push(item: number, key: number): void {
    this.items.push(item);
    this.keys.push(key);
    let i = this.items.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.keys[p] <= this.keys[i]) break;
      this.swap(i, p);
      i = p;
    }
  }
  pop(): [number, number] {
    const top: [number, number] = [this.items[0], this.keys[0]];
    const lastItem = this.items.pop()!;
    const lastKey = this.keys.pop()!;
    if (this.items.length > 0) {
      this.items[0] = lastItem;
      this.keys[0] = lastKey;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < this.items.length && this.keys[l] < this.keys[m]) m = l;
        if (r < this.items.length && this.keys[r] < this.keys[m]) m = r;
        if (m === i) break;
        this.swap(i, m);
        i = m;
      }
    }
    return top;
  }
  private swap(a: number, b: number): void {
    [this.items[a], this.items[b]] = [this.items[b], this.items[a]];
    [this.keys[a], this.keys[b]] = [this.keys[b], this.keys[a]];
  }
}

/** Bresenham line of sight: true if every tile strictly between a and b is see-through. */
export function lineOfSight(
  width: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  seeThrough: (i: number) => boolean,
): boolean {
  let x = ax;
  let y = ay;
  const dx = Math.abs(bx - ax);
  const dy = -Math.abs(by - ay);
  const sx = ax < bx ? 1 : -1;
  const sy = ay < by ? 1 : -1;
  let err = dx + dy;
  for (;;) {
    if (x === bx && y === by) return true;
    if (!(x === ax && y === ay) && !seeThrough(y * width + x)) return false;
    const e2 = 2 * err;
    if (e2 >= dy) {
      err += dy;
      x += sx;
    }
    if (e2 <= dx) {
      err += dx;
      y += sy;
    }
  }
}
