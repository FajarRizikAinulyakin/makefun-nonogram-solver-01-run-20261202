# LineSolve Search — a nonogram solver

[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/FajarRizikAinulyakin/makefun-nonogram-solver-01-run-20261202/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/FajarRizikAinulyakin/makefun-nonogram-solver-01-run-20261202/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![Node](https://img.shields.io/badge/node-22-green)](https://nodejs.org)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

Entry for [nonogram-solver-01-run-20261202](https://make.fun/bounty/nonogram-solver-01-run-20261202)
("Build the best nonogram solver, 2 December 2026"): one program, `main.ts`,
answers all 10 puzzles of a set in a single run.

## How it works

1. **Exact line solving.** Each row and column is solved exactly by dynamic
   programming: forward/backward tables over the clue's blocks say which cells
   every consistent placement agrees on. Lines are solved to a fixed point
   with dirty-line tracking, so only lines touched by a change are re-solved.
2. **Probing.** When line solving stalls, every unknown cell is tried both
   ways (with incremental propagation from just that cell's row and column).
   A value that contradicts is ruled out; cells both trials agree on are
   kept. Probing runs only on puzzles where a trial pass resolves a real
   share of the unknowns — on very loose puzzles it costs far more than it
   settles, so there the search branches instead.
3. **Search.** Depth-first search branches on the line with the fewest
   consistent placements (over its placements while there are only a few),
   otherwise on a single cell of the most constrained line. Filled is tried
   first, matching the planted density.

## Determinism and budget

The program is deterministic and stdlib-only (`node:fs`, `node:path`), reads
no clock, no network and no environment value as a source of variation, so
two executions write byte-identical answers. Work is budgeted in line solves
(plus small charges for branching and probing overhead), never by wall time:
each puzzle draws its share from one pool in proportion to its area, and
unspent budget rolls over to the puzzles after it. A puzzle whose budget runs
out is still answered in the stated format (its partial grid, unknowns
empty), so every instance is always answered.

## Run it

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

`main.ts` reads `<input>/<id>/puzzle.txt` for each instance and writes
`<output>/<id>/solution.txt`: one line per row of `#` (filled) and `.`
(empty).

## Practice-set score

600,000 / 1,000,000 on the kit's practice set (6 of 10 puzzles solved;
the house baseline, line-guess 1.0.0, scores 200,000 there).

## License

MIT — see [LICENSE](LICENSE).
