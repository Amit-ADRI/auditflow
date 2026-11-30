// Creates the initial accounts, dropdown options and settings.
// Demo audit data (from server/data.js) is added only when the database has no cases yet; set SEED_DEMO=false to skip it.
import { PrismaClient } from '@prisma/client'
import bcrypt from 'bcryptjs'
import { seed } from '../server/data.js'

const prisma = new PrismaClient()
const typeToDb = t => t.toUpperCase().replaceAll(' ', '_')
const STATUS = { Uploaded:'UPLOADED', Assigned:'ASSIGNED', Reassigned:'REASSIGNED', 'In Progress':'IN_PROGRESS', Submitted:'SUBMITTED', Completed:'COMPLETED', Returned:'RETURNED_FOR_CORRECTION' }
const toDay = iso => iso ? new Date(`${iso}T00:00:00.000Z`) : null
const hash = password => bcrypt.hash(password, 12)
const defaultPassword = process.env.SEED_PASSWORD || 'Audit@123'

// ---------- Accounts ----------
const managerEmail = (process.env.MANAGER_EMAIL || 'manager@auditflow.in').toLowerCase()
const manager = await prisma.user.upsert({ where:{ email:managerEmail }, update:{}, create:{ email:managerEmail, name:'Priya Nair', role:'MANAGER', passwordHash:await hash(process.env.MANAGER_PASSWORD || defaultPassword) } })
const doctorEmails = { 1:process.env.DOCTOR_EMAIL || 'doctor@auditflow.in', 2:'vikram.mehta@auditflow.in', 3:'neha.iyer@auditflow.in', 4:'arjun.rao@auditflow.in' }
const doctorIds = {}
for (const d of seed.doctors) {
  const email = doctorEmails[d.id].toLowerCase()
  const password = d.id === 1 ? process.env.DOCTOR_PASSWORD || defaultPassword : defaultPassword
  const user = await prisma.user.upsert({ where:{ email }, update:{}, create:{ email, name:d.name, role:'DOCTOR', passwordHash:await hash(password) }, include:{ doctor:true } })
  doctorIds[d.id] = (user.doctor || await prisma.doctor.create({ data:{ userId:user.id, specialty:d.specialty } })).id
}

// ---------- Dropdown options and settings ----------
for (const [group, values] of Object.entries(seed.masterOptions)) for (const [sortOrder, value] of values.entries()) await prisma.masterOption.upsert({ where:{ group_value:{ group, value } }, update:{}, create:{ group, value, sortOrder } })
for (const [key, value] of Object.entries(seed.settings)) await prisma.setting.upsert({ where:{ key }, update:{}, create:{ key, value } })

// ---------- Demo audit data ----------
const chunks = (list, size = 2000) => Array.from({ length:Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size))
if (process.env.SEED_DEMO !== 'false' && await prisma.auditCase.count() === 0) {
  const reasonOf = Object.fromEntries(seed.assignments.map(a => [a.id, a.reason]))
  await prisma.$transaction(async tx => {
    await tx.auditBatch.createMany({ data:seed.imports.map(i => ({ id:i.id, name:i.fileName, type:typeToDb(i.type), sourceFile:i.fileName, totalRows:i.count, validRows:i.count, uploadedById:manager.id, uploadedAt:new Date(`${i.at}T08:00:00.000Z`) })) })
    await tx.caseAssignment.createMany({ data:seed.assignments.map(a => ({ id:a.id, auditType:typeToDb(a.type), doctorId:doctorIds[a.doctorId], caseCount:a.count, dueDate:toDay(a.due), reason:a.reason, createdById:manager.id, createdAt:new Date(`${a.at}T09:00:00.000Z`) })) })
    for (const part of chunks(seed.cases)) {
      await tx.auditCase.createMany({ data:part.map(c => ({
        id:c.id, batchId:c.importId, auditType:typeToDb(c.type), doctorId:c.doctorId ? doctorIds[c.doctorId] : null, assignmentId:c.assignmentId, claimId:c.claim, hospital:c.hospital, patient:c.patient,
        packageName:c.package, claimAmount:c.amount, approvedAmount:c.approved, priority:c.priority, status:STATUS[c.status], caseDate:toDay(c.date), dueDate:toDay(c.due),
        assignedAt:c.assignedAt ? new Date(c.assignedAt) : null, returnCount:c.returns || 0
      })) })
      await tx.auditResponse.createMany({ data:part.filter(c => c.audit).map(c => ({ caseId:c.id, auditResult:c.audit.result || null, auditObservation:c.audit.observation || null, finalDecision:c.audit.decision || null, documentsAsPerStg:c.audit.stgDocuments ? c.audit.stgDocuments === 'Yes' : null, outOfPocket:c.audit.outOfPocket ? c.audit.outOfPocket === 'Yes' : null, outOfPocketAmount:c.audit.outOfPocketAmount ?? null, isDraft:Boolean(c.audit.draft), submittedAt:c.audit.submittedAt ? new Date(c.audit.submittedAt) : null })) })
      await tx.auditReview.createMany({ data:part.filter(c => c.review).map(c => ({ caseId:c.id, reviewerId:manager.id, action:c.review.action, note:c.review.note || null, createdAt:new Date(c.review.at) })) })
      await tx.assignmentHistory.createMany({ data:part.filter(c => c.doctorId).map(c => ({ caseId:c.id, fromDoctorId:null, toDoctorId:doctorIds[c.doctorId], assignedById:manager.id, reason:reasonOf[c.assignmentId] || 'Demo assignment', createdAt:new Date(c.assignedAt) })) })
    }
    const doctorUser = await tx.doctor.findUnique({ where:{ id:doctorIds[1] }, select:{ userId:true } })
    await tx.notification.createMany({ data:seed.notifications.map(x => ({ userId:x.doctorId ? doctorUser.userId : manager.id, title:x.title, body:x.body, readAt:x.unread ? null : new Date(x.at), createdAt:new Date(x.at) })) })
    await tx.auditLog.createMany({ data:seed.logs.map((l, i) => ({ actorId:manager.id, action:l.action, entityType:'demo', newValue:{ detail:l.detail }, createdAt:new Date(Date.UTC(2026, 10, 1, 4, 45 - i)) })) })
  }, { timeout:120000 })
  console.log(`Added demo data: ${seed.cases.length} cases, ${seed.assignments.length} assignments, ${seed.imports.length} uploads`)
}

console.log(`Accounts: manager ${managerEmail}; doctors ${Object.values(doctorEmails).join(', ')}`)
await prisma.$disconnect()
