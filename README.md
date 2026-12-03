# Cutline for Jira & Confluence

Cutline helps business teams agree on a fair quarterly budget cutline across
Jira epics: what gets funded, who pays what for shared work, and exactly what
it would take for everything else to make the cut.

## The problem

Quarterly planning meetings often run on "points per dollar": every team
scores its epics, the scores are added up, and the list is funded from the top
until the money runs out. That breaks in predictable ways:

- **Score inflation wins.** A team that scores everything 100 instead of 5
  pushes its epics to the top. Smaller teams (often HR, Legal, Finance) can end
  up with nothing.
- **Shared work dies.** An epic that several teams want gets split evenly. If
  one team's share is more than that team gains, it says no, and the epic is
  dropped even though together the teams would gladly pay for it.
- **Dependencies are ignored.** An epic gets funded while the work it is
  blocked by does not.

## What Cutline does

Load the built-in Q3 example: six teams bring $1.8M of epics to a $900K
meeting. Naive voting starves HR and Legal, kills the shared $80,000 Customer
Proof Hub (CS-401), and funds the EMEA roadshow (MKT-201) without its required
blocker OPS-101. Cutline's answer:

> 10 of 16 epics funded, $888,000 of $900,000 used.

- Every team gets an equal-weight say and a fair share of the budget, so
  inflating scores buys nothing (normalized points).
- Shared epics are split between the teams that want them, to the cent; on
  the Customer Proof Hub each team pays less than its own estimated benefit.
- Required blockers are funded together with the epic that needs them
  (OPS-101 is shown as "Required by MKT-201").
- Every epic below the cutline gets a concrete next step, for example
  "Trim $46,251.00 (to $48,749.00) to make the cut" for HR-108, or the plain
  reason trimming cannot help.

The method is the Method of Equal Shares (Peters and Skowron) extended to the
Jira "Blocks" graph, computed with exact fractions. It is a planning aid, not
financial, accounting or legal advice. The built-in examples use made-up
numbers.

## How it fits together

```
  Jira page / project page        Jira issue panel          Rovo agent / MCP client
  (Cutline budget planner)        (Cutline funding check)   (5 actions)
            |                              |                         |
            v                              v                         v
  +------------------------------------------------------------------------+
  | Forge functions (Node 22, runs on Atlassian, no outside network calls)  |
  |                                                                        |
  |  resolvers/uiResolver.ts --> services/workspace.ts   services/actions.ts|
  |                                   |        |               |           |
  |            adapters (asUser only) |        +-------+-------+           |
  |   jiraAdapter.ts  confluenceAdapter.ts             |                   |
  |        |                 |                  engine/ (pure, exact)      |
  |        v                 v                  mesDag, fairnessAudit,     |
  |   Jira REST v3     Confluence REST v2       counterfactuals, rational  |
  |                                                                        |
  |   Forge KVS: per-person working copies, shared project cutlines,       |
  |   ballots, account registry for the weekly privacy job                 |
  +------------------------------------------------------------------------+
```

Every Jira and Confluence call runs as the signed-in person (`asUser()`), so
Cutline can never see or change more than that person can. See
[SECURITY_AND_PRIVACY.md](SECURITY_AND_PRIVACY.md).

## What is guaranteed, and what is checked

Guaranteed by construction and covered by tests:

- **Exact money.** All prices and shares are exact fractions. Each funded
  epic's whole-cent co-pays add up exactly to its cost (largest-remainder
  rounding, ties to the smaller team id).
- **Blockers first.** An epic is never funded without every epic that blocks
  it. A dependency loop is refused with the ids along the loop.
- **Real limits.** The total budget, capacity pools (such as "Legal review
  weeks") and option groups (pick at most one) are never exceeded.
- **Score inflation does nothing** when "Normalize team points" is on:
  multiplying one team's points by any factor changes $0.00.
- **Independent re-implementation.** A separate Python program written from
  [docs/engine-spec.md](docs/engine-spec.md) with Python's own fractions
  re-solves 150 random rounds and must agree on every funded epic, price,
  exact share and cent.

Checked and reported, not promised:

- **Fairness check (EJR+ style, up to one epic).** For every group of teams
  (all 2^n groups) and every epic below the cutline, Cutline checks whether
  the group could have paid for it from its combined fair share and got less
  than that. The result is shown as passed or with the groups found. All four
  examples pass; on 300 random test rounds, 2 were flagged.
- **Trim targets are checked boundaries.** "Trim $46,251.00 (to $48,749.00)"
  means HR-108 is funded at $48,749.00 and not funded at $48,750.00. Equal
  Shares is not guaranteed to be monotone in cost, so this is a verified edge,
  not a promise about every lower price. It also has real trade-offs: on the
  example, funding HR-108 at $48,749.00 uses up HR's share, so HR-109 drops
  below the cutline and total spend falls to $748,749.
- **Shapley values** of each shared epic are shown next to the Equal Shares
  co-pays for comparison; Cutline charges the Equal Shares amounts.

Measured, not guaranteed: a full solve and audit of 60 epics and 10 teams
takes a median of about 15 ms on a laptop (worst seen about 63 ms); each trim
target takes up to about 20 solves (roughly 0.2 s per deferred epic).

## Repository layout

| Path | What it is |
| --- | --- |
| `src/engine/` | Exact rationals, the Equal Shares solver over the Blocks graph, fairness audit, trim targets, budget curve |
| `src/adapters/` | Jira REST v3 and Confluence REST v2 calls, all as the signed-in user |
| `src/services/` | UI resolver handlers, Rovo/MCP actions, storage, privacy job |
| `src/frontend/` | The planning board and the issue panel (React, no external assets) |
| `src/presets/` | Four example plans with made-up numbers |
| `scripts/verify_mes_parity.py` | Independent Python reference and 150-round parity check |
| `scripts/generate-notices.mjs` | Builds the third-party licence notices from node_modules |
| `docs/engine-spec.md` | The algorithm both implementations follow |
| `JUDGE_TESTING_GUIDE.md` | Step-by-step walkthroughs |

## Build and check

```sh
npm install
npm run check   # typecheck, build both UIs, tests, Python parity, forge lint
```

`forge lint` needs the registered app id in `manifest.yml` and a signed-in
Forge CLI. Third-party licences are listed in
[THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt); regenerate with
`node scripts/generate-notices.mjs`.
