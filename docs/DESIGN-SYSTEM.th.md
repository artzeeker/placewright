# ระบบออกแบบ Roblue Studio (Design System)

[English](./DESIGN-SYSTEM.md) · **ไทย**

ที่เกี่ยวข้อง: [AGENTS](./AGENTS.th.md) · [Plan](./PLAN.th.md)

Roblue ใช้สไตล์ **Neutral Charcoal ที่นุ่มสบายตา เรียบแบน และคุมโทน Monochrome-First** โดยใช้ **สีน้ำเงิน Roblue (`#3661FF` brand / `#3b63f6` primary CTA)** จาก `build/icon.svg` เป็นสีนำเพียงสีเดียว ลดความจ้าของสีดำ/ขาวตัดจัด, ลดสีรุ้งจาก status badges และตัดรูปแบบ card ซ้อน card ออกเพื่อให้ใช้งานได้นานโดยไม่ล้าสายตา

---

## แหล่งความจริงเดียว (Single Source of Truth)

| ชั้นระบบ | ไฟล์ | หน้าที่ |
|---|---|---|
| **Typed TS Tokens** | `src/shared/themeTokens.ts` | เก็บค่าสี `dark` และ `light` สำหรับ Electron `main`, ธีม Monaco (`roblue-dark` / `roblue-light`), Three.js viewport, กราฟ Git และพื้นหลัง thumbnail |
| **CSS Design Tokens** | `src/renderer/src/styles/tokens.css` | ตัวแปร CSS หลักทั้งหมด (`:root`, `:root[data-theme='dark']`, `:root[data-theme='light']`, `:root[data-density='compact']`) และ `.hljs*` |
| **Primitives & Status Bar** | `src/renderer/src/styles/primitives.css` | มาตรฐานฟอร์ม `32px`, dropdown+refresh แบบต่อติดกัน (`.agent-picker-inline`), `.btn--sm`, `.statusbar` และคลาส `.u-*` |
| **Automated Guardrail** | `tests/unit/designTokens.test.ts` | เทสต์ Vitest ที่จะ **fail ทันทีตอนรัน `npm test`** หากมี raw `#hex`, `rgba()` มีสี หรือ `var(--*)` ที่ไม่มีจริงนอก `tokens.css` |

---

## กฎหลักของหน้าตาแอป

1. **คอนทราสต์นุ่มตา (Soft Neutral Charcoal) & ลดความฉูดฉาดของสี**
   - ลำดับพื้นผิว: `--surface-void` (`#111215`) → `--surface-recessed` (`#131519`) → `--surface-sunken` (`#15171b`) → `--surface-canvas` (`#181a1f`) → `--surface-panel` (`#1f2228`) → `--surface-elevated` (`#282c35`)
   - ตัวอักษรหลักใช้ `#eaedf2` (ขาวนวลไม่แสบตา) รอง `#9ca3b0` จาง `#707786`
   - ปุ่มหลัก `.btn--primary` ใช้น้ำเงิน `#3b63f6` เฉพาะจุดสำคัญจริงๆ (ปุ่มรองอย่าง `Test ACP connection` และ `Install` ในตารางใช้ `.btn--secondary`)
2. **Status Pills แบบ Monochrome-First**
   - `.pill--success / warning / danger / accent / neutral` ใช้พื้นผิวกลางโทนเดียวกันหมด ให้สีเฉพาะ **จุดเล็ก `6px`** (`.pill__dot`) เพื่อคุมโทนทั้งแอป
   - แถวที่เลือกอยู่ (แชท, ไฟล์, branch, agent) ใช้พื้นหลัง `--surface-elevated` เรียบๆ ไม่ใช้เส้นคาดหรือกรอบน้ำเงินหนา
3. **งด card ซ้อน card**
   - หน้า Settings แบ่ง section ด้วยเส้น hairline แนวราบ และรวมรายการไว้ใน list container เดียว (`.agent-choice-list`, `.settings-installer-grid`, `.mcp-server-list`)
   - การ์ดโปรเจ็คใช้ thumbnail ชิดขอบบนแบบไร้กรอบซ้อน
4. **Alignment & Dropdown ชัดเจน**
   - input, select และปุ่มคู่กันทั้งหมดปรับความสูงเท่ากันเป๊ะที่ `32px` (`var(--control-height-md)`) พร้อมกรอบ `--border` ที่มองเห็นชัดกำลังดี
   - dropdown ที่มีปุ่ม refresh (`.agent-picker-inline`) รวมอยู่ในกรอบเดียวกันไม่แยกโดด
   - ปุ่มที่ใช้ไม่บ่อยเป็น `.btn--ghost` / ไอคอนเล็ก และสถานะระบบอยู่ที่ `StatusBar.tsx` ด้านล่าง

---

## กฎสำหรับการเพิ่มฟีเจอร์ในอนาคต

- **ต้องใช้** CSS variable จาก `tokens.css` เสมอ
- **หลีกเลี่ยง** การวาง card มีกรอบซ้อนใน card อื่น — ใช้เส้น hairline แบ่งแทน
- **ปรับความสูง** ฟอร์มและปุ่มที่อยู่บรรทัดเดียวกันด้วย `var(--control-height-md)` (`32px`)
- **ห้าม** ใส่ raw `#hex` หรือ `rgba()` มีสีนอก `tokens.css` และ `themeTokens.ts` และรัน `npm test` ทุกครั้งครับ
