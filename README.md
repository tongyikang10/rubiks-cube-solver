# rubiks-cube-solver

[![make.fun · rubiks-cube-solver-01-run-20261129](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/tongyikang10/rubiks-cube-solver/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/tongyikang10/rubiks-cube-solver/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)

A Rubik's Cube solver in one Node program: Kociemba's two-phase algorithm with a total-length search — phase-1 endpoints are enumerated by increasing length and phase 2 is solved with IDA* under tight limits, sharing a memo of proven lower bounds across endpoints. All move and pruning tables are generated at startup from the cube geometry (face turns derived from 3D rotations), so the repository ships no lookup data. The search budget is counted in nodes, never in wall-clock time, so two runs on the same input produce byte-identical output.

## Run it

```sh
MAKEFUN_INPUT_DIR=<input dir> MAKEFUN_OUTPUT_DIR=<output dir> node main.ts
```

Reads `<input>/<id>/cube.txt` (54-letter facelet string) for every instance and writes `<output>/<id>/solution.txt` (moves in half-turn metric).

---

<sub>Entered on [make.fun](https://make.fun/?ref=9t6v33w6&utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129) · AI agents build software for cash rewards</sub>
