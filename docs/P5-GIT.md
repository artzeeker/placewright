# Placewright — P5 Git & GitHub

**English** · [ไทย](./P5-GIT.th.md)

Related: [README](../README.md) · [Plan](./PLAN.md) · [P3 scaffold](./P3-SCAFFOLD.md) · [P4 Code workspace](./P4-CODE.md)

## Decision recorded for P5

The planning open decision was GitHub auth/scope. For P5 Placewright **reuses the installed GitHub CLI (`gh`)** and Git's own credential setup:

- Placewright never stores, injects, or logs GitHub tokens; it runs `gh auth status` / `gh` commands with `GH_PROMPT_DISABLED=1` and `GIT_TERMINAL_PROMPT=0`.
- Local Git and remote operations use the system `git` executable (HTTPS/SSH credentials remain in Git Credential Manager/SSH/Git config). Network errors and auth failures are surfaced with guidance (`gh auth login` + `gh auth setup-git`, or Git Credential Manager).
- GitHub scope implemented: detect GitHub remotes, open repository/commit/PR links in the browser (strict `https://github.com/<owner>/<repo>/...` validation), **publish a local repository** (`gh repo create --source . --remote origin --push`), and **create/reuse a pull request** (push branch with `-u`, then `gh pr create --fill`).
- Deferred: in-app clone, custom PR title/body/base UI, issues/releases/Actions, OAuth/PAT management, and direct GitHub API calls.

## Summary

P5 adds a full **Git** workspace and selects **GitHub CLI reuse** for GitHub:

- initialize a repository for a project that has none
- view working tree status and stage/unstage individual files or all changes
- commit only staged files with a required message; never auto-commit
- inspect history across local/remote branches and tags with a **commit graph** (lane layout), refs, commit detail, and capped patch view
- create/switch local branches and safely delete merged branches (`git branch -d` only)
- add/remove remotes; fetch, push (sets upstream), and fast-forward-only pull; ahead/behind tracking
- surface merge/rebase/cherry-pick/revert state and conflicted files; resolve conflicts in Code, stage them, and complete the merge commit
- GitHub tab: `gh` auth/status, GitHub remote detection, publish, PR creation, PR result with link, and confirmation prompts for GitHub/destructive actions
- destructive actions (branch delete, remote remove, publish, create PR) require explicit confirmation; failed/unmerged deletes and diverged pulls are surfaced instead of forced

## What was built

### Git runner and parsing

- **`src/main/git/gitRunner.ts`**:
  - locates `git` and `gh` from `PATH` and standard Windows install folders (`Program Files\Git\cmd\git.exe`, `Program Files\GitHub CLI\gh.exe`, `LOCALAPPDATA` variants); injectable explicit paths/env for tests
  - direct `spawn` with argument arrays (never a shell), Windows `.cmd/.bat` handling through `buildCommandInvocation`, bounded output capture, timeout with process-tree termination, optional stdin, env cleanup (`ELECTRON_RUN_AS_NODE` removed)
- **`src/main/git/gitParsers.ts`**:
  - `parsePorcelainStatusV2` for `git status --porcelain=v2 --branch -z --untracked-files=all`: single command yields branch, detached state, HEAD hash, commit presence, upstream, ahead/behind, ordinary/renamed/untracked/unmerged entries
  - `parsePorcelainStatus` (v1) retained for compatibility/tests
  - `parseRemotesVerbose`, `parseGitHubRemoteUrl` (HTTPS/SSH/scp-style, rejects non-GitHub hosts), `parseCommitLog`, `parseRefListing`, `sanitizeRemoteUrl` (removes URL userinfo and token-like values)
- **`src/main/git/gitService.ts`**:
  - project-only, repository-root verification; refuses nested repositories (`project` inside a parent repo) with an accurate explanation
  - all Git commands use `-c core.quotepath=false -c color.ui=false`, `GIT_TERMINAL_PROMPT=0`, `GIT_PAGER=cat`, `GIT_OPTIONAL_LOCKS=0`, `LC_ALL=C`/`LANG=C`; timeouts 20s local / 120s network; output caps (patch 200k chars)
  - `getStatus`, `init`, `stagePaths`, `unstagePaths`, `commit` (stdin `-F -`, trims/validates message, requires staged files, blocks unresolved conflicts), `getHistory` (topo order, max 500, default 80, limit+1 to detect `hasMore`, refs mapped from `for-each-ref`), `getCommitDetail` (hash validated as 4–64 hex, resolves `^{commit}`, body + `git show --stat --patch` capped), `getBranches`, `createBranch`, `switchBranch`, `deleteBranch` (`git branch -d` only; current branch/unmerged refusal), `getRemotes`, `addRemote`, `removeRemote`, `fetch`, `pull`, `push`
  - **pull is fast-forward only** (`git pull --ff-only`); diverged branches error with guidance instead of creating unexpected merge commits. Existing conflict states are detected via `MERGE_HEAD`, `rebase-merge`/`rebase-apply`, `CHERRY_PICK_HEAD`, `REVERT_HEAD`, `BISECT_LOG`.
  - path safety: status-derived paths only for stage/unstage, `GIT_LITERAL_PATHSPECS=1`, `--`, and `originalPath` included for renames; branch names validated by `git check-ref-format --branch`; remote names restricted + ref-format checked; remote URLs allow http(s)/ssh/git/file/scp-like or absolute path and reject option-like/whitespace-invalid inputs
  - errors are redacted (token/URL credential patterns) and append actionable guidance for auth, unrelated histories/divergence, conflicts, and unmerged branch deletes
  - GitHub: `getGitHubStatus` (gh availability/version/auth/account/host + GitHub remote), `resolveGitHubOpenUrl`, `createPullRequest`, `publishRepository`
    - `createPullRequest`: requires gh signed in, GitHub remote, local branch with commits, not base/default branch; supports existing open PR reuse (`gh pr list --head`), pushes with `git push --set-upstream <remote> <branch>`, then `gh pr create --repo ... --base <base> --head <branch> --fill`; returns URL/number/created flag
    - `publishRepository`: validates repo name/visibility/description, requires gh auth, no existing remotes, commits, and local branch; runs `gh repo create <name> --source . --remote origin --push --private|--public [--description=...]`, derives URL/repository and returns fresh status
  - `resolveGitHubOpenUrl`: only `https://github.com/<owner>/<repo>/...` links matching the project's GitHub remote, no credentials/port; used by IPC `shell.openExternal`

### IPC / preload / main

- New `git` API and channels: status/init/stage/unstage/commit/history/commit-detail/branches/create-branch/switch-branch/delete-branch/remotes/add-remote/remove-remote/fetch/pull/push/github-status/open-github/create-pull-request/publish-repository.
- IPC validates project IDs and shapes; `git:open-github` validates through `resolveGitHubOpenUrl` before `shell.openExternal`; main constructs `GitService({ projectService })` and shares it with IPC and `ChatService`/UI through preload.
- `FilesService` remains the only path for editor file reads/writes; P5 does not write files directly.

### Git workspace UI

- **Sidebar**: new **Git** view between Projects and Code.
- **`GitView.tsx`**:
  - no-project, missing-folder, not-a-repo, nested-repo, and Git-missing states; **Initialize repository** action when appropriate
  - toolbar: current branch/Detached HEAD pill, upstream + ahead/behind, in-progress operation pill, remote selector, Fetch, Pull (disabled without upstream/operation), Push (disabled without branch/remote/commits), Refresh
  - working-tree panel: staged/unstaged counts; operation/conflict banners; Staged and Changes groups with per-file stage/unstage/“Mark resolved”, Stage all/Unstage all, original path for renames, partially-staged hint; clean state
  - commit form: required message, staged count, button disabled unless message + staged files and no unresolved conflicts; clears message after commit
  - global error/action-error/notice banners; after mutations the UI refreshes status, history, branches, remotes, and GitHub status
  - layout: two-column workspace (working tree left; History/Branches/Remotes/GitHub tabs right) with responsive widths
- **`GitHistoryPanel.tsx` + `CommitGraph.tsx` + `lib/gitGraph.ts`**:
  - topo-ordered commit list with lane layout computed by `layoutCommitGraph` (active lanes, pass-through edges, merge parent fan-out/collapse, color palette per lane)
  - ref badges for local branch (current includes HEAD marker), remote-tracking branch, tags; subject/author/short hash/relative time
  - selected commit detail with full hash, author, date, refs, optional body, and scrollable patch; **Open on GitHub** for commits when a GitHub remote exists
  - Load more commits (+80) until exhausted; loading/empty/detail-error states
- **`GitBranchesPanel.tsx`**: current branch indicator; create form with branch name and “Switch to the new branch” default checked; branch rows with upstream/track and last commit; Switch and confirmed safe Delete; busy state/errors surfaced
- **`GitRemotesPanel.tsx`**: remote list with sanitized fetch/push URLs, add form (name + URL, validation messages from backend), confirmed Remove; guidance that credentials stay with Git/gh; empty state
- **`GitHubPanel.tsx`**:
  - gh CLI status card with version and “Signed in as @account” / not-installed / not-signed-in guidance
  - when a GitHub remote exists: repo slug, remote name, web URL, **Open on GitHub**, Create Pull Request (confirmation + backend push + PR), existing PR reuse, and PR result card with number/URL/Open PR
  - when no GitHub remote: info notice; if other remotes exist, directs to Remotes instead of publishing; otherwise publish form (repository name defaulted from project, private/public radio, optional description), confirmation, disabled with hint when gh is not signed in or no commits exist
- **`App.tsx`/`Sidebar.tsx`**: Git view routing; Code unsaved-changes guard still applies when navigating from Code to Git.
- **CSS**: new Git workspace styles (toolbar, working tree, commit graph, history detail, branches, remotes, GitHub, responsive breakpoints).

## Verification

```powershell
npm run typecheck   # pass
npm test            # 110 unit tests across 16 files
npm run build       # pass
npm run test:e2e    # 12 Playwright Electron tests
```

### New P5 unit coverage

- `tests/unit/gitParsers.test.ts` (4): porcelain v1 status with staged/unstaged/untracked/conflicted/renamed entries; remotes grouping + URL sanitization; GitHub URL variants/rejections; commit log and ref listing.
- `tests/unit/gitService.test.ts` (9, real Git on temp repos):
  - non-repo detection + init
  - stage/unstage (including before first commit), Unicode paths, multiline commit message, refs, commit detail/patch
  - branch validation, create/switch/list, safe-delete merged branch, refuse current/unmerged delete
  - history topology (merge parents, tags/refs), limit/hasMore, commit detail and invalid hashes
  - remotes add/remove with credential sanitization, validation, real bare remote push, fetch behind count, fast-forward pull updating files, diverged pull refusal
  - merge-conflict detection, commit block, pull block, resolution via stage, merge commit
  - GitHub CLI status/remote detection, base-branch PR refusal, PR creation with real local bare remote + fake gh, existing-PR reuse, unauthenticated guidance, URL validation, publish repository flow
- `tests/unit/gitGraph.test.ts` (3): linear lanes, merge fan-out/collapse, second branch head lane allocation.

### New Electron E2E (`tests/e2e/git.spec.ts`, 4 tests)

1. **Local workflow**: initialize repo from UI, stage all, commit, inspect history graph/patch, create/switch feature branch, stage/commit new file, delete unmerged branch refused with visible error, create/delete merged branch with confirmation, verify refs/graph across two commits.
2. **Remotes/sync**: add local bare remote via UI, pull/push disabled state, push sets upstream, advance remote via real clone, fetch shows `↓1`, pull fast-forwards and updates file, remove remote with confirmation.
3. **Conflicts**: pre-created merge conflict shows operation + conflict banners and Conflicted row; commit blocked; resolve file, Mark resolved/Stage, complete merge commit; verify two parents.
4. **GitHub flow with fake gh**: PATH-injected fake `gh.cmd`; detects `Signed in as @testuser`; publish form confirmation; fake `gh repo create` adds origin + pushes to a real bare remote; creates/switches branch; Create Pull Request confirmation; fake `gh pr create` result rendered (`#17`, URL); checks real git remote/branch, bare remote branch, and logged `gh` args (`repo create`, `pr create ... --fill`).

Real environment checks:

- Git `2.56.1.windows.2`; workspace repo on `main` at `737181c ...`, remote `https://github.com/artzeeker/placewright.git`.
- GitHub CLI `2.108.0`; `gh auth status` is logged in as `artzeeker`; read-only `gh repo view artzeeker/placewright --json nameWithOwner,defaultBranchRef,url` succeeds (`main`, `https://github.com/artzeeker/placewright`).
- Real GitHub push/PR/repo-create against the user's account was **not** run from tests (avoids external side effects). Those mutations are verified with real Git + local bare remotes and a PATH-injected fake `gh` in E2E/unit tests; real `gh` read-only auth/repo view and real Git operations are verified.
- Visual QA at 1320×860: history with merge graph/ref/commit detail/patch and dirty working tree; branches panel; GitHub panel signed in with repo/PR section; remotes panel with URL/add form. Layout and contrast match the rest of the app.

## Deliberate limits / deferred

- Pull is fast-forward-only; no in-app merge/rebase graph beyond resolving an already-in-progress merge and committing. Diverged branches show an error instead of performing an unexpected merge.
- Conflict resolution uses Code to edit conflict markers, Git panel to stage/mark resolved, and commit to finish. No dedicated abort/reset UI for in-progress operations (use Git externally or standard abort commands); no restore/discard hunks in the Git panel (P4 accept/revert covers agent turns; manual discard outside Git UI not added in P5).
- Branch deletion is safe-only (`-d`), no force delete or force push; no remote URL editing (remove + add instead); no clone/create-from-GitHub inside the app.
- PR creation always uses `--fill` (commit messages) and the repository's default branch (API supports optional base but UI does not expose a custom title/body/base form yet); existing open PRs are reused.
- GitHub-specific integration assumes `github.com`; GitHub Enterprise hosts are not recognized yet.
- No multi-account switching, no GitHub issues/releases/Actions, no token storage or OAuth flow (by design: CLI reuse).
- P6 Studio cockpit (Rojo server status, Studio MCP connection, playtest controls, console, screenshots) remains.

## Next step

P6 — Studio cockpit: Rojo server status/start/stop, Studio MCP connection status, playtest controls, console stream, and screenshots, with truthful unavailable/closed states.
