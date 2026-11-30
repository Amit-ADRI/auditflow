// All date logic (today, overdue, reminders) uses the server's local zone, so run it in India time unless told otherwise.
// Node picks up a TZ change at runtime, so this works even though imports are evaluated first.
process.env.TZ ||= process.env.APP_TIMEZONE || 'Asia/Kolkata'
import express from 'express'
import cors from 'cors'
import multer from 'multer'
import path from 'node:path'
import crypto from 'node:crypto'
import XLSX from 'xlsx'
import session from 'express-session'
import { RedisStore } from 'connect-redis'
import { createClient } from 'redis'
import bcrypt from 'bcryptjs'
import helmet from 'helmet'
import { rateLimit, ipKeyGenerator } from 'express-rate-limit'
import { auditTypes } from './data.js'
import { saveFile, removeFile, fileUrl, localFile, storageMode } from './storage.js'
import { prisma, typeToDb, DONE_DB, NOT_STARTED_DB, MASTER_GROUPS, day, toDay, today, initials, chunks, responseData, loadView, caseActivity, getSettings, notifyManagers, notifyDoctor, log, changed, listen, isOverdue } from './store.js'

if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is not set. Start the database with "docker compose up -d", copy .env.example to .env, then run "npm run db:deploy" and "npm run db:seed".')
  process.exit(1)
}
await prisma.$connect()
console.log('Database: PostgreSQL')

const app = express()
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } })
const pad = n => String(n).padStart(2,'0')
const localDate = d => `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`
// A real calendar day in yyyy-mm-dd form (2026-02-31 is rejected).
const isIso = v => { const s = String(v ?? ''); if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false; const [y,m,d] = s.split('-').map(Number); const x = new Date(Date.UTC(y, m-1, d)); return x.getUTCFullYear() === y && x.getUTCMonth() === m-1 && x.getUTCDate() === d }
const addDays = (iso, days) => { const [y,m,d] = iso.split('-').map(Number); return localDate(new Date(y, m-1, d + days)) }
const formatDay = iso => { const [y,m,d] = iso.split('-').map(Number); return new Date(y, m-1, d).toLocaleDateString('en-GB', { day:'2-digit', month:'short', year:'numeric' }) }
// Accepts Excel dates, ISO strings and Indian dd/mm/yyyy; falls back to today.
const parseDate = v => {
  if (v instanceof Date && !isNaN(v)) return localDate(v)
  // Excel stores dates as day serial numbers; decode them without time-zone shifts.
  if (typeof v === 'number' && v > 0 && v < 2958466) { const p = XLSX.SSF.parse_date_code(v); if (p) return `${p.y}-${pad(p.m)}-${pad(p.d)}` }
  const text = String(v ?? '').trim()
  const dmy = text.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/)
  if (dmy) { const iso = `${dmy[3]}-${pad(dmy[2])}-${pad(dmy[1])}`; if (isIso(iso)) return iso }
  if (text) { const d = new Date(text); if (!isNaN(d) && isIso(localDate(d))) return localDate(d) }
  return today()
}
// An error that is shown to the user as-is with the given HTTP status.
class UserError extends Error { constructor(message, status = 400) { super(message); this.status = status } }
const CONFLICT = 'Some of these cases were just changed by someone else, so nothing was saved. Please try again.'
const TX = { timeout:120000, maxWait:20000 }

// ---------- Live updates: browsers keep an open connection and reload when told something changed ----------
const liveClients = new Set()
listen(() => { const msg = `data: ${Date.now()}\n\n`; for (const res of liveClients) res.write(msg) })

app.set('trust proxy', 1)
app.use(helmet({ contentSecurityPolicy: process.env.NODE_ENV === 'production' ? undefined : false }))
app.use(cors({credentials:true,origin:true}))
app.use(express.json({ limit:'5mb' }))
// Express 5 leaves req.body undefined when no JSON body is sent.
app.use((req,_res,next) => { req.body ??= {}; next() })
let sessionStore
if(process.env.REDIS_URL){
  try{const redisClient=createClient({url:process.env.REDIS_URL});redisClient.on('error',e=>console.error('Redis:',e.message));await redisClient.connect();sessionStore=new RedisStore({client:redisClient,prefix:'auditflow:'});console.log('Session store: Redis')}catch(e){console.warn('Redis unavailable; using development memory sessions:',e.message)}
}
app.use(session({
  store:sessionStore,
  name:'auditflow_session',
  secret:process.env.SESSION_SECRET||'development-only-change-this-secret',
  resave:false,
  saveUninitialized:false,
  rolling:true,
  cookie:{httpOnly:true,sameSite:'strict',secure:process.env.NODE_ENV==='production',maxAge:8*60*60*1000}
}))
// Uploaded files are not served publicly; they are opened through /api/documents/:id after a permission check.
app.get('/api/health', (_req,res) => res.json({ ok:true, storage:storageMode, database:'postgresql', sessions:sessionStore?'redis':'memory' }))

// ---------- Sign in ----------
// Slows down password guessing without blocking an office: only failed attempts count, and they are counted
// per network address + email, so one person's typos never lock out colleagues on the same connection.
// (Each account is also locked for 15 minutes after 5 wrong passwords, see the login route.)
const loginLimiter=rateLimit({windowMs:15*60*1000,limit:20,skipSuccessfulRequests:true,standardHeaders:'draft-8',legacyHeaders:false,keyGenerator:req=>`${ipKeyGenerator(req.ip)}|${String(req.body?.email||'').trim().toLowerCase()}`,message:{error:'Too many failed sign-in attempts. Try again in 15 minutes.'}})
app.post('/api/auth/login', loginLimiter, async (req,res) => {
  const email = String(req.body.email||'').trim().toLowerCase()
  const user = await prisma.user.findUnique({ where:{ email }, include:{ doctor:true } })
  if (user?.lockedUntil && user.lockedUntil > new Date()) return res.status(423).json({ error:'Account temporarily locked. Try again later.' })
  const valid = user && user.status !== 'INACTIVE' && (user.role !== 'DOCTOR' || user.doctor?.active) && await bcrypt.compare(String(req.body.password||''), user.passwordHash)
  if (!valid) {
    if (user) {
      // An expired lock starts a fresh count. The increment is atomic so parallel guesses can't undercount.
      if (user.lockedUntil) await prisma.user.updateMany({ where:{ id:user.id, lockedUntil:{ lte:new Date() } }, data:{ failedLoginAttempts:0, lockedUntil:null, ...(user.status === 'LOCKED' ? { status:'ACTIVE' } : {}) } })
      const { failedLoginAttempts:attempts } = await prisma.user.update({ where:{ id:user.id }, data:{ failedLoginAttempts:{ increment:1 } }, select:{ failedLoginAttempts:true } })
      if (attempts >= 5) await prisma.user.updateMany({ where:{ id:user.id, status:{ not:'INACTIVE' } }, data:{ lockedUntil:new Date(Date.now() + 15*60*1000), status:'LOCKED' } })
    }
    return res.status(401).json({ error:'Invalid email or password' })
  }
  await prisma.user.update({ where:{ id:user.id }, data:{ failedLoginAttempts:0, lockedUntil:null, status:'ACTIVE', lastLoginAt:new Date() } })
  const safe = { id:user.id, email:user.email, name:user.name, role:user.role.toLowerCase(), initials:initials(user.name), doctorId:user.doctor?.id ?? null }
  req.session.regenerate(err => { if (err) return res.status(500).json({ error:'Could not create session' }); req.session.user = safe; res.json(safe) })
})
app.post('/api/auth/logout',(req,res)=>req.session.destroy(()=>{res.clearCookie('auditflow_session');res.status(204).end()}))
app.get('/api/auth/me',(req,res)=>req.session.user?res.json(req.session.user):res.status(401).json({error:'Not authenticated'}))
app.use('/api', async (req,res,next) => {
  if (!req.session.user) return res.status(401).json({ error:'Authentication required' })
  req.user = req.session.user
  // A doctor who was deactivated is signed out on their next request.
  if (req.user.role === 'doctor') {
    const d = req.user.doctorId ? await prisma.doctor.findUnique({ where:{ id:req.user.doctorId }, select:{ active:true } }) : null
    if (!d?.active) { req.session.destroy(() => {}); return res.status(401).json({ error:'Your account is inactive' }) }
  }
  next()
})
const managerOnly = (req,res,next) => req.user.role === 'manager' ? next() : res.status(403).json({ error:'Manager access required' })

// ---------- Reading data ----------
app.get('/api/data', async (req,res) => res.json({ ...(await loadView(req.user)), storageMode, serverTime:new Date().toISOString() }))
app.get('/api/events', (req,res) => {
  res.set({ 'Content-Type':'text/event-stream', 'Cache-Control':'no-cache, no-transform', Connection:'keep-alive', 'X-Accel-Buffering':'no' })
  res.flushHeaders(); res.write('retry: 3000\n\n'); liveClients.add(res)
  const ping = setInterval(() => res.write(': ping\n\n'), 25000)
  req.on('close', () => { clearInterval(ping); liveClients.delete(res) })
})
// A case is visible to managers and to the doctor it is assigned to.
const visibleCase = async (req, id) => {
  const item = await prisma.auditCase.findUnique({ where:{ id }, select:{ id:true, doctorId:true, status:true } })
  if (!item || (req.user.role === 'doctor' && item.doctorId !== req.user.doctorId)) throw new UserError('Case not found', 404)
  return item
}
app.get('/api/cases/:id/activity', async (req,res) => { await visibleCase(req, req.params.id); res.json(await caseActivity(req.params.id)) })

// ---------- Case documents (supporting evidence) ----------
// Files are linked to their case and only opened through the app, for people allowed to see that case.
const DOC_TYPES = { 'application/pdf':'pdf', 'image/png':'png', 'image/jpeg':'jpg', 'image/webp':'webp', 'text/csv':'csv', 'application/vnd.ms-excel':'xls', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':'xlsx', 'application/msword':'doc', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document':'docx' }
const DOC_EXTENSIONS = new Set(Object.values(DOC_TYPES).concat(['jpeg']))
const mapDocument = a => ({ id:a.id, name:a.name, size:a.size, type:a.mimeType, at:a.createdAt.toISOString(), url:`/api/documents/${a.id}` })
app.get('/api/cases/:id/documents', async (req,res) => {
  await visibleCase(req, req.params.id)
  res.json((await prisma.attachment.findMany({ where:{ caseId:req.params.id }, orderBy:{ createdAt:'asc' } })).map(mapDocument))
})
app.post('/api/cases/:id/documents', upload.single('file'), async (req,res) => {
  const item = await visibleCase(req, req.params.id)
  if (req.user.role === 'doctor' && DONE_DB.includes(item.status)) throw new UserError('This audit has already been submitted, so documents can no longer be added')
  if (!req.file) throw new UserError('No file supplied')
  const ext = path.extname(req.file.originalname).slice(1).toLowerCase()
  if (!DOC_TYPES[req.file.mimetype] || !DOC_EXTENSIONS.has(ext)) throw new UserError('Only PDF, Excel/CSV, Word or image files can be attached')
  if (await prisma.attachment.count({ where:{ caseId:item.id } }) >= 20) throw new UserError('A case can have at most 20 documents')
  const stored = await saveFile(req.file, `auditflow/evidence/${item.id}`)
  const provider = stored.provider === 'cloudinary' ? 'CLOUDINARY' : 'LOCAL'
  const doc = await prisma.attachment.create({ data:{ caseId:item.id, name:req.file.originalname.slice(0, 200), mimeType:req.file.mimetype, size:req.file.size, provider, url:stored.url, publicId:stored.publicId } })
    .catch(async e => { await removeFile({ provider, url:stored.url, publicId:stored.publicId }); throw e })
  await log(prisma, req.user.id, 'Attached document', `${item.id} · ${doc.name}`, 'case', item.id)
  await changed(); res.status(201).json(mapDocument(doc))
})
app.delete('/api/cases/:id/documents/:docId', async (req,res) => {
  const item = await visibleCase(req, req.params.id)
  if (req.user.role === 'doctor' && DONE_DB.includes(item.status)) throw new UserError('This audit has already been submitted, so its documents can no longer be removed')
  const doc = await prisma.attachment.findFirst({ where:{ id:req.params.docId, caseId:item.id } }); if (!doc) throw new UserError('Document not found', 404)
  await prisma.attachment.delete({ where:{ id:doc.id } })
  await removeFile(doc)
  await log(prisma, req.user.id, 'Removed document', `${item.id} · ${doc.name}`, 'case', item.id)
  await changed(); res.status(204).end()
})
app.get('/api/documents/:id', async (req,res) => {
  const doc = await prisma.attachment.findUnique({ where:{ id:req.params.id } }); if (!doc) throw new UserError('Document not found', 404)
  await visibleCase(req, doc.caseId)
  if (doc.provider === 'CLOUDINARY') return res.redirect(fileUrl(doc))
  res.setHeader('Content-Disposition', `inline; filename="${doc.name.replace(/[^\w.\- ]/g, '_')}"`)
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.type(doc.mimeType).sendFile(localFile(doc))
})

// ---------- Upload cases (Excel) into an audit type ----------
const dateColumns = ['Case Date','Audit Date','Date','Admission Date','caseDate','date']
const findDateColumn = row => dateColumns.find(k => row && k in row)
const caseIdOf = r => String(r['Case ID']||r.caseId||r.CaseID||'').trim()
const money = v => { const x = Number(String(v ?? '').replace(/[,₹\s]/g, '')); return Number.isFinite(x) ? x : 0 }
// CSV cells are kept as text: otherwise SheetJS reads 05/11/2026 as US m/d/y, before parseDate can read it as dd/mm/yyyy.
const isCsv = file => /\.csv$/i.test(file.originalname || '') || /csv/i.test(file.mimetype || '')
const readRows = file => { const book = XLSX.read(file.buffer, isCsv(file) ? { type:'buffer', raw:true, codepage:65001 } : { type:'buffer' }); return XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { defval:'' }) }
const existingIds = async ids => { const found = new Set(); for (const part of chunks(ids)) for (const c of await prisma.auditCase.findMany({ where:{ id:{ in:part } }, select:{ id:true } })) found.add(c.id); return found }
// A ready-to-fill Excel file with the columns the upload understands, plus a "How to fill" sheet.
app.get('/api/import/template', managerOnly, (_req,res) => {
  const example = [
    { 'Case ID':'CASE-0001', 'Case Date':'15/11/2026', 'Claim ID':'CLM-100001', Hospital:'Apollo Hospitals', Patient:'Riya Kapoor', Package:'Knee Replacement', 'Claim Amount':250000, 'Approved Amount':240000, Priority:'High' },
    { 'Case ID':'CASE-0002', 'Case Date':'16/11/2026', 'Claim ID':'CLM-100002', Hospital:'Fortis Healthcare', Patient:'Aman Verma', Package:'Dialysis', 'Claim Amount':86000, 'Approved Amount':86000, Priority:'Medium' }
  ]
  const cases = XLSX.utils.json_to_sheet(example); cases['!cols'] = [14,12,13,22,18,20,13,15,9].map(wch => ({ wch }))
  const help = XLSX.utils.aoa_to_sheet([
    ['Column','Required','How to fill'],
    ['Case ID','Yes','Unique for every case. Rows without one, repeated in the file, or already uploaded are skipped.'],
    ['Case Date','Recommended','dd/mm/yyyy, yyyy-mm-dd or an Excel date. Used for the year and month filters. If missing, the upload date is used.'],
    ['Claim ID','No','Claim or reference number.'],
    ['Hospital','No','Hospital name.'],
    ['Patient','No','Patient or beneficiary name.'],
    ['Package','No','Package or procedure.'],
    ['Claim Amount','No','Numbers only, no currency sign.'],
    ['Approved Amount','No','Numbers only, no currency sign.'],
    ['Priority','No','High, Medium or Low. Defaults to Medium.'],
    [],
    ['The audit type (Medical, CPD, …) is chosen in the app when you upload, so one file = one audit type.']
  ]); help['!cols'] = [{ wch:16 },{ wch:12 },{ wch:100 }]
  const book = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(book, cases, 'Cases'); XLSX.utils.book_append_sheet(book, help, 'How to fill')
  res.setHeader('Content-Disposition','attachment; filename="auditflow-upload-template.xlsx"')
  res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(XLSX.write(book, { type:'buffer', bookType:'xlsx' }))
})
// Amounts are stored as Decimal(14,2); larger values are counted as invalid rows and skipped.
const claimOf = r => money(r['Claim Amount']||r.amount), approvedOf = r => money(r['Approved Amount']||r.approved)
const amountsFit = r => Math.abs(claimOf(r)) < 1e12 && Math.abs(approvedOf(r)) < 1e12
const PRIORITIES = { high:'High', medium:'Medium', low:'Low' }
// Splits file rows into new cases and the reasons others are skipped.
const checkRows = async rows => {
  const seen = new Set(); let invalid = 0, duplicates = 0
  for (const r of rows) { const id = caseIdOf(r); if (!id || !amountsFit(r)) invalid++; else if (seen.has(id)) duplicates++; else seen.add(id) }
  const existing = await existingIds([...seen])
  return { fresh:[...seen].filter(id => !existing.has(id)), invalid, duplicates, already:existing.size }
}
app.post('/api/import/preview', managerOnly, upload.single('file'), async (req,res) => {
  if (!req.file) return res.status(400).json({ error:'No file supplied' })
  const rows = readRows(req.file); const check = await checkRows(rows)
  res.json({ fileName:req.file.originalname, total:rows.length, valid:check.fresh.length, invalid:check.invalid, duplicates:check.duplicates, already:check.already, columns:rows[0] ? Object.keys(rows[0]) : [], dateColumn:findDateColumn(rows[0]) || null })
})
app.post('/api/import/confirm', managerOnly, upload.single('file'), async (req,res) => {
  if (!req.file) return res.status(400).json({ error:'No file supplied' })
  const type = String(req.body.type||''); if (!auditTypes.includes(type)) return res.status(400).json({ error:'Select a valid audit type' })
  const rows = readRows(req.file); const check = await checkRows(rows); const fresh = new Set(check.fresh); const dateColumn = findDateColumn(rows[0])
  const taken = new Set()
  const data = rows.filter(r => { const id = caseIdOf(r); if (!fresh.has(id) || taken.has(id)) return false; taken.add(id); return true }).map(r => ({
    id:caseIdOf(r), auditType:typeToDb(type), caseDate:toDay(parseDate(dateColumn ? r[dateColumn] : '')),
    claimId:String(r['Claim ID']||r.claimId||r.ClaimID||'') || null, hospital:String(r.Hospital||r.hospital||'Unknown'),
    patient:String(r.Patient||r.patient||r.Beneficiary||'') || null, packageName:String(r.Package||r.package||'') || null,
    claimAmount:claimOf(r), approvedAmount:approvedOf(r),
    priority:PRIORITIES[String(r.Priority||r.priority||'').trim().toLowerCase()] || 'Medium', status:'UPLOADED'
  }))
  if (!data.length) return res.status(400).json({ error:'No new, valid cases found in this file' })
  const importId = `IMP-${new Date().getFullYear()}-${String(Date.now()).slice(-6)}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`
  const added = await prisma.$transaction(async tx => {
    await tx.auditBatch.create({ data:{ id:importId, name:req.file.originalname, type:typeToDb(type), sourceFile:req.file.originalname, totalRows:rows.length, validRows:data.length, invalidRows:check.invalid, duplicateRows:check.duplicates + check.already, uploadedById:req.user.id } })
    let count = 0
    for (const part of chunks(data, 2000)) count += (await tx.auditCase.createMany({ data:part.map(c => ({ ...c, batchId:importId })), skipDuplicates:true })).count
    if (!count) throw new UserError('No new, valid cases found in this file')
    if (count !== data.length) await tx.auditBatch.update({ where:{ id:importId }, data:{ validRows:count } })
    await log(tx, req.user.id, 'Uploaded cases', `${type} · ${count} cases · ${req.file.originalname}`, 'upload', importId)
    await notifyManagers(tx, 'Upload completed', `${type}: ${count} cases were added and are ready to assign.`)
    return count
  }, TX)
  await changed(); res.status(201).json({ id:importId, type, fileName:req.file.originalname, count:added, skipped:rows.length - added })
})
// Removes a wrong upload. Only allowed while none of its cases has been worked on.
app.delete('/api/imports/:id', managerOnly, async (req,res) => {
  const batch = await prisma.auditBatch.findUnique({ where:{ id:req.params.id } }); if (!batch) return res.status(404).json({ error:'Upload not found' })
  const type = auditTypes.find(t => typeToDb(t) === batch.type)
  const files = await prisma.$transaction(async tx => {
    const started = await tx.auditCase.count({ where:{ batchId:batch.id, status:{ notIn:NOT_STARTED_DB } } })
    if (started) throw new UserError(`${started} cases from this upload have already been worked on, so it cannot be removed`)
    const perDoctor = await tx.auditCase.groupBy({ by:['doctorId'], where:{ batchId:batch.id, doctorId:{ not:null } }, _count:{ _all:true } })
    const perAssignment = await tx.auditCase.groupBy({ by:['assignmentId'], where:{ batchId:batch.id, assignmentId:{ not:null } }, _count:{ _all:true } })
    const attachments = await tx.attachment.findMany({ where:{ case:{ batchId:batch.id } }, select:{ provider:true, url:true, publicId:true } })
    const removed = (await tx.auditCase.deleteMany({ where:{ batchId:batch.id } })).count
    await tx.auditBatch.delete({ where:{ id:batch.id } })
    // An assignment can hold cases from several uploads: shrink it, and drop it once none of its cases are left.
    for (const g of perAssignment) await tx.caseAssignment.update({ where:{ id:g.assignmentId }, data:{ caseCount:{ decrement:g._count._all } } })
    if (perAssignment.length) await tx.caseAssignment.deleteMany({ where:{ id:{ in:perAssignment.map(g => g.assignmentId) }, cases:{ none:{} } } })
    for (const g of perDoctor) await notifyDoctor(tx, g.doctorId, 'Cases removed', `${g._count._all} ${type} cases from a wrong upload were removed from your list.`)
    await log(tx, req.user.id, 'Removed upload', `${type} · ${removed} cases · ${batch.sourceFile || batch.name}`, 'upload', batch.id)
    return attachments
  }, TX)
  // Stored files are removed only after the database change is committed.
  for (const f of files) await removeFile(f)
  await changed(); res.status(204).end()
})

// ---------- Assigning cases to doctors ----------
const activeDoctors = async ids => { const list = await prisma.doctor.findMany({ where:{ id:{ in:ids }, active:true }, include:{ user:{ select:{ name:true } } } }); return new Map(list.map(d => [d.id, { id:d.id, name:d.user.name }])) }
const checkDue = async v => { if (v == null || v === '') { const s = await getSettings(); return { due:addDays(today(), Number(s.defaultSla) || 7) } } if (!isIso(v)) return { error:'Due date is not valid' }; if (v < today()) return { error:'Due date cannot be in the past' }; return { due:v } }
const monthRange = (year, month) => { if (!year) return undefined; const y = Number(year); return month ? { gte:new Date(Date.UTC(y, Number(month) - 1, 1)), lt:new Date(Date.UTC(y, Number(month), 1)) } : { gte:new Date(Date.UTC(y, 0, 1)), lt:new Date(Date.UTC(y + 1, 0, 1)) } }
// Gives a list of cases to a doctor under a new assignment. Only cases still matching `still` are changed;
// if any of them changed in the meantime, the whole transaction is cancelled.
const giveCases = async (tx, { ids, doctor, type, due, reason, fromId, by, still }) => {
  const assignment = await tx.caseAssignment.create({ data:{ auditType:typeToDb(type), doctorId:doctor.id, caseCount:ids.length, dueDate:toDay(due), reason, fromDoctorId:fromId ?? null, createdById:by } })
  let count = 0
  for (const part of chunks(ids)) count += (await tx.auditCase.updateMany({ where:{ id:{ in:part }, ...still }, data:{ doctorId:doctor.id, assignmentId:assignment.id, dueDate:toDay(due), status:fromId ? 'REASSIGNED' : 'ASSIGNED', assignedAt:new Date() } })).count
  if (count !== ids.length) throw new UserError(CONFLICT, 409)
  return assignment
}
// Splits cases of one audit type between doctors by count, e.g. 1500 to one doctor and 500 to another.
// from = empty takes unassigned cases; from = a doctor id moves that doctor's not-started cases.
// year / month limit which cases are used. Cases are taken oldest case date first.
app.post('/api/distribute', managerOnly, async (req,res) => {
  const type = String(req.body.type||''); if (!auditTypes.includes(type)) return res.status(400).json({ error:'Select a valid audit type' })
  const from = req.body.from == null || req.body.from === '' ? null : String(req.body.from)
  const fromDoctor = from ? await prisma.doctor.findUnique({ where:{ id:from }, include:{ user:{ select:{ name:true } } } }) : null
  if (from && !fromDoctor) return res.status(400).json({ error:'Source doctor not found' })
  const { due, error } = await checkDue(req.body.due); if (error) return res.status(400).json({ error })
  const raw = (Array.isArray(req.body.allocations) ? req.body.allocations : []).map(a => ({ doctorId:String(a.doctorId), count:Number(a.count) })).filter(a => a.count !== 0)
  if (!raw.length) return res.status(400).json({ error:'Enter how many cases each doctor should get' })
  if (raw.some(a => !Number.isInteger(a.count) || a.count < 0)) return res.status(400).json({ error:'Case counts must be whole numbers' })
  if (new Set(raw.map(a => a.doctorId)).size !== raw.length) return res.status(400).json({ error:'Each doctor can appear only once' })
  if (from && raw.some(a => a.doctorId === from)) return res.status(400).json({ error:'Cases cannot be moved to the same doctor' })
  const doctors = await activeDoctors(raw.map(a => a.doctorId)); if (raw.some(a => !doctors.has(a.doctorId))) return res.status(400).json({ error:'Every selected doctor must be active' })
  const year = String(req.body.year||''), month = String(req.body.month||'')
  if (year && !/^\d{4}$/.test(year)) return res.status(400).json({ error:'Year is not valid' })
  if (month && !/^(0[1-9]|1[0-2])$/.test(month)) return res.status(400).json({ error:'Month is not valid' })
  const still = from ? { doctorId:from, status:{ in:NOT_STARTED_DB } } : { doctorId:null, status:{ notIn:DONE_DB } }
  const candidates = await prisma.auditCase.findMany({ where:{ auditType:typeToDb(type), caseDate:monthRange(year, month), ...still }, select:{ id:true, caseDate:true } })
  const pool = candidates.map(c => ({ id:c.id, date:day(c.caseDate) || '' })).filter(c => !month || c.date.slice(5,7) === month)
    .sort((a,b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id, 'en', { numeric:true }))
  const total = raw.reduce((s,a) => s + a.count, 0)
  if (total > pool.length) return res.status(400).json({ error:`Only ${pool.length} ${from ? `not-started cases of ${fromDoctor.user.name}` : 'unassigned'} are available, but ${total} were requested` })
  const reason = String(req.body.reason||'').trim() || (from ? `Rebalanced from ${fromDoctor.user.name}` : `${type} distribution`)
  await prisma.$transaction(async tx => {
    let start = 0; const parts = []
    for (const a of raw) {
      const doctor = doctors.get(a.doctorId); const ids = pool.slice(start, start + a.count).map(c => c.id); start += a.count
      await giveCases(tx, { ids, doctor, type, due, reason, fromId:from, by:req.user.id, still })
      for (const part of chunks(ids)) await tx.assignmentHistory.createMany({ data:part.map(caseId => ({ caseId, fromDoctorId:from, toDoctorId:doctor.id, assignedById:req.user.id, reason })) })
      await notifyDoctor(tx, doctor.id, 'New cases assigned', `${a.count} ${type} cases were assigned to you, due ${formatDay(due)}.`)
      parts.push(`${a.count} to ${doctor.name}`)
    }
    if (fromDoctor) await notifyDoctor(tx, from, 'Cases reassigned', `${total} of your not-started ${type} cases were moved to other doctors.`)
    await log(tx, req.user.id, from ? 'Rebalanced audit cases' : 'Distributed audit cases', `${type} · ${parts.join(', ')}${fromDoctor ? ` (from ${fromDoctor.user.name})` : ''} · due ${formatDay(due)}`, 'assignment')
  }, TX)
  await changed(); res.json({ assigned:total })
})
// Moves hand-picked cases to one doctor (one assignment per audit type).
app.post('/api/assignments', managerOnly, async (req,res) => {
  const caseIds = Array.isArray(req.body.caseIds) ? req.body.caseIds : [], reason = String(req.body.reason || '').trim() || 'Manual assignment'
  const doctor = (await activeDoctors([String(req.body.doctorId)])).get(String(req.body.doctorId)); if (!doctor) return res.status(400).json({ error:'Doctor not found or inactive' })
  const { due, error } = await checkDue(req.body.due); if (error) return res.status(400).json({ error })
  const items = await prisma.auditCase.findMany({ where:{ id:{ in:caseIds.map(String) }, status:{ notIn:DONE_DB }, OR:[{ doctorId:null }, { doctorId:{ not:doctor.id } }] }, select:{ id:true, doctorId:true, auditType:true } })
  if (!items.length) return res.status(400).json({ error:'The selected cases are already with this doctor or already done' })
  await prisma.$transaction(async tx => {
    for (const dbType of new Set(items.map(c => c.auditType))) {
      const type = auditTypes.find(t => typeToDb(t) === dbType)
      for (const fromId of new Set(items.filter(c => c.auditType === dbType).map(c => c.doctorId))) {
        const ids = items.filter(c => c.auditType === dbType && c.doctorId === fromId).map(c => c.id)
        await giveCases(tx, { ids, doctor, type, due, reason, fromId, by:req.user.id, still:{ doctorId:fromId, status:{ notIn:DONE_DB } } })
        await tx.assignmentHistory.createMany({ data:ids.map(caseId => ({ caseId, fromDoctorId:fromId, toDoctorId:doctor.id, assignedById:req.user.id, reason })) })
        if (fromId) await notifyDoctor(tx, fromId, 'Cases reassigned', `${ids.length} of your cases were moved to another doctor.`)
      }
    }
    await notifyDoctor(tx, doctor.id, 'New cases assigned', `${items.length} cases were assigned to you, due ${formatDay(due)}.`)
    await log(tx, req.user.id, 'Assigned selected cases', `${items.length} cases to ${doctor.name} · due ${formatDay(due)}`, 'assignment')
  }, TX)
  await changed(); res.json({ count:items.length })
})

// ---------- Doing and reviewing audits ----------
// Reads and checks the assessment form. Only these fields are stored, so a request can't overwrite dates or other case data.
// Drafts may be incomplete; a submission needs every field (and the amount when out-of-pocket is Yes).
const readAudit = async (body, submit) => {
  const text = (v, max) => String(v ?? '').trim().slice(0, max)
  const a = { result:text(body?.result, 100), observation:text(body?.observation, 4000), decision:text(body?.decision, 100), stgDocuments:text(body?.stgDocuments, 3), outOfPocket:text(body?.outOfPocket, 3), outOfPocketAmount:text(body?.outOfPocketAmount, 30) }
  const options = await prisma.masterOption.findMany({ where:{ group:{ in:['auditResult','finalDecision'] }, enabled:true }, select:{ group:true, value:true } })
  const allowed = group => options.filter(o => o.group === group).map(o => o.value)
  if (a.result && !allowed('auditResult').includes(a.result)) throw new UserError('Choose the audit remarks from the list')
  if (a.decision && !allowed('finalDecision').includes(a.decision)) throw new UserError('Choose the action suggested from the list')
  for (const [k, label] of [['stgDocuments','Documents as per STG'],['outOfPocket','Out of pocket expenses']]) if (a[k] && !['Yes','No'].includes(a[k])) throw new UserError(`${label} must be Yes or No`)
  if (a.outOfPocket !== 'Yes') a.outOfPocketAmount = ''
  if (a.outOfPocketAmount !== '') {
    const amount = Number(a.outOfPocketAmount.replace(/[,₹\s]/g, ''))
    if (!Number.isFinite(amount) || amount <= 0 || amount >= 1e12) throw new UserError('Enter the out-of-pocket amount as a number greater than 0')
    a.outOfPocketAmount = Math.round(amount * 100) / 100
  }
  if (submit) {
    const missing = [[!a.result,'Audit remarks'],[!a.observation,'Audit observation'],[!a.decision,'Action suggested'],[!a.stgDocuments,'Documents as per STG'],[!a.outOfPocket,'Out of pocket expenses'],[a.outOfPocket === 'Yes' && a.outOfPocketAmount === '','Out-of-pocket amount']].filter(([miss]) => miss).map(([, label]) => label)
    if (missing.length) throw new UserError(`Please fill in: ${missing.join(', ')}`)
  }
  return a
}
// Only the doctor a case is assigned to fills in its audit; managers review it.
const OPEN_FOR_AUDIT = { notIn:[...DONE_DB, 'UPLOADED'] }
const ownCase = async (req, id) => {
  if (req.user.role !== 'doctor') throw new UserError('Only doctors fill in audits', 403)
  const item = await prisma.auditCase.findUnique({ where:{ id } })
  if (!item || !req.user.doctorId || item.doctorId !== req.user.doctorId) throw new UserError('Case not found', 404)
  if (DONE_DB.includes(item.status)) throw new UserError('This audit has already been submitted')
  if (item.status === 'UPLOADED') throw new UserError('This case is not assigned to you yet')
  return item
}
const saveAudit = async (req, submit) => {
  const item = await ownCase(req, req.params.id); const audit = await readAudit(req.body, submit)
  const response = { ...responseData(audit), isDraft:!submit, submittedAt:submit ? new Date() : null }
  await prisma.$transaction(async tx => {
    // Re-checked in the write so a case submitted or moved to another doctor meanwhile is not overwritten.
    const r = await tx.auditCase.updateMany({ where:{ id:item.id, doctorId:req.user.doctorId, status:OPEN_FOR_AUDIT }, data:{ status:submit ? 'SUBMITTED' : 'IN_PROGRESS' } })
    if (!r.count) { const now = await tx.auditCase.findUnique({ where:{ id:item.id }, select:{ doctorId:true, status:true } }); throw now?.doctorId === req.user.doctorId && DONE_DB.includes(now.status) ? new UserError('This audit has already been submitted') : new UserError('This case is no longer assigned to you', 409) }
    await tx.auditResponse.upsert({ where:{ caseId:item.id }, create:{ caseId:item.id, ...response }, update:response })
    await log(tx, req.user.id, submit ? 'Submitted audit' : 'Saved audit draft', item.id, 'case', item.id)
    if (submit) await notifyManagers(tx, 'Audit submitted', `${item.id} (${auditTypes.find(t => typeToDb(t) === item.auditType)}) from ${req.user.name} is ready for review.`)
  }, TX)
  await changed()
}
app.post('/api/audits/:id/draft', async (req,res) => { await saveAudit(req, false); res.json({ ok:true }) })
app.post('/api/audits/:id/submit', async (req,res) => { await saveAudit(req, true); res.json({ ok:true }) })
// Doctors can submit several of their own open cases with one shared assessment (for simple, identical outcomes).
// Each case is still stored and reviewed individually.
app.post('/api/audits/bulk-submit', async (req,res) => {
  if (req.user.role !== 'doctor') return res.status(403).json({ error:'Only doctors submit audits' })
  const audit = await readAudit(req.body.audit, true)
  const asked = [...new Set((Array.isArray(req.body.caseIds) ? req.body.caseIds : []).map(String))]
  if (!req.user.doctorId) return res.status(403).json({ error:'Only doctors submit audits' })
  const still = { doctorId:req.user.doctorId, status:OPEN_FOR_AUDIT }
  const ids = (await prisma.auditCase.findMany({ where:{ id:{ in:asked }, ...still }, select:{ id:true } })).map(c => c.id)
  if (!ids.length) return res.status(400).json({ error:'None of the selected cases can be submitted' })
  const at = new Date()
  await prisma.$transaction(async tx => {
    let count = 0
    for (const part of chunks(ids)) {
      count += (await tx.auditCase.updateMany({ where:{ id:{ in:part }, ...still }, data:{ status:'SUBMITTED' } })).count
      await tx.auditResponse.deleteMany({ where:{ caseId:{ in:part } } })
      await tx.auditResponse.createMany({ data:part.map(caseId => ({ caseId, ...responseData(audit), isDraft:false, submittedAt:at })) })
    }
    if (count !== ids.length) throw new UserError('Some of these cases were just submitted or are no longer assigned to you, so nothing was saved. Please try again.', 409)
    await log(tx, req.user.id, 'Submitted audits', `${ids.length} audits with the same assessment (${audit.result}, ${audit.decision})`, 'case')
    await notifyManagers(tx, 'Audits submitted', `${req.user.name} submitted ${ids.length} audits for review.`)
  }, TX)
  await changed(); res.json({ count:ids.length, skipped:asked.length - ids.length })
})
// Approves or returns submitted audits. A reason is required when returning, so the doctor knows what to fix.
const reviewCases = async (req, ids) => {
  const action = req.body.action; const note = String(req.body.note || '').trim()
  if (!['approve','return'].includes(action)) throw new UserError('Unknown review action')
  if (action === 'return' && !note) throw new UserError('Give a reason so the doctor knows what to correct')
  const items = await prisma.auditCase.findMany({ where:{ id:{ in:ids }, status:'SUBMITTED' }, select:{ id:true, doctorId:true } })
  if (!items.length) throw new UserError(ids.length === 1 ? 'Only submitted audits can be reviewed' : 'None of the selected cases are waiting for review')
  const back = action === 'return'
  await prisma.$transaction(async tx => {
    let count = 0
    for (const part of chunks(items.map(i => i.id))) {
      count += (await tx.auditCase.updateMany({ where:{ id:{ in:part }, status:'SUBMITTED' }, data:{ status:back ? 'RETURNED_FOR_CORRECTION' : 'COMPLETED', ...(back ? { returnCount:{ increment:1 } } : {}) } })).count
      await tx.auditReview.createMany({ data:part.map(caseId => ({ caseId, reviewerId:req.user.id, action, note:note || null })) })
    }
    if (count !== items.length) throw new UserError(CONFLICT, 409)
    const perDoctor = new Map(); for (const i of items) if (i.doctorId) perDoctor.set(i.doctorId, [...(perDoctor.get(i.doctorId) || []), i.id])
    for (const [doctorId, list] of perDoctor) {
      const what = list.length === 1 ? list[0] : `${list.length} of your audits`, verb = list.length === 1 ? 'was' : 'were'
      await notifyDoctor(tx, doctorId, back ? 'Audit returned' : 'Audit approved', back ? `${what} ${verb} returned for correction: ${note}` : `${what} ${verb} approved.`)
    }
    await log(tx, req.user.id, back ? 'Returned audit' : 'Approved audit', items.length === 1 ? items[0].id : `${items.length} audits${note ? ` · ${note}` : ''}`, 'case', items.length === 1 ? items[0].id : null)
  }, TX)
  await changed()
  return { count:items.length, skipped:ids.length - items.length }
}
app.post('/api/audits/:id/review', managerOnly, async (req,res) => {
  if (!await prisma.auditCase.count({ where:{ id:req.params.id } })) return res.status(404).json({ error:'Case not found' })
  res.json(await reviewCases(req, [req.params.id]))
})
app.post('/api/review/bulk', managerOnly, async (req,res) => res.json(await reviewCases(req, [...new Set((Array.isArray(req.body.caseIds) ? req.body.caseIds : []).map(String))])))

// ---------- Administration ----------
// Adding a doctor creates their sign-in account; they use the temporary password on first sign-in.
app.post('/api/doctors', managerOnly, async (req,res) => {
  const name = String(req.body.name||'').trim(), email = String(req.body.email||'').trim().toLowerCase(), password = String(req.body.password||'')
  if (!name) return res.status(400).json({ error:'Name is required' })
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error:'A valid email is required' })
  if (password.length < 8) return res.status(400).json({ error:'Temporary password must be at least 8 characters' })
  if (await prisma.user.findUnique({ where:{ email } })) return res.status(400).json({ error:'A user with this email already exists' })
  const user = await prisma.user.create({ data:{ email, name, role:'DOCTOR', passwordHash:await bcrypt.hash(password, 12), doctor:{ create:{ specialty:String(req.body.specialty||'').trim() || 'General Audit' } } }, include:{ doctor:true } })
  await log(prisma, req.user.id, 'Added doctor', `${name} (${email})`, 'doctor', user.doctor.id)
  await changed(); res.status(201).json({ id:user.doctor.id, name, email })
})
app.patch('/api/doctors/:id', managerOnly, async (req,res) => {
  const d = await prisma.doctor.findUnique({ where:{ id:req.params.id }, include:{ user:true } }); if (!d) return res.status(404).json({ error:'Doctor not found' })
  const { name, specialty, status } = req.body
  await prisma.$transaction(async tx => {
    if (specialty !== undefined || status !== undefined) await tx.doctor.update({ where:{ id:d.id }, data:{ ...(specialty !== undefined ? { specialty:String(specialty) } : {}), ...(status !== undefined ? { active:status === 'Active' } : {}) } })
    if (name !== undefined || status !== undefined) await tx.user.update({ where:{ id:d.userId }, data:{ ...(name !== undefined ? { name:String(name) } : {}), ...(status !== undefined ? { status:status === 'Active' ? 'ACTIVE' : 'INACTIVE' } : {}) } })
    await log(tx, req.user.id, status === 'Inactive' ? 'Deactivated doctor' : status === 'Active' ? 'Activated doctor' : 'Updated doctor', name || d.user.name, 'doctor', d.id)
  })
  await changed(); res.json({ ok:true })
})
app.post('/api/masters/:group', managerOnly, async (req,res) => {
  const group = req.params.group; if (!MASTER_GROUPS.includes(group)) return res.status(404).json({ error:'Master group not found' })
  const value = String(req.body.value||'').trim(); if (!value) return res.status(400).json({ error:'Value is empty' })
  const existing = await prisma.masterOption.findUnique({ where:{ group_value:{ group, value } } })
  if (existing?.enabled) return res.status(400).json({ error:'Value already exists' })
  const last = await prisma.masterOption.aggregate({ where:{ group }, _max:{ sortOrder:true } })
  await prisma.masterOption.upsert({ where:{ group_value:{ group, value } }, create:{ group, value, sortOrder:(last._max.sortOrder ?? -1) + 1 }, update:{ enabled:true } })
  await log(prisma, req.user.id, 'Updated master options', `${group}: added ${value}`)
  await changed(); res.json({ ok:true })
})
// Removing an option hides it from new audits; audits that already used it keep their value.
app.delete('/api/masters/:group/:value', managerOnly, async (req,res) => {
  const { group, value } = req.params; if (!MASTER_GROUPS.includes(group)) return res.status(404).json({ error:'Master group not found' })
  await prisma.$transaction(async tx => {
    // Locks the group's rows so two removals at once can't both pass the check below.
    await tx.$queryRaw`SELECT id FROM "MasterOption" WHERE "group" = ${group} FOR UPDATE`
    if (!(await tx.masterOption.updateMany({ where:{ group, value, enabled:true }, data:{ enabled:false } })).count) throw new UserError('Option not found', 404)
    // Each dropdown needs at least one choice, otherwise no audit could be submitted.
    if (!await tx.masterOption.count({ where:{ group, enabled:true } })) throw new UserError('Keep at least one option in this list; doctors need it to submit audits')
    await log(tx, req.user.id, 'Updated master options', `${group}: removed ${value}`)
  })
  await changed(); res.status(204).end()
})
const SETTING_KEYS = ['organization','defaultSla','timezone','requireRemarks','emailNotifications']
app.patch('/api/settings', managerOnly, async (req,res) => {
  const entries = Object.entries(req.body).filter(([k]) => SETTING_KEYS.includes(k)).map(([key, value]) => {
    if (value == null) throw new UserError(`${key} cannot be empty`)
    if (key === 'defaultSla') { const n = typeof value === 'string' && value.trim() ? Number(value) : value; if (!Number.isInteger(n) || n < 1 || n > 365) throw new UserError('Default SLA must be a whole number of days from 1 to 365'); return [key, n] }
    if (key === 'organization' || key === 'timezone') { if (typeof value !== 'string' || !value.trim()) throw new UserError(`${key === 'organization' ? 'Organization name' : 'Timezone'} cannot be empty`); return [key, value.trim().slice(0, 200)] }
    if (typeof value !== 'boolean') throw new UserError(`${key} must be true or false`)
    return [key, value]
  })
  await prisma.$transaction(entries.map(([key, value]) => prisma.setting.upsert({ where:{ key }, create:{ key, value }, update:{ value } })))
  await log(prisma, req.user.id, 'Updated settings', 'Organization preferences')
  await changed(); res.json(await getSettings())
})
app.patch('/api/notifications/:id/read', async (req,res) => {
  await prisma.notification.updateMany({ where:{ id:req.params.id, userId:req.user.id, readAt:null }, data:{ readAt:new Date() } })
  res.json({ ok:true })
})
// Cells starting with = + - @ (or tab / CR) are prefixed with ' so spreadsheet apps don't run them as formulas.
const safeCell = x => typeof x === 'string' && /^[=+\-@\t\r]/.test(x) ? `'${x}` : x
// The BOM makes Excel read the file as UTF-8 (₹, Hindi names).
const toCsv = list => '\ufeff' + XLSX.utils.sheet_to_csv(XLSX.utils.json_to_sheet(list.map(r => Object.fromEntries(Object.entries(r).map(([k, x]) => [k, safeCell(x)])))))
const stampCsv = d => `${localDate(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}`
app.get('/api/export/:type', managerOnly, async (req,res) => {
  const v = await loadView(req.user)
  const doctorName = id => v.doctors.find(d => d.id === id)?.name || ''
  const stats = list => { const done = list.filter(c => ['Submitted','Completed'].includes(c.status)).length; return { current:list.length, done, pending:list.length - done, overdue:list.filter(isOverdue).length } }
  const rows = {
    cases:() => v.cases.map(c => ({ id:c.id, type:c.type, date:c.date, claim:c.claim, hospital:c.hospital, patient:c.patient, package:c.package, amount:c.amount, approved:c.approved, priority:c.priority, status:c.status, doctor:doctorName(c.doctorId), due:c.due || '', overdue:isOverdue(c) ? 'Yes' : '', auditRemarks:c.audit?.result || '', auditObservation:c.audit?.observation || '', actionSuggested:c.audit?.decision || '', documentsAsPerStg:c.audit?.stgDocuments || '', outOfPocket:c.audit?.outOfPocket || '', outOfPocketAmount:c.audit?.outOfPocketAmount ?? '', returns:c.returns, uploadId:c.importId, assignmentId:c.assignmentId || '' })),
    doctors:() => v.doctors,
    imports:() => v.imports,
    assignments:() => v.assignments.map(a => ({ ...a, ...stats(v.cases.filter(c => c.assignmentId === a.id)) })),
    // Read directly (not from loadView, which keeps only the latest 5000 / 500 rows for the screens).
    history:async () => (await prisma.assignmentHistory.findMany({ include:{ assignedBy:{ select:{ name:true } }, case:{ select:{ auditType:true } } }, orderBy:{ createdAt:'desc' } }))
      .map(h => ({ id:h.id, caseId:h.caseId, type:auditTypes.find(t => typeToDb(t) === h.case?.auditType) || '', from:h.fromDoctorId ? doctorName(h.fromDoctorId) || '—' : '', to:doctorName(h.toDoctorId) || '—', reason:h.reason, by:h.assignedBy?.name || '—', at:stampCsv(h.createdAt) })),
    logs:async () => (await prisma.auditLog.findMany({ include:{ actor:{ select:{ name:true } } }, orderBy:{ createdAt:'desc' } }))
      .map(l => ({ at:stampCsv(l.createdAt), user:l.actor?.name || 'System', action:l.action, detail:l.newValue?.detail ?? '', entityType:l.entityType, entityId:l.entityId || '' }))
  }
  const type = rows[req.params.type] ? req.params.type : 'cases'
  const list = await rows[type]()
  res.setHeader('Content-Disposition', `attachment; filename="auditflow-${type}.csv"`)
  res.type('text/csv').send(toCsv(list))
})

// ---------- Due-date reminders ----------
// Checked at startup and every hour. Each reminder is sent once (per doctor, due date and kind), even with several servers:
// "due soon" to the doctor 2 days ahead, "overdue" to the doctor and the managers.
const runReminders = async () => {
  const now = today()
  const groups = await prisma.auditCase.groupBy({ by:['doctorId','dueDate'], where:{ doctorId:{ not:null }, doctor:{ active:true }, status:{ notIn:DONE_DB }, dueDate:{ not:null, lte:toDay(addDays(now, 2)) } }, _count:{ _all:true } })
  let sent = 0
  for (const g of groups) {
    const due = day(g.dueDate), kind = due < now ? 'overdue' : 'soon', key = `${kind}|${g.doctorId}|${due}`, count = g._count._all
    await prisma.$transaction(async tx => {
      if (!(await tx.reminderSent.createMany({ data:[{ key }], skipDuplicates:true })).count) return
      const cases = `${count} ${count === 1 ? 'case' : 'cases'}`
      if (kind === 'soon') await notifyDoctor(tx, g.doctorId, 'Due soon', `${cases} of yours ${count === 1 ? 'is' : 'are'} due on ${formatDay(due)}.`)
      else {
        const doctor = await tx.doctor.findUnique({ where:{ id:g.doctorId }, include:{ user:{ select:{ name:true } } } })
        await notifyDoctor(tx, g.doctorId, 'Cases overdue', `${cases} of yours passed the due date (${formatDay(due)}).`)
        await notifyManagers(tx, 'Cases overdue', `${doctor?.user.name || 'A doctor'} has ${cases} past the due date (${formatDay(due)}).`)
      }
      sent++
    })
  }
  if (sent) await changed()
}
setTimeout(() => runReminders().catch(e => console.error('Reminders:', e.message)), 1500)
setInterval(() => runReminders().catch(e => console.error('Reminders:', e.message)), 60 * 60 * 1000).unref()

app.use('/api', (_req,res) => res.status(404).json({ error:'Not found' }))
app.use((err,_req,res,_next) => {
  if (err instanceof UserError) return res.status(err.status).json({ error:err.message })
  if (err?.code === 'LIMIT_FILE_SIZE') return res.status(400).json({ error:'The file is larger than 20 MB' })
  console.error(err); res.status(500).json({ error:'Something went wrong on the server. Please try again.' })
})
app.use(express.static(path.resolve('dist')))
app.get('/{*path}', (_req,res) => res.sendFile(path.resolve('dist/index.html')))
const port = process.env.PORT || 4000
const server = app.listen(port, () => console.log(`AuditFlow API on http://localhost:${port} · storage: ${storageMode}`))
const shutdown = async () => { server.close(); await prisma.$disconnect(); process.exit(0) }
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
