# Tests

Pure-Node tests for the ported game core in `scripts/core`. Run from the project root:

    node --experimental-strip-types --import ./tests/ts-resolve.mjs --test

The parity tests compare against the web game source (default
`D:/ACode/MPGames/platform/games/doublecrossery/src`; override with the `DC_WEB_SRC` env var) and
skip with a message when it is absent. `DC_CORE_DIR` points the purity test at another folder.
