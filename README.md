# AuditFlow

A complete audit-management MVP for manager and doctor workflows. It includes protected role-based access, dashboards, confirmed Excel imports, assignment and reassignment history, doctor management, the audit/review workspace, supporting-evidence uploads, configurable master data, CSV reports, analytics, notifications, settings, and an audit trail.

## Run locally

```bash
npm install
npm run dev
```

Open `http://localhost:5173` and sign in with one of the initial accounts:

- Manager: `manager@auditflow.in` / `Audit@123`
- Doctor: `doctor@auditflow.in` / `Audit@123`

Change these credentials in `.env` before deployment.

### PostgreSQL and Redis

The production data schema and session infrastructure are included. Start the local services with:

```bash
docker compose up -d
```

Copy `.env.example` to `.env`, expose its variables to the Node process, then initialize the database:

```bash
npm run db:generate
npm run db:deploy
npm run db:seed
```

When `DATABASE_URL` is configured, authentication reads hashed users and account-lockout state from PostgreSQL. When `REDIS_URL` is configured, sessions are shared through Redis. Without those variables the application deliberately uses JSON data and memory sessions for zero-configuration development only. Production startup fails if a configured PostgreSQL database cannot be reached.

For a production build:

```bash
npm run build
npm start
```

Open `http://localhost:4000`.

## File storage

Copy `.env.example` to `.env` and add all three Cloudinary settings to enable Cloudinary:

```env
CLOUDINARY_CLOUD_NAME=your_cloud_name
CLOUDINARY_API_KEY=your_api_key
CLOUDINARY_API_SECRET=your_api_secret
```

If any credential is absent, uploads are stored automatically in `storage/uploads/` and served from `/uploads`. The active provider is available from `GET /api/health` and is visible in the server startup log.

## How the audit flow works

1. **Upload cases into an audit type.** Audit types: Medical, Mortality, Tele, Pre Auth, CPD, Hospital Case. Use *Audit types → Upload cases* and choose the type. New cases start as unassigned.
2. **Split by count.** Open an audit type and choose *Assign unassigned cases*. Enter how many cases each doctor gets (e.g. 1500 and 500), plus a due date. You can limit the split to cases from one year or month. Cases are handed out oldest case date first.
3. **Rebalance.** On the type page, *Move* takes a number of a doctor's **not-started** cases and gives them to other doctors. Cases a doctor has started, submitted or had approved never move.
4. **Track live.** Every change is pushed to all open browsers immediately (the "Live" dot in the top bar). All numbers are calculated from the cases themselves, so the manager and doctor screens always agree:
   - cases = unassigned + pending (with a doctor) + done (submitted + approved)
   - overdue = past its due date and not done
5. **Doctors** see only their own cases, their share of each audit type (e.g. "1,500 of 2,000"), their assignments with due dates, and only the notifications meant for them.

6. **Needs attention.** Both dashboards list what to do next, most urgent first, each with a one-click action: overdue cases per doctor, audits waiting for review, unassigned cases per type (manager); overdue, returned and due-soon cases (doctor).
7. **Review.** The *Review* page lists every submitted audit, oldest first, with bulk approve and bulk return. Returning always needs a reason, which the doctor sees on the case.
8. **Work through a queue.** On a case, doctors can *Submit & next* and managers can *Approve & next*. Previous / Next buttons follow the same order: overdue first, then nearest due date (doctor); oldest submission first (manager).
9. **Search.** Press Ctrl+K (Cmd+K) anywhere to find a case by ID, claim, patient or hospital.

10. **Fair splits.** When assigning, each doctor's current open cases and overdue count are shown, with bars for the workload after the split. *Suggest fair split* gives more cases to doctors with fewer open cases.
11. **Excel template.** *Excel template* (next to *Upload cases*) downloads a file with the right columns and a "How to fill" sheet.
12. **Analytics** (doctors see it as *My performance*): average turnaround, on-time rate, return rate, findings and questioned amount, by audit type and by doctor, all calculated from the cases.
13. **Reminders.** Checked at startup and every hour: doctors are told 2 days before a due date; doctor and manager are told when cases become overdue. Each reminder is sent once.
14. **Submit together.** Doctors can select several open cases and submit them with one shared assessment (after confirming it fits each case). Each case is still reviewed and can be returned individually.

Single cases can still be hand-picked and moved on the *Assignments* page. *Upload history* lists every Excel file. An upload can be removed only while none of its cases has been worked on.

## Excel upload

`.xlsx`, `.xls` and `.csv` files are accepted. Case ID headings: `Case ID`, `caseId` or `CaseID`. Rows with a missing ID, a duplicate ID, or an ID already in the system are skipped and counted in the preview.

Add a `Case Date` column (also accepted: `Audit Date`, `Date`, `Admission Date`) so cases can be filtered by year and month. Excel dates, `yyyy-mm-dd` and `dd/mm/yyyy` are supported. Without a date column, the upload date is used.

## Data

The app starts with representative demo data. API mutations are persisted to `server/data.json`, which is ignored by Git. Delete that generated file to return to the initial seed data.

## Implemented workflows

- Manager/doctor authentication with HTTP-only sessions and server-enforced RBAC
- Six audit types; upload cases per type, split them between doctors by count with a due date, rebalance not-started cases
- Live updates to every open screen (Server-Sent Events), with per-doctor notifications
- Manager and doctor dashboards by audit type and doctor, with year/month filters and sortable columns
- Case list with type, doctor and status filters, overdue tracking, paging and CSV export of the filtered view
- Doctor drafts, validated submission, manager approval and return for correction (only submitted audits can be reviewed)
- Upload history, assignment records with live progress, immutable per-case reassignment history
- Configurable master options, local or Cloudinary evidence storage, audit log, CSV reports

The current persistence layer is intentionally file-backed for zero-configuration local operation. For horizontally scaled production deployment, replace `server/data.json` and the in-memory session map with PostgreSQL and a shared session store such as Redis.
