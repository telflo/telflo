# Git sync: design

Status: design, reviewed against the code, waiting for the product owner's
approval; not yet planned. Date: 2026-12-15.

Git sync lets a team connect a Telflo configuration to a YAML file in their
own git repository. Git becomes the configuration's source of truth: a
change becomes a published version only when it is merged in git. People
can still start a change in Telflo (on the canvas, in YAML, through the CLI,
the MCP server or the API), but Telflo turns it into a pull request instead
of publishing it. OpAMP stays the delivery path to the collectors.

- [Why](#why)
- [Goals, non-goals and anti-goals](#goals-non-goals-and-anti-goals)
- [Decisions](#decisions)
- [Approaches considered](#approaches-considered)
- [How it works for a user](#how-it-works-for-a-user)
- [Architecture](#architecture)
- [Data model](#data-model)
- [The sync loop](#the-sync-loop)
- [Opening a pull request from Telflo](#opening-a-pull-request-from-telflo)
- [Pull request checks](#pull-request-checks)
- [Auto-deploy](#auto-deploy)
- [Connecting and disconnecting](#connecting-and-disconnecting)
- [Surfaces: API, CLI, MCP, web](#surfaces-api-cli-mcp-web)
- [Hosted and self-hosted](#hosted-and-self-hosted)
- [Security](#security)
- [Failure handling](#failure-handling)
- [Phasing](#phasing)
- [Calls made after review](#calls-made-after-review)
- [Open questions](#open-questions)
- [Left to the builder](#left-to-the-builder)

## Why

Teams that already keep collector configurations in git, with a review flow
they trust, want Telflo to fit that workflow instead of moving their editing
into Telflo. The common objection from those teams is "we would just use
Argo CD / GitOps". Git sync answers it: git stays the source of truth and
the historical record, and Telflo adds what plain GitOps lacks:

- validation with the real collector version, and pipeline tests, on every
  pull request;
- delivery over OpAMP with no pod rollout per config change;
- each collector reporting the config it runs and whether it applied;
- a canvas, YAML editor and AI agents (MCP) that can propose changes, with a
  person approving them in a pull request.

Success: a team connects an existing repository in minutes, keeps reviewing
in GitHub as before, and sees every merge show up in Telflo as a published
version, on collectors within a minute where they asked for that.

## Goals, non-goals and anti-goals

**Goals**

- Connect a Telflo configuration to one file on one branch of a GitHub
  repository (github.com or GitHub Enterprise Server), then GitLab.
- Every change to that file on that branch becomes a published version in
  Telflo, carrying the commit's id, message and author.
- Changes started in Telflo become pull requests, never direct publishes.
- Telflo validates and tests every pull request that touches a connected
  file and posts the result on the pull request.
- Collector groups can opt in to deploying each new version automatically.
- Works for the hosted Telflo and for self-hosted installs that GitHub
  cannot reach.
- New git hosts are added as plug-ins, without changing the sync logic.

**Non-goals for the first release**

- Test suites and validation rules in git. They stay in Telflo and carry
  over from version to version, as today. (The CLI's test spec format,
  `telflo test --spec`, is the natural file format when they move.)
- Which collector group runs which config, declared in git (a "manifest"
  file). Assignments stay in Telflo.
- Configs embedded in another file (a Helm `values.yaml`, an OpenTelemetry
  Operator manifest). The data model reserves a key path for them; the
  first release reads whole files only.
- Hosts other than GitHub and GitLab; a plain-git read-only mode.
- Staged or canary rollouts.
- Telflo merging pull requests. Merging is always done in the git host.

**Anti-goals: it fails, even if it works, when**

- Telflo and git can both change a connected config, so either side can
  silently overwrite the other. There is one source of truth: git.
- Connecting a repository changes what any collector runs without a person
  having turned on auto-deploy for that group.
- A self-hosted install needs to be reachable from the internet to work.
- Telflo keeps copies of customers' repositories, or writes config text,
  file contents or credentials into logs, errors or audit rows.
- A webhook's payload is trusted as the truth about a repository.

## Decisions

Made with the product owner:

1. **Edits flow (option "Telflo opens pull requests").** A connected config
   can be changed in git or in Telflo. In Telflo, Publish is replaced by
   **Open pull request**. A change becomes real only when merged in git.
   Rejected: git-only, read-only in Telflo (loses the editor and the agent
   story); two-way sync with direct commits (two sources of truth,
   conflicts, skips review).
2. **Deploy (option "auto-deploy switch per collector group").** A merge
   publishes a new version. Each collector group has an **Auto-deploy
   merged changes** switch, off by default. Groups with it on move to the
   new version; the others wait for a manual deploy, as today. Rejected for
   now: manual only (merging does not mean running); assignments declared
   in git (much more work; can be added later on top of the same switch).
3. **Hosts.** GitHub first (github.com and GitHub Enterprise Server), then
   GitLab (gitlab.com and self-managed). More hosts later, so hosts are
   plug-ins behind one interface.
4. **Scope.** Configs only. Tests stay in Telflo.
5. **Repository layout.** Plain collector YAML files first, one file per
   configuration. Embedded configs later.
6. **Build approach.** Inside Telflo's API, talking to the hosts' REST APIs
   (below).
7. **Who authors Telflo's pull requests: whoever the request acts as.**
   - **A person**, directly or through an agent acting for them (their
     browser session, their personal token, or an agent signed in as
     them): Telflo commits and opens the pull request with that person's
     own GitHub account, which they connect once. Review rules then work
     as usual: they cannot approve their own change, and GitHub's email
     privacy settings apply.
   - **A service account** (an unattended agent, a CI job): Telflo's app
     is the author, and the pull request says it was automated and names
     the service account.

   Rejected: the app as author for everyone (the person who made the
   change could approve it themselves); the person's Telflo email as
   commit author (puts their email permanently in the repository's
   history and doesn't fix self-approval).
8. **One GitHub organization can serve several Telflo organizations.**
   GitHub allows one installation of an app per GitHub account. Several
   Telflo organizations (for example staging and production) may attach
   the same installation. Each picks which repositories it may use, and
   attaching requires the person to show, through their own GitHub
   account, that they can access that installation and those
   repositories. Rejected: one Telflo organization per installation (a
   second Telflo organization could not connect at all).

## Approaches considered

| | Approach | Trade-offs | Verdict |
|---|---|---|---|
| 1 | **In the API, through the hosts' REST APIs.** A git sync module with a background loop in the API process, Postgres as its queue, host plug-ins making HTTPS calls. | No new container; no repository copies on disk; works through corporate HTTP proxies; fits the API's existing shape (HTTP in, Postgres, background loops like the test-run dispatcher). The API takes on more background work, and each host needs a plug-in (needed for pull requests and checks in any approach). | **Chosen** |
| 2 | **A separate git sync service** talking to the API with a service account. | Isolates git credentials from the API. Another image and moving part in Compose and Helm for every self-hoster, and the API still needs new endpoints (publish from a commit, auto-deploy). | Rejected |
| 3 | **Teams' CI pipelines push into Telflo** (a GitHub Action and GitLab template calling `telflo validate`, `telflo test`, `telflo config push --publish`). | Cheapest. Telflo never sees the repository, so it cannot show whether it matches git; the Open pull request button still needs repository access; every team wires it up themselves. | Later, as an extra |

Within approach 1, the **git command** (cloning repositories and pushing
with `git`) was also rejected: it needs disk per API replica for possibly
large repositories, the `git` binary and its credential handling in the
API image, and still needs the hosts' APIs for pull requests and checks.
The REST APIs read single files at a commit and create commits on branches
directly. A read-only plain-git plug-in remains possible later for hosts
with no pull request API.

## How it works for a user

1. **An admin connects GitHub** in the organization's settings, under Git.
   They sign in with their GitHub account, install the Telflo GitHub App on
   the repositories they choose (or pick an installation that already
   exists, for example one another Telflo organization uses), and choose
   which of its repositories this Telflo organization may use. On a
   self-hosted install, a product admin first creates the install's own
   GitHub App in a few clicks (see
   [Hosted and self-hosted](#hosted-and-self-hosted)).
2. **A member connects a configuration** to a file: repository, branch
   (default: the repository's default branch) and path, for example
   `acme/otel-configs`, `main`, `collectors/gateway.yaml`.
   - If the file exists, Telflo shows its difference from the
     configuration's latest published version and, on confirmation,
     publishes it as a new version in the member's own request. Nothing is
     deployed. A configuration that was never published becomes visible to
     every member at this point, as with any first publish, and the
     confirmation says so.
   - If it does not exist, Telflo opens a pull request that adds it with
     the latest published version's YAML. The connection becomes active
     when that pull request is merged. This needs a configuration with at
     least one published version; a never-published one is asked to
     publish first.
   - **New configuration from git** creates the configuration and publishes
     the file as version 1, in the member's own request.
   - A configuration's **collector version** (the version Telflo validates
     and tests it with) is not in the file. For a connected configuration
     it is a setting of the connection, changed in Telflo, and applies to
     pull request checks at once and to every version synced afterwards.
3. **Each person connects their own GitHub account once**, the first time
   they open a pull request from Telflo (or ahead of time in their account
   settings).
4. **Someone changes the file in git** and merges a pull request. Within a
   minute (seconds on the hosted Telflo), Telflo publishes a new version,
   labeled with the commit. Groups with auto-deploy on move to it.
5. **Someone changes the config in Telflo.** They edit and save drafts and
   run tests as today, then click **Open pull request**. Telflo commits the
   draft's YAML to a new branch as them and opens a pull request in their
   name. Saving the draft again and clicking **Update pull request** adds a
   commit to the same branch. The team reviews and merges in GitHub; step 4
   follows.
6. **Every pull request that touches a connected file** gets a **Telflo**
   check: validation with the configuration's collector version, then the
   configuration's saved tests, with a link to the results in Telflo.
   Teams can make the check required in GitHub's branch protection.

What changes in Telflo for a connected configuration:

- A badge on the configuration: repository, branch, path, last synced
  commit, and the connection's status.
- Publish is replaced by Open pull request, in the editor and everywhere
  else (API, CLI, MCP).
- Each version synced from git shows its commit id (linked), message and
  author.
- Deploying any published version by hand, rollbacks included, works as
  today. A group with auto-deploy on moves again on the next merge.

## Architecture

```mermaid
flowchart LR
  subgraph Host["Git host (GitHub, later GitLab)"]
    Repo[("Repository<br/>collectors/*.yaml")]
    PR["Pull requests<br/>+ Telflo check"]
  end

  subgraph Telflo["Telflo install"]
    Web["Web app<br/>editor, badge,<br/>Open pull request,<br/>auto-deploy switch"]
    GW["Gateway (nginx)"]
    subgraph API["API process (each replica)"]
      Routes["Routes<br/>/api/v1 (browser)<br/>/api/public/v1 (tokens)<br/>webhook receiver"]
      GitMod["Git sync module<br/>links, pull requests,<br/>connections"]
      Loop["Git sync loop<br/>(background, leased)"]
      Plugins["Host plug-ins<br/>GitHub | GitLab | …"]
      Cfg["Configurations service<br/>versions, publish"]
      Fleets["Fleets service<br/>assign to group"]
      Tests["Validation + test runs<br/>(existing)"]
    end
    DB[("PostgreSQL<br/>telflo_platform<br/>+ git tables, sealed secrets")]
    OpAMP["opamp-server<br/>publications, groups"]
    Val["Collector validator"]
    Tester["Collector tester<br/>+ OTTL evaluator"]
  end

  Collectors["Collectors<br/>(OpAMP Supervisor)"]

  Web --> GW --> Routes
  Routes --> GitMod
  GitMod --> DB
  Loop --> DB
  Loop --> Plugins
  GitMod --> Plugins
  Plugins -- "HTTPS: read commits and files,<br/>push branches, open PRs, post checks" --> Repo
  Plugins --> PR
  Repo -. "webhook (optional nudge)" .-> GW
  Loop --> Cfg --> OpAMP
  Loop --> Fleets --> OpAMP
  Loop --> Tests
  Tests --> Val
  Tests --> Tester
  Collectors -- "poll" --> OpAMP
```

Everything new lives in the API: a **git sync module** (routes, services,
repositories) and a **git sync loop**, a background loop registered and
started like the test-run dispatcher (`apps/api/src/index.ts`,
`modules/test-runs/background.ts`). Every API replica runs the loop; they
share work through Postgres with leases, so no work is done twice. Host
calls go through **host plug-ins** behind one interface. The loop publishes
through the existing configurations service and deploys through the
existing fleets service, so locks, row-level security and the check for
undefined variables apply unchanged. (Assignments are not audited today;
auto-deploys and the switch get audit events of their own, below.)

### The host plug-in interface

Every call the sync logic makes to a host goes through this interface
(names are indicative):

| Operation | Used for |
|---|---|
| `headOf(repo, branch, etag?)` | the branch's latest commit; `notModified` when the ETag matches |
| `changedPaths(repo, fromSha, toSha)` | which files changed between two commits |
| `fileAt(repo, sha, path)` | a file's bytes and blob id at a commit, or `missing` |
| `lastCommitFor(repo, sha, path)` | the newest commit at or before `sha` that touched `path`: id, message, author, URL |
| `openPullRequests(repo, base, etag?)` | open pull requests into a branch, with head commit ids |
| `commitFile(repo, branch, path, bytes, baseBlob, message, author)` | create or update a branch with one commit |
| `createBranch(repo, name, fromSha)` | branch for a new pull request |
| `openPullRequest(repo, head, base, title, body)` | the pull request's number and URL |
| `pullRequestState(repo, number)` | open, merged (with merge commit), closed |
| `postCheck(repo, sha, name, status, summary, detailsUrl)` | create or update the Telflo check |
| `verifyWebhook(headers, rawBody)` | the delivery is authentic; returns the repository and the kind of event |
| `listRepositories(connection)` | the repositories the connection can see, for the connect screens |

GitHub implements these with a GitHub App's tokens (REST API; `commitFile`
through the contents API; checks through the checks API). Reads, checks and
service-account pull requests use the installation's token. A person's
`createBranch`, `commitFile` and `openPullRequest` use **their own user
access token** for the app, so GitHub records them as the author and
applies their own repository permissions.
GitLab maps them to its repository files, commits, merge requests and
commit status APIs. A plug-in owns pagination, rate limits and its host's
errors, and reports a small set of outcomes to the sync logic:
`ok`, `notModified`, `missing`, `rateLimited(retryAt)`, `unauthorized`,
`forbidden`, `conflict`, `unavailable`.

## Data model

New tables in `telflo_platform` (Kysely schema in
`packages/db/src/schema.ts`, migrations in `packages/db/migrations`), each
with `organization_id` and row-level security like their neighbours.
Columns are indicative.

- **`git_apps`** (install-wide, not per organization): a host application
  this install uses. `provider` (`github`, later `gitlab`), `base_url`
  (`https://github.com` or a GitHub Enterprise Server URL), `app_id`,
  `app_slug`, `client_id`, sealed `private_key`, sealed `webhook_secret`,
  `webhooks_enabled`. On the hosted Telflo this comes from settings instead
  of a row.
- **`git_connections`**: an organization's access to a host account.
  `git_app_id`, `installation_id` (GitHub) or sealed token (GitLab),
  `account_login`, `status` (`active`, `suspended`, `removed`),
  `created_by_user_id`, timestamps. Unique per (organization,
  installation); the same installation may be attached by several
  organizations. A connection also owns the organization's **git sync
  service account** (a `service_accounts` row), the identity the loop acts
  as when it publishes.
- **`git_connection_repositories`**: the repositories a connection may use,
  chosen when attaching: `git_connection_id`, `repo_id`,
  `repo_full_name`. Telflo refuses any repository not listed, even when
  the installation's token could reach it. Only repositories the attaching
  person can access on GitHub (through their own token) can be chosen.
- **`git_user_accounts`**: a person's own GitHub account, connected once
  per install-wide app: `user_id`, `git_app_id`, `provider_user_id`,
  `login`, sealed `refresh_token`, `refresh_expires_at`. Owned by the
  person (row-level security on `user_id`, like `personal_api_tokens`),
  not by an organization. Access tokens are refreshed per use and kept in
  memory only.
- **`git_watched_branches`**: one row per repository and branch any link
  watches; the unit the loop polls. `git_connection_id`, `repo_id` (the
  host's stable id), `repo_full_name`, `branch`, `last_head_sha`, `etag`,
  `pulls_etag`, `next_poll_at`, `lease_owner`, `lease_until`,
  `failure_count`, `last_error_code`.
- **`git_links`**: a configuration's connection to a file. Unique per
  configuration, and unique per (organization, branch, path); two
  organizations may each connect a configuration to the same file.
  `configuration_id`, `git_watched_branch_id`, `path`, `key_path` (null;
  reserved for embedded configs), `state` (`pending_first_merge`,
  `active`, `file_missing`, `invalid_file`, `connection_lost`),
  `last_synced_sha`, `last_synced_blob`, `collector_version` (the pin
  for pull request checks and for every version synced from git, changed
  in Telflo on the connection), `created_by_user_id`, timestamps.
- **`git_version_commits`**: the commit behind a version synced from git.
  `configuration_version_id` (unique), `commit_sha`, `commit_url`,
  `author_login`, `committed_at`, `message_title`. The message and author
  are organization content: never logged or audited.
- **`git_pull_requests`**: pull requests Telflo opened, and pull requests
  it checks. `git_link_id`, `number`, `url`, `head_branch`, `head_sha`,
  `state`, `opened_from_version_id` (null for pull requests opened by hand
  in the host), `opened_by_user_id` (the person, or the service account),
  `opened_as` (`person`, `app`).
- **`git_checks`** (phase 2): one Telflo check of one file at one commit.
  `git_link_id`, `commit_sha`, `blob`, `collector_version`, `state`
  (`queued`, `running`, `passed`, `failed`, `errored`), the host's check
  id, the summary counts, and its runs (below, under
  [Pull request checks](#pull-request-checks)). Visible to every member of
  the organization. Unique per (link, blob, collector version, tests
  source), which is what lets a merge reuse a pull request's result.
- **`collector_group_auto_deploy`**: the switch. Collector groups live in
  the opamp-server, so the switch lives here, keyed by `fleet_id` and
  `group_id`: `enabled`, `changed_by_user_id`, `changed_at`,
  `last_result` (`deployed`, `skipped_checks_failed`,
  `skipped_variables_undefined`, `failed`), `last_result_at`,
  `last_version_id`.
- **`git_sync_tasks`**: the queue for one-off work the loop does: `kind`
  (`sync_branch`, `check_pull_request`, `auto_deploy`, `refresh_pull_request`),
  `payload` ids, `run_after`, `attempts`, lease columns. The same claim
  pattern as `test_runs`.

Changes to existing behavior:

- `configuration_versions` gets no new columns; `git_version_commits` holds
  the commit. A version synced from git is created and published by the
  organization's git sync service account, with label
  `<short sha> <message title>` (cut to 80 characters). The service
  account can do this because a connected configuration is always already
  published, so visible to every member (connecting publishes in the
  member's own request; see
  [How it works for a user](#how-it-works-for-a-user)).
- **Which version a synced version copies its tests and rules from.** When
  the merged file is exactly the YAML of a Telflo pull request's draft
  (`opened_from_version_id`, if it still exists), from that draft, so tests
  written alongside the change carry over. Otherwise, from the latest
  **published** version, never from someone's unpublished draft.
- **"Latest version" in this design always means the latest published
  version**: for the difference shown on connect, the file Telflo adds for
  a missing file, and the "nothing changed, publish nothing" rule.
- Publishing a version of a configuration with an `active` or
  `pending_first_merge` link is refused, from every surface, with 409
  `configuration_git_managed`. Only the git sync loop publishes it.
- **New audit events**: connection attached and removed; configuration
  connected, re-pointed and disconnected; pull request opened; the
  auto-deploy switch changed; each auto-deploy (or the reason it was
  skipped). Group assignments are not audited today, so auto-deploys need
  these events to leave a trail.
- **Organization deletion is a soft delete**, so nothing cascades. Deleting
  an organization marks its connections `removed`, deletes their sealed
  secrets, and stops its watched branches; the loop skips organizations
  marked deleted.
- Secrets (`private_key`, `webhook_secret`, people's GitHub refresh
  tokens, GitLab tokens) are sealed with
  AES-256-GCM under a new key ring, `TELFLO_GIT_ENCRYPTION_KEY` and
  `TELFLO_GIT_PREVIOUS_ENCRYPTION_KEYS`, the same scheme as
  `modules/quick-deploy/sealed-values.ts`, with associated data binding
  each value to its row.

## The sync loop

```mermaid
sequenceDiagram
  autonumber
  participant Dev as Developer
  participant GH as GitHub
  participant Loop as Git sync loop (API)
  participant DB as PostgreSQL
  participant Cfg as Configurations service
  participant Chk as Validation and tests
  participant Fl as Fleets service
  participant Op as opamp-server
  participant Col as Collectors

  Dev->>GH: merge pull request into main
  GH--)Loop: webhook push (optional, nudges next_poll_at to now)
  Loop->>DB: claim due watched branch (lease)
  Loop->>GH: headOf(main, etag)
  GH-->>Loop: new head sha
  Loop->>GH: changedPaths(last_head_sha, head)
  loop each link whose path changed
    Loop->>GH: fileAt(head, path) and lastCommitFor(head, path)
    Loop->>Cfg: create and publish version as git sync account
    Cfg->>Op: publication (YAML snapshot)
    Loop->>DB: git_version_commits, link.last_synced_sha
    Loop->>Chk: validate and run saved tests (reuse PR result if same blob)
    alt checks passed
      loop each group with auto-deploy on, running this config
        Loop->>Fl: assign new version
        Fl->>Op: update group assignment
      end
    else checks failed
      Loop->>DB: flag version, groups keep running the old one
    end
  end
  Loop->>DB: last_head_sha = head, release lease
  Col->>Op: poll, receive new config
```

Each tick (every few seconds) the loop claims due work under leases:

1. **Due watched branches** (`next_poll_at <= now`). For each:
   - `headOf` with the stored ETag. Unchanged: schedule the next poll
     (60 s self-hosted; 5 min on the hosted Telflo, where webhooks do the
     fast path) and stop.
   - Changed: `changedPaths` from `last_head_sha` to the new head. For each
     `active` link whose path is in the list, read the file at the new head.
     If its blob id equals `last_synced_blob`, nothing to do. (A revert to
     an older version's content is a change, and gets a new version.)
     Otherwise create and
     publish a version with the file's text, the link's collector version
     pin and the commit from `lastCommitFor`; record it in
     `git_version_commits`; queue `auto_deploy`.
   - A file that is now missing sets the link to `file_missing`; nothing is
     published, deleted or deployed.
   - A file that is not valid YAML, too long (over 262,144 characters) or
     empty sets `invalid_file` and publishes nothing; the next good commit
     clears it.
   - Then the open pull requests into the branch (`openPullRequests` with
     its own ETag): for each whose head commit changed and which touches a
     linked path, queue `check_pull_request`.
   - Store the new head, release the lease.
2. **Queued tasks**, oldest first, with attempts and backoff.

**One version per observed change, not per commit.** With webhooks, each
push is processed on its own, so each merge becomes one version. With
polling, several merges inside one poll interval become one version, the
file's state at the newest head, labeled with the newest commit that
touched it. Git keeps the full history either way. When the file's text
equals the configuration's latest published version (for example, when
the pull request that added a missing file is merged unchanged), nothing
new is published; the link records the commit as synced.

**Webhooks are only a nudge.** A verified delivery sets the matching
watched branch's `next_poll_at` to now (or queues `check_pull_request`). The
loop then reads the truth from the host's API. Payload contents are never
trusted, never stored, and duplicate deliveries are harmless.

**Ordering and concurrency.** A watched branch is processed by one replica
at a time (the lease). Versions are created under the configuration's lock
as today. If a lease expires mid-run, the next claimant starts again from
`last_head_sha`; publishing is idempotent per (link, commit) through the
unique `git_version_commits` row.

## Opening a pull request from Telflo

```mermaid
sequenceDiagram
  autonumber
  actor User
  participant Web as Editor (web) or CLI / MCP
  participant API as Git sync module
  participant GH as GitHub
  participant DB as PostgreSQL

  User->>Web: edit, save draft, run tests
  User->>Web: Open pull request
  Web->>API: POST …/versions/:n/pull-request
  API->>DB: caller can see the draft, link is active
  API->>DB: a person: their connected GitHub account (else 409 github_account_not_connected)
  API->>GH: headOf(main), fileAt(head, path)
  API->>GH: createBranch(telflo/<config>-<id>, head) as the person, or as the app for a service account
  API->>GH: commitFile(branch, path, draft YAML, base blob, message)
  API->>GH: openPullRequest(branch → main, title, body with Telflo link)
  API->>DB: git_pull_requests (opened_from_version_id = draft)
  API-->>Web: pull request URL
  Note over GH: review and merge happen in GitHub
  GH--)API: merge → the sync loop publishes a new version
```

- Any member who can see the draft can open its pull request, as any
  member who can see a draft can publish it today. (Every member can see
  every draft of a published configuration, and a connected configuration
  is always published.)
- **Who the pull request is from** follows decision 7:
  - **A person** (a browser session, a personal API token, or an agent
    signed in as them, such as the MCP server with their personal token):
    Telflo uses their connected GitHub account's user access token, so
    the branch, the commit and the pull request are theirs on GitHub, with
    GitHub's own author identity and email privacy. If they have not
    connected GitHub, the editor asks them to, and the API, CLI and MCP
    answer 409 `github_account_not_connected` with the link to connect.
    If their GitHub account cannot push to the repository, GitHub's
    refusal is shown.
  - **A service account**: the installation's token, so the app is the
    author. The body says the pull request was opened automatically and
    names the service account.
- The branch name is `telflo/<configuration slug>-<short draft id>`. The
  title is the draft's label, or `Update <configuration name>`. The body
  links back to the draft in Telflo. No Telflo email address goes into a
  commit or a pull request.
- If the file changed on the base branch since the draft was made, the pull
  request is still opened; GitHub shows any conflict, and the team resolves
  it there.
- **Update pull request** commits the draft's current YAML to the same
  branch, as whoever asks for the update. If the pull request was closed
  or merged, it opens a new one.
- When the merge is synced, the draft gets a "merged as version N" marker
  in the editor. The new version is created from the merged file, which may
  differ from the draft if reviewers changed it.
- Organizations that require signed commits or block pushes from apps will
  see the push refused; Telflo shows the host's reason.

## Pull request checks

```mermaid
sequenceDiagram
  autonumber
  participant GH as GitHub
  participant Loop as Git sync loop
  participant Chk as Validation and test runs (existing)
  participant Web as Telflo results page

  GH--)Loop: pull_request opened or synchronized (webhook or poll)
  Loop->>GH: postCheck(head sha, "Telflo / <path>", queued)
  Loop->>GH: fileAt(PR head, path)
  Loop->>Chk: validate with the link's collector version
  Loop->>Chk: one check run per saved test definition (org-visible, not a version)
  Chk-->>Loop: results
  Loop->>GH: postCheck(passed or failed, summary, details URL)
  Note over Web: details URL shows validation errors and each test's result
```

- One check per linked file the pull request touches, named
  `Telflo / <path>`.
- Validation uses the existing validator with organization variables filled
  in, at the link's collector version.
- **Which tests.** For a pull request Telflo opened from a draft whose YAML
  is still the pull request's file, that draft's test suites and
  validation rules. Otherwise, those of the latest published version.
- **A check is not a version.** No Telflo version is created per pull
  request commit, so the version history keeps matching git's main
  branch. Today's test runs can't do this as they are: a raw-YAML run
  can't use saved rules (`useSavedRules` needs a version,
  `packages/contracts/src/public-api/test-runs.ts:115`), it is visible
  only to the person who queued it (migration
  `1700000000040_yaml_test_runs.js`), and a saved test suite holds several
  definitions, each with its own input, pipeline and duration. So phase 2
  adds **check runs**: test runs owned by a `git_checks` row, one per saved
  test definition, carrying the YAML at the commit, a copy of that
  definition's input and rules, visible to every member of the
  organization, and dispatched by the existing test-run dispatcher.
- A configuration with no saved tests gets a check that passes on
  validation alone and says so.
- The check's summary names counts and test names only; the details live
  on a Telflo page behind sign-in. No config text goes into the check.
- Check results are stored per (link, blob, collector version, tests
  source). When the merged file matches a checked one, the merge reuses
  the result instead of running again.
- **Limits.** Today's limits are per person (validation: 60 a minute,
  2 waiting; test runs: 20 a minute, 50 waiting), and the git sync service
  account would hit them for the whole organization. Check runs get their
  own per-organization limits, and wait in Telflo's queue (shown as
  "queued" in GitHub) instead of being refused.

## Auto-deploy

- A switch on each collector group in the fleet screens: **Auto-deploy
  merged changes**. Off by default. Only admins can turn it on or off
  (today any member can deploy by hand; turning on unattended deploys is
  an admin's decision). Every change is audited.
- When a version synced from git passes its checks, the loop finds the
  groups with the switch on whose current assignment is a version of the
  same configuration, and assigns the new version through the fleets
  service. The existing rules apply, including 422 `variables_undefined`.
- When checks fail, or the assignment is refused, the group stays on its
  current version. The group shows the result (`skipped_checks_failed`,
  `skipped_variables_undefined`, `failed`) and the configuration shows a
  warning.
- Single collectors pinned to a version are never moved.
- A first import on connect never auto-deploys.
- **A retired collector version** (one the catalog no longer offers)
  fails validation without asking the validator, so auto-deploy would stop
  for good. The connection then shows "collector version retired: choose a
  newer one", and the group shows `skipped_checks_failed` with that
  reason, until someone changes the connection's collector version.

## Connecting and disconnecting

- **Connect a configuration**: covered in
  [How it works for a user](#how-it-works-for-a-user). Any member who can
  see the configuration can connect it; they pick from the repositories
  the organization's connection may use. Connecting only adds the
  requirement of review in git, so it needs no admin.
- **Re-point and disconnect are admin-only.** Disconnecting would let a
  member publish directly, skipping review in git, and re-pointing could
  move a link to an unprotected branch. Both are audited.
- **Disconnect**: the link is removed, the configuration goes back to
  normal Telflo publishing, versions and their commit records stay.
- **The file is renamed or deleted in git**: the link becomes
  `file_missing`. Telflo deletes nothing and deploys nothing; the
  configuration shows the problem, and an admin re-points or disconnects
  it.
- **The app is uninstalled or loses access**: the connection becomes
  `removed` or `suspended`, its links `connection_lost`. Collectors keep
  running what they run. Reinstalling restores the links.
- **The organization is deleted** (a soft delete): its connections are
  marked `removed`, their sealed secrets deleted and their branches no
  longer watched. The app installation stays on GitHub until removed
  there, and other Telflo organizations attached to it are unaffected.
- **A person deletes their Telflo account, or disconnects GitHub** in
  their account settings: their `git_user_accounts` rows and sealed
  tokens are deleted. Pull requests they opened stay open on GitHub under
  their name.

## Surfaces: API, CLI, MCP, web

**Browser API** (`/api/v1/organizations/:orgId/…`, session and CSRF):

- `git/apps` (product admin, self-hosted): start the GitHub App manifest
  flow, finish it, read the app's status.
- `git/connections` (admin): list, attach an installation (new or
  existing), choose its repositories, remove.
- `git/connections/:id/repositories`: repositories and branches to pick
  from.
- `configurations/:id/git-link`: GET; PUT to connect (any member) or
  re-point (admin); DELETE (admin); PATCH the collector version (any
  member).
- `/api/v1/account/git-accounts` (the person's own, not per
  organization): connect a GitHub account through the app's user
  authorization, list, disconnect.
- `configurations/:id/versions/:n/pull-request`: POST (open or update),
  GET (state, check state).
- `fleets/:fleetId/groups/:groupId/auto-deploy`: GET, PUT.

**Public API** (`/api/public/v1/…`, `tf_` tokens): the same link,
pull-request and auto-deploy operations, in the OpenAPI document;
`GET …/versions/:n` gains a `git` object (commit id, URL, author's login)
for versions synced from git; publish returns 409
`configuration_git_managed` for a connected configuration. A personal
token opens pull requests as its person (409
`github_account_not_connected` until they connect GitHub); a service
account's token opens them as the app. Connecting a GitHub account needs a
browser, so it is never done through a token.

**Webhook receiver**: `POST /api/public/v1/git/webhooks/:provider`, on the
public surface (no CSRF; no token), signature-checked by the plug-in,
answers 202 quickly with no body. The gateway passes it to the API like
the other `/api/` routes.

**CLI**:

- `telflo config link <id> --repo <owner/name> --branch <b> --path <p>`,
  `telflo config unlink <id>`, and `telflo config get` showing the link.
- `telflo config push <id> … --pr` opens or updates the pull request for
  the pushed draft; `--publish` on a connected config fails with a hint to
  use `--pr`.
- `telflo group auto-deploy <fleet> <group> on|off`.

**MCP**: `open_pull_request` for a draft, the link on
`get_configuration`, and `publish_configuration_version` returning the
`configuration_git_managed` error with the hint, so agents learn to open a
pull request.

**Web**:

- Organization settings → **Git**: connect GitHub, see the connection's
  status and repositories; for product admins on a self-hosted install,
  create the install's GitHub App.
- Account settings → **GitHub account**: connect or disconnect the
  person's own GitHub account. The editor offers the same the first time
  they open a pull request.
- Configuration page: the git badge and status; **Connect to git**;
  **Open pull request** / **Update pull request** in place of Publish;
  open pull requests with their check state.
- Version history: commit id (linked), message and author on synced
  versions.
- Fleet group: the auto-deploy switch and its last result.

## Hosted and self-hosted

| | Hosted (telflo.com) | Self-hosted |
|---|---|---|
| GitHub App | One public "Telflo" app; its id, private key and webhook secret come from settings | Each install creates its own app with GitHub's app manifest flow: a product admin clicks Create, GitHub creates the app and redirects the browser back with its credentials, which Telflo seals into `git_apps`. No inbound access needed |
| GitHub Enterprise Server | Not offered | Same flow against the server's URL |
| Change detection | Webhooks, with polling every 5 min as a safety net | Polling every 60 s; webhooks if the admin gives a public URL the host can reach |
| Outbound access | api.github.com | The host's API URL. The HTTP client honors `HTTPS_PROXY`/`NO_PROXY` (undici's environment proxy agent), since Node's fetch does not by default |

The API has no "hosted" mode today, and this design adds none. The
difference is settings: when `TELFLO_GIT_GITHUB_APP_ID`,
`TELFLO_GIT_GITHUB_APP_PRIVATE_KEY` and `TELFLO_GIT_GITHUB_WEBHOOK_SECRET`
(names indicative) are set, the install uses that app and offers no
manifest flow; otherwise a product admin creates one.
`TELFLO_GIT_POLL_INTERVAL_SECONDS` defaults to 60; the hosted Telflo sets
300.

## Security

Follow `docs/conventions/security.md` throughout; the points specific to
this feature:

- **Least privilege on GitHub.** App permissions: metadata read, contents
  read and write, pull requests read and write, checks read and write. No
  administration, no workflows. Installed on selected repositories.
  Installation tokens and people's access tokens are fetched per use and
  kept in memory only, never stored; only people's refresh tokens are
  stored, sealed. A person's token can do no more than both the app and
  that person may do on GitHub.
- **Secrets sealed at rest** under their own key ring (above). Never in a
  log line, error message, audit row, check summary or URL.
- **Config text stays private**: file contents, commit messages, author
  names and emails are organization content: never logged or audited;
  log lines name ids, operations and outcome codes only.
- **Webhooks**: HMAC signature verified with the sealed secret before
  anything else; body size capped before parsing; the payload is used only
  to pick which branch or pull request to look at.
- **Tenancy**: every link, branch and pull request row is scoped by
  `organization_id` under row-level security. The loop claims work in a
  narrow non-person context, then does each organization's work inside
  that organization's context as its git sync service account.
- **Shared installations** (decision 8): the installation id in GitHub's
  install callback is never trusted on its own. Attaching an installation
  to an organization requires that organization's admin, signed in with
  their own GitHub account, to have access to that installation
  (`GET /user/installations`), and each repository chosen must be one
  they can access (`GET /user/installations/:id/repositories`). Every host
  call checks the repository against the connection's chosen list, since
  the installation's token reaches more than that.
- **Repository URLs** come only from the host's API for the connection,
  never typed in. The only host address anyone types is a GitHub
  Enterprise Server or GitLab self-managed base URL, set by a product admin
  on a self-hosted install (the hosted Telflo offers none). It is checked
  for form only (an `https` scheme, a host, an optional port, nothing
  else), as the operator's own setting; private addresses are allowed,
  since such servers are usually on private networks. There is no
  allowlist to reuse: the file store's endpoint check is a syntax check
  of an environment variable.
- **Who can do what**: admins attach hosts, re-point and disconnect
  links, and flip auto-deploy; members connect configurations, change a
  connection's collector version and open pull requests; product admins
  create a self-hosted install's GitHub App; the git sync service account
  is the only identity that publishes a connected configuration.

## Failure handling

| Situation | What happens | What the user sees |
|---|---|---|
| Host down or 5xx | The branch's poll backs off (1, 2, 4 … up to 15 min) | "Last checked" ages; a warning after 15 min |
| Rate limited | Wait until the host's reset time; ETags keep idle polls cheap | Same as above |
| App uninstalled / token refused | Connection `suspended` or `removed`, links `connection_lost` | Badge and settings say so, with a reconnect button |
| File deleted or renamed | Link `file_missing`; nothing deleted or deployed | Badge with re-point and disconnect |
| Invalid file on main | Link `invalid_file`; no version | Badge names the commit; next good commit clears it |
| Merge fails validation or tests | Version published (history matches git), not auto-deployed | Warning on the version and on auto-deploy groups |
| Auto-deploy refused (variables undefined) | Group stays put | Group shows the reason |
| Push refused (branch protection, signed commits, no write access) | No pull request | The host's reason, shown on Open pull request |
| Person has no GitHub account connected | No pull request | A prompt to connect (web); 409 `github_account_not_connected` with the link (API, CLI, MCP) |
| Person's GitHub authorization expired or revoked | No pull request | The same prompt to reconnect |
| Collector version retired | Checks fail without running; no auto-deploy | "Collector version retired: choose a newer one" on the connection |
| API replica dies mid-sync | Lease expires; another replica redoes it idempotently | Nothing |

## Phasing

1. **Phase 1: GitHub sync and pull requests.** GitHub App (hosted and
   self-hosted manifest flow, GitHub Enterprise Server), connections
   (shared installations with chosen repositories), people's GitHub
   accounts, links, the sync loop (polling and webhooks), versions with
   commit records, publish refused for connected configs, Open/Update pull
   request from the editor, API, CLI and MCP, the auto-deploy switch gated
   on validation, and the new audit events.
2. **Phase 2: pull request checks.** Check runs, the Telflo check with
   validation and saved tests on every pull request, per-organization
   check limits; auto-deploy gated on tests too.
3. **Phase 3: GitLab** (gitlab.com and self-managed) as the second
   plug-in.
4. **Later**: embedded configs (key path), tests in git, assignments in
   git, staged rollouts, more hosts, a read-only plain-git plug-in, a CI
   action.

## Calls made after review

An engineer reviewed this design against the code before it was handed
over. These calls were made by the designer, not by the product owner, and
are worth a second look:

1. **Connecting publishes in the member's own request**, so the git sync
   service account only ever publishes configurations that are already
   visible to it. A never-published configuration can be connected to an
   existing file (the import is its first publish) but not to a missing
   one.
2. **"Latest version" means the latest published version** everywhere in
   this design. A synced version copies tests and rules from the Telflo
   pull request's draft when the merged file is that draft's YAML, and
   from the latest published version otherwise.
3. **The collector version of a connected configuration is a setting of
   the connection**, changed in Telflo, not a line in the file and not
   part of a draft.
4. **Re-pointing and disconnecting are admin-only**; connecting is open
   to members. Any member who can see a draft can open its pull request,
   as any member can publish it today.
5. **Pull request checks create no Telflo versions.** Phase 2 adds check
   runs, visible to the organization, with per-organization limits.
6. **Auto-deploys and the switch get new audit events**, since group
   assignments are not audited today.
7. **No "hosted" mode**: settings decide whether the GitHub App comes from
   the environment or from the manifest flow, and the poll interval.

## Open questions

- Do prospective users keep configs as plain files, or inside Helm values
  and Operator manifests? Decides how soon embedded configs are needed.
- Would teams want which-group-runs-what in git (assignments in git), or
  is the auto-deploy switch in Telflo enough?

## Left to the builder

- Exact table and column names, indexes, and the queue's claim SQL.
- The tick interval, lease lengths and backoff numbers within the bounds
  above.
- The plug-in interface's exact TypeScript shape.
- Copy and layout of the new screens, following the existing settings and
  fleet pages.
- How much of the pull request flow the MCP server and CLI expose beyond
  the operations listed.
