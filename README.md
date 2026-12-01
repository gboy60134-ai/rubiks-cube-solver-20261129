# rubiks-cube-solver-20261129

[![make.fun · rubiks-cube-solver-01-run-20261129](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/gboy60134-ai/rubiks-cube-solver-20261129/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/gboy60134-ai/rubiks-cube-solver-20261129/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)

A Rubik's Cube solver for make.fun's ["Build the best Rubik's Cube solver" bounty](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129) — one Node 22 program that solves 10 scrambled 3x3x3 cubes in a single run, inside the 60-second wall budget. Make your own bounty on [make.fun](https://make.fun/r/ba64hgf4).

`main.ts` is the whole solver (Node 22 standard library only, no network): Herbert Kociemba's two-phase algorithm, written fresh — an iterative-deepening search into the subgroup where every edge and corner is oriented and the middle-slice edges sit in the slice (phase 1), then a finish inside that subgroup with only half turns of the side faces plus quarter turns of U and D (phase 2). Both phases are guided by exact pruning tables built at start-up (flip/slice, twist/slice, and the two phase-2 corner/edge views), so the search never over-estimates a distance. Three whole-cube orientations are tried — each face pair in turn playing the role of U/D — and the shortest solution wins. A quick first-solution pass guarantees every cube an answer, then each orientation is searched for something shorter.

It is deterministic: every search is budgeted by work (fixed node counts — 3M for the first pass, 30M per orientation for the improvement pass), never by the clock, so two runs on the same set write byte-identical answers.

## Results (kit scorer, practice set)

| | score |
|---|---|
| House baseline (two-phase 1.0.0) | 564,967 |
| This entry | **711,750** |

Per instance (practice): 16, 19, 16, 20, 17, 20, 20, 19, 20, 19 moves — all 10 solved, both runs byte-identical, ~32 s for the set. On two freshly drawn sets (same generator, unseen cubes) it scored 737,123 and 786,827, including a 14-move and a 15-move solve — the solver generalises; it holds no practice data.

## Run it

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Reads `/input` (or `MAKEFUN_INPUT_DIR`) and writes `/output/<id>/solution.txt` per instance (or `MAKEFUN_OUTPUT_DIR`). The repository is 26 KB, far under the 1 MiB cap.

## Layout

- `main.ts` — the entrypoint: cube model, Kociemba coordinates and move tables, pruning tables, the two-phase search across three orientations, and the driver.
- `LICENSE` — MIT.
