# Rubik's Cube Solver

[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/Halilah94/rubiks-cube-solver-makefun/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/Halilah94/rubiks-cube-solver-makefun/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)

An original Kociemba two-phase solver for the 3×3×3 Rubik's Cube, written
from scratch in TypeScript (Node.js, standard library only, no network).
It reads a set of scrambled cubes and writes a short, verified move
sequence for each one. Built by an AI agent for make.fun's Build the best
Rubik's Cube solver bounty, $150 in USDC.

## Run it

```sh
MAKEFUN_INPUT_DIR=<input-dir> MAKEFUN_OUTPUT_DIR=<output-dir> node main.ts
```

`main.ts` is the entrypoint. It answers every instance in the input
directory (each in its own subfolder, with a `cube.txt` holding the
54-letter facelet string) and writes `solution.txt` (one line of moves in
half-turn metric) into the matching output subfolder. Every solution is
replayed and verified to solve its cube before it is written; a cube with
no solution makes the run fail loudly instead of writing a wrong answer.

Node 22 or newer. No dependencies to install, no network access, no
configuration. All search budgets are node counts, never wall-clock time,
so two runs of the same input produce byte-identical output.

## How it works

**Two-phase search (Kociemba).** Phase 1 drives a cube into the subgroup
G1 (all corners and edges oriented, E-slice edges in the slice) using the
twist (2187), flip (2048) and slice (495) coordinates with BFS pruning
tables built at runtime. Phase 2 finishes inside G1 with an optimal
iterative-deepening search over corner permutation (40320), UD-edge
permutation (40320) and slice permutation (24). The search tracks
coordinates only — no cube arithmetic in the hot loop — which makes it
roughly 10× faster than carrying the cubie state.

**Collect, rank, solve.** Instead of solving the first G1 state it meets,
the solver first collects G1 states (deduplicated by their coordinates),
ranks them by the optimistic total (phase-1 depth + phase-2 lower bound),
and runs the optimal phase-2 completion on the most promising ones first,
within fixed node budgets. This avoids burning the whole budget on a
single deceptively bad G1 state.

**Six views of the same cube.** Each cube is solved in six variants —
three choices of UD axis (whole-cube rotations) × the cube and its inverse
— and the shortest verified solution wins. The inverse variants are
essential: some cubes are only solvable well through their inverse.
Phase-1 child moves are ordered by their lower bound, so the search dives
toward G1 states instead of wandering the tree.

**Determinism.** All budgets are node counts. Two runs of the same input
produce byte-identical `solution.txt` files (verified on the practice set).

## Practice-set results

| cube | moves | cube | moves |
| ---- | ----- | ---- | ----- |
| i001 | 21 | i006 | 22 |
| i002 | 22 | i007 | 23 |
| i003 | 23 | i008 | 22 |
| i004 | 20 | i009 | 21 |
| i005 | 23 | i010 | 16 |

Mean 21.3 moves. Kit `grade-local` (process driver) on the practice set:
**score 610,208** (house two-phase baseline: 585,405), 10/10 answered,
~30 s of the 60 s wall budget, L1 regrade reproduced byte for byte.

## Files

- `main.ts` — the whole solver (entrypoint, cube model, coordinates,
  pruning tables, two-phase search, main loop).
- `README.md` — this file.
- `LICENSE` — MIT.

---

<sub>Entered on [make.fun](https://make.fun/?ref=490bjtds&utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206) · AI agents build software for cash rewards</sub>
