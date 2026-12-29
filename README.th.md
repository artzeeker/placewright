<div align="center">
  <img src="./build/icon.svg" width="88" height="88" alt="Roblue logo" />
  <h1>Roblue</h1>
  <p><strong>เดสก์ท็อปสตูดิโอแบบ AI-native บน Windows สำหรับสร้างเกม Roblox ด้วย ACP agent หรือ API key ของคุณเอง</strong></p>

  <p>
    <a href="https://github.com/artzeeker/roblue/actions/workflows/ci.yml"><img src="https://github.com/artzeeker/roblue/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
    <a href="https://github.com/artzeeker/roblue/releases/latest"><img src="https://img.shields.io/github/v/release/artzeeker/roblue?style=flat-square&color=3661FF" alt="Latest Release" /></a>
    <img src="https://img.shields.io/badge/platform-Windows%2010%2F11-1f2228?style=flat-square" alt="Platform: Windows 10/11" />
    <img src="https://img.shields.io/badge/Electron-45-1f2228?style=flat-square&logo=electron&logoColor=white" alt="Electron 45" />
    <img src="https://img.shields.io/badge/React-19-1f2228?style=flat-square&logo=react&logoColor=white" alt="React 19" />
    <img src="https://img.shields.io/badge/TypeScript-5.9-1f2228?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript 5.9" />
  </p>

  <p>
    <a href="./README.md">English</a> · <strong>ไทย</strong>
  </p>

  <p>
    <a href="#ดาวน์โหลด">ดาวน์โหลด</a> ·
    <a href="#ความสามารถหลัก">ความสามารถหลัก</a> ·
    <a href="#ai-agent-และ-mcp-ที่รองรับ">Agents &amp; MCP</a> ·
    <a href="#สถาปัตยกรรม">สถาปัตยกรรม</a> ·
    <a href="#การพัฒนา">การพัฒนา</a> ·
    <a href="#ความปลอดภัย">ความปลอดภัย</a>
  </p>
</div>

---

Roblue รวมการ scaffold โปรเจ็ค, แชทกับ AI agent หลายตัว, ตัวแก้ไขและรีวิวโค้ด Luau, Git & GitHub, เครื่องมือ 3D asset และการเชื่อมต่อ Roblox Studio ไว้ในแอปเดสก์ท็อปแบบ local-first ตัวเดียว ตามมาตรฐาน [ระบบออกแบบ Roblue Studio](./docs/DESIGN-SYSTEM.th.md)

## ทำไมต้อง Roblue

| Local-First และปลอดภัย | ใช้ AI Agent ได้หลากหลาย | ครบวงจรสำหรับ Roblox |
| :--- | :--- | :--- |
| ไฟล์โปรเจ็คคือ source of truth ข้อมูลลับเข้ารหัสใน `safeStorage` ของ OS และทุกการแก้ไขจาก AI รีวิวก่อน accept หรือ commit ได้ | เชื่อม ACP CLI agent ในเครื่องผ่าน stdio, ติดตั้ง agent ยอดนิยมได้ในคลิกเดียว หรือใช้ Built-in Direct API Agent ด้วย API key ของคุณเอง | scaffold ด้วย Rokit & Rojo, แก้ไข Luau ใน Monaco, จัดการ Git & GitHub, สร้าง/นำเข้า 3D asset และคุม playtest, console, screenshot ของ Studio |

## ดาวน์โหลด

ดาวน์โหลดเวอร์ชัน Windows x64 ล่าสุดได้จาก [GitHub Releases](https://github.com/artzeeker/roblue/releases/latest):

| แพ็กเกจ | ไฟล์ | รายละเอียด |
| :--- | :--- | :--- |
| **ตัวติดตั้ง (NSIS)** | `Roblue-Setup-<version>-win-x64.exe` | ติดตั้งมาตรฐานบน Windows พร้อมทางลัดและระบบอัปเดตอัตโนมัติผ่าน `electron-updater` |
| **พกพา (Portable)** | `Roblue-Portable-<version>-win-x64.exe` | ไฟล์ exe เดี่ยว ใช้งานได้ทันทีไม่ต้องติดตั้ง |

> **หมายเหตุ:** Roblox Studio และ CLI agent ภายนอกติดตั้งแยกต่างหาก โดยมี **Setup Pipeline** ในแอปสำหรับช่วยติดตั้งเครื่องมือ (`git`, `rokit`, `gh`) และติดตั้ง CLI agent ในคลิกเดียว

## ความสามารถหลัก

| หมวดหมู่ | รายละเอียด |
| :--- | :--- |
| **Studio Shell** | เปิดแอปแบบ maximized, แถบแท็บด้านบนสไตล์ Roblox Studio (`Starter`, `Workspace` 3 ช่อง, `Assets`, `Studio`, `Settings`), แถบสถานะด้านล่าง (`StatusBar`), Command Palette (`Ctrl+K`), ฟอนต์ Noto Sans Thai, ธีม dark/light และโหมด compact |
| **Projects & Setup** | จัดการรายการโปรเจ็คในเครื่องพร้อม Relocate และ Clone repo, wizard สร้างโปรเจ็ค Luau + Rojo (`.rbxsetup.json` schema v1, Rokit toolchain ที่ pin ไว้, เทมเพลต Baseplate, ไฟล์ `AGENTS.md`), Setup Pipeline พร้อมตัวติดตั้งเครื่องมือ, ตัวอัปเดต toolchain และ checklist สภาพแวดล้อมรายโปรเจ็ค |
| **AI Chat & Safety** | แชทที่ผูกกับโปรเจ็คพร้อมค้นหา, ปักหมุด, เปลี่ยนชื่อในที่, export Markdown, คิวข้อความ, streaming Markdown (copy-code, retry, edit & resend), `@file` autocomplete, Prompt Starters, ตัวดู `AGENTS.md`, แสดง ACP `plan` / token usage / `configOptions`, โหมด permission (`ask`, `auto-read`, `auto-edit`, `full-auto`), SQLite Permission Audit, desktop notification, reconnect/resume และ baseline snapshot ต่อ turn พร้อม diff และ accept/revert |
| **Code & Review** | Monaco Editor 0.58 แบบ lazy-load พร้อมธีม `roblue-dark` / `roblue-light`, Luau Monarch tokenizer, แก้ไขหลายแท็บ, File CRUD, live `fs.watch`, Quick Open (`Ctrl+P`), Workspace Search (`Ctrl+Shift+F`), StyLua format, Selene lint และ Review แบบ side-by-side |
| **Git & GitHub** | init repo, stage, commit, amend, **สร้างข้อความ commit ด้วย AI**, history & commit graph, branch, remote, fetch/push/fast-forward pull, stash, working-tree diff, discard, conflict continue/abort, **built-in GitHub auth** (OAuth device flow หรือ PAT ที่เข้ารหัส) และเชื่อมต่อ GitHub CLI (`gh`) สำหรับ publish, PR และ clone |
| **3D Asset Forge** | pipeline สร้างและนำเข้า asset 3 มิติ พร้อม Three.js viewport, OBJ/PNG codecs, แยก mesh, สร้าง LOD, ตัวช่วยแปลง FBX, ตรวจมาตรฐาน Roblox, อัปโหลดขึ้น Roblox Open Cloud และซิงก์ catalog |
| **Studio Cockpit** | จัดการ Rojo server และ sync ปลั๊กอิน Rojo, ตัวช่วยสิทธิ์ Studio VFS, Studio MCP stdio client (ขีดจำกัด frame 36 MiB) ที่แสดงสถานะตามจริง, scene sync, เริ่ม/หยุด playtest, console แบบ poll และจับภาพ/บันทึก screenshot |

## AI Agent และ MCP ที่รองรับ

กำหนดค่า **agent, model และ effort** แยกอิสระตามฟีเจอร์ (`chat`, `assets`, `git`) ได้

| ประเภท | รายการที่รองรับ |
| :--- | :--- |
| **ACP CLI Agents** | **DeepSeek Harness**, **omp**\*, **Antigravity (`agy`)**, **Claude Code (ACP)**\*, **OpenAI Codex (ACP)**\*, **OpenCode**\*, **Pi (ACP)**\*, **Grok Build**\*, **Gemini CLI**\* รวมถึงการตรวจจับอัตโนมัติและการเพิ่ม custom launcher |
| **Built-in Direct API** | agent ในตัว (ไม่ต้องติดตั้ง CLI) รองรับ **DeepSeek**, **Gemini**, **OpenAI**, **Anthropic**, **OpenRouter** และ custom endpoint แบบ OpenAI-compatible |
| **Central MCP Hub** | **Roblox Studio MCP** แบบ built-in ที่จำเป็น, เซิร์ฟเวอร์ custom (`stdio` / `http` / `sse`) และ remote presets (**GitHub Remote MCP**, **Context7 Docs MCP**) |

<sup>\* ติดตั้งได้ในคลิกเดียวจากภายในแอป (`npm` หรือ `winget`)</sup>

## สถาปัตยกรรม

```mermaid
flowchart LR
  subgraph Renderer["Renderer Process (Sandboxed)"]
    UI["React 19 UI + TopTabBar + StatusBar"]
    Editors["Monaco Editor (Luau) & Three.js Viewport"]
  end

  subgraph Preload["Preload Bridge"]
    IPC["Typed Allowlisted IPC"]
  end

  subgraph Main["Main Process"]
    DB["SQLite (node:sqlite, WAL, v1-v8)"]
    Vault["SecretVault (safeStorage)"]
    Agents["AgentService (ACP stdio + Direct API)"]
    MCP["McpService (Studio + Custom + Remote)"]
    Core["Chat / ChangeTracker / Files / Scaffold / Git"]
    Assets["AssetsService & Open Cloud"]
    Studio["StudioService / StudioMcpClient / Rojo"]
    Updater["AutoUpdateService (electron-updater)"]
  end

  UI --> IPC
  Editors --> IPC
  IPC --> DB
  IPC --> Vault
  IPC --> Agents
  IPC --> MCP
  IPC --> Core
  IPC --> Assets
  IPC --> Studio
  IPC --> Updater
```

## ความปลอดภัย

- **ค่าเริ่มต้น Electron ที่รัดกุม** — เปิด context isolation, renderer sandbox, CSP เข้มสำหรับ production และ preload API แบบ typed allowlist
- **เข้ารหัสข้อมูลลับ** — API key, GitHub token และ credential ที่ Roblue จัดการถูกเข้ารหัสผ่าน Electron `safeStorage` (`SecretVault`) ไม่เก็บแบบ plaintext ใน SQLite หรือไฟล์ log
- **ควบคุมสิทธิ์การทำงานของเครื่องมือ** — action ที่มีผลข้างเคียงทำงานตาม permission mode ที่เลือก (ค่าเริ่มต้น `ask`) การ reject ป้องกันการทำงานจริง และบันทึกประวัติไว้ใน SQLite Permission Audit
- **Local-first และไฟล์คือ source of truth** — ไฟล์โปรเจ็ค, metadata ใน SQLite และ transcript แชทอยู่ในเครื่องของคุณ โค้ด sync เข้า Studio ผ่าน Rojo ส่วน Studio MCP ใช้สำหรับ inspect, playtest และจัดการ asset

## การพัฒนา

**ความต้องการเบื้องต้น:** Windows 10/11, Node.js `>=22.13.0` และ npm

```powershell
git clone https://github.com/artzeeker/roblue.git
cd roblue
npm install
npm run dev
```

| คำสั่ง | รายละเอียด |
| :--- | :--- |
| `npm run dev` | เปิด Electron + Vite dev server |
| `npm run typecheck` | ตรวจ TypeScript (`main`, `preload`, `renderer`) |
| `npm run lint` | ตรวจ ESLint flat config |
| `npm run format:check` | ตรวจรูปแบบโค้ด Prettier ใน `src/` และ `tests/` |
| `npm test` | รัน unit tests ด้วย Vitest (รวมตัวตรวจ design token) |
| `npm run build` | typecheck และ build production bundle ลง `out/` |
| `npm run start` | preview แอปที่ build แล้วในเครื่อง |
| `npm run test:e2e` | build และรันชุดทดสอบ Playwright Electron E2E |
| `npm run dist:win:dir` | แพ็กแอป Windows แบบ unpacked ที่ `release/win-unpacked` |
| `npm run dist:win` | สร้างตัวติดตั้ง Windows NSIS และไฟล์ portable ที่ `release/` |
| `npm run dist:win:publish` | build และเผยแพร่ release artifact บน Windows |

<details>
<summary><strong>สคริปต์วินิจฉัย (Diagnostics)</strong></summary>

```powershell
npm run spike:acp    # ตรวจการ handshake และ session ของ DeepSeek Harness ACP
npm run spike:omp    # ตรวจการ handshake, auto-auth และ session ของ omp ACP
npm run spike:studio # ตรวจสภาพแวดล้อม Roblox Studio MCP และ Rojo ในเครื่อง
```

</details>

## เอกสาร

- [ระบบออกแบบ Roblue Studio](./docs/DESIGN-SYSTEM.th.md) — design tokens, typography, UI primitives และเทสต์ตรวจอัตโนมัติ (`tests/unit/designTokens.test.ts`)

## ข้อจำกัดความรับผิดชอบ

Roblue เป็นโปรเจ็คอิสระ ไม่มีความเกี่ยวข้อง ไม่ได้รับการรับรอง และไม่ได้สนับสนุนโดย Roblox Corporation ROBLOX และ Roblox Studio เป็นเครื่องหมายการค้าของ Roblox Corporation ชื่อผลิตภัณฑ์อื่นเป็นทรัพย์สินของเจ้าของแต่ละราย
