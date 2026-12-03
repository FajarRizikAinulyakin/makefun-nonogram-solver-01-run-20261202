// Nonogram solver: exact line solving by dynamic programming, propagation to a
// fixed point, and depth-first search that branches on whole line placements.
// Deterministic, stdlib-only (node:fs, node:path), no network, no clock reads.
// Work is budgeted in line solves, never by wall time, so two runs of the
// program on the same set write byte-identical answers.
//
// A puzzle.txt holds "<width> <height>", then one line of block lengths per row,
// then one per column ("0" for an empty clue). The answer is solution.txt: one
// line per row of '#' (filled) and '.' (empty).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// Total work budget for the whole set, in line solves. Every puzzle draws its
// share from this pool in proportion to its area, and what a puzzle does not
// spend rolls over to the ones after it. Puzzles of 1,500 cells or more get a
// floor of 300,000: the medium ones need that much probing to solve, and the
// big ones burn whatever they are given without solving, so the floor keeps a
// solvable puzzle from starving while the pool stays near a 20 s wall.
const TOTAL_WORK = 1400000;
const LARGE_FLOOR = 300000;
// Branch on a line's placements only while its number of consistent
// placements is at most this; above it, probe, then branch on a single cell.
const PLACEMENT_CAP = 8;
// Placement counts are exact up to this (counts above it are all "very many").
const COUNT_CAP = 1000000000;
// How many unknown cells one probing pass may trial (each trial is two
// propagations). Probing runs at every stuck search node.
const PROBE_CELL_CAP = 100000;

// Scratch buffers for the line DP, reused across calls (single-threaded, and
// the DP never calls itself) to avoid allocating on every line solve.
const scratch = { L: 0, k: 0, prefF: new Int32Array(0), prefE: new Int32Array(0), fwd: new Uint8Array(0), bwd: new Uint8Array(0), canEmpty: new Uint8Array(0), fillMark: new Int32Array(0), cnt: new Int32Array(0) };
function scratchFor(L, k) {
  if (scratch.L < L || scratch.k < k) {
    scratch.L = Math.max(scratch.L, L);
    scratch.k = Math.max(scratch.k, k);
    const l = scratch.L;
    const kk = scratch.k;
    scratch.prefF = new Int32Array(l + 1);
    scratch.prefE = new Int32Array(l + 1);
    scratch.fwd = new Uint8Array((kk + 1) * (l + 1));
    scratch.bwd = new Uint8Array((kk + 1) * (l + 2));
    scratch.canEmpty = new Uint8Array(l);
    scratch.fillMark = new Int32Array(l + 1);
    scratch.cnt = new Int32Array((kk + 1) * (l + 1));
  }
  return scratch;
}

// ---------------------------------------------------------------------------
// Puzzle parsing
// ---------------------------------------------------------------------------

function readPuzzle(text) {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0].split(' ').map(Number);
  const clue = (l) => (l.trim() === '0' ? [] : l.trim().split(' ').map(Number));
  return {
    width,
    height,
    rows: lines.slice(1, 1 + height).map(clue),
    cols: lines.slice(1 + height, 1 + height + width).map(clue),
  };
}

function gridText(puzzle, grid) {
  const { width, height } = puzzle;
  const out = [];
  for (let y = 0; y < height; y++) {
    let row = '';
    for (let x = 0; x < width; x++) row += grid[y * width + x] === FILLED ? '#' : '.';
    out.push(row);
  }
  return out.join('\n') + '\n';
}

// ---------------------------------------------------------------------------
// Exact line solving
// ---------------------------------------------------------------------------
//
// For a line of length L with block lengths clue[0..k-1], two tables say where
// blocks can go: fwd[j][i] is true when the first j blocks fit inside the
// prefix [0, i), bwd[j][i] when blocks j..k-1 fit inside the suffix [i, L).
// A cell can be empty when some split of the blocks fits around it, and can
// be filled when some block can cover it with its neighbours fitting. Cells
// every consistent placement agrees on are forced; a line with no consistent
// placement is a contradiction.

function solveLine(line, clue, out) {
  const L = line.length;
  const k = clue.length;
  const s = scratchFor(L, k);
  const prefF = s.prefF;
  const prefE = s.prefE;
  const fwd = s.fwd;
  const bwd = s.bwd;
  const canEmpty = s.canEmpty;
  const fillMark = s.fillMark;
  prefF[0] = 0;
  prefE[0] = 0;
  for (let i = 0; i < L; i++) {
    prefF[i + 1] = prefF[i] + (line[i] === FILLED ? 1 : 0);
    prefE[i + 1] = prefE[i] + (line[i] === EMPTY ? 1 : 0);
  }
  const noF = (a, b) => prefF[b] - prefF[a] === 0;
  const noE = (a, b) => prefE[b] - prefE[a] === 0;

  const W = L + 1;
  fwd.fill(0, 0, (k + 1) * W);
  for (let i = 0; i <= L; i++) fwd[i] = noF(0, i) ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const base = j * W;
    const prev = (j - 1) * W;
    for (let i = 1; i <= L; i++) {
      let ok = 0;
      if (fwd[base + i - 1] && line[i - 1] !== FILLED) ok = 1;
      if (!ok) {
        const s2 = i - len;
        if (s2 >= 0 && noE(s2, i)) {
          if (j === 1) ok = fwd[s2] ? 1 : 0;
          else if (s2 >= 1 && line[s2 - 1] !== FILLED && fwd[prev + s2 - 1]) ok = 1;
        }
      }
      fwd[base + i] = ok;
    }
  }
  if (!fwd[k * W + L]) return false;

  const W2 = L + 2;
  bwd.fill(0, 0, (k + 1) * W2);
  for (let i = 0; i <= L; i++) bwd[k * W2 + i] = noF(i, L) ? 1 : 0;
  bwd[k * W2 + L + 1] = 1;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j];
    const base = j * W2;
    const next = (j + 1) * W2;
    for (let i = L; i >= 0; i--) {
      let ok = 0;
      if (i < L && line[i] !== FILLED && bwd[base + i + 1]) ok = 1;
      if (!ok) {
        const e = i + len;
        if (e <= L && noE(i, e)) {
          if (j === k - 1) ok = bwd[k * W2 + e] ? 1 : 0;
          else if (e < L && line[e] !== FILLED && bwd[next + e + 1]) ok = 1;
        }
      }
      bwd[base + i] = ok;
    }
  }

  // Which cells can be empty, and which some block can cover.
  canEmpty.fill(0, 0, L);
  for (let c = 0; c < L; c++) {
    if (line[c] === FILLED) continue;
    for (let j = 0; j <= k; j++) {
      if (fwd[j * W + c] && bwd[j * W2 + c + 1]) {
        canEmpty[c] = 1;
        break;
      }
    }
  }
  fillMark.fill(0, 0, L + 1);
  for (let j = 0; j < k; j++) {
    const len = clue[j];
    for (let s2 = 0; s2 + len <= L; s2++) {
      if (!noE(s2, s2 + len)) continue;
      const left = j === 0 ? !!fwd[s2] : s2 >= 1 && line[s2 - 1] !== FILLED && !!fwd[j * W + s2 - 1];
      if (!left) continue;
      const e = s2 + len;
      const right = j === k - 1 ? !!bwd[k * W2 + e] : e < L && line[e] !== FILLED && !!bwd[(j + 1) * W2 + e + 1];
      if (!right) continue;
      fillMark[s2]++;
      fillMark[e]--;
    }
  }
  let run = 0;
  for (let c = 0; c < L; c++) {
    run += fillMark[c];
    if (line[c] !== UNKNOWN) {
      out[c] = line[c];
      continue;
    }
    const f = run > 0;
    const e = canEmpty[c] === 1;
    if (!f && !e) return false;
    out[c] = f && e ? UNKNOWN : f ? FILLED : EMPTY;
  }
  return true;
}

// Count the consistent placements of a line, capped at cap + 1 (the cap keeps
// the count cheap and is all the branch choice needs).
function countPlacements(line, clue, cap) {
  const L = line.length;
  const k = clue.length;
  const s = scratchFor(L, k);
  const prefF = s.prefF;
  const prefE = s.prefE;
  const cnt = s.cnt;
  prefF[0] = 0;
  prefE[0] = 0;
  for (let i = 0; i < L; i++) {
    prefF[i + 1] = prefF[i] + (line[i] === FILLED ? 1 : 0);
    prefE[i + 1] = prefE[i] + (line[i] === EMPTY ? 1 : 0);
  }
  const noF = (a, b) => prefF[b] - prefF[a] === 0;
  const noE = (a, b) => prefE[b] - prefE[a] === 0;
  const W = L + 1;
  cnt.fill(0, 0, (k + 1) * W);
  for (let i = 0; i <= L; i++) cnt[i] = noF(0, i) ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const base = j * W;
    const prev = (j - 1) * W;
    for (let i = 1; i <= L; i++) {
      let n = 0;
      if (line[i - 1] !== FILLED) n += cnt[base + i - 1];
      const s = i - len;
      if (s >= 0 && noE(s, i)) {
        if (j === 1) n += cnt[s];
        else if (s >= 1 && line[s - 1] !== FILLED) n += cnt[prev + s - 1];
      }
      cnt[base + i] = n > cap ? cap + 1 : n;
    }
  }
  return cnt[k * W + L];
}

// All consistent placements of a line, as lists of block start positions, in
// lexicographic order (leftmost blocks first). Stops after `limit` placements.
function enumPlacements(line, clue, limit) {
  const L = line.length;
  const k = clue.length;
  const prefF = new Int32Array(L + 1);
  const prefE = new Int32Array(L + 1);
  for (let i = 0; i < L; i++) {
    prefF[i + 1] = prefF[i] + (line[i] === FILLED ? 1 : 0);
    prefE[i + 1] = prefE[i] + (line[i] === EMPTY ? 1 : 0);
  }
  const noF = (a, b) => prefF[b] - prefF[a] === 0;
  const noE = (a, b) => prefE[b] - prefE[a] === 0;
  const rest = new Int32Array(k + 1);
  for (let j = k - 1; j >= 0; j--) rest[j] = rest[j + 1] + clue[j] + (j + 1 < k ? 1 : 0);
  const out = [];
  const starts = new Int32Array(k);
  const rec = (j, pos) => {
    if (out.length >= limit) return;
    if (j === k) {
      // pos can run past L when the last block ends exactly at the line's
      // end; nothing is left to check then.
      if (noF(Math.min(pos, L), L)) out.push(Array.from(starts));
      return;
    }
    const len = clue[j];
    const last = L - rest[j];
    for (let s = pos; s <= last; s++) {
      if (out.length >= limit) return;
      if (!noF(pos, s)) break; // a filled cell before s can never become empty
      if (!noE(s, s + len)) continue;
      if (s > pos && line[s - 1] === FILLED) continue;
      // The cell right after this block is its separator: it can never be
      // covered by a later block, so it must not be filled.
      if (s + len < L && line[s + len] === FILLED) continue;
      starts[j] = s;
      rec(j + 1, s + len + 1);
    }
  };
  rec(0, 0);
  return out;
}

// ---------------------------------------------------------------------------
// Propagation
// ---------------------------------------------------------------------------

function verifySolved(puzzle, grid) {
  const { width: W, height: H, rows, cols } = puzzle;
  const clueOf = (cells) => {
    const out = [];
    let run = 0;
    for (const c of cells) {
      if (c === FILLED) run++;
      else if (run > 0) {
        out.push(run);
        run = 0;
      }
    }
    if (run > 0) out.push(run);
    return out;
  };
  const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
  for (let y = 0; y < H; y++) {
    if (!same(clueOf(grid.subarray(y * W, (y + 1) * W)), rows[y])) return false;
  }
  for (let x = 0; x < W; x++) {
    const col = [];
    for (let y = 0; y < H; y++) col.push(grid[y * W + x]);
    if (!same(clueOf(col), cols[x])) return false;
  }
  return true;
}

// Line solving to a fixed point on `grid` (changed in place). Only the lines
// in `initRows` / `initCols` are solved first (null means all of them: the
// first pass over a fresh grid, or after a whole line was placed). Returns
// 'solved' | 'stuck' | 'contradiction' | 'aborted' (work budget spent).
function propagate(puzzle, grid, state, initRows = null, initCols = null) {
  const { width: W, height: H, rows, cols } = puzzle;
  const rowDirty = initRows ?? new Uint8Array(H).fill(1);
  const colDirty = initCols ?? new Uint8Array(W).fill(1);
  const rowBuf = new Int8Array(W);
  const rowOut = new Int8Array(W);
  const colBuf = new Int8Array(H);
  const colOut = new Int8Array(H);
  for (let more = true; more; ) {
    more = false;
    for (let y = 0; y < H; y++) {
      if (!rowDirty[y]) continue;
      rowDirty[y] = 0;
      let unknown = 0;
      for (let x = 0; x < W; x++) {
        rowBuf[x] = grid[y * W + x];
        if (rowBuf[x] === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      if (++state.work > state.budget) {
        state.aborted = true;
        return 'aborted';
      }
      if (!solveLine(rowBuf, rows[y], rowOut)) return 'contradiction';
      for (let x = 0; x < W; x++) {
        if (rowOut[x] !== rowBuf[x]) {
          grid[y * W + x] = rowOut[x];
          colDirty[x] = 1;
          more = true;
        }
      }
    }
    for (let x = 0; x < W; x++) {
      if (!colDirty[x]) continue;
      colDirty[x] = 0;
      let unknown = 0;
      for (let y = 0; y < H; y++) {
        colBuf[y] = grid[y * W + x];
        if (colBuf[y] === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      if (++state.work > state.budget) {
        state.aborted = true;
        return 'aborted';
      }
      if (!solveLine(colBuf, cols[x], colOut)) return 'contradiction';
      for (let y = 0; y < H; y++) {
        if (colOut[y] !== colBuf[y]) {
          grid[y * W + x] = colOut[y];
          rowDirty[y] = 1;
          more = true;
        }
      }
    }
  }
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 'stuck';
  return verifySolved(puzzle, grid) ? 'solved' : 'contradiction';
}

// ---------------------------------------------------------------------------
// Probing: try each unknown cell both ways; a value that contradicts is ruled
// out, and cells both trials agree on are kept. Runs only when no line is
// branchable by placement, and only over a capped number of trial cells.
// ---------------------------------------------------------------------------

function probeOnce(puzzle, grid, state) {
  const { width: W, height: H } = puzzle;
  let changed = false;
  let tried = 0;
  const dirtyRows = new Uint8Array(H);
  const dirtyCols = new Uint8Array(W);
  for (let cell = 0; cell < grid.length && tried < PROBE_CELL_CAP; cell++) {
    if (grid[cell] !== UNKNOWN) continue;
    tried++;
    const y = (cell / W) | 0;
    const x = cell % W;
    const outcomes = [];
    for (const v of [FILLED, EMPTY]) {
      state.work += 8; // the grid copy and trial overhead, not a line solve
      if (state.work > state.budget) {
        state.aborted = true;
        return 'aborted';
      }
      const g = grid.slice();
      g[cell] = v;
      const dr = new Uint8Array(H);
      const dc = new Uint8Array(W);
      dr[y] = 1;
      dc[x] = 1;
      const st = propagate(puzzle, g, state, dr, dc);
      if (state.aborted) return 'aborted';
      outcomes.push({ status: st, grid: g });
    }
    const [a, b] = outcomes;
    if (a.status === 'contradiction' && b.status === 'contradiction') return 'contradiction';
    if (a.status === 'solved' || b.status === 'solved') {
      const won = a.status === 'solved' ? a.grid : b.grid;
      grid.set(won);
      return 'solved';
    }
    let take = null;
    if (a.status === 'contradiction') take = b.grid;
    else if (b.status === 'contradiction') take = a.grid;
    if (take) {
      for (let i = 0; i < grid.length; i++) {
        if (grid[i] !== take[i]) {
          grid[i] = take[i];
          dirtyRows[(i / W) | 0] = 1;
          dirtyCols[i % W] = 1;
        }
      }
      changed = true;
    } else {
      for (let i = 0; i < grid.length; i++) {
        if (grid[i] === UNKNOWN && a.grid[i] !== UNKNOWN && a.grid[i] === b.grid[i]) {
          grid[i] = a.grid[i];
          dirtyRows[(i / W) | 0] = 1;
          dirtyCols[i % W] = 1;
          changed = true;
        }
      }
    }
  }
  if (changed) {
    const st = propagate(puzzle, grid, state, dirtyRows, dirtyCols);
    if (state.aborted) return 'aborted';
    return st === 'contradiction' ? 'contradiction' : st === 'solved' ? 'solved' : 'changed';
  }
  return 'unchanged';
}

// ---------------------------------------------------------------------------
// Depth-first search
// ---------------------------------------------------------------------------

function pickBranchLine(puzzle, grid, state) {
  const { width: W, height: H, rows, cols } = puzzle;
  let best = null; // {isRow, index, count}
  let fallback = null; // {isRow, index, unknowns}
  // Placement counting is only worth it on lines that are already fairly
  // determined: a line with many unknowns has far too many placements to
  // branch on, so counting them is pure overhead.
  const consider = (isRow, index, line, clue) => {
    let unknowns = 0;
    for (let i = 0; i < line.length; i++) if (line[i] === UNKNOWN) unknowns++;
    if (unknowns === 0) return;
    if (!fallback || unknowns < fallback.unknowns) fallback = { isRow, index, unknowns };
    if (unknowns > 40) return;
    state.work += 1;
    const count = countPlacements(line, clue, COUNT_CAP);
    if (count >= 2 && (!best || count < best.count)) best = { isRow, index, count };
  };
  const rowBuf = new Int8Array(W);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) rowBuf[x] = grid[y * W + x];
    consider(true, y, rowBuf, rows[y]);
  }
  const colBuf = new Int8Array(H);
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < H; y++) colBuf[y] = grid[y * W + x];
    consider(false, x, colBuf, cols[x]);
  }
  return { best, fallback };
}

function applyPlacement(grid, puzzle, branch, starts) {
  const { width: W, height: H } = puzzle;
  const clue = branch.isRow ? puzzle.rows[branch.index] : puzzle.cols[branch.index];
  const L = branch.isRow ? W : H;
  const line = new Int8Array(L).fill(EMPTY);
  for (let j = 0; j < clue.length; j++) {
    for (let c = starts[j]; c < starts[j] + clue[j]; c++) line[c] = FILLED;
  }
  for (let i = 0; i < L; i++) {
    const cell = branch.isRow ? branch.index * W + i : i * W + branch.index;
    grid[cell] = line[i];
  }
}

function dfs(puzzle, grid, state, depth, dirtyRows, dirtyCols, settled) {
  for (;;) {
    if (!settled) {
      const st = propagate(puzzle, grid, state, dirtyRows, dirtyCols);
      if (state.aborted) return null;
      if (st === 'contradiction') return null;
      if (st === 'solved') return grid;
      settled = true;
    }
    // Probing (only when it pays on this puzzle): trying every unknown cell
    // both ways often settles the puzzle, or much of it, without branching.
    if (state.probing) {
      const pr = probeOnce(puzzle, grid, state);
      if (state.aborted) return null;
      if (pr === 'contradiction') return null;
      if (pr === 'solved') return grid;
      // 'changed' and 'unchanged' both leave the grid at a fixed point.
    }
    // Branch on the line with the fewest consistent placements (over its
    // placements while there are only a few of them), else on one cell of
    // the most constrained line. The branch itself (line counting, copies,
    // placement enumeration) is charged to the work budget so the budget
    // keeps bounding the wall time.
    state.work += 64;
    if (state.work > state.budget) {
      state.aborted = true;
      return null;
    }
    const { best, fallback } = pickBranchLine(puzzle, grid, state);
    if (best && best.count <= PLACEMENT_CAP) {
      const { width: W, height: H } = puzzle;
      const L = best.isRow ? W : H;
      const clue = best.isRow ? puzzle.rows[best.index] : puzzle.cols[best.index];
      const line = new Int8Array(L);
      for (let i = 0; i < L; i++) {
        line[i] = best.isRow ? grid[best.index * W + i] : grid[i * W + best.index];
      }
      const placements = enumPlacements(line, clue, best.count);
      // Placing a whole line dirties every column it crosses (the line
      // itself is fully set, so it needs no re-solving). Fresh dirty sets
      // per child: propagate consumes the ones it is given.
      for (const starts of placements) {
        const g = grid.slice();
        applyPlacement(g, puzzle, best, starts);
        const dc = new Uint8Array(W).fill(1);
        const dr = new Uint8Array(H);
        const r = dfs(puzzle, g, state, depth + 1, dr, dc, false);
        if (r) return r;
        if (state.aborted) return null;
      }
      return null;
    }
    // Single-cell branch on the fallback line.
    if (!fallback) return null;
    const { width: W, height: H } = puzzle;
    let cell = -1;
    if (fallback.isRow) {
      for (let x = 0; x < W && cell < 0; x++) {
        if (grid[fallback.index * W + x] === UNKNOWN) cell = fallback.index * W + x;
      }
    } else {
      for (let y = 0; y < H && cell < 0; y++) {
        if (grid[y * W + fallback.index] === UNKNOWN) cell = y * W + fallback.index;
      }
    }
    if (cell < 0) return null;
    const y = (cell / W) | 0;
    const x = cell % W;
    for (const v of [FILLED, EMPTY]) {
      const g = grid.slice();
      g[cell] = v;
      const dr = new Uint8Array(H);
      const dc = new Uint8Array(W);
      dr[y] = 1;
      dc[x] = 1;
      const r = dfs(puzzle, g, state, depth + 1, dr, dc, false);
      if (r) return r;
      if (state.aborted) return null;
    }
    return null;
  }
}

// ---------------------------------------------------------------------------
// Driver: one run over the whole set, work budgeted by puzzle area.
// ---------------------------------------------------------------------------

function solvePuzzle(puzzle, budget) {
  const grid = new Int8Array(puzzle.width * puzzle.height);
  const state = { work: 0, budget, aborted: false, probing: true };
  // Settle the root: propagate, then one probe pass. Probing only pays on
  // puzzles where a pass resolves a real share of the unknowns; on loose
  // puzzles it costs thousands of line solves per cell resolved, so there
  // it is switched off and the search branches instead.
  const st0 = propagate(puzzle, grid, state);
  if (state.aborted) return { grid, solved: false, work: state.work, aborted: true };
  if (st0 === 'contradiction') return { grid, solved: false, work: state.work, aborted: false };
  if (st0 === 'solved') return { grid, solved: true, work: state.work, aborted: false };
  let unknowns = 0;
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) unknowns++;
  const pr = probeOnce(puzzle, grid, state);
  if (state.aborted) return { grid, solved: false, work: state.work, aborted: true };
  if (pr === 'contradiction') return { grid, solved: false, work: state.work, aborted: false };
  if (pr === 'solved') return { grid, solved: true, work: state.work, aborted: false };
  let left = 0;
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) left++;
  state.probing = unknowns - left >= Math.max(10, unknowns * 0.01);
  const solved = dfs(puzzle, grid, state, 0, null, null, true);
  return { grid: solved ?? grid, solved: !!solved, work: state.work, aborted: state.aborted };
}

const ids = readdirSync(INPUT_DIR).sort();
const puzzles = ids.map((id) => ({
  id,
  puzzle: readPuzzle(readFileSync(join(INPUT_DIR, id, 'puzzle.txt'), 'utf8')),
}));
const totalArea = puzzles.reduce((a, p) => a + p.puzzle.width * p.puzzle.height, 0);

let remainingWork = TOTAL_WORK;
let remainingArea = totalArea;
for (const { id, puzzle } of puzzles) {
  const area = puzzle.width * puzzle.height;
  const share = Math.floor((remainingWork * area) / remainingArea);
  const budget = Math.min(remainingWork, Math.max(share, area >= 1500 ? LARGE_FLOOR : 10000));
  const { grid, solved, work, aborted } = solvePuzzle(puzzle, budget);
  remainingWork -= work;
  remainingArea -= area;
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), gridText(puzzle, grid));
  if (typeof process !== 'undefined' && process.stderr) {
    process.stderr.write(`${id} ${puzzle.width}x${puzzle.height} solved=${solved} aborted=${aborted} work=${work} remaining=${remainingWork}\n`);
  }
}
