# Lonely Shopee Monitor

Monitor คำสั่งซื้อจาก Shopee Seller Centre แบบ real-time ดึงข้อมูลผ่าน Shopee internal API พร้อมแสดงผลบนหน้าเว็บ

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Frontend | Svelte 5 (runes) + SvelteKit + Tailwind CSS 4 + lonely-web-lib |
| Backend | Node.js + Express + TypeScript (Clean Architecture) |
| Auth | Playwright (Chromium) — login Shopee Seller Centre |
| Data | Shopee internal API (cookies-based auth) |
| Cache | JSON file-based cache |

## Architecture

```
backend/src/
├── domain/              ← โมเดลออเดอร์และสัญญาของบัญชีร้านค้า
├── platforms/shopee/    ← การเชื่อมบัญชี ดึงออเดอร์ จัดส่ง และเรนเดอร์ใบปะหน้า Shopee
├── usecases/            ← ดึงออเดอร์ ตั้งรอบซิงก์ และจัดการใบปะหน้าร่วมกัน
├── infrastructure/     ← ที่เก็บข้อมูล ตัวตั้งเวลา และ LINE
├── routes/              ← Express HTTP routes
└── index.ts             ← Bootstrap + Dependency Injection
```

เมื่อเพิ่มแพลตฟอร์ม ให้เพิ่มโมดูลใน `backend/src/platforms/` และลงทะเบียนบัญชีผ่าน `PlatformAccount` ใน `index.ts` รหัสบัญชีใช้ตัวอักษรอังกฤษพิมพ์เล็ก ตัวเลข `_` หรือ `-` และต้องไม่ซ้ำข้ามแพลตฟอร์ม เพราะเส้นทางใบปะหน้าและโฟลเดอร์ข้อมูลอิงบัญชี

ตัวเชื่อมต่อรับผิดชอบการเชื่อมบัญชี กำหนดเวลารอของคำขอ แปลงเลขออเดอร์เป็น string และแมปสถานะเป็น `ยังไม่ดำเนินการ` หรือ `ดำเนินการแล้ว` ตัวเชื่อมใบปะหน้าระบุข้อความสำหรับหน้า Admin และเงื่อนไขการเลือกเวลานัดรับผ่าน `presentation` รวมถึงเรียก `beforeConfirm` ก่อนยืนยันจัดส่ง รับเอกสาร และเรนเดอร์ใบตามรูปแบบของแพลตฟอร์ม การบันทึก PDF/PNG ประวัติ และการส่ง LINE ใช้โฟลว์กลาง ปัจจุบันบันทึกเอกสารต้นฉบับและภาพล่าสุดต่อออเดอร์ ให้ตรวจรูปแบบและจำนวนใบต่อพัสดุกับบัญชีจริงของแพลตฟอร์มใหม่ก่อนเปิดใช้งาน

สถานะจัดสินค้า โน้ต ตัวเลือกที่แก้ไข และรูปแนบใช้รหัสบัญชีคู่กับเลขออเดอร์ หน้าเว็บส่ง `accountId` เป็น query parameter ให้ `/api/order-states/:orderId` และ `/api/uploads/:orderId` รูปใหม่เก็บแยกตาม `<วันที่>/<บัญชี>/<เลขออเดอร์>/`

ตอนซิงก์ ระบบผูกสถานะ Shopee เดิมเข้ากับบัญชีเมื่อทุกบัญชี Shopee ที่ตั้งค่าไว้ดึงรายการที่จะจัดส่งครบในรอบเดียวกันและพบเจ้าของเพียงบัญชีเดียว ระบบอ่านได้สูงสุด 400 รายการต่อสถานะต่อรอบ หากยังยืนยันเจ้าของไม่ได้ เช่น บัญชีใดบัญชีหนึ่งอ่านรายการไม่ครบ สถานะเดิมจะอยู่ใน `order-states.json` และระบบจะกันการสร้างสถานะใหม่ทับรายการที่รอระบุบัญชี รูปเดิมยังใช้ path ที่บันทึกไว้

Frontend ใช้ `src/lib/orders/` ร่วมกันในหน้า Admin หน้าจัดสินค้า และ Dashboard โฟลเดอร์นี้เก็บโมเดลออเดอร์ ตัวเรียก API และคอมโพเนนต์แสดงการ์ดกับรายการสินค้า ส่วน `src/lib/modules/` เก็บสถานะหน้าจอและการดำเนินการของแต่ละฟีเจอร์ คอมโพเนนต์ทั่วไป เช่น ตัวขยายรูป อยู่ใน `src/lib/components/`

หน้า Admin และหน้าจัดสินค้าเปิดจากรายการล่าสุดของแต่ละบัญชี ซึ่ง backend เก็บไว้ใน `DATA_DIR/order-snapshots` และโหลดกลับมาหลังรีสตาร์ต Backend เริ่มซิงก์ตอนเปิดและทำซ้ำตาม `POLLING_INTERVAL` (ค่าเริ่มต้น 300 วินาที) การกดโหลดล่าสุดจากหลายหน้าร่วมใช้รอบซิงก์ที่กำลังทำงาน หากบัญชีใดตอบไม่ครบหรือเชื่อมต่อไม่ได้ หน้าเว็บยังแสดงรายการล่าสุดพร้อมสถานะซิงก์ของบัญชีนั้น เมื่อยืนยันผลครบแล้ว ระบบจะแสดงรายการใหม่ รวมถึงกรณีที่คิวว่าง ก่อนบันทึกผลจัดสินค้าโดยใช้รายการเก่า ระบบตรวจสอบกับร้านค้าอีกครั้ง

## Prerequisites

- Node.js 20+
- npm
- Playwright Chromium (`npx playwright install chromium`)

## Setup

### 1. Clone

```bash
git clone git@github.com:Ruangrits/lonely-shopee-monitor.git
cd lonely-shopee-monitor
```

### 2. Backend

```bash
cd backend
npm install
npx playwright install chromium
cp .env.example .env
```

แก้ `.env`:
```
PORT=3001
SHOPEE_USERNAME=your_shopee_username
SHOPEE_PASSWORD=your_shopee_password
POLLING_INTERVAL=300
HEADLESS=false
```

### 3. Frontend

```bash
cd frontend
npm install
```

> **Note:** Frontend ใช้ `th-lonely-universe-web-lib` จาก local path (`file:../../lonely-web-lib`) ต้องมี repo `lonely-web-lib` อยู่ที่ `../lonely-web-lib/`

## Run (Development)

เปิด 2 terminals:

**Terminal 1 — Backend:**
```bash
cd backend
npm run dev
```

รูปที่แนบตอนจัดออเดอร์เก็บใน `IMAGE_DIR` ของ `backend/.env` ค่าเริ่มต้นคือ `/Volumes/public/lonely-monitor/image-verify` ส่วน `DATA_DIR` ใช้เก็บ browser profile และสถานะออเดอร์

ตั้ง `SHIPPING_LABEL_DIR=/Volumes/public/lonely-monitor/shipping-labels` และ `PACKING_PRODUCT_NAMES_DIR=/Volumes/public/lonely-monitor/packing-product-names` ใน `backend/.env` เพื่อเก็บบน NAS ค่าเริ่มต้นคือ `DATA_DIR/shipping-labels` และ `DATA_DIR/packing-product-names` ตามลำดับ ระบบสร้างทั้งสองโฟลเดอร์เองตอนเริ่มทำงาน

ใบปะหน้าอยู่ใน `<วันที่เวลาไทย>/<บัญชี>/<โฟลเดอร์ออเดอร์>/` โดยอิงวันที่เริ่มทำใบครั้งแรก ระบบเข้ารหัสชื่อโฟลเดอร์เมื่อจำเป็นเพื่อแยกเลขออเดอร์ที่ต่างกันแค่ตัวพิมพ์บน NAS ชื่อสินค้าที่จำไว้เก็บเป็น `<บัญชี>.json` ในโฟลเดอร์ `packing-product-names` จึงลบใบปะหน้าตามวันที่ได้โดยเก็บชื่อที่จำไว้

**Terminal 2 — Frontend:**
```bash
cd frontend
npm run dev
```

เปิด browser: **http://localhost:5173**

## ส่งใบปะหน้าผ่าน LINE

ตั้งค่าใน `backend/.env` สำหรับ dev หรือ `.env` ที่ root สำหรับ Docker

- `LINE_CHANNEL_SECRET` และ `LINE_CHANNEL_ACCESS_TOKEN` ของ Messaging API channel `2012764990`
- `LINE_PUBLIC_BASE_URL` เป็น HTTPS origin ของ backend ที่ LINE เข้าถึงได้ ค่าในตัวอย่างคือ `https://mnt-api.lonelyofficial.com`
- `LINE_TARGET_ID` เป็น user ID, group ID หรือ room ID ของแชตผู้รับที่เลือก

ตั้ง Webhook URL ใน LINE Developers เป็น `https://mnt-api.lonelyofficial.com/api/line/webhook` แล้วกด Verify หลัง backend โหลด channel secret หากยังไม่ทราบ ID ปลายทาง ให้ส่ง `/label-target` ในแชตกับบอทหรือกลุ่มที่บอทอยู่ แล้วดูบรรทัด `LINE label target candidate` ใน log ของ backend เลือก ID ของแชตที่ตั้งใจและใส่ใน `LINE_TARGET_ID` จากนั้นรีสตาร์ต backend

เมื่อตั้งค่าครบ backend จะส่งรูปเข้าแชตที่กำหนดหลังบันทึก PNG ใหม่สำเร็จทุกครั้ง รวมถึงเมื่อกด **สร้างรูปใหม่** หน้า Admin แสดงว่า LINE รับข้อความแล้วหรือส่งไม่สำเร็จ และยังเปิดหรือดาวน์โหลดรูปได้หาก LINE รับข้อความไม่สำเร็จ การเปิดหรือดาวน์โหลดใบปะหน้าเดิมจะไม่ส่งข้อความเพิ่ม ลิงก์ที่ LINE ใช้รับรูปมีลายเซ็นและอายุ 24 ชั่วโมง

### คิวใบปะหน้าของ Admin

เมื่อ backend รับงานเข้าคิวแล้ว ฟอร์มจะปิดและแอดมินไปทำออเดอร์ถัดไปได้ คิวแสดงเลขออเดอร์ ร้านค้า และเหตุผลที่งานไม่สำเร็จ งานในบัญชีเดียวกันเรียงตามลำดับที่เข้าคิว และรันได้พร้อมกันสูงสุดสองบัญชี งานสร้างที่ล้มเหลวเปิดฟอร์มพร้อมข้อความเดิมได้ ถ้ามีรูปแล้วแต่ LINE ไม่รับ ให้เปิดรูปหรือส่งไฟล์เดิมอีกครั้งภายในเวลาที่ระบบแสดงปุ่มส่งซ้ำ

คิวเก็บใน `DATA_DIR/shipping-label-jobs.json` สำหรับ backend หนึ่งโปรเซส งานที่ยังรอจะทำต่อหลังรีสตาร์ต ส่วนงานที่ค้างระหว่างดำเนินการจะตรวจจากไฟล์ที่บันทึกไว้ แล้วแสดงผลหรือให้แอดมินตรวจออเดอร์ก่อนลองใหม่

## Login ครั้งแรก

1. Backend จะเปิด Chromium browser อัตโนมัติ
2. Auto-login ด้วย credentials จาก `.env`
3. ถ้า Shopee ต้อง **verify ตัวตน** (ผ่านลิงก์ SMS) — ดูหน้าต่าง Chromium ที่เปิดขึ้นมา แล้วกดลิงก์ verify
4. หลัง verify สำเร็จ — session จะถูกเก็บใน `data/browser-profile/` ครั้งต่อไปไม่ต้อง login ใหม่

### เชื่อมบัญชี Lazada Seller Center

ตั้ง `LAZADA_USERNAME` และ `LAZADA_PASSWORD` แล้วเปิด `http://localhost:3001/api/auth/lazada/status` เพื่อตรวจการล็อกอิน ระบบเก็บเซสชันไว้ใน `DATA_DIR/browser-profile-lazada` หากขึ้น `action_required` ให้เปิดหน้าต่าง Lazada เพื่อตรวจสอบหน้าเข้าสู่ระบบหรือยืนยันตัวตน แล้วโหลดสถานะอีกครั้ง ใช้ `LAZADA_HEADLESS=false` หากต้องเปิดหน้าต่าง Lazada แยกจากค่า `HEADLESS` ของ Shopee

หน้าจัดสินค้าและ Admin เปิดเมนู **คำสั่งซื้อ** ใน Lazada Seller Center แล้วอ่านคิว **ที่ต้องจัดส่ง → ที่ต้องบรรจุ** จากแท็บที่ Lazada เปิดให้ ระบบใช้ `LAZADA_ORDER_LIST_URL` เป็นทางสำรองเมื่อเปิดจากเมนูไม่สำเร็จ สถานะจัดของและรูปแนบใช้บัญชี `lazada-store` การทำใบปะหน้า Lazada ยังรอเชื่อมในขั้นถัดไป

### การทำงานพร้อมกันของ Shopee

แต่ละบัญชีมีโปรไฟล์ Chromium และคิวงานของตัวเอง งานซิงก์ใช้แท็บหลัก ส่วนงานทำใบปะหน้าเปิดแท็บชั่วคราวใน session ของบัญชีนั้น งานซิงก์และการเปิด session ใหม่ของบัญชีเดียวกันจะรอจนงาน browser ก่อนหน้าจบ งานแปลง PDF เป็น PNG ทำต่อได้หลังคืนคิว และบัญชีอื่นใช้คิวของตัวเองได้พร้อมกัน

เมื่อหลายคนเปิด Admin พร้อมกัน คำขอตรวจล็อกอินของบัญชีเดียวกันจะใช้ผลตรวจร่วมกัน หาก Shopee ขอให้ยืนยันตัวตน ระบบจะรอผลจากหน้าต่างเดิม ให้แต่ละโปรไฟล์มี backend ที่รันอยู่เพียงตัวเดียว เพราะ Chromium ล็อกโปรไฟล์ระหว่างใช้งาน

## Run (Docker — สำหรับ NAS)

```bash
cp .env.example .env
# แก้ SHOPEE_USERNAME + SHOPEE_PASSWORD

docker compose up -d --build
```

Docker จะใช้โฟลเดอร์รูปจาก `NAS_IMAGE_DIR` ใน `.env` บน Docker host ค่าเริ่มต้นคือ `/Volumes/public/lonely-monitor/image-verify` ถ้ารัน Docker บน NAS โดยตรง ให้ใช้พาธจริงบน NAS และให้โฟลเดอร์นั้นมีอยู่ก่อนรัน Compose

Docker ใช้ `NAS_PACKING_STORAGE_DIR` ใน `.env` เพื่อเมานต์โฟลเดอร์แม่ ค่าเริ่มต้นคือ `/Volumes/public/lonely-monitor` โฟลเดอร์แม่ต้องพร้อมใช้งานบน Docker host ก่อนรัน Compose แล้ว backend จะสร้าง `shipping-labels` และ `packing-product-names` เมื่อยังไม่มี สำหรับการย้ายจาก volume เดิม backend จะคัดลอกประวัติหนึ่งครั้งและเก็บต้นฉบับไว้เป็นสำรอง

| Service | URL | Description |
|---------|-----|-------------|
| Frontend | `http://NAS_IP:5173` | หน้าเว็บ dashboard |
| Backend API | `http://NAS_IP:3001` | REST API |
| noVNC | `http://NAS_IP:6080/vnc.html` | ดู browser เมื่อต้อง verify |

### Session หมดอายุบน Docker

1. หน้าเว็บแสดง "ยังไม่ได้เชื่อมต่อ"
2. เปิด `http://NAS_IP:6080/vnc.html` → เห็น Chromium
3. Backend auto-login → ถ้าต้อง verify → กดลิงก์ใน noVNC
4. กลับมาใช้งานปกติ

## API Endpoints

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/auth/status` | เช็คสถานะ login (auto-login ถ้ายังไม่ได้) |
| GET | `/api/orders/summary` | ดึง cached data |
| POST | `/api/orders/refresh` | Trigger ดึงข้อมูลใหม่จาก Shopee |
| GET | `/api/settings/polling` | สถานะ auto-polling |
| POST | `/api/settings/polling/start` | เริ่ม auto-polling |
| POST | `/api/settings/polling/stop` | หยุด auto-polling |
| PATCH | `/api/settings/interval` | ตั้ง polling interval (วินาที) |

## Project Structure

```
lonely-shopee-monitor/
├── backend/                 Node.js + Express + Playwright
│   ├── src/
│   │   ├── domain/          Types + Interfaces (Clean Architecture)
│   │   ├── usecases/        Business logic
│   │   ├── infrastructure/  Shopee gateway, cache, scheduler
│   │   └── routes/          HTTP endpoints
│   ├── Dockerfile
│   └── .env
├── frontend/                Svelte 5 + SvelteKit
│   ├── src/
│   │   └── lib/
│   │       ├── app/         Root component
│   │       ├── core/        API service
│   │       └── modules/     Dashboard + components
│   └── Dockerfile
├── docker-compose.yml
└── README.md
```
