# Placewright — P2 Change Safety

**ไทย** · [English](./P2-CHANGES.md)

เอกสารที่เกี่ยวข้อง: [README](../README.th.md) · [แผนงาน](./PLAN.th.md) · [P1 chat core](./P1-CHAT.th.md)

## สรุป

P2 change safety ถูก implement และมี unit tests + Electron end-to-end tests รองรับแล้ว ก่อนส่ง prompt ทุกครั้ง Placewright จะเก็บ baseline ของไฟล์ในโปรเจ็ค เมื่อ agent ทำงานจบจะเทียบกับ baseline แล้วเพิ่มการ์ด **Changes in this turn** เข้า transcript พร้อม diff ต่อไฟล์และปุ่ม review

- **Accept** เก็บการเปลี่ยนแปลงบนดิสก์และทำเครื่องหมายว่า review แล้ว ไม่ commit อัตโนมัติ
- **Revert** คืนไฟล์กลับสู่สภาพก่อน turn เป๊ะๆ หรือลบไฟล์ที่เพิ่มระหว่าง turn หลังผู้ใช้ยืนยัน
- การแก้ไขเดิมของผู้ใช้ก่อน turn ถูกเก็บไว้ เพราะ baseline คือ working tree ตอนเริ่ม turn ไม่ใช่ Git `HEAD`
- ถ้ามีไฟล์ใดเปลี่ยนอีกหลังจบ turn ระบบจะปฏิเสธการ revert ทั้งชุดก่อนแตะไฟล์ใดๆ

ไม่ต้องใช้ Git commit หรือ Git diff ทำให้ change review ใช้ได้กับทุกโฟลเดอร์โปรเจ็ค รวมถึงโปรเจ็คที่ยังไม่เป็น Git repository (ก่อน P3 scaffold)

## สิ่งที่ implement

- **ChangeTracker** (`src/main/changes/changeTracker.ts`):
  - snapshot ไฟล์โปรเจ็คแบบ recursive ก่อน turn โดย copy เนื้อหา baseline ไปที่ `<userData>/change-snapshots/<turnId>/before/` และบันทึก SHA-256 hash
  - ยกเว้นโฟลเดอร์ `.git` และ `node_modules`, ข้าม symbolic link และจำกัดขนาด (`20,000` ไฟล์ / `200 MB`)
  - เปรียบเทียบไฟล์หลัง turn กับ baseline แล้วสร้างรายการ `added`, `modified`, `deleted` เรียงตาม path
  - สร้าง unified diff ด้วยแพ็กเกจ `diff` สำหรับไฟล์ข้อความ; ไฟล์ binary หรือไฟล์ใหญ่จะแสดงข้อความว่า preview ไม่ได้ แต่ยังติดตามและ revert ได้ด้วย hash กับ baseline copy
  - จำกัด diff ที่ `60,000` ตัวอักษร (preview ต่อไฟล์ `1 MB`) พร้อมข้อความแจ้งเมื่อถูกตัด
  - ตรวจสอบไฟล์เป้าหมายทุกไฟล์ก่อนเริ่ม revert แล้วจึง restore ด้วย temp-file + rename หรือลบไฟล์ที่เพิ่ม; ถ้ามีไฟล์ขัดแย้งจะยกเลิกทั้งชุดโดยไม่มีการเขียนบางส่วน
  - ลบ snapshot directory เมื่อไม่มีไฟล์ค้างตัดสินใจ หรือเมื่อลบ session/project
- **Shared change contracts** (`src/shared/contracts.ts`):
  - เพิ่ม timeline part kind `changes` / `ChangesPart` เก็บ turn id, snapshot reference และรายการไฟล์ (path, status, decision, diff, additions/deletions, binary flag, before/after hash)
  - เพิ่ม API แบบ typed `chat.decideChanges(sessionId, turnId, action, paths?)` และ IPC channel `chat:decide-changes`
- **ChatService integration** (`src/main/chat/chatService.ts`):
  - เก็บ baseline หลัง agent connection พร้อมและก่อนบันทึกข้อความผู้ใช้; ถ้าเก็บ baseline ไม่ได้จะไม่ส่งข้อความและแสดง error ที่ composer เพื่อไม่ให้ข้อความที่พิมพ์หาย
  - finalize changes หลังจบเทิร์นปกติ, agent error, cancel, close chat และตอนปิดแอป เพื่อให้การแก้ไขก่อนถูกขัดจังหวะยังตรวจสอบได้
  - บันทึก `changes` part ที่มีสถานะ pending เมื่อมีไฟล์เปลี่ยน และไม่เพิ่ม part ถ้าเทิร์นนั้นไม่ได้แก้ไฟล์
  - รองรับ accept/revert ทั้งแชทที่ live และ detached history โดย persist ผ่าน `timeline_parts` (payload JSON รองรับ kind ใหม่ได้โดยไม่ต้องมี SQLite migration เพิ่ม)
  - ล็อกการตัดสินใจ change ระหว่างที่เทิร์นปัจจุบันยังทำงานอยู่
  - cleanup snapshot ตอนลบ session/project และคง pending snapshot ข้าม app restart
- **IPC/preload/main wiring**: handler `chat:decide-changes` ที่ตรวจ input, method ใน preload และ `snapshotRoot` ที่ `<userData>/change-snapshots`
- **UI** (`ChatTimeline.tsx`, `ChatView.tsx`, `styles.css`):
  - หัวการ์ด changes แสดงจำนวนไฟล์, `+additions` / `−deletions`, จำนวน pending review และปุ่ม `Accept all` / `Revert all`
  - แถวต่อไฟล์มี status pill (`Added` / `Modified` / `Deleted`), decision pill (`Pending` / `Accepted` / `Reverted`), สถิติ diff, ปุ่ม `View diff` และ `Accept` / `Revert` ต่อไฟล์
  - แสดง unified diff แบบมีสีแยก meta, hunk, บรรทัดเพิ่ม และบรรทัดลบ
  - confirmation dialog ก่อน revert พร้อมข้อความเฉพาะสำหรับการลบไฟล์ที่เพิ่มใหม่และการ revert ทั้งหมด
  - แสดง error ในการ์ดเมื่อ conflict หรือ baseline ใช้ไม่ได้
  - หลัง restart ยังดู decision/diff ใน detached history ได้ และกู้ pending changes ต่อได้
- **Mock ACP agent** (`tests/fixtures/mock-acp-agent.mjs`): เพิ่มพฤติกรรม prompt `edit-files` ที่แก้ เพิ่ม และลบไฟล์ในโปรเจ็ค เพื่อทดสอบ change review loop ครบถ้วน

## กฎความปลอดภัย

1. **Baseline คือ working tree ก่อน turn** — revert คืนไฟล์กลับสภาพก่อนเริ่ม turn รวมถึงการแก้ไขที่ผู้ใช้ทำไว้ก่อน agent เริ่ม ไม่ได้ reset ไปที่ Git `HEAD`
2. **ตรวจ revert แบบ all-or-nothing** — ก่อน revert ทุกไฟล์จะถูกตรวจว่า:
   - เนื้อหาปัจจุบันตรงกับ after-state ของ turn → restore/remove;
   - เนื้อหาปัจจุบันตรงกับ baseline อยู่แล้ว → no-op;
   - อย่างอื่น (รวมถึง path กลายเป็น directory/symlink) → conflict
   ถ้ามีเป้าหมายใด conflict จะไม่แก้ไฟล์ใดเลยในการกระทำนั้น และการ์ดจะแสดง error
3. **ไม่ commit อัตโนมัติ** — accept เปลี่ยนแค่ decision ใน transcript เท่านั้น; ไฟล์และสถานะ Git ไม่ถูกแตะ
4. **ไฟล์ที่เพิ่มใหม่ต้องยืนยันก่อนลบ** — UI ถามยืนยันก่อนส่งคำขอ revert ไฟล์ที่สร้างระหว่าง turn
5. **ข้อจำกัดโปร่งใส** — snapshot ไม่รวม `.git`, `node_modules` และข้าม symlink; โปรเจ็คที่เกินจำนวนไฟล์/ขนาดจะ fail ตอนเก็บ baseline ก่อนส่งข้อความ; ไฟล์ binary/ใหญ่ยังติดตามและ revert ได้แต่แสดง diff ว่า preview ไม่ได้
6. **Cleanup** — ลบ snapshot เมื่อไฟล์ทุกตัวในชุดถูก accept/revert ครบ และเมื่อลบ session/project; ถ้าปิดแอประหว่างเทิร์นจะ finalize changes เพื่อให้ตรวจสอบได้ในรอบถัดไป

## สิ่งที่ตั้งใจเลื่อนออกไป

- **P4 editor/explorer** ยังอยู่ภายหลัง; P2 ให้การ์ด review, diff และ accept/revert ไม่ใช่ file tree หรือ Monaco เต็มรูปแบบ
- **Accept/revert ระดับ hunk** และ line-level staging ยังไม่มี; ตัดสินใจระดับไฟล์หรือทั้ง turn
- **Git-backed diff/commit/push** ยังไม่ใช้; Git UI อยู่ใน P5
- **การ rename/ย้ายไฟล์หรือ file mode change** ไม่ได้ติดตาม; การตรวจจับเป็นรายการ regular file ตาม path/content
- **Garbage collection ของ snapshot ที่ค้างหลัง crash** ยังไม่ automate; การปิดแอปปกติ, ลบ session และลบโปรเจ็คจะ cleanup ให้
- **Prompt จริงกับ DeepSeek Harness** ยังต้องรอ model authentication ที่ใช้งานได้ใน agent (HTTP 401 เดิมจาก P0/P1) การทดสอบ P2 ใช้ mock ACP agent

## การตรวจสอบ

```powershell
npm run typecheck   # ผ่าน
npm test            # 46 unit tests ใน 7 ไฟล์
npm run build       # ผ่าน
npm run test:e2e    # 4 Playwright Electron tests
```

Unit coverage ใหม่ใน `tests/unit/chatService.test.ts`:

- ตรวจไฟล์ added/modified/deleted ต่อ turn, unified diff, การเรียงลำดับ และ before/after hash
- accept รายไฟล์เก็บไฟล์ไว้และไฟล์อื่นยัง pending
- conflict เมื่อไฟล์เปลี่ยนหลังจบ turn ปฏิเสธ revert โดยไม่แก้ไฟล์
- revert ไฟล์ modified คืน baseline
- revert all คืนไฟล์ modified/deleted รวมถึงการแก้ไขเดิมของผู้ใช้, เก็บไฟล์ added ที่ accept ไว้ และลบ snapshot directory เมื่อไม่มี pending
- revert all แบบ all-or-nothing เมื่อมีเป้าหมายหนึ่ง conflict
- การ์ด pending หลัง restart อ่านเป็น detached history และ revert ได้ด้วย baseline snapshot ที่บันทึกไว้

Electron E2E coverage ใหม่ (`tests/e2e/changes.spec.ts`):

- ส่ง `edit-files` ให้ mock agent แล้วตรวจการ์ด `4 files changed` พร้อม status และ pending
- เปิด diff ของ `src/init.luau` ตรวจบรรทัดลบ/เพิ่มและ class สี
- accept ไฟล์หนึ่ง ตรวจว่าไฟล์ยังอยู่และแสดง `Accepted`
- revert ไฟล์ที่เพิ่ม ตรวจข้อความยืนยันเรื่องการลบและไฟล์ถูกลบจริง
- revert ไฟล์ที่เหลือทั้งหมด ตรวจว่าเนื้อหาเดิมของผู้ใช้ถูกคืนและไม่มี pending ค้าง
- relaunch แล้วตรวจ decision และ diff preview ยังอยู่ใน detached history

เทสต์ P0/P1 เดิมทั้งหมดยังผ่าน รวมถึง E2E 3 ตัวก่อนหน้า (project persistence + live ACP probe, chat allow flow, reject/cancel/Markdown)

## ขั้นตอนถัดไป

P3 — scaffold และ toolchain: เทมเพลต Luau, `.rbxsetup.json`, Rokit pin, Rojo + Wally, Selene / StyLua / Lune แบบเลือกได้, `git init` ในเครื่อง แล้วตรวจ Rojo build/sync กับโปรเจ็คที่ scaffold จริง
