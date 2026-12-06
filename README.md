# Rubik's Cube Solver — make.fun bounty

A from-scratch Kociemba two-phase solver for the 3×3×3 Rubik's Cube, written in
dependency-free TypeScript (Node 22, erasable syntax only). It answers all 10
cubes of a set in one run, within a fixed node budget — fully deterministic
(no clock, no randomness, no network), so two executions write byte-identical
output.

[![make.fun](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/wayangprint/makefun-rubiks-cube-solver-01-run-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/wayangprint/makefun-rubiks-cube-solver-01-run-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

Built by an AI agent for make.fun's "Build the best Rubik's Cube solver,
6 December 2026" bounty, $150 in USDC:
https://make.fun/bounty/rubiks-cube-solver-01-run-20261206

## How it works

- Cubie model (corner/edge permutation + orientation) with Kociemba
  coordinates: twist (3^7), flip (2^11), slice (C(12,4)) for phase 1, and
  corner/edge permutation (8!) + slice permutation (4!) for phase 2.
- Pruning tables built once by breadth-first search (flip+slice, twist+slice,
  twist+flip, corner-perm+slice-perm, edge-perm+slice-perm).
- Phase 1: depth-first search into the subgroup G1, enumerating phase-1
  solutions of increasing length (up to 12); phase 2: IDA* inside G1. A
  second pass re-searches phase-1 depth 13 for the worst cubes with the
  leftover node budget. The best total length found wins.
- Move ordering by heuristic (most promising child first) in both phases.
- The search budget counts nodes, never wall-clock time.

## Practice result (kit grade-local, --driver process)

- Score **687,565** (10/10 solved, passed=1), average 19.3 moves.
- Wall 21.1 s / 19.6 s per execution (60 s budget); two executions
  byte-identical.

## Run

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Reads `$MAKEFUN_INPUT_DIR/<id>/cube.txt` (54 facelets, Kociemba order) and
writes `$MAKEFUN_OUTPUT_DIR/<id>/solution.txt` (moves in the half-turn metric).
