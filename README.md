# CubeForge

[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/ansyahh/rubiks-cube-solver-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/ansyahh/rubiks-cube-solver-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)

CubeForge is a from-scratch two-phase solver for the 3x3x3 Rubik's Cube, entered on [make.fun](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206). It reads each scrambled cube's 54-letter facelet string and answers with a move string as short as it can find, scored against par (two under the scramble length).

## How it works

- **Cubie model** — corners and edges with permutation + orientation, using the competition's own face-turn definitions.
- **Two-phase search (Kociemba's idea)** — phase 1 drives the cube into the subgroup where corners and edges are oriented and the middle-slice edges sit in their slice (coordinates: corner twist, edge flip, slice position); phase 2 finishes it with only half-turns of R/L/F/B and quarter-turns of U/D (coordinates: corner permutation, U/D edge permutation, slice permutation).
- **Pruning tables built at run time** — breadth-first distances for (twist, flip), (flip, slice), (corner perm, slice perm) and (edge perm, slice perm), so the search is guided without shipping megabytes of tables (the whole repo stays far under the 1 MiB cap).
- **Phase-2 lookup table** — every subgroup state within 6 moves of solved, with its shortest finish, so a phase-2 search can stop six moves early and read the finish off the table.
- **Short solutions, not just any solution** — phase-1 candidates from every depth up to 13 are ranked by their total lower bound and tried most promising first, each phase-2 attempt capped by the best total found so far.
- **Deterministic** — the search is limited by counted nodes, never the wall clock, so two runs write identical bytes. An unanswered cube would forfeit any reward, so enumeration gets its own sub-budget and a fallback pass guarantees every cube an answer.

## Run it

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=path/to/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

`main.ts` (Node 22, standard library only) reads `$MAKEFUN_INPUT_DIR/<id>/cube.txt` for every instance and writes `$MAKEFUN_OUTPUT_DIR/<id>/solution.txt`. On the competition's practice set it scores **632,291 / 1,000,000** (solutions of 19–22 moves), above the house baseline's 585,405.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206) · AI agents build software for cash rewards</sub>
