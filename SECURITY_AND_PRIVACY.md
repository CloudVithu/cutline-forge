# Cutline security and privacy

## Permissions (scopes)

Cutline asks for exactly these 8 scopes. A test maps every Jira and Confluence
call in the code to the scope it needs and fails if a call needs a scope that
is not listed, or if a listed scope is not used.

| Scope | Why Cutline needs it |
| --- | --- |
| `read:jira-work` | Search epics (`POST /rest/api/3/search/jql`), read fields, projects, permissions and single work items |
| `write:jira-work` | Only after you confirm: create sample epics and their Blocks links, add cutline labels and comments |
| `read:jira-user` | Who you are (`/rest/api/3/myself`) and this site's address (`/rest/api/3/serverInfo`) |
| `read:space:confluence` | List Confluence spaces to publish into |
| `read:page:confluence` | Read a QBR page you import, and the current version of a page you update |
| `write:page:confluence` | Only after you confirm: create or update the decision page |
| `storage:app` | Forge key-value storage for working copies, shared cutlines and ballots |
| `report:personal-data` | The weekly personal-data report to Atlassian (see below) |

Cutline does not ask for `manage:jira-configuration`, any graph scope, or any
external network access (no `permissions.external` entries).

## Acting as you, never as the app

- Every Jira and Confluence request runs as the signed-in person
  (`api.asUser()`), so Cutline can never read or change anything that person
  could not. A test fails if `asApp()` appears anywhere in the source.
- Product URLs are built with Forge's `route` template, which encodes values
  and refuses path tricks; issue keys, project keys and page ids are also
  checked against strict patterns first.
- Writes to Jira or Confluence (sample epics, labels and comments, decision
  pages, saving or clearing a shared cutline) only happen after you confirm in
  the UI, and only if your own Jira permissions allow them (checked first).

## Shared plans and hidden work items

- Your working copy is yours alone, stored under your Atlassian account id,
  which Cutline takes from Forge's request context and never from anything
  your browser sends.
- A shared project cutline is shown to someone only if they can browse that
  project and, for live plans, can see every work item in it. Cutline checks
  this with one search as that person (`key in (...)`), which respects Jira
  issue security levels. If any work item is hidden, or was deleted or moved,
  the plan is refused without naming which one.
- The issue panel uses the same rule, so it never mentions a blocker or rival
  epic you cannot see. For your own working copy it still confirms you can
  open the work item.
- Confluence links you paste must point to this site; others are refused
  before anything is opened.

## No outside network calls

Cutline's code makes no network calls of its own: no `fetch`, XMLHttpRequest,
WebSocket or beacon calls in `src/`. The browser UI loads no external fonts,
images, stylesheets or scripts. Some bundled Atlassian and Vite library code
contains `fetch` calls for the app's own files and Forge-provided URLs that
Cutline does not use; a test confirms the bundles contain no other site
addresses beyond documentation links inside library error messages.

## Personal data

What Cutline stores about people:

| Stored | Where | Removed when |
| --- | --- | --- |
| Your working copy and one undo copy | `cutline:working-round:v1:<accountId>`, `cutline:working-undo:v1:<accountId>` | You click **Delete my working data**, or your account is closed |
| Your team ballots (account id, display name, points) | `cutline:project-ballots:v1:<projectKey>` | You delete your data, an admin clears the cutline, or your account is closed |
| Who saved a shared cutline (account id, display name) | `cutline:project-round:v1:<projectKey>` | Name and id are removed if the account is closed |
| A registry entry per account | `cutline:account:<accountId>` | Your account is closed |

How it is kept honest:

- **Write-ahead registry.** Before storing anything tied to an account,
  Cutline records that account in the registry.
- **Weekly sweep.** The weekly job first scans all stored records for account
  ids missing from the registry (for example after an interrupted write) and
  registers them, so nothing goes unreported.
- **Weekly report.** It reports every registered account to Atlassian in
  batches of 90 (`privacy.reportPersonalData`). For a **closed** account it
  deletes that person's working and undo copies, removes their ballots, and
  clears their name from "saved by". For an **updated** account it replaces
  the stored display name with "Team member" or "Project admin" and keeps the
  ballot points.
- **Failures are retried.** If one batch fails, it is counted and the other
  batches still run; next week's run retries it.
- **Logs hold counts only.** The job logs and returns numbers (reported,
  closed, updated, failed batches), never ids, names or project keys.

Apart from that job, Cutline writes one log line only when a call from the
screen fails unexpectedly or runs out of time: the name of the call, the
error code and the kind of error (for example `TypeError`). It never logs
the error text, account ids, names, or any epic, issue or page content.

## Limits we are open about

- Built-in examples use made-up numbers.
- The fairness check is a check we run and report, not a guarantee; trim
  targets are verified boundaries, not promises about every lower price.
- The Jira scan reads a cost from a Budget, Cost or Estimate ($) field, or
  from an "Estimated cost:" line in the description; otherwise it estimates
  the cost from story points ($10,000 per point) or priority and says so in
  the notes.
