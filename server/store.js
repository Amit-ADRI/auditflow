// Database access for AuditFlow (PostgreSQL via Prisma).
// The API keeps the same shapes the screens use (e.g. status "In Progress", type "CPD Audit", dates as yyyy-mm-dd);
// this file translates between those and the database columns/enums.
import { PrismaClient } from '@prisma/client'
import pg from 'pg'
import { auditTypes, seed } from './data.js'

export const prisma = new PrismaClient()

// ---------- Translating between API words and database values ----------
export const typeToDb = t => t.toUpperCase().replaceAll(' ', '_')
const typeFromDb = Object.fromEntries(auditTypes.map(t => [typeToDb(t), t]))
const STATUS = { Uploaded:'UPLOADED', Assigned:'ASSIGNED', Reassigned:'REASSIGNED', 'In Progress':'IN_PROGRESS', Submitted:'SUBMITTED', Completed:'COMPLETED', Returned:'RETURNED_FOR_CORRECTION' }
const statusFromDb = Object.fromEntries(Object.entries(STATUS).map(([k, v]) => [v, k]))
export const DONE_DB = ['SUBMITTED', 'COMPLETED']
export const NOT_STARTED_DB = ['UPLOADED', 'ASSIGNED', 'REASSIGNED']
export const MASTER_GROUPS = Object.keys(seed.masterOptions)
export const day = d => d ? d.toISOString().slice(0, 10) : null
export const toDay = iso => iso ? new Date(`${iso}T00:00:00.000Z`) : null
const pad = n => String(n).padStart(2, '0')
export const localDay = d => d ? `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` : null
export const today = () => localDay(new Date())
export const initials = name => name.split(/\s+/).filter(Boolean).slice(-2).map(x => x[0]).join('').toUpperCase()
const stamp = d => d.toLocaleString('en-IN', { dateStyle:'medium', timeStyle:'short' })
// Splits long id lists so a single query never has too many parameters.
export const chunks = (list, size = 5000) => Array.from({ length:Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size))

// Assessment form ↔ database. In the API: result = Audit remarks, observation = Audit observation, decision = Action suggested,
// stgDocuments / outOfPocket = 'Yes' | 'No' | '' and outOfPocketAmount = number | null.
const yesNoToDb = v => v === 'Yes' ? true : v === 'No' ? false : null
const yesNoFromDb = v => v === true ? 'Yes' : v === false ? 'No' : ''
export const responseData = a => ({
  auditResult:a.result || null, auditObservation:a.observation || null, finalDecision:a.decision || null,
  documentsAsPerStg:yesNoToDb(a.stgDocuments), outOfPocket:yesNoToDb(a.outOfPocket),
  outOfPocketAmount:a.outOfPocket === 'Yes' && a.outOfPocketAmount !== '' && a.outOfPocketAmount != null ? a.outOfPocketAmount : null
})

export const caseInclude = { response:true, reviews:{ orderBy:{ createdAt:'desc' }, take:1, include:{ reviewer:{ select:{ name:true } } } } }
export const mapCase = c => {
  const r = c.response, rv = c.reviews?.[0]
  return {
    id:c.id, type:typeFromDb[c.auditType], importId:c.batchId, doctorId:c.doctorId, assignmentId:c.assignmentId,
    claim:c.claimId || '', hospital:c.hospital, patient:c.patient || '', package:c.packageName || '',
    amount:Number(c.claimAmount), approved:Number(c.approvedAmount), status:statusFromDb[c.status] || c.status, priority:c.priority,
    date:day(c.caseDate), due:day(c.dueDate), assignedAt:c.assignedAt?.toISOString() || null, returns:c.returnCount,
    ...(r ? { audit:{ result:r.auditResult || '', observation:r.auditObservation || '', decision:r.finalDecision || '', stgDocuments:yesNoFromDb(r.documentsAsPerStg), outOfPocket:yesNoFromDb(r.outOfPocket), outOfPocketAmount:r.outOfPocketAmount == null ? null : Number(r.outOfPocketAmount), draft:r.isDraft, submittedAt:r.submittedAt?.toISOString() || null } } : {}),
    ...(rv ? { review:{ action:rv.action, note:rv.note || '', by:rv.reviewer?.name || '', at:rv.createdAt.toISOString() } } : {})
  }
}
const mapDoctor = d => ({ id:d.id, name:d.user.name, email:d.user.email, initials:initials(d.user.name), specialty:d.specialty || '', status:d.active ? 'Active' : 'Inactive' })

// ---------- Counting (same rules as the screens) ----------
const DONE = ['Submitted', 'Completed']
export const isOverdue = c => Boolean(c.due) && c.due < today() && !DONE.includes(c.status)
export const summarize = cases => {
  const completed = cases.filter(c => c.status === 'Completed').length, submitted = cases.filter(c => c.status === 'Submitted').length
  return { records:cases.length, completed, submitted, done:completed + submitted, pending:cases.length - completed - submitted, overdue:cases.filter(isOverdue).length }
}
export const withDoctorStats = (doctors, cases) => doctors.map(d => { const s = summarize(cases.filter(c => c.doctorId === d.id)); return { ...d, assigned:s.records, done:s.done, completed:s.completed, pending:s.pending, overdue:s.overdue } })

export async function getSettings(tx = prisma) {
  const rows = await tx.setting.findMany()
  return { ...seed.settings, ...Object.fromEntries(rows.map(r => [r.key, r.value])) }
}

// Everything one person is allowed to see, in the shape the screens use.
export async function loadView(user) {
  const own = user.role === 'doctor' ? user.doctorId || '__none__' : null
  const [settings, options, allDoctors, caseRows, imports, assignments, history, logs, notifications] = await Promise.all([
    getSettings(),
    prisma.masterOption.findMany({ where:{ enabled:true }, orderBy:[{ group:'asc' }, { sortOrder:'asc' }] }),
    prisma.doctor.findMany({ include:{ user:{ select:{ name:true, email:true } } }, orderBy:{ createdAt:'asc' } }),
    prisma.auditCase.findMany({ where:own ? { doctorId:own } : {}, include:caseInclude, orderBy:[{ caseDate:'desc' }, { id:'asc' }] }),
    own ? [] : prisma.auditBatch.findMany({ include:{ uploadedBy:{ select:{ name:true } } }, orderBy:{ uploadedAt:'desc' } }),
    prisma.caseAssignment.findMany({ where:own ? { doctorId:own } : {}, include:{ createdBy:{ select:{ name:true } } }, orderBy:{ createdAt:'desc' } }),
    prisma.assignmentHistory.findMany({ where:own ? { OR:[{ toDoctorId:own }, { fromDoctorId:own }] } : {}, include:{ assignedBy:{ select:{ name:true } }, case:{ select:{ auditType:true } } }, orderBy:{ createdAt:'desc' }, take:5000 }),
    prisma.auditLog.findMany({ where:own ? { actorId:user.id } : {}, include:{ actor:{ select:{ name:true } } }, orderBy:{ createdAt:'desc' }, take:500 }),
    prisma.notification.findMany({ where:{ userId:user.id }, orderBy:{ createdAt:'desc' }, take:200 })
  ])
  const names = Object.fromEntries(allDoctors.map(d => [d.id, d.user.name]))
  const cases = caseRows.map(mapCase)
  const doctors = withDoctorStats(allDoctors.filter(d => !own || d.id === own).map(mapDoctor), cases)
  const masterOptions = Object.fromEntries(MASTER_GROUPS.map(g => [g, options.filter(o => o.group === g).map(o => o.value)]))
  const view = {
    auditTypes, settings, masterOptions, doctors, cases,
    imports:imports.map(b => ({ id:b.id, type:typeFromDb[b.type], fileName:b.sourceFile || b.name, uploadedBy:b.uploadedBy?.name || '—', at:localDay(b.uploadedAt), count:b.validRows })),
    assignments:assignments.map(a => ({ id:a.id, type:typeFromDb[a.auditType], doctorId:a.doctorId, doctor:names[a.doctorId] || '—', count:a.caseCount, due:day(a.dueDate), at:localDay(a.createdAt), by:a.createdBy?.name || '—', reason:a.reason || '', from:a.fromDoctorId ? names[a.fromDoctorId] || '—' : null })),
    assignmentHistory:history.map(h => ({ id:h.id, caseId:h.caseId, type:typeFromDb[h.case?.auditType], from:h.fromDoctorId ? names[h.fromDoctorId] || '—' : null, fromId:h.fromDoctorId, to:names[h.toDoctorId] || '—', toId:h.toDoctorId, reason:h.reason, by:h.assignedBy?.name || '—', at:h.createdAt.toLocaleString('en-IN') })),
    logs:logs.map(l => ({ time:stamp(l.createdAt), actor:l.actor?.name || 'System', action:l.action, detail:l.newValue?.detail || l.entityId || '' })),
    notifications:notifications.map(x => ({ id:x.id, title:x.title, body:x.body, at:x.createdAt.toISOString(), unread:!x.readAt }))
  }
  if (own) {
    // Case counts per type and month, so a doctor sees "your 30 of 40 CPD cases" without seeing anyone else's cases.
    const totals = await prisma.$queryRaw`SELECT "auditType"::text AS type, to_char("caseDate", 'YYYY-MM') AS ym, count(*)::int AS n FROM "AuditCase" WHERE "caseDate" IS NOT NULL GROUP BY 1, 2`
    view.typeTotals = Object.fromEntries(totals.map(t => [`${typeFromDb[t.type]}|${t.ym}`, t.n]))
  }
  return view
}

// Everything recorded about one case: assignments, reviews and actions.
export async function caseActivity(id) {
  const [history, reviews, logs, doctors] = await Promise.all([
    prisma.assignmentHistory.findMany({ where:{ caseId:id }, include:{ assignedBy:{ select:{ name:true } } } }),
    prisma.auditReview.findMany({ where:{ caseId:id }, include:{ reviewer:{ select:{ name:true } } } }),
    prisma.auditLog.findMany({ where:{ entityId:id }, include:{ actor:{ select:{ name:true } } } }),
    prisma.doctor.findMany({ select:{ id:true, user:{ select:{ name:true } } } })
  ])
  const names = Object.fromEntries(doctors.map(d => [d.id, d.user.name]))
  return [
    ...history.map(h => ({ key:h.id, at:h.createdAt, title:h.fromDoctorId ? `Moved from ${names[h.fromDoctorId] || '—'} to ${names[h.toDoctorId] || '—'}` : `Assigned to ${names[h.toDoctorId] || '—'}`, detail:h.reason, by:h.assignedBy?.name })),
    ...reviews.map(r => ({ key:r.id, at:r.createdAt, title:r.action === 'return' ? 'Returned for correction' : 'Approved', detail:r.note || '', by:r.reviewer?.name })),
    ...logs.filter(l => !/review|approved|returned/i.test(l.action)).map(l => ({ key:l.id, at:l.createdAt, title:l.action, detail:'', by:l.actor?.name || 'System' }))
  ].sort((a, b) => b.at - a.at).map(x => ({ ...x, meta:`${stamp(x.at)} · ${x.by || 'System'}`, at:x.at.toISOString() }))
}

// ---------- Notifications and the activity log ----------
export const notifyManagers = async (tx, title, body) => {
  const managers = await tx.user.findMany({ where:{ role:'MANAGER', status:{ not:'INACTIVE' } }, select:{ id:true } })
  if (managers.length) await tx.notification.createMany({ data:managers.map(m => ({ userId:m.id, title, body })) })
}
export const notifyDoctor = async (tx, doctorId, title, body) => {
  const d = await tx.doctor.findUnique({ where:{ id:doctorId }, select:{ userId:true } })
  if (d) await tx.notification.create({ data:{ userId:d.userId, title, body } })
}
export const log = (tx, actorId, action, detail, entityType = 'system', entityId = null) => tx.auditLog.create({ data:{ actorId, action, entityType, entityId, newValue:{ detail } } })

// ---------- Live updates ----------
// Every server instance LISTENs on one PostgreSQL channel. After a change, any instance sends NOTIFY,
// and all instances tell their open browsers to reload. Works with one server or many.
const CHANNEL = 'auditflow_changes'
export const changed = () => prisma.$executeRawUnsafe(`SELECT pg_notify('${CHANNEL}', '')`).catch(e => console.error('Live update notify failed:', e.message))
export function listen(onChange) {
  const url = new URL(process.env.DATABASE_URL); url.searchParams.delete('schema')
  const connect = async () => {
    const client = new pg.Client({ connectionString:url.toString() })
    const retry = () => { client.removeAllListeners(); client.end().catch(() => {}); setTimeout(connect, 3000) }
    client.on('notification', onChange); client.on('error', e => { console.error('Live updates connection lost:', e.message); retry() })
    try { await client.connect(); await client.query(`LISTEN ${CHANNEL}`) } catch (e) { console.error('Live updates unavailable, retrying:', e.message); retry() }
  }
  connect()
}
