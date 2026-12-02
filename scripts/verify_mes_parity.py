#!/usr/bin/env python3
"""Independent Python reference for the Cutline MES-DAG engine.

Implements docs/engine-spec.md with plain fractions.Fraction arithmetic and
a full re-evaluation of every candidate at every step (none of the
TypeScript engine's speed-ups). Generates 150 seeded random planning rounds,
runs the TypeScript engine once on the whole batch through a subprocess, and
compares funded ids, selection steps, bundle keys, exact prices, exact
shares, whole-cent co-pays, penny conservation and Shapley splits.

Exit code 0 only when there are 0 mismatches.

Standard library only.
"""
import json
import math
import os
import random
import subprocess
import sys
import time
from fractions import Fraction
from itertools import combinations
from multiprocessing import Pool

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ROUNDS = 150
BASE_SEED = 20261202


def frac_str(x):
    x = Fraction(x)
    return f"{x.numerator}/{x.denominator}"


# ---------------------------------------------------------------------------
# Reference engine
# ---------------------------------------------------------------------------

class Ref:
    # Deliberate bugs used only by the sensitivity controls in main().
    MUTANTS = ("flip_utility_tiebreak", "no_hubs", "hamilton_ties_reversed")

    def __init__(self, rnd, mutant=None):
        self.mutant = mutant
        self.rnd = rnd
        self.D = [d["id"] for d in rnd["departments"]]
        self.share = {d["id"]: d["budgetShareCents"] for d in rnd["departments"]}
        self.items = rnd["initiatives"]
        self.P = [x["id"] for x in self.items]
        self.by_id = {x["id"]: x for x in self.items}
        self.cost = {x["id"]: x["costCents"] for x in self.items}
        self.direct = {x["id"]: set(x["blockedByIds"]) for x in self.items}
        self.group = {x["id"]: (x.get("optionGroupId") or None) for x in self.items}
        self.pools = rnd["capacityPools"]
        self.demand = {
            x["id"]: {k["id"]: (x.get("capacityDemands") or {}).get(k["id"], 0) for k in self.pools}
            for x in self.items
        }
        self.total = rnd["totalBudgetCents"]

    # -- dependency graph -------------------------------------------------
    def find_cycle(self):
        """Returns a list of ids on some cycle, or None (simple DFS)."""
        color = {p: 0 for p in self.P}
        stack = []

        def dfs(p):
            color[p] = 1
            stack.append(p)
            for q in sorted(self.direct[p]):
                if color[q] == 1:
                    return stack[stack.index(q):]
                if color[q] == 0:
                    found = dfs(q)
                    if found:
                        return found
            stack.pop()
            color[p] = 2
            return None

        for p in sorted(self.P):
            if color[p] == 0:
                found = dfs(p)
                if found:
                    return found
        return None

    def build(self):
        self.anc = {}

        def ancestors(p):
            if p in self.anc:
                return self.anc[p]
            out = set()
            for q in self.direct[p]:
                out.add(q)
                out |= ancestors(q)
            self.anc[p] = out
            return out

        sys.setrecursionlimit(10000)
        for p in self.P:
            ancestors(p)
        norm = self.rnd["normalizeBallots"]
        self.u = {}
        for d in self.D:
            tot = sum(x["rawDepartmentPoints"].get(d, 0) for x in self.items)
            for x in self.items:
                r = x["rawDepartmentPoints"].get(d, 0)
                if norm:
                    self.u[(d, x["id"])] = Fraction(r, tot) if tot > 0 else Fraction(0)
                else:
                    self.u[(d, x["id"])] = Fraction(r)
        self.total_u = {p: sum(self.u[(d, p)] for d in self.D) for p in self.P}

    def supported(self, p):
        return self.total_u[p] > 0

    def closure(self, p, W):
        return {q for q in (self.anc[p] | {p}) if q not in W}

    def fits(self, X, W):
        both = W | X
        if sum(self.cost[x] for x in both) > self.total:
            return False
        for k in self.pools:
            if sum(self.demand[x][k["id"]] for x in both) > k["maxUnits"]:
                return False
        seen = set()
        for x in both:
            g = self.group[x]
            if g is None:
                continue
            if g in seen:
                return False
            seen.add(g)
        return True

    # -- pricing ------------------------------------------------------------
    def price(self, S, b):
        C = Fraction(sum(self.cost[x] for x in S))
        U = {d: sum((self.u[(d, x)] for x in S), Fraction(0)) for d in self.D}
        A = [d for d in self.D if U[d] > 0 and b[d] > 0]
        if not A or sum(b[d] for d in A) < C:
            return None
        A.sort(key=lambda d: (b[d] / U[d], d))
        locked = Fraction(0)
        for k, d in enumerate(A):
            rest = sum(U[e] for e in A[k:])
            rho = (C - locked) / rest
            if rho <= b[d] / U[d]:
                pay = {e: Fraction(0) for e in self.D}
                for e in A:
                    pay[e] = min(b[e], rho * U[e])
                assert sum(pay.values()) == C
                return rho, pay, U, C
            locked += b[d]
        raise AssertionError("no price found")

    # -- one pass -------------------------------------------------------------
    def run(self, lam):
        b = {d: Fraction(self.share[d]) * lam for d in self.D}
        W = set()
        recs = {}
        step = 0
        while True:
            cands = {}

            def add(S, key):
                fz = frozenset(S)
                if fz not in cands or key < cands[fz]:
                    cands[fz] = key

            for p in self.P:
                if p in W or not self.supported(p):
                    continue
                S = self.closure(p, W)
                if self.fits(S, W):
                    add(S, "single:" + p)
            for q in self.P:
                if q in W or self.mutant == "no_hubs":
                    continue
                desc = [c for c in self.P if c not in W and q in self.anc[c]]
                if len(desc) < 2:
                    continue
                children = [
                    c for c in self.P
                    if c not in W and self.supported(c) and q in self.direct[c]
                    and self.fits(self.closure(c, W), W)
                ]
                children.sort(key=lambda c: (-self.total_u[c], c))
                S = set()
                added = 0
                for c in children:
                    T = S | self.closure(c, W)
                    if self.fits(T, W):
                        S = T
                        added += 1
                if added >= 2:
                    add(S, "hub:" + q)
            best = None
            for fz, key in cands.items():
                pr = self.price(fz, b)
                if pr is None:
                    continue
                rho, pay, U, C = pr
                util = sum(U.values())
                if self.mutant == "flip_utility_tiebreak":
                    util = -util
                sort_key = (rho, -util, C, ",".join(sorted(fz)))
                if best is None or sort_key < best[0]:
                    best = (sort_key, fz, key, rho, pay, C)
            if best is None:
                break
            step += 1
            _, S, key, rho, pay, C = best
            for x in S:
                cx = Fraction(self.cost[x])
                item_pay = {d: (pay[d] * cx / C if C > 0 else Fraction(0)) for d in self.D}
                recs[x] = {"step": step, "bundleKey": key, "rho": rho, "pay": item_pay}
            for d in self.D:
                b[d] -= pay[d]
            W |= set(S)
        return W, recs

    def solve(self):
        cyc = self.find_cycle()
        if cyc:
            return {"ok": False, "code": "DEPENDENCY_CYCLE", "cycle": cyc}
        self.build()
        lam = Fraction(1)
        W, recs = self.run(lam)
        if self.rnd["enableCompletion"]:
            for pct in range(105, 401, 5):
                if not any(
                    p not in W and self.supported(p) and self.fits(self.closure(p, W), W) for p in self.P
                ):
                    break
                W2, recs2 = self.run(Fraction(pct, 100))
                if W2 > W:
                    W, recs, lam = W2, recs2, Fraction(pct, 100)
        order = sorted(W, key=lambda x: (recs[x]["step"], x))
        funded = []
        for x in order:
            r = recs[x]
            exact = [r["pay"][d] for d in self.D]
            cents = hamilton(exact, self.cost[x], self.D, reverse_ties=self.mutant == "hamilton_ties_reversed")
            funded.append({
                "id": x,
                "step": r["step"],
                "bundleKey": r["bundleKey"],
                "rho": frac_str(r["rho"]),
                "exact": {d: frac_str(r["pay"][d]) for d in self.D},
                "copay": {d: cents[i] for i, d in enumerate(self.D)},
            })
        return {
            "ok": True,
            "fundedIds": order,
            "endowmentMultiplier": frac_str(lam),
            "funded": funded,
            "shapley": self.shapley(order),
        }

    # -- Shapley ------------------------------------------------------------
    def shapley(self, funded_ids):
        out = {}
        for p in funded_ids:
            x = self.by_id[p]
            cost = x["costCents"]
            est = x.get("estimatedDepartmentBenefitCents") or {}
            ben_players = [d for d in self.D if est.get(d, 0) > 0]
            if len(ben_players) >= 2:
                game = "benefit"
                players = ben_players
                benefit = {d: Fraction(est[d]) for d in players}
            else:
                players = [d for d in self.D if self.u[(d, p)] > 0]
                if len(players) < 2:
                    continue
                game = "utility"
                tot = sum(self.u[(d, p)] for d in players)
                benefit = {d: Fraction(cost) * self.u[(d, p)] / tot for d in players}
            k = len(players)

            def v(T):
                return min(Fraction(cost), sum((benefit[d] for d in T), Fraction(0)))

            phi = {}
            for i in players:
                others = [d for d in players if d != i]
                acc = Fraction(0)
                for s in range(k):
                    w = Fraction(math.factorial(s) * math.factorial(k - s - 1), math.factorial(k))
                    for T in combinations(others, s):
                        acc += w * (v(T + (i,)) - v(T))
                phi[i] = acc
            covered = v(tuple(players))
            assert covered.denominator == 1
            assert sum(phi.values()) == covered
            cents = hamilton([phi[d] for d in players], covered.numerator, players)
            out[p] = {
                "initiativeId": p,
                "game": game,
                "playerDeptIds": players,
                "coveredCents": covered.numerator,
                "exactShareCentsByDept": {d: (frac_str(phi[d]) if d in phi else "0/1") for d in self.D},
                "roundedShareCentsByDept": {d: (cents[players.index(d)] if d in phi else 0) for d in self.D},
            }
        return out


def hamilton(exact, target, ids, reverse_ties=False):
    base = [math.floor(e) for e in exact]
    rem = target - sum(base)
    assert 0 <= rem <= len(ids)
    fr = [e - f for e, f in zip(exact, base)]
    if reverse_ties:
        order = sorted(range(len(ids)), key=lambda i: (-fr[i], [-ord(ch) for ch in ids[i]]))
    else:
        order = sorted(range(len(ids)), key=lambda i: (-fr[i], ids[i]))
    out = list(base)
    for i in order[:rem]:
        out[i] += 1
    assert sum(out) == target
    return out


# ---------------------------------------------------------------------------
# Random round generator
# ---------------------------------------------------------------------------

TEAM_NAMES = ["ops", "HR", "legal", "Mkt", "sales", "cs", "fin", "eng", "data", "it", "pm", "Rev"]


def make_round(i):
    rng = random.Random(BASE_SEED + i)
    n = rng.randint(2, 10)
    p_count = rng.randint(5, 25)
    teams = rng.sample(TEAM_NAMES, n)
    style = rng.choice(["sparse", "dense", "none"])
    density = rng.choice([0.2, 0.35, 0.5, 0.8])
    pools = [
        {"id": f"pool{k}", "name": f"Pool {k}", "unitLabel": "weeks", "maxUnits": rng.randint(2, 15)}
        for k in range(rng.choice([0, 0, 1, 2]))
    ]
    items = []
    for k in range(p_count):
        pid = f"EP{k + 1}"  # unpadded on purpose: "EP10" sorts before "EP2"
        blocked = []
        if k > 0 and style == "sparse":
            for _ in range(2):
                if rng.random() < 0.35:
                    q = f"EP{rng.randint(1, k)}"
                    if q not in blocked:
                        blocked.append(q)
        elif k > 0 and style == "dense":
            blocked = [f"EP{q + 1}" for q in range(k) if rng.random() < 0.12]
        pts = {}
        for t in teams:
            if rng.random() < density:
                pts[t] = rng.choice([1, 1, 2, 3, 5, 8, 10, 20, 100])
        cost = rng.choice([rng.randint(1, 60) * 1000_00, rng.randint(1, 60) * 1000_00 + rng.randint(1, 99), rng.randint(1, 5_000_000)])
        if rng.random() < 0.03:
            cost = 0
        x = {
            "id": pid,
            "issueKey": f"PAR-{k + 1}",
            "title": f"Parity epic {k + 1}",
            "primaryDepartmentId": rng.choice(teams),
            "costCents": cost,
            "blockedByIds": blocked,
            "rawDepartmentPoints": pts,
        }
        if pools and rng.random() < 0.4:
            x["capacityDemands"] = {pl["id"]: rng.randint(0, 5) for pl in pools if rng.random() < 0.7}
        if rng.random() < 0.2:
            x["optionGroupId"] = rng.choice(["grpA", "grpB"])
        if rng.random() < 0.4:
            x["estimatedDepartmentBenefitCents"] = {t: rng.randint(0, cost) for t in pts if rng.random() < 0.9}
        if rng.random() < 0.5:
            x["goalId"] = rng.choice(["g1", "g2", "g3"])
        items.append(x)
    # Exact ties: clone a few epics under new ids.
    for _ in range(rng.choice([0, 0, 1, 2])):
        src = rng.choice(items)
        clone = json.loads(json.dumps(src))
        clone["id"] = f"EP{len(items) + 1}"
        clone["issueKey"] = f"PAR-{len(items) + 1}"
        clone["blockedByIds"] = list(src["blockedByIds"])
        items.append(clone)
    # Zero-vote edge case: one team gives no points at all.
    if rng.random() < 0.2:
        silent = rng.choice(teams)
        for x in items:
            x["rawDepartmentPoints"].pop(silent, None)
    total_cost = sum(x["costCents"] for x in items)
    total = int(total_cost * rng.uniform(0.15, 0.9))
    weights = [rng.randint(0, 10) for _ in teams]
    if sum(weights) == 0:
        weights[0] = 1
    shares = [total * w // sum(weights) for w in weights]
    shares[weights.index(max(weights))] += total - sum(shares)
    return {
        "roundId": f"parity-{i}",
        "title": f"Parity round {i}",
        "source": "live",
        "totalBudgetCents": total,
        "normalizeBallots": rng.random() < 0.8,
        "enableCompletion": rng.random() < 0.85,
        "departments": [
            {"id": t, "name": t.upper(), "budgetShareCents": shares[j]} for j, t in enumerate(teams)
        ],
        "capacityPools": pools,
        "initiatives": items,
    }


def make_cycle_round(i):
    rnd = make_round(10_000 + i)
    ids = [x["id"] for x in rnd["initiatives"]]
    a, b = ids[0], ids[1]
    by = {x["id"]: x for x in rnd["initiatives"]}
    if a not in by[b]["blockedByIds"]:
        by[b]["blockedByIds"].append(a)
    by[a]["blockedByIds"] = [b]
    rnd["roundId"] = f"parity-cycle-{i}"
    return rnd


# ---------------------------------------------------------------------------
# Driver
# ---------------------------------------------------------------------------

def solve_ref(rnd):
    return Ref(rnd).solve()


def solve_mutant(args):
    rnd, mutant = args
    return Ref(rnd, mutant).solve()


def is_cycle(rnd, ids):
    by = {x["id"]: x for x in rnd["initiatives"]}
    if not ids:
        return False
    # ids are in blocking order: each blocks the next, and the last blocks the first.
    for j, q in enumerate(ids):
        p = ids[(j + 1) % len(ids)]
        if q not in by[p]["blockedByIds"]:
            return False
    return True


def compare(i, rnd, ref, ts):
    problems = []
    if ref["ok"] != ts["ok"]:
        return [f"ok differs: python={ref['ok']} ts={ts['ok']} ({ts.get('code')})"]
    if not ref["ok"]:
        if ts["code"] != "DEPENDENCY_CYCLE":
            problems.append(f"code differs: {ts['code']}")
        if not is_cycle(rnd, ts.get("cycleIds") or []):
            problems.append(f"TypeScript cycleIds are not a cycle: {ts.get('cycleIds')}")
        return problems
    if ref["fundedIds"] != ts["fundedIds"]:
        problems.append(f"fundedIds differ:\n    python={ref['fundedIds']}\n    ts    ={ts['fundedIds']}")
        return problems
    if ref["endowmentMultiplier"] != ts["endowmentMultiplier"]:
        problems.append(f"multiplier differs: {ref['endowmentMultiplier']} vs {ts['endowmentMultiplier']}")
    cost = {x["id"]: x["costCents"] for x in rnd["initiatives"]}
    for a, b in zip(ref["funded"], ts["funded"]):
        for field in ("id", "step", "bundleKey", "rho", "exact", "copay"):
            if a[field] != b[field]:
                problems.append(f"{a['id']}.{field} differs: python={a[field]} ts={b[field]}")
        if sum(b["copay"].values()) != cost[b["id"]]:
            problems.append(f"{b['id']} copays sum to {sum(b['copay'].values())}, cost is {cost[b['id']]}")
    if ref["shapley"] != ts["shapley"]:
        problems.append("Shapley splits differ")
    return problems


def main():
    t0 = time.time()
    build = subprocess.run(
        [os.path.join(ROOT, "node_modules", ".bin", "vite"), "build", "--config", "vite.parity.config.ts"],
        cwd=ROOT, capture_output=True, text=True,
    )
    if build.returncode != 0:
        print(build.stdout, build.stderr)
        print("FAILED: could not build the TypeScript parity runner")
        return 1
    rounds = [make_round(i) for i in range(ROUNDS - 5)] + [make_cycle_round(i) for i in range(5)]
    proc = subprocess.run(
        ["node", os.path.join(ROOT, ".parity-build", "parity-runner.js")],
        input=json.dumps({"rounds": rounds}), capture_output=True, text=True, cwd=ROOT,
    )
    if proc.returncode != 0:
        print(proc.stderr)
        print("FAILED: TypeScript runner exited with", proc.returncode)
        return 1
    ts_results = json.loads(proc.stdout)["results"]
    if len(ts_results) != len(rounds):
        print(f"FAILED: expected {len(rounds)} results, got {len(ts_results)}")
        return 1
    with Pool(min(4, os.cpu_count() or 1)) as pool:
        ref_results = pool.map(solve_ref, rounds, chunksize=1)

    mismatches = 0
    funded_total = 0
    copays_checked = 0
    shapley_checked = 0
    for i, (rnd, ref, ts) in enumerate(zip(rounds, ref_results, ts_results)):
        problems = compare(i, rnd, ref, ts)
        if ts.get("ok"):
            funded_total += len(ts["fundedIds"])
            copays_checked += len(ts["funded"])
            shapley_checked += len(ts["shapley"])
        if problems:
            mismatches += 1
            print(f"MISMATCH in {rnd['roundId']}:")
            for line in problems[:8]:
                print("  -", line)
    cycles = sum(1 for r in ref_results if not r["ok"])

    # Coverage: which engine paths the random rounds actually exercised.
    ok_pairs = [(rnd, ts) for rnd, ts in zip(rounds, ts_results) if ts.get("ok")]
    cover = {
        "rounds with a hub bundle funded": sum(any(f["bundleKey"].startswith("hub:") for f in ts["funded"]) for _, ts in ok_pairs),
        "rounds where completion raised the multiplier": sum(ts["endowmentMultiplier"] != "1/1" for _, ts in ok_pairs),
        "rounds with a multi-epic bundle": sum(len({f["step"] for f in ts["funded"]}) < len(ts["funded"]) for _, ts in ok_pairs),
        "rounds without ballot normalization": sum(not rnd["normalizeBallots"] for rnd, _ in ok_pairs),
        "rounds without completion": sum(not rnd["enableCompletion"] for rnd, _ in ok_pairs),
        "rounds with capacity pools": sum(bool(rnd["capacityPools"]) for rnd, _ in ok_pairs),
        "rounds with option groups": sum(any(x.get("optionGroupId") for x in rnd["initiatives"]) for rnd, _ in ok_pairs),
        "funded zero-cost epics": sum(1 for rnd, ts in ok_pairs for f in ts["funded"] if sum(f["copay"].values()) == 0),
        "Shapley benefit games": sum(1 for _, ts in ok_pairs for v in ts["shapley"].values() if v["game"] == "benefit"),
        "Shapley utility games": sum(1 for _, ts in ok_pairs for v in ts["shapley"].values() if v["game"] == "utility"),
    }
    for k, v in cover.items():
        print(f"  coverage: {v} {k}")

    # Sensitivity controls: the comparison must catch a tampered result and
    # each deliberately wrong reference variant. Otherwise 0 mismatches
    # would prove nothing.
    controls_ok = True
    for rnd, ref, ts in zip(rounds, ref_results, ts_results):
        if ts.get("ok") and ts["funded"]:
            tampered = json.loads(json.dumps(ts))
            cp = tampered["funded"][0]["copay"]
            a, b = list(cp)[:2]
            cp[a] += 1
            cp[b] -= 1
            caught = bool(compare(0, rnd, ref, tampered))
            print(f"  control: tampered co-pay {'caught' if caught else 'NOT caught'}")
            controls_ok &= caught
            break
    with Pool(min(4, os.cpu_count() or 1)) as pool:
        for mutant in Ref.MUTANTS:
            mutant_results = pool.map(solve_mutant, [(r, mutant) for r in rounds], chunksize=1)
            hits = sum(1 for rnd, mr, ts in zip(rounds, mutant_results, ts_results) if compare(0, rnd, mr, ts))
            print(f"  control: mutant '{mutant}' differs from TypeScript in {hits} rounds")
            controls_ok &= hits > 0
    if not controls_ok:
        print("FAILED: a sensitivity control did not trigger, so the comparison is not trustworthy")
        return 1

    print(
        f"Parity: {mismatches} / {len(rounds)} rounds mismatched "
        f"({cycles} dependency-cycle rounds, {funded_total} funded epics, "
        f"{copays_checked} penny-exact co-pay splits, {shapley_checked} Shapley splits compared) "
        f"in {time.time() - t0:.1f}s"
    )
    return 1 if mismatches else 0


if __name__ == "__main__":
    sys.exit(main())
