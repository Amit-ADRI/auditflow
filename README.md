# AuditFlow

A complete audit-management MVP for manager and doctor workflows. It includes protected role-based access, dashboards, confirmed Excel imports, assignment and reassignment history, doctor management, the audit/review workspace, supporting-evidence uploads, configurable master data, CSV reports, analytics, notifications, settings, and an audit trail.

## Run locally

You need Node.js 22+ and Docker Desktop.

```bash
npm install
cp .env.example .env        # then change the passwords and SESSION_SECRET
docker compose up -d        # PostgreSQL + Redis
npm run db:setup            # create the tables and the initial accounts (+ demo data)
npm run dev
```

Open `http://localhost:5173` and sign in (password `Audit@123` unless changed in `.env`):

- Manager: `manager@bsss.in`
- Doctors: `doctor@bsss.in`, `vikram.mehta@bsss.in`, `neha.iyer@bsss.in`, `arjun.rao@bsss.in`

Managers add more doctors on the *Doctors* page with an email and a temporary password; each doctor signs in with their own account. Deactivating a doctor signs them out and blocks sign-in.

To start again from clean demo data: `npx prisma migrate reset` (deletes all data). To set up a database without demo data, set `SEED_DEMO=false` before `npm run db:setup`.

For a production build:

```bash
npm run build
npm start
```

Open `http://localhost:4000`.

### Data and live updates

All data is stored in PostgreSQL (schema in `prisma/schema.prisma`, migrations in `prisma/migrations`). Changes that touch several cases (splits, moves, uploads, bulk review, bulk submit) run as a single transaction: they fully happen or not at all. If two people change the same cases at the same moment, the second change is refused with "please try again" instead of double-assigning.

Live updates use PostgreSQL `LISTEN/NOTIFY`, so every server instance pushes changes to its open browsers. Sessions are stored in Redis when `REDIS_URL` is set. The server will not start without `DATABASE_URL`.

## Case documents

Doctors (while a case is open) and managers can attach supporting evidence to a case: PDF, Excel/CSV, Word or image files up to 20 MB, at most 20 per case. Files are listed on the case and open only for people allowed to see that case; they are never served publicly.

Files are stored in Cloudinary when all three Cloudinary settings are in `.env`:

```env
CLOUDINARY_CLOUD_NAME=your_cloud_name
CLOUDINARY_API_KEY=your_api_key
CLOUDINARY_API_SECRET=your_api_secret
```

In Cloudinary, new files are stored as authenticated assets and opened through a signed link that expires after 5 minutes. Otherwise they are saved in `storage/uploads/` on the server. The active provider is shown by `GET /api/health` and in the server startup log.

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

## Audit assessment form

Doctors answer five questions per case, all required to submit (drafts can be saved incomplete):

| Field | Answer |
|---|---|
| Audit remarks | Abuse, Genuine or Fraud |
| Audit observation | Free text |
| Action suggested | Penalty or No action required |
| Documents as per STG | Yes / No |
| Out of pocket expenses | Yes / No, and the amount (₹) when Yes |

The *Audit remarks* and *Action suggested* options can be changed on the *Master data* page. Analytics and the dashboard show the split of audit remarks, abuse/fraud counts and the total out-of-pocket amount. Audits submitted with the earlier form keep their stored values in the database.

## Excel upload

`.xlsx`, `.xls` and `.csv` files are accepted. Case ID headings: `Case ID`, `caseId` or `CaseID`. Rows with a missing ID, a duplicate ID, an ID already in the system, or an amount too large to store (1,000,000,000,000 or more) are skipped and counted in the preview. Dates in CSV files are read as dd/mm/yyyy.

Add a `Case Date` column (also accepted: `Audit Date`, `Date`, `Admission Date`) so cases can be filtered by year and month. Excel dates, `yyyy-mm-dd` and `dd/mm/yyyy` are supported. Without a date column, the upload date is used.

## Implemented workflows

- PostgreSQL storage with transactional bulk changes; sign-in accounts for every doctor (lockout after 5 failed attempts)
- Manager/doctor authentication with HTTP-only sessions and server-enforced RBAC
- Six audit types; upload cases per type, split them between doctors by count with a due date, rebalance not-started cases
- Live updates to every open screen (Server-Sent Events), with per-doctor notifications
- Manager and doctor dashboards by audit type and doctor, with year/month filters and sortable columns
- Case list with type, doctor and status filters, overdue tracking, paging and CSV export of the filtered view
- Doctor drafts, validated submission, manager approval and return for correction (only submitted audits can be reviewed)
- Upload history, assignment records with live progress, immutable per-case reassignment history
- Configurable master options, local or Cloudinary evidence storage, audit log, CSV reports

## Known limits

The browser still receives every case the person may see and does the counting itself. That is fine for tens of thousands of cases; for much larger volumes the summaries and case lists should move to server-side queries with paging.
