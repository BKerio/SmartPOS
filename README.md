<div align="center">

<img src="frontend/src/assets/logo-wide.png" alt="Better Forks" height="90" />

# Better Forks SmartPOS

A cafeteria point-of-sale system for schools. Students pay for meals from a prepaid wallet, parents top
up that wallet with **M-Pesa**, and the restaurant team runs sales, the kitchen, stock and finances from
one place.

![Node.js](https://img.shields.io/badge/Node.js-20%2B-339933?logo=node.js&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178C6?logo=typescript&logoColor=white)
![Fastify](https://img.shields.io/badge/Fastify-5-000000?logo=fastify&logoColor=white)
![Prisma](https://img.shields.io/badge/Prisma-6-2D3748?logo=prisma&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-Supabase-4169E1?logo=postgresql&logoColor=white)
![React](https://img.shields.io/badge/React-18-61DAFB?logo=react&logoColor=black)
![Vite](https://img.shields.io/badge/Vite-5-646CFF?logo=vite&logoColor=white)
![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-3-06B6D4?logo=tailwindcss&logoColor=white)
![Socket.IO](https://img.shields.io/badge/Socket.IO-4-010101?logo=socket.io&logoColor=white)
![.NET](https://img.shields.io/badge/.NET-8-512BD4?logo=dotnet&logoColor=white)

![SmartPOS admin dashboard](docs/images/dashboard.png)

</div>

---

## Table of contents

- [Overview](#overview)
- [Who uses it](#who-uses-it)
- [Architecture](#architecture)
- [Payment flows](#payment-flows)
- [Tech stack](#tech-stack)
- [Project structure](#project-structure)
- [Getting started](#getting-started)
- [Configuration](#configuration)
- [Exposing webhooks locally](#exposing-webhooks-locally)
- [API overview](#api-overview)
- [Real-time events](#real-time-events)
- [Data model](#data-model)
- [Frontend routes](#frontend-routes)
- [Deploying](#deploying)
- [Maintenance scripts](#maintenance-scripts)
- [Troubleshooting](#troubleshooting)

---

## Overview

**Wallets and payments**

- Every student has a wallet. Parents top it up from their phone with an M-Pesa prompt (STK push), and
  the money appears in the wallet as soon as M-Pesa confirms it.
- Payments made straight to the till (Buy Goods, or bank-to-till) are picked up automatically through
  KopoKopo webhooks and can be matched to a student by finance.
- Parents can set daily and weekly spending limits and freeze a wallet.

**Selling food**

- At the counter, staff sell from the POS. A student pays from their wallet (PIN or fingerprint);
  visitors pay cash or M-Pesa.
- Students can also order themselves at the self-service kiosk.
- Food served now and paid later goes on a **sales invoice**, which names the waiter who served it so
  unpaid bills can be followed up. Invoices can be paid in cash, by M-Pesa code or by M-Pesa prompt.

**Kitchen and stock**

- Menu items have recipes. Every sale deducts the ingredients it used from the store.
- Procurement records every purchase into the store and every issue out of it, with a running stock
  card per item.
- Cooked batches track how many portions were made and sold.

**Running the business**

- The **daily report** shows sales, money collected, ingredients used and their cost, purchases and
  margin for any day.
- **Collections** lists every payment (M-Pesa, cash, wallet) for reconciliation.
- Staff clock in and out with a fingerprint at the attendance terminal.
- Parents get SMS messages (welcome, top-ups) and admins can send SMS campaigns.
- Every important action is recorded in the audit log, and the whole database can be backed up and
  restored from the admin pages.

---

## Who uses it

| Role | What they do |
|---|---|
| **Admin** | Everything: students, parents, staff, settings, reports, SMS campaigns, backups |
| **Restaurant staff** | POS, invoices, kiosk, menu and recipes, kitchen and stock |
| **Finance** | Collections, invoices, expenses, receipts, daily report, M-Pesa allocation |
| **Parent** | Top up and manage their children's wallets |
| **Student** | See their wallet and purchase history, order food |

---

## Architecture

```mermaid
flowchart LR
    subgraph Web["React web app (Vite :5173)"]
        UI[Admin · POS · Kiosk<br/>Finance · Parent · Student]
    end

    subgraph API["Fastify API (:5000)"]
        MOD["/api/* modules<br/>auth · wallet · pos · invoices<br/>inventory · procurement · reports …"]
        K2S[kopokopo.service<br/>token cache · HMAC]
        IO((Socket.IO))
    end

    subgraph PC["Counter / enrolment PC"]
        FP[FingerprintScanner<br/>.NET 8 :17890]
        ZK[ZKTeco USB reader]
    end

    DB[(PostgreSQL<br/>via Prisma)]
    K2[KopoKopo API]
    SMS[Advanta SMS]
    PHONE[Parent's phone]

    UI -- REST --> MOD
    UI <-- websocket --> IO
    UI -- capture / match --> FP --> ZK
    MOD --> DB
    MOD --> K2S --> K2
    MOD --> SMS
    K2 -. STK prompt .-> PHONE
    K2 -- callback / webhook --> MOD
    MOD -- emit --> IO
```

---

## Payment flows

### Parent wallet top-up (STK push)

```mermaid
sequenceDiagram
    autonumber
    participant U as Parent (browser)
    participant A as API
    participant K as KopoKopo
    participant P as Phone
    participant D as PostgreSQL

    U->>A: POST /api/kopokopo/stkpush {phone, amount, studentId}
    A->>K: POST /oauth/token (only if the cached token expired)
    A->>K: POST /api/v1/incoming_payments
    K-->>A: 201 Created, Location: <status URL>
    A->>D: insert KopoPayment {status: pending, purpose: wallet_topup}
    A-->>U: {location, paymentId}
    U->>A: socket emit join_kopokopo {location}
    K->>P: STK prompt
    P->>K: parent enters PIN
    K->>A: POST /api/kopokopo/payment/callback (X-KopoKopo-Signature)
    A->>A: verify HMAC-SHA256(rawBody, API_KEY)
    A->>D: mark payment success, credit the wallet once
    A-->>U: socket kopokopo_update {status, amount, ...}
    Note over U,A: If no event arrives, the page can poll<br/>GET /api/kopokopo/status?location=...
```

The same flow is used for POS sales to visitors (`purpose: pos_sale`) and for invoice payments
(`purpose: invoice_payment`); the callback completes the sale or records the invoice payment instead of
crediting a wallet.

### Direct till payment (Buy Goods)

```mermaid
sequenceDiagram
    autonumber
    participant P as Payer
    participant K as KopoKopo
    participant A as API
    participant D as PostgreSQL
    participant F as Finance (browser)

    P->>K: pays the till from the M-Pesa menu
    K->>A: POST /api/kopokopo/webhooks (buygoods_transaction_received)
    A->>D: upsert KopoPayment by reference
    A-->>F: socket kopokopo_webhook / collections:updated
    F->>A: POST /api/kopokopo/:id/allocate {studentId}
    A->>D: credit the student's wallet
```

---

## Tech stack

| Layer | Technology |
|---|---|
| **Backend** | Node.js 20, Fastify 5, TypeScript, Prisma 6, Socket.IO 4, tsx (dev) |
| **Database** | PostgreSQL (Supabase) |
| **Frontend** | React 18, TypeScript, Vite 5, Tailwind CSS 3, React Router 6, Recharts, socket.io-client |
| **Payments** | KopoKopo (K2 Connect) for M-Pesa STK push and till webhooks |
| **Messaging** | Advanta SMS, SMTP for password-reset emails |
| **Fingerprints** | `FingerprintScanner`: a small .NET 8 HTTP service for ZKTeco USB readers (e.g. ZK9500) |
| **Hosting** | Ubuntu server, nginx, pm2, deployed by GitHub Actions |

---

## Project structure

```text
.
├── backend/
│   ├── prisma/schema.prisma        # Database schema
│   ├── src/
│   │   ├── server.ts               # Entry point
│   │   ├── app.ts                  # Fastify app, CORS, body parsing, route registration, /health
│   │   ├── lib/                    # env loading, socket server, http helpers
│   │   ├── middleware/auth.ts      # JWT auth and role checks
│   │   ├── modules/                # One folder per API area (*.routes.ts)
│   │   │   ├── auth  admin  backup  users  students  parents
│   │   │   ├── wallet  pos  invoices  menu  inventory  procurement
│   │   │   ├── finance  reports  kopokopo  campaigns
│   │   │   └── attendance  fingerprint-scanner  audit
│   │   └── services/               # Business logic: kopokopo, sms, inventory deduction,
│   │                               #   receipts, backups, audit, wallet PINs …
│   ├── scripts/                    # One-off maintenance scripts (run with tsx)
│   └── ecosystem.config.cjs        # pm2 config for production
│
├── frontend/
│   └── src/
│       ├── App.tsx                 # Route table with role guards
│       ├── pages/
│       │   ├── admin/              # Students, parents, staff, campaigns, data management
│       │   ├── restaurant/         # POS, menu, recipes, inventory, procurement, production
│       │   ├── finance/            # Collections, invoices, daily report, expenses, receipts
│       │   ├── parent/             # Top-up, wallet limits, history
│       │   ├── student/            # Wallet, history, ordering
│       │   ├── order/              # Self-service kiosk
│       │   └── attendance/         # Fingerprint clock-in terminal and reports
│       ├── components/  context/  services/  lib/
│       └── assets/
│
├── FingerprintScanner/             # .NET 8 service for the ZKTeco USB reader
├── scripts/
│   ├── deploy.sh                   # Production deploy (run on the server)
│   └── start-local.ps1 / .bat      # Start the API, web app and scanner locally on Windows
├── docs/                           # Screenshots and the kitchen inventory guide (PDF)
└── .github/workflows/deploy.yml    # Build check + deploy on push to master
```

---

## Getting started

### Prerequisites

- **Node.js 20+** and npm
- A **PostgreSQL** database (the project uses Supabase; any Postgres works)
- A **KopoKopo** application (sandbox for development): [developers.kopokopo.com](https://developers.kopokopo.com)
- Optional: **.NET 8 SDK** and a ZKTeco USB reader for fingerprints
- Optional: a tunnelling tool (ngrok, Cloudflare Tunnel) to receive M-Pesa callbacks locally

### 1. Install

```bash
cd backend && npm install
cd ../frontend && npm install
```

### 2. Configure

```bash
cp backend/.env.example backend/.env
cp frontend/.env.example frontend/.env
```

Fill in the values (see [Configuration](#configuration)).

### 3. Create the database tables

```bash
cd backend
npx prisma db push
```

### 4. Run

```bash
# Terminal 1: API on http://localhost:5000
cd backend
npm run dev

# Terminal 2: web app on http://localhost:5173
cd frontend
npm run dev

# Terminal 3 (optional): fingerprint scanner on http://127.0.0.1:17890
cd FingerprintScanner
dotnet run
```

On Windows, `.\scripts\start-local.ps1` opens all three in separate windows.

Check the API with `curl http://localhost:5000/health`. It returns `200 {status: "ok"}` when the
database is reachable and `503 {status: "degraded"}` when it isn't.

### 5. Register KopoKopo webhooks (one-time)

Once `KOPOKOPO_WEBHOOK_URL` points at a public URL, sign in as admin or finance and call
`POST /api/kopokopo/subscribe-webhooks`. This subscribes the till to:

`buygoods_transaction_received` · `buygoods_transaction_reversed` · `b2b_transaction_received` ·
`settlement_transfer_completed` · `customer_created`

### 6. Production build

```bash
cd backend  && npm run build && npm start   # runs dist/server.js
cd frontend && npm run build                 # static output in frontend/dist
```

---

## Configuration

### `backend/.env`

| Variable | Required | Notes |
|---|:-:|---|
| `PORT` | | Defaults to `5000`. |
| `FRONTEND_URL` | ✅ | Public site URL. Allowed by CORS and used in login links sent by SMS and email. |
| `DATABASE_URL` | ✅ | Postgres connection used by the app. On Supabase, use the **session pooler** (port 5432). |
| `DIRECT_URL` | ✅ | Direct connection, used only by `prisma db push` / `migrate`. |
| `JWT_SECRET` | ✅ | Signs login tokens. |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | | Supabase client (file storage). |
| `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD`, `SEED_ADMIN_NAME` | | First admin account. |
| `KOPOKOPO_BASE_URL` | ✅ | `https://sandbox.kopokopo.com` or the production URL. |
| `KOPOKOPO_CLIENT_ID`, `KOPOKOPO_CLIENT_SECRET` | ✅ | OAuth credentials. |
| `KOPOKOPO_API_KEY` | ✅ | Also the HMAC secret used to verify callback signatures. |
| `KOPOKOPO_TILL_NUMBER` | ✅ | The till STK pushes are sent to. |
| `KOPOKOPO_CALLBACK_URL` | ✅ | Public HTTPS URL ending in `/api/kopokopo/payment/callback`. |
| `KOPOKOPO_WEBHOOK_URL` | ✅ | Public HTTPS URL ending in `/api/kopokopo/webhooks`. |
| `ADVANTA_SMS_URL`, `ADVANTA_API_KEY`, `ADVANTA_PARTNER_ID`, `ADVANTA_SHORTCODE` | | Advanta SMS for parent messages and campaigns. |
| `MAIL_HOST`, `MAIL_PORT`, `MAIL_USERNAME`, `MAIL_PASSWORD`, `MAIL_ENCRYPTION`, `MAIL_FROM_ADDRESS` | | SMTP for password-reset emails. |
| `FINGERPRINT_SCANNER_URL` | | Scanner service reachable from the API (used for enrolment). |
| `LOG_LEVEL` | | Fastify log level, default `info`. |

### `frontend/.env`

| Variable | Notes |
|---|---|
| `VITE_API_URL` | API base, e.g. `http://localhost:5000/api` |
| `VITE_SOCKET_URL` | Socket.IO server, e.g. `http://localhost:5000` |
| `VITE_FINGERPRINT_SCANNER_URL` | Local scanner service, e.g. `http://127.0.0.1:17890` |
| `VITE_TILL_NUMBER` | Optional. Lipa na M-Pesa till printed on receipts. |

`VITE_*` values are baked in at build time, so rebuild the frontend after changing them.

> **Never commit `.env` files.** They are in `.gitignore`, and the deploy never touches the server's
> copies. Rotate any credentials that have been pushed.

---

## Exposing webhooks locally

KopoKopo must be able to reach your machine to confirm payments:

```bash
ngrok http 5000
```

Put the HTTPS forwarding URL into `KOPOKOPO_CALLBACK_URL` and `KOPOKOPO_WEBHOOK_URL`, restart the API,
then run `subscribe-webhooks` again. Free ngrok URLs change on every restart.

---

## API overview

All routes live under `/api` and, apart from login and the payment callbacks, need a JWT
(`Authorization: Bearer <token>`). Each prefix maps to a folder in `backend/src/modules`.

| Prefix | What it covers |
|---|---|
| `/api/auth` | Login, registration, password reset |
| `/api/admin`, `/api/admin/backup` | Settings, dashboards, database backup and restore |
| `/api/students`, `/api/parents`, `/api/users` | People and accounts |
| `/api/wallet` | Balance, history, deposits and adjustments |
| `/api/pos` | Wallet and cash sales, kiosk orders, student orders, receipts, sales summary |
| `/api/invoices` | Sales invoices, payments, waiters |
| `/api/menu` | Categories, items, recipes |
| `/api/inventory`, `/api/procurement` | Store items, stock movements, purchases, issues, suppliers |
| `/api/finance`, `/api/reports` | Collections, expenses, daily report |
| `/api/kopokopo` | M-Pesa payments (below) |
| `/api/attendance`, `/api/fingerprint-scanner` | Staff clock-in, fingerprint enrolment |
| `/api/audit` | Audit log |
| `/api/campaigns` | SMS campaigns |
| `/health` | API and database health (no auth) |

### M-Pesa (KopoKopo)

| Method | Path | Description |
|---|---|---|
| `POST` | `/api/kopokopo/stkpush` | Start an STK push for a wallet top-up, POS sale or invoice payment. |
| `GET` | `/api/kopokopo/status?location=` | Ask KopoKopo for the current status of a payment. |
| `POST` | `/api/kopokopo/payment/callback` | STK result from KopoKopo. Signature-checked. |
| `POST` | `/api/kopokopo/webhooks` | Till events (Buy Goods, bank-to-till, reversals). |
| `POST` | `/api/kopokopo/subscribe-webhooks` | Register the till's webhook subscriptions (admin/finance). |
| `GET` | `/api/kopokopo/webhook-status` | Check the webhook setup. |
| `GET` | `/api/kopokopo/search` | Find payments by code, phone or amount. |
| `POST` | `/api/kopokopo/:id/allocate` | Credit a till payment to a student's wallet. |
| `POST` | `/api/kopokopo/register-manual` | Record an M-Pesa payment by its code. |
| `POST` | `/api/kopokopo/reconcile`, `/reconcile-pos` | Re-check pending payments and complete paid POS sales. |
| `GET` | `/api/kopokopo/transactions` | Recent M-Pesa transactions. |

---

## Real-time events

The web app connects to `VITE_SOCKET_URL` and joins a room for the payment it started.

| Direction | Event | Purpose |
|---|---|---|
| client → server | `join_kopokopo` `{ location }` | Follow one M-Pesa payment |
| server → clients | `kopokopo_update` | STK push result (success, failed, reversed) |
| server → clients | `kopokopo_webhook` | A till event arrived |
| server → clients | `collections:updated` | Collections figures changed; refresh the page |
| server → clients | `campaign:progress` | SMS campaign sending progress |

---

## Data model

The schema is in [backend/prisma/schema.prisma](backend/prisma/schema.prisma). The main tables:

| Area | Models |
|---|---|
| **People** | `Admin`, `User` (restaurant and finance staff), `Parent`, `Student`, `PasswordReset` |
| **Wallets** | `WalletTransaction` |
| **Sales** | `PosTransaction`, `PosTransactionItem`, `SalesInvoice`, `SalesInvoiceItem`, `InvoicePayment` |
| **Menu and kitchen** | `MenuCategory`, `MenuItem`, `MenuItemIngredient` (recipes), `ProductionBatch` |
| **Stock** | `InventoryItem`, `StockMovement`, `Supplier` |
| **Money** | `KopoPayment`, `Expense` |
| **Other** | `StaffAttendance`, `AuditEvent`, `SmsCampaign`, `SmsCampaignRecipient` |

**`KopoPayment`** holds every M-Pesa payment, whichever way it came in:

| Field | Notes |
|---|---|
| `location`, `reference` | KopoKopo status URL and resource id. Both unique, so retried callbacks don't duplicate. |
| `status` | `pending` · `success` · `failed` · `reversed` |
| `purpose` | `wallet_topup` · `pos_sale` · `invoice_payment` · `general` |
| `transactionReference` | M-Pesa receipt code |
| `studentId`, `invoiceId`, `posTransactionId` | What the payment was for |
| `walletCredited`, `posCompleted` | Guards so a payment is applied only once |
| `allocatedBy`, `allocatedAt` | Who matched a till payment to a student, and when |
| `rawPayload` | Full callback body, kept for auditing |

---

## Frontend routes

| Path | Page | Roles |
|---|---|---|
| `/` | Admin dashboard | admin |
| `/students`, `/parents`, `/staffs` | Manage people | admin |
| `/reports`, `/audit-logs`, `/settings`, `/campaigns`, `/data-management` | Admin tools | admin |
| `/pos` | POS terminal | restaurant |
| `/menu-management/*` | Menu, recipes, categories | restaurant |
| `/inventory`, `/suppliers`, `/production` | Store and kitchen | admin, restaurant, finance |
| `/procurement`, `/invoices`, `/daily-report` | Purchases, invoices, daily report | admin, restaurant, finance |
| `/finance`, `/expenses`, `/receipts` | Finance tools | finance |
| `/collections` | All payments | admin, finance |
| `/parent-dashboard`, `/parent/topup`, `/parent/wallet`, `/parent/history` | Parent pages | parent |
| `/pay-kopokopo` | M-Pesa payment | parent, admin, restaurant, finance |
| `/student/wallet`, `/student/history`, `/student/order` | Student pages | student |
| `/kiosk` | Self-service ordering | public (counter screen) |
| `/attendance` | Fingerprint clock-in terminal | public (terminal) |

---

## Deploying

Pushing to `master` deploys automatically ([.github/workflows/deploy.yml](.github/workflows/deploy.yml)).
It can also be re-run from the **Actions** tab without a new commit.

```mermaid
flowchart LR
    A[push to master] --> B[Build check<br/>API + web app]
    B -->|passes| C[SSH to server<br/>checkout that commit]
    C --> D[scripts/deploy.sh]
    D --> E[1 · pg_dump backup]
    E --> F[2 · apply schema changes<br/>refuses destructive ones]
    F --> G[3 · build API and web app]
    G --> H[4 · pm2 restart + health check]
```

If anything fails before the restart, the live site keeps running the previous version. The web app is
built into a separate folder and swapped in only when the build succeeds. The last five database
backups are kept in `~/backups`.

The deploy script accepts a few options as environment variables:

| Variable | Effect |
|---|---|
| `SKIP_PULL=1` | Code is already at the right commit (the workflow sets this) |
| `SKIP_DB_BACKUP=1` | Skip the `pg_dump` (not recommended) |
| `ALLOW_DESTRUCTIVE_SCHEMA=1` | Apply schema changes that drop tables or columns, after a manual review |

The server's own settings (`backend/.env`, `backend/.env.local`, `frontend/.env`) are never stored in
git and are not touched by a deploy.

---

## Maintenance scripts

One-off scripts in [backend/scripts](backend/scripts) are run with `npx tsx scripts/<name>.ts` from
`backend/`. Read a script before running it against production; most change data.

| Script | Purpose |
|---|---|
| `backup-export.ts`, `backup-restore.ts` | Export or restore the database outside the admin pages |
| `credit-wallet.ts` | Credit a student's wallet by hand |
| `link-topups.ts` | Link M-Pesa top-ups to students |
| `dedupe-kopo-payments.ts`, `dedupe-fingerprints.ts` | Remove duplicate records |
| `audit-till-day.ts` | Compare a day's till payments with what was recorded |
| `set-default-wallet-pins.ts` | Give students without a PIN a default one |

---

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| STK prompt arrives, but the page never updates | The callback URL isn't publicly reachable, or the ngrok URL changed. Check the API logs for callback lines. |
| `401 Invalid signature` on callbacks | `KOPOKOPO_API_KEY` doesn't match the KopoKopo app that sent the request. |
| Till payments don't appear in Collections | Webhooks aren't subscribed, or `KOPOKOPO_WEBHOOK_URL` changed. Run `subscribe-webhooks` again and check `webhook-status`. |
| `/health` returns `503` | The API can't reach the database. Check `DATABASE_URL`. |
| CORS or socket handshake errors | The site's origin isn't `FRONTEND_URL` or one of the local defaults. |
| Fingerprint scanner not found | The `FingerprintScanner` service isn't running, or `VITE_FINGERPRINT_SCANNER_URL` is wrong. On "Access denied", run `FingerprintScanner/register-url.ps1` as administrator. |
| Deploy stops at the schema step | The change would drop data. Review it, then deploy by hand with `ALLOW_DESTRUCTIVE_SCHEMA=1`. |
