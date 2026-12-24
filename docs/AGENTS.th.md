# Placewright — AI Agent ที่ติดตั้งไว้ (DeepSeek Harness & omp)

**ไทย** · [English](./AGENTS.md)

เอกสารที่เกี่ยวข้อง: [README](../README.th.md) · [แผนงาน](./PLAN.th.md) · [P1 chat core](./P1-CHAT.th.md)

## สรุป

Placewright รองรับ **ACP agent สองตัวให้เลือก** แทนที่จะผูกกับ DeepSeek Harness ตัวเดียว:

| Agent | Provider id | คำสั่ง launch | การตรวจหา | ACP authentication |
|---|---|---|---|---|
| DeepSeek Harness | `deepseek-harness` | `dsh --profile acp` (`dsh.cmd` บน Windows) | `PATH`, default per-user install path, manual override | ไม่มี auto-auth method ที่โฆษณา |
| omp (Oh My Pi) | `omp` | `omp acp` | `PATH`, `%LOCALAPPDATA%\omp\omp.exe`, manual override | เรียก ACP `authenticate` method id `agent` อัตโนมัติเมื่อ agent มีให้ (ใช้ credential เดิมใต้ `~/.omp`) |

Placewright ยังไม่รันโมเดลเอง ไม่เก็บ API key ของ provider และไม่รับ credential ของ agent การเลือก agent เป็นการเลือกว่าแชทใหม่จะรันผ่าน agent ที่ติดตั้งตัวไหน

## สิ่งที่ implement

- **Shared contracts** (`src/shared/contracts.ts`):
  - `AGENT_IDS` มี `deepseek-harness` และ `omp`, พร้อม `AGENT_PROVIDER_INFO`, `isAgentId()`, `agentDisplayName()`
  - `Settings` เก็บ `activeAgentId`, `agentOverridePaths` แยกต่อ agent และ `activeProjectId`
  - API ใหม่: `agent.list()`, `agent.probe(agentId, projectId?)`, `settings.setAgentOverride(agentId, path)`, `settings.setActiveAgent(agentId)`
- **OmpDetector** (`src/main/agents/ompDetector.ts`):
  - ตรวจ `omp` จาก `PATH` (Windows: `omp.exe`, `omp.cmd`, `omp.bat`, `omp`) และ default `%LOCALAPPDATA%\omp\omp.exe`
  - รับ override เป็นไฟล์ launcher หรือโฟลเดอร์ติดตั้ง และขยาย `%LOCALAPPDATA%`
  - รัน `omp --version` แล้ว normalize `omp/19.8.12` เป็น `19.8.12`
- **AgentService registry** (`src/main/agents/agentService.ts`):
  - provider เก็บชื่อ, คำอธิบาย, launch args และ auto-auth method id:
    - DeepSeek Harness: `['--profile', 'acp']`, ไม่มี auto-auth
    - omp: `['acp']`, auto-auth method id `agent`
  - `detectAll(overrides)` คืน detection ของทั้งสอง provider ตามลำดับ (DeepSeek Harness, omp)
  - `pickAutoAuthenticateMethod()` คืน method เฉพาะเมื่อ provider ต้องการและ agent โฆษณา method นั้นตอน `initialize`
- **AcpClient** (`src/main/acp/acpClient.ts`):
  - ตั้ง launch args ได้ (`args`; ค่าเริ่มต้นยังเป็น `['--profile', 'acp']` เพื่อความเข้ากันได้)
  - เพิ่ม `authenticate(methodId)` ส่ง ACP `authenticate` พร้อม timeout
  - probe (`probeAcp.ts`) รับ `args` และ `autoAuthenticateMethodId`, ทำ optional auth ระหว่าง initialize กับ `session/new` และไม่ส่ง prompt
- **ChatService** (`src/main/chat/chatService.ts`):
  - แชทใหม่ใช้ `settings.getActiveAgentId()` และบันทึก `agentId` ไว้กับ session; แชทเดิมยังใช้ agent เดิม
  - flow: ตรวจ agent ของ session ด้วย override ของ agent นั้น → launch ด้วย args ของ provider → initialize → auto-authenticate เฉพาะเมื่อ provider ขอและ agent มี method → `session/new`
  - error hint ระบุชื่อ agent ของ session จริง (เช่น `omp rejected its model credentials...`)
  - `ChatServiceDeps` รับ `AgentService` แทน detector ของ DeepSeek Harness ตัวเดียว
- **SettingsService** (`src/main/settings/settingsService.ts`):
  - เก็บ `agent.activeId` และ override แยกคีย์ `agent.overridePath.<agentId>`
  - fallback คีย์เดิม `agent.overridePath` ให้ DeepSeek Harness และลบคีย์เดิมเมื่อ override ถูกอัปเดต/ล้าง
  - active agent เริ่มต้นเป็น DeepSeek Harness; การเลือก omp ถูกบันทึกข้าม restart
- **IPC / preload / main**: `agent:list`, `agent:probe(agentId, projectId?)`, `settings:set-agent-override(agentId, path)`, `settings:set-active-agent(agentId)`; main สร้าง `AgentService` และส่งเข้า IPC กับ ChatService
- **UI**:
  - หน้า **Agent & Settings** มี **AI agents** chooser (radio cards) แสดงทั้งสอง agent, สถานะ, version, launcher path และป้าย "Active for new chats"
  - การ์ด active agent ด้านล่างยังมี input custom launcher path และปุ่ม ACP probe; เมื่อเลือกอีก agent รายละเอียดกับช่อง override จะเปลี่ยนตาม
  - header หน้า **Chat** มี selector **Agent for new chats** แสดงทั้งสอง agent (ต่อ `(not ready)` ถ้าไม่พร้อม) เปลี่ยนได้โดยไม่ต้องออกจาก Chat; แชทเดิมยังใช้ agent เดิม
  - label ของ session/ข้อความ/welcome/aria-label ของ composer/placeholder/error hint ใช้ชื่อ agent ของ session (`DeepSeek Harness` หรือ `omp`) ไม่ hardcode; sidebar แสดง active agent
  - selector เดิมของ E2E ยังใช้ได้: DeepSeek Harness ยังเป็น active agent เริ่มต้น, label ช่อง override ยังเป็น `Custom launcher path (optional)` และปุ่ม probe ยังเป็น `Test ACP connection`

## ผลตรวจ omp จริงบนเครื่องนี้

omp ที่ติดตั้ง: `C:\Users\<user>\AppData\Local\omp\omp.exe`, version `omp/19.8.12`

`npm run spike:omp` (script ใหม่ `scripts/omp-acp-spike.mjs`) ตรวจแล้วว่า:

- Protocol: ACP v1
- `agentInfo`: `{ "name": "omp", "title": "omp", "version": "19.8.12" }`
- `authMethods`: `[{ "id": "agent", "name": "Use existing local credentials", ... }]`; `authenticate` method `agent` สำเร็จ (`{}`)
- Capabilities: `loadSession: true`, MCP `http`/`sse`, prompt `image` + `embeddedContext`, session `list` / `fork` / `resume` / `close`
- `session/new` คืน config option ids `mode`, `model`, `thinking` และโหมด `default` / `plan`
- prompt จริง (`Reply with exactly OK and nothing else. Do not use tools.`) จบด้วย `stopReason: "end_turn"` และข้อความ `OK`; update kinds: `available_commands_update`, `session_info_update`, `agent_message_chunk`, `usage_update`; permission requests = 0

สถานะ DeepSeek Harness จริงยังเหมือนเดิม: handshake/session ผ่าน แต่ prompt จริงยังล้มเหลวใน agent ด้วย HTTP 401 จากคีย์ `deepseek-official` ที่ตั้งไว้ ดังนั้น omp จึงเป็นตัวเลือกที่ใช้งานได้ระหว่างรอแก้ config/auth ของ DeepSeek Harness นอก Placewright

## Tests

- `npm run typecheck` — ผ่าน
- `npm test` — **81 unit tests ใน 11 ไฟล์** รวมถึง:
  - `ompDetector.test.ts` (6): not found, PATH, default `%LOCALAPPDATA%\omp`, override folder/file, env expansion, invalid/version probe พัง
  - `agentService.test.ts` (3): provider metadata (`--profile acp` vs `acp`, auth method ids), override detection แยก provider, auto-auth selection เฉพาะเมื่อมีให้
  - `acpClient.test.ts` (+2): custom args + ACP auth ก่อน session; probe auto-auth ตามที่ขอ
  - `chatService.test.ts` (+1): แชทใหม่ผูกกับ `omp`, mock omp บังคับ authenticate ก่อน `session/new`, สำเร็จ, และการเปลี่ยน active agent ทีหลังไม่เปลี่ยน agent ของแชทเดิม
  - `settingsService.test.ts`: override แยก agent, ตรวจ/บันทึก active agent, fallback/migration คีย์ DSH เดิม
- `npm run build` — ผ่าน
- `npm run test:e2e` — **6 Electron tests** รวมอันใหม่:
  - เลือก omp ใน Agent & Settings, บันทึก custom launcher, รัน ACP probe (mock omp บังคับ auth method `agent`), เปิด Chat, ตรวจ selector `omp`, สร้างแชท, ส่งข้อความ, อนุมัติ permission, ได้ `Allowed!`, sidebar แสดง omp, relaunch แล้ว active agent และ transcript ยังเป็น omp
  - E2E เดิม 5 ตัวยังผ่าน
- `npm run spike:omp` — real omp handshake/auth/session ผ่าน (และ prompt จริงตรวจด้วย flow เดียวกันแล้ว)

## ข้อจำกัด / ขั้นถัดไป

- ยังไม่มี UI เลือก model/config ของแต่ละ agent; แชทใช้ default ของ agent (omp ใช้ config ใน `~/.omp`)
- ยังไม่ wire ACP session resume/load ข้าม restart; transcript ยังเป็น history-only หลัง relaunch แต่ active agent และ agent ของแต่ละ session ถูกบันทึกไว้
- ACP fs/terminal client capabilities ยังเป็น `{}` จนกว่าจะมี agent flow จริงที่ต้องใช้
- P0–P6 implement ครบแล้ว รวมถึง P4 file explorer/Monaco editor, P5 Git UI และ P6 Studio cockpit พร้อม security/stability/performance hardening (repo hygiene, ESLint/Prettier, Electron packaging/CI, async `ProcessSupervisor` shutdown, screenshot validation/save และ console-clear baseline)
