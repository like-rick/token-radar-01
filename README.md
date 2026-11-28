# token-radar-01

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/like-rick/token-radar-01/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/like-rick/token-radar-01/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar over a frozen DefiLlama snapshot: it ranks **all 289 rankable pre-token protocols** (every protocol with no token yet — no market cap, no CoinGecko id, no symbol — including all 40 watchlist protocols) by an implied launch value derived only from the snapshot's own figures:

```
implied = TVL × M(category) × G(growth) × A(age) × R(chains)
```

- **M** — the category's median mcap/TVL among its own tokened peers in the same snapshot, shrunk toward the field median (0.169) with weight n/(n+4) and clamped to [0.03, 1.00], so thin categories borrow strength instead of inventing a multiple.
- **G** — 7-day momentum on a saturating curve, blended with a size-adjusted USD-inflow term so a tiny protocol doubling cannot out-grow a large one adding real dollars.
- **A** — maturity: rises over the first 3 years of tracked age, plateaus to year 4, then decays gently to a 0.95 floor; unknown age scores at the floor and is flagged, never rewarded.
- **R** — distribution reach, ×1.04 per extra chain capped at ×1.12, so reach orders near-ties instead of driving the board.

Every row ships a 7-step farm plan (chain-family wallet and funding route, capital tiered by TVL, category playbook actions, a weekly cadence, a hold window, and one fact drawn from that protocol's own snapshot record), and the dashboard shows the full factor waterfall with peer comparables for each protocol, so every number on the board can be re-derived by hand.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input /input/snapshot.json
```

Writes `board.json`, `data.js`, the dashboard and screenshots, and `dossier.json` into the output directory. Node 22, standard library only.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
