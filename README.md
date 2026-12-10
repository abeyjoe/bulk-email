# Bulk Email | Enterprise Campaign & Delivery Platform

**Bulk Email** is a high-throughput bulk email management platform architected to distribute large email campaigns (50,000 to 500,000+ recipients) through external cloud delivery infrastructure (Amazon SES) while protecting domain reputation, preventing server overloads, and strictly complying with CAN-SPAM and international data privacy regulations.

---

## 1. Architectural Highlights

- **Decoupled Asynchronous Engine:** Web application and background email workers operate as separate, independently scalable services.
- **Persistent Message Queue:** Backed by Amazon SQS (production) and PostgreSQL durable queue with row-level locks (`SELECT ... FOR UPDATE SKIP LOCKED`).
- **Global Rate Limiter:** Centralized token-bucket rate limiter enforces an account-wide sending quota (default: 2–5 msgs/sec up to 14 msgs/sec) across all concurrent workers.
- **Streaming Parser (50,000+ Records):** Non-blocking CSV and XLSX parser processes tens of thousands of records in chunks of 1,000 with deduplication and email format validation.
- **Automated Anti-Abuse Circuit Breaker:** Dispatches are paused immediately if hard bounces reach 5.0% or spam complaints reach 0.10%.
- **Permanent Suppression System:** Automatic exclusion of hard bounces, spam complaints, and RFC 8058 one-click unsubscribes prior to enqueueing.
- **Delivery providers:** Configure live SMTP or API accounts under **Providers**. The mock adapter is used by automated tests.

---

## 2. Technology Stack

| Layer | Technology |
|---|---|
| **Frontend** | React 18, Vite, TypeScript, Tailwind CSS, Lucide Icons, Recharts |
| **Backend** | Node.js, Express, TypeScript, Prisma ORM |
| **Database** | PostgreSQL 17 |
| **Message Queue** | Amazon SQS / PostgreSQL Persistent Queue |
| **Workers** | Independent Worker Processes (`worker-runner.js`) / AWS ECS Fargate |
| **Email Delivery** | Custom SMTP (including Postfix), Amazon SES, Brevo, and Mailchimp |
| **Authentication** | JWT with Role-Based Access Control (`ADMIN`, `MANAGER`, `VIEWER`) |
| **Containers** | Docker, Docker Compose, AWS ECS Task Definitions |

---

## 3. Startup and handover

These steps run the app on Windows with PostgreSQL in Docker and the API, frontend, and worker in separate PowerShell windows. Keep all three application windows open while using the app.

### 1. Start PostgreSQL

Install Node.js 22 or newer and Docker Desktop, open Docker Desktop, and wait for its Linux engine to start. Open PowerShell in the project root.

If you are taking over the existing Windows setup, start its database container:

```powershell
docker start bulk-email-postgres-dev
docker exec bulk-email-postgres-dev pg_isready
```

For a fresh setup, replace `YOUR_LOCAL_DB_PASSWORD` with a new local password and run this once:

```powershell
$env:POSTGRES_PASSWORD = 'YOUR_LOCAL_DB_PASSWORD'
docker run -d --name bulk-email-postgres-dev --restart unless-stopped --publish 127.0.0.1:5433:5432 --volume bulk-email-dev-data:/var/lib/postgresql/data --env POSTGRES_USER=postgres --env POSTGRES_DB=bulk_email --env POSTGRES_PASSWORD postgres:17-alpine
Remove-Item Env:POSTGRES_PASSWORD
docker exec bulk-email-postgres-dev pg_isready
```

Repeat the last command until it reports `accepting connections`. Windows connects on port **5433**. PostgreSQL reports port **5432** inside the container.

### 2. Configure the backend and initialize the database

Use the existing `backend/.env` if you are taking over the current setup. Obtain it through the team’s secret-sharing channel if needed. For a fresh setup, create the file from [backend/.env.example](backend/.env.example) and set these values:

```dotenv
DATABASE_URL="postgresql://postgres:YOUR_LOCAL_DB_PASSWORD@127.0.0.1:5433/bulk_email?schema=public"
NODE_ENV=development
PORT=4000
FRONTEND_URL="http://127.0.0.1:3000"
JWT_SECRET="replace-with-a-generated-secret"
QUEUE_DRIVER=database
START_EMBEDDED_WORKER=false
```

Use the same database password as step 1 and URL-encode any special characters in the password. Generate a JWT secret with `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`. Keep real credentials out of Git. The API loads `backend/.env`. Prisma also reads it when run from `backend`.

From the project root, run:

```powershell
Set-Location backend
npm.cmd ci
npm.cmd run db:push
npm.cmd run db:seed
```

Run `db:seed` for a fresh development database. It creates the local login accounts and sample data. On an existing environment, use its existing accounts and review schema changes before applying them. Seeding does not reset an existing password.

### 3. Start the backend API

In the same `backend` window:

```powershell
npm.cmd run dev
```

Once the API starts, open [API health](http://127.0.0.1:4000/api/v1/system/health). Expect `"status":"healthy"`, which also checks the database connection.

### 4. Start the frontend

In a second PowerShell window opened at the project root:

```powershell
Set-Location frontend
npm.cmd ci
node node_modules/vite/bin/vite.js --host 127.0.0.1 --strictPort
```

Open [http://127.0.0.1:3000](http://127.0.0.1:3000). Vite forwards API requests to port **4000**.

### 5. Log in

On a freshly seeded local database, use the development administrator account:

- **Email** `admin@bulkemail.cloud`
- **Password** `AdminSecure2026!`

For an existing or production database, use the account supplied by the outgoing administrator through the team’s secret-sharing channel. The default credentials are for local development.

### 6. Start the background worker

Before starting the worker on an existing database, open **Campaigns** and check for campaigns that are already running. The worker will pick up their pending jobs. Pause any campaign that should stay on hold.

In a third PowerShell window opened at the project root:

```powershell
Set-Location backend
npm.cmd run dev:worker
```

Look for `Connected successfully to PostgreSQL` and `Successfully initialized` in the worker logs. Keep `START_EMBEDDED_WORKER=false` for this setup so the API does not also start its own worker.

### 7. Verify the email provider

1. In the app, open **Providers**. Select the existing SMTP account or choose **Connect Provider → Custom SMTP**.
2. For the existing Windows SMTP configuration, the verified endpoint was `mail.privateemail.com:465` with implicit TLS and mailbox credentials. Retrieve credentials through the team’s secret-sharing channel.
3. Click **Test Connection**. This checks SMTP connectivity and authentication without sending a message.
4. When a live test is authorized, open a draft and choose **Send Test Email**. Select the SMTP provider explicitly, use a From address authorized by that provider, and enter one inbox you control. Confirm receipt there before launching any campaign.

### InterServer deployment

On a VPS with PostgreSQL and Postfix already installed and configured as system services, start them and check their status:

```bash
sudo systemctl start postgresql postfix
sudo systemctl is-active postgresql postfix
pg_isready
```

When the API and worker run **directly on the InterServer VPS**, configure the SMTP provider to use its trusted Postfix listener at `127.0.0.1:25`. Leave SMTP credentials blank only for that trusted local listener. Postfix already signed the successful direct Gmail test. On Windows or inside a container, loopback refers to that machine or container, so use an SMTP endpoint reachable from the worker.

Set production `DATABASE_URL`, `JWT_SECRET`, and a public HTTPS `FRONTEND_URL` in the backend environment. Route `/api` from the HTTPS reverse proxy to the backend and serve the frontend’s `dist` directory. Build with `npm ci && npm run build` in each project directory. Run `npm start` for the backend and `npm run worker` for the separate worker under your service manager, with `START_EMBEDDED_WORKER=false`. Verify health, login, SMTP, and the public unsubscribe links before resuming live campaigns.

### Common startup issues

| Symptom | What to check |
|---|---|
| Prisma `P1001` | Start Docker Desktop and the database container. Confirm `backend/.env` uses the mapped host port and `pg_isready` reports ready. |
| Login page loads, but login fails | Check API health on port 4000. Seed only if this is a fresh development database. For an existing database, confirm the account and password with its administrator. |
| Jobs stay queued | Check campaign status and worker logs, then verify the enabled SMTP provider. Paused campaigns require an explicit resume. |
| SMTP `ECONNREFUSED 127.0.0.1:25` on Windows | The Windows worker is reaching its own loopback. Use the reachable SMTP provider or run the worker on the VPS with Postfix. |

On Windows, press **Ctrl+C** in the worker, API, and frontend terminals to stop them. To stop PostgreSQL while keeping its data, run `docker stop bulk-email-postgres-dev`.

---

## 4. Documentation Directory

- [Architecture & Lessons Learned](docs/ARCHITECTURE_AND_LESSONS_LEARNED.md): Detailed comparison against the previous suspended Namecheap setup.
- [Production Deployment Guide](docs/DEPLOYMENT_GUIDE.md): AWS ECS Fargate, RDS, SQS, SES, and Cloudflare DNS setup (SPF, DKIM, DMARC).
- [API Documentation](docs/API_DOCUMENTATION.md): Complete REST endpoint reference.
- [Administrator Manual](docs/ADMINISTRATOR_MANUAL.md): User guide for recipient imports, campaign authoring, and monitoring.
- [Testing & Verification](docs/TESTING_AND_VERIFICATION.md): Test suite execution and safe SES mailbox simulator usage.

---

## 5. License

Proprietary & Confidential. All rights reserved.
