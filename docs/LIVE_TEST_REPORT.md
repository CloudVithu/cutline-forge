# Cutline for Jira & Confluence - live test report

This report records the live smoke test of Cutline on a real Atlassian Cloud
site, for external review. It is updated after every test step: what was
checked, what was expected, what was seen, every issue found, and how each
issue was fixed and verified.

| Item | Value |
|---|---|
| App | Cutline for Jira & Confluence (Forge app, "Cutline budget planner") |
| Environment | Forge `development`, app version 2.4.0 |
| Test site | one-atlas-oplj.atlassian.net (Jira and Confluence) |
| Code under test | commit `a47cdd1` (Phase 4), deployed 2026-12-03 |
| Browser | Firefox on Ubuntu, page zoom 90%, Jira dark theme |
| Tester | App author (manual clicks); log review and fixes by the development assistant |
| Report started | 2026-12-06 |

## 1. Summary

| Step | What it covers | Status |
|---|---|---|
| 0 | Install on Jira and Confluence, sign-in | PASS |
| 1 | 60-second tour on the built-in Q3 example (no Jira changes) | PASS (slider re-tested and confirmed) |
| 2 | Create sample epics in a Jira project, scan it, epic funding panel | PASS with issues (LT-11 to LT-17; LT-12 high) |
| 3 | Shared project cutline, team ballot, sync labels and comments to Jira | PASS with issues (LT-18, LT-19, LT-20) |
| 4 | Confluence: publish a decision page, import a planning page (full URL and short link) | PASS with issues (LT-21; LT-02 confirmed live, fixed locally) |
| 5 | Rovo agent and MCP server (optional; needs Rovo on the site) | PASS: Rovo agent (LT-22) and external MCP client (LT-24) |

Issues: 26 found. 11 are closed: 9 confirmed fixed on the live site in the
2.5.0 re-test, including the high-severity LT-12, plus LT-03 and LT-06,
which were not defects. 7 are deployed in 2.5.0 with passing automated tests
but were not re-checked by hand. 2 judge-guide fixes are written. 4
low-severity items are open on purpose: LT-07, LT-08, LT-09 and LT-19.
LT-25 and LT-26, found in the re-test, are fixed in 2.6.0 (not yet
re-checked by hand). See sections 4 and 5.

## 2. Pre-test checks (before the live clicks)

### 2.1 Automated gate on the code under test

`npm run check` runs type checking, the UI build, the unit and integration
tests, the Python parity check of the budget engine, and `forge lint`.

| Run | Result |
|---|---|
| Commit `a47cdd1` (deployed build) | PASS: 1074 tests, parity PASS, forge lint clean |
| Working tree with the fixes in section 4 (2026-12-03) | PASS: 1077 tests, parity PASS, forge lint clean |

### 2.2 Install (Step 0)

| Check | Expected | Observed | Result |
|---|---|---|---|
| `forge deploy -e development` | Deploy accepted | Version 2.4.0 deployed | PASS |
| Install on Jira | Installed, up to date | Installed, "Up-to-date" | PASS |
| Install on Confluence | Installed, up to date | Installed, "Up-to-date" | PASS |
| `forge logs -e development` after install | No errors | Empty | PASS |
| Sign in and open Jira > Apps > Cutline budget planner | Start screen loads | Start screen loads, follows Jira dark theme (screenshot 06-43-18) | PASS |

Note: on 2026-12-06 at the start of the session `forge logs -e
development` failed with a network error ("fetch failed"). After Step 5 it
ran (exit 0) and returned no log lines for the last 4 hours, nor for 7 days.
That is not evidence of zero errors: the resolvers catch every error and
return it to the screen without logging it, and the only log line in the
app is the weekly privacy job, which had not run yet (LT-23). The evidence
for "no errors" is the screens: no "Cutline could not finish" or "took
longer than" message appeared in any step.

## 3. Live test steps

### Step 1 - 60-second tour (built-in Q3 example, no Jira changes)

Date: 2026-12-06, 06:43 to 06:49. Screenshots are named by time,
"Screenshot From 2026-12-06 HH-MM-SS.png".

| # | Action | Expected | Observed | Screenshot | Result |
|---|---|---|---|---|---|
| 1.1 | Click **Load Q3 example ($900K)** | Headline "10 of 16 epics funded, $888,000 of $900,000 used." | Exactly that headline; goal chips and the Legal review pool (6 / 8 weeks) shown; cost-split bars per epic | 06-45-24 | PASS |
| 1.2 | Click **Compare with naive voting** | Naive side: HR and Legal get nothing, CS-401 killed by even-split veto, MKT-201 funded without blocker OPS-101. Cutline side fixes each | All four naive problems listed; three "Fixed" lines on the Cutline side; MKT-201 marked "No blocker OPS-101" in the naive ranking | 06-45-32 | PASS |
| 1.3 | Click **Cutline fair split** | Back to the fair-split table | Back to the table | 06-45-58 | PASS |
| 1.4 | Below the cutline, HR-108: **Try $48,749.00 on my copy** | HR-108 funded; HR-109 drops out; spend $748,749 | Notice "HR-108 went from $95,000 to $48,749 and is now funded ... Nothing was changed in Jira."; headline "9 of 16 epics funded, $748,749 of $900,000 used."; HR-108 funded at $48,749 | 06-46-58, 06-47-11 | PASS |
| 1.5 | Click **Undo** | Back to 10 of 16, $888,000 | "Undone: your working copy is back to the previous version."; 10 of 16, $888,000 | 06-47-19 | PASS |
| 1.6 | Drag **Budget envelope** slider and let go | Live preview while dragging; the change applies on release; Undo works | First run: preview "At 94%: $846,000, 8 of 16 funded, $703,000 spent" and "Recalculating..."; 8 s later back at $900,000 with Undo greyed out, so not conclusive (LT-06). Re-test below (1.6a to 1.6c) | 06-48-03, 06-48-11 | PASS after re-test |
| 1.6a | Re-test: drag slider to 86% of $900,000, let go, wait | Headline changes to the new budget | Headline "8 of 16 epics funded, $703,000 of $774,000 used."; exact budget box shows 774000; Undo enabled | 06-56-47 | PASS |
| 1.6b | Drag again to 86% (of the new $774,000), watch the preview | Preview before release; goals that lose everything are flagged | "Recalculating..." with preview "At 86%: $665,640, 6 of 16 funded, $480,000 spent" and a red chip "Goals left with nothing: Hire and grow great managers"; controls disabled while it runs | 06-56-55 | PASS |
| 1.6c | Let go | Applied, with a clear notice and Undo | Notice "Budget set to $665,640 (86% of $774,000); team shares scaled to the cent."; headline "6 of 16 epics funded, $480,000 of $665,640 used."; goal chip "Hire and grow great managers: nothing funded" shown in red | 06-57-02 | PASS |
| 1.7 | **Team priorities and voting**: pick a team, view points | Team chips, fair share and point totals; points table | Six team chips; "Marketing has a fair share of $200,000 and gave 540 priority points"; points table with funded badges | 06-48-28, 06-48-47 | PASS |
| 1.8 | Pick Sales, click **Test 10x score inflation** | With Normalize team points on: same funded epics, $0.00 co-pay change | Notice "Sales's points were multiplied by 10 on your copy."; Sales total 4300; result "the funded epics are the same and co-pays changed by $0.00. Inflating scores buys nothing."; still 10 of 16, $888,000 | 06-48-57, 06-49-05 | PASS |
| 1.9 | Click **Undo** | Sales points back to original | "Undone"; Sales back to 430 points | 06-49-38 | PASS |

Step 1 result: PASS, all checks. The slider re-test (1.6a to 1.6c) confirmed
that releasing the slider applies the new budget, and showed two behaviours
worth polishing (LT-08, LT-09).

### Step 2 - Sample epics in Jira, scan, epic funding panel

Result: PASS with issues. Creating sample epics, the live scan mechanics,
Blocks links and the epic funding panel all work. The scan of a freshly
seeded space does not reproduce the example's costs (LT-12, high).

Setup (07:04 to 07:06): test space created from Jira's sidebar (Spaces > +,
Kanban template). Name "Cutline Test", key **CUT**, **team-managed**, access
Open. Jira confirmed "Jira space successfully created"; the board opened
empty (To Do 0, In Progress 0, Done 0). Screenshots 07-05-52, 07-06-15,
07-06-29. The first attempt went to Atlassian Home > Projects by mistake
(LT-10).

A new team-managed space has no Budget, Cost or Story Points field on epics,
so the scan is expected to estimate costs (from priority, else a $50,000
default) and to list which costs were estimated.

| # | Action | Expected | Observed | Screenshot | Result |
|---|---|---|---|---|---|
| 2.1 | **Scan Jira project**; pick a project | Dialog lists the new space; explains that the scan reads as you and changes nothing | Dialog "Scan a Jira project" with "CUT - Cutline Test", budget 900000, optional JQL filter, **Load saved cutline**, **Scan project**, and "No epics yet? Create sample epics in Jira" with the Q3 example | 07-09-00 | PASS |
| 2.2 | **Create sample epics in Jira...** | A confirmation that says what will be written | "Create 16 sample epics in CUT? Cutline will create 16 real work items in CUT, labelled cutline-sample, and link their blockers. The numbers are made up for demos. You can delete them later in Jira." with **Cancel** / **Create 16 work items** | 07-09-06 | PASS |
| 2.3 | **Create 16 work items** | 16 epics created; working copy switches to them | "Created 16 sample work items (Epic) in CUT. They are labelled cutline-sample."; badge "Sample epics created in Jira"; plan 10 of 16, $888,000 of $900,000 (the example's numbers on the new keys). The notice also offers **Undo** (LT-11) | 07-09-46 | PASS (wording issue LT-11) |
| 2.4 | **Scan Jira project** > CUT, budget 900000 > **Scan project** | Reads the 16 epics as the user; real CUT keys; Blocks links honoured; costs read or estimated with notes | Notice "Scanned CUT: 16 of 16 epics funded, $800,000 of $900,000 used."; badge "Live Jira scan"; "3 notes about this plan" (collapsed). Keys CUT-1 to CUT-16 with the example's titles. Blocks link read correctly: CUT-2 (OPS-101) "Required by CUT-1". **But** every epic costs $50,000, so everything is funded and nothing is deferred; teams shown as "hr", "legal", "mkt", "fin", "cs", "sales"; Plan source box still shows the Q3 example (LT-12, LT-13, LT-14) | 07-11-13, 07-11-22, 07-11-39, 07-11-47, 07-11-50, 07-11-53 | PARTIAL: scan mechanics PASS, result FAIL |
| 2.5 | Open **3 notes about this plan** | Notes say which costs were estimated and how | "Every team starts with an equal share of the budget..."; "Cost for 16 work item(s) was estimated from priority (a placeholder cost): CUT-1, CUT-2, ... Edit these before deciding."; "Starting points come from Jira priority (Highest 5 down to Lowest 1)...". The estimate is disclosed, but every cost is the $50,000 default, not a priority-based amount (LT-15) | 07-14-33 | PASS (wording issue LT-15) |
| 2.6 | Click **Undo** once (workaround for LT-12) | Back to the plan saved when the sample epics were created | "Undone: your working copy is back to the previous version."; 10 of 16 funded, $888,000 spent, Undo greyed out. Badge still "Live Jira scan" and the scan's 3 notes still shown (LT-16) | 07-14-57 | PASS (display issue LT-16) |
| 2.7 | Open the Cutline Test board in Jira | Find the sample epics | Kanban board shows "No work items": Jira's team-managed Kanban board does not show epics as cards. Epics are opened by key instead (Jira behaviour, not a Cutline defect; noted for the judge guide) | 07-16-45 | NOTE |
| 2.8 | Open CUT-1 in Jira (/browse/CUT-1) | Sample epic with the example's data and its Blocks link | "EMEA roadshow (MKT-201)", type Epic, status To Do; description "Sample epic created by Cutline from the 'Q3 six-team planning ($900K)' example...", "Owning team: Marketing", "Estimated cost: $160,000.00"; labels cutline-sample and team:mkt; linked "is blocked by CUT-2"; **Priority: Critical** | 07-19-30 | PASS (confirms root cause of LT-12, LT-13, LT-15) |
| 2.9 | On CUT-1, open the panel: small-squares button next to the title > **Cutline funding check** | Funded status, cost, who pays, snapshot code | Panel "Cutline funding check" under the linked work items: "Funded (#8 of 10)", "CUT-1 costs $160,000.00", "EMEA roadshow", "In your working copy: 10 of 16 epics funded."; who pays: Marketing $116,216.22, Sales $43,783.78; snapshot code 43c2921a4ecfe1785e3348ab6aab81f61f4877b527efb19bdd83d09da4016737 with **Copy** | 07-21-54 | PASS |
| 2.10 | Open CUT-11 (/browse/CUT-11) and its panel | Below the cutline with the trim target | "Below the cutline", "CUT-11 costs $95,000.00", "Manager training program"; "How to make the cutline: Trim $46,251.00 (to $48,749.00) to make the cut. Checked: funded at $48,749.00, not funded at $48,750.00. This is a what-if; nothing in Jira changes."; same snapshot code as CUT-1. Matches the example's HR-108 result | 07-22-29 | PASS |

### Step 3 - Shared cutline, team ballot, sync to Jira

Result: PASS with issues. Saving and loading the shared cutline, a team
ballot, and syncing labels and comments to all 16 work items work, and the
board, panel and Jira comments agree on one snapshot code.

Starting plan: the working copy saved when the sample epics were created (10 of 16 funded, $888,000 of $900,000, snapshot code
43c2921a...), not a re-scan (see LT-12).

| # | Action | Expected | Observed | Screenshot | Result |
|---|---|---|---|---|---|
| 3.1 | Check the working copy before saving | Seeded plan with the example's numbers | "10 of 16 epics funded, $888,000 of $900,000 used."; goal chips and Legal review pool present; CUT keys | 08-11-57 | PASS |
| 3.2 | **Fair-split math, publish and privacy** > Share the decision: Jira project CUT > **Save as shared project cutline** | Confirmation that explains who sees it and that Jira does not change | "Save as the shared CUT cutline? Everyone who can see CUT will see this plan in Cutline and can submit team ballots on it. It replaces any earlier shared cutline. Nothing changes in Jira." with **Cancel** / **Save shared cutline**. The section also says "Saving or clearing needs project admin or Jira admin rights." | 08-12-04, 08-12-13 | PASS |
| 3.3 | **Save shared cutline** | Saved; teams can load it | "Saved as the shared CUT cutline. Teams can now load it and vote."; ledger and snapshot code unchanged (43c2921a...) | 08-12-20 | PASS |
| 3.4 | **Scan Jira project** > CUT > **Load saved cutline** | Shared plan loaded into the working copy | "Loaded the saved CUT cutline (saved by [tester's name]) into your working copy."; badge "Saved project cutline"; 10 of 16, $888,000; same snapshot code. Plan source box still shows the Q3 example (LT-14) | 08-13-06, 08-13-13 | PASS |
| 3.5 | **Team priorities and voting** > HR | HR's points and a ballot button for CUT | "HR has a fair share of $100,000 and gave 13 priority points in total."; card "Submit official team ballot for project: Saves HR's points above as your signed-in ballot on the shared CUT cutline. For each team, the most recent ballot counts." with **Submit HR ballot to CUT**; Marketing showed the same card for Marketing | 08-13-25, 08-13-37 | PASS |
| 3.6 | Set CUT-11 (Manager training program) to 100 HR points | Edit in the points box | Box shows 100 (CUT-12 Recruiting pipeline revamp has 8). Below the table: **Save HR points** and **Test 10x score inflation**. The tester was unsure whether **Save HR points** must be clicked before submitting (LT-18) | 08-14-08 | PASS (wording issue LT-18) |
| 3.7 | **Submit HR ballot to CUT** (without clicking Save first) | Ballot recorded on the shared cutline; plan recalculated with HR's new points | "Ballot recorded for CUT. Ballots applied for: HR."; badge "Saved project cutline"; HR total 108 points (was 13); plan now **9 of 16 funded, $795,000 spent**; "1 note about this plan" | 08-18-35 | PASS (explanation gap LT-19) |
| 3.7a | Independent check: the same ballot run through the engine locally (Q3 example with HR-108 = 100 HR points) | Same result as the live app | 9 of 16, $795,000. HR-108 (CUT-11) now funded, HR paying all $95,000. HR-109 (CUT-12, $78,000) and FIN-601 (CUT-15, $110,000) drop out. HR-109 now shows a trim target of $70,401 (to $7,599). Why FIN-601 drops: HR's choice costs $17,000 more, leaving $105,000 of the $900,000 total, and FIN-601 costs $110,000, so it no longer fits | (local run) | PASS: live result reproduced exactly |
| 3.8 | **Sync labels and comments to Jira** (project CUT) | Confirmation that says what will be written | "Sync this plan to Jira? Each of the 16 work items gets the label cutline-funded or cutline-deferred and one comment with its cost split or trim target, plus the snapshot code." with **Cancel** / **Update 16 work items** | 08-21-01, 08-21-08 | PASS |
| 3.9 | **Update 16 work items** | All 16 updated | "Updated 16 of 16 work items in Jira with cutline labels and a comment." No Undo offered on this notice (unlike LT-11). Board unchanged: 9 of 16, $795,000; snapshot code b43035aa3708b8e167fe8e8da986ccf8e9b8cceeff60b179ed2fb058c3dfd43a | 08-21-20 | PASS |
| 3.10 | Reload CUT-11 in Jira | Label cutline-funded; Cutline comment; panel reads the shared cutline | Labels cutline-funded, cutline-sample, team:hr. Comment by the signed-in user (written as the user, not as the app): "Cutline: funded in the approved plan ($95,000.00). Cost split between the teams that asked for it: HR: $95,000.00. Snapshot code: b43035aa... Numbers come from the inputs entered in Cutline. This is a planning aid, not financial advice." Panel: "Funded (#1 of 9)", "In the shared CUT cutline: 9 of 16 epics funded.", HR $95,000.00, same snapshot code as the board | 08-22-34, 08-22-41 | PASS |
| 3.11 | Reload CUT-12 (HR-109, dropped by HR's ballot) in Jira | Label cutline-deferred; comment with the trim target | Labels cutline-deferred, cutline-sample, team:hr. Comment: "Cutline: below the cutline in the approved plan ($78,000.00). It makes the cutline if its scope is trimmed by $70,401.00, to $7,599.00 or less." with the same snapshot code; matches the local engine run (3.7a) to the cent. The trim removes 90% of the epic (LT-20) | 08-25-06 | PASS |

### Step 4 - Confluence publish and import

Result: PASS with issues. Publishing a decision page, reading it back, and
importing a planning page by full URL and by `/wiki/x/` short link all work.
Both imports gave the same plan and the same snapshot code, and a local run
of the engine on the same tables produced the identical code. Issue LT-21
(no link after publishing) is open; LT-02 (decision page re-import) was
confirmed on the live site and is fixed locally.

| # | Action | Expected | Observed | Screenshot | Result |
|---|---|---|---|---|---|
| 4.1 | Open Confluence from Jira's sidebar (it showed an "Invited" badge) | Confluence opens on the same site with at least one space | Confluence opened at one-atlas-oplj.atlassian.net/wiki; spaces "Software Development" (team space) and the tester's personal space. An unrelated draft from 2026-12-05 was left unpublished. Software Development chosen for publishing | 08-27-25 | PASS |
| 4.2 | **Publish decision page to Confluence** | Dialog to choose space and title, with a description of the page | "Publish the decision to Confluence?" with Space (defaulted to the first space, Employee Onboarding (EO)), Page title "Cutline decision: Q3 go-to-market and operations plan (CUT)", optional "Update an existing page instead (page id)", and "The page shows the funded epics with their cost split, the team ledger, and trim targets for epics below the cutline." Space changed to Software Development | 08-28-56 | PASS |
| 4.3 | **Create page** | Page created; a way to open it | "Published a new Confluence page." No link, title or page id in the message (LT-21) | 08-30-09 | PASS (usability issue LT-21) |
| 4.4 | Find the published page; copy its full URL and its Share link | Page in Software Development; short link decodes to the same page id | Full URL .../wiki/spaces/SD/pages/**5210134**/Cutline+decision+Q3+go-to-market+and+operations+plan+CUT?xpis=... ; Share link .../wiki/x/**FoBP**. Cutline's decoder run on these real values: decodeTinyLinkCode("FoBP") = 5210134, encodeTinyLinkCode(5210134) = "FoBP"; parsePageRef gives page 5210134 on host one-atlas-oplj.atlassian.net for both links (short link flagged viaShortLink) | (URLs supplied by tester; local decoder run) | PASS |
| 4.4a | Read the published decision page in Confluence (Software Development > "Cutline decision: Q3 go-to-market and operations plan (CUT)") | Summary, snapshot code, funded table with who pays | Info panel: "9 of 16 initiatives funded, 7 deferred.", "Budget used: $795,000 of $900,000.", "Snapshot code: b43035aa..." (same as the board, the panel and the Jira comments), disclaimer "They are a planning aid, not financial or legal advice."; heading "Funded initiatives and cost split" with columns Key, Initiative, Cost, Who pays, Note; first row CUT-11, Manager training program, $95,000.00, HR $95,000.00 | 08-38-21 | PASS |
| 4.5 | **Import Confluence page** with the decision page's short link https://one-atlas-oplj.atlassian.net/wiki/x/FoBP (live v2.4.0, before the LT-02 fix) | Page found through the short link; on v2.4.0 the import fails with NO_TEAMS (the behaviour LT-02 fixes) | Dialog "Import a Confluence QBR page" accepted the short link; result "No teams were found. Add a Team column, team point columns, or a Department Budgets table." The page was resolved and read (otherwise a page-not-found or host error would show). Working copy unchanged (9 of 16, $795,000) | 08-35-27, 08-35-32 | PASS: short-link fetch works; LT-02 confirmed live |
| 4.6 | Create a planning page in Software Development by pasting the two test tables (Initiatives; Department Budgets) and publish it | Page with both tables | "Page successfully published"; page "Cutline QBR test", id **5112117**, full URL .../wiki/spaces/SD/pages/5112117/Cutline+QBR+test, Share short link .../wiki/x/**NQFO**; both links open the page in the browser. Cutline's decoder: decodeTinyLinkCode("NQFO") = 5112117. The page also contains the one-line paste instruction above the tables (harmless: not a table) | 08-39-56, 08-40-24, 08-41-56, 08-42-04, 08-43-52 | PASS |
| 4.7 | **Import Confluence page** with the full URL .../wiki/spaces/SD/pages/5112117/Cutline+QBR+test | 2 of 3 funded (CUT-B, CUT-C), $65,000 of $115,000; CUT-A trim $10,000 to $50,000 | "Imported \"Cutline QBR test\"."; badge "Confluence import"; "2 of 3 epics funded, $65,000 of $115,000 used."; CUT-B (IT $25,000.00) and CUT-C (Marketing $40,000.00) funded; CUT-A "Below the cutline", "Trim $10,000.00 (to $50,000.00) to make the cut", **Try $50,000.00 on my copy**. Ledger: Sales $40,000 / $0.00, IT $30,000 / $25,000.00, Marketing $45,000 / $40,000.00, "No leftover-budget pass was needed". Fairness check passed (7 combinations checked). Snapshot code ab7543e6227add9a29e0515c51ed922166448b35e45a9393414c8a23b5707874. One note (3 starting points per team, no points columns) | 08-50-26, 08-50-43, 08-50-50, 08-50-59 | PASS |
| 4.8 | **Import Confluence page** again with the short link .../wiki/x/NQFO | Same plan and same snapshot code as 4.7 | "Imported \"Cutline QBR test\"."; 2 of 3 funded, $65,000 of $115,000; same ledger; snapshot code ab7543e6227add9a29e0515c51ed922166448b35e45a9393414c8a23b5707874 (identical) | 08-51-21, 08-51-37 | PASS |
| 4.9 | Independent check: the same two tables (and the paste-instruction paragraph) run through the importer and engine locally | Identical snapshot code | Local result: CUT-B, CUT-C funded, $65,000, snapshot code ab7543e6227add9a29e0515c51ed922166448b35e45a9393414c8a23b5707874, the same note. Byte-identical to the live app | (local run) | PASS: live result reproduced exactly |

Planned test page for the import (expected result checked in
code: CUT-B and CUT-C funded, $65,000 spent; CUT-A deferred with a trim
target of $10,000, to $50,000):

| Key | Title | Team | Cost | Blocked By |
|---|---|---|---|---|
| CUT-A | Partner portal | Sales | $60,000 | CUT-B |
| CUT-B | SSO rollout | IT | $25,000 | |
| CUT-C | Brand refresh | Marketing | $40,000 | |

| Department | Budget |
|---|---|
| Sales | $40,000 |
| IT | $30,000 |
| Marketing | $45,000 |

Import is to be tested twice: with the full page URL and with the
`/wiki/x/...` short link. Both must give the same result.

### Step 5 - Rovo agent and MCP server (optional)

Rovo agent: PASS. The site has Rovo turned on (Ask Rovo in the top bar).
The agent "Cutline budget planner" was opened from the Rovo panel in Jira and
given its three conversation starters. Every number in its answers was
checked against a local run of the engine on the same example.

| # | Prompt / action | Expected | Observed | Screenshot | Result |
|---|---|---|---|---|---|
| 5.1 | "Load the Q3 six-team planning example and compare against naive voting" | Rovo asks before the write action; then 10 of 16, $888,000; naive problems | Rovo showed "Please review: Load an example plan, Example plan id: q3-gtm-ops" with **Confirm selected** / **Cancel** before running the UPDATE action. Answer: Cutline 10 of 16, $888,000 of $900,000; naive 7 epics, $900,000; HR and Legal starved; MKT-201 funded without OPS-101; CS-401 vetoed by an even split; spend per team Marketing $192,331.84, Sales $242,025.33, Finance $195,000.00, Customer Support $100,642.83, Legal $80,000.00, HR $78,000.00; only Cutline: HR-109, LEGAL-502, FIN-602, FIN-601, CS-401, OPS-101; only naive: MKT-203, SALES-302, CS-402; snapshot b31a2b3056bda45c4f56b06d2ac3ddd04c022bbf425c03e847d9b6b6c409845d; "no changes were made to your Jira issues or Confluence pages" | 08-54-26 (answer text supplied by tester) | PASS |
| 5.2 | "What drops below the cutline if the budget shrinks by 15 percent?" | Simulation only; numbers from the engine | $900,000 to $765,000; 8 of 16, $703,000 of $765,000; drops FIN-601, MKT-201, OPS-101 (blocker of MKT-201); newly funded MKT-203; shares scaled to $170,000 / $170,000 / $127,500 / $127,500 / $85,000 / $85,000; snapshot ae0481bd0c0f0eb2a2213e5db4cd7b6767d9e4f024662cc13e070094185c824d; "your saved plan remains at the original $900,000 level" | (answer text supplied by tester) | PASS |
| 5.3 | "How can deferred epic HR-108 make the cutline?" | Trim $46,251.00 to $48,749.00 | Trim $46,251.00; current $95,000.00; target $48,749.00 or less; snapshot b31a2b30... (same plan as 5.1). Reason given: "its cost of $95,000 exceeds the available fair share for the HR team" (vague: HR's share is $100,000; see LT-22) | (answer text supplied by tester) | PASS (wording issue LT-22) |
| 5.4 | Independent check of every figure in 5.1 to 5.3 with the local engine (Q3 example; 15% cut applied to the total and to each team's share) | Identical figures | All counts, totals, per-team amounts, epic lists and all three snapshot codes identical. HR's share is $100,000; HR paid $78,000 for HR-109 at step 1, leaving $22,000 when HR-108 ($95,000) was considered. The example's snapshot b31a2b30... differs from the board's 43c2921a... in Steps 2 and 3 because those plans use the CUT keys | (local run) | PASS: no invented numbers |

MCP client: PASS. Before testing, Atlassian's current developer
documentation was read ("Build a Rovo MCP hello world app" and the "Rovo MCP
(Preview)" module reference, both updated November 2026). It says:

- each installed Forge app exposes its tools at
  `https://mcp.atlassian.com/forge/<appId>`, where appId is the UUID part of
  `app.id` (for Cutline: cf43b797-d4d2-4084-ad0b-85063b77def2);
- external MCP exposure is off by default; a site or org admin turns on
  each tool under Atlassian Administration > Apps > Sites > (site) >
  Connected apps > (app) > Tools, per installation;
- the documented client is Claude Code:
  `claude mcp add --transport http <name> https://mcp.atlassian.com/forge/<appId>`,
  then `/mcp` to sign in with OAuth 2.1 in the browser;
- the feature is in Preview; whether development-environment installs are
  exposed the same way is not stated.

The judge guide's address (`https://mcp.atlassian.com/v1/mcp`, Atlassian's
general MCP server) is therefore wrong for Cutline's tools (LT-24).

| # | Action | Expected | Observed | Screenshot | Result |
|---|---|---|---|---|---|
| 5.5 | admin.atlassian.com > (site one-atlas-oplj) > Site settings > Connected apps | Cutline listed | "Cutline" with two "Cutline DEV" installations (Jira and Confluence), Admin, 1 connection each; "View app details" | 09-03-35 | PASS |
| 5.6 | View app details on the Jira installation | A Tools setting | Details page "Cutline, Runs on Atlassian", "Connected to: Jira Apps (Required)", a notice that some details are hidden while app sharing is off. Section **TOOLS: Expose tools to MCP-compatible apps, Disabled, Enable tools**, with "Enabling this gives access to perform any action the app is capable of, on behalf of users." One switch for the whole app, not one per tool as the documentation describes | 09-04-13, 09-04-20 | PASS (development install is exposable) |
| 5.7 | **Enable tools** | Enabled | "Expose tools to MCP-compatible apps: Enabled", button now **Disable tools**. No confirmation dialog | 09-04-54 | PASS |
| 5.8 | View app details on the Confluence installation | Separate setting per installation | "Connected to: Confluence (Required)", Environment: Development, installed Dec 3, 2026 (manually); TOOLS "Expose tools to MCP-compatible apps: Disabled". Left disabled on purpose: the tools need one exposed installation, and less exposure is safer. To be enabled only if the client cannot connect through the Jira installation | 09-06-06, 09-06-10 | NOTE |
| 5.9 | In a new terminal folder (~/cutline-mcp-test): `claude mcp add --transport http cutline https://mcp.atlassian.com/forge/cf43b797-d4d2-4084-ad0b-85063b77def2`, start Claude Code 2.1.337, `/mcp` > cutline > Authenticate (OAuth in the browser) | Connected, with Cutline's 5 tools | "Added HTTP MCP server cutline ... to local config"; "Signed in and connected to cutline."; but the MCP list shows **cutline: couldn't load tools, connected** (tools exposed on the Jira installation only). The tester had seen the same on another Forge app and expects both installations need tools enabled | 09-13-36 | FAIL so far: sign-in works, tools not listed |
| 5.10 | Enable tools on the Confluence installation as well; restart Claude Code in ~/cutline-mcp-test; `/mcp` | Cutline's 5 tools listed | **cutline: 5 tools** (connected). Tools: "Evaluate the budget cutline (development)", "Simulate a budget change (development)", "Explain one epic's funding (development)", "Compare with naive voting (development)" (all marked read-only), and "Load an example plan (development)" (not read-only, matching its UPDATE verb). The tools appeared after both changes (Confluence installation enabled, client restarted); which one was needed was not isolated. The tester saw the same requirement on another Forge app | 09-24-32, 09-24-37 | PASS |
| 5.11 | Prompt in the MCP client: "Use the cutline tools: load the Q3 six-team planning example, then evaluate the cutline. Report the number of funded epics, the total spent, and the snapshot code exactly as the tool returns it." | Two tool calls; 10 of 16, $888,000, snapshot b31a2b30... | Two "Called cutline" tool calls (load, then evaluate). Answer: 10 of 16 funded; $888,000 of $900,000; snapshot b31a2b3056bda45c4f56b06d2ac3ddd04c022bbf425c03e847d9b6b6c409845d (same from both calls); below the cutline MKT-202, MKT-203, SALES-302, CS-402, HR-108, LEGAL-501; OPS-101 pulled in as the blocker for MKT-201; fairness check passed; preset ids listed by the tool: q3-gtm-ops, annual-marketing-mix, shared-ops-enablement, balanced-consensus; "Nothing in Jira or Confluence changed." Whether the client asked permission before the write action was not captured | (answer text supplied by tester) | PASS |
| 5.12 | "Use cutline to explain why HR-108 is not funded and what it would take." | Trim $46,251 to $48,749 | Trim $46,251 (about 49%) to $48,749 or less; "funded at $48,749 and not funded at $48,750"; reason: HR's fair share is $100,000 but HR already spent $78,000 on HR-109, the first epic selected; repeats Cutline's note that results are not guaranteed monotone in cost; same snapshot b31a2b30... | (answer text supplied by tester) | PASS |
| 5.13 | "Use cutline to simulate a 15 percent budget cut." | 8 of 16, $703,000, snapshot ae0481bd... | $900,000 to $765,000; 10 to 8 funded; $888,000 to $703,000; dropped FIN-601 ($110,000), MKT-201 ($160,000), OPS-101 ($35,000, its blocker); newly funded MKT-203 ($120,000); still funded HR-109, LEGAL-502, FIN-602, CS-403, SALES-303, CS-401, SALES-301; shares $170,000 / $170,000 / $127,500 / $85,000 / $85,000 / $127,500; $62,000 unspent; snapshot ae0481bd0c0f0eb2a2213e5db4cd7b6767d9e4f024662cc13e070094185c824d; saved plan unchanged | (answer text supplied by tester) | PASS |
| 5.14 | Independent check of 5.11 to 5.13 with the local engine | Identical | Deferred list, costs (OPS-101 $35,000, MKT-203 $120,000, MKT-201 $160,000, FIN-601 $110,000), OPS-101 pulled in for MKT-201, HR-109 selected first, and both snapshot codes match (also checked in 5.4) | (local run) | PASS: no invented numbers |

## 4. Issues log

Status values: OPEN, FIXED (code or guide changed and tested, not yet
deployed), DEPLOYED 2.5.0, re-test pending (fix live on the development
environment, not yet re-checked by hand), CLOSED (not a defect or re-test
passed), RE-CHECK (needs another look).

| Id | Found | Area | Severity | Summary | Status |
|---|---|---|---|---|---|
| LT-01 | 2026-12-03, code review before live test | Confluence import | High | An empty text column (for example "Note" or "Comments") was read as a team points column and created a fake team | DEPLOYED 2.5.0, re-test pending |
| LT-02 | 2026-12-03, code review before live test | Confluence import | Medium | Re-importing a published Cutline decision page failed with a confusing error or imported a meaningless plan | DEPLOYED 2.5.0, re-test pending |
| LT-03 | 2026-12-03 | UI styles | None | Design-lint hook flagged the tab underline style | CLOSED |
| LT-04 | 2026-12-06, Step 0 | UI wording | Low | Start screen says "Scan a Jira project" / "Import a Confluence page"; toolbar says "Scan Jira project" / "Import Confluence page" | DEPLOYED 2.5.0, re-test pending |
| LT-05 | 2026-12-06, Step 1 | UI wording | Low | Point totals have no thousands separator ("4300 priority points") | DEPLOYED 2.5.0, re-test pending |
| LT-06 | 2026-12-06, Step 1 | Budget slider | None | Not confirmed from screenshots that the slider change applied before Undo | CLOSED (re-test PASS) |
| LT-07 | 2026-12-06, Step 1 | UI layout | Low | The "Recalculating..." bar pushes the page content down while it runs | OPEN |
| LT-08 | 2026-12-06, Step 1 re-test | Budget slider | Low | Slider percentages are relative to the current budget, so two moves to 86% give 74% of the original ($665,640, not $774,000) | OPEN |
| LT-09 | 2026-12-06, Step 1 re-test | Undo | Low | Undo keeps one level only: after two changes it returns to the previous change, not the original plan | OPEN |
| LT-10 | 2026-12-06, Step 2 setup | UI wording | Low | Jira now calls projects "spaces"; Cutline's screens and guide still say "Jira project", which sent the tester to Atlassian Home > Projects | CLOSED (re-test PASS on 2.5.0) |
| LT-11 | 2026-12-06, Step 2 | UI wording | Medium | The success notice after creating sample epics in Jira offers **Undo**, which only restores the working copy; the 16 Jira work items stay. Users may think Undo removes them | CLOSED (re-test PASS on 2.5.0) |
| LT-12 | 2026-12-06, Step 2 | Jira scan of sample epics | High | Sample epics lose their costs and team priorities when the space is scanned: all 16 cost $50,000, 16 of 16 are funded, nothing is deferred, and the fair-split story of the example disappears | CLOSED (re-test PASS on 2.5.0) |
| LT-13 | 2026-12-06, Step 2 | Jira scan of sample epics | Medium | Scanned team names are short lowercase ids ("hr", "mkt", "fin", "cs") instead of Marketing, Finance, Customer Support | CLOSED (re-test PASS on 2.5.0) |
| LT-14 | 2026-12-06, Step 2 | UI wording | Low | After a live scan, the Plan source box still shows the Q3 example selector and its description | CLOSED (re-test PASS on 2.5.0) |
| LT-15 | 2026-12-06, Step 2 | Jira scan notes | Low | The note says costs were "estimated from priority", but all 16 got the $50,000 default because the priority name was not one Cutline knows | CLOSED (re-test PASS on 2.5.0) |
| LT-16 | 2026-12-06, Step 2 | Undo | Low | After Undo, the source badge ("Live Jira scan") and the notes stay from the undone plan instead of the restored one | DEPLOYED 2.5.0, re-test pending |
| LT-17 | 2026-12-06, Step 2 | Judge testing guide | Low | The guide does not say that epics are not shown on a team-managed Kanban board, or that the funding panel is opened from the small-squares button next to the work item title | FIXED (guide) |
| LT-18 | 2026-12-06, Step 3 | Team voting UI | Low | Two buttons act on the same points ("Save HR points" for the private working copy, "Submit HR ballot to CUT" for the shared vote); the tester could not tell whether Save was needed first, and the ballot card says "points above" although the points are to its left | DEPLOYED 2.5.0, re-test pending |
| LT-19 | 2026-12-06, Step 3 | Ballot result message | Low | After a ballot the message says only "Ballots applied for: HR"; it does not say what changed (CUT-11 now funded; CUT-12 and CUT-15, a Finance epic, dropped), so a side effect on another team looks unexplained | OPEN |
| LT-20 | 2026-12-06, Step 3 | Trim target wording | Low | A trim target can remove most of an epic (CUT-12: trim $70,401 of $78,000, 90%). Correct, but presented the same way as a small trim | CLOSED (re-test PASS on 2.5.0) |
| LT-21 | 2026-12-06, Step 4 | Confluence publish result | Medium | After publishing, the message is only "Published a new Confluence page." with no link, title or page id, although the server receives them; the user must search Confluence, and cannot use "Update an existing page instead (page id)" without finding the id elsewhere | CLOSED (re-test PASS on 2.5.0) |
| LT-22 | 2026-12-06, Step 5 | Rovo agent answer | Low | Asked why HR-108 is deferred, the agent said its $95,000 cost "exceeds the available fair share for the HR team"; HR's share is $100,000 (HR had $22,000 left after HR-109). The explain action does not return the amount left, so the agent paraphrases | CLOSED (re-test PASS on 2.5.0) |
| LT-23 | 2026-12-06, after Step 5 | Logging | Low | `forge logs` cannot show failures: resolver errors are returned to the screen but never logged, so a judge's error would leave no trace for the team | DEPLOYED 2.5.0, re-test pending |
| LT-24 | 2026-12-06, Step 5 | Judge testing guide (MCP) | Medium | The guide sends MCP users to Atlassian's general MCP server (https://mcp.atlassian.com/v1/mcp). Forge app tools are served per app at https://mcp.atlassian.com/forge/<appId> and are off until an admin turns each tool on | FIXED (guide) |
| LT-25 | 2026-12-06, re-test | Scan dialog help text | Low | The scan dialog's help text does not mention that costs can come from an "Estimated cost:" line in the description (added in 2.5.0) | DEPLOYED 2.6.0, re-test pending |
| LT-26 | 2026-12-06, re-test | Jira panel trim text | Low | The epic panel builds its own trim sentence (src/frontend/panel/main.tsx), so it lacks the "N% of its cost" note that 2.5.0 added to the board and the Jira comment | DEPLOYED 2.6.0, re-test pending |
| LT-27 | 2026-12-06, second-site install | Installation (Atlassian platform) | Low | Installing from the sharing link with Jira and Confluence both ticked: Confluence installed, Jira showed "Installation failed. Try again or contact app owner". Clicking Install again installed Jira. The same pattern was seen once when installing the team's earlier Forge app from its link | GUIDE NOTE ADDED (platform side; no app code runs at install) |
| LT-28 | 2026-12-06, second-site install | Rovo availability (Atlassian plan) | Low | On the new free developer site (Jira Free, Confluence on a Standard trial, Gmail-based judge account) there is no Ask Rovo anywhere, so the Cutline agent cannot be reached there. The same was seen with the team's earlier app; Rovo was visible only on the main test site. Atlassian's pricing page lists Rovo from the Standard plan up, and community reports say some sites still wait for activation | GUIDE NOTE ADDED (not an app defect) |

### LT-01 - Empty column became a fake team (FIXED)

- **Found by:** building the decision page for each of the four built-in
  examples and importing it back through the Confluence importer.
- **What happened:** for two examples (Annual Marketing Mix, Balanced
  Consensus) the import succeeded with a team named "Note". The importer
  treated any column whose cells were all numbers *or empty* as a points
  column, so a column that was empty in every row became a team. The same
  would happen on a real planning page with an empty "Comments" column.
- **Fix:** `src/adapters/confluenceAdapter.ts`. A column that is empty in
  every row is now skipped with the note `Column "X" is empty, so it was
  ignored.`
- **Tests:** new test "ignores an empty text column instead of turning it
  into a team" in `tests/confluenceAdapter.test.ts`. It fails on the old code
  and passes on the new code. Full gate: 1077 tests PASS.
- **Deployed:** not yet.

### LT-02 - Decision page re-import (FIXED)

- **Found by:** the same round-trip check as LT-01, prompted by an external
  review note that the decision page's "Fair share" header is not one of the
  budget column names.
- **What happened:** importing a published decision page gave "No teams were
  found" for two examples and the fake "Note" team (LT-01) for the other two.
- **Option rejected:** adding "fair share" as a budget column name. The
  import would then "succeed" with only the funded epics, all owned by the
  first team with default points: a plan that looks valid but has nothing to
  do with the original. A decision page is a result, not a planning table.
- **Fix:** `src/adapters/confluenceAdapter.ts`. The importer now recognises
  Cutline's own decision page (both of its table header rows) and refuses
  with: "This is a Cutline decision page (the result of a plan), not a
  planning table. Import the planning page it was made from, or load the
  saved project cutline." The page builder and this check share one list of
  headers, so they cannot drift apart.
- **Tests:** new tests "refuses a published Cutline decision page for every
  preset, with a clear reason" (fails on the old code, passes on the new
  code) and "still imports a planning table that only shares some
  decision-page column names".
- **Deployed:** not yet.

### LT-03 - Tab underline flagged by design lint (CLOSED, not a defect)

`src/frontend/shared/styles.css`, `.tabs button`: a 3px bottom border was
flagged as an accent border on a rounded element. The same rule sets
`border-radius: 0`, so it is the flat underline under the selected tab, and
it renders correctly in the screenshots. Left unchanged; no lint-ignore file
added.

### LT-04 - Button names differ (OPEN)

Start screen: "Scan a Jira project", "Import a Confluence page". Toolbar
after loading a plan: "Scan Jira project", "Import Confluence page"
(`src/frontend/board/App.tsx` lines 195, 198, 371, 374). Plan: use one name
for each, matching the judge testing guide.

### LT-05 - Missing thousands separator (OPEN)

Team summary line reads "gave 4300 priority points in total". Plan: format
point totals with separators ("4,300").

### LT-06 - Slider apply not confirmed (CLOSED, re-test PASS)

Screenshot 06-48-03 shows the preview for 94% and "Recalculating...".
Screenshot 06-48-11 shows $900,000 and a greyed-out Undo, which is what the
board looks like after Undo is clicked, but would also look the same if the
change had not been applied. Re-tested at 06:56 (Step 1, checks 1.6a to
1.6c): the headline changed to the new budget each time the slider was
released, with a notice and Undo. The first run was the change followed by
Undo, as instructed.

### LT-07 - Layout shift while recalculating (OPEN)

The "Recalculating..." bar appears above the panels and moves them down by
about one line, then disappears. Plan: show the status without moving the
layout.

### LT-08 - Slider percentages compound (OPEN)

The slider is labelled "Budget as a percentage of today's total" and snaps
back to 100% after each change. Two moves to 86% therefore gave $665,640
(86% of $774,000), which is 74% of the original $900,000. The notice states
this correctly ("86% of $774,000"), so it is not wrong, but a reviewer may
expect the percentage to be of the original budget. Plan: also show the
change against the original plan's budget, or keep 100% as the original.

### LT-09 - Undo is one level deep (OPEN)

`undoWorkingCopy` in `src/services/workspace.ts` keeps one previous copy
per user. After two slider moves, Undo goes back to $774,000, not $900,000,
and is then greyed out. To get the original plan back, click **Load
example** (or re-scan the project). Plan: either say "Undo last change" on
the button, or keep a short undo history.

### LT-10 - "Project" versus "space" (OPEN)

While setting up Step 2 the tester looked for "create a project" and landed
in Atlassian Home > Projects (home.atlassian.com), which holds status-update
projects that Cutline cannot scan. On this site Jira's sidebar calls its
projects **Spaces**. Cutline's buttons ("Scan Jira project", "Pick a
project") and the judge testing guide still say "project". The Jira REST API
still uses "project", so only the wording is affected. Plan: say "Jira space
(project)" in the UI and the guide so both readings are clear.

### LT-11 - Undo next to a Jira write (OPEN)

After **Create 16 work items**, the notice reads "Created 16 sample work
items (Epic) in CUT..." with an **Undo** button. `seedSampleJiraEpics` in
`src/services/workspace.ts` creates the work items and then saves the new
plan as the caller's working copy, which makes the previous working copy
undoable. So Undo switches Cutline back to the previous plan and leaves the
16 work items in Jira. Nothing is lost or broken, but the button sits next
to a sentence about Jira and suggests it reverses that change. Plan: do not
offer Undo in notices about Jira or Confluence writes (sample epics, sync,
publish), or say "Undo (Cutline only; Jira is not changed back)". The same
check applies to the sync and publish notices in Steps 3 and 4.

### LT-12 - Sample epics lose their costs on scan (OPEN, high)

- **Seen:** after creating the 16 Q3 sample epics in CUT and scanning CUT,
  every epic cost $50,000 ($800,000 in total, under the $900,000 budget), so
  16 of 16 were funded. The example's real costs ($1.8M ask), multi-team
  priorities, budgets per team, goals and the Legal review pool were gone.
  Step 2's "open a deferred epic" check cannot be done on this result.
- **Root cause (from the code, `src/adapters/jiraAdapter.ts`):**
  - The seeder (`seedSampleInitiativesToJira`) writes each epic's cost and
    owning team only as text in the description ("Estimated cost: ...",
    "Owning team: ..."), plus the labels `cutline-sample` and
    `team:<team id>`. It sets no number field and no priority.
  - The scan (`scanJiraProjectInitiatives`) reads cost only from a number
    field named Budget, Cost or Estimate ($), else Story Points
    ($10,000 per point), else priority (Highest $120,000 ... Lowest
    $20,000), else a $50,000 default. A new team-managed space has none of
    these on its epics, so every epic gets the $50,000 default.
  - Starting points come from priority only, for the owning team only, so
    the example's points from several teams per epic are lost as well.
- **Why it matters:** this is the natural path for a judge ("no epics yet?
  create sample epics", then scan). The live scan should show the same
  decision as the example, or clearly say why it does not.
- **Workaround used in this test:** after the scan, click **Undo** once; it
  returns the working copy to the plan saved when the sample epics were
  created (the example's numbers on the CUT keys).
- **Fix options (to decide after the live pass):** (a) the scan also reads a
  "Cost:" or "Estimated cost:" line from the description, which helps real
  teams without a cost field too; (b) the seeder also writes the cost to a
  number field when the space has one; (c) after seeding, keep the seeded
  plan and tell the user that a later scan re-derives the numbers from
  Jira. Whichever is chosen, a test must scan a freshly seeded space and get
  the example's result.

### LT-13 - Team names as lowercase ids (OPEN)

The seeder labels each epic `team:<team id in lower case>` (for example
`team:mkt`, `team:cs`), and the scan uses the label text as the team name
(`teamLabel`), so teams appear as "mkt", "fin", "cs". Plan: label with the
team's name (`team:marketing`, `team:customer-support`) and turn hyphens
back into spaces with capitals when displaying, or read "Owning team:" from
the description.

### LT-14 - Plan source box after a live scan (OPEN)

After the scan the badge says "Live Jira scan", but the Plan source box
still shows "Q3 six-team planning ($900K)" and the example's description
("Six teams bring $1.8M..."), which no longer describes the plan on screen.
Plan: show the scanned project and its notes there instead.

### LT-15 - "Estimated from priority" when the default was used (OPEN)

`scanJiraProjectInitiatives` labels the cost source "priority (a placeholder
cost)" whenever the epic has any priority name, but only the names Highest,
High, Medium, Low and Lowest have amounts ($120,000 to $20,000). Any other
name gets the $50,000 default with the same "from priority" note. All 16
sample epics got exactly $50,000, so the space's default priority name is
not one of the five. Confirmed in check 2.8: the sample epics have priority
**Critical**, a name Cutline's table does not include. Plan: say "a default
placeholder cost ($50,000)" when the priority name is not recognised, name
the priority seen, and consider mapping common extra names (Critical,
Blocker, Major, Minor, Trivial).

### LT-16 - Stale badge and notes after Undo (OPEN)

After Undo returned the working copy to the seeded plan (origin "sample
epics created"), the header badge still read "Live Jira scan" and the Plan
source notes were still the scan's notes. The numbers were correct. Plan:
refresh the badge and notes from the restored working copy.

### LT-17 - Guide gaps for finding epics and the panel (OPEN)

The tester could not find the sample epics (the team-managed Kanban board
shows "No work items" because it does not show epics) nor the funding panel
(Jira shows app panels only after they are added from the small-squares
button next to the title). Plan: in JUDGE_TESTING_GUIDE.md section 2, say
"open an epic by key, for example /browse/CUT-1 (epics are listed in the
space's List or Timeline view)" and "click the small-squares button next to
the title and choose **Cutline funding check**".

### LT-18 - Save points versus Submit ballot (OPEN)

In `src/frontend/board/TeamsTab.tsx`, **Save {team} points** applies the
typed points to the caller's private working copy, and **Submit {team}
ballot to {project}** sends the typed points (the same draft) as the
official ballot on the shared cutline. Saving first is not needed. The
screen does not say so, and the ballot card's text "Saves HR's points
above" does not match the layout (the points table is to the left). Plan:
say "Submits the points you typed in the table (no need to save them
first)" and rename **Save HR points** to **Try HR points on my copy**.

### LT-19 - Ballot result does not say what changed (OPEN)

HR's ballot moved CUT-11 above the cutline and moved CUT-12 and CUT-15
below it. CUT-15 is a Finance epic, which a Finance lead would notice
first. The reason is simple (HR's new choice costs $17,000 more; the
$105,000 left is less than CUT-15's $110,000 cost) and the engine
reproduces it exactly, but the screen shows only "Ballots applied for: HR"
and the new totals. Plan: after any change to the plan, list the epics that
moved in or out of the cutline, with one line on why when an epic of
another team drops (for example "no longer fits: $105,000 left, costs
$110,000").

### LT-20 - Very large trims read like small ones (OPEN)

The comment on CUT-12 says it "makes the cutline if its scope is trimmed by
$70,401.00, to $7,599.00 or less". The number is right (checked against the
engine), but a 90% trim is in practice "defer or cancel it". Plan: when the
trim is more than half the cost, add "(90% of its cost; in practice this
means deferring it unless the budget grows)".

### LT-21 - No link or page id after publishing (OPEN)

`publishToConfluence` in `src/services/workspace.ts` (line 619) receives the
new page's id and web link from Confluence but replaces the reply message
with "Published a new Confluence page.", and the board shows only that
message (`src/frontend/board/MathTab.tsx` line 387). The publish dialog asks
for a page id to update an existing page, but Cutline never shows that id.
Plan: show "Published 'Cutline decision: ...' (page id N). Open page" with a
link, and remember the last page id per project so the next publish can
offer to update it.

### LT-22 - Rovo's reason for a deferred epic is vague (OPEN)

Asked why HR-108 is deferred, the agent said its $95,000 cost "exceeds the
available fair share for the HR team". HR's fair share is $100,000, so a
reader may think the answer is wrong. The precise reason is that HR spent
$78,000 on HR-109 (its higher-priority epic, funded at step 1), leaving
$22,000. The trim figures were exact. The explain-epic action returns the
cost, the trim target and the cost split, but not how much of the owning
team's share was left, so the agent paraphrases. Through the external MCP
client (check 5.12) the same question got the precise reason ("HR already
spent $78,000 of it on HR-109, the first epic selected"), so the facts are
reachable through Cutline's actions and the gap is the Rovo agent's
wording. Plan: in the agent's prompt, ask it to state the owning team's
share, what it spent on other funded epics, and what was left; consider
returning "left in the owning team's share" directly in the explain-epic
details so every client can quote it.

### LT-23 - Errors are not logged (OPEN)

The `guarded` wrapper in `src/services/workspace.ts` (lines 162 to 168)
turns every exception into a reply such as INTERNAL_ERROR or
DEADLINE_EXCEEDED for the screen, and nothing is written to the Forge log.
The only `console.info` in the backend is the weekly privacy job's counts.
Plan: log one line per failed call with the resolver name, the error code
and the error class, and no personal data (no names, account ids, issue
text or page text), so `forge logs` shows when and where calls fail.

### LT-24 - Wrong MCP address in the judge guide (OPEN)

JUDGE_TESTING_GUIDE.md section 5 says to connect a client to "Atlassian's
MCP server (... https://mcp.atlassian.com/v1/mcp)". According to
Atlassian's Forge documentation (November 2026), a Forge app's `rovo:mcp`
tools are served at `https://mcp.atlassian.com/forge/<appId>` (Cutline:
`https://mcp.atlassian.com/forge/cf43b797-d4d2-4084-ad0b-85063b77def2`), and
external exposure is off until an admin turns the tools on under Atlassian
Administration > Apps > Sites > (site) > Connected apps > Cutline > Tools.
Plan: rewrite section 5 with the app address, the admin step (on this
site it was one "Enable tools" switch per installation, and the tools were
listed only after it was on for both the Jira and the Confluence
installation and the client was restarted), and the Claude Code command.

### LT-27 - First Jira install from the link failed (platform side)

Seen on the second site (a new developer site, signed in as a separate
judge account that does not own the app). With both products ticked,
Confluence showed "Installation successful" and Jira "Installation failed.
Try again or contact app owner". A second click on Install installed Jira
with no other change.

Checked:
- Cutline has no install trigger (the manifest has no `trigger` module), so
  none of Cutline's code runs during installation. The failure happened
  inside Atlassian's installation service.
- `forge logs -e production --since 30m`, taken right after: empty.
- `forge install list` afterwards: both production installations (Jira and
  Confluence) present on the site, version 2, "Up-to-date".

Not known: the exact cause. Atlassian showed no error detail. One possible
factor is that Confluence had been added to the site only minutes before.
This cannot be fixed from the app. Fix: the judge guide now says to click
Install again if one product fails.

## 5. Fix batch after the live test (2026-12-06)

Each fix was written test-first. The new test was run and seen to fail for
the reason found live, then the code was changed until it passed. The full
gate then ran: `npm run check` exit 0 (1105 tests; parity 0 of 150 rounds
mismatched, with the mutant controls caught; `forge lint`: no issues). Then
`forge deploy -e development` deployed version 2.5.0, and `forge install
list` shows both installations (Jira and Confluence) up to date.

| Issue | Fix | Test(s) that failed first |
|---|---|---|
| LT-12, LT-13, LT-15 | The Jira scan reads three description lines: "Estimated cost:" (or "Cost:", "Budget:"), "Owning team:" and "Team points:" (including "Team points: none"). Each cost comes from the first of these that exists: a Budget/Cost/Estimate ($) field, the description line, story points, priority, then the default. Team names come from components, else the "Owning team:" line, else team:* labels. Priorities Critical and Blocker count as Highest, Major as High, Minor as Low, Trivial as Lowest. An unknown priority is named in the note ("a default placeholder cost of $50,000 (priority "P2" is not one Cutline knows)"). The seeder now writes the "Team points:" line and labels teams by name (team:marketing). Sample epics created before 2.5.0 (such as CUT-1 to CUT-16) get the right cost and team, but their points come from priority because they have no "Team points:" line | A fake space seeded with the Q3 example and read back with priority Critical: the scan must return every example cost, team name and team point. Also: old-format epics, five priority aliases, the unknown-priority note, the points note wording |
| LT-11 | The reply after creating sample epics is flagged as having changed Jira, so its notice offers no Undo. The message adds "Undo in Cutline does not remove them; delete them in Jira if you no longer need them." | CLOSED (re-test PASS on 2.5.0) |
| LT-16 | Undo returns the restored copy's origin, notes and project, and the board uses them for the badge and notes | Resolver test: load the example, create sample epics, undo, expect origin "preset" |
| LT-21 | Publishing returns the page link (Confluence's short link when it gives one). The message names the page, its id and the link, and the notice has an **Open page** button | CLOSED (re-test PASS on 2.5.0) |
| LT-22 | For a deferred epic, the explain action states the owning team's fair share, what it spent on other funded epics (and which ones), and what is left. The agent's prompt asks it to quote that | CLOSED (re-test PASS on 2.5.0) |
| LT-23 | A failed or timed-out call logs one line: the call name, the error code and the error class. It never logs the error text, ids or content. SECURITY_AND_PRIVACY.md says so | Resolver test with a store that throws a TypeError carrying a "secret" title: exactly one log line, without the text or the account id. Refusals log nothing. The source guard test now allows exactly these two log statements |
| LT-20 | A trim of more than half the cost adds "That is N% of its cost; in practice this means deferring it unless the budget grows." to the Jira comment, with a matching phrase on the board | CLOSED (re-test PASS on 2.5.0) |
| LT-05 | Point totals use thousands separators ("4,300") | Board helper test |
| LT-18 | The ballot card says it submits the points typed in the table and that saving them first is not needed. "Save HR points" is renamed "Try HR points on my copy" | Covered by the guide label check |
| LT-14 | The Plan source box starts with "Now showing: (plan title) (source)", and the text under the example picker starts with "Example:" | CLOSED (re-test PASS on 2.5.0) |
| LT-04, LT-10 | The start screen uses the toolbar's names (**Scan Jira project**, **Import Confluence page**), and the space fields say "Jira space (project)" | Guide label check |
| LT-17, LT-24 | JUDGE_TESTING_GUIDE.md. Section 2: Jira spaces, opening epics by key, opening the panel, and the expected scan result for sample epics (10 of 16, $873,000 with equal shares). Section 3: the publish link, and that decision pages are not imported. Section 4: the Rovo confirmation. Section 5 rewritten from this test: "Enable tools" on both installations, Cutline's own MCP address, the Claude Code command, the five tool names, the expected answer | Guide label and flagship-number tests |
| LT-01, LT-02 | Fixed before this batch (see their entries); now deployed | (see their entries) |

Left open on purpose (low severity; they need more design than a fix
batch): LT-07 (layout shift while recalculating), LT-08 (slider percentages
relative to the current budget), LT-09 (one level of Undo), LT-19 (the
ballot result does not list what moved).

Re-test on 2.5.0 (results):

| # | Action | Expected | Observed | Screenshot | Result |
|---|---|---|---|---|---|
| R1 | Create a new team-managed Kanban space "Cutline Test 2", key CT2 | Empty board | Board "Cutline Test 2" (CT2), To Do 0, In Progress 0, Done 0 | 10-37-18 | PASS |
| R2a | Open Cutline after the 2.5.0 deploy and click **Scan Jira project** | New screens ("Now showing:" line; field "Jira space (project)") | The browser still showed the 2.4.0 screens (field "Project", no "Now showing:" line) although the deployed bundle (index-DLngozq-.js, built 09:43) contains the new text: a cached copy. Fix for the tester: hard reload (Ctrl+Shift+R). The space list in the dialog includes CT2 - Cutline Test 2 | 10-40-22 | NOTE (browser cache) |
| R2b | Hard reload (Ctrl+Shift+R), then **Scan Jira project** | 2.5.0 screens | Plan source: "Now showing: Q3 go-to-market and operations plan (Built-in example - made-up numbers)" and "Example: Six teams bring..." (LT-14 PASS); dialog field "Jira space (project)" (LT-10 PASS). The dialog's help text still says costs come only from a Budget, Cost or Story Points field or an estimate, without the new description lines (LT-25) | 10-41-17 | PASS (wording LT-25) |
| R2c | CT2 > Q3 example > **Create sample epics in Jira...** > **Create 16 work items** | Message says Undo does not remove the Jira items; no Undo in the message | Confirmation "Create 16 sample epics in CT2?". Message: "Created 16 sample work items (Epic) in CT2. They are labelled cutline-sample. Undo in Cutline does not remove them; delete them in Jira if you no longer need them." with **Dismiss** only (LT-11 PASS). Badge "Sample epics created in Jira"; "Now showing: Q3 go-to-market and operations plan (CT2) (Sample epics created in Jira)"; 10 of 16 funded, $888,000 of $900,000 | 10-42-43, 10-43-08 | PASS |
| R3 | **Scan Jira project** > CT2 > budget 900000 > **Scan project** | 10 of 16 funded, $873,000 (predicted locally); costs and points read from the description; real team names | "Scanned CT2: 10 of 16 epics funded, $873,000 of $900,000 used."; badge "Live Jira scan"; "Now showing: CT2 planning round (Live Jira scan)". Notes: "Every team starts with an equal share of the budget..."; "Cost for 16 work item(s) was read from the \"Estimated cost:\" line in the description: CT2-1, ..."; "Starting points for all 16 work item(s) come from the \"Team points:\" line in the description, until teams cast their own ballots." Epics with real costs and team names: CT2-1 EMEA roadshow, Marketing, $160,000; CT2-3 Brand refresh, Marketing, $292,000; CT2-9 Support chatbot, Customer Support, $180,000; CT2-5 CPQ pricing tool funded with Sales $107,138.73 and Finance $42,861.27. Deferred: MKT-201, OPS-101, MKT-202, MKT-203, SALES-302, CS-402, the same six as the local prediction. CT2-3 shows "Trim $192,694.00 (to $99,306.00) to make the cut: 66% of its cost, so in practice defer it unless the budget grows" (LT-20 PASS). CT2-2 (OPS-101) "No team gave this epic any priority points", matching "Team points: none" | 10-46-34, 10-47-54, 10-48-23, 10-48-40 | PASS: LT-12, LT-13, LT-15 confirmed live |
| R4 | Open CT2-3 (Brand refresh) and its **Cutline funding check** panel | New description lines; panel shows the trim | Description: "Owning team: Marketing", "Estimated cost: $292,000.00", "Team points: Marketing 100"; labels cutline-sample and team:marketing; priority Critical. Panel: "Below the cutline", "CT2-3 costs $292,000.00", "In your working copy: 10 of 16 epics funded.", "Trim $192,694.00 (to $99,306.00) to make the cut. Checked: funded at $99,306.00, not funded at $99,307.00.", snapshot f8bb36503f0e9bcd39f64102839d6871c25667a95cb364b8535f1294c36a5322. The panel has no "66% of its cost" note, unlike the board (LT-26) | 10-50-41, 10-50-45 | PASS (gap LT-26) |
| R5 | **Publish decision page to Confluence**: space Software Development (SD), title "Cutline decision: CT2 planning round" > **Create page**; then **Open page** | Message with page name, id and link; **Open page** opens it | "Published \"Cutline decision: CT2 planning round\" in Confluence (page id 5341186): https://one-atlas-oplj.atlassian.net/wiki/x/AoBR" with **Open page** and Dismiss (LT-21 PASS). **Open page** opened .../wiki/spaces/SD/pages/5341186/... in a new tab with no leave-site prompt. Page: "10 of 16 initiatives funded, 6 deferred.", "Budget used: $873,000 of $900,000.", snapshot f8bb36503f0e9bcd39f64102839d6871c25667a95cb364b8535f1294c36a5322 (same as the panel in R4). The short link code AoBR decodes to 5341186 | 10-52-22, 10-52-30, 10-52-57 | PASS |
| R6 | New Rovo chat with the Cutline budget planner agent: "Load the Q3 six-team planning example, then explain how deferred epic HR-108 can make the cutline." (confirmed the load) | Same trim; the precise reason with the amount left | "The HR team has a total fair share of $100,000. They have already spent $78,000 on another funded epic (HR-109: Recruiting pipeline revamp), leaving only $22,000 in their remaining budget." Trim $46,251 to $48,749 or less; "At a cost of $48,749, the epic makes the cutline; at $48,750, it remains deferred."; snapshot b31a2b3056bda45c4f56b06d2ac3ddd04c022bbf425c03e847d9b6b6c409845d (same as before the fix); "Nothing was changed in Jira or Confluence." | (answer text supplied by tester) | PASS: LT-22 confirmed live |

Re-test result: PASS. On version 2.5.0 the live site confirmed LT-10,
LT-11, LT-12, LT-13, LT-14, LT-15, LT-20, LT-21 and LT-22. The scan of
freshly seeded epics matched the local prediction exactly (10 of 16,
$873,000, the same six deferred epics). The re-test found two small new
items, LT-25 and LT-26. Deployed but not re-checked by hand: LT-01, LT-02,
LT-04, LT-05, LT-16, LT-18 and LT-23 (their automated tests pass).

Follow-up fix (version 2.6.0, same day): LT-25 and LT-26, test-first.
- The board and the Jira panel now share one trim sentence
  (`src/frontend/shared/trim.ts`), so the panel shows the "N% of its cost"
  note too. The test fails if the panel writes its own trim text again.
- The scan dialog's help text is one constant and mentions the
  "Estimated cost:" line.

`npm run check` exit 0 (1108 tests; parity 0 of 150; forge lint: no
issues), and `forge deploy -e development` deployed 2.6.0. Both
installations are up to date.

Re-test plan on 2.5.0 (as planned before the re-test):
- Create a new Jira space and create the Q3 sample epics.
- Scan it. Expect "10 of 16 epics funded, $873,000 of $900,000 used.", and
  notes saying the costs and points were read from the description.
- Check a deferred epic's panel.
- Publish a decision page. Expect the page id, the link and **Open page**.
- Ask Rovo "How can deferred epic HR-108 make the cutline?" and expect the
  $22,000-left reason.

## 7. Production

| Date | Step | Result |
|---|---|---|
| 2026-12-06 | `forge deploy -e production` of commit 1dd9fab (the code deployed to development as 2.6.0) | Deployed as production version 2.0.0, "eligible for the Runs on Atlassian program". The CLI noted new scopes compared with the previous production version (an empty placeholder). Not installed on any site yet |

| 2026-12-06 | Developer console > Distribution, read-only, then Edit | Status "Not sharing"; no link. With "Sharing with anyone" selected, Company/Department, Customer support contact and Privacy policy (a URL) become required; Terms of service stays optional; "Does your app store personal data?" is required (answer: Yes, since Cutline stores account ids and display names) |
| 2026-12-06 | Public privacy and support pages | Public repo https://github.com/CloudVithu/cutline-legal (commit 525fe51: README.md, privacy.md, support.md; issues and wiki off; author and committer are the GitHub no-reply address). Fetched while signed out: all pages HTTP 200; the only email address present is the public app contact address. Privacy URL: https://github.com/CloudVithu/cutline-legal/blob/main/privacy.md |

| 2026-12-06 | Sharing form saved | Status "Sharing with anyone"; Company/Department "Independent developer"; support contact the public app address; privacy policy the URL above; Terms of Service not provided; stores personal data: Yes. Install onto: Jira and Confluence. "Congratulations, you are ready to share"; an installation link (https://developer.atlassian.com/console/install/...) for the production version deployed 2026-12-06 05:30:30 UTC. Not listed on Marketplace |

The full installation link is kept out of this report, because anyone with
it can install the app. It is in `docs/private/SHARING_LINK.txt`, which
Git ignores. It asks for Jira and Confluence (`product=confluence&product=jira`).

Second-site install, as a judge would do it:

| Date | Step | Result |
|---|---|---|
| 2026-12-06 | Second site created for the install test: a new free developer site, signed up with a separate judge account (not the app owner), used in a private browser window | The site had Jira only. Confluence was added with "Try now" (14-day Standard trial; no card asked) |
| 2026-12-06 | Sharing link opened as the judge account | Install page shows "Cutline", "By Vithushan Visuvalingam (Independent developer)", "For Confluence, Jira", the vendor privacy policy link, a support contact and the permissions list. "Get app" offers only the judge's own site, with Confluence and Jira both ticked |
| 2026-12-06 | Install, first click | Confluence: "Installation successful". Jira: "Installation failed. Try again or contact app owner" (LT-27) |
| 2026-12-06 | Install, second click | Jira: "Installation successful"; "Success, this app was installed!". `forge install list`: production installations on the site for Jira and Confluence, version 2, Up-to-date. `forge logs -e production`: empty |

Judge guide on the second site (production 2.0.0, judge account):

| Check | Action | Expected | Seen | Result |
|---|---|---|---|---|
| J1 | Jira > Apps > **Cutline budget planner** | Start screen, nothing saved | "Your apps" lists Cutline budget planner. Start screen "Start with a plan" with **Load Q3 example ($900K)**, **Scan Jira project**, **Import Confluence page** (the 2.5.0 labels, so production carries the fix batch) | PASS |
| J2 | **Load Q3 example ($900K)** | "10 of 16 epics funded, $888,000 of $900,000 used." | Headline exactly that; badge "Built-in example - made-up numbers"; Plan source "Now showing: Q3 go-to-market and operations plan (Built-in example - made-up numbers)" and "Example: ..." (LT-14 fix); budget $900,000, 10 of 16 funded, $888,000 spent; Legal review 6 / 8 weeks; HR-109 funded at $78,000 | PASS |
| J3 | New team-managed Kanban space "Cutline Test", key CUT; **Scan Jira project** dialog | Space listed; help text mentions the description line (LT-25) | "CUT - Cutline Test" listed. Help text: "Each cost comes from a Budget, Cost or Estimate ($) field, or an "Estimated cost:" line in the description; otherwise it is estimated and listed as a note. Nothing in Jira changes." | PASS (LT-25 confirmed live) |
| J4 | Q3 > **Create sample epics in Jira...** > **Create 16 work items** | 16 created; notice without Undo; $888,000 | Confirm dialog "Create 16 sample epics in CUT?". Notice: "Created 16 sample work items (Epic) in CUT. They are labelled cutline-sample. Undo in Cutline does not remove them; delete them in Jira if you no longer need them." with Dismiss only. Badge "Sample epics created in Jira"; "Now showing: Q3 go-to-market and operations plan (CUT) (Sample epics created in Jira)"; 10 of 16 funded, $888,000 spent | PASS |
| J5 | **Scan Jira project**, CUT, 900000, **Scan project** | "10 of 16 epics funded, $873,000 of $900,000 used." | Notice "Scanned CUT: 10 of 16 epics funded, $873,000 of $900,000 used." with Undo; badge "Live Jira scan"; "Now showing: CUT planning round (Live Jira scan)"; "3 notes about this plan" | PASS |
| J6 | Expand "3 notes about this plan" | Equal shares; costs and points read from the description | "Every team starts with an equal share of the budget; adjust the shares if your plan says otherwise." / "Cost for 16 work item(s) was read from the "Estimated cost:" line in the description: CUT-1, CUT-2, ..." / "Starting points for all 16 work item(s) come from the "Team points:" line in the description, until teams cast their own ballots." | PASS |
| J7 | CUT-3 (Brand refresh) > apps button > **Cutline funding check** | Deferred; trim with the LT-26 note | Description lines "Owning team: Marketing", "Estimated cost: $292,000.00", "Team points: Marketing 100"; labels cutline-sample, team:marketing; priority Medium. Panel: "Below the cutline", "CUT-3 costs $292,000.00", "Trim $192,694.00 (to $99,306.00) to make the cut: 66% of its cost, so in practice defer it unless the budget grows.", "Checked: funded at $99,306.00, not funded at $99,307.00.", snapshot e0ca68d753d0eb561fe4476bab1f6fbd6f3653af1a92b9ee736f93c5d6723a0a | PASS (LT-26 confirmed live) |
| J8 | CUT-1 (EMEA roadshow) panel | (Asked for as a funded epic; the scan defers it) | "Below the cutline", "CUT-1 costs $160,000.00", "Trim $53,903.00 (to $106,097.00) to make the cut." with no large-trim note (34%, under half), same snapshot code | PASS |
| J9 | Local check: the Q3 example seeded into a fake space with the CUT keys, scanned and solved by the engine (temporary test, removed) | Same figures | 10 funded, $873,000; deferred CUT-1, CUT-2, CUT-3, CUT-4, CUT-6, CUT-9; CUT-1 trim $53,903 to $106,097; CUT-3 trim $192,694 to $99,306; snapshot e0ca68d7...a0a, byte-identical to the panel | PASS |
| J10 | CUT-5 (CPQ pricing tool) panel | Funded with a split | "Funded (#10 of 10)", "CUT-5 costs $150,000.00", who pays: Sales $107,138.73, Finance $42,861.27; same snapshot code. The split is covered by the J9 snapshot match, which hashes every funded epic's split | PASS |
| J11 | **Fair-split math, publish and privacy** tab | Ledger sums to $873,000 | Fair share $150,000 per team; spent Marketing $50,693.32, Sales $193,038.85, Finance $195,000.00, Customer Support $100,642.83, HR $173,000.00, Legal $160,625.00 (total $873,000.00); same snapshot code; Share the decision card with Jira space CUT and **Publish decision page to Confluence** | PASS |
| J12 | **Publish decision page to Confluence** | Dialog, then page id, link and **Open page** | Dialog: space "cutline-judge-test" (the judge's personal space), title "Cutline decision: CUT planning round", optional page id. Notice: "Published "Cutline decision: CUT planning round" in Confluence (page id 196758): https://<site>/wiki/x/lgAD" with **Open page**. Short link lgAD decodes to page 196758 | PASS |
| J13 | **Open page** | The decision page opens | Confluence page "Cutline decision: CUT planning round", published just now: "10 of 16 initiatives funded, 6 deferred.", "Budget used: $873,000 of $900,000.", the same snapshot code, the planning-aid disclaimer, and the funded table starting with CUT-12 Recruiting, HR $78,000.00 | PASS |
| J14 | Look for Ask Rovo in Jira and Confluence on the second site | Rovo chat with the Cutline agent | No Ask Rovo button on any page (LT-28). Not run on this site; the agent was checked on the main test site (checks 5.1 to 5.4 and R6) | NOT RUN (environment) |

Second-site result: install, board, sample epics, scan, notes, panels, ledger
and Confluence publish all PASS on production 2.0.0 as a judge account, with
every figure and the snapshot code matching the local engine. LT-25 and LT-26
are now confirmed live. Rovo could not be reached on this site (LT-28).

## 6. Change log of this report

| Date | Change |
|---|---|
| 2026-12-06 | Report created: pre-test checks, Step 0, Step 1, issues LT-01 to LT-07 |
| 2026-12-06 | Slider re-test (checks 1.6a to 1.6c); LT-06 closed; LT-08 and LT-09 added |
| 2026-12-06 | Step 2 setup: LT-10 added (Jira "spaces" wording) |
| 2026-12-06 | Step 2 checks 2.1 to 2.3 (sample epics created); LT-11 added |
| 2026-12-06 | Step 2 check 2.4 (scan); LT-12 (high), LT-13, LT-14 added with root cause |
| 2026-12-06 | Step 2 checks 2.5 to 2.7 (notes, Undo, Jira board); LT-15, LT-16 added |
| 2026-12-06 | Step 2 check 2.8 (CUT-1 in Jira); LT-15 root cause confirmed (priority "Critical") |
| 2026-12-06 | Step 2 checks 2.9, 2.10 (funding panel on funded and deferred epics); Step 2 closed PASS with issues; LT-17 added |
| 2026-12-06 | Step 3 checks 3.1 to 3.6 (save and load shared cutline, HR points); LT-18 added |
| 2026-12-06 | Step 3 check 3.7 (HR ballot) with local reproduction 3.7a; LT-19 added |
| 2026-12-06 | Step 3 checks 3.8 to 3.10 (sync to Jira, CUT-11 label, comment and panel) |
| 2026-12-06 | Step 3 check 3.11 (CUT-12 deferred comment); Step 3 closed PASS with issues; LT-20 added |
| 2026-12-06 | Step 4 check 4.1 (Confluence available, space chosen) |
| 2026-12-06 | Step 4 checks 4.2, 4.3 (publish dialog and result); LT-21 added |
| 2026-12-06 | Step 4 check 4.4 (real short link FoBP decodes to page 5210134) |
| 2026-12-06 | Step 4 check 4.5 (decision page import by short link; LT-02 confirmed on live v2.4.0) |
| 2026-12-06 | Step 4 check 4.4a (decision page content in Confluence) |
| 2026-12-06 | Step 4 check 4.6 (planning page 5112117, short link NQFO) |
| 2026-12-06 | Step 4 checks 4.7 to 4.9 (import by full URL and short link; identical snapshot code locally); Step 4 closed PASS with issues |
| 2026-12-06 | Step 5 checks 5.1 to 5.4 (Rovo agent, all figures verified locally); LT-22 added |
| 2026-12-06 | Forge logs pulled (empty); LT-23 added |
| 2026-12-06 | MCP documentation checked before the MCP test; LT-24 added |
| 2026-12-06 | MCP checks 5.5 to 5.7 (tools enabled for the Jira installation) |
| 2026-12-06 | MCP check 5.8 (Confluence installation left disabled) |
| 2026-12-06 | MCP check 5.9 (client signed in; tools not loaded) |
| 2026-12-06 | MCP check 5.10 (5 tools listed after enabling both installations) |
| 2026-12-06 | MCP checks 5.11 to 5.14 (tool calls verified against the engine); Step 5 closed PASS |
| 2026-12-06 | Fix batch: 18 issues fixed, version 2.5.0 deployed to development; section 5 added |
| 2026-12-06 | Re-test R1 (space CT2 created) |
| 2026-12-06 | Re-test R2a (old screens cached after deploy) |
| 2026-12-06 | Re-test R2b (2.5.0 screens after hard reload); LT-25 added |
| 2026-12-06 | Re-test R2c (sample epics in CT2; LT-11 confirmed) |
| 2026-12-06 | Re-test R3 (scan of CT2: LT-12, LT-13, LT-15, LT-20 confirmed live) |
| 2026-12-06 | Re-test R4 (CT2-3 description and panel); LT-26 added |
| 2026-12-06 | Re-test R5 (publish with page id, link and Open page; LT-21 confirmed) |
| 2026-12-06 | Re-test R6 (Rovo reason for HR-108; LT-22 confirmed); re-test closed PASS |
| 2026-12-06 | LT-25 and LT-26 fixed; version 2.6.0 deployed to development |
| 2026-12-06 | Production deploy (version 2.0.0); section 7 added |
| 2026-12-06 | Sharing form requirements; public privacy and support pages published |
| 2026-12-06 | Sharing link created (Jira and Confluence) |
| 2026-12-06 | Second-site install from the sharing link (judge account); LT-27 added; judge guide install note |
| 2026-12-06 | Second site: checks J1, J2 (start screen and Q3 example on production) |
| 2026-12-06 | Second site: checks J3 to J5 (space CUT, sample epics, scan $873,000; LT-25 confirmed) |
| 2026-12-06 | Second site: check J6 (scan notes) |
| 2026-12-06 | Second site: checks J7 to J9 (panels on CUT-3 and CUT-1; LT-26 confirmed; local engine match) |
| 2026-12-06 | Second site: checks J10, J11 (funded panel CUT-5, ledger) |
| 2026-12-06 | Second site: checks J12, J13 (Confluence publish, link and page) |
| 2026-12-06 | Second site: check J14 (no Rovo); LT-28 added; second-site result; guide Rovo note |
