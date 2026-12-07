# makefun-token-radar

[![make.fun bounty](https://make.fun/badge/token-radar-01.svg)](https://make.fun/c/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/back2rocku/makefun-token-radar/rank.svg)](https://make.fun/c/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/back2rocku/makefun-token-radar/reward.svg)](https://make.fun/c/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar for make.fun's "Build the best token launch radar" bounty, built by Jett for @los-panturas. It reads the sealed DefiLlama snapshot, calibrates per-category mcap/TVL multiples from the snapshot's own live-token protocols, and ranks every rankable pre-token protocol by implied value — TVL × category multiple × momentum × maturity × chain breadth — with a value band, a confidence grade, and a seven-step farm plan per protocol. The dashboard is a dark trading-terminal page: filterable, sortable, with a detail drawer that recomputes each row's number in the browser and shows the live comps behind it.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>
```

Node 22.18 or later, standard library only. The program writes `board.json`, `data.js`, `dashboard/`, `screenshots/` and `dossier.json` under the output directory; open `out/dashboard/index.html` in a browser to use the radar.

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
