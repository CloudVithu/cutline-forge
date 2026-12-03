# Cutline judge testing guide

Words in bold type are the exact labels you will see on screen. Open Cutline
from Jira's Apps menu: it is called **Cutline budget planner**. The
built-in examples use made-up numbers.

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

You need a Jira project where you can create and edit work items.

1. Click **Scan Jira project**, choose a project and a total budget, and click
   **Scan project**. Cutline reads open epics (or top-level work items when a
   project has no epics) as you. Costs come from a Budget, Cost or Story
   Points field if there is one; otherwise they are estimated, and the notes
   under **Plan source** list which ones.
2. No epics yet? In the same dialog choose an example and click **Create
   sample epics in Jira...**, then confirm with **Create 16 work items** (for
   the Q3 example). They are labelled cutline-sample and their Blocks links
   are created.
3. Open one funded and one deferred epic in Jira. The **Cutline funding
   check** panel shows its status, who pays, or how to make the cutline.
4. In **Fair-split math, publish and privacy**, enter the project key and
   click **Save as shared project cutline**, then **Save shared cutline**.
   This needs project admin or Jira admin rights.
5. To vote as a team: **Scan Jira project**, pick the project, click **Load
   saved cutline**. In **Team priorities and voting** pick your team, change
   points, and click **Submit HR ballot to OPS** (the label names your team
   and project). The board updates with the ballot.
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
   link works too) and click **Import page**. Links to other sites are
   refused. Notes list every cell Cutline had to guess.
3. In **Fair-split math, publish and privacy** click **Publish decision page
   to Confluence**, pick a space, and confirm with **Create page**. To update
   an earlier page instead, enter its page id and confirm with **Update
   page**.

## 4. Rovo agent

Rovo needs an Atlassian plan with Rovo turned on; it is not available on
every free site. Open the **Cutline budget planner** agent in Rovo chat and
try the three conversation starters:

- **Load the Q3 six-team planning example and compare against naive voting**
- **What drops below the cutline if the budget shrinks by 15 percent?**
- **How can deferred epic HR-108 make the cutline?**

The agent is instructed to take every number from Cutline's actions and to
copy the snapshot code only when Cutline returns one.

## 5. External MCP client

Cutline also exposes its five actions as tools through Atlassian's remote MCP
server, so a client such as Claude Code or Cursor can call them. Connect the
client to Atlassian's MCP server (Atlassian documents the address, currently
https://mcp.atlassian.com/v1/mcp) and sign in. A site admin may need to
enable Cutline's tools for the connected app in Atlassian administration.
The sign-in asks for broad access to your Atlassian products, so connect with
a test site. We have not walked through this client setup ourselves on the
current Atlassian admin screens, so check Atlassian's documentation if a
screen differs.

## 6. Privacy and cleanup

- In **Fair-split math, publish and privacy**, click **Delete my working
  data** and confirm with **Delete my data**. Your working copy, undo copy,
  and your name and points on project ballots are removed.
- A project admin can click **Clear shared project cutline** and confirm with
  **Clear cutline and ballots**. Sample work items created in Jira are not
  deleted by Cutline; delete them in Jira if you want.
