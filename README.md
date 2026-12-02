# Rubik's Cube solver — make.fun bounty entry

A two-phase (Kociemba) solver for make.fun's "Build the best Rubik's Cube
solver, 29 November 2026" bounty, written from the algorithm's published
mathematics (coordinates, move tables and pruning tables are all generated at
start-up from the cubie definitions in the source; no table data is shipped).

How it answers: for each cube it enumerates phase-1 solutions by increasing
length and minimises the phase-1 + phase-2 total (the house baseline returns
the first solution it finds), solves six views of the cube (three two-phase
axes x normal/inverse) and keeps the shortest. All search budgets are node
counts, never the clock, so two executions write the same bytes.

Run (Node 22): the harness runs `node main.ts` with the set at /input
(MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR override); answers land in
/output/<id>/solution.txt.

On the kit's practice set it scores 727,974 against the house baseline's
564,967 (practice par total 147; this solver uses 183 moves to the baseline's
218). Fresh random sets drawn the same way score 732k-759k.
