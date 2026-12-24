# Placewright — P1 ACP Chat Core

**ไทย** · [English](./P1-CHAT.md)

เอกสารที่เกี่ยวข้อง: [README](../README.th.md) · [แผนงาน](./PLAN.th.md) · [ผล P0](./P0-SPIKES.th.md)

## สรุป

P1 ACP chat core ถูก implement และมี unit tests + Electron end-to-end tests รองรับแล้ว ตอนนี้เลือก agent ผ่านการตั้งค่า detect/override ของ DeepSeek Harness ที่มีอยู่ เปิด process ต่อ 1 แชท, stream ข้อความเข้า timeline, แสดง tool call, ขอ permission, ยกเลิก (cancel), ปิดแชท และเปิดดู transcript ที่เก็บในเครื่องได้

การทดสอบ UI แบบ end-to-end ใช้ mock ACP agent (`tests/fixtures/mock-acp-agent.mjs`) ผ่านช่อง custom launcher ส่วน DeepSeek Harness ตัวจริงยังผ่าน handshake/session ได้ แต่ prompt จริงยังติด HTTP 401 จาก API key `deepseek-official` ของ agent เหมือนที่บันทึกไว้ใน [P0-SPIKES.th.md](./P0-SPIKES.th.md)

## สิ่งที่ implement

- **SQLite migration v2** (`src/main/database/database.ts`): เพิ่มตาราง `chat_sessions` และ `timeline_parts` โดย session อ้างอิง project แบบ `ON DELETE CASCADE` และ part อ้างอิง session แบบ `ON DELETE CASCADE`
- **Chat repository** (`src/main/database/chatRepository.ts`): CRUD ของ session และ timeline part ที่เรียงตาม `seq` โดยเก็บ payload เป็น JSON
- **Chat service** (`src/main/chat/chatService.ts`): runtime หลักของแชท
  - สร้างแชทที่ผูกกับโฟลเดอร์โปรเจ็คที่มีอยู่
  - เริ่ม `AcpClient` 1 process ต่อ 1 แชทตอนส่งข้อความแรก (lazy connect) โดยใช้ agent launcher ที่ตรวจพบและใช้โฟลเดอร์โปรเจ็คเป็น `cwd`
  - initialize ACP, สร้าง ACP session หนึ่งรายการต่อแชท, เก็บ ACP session id ใน SQLite และใช้ process เดิมต่อในเทิร์นถัดไป
  - แปลง ACP update เป็น timeline part ที่เก็บลงฐานข้อมูล: user message, agent message, thinking, tool call, permission, error
  - รวม text chunk ที่ stream เข้ามาเป็น part เดียว พร้อม flush ลง SQLite แบบ throttle และส่ง event `part_delta` แบบเรียลไทม์
  - รอการตัดสินใจ permission จากผู้ใช้ก่อนตอบกลับ ACP
  - ส่ง cancel notification, ปิด pending permission เป็น cancelled และทำให้แชทใช้งานต่อได้หลังยกเลิก
  - เปลี่ยนกรณีไม่พบ agent, process ล้มเหลว, request error และปัญหา model authentication ให้เป็นข้อความที่บอกทางแก้ใน UI
  - ปิด agent process เมื่อ Close chat, ลบโปรเจ็ค หรือปิดแอป พร้อมเก็บหรือลบ transcript ตามการกระทำนั้น
- **AcpClient update** (`src/main/acp/acpClient.ts`):
  - ส่ง `AbortSignal` ของ request เข้า permission handler เพื่อให้ pending prompt ใน UI ถูก settle เมื่อ request ถูกยกเลิก
  - เพิ่ม callback `onClosed` สำหรับกรณี process/connection ปิดโดยไม่คาดคิด
  - การเรียก `close()` เองจะไม่ถูกรายงานว่า crash
- **IPC และ preload** (`src/main/ipc/registerIpc.ts`, `src/preload/index.ts`): channel แบบ typed สำหรับ list/create/load session, ส่งข้อความ, cancel, ตอบ permission, close/delete session และ event stream `chat:event` จาก main ไป renderer พร้อมตรวจ input ใน main process
- **Chat UI** (`src/renderer/src/components/ChatView.tsx`, `ChatTimeline.tsx`, `MarkdownMessage.tsx`):
  - เพิ่มเมนู **Chat** ใน sidebar และปุ่ม **Open chat** ใน project card ของโปรเจ็คที่ active
  - session list แยกตามโปรเจ็ค แสดงสถานะ จุดสี ชื่อ และเวลา update
  - timeline แสดง user bubble, ข้อความ agent แบบ Markdown (GFM + syntax highlight), reasoning แบบพับได้, tool call card ที่มีสถานะและเปิดดู input/output ได้, permission card แบบ inline และ error card พร้อม hint
  - composer ส่งด้วย Enter / ขึ้นบรรทัดใหม่ Shift+Enter, ปุ่ม Stop/Cancel ระหว่างทำงาน, ปิดการพิมพ์สำหรับแชท history-only หรือ disconnected, error banner ใกล้ composer และ auto-scroll ตาม streaming เว้นแต่ผู้ใช้เลื่อนขึ้นไปอ่านเอง
  - ปุ่มจัดการ session: **Close chat** (หยุด process แต่เก็บ transcript) และ **Delete** (ลบ session กับ transcript) ทั้งคู่ยืนยันก่อนทำงาน
  - หน้าเริ่มแชทใหม่มีคำแนะนำและสถานะ agent ว่าพร้อมหรือไม่
- **Shutdown wiring** (`src/main/index.ts`): เรียก `ChatService.shutdown()` ก่อน fallback ของ process supervisor และก่อนปิด SQLite; main broadcast chat event ไปทุกหน้าต่างที่ยังเปิดอยู่
- **Preload event subscription**: คืนฟังก์ชัน unsubscribe เพื่อให้ React cleanup listener ตอน unmount; E2E มีการออกจากหน้า Chat แล้วกลับเข้าใหม่เพื่อตรวจสอบ

## พฤติกรรมและ invariants ของแชท

- **ผูกกับโปรเจ็ค:** แชทเป็นของโฟลเดอร์โปรเจ็คเสมอ และ agent process รันโดยใช้โฟลเดอร์นั้นเป็น working directory
- **1 process ต่อ 1 แชท:** ข้อความแรกจะ lazy launch `chat-<sessionId>`; ข้อความถัดไปใช้ process และ ACP session เดิม
- **Transcript ในเครื่อง:** ข้อความผู้ใช้, agent text, reasoning, tool call, permission request/decision และ error ถูกเก็บใน SQLite; streaming flush ตอนจบเทิร์น, error, cancel, close และตอนปิดแอป
- **Permission ต้องชัดเจน:** ไม่มี auto-approve; UI แสดงตัวเลือกที่ agent ส่งมา (`allow_*` / `reject_*`) เป็นปุ่ม แล้วส่ง option id ที่เลือกกลับไป; option ที่ไม่รู้จักหรือหมดอายุถูกปฏิเสธใน IPC; การ cancel/close จะ settle pending prompt เป็น cancelled
- **Cancel:** ส่ง `session/cancel`, เปลี่ยนสถานะเป็น `cancelling` แล้วกลับเป็น `ready` เมื่อ agent จบ prompt และไม่ฆ่า process เพื่อให้คุยต่อได้
- **หลัง restart:** session ที่สร้างก่อนเปิดแอปครั้งนี้จะแสดงเป็น **History only** (`detached`) อ่าน transcript ได้แต่ composer ถูกปิด; ต้องเริ่ม New chat เพื่อคุยกับ agent ใหม่ ยังไม่ได้ wire ACP `session/load`/`session/resume`
- **Close กับ Delete:** **Close chat** หยุด agent process แต่เก็บ transcript; **Delete** ลบ session และ transcript ในเครื่อง; ทั้งสองไม่แตะไฟล์โปรเจ็ค
- **ลบโปรเจ็ค:** ปิด live chat process ของโปรเจ็คก่อน แล้วค่อยลบโปรเจ็ค; SQLite cascade ลบ chat session/part ในเครื่องของโปรเจ็คนั้น
- **ไม่มี secret ของโมเดล:** ตารางแชทเก็บ transcript กับ ACP session id เท่านั้น; credential ของโมเดลอยู่ใน DeepSeek Harness และ error message ถูก redact รูปแบบ key
- **Error ที่บอกทางแก้:** model authentication ล้มเหลวจะสร้าง error part พร้อม hint ให้ไปแก้ model/sign-in ของ agent นอก Placewright; ไม่พบ agent จะบอกให้ตรวจ Agent & Settings; process ปิดโดยไม่คาดคิดจะทำ session เป็น disconnected และแนะนำให้เริ่มแชทใหม่

## สิ่งที่ตั้งใจเลื่อนออกไป

- **P2 change safety:** file-change card, diff preview และ accept/revert (เฟสถัดไป)
- **Resume ข้าม restart:** ตอนนี้เป็น history-only; สามารถเพิ่ม ACP `session/list`/`session/resume` ภายหลังได้
- **เลือก model/config:** แชทใช้ default config ของ agent; DeepSeek Harness แสดง model/reasoning ใน `session/new` แต่ไม่ได้ advertise `sessionCapabilities.options` ใน P0 probe ดังนั้น UI เลือกโมเดลกับกลไก ACP ที่ถูกต้องยังเป็นข้อเปิด
- **Client fs/terminal capabilities:** ยังส่ง `{}`; implement เฉพาะเมื่อ prompt จริงพบว่า agent ต้องใช้
- **Plan updates / automation:** update `plan`/`plan_update` ยังไม่ถูกนำมาแสดง; อยู่ใน backlog ถัดไป
- **Attachments, `@file`, search/rename, notification, export, multi-tab:** อยู่ใน backlog ถัดไป

## การตรวจสอบ

คำสั่งที่รัน:

```powershell
npm run typecheck   # main, preload, renderer, tests
npm test            # 43 unit tests ใน 7 ไฟล์
npm run build       # production Electron bundles
npm run test:e2e    # 3 Playwright Electron tests
```

Unit coverage:

- SQLite migration/persistence (P0) — ตารางแชทอยู่ใน migration v2
- Project registry, settings, agent detection, process supervisor และ ACP client กับ mock agent
- ChatService (12 tests): สร้าง session, streaming + persistence, permission allow/reject, option ไม่รู้จัก/หมดอายุ, cancel แล้วคุยต่อ, error part พร้อม hint เมื่อ auth ล้มเหลว, close process + เก็บ transcript, delete cascade, close ตามโปรเจ็ค, missing agent error, validation ของข้อความว่าง/ส่งซ้อน

Electron E2E coverage (3 tests):

- P0: ลงทะเบียนโปรเจ็คผ่าน folder picker, persistence หลัง relaunch, live ACP handshake เมื่อ DeepSeek Harness พร้อม
- Chat allow flow: ตั้ง mock agent ผ่าน custom launcher, สร้างแชท, ส่งข้อความ, เห็น streaming/tool call/permission, กด **Allow once**, เห็น tool card `Completed` และข้อความ `Allowed!`, สลับออกจาก Chat แล้วกลับเข้า, relaunch แล้ว transcript แสดงเป็น history-only และ composer ถูกปิด
- Chat reject/cancel flow: reject permission แล้วเห็น tool card `Failed` กับข้อความ `Rejected.`; เริ่ม slow turn แล้วกด **Stop** เพื่อ cancel โดยไม่มี error part และแชทใช้ต่อได้; ส่ง prompt ที่มี Markdown/โค้ดแล้วเห็น bold, inline code และ code block ที่ highlight

สถานะ DeepSeek Harness จริง:

- `npm run spike:acp` ยังผ่าน handshake + `session/new`
- prompt จริงยังล้มเหลวภายใน agent ด้วย HTTP 401 ของ `deepseek-official` key; จนกว่าจะแก้ authentication ฝั่ง agent หรือเปลี่ยนผ่านกลไก ACP ที่รองรับ UI จะแสดง error part พร้อม hint ตามด้านบน
- หลังรัน E2E ไม่พบ mock/Electron process ค้าง

## ขั้นตอนถัดไป

P2 — change safety: เก็บ baseline ต่อ agent turn, แสดงไฟล์ที่เปลี่ยน, diff preview และ accept/revert โดยไม่ทำลายงานเดิมของผู้ใช้หรือ commit อัตโนมัติ
