# Cutline engine specification (canonical)

This is the rule set that both the TypeScript engine (`src/engine/`) and the
independent Python reference (`scripts/verify_mes_parity.py`) implement.
`npm run test:parity` compares them on 150 random rounds.

Plain-English summary: every team gets a fair share of the budget. Epics are
funded one bundle at a time, always picking the bundle that the teams who
want it can pay for at the lowest price per unit of their priority. Teams pay
in proportion to how much they want the bundle, and a team that runs out of
money stops paying. Required "Blocks" prerequisites are always funded with
(or before) the epic that needs them. This is the Method of Equal Shares
(Peters and Skowron) adapted to dependency graphs; we call it MES-DAG.

Nothing here is a legal or accounting certification. It is a deterministic
calculation that anyone can re-run and check.

## 1. Input checks

- 1 to 12 teams, 0 to 4 capacity pools, 1 to 80 initiatives.
- Ids use only `A-Z a-z 0-9 . _ : -` (1 to 64 characters), so every sort
  below is plain ASCII order and Node and Python agree.
- Money is whole cents, 0 to 100,000,000,000 ($1B). Points are whole numbers,
  0 to 1,000,000,000. Capacity units are whole numbers.
- Team shares must add up exactly to the total budget.
- `blockedByIds` must name existing initiatives and form no cycle. A cycle
  returns `ok: false, code: DEPENDENCY_CYCLE` with the cycle's ids and no
  snapshot code.

## 2. Utilities

`T_i` is the sum of team i's raw points over all initiatives.

- `normalizeBallots = true`: `u[i][p] = raw[i][p] / T_i` (0 when `T_i = 0`).
  Multiplying all of one team's points by 10 changes nothing.
- `normalizeBallots = false`: `u[i][p] = raw[i][p]`.

An initiative is **supported** when `sum_i u[i][p] > 0`.

`anc(p)` is every initiative reachable through `blockedByIds`. For a funded
set `W`, the closure of p is `S_p = (anc(p) + {p}) - W`.

## 3. Real-world feasibility

A set X of unfunded initiatives fits on top of W when:

- total cost of `W + X` is at most the total budget;
- for every capacity pool, total demand of `W + X` is at most its size;
- no option group appears twice in `W + X`.

## 4. One MES-DAG pass at endowment multiplier lambda

Start with `b[i] = budgetShareCents[i] * lambda` and `W` empty. Repeat:

1. **Single bundles.** For every unfunded *supported* p whose closure `S_p`
   fits: candidate `S_p`, key `single:<p.id>`.
2. **Hub bundles.** For every unfunded q that is an ancestor of at least 2
   unfunded initiatives: take the unfunded, *supported* direct dependents c
   of q whose closure fits. Sort them by total utility `sum_i u[i][c]`
   (largest first), then id. Starting from an empty set, add each child's
   closure if the union still fits. If at least 2 children were added, the
   union is a candidate with key `hub:<q.id>`.
3. **Deduplicate** candidates with the same member set, keeping the smallest
   key (ASCII).
4. **Price** each candidate S. `C` = total cost, `U_i` = sum of `u[i][x]` over
   members. Active teams `A = {i : U_i > 0 and b[i] > 0}`. If A is empty or
   `sum_{A} b[i] < C`, S is unaffordable. Otherwise sort A by
   `tau_i = b[i] / U_i` (then team id) and take the first k with
   `rho_k = (C - sum_{j<k} b[j]) / sum_{j>=k} U_j <= tau_k`. Then
   `rho = rho_k`, teams before k pay their whole budget, and teams from k
   on pay `rho * U_i`. Payments add up to exactly C.
   Only teams with money left can back a bundle, so with a $0 budget
   nothing is funded, not even a free epic.
5. **Pick** the affordable candidate with the smallest rho; ties go to larger
   `sum over all teams of U_i`, then smaller C, then the smaller sorted
   member list joined by `,`. Stop when nothing is affordable.
6. **Pay.** Team i's exact share of member x is `pay[i] * cost(x) / C`.
   Subtract `pay[i]` from `b[i]`, add the members to W. The step number,
   bundle key and rho are recorded for every member.

Only supported initiatives can be the target of a bundle. An initiative with
no points from any team is funded only when a supported initiative needs it
as a blocker. (This is a deliberate tightening of the original Phase 1 brief,
which also allowed unsupported epics to ride along inside bundles.)

## 5. Completion (when `enableCompletion = true`)

Run a pass at lambda = 1 and call it best. Then for lambda = 105/100,
110/100, ..., 400/100: stop if no unfunded supported initiative's closure
fits on top of best; otherwise run a pass, and if its funded set is a strict
superset of best's, it becomes best.

## 6. Whole cents

For each funded x, the exact shares are rounded with controlled Hamilton
rounding to whole cents that add up to `cost(x)`: floor everything, then give
the leftover cents one at a time to the largest fractional parts, ties to the
smaller team id.

Funded ids are listed by step, then id.

## 7. Shapley cost split (audit only)

For a funded initiative with at least 2 teams having a positive benefit
estimate, players are those teams and `v(T) = min(cost, sum of benefits in
T)`. Otherwise, with at least 2 teams having positive utility, players are
those teams and team i's benefit is `cost * u[i][p] / sum_j u[j][p]`. The
Shapley value is the exact average marginal contribution over all orders
(computed over all 2^k subsets). Whole cents use the same Hamilton rounding
with target `v(all players)`.

## 8. Coalition check (EJR+ style, audit only)

For every unfunded supported epic p, take T = p plus its unfunded blockers,
and keep it only if T could be funded on its own (budget, pools, option
groups). For every non-empty group S of teams (all 2^n - 1) whose combined
fair share covers cost(T) and whose members all value T, report:

- a zero-utility group when every member got nothing from the plan;
- an under-represented group when every member would still value T more than
  what it got even after adding any single epic of T (up to one epic).

This is a check we run and report, not a guarantee. On 300 random test rounds
Cutline plans were flagged twice (both zero-utility groups); all four built-in
examples pass.

## 9. Snapshot code

SHA-256 hex of canonical JSON (sorted object keys, arrays in order) of
`{round, fundedIds, copayCentsByDept}`, issued only when the plan is valid and
funds at least one initiative.

## 10. Implementation notes that do not change results

The TypeScript engine keeps budgets over a common denominator, re-prices
candidates lazily (a bundle's price never falls while its members stay the
same), and stops a completion pass early once it provably cannot end as a
strict superset of the current best. The Python reference does none of this.
