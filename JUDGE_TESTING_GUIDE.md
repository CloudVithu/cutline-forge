# Cutline judge testing guide

Words in bold type are the exact labels you will see on screen. Open Cutline
from Jira's Apps menu: it is called **Cutline budget planner**. The
built-in examples use made-up numbers.

To install, open the installation link from the submission while signed in
as an admin of your Atlassian site. Choose the site, keep both Confluence
and Jira ticked, and click "Install". If one of them shows "Installation
failed. Try again or contact app owner", click "Install" again. In our test
on a new site, Jira failed the first time and installed on the second click.

## 1. The 60-second tour (no setup)

1. Click **Load Q3 example ($900K)**. Six teams bring $1.8M of epics to a
   $900K meeting. The headline reads "10 of 16 epics funded, $888,000 of
   $900,000 used."
2. Click **Compare with naive voting**. On the left, naive points-per-dollar
   voting: HR and Legal get nothing, the $80,000 Customer Proof Hub (CS-401)
   is killed by an even-split veto, and MKT-201 is funded without its
   required blocker OPS-101. On the right, how Cutline fixes each one.
3. Click **Cutline fair split** to go back. Each funded epic shows a coloured
   bar of who pays. OPS-101 is marked "Required by MKT-201".
4. Below the dashed cutline, HR-108 says "Trim $46,251.00 (to $48,749.00) to
   make the cut". Click **Try $48,749.00 on my copy**. HR-108 is now funded,
   and you can see the trade-off: HR-109 drops below the cutline because HR's
   share is used up. Click **Undo**.
5. Drag the **Budget envelope** slider. The numbers under it preview the
   funded count and spend at that budget before you let go; letting go
   applies it to your working copy (Undo works here too).
6. Open **Team priorities and voting**, pick a team, and click **Test 10x
   score inflation**. With **Normalize team points** on, the funded epics and
   every co-pay stay the same ($0.00 change). Click **Undo**.

Everything above changes only your own working copy. Nothing in Jira changes.

## 2. Live Jira scan, sample epics and sync

You need a Jira space where you can create and edit work items. Newer Jira
sites call projects "spaces": in Jira's sidebar, click the + next to Spaces,
pick the Kanban template, and give it a key such as CUT.

1. No epics yet? Click **Scan Jira project**, choose the space, then under
   the example choose Q3 and click **Create sample epics in Jira...**.
   Confirm with **Create 16 work items**. They are labelled cutline-sample,
   their Blocks links are created, and each description lists its owning
   team, estimated cost and team points. The board now shows the example on
   the new keys: "10 of 16 epics funded, $888,000 of $900,000 used." Undo in
   Cutline does not remove the work items; delete them in Jira if you want.
2. Click **Scan Jira project**, choose the space and a total budget, and
   click **Scan project**. Cutline reads open epics (or top-level work items
   when a space has no epics) as you. Each cost comes from a Budget, Cost or
   Estimate ($) field, or from an "Estimated cost:" line in the description;
   otherwise it is estimated from story points or priority. The notes under
   **Plan source** say which. For the sample epics the costs and team points
   come back exactly, but a scan starts every team with an equal share of
   the budget ($150,000 each of $900,000), so it funds a different set:
   "10 of 16 epics funded, $873,000 of $900,000 used."
3. Open one funded and one deferred epic in Jira. A team-managed Kanban
   board does not show epics as cards, so open them by key (for example
   /browse/CUT-1) or from the space's List view. On the work item, click the
   small apps button next to the title and choose **Cutline funding check**.
   The panel shows the epic's status, who pays, or how to make the cutline.
4. In **Fair-split math, publish and privacy**, enter the space key and
   click **Save as shared project cutline**, then **Save shared cutline**.
   This needs project admin or Jira admin rights.
5. To vote as a team: **Scan Jira project**, pick the space, click **Load
   saved cutline**. In **Team priorities and voting** pick your team, change
   points, and click **Submit HR ballot to OPS** (the label names your team
   and space). It submits the points in the table; you do not need to save
   them first. The board updates with the ballot.
6. Click **Sync labels and comments to Jira** and confirm with **Update 16
   work items**. Each work item gets cutline-funded or cutline-deferred and
   one comment with its cost split or trim target and the snapshot code.

## 3. Confluence QBR import and decision publish

You need Cutline installed in Confluence on the same site.

1. Make a Confluence page with a table that has Key, Title and Cost columns
   (Team, Blocked By and one points column per team are optional), and
   optionally a second table with Department and Budget columns. Keys can be
   Jira smart links; Cutline reads the issue key from them.
2. Click **Import Confluence page**, paste the page link (a /wiki/x/ short
   link from Share works too) and click **Import page**. Links to other
   sites are refused. Notes list every cell Cutline had to guess. Both kinds
   of link give the same plan and the same snapshot code.
3. In **Fair-split math, publish and privacy** click **Publish decision page
   to Confluence**, pick a space, and confirm with **Create page**. The
   message names the page, its page id and its link; **Open page** opens it.
   To update that page later, enter its page id and confirm with **Update
   page**. A published decision page is a result, not a planning table, so
   Cutline will not import it back.

## 4. Rovo agent

Rovo needs a Standard or higher plan with Rovo turned on. On a new free
site there is no Ask Rovo button (we saw this on a new free developer
site); every other section of this guide works without Rovo. Click Ask Rovo in Jira's top bar, open the **Cutline budget
planner** agent and try the three conversation starters:

- **Load the Q3 six-team planning example and compare against naive voting**
- **What drops below the cutline if the budget shrinks by 15 percent?**
- **How can deferred epic HR-108 make the cutline?**

Rovo asks you to confirm before loading the example, because that action
changes your Cutline working copy. The agent is instructed to take every
number from Cutline's actions and to copy the snapshot code only when
Cutline returns one.

## 5. External MCP client

Cutline exposes its five actions as MCP tools, so a client such as Claude
Code can call them. We tested these steps with Claude Code on 2026-12-06.
The sign-in gives the client access to the site you choose, so use a test
site.

1. A site admin turns the tools on. In Atlassian Administration
   (admin.atlassian.com), open your site, then Connected apps, find Cutline,
   click "View app details", and under Tools click "Enable tools". Cutline
   is listed once for Jira and once for Confluence: turn the tools on for
   both. In our test the client listed no tools until both were on.
2. Add Cutline's MCP address to the client. With Claude Code, in an empty
   folder:

   claude mcp add --transport http cutline https://mcp.atlassian.com/forge/cf43b797-d4d2-4084-ad0b-85063b77def2

   This is Cutline's own address, as Atlassian documents for Forge app
   tools; it is not the address of Atlassian's general MCP server.
3. Start the client, run /mcp, choose cutline and authenticate. In the
   browser, pick your site and approve. The client lists five tools:
   "Evaluate the budget cutline", "Simulate a budget change", "Explain one
   epic's funding", "Compare with naive voting" and "Load an example plan".
   If the tools do not appear, restart the client.
4. Ask: "Use the cutline tools: load the Q3 six-team planning example, then
   evaluate the cutline." The answer reports 10 of 16 epics funded and
   $888,000 spent, with the same snapshot code that Rovo returns for the
   example.

## 6. Privacy and cleanup

- In **Fair-split math, publish and privacy**, click **Delete my working
  data** and confirm with **Delete my data**. Your working copy, undo copy,
  and your name and points on project ballots are removed.
- A project admin can click **Clear shared project cutline** and confirm with
  **Clear cutline and ballots**. Sample work items created in Jira are not
  deleted by Cutline; delete them in Jira if you want.
