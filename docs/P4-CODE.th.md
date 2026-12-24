# Placewright — P4 File explorer, Monaco editor และ Review

**ไทย** · [English](./P4-CODE.md)

เอกสารที่เกี่ยวข้อง: [README](../README.th.md) · [แผนงาน](./PLAN.th.md) · [P2 change safety](./P2-CHANGES.th.md) · [P3 scaffold](./P3-SCAFFOLD.th.md)

## สรุป

P4 เพิ่ม workspace **Code** ใน Placewright:

- **File explorer** ของโปรเจ็ค พับ/ขยายโฟลเดอร์ได้ และมีปุ่ม Refresh
- **Monaco editor** แบบ local รองรับ highlight Luau/Lua, dirty tracking, Save, Reload, Discard และ `Ctrl+S`
- **Review** รวม change set ของ agent ในโปรเจ็ค แสดง **before/after side-by-side diff** และ accept/revert ได้ทั้งรายไฟล์และทั้ง turn
- การเข้าถึงไฟล์ปลอดภัย จำกัดอยู่ในโฟลเดอร์โปรเจ็ค และมีการเตือนเมื่อออกจาก Code ขณะมี unsaved changes

exit criteria ถูกครอบคลุมด้วย unit tests, Electron E2E tests และตรวจภาพหน้าจอจริง: เปิดไฟล์ แก้ไข บันทึกได้; review การเปลี่ยนแปลงของ agent แบบ side-by-side และ accept/revert ได้

## สิ่งที่ implement

### Main process — file service

- **`src/main/files/filesService.ts`** (`FilesService`):
  - `list(projectId)`: ไล่รายการไฟล์/โฟลเดอร์ในโปรเจ็ค โฟลเดอร์ก่อนแล้วเรียงชื่อ; ตัด `.git` และ `node_modules`; ข้าม symbolic links; รวมไฟล์ซ่อนเช่น `.gitignore`/`.rbxsetup.json`; จำกัด 8,000 nodes และ 24 ระดับ พร้อม `truncated: true`
  - `read(projectId, relativePath)`: ตรวจ relative path (ปฏิเสธค่าว่าง, `.`, `..`, absolute/traversal, `.git`/`node_modules`), resolve real path ของโปรเจ็ค, ปฏิเสธ symlink และ non-regular file, จำกัด **2 MB**, ปฏิเสธ NUL/binary และ UTF-8 ไม่ถูกต้อง, คืน `{ path, content, size, modifiedAt }` โดย normalize path เป็น `/`
  - `write(projectId, relativePath, content)`: เขียนได้เฉพาะไฟล์ปกติที่มีอยู่แล้วและไม่ใช่ symlink; ปฏิเสธ content ผิดรูปแบบหรือเกิน 2 MB; เขียน temp ไฟล์ข้างกันแบบ exclusive-create แล้ว rename ทับแบบ atomic และลบ temp เมื่อ error; คืน `{ path, size, modifiedAt }`
  - error ชัดเจนสำหรับ project หาย, folder/file หาย, ไม่ใช่ไฟล์ปกติ, symlink, binary/UTF-8 ผิด, ไฟล์ใหญ่เกิน
- **IPC/preload**: API ใหม่ `files.list`, `files.read`, `files.write` และ channel `files:list`, `files:read`, `files:write`; main ส่ง `FilesService` เข้า IPC; IPC ตรวจชนิด project/path/content

### Side-by-side diff

- **`src/shared/sideBySide.ts`** (`buildSideBySideDiff`):
  - parse unified diff ที่ P2 เก็บไว้ใน changes timeline เป็น rows คู่พร้อมเลขบรรทัดก่อน/หลัง
  - จับคู่ block ลบ/เพิ่มตามลำดับ (`change`, `delete`, `add`), คง context, รองรับ added/deleted file ที่ hunk เริ่ม `-0,0`/`+0,0` และเนื้อหาที่ขึ้นต้นด้วย `--`
  - ข้าม truncation marker และคืน `truncated`/`note`; กรณี binary คืนข้อความ note
- **`SideBySideDiff.tsx`**: แสดงตารางสองคอลัมน์ Before/After พร้อมเลขบรรทัด, เครื่องหมาย +/-, hunk header, พื้นหลังลบสีแดง/เพิ่มสีเขียว และ fallback เมื่อไม่มี preview

### Code workspace UI

- **Sidebar**: เพิ่มหน้า **Code**
- **`CodeView.tsx`**:
  - state ไม่มีโปรเจ็ค/โฟลเดอร์หาย พร้อมปุ่มกลับ Projects
  - explorer sidebar (ปุ่ม Refresh, พับ/ขยายโฟลเดอร์, เริ่มต้นขยายโฟลเดอร์ทั้งหมด, ไฮไลต์ไฟล์ที่เลือก, จุด unsaved, ข้อความ truncated)
  - แท็บ Editor/Review และ toolbar ของ editor (Save, Discard, Reload, dirty badge, เวลาที่บันทึก)
  - เปิดไฟล์ทีละไฟล์พร้อมยืนยันก่อนทิ้ง unsaved changes; แสดง error ตอนอ่านพร้อม Retry; loading state
  - ป้องกันออกจาก Code ผ่าน sidebar หรือ Review → Open Chat ขณะ dirty (`App.tsx`: `handleNavigate` + `codeDirty`); unmount ล้าง dirty flag
  - กลับจาก Review ไป Editor จะ reload ไฟล์ที่เลือก (ยืนยันถ้ามี unsaved) เพื่อให้เห็นผลหลัง accept/revert
- **`MonacoCodeEditor.tsx` + `lib/monaco.ts`**:
  - `monaco-editor@0.58.0` bundle ผ่าน `electron-vite`/Vite ในเครื่อง (ไม่ใช้ CDN loader; ทำงานใต้ CSP โดยไม่เรียก remote)
  - ลงทะเบียนภาษาและ map นามสกุลแบบเจาะจง: Luau/Lua (`.luau`/`.lua` ใช้ Lua tokenizer ของ Monaco และแสดงป้าย **Luau**), JSON, TOML/INI, Markdown, YAML, XML/Roblox XML, TypeScript/JavaScript, HTML/CSS, PowerShell/Shell; ไฟล์ข้อความอื่นเป็น plain text
  - ตั้ง editor worker + JSON worker ผ่าน Vite `?worker`; ธีม `placewright-dark` เข้ากับแอป
  - `Ctrl+S` สั่ง save; dirty state เปรียบเทียบค่า editor กับ baseline ล่าสุดที่โหลด/บันทึก; effect แบบ mount-once ป้องกัน cursor กระโดดหลัง Save
- **CSP** ใน `electron.vite.config.ts`: เพิ่ม `style-src 'self' 'unsafe-inline'` สำหรับ inline style ของ Monaco และ `worker-src 'self' blob:` สำหรับ worker URL ของ Vite; `script-src` ยังเป็น `'self'` และข้อจำกัด `object-src`, `base-uri`, `form-action` คงเดิม; ไม่โหลดเนื้อหาจาก remote

### Review surface

- **`ReviewPanel.tsx`**:
  - โหลดทุก chat session ของโปรเจ็คผ่าน `chat.listSessions` + `chat.getSession`, ดึงทุก `changes` part เรียงใหม่สุดก่อน; refresh อัตโนมัติเมื่อมี `changes` part ถูกสร้าง/อัปเดตขณะเปิด panel; มีปุ่ม Refresh
  - จัดกลุ่มตาม turn แสดงชื่อ session/เวลา/จำนวน pending; **Accept all** / **Revert all**; รายการไฟล์พร้อมสถานะ (`Added`/`Modified`/`Deleted`), diff stats, decision pill
  - เลือกไฟล์เพื่อดู side-by-side diff และ **Accept** / **Revert** รายไฟล์
  - revert ต้องยืนยันด้วยข้อความแบบ P2 (คืนไฟล์ modified/deleted จาก baseline ของ turn; ลบไฟล์ที่เพิ่มใหม่); กรณีไฟล์ added แจ้งว่าจะถูกลบออกจากโปรเจ็ค
  - ปิดการกระทำขณะ session ยังทำงาน; แสดง error ในการ์ดแจ้งเตือน; decision อัปเดตทันทีจาก `chat.decideChanges`
  - empty state มีปุ่ม **Open Chat**
- **เชื่อมกับ P2**: review action ใช้ `ChatService.decideChanges` baseline/snapshot/conflict-protection ตัวเดียวกับ chat timeline; decision และไฟล์ตรงกับหน้า Chat

## การตรวจสอบ

```powershell
npm run typecheck   # ผ่าน
npm test            # 94 unit tests ใน 13 ไฟล์
npm run build       # ผ่าน
npm run test:e2e    # 8 Playwright Electron tests
```

Unit coverage ใหม่ของ P4:

- `tests/unit/filesService.test.ts` (7): tree/exclusions/ไฟล์ซ่อน; อ่าน UTF-8 มี Unicode และ normalize backslash; atomic save/ไฟล์ว่าง/ไม่มี temp ค้าง; ปฏิเสธ traversal/absolute/excluded/ไฟล์หาย/เขียนทับโฟลเดอร์; binary/invalid UTF-8/เกิน 2 MB/NUL; symlink; project/folder หาย
- `tests/unit/sideBySide.test.ts` (6): จับคู่ modification พร้อมเลขบรรทัด, added/deleted file ที่ hunk เริ่มศูนย์, block ไม่สมดุลและเนื้อหาขึ้นต้น `--`, binary note, diff ถูกตัด, fallback

Electron E2E coverage ใหม่ (`tests/e2e/code.spec.ts`):

- **Explorer/editor**: add project, เปิด Code, ตรวจว่า `.git`/`node_modules` ไม่แสดง, ย่อ/ขยาย `src`, เปิด `src/init.luau`, ตรวจป้าย Luau และเนื้อหาใน Monaco, พิมพ์ด้วยคีย์บอร์ดจริง, save ลงดิสก์, ตรวจ unsaved badge, พยายามออกผ่าน Projects: ยกเลิก dialog (ยังอยู่ Code และ unsaved ยังอยู่) หรือ accept (กลับ Projects, ไฟล์บนดิสก์ไม่เปลี่ยน, กลับเข้า Code ไม่มีไฟล์ถูกเลือก)
- **Review**: รัน turn `edit-files` ของ mock agent, เปิด Code → Review, ตรวจหัวคอลัมน์ Before/After และบรรทัดเก่า/ใหม่, revert `local-edit.luau` (ดิสก์ถูกคืน), accept `src/init.luau`, revert added `notes.luau` (diff แสดงเฉพาะฝั่งเพิ่ม; ไฟล์ถูกลบออกจากดิสก์), revert deleted `obsolete.luau` (ถูกคืน), และ turn แสดง `All reviewed`

ตรวจภาพหน้าจอ:

- ถ่าย UI production ของ Electron ทั้งหน้า editor และ review ที่ 1280×840: ไฟล์ Luau มีสีไวยากรณ์และ layout เรียบร้อย explorer ดูพอดี และหน้า review แสดงรายการ turn/ปุ่มรายไฟล์/สองคอลัมน์ชัดเจน
- ไม่มี Electron/test process ค้างหลังรัน; ลบสคริปต์ debug/ภาพชั่วคราวแล้ว

หมายเหตุ artifact: Monaco ถูก bundle ในเครื่อง; renderer entry ใหญ่ขึ้น (~6.9 MB) พร้อม worker chunks และ JSON mode chunk แบบ lazy — เหมาะกับ desktop bundle ในเครื่อง; การ lazy-load/code-split หน้า Code เพิ่มเติมเป็น optional optimization ไม่ใช่ข้อบังคับ P4

## สิ่งที่ตั้งใจเลื่อนออกไป

- สร้าง/เปลี่ยนชื่อ/ลบ/ย้ายไฟล์จาก explorer (P4 เปิด/แก้/บันทึกไฟล์ข้อความที่มีอยู่; ไฟล์ที่ agent สร้าง/ลบจะเห็นหลัง Refresh/Review)
- หลายแท็บ editor, split pane, ค้นหาใน workspace, file watcher ภายนอก และบันทึก draft ข้าม restart
- Luau LSP/type checking/วิเคราะห์เชิงความหมายเต็มรูปแบบ (P4 ใช้ Lua tokenizer ของ Monaco และธีม) และ parse โมเดล `.rbxmx`
- Git staging/commit/history/branches/GitHub (P5)
- Studio/Rojo cockpit (P6)
- ACP session resume หลัง restart (ยังเป็น history-only; active agent และ agent ของแต่ละ session ถูกบันทึกไว้)
- UI เลือก model/config ต่อ agent; prompt จริงของ DeepSeek Harness ยังขึ้นกับ credential ของ agent; omp ยังตรวจผ่านจริง

## ขั้นตอนถัดไป

P5 — Git และ GitHub: staging, commit, history, commit graph, branches, remotes และ GitHub workflow ที่ตกลงกัน บนพื้นฐาน `git init` ของ P3 และ workspace Code ของ P4
