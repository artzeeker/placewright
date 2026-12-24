# Placewright — P5 Git และ GitHub

**ไทย** · [English](./P5-GIT.md)

เอกสารที่เกี่ยวข้อง: [README](../README.th.md) · [แผนงาน](./PLAN.th.md) · [P3 scaffold](./P3-SCAFFOLD.th.md) · [P4 Code workspace](./P4-CODE.th.md)

## การตัดสินใจที่บันทึกไว้สำหรับ P5

open decision ของแผนคือ auth/ขอบเขตของ GitHub สำหรับ P5 Placewright **ใช้ GitHub CLI (`gh`) ที่ติดตั้งไว้ร่วมกับ credential ของ Git เอง**:

- Placewright ไม่เก็บ ไม่ส่ง และไม่ log token ของ GitHub; เรียก `gh auth status` / คำสั่ง `gh` ด้วย `GH_PROMPT_DISABLED=1` และ `GIT_TERMINAL_PROMPT=0`
- งาน Git และ remote ใช้ `git` ของระบบ (credential HTTPS/SSH อยู่ใน Git Credential Manager/SSH/Git config ตามเดิม) error ด้าน network/auth ถูกแสดงพร้อมแนวทาง (`gh auth login` + `gh auth setup-git` หรือ Git Credential Manager)
- ขอบเขต GitHub ที่ implement: ตรวจ GitHub remote, เปิด repo/commit/PR ในเบราว์เซอร์ (ตรวจ URL `https://github.com/<owner>/<repo>/...` เข้มงวด), **publish repo ในเครื่อง** (`gh repo create --source . --remote origin --push`) และ **สร้าง/ใช้ PR เดิม** (push branch `-u` แล้ว `gh pr create --fill`)
- เลื่อนออกไป: clone ในแอป, ฟอร์มกำหนด title/body/base ของ PR เอง, issues/releases/Actions, OAuth/PAT และการเรียก GitHub API โดยตรง

## สรุป

P5 เพิ่ม workspace **Git** เต็มรูปแบบและเลือก **ใช้ gh CLI ร่วม** สำหรับ GitHub:

- เริ่ม repository ให้โปรเจ็คที่ยังไม่มี
- ดู working tree และ stage/unstage รายไฟล์หรือทั้งหมด
- commit เฉพาะไฟล์ที่ stage โดยต้องมี message; ไม่มี auto-commit
- ดู history ข้าม local/remote branch และ tag พร้อม **commit graph** (lane layout), refs, รายละเอียด commit และ patch แบบจำกัดขนาด
- สร้าง/สลับ local branch และลบ branch ที่ merged แล้วอย่างปลอดภัย (`git branch -d` เท่านั้น)
- เพิ่ม/ลบ remote; fetch, push (ตั้ง upstream), pull แบบ fast-forward only; แสดง ahead/behind
- แสดงสถานะ merge/rebase/cherry-pick/revert และไฟล์ที่ conflict; แก้ conflict ใน Code, stage แล้ว commit ปิด merge ได้
- แท็บ GitHub: สถานะ/auth ของ `gh`, ตรวจ GitHub remote, publish, สร้าง PR, แสดงผล PR พร้อมลิงก์ และมี confirmation ก่อน action สำคัญ
- action ที่ทำลาย/เผยแพร่ (ลบ branch, ลบ remote, publish, สร้าง PR) ต้องยืนยันชัดเจน; ลบ branch ที่ยังไม่ merged หรือ pull ที่ diverge จะแสดง error ไม่บังคับทำต่อ

## สิ่งที่ implement

### Git runner และ parsing

- **`src/main/git/gitRunner.ts`**:
  - หา `git` และ `gh` จาก `PATH` และโฟลเดอร์ติดตั้งมาตรฐานบน Windows (`Program Files\Git\cmd\git.exe`, `Program Files\GitHub CLI\gh.exe`, variants ใน `LOCALAPPDATA`); injectable explicit paths/env สำหรับ tests
  - `spawn` ตรงด้วย argument array (ไม่ผ่าน shell), รองรับ `.cmd/.bat` บน Windows ผ่าน `buildCommandInvocation`, จำกัด output, timeout พร้อม kill process tree, stdin ได้ และลบ `ELECTRON_RUN_AS_NODE`
- **`src/main/git/gitParsers.ts`**:
  - `parsePorcelainStatusV2` สำหรับ `git status --porcelain=v2 --branch -z --untracked-files=all`: command เดียวได้ branch, detached, HEAD hash, สถานะมี commit, upstream, ahead/behind, entries ordinary/rename/untracked/unmerged
  - เก็บ `parsePorcelainStatus` (v1) ไว้เพื่อ compatibility/tests
  - `parseRemotesVerbose`, `parseGitHubRemoteUrl` (HTTPS/SSH/scp-style, ปฏิเสธ host อื่น), `parseCommitLog`, `parseRefListing`, `sanitizeRemoteUrl` (ลบ userinfo ใน URL และค่าคล้าย token)
- **`src/main/git/gitService.ts`**:
  - ตรวจ project และ repo root; ปฏิเสธ nested repository (โปรเจ็คอยู่ใน repo แม่) พร้อมคำอธิบาย
  - ทุกคำสั่ง Git ใช้ `-c core.quotepath=false -c color.ui=false`, `GIT_TERMINAL_PROMPT=0`, `GIT_PAGER=cat`, `GIT_OPTIONAL_LOCKS=0`, `LC_ALL=C`/`LANG=C`; timeout 20s local / 120s network; จำกัด patch 200k ตัวอักษร
  - `getStatus`, `init`, `stagePaths`, `unstagePaths`, `commit` (stdin `-F -`, ตรวจ message, ต้องมี staged files, ปิด commit ถ้ามี conflict), `getHistory` (topo order, max 500, default 80, limit+1 เพื่อรู้ `hasMore`, ref จาก `for-each-ref`), `getCommitDetail` (hash ต้อง 4–64 hex, resolve `^{commit}`, body + `git show --stat --patch` แบบจำกัด), `getBranches`, `createBranch`, `switchBranch`, `deleteBranch` (`git branch -d` เท่านั้น; ปฏิเสธ current/unmerged), `getRemotes`, `addRemote`, `removeRemote`, `fetch`, `pull`, `push`
  - **pull เป็น fast-forward only** (`git pull --ff-only`); branch ที่ diverge จะ error พร้อม guidance ไม่สร้าง merge commit เอง ตรวจ conflict state ผ่าน `MERGE_HEAD`, `rebase-merge`/`rebase-apply`, `CHERRY_PICK_HEAD`, `REVERT_HEAD`, `BISECT_LOG`
  - path safety: stage/unstage เฉพาะ path ที่มาจาก status, `GIT_LITERAL_PATHSPECS=1`, `--`, รวม `originalPath` สำหรับ rename; branch names ตรวจด้วย `git check-ref-format --branch`; remote name จำกัดรูปแบบ + ref-format; remote URL รับ http(s)/ssh/git/file/scp-like หรือ absolute path และปฏิเสธ option/ช่องว่างผิดรูปแบบ
  - error ถูก redact (token/credential ใน URL) และแนบ guidance สำหรับ auth, unrelated histories/divergence, conflict และลบ branch ที่ยังไม่ merged
  - GitHub: `getGitHubStatus` (gh available/version/auth/account/host + GitHub remote), `resolveGitHubOpenUrl`, `createPullRequest`, `publishRepository`
    - `createPullRequest`: ต้อง gh signed in, มี GitHub remote, มี branch/commits และไม่ใช่ base/default branch; ใช้ PR เดิมได้ (`gh pr list --head`), push `git push --set-upstream <remote> <branch>` แล้ว `gh pr create --repo ... --base <base> --head <branch> --fill`; คืน URL/number/created
    - `publishRepository`: ตรวจชื่อ repo/visibility/description, ต้อง gh auth, ยังไม่มี remote, มี commit และ branch; รัน `gh repo create <name> --source . --remote origin --push --private|--public [--description=...]` แล้วคืน URL/repository/status ใหม่
  - `resolveGitHubOpenUrl`: เปิดได้เฉพาะลิงก์ `https://github.com/<owner>/<repo>/...` ที่ตรงกับ GitHub remote ของโปรเจ็ค ไม่มี credential/port; IPC ใช้ `shell.openExternal`

### IPC / preload / main

- API และ channel `git`: status/init/stage/unstage/commit/history/commit-detail/branches/create-branch/switch-branch/delete-branch/remotes/add-remote/remove-remote/fetch/pull/push/github-status/open-github/create-pull-request/publish-repository
- IPC ตรวจ project ID/รูปแบบ; `git:open-github` ตรวจผ่าน `resolveGitHubOpenUrl` ก่อน `shell.openExternal`; main สร้าง `GitService({ projectService })` และส่งเข้า IPC/preload
- `FilesService` ยังเป็นทางเดียวสำหรับอ่าน/เขียนไฟล์จาก editor; P5 ไม่เขียนไฟล์โดยตรง

### Git workspace UI

- **Sidebar**: เพิ่มหน้า **Git** (ระหว่าง Projects และ Code)
- **`GitView.tsx`**:
  - state ไม่มีโปรเจ็ค, โฟลเดอร์หาย, ยังไม่เป็น repo, nested repo และไม่มี Git; ปุ่ม **Initialize repository** เมื่อเหมาะสม
  - toolbar: current branch/Detached HEAD, upstream + ahead/behind, operation pill, remote selector, Fetch, Pull (ปิดเมื่อไม่มี upstream/มี operation), Push (ปิดเมื่อไม่มี branch/remote/commit), Refresh
  - panel working tree: จำนวน staged/unstaged; แบนเนอร์ operation/conflict; กลุ่ม Staged/Changes พร้อม stage/unstage/“Mark resolved” รายไฟล์, Stage all/Unstage all, แสดง original path ของ rename, partial staged; clean state
  - ฟอร์ม commit: ต้องมี message, แสดงจำนวน staged, ปุ่มปิดจนกว่าจะมี message+staged และไม่มี conflict ค้าง; ล้าง message หลัง commit
  - แบนเนอร์ error/action error/notice; หลัง mutate จะ refresh status/history/branches/remotes/GitHub
  - layout 2 คอลัมน์ (working tree ซ้าย; แท็บ History/Branches/Remotes/GitHub ขวา) พร้อม responsive
- **`GitHistoryPanel.tsx` + `CommitGraph.tsx` + `lib/gitGraph.ts`**:
  - รายการ commit ตาม topo order พร้อม lane layout จาก `layoutCommitGraph` (active lanes, pass-through, merge parent fan-out/collapse, สีตาม lane)
  - ref badges: local branch (current มี HEAD), remote-tracking, tag; subject/author/short hash/relative time
  - รายละเอียด commit ที่เลือก: full hash, author, date, refs, body (ถ้ามี), patch แบบ scroll; **Open on GitHub** เมื่อมี GitHub remote
  - Load more commits (+80) จนหมด; loading/empty/detail-error states
- **`GitBranchesPanel.tsx`**: current branch; ฟอร์มสร้างพร้อม checkbox “Switch to the new branch” (เปิดเป็นค่าเริ่มต้น); แถว branch แสดง upstream/track และ commit ล่าสุด; Switch และ Delete แบบ safe delete ที่มียืนยัน; busy/error แสดงชัดเจน
- **`GitRemotesPanel.tsx`**: รายการ remote พร้อม URL ที่ sanitize, ฟอร์มเพิ่ม (name + URL), ลบพร้อมยืนยัน, empty state, ข้อความว่า credential อยู่กับ Git/gh
- **`GitHubPanel.tsx`**:
  - การ์ดสถานะ gh CLI พร้อม version และ “Signed in as @account” / guidance เมื่อไม่มีหรือไม่ sign in
  - เมื่อมี GitHub remote: repo slug, remote name, web URL, **Open on GitHub**, Create Pull Request (ยืนยัน + push + PR), ใช้ PR เดิม, ผลลัพธ์ PR พร้อมเลข/URL/Open PR
  - เมื่อไม่มี GitHub remote: notice; ถ้ามี remote อื่นอยู่ให้ไปหน้า Remotes แทนที่จะ publish; ถ้าไม่มี remote แสดงฟอร์ม publish (ชื่อ repo default จากโปรเจ็ค, private/public, description), ยืนยันก่อน, ปิดพร้อม hint เมื่อ gh ยังไม่ sign in หรือยังไม่มี commit
- **`App.tsx`/`Sidebar.tsx`**: route หน้า Git; unsaved guard ของ Code ยังทำงานเมื่อออกจาก Code ไป Git
- **CSS**: สไตล์ Git workspace (toolbar, working tree, commit graph, history detail, branches, remotes, GitHub, responsive)

## การตรวจสอบ

```powershell
npm run typecheck   # ผ่าน
npm test            # 110 unit tests ใน 16 ไฟล์
npm run build       # ผ่าน
npm run test:e2e    # 12 Playwright Electron tests
```

### Unit coverage ใหม่ของ P5

- `tests/unit/gitParsers.test.ts` (4): porcelain v1 status staged/unstaged/untracked/conflicted/renamed; remotes + sanitize URL; GitHub URL variants/ปฏิเสธ; commit log และ ref listing
- `tests/unit/gitService.test.ts` (9, Git จริงบน temp repo):
  - ตรวจ non-repo + init
  - stage/unstage (รวมก่อน commit แรก), path Unicode, commit message หลายบรรทัด, refs, commit detail/patch
  - ตรวจชื่อ branch, create/switch/list, safe delete branch ที่ merge แล้ว, ปฏิเสธ current/unmerged
  - history topology (merge parents, tags/refs), limit/hasMore, commit detail และ hash ไม่ถูกต้อง
  - remotes add/remove + sanitize, validation, push ไป bare remote จริง, fetch ขึ้น behind, pull ff อัปเดตไฟล์, pull เมื่อ diverge ถูกปฏิเสธ
  - ตรวจ merge conflict, บล็อก commit/pull, แก้ conflict + stage, merge commit
  - GitHub CLI status/remote, ปฏิเสธ PR บน base branch, สร้าง PR กับ bare remote จริง + fake gh, ใช้ PR เดิม, guidance เมื่อไม่ auth, ตรวจ URL, publish
- `tests/unit/gitGraph.test.ts` (3): linear, merge fan-out/collapse, branch head lane ที่สอง

### Electron E2E ใหม่ (`tests/e2e/git.spec.ts`, 4 tests)

1. **Local workflow**: init repo จาก UI, stage all, commit, ดู history graph/patch, สร้าง/สลับ feature branch, stage/commit ไฟล์, ลบ unmerged ถูกปฏิเสธและแสดง error, สร้าง/ลบ merged branch พร้อมยืนยัน, ตรวจ refs/graph ของ 2 commits
2. **Remotes/sync**: เพิ่ม bare remote ในเครื่องจาก UI, Pull/Push ปิดตามเงื่อนไข, Push ตั้ง upstream, clone จริง push remote update, Fetch แสดง `↓1`, Pull ff อัปเดตไฟล์, ลบ remote พร้อมยืนยัน
3. **Conflicts**: fixture ที่มี merge conflict แสดง operation/conflict banner และแถว Conflicted; commit ถูกบล็อก; แก้ไฟล์, Mark resolved/Stage, commit จบ merge; ตรวจ parent 2 ตัว
4. **GitHub flow ด้วย fake gh**: fake `gh.cmd` ทาง PATH; ตรวจ `Signed in as @testuser`; publish form + confirmation; fake `gh repo create` เพิ่ม origin และ push ไป bare remote จริง; สร้าง/สลับ branch; Create Pull Request + confirmation; fake `gh pr create` แสดงผล (`#17`, URL); ตรวจ remote/branch จริง, branch บน bare remote และ args ของ `gh` ที่ log (`repo create`, `pr create ... --fill`)

ตรวจสภาพแวดล้อมจริง:

- Git `2.56.1.windows.2`; workspace repo อยู่บน `main` ที่ `737181c ...`, remote `https://github.com/artzeeker/placewright.git`
- GitHub CLI `2.108.0`; `gh auth status` เป็น `artzeeker`; `gh repo view artzeeker/placewright --json nameWithOwner,defaultBranchRef,url` สำเร็จ (`main`, `https://github.com/artzeeker/placewright`) แบบ read-only
- ไม่ได้รัน push/PR/repo-create จริงกับบัญชีผู้ใช้จาก tests (เลี่ยงผลข้างเคียงภายนอก) — flow เหล่านี้ตรวจด้วย Git จริง + bare remote ในเครื่อง + fake `gh` ใน E2E/unit; ส่วน gh จริงตรวจ auth/repo view แบบ read-only และ Git จริงผ่าน tests
- ตรวจภาพที่ 1320×860: history ที่มี merge graph/ref/detail/patch และ working tree dirty; Branches; GitHub ที่ signed in + repo/PR; Remotes + URL/add form — layout และ contrast เข้ากับแอป

## ข้อจำกัดที่ตั้งใจ / เลื่อนออกไป

- Pull เป็น fast-forward only; ไม่มี UI merge/rebase graph นอกจากการแก้ merge ที่ค้างอยู่แล้ว; branch ที่ diverge แสดง error แทนการ merge เอง
- การแก้ conflict ใช้ Code แก้ marker, Git panel stage/mark resolved และ commit ปิด merge; ยังไม่มีปุ่ม abort/reset สำหรับ operation ที่ค้าง (ใช้ Git ภายนอก/คำสั่ง abort มาตรฐาน); ยังไม่มี restore/discard hunk ใน Git panel (P4 accept/revert ครอบ agent turns; ยังไม่มี discard ไฟล์ด้วยมือ)
- ลบ branch เฉพาะ safe delete (`-d`), ไม่มี force delete/force push; ยังไม่แก้ remote URL (ลบแล้วเพิ่มใหม่); ยังไม่มี clone/สร้างจาก GitHub ในแอป
- PR ใช้ `--fill` (จาก commit messages) และ default branch ของ repo (API รองรับ base แต่ UI ยังไม่มีฟอร์ม title/body/base); ใช้ PR เดิมถ้ามี open อยู่
- GitHub integration รองรับเฉพาะ `github.com`; ยังไม่รองรับ GitHub Enterprise
- ยังไม่มี multi-account, issues/releases/Actions, token storage หรือ OAuth (ตั้งใจใช้ CLI reuse)
- P6 Studio cockpit (Rojo server, Studio MCP, playtest, console, screenshot) ยังเหลือ

## ขั้นตอนถัดไป

P6 — Studio cockpit: สถานะ/start/stop Rojo server, สถานะการเชื่อมต่อ Studio MCP, ปุ่ม playtest, console stream และ screenshot พร้อมสถานะ unavailable/closed ที่ตรงจริง
