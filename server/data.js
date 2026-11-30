export const auditTypes = ['Medical Audit','Mortality Audit','Tele Audit','Pre Auth Audit','CPD Audit','Hospital Case Audit']

const pad = n => String(n).padStart(2,'0')
const lastDay = (y,m) => new Date(y, m, 0).getDate()
const hospitals = ['Apollo Hospitals','Fortis Healthcare','Max Super Speciality','Medanta','AIIMS Delhi','Narayana Health','Manipal Hospitals','KIMS Hospital']
const patients = ['Riya Kapoor','Aman Verma','Sana Khan','Karan Singh','Meera Joshi','Rahul Das','Pooja Nair','Imran Ali','Divya Reddy','Suresh Patil']
const priorities = ['High','Medium','Low','Medium']
const packages = {
  'Medical Audit':['CABG Package','Knee Replacement','Dialysis','Cataract Surgery'],
  'Mortality Audit':['ICU Admission','Sepsis Management','Cardiac Arrest','Stroke Care'],
  'Tele Audit':['Beneficiary Call Verification','Discharge Follow-up','Treatment Confirmation'],
  'Pre Auth Audit':['Chemotherapy','Angioplasty','Hip Replacement','Neurosurgery'],
  'CPD Audit':['Clinical Protocol Review','Prescription Audit','Discharge Summary Review'],
  'Hospital Case Audit':['Bed Occupancy Check','Infrastructure Verification','Package Compliance']
}
const statusMixes = {
  done:['Completed'],
  mixed:['Completed','Completed','Submitted','In Progress','Assigned','Completed','Returned','Assigned'],
  fresh:['Assigned','Assigned','In Progress','Submitted','Assigned']
}
const doctorNames = { 1:'Dr. Ananya Sharma', 2:'Dr. Vikram Mehta', 3:'Dr. Neha Iyer', 4:'Dr. Arjun Rao' }
// Demo audit outcomes, so analytics (turnaround, on-time, return rate, audit remarks) have real numbers to show.
const results = ['Genuine','Genuine','Abuse','Genuine','Fraud','Genuine']
const observations = {
  Genuine:['Treatment and billing match the package and records.','Admission justified; documents complete.'],
  Abuse:['Length of stay longer than clinically needed.','Package upgraded without clinical justification.'],
  Fraud:['Patient not admitted on the claimed dates.','Bills do not match hospital records.']
}
const returnNotes = ['Attach the discharge summary.','Out-of-pocket amount does not match the receipts.','Audit observation needs more detail.']
const speed = { 1:1, 2:3, 3:0, 4:5 } // extra days each demo doctor takes
const addDays = (iso, d) => { const [y,m,dd] = iso.split('-').map(Number); const x = new Date(Date.UTC(y, m-1, dd + d)); return x.toISOString().slice(0,10) }
const auditFor = (n, status, doctorId, at) => {
  if (status === 'In Progress') return { audit:{ result:results[n % results.length], observation:'', decision:'', stgDocuments:'', outOfPocket:'', outOfPocketAmount:null, draft:true } }
  if (!['Submitted','Completed','Returned'].includes(status)) return {}
  const result = results[n % results.length]
  const late = n % 7 === 0 && at < '2026-11-01' ? 32 : 0 // some older demo audits finished after their due date
  const submittedAt = `${addDays(at, 1 + (n % 5) + speed[doctorId] + late)}T11:00:00.000Z`
  const oop = n % 4 === 0
  const audit = { result, observation:observations[result][n % 2], decision:result === 'Genuine' ? 'No action required' : 'Penalty', stgDocuments:n % 5 === 0 ? 'No' : 'Yes', outOfPocket:oop ? 'Yes' : 'No', outOfPocketAmount:oop ? 500 + (n * 137) % 20000 : null, draft:false, submittedAt }
  if (status === 'Submitted') return { audit }
  if (status === 'Returned') return { audit, returns:1, review:{ action:'return', note:returnNotes[n % returnNotes.length], by:'Priya Nair', at:submittedAt } }
  return { audit, returns:n % 6 === 0 ? 1 : 0, review:{ action:'approve', note:'', by:'Priya Nair', at:submittedAt } }
}

// Each upload adds cases of one audit type. "splits" is how the manager divided them between doctors
// (the rest stay unassigned). CPD Audit Nov 2026 mirrors "2000 cases: 1500 to X, 500 to Y" at a small scale.
const uploads = [
  { type:'CPD Audit', year:2026, month:11, count:40, splits:[[1,30],[3,10]], mix:'fresh' },
  { type:'Mortality Audit', year:2026, month:11, count:20, splits:[[4,12]], mix:'fresh' },
  { type:'Medical Audit', year:2026, month:10, count:36, splits:[[1,20],[2,16]], mix:'mixed' },
  { type:'Tele Audit', year:2026, month:10, count:24, splits:[[1,24]], mix:'mixed' },
  { type:'Hospital Case Audit', year:2026, month:10, count:16, splits:[], mix:'fresh' },
  { type:'Pre Auth Audit', year:2026, month:9, count:30, splits:[[2,18],[1,12]], mix:'mixed' },
  { type:'Mortality Audit', year:2026, month:8, count:20, splits:[[2,20]], mix:'done' },
  { type:'CPD Audit', year:2026, month:6, count:12, splits:[[3,12]], mix:'done' },
  { type:'Medical Audit', year:2025, month:11, count:24, splits:[[1,24]], mix:'done' },
  { type:'Hospital Case Audit', year:2025, month:10, count:16, splits:[[3,16]], mix:'done' }
]

const imports = [], assignments = [], cases = []
let caseNo = 90001
uploads.forEach((u, ui) => {
  const importId = `IMP-${u.year}-${pad(ui + 1)}`
  const at = `${u.year}-${pad(u.month)}-01`
  imports.push({ id:importId, type:u.type, fileName:`${u.type.toLowerCase().replaceAll(' ','-')}-${u.year}-${pad(u.month)}.xlsx`, uploadedBy:'Priya Nair', at, count:u.count })
  const due = `${u.year}-${pad(u.month)}-${lastDay(u.year,u.month)}`
  const owners = []
  u.splits.forEach(([doctorId, n], si) => {
    const id = `ASG-${u.year}-${pad(ui + 1)}${si + 1}`
    assignments.push({ id, type:u.type, doctorId, doctor:doctorNames[doctorId], count:n, due, at, by:'Priya Nair', reason:`${u.type} distribution`, from:null })
    for (let k = 0; k < n; k++) owners.push({ doctorId, assignmentId:id })
  })
  for (let i = 0; i < u.count; i++) {
    const n = caseNo++
    const owner = owners[i]
    const amount = 50000 + ((n * 7919) % 40) * 10000
    const list = packages[u.type]
    const status = owner ? statusMixes[u.mix][i % statusMixes[u.mix].length] : 'Uploaded'
    cases.push({
      id:`CASE-${n}`, type:u.type, importId, doctorId:owner?.doctorId ?? null, assignmentId:owner?.assignmentId ?? null,
      claim:`CLM-${700000 + n}`, hospital:hospitals[n % hospitals.length], patient:patients[n % patients.length], package:list[n % list.length],
      amount, approved:amount - ((n * 13) % 5) * 5000,
      status, priority:priorities[n % priorities.length], date:`${u.year}-${pad(u.month)}-${pad(1 + (i * 5) % 27)}`, due:owner ? due : null,
      assignedAt:owner ? `${at}T09:00:00.000Z` : null,
      ...(owner ? auditFor(n, status, owner.doctorId, at) : {})
    })
  }
})

export const seed = {
  settings: { organization:'National Health Audit Authority', defaultSla:7, requireRemarks:true, emailNotifications:true, timezone:'Asia/Kolkata' },
  masterOptions: {
    // Shown on the form as "Audit remarks" and "Action suggested"; editable on the Master data page.
    auditResult:['Abuse','Genuine','Fraud'],
    finalDecision:['Penalty','No action required']
  },
  imports,
  assignments,
  assignmentHistory: [],
  doctors: [
    { id:1, name:'Dr. Ananya Sharma', initials:'AS', specialty:'Internal Medicine', avg:'4.2 min', score:92, status:'Active' },
    { id:2, name:'Dr. Vikram Mehta', initials:'VM', specialty:'Cardiology', avg:'5.1 min', score:86, status:'Active' },
    { id:3, name:'Dr. Neha Iyer', initials:'NI', specialty:'Claims Review', avg:'3.9 min', score:89, status:'Active' },
    { id:4, name:'Dr. Arjun Rao', initials:'AR', specialty:'Surgery', avg:'6.0 min', score:78, status:'Active' }
  ],
  cases,
  notifications: [
    { id:3, title:'New cases assigned', body:'30 CPD Audit cases were assigned to you, due 30 Nov 2026.', doctorId:1, at:'2026-11-01T10:15:00.000Z', unread:true },
    { id:2, title:'Audit submitted', body:'CASE-90004 (CPD Audit) from Dr. Ananya Sharma is ready for review.', doctorId:null, at:'2026-11-20T09:30:00.000Z', unread:true },
    { id:1, title:'Upload completed', body:'CPD Audit: 40 cases were added.', doctorId:null, at:'2026-11-01T10:02:00.000Z', unread:false }
  ],
  logs: [
    { time:'01 Nov 2026, 10:15 am', actor:'Priya Nair', action:'Distributed audit cases', detail:'CPD Audit · 30 to Dr. Ananya Sharma, 10 to Dr. Neha Iyer' },
    { time:'01 Nov 2026, 10:02 am', actor:'Priya Nair', action:'Uploaded cases', detail:'CPD Audit · 40 cases' }
  ]
}
