# Placewright

[English](./README.md) · **ไทย**

> **เดสก์ท็อปสตูดิโอแบบ AI-native สำหรับสร้างเกม Roblox ด้วย AI agent ที่ติดตั้งไว้ในเครื่องแล้ว**

Placewright คือแอปเดสก์ท็อป Windows ที่รวมการ scaffold โปรเจ็ค, หน้าต่างแชท ACP สำหรับ AI agent ที่ติดตั้งไว้ในเครื่อง, การรีวิวโค้ด, Git และการเชื่อมต่อ Roblox Studio ไว้ใน workspace เดียวกัน

> [!NOTE]
> **สถานะ: อยู่ระหว่างพัฒนา** — แผน P0–P6 ถูก implement ครบแล้ว: app shell, project registry ในเครื่อง, AI agent ที่ติดตั้งแล้วให้เลือก (**DeepSeek Harness** และ **omp**), chat session ที่เก็บในเครื่อง, streaming Markdown, tool-call card, permission prompt แบบ inline, cancel, baseline ต่อ turn, diff แบบมีสี, accept/revert, wizard สร้างโปรเจ็ค Luau+Rojo พร้อม `.rbxsetup.json`, toolchain Rokit ที่ pin, Selene/StyLua/Lune แบบเลือกได้, `git init` ในเครื่อง, การตรวจ `rojo build`, **file explorer**, **Monaco editor** ที่ bundle ในเครื่อง (highlight Luau/Lua, แก้/บันทึก/เตือน unsaved), **Review** แบบ side-by-side พร้อม accept/revert รายไฟล์และทั้ง turn, **Git workspace** (stage/commit, commit graph/history, branch, remote, push/fetch/pull ff, แสดง conflict, GitHub CLI publish/PR/open link โดยไม่เก็บ token) และ **Studio cockpit** (Rojo server start/stop, สถานะ Studio MCP ตรงจริง, playtest, console stream และ screenshot) prompt จริงกับ DeepSeek Harness ยังต้องรอ model authentication ของ agent นั้น แต่ omp ตรวจผ่าน ACP auth และ prompt จริงแล้ว ดู [แผนฉบับละเอียด](./docs/PLAN.th.md), [ผล P0](./docs/P0-SPIKES.th.md), [P1 chat core](./docs/P1-CHAT.th.md), [P2 change safety](./docs/P2-CHANGES.th.md), [P3 scaffold](./docs/P3-SCAFFOLD.th.md), [P4 Code](./docs/P4-CODE.th.md), [P5 Git & GitHub](./docs/P5-GIT.th.md), [P6 Studio](./docs/P6-STUDIO.th.md) และ [AI agents](./docs/AGENTS.th.md)

## ทำไมต้อง Placewright

- **ใช้ AI agent ของคุณเอง** — แชทกับ AI agent ที่ติดตั้งไว้ในเครื่องผ่าน Agent Client Protocol (ACP) โดย Placewright ไม่ได้รันโมเดลและไม่เก็บ API key ของโมเดล รองรับ **DeepSeek Harness** และ **omp** เป็น provider ให้เลือก; เปลี่ยน active agent ได้ที่ Agent & Settings หรือ header ของ Chat
- **หลายเกมใน workspace เดียว** — ทุกโปรเจ็คเป็นโฟลเดอร์และ Git repository ของตัวเอง
- **Scaffold ในคลิกเดียว** — พร้อม Rojo, Rokit, Wally, lint, format และ Studio MCP ตั้งแต่เริ่ม
- **รีวิวก่อน commit** — ดูไฟล์, แก้ไข และเทียบ diff ของทุกการเปลี่ยนแปลงจาก AI
- **มี Git ในตัว** — stage, commit, ดูประวัติ/commit graph, branch, remote และ flow GitHub publish/pull request ผ่าน GitHub CLI ที่ติดตั้งไว้
- **เชื่อม Studio โดยตรง** — playtest, ดู console และจับภาพหน้าจอผ่าน Roblox Studio MCP server อย่างเป็นทางการ

## ฟีเจอร์ที่วางแผนไว้

- Workspace และ project manager สำหรับ repo ในเครื่อง; repo บน GitHub อยู่ในแผนหลังจาก workflow ในเครื่องนิ่งแล้ว
- Scaffold wizard พร้อมเทมเพลต Luau + Rojo, `.rbxsetup.json` ที่มี schema version, toolchain Rokit ที่ pin (Rojo + Wally), Selene / StyLua / Lune แบบเลือกได้, `git init` ในเครื่องแบบเลือกได้ และการตรวจ `rojo build`
- ACP chat client สำหรับ AI agent ที่ติดตั้งไว้ (DeepSeek Harness และ omp): auto-detect และ override launcher แยก agent, auto-authentication ผ่าน ACP เมื่อ agent มีให้, chat session และ transcript ในเครื่อง, streaming Markdown, tool-call card, permission prompt แบบ inline, cancel และปุ่ม close/delete
- คำแนะนำ agent ระดับโปรเจ็ค: ไฟล์ instructions ที่แก้ไขได้ บอกให้ agent รู้ว่าไฟล์คือ source of truth และ Studio MCP ใช้สำหรับ inspect, playtest และจัดการ asset
- Change review ต่อ turn: baseline snapshot ของไฟล์, การ์ดไฟล์ที่เปลี่ยน, diff แบบมีสี และ accept/revert รายไฟล์หรือทั้ง turn โดยไม่ commit อัตโนมัติ
- File explorer, Monaco editor ในเครื่อง (highlight Luau/Lua, save/discard/reload, ป้องกัน unsaved changes) และหน้า Review พร้อม side-by-side before/after diff และ accept/revert รายไฟล์หรือทั้ง turn
- Git panel พร้อม staging/commit, history และ commit graph, branch, remote (fetch/push/pull ff), แสดง conflict และ flow GitHub publish/pull request ผ่าน GitHub CLI (ไม่เก็บ token)
- Studio cockpit: start/stop/status Rojo server, สถานะ Studio MCP ตรงจริง (missing/closed/unsupported/ready), start/stop playtest, console stream และ screenshot

## ทำงานอย่างไร

```text
Placewright (Electron · ACP client)
├─ ACP chat ────── agent ที่ติดตั้งไว้ (DeepSeek Harness หรือ omp) ผ่าน ACP over stdio
│                   └─ agent จัดการโมเดล, auth และ credential เอง
├─ Studio MCP ──── Roblox Studio MCP server built-in (stdio)
├─ Rojo ────────── sync ไฟล์และ build
├─ Git / GitHub ── repo ในเครื่อง, remote และ flow GitHub ผ่าน CLI
└─ Project core ── template และ manifest .rbxsetup.json
```

- **Local-first** — โปรเจ็คและ metadata อยู่ในเครื่อง; การเรียกโมเดลและ credential อยู่กับ agent (จะใช้ cloud หรือ local ก็ได้)
- **Placewright เป็น ACP client ไม่ใช่ตัวรันโมเดล** — เชื่อมต่อกับ agent ที่ติดตั้งไว้แล้วบนเครื่อง (DeepSeek Harness และ omp) โดยไม่ bundle โมเดลและไม่จัดการ API key ของ provider
- **ไฟล์คือ source of truth** — โค้ดอยู่ในไฟล์และ sync เข้า Studio ผ่าน Rojo; Studio MCP ใช้เพื่อ inspect, playtest และจัดการ asset
- **Windows 10/11** — เริ่มจากเดสก์ท็อป Windows ก่อน

## Roadmap

- [ ] **P0** — Foundation implement แล้ว (app shell, workspace, project registry, agent detection, ACP handshake test) เหลือ: ทดสอบ prompt/permission จริงกับ DeepSeek Harness เมื่อ agent มี auth, ทดสอบ Studio tool call ขณะเปิด Studio และตรวจ Rojo ตอน scaffold P3 — ดู [ผล P0](./docs/P0-SPIKES.th.md)
- [x] **P1** — ACP chat core implement และทดสอบแล้ว (session, streaming Markdown, tool card, permission, cancel, transcript persistence, process cleanup, agent ให้เลือกหลายตัว และ auto-authentication ของ omp) ทดสอบด้วย mock ACP agent และ prompt จริงของ omp; prompt จริงของ DeepSeek Harness ยังติด model auth ของ agent นั้น — ดู [P1 chat core](./docs/P1-CHAT.th.md) และ [AI agents](./docs/AGENTS.th.md)
- [x] **P2** — Change safety implement และทดสอบแล้ว (baseline ต่อ turn, ตรวจไฟล์ที่เปลี่ยน, diff สี, accept/revert รายไฟล์และทั้ง turn, ป้องกัน conflict, cleanup snapshot) ทดสอบด้วย mock ACP agent; prompt จริงกับ DeepSeek Harness ยังติด model auth ของ agent — ดู [P2 change safety](./docs/P2-CHANGES.th.md)
- [x] **P3** — Scaffold และ toolchain implement และทดสอบแล้ว (wizard New project, starter Luau+Rojo, `.rbxsetup.json` schema v1, Rokit/Rojo/Wally ที่ pin + Selene/StyLua/Lune, target ปลอดภัยไม่เขียนทับพร้อม rollback, path Unicode, `git init`, preflight, ติดตั้ง Rokit + ตรวจ `rojo build` พร้อม guidance) ตรวจ `rojo build` จริงด้วย Rojo 7.7.1; การ trust tool ครั้งแรกของ Rokit แสดงเป็น guidance แทนการข้าม — ดู [P3 scaffold](./docs/P3-SCAFFOLD.th.md)
- [x] **P4** — Code workspace implement และทดสอบแล้ว (file service ปลอดภัยสำหรับ list/read/atomic save, explorer พับ/ขยายได้, Monaco editor ที่ bundle ในเครื่องพร้อม highlight Luau/Lua, dirty state, Ctrl+S/save/discard/reload, ป้องกันออกขณะ unsaved, และหน้า Review พร้อม side-by-side before/after diff + accept/revert รายไฟล์/ทั้ง turn) ตรวจด้วย unit tests, Electron E2E และภาพหน้าจอ — ดู [P4 Code](./docs/P4-CODE.th.md)
- [x] **P5** — Git และ GitHub implement และทดสอบแล้ว (status/staging/commit, history + commit graph + commit detail/patch, branch create/switch/safe-delete, remote, fetch/push/pull ff, แสดง/แก้ conflict, ใช้ GitHub CLI ร่วมสำหรับ publish + PR creation/reuse + open link; action สำคัญมียืนยัน; ไม่เก็บ token) ตรวจด้วย unit tests, Electron E2E, bare remote ในเครื่อง, fake `gh` และ `git`/`gh` จริงแบบ read-only — ดู [P5 Git & GitHub](./docs/P5-GIT.th.md)
- [x] **P6** — Studio cockpit implement และทดสอบแล้ว (Rojo serve start/stop/status พร้อม cleanup/output, Studio MCP stdio client ตรวจ required tools, สถานะ unavailable/closed/unsupported/error/ready ตรงจริง, เลือก Studio instance, playtest start/stop, console แบบ poll, screenshot capture/แสดงภาพ, shutdown สะอาด) ตรวจด้วย unit tests (รวม Rojo cache จริงและ StudioMCP จริงตอน closed), Electron E2E ด้วย fixture ตาม protocol และภาพหน้าจอ — ดู [P6 Studio](./docs/P6-STUDIO.th.md)

MVP ที่เสนอคือ **P0–P3**; ปัจจุบัน P4 P5 และ P6 ถูก implement เพิ่มแล้ว ครบ roadmap ดู [docs/PLAN.th.md](./docs/PLAN.th.md) สำหรับขอบเขต เกณฑ์ผ่าน และการตัดสินใจ

## การพัฒนา

ความต้องการเบื้องต้น: Windows 10/11, Node.js 22.12+ (ทดสอบบน Node 26 และ Electron 45) และ npm โดย DeepSeek Harness และ Roblox Studio เป็นโปรแกรมที่ติดตั้งแยกต่างหาก ไม่ได้ bundle มากับ Placewright

```powershell
npm install
npm run dev          # Electron + Vite dev server
npm run build        # typecheck + production bundles ใน out/
npm run start        # preview built app
npm test             # unit tests (Vitest)
npm run test:e2e     # build + Playwright Electron smoke test
npm run spike:acp    # DeepSeek Harness ACP handshake/session spike
npm run spike:omp    # omp ACP handshake/auto-auth/session spike
npm run spike:studio # Studio MCP / Rojo environment check
```

สแตกปัจจุบัน: Electron, TypeScript, React, SQLite (ผ่าน `node:sqlite` ที่มากับ Node), Agent Client Protocol (ACP), Model Context Protocol (MCP สำหรับ Roblox Studio), Git/GitHub CLI, Rojo และ Monaco Editor 0.58 ที่ bundle ในเครื่องสำหรับ Code workspace

บันทึกการ implement: [P0 foundation และ spikes](./docs/P0-SPIKES.th.md) · [P1 ACP chat core](./docs/P1-CHAT.th.md) · [P2 change safety](./docs/P2-CHANGES.th.md) · [P3 scaffold และ toolchain](./docs/P3-SCAFFOLD.th.md) · [P4 Code workspace](./docs/P4-CODE.th.md) · [P5 Git & GitHub](./docs/P5-GIT.th.md) · [P6 Studio cockpit](./docs/P6-STUDIO.th.md) · [AI agents ที่ติดตั้งไว้](./docs/AGENTS.th.md)

## ข้อจำกัดความรับผิดชอบ

Placewright เป็นโปรเจ็คอิสระ ไม่มีความเกี่ยวข้อง ไม่ได้รับการรับรอง และไม่ได้สนับสนุนโดย Roblox Corporation ROBLOX และ Roblox Studio เป็นเครื่องหมายการค้าของ Roblox Corporation ชื่อผลิตภัณฑ์อื่นเป็นทรัพย์สินของเจ้าของแต่ละราย
