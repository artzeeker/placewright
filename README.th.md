# Roblue

[English](./README.md) · **ไทย**

> **เดสก์ท็อปสตูดิโอแบบ AI-native บน Windows สำหรับสร้างเกม Roblox ด้วย AI agent หรือ API key ของคุณเอง**

Roblue รวมการ scaffold โปรเจ็ค, แชทกับ AI agent หลายตัว, ตัวแก้ไขและรีวิวโค้ด, Git & GitHub, เครื่องมือ 3D asset และการเชื่อมต่อ Roblox Studio ไว้ใน workspace เดียวกัน

## ความสามารถหลัก

- **Unified Studio Shell** — เปิดแอปแบบ maximized, แถบแท็บด้านบนสไตล์ Roblox Studio (`Starter`, `Workspace` 3 ช่อง, `Assets`, `Studio`, `Settings`), แถบสถานะด้านล่าง (`StatusBar`), Command Palette (`Ctrl+K`), ฟอนต์ Noto Sans Thai, ธีม dark/light และโหมด compact ตามมาตรฐาน [ระบบออกแบบ Roblue Studio](./docs/DESIGN-SYSTEM.th.md)
- **Projects & Setup Pipeline** — จัดการรายการโปรเจ็คในเครื่องพร้อม Relocate และ Clone repo, wizard สร้างโปรเจ็ค Luau + Rojo พร้อม `.rbxsetup.json` schema v1, Rokit toolchain ที่ pin ไว้, เทมเพลต Baseplate และไฟล์คำแนะนำ `AGENTS.md`, Setup Pipeline สำหรับติดตั้งเครื่องมือ (`git`, `rokit`, `gh`), ตัวอัปเดต toolchain และ checklist สภาพแวดล้อมรายโปรเจ็คสไตล์ ComfyUI
- **Multi-Agent AI & Central MCP Hub** —
  - รองรับ ACP agent ที่ติดตั้งในเครื่องผ่าน stdio: **DeepSeek Harness**, **omp**, **Antigravity (`agy`)**, **Claude Code (ACP)**, **OpenAI Codex (ACP)**, **OpenCode**, **Pi (ACP)**, **Grok Build**, **Gemini CLI** รวมถึงการตรวจจับอัตโนมัติและการเพิ่ม custom launcher
  - **ติดตั้ง CLI agent ในคลิกเดียว** ผ่าน `npm` หรือ `winget` พร้อมตรวจสถานะ Node runtime
  - **Built-in Direct API Agent** (in-process) รองรับ DeepSeek, Gemini, OpenAI, Anthropic, OpenRouter และ custom endpoint แบบ OpenAI-compatible โดยเข้ารหัส API key ด้วย Electron `safeStorage` (`SecretVault`)
  - เลือก agent, model และ effort แยกตามฟีเจอร์ (`chat`, `assets`, `git`)
  - **Central MCP Server Hub** พร้อม Roblox Studio MCP แบบ built-in ที่จำเป็น, เซิร์ฟเวอร์ custom (`stdio`/`http`/`sse`) และ remote presets (GitHub Remote MCP และ Context7 Docs MCP)
- **Chat & Change Safety** — แชทที่ผูกกับโปรเจ็คพร้อมค้นหา, ปักหมุด, เปลี่ยนชื่อในที่, export Markdown, คิวข้อความ, streaming Markdown (copy-code, retry, edit & resend), `@file` autocomplete, Prompt Starters, ตัวดู `AGENTS.md`, แสดง ACP `plan` / token usage / `configOptions`, โหมด permission (`ask`, `auto-read`, `auto-edit`, `full-auto`) พร้อม prompt แบบ inline และ SQLite Permission Audit, desktop notification, session reconnect/resume และระบบ baseline snapshot ต่อ turn พร้อม diff, conflict protection และ accept/revert
- **Code Workspace & Review** — Monaco Editor แบบ lazy-load พร้อมธีม `roblue-dark` / `roblue-light` และ Luau Monarch tokenizer, แก้ไขหลายแท็บ, File CRUD, live `fs.watch`, Quick Open (`Ctrl+P`), Workspace Search (`Ctrl+Shift+F`), จัดรูปแบบด้วย StyLua, ตรวจด้วย Selene และหน้า Review แบบ side-by-side
- **Git & GitHub** — init repo, stage/commit/amend, **สร้างข้อความ commit ด้วย AI**, history และ commit graph, branch, remote, fetch/push/fast-forward pull, stash, working-tree diff, discard, conflict continue/abort, **built-in GitHub auth** (OAuth device flow หรือ PAT ที่เข้ารหัสไว้ใน `SecretVault`) และเชื่อมต่อ GitHub CLI (`gh`) สำหรับ publish, PR และ clone
- **3D Asset Forge** — pipeline สำหรับสร้างและนำเข้า asset 3 มิติ พร้อม Three.js viewport, OBJ/PNG codecs, แยก mesh, สร้าง LOD, ตัวช่วยแปลง FBX, ตรวจมาตรฐาน Roblox, อัปโหลดขึ้น Roblox Open Cloud และซิงก์ catalog
- **Studio Cockpit** — จัดการ Rojo server และ sync ปลั๊กอิน Rojo, ตัวช่วยสิทธิ์ Studio VFS, Studio MCP stdio client (ขีดจำกัด frame 36 MiB) ที่แสดงสถานะตามจริง, scene sync, เริ่ม/หยุด playtest, console แบบ poll และจับภาพ/บันทึก screenshot
- **Auto-Update & Windows Packaging** — ตรวจและดาวน์โหลดอัปเดตผ่าน `electron-updater`, GitHub Actions CI และ release workflow สำหรับสร้างตัวติดตั้ง Windows NSIS และไฟล์ portable ตาม tag

## สถาปัตยกรรม

```text
Roblue (Electron · TypeScript · React)
├─ Renderer (React 19 + Monaco + Three.js)
│   └─ Typed allowlisted IPC ผ่าน preload (context isolation, sandbox, CSP)
└─ Main process
    ├─ SQLite (node:sqlite, WAL, migrations v1–v8) และ SecretVault (safeStorage)
    ├─ AgentService (ACP stdio clients, CLI agent installer, DirectApiClient)
    ├─ McpService (Roblox Studio MCP, custom & remote MCP presets)
    ├─ ChatService & ChangeTracker (per-turn snapshots, diffs, accept/revert)
    ├─ FilesService, FileWatcher, ScaffoldService & Setup Pipeline
    ├─ GitService, AiCommitService, GitHubAuthService & GitHubApiClient
    ├─ AssetsService (procedural/import pipeline, validator, Open Cloud upload)
    ├─ StudioService, StudioMcpClient, SceneSyncService & ProcessSupervisor
    └─ AutoUpdateService (electron-updater)
```

- **Local-first** — ไฟล์โปรเจ็ค, metadata ใน SQLite และ transcript แชทอยู่ในเครื่องของคุณ
- **ไฟล์คือ source of truth** — โค้ดอยู่ในไฟล์โปรเจ็คและ sync เข้า Studio ผ่าน Rojo ส่วน Studio MCP ใช้สำหรับ inspect, playtest และจัดการ asset
- **เข้ารหัสข้อมูลลับ** — API key, GitHub token และ credential ที่ Roblue จัดการถูกเก็บผ่าน `SecretVault` (Electron `safeStorage` ของระบบปฏิบัติการ) ไม่เก็บแบบ plaintext ใน SQLite หรือ log
- **Windows 10/11** — รองรับเดสก์ท็อป Windows เป็นหลัก

## การพัฒนา

ความต้องการเบื้องต้น: Windows 10/11, Node.js `>=22.13.0` และ npm โดย Roblox Studio และ CLI agent ภายนอกติดตั้งแยกต่างหาก (มีตัวช่วยติดตั้งเครื่องมือและ agent ภายในแอป)

```powershell
npm install
npm run dev              # Electron + Vite dev server
npm run typecheck        # ตรวจ TypeScript (main, preload, renderer)
npm run lint             # ตรวจ ESLint flat config
npm run format:check     # ตรวจ Prettier ใน src/ และ tests/
npm run build            # typecheck + production bundles ใน out/
npm run start            # preview แอปที่ build แล้ว
npm test                 # unit tests (Vitest)
npm run test:e2e         # build + Playwright Electron E2E suite
npm run dist:win:dir     # build โฟลเดอร์ Windows ใน release/win-unpacked
npm run dist:win         # build ตัวติดตั้ง NSIS + portable exe ใน release/
npm run dist:win:publish # build และเผยแพร่ release artifact บน Windows
npm run spike:acp        # วินิจฉัยการ handshake ของ DeepSeek Harness ACP
npm run spike:omp        # วินิจฉัยการ handshake/auth/session ของ omp ACP
npm run spike:studio     # วินิจฉัยสภาพแวดล้อม Studio MCP / Rojo
```

## เอกสาร

- [ระบบออกแบบ Roblue Studio](./docs/DESIGN-SYSTEM.th.md) — design tokens, typography, component primitives และเทสต์ตรวจสอบอัตโนมัติ (`tests/unit/designTokens.test.ts`)

## ข้อจำกัดความรับผิดชอบ

Roblue เป็นโปรเจ็คอิสระ ไม่มีความเกี่ยวข้อง ไม่ได้รับการรับรอง และไม่ได้สนับสนุนโดย Roblox Corporation ROBLOX และ Roblox Studio เป็นเครื่องหมายการค้าของ Roblox Corporation ชื่อผลิตภัณฑ์อื่นเป็นทรัพย์สินของเจ้าของแต่ละราย
