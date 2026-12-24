# Placewright — เอกสารวางแผน

**ไทย** · [English](./PLAN.md)

เอกสารที่เกี่ยวข้อง: [README](../README.th.md)

> สถานะ: เอกสารวางแผนที่อัปเดตตามการ implement เอกสารนี้สรุป requirement, ข้อตัดสินใจ, architecture และแผนเป็นระยะ
>
> อัปเดตการ implement: แผน P0–P6, รอบ security/performance hardening, ธีม Quiet Studio UI และรายการ Should backlog §5 ถูกสร้างและทดสอบครบแล้ว — P0 foundation, P1 ACP chat core (DeepSeek Harness + omp, reconnect/resume, plan/usage/configOptions, ค้นหา/ปักหมุด/เปลี่ยนชื่อ/export, คิวข้อความ, Permission Audit, desktop notifications), P2 change safety (กัน symlink/case-rename, prune snapshot, orphan GC), P3 scaffold/toolchain (`AGENTS.md`, `$ROKIT_HOME` shim), P4 Code workspace (lazy Monaco, Luau Monarch highlighter, multi-tab, File CRUD, live `fs.watch`, Quick Open `Ctrl+P`, Workspace Search `Ctrl+Shift+F`, StyLua format, Selene lint), P5 Git/GitHub (working-tree diff, discard, amend, stashes, clone repo, ฟอร์ม PR, continue/abort), P6 Studio cockpit (36 MB MCP framing, async ProcessSupervisor, save screenshot, Top Control Bar + Chat Studio Drawer), ESLint, GitHub Actions CI และ Windows NSIS/portable installer พร้อม `build/icon.ico` รายการที่เหลือคือการทดสอบกับสภาพแวดล้อมจริงเท่านั้น (Roblox Studio ที่เปิด place จริง, GitHub จริง และ DeepSeek Harness ACP ที่มี auth พร้อม) ดู [P0-SPIKES.th.md](./P0-SPIKES.th.md), [P1-CHAT.th.md](./P1-CHAT.th.md), [P2-CHANGES.th.md](./P2-CHANGES.th.md), [P3-SCAFFOLD.th.md](./P3-SCAFFOLD.th.md), [P4-CODE.th.md](./P4-CODE.th.md), [P5-GIT.th.md](./P5-GIT.th.md), [P6-STUDIO.th.md](./P6-STUDIO.th.md) และ [AGENTS.th.md](./AGENTS.th.md)

## 1. นิยามผลิตภัณฑ์

Placewright คือ workspace บนเดสก์ท็อป Windows สำหรับสร้างเกม Roblox ด้วย AI agent ที่ติดตั้งไว้ในเครื่องอยู่แล้ว

### Placewright คืออะไร

- **ACP client และหน้าต่างแชท** สำหรับ AI agent ที่ติดตั้งไว้ โดย DeepSeek Harness เป็น agent ตัวแรกที่รองรับ
- Workspace และ project manager, scaffold tool, หน้ารีวิวการเปลี่ยนแปลง, Git UI และ Studio cockpit
- Local-first สำหรับไฟล์โปรเจ็คและ metadata ของแอป

### Placewright ไม่ใช่อะไร

- ไม่ใช่ model runtime และไม่ bundle โมเดล
- ไม่จัดการ API key ของ model provider และไม่รับ credential ของ agent
- ไม่มี agent loop หรือ orchestration layer ของตัวเอง
- ไม่ได้ bundle DeepSeek Harness; แอปเชื่อมต่อกับตัวที่ติดตั้งแยกต่างหาก

Agent เป็นเจ้าของการเลือกโมเดล, การเข้าถึงโมเดล, authentication, credential และการทำงานของ tools ผู้ใช้คุยกับ agent ผ่านหน้าต่างแชทของ Placewright

### เป้าหมาย MVP

เมื่อจบ P3 ผู้ใช้ควรทำได้ครบ:

1. ลงทะเบียนหรือเปิดโปรเจ็คในเครื่อง
2. สร้างโปรเจ็คใหม่จาก scaffold Luau
3. แชทกับ DeepSeek Harness ที่ติดตั้งไว้เกี่ยวกับโปรเจ็คนั้น
4. อนุมัติหรือปฏิเสธ tool action ที่ agent ขอ
5. เห็นว่าไฟล์ไหนเปลี่ยน และ accept หรือ revert การเปลี่ยนแปลงนั้นได้

Editor เต็มรูปแบบ, Git panel, GitHub workflow และ Studio cockpit เต็มรูปแบบจะมาหลัง MVP

## 2. ข้อตัดสินใจที่ยืนยันแล้วและค่าเริ่มต้น

| หัวข้อ | ข้อตัดสินใจ / ค่าเริ่มต้น |
|---|---|
| Agent ตัวแรก | DeepSeek Harness ติดตั้งและ login แยกต่างหาก |
| Protocol | Agent Client Protocol (ACP) over stdio |
| คำสั่ง launch | `dsh --profile acp` (ผ่าน `dsh.cmd` บน Windows) โดย working directory = project root |
| Detection | `PATH` → path ติดตั้งเริ่มต้นที่รู้จัก → manual override |
| Process model | 1 agent process ต่อ 1 chat session ที่เปิดอยู่; หยุดเมื่อปิดแชทหรือปิดแอป |
| Chat scope | ค่าเริ่มต้นผูกแชทกับโปรเจ็ค; session เก็บ `projectId` แบบ optional |
| Model และ auth | Agent จัดการเอง; Placewright ไม่เก็บ API key ของโมเดล |
| Guidance | ไฟล์ instructions ของโปรเจ็คที่แก้ไขได้; ไม่มี hidden system prompt |
| MVP cut | P0–P3 |
| GitHub | P5 หลังจากตัดสินใจ auth และ scope |
| การแจกจ่าย | ไม่ bundle DeepSeek Harness; ตรวจหาตัวที่ติดตั้งแล้ว |

ACP profile ถูกตรวจสอบบนเครื่องพัฒนาแล้ว การรัน `dsh --profile acp --help` ระบุว่า serve automation clients ผ่าน Agent Client Protocol stdio Placewright ต้องพึ่ง ACP protocol และ CLI behavior ที่เปิดเผย ไม่พึ่ง internals ของ profile ที่ไม่ได้ระบุไว้ในเอกสาร

## 3. Requirements

### Functional requirements

| ID | Requirement | หมายเหตุ |
|---|---|---|
| F1 | Workspace และ project manager | เก็บรายการโปรเจ็ค; แต่ละโปรเจ็คเป็นโฟลเดอร์และ Git repository ของตัวเอง; project registry อยู่รอดหลัง restart; MVP ใช้โปรเจ็คในเครื่อง ส่วน GitHub-backed อยู่ P5 |
| F2 | ACP chat client | เชื่อมต่อ agent ที่ติดตั้งไว้ (DeepSeek Harness ก่อน) พร้อม auto-detection, หน้าต่างแชทปกติ, streaming, tool call, permission prompt, cancel, สถานะ และ error |
| F3 | Change safety | เก็บ baseline ของแต่ละ agent turn, แสดงไฟล์ที่เปลี่ยนและ diff, รองรับ accept/revert โดยไม่ทำลายงานเดิมของผู้ใช้; ไม่ commit อัตโนมัติ |
| F4 | Scaffold และ toolchain | Wizard สร้างโปรเจ็ค Luau, toolchain pin ผ่าน Rokit, Rojo + Wally, Selene / StyLua / Lune แบบเลือกได้, manifest `.rbxsetup.json`, ตรวจ toolchain ล่วงหน้า และ `git init` ในเครื่อง |
| F5 | Project-level agent guidance | กำหนด workflow ว่าไฟล์คือ source of truth และ Studio MCP ใช้ inspect, playtest และจัดการ asset; guidance แก้ไขและมองเห็นได้ ไม่ใช่ hidden prompt |
| F6 | Git และ GitHub | Staging, commit, history, commit graph, branch, remote และ GitHub workflow; ต้องตัดสินใจ auth/scope ก่อน P5 |
| F7 | Studio cockpit | สถานะ Rojo server, สถานะ Studio MCP connection, ปุ่ม playtest, console และ screenshot; transport และ tool ที่มีต้องยืนยันใน P0 |

### Non-functional requirements

- **N1 — Local-first:** ไฟล์โปรเจ็คและ metadata ของแอปอยู่ในเครื่อง; การเรียกโมเดลและ credential อยู่กับ agent และจะใช้ cloud หรือ local model ก็ได้
- **N2 — ไฟล์คือ source of truth:** โค้ดอยู่ในไฟล์โปรเจ็คและ sync เข้า Studio ผ่าน Rojo; Studio MCP ใช้เพื่อ inspect, playtest และจัดการ asset
- **N3 — Windows 10/11 ก่อน:** เป้าหมายเริ่มต้นคือเดสก์ท็อป Windows
- **N4 — Stack:** Electron, TypeScript, React, Monaco Editor, SQLite, ACP และ MCP
- **N5 — Permission-gated actions:** การกระทำที่มีผลข้างเคียงต้องมองเห็นได้และได้รับอนุมัติจากผู้ใช้เป็นค่าเริ่มต้น; ห้าม destructive operation เงียบๆ
- **N6 — ไม่มี secret ในที่เก็บของแอป:** ไม่มี API key ของโมเดล, credential ของ agent หรือ token ใน SQLite/ไฟล์ log
- **N7 — Secure desktop defaults:** context isolation, renderer sandbox, CSP เข้ม และ typed IPC แบบ allowlist
- **N8 — UI ตาม capability:** ฟีเจอร์ที่ agent หรือ protocol ไม่รองรับต้อง degrade อย่างเหมาะสม ไม่แสดงปุ่มที่ทำงานไม่ได้

## 4. การเชื่อมต่อ DeepSeek Harness ผ่าน ACP

### 4.1 Detection

ลำดับการตรวจหา:

1. หา `dsh` จาก `PATH`
2. ตรวจ path ติดตั้งเริ่มต้นของผู้ใช้: `%LOCALAPPDATA%\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd`
3. ให้ตั้ง command หรือ path เองได้ใน Settings

แสดงชื่อ agent, version และสถานะ (พร้อมใช้ / ไม่พบ / launch ไม่สำเร็จ / ต้องจัดการบางอย่าง) พร้อมปุ่ม retry/restart ถ้าไม่มีโปรแกรมหรือยังไม่ได้ authentication ต้องแสดงข้อความที่บอกขั้นตอนถัดไปได้

### 4.2 Launch และ transport

- เริ่ม agent ที่ติดตั้งไว้เป็น child process ด้วย `dsh --profile acp` (หรือ `dsh.cmd` ที่ตรวจพบบน Windows)
- ใช้ project root เป็น working directory ของ process
- สื่อสารด้วย JSON-RPC ผ่าน stdio; เก็บ stderr ไว้ทำ log
- ACP stdio ไม่ต้องเปิด network port ใน v1
- ค่าเริ่มต้นใช้ 1 process ต่อ 1 chat session ที่เปิดอยู่; เมื่อปิดแชทหรือปิดแอปให้หยุด process อย่างเรียบร้อย
- มอง DeepSeek Harness เป็น external dependency และบันทึกช่วง version ที่ทดสอบแล้ว

### 4.3 Sessions, permissions และ capabilities

- แต่ละ chat session แมปกับ ACP session ที่ผูกกับโฟลเดอร์โปรเจ็คที่เลือก
- เก็บ transcript ไว้ในเครื่องเพื่อแสดง UI; รองรับ resume/load เฉพาะเมื่อ agent รองรับ
- ใน spike P0 บันทึกว่า agent ต้องใช้ ACP client capabilities อะไร (เช่น filesystem หรือ terminal) และ agent โฆษณา capability อะไร
- implement เฉพาะ client capability ที่โฆษณาและจำเป็น พร้อมจัดการผลข้างเคียงให้ผู้ใช้เห็น
- Permission prompt แสดง action ที่ขอ, command หรือ tool, arguments, working directory และ scope เท่าที่มี
- ตัวเลือกเริ่มต้น: allow once, allow for session, reject; ค่าเริ่มต้นคือถามทุกครั้ง การ reject ต้องป้องกันการทำงานจริง
- Authentication เป็นของ agent; ถ้า session ยังไม่ผ่าน auth ให้แสดง error และขั้นตอนถัดไปจาก agent โดยไม่ไปอ่าน credential ของ agent

### 4.4 Project guidance

Guidance อธิบาย workflow ที่ต้องการสำหรับ Roblox:

- ไฟล์ในโปรเจ็คคือ source of truth
- Sync เข้า Studio ผ่าน Rojo
- ใช้ Studio MCP เพื่อ inspect, playtest และจัดการ asset ไม่ใช่ที่เก็บโค้ดหลัก

วิธีที่เสนอ: ไฟล์ instructions ของโปรเจ็คที่ scaffold สร้างให้และผู้ใช้แก้ไขได้ ต้องยืนยันชื่อไฟล์และกลไกที่ DeepSeek Harness อ่านอัตโนมัติใน P0 ถ้าจำเป็นสามารถส่งข้อความเดียวกันเป็น context เริ่มต้นที่มองเห็นได้ในแชท ไม่ใช้ hidden system prompt

## 5. Chat feature backlog

### Must — P1

- Timeline ของแชทแสดงเป็น parts: text, tool call, permission, error, status; ส่วน thinking, plan และ file change จะเพิ่มเมื่อทำส่วนนั้น
- Streaming response, Markdown, code block และ syntax highlighting
- Tool-call card แสดงชื่อ, สถานะ (running / succeeded / failed / canceled) และเปิดดู input/output ได้
- Permission prompt พร้อม scope และตัวเลือก allow once / allow for session / reject
- ปุ่ม stop/cancel ระหว่าง agent ทำงาน
- สถานะการเชื่อมต่อและ process: กำลังเชื่อมต่อ, พร้อม, crash, ไม่พบ agent, หรือมีปัญหา authentication
- New chat, chat list และ transcript ที่เก็บในเครื่อง
- Copy code, retry message, edit และ resend
- แสดงชื่อโปรเจ็คและ working directory ที่มองเห็นได้

### Must — P2

- File-change card สำหรับไฟล์ที่เปลี่ยนใน agent turn
- Diff preview และ accept/revert ต่อไฟล์หรือทั้ง turn

### Should — หลัง core loop

- Plan/checklist update เมื่อ agent ส่ง
- Collapsible reasoning/thinking เมื่อมีข้อมูล
- Streaming terminal output card
- `@file` mention, แนบไฟล์ และแนบรูป เมื่อ agent และ ACP รองรับ
- Desktop notification เมื่อต้องขอ permission หรือทำงานเสร็จ
- Message queue ระหว่าง agent ทำงาน พร้อม interrupt
- ค้นหา, rename, pin และ delete chat
- Permission audit/history
- หลาย chat tab และสลับ agent ต่อ session
- Token/context usage เมื่อ agent รายงาน
- Export บทสนทนา
- Keyboard shortcuts และ auto-scroll toggle
- Inline diff preview
- ปุ่ม restart/reconnect agent

### Later / ขึ้นกับ capability

- Remote ACP agent, shared session และ multi-agent comparison
- แชทลอยตัวนอกโปรเจ็ค
- Voice input และ input mode อื่นๆ

## 6. Architecture และเจ้าของข้อมูล

### 6.1 Process boundaries

```text
Placewright (Electron)
├─ Renderer (React + Monaco)
│   └─ typed IPC ผ่าน preload (context isolation, sandbox, allowlist)
└─ Main process
    ├─ ProjectService / ProjectRegistry / SettingsService
    ├─ AgentProviderRegistry (ตรวจหา DeepSeek Harness)
    ├─ AcpClient / SessionManager ──stdio JSON-RPC──▶ DeepSeek Harness ที่ติดตั้งไว้
    ├─ ProcessSupervisor
    ├─ ChangesService (baseline, diff, accept/revert)
    ├─ ScaffoldService / ToolchainService
    ├─ GitService / GitHubService
    └─ StudioService (Rojo + Studio MCP adapter)
```

### 6.2 เจ้าของข้อมูล

| ข้อมูล | ที่เก็บ | หมายเหตุ |
|---|---|---|
| ไฟล์โปรเจ็ค | โฟลเดอร์โปรเจ็ค | Source of truth |
| Git history และ remote | `.git` ของโปรเจ็ค | จัดการผ่าน Git |
| Scaffold manifest | `.rbxsetup.json` ในโปรเจ็ค | Schema มี version; บันทึก template และ tool ที่เลือก |
| Project registry, settings, chat session, transcript, permission audit | SQLite ใน app data | ไม่เก็บ source code, model key หรือ credential |
| Token ที่แอปจัดการเอง (เช่น GitHub ในอนาคต) | Windows Credential Manager | ห้ามอยู่ใน SQLite หรือ log |
| Credential ของ agent | ที่เก็บของ agent เอง | Placewright ไม่อ่านหรือ copy |
| Log | log ใน app data | Redact secret/token และ rotate |

### 6.3 Data model ระดับวางแผน

- `Project`: id, name, path, เวลาสร้าง/เปิดล่าสุด, remote metadata (ถ้ามี)
- `ChatSession`: id, projectId (optional), agentId, title, timestamps, agent session id (ถ้ามี), status
- `TimelinePart`: sessionId, ลำดับ, kind (`text`, `thinking`, `tool_call`, `permission`, `file_change`, `plan`, `error`), payload, timestamps
- `PermissionAudit`: sessionId, สรุป action, การตัดสินใจ, scope, timestamp
- `Setting`: key และ value

Schema จริงจะสรุปใน P0 พร้อม migration ตั้งแต่ออกแบบแรก

## 7. Safety และ security invariants

- Renderer ของ Electron ใช้ context isolation, sandbox, ไม่มี Node integration, CSP เข้ม และ preload API แบบ typed allowlist
- การ launch agent ใช้คำสั่งและ argument array ที่ตรวจสอบแล้ว; ห้าม interpolate input ผู้ใช้เข้า shell string ตรงๆ
- งานไฟล์ที่แอปเปิดให้ทำต้องอยู่ใน project root ที่ลงทะเบียนไว้
- การกระทำที่มีผลข้างเคียงต้องมี permission prompt; การ reject ต้องป้องกันการทำงานเสมอ
- ติดตาม child process ทุกตัว และหยุด agent/Rojo เมื่อปิดแอป
- ห้าม destructive operation (`reset --hard`, ลบ untracked ไฟล์, เขียนทับไฟล์โปรเจ็คเดิม) โดยไม่มีการยืนยันชัดเจน
- ไม่ commit อัตโนมัติหลัง agent แก้ไฟล์
- ไม่อัดหรือแจกจ่าย DeepSeek Harness หรือเครื่องมือ third-party อื่นโดยไม่ตัดสินใจเรื่อง license
- MVP ไม่มี telemetry เว้นแต่จะเพิ่มและระบุอย่างชัดเจน

## 8. Roadmap และเกณฑ์ผ่าน

### P0 — Foundation และ feasibility spikes

Scope:

- Electron shell, secure preload IPC, SQLite bootstrap + migration และ app settings
- Project registry และ UI รายการโปรเจ็ค: เพิ่ม/เปิดโฟลเดอร์ในเครื่อง
- Process supervisor และ structured logging
- ACP spike กับ DeepSeek Harness ที่ติดตั้งไว้: launch, initialize, สร้าง session ด้วย project cwd, streaming prompt, tool call, permission request, cancel และ clean exit
- Studio/Rojo spike: ยืนยัน flow การ sync ของ Rojo, transport ของ Studio MCP และ tool ที่มีสำหรับ playtest, console และ screenshot

เกณฑ์ผ่าน:

- แอปเปิดบน Windows 10/11, เพิ่ม/เปิดโปรเจ็คในเครื่อง และรายการโปรเจ็คยังอยู่หลัง restart
- ACP spike ทำงานครบ launch → session → prompt → permission → cancel → exit กับ DeepSeek Harness; บันทึก client capabilities และความสามารถ resume ที่ต้องใช้
- Studio/Rojo spike บันทึกแนวทางที่ใช้งานได้จริงหรือ fallback ที่ชัดเจน
- Architecture และ adapter contract ถูกอัปเดตตามผล spike

### P1 — ACP chat core

Scope: detection ของ agent, settings override, session process lifecycle, UI แชท, streaming, tool-call card, permission prompt, cancel, status/error และ transcript ในเครื่อง

เกณฑ์ผ่าน:

- ตรวจพบ DeepSeek Harness อัตโนมัติจาก PATH หรือ default path และ manual override ใช้งานได้
- เปิดโปรเจ็ค เริ่มแชท และคุยกับ agent ในโฟลเดอร์โปรเจ็คได้
- Streaming, tool call, permission prompt และ cancel ทำงานครบ
- การ reject permission ป้องกันการทำงาน และการ allow ทำให้ทำงานต่อได้
- ปิดแชทหรือปิดแอปแล้วไม่มี agent process ค้าง
- กรณีไม่พบ agent หรือ authentication ล้มเหลว แสดงข้อความที่บอกทางแก้ได้
- Placewright ไม่เก็บ API key ของโมเดลหรือ credential

### P2 — Change safety

Scope: เก็บ baseline ของ agent turn, รายการไฟล์ที่เปลี่ยน, diff preview, accept/revert ต่อไฟล์และทั้ง turn, จัดการไฟล์ใหม่ที่ยัง untracked และไฟล์ที่ผู้ใช้แก้ไว้ก่อนแล้ว

เกณฑ์ผ่าน:

- หลัง agent turn UI แสดงไฟล์ที่เปลี่ยนใน turn และ diff ได้
- การ revert ไฟล์คืนเนื้อหาก่อน turn; ไฟล์ใหม่ที่สร้างใน turn ลบได้หลังยืนยัน
- การเปลี่ยนแปลงเดิมของผู้ใช้ก่อน turn ยังอยู่ ไม่ถูกเขียนทับเงียบๆ
- Accept เก็บการเปลี่ยนแปลงโดยไม่ commit
- ไม่มี operation ใดใช้ reset แบบทำลายงานเดิมของผู้ใช้

### P3 — Scaffold และ toolchain

Scope: wizard, เทมเพลต Luau, `.rbxsetup.json` schema v1, preflight toolchain, Rokit pin, Rojo + Wally, Selene / StyLua / Lune แบบเลือกได้, `git init` ในเครื่อง และจัดการโฟลเดอร์ที่มีไฟล์อยู่แล้วอย่างปลอดภัย

เกณฑ์ผ่าน:

- สร้างโปรเจ็คจากโฟลเดอร์ว่างได้ scaffold ที่ใช้งานได้ และ `rojo build` ผ่านด้วย toolchain ที่ pin ไว้
- เครื่องมือที่ขาดแสดงวิธีแก้ที่ชัดเจน
- Manifest บันทึก template และ tool ที่เลือกพร้อม schema version และอ่านกลับได้
- การรัน scaffold ซ้ำไม่เขียนทับงานเดิมเงียบๆ
- Path ที่มีช่องว่างและอักษรไทย/Unicode ใช้งานได้
- สร้าง Git repository ในเครื่องได้เมื่อผู้ใช้เลือก

### P4 — File explorer, Monaco editor และ full review

Scope: file tree, เปิด/แก้/บันทึกใน Monaco, side-by-side diff และ accept/revert จากหน้ารีวิว

เกณฑ์ผ่าน: เปิด แก้ และบันทึกไฟล์ได้; รีวิวการเปลี่ยนแปลงของ agent แบบ side-by-side และ accept/revert ได้

### P5 — Git และ GitHub

Scope: staging, commit, history, commit graph, branch, remote และ GitHub workflow หลังตัดสินใจ auth/scope

เกณฑ์ผ่าน: ผู้ใช้ stage และ commit, ดู history/graph, จัดการ branch และทำ GitHub flow ตามขอบเขตที่ตกลงได้; error/conflict แสดงชัดเจน และ destructive operation ต้องยืนยัน

### P6 — Studio cockpit

Scope: เริ่ม/หยุดและดูสถานะ Rojo server, สถานะ Studio MCP connection, ปุ่ม playtest, console stream และ screenshot

เกณฑ์ผ่าน: เริ่ม/หยุด Rojo และ playtest จากในแอปได้; console แสดงผล; ดู screenshot ได้; เมื่อไม่มี Studio, ปิด Studio หรือ version ไม่รองรับ cockpit ต้องแสดงสถานะตามจริง ไม่ขึ้นว่าพร้อมทั้งที่ใช้ไม่ได้

## 9. Out of scope ของ MVP

- การรันหรือ bundle โมเดล; การจัดการ API key ของ model provider
- Agent runtime ของตัวเองหรือ multi-agent orchestration
- Remote/network ACP agent
- Commit อัตโนมัติหรือแก้ไฟล์แบบซ่อนเร้น
- GitHub auth, clone, push และ pull (P5)
- Studio cockpit เต็มรูปแบบ (P6; minimal playtest/console อาจย้ายขึ้นมาก่อนหากจำเป็น)
- macOS และ Linux
- Team collaboration, cloud sync และ telemetry
- การ bundle third-party tool หรือ DeepSeek Harness

## 10. ความเสี่ยงและแนวทางลด

| ความเสี่ยง | แนวทางลด |
|---|---|
| Studio MCP transport หรือ tool ไม่รองรับฟีเจอร์ cockpit ที่คาด | ทำ Studio/Rojo spike ใน P0; คั่นขอบเขตด้วย adapter; บันทึก fallback ตั้งแต่ต้น |
| ACP behavior หรือ capability ของ DeepSeek Harness เปลี่ยน | Pin/test กับ version ที่รู้จัก; ตรวจ capability ตอนเริ่ม session; แสดง error ชัดเจน |
| Agent ต้องใช้ client capability ที่ยังไม่ได้ทำ | บันทึก capability matrix ใน P0; ทำเฉพาะที่จำเป็น; fail อย่างเหมาะสม |
| Agent แก้หรือลบไฟล์ unexpectedly | Baseline/diff/revert ใน P2; permission prompt; ไม่ auto-commit |
| Process ค้างหรือรั่ว | Process supervisor; cancel/kill; cleanup ตอนปิด; integration test |
| ปัญหา Windows path และการ launch `.cmd` | ทดสอบช่องว่าง/Unicode; ตรวจ command ก่อน launch; manual override |
| Scope บวมจากฟีเจอร์แชท | ทำตาม Must/Should/Later; ฟีเจอร์เฉพาะ ACP ต้องรอ agent รองรับ |
| Schema `.rbxsetup.json` เปลี่ยน | ใส่ version ใน manifest และทำ migration ตั้งแต่รุ่นแรก |
| GitHub auth ซับซ้อน | ตัดสินใจ auth/scope ก่อน P5; แยก GitHub integration ออกจาก Git ในเครื่อง |
| ข้อกังวลเรื่อง license/การแจกจ่าย | ไม่ bundle DeepSeek Harness หรือ tool; ตรวจหาโปรแกรมที่ติดตั้งไว้เท่านั้น |

## 11. ข้อที่ยังต้องตัดสินใจ

| เรื่อง | ต้องตัดสินใจก่อน | ค่าเริ่มต้นตอนนี้ |
|---|---|---|
| ชื่อไฟล์/กลไก project instructions ของ DeepSeek Harness | P0 | ไฟล์โปรเจ็คที่แก้ไขได้; ยืนยันใน spike; fallback เป็นข้อความ context เริ่มต้นที่มองเห็น |
| ACP client capabilities ที่ DeepSeek Harness ต้องใช้จริง | P0 | ทำเฉพาะที่โฆษณา/จำเป็น |
| Transport ของ Studio MCP และ tool playtest/console/screenshot ที่มี | P0 | Adapter พร้อม fallback ที่บันทึกไว้ |
| ขอบเขต GitHub และวิธี auth (OAuth device flow, PAT หรือใช้ CLI); clone/create/push/pull | ก่อน P5 | ตัดสินใจสำหรับ P5: ใช้ GitHub CLI (`gh`) ที่ติดตั้งไว้ ไม่เก็บ token; implement publish/PR/push/fetch/pull ff/open link, in-app clone ยังเลื่อนออกไป — ดู [P5-GIT.th.md](./P5-GIT.th.md) |
| โครงสร้าง template และนโยบายติดตั้ง tool | ก่อน P3 | Preflight + guided installation; ไม่แก้ระบบแบบเงียบๆ |
| รูปแบบไฟล์ guidance สำหรับ agent ในอนาคต | ก่อน P3 | ไฟล์โปรเจ็คเดียวที่แก้ไขได้ และตรวจตาม agent |
| แชทลอยตัวนอกโปรเจ็ค | หลัง MVP | session มี projectId optional; UI เริ่มต้นผูกกับโปรเจ็ค |
| นโยบายเก็บ/export transcript | P1 | Transcript ใน SQLite; export เพิ่มภายหลัง |
| การใช้ process agent ร่วมกันหลายแชท | หลัง P1 | 1 process ต่อ 1 active chat |
| Packaging, installer, code signing, auto-update | ก่อน public beta | เลื่อนก่อน |
| สรุปฟีเจอร์ P1 จาก backlog | P1 | รายการ Must ในหัวข้อ 5 |

## 12. ขั้นตอนถัดไปทันที

ตรวจและปรับเอกสารนี้ให้ตรงก่อน แล้วเริ่ม P0 ด้วย DeepSeek Harness ACP spike และ Studio/Rojo feasibility spike ก่อนสร้าง UI ส่วนอื่นนอกเหนือจาก shell และ project registry
