# Placewright — P0 Foundation และผล Feasibility Spikes

**ไทย** · [English](./P0-SPIKES.md)

เอกสารที่เกี่ยวข้อง: [README](../README.th.md) · [แผนงาน](./PLAN.th.md)

## สรุป

P0 foundation ถูก implement และทดสอบแล้ว ส่วน integration ภายนอกทั้งสองถูก probe บนเครื่อง Windows นี้ ผลที่พบและสิ่งที่ยังต้องยืนยันสรุปไว้ด้านล่าง

| เกณฑ์ผ่าน P0 | สถานะ | หลักฐาน |
|---|---|---|
| เปิดแอป ลงทะเบียน/เปิดโปรเจ็คในเครื่อง และรายการอยู่รอดหลัง restart | **ผ่าน** | Playwright Electron smoke test ลงทะเบียนโปรเจ็คชั่วคราวแล้ว relaunch แอป ยืนยันว่าโปรเจ็คและ active selection ยังอยู่ |
| ตรวจพบ DeepSeek Harness และทำ ACP launch → initialize → session/new → clean exit | **ผ่าน** | `scripts/acp-spike.mjs` และปุ่ม ACP probe ในแอปทำงานสำเร็จกับ DeepSeek Harness ที่ติดตั้ง |
| บันทึก ACP client capabilities และ resume ที่ต้องใช้ | **ผ่าน (เบื้องต้น)** | handshake ด้วย `clientCapabilities: {}` สำเร็จ; capabilities ของ agent บันทึกไว้ด้านล่าง; capability ที่ต้องใช้ตอน tool call ต้องตรวจซ้ำเมื่อ prompt ใช้งานได้จริงใน P1 |
| Prompt → permission → cancel กับ agent จริง | **บางส่วน / ติด masalah auth ของ agent** | ตรวจ mechanics ด้วย mock ACP agent ใน unit tests แล้ว; prompt จริงกับ DeepSeek Harness ล้มเหลวใน agent ด้วย HTTP 401 เพราะ API key ของ `deepseek-official` ที่ agent ตั้งไว้ถูกปฏิเสธ |
| บันทึกแนวทาง Studio/Rojo หรือ fallback | **บางส่วน** | `StudioMCP.exe --stdio` handshake, tool catalog และ `list_roblox_studios` ผ่าน; การเรียก playtest/console/screenshot จริงต้องเปิด Studio และ Rojo ต้องตรวจตอน scaffold P3 |

## สิ่งที่ implement แล้ว

- **Electron app shell** (`src/main/index.ts`): single-instance lock (ข้ามได้เฉพาะ test), `BrowserWindow` ปลอดภัยด้วย `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, จำกัด navigation/window-open, ปฏิเสธ permission ของ renderer และเพิ่ม CSP เข้มใน production ตอน build
- **SQLite persistence** (`src/main/database`): ใช้ `node:sqlite` (`DatabaseSync`) ที่มากับ Node พร้อม migration ผ่าน `PRAGMA user_version`; Electron 45.8.2 ใช้ Node 24.24.0 ที่มี `node:sqlite` จึงไม่ต้อง rebuild native module
- **Project registry** (`src/main/projects/projectService.ts`): เพิ่มโฟลเดอร์ในเครื่อง, validate และ canonicalize path, ตรวจ `.git`, จำสถานะเปิดล่าสุด, ลบออกจาก workspace โดยไม่ลบไฟล์ และทำเครื่องหมายเมื่อโฟลเดอร์หายไป; active project และเวลาเปิดล่าสุดถูกเก็บในฐานข้อมูล
- **Settings** (`src/main/settings/settingsService.ts`): เก็บ custom launcher path ของ DeepSeek Harness และ active project id
- **DeepSeek Harness detection** (`src/main/agents/deepseekHarnessDetector.ts`): หาใน `PATH` → default install path ของผู้ใช้ → manual override ทั้งไฟล์ launcher หรือโฟลเดอร์ติดตั้ง (รองรับการขยาย `%LOCALAPPDATA%`) และรัน `dsh --version` เพื่อยืนยันว่าใช้งานได้
- **Process supervisor** (`src/main/process/processSupervisor.ts`): ติดตาม child process, หยุด process tree บน Windows ด้วย `taskkill /PID <pid> /T /F` และ cleanup ตอนปิดแอป
- **ACP client** (`src/main/acp/acpClient.ts`): ใช้ official `@agentclientprotocol/sdk` 2.16.0 ผ่าน newline-delimited JSON-RPC stdio; เรียก launcher ด้วย `--profile acp`; สร้าง session ด้วย absolute cwd; ส่ง session update ต่อ; permission เริ่มต้นเป็น reject เมื่อไม่มี handler; รองรับ cancel และปิด process เรียบร้อย
- **ACP connection test** (`src/main/acp/probeAcp.ts`): ทำแค่ initialize + `session/new` (ไม่ส่ง prompt) รายงาน protocol version, agent info, capabilities และ config option names แล้วปิด process; UI ระบุชัดว่านี่คือการทดสอบ transport ไม่ใช่การทดสอบ model auth
- **IPC และ preload** (`src/main/ipc/registerIpc.ts`, `src/preload/index.ts`): typed channel, context isolation, ตรวจ input และตอบกลับเป็น `IpcResult<T>`
- **React renderer** (`src/renderer`): sidebar, หน้า Projects (empty state, project cards, active-project panel, add/open/reveal/remove), หน้า Agent & Settings (detection, launcher override, ACP test, application diagnostics), accessible labels และธีมเดสก์ท็อปโทนเข้ม
- **Structured logging** (`src/main/logging/logger.ts`): JSON lines ที่ `<userData>/logs/placewright.log`, rotate ตามขนาด และ redact key ที่ดูเหมือน token/secret รวมถึง bearer string
- **Spike scripts**: `scripts/acp-spike.mjs` และ `scripts/studio-spike.mjs`

## ผลตรวจ DeepSeek Harness ACP

สภาพแวดล้อมที่พบ:

- launcher ที่ติดตั้ง: `C:\Users\<user>\AppData\Local\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd`
- `dsh --version`: `0.3.0-rc.5`
- คำสั่ง ACP: `dsh --profile acp` (help ระบุว่า serve automation clients ผ่าน Agent Client Protocol stdio)
- วิธี launch บน Windows: `.cmd` ต้องเริ่มผ่าน `cmd.exe /d /s /c ""<path to dsh.cmd>" --profile acp"` พร้อม `windowsVerbatimArguments: true` ถ้าใช้ `spawn(dsh.cmd, ...)` หรือ `shell: true` ตรงๆ path จะถูกตัดที่ช่องว่างใน `DeepSeek Harness` และล้มเหลวด้วย `The network path was not found.` หรือหา command ไม่เจอ

ผล `initialize` (ส่ง `clientCapabilities: {}`):

```json
{
  "protocolVersion": 1,
  "agentInfo": { "name": "deepseek-harness-acp", "version": "0.0.1" },
  "authMethods": [],
  "agentCapabilities": {
    "mcpCapabilities": { "http": true },
    "promptCapabilities": { "image": false, "audio": false, "embeddedContext": false },
    "sessionCapabilities": { "close": {}, "list": {}, "resume": {} }
  }
}
```

`session/new` สำเร็จและคืน session id กับ config options:

- `model`: ค่าปัจจุบัน `["deepseek-official","deepseek-v4-flash"]`; ตัวเลือกมีกลุ่ม `deepseek-official`, `deepseek-account`, `opencode` และ `opencode-go`
- `reasoning_effort`: ตัวเลือก `off`, `low`, `high`, `max`

ผลการส่ง prompt:

- เมื่อส่ง prompt ด้วย config เริ่มต้นของ session ล้มเหลวภายใน DeepSeek Harness ด้วย ACP error: `Internal error: turn failed: Authentication Fails, Your api key: ****1598 is invalid` (HTTP 401) — API key ของ `deepseek-official` ที่ agent ตั้งไว้ถูกปฏิเสธ
- การส่ง `model` เป็น initial config option ใน `session/new` ไม่มีผลกับ agent นี้ (`currentValue` ยังเป็น `deepseek-official`) สอดคล้องกับที่ agent ไม่ได้โฆษณา `sessionCapabilities.options` จึงไม่ควรพึ่ง initial config options จนกว่าจะยืนยันได้
- มี provider `deepseek-account` ปรากฏในรายการโมเดล แต่ Placewright ไม่จัดการ credential และไม่ได้พยายามเลี่ยง authentication ของ agent
- **ไม่มี fs หรือ terminal client capabilities ถูกขอในช่วง initialize/session creation**; `clientCapabilities: {}` ถูกยอมรับ แต่ต้องตรวจอีกครั้งว่า prompt จริงจะเรียก ACP `fs/*` หรือ `terminal/*` หรือไม่เมื่อ agent มี model auth ที่ใช้งานได้

สิ่งที่ตรวจได้โดยไม่ต้องมี model credential จริง (unit tests กับ mock ACP agent):

- initialize + session/new + streaming `session/update`
- permission request และการเลือก option (allow)
- พฤติกรรม permission เมื่อไม่มี UI handler (รายงาน cancelled และ test agent ถือว่าถูกปฏิเสธ)
- cancel notification ที่ทำให้ prompt ทำงานค้างอยู่จบด้วย `stopReason: "cancelled"`
- cleanup process หลังปิด connection

## ผลตรวจ Roblox Studio MCP และ Rojo

Studio ที่พบ:

- content folder: `C:\Users\<user>\AppData\Local\Roblox\Versions\version-f4c79f07a7ec40d0`
- มี `RobloxStudioBeta.exe`, `StudioMCP.exe` และ `C:\Users\<user>\AppData\Local\Roblox\mcp.bat`
- ระหว่างตรวจ **ไม่ได้เปิด Studio อยู่**

ผล probe `StudioMCP.exe --stdio` (`scripts/studio-spike.mjs`):

- transport: stdio, newline-delimited JSON-RPC (MCP)
- `initialize` คืน `protocolVersion: "2025-06-18"`, `serverInfo: { "name": "RobloxStudio", "version": "1.0.0" }`, capability `tools`
- `tools/list` คืน **47 tools**
- มี tool สำคัญครบ:
  - `list_roblox_studios`
  - `get_studio_state`
  - `start_stop_play`
  - `get_console_output`
  - `screen_capture`
  - รวมถึง `capture_plugin_gui`, `video_capture`, `open_place`, `save_place`, `close_place`
- การเรียก `list_roblox_studios` ขณะไม่มี Studio เปิดอยู่คืน `{"studios":[]}` โดยไม่ error

สิ่งที่ยังต้องยืนยันกับ Studio:

- เปิด Studio พร้อม place แล้วรัน `npm run spike:studio` อีกครั้ง ยืนยันว่า `list_roblox_studios` มีรายการ
- ทดสอบ tool ที่ปลอดภัยเช่น `get_studio_state` ก่อน แล้วค่อย playtest/console/screenshot ใน P6; ยังไม่จำเป็นต้องมี fallback เพราะ transport stdio และ tool catalog ยืนยันแล้ว

ผลตรวจ Rojo:

- Rokit ติดตั้งอยู่ (`rokit 1.2.0`) และมี `rojo.exe` บน `PATH` ในฐานะ shim ของ Rokit แต่โฟลเดอร์นี้ยังไม่มี `rokit.toml` ที่ประกาศ `rojo` จึงทำให้ `rojo --version` รายงาน `Failed to find tool 'rojo' in any project manifest`
- แนวทางแก้ที่คาดไว้: scaffold ใน P3 จะสร้าง manifest (`rokit.toml` / toolchain config) พร้อม pin Rojo/Wally แล้วจึงตรวจ `rojo build` และ Rojo sync; เรื่องนี้ไม่บล็อก P0 ให้ถือเป็น prerequisite ของ P3

## Tests และ build

- `npm run typecheck` — ผ่าน (main, preload, renderer, tests)
- `npm test` — 31 unit tests ผ่านใน 6 ไฟล์:
  - SQLite migration และ persistence
  - project registry: validation, ordering, missing folders, non-destructive removal
  - settings persistence
  - DeepSeek Harness detection (PATH, default location, override file/folder, invalid path, version probe ล้มเหลว)
  - process supervisor lifecycle และ duplicate id
  - ACP client กับ mock agent: streaming, permission allow, default reject, cancel, probe, failure
- `npm run build` — ผ่าน; Electron main/preload/renderer ถูก build พร้อม CSP สำหรับ production
- `npm run test:e2e` — Playwright Electron smoke test ผ่าน: เปิด built app, ลงทะเบียนโปรเจ็คชั่วคราวผ่าน folder picker (stub dialog), ตรวจ UI Git/active project, รัน live ACP probe เมื่อ DeepSeek Harness พร้อม, relaunch แล้วตรวจ persistence
- `npm run spike:acp` — handshake + session/new ผ่านกับ DeepSeek Harness ที่ติดตั้ง
- `npm run spike:studio` — StudioMCP handshake/tool catalog/`list_roblox_studios` ผ่าน

## วิธีรันแอป

```powershell
npm install
npm run dev          # Electron + Vite dev server
npm run build        # typecheck + production bundles ใน out/
npm run start        # preview built app
npm test             # unit tests
npm run test:e2e     # build + Playwright Electron smoke test
npm run spike:acp    # DeepSeek Harness ACP spike (handshake + session/new)
npm run spike:studio # Studio MCP / Rojo environment check
```

ทดสอบ prompt จริงกับ spike (ใช้ quota ของ agent):

```powershell
node scripts/acp-spike.mjs --prompt "Reply with exactly OK and do not use tools." --permission reject --timeout 60000
```

## งานที่เหลือก่อนปิด P0 / เริ่ม P1

1. **DeepSeek Harness prompt จริง.** แก้หรือเลือก model authentication ของ agent เองนอก Placewright (แอปต้องไม่เก็บ API key ของโมเดล) แล้วทดสอบ prompt → tool call/permission → cancel ผ่าน ACP จริง; บันทึกว่าต้องใช้ file/terminal client capabilities หรือไม่ แล้ว implement เท่าที่จำเป็นใน P1
2. **Model/config options ใน P1.** ตัดสินใจว่าจะเลือกโมเดลผ่าน ACP อย่างไร ถ้า agent รองรับ (เช่น `session/set_config_option`) และไม่พึ่ง initial `configOptions` จนกว่าจะยืนยันกับ agent
3. **Studio ที่เปิด place อยู่.** รัน `scripts/studio-spike.mjs` ขณะเปิด Studio, ยืนยันว่ามี active studio และบันทึกขั้นตอน `studio_id` สำหรับ P6
4. **Rojo กับโปรเจ็คจริง.** ยืนยันตอน P3 scaffold: toolchain pin ผ่าน Rokit, `rojo build` และ Rojo serve/sync เข้า Studio
