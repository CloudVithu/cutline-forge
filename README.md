# Cutline for Jira & Confluence

Cutline helps business teams agree on a fair quarterly budget cutline across
Jira epics. When Marketing, Sales, Customer Support, HR, Legal and Finance
bring $1.8M of "P0 Critical" epics to a $900K planning meeting, Cutline:

- gives every team a fair share of the budget, so a loud majority cannot
  take everything and score inflation buys nothing;
- splits shared epic costs to the exact cent across the teams that want them;
- always funds required Jira "Blocks" prerequisites with the epics that need
  them;
- tells the owner of a deferred epic exactly how much scope to trim to make
  the cut, or the real reason trimming will not help.

The method is the Method of Equal Shares (Peters and Skowron) adapted to
dependency graphs, computed with exact rational arithmetic. Shapley cost
splits and an EJR+ style coalition check are reported as an audit. This is a
calculation aid, not legal, accounting or financial advice. The built-in
examples use made-up numbers.

## Phase 1 contents

| Path | What it is |
| --- | --- |
| `src/engine/` | Exact `bigint` rationals, MES-DAG solver, fairness audit, counterfactuals |
| `src/presets/` | Four example planning rounds |
| `src/services/actions.ts` | The five Rovo agent / MCP actions |
| `src/index.ts` | Forge function handlers |
| `src/frontend/` | Jira global/project page and issue panel (React) |
| `scripts/verify_mes_parity.py` | Independent Python `fractions` reference and 150-round parity check |
| `docs/engine-spec.md` | The canonical algorithm both implementations follow |

## Commands

```sh
npm install
npm run check   # typecheck, 549 tests, Python parity, UI build, forge lint
```

`forge lint` needs a registered app id in `manifest.yml` (run `forge
register` once). Everything runs on Atlassian: no external network egress.
