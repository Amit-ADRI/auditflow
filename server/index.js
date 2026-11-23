import express from 'express'
import cors from 'cors'
import multer from 'multer'
import path from 'node:path'
import fs from 'node:fs/promises'
import XLSX from 'xlsx'
import session from 'express-session'
import { RedisStore } from 'connect-redis'
import { createClient } from 'redis'
import bcrypt from 'bcryptjs'
import helmet from 'helmet'
import { rateLimit } from 'express-rate-limit'
import { PrismaClient } from '@prisma/client'
import { seed, auditTypes } from './data.js'
import { saveFile, storageMode } from './storage.js'

const app = express()
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } })
const dataFile = path.resolve('server/data.json')
const pad = n => String(n).padStart(2,'0')
const localDate = d => `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`
const today = () => localDate(new Date())
const isIso = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v ?? ''))
const formatDay = iso => { const [y,m,d] = iso.split('-').map(Number); return new Date(y, m-1, d).toLocaleDateString('en-GB', { day:'2-digit', month:'short', year:'numeric' }) }
const addDays = (iso, days) => { const [y,m,d] = iso.split('-').map(Number); return localDate(new Date(y, m-1, d + days)) }
// Accepts Excel dates, ISO strings and Indian dd/mm/yyyy; falls back to today.
const parseDate = v => {
  if (v instanceof Date && !isNaN(v)) return localDate(v)
  // Excel stores dates as day serial numbers; decode them without time-zone shifts.
  if (typeof v === 'number' && v > 0 && v < 2958466) { const p = XLSX.SSF.parse_date_code(v); if (p) return `${p.y}-${pad(p.m)}-${pad(p.d)}` }
  const text = String(v ?? '').trim()
  const dmy = text.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/)
  if (dmy) { const d = new Date(Number(dmy[3]), Number(dmy[2]) - 1, Number(dmy[1])); if (!isNaN(d)) return localDate(d) }
  if (text) { const d = new Date(text); if (!isNaN(d)) return localDate(d) }
  return today()
}

let saved = null
try { saved = JSON.parse(await fs.readFile(dataFile, 'utf8')) } catch { saved = null }
const data = saved
  ? { ...structuredClone(seed), ...saved, settings:{...seed.settings,...saved.settings}, masterOptions:{...seed.masterOptions,...saved.masterOptions} }
  : structuredClone(seed)
// Data saved by the earlier batch-based version: each batch becomes an upload record.
if (saved && !saved.imports) {
  data.imports = (saved.batches || []).map(b => ({ id:b.id, type:b.type || 'Medical Audit', fileName:b.name || b.id, uploadedBy:'—', at:isIso(b.createdAt) ? b.createdAt : today(), count:(saved.cases || []).filter(c => c.batchId === b.id).length }))
  data.assignments = []
}
delete data.batches
for (const c of data.cases) { c.importId ??= c.batchId ?? null; delete c.batchId; c.type ??= 'Medical Audit'; c.date ??= today(); c.assignmentId ??= null; if (!isIso(c.due)) c.due = null }

// Live updates: every saved change is pushed to all open browsers (Server-Sent Events), which then reload their data.
const liveClients = new Set()
const broadcast = () => { const msg = `data: ${Date.now()}\n\n`; for (const res of liveClients) res.write(msg) }
// Writes are queued so two quick changes can never write the file at the same time.
let writing = Promise.resolve()
const persist = () => { writing = writing.then(() => fs.writeFile(dataFile, JSON.stringify(data, null, 2))).catch(e => console.error('Save failed:', e.message)); broadcast(); return writing }
let prisma
if(process.env.DATABASE_URL){
  try{prisma=new PrismaClient();await prisma.$connect();console.log('Database: PostgreSQL')}catch(e){if(process.env.NODE_ENV==='production')throw e;console.warn('PostgreSQL unavailable; using development JSON data:',e.message);prisma=undefined}
}

app.set('trust proxy', 1)
app.use(helmet({ contentSecurityPolicy: process.env.NODE_ENV === 'production' ? undefined : false }))
app.use(cors({credentials:true,origin:true}))
app.use(express.json())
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
app.use('/uploads', express.static(path.resolve('storage/uploads')))
app.get('/api/health', (_req,res) => res.json({ ok:true, storage:storageMode, database:prisma?'postgresql':'json', sessions:sessionStore?'redis':'memory' }))
const users=await Promise.all([
  {id:'manager-dev',email:process.env.MANAGER_EMAIL||'manager@auditflow.in',password:process.env.MANAGER_PASSWORD||'Audit@123',name:'Priya Nair',role:'manager',initials:'PN'},
  {id:'doctor-dev',email:process.env.DOCTOR_EMAIL||'doctor@auditflow.in',password:process.env.DOCTOR_PASSWORD||'Audit@123',name:'Dr. Ananya Sharma',role:'doctor',initials:'AS',doctorId:Number(process.env.DOCTOR_ID||1)}
].map(async user=>({...user,passwordHash:await bcrypt.hash(user.password,12),password:undefined})))
const failedLogins=new Map()
const loginLimiter=rateLimit({windowMs:15*60*1000,limit:10,standardHeaders:'draft-8',legacyHeaders:false,message:{error:'Too many login attempts. Try again in 15 minutes.'}})
app.post('/api/auth/login',loginLimiter,async(req,res)=>{const email=String(req.body.email||'').toLowerCase();let user=prisma?await prisma.user.findUnique({where:{email}}):users.find(x=>x.email.toLowerCase()===email);const lockedUntil=prisma?user?.lockedUntil:failedLogins.get(email)?.lockedUntil;if(lockedUntil&&new Date(lockedUntil).getTime()>Date.now())return res.status(423).json({error:'Account temporarily locked. Try again later.'});const valid=user&&user.status!=='INACTIVE'&&await bcrypt.compare(String(req.body.password||''),user.passwordHash);if(!valid){if(prisma&&user){const attempts=user.failedLoginAttempts+1;await prisma.user.update({where:{id:user.id},data:{failedLoginAttempts:attempts,lockedUntil:attempts>=5?new Date(Date.now()+15*60*1000):null,status:attempts>=5?'LOCKED':user.status}})}else{const state=failedLogins.get(email);const attempts=(state?.attempts||0)+1;failedLogins.set(email,{attempts,lockedUntil:attempts>=5?Date.now()+15*60*1000:0})}return res.status(401).json({error:'Invalid email or password'});}if(prisma)await prisma.user.update({where:{id:user.id},data:{failedLoginAttempts:0,lockedUntil:null,status:'ACTIVE',lastLoginAt:new Date()}});else failedLogins.delete(email);const role=String(user.role).toLowerCase();const safe={id:user.id,email:user.email,name:user.name,role,initials:user.initials||user.name.split(/\s+/).slice(-2).map(x=>x[0]).join('').toUpperCase()};req.session.regenerate(err=>{if(err)return res.status(500).json({error:'Could not create session'});req.session.user=safe;res.json(safe)})})
app.post('/api/auth/logout',(req,res)=>req.session.destroy(()=>{res.clearCookie('auditflow_session');res.status(204).end()}))
app.get('/api/auth/me',(req,res)=>req.session.user?res.json(req.session.user):res.status(401).json({error:'Not authenticated'}))
app.use('/api',(req,res,next)=>{if(!req.session.user)return res.status(401).json({error:'Authentication required'});req.user={...req.session.user};if(req.user.role==='doctor'){const own=users.find(u=>u.id===req.user.id)?.doctorId;req.user.doctorId=own??data.doctors.find(d=>d.name===req.user.name)?.id??null}next()})
const managerOnly=(req,res,next)=>req.user.role==='manager'?next():res.status(403).json({error:'Manager access required'})
const ownsCase=(req,item)=>req.user.role==='manager'||(req.user.doctorId!=null&&item.doctorId===req.user.doctorId)

// ---------- Tracking: every number is calculated from the cases, so all screens always agree ----------
const DONE = ['Submitted','Completed']
const NOT_STARTED = ['Uploaded','Assigned','Reassigned']
const isOverdue = c => Boolean(c.due) && c.due < today() && !DONE.includes(c.status)
const summarize = cases => {
  const count = s => cases.filter(c => c.status === s).length
  const completed = count('Completed'), submitted = count('Submitted')
  return { records:cases.length, completed, submitted, done:completed+submitted, pending:cases.length-completed-submitted, overdue:cases.filter(isOverdue).length }
}
const doctorOf = id => data.doctors.find(d => d.id === id)
const doctorStats = d => { const s = summarize(data.cases.filter(c => c.doctorId === d.id)); return { ...d, assigned:s.records, done:s.done, completed:s.completed, pending:s.pending, overdue:s.overdue } }
const assignmentStats = a => { const s = summarize(data.cases.filter(c => c.assignmentId === a.id)); return { current:s.records, done:s.done, approved:s.completed, pending:s.pending, overdue:s.overdue } }
// Notifications with a doctorId go to that doctor only; the rest go to managers.
const canSee = (user,n) => user.role === 'manager' ? n.doctorId == null : n.doctorId != null && n.doctorId === user.doctorId

const viewFor = user => {
  if (user.role === 'manager') return { ...data, doctors:data.doctors.map(doctorStats) }
  const own = user.doctorId
  // Case counts per type and month let a doctor see "your 30 of 40 CPD cases" without seeing anyone else's cases.
  const typeTotals = {}
  for (const c of data.cases) { const k = `${c.type}|${c.date.slice(0,7)}`; typeTotals[k] = (typeTotals[k] || 0) + 1 }
  return {
    settings:data.settings, masterOptions:data.masterOptions, typeTotals, imports:[],
    cases:data.cases.filter(c => own != null && c.doctorId === own),
    assignments:data.assignments.filter(a => a.doctorId === own),
    assignmentHistory:data.assignmentHistory.filter(h => h.toId === own || h.fromId === own),
    doctors:data.doctors.filter(d => d.id === own).map(doctorStats),
    logs:data.logs.filter(l => l.actor === user.name)
  }
}
app.get('/api/data', (req,res) => res.json({ ...viewFor(req.user), auditTypes, storageMode, notifications:data.notifications.filter(n => canSee(req.user,n)), serverTime:new Date().toISOString() }))
app.get('/api/events', (req,res) => {
  res.set({ 'Content-Type':'text/event-stream', 'Cache-Control':'no-cache, no-transform', Connection:'keep-alive', 'X-Accel-Buffering':'no' })
  res.flushHeaders(); res.write('retry: 3000\n\n'); liveClients.add(res)
  const ping = setInterval(() => res.write(': ping\n\n'), 25000)
  req.on('close', () => { clearInterval(ping); liveClients.delete(res) })
})

const log = (action, detail, actor='Priya Nair') => data.logs.unshift({ time:new Date().toLocaleString('en-IN',{dateStyle:'medium',timeStyle:'short'}), actor, action, detail })
let seq = 0
const nextId = () => Date.now() * 1000 + (seq++ % 1000)
const notify = (title, body, doctorId=null) => data.notifications.unshift({ id:nextId(), title, body, doctorId, at:new Date().toISOString(), unread:true })

// ---------- Upload cases (Excel) into an audit type ----------
const dateColumns = ['Case Date','Audit Date','Date','Admission Date','caseDate','date']
const findDateColumn = row => dateColumns.find(k => row && k in row)
const caseIdOf = r => String(r['Case ID']||r.caseId||r.CaseID||'').trim()
const mapRow = (r, importId, type, dateColumn) => ({
  id:caseIdOf(r), type, importId, doctorId:null, assignmentId:null,
  claim:String(r['Claim ID']||r.claimId||r.ClaimID||''), hospital:String(r.Hospital||r.hospital||'Unknown'),
  patient:String(r.Patient||r.patient||r.Beneficiary||''), package:String(r.Package||r.package||''),
  amount:Number(r['Claim Amount']||r.amount||0), approved:Number(r['Approved Amount']||r.approved||0),
  status:'Uploaded', priority:String(r.Priority||'Medium'), date:parseDate(dateColumn ? r[dateColumn] : ''), due:null
})
const readRows = file => { const book = XLSX.read(file.buffer); return XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { defval:'' }) }
app.post('/api/upload', upload.single('file'), async (req,res,next) => {
  try { if (!req.file) return res.status(400).json({ error:'No file supplied' }); res.status(201).json(await saveFile(req.file, req.body.folder || 'auditflow')) } catch (e) { next(e) }
})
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
app.post('/api/import/preview', managerOnly, upload.single('file'), async (req,res,next) => {
  try {
    if (!req.file) return res.status(400).json({ error:'No file supplied' })
    const rows = readRows(req.file); const existing = new Set(data.cases.map(c => c.id)); const seen = new Set()
    let invalid=0, duplicates=0, already=0
    for (const r of rows) { const id = caseIdOf(r); if (!id) invalid++; else if (seen.has(id)) duplicates++; else if (existing.has(id)) { already++; seen.add(id) } else seen.add(id) }
    res.json({ fileName:req.file.originalname, total:rows.length, valid:rows.length-invalid-duplicates-already, invalid, duplicates, already, columns:rows[0]?Object.keys(rows[0]):[], dateColumn:findDateColumn(rows[0])||null })
  } catch(e) { next(e) }
})
app.post('/api/import/confirm', managerOnly, upload.single('file'), async (req,res,next) => {
  try {
    if (!req.file) return res.status(400).json({ error:'No file supplied' })
    const type = String(req.body.type||''); if (!auditTypes.includes(type)) return res.status(400).json({ error:'Select a valid audit type' })
    const rows = readRows(req.file); const importId = `IMP-${new Date().getFullYear()}-${String(Date.now()).slice(-6)}`
    const seen = new Set(data.cases.map(c => c.id)); const dateColumn = findDateColumn(rows[0])
    const cases = rows.map(r => mapRow(r, importId, type, dateColumn)).filter(c => c.id && !seen.has(c.id) && seen.add(c.id))
    if (!cases.length) return res.status(400).json({ error:'No new, valid cases found in this file' })
    const record = { id:importId, type, fileName:req.file.originalname, uploadedBy:req.user.name, at:today(), count:cases.length }
    data.imports.unshift(record); data.cases.unshift(...cases)
    log('Uploaded cases', `${type} · ${cases.length} cases · ${record.fileName}`, req.user.name)
    notify('Upload completed', `${type}: ${cases.length} cases were added and are ready to assign.`)
    await persist(); res.status(201).json({ ...record, skipped:rows.length-cases.length })
  } catch(e) { next(e) }
})
// Removes a wrong upload. Only allowed while none of its cases has been worked on.
app.delete('/api/imports/:id', managerOnly, async (req,res) => {
  const record = data.imports.find(i => i.id === req.params.id); if (!record) return res.status(404).json({ error:'Upload not found' })
  const list = data.cases.filter(c => c.importId === record.id)
  const started = list.filter(c => !NOT_STARTED.includes(c.status))
  if (started.length) return res.status(400).json({ error:`${started.length} cases from this upload have already been worked on, so it cannot be removed` })
  const perDoctor = new Map(); for (const c of list) if (c.doctorId != null) perDoctor.set(c.doctorId, (perDoctor.get(c.doctorId) || 0) + 1)
  const ids = new Set(list.map(c => c.id)); data.cases = data.cases.filter(c => !ids.has(c.id)); data.imports = data.imports.filter(i => i !== record)
  for (const [id, n] of perDoctor) notify('Cases removed', `${n} ${record.type} cases from a wrong upload were removed from your list.`, id)
  log('Removed upload', `${record.type} · ${list.length} cases · ${record.fileName}`, req.user.name)
  await persist(); res.status(204).end()
})

// ---------- Assigning cases to doctors ----------
const activeDoctor = id => data.doctors.find(d => d.id === Number(id) && d.status === 'Active')
const defaultDue = () => localDate(new Date(Date.now() + (Number(data.settings.defaultSla) || 7) * 864e5))
const checkDue = v => { if (v == null || v === '') return { due:defaultDue() }; if (!isIso(v)) return { error:'Due date is not valid' }; if (v < today()) return { error:'Due date cannot be in the past' }; return { due:v } }
const createAssignment = ({ type, doctor, count, due, reason, by, from }) => {
  const a = { id:`ASG-${nextId()}`, type, doctorId:doctor.id, doctor:doctor.name, count, due, at:today(), by, reason, from:from?.name || null }
  data.assignments.unshift(a); return a
}
// Gives cases to a doctor under an assignment; each case keeps a history row of who had it before.
const moveCases = (items, doctor, assignment, reason, by) => {
  for (const c of items) {
    const fromId = c.doctorId ?? null
    c.doctorId = doctor.id; c.assignmentId = assignment.id; c.due = assignment.due; c.status = fromId != null ? 'Reassigned' : 'Assigned'; c.assignedAt = new Date().toISOString()
    data.assignmentHistory.unshift({ id:nextId(), caseId:c.id, type:c.type, from:doctorOf(fromId)?.name || null, fromId, to:doctor.name, toId:doctor.id, reason, by, at:new Date().toLocaleString('en-IN') })
  }
}
// Splits cases of one audit type between doctors by count, e.g. 1500 to one doctor and 500 to another.
// from = null takes unassigned cases; from = a doctor id moves that doctor's not-started cases.
// year / month limit which cases are used. Cases are taken oldest case date first.
app.post('/api/distribute', managerOnly, async (req,res) => {
  const type = String(req.body.type||''); if (!auditTypes.includes(type)) return res.status(400).json({ error:'Select a valid audit type' })
  const from = req.body.from == null || req.body.from === '' ? null : Number(req.body.from)
  const fromDoctor = from == null ? null : doctorOf(from); if (from != null && !fromDoctor) return res.status(400).json({ error:'Source doctor not found' })
  const { due, error } = checkDue(req.body.due); if (error) return res.status(400).json({ error })
  const allocations = (Array.isArray(req.body.allocations) ? req.body.allocations : []).map(a => ({ doctor:activeDoctor(a.doctorId), count:Number(a.count) })).filter(a => a.count !== 0)
  if (!allocations.length) return res.status(400).json({ error:'Enter how many cases each doctor should get' })
  if (allocations.some(a => !a.doctor)) return res.status(400).json({ error:'Every selected doctor must be active' })
  if (allocations.some(a => !Number.isInteger(a.count) || a.count < 0)) return res.status(400).json({ error:'Case counts must be whole numbers' })
  if (new Set(allocations.map(a => a.doctor.id)).size !== allocations.length) return res.status(400).json({ error:'Each doctor can appear only once' })
  if (from != null && allocations.some(a => a.doctor.id === from)) return res.status(400).json({ error:'Cases cannot be moved to the same doctor' })
  const year = String(req.body.year||''), month = String(req.body.month||'')
  const pool = data.cases
    .filter(c => c.type === type && (!year || c.date.startsWith(year)) && (!month || c.date.slice(5,7) === month))
    .filter(c => from == null ? c.doctorId == null && !DONE.includes(c.status) : c.doctorId === from && NOT_STARTED.includes(c.status))
    .sort((a,b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id, 'en', { numeric:true }))
  const total = allocations.reduce((s,a) => s + a.count, 0)
  if (total > pool.length) return res.status(400).json({ error:`Only ${pool.length} ${from == null ? 'unassigned' : `not-started cases of ${fromDoctor.name}`} are available, but ${total} were requested` })
  const reason = String(req.body.reason||'').trim() || (from == null ? `${type} distribution` : `Rebalanced from ${fromDoctor.name}`)
  let start = 0; const parts = []
  for (const a of allocations) {
    const assignment = createAssignment({ type, doctor:a.doctor, count:a.count, due, reason, by:req.user.name, from:fromDoctor })
    moveCases(pool.slice(start, start + a.count), a.doctor, assignment, reason, req.user.name); start += a.count
    parts.push(`${a.count} to ${a.doctor.name}`)
    notify('New cases assigned', `${a.count} ${type} cases were assigned to you, due ${formatDay(due)}.`, a.doctor.id)
  }
  if (fromDoctor) notify('Cases reassigned', `${total} of your not-started ${type} cases were moved to other doctors.`, fromDoctor.id)
  log(from == null ? 'Distributed audit cases' : 'Rebalanced audit cases', `${type} · ${parts.join(', ')}${fromDoctor ? ` (from ${fromDoctor.name})` : ''} · due ${formatDay(due)}`, req.user.name)
  await persist(); res.json({ assigned:total })
})
// Moves hand-picked cases to one doctor (one assignment per audit type).
app.post('/api/assignments', managerOnly, async (req,res) => {
  const { caseIds=[], doctorId, reason='Manual assignment' } = req.body
  const doctor = activeDoctor(doctorId); if (!doctor) return res.status(400).json({ error:'Doctor not found or inactive' })
  const { due, error } = checkDue(req.body.due); if (error) return res.status(400).json({ error })
  const items = data.cases.filter(c => caseIds.includes(c.id) && !DONE.includes(c.status) && c.doctorId !== doctor.id)
  if (!items.length) return res.status(400).json({ error:'The selected cases are already with this doctor or already done' })
  const losers = new Set(items.map(c => c.doctorId).filter(id => id != null))
  for (const type of new Set(items.map(c => c.type))) {
    const list = items.filter(c => c.type === type)
    moveCases(list, doctor, createAssignment({ type, doctor, count:list.length, due, reason, by:req.user.name }), reason, req.user.name)
  }
  notify('New cases assigned', `${items.length} cases were assigned to you, due ${formatDay(due)}.`, doctor.id)
  for (const id of losers) notify('Cases reassigned', 'Some of your cases were moved to another doctor.', id)
  log('Assigned selected cases', `${items.length} cases to ${doctor.name} · due ${formatDay(due)}`, req.user.name)
  await persist(); res.json({ count:items.length })
})

// ---------- Doing and reviewing audits ----------
const openCase = (req,res) => { const item = data.cases.find(x => x.id === req.params.id); if (!item || !ownsCase(req,item)) { res.status(404).json({ error:'Case not found' }); return null } if (DONE.includes(item.status)) { res.status(400).json({ error:'This audit has already been submitted' }); return null } return item }
// Only the assessment fields are stored, so a request can't overwrite dates or other case data.
const AUDIT_FIELDS = ['result','finding','documents','clinical','financial','decision','remarks']
const pickAudit = body => Object.fromEntries(AUDIT_FIELDS.map(k => [k, String(body?.[k] ?? '').slice(0, 4000)]))
// Doctors can submit several of their own open cases with one shared assessment (for simple, identical outcomes).
// Each case is still stored and reviewed individually.
app.post('/api/audits/bulk-submit', async (req,res) => {
  if (req.user.role !== 'doctor') return res.status(403).json({ error:'Only doctors submit audits' })
  const audit = pickAudit(req.body.audit); if (!audit.result || !audit.decision) return res.status(400).json({ error:'Audit result and final decision are required' })
  const ids = new Set(Array.isArray(req.body.caseIds) ? req.body.caseIds : [])
  const items = data.cases.filter(c => ids.has(c.id) && c.doctorId === req.user.doctorId && !DONE.includes(c.status))
  if (!items.length) return res.status(400).json({ error:'None of the selected cases can be submitted' })
  const at = new Date().toISOString()
  for (const c of items) { c.status = 'Submitted'; c.audit = { ...audit, draft:false, submittedAt:at, bulk:true } }
  log('Submitted audits', `${items.length} audits with the same assessment (${audit.result}, ${audit.decision})`, req.user.name)
  notify('Audits submitted', `${req.user.name} submitted ${items.length} audits for review.`)
  await persist(); res.json({ count:items.length, skipped:ids.size - items.length })
})
app.post('/api/audits/:id/draft', async (req,res) => { const item = openCase(req,res); if (!item) return; item.audit = { ...pickAudit(req.body), draft:true }; item.status = 'In Progress'; log('Saved audit draft', item.id, req.user.name); await persist(); res.json(item) })
app.post('/api/audits/:id/submit', async (req,res) => {
  const item = openCase(req,res); if (!item) return
  if (!req.body.result || !req.body.decision) return res.status(400).json({ error:'Audit result and final decision are required' })
  item.status = 'Submitted'; item.audit = { ...pickAudit(req.body), draft:false, submittedAt:new Date().toISOString() }
  log('Submitted audit', item.id, req.user.name); notify('Audit submitted', `${item.id} (${item.type}) from ${req.user.name} is ready for review.`)
  await persist(); res.json(item)
})
// Approves or returns submitted audits. A reason is required when returning, so the doctor knows what to fix.
const checkReview = body => { const action = body.action; const note = String(body.note || '').trim(); if (!['approve','return'].includes(action)) return { error:'Unknown review action' }; if (action === 'return' && !note) return { error:'Give a reason so the doctor knows what to correct' }; return { action, note } }
const reviewCases = (items, action, note, by) => {
  const back = action === 'return'; const perDoctor = new Map()
  for (const item of items) {
    item.status = back ? 'Returned' : 'Completed'; if (back) item.returns = (item.returns || 0) + 1; item.review = { action, note, by, at:new Date().toISOString() }
    if (item.doctorId != null) perDoctor.set(item.doctorId, [...(perDoctor.get(item.doctorId) || []), item.id])
  }
  for (const [doctorId, ids] of perDoctor) {
    const what = ids.length === 1 ? ids[0] : `${ids.length} of your audits`
    notify(back ? 'Audit returned' : 'Audit approved', back ? `${what} ${ids.length === 1 ? 'was' : 'were'} returned for correction: ${note}` : `${what} ${ids.length === 1 ? 'was' : 'were'} approved.`, doctorId)
  }
  log(back ? 'Returned audit' : 'Approved audit', items.length === 1 ? items[0].id : `${items.length} audits${note ? ` · ${note}` : ''}`, by)
}
app.post('/api/audits/:id/review', managerOnly, async (req,res) => {
  const item = data.cases.find(x => x.id === req.params.id); if (!item) return res.status(404).json({ error:'Case not found' })
  if (item.status !== 'Submitted') return res.status(400).json({ error:'Only submitted audits can be reviewed' })
  const { action, note, error } = checkReview(req.body); if (error) return res.status(400).json({ error })
  reviewCases([item], action, note, req.user.name); await persist(); res.json(item)
})
app.post('/api/review/bulk', managerOnly, async (req,res) => {
  const { action, note, error } = checkReview(req.body); if (error) return res.status(400).json({ error })
  const ids = new Set(Array.isArray(req.body.caseIds) ? req.body.caseIds : [])
  const items = data.cases.filter(c => ids.has(c.id) && c.status === 'Submitted')
  if (!items.length) return res.status(400).json({ error:'None of the selected cases are waiting for review' })
  reviewCases(items, action, note, req.user.name); await persist(); res.json({ count:items.length, skipped:ids.size - items.length })
})

// ---------- Administration ----------
app.post('/api/doctors', managerOnly, async (req,res) => {if(!req.body.name)return res.status(400).json({error:'Name required'});const initials=req.body.name.split(/\s+/).filter(Boolean).slice(-2).map(x=>x[0]).join('').toUpperCase();const doctor={id:Math.max(0,...data.doctors.map(d=>d.id))+1,name:req.body.name,initials,specialty:req.body.specialty||'General Audit',avg:'—',score:0,status:'Active'};data.doctors.push(doctor);log('Added doctor',doctor.name,req.user.name);await persist();res.status(201).json(doctor)})
app.patch('/api/doctors/:id',managerOnly,async(req,res)=>{const d=data.doctors.find(x=>x.id===Number(req.params.id));if(!d)return res.status(404).json({error:'Doctor not found'});const {name,specialty,status}=req.body;Object.assign(d,Object.fromEntries(Object.entries({name,specialty,status}).filter(([,v])=>v!==undefined)));log('Updated doctor',d.name,req.user.name);await persist();res.json(d)})
app.post('/api/masters/:group',managerOnly,async(req,res)=>{const list=data.masterOptions[req.params.group];if(!list)return res.status(404).json({error:'Master group not found'});const value=String(req.body.value||'').trim();if(!value||list.includes(value))return res.status(400).json({error:'Value is empty or already exists'});list.push(value);log('Updated master options',`${req.params.group}: added ${value}`,req.user.name);await persist();res.json(list)})
app.delete('/api/masters/:group/:value',managerOnly,async(req,res)=>{const list=data.masterOptions[req.params.group];if(!list)return res.status(404).json({error:'Master group not found'});data.masterOptions[req.params.group]=list.filter(x=>x!==decodeURIComponent(req.params.value));await persist();res.status(204).end()})
app.patch('/api/settings',managerOnly,async(req,res)=>{data.settings={...data.settings,...req.body};log('Updated settings','Organization preferences',req.user.name);await persist();res.json(data.settings)})
app.patch('/api/notifications/:id/read',async(req,res)=>{const n=data.notifications.find(x=>x.id===Number(req.params.id)&&canSee(req.user,x));if(n)n.unread=false;await persist();res.json(n||{})})
const exportRows = {
  cases:() => data.cases.map(c => ({ id:c.id, type:c.type, date:c.date, claim:c.claim, hospital:c.hospital, patient:c.patient, package:c.package, amount:c.amount, approved:c.approved, priority:c.priority, status:c.status, doctor:doctorOf(c.doctorId)?.name || '', due:c.due || '', overdue:isOverdue(c) ? 'Yes' : '', finalDecision:c.audit?.decision || '', importId:c.importId, assignmentId:c.assignmentId || '' })),
  doctors:() => data.doctors.map(doctorStats),
  imports:() => data.imports,
  assignments:() => data.assignments.map(a => ({ ...a, ...assignmentStats(a) })),
  history:() => data.assignmentHistory
}
app.get('/api/export/:type',managerOnly,(req,res)=>{const rows=(exportRows[req.params.type]||exportRows.cases)();const csv=XLSX.utils.sheet_to_csv(XLSX.utils.json_to_sheet(rows));res.setHeader('Content-Disposition',`attachment; filename="auditflow-${req.params.type}.csv"`);res.type('text/csv').send(csv)})
// ---------- Due-date reminders ----------
// Checked at startup and every hour. Each reminder is sent once (per doctor, due date and kind):
// "due soon" to the doctor 2 days ahead, "overdue" to the doctor and the manager.
data.reminders ??= []
const sentReminders = new Set(data.reminders)
const runReminders = async () => {
  const now = today(), soon = addDays(now, 2); const groups = new Map()
  for (const c of data.cases) {
    if (c.doctorId == null || !c.due || DONE.includes(c.status)) continue
    const kind = c.due < now ? 'overdue' : c.due <= soon ? 'soon' : null; if (!kind) continue
    const key = `${kind}|${c.doctorId}|${c.due}`; const g = groups.get(key) || { doctorId:c.doctorId, due:c.due, kind, count:0 }; g.count++; groups.set(key, g)
  }
  let sent = 0
  for (const [key, g] of groups) {
    if (sentReminders.has(key)) continue
    sentReminders.add(key); sent++
    const cases = `${g.count} ${g.count === 1 ? 'case' : 'cases'}`
    if (g.kind === 'soon') notify('Due soon', `${cases} of yours ${g.count === 1 ? 'is' : 'are'} due on ${formatDay(g.due)}.`, g.doctorId)
    else { notify('Cases overdue', `${cases} of yours passed the due date (${formatDay(g.due)}).`, g.doctorId); notify('Cases overdue', `${doctorOf(g.doctorId)?.name || 'A doctor'} has ${cases} past the due date (${formatDay(g.due)}).`) }
  }
  if (sent) { data.reminders = [...sentReminders]; await persist() }
}
setTimeout(() => runReminders().catch(e => console.error('Reminders:', e.message)), 1500)
setInterval(() => runReminders().catch(e => console.error('Reminders:', e.message)), 60 * 60 * 1000).unref()
app.use((err,_req,res,_next) => { console.error(err); res.status(500).json({error:err.message||'Server error'}) })
app.use(express.static(path.resolve('dist')))
app.get('/{*path}', (_req,res) => res.sendFile(path.resolve('dist/index.html')))
const port=process.env.PORT||4000
const server=app.listen(port,()=>console.log(`AuditFlow API on http://localhost:${port} · storage: ${storageMode}`))
const shutdown=async()=>{server.close();if(prisma)await prisma.$disconnect();process.exit(0)}
process.on('SIGTERM',shutdown)
process.on('SIGINT',shutdown)
