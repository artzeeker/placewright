# Placewright — P3 Scaffold & Toolchain

**ไทย** · [English](./P3-SCAFFOLD.md)

เอกสารที่เกี่ยวข้อง: [README](../README.th.md) · [แผนงาน](./PLAN.th.md) · [P2 change safety](./P2-CHANGES.th.md)

## สรุป

P3 scaffold และ toolchain ถูก implement และมี unit tests + Electron end-to-end tests รองรับแล้ว ปุ่ม **New project** เปิด wizard สร้างโปรเจ็ค Luau ที่พร้อมใช้กับ Rojo พร้อม toolchain ที่ pin ผ่าน Rokit, manifest `.rbxsetup.json` ที่มี schema version, ตัวเลือก Selene/StyLua/Lune, ตัวเลือก `git init` ในเครื่อง และตัวเลือกให้ Rokit ติดตั้ง tools แล้วตรวจ starter ด้วย `rojo build`

การ scaffold ปลอดภัย: target ต้องเป็นโฟลเดอร์ใหม่หรือโฟลเดอร์ว่างที่มีอยู่เดิม, ไฟล์ทุกไฟล์เขียนแบบ exclusive-create, target ที่ไม่ว่างจะถูกปฏิเสธก่อนเขียนไฟล์ใดๆ, และถ้า `git init` ล้มเหลวจะ rollback ไฟล์ที่สร้างไว้ รองรับ path ที่มีช่องว่างและอักษรไทย/Unicode และมี test ครอบคลุม

## สิ่งที่ implement

- **Shared contracts** (`src/shared/contracts.ts`): `ScaffoldCreateRequest`, `ScaffoldTemplateId` (`luau-rojo-basic`), `RbxSetupManifest` schema v1, `ScaffoldPreflight`, `ToolchainOutcome`, `ScaffoldCreateResult` และ API/channel ของ scaffold
- **เวอร์ชันที่ pin** (`src/main/scaffold/toolchainPins.ts`):
  - Rojo `rojo-rbx/rojo@7.7.1`
  - Wally `UpliftGames/wally@0.3.2`
  - Selene `Kampfkarren/selene@0.33.0` (เลือกได้)
  - StyLua `JohnnyMorganz/StyLua@2.6.0` (เลือกได้)
  - Lune `lune-org/lune@0.11.2` (เลือกได้)
  - `rokit.toml` มี Rojo + Wally ที่จำเป็น และ optional tool เฉพาะที่เลือก
- **Manifest schema v1** (`src/main/scaffold/manifest.ts`):
  - `.rbxsetup.json` บันทึก `schemaVersion: 1`, template id/name/version, ชื่อโปรเจ็ค, `createdAt`, generator, toolchain manager/manifest/spec ที่ pin (optional ที่ไม่เลือกเป็น `null`) และตัวเลือก `gitInit`
  - `readManifest(projectDir)` อ่านและตรวจ manifest กลับจากดิสก์ พร้อม error ชัดเจนเมื่อไฟล์หาย, JSON พัง, schema ไม่รองรับ หรือ toolchain ผิดรูป
- **Template planner** (`src/main/scaffold/template.ts`) สร้างไฟล์ starter:
  - `default.project.json` (DataModel ที่มี `ReplicatedStorage.Shared`, `ServerScriptService.Server`, `StarterPlayer.StarterPlayerScripts.Client`)
  - `src/shared/init.luau`, `src/server/init.server.luau`, `src/client/init.client.luau`
  - `rokit.toml`, `wally.toml`, `.gitignore`, `README.md`, `.rbxsetup.json`
  - ถ้าเลือก: `selene.toml`, `stylua.toml`, `scripts/hello.luau` (Lune)
- **ToolchainService** (`src/main/scaffold/toolchainService.ts`):
  - preflight ตรวจ Rokit และ Git (PATH + default `~/.rokit/bin` + common Git install locations), parse version และคืนข้อความ remediation เมื่อหายหรือรันไม่ได้
  - `git init` รันในโปรเจ็คใหม่เท่านั้น ไม่มี commit หรือ remote
  - ติดตั้ง toolchain เฉพาะเมื่อ caller ขอชัดเจน (checkbox ใน wizard): รัน `rokit install` ในโปรเจ็ค, ตรวจ tool shim ทุกตัวที่เลือกด้วย `--version`, แล้วรัน `rojo build default.project.json -o <temp>` และตรวจว่าไฟล์ผลลัพธ์ไม่ว่าง; ลบไฟล์ temp ทิ้ง
  - guidance ครอบคลุม Rokit หาย, tool ยังไม่ถูก trust (ดึงชื่อ tool และแนะนำ `rokit trust <owner>/<repo>`), network ล้มเหลว, verification ล้มเหลว และ Rojo build ล้มเหลว; ไม่มีการข้าม trust check ของ Rokit
- **ScaffoldService** (`src/main/scaffold/scaffoldService.ts`):
  - ตรวจชื่อโปรเจ็ค (ความยาว, อักขระต้องห้าม Windows, จุด/ช่องว่างท้ายชื่อ, ชื่อสงวน) โดยรองรับช่องว่างและ Unicode
  - ตรวจ parent folder และปฏิเสธ target ที่ไม่ใช่ directory, เป็น symlink หรือไม่ว่าง ด้วยข้อความชัดเจน; โฟลเดอร์ว่างเดิมใช้ได้
  - ตรวจ prerequisite ก่อนเขียนถ้าเลือก Git หรือติดตั้ง toolchain
  - เขียนทุกไฟล์ด้วย `flag: 'wx'` และ rollback ไฟล์/โฟลเดอร์ที่สร้าง (รวม `.git`) ถ้าเขียนหรือ `git init` ล้มเหลว โดยไม่ลบโฟลเดอร์ว่างเดิมของผู้ใช้
  - ถ้าติดตั้ง toolchain ไม่สำเร็จ **ไม่ลบโปรเจ็ค**: คืนผลพร้อม `toolchain` และ guidance ให้ทำต่อเอง
  - expose `preflight()` ให้ wizard
- **IPC/preload/main** (`src/main/ipc/registerIpc.ts`, `src/preload/index.ts`, `src/main/index.ts`): handler `scaffold:preflight` และ `scaffold:create` ตรวจ request, ลงทะเบียนโฟลเดอร์ที่สร้างเป็น project, ตั้งเป็น active และคืนผลพร้อม project DTO
- **Scaffold wizard UI** (`src/renderer/src/components/ScaffoldWizard.tsx`, `ProjectsView.tsx`, `App.tsx`, `styles.css`):
  - ปุ่ม **New project** ใน header และ empty state ของ Projects (คู่กับ **Add project** เดิม)
  - modal มีชื่อโปรเจ็ค, parent folder picker/พิมพ์ path ได้, preview target, การ์ด template, checkbox Selene/StyLua/Lune, preflight ของ Rokit/Git, checkbox Git และ "Install pinned tools with Rokit now", validation inline
  - หน้า result แสดง path, template/version, manifest schema, Git status, optional tools, pinned tool specs และผล toolchain (พร้อมใช้ + build verified / ต้องจัดการต่อ + guidance / ข้าม + คำสั่ง manual)
  - **Add project** ยังใช้ลงทะเบียนโฟลเดอร์เดิมได้ตามปกติ

## ความปลอดภัยและพฤติกรรม

- **ไม่เขียนทับ:** target ที่ไม่ว่างถูกปฏิเสธก่อนเขียนไฟล์; การรัน wizard ซ้ำกับ target เดิมจะ fail และไม่แตะ scaffold/manifest เดิม รองรับเฉพาะโฟลเดอร์ใหม่หรือโฟลเดอร์ว่างเดิม และปฏิเสธถ้า path มีไฟล์อยู่
- **Rollback:** ถ้าเขียนไฟล์หรือ `git init` ล้มเหลว จะลบไฟล์/โฟลเดอร์ที่สร้างและ `.git` ที่เพิ่งสร้าง ส่วนโฟลเดอร์ว่างเดิมจะคงอยู่และว่างเหมือนเดิม
- **ติดตั้ง toolchain แบบชัดเจน:** wizard ตั้ง checkbox ให้ checked เมื่อมี Rokit แต่ผู้ใช้ยกเลิกได้; main process รัน `rokit install` เฉพาะเมื่อ `installToolchain: true`; ถ้าข้ามจะคืนคำสั่ง manual Placewright ไม่แก้ PATH ระบบหรือ trust tool แทนผู้ใช้
- **การอนุมัติ tool:** เคารพ trust policy ของ Rokit เช่นเมื่อ Wally ยังไม่ถูก trust ผลจะให้ guidance `rokit trust <owner>/<repo>` แม่นยำและโปรเจ็คยังใช้งานได้ ผู้ใช้รันเองแล้วค่อย `rokit install`
- **Manifest คือบันทึก:** `.rbxsetup.json` เขียนด้วย schema version 1 และตัวเลือกทั้งหมด เป็นบันทึกของ scaffold ไม่ได้แทนที่ `rokit.toml` หรือ `wally.toml`
- **ไม่ commit/remote:** `git init` สร้าง repository เท่านั้น ไม่มี commit, เปลี่ยน branch, remote หรือ push
- **Preflight ตรงไปตรงมา:** ถ้าไม่มี Rokit/Git แจ้ง remediation ชัดเจน และ wizard ปิดตัวเลือกที่เกี่ยวข้องแทนที่จะแกล้งว่าพร้อม

## การตรวจสอบ

```powershell
npm run typecheck   # ผ่าน
npm test            # 67 unit tests ใน 9 ไฟล์
npm run build       # ผ่าน
npm run test:e2e    # 5 Playwright Electron tests
```

Unit coverage ใหม่ของ P3:

- `tests/unit/scaffoldService.test.ts` (10 tests): ตรวจชื่อ; สร้าง scaffold เต็มใน parent path ที่มีอักษรไทย/ช่องว่าง; manifest/toolchain roundtrip; Rojo project JSON และไฟล์ที่สร้าง; การไม่ include optional tool ที่ไม่เลือก; ปฏิเสธ target ไม่ว่าง/ไฟล์ชน/รันซ้ำโดยไม่เขียนทับ; โฟลเดอร์ว่างเดิม; prerequisite Git/Rokit หาย; rollback เมื่อ Git ล้มเหลว; ผลเมื่อ toolchain ต้องจัดการต่อ; error ของ manifest
- Integration test กับ toolchain ที่ cache ไว้จริง: สร้าง starter แล้วรัน `rojo build default.project.json -o <temp>` ด้วย `~/.rokit/bin/rojo.exe`; ผ่านบนเครื่องนี้ (Rojo 7.7.1, output มี `<roblox`)
- `tests/unit/toolchainService.test.ts` (11 tests): preflight สำเร็จ/หาย/launcher พัง/default home fallback; Git init สำเร็จ/ล้มเหลว/หาย; ติดตั้ง Rokit สำเร็จพร้อมตรวจ tool ทุกตัวและ Rojo build; guidance เมื่อ tool ไม่ถูก trust (`rokit trust UpliftGames/wally`); guidance network; tool verification ล้มเหลว; Rojo build ล้มเหลว; remediation เมื่อไม่มี Rokit

Electron E2E coverage ใหม่ (`tests/e2e/scaffold.spec.ts`):

- เปิด wizard จาก Projects, ใส่ชื่อโปรเจ็คภาษาไทย, เลือก parent ผ่าน folder dialog, ตรวจ target preview และ preflight ด้วย fake Rokit/Git shim
- เลือก Lune เพิ่ม (Selene/StyLua เปิดอยู่แล้ว), คง Git และ toolchain install, กดสร้าง, ตรวจหน้า result: `Project created`, template/manifest, `Initialized locally`, `Toolchain ready.`, pinned tool specs และ Rojo build check ผ่าน
- ตรวจไฟล์บนดิสก์, `.rbxsetup.json` schema/tool, `rokit.toml` ที่ pin Lune, `default.project.json`, และรัน `git rev-parse --is-inside-work-tree` จริง
- ตรวจโปรเจ็คใหม่เป็น Active/Git repository ใน Projects, เปิด wizard ซ้ำกับ target เดิมแล้วเห็น error "not empty" ในฟอร์มและ manifest/project JSON ไม่เปลี่ยน, กด Cancel ได้

หมายเหตุสภาพแวดล้อมจริง:

- `rojo build` จริงผ่านสำหรับ template ด้วย Rojo 7.7.1 ที่ cache/trust แล้ว
- `rokit install` จริงบนเครื่องนี้หยุดที่ trust check ของ `UpliftGames/wally` (Rojo/Selene/StyLua/Lune trusted ใน cache แล้ว แต่ Wally ยังไม่) Placewright แสดงเป็น guidance ให้คำสั่ง trust ที่แม่นยำแทนการข้าม; flow ติดตั้ง toolchain ถูกทดสอบด้วย injected runner/shim และ E2E fake toolchain

## สิ่งที่ตั้งใจเลื่อนออกไป

- **P4 file explorer และ Monaco editor**
- **P5 Git panel/GitHub workflow** (P3 ทำแค่ `git init`)
- **หลาย template** (P3 มี `luau-rojo-basic` เดียว; manifest เก็บ template id/version ไว้แล้ว)
- **Scaffold ลงโฟลเดอร์ที่ไม่ว่าง** (P3 ปฏิเสธชัดเจน; merge/adopt wizard ในอนาคตค่อยทำแบบปลอดภัย)
- **ติดตั้ง Wally dependency อัตโนมัติ** (`wally install`) และสร้าง CI workflow
- **แก้ trust/อัปเดต tool/แก้ PATH ระบบ** — ให้ผู้ใช้ทำเองอย่างชัดเจน
- **Live DeepSeek Harness prompt** ยังติด model authentication ของ agent เหมือน P0–P2

## ขั้นตอนถัดไป

P4 — file explorer, Monaco editor และหน้าตา review การเปลี่ยนแปลงเต็มรูปแบบบน baseline/diff/revert ต่อ turn ที่มีอยู่แล้ว
