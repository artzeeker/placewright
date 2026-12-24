# Placewright — P6 Studio Cockpit

**ไทย** · [English](./P6-STUDIO.md)

เอกสารที่เกี่ยวข้อง: [README](../README.th.md) · [แผนงาน](./PLAN.th.md) · [P0 Studio spike](./P0-SPIKES.th.md) · [P3 scaffold](./P3-SCAFFOLD.th.md)

## สรุป

P6 เพิ่มหน้า **Studio** (Studio cockpit) รวม loop ของ Roblox ไว้ในที่เดียว:

- **Rojo server**: start/stop/ดูสถานะ `rojo serve` จริงของโปรเจ็คที่ active; port/URL/PID/version/output; state unavailable/error ชัดเจนและ cleanup เมื่อปิดแอป
- **Studio MCP connection**: ค้นหา Roblox Studio/StudioMCP ที่ติดตั้ง, เปิด MCP stdio session ค้างไว้, ตรวจ required cockpit tools และรายงาน **unavailable / unsupported / error / connected** ตรงจริง
- **Studio instances + playtest**: แสดง Studio instance ที่ active ผ่าน MCP, เลือกได้เมื่อมีหลายตัว, แสดง Edit/Play และ start/stop playtest ด้วย `start_stop_play`
- **Console**: stream output จาก `get_console_output` ด้วย polling, Refresh, Clear view, error และเวลา
- **Screenshot**: capture viewport ของ Studio ด้วย `screen_capture`, แสดงภาพที่ได้พร้อม metadata
- **ห้าม false-ready**: Studio หาย, Studio ปิด/ไม่มี place, MCP หาย/พัง หรือ tools ไม่ครบ จะไม่แสดง Ready และปิด control พร้อมข้อความอธิบาย

## สิ่งที่ implement

### MCP stdio client

- **`src/main/studio/studioMcpClient.ts`** (`StudioMcpClient`):
  - spawn `StudioMCP.exe --stdio` (หรือ launcher สำหรับ test/override ด้วย argument array; รองรับ `.cmd` ผ่าน `buildCommandInvocation`), ดัก stdout/stderr, ลบ `ELECTRON_RUN_AS_NODE`
  - NDJSON JSON-RPC 2.0: `initialize` (`protocolVersion: 2025-06-18`, client info) → `notifications/initialized` → `tools/list`; จับ id, timeout ต่อ request, ตอบ `ping`, ปฏิเสธ request อื่นของ server และ reject call ที่ค้างเมื่อ process ออก
  - `callTool(name, arguments, timeout)` แปลง `isError` เป็น exception; `extractMcpText` รวม text/structured content
  - `close()` ปิด stdin และ kill process tree (`taskkill /T /F`); process ออกแล้ว reset state เพื่อ reconnect ครั้งถัดไป
- ตรวจ required cockpit tools ตอน connect:
  - `list_roblox_studios`
  - `get_studio_state`
  - `start_stop_play`
  - `get_console_output`
  - `screen_capture`

### Studio service

- **`src/main/studio/studioService.ts`** (`StudioService`):
  - **Discovery**: สแกน `%LOCALAPPDATA%\Roblox\Versions\version-*` หา `RobloxStudioBeta.exe` + `StudioMCP.exe` (เลือกที่มีทั้งคู่ก่อน, แล้ว Studio-only, MCP-only); บันทึก version dir, Studio exe, MCP exe, `mcp.bat` และ override
  - override สำหรับ dev/test (หรือการติดตั้งผิดปกติ): `PLACEWRIGHT_STUDIO_MCP_PATH`, `PLACEWRIGHT_STUDIO_VERSIONS_DIR`, `PLACEWRIGHT_ROJO_PATH`
  - **Studio MCP states**: `unavailable` (ไม่มี Studio/MCP หรือ override ผิด), `connected` (tools ครบ), `unsupported` (ขาด required tools), `error` (spawn/handshake/process ล้มเหลว)
  - **Instance parsing**: `list_roblox_studios` normalizes เป็น `{ id, name, mode, state, isPlaying, persistedToCloud, placeId, universeId, file }`; เรียก `get_studio_state` เพิ่มถึง 6 instance แล้วรวม mode/state/play (booleans, `mode` Play/Edit, state); ถ้า state lookup ตัวใดพังยังแสดง instance
  - **Closed-state message**: แยก Studio process ไม่ทำงาน (`Roblox Studio is closed…`), Studio ทำงานแต่ไม่มี active place, และไม่ทราบ process state; เมื่อมี Studio แล้ว message เคลียร์
  - **Playtest**: `setPlay(projectId, studioId, isStart)` เรียก `start_stop_play` `{studio_id, is_start}` แล้วคืน status ใหม่
  - **Console**: `getConsole` เรียก `get_console_output`; parse plain text, JSON array/object (`output`/`console`/`logs`/`lines`/`text`) และ normalize CRLF
  - **Screenshot**: `getScreenshot` เรียก `screen_capture` ด้วย `capture_id: PlacewrightCapture_<timestamp>`; ดึงภาพจาก MCP `image` content, `resource.blob`, data URL หรือ JSON base64; รับ PNG/JPEG/WebP/GIF; คืน `data:image/...;base64,...` (สูงสุด ~25M ตัวอักษร), dimensions ถ้ามี, เวลา และ note
  - **Rojo probe**:
    - หา `default.project.json` (หรือ `*.project.json` เดียวที่ root; ถ้ามีหลายไฟล์ไม่มี default → error ชัดเจน; ไม่มี → แนะนำ scaffold)
    - หา Rojo จาก `PLACEWRIGHT_ROJO_PATH`, PATH, `~/.rokit/bin` (Rokit shim ต้องมี project context)
    - รัน `rojo --version` โดย cwd เป็นโปรเจ็ค เพื่อให้ `rokit.toml` resolve toolchain ที่ pin; error พร้อม guidance
  - **Rojo lifecycle**:
    - Rojo server ใช้ได้ทีละตัว; หา port ว่างเริ่มที่ `34872` (ลอง 20 ports)
    - start `rojo serve <projectFile> --port <port> --color never` ผ่าน `ProcessSupervisor` โดย cwd เป็นโปรเจ็ค; เก็บ stdout/stderr (ลบ ANSI, 80 บรรทัดล่าสุด)
    - รอ TCP port ภายใน 10 วิ จึงเป็น `running`; exit เร็ว/timeout → `error` พร้อม output/message
    - process ออกเอง → `error` พร้อม exit code + output ล่าสุด; stop ที่ตั้งใจ kill tree ผ่าน `ProcessSupervisor` แล้วเป็น `stopped`
    - start โปรเจ็คที่สองขณะตัวแรกทำงานจะถูกปฏิเสธ; status ของโปรเจ็คอื่นรายงาน `projectId` ของ server ที่รันอยู่เพื่อให้ UI อธิบายได้ และ stop ได้
    - `shutdown()` หยุด Rojo และปิด MCP session; `before-quit` ของ main เรียกก่อน terminate child อื่น
  - **Studio process detection**: ใช้ `tasklist.exe` ของ Windows ตรวจ `RobloxStudioBeta.exe` (`null` ถ้าใช้ไม่ได้); ใช้เพียงปรับข้อความ closed ไม่ใช้ยืนยัน ready

### IPC, preload, main

- API/channel `studio`: `status(projectId, refresh?)`, `setPlay(projectId, studioId, isStart)`, `console(projectId, studioId)`, `screenshot(projectId, studioId)`, `rojoStart(projectId)`, `rojoStop(projectId)`.
- IPC ตรวจ project id / studio id / boolean `isStart`; main สร้าง `StudioService` ด้วย `ProcessSupervisor` ที่ใช้ร่วมกัน, app version, logger; runtime เรียก `StudioService.shutdown()` ตอนปิดแอป
- ไม่มี shell execution สำหรับ Studio/Rojo; ส่ง argument array ตรงผ่าน spawn/`buildCommandInvocation`; screenshot จำกัดเฉพาะ image MIME data URL และแสดงเป็น `<img>` (`img-src 'self' data:` ใน CSP)

### Studio cockpit UI

- **Sidebar**: เพิ่มหน้า **Studio** (หลัง Chat)
- **`StudioView.tsx`**:
  - state ไม่มีโปรเจ็ค, โฟลเดอร์หาย, โหลดครั้งแรก, error ครั้งแรก
  - header แสดงโปรเจ็ค + **Refresh cockpit**; poll status ทุก 2.5 วิ ขณะหน้า visible (ข้ามเมื่อ action กำลังทำงาน); manual refresh บังคับ probe Rojo ใหม่
  - **Rojo card**: state pill, version, project file, port, PID, URL, launcher, output tail, hint, warning เมื่อรันให้โปรเจ็คอื่น; ปุ่ม **Start Rojo** / **Stop Rojo** ตามสถานะ; แสดง error/unavailable ไม่แกล้ง running
  - **Roblox Studio card**: pill รวม (`Ready` / `Playing` / `Studio closed` / `No active place` / `Unavailable` / `Unsupported` / `MCP error`), state message จริง, รายละเอียด MCP (state, protocol, server/version, tool count, Studio process), path การติดตั้ง, selector เมื่อมีหลาย instance, ชื่อ/mode/state/file, pill Edit/Playing และ **Start Playtest** / **Stop Playtest** (ปิดจนกว่าจะ supported MCP + active studio; disabled ตาม play state)
  - **Console card**: poll ทุก 1.5 วิ ขณะมี active Studio; **Refresh**, **Clear** (เฉพาะ view), error banner, เวลา, `role=log` preformatted; หยุด poll และเคลียร์ view เมื่อ Studio ปิด
  - **Screenshot card**: **Capture screenshot** (ปิดจนพร้อม), frame แสดงภาพ (`alt="Studio screenshot"`), เวลา/dimensions/MIME/note หรือ placeholder
  - notice/error dismiss ได้; หลัง action refresh state; merge console รับได้ทั้ง cumulative/incremental
- **`App.tsx`/`Sidebar.tsx`**: route Studio; dirty guard ของ Code ยังทำงานเมื่อออกจาก Code ไป Studio
- **CSS**: dashboard 2 คอลัมน์ (Rojo/Studio แถวแรก, Console/Screenshot แถวสอง), status pills, MCP details, console terminal, screenshot frame, responsive 1 คอลัมน์

## การตรวจสอบ

```powershell
npm run typecheck   # ผ่าน
npm test            # 120 unit tests ใน 18 ไฟล์
npm run build       # ผ่าน
npm run test:e2e    # 13 Playwright Electron tests
```

### Unit coverage ใหม่ของ P6

- **`tests/unit/studioMcpClient.test.ts` (3)**:
  - handshake จริงกับ fixture MCP (`2025-06-18`, server info, 5 tools), เรียก tools (list studios, console, image content, play เปลี่ยน state), close สะอาด
  - closed Studio: `list_roblox_studios` คืน [], tool call คืน `isError`, unknown tool error
  - process ออกระหว่าง startup → `connect` reject และ client ไม่ alive
- **`tests/unit/studioService.test.ts` (7)**:
  1. ไม่มี Studio + override ผิด → `unavailable`, ไม่ false-ready, screenshot reject
  2. closed → open ด้วย fake MCP ตัวเดิม: connected/supported, closed message, tool error ขณะปิด; open instance details; console เปลี่ยน; PNG screenshot; play/stop เปลี่ยน state (ตรวจ state file); tool set ไม่ครบ → `unsupported`
  3. MCP crash → `error`, ไม่ false-ready, console reject
  4. Rojo fake lifecycle: stopped probe, start → running port/url/pid/output, HTTP fetch จริง, status ซ้ำ, ตรวจ server ของโปรเจ็คอื่นและปฏิเสธ start, stop → stopped, supervisor ว่าง
  5. ไม่มี project file, launcher/version พัง, server start fail → unavailable/error ตรงจริง ไม่มี process ค้าง
  6. **Rojo 7.7.1 จริงจาก cache** ใน temp project แบบ scaffold: `rojo serve` เริ่ม, fetch URL ได้, stop สะอาด (รันบนเครื่องนี้)
  7. **StudioMCP proxy จริง** เมื่อติดตั้ง Studio: connected, protocol `2025-06-18`, required tools ครบ, `supported: true`; เมื่อ Studio ปิดรายงาน studios [] และข้อความ closed (รันบนเครื่องนี้)

### Electron E2E ใหม่ (`tests/e2e/studio.spec.ts`, 1 test)

ใช้ fake `StudioMCP` และ fake `Rojo` ผ่าน environment override และ state file จำลอง Studio เปิด/ปิด/play:

- เริ่มต้น Studio ปิด: state message closed/no active, ไม่มี instance panel, Capture/Refresh Console ปิด, Rojo stopped
- Start Rojo → Running + URL + output; HTTP request จริงไป URL ที่ parse ได้คืน JSON ของ fake Rojo; Stop Rojo → Stopped และปุ่มปิด
- เปิด Studio ใน fixture + Refresh cockpit → Ready, แสดง instance, Play enabled/Stop disabled, console ได้ output ผ่าน polling
- Start Playtest → state file `playing: true`, UI Playing/Mode Play, Stop enabled; console line ใหม่ขึ้นผ่าน live polling; manual refresh ใช้ได้
- Capture screenshot → `data:image/png;base64,...` โหลดภาพจริง (`naturalWidth > 0`), แสดง metadata
- Stop Playtest → state file `playing: false`, UI Editing, Start enabled/Stop disabled
- ปิด Studio + Refresh → กลับสู่ closed state, controls ปิด, screenshot เคลียร์, console แสดง unavailable

Full regression: E2E 13 tests ผ่านทั้งหมด รวม P0–P5

### ตรวจสภาพแวดล้อมจริง

- Roblox Studio ติดตั้งที่ `%LOCALAPPDATA%\Roblox\Versions\version-f4c79f07a7ec40d0` มี `RobloxStudioBeta.exe` และ `StudioMCP.exe`; ระหว่างตรวจ Roblox Studio **ไม่ได้เปิดอยู่**
- `StudioMCP.exe --stdio` จริงผ่าน `StudioMcpClient` (unit test): handshake `protocolVersion: "2025-06-18"`, server `RobloxStudio 1.0.0`, required tools ครบ (`supported: true`), `list_roblox_studios` ว่าง; cockpit รายงาน Studio closed ตรงจริง; ตรวจ proxy จริงโดยตรงพบ 47 tools (รวม 5 cockpit tools)
- **Rojo 7.7.1 จริงจาก cache** ใน temp project ที่มี `rokit.toml`: `rojo serve` start บน port ว่าง, HTTP ตอบ, stop โดยไม่มี process ค้าง
- ไม่ได้ทดสอบ open-Studio จริง (`start_stop_play`, `get_console_output`, รูปแบบ `screen_capture` จริง) เพราะไม่มี place เปิดอยู่ใน session นี้; flow เหล่านี้ตรวจ end-to-end ด้วย MCP fixture ตาม protocol; parser ยืดหยุ่น (state/console/image หลายรูปแบบ) เหลือยืนยันกับ place จริง
- ตรวจภาพที่ 1320×900: closed cockpit (ข้อความชัด, controls ปิด, Rojo stopped) และ ready cockpit (Rojo running + URL/output, Studio playing + instance, console, screenshot) — layout/contrast/status ชัดเจน
- ไม่มี process ของ test ค้างหลัง cleanup (process `StudioMCP` เดิมที่มีอยู่ก่อนไม่ได้แตะ)

## ข้อจำกัดที่ตั้งใจ / เลื่อนออกไป

- Placewright ไม่เปิด Roblox Studio เองและไม่ติดตั้ง Rojo plugin; ผู้ใช้เปิด Studio/place และเชื่อม plugin เอง; Rojo serve ทำหน้าที่เสิร์ฟ project file
- live open-Studio playtest/console/screenshot ต้องยืนยัน response shape กับ place จริง; parser ป้องกันไว้หลายรูปแบบและ fixture ทำตาม MCP protocol/P0 schema
- Console เป็น **polling** (`get_console_output` ทุก 1.5 วิ) ไม่ใช่ push subscription; merge รองรับ cumulative/incremental; ปิด Studio แล้วเคลียร์ view
- Rojo ทำงานได้ทีละ server (หลายโปรเจ็คพร้อมกันไม่ได้จาก cockpit); status แจ้งชัดเมื่อรันให้โปรเจ็คอื่นและปฏิเสธการ start ตัวที่สอง
- Screenshot รองรับเฉพาะภาพ (PNG/JPEG/WebP/GIF) แสดงในแอป; ไม่มีปุ่ม save ลงดิสก์, video capture หรือประวัติภาพ; ถ้า Studio proxy คืนรูปแบบใหม่จะขึ้น error “no image data” ไม่หลอกว่าเป็นภาพ
- ไม่มี Studio tools อื่นนอกเหนือ cockpit (ไม่แก้ asset/script, execute Luau, input injection); ไม่รวม console/screenshot หลาย instance (ใช้ instance ที่เลือก; state lookup สูงสุด 6 ตัวแรก)
- environment override มีไว้สำหรับ test/การติดตั้งพิเศษ ไม่ใช่ setting ใน UI; error discovery/Rojo แสดง guidance
- แผน P0–P6 implement ครบแล้ว; งานที่เหลือคือยืนยันกับสภาพแวดล้อมจริง/hardening และฟีเจอร์นอกเหนือ MVP
