# Placewright

[English](./README.md) · **ไทย**

> **เดสก์ท็อปสตูดิโอแบบ AI-native สำหรับสร้างเกม Roblox ด้วย AI agent ในเครื่อง**

Placewright คือแอปเดสก์ท็อปสำหรับ Windows ที่รวมการ scaffold โปรเจ็ค, แชทกับ AI agent ในเครื่อง, รีวิวโค้ด, Git และการเชื่อมต่อ Roblox Studio ไว้ใน workspace เดียวกัน

> [!NOTE]
> **สถานะ: อยู่ระหว่างพัฒนา** — Placewright ยังอยู่ในขั้นวางแผน/MVP ฟีเจอร์ด้านล่างคือสิ่งที่ตั้งใจจะทำ ยังไม่สามารถใช้งานได้จริง

## ทำไมต้อง Placewright

- **ทำงานแบบ AI-first** — บอกสิ่งที่อยากสร้าง แล้วให้ ACP agent ในเครื่องลงมือทำ
- **หลายเกมใน workspace เดียว** — ทุกโปรเจ็คเป็นโฟลเดอร์และ Git repository ของตัวเอง
- **Scaffold ในคลิกเดียว** — พร้อม Rojo, Rokit, Wally, lint, format และ Studio MCP ตั้งแต่เริ่ม
- **รีวิวก่อน commit** — ดูไฟล์, แก้ไข และเทียบ diff ของทุกการเปลี่ยนแปลงจาก AI
- **มี Git ในตัว** — ดูประวัติ, graph, branch, commit และเชื่อม GitHub
- **เชื่อม Studio โดยตรง** — playtest, ดู console และจับภาพหน้าจอผ่าน Roblox Studio MCP server อย่างเป็นทางการ

## ฟีเจอร์ที่วางแผนไว้

- Workspace และ project manager สำหรับ repo ในเครื่องหรือบน GitHub
- Scaffold wizard พร้อมเทมเพลต Luau, toolchain ที่ pin ผ่าน Rokit, Rojo + Wally และ Selene / StyLua / Lune แบบเลือกได้
- ACP chat host รองรับ streaming, แสดง tool call และขออนุญาตก่อนรันคำสั่ง
- คำแนะนำ agent ในตัว: ไฟล์คือ source of truth ส่วน Studio MCP ใช้สำหรับ inspect, playtest และจัดการ asset
- File explorer, Monaco editor และหน้ารีวิวการเปลี่ยนแปลง (accept/revert)
- Git panel พร้อม commit graph, staging, branch และ remote
- Studio cockpit: สถานะ Rojo server, การเชื่อมต่อ MCP, ปุ่ม playtest, console และ screenshot

## ทำงานอย่างไร

```text
Placewright (Electron)
├─ ACP host ────── AI agent ในเครื่อง (Claude Code, Codex, ...)
├─ Studio MCP ──── Roblox Studio MCP server built-in (stdio)
├─ Rojo ────────── sync ไฟล์และ build
├─ Git ─────────── repo ในเครื่องและ GitHub
└─ Project core ── template และ manifest .rbxsetup.json
```

- **Local-first** — โปรเจ็คอยู่ในเครื่องคุณ และ credential ของ agent ยังอยู่กับ agent เดิม
- **ไฟล์คือ source of truth** — โค้ดอยู่ในไฟล์และ sync เข้า Studio ผ่าน Rojo; Studio MCP ใช้เพื่อ inspect, playtest และจัดการ asset
- **Windows 10/11** — เริ่มจากเดสก์ท็อป Windows ก่อน

## Roadmap

- [ ] **P0** — App shell, workspace และรายการโปรเจ็ค
- [ ] **P1** — Scaffold core, ตรวจสอบ toolchain, Git init / GitHub
- [ ] **P2** — ACP chat, permission UI, เชื่อม Studio MCP
- [ ] **P3** — File explorer, editor และ diff review
- [ ] **P4** — Git graph และจัดการ branch
- [ ] **P5** — Studio cockpit (playtest, console, screenshot)

## การพัฒนา

ตอนนี้ Placewright อยู่ในขั้นวางแผน สแตกที่วางไว้: Electron, TypeScript, React, Monaco Editor, SQLite, Agent Client Protocol (ACP) และ Model Context Protocol (MCP)

## ข้อจำกัดความรับผิดชอบ

Placewright เป็นโปรเจ็คอิสระ ไม่มีความเกี่ยวข้อง ไม่ได้รับการรับรอง และไม่ได้สนับสนุนโดย Roblox Corporation ROBLOX และ Roblox Studio เป็นเครื่องหมายการค้าของ Roblox Corporation ชื่อผลิตภัณฑ์อื่นเป็นทรัพย์สินของเจ้าของแต่ละราย
