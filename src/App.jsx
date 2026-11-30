import React, { createContext, useCallback, useContext, useEffect, useId, useRef, useState } from 'react'
import { Routes, Route, NavLink, Link, useNavigate, useParams, useSearchParams, useLocation, Navigate } from 'react-router-dom'
import { LayoutDashboard, ClipboardCheck, Layers3, Users, BarChart3, FileBarChart, Bell, Settings, Search, ChevronDown, Menu, X, Plus, Upload, ArrowUpRight, Clock3, CheckCircle2, AlertTriangle, SlidersHorizontal, Download, ArrowLeft, Paperclip, Save, Send, ShieldCheck, Database, LogOut, PanelLeftClose, Activity, FileSpreadsheet, Eye, UserRoundCheck, ArrowUp, ArrowDown, ArrowUpDown, Trash2, Shuffle, History, Inbox, RotateCcw, ChevronLeft, ChevronRight } from 'lucide-react'
import { BarChart, Bar, PieChart, Pie, Cell, ResponsiveContainer, XAxis, YAxis, CartesianGrid, Tooltip, Legend } from 'recharts'

const BSSS_LOGO='/brand/bsss-logo.jpg'
const BrandLogo=()=><div className="brandmark logo"><img src={BSSS_LOGO} alt="Bihar Swasthya Suraksha Samiti logo"/></div>
const money = n => `₹${new Intl.NumberFormat('en-IN').format(n)}`
const MASTER_LABELS={auditResult:'Audit remarks',finalDecision:'Action suggested'}
// Colours for audit remarks; any other value uses the neutral colour.
const REMARK_COLORS={Genuine:'#1f7a3a',Abuse:'#e6a73d',Fraud:'#c75545'}
const FINDING_COLORS=['#1f7a3a','#e6a73d','#496f9e','#b56576','#7a8b5a','#b9c5c2','#8a6fb0']
const fallback={doctors:[],cases:[],imports:[],assignments:[],assignmentHistory:[],notifications:[],logs:[],typeTotals:{},storageMode:'local'}

// ---------- Shared rules: the same definitions are used on every screen ----------
const AUDIT_TYPES=['Medical Audit','Mortality Audit','Tele Audit','Pre Auth Audit','CPD Audit','Hospital Case Audit']
const MONTHS=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']
const DONE=['Submitted','Completed']
const NOT_STARTED=['Uploaded','Assigned','Reassigned']
const PRIORITY={High:3,Medium:2,Low:1}
const NO_FILTER={type:'',year:'',month:''}
const pad=n=>String(n).padStart(2,'0')
const isoDay=d=>`${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`
const today=()=>isoDay(new Date())
const typesOf=data=>data.auditTypes||AUDIT_TYPES
const slug=t=>t.toLowerCase().replaceAll(' ','-')
const fmtDate=iso=>{if(!iso)return '—';const [y,m,d]=iso.split('-');return `${Number(d)} ${MONTHS[m-1]} ${y}`}
const ago=iso=>{const s=(Date.now()-new Date(iso))/1000;if(s<60)return 'Just now';if(s<3600)return `${Math.floor(s/60)} min ago`;if(s<86400)return `${Math.floor(s/3600)} hr ago`;return fmtDate(isoDay(new Date(iso)))}
const yearsOf=dates=>[...new Set(dates.filter(Boolean).map(d=>d.slice(0,4)))].sort().reverse()
// Matches a case against the audit type / year / month filter (by case date).
const inPeriod=(item,f,key='date')=>(!f.type||item.type===f.type)&&(!f.year||item[key]?.startsWith(f.year))&&(!f.month||item[key]?.slice(5,7)===f.month)
const doctorName=(data,id)=>data.doctors.find(d=>d.id===id)?.name
const pct=(a,b)=>b?Math.round(a/b*100):0
const isOverdue=c=>Boolean(c.due)&&c.due<today()&&!DONE.includes(c.status)
const defaultDue=data=>isoDay(new Date(Date.now()+(Number(data.settings?.defaultSla)||7)*864e5))
// Local calendar day of a timestamp (India time for users in India); plain YYYY-MM-DD dates pass through unchanged.
const localDay=x=>!x?'':/^\d{4}-\d{2}-\d{2}$/.test(x)?x:isoDay(new Date(x))
const caseUrl=id=>`/audits/${encodeURIComponent(id)}`
const caseApi=(id,rest='')=>`/api/cases/${encodeURIComponent(id)}${rest}`

// Every server call goes through api(): it never throws and always resolves to {ok,status,data,error}.
// A 401 outside /api/auth/ means the session has ended, so the app signs out and shows the sign-in screen.
const SESSION_ENDED='Your session has ended, please sign in again.'
let onSessionEnded=()=>{}
async function api(url,{json,...opts}={}){
 if(json!==undefined)opts={method:'POST',...opts,headers:{'Content-Type':'application/json',...opts.headers},body:JSON.stringify(json)}
 let r,text
 try{r=await fetch(url,opts);text=await r.text()}catch{return {ok:false,status:0,data:null,error:'Could not reach the server. Check your connection and try again.'}}
 let data=null,parsed=!text
 if(text)try{data=JSON.parse(text);parsed=true}catch{/* not JSON */}
 if(r.status===401&&!url.startsWith('/api/auth/')){onSessionEnded(SESSION_ENDED);return {ok:false,status:401,data,error:SESSION_ENDED}}
 if(r.ok&&parsed)return {ok:true,status:r.status,data,error:''}
 return {ok:false,status:r.status,data,error:data?.error||(r.ok?'The server sent an unexpected response. Please try again.':`Something went wrong (error ${r.status}). Please try again.`)}
}
const postJson=(url,body)=>api(url,{json:body})
const sendJson=(method,url,body)=>api(url,{method,json:body})
// Runs an async action once at a time: ignores clicks while busy, always clears busy, shows server errors as a toast.
function useBusy(){const [busy,setBusy]=useState(false);const lock=useRef(false);const run=useCallback(async fn=>{if(lock.current)return;lock.current=true;setBusy(true);try{return await fn()}finally{lock.current=false;setBusy(false)}},[]);return [busy,run]}
// cases = unassigned + pending (with a doctor, not done) + done (submitted + approved)
const stats=list=>{let done=0,approved=0,unassigned=0,overdue=0;for(const c of list){if(DONE.includes(c.status)){done++;if(c.status==='Completed')approved++}else if(c.doctorId==null)unassigned++;if(isOverdue(c))overdue++}return {cases:list.length,done,approved,unassigned,pending:list.length-done-unassigned,overdue,progress:pct(done,list.length)}}

const addDays=(iso,days)=>{const [y,m,d]=iso.split('-').map(Number);return isoDay(new Date(y,m-1,d+days))}
const isDueSoon=c=>Boolean(c.due)&&!DONE.includes(c.status)&&c.due>=today()&&c.due<=addDays(today(),3)
const byUrgency=(a,b)=>Number(isOverdue(b))-Number(isOverdue(a))||String(a.due||'9999').localeCompare(String(b.due||'9999'))||(PRIORITY[b.priority]||0)-(PRIORITY[a.priority]||0)||a.id.localeCompare(b.id,'en',{numeric:true})
// The order a doctor should work in: overdue first, then nearest due date, then priority.
const workQueue=cases=>cases.filter(c=>!DONE.includes(c.status)).sort(byUrgency)
// The order a manager should review in: oldest submission first.
const reviewQueue=cases=>cases.filter(c=>c.status==='Submitted').sort((a,b)=>String(a.audit?.submittedAt||'').localeCompare(String(b.audit?.submittedAt||''))||a.id.localeCompare(b.id,'en',{numeric:true}))

// Small pop-up confirmations instead of browser alert boxes.
const ToastContext=createContext(()=>{})
const useToast=()=>useContext(ToastContext)
function ToastHost({children}){
 const [items,setItems]=useState([])
 const dismiss=id=>setItems(x=>x.filter(t=>t.id!==id))
 const push=useCallback((text,tone='ok')=>{const id=Date.now()+Math.random();setItems(x=>[...x.slice(-3),{id,text,tone}]);setTimeout(()=>setItems(x=>x.filter(t=>t.id!==id)),tone==='error'?7000:4000)},[])
 return <ToastContext.Provider value={push}>{children}<div className="toasts" role="status" aria-live="polite">{items.map(t=><div key={t.id} className={`toast ${t.tone}`}>{t.tone==='error'?<AlertTriangle/>:<CheckCircle2/>}<span>{t.text}</span><button type="button" aria-label="Dismiss" onClick={()=>dismiss(t.id)}><X/></button></div>)}</div></ToastContext.Provider>
}

// Accessible dialog: labelled by its title, Escape closes it, focus moves inside on open and returns to the opener on close.
function Modal({eyebrow,title,close,small=false,children}){
 const ref=useRef(null); const titleId=useId(); const closeRef=useRef(close); useEffect(()=>{closeRef.current=close})
 useEffect(()=>{const opener=document.activeElement;const el=ref.current;(el.querySelector('[autofocus],input:not([type=hidden]):not(:disabled),select:not(:disabled),textarea:not(:disabled)')||el).focus()
  const onKey=e=>{if(e.key==='Escape'){e.stopPropagation();closeRef.current()}};window.addEventListener('keydown',onKey);return ()=>{window.removeEventListener('keydown',onKey);if(opener?.isConnected)opener.focus()}},[])
 return <div className="modal-bg"><div className={`modal ${small?'small-modal':''}`} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} ref={ref}><div className="modal-head"><div>{eyebrow&&<small>{eyebrow}</small>}<h2 id={titleId}>{title}</h2></div><button type="button" className="icon-btn" onClick={close} aria-label="Close"><X/></button></div>{children}</div></div>
}

// Loads data, then reloads whenever the server announces a change (and when the tab becomes visible again).
function useApi(enabled=true){
 const [data,setData]=useState(fallback);const [loaded,setLoaded]=useState(false);const [failed,setFailed]=useState('');const [live,setLive]=useState({state:'connecting',at:null})
 const refresh=useCallback(async()=>{if(!enabled)return;const r=await api('/api/data');if(r.ok){setData(r.data);setLoaded(true);setFailed('');setLive(l=>({...l,at:new Date()}))}else if(r.status!==401)setFailed(r.error)},[enabled])
 useEffect(()=>{
  if(!enabled)return
  refresh();let timer,retry,events,closed=false
  // The browser retries dropped streams by itself; if it gives up (HTTP error), check the session and reconnect, or sign out on 401.
  const connect=()=>{
   events=new EventSource('/api/events')
   events.onopen=()=>{setLive(l=>({...l,state:'live'}));refresh()}
   events.onmessage=()=>{clearTimeout(timer);timer=setTimeout(refresh,150)}
   events.onerror=()=>{setLive(l=>({...l,state:'reconnecting'}));if(events.readyState!==2)return;events.close();api('/api/auth/me').then(r=>{if(closed)return;if(r.status===401)onSessionEnded(SESSION_ENDED);else retry=setTimeout(connect,5000)})}
  }
  connect()
  const onVisible=()=>{if(document.visibilityState==='visible')refresh()}
  document.addEventListener('visibilitychange',onVisible)
  return ()=>{closed=true;clearTimeout(timer);clearTimeout(retry);events.close();document.removeEventListener('visibilitychange',onVisible)}
 },[enabled,refresh])
 return {data,loaded,failed,live,refresh}
}

function App(){
 const [session,setSession]=useState(undefined); const [notice,setNotice]=useState('')
 useEffect(()=>{onSessionEnded=msg=>{setNotice(msg);setSession(null)};api('/api/auth/me').then(r=>setSession(r.ok?r.data:null));return ()=>{onSessionEnded=()=>{}}},[])
 const ws=useApi(Boolean(session)); const [rail,setRail]=useState(false)
 // Below 1100px the sidebar becomes a slide-out menu; it closes on navigation, backdrop click or Escape.
 const narrow=useMedia('(max-width: 1100px)'); const [menuOpen,setMenuOpen]=useState(false); const {pathname,search}=useLocation()
 useEffect(()=>setMenuOpen(false),[pathname,search,narrow])
 useEffect(()=>{if(!menuOpen)return;const onKey=e=>{if(e.key==='Escape')setMenuOpen(false)};window.addEventListener('keydown',onKey);return ()=>window.removeEventListener('keydown',onKey)},[menuOpen])
 const collapsed=rail&&!narrow
 if(session===undefined)return <div className="auth-loading"><img src={BSSS_LOGO} alt=""/>Loading BSSS AuditFlow…</div>
 if(!session)return <Login notice={notice} onLogin={user=>{setSession(user);location.reload()}}/>
 const role=session.role; const manager=role==='manager'; const d=ws.data, r=ws.refresh
 const only=el=>manager?el:<Navigate to="/"/>
 const logout=async()=>{await api('/api/auth/logout',{method:'POST'});setNotice('');setSession(null)}
 return <ToastHost><div className="app"><Sidebar role={role} rail={collapsed} data={d} drawer={narrow} open={menuOpen}/>{narrow&&menuOpen&&<div className="drawer-backdrop" onClick={()=>setMenuOpen(false)} aria-hidden="true"/>}<div className={`shell ${collapsed?'rail':''}`}><Topbar role={role} user={session} logout={logout} rail={collapsed} onMenu={()=>narrow?setMenuOpen(true):setRail(!rail)} narrow={narrow} notifications={d.notifications} live={ws.live} cases={d.cases}/><main>{!ws.loaded?<div className="page-loading" role="status">{ws.failed?<><AlertTriangle aria-hidden="true"/>{ws.failed}<button className="btn small" onClick={r}>Try again</button></>:<><span className="spinner" aria-hidden="true"/>Loading your workspace…</>}</div>:<Routes>
  <Route path="/review" element={only(<ReviewQueue data={d} refresh={r}/>)}/>
  <Route path="/" element={manager?<ManagerDashboard data={d} user={session}/>:<DoctorDashboard data={d} user={session}/>}/>
  <Route path="/types" element={only(<AuditTypes data={d} refresh={r}/>)}/>
  <Route path="/types/:slug" element={only(<TypeDetail data={d} refresh={r}/>)}/>
  <Route path="/assignments" element={only(<Assignments data={d} refresh={r}/>)}/>
  <Route path="/imports" element={only(<Uploads data={d} refresh={r}/>)}/>
  <Route path="/audits" element={<MyAudits data={d} role={role} refresh={r}/>}/>
  <Route path="/audits/:id" element={<AuditWorkspace data={d} refresh={r} role={role}/>}/>
  <Route path="/doctors" element={only(<Doctors data={d} refresh={r}/>)}/>
  <Route path="/analytics" element={<Analytics data={d} role={role}/>}/>
  <Route path="/reports" element={only(<Reports data={d}/>)}/>
  <Route path="/notifications" element={<Notifications data={d} refresh={r}/>}/>
  <Route path="/masters" element={only(<Masters data={d} refresh={r}/>)}/>
  <Route path="/logs" element={only(<AuditLogs data={d}/>)}/>
  <Route path="/settings" element={only(<AppSettings data={d} refresh={r}/>)}/>
  <Route path="*" element={<Navigate to="/"/>}/>
 </Routes>}</main></div></div></ToastHost>
}

function useMedia(query){const [match,setMatch]=useState(()=>window.matchMedia(query).matches);useEffect(()=>{const m=window.matchMedia(query);const on=()=>setMatch(m.matches);on();m.addEventListener('change',on);return ()=>m.removeEventListener('change',on)},[query]);return match}

function Sidebar({role,rail,data,drawer=false,open=false}){ const toReview=reviewQueue(data.cases).length; const badges={'/review':toReview}; const manager=[['/','Dashboard',LayoutDashboard],['/types','Audit types',Layers3],['/review','Review',Inbox],['/audits','All cases',ClipboardCheck],['/assignments','Assignments',UserRoundCheck],['/doctors','Doctors',Users],['/imports','Upload history',History],['/analytics','Analytics',BarChart3],['/reports','Reports',FileBarChart],['/masters','Master data',SlidersHorizontal],['/logs','Audit logs',Activity]]; const doctor=[['/','Dashboard',LayoutDashboard],['/audits','My cases',ClipboardCheck],['/analytics','Performance',BarChart3],['/notifications','Notifications',Bell]]; return <aside className={`sidebar ${rail?'collapsed':''} ${drawer?'drawer':''} ${open?'open':''}`} aria-hidden={drawer&&!open?true:undefined} inert={drawer&&!open?true:undefined}><div className="brand"><BrandLogo/>{!rail&&<div><b>BSSS AuditFlow</b><span>Bihar Swasthya Suraksha Samiti</span></div>}</div><nav>{(role==='manager'?manager:doctor).map(([to,label,Icon])=><NavLink key={to} to={to} end={to==='/'} className={({isActive})=>isActive?'active':''}><Icon size={19}/>{!rail&&<span>{label}</span>}{role==='manager'&&badges[to]>0&&<em className="nav-badge" aria-label={`${badges[to]} waiting`}>{n(badges[to])}</em>}</NavLink>)}</nav>{!rail&&<div className="sidebar-bottom"><div className="storage"><Database size={17}/><div><b>Secure workspace</b><small>All systems operational</small></div></div>{role==='manager'&&<NavLink to="/settings"><Settings size={19}/>Settings</NavLink>}</div>}</aside> }

function LiveStatus({live}){const label=live.state==='live'?'Live':live.state==='reconnecting'?'Reconnecting…':'Connecting…';return <span className={`live-status ${live.state}`} title={live.at?`${label} · last updated ${live.at.toLocaleTimeString()}`:label}><i/><span className="live-label">{label}</span>{live.at&&<small>updated {live.at.toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',second:'2-digit'})}</small>}</span>}

// Finds any case by ID, claim, patient or hospital. Ctrl+K (Cmd+K) focuses it; arrows + Enter open a result.
function GlobalSearch({cases}){
 const nav=useNavigate(); const [q,setQ]=useState(''); const [open,setOpen]=useState(false); const [active,setActive]=useState(0); const ref=useRef(null)
 useEffect(()=>{const onKey=e=>{if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){e.preventDefault();ref.current?.focus()}};window.addEventListener('keydown',onKey);return ()=>window.removeEventListener('keydown',onKey)},[])
 const term=q.trim().toLowerCase(); const results=term.length<2?[]:cases.filter(c=>[c.id,c.claim,c.patient,c.hospital].some(v=>String(v||'').toLowerCase().includes(term))).slice(0,8)
 const go=c=>{nav(caseUrl(c.id));setQ('');setOpen(false);ref.current?.blur()}
 const onKeyDown=e=>{if(e.key==='ArrowDown'){e.preventDefault();setActive(a=>Math.min(a+1,results.length-1))}else if(e.key==='ArrowUp'){e.preventDefault();setActive(a=>Math.max(a-1,0))}else if(e.key==='Enter'&&results[active]){go(results[active])}else if(e.key==='Escape'){setQ('');ref.current?.blur()}}
 return <div className="global-search"><Search size={18}/><input ref={ref} value={q} role="combobox" aria-expanded={open&&term.length>=2} aria-controls="search-results" aria-label="Search cases" placeholder="Search case, claim, patient or hospital…" onChange={e=>{setQ(e.target.value);setOpen(true);setActive(0)}} onFocus={()=>setOpen(true)} onBlur={()=>setTimeout(()=>setOpen(false),150)} onKeyDown={onKeyDown}/><kbd>Ctrl K</kbd>
  {open&&term.length>=2&&<div className="search-results" id="search-results" role="listbox">{results.length?results.map((c,i)=><button key={c.id} type="button" role="option" aria-selected={i===active} className={i===active?'active':''} onMouseDown={e=>{e.preventDefault();go(c)}}><div><b>{c.id}</b><span>{c.type} · {c.hospital}{c.patient?` · ${c.patient}`:''}</span></div><Badge>{c.status}</Badge></button>):<p>No cases match “{q}”.</p>}</div>}
 </div>
}

function Topbar({role,user,logout,rail,onMenu,narrow,notifications,live,cases}){
 const [open,setOpen]=useState(false); const wrap=useRef(null); const unread=notifications.filter(x=>x.unread).length
 // The account menu closes on any click outside it, or Escape.
 useEffect(()=>{if(!open)return;const onDown=e=>{if(!wrap.current?.contains(e.target))setOpen(false)};const onKey=e=>{if(e.key==='Escape')setOpen(false)};document.addEventListener('mousedown',onDown);window.addEventListener('keydown',onKey);return ()=>{document.removeEventListener('mousedown',onDown);window.removeEventListener('keydown',onKey)}},[open])
 return <header className="topbar"><button className="icon-btn" onClick={onMenu} aria-label={narrow?'Open menu':'Collapse sidebar'}>{narrow||rail?<Menu/>:<PanelLeftClose/>}</button><GlobalSearch cases={cases}/><LiveStatus live={live}/><div className="top-actions"><NavLink className="icon-btn notify" to="/notifications" aria-label={`Notifications${unread?`, ${unread} unread`:''}`}><Bell size={20}/>{unread>0&&<i>{unread>99?'99+':unread}</i>}</NavLink><div className="user-wrap" ref={wrap}><button className="user" aria-expanded={open} aria-haspopup="menu" onClick={()=>setOpen(!open)}><span className="avatar">{user.initials}</span><span className="user-copy"><b>{user.name}</b><small>{role==='manager'?'Audit Manager':'Doctor / Auditor'}</small></span><ChevronDown size={16}/></button>{open&&<div className="user-menu" role="menu"><small>SIGNED IN AS</small><div className="user-menu-id"><b>{user.name}</b><span>{user.email}</span></div><hr/><button role="menuitem" onClick={logout}><LogOut/> Sign out</button></div>}</div></div></header>
}

const PageHead=({eyebrow,title,desc,action})=><div className="page-head"><div><small>{eyebrow}</small><h1>{title}</h1>{desc&&<p>{desc}</p>}</div>{action}</div>
const Stat=({label,value,sub,icon:Icon,tone='green'})=><div className="stat card"><div className={`stat-icon ${tone}`}><Icon size={20}/></div><div className="stat-label">{label}</div><div className="stat-value">{value}</div><div className="stat-sub">{sub}</div></div>
const Badge=({children})=><span className={`badge ${String(children).toLowerCase().replaceAll(' ','-')}`}>{children}</span>
const n=v=>Number(v||0).toLocaleString('en-IN')

function useSort(key,dir='desc'){
 const [sort,setSort]=useState({key,dir})
 const toggle=k=>setSort(s=>({key:k,dir:s.key===k?(s.dir==='asc'?'desc':'asc'):'asc'}))
 const apply=rows=>[...rows].sort((a,b)=>{const x=a[sort.key],y=b[sort.key];const r=typeof x==='number'&&typeof y==='number'?x-y:String(x??'').localeCompare(String(y??''),'en',{numeric:true});return sort.dir==='asc'?r:-r})
 return {sort,toggle,apply}
}
function SortTh({label,k,s}){const on=s.sort.key===k;const Icon=on?(s.sort.dir==='asc'?ArrowUp:ArrowDown):ArrowUpDown;return <th aria-sort={on?(s.sort.dir==='asc'?'ascending':'descending'):undefined}><button type="button" className={`sort-btn ${on?'on':''}`} onClick={()=>s.toggle(k)}>{label}<Icon/></button></th>}
// Shows rows page by page (large audits can have thousands of cases).
function usePage(rows,resetKey,size=50){
 const [page,setPage]=useState(0)
 useEffect(()=>setPage(0),[resetKey])
 const pages=Math.max(1,Math.ceil(rows.length/size));const p=Math.min(page,pages-1)
 const bar=rows.length>size?<div className="pager"><span>{n(p*size+1)}–{n(Math.min(rows.length,(p+1)*size))} of {n(rows.length)}</span><button className="btn small" disabled={p===0} onClick={()=>setPage(p-1)}>Previous</button><button className="btn small" disabled={p>=pages-1} onClick={()=>setPage(p+1)}>Next</button></div>:null
 return {rows:rows.slice(p*size,(p+1)*size),bar}
}

function PeriodFilters({value,onChange,years,types}){
 const set=k=>e=>onChange({...value,[k]:e.target.value})
 return <div className="period-filters">
  {types&&<select className="filter-select" aria-label="Audit type" value={value.type} onChange={set('type')}><option value="">All audit types</option>{types.map(t=><option key={t}>{t}</option>)}</select>}
  <select className="filter-select" aria-label="Year" value={value.year} onChange={set('year')}><option value="">All years</option>{years.map(y=><option key={y}>{y}</option>)}</select>
  <select className="filter-select" aria-label="Month" value={value.month} onChange={set('month')}><option value="">All months</option>{MONTHS.map((m,i)=><option key={m} value={pad(i+1)}>{m}</option>)}</select>
  {(value.type||value.year||value.month)&&<button type="button" className="btn small" onClick={()=>onChange({...NO_FILTER})}><X/>Clear</button>}
 </div>
}
const ProgressCell=({value})=><div className="progress-cell"><div className="progress"><i style={{width:`${value}%`}}/></div><b>{value}%</b></div>
const Overdue=({value})=>value?<span className="bad">{n(value)}</span>:<span className="muted">0</span>

// ---------- Summary table: cases by audit type (or by doctor), same filters and sorting everywhere ----------
function WorkSummary({data,role,title,desc}){
 const manager=role==='manager'
 const [filter,setFilter]=useState(NO_FILTER);const [group,setGroup]=useState('type');const s=useSort('name','asc')
 const types=typesOf(data);const cases=data.cases.filter(c=>inPeriod(c,filter))
 const groups=new Map(group==='type'?types.filter(t=>!filter.type||t===filter.type).map(t=>[t,[]]):[])
 for(const c of cases){const k=group==='type'?c.type:(c.doctorId??'none');if(!groups.has(k))groups.set(k,[]);groups.get(k).push(c)}
 // For doctors: how many cases the whole audit type has in the chosen period (their share is "Assigned to me").
 const typeTotal=t=>Object.entries(data.typeTotals||{}).reduce((sum,[k,v])=>{const [ty,ym]=k.split('|');return ty===t&&(!filter.year||ym.startsWith(filter.year))&&(!filter.month||ym.slice(5,7)===filter.month)?sum+v:sum},0)
 const nameOf=k=>group==='type'?k:k==='none'?'Unassigned':doctorName(data,k)||`Doctor ${k}`
 const rows=s.apply([...groups].map(([k,list])=>({key:k,name:nameOf(k),...stats(list),typeTotal:manager?0:typeTotal(k)})))
 const total={...stats(cases),typeTotal:rows.reduce((sum,r)=>sum+r.typeTotal,0)}
 const cols=manager?[['cases','Cases'],...(group==='type'?[['unassigned','Unassigned']]:[]),['pending','Pending with doctor'],['done','Done'],['approved','Approved'],['overdue','Overdue']]:[['typeTotal','Total in audit type'],['cases','Assigned to me'],['done','Done'],['approved','Approved'],['pending','Pending'],['overdue','Overdue']]
 const cell=(r,k)=>k==='overdue'?<Overdue value={r[k]}/>:n(r[k])
 return <section className="card table-card section-block"><div className="card-head"><div><h3>{title}</h3><p>{desc}</p></div></div>
  <div className="card-controls">{manager?<div className="segmented">{[['type','By audit type'],['doctor','By doctor']].map(([k,l])=><button key={k} type="button" aria-pressed={group===k} className={group===k?'active':''} onClick={()=>setGroup(k)}>{l}</button>)}</div>:<span/>}<PeriodFilters value={filter} onChange={setFilter} years={yearsOf(data.cases.map(c=>c.date))} types={types}/></div>
  <div className="table-scroll"><table><thead><tr><SortTh label={group==='type'?'Audit type':'Doctor'} k="name" s={s}/>{cols.map(([k,l])=><SortTh key={k} label={l} k={k} s={s}/>)}<SortTh label="Progress" k="progress" s={s}/></tr></thead>
  <tbody>{rows.map(r=><tr key={r.key}><td>{manager&&group==='type'?<Link className="row-link" to={`/types/${slug(r.name)}`}>{r.name}</Link>:<b>{r.name}</b>}</td>{cols.map(([k])=><td key={k}>{cell(r,k)}</td>)}<td><ProgressCell value={r.progress}/></td></tr>)}{!rows.length&&<tr><td colSpan={cols.length+2} className="empty">No cases match these filters.</td></tr>}</tbody>
  <tfoot><tr><td>Total</td>{cols.map(([k])=><td key={k}>{cell(total,k)}</td>)}<td><ProgressCell value={total.progress}/></td></tr></tfoot></table></div>
 </section>
}

// One card per audit type with live counts; click through to the type page.
function TypeCards({data,filter}){return <div className="type-grid">{typesOf(data).map(t=>{const s=stats(data.cases.filter(c=>c.type===t&&inPeriod(c,filter)));return <Link key={t} to={`/types/${slug(t)}`} className="card type-card"><div className="type-card-head"><h3>{t}</h3><ArrowUpRight/></div><div className="type-total"><b>{n(s.cases)}</b><span>cases · {s.progress}% done</span></div><div className="progress"><i style={{width:`${s.progress}%`}}/></div><dl><div><dt>Unassigned</dt><dd>{n(s.unassigned)}</dd></div><div><dt>Pending</dt><dd>{n(s.pending)}</dd></div><div><dt>Done</dt><dd>{n(s.done)}</dd></div><div><dt>Overdue</dt><dd><Overdue value={s.overdue}/></dd></div></dl></Link>})}</div>}

// Assignment records (who got how many cases, due when) with their live progress.
function AssignmentTable({data,assignments,showDoctor,showType}){
 const s=useSort('due','asc')
 const rows=s.apply(assignments.map(a=>{const list=data.cases.filter(c=>c.assignmentId===a.id);const st=stats(list);return {...a,current:list.length,...st,state:!list.length?'Moved':st.done===list.length?'Done':st.overdue?'Overdue':'On track'}}))
 const {rows:visible,bar}=usePage(rows,JSON.stringify(s.sort),20)
 return <><div className="table-scroll"><table><thead><tr><SortTh label="Assigned on" k="at" s={s}/>{showType&&<SortTh label="Audit type" k="type" s={s}/>}{showDoctor&&<SortTh label="Doctor" k="doctor" s={s}/>}<SortTh label="Cases given" k="count" s={s}/><SortTh label="Still with doctor" k="current" s={s}/><SortTh label="Done" k="done" s={s}/><SortTh label="Pending" k="pending" s={s}/><SortTh label="Due" k="due" s={s}/><SortTh label="Status" k="state" s={s}/></tr></thead><tbody>{visible.map(a=><tr key={a.id}><td><b>{fmtDate(a.at)}</b><small>by {a.by}{a.from?` · from ${a.from}`:''}</small></td>{showType&&<td>{a.type}</td>}{showDoctor&&<td>{a.doctor}</td>}<td>{n(a.count)}</td><td>{n(a.current)}</td><td>{n(a.done)}</td><td>{n(a.pending)}</td><td>{fmtDate(a.due)}</td><td><Badge>{a.state}</Badge></td></tr>)}{!rows.length&&<tr><td colSpan={9} className="empty">No assignments yet.</td></tr>}</tbody></table></div>{bar}</>
}

// "What should I do next?" — most urgent first, each with a one-click action.
function Attention({items}){return <section className="card attention section-block"><div className="card-head"><div><h3>Needs attention</h3><p>What to do next, most urgent first</p></div></div>{items.length?<ul>{items.map(x=><li key={x.key} className={x.tone}><span className="dot" aria-hidden="true"/><div><b>{x.title}</b><small>{x.detail}</small></div><Link className="btn small" to={x.to}>{x.action}<ArrowUpRight/></Link></li>)}</ul>:<p className="empty-note all-clear"><CheckCircle2/>All clear. Nothing needs your attention right now.</p>}</section>}

function managerAttention(data){
 const items=[]
 for(const d of data.doctors){const mine=data.cases.filter(c=>c.doctorId===d.id);const overdue=mine.filter(isOverdue).length;if(overdue)items.push({key:`o${d.id}`,tone:'red',sort:-overdue,title:`${d.name}: ${n(overdue)} overdue ${overdue===1?'case':'cases'}`,detail:`${n(mine.filter(c=>!DONE.includes(c.status)).length)} pending in total. Consider moving not-started cases.`,to:`/audits?doctor=${d.id}&tab=Overdue`,action:'View'})}
 items.sort((a,b)=>a.sort-b.sort)
 const toReview=reviewQueue(data.cases); if(toReview.length)items.push({key:'review',tone:'blue',title:`${n(toReview.length)} ${toReview.length===1?'audit is':'audits are'} waiting for your review`,detail:`Oldest submitted by ${doctorName(data,toReview[0].doctorId)||'a doctor'} (${toReview[0].type}).`,to:'/review',action:'Review'})
 for(const t of typesOf(data)){const k=data.cases.filter(c=>c.type===t&&c.doctorId==null&&!DONE.includes(c.status)).length;if(k)items.push({key:`u${t}`,tone:'amber',title:`${t}: ${n(k)} ${k===1?'case is':'cases are'} not assigned`,detail:'Split them between doctors by count.',to:`/types/${slug(t)}`,action:'Assign'})}
 return items
}
function doctorAttention(data){
 const items=[]; const cases=data.cases
 const overdue=cases.filter(isOverdue).length; if(overdue)items.push({key:'overdue',tone:'red',title:`${n(overdue)} ${overdue===1?'case is':'cases are'} overdue`,detail:'Past their due date. These are first in your queue.',to:'/audits?tab=Overdue',action:'Open'})
 const returned=cases.filter(c=>c.status==='Returned'); if(returned.length)items.push({key:'returned',tone:'amber',title:`${n(returned.length)} ${returned.length===1?'audit was':'audits were'} returned for correction`,detail:returned[0].review?.note?`Latest note: “${returned[0].review.note}”`:'Open them to see what to fix.',to:'/audits?tab=Returned',action:'Fix'})
 const soon=cases.filter(isDueSoon).length; if(soon)items.push({key:'soon',tone:'blue',title:`${n(soon)} ${soon===1?'case is':'cases are'} due in the next 3 days`,detail:'Plan these next.',to:'/audits?tab=Due soon',action:'View'})
 return items
}

// Month buckets for charts: the chosen year (or month), otherwise the last 6 months.
function chartMonths(f,years){const label=(y,m)=>`${MONTHS[Number(m)-1]} ${String(y).slice(2)}`;if(f.year)return (f.month?[f.month]:MONTHS.map((_,i)=>pad(i+1))).map(m=>({key:`${f.year}-${m}`,m:label(f.year,m)}));if(f.month)return [...years].reverse().map(y=>({key:`${y}-${f.month}`,m:label(y,f.month)}));return lastMonths(6)}
const chartPeriod=f=>f.year?(f.month?`${MONTHS[Number(f.month)-1]} ${f.year}`:`Each month of ${f.year}`):f.month?`${MONTHS[Number(f.month)-1]} of each year`:'Last 6 months'
function lastMonths(count){const now=new Date();return Array.from({length:count},(_,i)=>{const d=new Date(now.getFullYear(),now.getMonth()-(count-1-i),1);return {key:`${d.getFullYear()}-${pad(d.getMonth()+1)}`,m:`${MONTHS[d.getMonth()]} ${String(d.getFullYear()).slice(2)}`}})}

function ManagerDashboard({data,user}){
 const [filter,setFilter]=useState(NO_FILTER)
 const cases=data.cases.filter(c=>inPeriod(c,filter)); const s=stats(cases)
 const monthly=chartMonths(filter,yearsOf(data.cases.map(c=>c.date))).map(x=>{const list=cases.filter(c=>c.date?.startsWith(x.key));return {m:x.m,Cases:list.length,Done:list.filter(c=>DONE.includes(c.status)).length}})
 const findings=Object.entries(cases.filter(c=>DONE.includes(c.status)&&c.audit?.result).reduce((acc,c)=>({...acc,[c.audit.result]:(acc[c.audit.result]||0)+1}),{})).sort((a,b)=>b[1]-a[1]).map(([name,value],i)=>({name,value,color:REMARK_COLORS[name]||FINDING_COLORS[(i+3)%FINDING_COLORS.length]}))
 const findingTotal=findings.reduce((a,b)=>a+b.value,0)
 return <>
 <PageHead eyebrow="OVERVIEW" title={`Good morning, ${user.name.split(' ')[0]}`} desc="Live position of every audit type, doctor and case." action={<NavLink to="/types" className="btn primary"><Shuffle/>Assign cases</NavLink>}/>
 <div className="toolbar"><span className="muted">Counts below follow the case date filter.</span><PeriodFilters value={filter} onChange={setFilter} years={yearsOf(data.cases.map(c=>c.date))}/></div>
 <div className="stats"><Stat label="Total cases" value={n(s.cases)} sub={`${n(s.unassigned)} not yet assigned`} icon={ClipboardCheck}/><Stat label="Done" value={n(s.done)} sub={`${s.progress}% · ${n(s.approved)} approved`} icon={CheckCircle2}/><Stat label="Pending with doctors" value={n(s.pending)} sub={`${n(cases.filter(c=>c.status==='Submitted').length)} submitted, awaiting your review`} icon={Activity} tone="blue"/><Stat label="Overdue" value={n(s.overdue)} sub="Past due date, not done" icon={AlertTriangle} tone="amber"/></div>
 <Attention items={managerAttention(data)}/>
 <TypeCards data={data} filter={filter}/>
 <WorkSummary data={data} role="manager" title="Cases by audit type and doctor" desc="Done = submitted + approved. Cases = unassigned + pending + done."/>
 <div className="grid two"><section className="card chart-card"><div className="card-head"><div><h3>Monthly cases</h3><p>{chartPeriod(filter)} by case date</p></div></div><div className="big-chart"><ResponsiveContainer><BarChart data={monthly}><CartesianGrid vertical={false} stroke="#edf0ee"/><XAxis dataKey="m" axisLine={false} tickLine={false}/><YAxis axisLine={false} tickLine={false} allowDecimals={false}/><Tooltip/><Legend/><Bar isAnimationActive={false} dataKey="Cases" fill="#b9c5c2" radius={[6,6,0,0]}/><Bar isAnimationActive={false} dataKey="Done" fill="#1f7a3a" radius={[6,6,0,0]}/></BarChart></ResponsiveContainer></div></section>
 <section className="card"><div className="card-head"><div><h3>Audit remarks</h3><p>Genuine, abuse and fraud across submitted and approved audits{filter.year||filter.month?' in this period':''}</p></div></div>{findingTotal?<div className="donut-row"><div className="donut"><ResponsiveContainer><PieChart><Pie isAnimationActive={false} data={findings} innerRadius={55} outerRadius={82} paddingAngle={3} dataKey="value">{findings.map(x=><Cell key={x.name} fill={x.color}/>)}</Pie><Tooltip/></PieChart></ResponsiveContainer><div><b>{n(findingTotal)}</b><span>audits</span></div></div><div className="legend">{findings.map(x=><div key={x.name}><i style={{background:x.color}}/><span>{x.name}</span><b>{pct(x.value,findingTotal)}%</b></div>)}</div></div>:<p className="empty-note">No audits submitted yet. Audit remarks appear here as doctors submit audits.</p>}</section></div>
 </> }

function DoctorDashboard({data,user}){
 const nav=useNavigate(); const cases=data.cases; const s=stats(cases)
 const queue=workQueue(cases)
 return <>
 <PageHead eyebrow="MY WORKSPACE" title={`Good morning, ${user.name}`} desc={`You have ${n(queue.length)} pending cases${s.overdue?`, ${n(s.overdue)} overdue`:''}.`} action={<button className="btn primary" disabled={!queue.length} onClick={()=>nav(caseUrl(queue[0].id))}><ClipboardCheck/>Continue auditing</button>}/>
 <div className="stats"><Stat label="Assigned to me" value={n(s.cases)} sub={`Across ${new Set(cases.map(c=>c.type)).size} audit types`} icon={Layers3}/><Stat label="Done" value={n(s.done)} sub={`${s.progress}% · ${n(s.approved)} approved`} icon={CheckCircle2}/><Stat label="Pending" value={n(s.pending)} sub={`${n(cases.filter(c=>c.status==='Returned').length)} returned for correction`} icon={Clock3} tone="blue"/><Stat label="Overdue" value={n(s.overdue)} sub="Past due date" icon={AlertTriangle} tone="amber"/></div>
 <Attention items={doctorAttention(data)}/>
 <WorkSummary data={data} role="doctor" title="My work by audit type" desc="Your share of each audit type and how much of it you have done. Done = submitted + approved."/>
 <section className="card table-card section-block"><div className="card-head"><div><h3>My assignments</h3><p>Each time the manager gives you cases, with its due date and live progress.</p></div></div><AssignmentTable data={data} assignments={data.assignments||[]} showType/></section>
 <section className="card table-card"><div className="card-head"><div><h3>Priority queue</h3><p>Overdue first, then nearest due date</p></div><NavLink to="/audits">View all</NavLink></div><CaseTable cases={queue.slice(0,6)} compact/></section>
 </> }

// ---------- Audit types (manager) ----------
function AuditTypes({data,refresh}){const [filter,setFilter]=useState(NO_FILTER);const [modal,setModal]=useState(false);return <><PageHead eyebrow="AUDIT MANAGEMENT" title="Audit types" desc="Upload cases into an audit type, then split them between doctors by count." action={<div className="head-actions"><TemplateLink/><button className="btn primary" onClick={()=>setModal(true)}><Upload/>Upload cases</button></div>}/><div className="toolbar"><span className="muted">Open a type to assign or move cases.</span><PeriodFilters value={filter} onChange={setFilter} years={yearsOf(data.cases.map(c=>c.date))}/></div><TypeCards data={data} filter={filter}/>{modal&&<ImportModal data={data} close={()=>setModal(false)} refresh={refresh}/>}</>}

function TypeDetail({data,refresh}){
 const {slug:param}=useParams(); const [filter,setFilter]=useState(NO_FILTER); const [modal,setModal]=useState(null); const s=useSort('name','asc')
 const type=typesOf(data).find(t=>slug(t)===param)
 if(!type)return <Navigate to="/types"/>
 const all=data.cases.filter(c=>c.type===type); const cases=all.filter(c=>inPeriod(c,filter)); const t=stats(cases)
 const byDoctor=new Map(); for(const c of cases){const k=c.doctorId??'none';if(!byDoctor.has(k))byDoctor.set(k,[]);byDoctor.get(k).push(c)}
 const rows=s.apply([...byDoctor].map(([k,list])=>({key:k,name:k==='none'?'Unassigned':doctorName(data,k)||`Doctor ${k}`,...stats(list),nextDue:list.filter(c=>!DONE.includes(c.status)&&c.due).map(c=>c.due).sort()[0]||'',movable:list.filter(c=>NOT_STARTED.includes(c.status)).length})))
 const casesLink=k=>`/audits?type=${encodeURIComponent(type)}&doctor=${k}${filter.year?`&year=${filter.year}`:''}${filter.month?`&month=${filter.month}`:''}`
 return <><Link className="back" to="/types"><ArrowLeft/>All audit types</Link>
  <PageHead eyebrow="AUDIT TYPE" title={type} desc="Split cases between doctors by count, then track each doctor live." action={<button className="btn primary" disabled={!t.unassigned} title={t.unassigned?'':'No unassigned cases in this period'} onClick={()=>setModal({from:null})}><Shuffle/>{t.unassigned?`Assign ${n(t.unassigned)} unassigned cases`:"No unassigned cases"}</button>}/>
  <div className="toolbar"><span className="muted">Filter by case date</span><PeriodFilters value={filter} onChange={setFilter} years={yearsOf(all.map(c=>c.date))}/></div>
  <div className="stats"><Stat label="Total cases" value={n(t.cases)} sub={`${t.progress}% done`} icon={ClipboardCheck}/><Stat label="Unassigned" value={n(t.unassigned)} sub="Ready to assign" icon={Layers3} tone="blue"/><Stat label="Pending with doctors" value={n(t.pending)} sub={`${n(t.overdue)} overdue`} icon={Clock3} tone="amber"/><Stat label="Done" value={n(t.done)} sub={`${n(t.approved)} approved`} icon={CheckCircle2}/></div>
  <section className="card table-card section-block"><div className="card-head"><div><h3>Doctor split</h3><p>Who has how many {type} cases right now. Move takes only cases the doctor has not started.</p></div></div>
   <div className="table-scroll"><table><thead><tr><SortTh label="Doctor" k="name" s={s}/><SortTh label="Cases" k="cases" s={s}/><SortTh label="Done" k="done" s={s}/><SortTh label="Approved" k="approved" s={s}/><SortTh label="Pending" k="pending" s={s}/><SortTh label="Overdue" k="overdue" s={s}/><SortTh label="Next due" k="nextDue" s={s}/><SortTh label="Progress" k="progress" s={s}/><th/></tr></thead>
   <tbody>{rows.map(r=><tr key={r.key}><td><b>{r.name}</b>{r.key!=='none'&&<small>{n(r.movable)} not started</small>}</td><td>{n(r.cases)}</td><td>{n(r.done)}</td><td>{n(r.approved)}</td><td>{n(r.key==='none'?r.unassigned:r.pending)}</td><td><Overdue value={r.overdue}/></td><td>{fmtDate(r.nextDue)}</td><td><ProgressCell value={r.progress}/></td><td className="row-actions"><Link className="btn small" to={casesLink(r.key)}><Eye/>Cases</Link>{r.key!=='none'&&<button className="btn small" disabled={!r.movable} onClick={()=>setModal({from:r.key})}><Shuffle/>Move</button>}</td></tr>)}{!rows.length&&<tr><td colSpan={9} className="empty">No {type} cases in this period. Upload cases from the Audit types page.</td></tr>}</tbody>
   {rows.length>0&&<tfoot><tr><td>Total</td><td>{n(t.cases)}</td><td>{n(t.done)}</td><td>{n(t.approved)}</td><td>{n(t.pending+t.unassigned)}</td><td><Overdue value={t.overdue}/></td><td/><td><ProgressCell value={t.progress}/></td><td/></tr></tfoot>}</table></div></section>
  <section className="card table-card"><div className="card-head"><div><h3>Assignments</h3><p>Every split and move for {type}, with live progress.</p></div></div><AssignmentTable data={data} assignments={(data.assignments||[]).filter(a=>a.type===type)} showDoctor/></section>
  {modal&&<DistributeModal data={data} type={type} from={modal.from} initial={filter} close={()=>setModal(null)} refresh={refresh}/>}
 </>
}

// Split cases between doctors by count. from = null: unassigned cases; from = doctor id: move that doctor's not-started cases.
function DistributeModal({data,type,from,initial,close,refresh}){
 const toast=useToast()
 const [period,setPeriod]=useState({year:initial.year||'',month:initial.month||''}); const [counts,setCounts]=useState({}); const [due,setDue]=useState(defaultDue(data)); const [reason,setReason]=useState(''); const [busy,run]=useBusy(); const [error,setError]=useState('')
 const pool=data.cases.filter(c=>c.type===type&&inPeriod(c,{...period,type:''})&&(from==null?c.doctorId==null&&!DONE.includes(c.status):c.doctorId===from&&NOT_STARTED.includes(c.status)))
 const doctors=data.doctors.filter(d=>d.status==='Active'&&d.id!==from)
 const total=doctors.reduce((sum,d)=>sum+(Number(counts[d.id])||0),0); const over=total>pool.length; const bad=doctors.some(d=>counts[d.id]!==undefined&&counts[d.id]!==''&&(!Number.isInteger(Number(counts[d.id]))||Number(counts[d.id])<0))
 const split=()=>{const base=Math.floor(pool.length/doctors.length);let extra=pool.length%doctors.length;setCounts(Object.fromEntries(doctors.map(d=>[d.id,base+(extra-->0?1:0)])))}
 // Current workload per doctor across all audit types, so the manager can see who is already busy.
 const load=Object.fromEntries(doctors.map(d=>{const open=data.cases.filter(c=>c.doctorId===d.id&&!DONE.includes(c.status));return [d.id,{open:open.length,inType:open.filter(c=>c.type===type).length,overdue:open.filter(isOverdue).length}]}))
 // Fair split: each case goes to whoever currently has the fewest open cases, so totals end up as even as possible.
 const fair=()=>{const level=Object.fromEntries(doctors.map(d=>[d.id,load[d.id].open]));const give=Object.fromEntries(doctors.map(d=>[d.id,0]));for(let i=0;i<pool.length;i++){let best=doctors[0];for(const d of doctors)if(level[d.id]<level[best.id])best=d;level[best.id]++;give[best.id]++}setCounts(give)}
 const busiest=Math.max(1,...doctors.map(d=>load[d.id].open+(Number(counts[d.id])||0)))
 const submit=()=>run(async()=>{setError('');const r=await postJson('/api/distribute',{type,from,...period,due,reason,allocations:doctors.map(d=>({doctorId:d.id,count:Number(counts[d.id])||0})).filter(a=>a.count>0)});const out=r.data;if(!r.ok)return setError(r.error);toast(`${n(out.assigned)} ${type} cases ${from==null?'assigned':'moved'}: ${doctors.filter(d=>Number(counts[d.id])>0).map(d=>`${n(Number(counts[d.id]))} to ${d.name}`).join(', ')}`);await refresh();close()})
 const fromName=from==null?null:doctorName(data,from)
 return <Modal eyebrow={from==null?'ASSIGN CASES':'MOVE CASES'} title={type} close={close}>
  <div className="stack-form">
   <div className="inline-pair"><label><span>Cases dated in year</span><select value={period.year} onChange={e=>setPeriod({...period,year:e.target.value})}><option value="">Any year</option>{yearsOf(data.cases.filter(c=>c.type===type).map(c=>c.date)).map(y=><option key={y}>{y}</option>)}</select></label><label><span>Month</span><select value={period.month} onChange={e=>setPeriod({...period,month:e.target.value})}><option value="">Any month</option>{MONTHS.map((m,i)=><option key={m} value={pad(i+1)}>{m}</option>)}</select></label></div>
   <p className="available"><b>{n(pool.length)}</b> {from==null?'unassigned cases available':`not-started cases with ${fromName} can be moved`}. Cases are taken oldest case date first.</p>
   <div className="table-scroll"><table className="alloc"><thead><tr><th>Doctor</th><th>Open cases now</th><th>After this</th><th>Give cases</th></tr></thead><tbody>{doctors.map(d=>{const l=load[d.id];const after=l.open+(Number(counts[d.id])||0);return <tr key={d.id}><td><b>{d.name}</b><small>{n(l.inType)} in {type}{l.overdue?<> · <span className="bad">{n(l.overdue)} overdue</span></>:''}</small></td><td>{n(l.open)}</td><td><div className="load-bar" title={`${n(after)} open cases after this split`}><i style={{width:`${pct(l.open,busiest)}%`}}/><i className="added" style={{width:`${pct(after-l.open,busiest)}%`}}/></div><small>{n(after)}</small></td><td><input className="count-input" type="number" min="0" step="1" inputMode="numeric" aria-label={`Cases for ${d.name}`} value={counts[d.id]??''} placeholder="0" onChange={e=>setCounts({...counts,[d.id]:e.target.value})}/></td></tr>})}</tbody>
   <tfoot><tr><td>Total</td><td/><td/><td className={over?'bad':''}>{n(total)} of {n(pool.length)}</td></tr></tfoot></table></div>
   <div className="split-actions"><button type="button" className="btn small" disabled={!pool.length||!doctors.length} onClick={fair} title="Gives more cases to doctors with fewer open cases, so everyone ends up with a similar workload">Suggest fair split</button><button type="button" className="btn small" disabled={!pool.length||!doctors.length} onClick={split}>Split evenly</button><button type="button" className="btn small" onClick={()=>setCounts({})}>Clear</button>{over&&<span className="bad">Only {n(pool.length)} cases are available.</span>}{bad&&<span className="bad">Use whole numbers only.</span>}</div>
   <div className="inline-pair"><label><span>Due date *</span><input type="date" value={due} min={today()} onChange={e=>setDue(e.target.value)}/></label><label><span>Reason</span><input value={reason} onChange={e=>setReason(e.target.value)} placeholder={from==null?`${type} distribution`:`Rebalanced from ${fromName}`}/></label></div>
   {error&&<div className="form-error">{error}</div>}
  </div>
  <div className="modal-actions"><button className="btn" onClick={close}>Cancel</button><button className="btn primary" disabled={!total||over||bad||!due||busy} onClick={submit}>{busy?'Saving…':from==null?`Assign ${n(total)} cases`:`Move ${n(total)} cases`}</button></div>
 </Modal>
}

// ---------- Upload history (manager) ----------
function Uploads({data,refresh}){
 const toast=useToast(); const [modal,setModal]=useState(false); const s=useSort('at','desc')
 const rows=s.apply((data.imports||[]).map(i=>{const list=data.cases.filter(c=>c.importId===i.id);return {...i,now:list.length,...stats(list),locked:list.some(c=>!NOT_STARTED.includes(c.status))}}))
 const [busy,run]=useBusy()
 const remove=i=>run(async()=>{if(!confirm(`Remove the upload "${i.fileName}"? Its ${i.now} cases will be deleted from the system.`))return;const r=await api(`/api/imports/${encodeURIComponent(i.id)}`,{method:'DELETE'});if(!r.ok)return toast(r.error,'error');toast(`Upload removed (${n(i.now)} cases)`);await refresh()})
 return <><PageHead eyebrow="TRACEABILITY" title="Upload history" desc="Every Excel upload, which audit type it went into and what happened to its cases." action={<div className="head-actions"><TemplateLink/><button className="btn primary" onClick={()=>setModal(true)}><Upload/>Upload cases</button></div>}/>
  <section className="card table-card"><div className="table-scroll"><table><thead><tr><SortTh label="Uploaded" k="at" s={s}/><SortTh label="File" k="fileName" s={s}/><SortTh label="Audit type" k="type" s={s}/><SortTh label="Cases" k="now" s={s}/><SortTh label="Unassigned" k="unassigned" s={s}/><SortTh label="Done" k="done" s={s}/><SortTh label="Progress" k="progress" s={s}/><th/></tr></thead><tbody>{rows.map(i=><tr key={i.id}><td><b>{fmtDate(i.at)}</b><small>by {i.uploadedBy}</small></td><td>{i.fileName}</td><td>{i.type}</td><td>{n(i.now)}</td><td>{n(i.unassigned)}</td><td>{n(i.done)}</td><td><ProgressCell value={i.progress}/></td><td><button className="btn small" disabled={i.locked||busy} title={i.locked?'Some cases were already worked on':'Remove this upload and its cases'} onClick={()=>remove(i)}><Trash2/>Remove</button></td></tr>)}{!rows.length&&<tr><td colSpan={8} className="empty">No uploads yet.</td></tr>}</tbody></table></div></section>
  {modal&&<ImportModal data={data} close={()=>setModal(false)} refresh={refresh}/>}</>
}

const TemplateLink=()=><a className="btn" href="/api/import/template" download><FileSpreadsheet/>Excel template</a>
function ImportModal({data,close,refresh}){
 const nav=useNavigate(); const toast=useToast(); const [file,setFile]=useState(); const [result,setResult]=useState(); const [done,setDone]=useState(); const [busy,run]=useBusy(); const [type,setType]=useState('')
 const preview=()=>run(async()=>{const fd=new FormData();fd.append('file',file);const r=await api('/api/import/preview',{method:'POST',body:fd});if(!r.ok)return toast(r.error,'error');setResult(r.data)})
 const confirm=()=>run(async()=>{const fd=new FormData();fd.append('file',file);fd.append('type',type);const r=await api('/api/import/confirm',{method:'POST',body:fd});if(!r.ok)return toast(r.error,'error');await refresh();setDone(r.data)})
 return <Modal eyebrow="UPLOAD CASES" title={done?'Upload complete':'Add cases from Excel'} close={close}>
 {done?<><div className="stack-form"><p className="available"><b>{n(done.count)}</b> {done.type} cases were added{done.skipped?` (${n(done.skipped)} rows skipped: missing, duplicate or already uploaded Case IDs)`:''}. They are unassigned until you split them between doctors.</p></div><div className="modal-actions"><button className="btn" onClick={close}>Close</button><button className="btn primary" onClick={()=>{close();nav(`/types/${slug(done.type)}`)}}><Shuffle/>Assign now</button></div></>
 :!result?<><label className="drop"><FileSpreadsheet size={40}/><b>Drop your Excel file here</b><span>or click to browse · XLSX, XLS or CSV · max 20 MB</span><input type="file" accept=".xlsx,.xls,.csv" onChange={e=>setFile(e.target.files[0])}/>{file&&<em>{file.name}</em>}</label><p className="template-hint">First time? <TemplateLink/> It has the right columns and a “How to fill” sheet.</p><div className="tip"><ShieldCheck/><span><b>Checked before anything is saved</b> Missing and duplicate Case IDs, and cases already in the system, are skipped. Add a <b>Case Date</b> column so cases can be filtered by year and month.</span></div><div className="modal-actions"><button className="btn" onClick={close}>Cancel</button><button disabled={!file||busy} className="btn primary" onClick={preview}>{busy?'Checking...':'Check file'}</button></div></>
 :<><div className="validation-grid"><div><span>Total rows</span><b>{n(result.total)}</b></div><div className="ok"><span>New cases</span><b>{n(result.valid)}</b></div><div className="warn"><span>Missing ID</span><b>{n(result.invalid)}</b></div><div><span>Duplicate / already uploaded</span><b>{n(result.duplicates+result.already)}</b></div></div><div className="columns"><small>DETECTED COLUMNS</small><p>{result.columns.join(' · ')||'No columns detected'}</p></div><p className="import-tip">{result.dateColumn?<>Case dates will be read from <b>{result.dateColumn}</b>.</>:<>No date column found, so today’s date will be used as the case date.</>}</p><div className="stack-form"><label><span>Audit type *</span><select value={type} onChange={e=>setType(e.target.value)}><option value="">Select audit type</option>{typesOf(data).map(t=><option key={t}>{t}</option>)}</select></label></div><div className="modal-actions"><button className="btn" onClick={()=>setResult(null)}>Choose another</button><button disabled={!result.valid||!type||busy} className="btn primary" onClick={confirm}>{busy?'Saving...':`Add ${n(result.valid)} cases`}</button></div></>}
 </Modal>
}

// ---------- Case list (manager: all cases, doctor: own cases) ----------
// select (optional): { selected:[ids], toggle(id), setMany(ids, on) } — only open cases get a checkbox.
function CaseTable({cases,compact=false,showDoctor=false,s,select}){const nav=useNavigate();const th=(label,k)=>s?<SortTh key={k} label={label} k={k} s={s}/>:<th key={k}>{label}</th>;const selectable=select?cases.filter(c=>!DONE.includes(c.status)).map(c=>c.id):[];const allOn=selectable.length>0&&selectable.every(id=>select.selected.includes(id));return <div className="table-scroll case-table"><table><thead><tr>{select&&<th><input type="checkbox" aria-label="Select all open cases shown" disabled={!selectable.length} checked={allOn} onChange={e=>select.setMany(selectable,e.target.checked)}/></th>}{th('Case / Claim','id')}{th('Audit type','type')}{th('Case date','date')}{th('Hospital','hospital')}{showDoctor&&th('Doctor','doctor')}{th('Due','due')}{!compact&&th('Priority','priorityRank')}{th('Status','status')}<th/></tr></thead><tbody>{cases.map(c=><tr key={c.id} onClick={()=>nav(caseUrl(c.id))} className="click-row">{select&&<td className="c-select" onClick={e=>e.stopPropagation()}>{!DONE.includes(c.status)&&<input type="checkbox" aria-label={`Select ${c.id}`} checked={select.selected.includes(c.id)} onChange={()=>select.toggle(c.id)}/>}</td>}<td className="c-id"><b><Link className="row-link" to={caseUrl(c.id)} onClick={e=>e.stopPropagation()}>{c.id}</Link></b><small>{c.claim}</small></td><td className="c-type" data-label="Type">{c.type}</td><td className="c-date" data-label="Case date">{fmtDate(c.date)}</td><td className="c-hospital" data-label="Hospital"><b>{c.hospital}</b>{!compact&&<small>{c.package}</small>}</td>{showDoctor&&<td className="c-doctor" data-label="Doctor">{c.doctor||<span className="muted">Unassigned</span>}</td>}<td className="c-due" data-label="Due">{c.due?<>{fmtDate(c.due)}{isOverdue(c)&&<small className="bad">Overdue</small>}</>:<span className="muted">—</span>}</td>{!compact&&<td className="c-priority"><Badge>{c.priority}</Badge></td>}<td className="c-status"><Badge>{c.status}</Badge></td><td className="c-go"><ArrowUpRight size={17}/></td></tr>)}{!cases.length&&<tr><td colSpan={9} className="empty">No cases match these filters.</td></tr>}</tbody></table></div>}

// Exports exactly the rows on screen. Cells starting with = + - @ are prefixed so spreadsheets don't run them as formulas.
function downloadCsv(rows){const cols=[['Case ID','id'],['Audit type','type'],['Case date','date'],['Claim','claim'],['Hospital','hospital'],['Package','package'],['Doctor','doctor'],['Due','due'],['Overdue','overdueText'],['Audit remarks','auditRemarks'],['Action suggested','actionSuggested'],['Amount','amount'],['Priority','priority'],['Status','status']];const esc=v=>{let t=String(v??'');if(/^[=+\-@]/.test(t))t=`'${t}`;return `"${t.replaceAll('"','""')}"`};const csv=[cols.map(c=>esc(c[0])).join(','),...rows.map(r=>cols.map(c=>esc(r[c[1]])).join(','))].join('\n');const url=URL.createObjectURL(new Blob(['﻿'+csv],{type:'text/csv;charset=utf-8'}));const a=document.createElement('a');a.href=url;a.download='auditflow-cases.csv';document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),10000)}

function MyAudits({data,role,refresh}){
 // Filters live in the URL, so sidebar links and Back / Forward always show the matching list.
 const manager=role==='manager'; const [params,setParams]=useSearchParams(); const get=k=>params.get(k)||''
 const tab=get('tab')||'All', query=get('q'), doctor=get('doctor'), filter={type:get('type'),year:get('year'),month:get('month')}; const s=useSort('date','desc')
 const update=changes=>setParams(p=>{const x=new URLSearchParams(p);for(const [k,v] of Object.entries(changes)){if(v&&!(k==='tab'&&v==='All'))x.set(k,v);else x.delete(k)}return x},{replace:true})
 const setTab=v=>update({tab:v}), setQuery=v=>update({q:v}), setDoctor=v=>update({doctor:v}), setFilter=f=>update({type:f.type,year:f.year,month:f.month})
 const types=typesOf(data); const q=query.toLowerCase()
 const matchTab=(c,t)=>t==='All'||(t==='Not started'?NOT_STARTED.includes(c.status):t==='Overdue'?isOverdue(c):t==='Due soon'?isDueSoon(c):c.status===t)
 const matchDoctor=c=>!doctor||(doctor==='none'?c.doctorId==null:String(c.doctorId)===doctor)
 const base=data.cases.filter(c=>inPeriod(c,{...filter,type:''})&&matchDoctor(c)&&(c.id+c.claim+c.hospital+c.package+c.type).toLowerCase().includes(q))
 const typed=base.filter(c=>!filter.type||c.type===filter.type)
 const rows=s.apply(typed.filter(c=>matchTab(c,tab)).map(c=>({...c,doctor:doctorName(data,c.doctorId),priorityRank:PRIORITY[c.priority]||0,overdueText:isOverdue(c)?'Yes':'',auditRemarks:c.audit?.result||'',actionSuggested:c.audit?.decision||''})))
 const {rows:visible,bar}=usePage(rows,JSON.stringify([tab,query,doctor,filter,s.sort]))
 // Doctors: select open cases and submit them together with one shared assessment.
 const [selected,setSelected]=useState([]); const [bulk,setBulk]=useState(false)
 const openIds=new Set(rows.filter(c=>!DONE.includes(c.status)).map(c=>c.id)); const chosen=selected.filter(id=>openIds.has(id))
 const select=manager?undefined:{selected:chosen,toggle:id=>setSelected(x=>x.includes(id)?x.filter(v=>v!==id):[...x,id]),setMany:(ids,on)=>setSelected(x=>on?[...new Set([...x,...ids])]:x.filter(id=>!ids.includes(id)))}
 return <><PageHead eyebrow="AUDIT WORKSPACE" title={manager?'All cases':'My cases'} desc={manager?'Every case with its audit type, doctor and due date. Filter by type, doctor, year and month; click a column to sort.':'Cases assigned to you across all audit types. Save drafts and submit completed audits.'}/>
  <div className="type-chips"><button type="button" className={!filter.type?'active':''} onClick={()=>setFilter({...filter,type:''})}>All types<i>{n(base.length)}</i></button>{types.map(t=><button type="button" key={t} className={filter.type===t?'active':''} onClick={()=>setFilter({...filter,type:t})}>{t}<i>{n(base.filter(c=>c.type===t).length)}</i></button>)}</div>
  <div className="tabs">{['All','Not started','In Progress','Returned','Submitted','Completed','Overdue','Due soon'].map(x=><button key={x} onClick={()=>setTab(x)} className={tab===x?'active':''}>{x}<i>{n(typed.filter(c=>matchTab(c,x)).length)}</i></button>)}</div>
  <div className="toolbar"><div className="search"><Search/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search case, claim or hospital..."/></div>{manager&&<select className="filter-select" aria-label="Doctor" value={doctor} onChange={e=>setDoctor(e.target.value)}><option value="">All doctors</option><option value="none">Unassigned</option>{data.doctors.map(d=><option key={d.id} value={d.id}>{d.name}</option>)}</select>}<PeriodFilters value={filter} onChange={setFilter} years={yearsOf(data.cases.map(c=>c.date))}/><button className="btn" onClick={()=>downloadCsv(rows)}><Download/>Download CSV</button></div>
  {select&&chosen.length>0&&<div className="bulk-bar" role="region" aria-label="Bulk actions"><b>{n(chosen.length)} selected</b><button className="btn small" onClick={()=>setSelected([])}>Clear</button><span/><button className="btn primary" onClick={()=>setBulk(true)}><Send/>Submit {n(chosen.length)} with the same assessment</button></div>}
  <section className="card table-card"><CaseTable cases={visible} showDoctor={manager} s={s} select={select}/>{bar}</section>
  {bulk&&<BulkSubmitModal data={data} ids={chosen} refresh={refresh} close={()=>setBulk(false)} done={()=>{setBulk(false);setSelected([])}}/>}</>
}

// One assessment applied to several cases. Each case is still stored, reviewed and can be returned individually.
function BulkSubmitModal({data,ids,close,done,refresh}){
 const toast=useToast(); const [form,setForm]=useState(EMPTY_FORM); const [busy,run]=useBusy(); const [confirmed,setConfirmed]=useState(false); const [showErrors,setShowErrors]=useState(false); const opts=data.masterOptions||{}
 const set=(key,value)=>setForm(f=>updateForm(f,key,value))
 const errors=showErrors?missingFields(form).map(m=>m.key):[]
 const types=[...new Set(data.cases.filter(c=>ids.includes(c.id)).map(c=>c.type))]
 const submit=()=>run(async()=>{const miss=missingFields(form);if(miss.length){setShowErrors(true);return toast(`Please fill in: ${miss.map(m=>m.label).join(', ')}`,'error')}const r=await postJson('/api/audits/bulk-submit',{caseIds:ids,audit:form});if(!r.ok)return toast(r.error,'error');toast(`${n(r.data.count)} audits submitted for review`);done();await refresh()})
 return <Modal eyebrow="SUBMIT TOGETHER" title={`Submit ${n(ids.length)} audits`} close={close}>
  <div className="stack-form"><p className="available">The same assessment will be recorded on each of the {n(ids.length)} selected cases ({types.join(', ')}). Use this only when they genuinely have the same outcome.</p>
   <div className="compact-assessment"><AssessmentFields form={form} set={set} opts={opts} errors={errors} group="bulk"/></div>
   <label className="check-row"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/><span>I checked these {n(ids.length)} cases and this assessment is correct for each of them.</span></label>
  </div>
  <div className="modal-actions"><button className="btn" onClick={close}>Cancel</button><button className="btn primary" disabled={!confirmed||busy} title={confirmed?'':'Tick the confirmation first'} onClick={submit}><Send/>{busy?'Submitting…':`Submit ${n(ids.length)} audits`}</button></div>
 </Modal>
}

// ---------- Audit assessment form ----------
// result = Audit remarks, observation = Audit observation, decision = Action suggested, stgDocuments / outOfPocket = Yes | No.
const EMPTY_FORM={result:'',observation:'',decision:'',stgDocuments:'',outOfPocket:'',outOfPocketAmount:''}
const formFrom=audit=>({...EMPTY_FORM,...audit,outOfPocketAmount:audit?.outOfPocketAmount??''})
// Required answers that are still missing (same rules as the server checks on submit).
const missingFields=f=>[
 [!f.result,'result','Audit remarks'],[!String(f.observation||'').trim(),'observation','Audit observation'],[!f.decision,'decision','Action suggested'],
 [!f.stgDocuments,'stgDocuments','Documents as per STG'],[!f.outOfPocket,'outOfPocket','Out of pocket expenses'],
 [f.outOfPocket==='Yes'&&!(Number(String(f.outOfPocketAmount??'').replace(/[,₹\s]/g,''))>0),'outOfPocketAmount','Out-of-pocket amount']
].filter(x=>x[0]).map(([,key,label])=>({key,label}))
// Choosing "No" for out-of-pocket clears the amount.
const updateForm=(form,key,value)=>({...form,[key]:value,...(key==='outOfPocket'&&value!=='Yes'?{outOfPocketAmount:''}:{})})

function YesNo({label,name,value,onChange,disabled,invalid,group}){return <fieldset className={`yes-no ${invalid?'invalid':''}`} disabled={disabled}><legend>{label} *</legend><div className="yes-no-options">{['Yes','No'].map(v=><label key={v} className={value===v?'on':''}><input type="radio" name={`${group}-${name}`} value={v} checked={value===v} onChange={()=>onChange(name,v)}/><span>{v}</span></label>)}</div></fieldset>}

function AssessmentFields({form,set,opts,disabled=false,errors=[],group='audit',retired={}}){
 const bad=k=>errors.includes(k)
 const note=k=>retired[k]&&!form[k]?`“${retired[k]}” is no longer offered. Please choose a current option.`:null
 return <div className="form-grid assessment">
  <Select label="Audit remarks" name="result" value={form.result} onChange={e=>set('result',e.target.value)} options={opts.auditResult||[]} disabled={disabled} className={bad('result')?'invalid':''} note={note('result')}/>
  <Select label="Action suggested" name="decision" value={form.decision} onChange={e=>set('decision',e.target.value)} options={opts.finalDecision||[]} disabled={disabled} className={bad('decision')?'invalid':''} note={note('decision')}/>
  <label className="full"><span>Audit observation *</span><textarea className={bad('observation')?'invalid':''} value={form.observation||''} onChange={e=>set('observation',e.target.value)} disabled={disabled} maxLength={4000} placeholder="What did you observe in this case?"/></label>
  <YesNo label="Documents as per STG" name="stgDocuments" value={form.stgDocuments} onChange={set} disabled={disabled} invalid={bad('stgDocuments')} group={group}/>
  <div className="oop-field"><YesNo label="Out of pocket expenses" name="outOfPocket" value={form.outOfPocket} onChange={set} disabled={disabled} invalid={bad('outOfPocket')} group={group}/>
   {form.outOfPocket==='Yes'&&<label className="oop-amount"><span>Out-of-pocket amount *</span><div className={`amount-input ${bad('outOfPocketAmount')?'invalid':''}`}><b>₹</b><input inputMode="decimal" value={form.outOfPocketAmount??''} onChange={e=>set('outOfPocketAmount',e.target.value)} disabled={disabled} placeholder="0.00" aria-label="Out-of-pocket amount in rupees"/></div></label>}
  </div>
 </div>
}
// Dropdown answers whose value was removed from master data: {field: old value}.
const retiredValues=(f,opts)=>Object.fromEntries([['result','auditResult'],['decision','finalDecision']].filter(([k,g])=>f[k]&&Array.isArray(opts[g])&&!opts[g].includes(f[k])).map(([k])=>[k,f[k]]))
const sameForm=(a,b)=>Object.keys(EMPTY_FORM).every(k=>String(a[k]??'')===String(b[k]??''))

function AuditWorkspace({data,refresh,role}){
 const nav=useNavigate(); const toast=useToast(); const {id}=useParams(); const c=data.cases.find(x=>x.id===id); const [form,setForm]=useState(null); const [saving,run]=useBusy(); const [returning,setReturning]=useState(false); const opts=data.masterOptions||{}
 const [showErrors,setShowErrors]=useState(false)
 useEffect(()=>{setForm(null);setReturning(false);setShowErrors(false)},[id])
 // Full history of this case from the server; reloaded whenever the data reloads (live updates).
 const activity=useCaseList(caseApi(id,'/activity'),data)[0]||[]
 // Position in the person's own queue, for Previous / Next and "& next" actions.
 const manager=role==='manager'; const queue=manager?reviewQueue(data.cases):workQueue(data.cases); const pos=queue.findIndex(x=>x.id===id)
 const prev=pos>0?queue[pos-1]:null; const next=pos>=0?queue[pos+1]||null:queue[0]||null
 const after=pos>=0?[...queue.slice(pos+1),...queue.slice(0,pos)][0]:queue.find(x=>x.id!==id)
 const leave=andNext=>andNext&&after?nav(caseUrl(after.id)):nav(manager?'/review':'/audits')
 if(!c)return <><button className="back" onClick={()=>nav('/audits')}><ArrowLeft/>Back to cases</button><section className="card empty-card"><h3>{data.cases.length?'Case not available':'Loading case…'}</h3>{data.cases.length>0&&<p>This case does not exist or is no longer assigned to you.</p>}</section></>
 // Only doctors fill in the assessment; managers see it read-only with the review actions.
 const editable=role==='doctor'&&!DONE.includes(c.status)
 // A retired dropdown value counts as empty while editing, so the doctor has to choose a current option.
 const saved=formFrom(c.audit); const retired=editable?retiredValues(saved,opts):{}; const baseline={...saved,...Object.fromEntries(Object.keys(retired).map(k=>[k,'']))}
 const current=form??baseline; const dirty=editable&&form!==null&&!sameForm(form,baseline)
 const go=to=>{if(dirty&&!confirm('You have unsaved changes on this case. Leave without saving them?'))return;nav(to)}
 const set=(key,value)=>setForm(updateForm(current,key,value))
 const errors=[...(showErrors?missingFields(current).map(m=>m.key):[]),...Object.keys(retired).filter(k=>!current[k])]
 const act=(kind,andNext=false)=>run(async()=>{if(kind==='submit'){const miss=missingFields(current);if(miss.length){setShowErrors(true);return toast(`Please fill in: ${miss.map(m=>m.label).join(', ')}`,'error')}}const sent=current;const r=await postJson(`/api/audits/${encodeURIComponent(c.id)}/${kind}`,sent);if(!r.ok)return toast(r.error,'error');toast(kind==='draft'?'Draft saved':`${c.id} submitted for review`);await refresh();setForm(f=>f===sent?null:f);if(kind==='submit')leave(andNext)})
 const review=(action,note='',andNext=false)=>run(async()=>{const r=await postJson(`/api/audits/${encodeURIComponent(c.id)}/review`,{action,note});if(!r.ok)return toast(r.error,'error');setReturning(false);toast(action==='approve'?`${c.id} approved`:`${c.id} returned to the doctor`);await refresh();leave(andNext)})
 return <><div className="queue-nav"><button className="back" onClick={()=>go(manager&&c.status==='Submitted'?'/review':'/audits')}><ArrowLeft/>{manager&&c.status==='Submitted'?'Back to review':'Back to cases'}</button>{queue.length>0&&<div className="queue-pos"><span>{pos>=0?`${n(pos+1)} of ${n(queue.length)} ${manager?'waiting for review':'in your queue'}`:`${n(queue.length)} ${manager?'waiting for review':'in your queue'}`}</span><button className="icon-btn" disabled={!prev} aria-label="Previous case" onClick={()=>go(caseUrl(prev.id))}><ChevronLeft/></button><button className="icon-btn" disabled={!next} aria-label="Next case" onClick={()=>go(caseUrl(next.id))}><ChevronRight/></button></div>}</div>{c.status==='Returned'&&c.review?.note&&<div className="return-note"><RotateCcw/><div><b>Returned for correction</b><p>{c.review.note}</p></div></div>}<div className="workspace-head"><div><div className="title-line"><h1>{c.id}</h1><Badge>{c.priority}</Badge><Badge>{c.status}</Badge>{isOverdue(c)&&<Badge>Overdue</Badge>}</div><p>{c.type} · {c.claim} · Due {fmtDate(c.due)}</p></div><div className="head-actions">{manager&&c.status==='Submitted'?<><button className="btn" disabled={saving} onClick={()=>setReturning(true)}><RotateCcw/>Return</button><button className="btn" disabled={saving} onClick={()=>review('approve')}><CheckCircle2/>Approve</button><button className="btn primary" disabled={saving} onClick={()=>review('approve','',true)}><CheckCircle2/>Approve & next</button></>:editable?<><button className="btn" onClick={()=>act('draft')} disabled={saving}><Save/>Save draft</button><button className="btn" onClick={()=>act('submit')} disabled={saving}><Send/>Submit</button><button className="btn primary" onClick={()=>act('submit',true)} disabled={saving}><Send/>{saving?'Saving...':'Submit & next'}</button></>:null}</div></div>{returning&&<ReasonModal count={1} busy={saving} close={()=>setReturning(false)} submit={note=>review('return',note,true)}/>}
 <div className="workspace-grid"><div><section className="card case-details"><div className="card-head"><h3>Case information</h3><button className="btn small" onClick={()=>document.getElementById('case-documents')?.scrollIntoView({behavior:'smooth',block:'start'})}><Eye/>View documents</button></div><div className="detail-grid"><Field label="Audit type" value={c.type}/><Field label="Case date" value={fmtDate(c.date)}/><Field label="Doctor" value={doctorName(data,c.doctorId)||'Unassigned'}/><Field label="Due date" value={fmtDate(c.due)} warn={isOverdue(c)}/><Field label="Patient / beneficiary" value={c.patient}/><Field label="Hospital" value={c.hospital}/><Field label="Package" value={c.package}/><Field label="Claim amount" value={money(c.amount)}/><Field label="Approved amount" value={money(c.approved)}/><Field label="Difference" value={money(c.amount-c.approved)} warn/></div></section>
 <section className="card audit-form"><div className="card-head"><div><h3>Audit assessment</h3><p>{editable?'All fields are required to submit. Save a draft any time.':'Read only.'}</p></div></div><AssessmentFields form={current} set={set} opts={opts} disabled={!editable} errors={errors} retired={retired} group={`case-${c.id}`}/></section><CaseDocuments caseId={c.id} canEdit={manager||editable} reload={data}/></div>
 <aside><section className="card timeline"><h3>Activity</h3>{activity.length?activity.map(x=><div className="timeline-item" key={x.key}><i/><div><b>{x.title}</b><p>{x.detail}</p><small>{x.meta}</small></div></div>):<p className="muted">No activity recorded for this case yet.</p>}</section><section className="card help"><ShieldCheck/><h3>Audit quality check</h3><p>All decisions are recorded in the immutable audit trail. Include clear remarks for rejected or escalated cases.</p></section></aside></div></>
}
// Asks why audits are being returned; the doctor sees this note on the case.
function ReasonModal({count,busy,close,submit}){const [note,setNote]=useState('');return <Modal small eyebrow="RETURN FOR CORRECTION" title={count===1?'Return this audit':`Return ${n(count)} audits`} close={close}><div className="stack-form"><label><span>What should the doctor correct? *</span><textarea autoFocus value={note} onChange={e=>setNote(e.target.value)} placeholder="e.g. Out-of-pocket amount does not match the receipts."/></label><p className="modal-note">The doctor gets a notification and sees this note on the case.</p></div><div className="modal-actions"><button className="btn" onClick={close}>Cancel</button><button className="btn primary" disabled={!note.trim()||busy} onClick={()=>submit(note.trim())}><RotateCcw/>{busy?'Returning…':'Return'}</button></div></Modal>}

// ---------- Review queue (manager): every submitted audit, oldest first, with bulk approve / return ----------
function ReviewQueue({data,refresh}){
 const toast=useToast(); const nav=useNavigate(); const [filter,setFilter]=useState(NO_FILTER); const [doctor,setDoctor]=useState(''); const [selected,setSelected]=useState([]); const [returning,setReturning]=useState(false); const [busy,runBusy]=useBusy()
 const queue=reviewQueue(data.cases).filter(c=>inPeriod(c,filter)&&(!doctor||String(c.doctorId)===doctor))
 const {rows,bar}=usePage(queue,JSON.stringify([filter,doctor]))
 const chosen=selected.filter(id=>queue.some(c=>c.id===id))
 const run=(action,note='')=>runBusy(async()=>{const r=await postJson('/api/review/bulk',{action,note,caseIds:chosen});if(!r.ok)return toast(r.error,'error');const count=r.data?.count||0;setSelected([]);setReturning(false);toast(`${n(count)} ${count===1?'audit':'audits'} ${action==='approve'?'approved':'returned for correction'}`);await refresh()})
 const allShown=rows.length>0&&rows.every(c=>chosen.includes(c.id))
 return <><PageHead eyebrow="QUALITY CONTROL" title="Review" desc="Audits submitted by doctors, oldest first. Open one to check it, or select several to approve or return together." action={queue.length>0&&<button className="btn primary" onClick={()=>nav(caseUrl(queue[0].id))}><Eye/>Start reviewing</button>}/>
  <div className="toolbar"><select className="filter-select" aria-label="Doctor" value={doctor} onChange={e=>{setDoctor(e.target.value);setSelected([])}}><option value="">All doctors</option>{data.doctors.map(d=><option key={d.id} value={d.id}>{d.name}</option>)}</select><PeriodFilters value={filter} onChange={f=>{setFilter(f);setSelected([])}} years={yearsOf(data.cases.map(c=>c.date))} types={typesOf(data)}/></div>
  {chosen.length>0&&<div className="bulk-bar" role="region" aria-label="Bulk actions"><b>{n(chosen.length)} selected</b><button className="btn small" onClick={()=>setSelected([])}>Clear</button><span/><button className="btn" disabled={busy} onClick={()=>setReturning(true)}><RotateCcw/>Return selected</button><button className="btn primary" disabled={busy} onClick={()=>run('approve')}><CheckCircle2/>{busy?'Saving…':`Approve ${n(chosen.length)}`}</button></div>}
  <section className="card table-card"><div className="table-scroll"><table><thead><tr><th><input type="checkbox" aria-label="Select all shown" checked={allShown} onChange={e=>setSelected(x=>e.target.checked?[...new Set([...x,...rows.map(c=>c.id)])]:x.filter(id=>!rows.some(c=>c.id===id)))}/></th><th>Case</th><th>Audit type</th><th>Doctor</th><th>Submitted</th><th>Audit remarks</th><th>Out of pocket</th><th>Action suggested</th><th/></tr></thead>
  <tbody>{rows.map(c=><tr key={c.id}><td><input type="checkbox" aria-label={`Select ${c.id}`} checked={chosen.includes(c.id)} onChange={()=>setSelected(x=>x.includes(c.id)?x.filter(v=>v!==c.id):[...x,c.id])}/></td><td><b>{c.id}</b><small>{c.hospital}</small></td><td>{c.type}</td><td>{doctorName(data,c.doctorId)||'—'}</td><td>{c.audit?.submittedAt?ago(c.audit.submittedAt):'—'}</td><td>{c.audit?.result?<Badge>{c.audit.result}</Badge>:'—'}</td><td>{c.audit?.outOfPocket==='Yes'?money(c.audit.outOfPocketAmount||0):c.audit?.outOfPocket||'—'}</td><td>{c.audit?.decision||'—'}</td><td><Link className="btn small" to={caseUrl(c.id)}><Eye/>Open</Link></td></tr>)}{!queue.length&&<tr><td colSpan={9} className="empty">Nothing to review. Submitted audits appear here.</td></tr>}</tbody></table></div>{bar}</section>
  {returning&&<ReasonModal count={chosen.length} busy={busy} close={()=>setReturning(false)} submit={note=>run('return',note)}/>}
 </>
}

const Field=({label,value,warn})=><div className={warn?'warn-text':''}><span>{label}</span><b>{value}</b></div>
// Read-only views keep showing a stored value that was later removed from master data, marked "(retired)".
function Select({label,options,optional=false,note,...rest}){const old=rest.value&&!options.includes(rest.value);return <label><span>{label}{optional?'':' *'}</span><select {...rest}><option value="">Select an option</option>{options.map(x=><option key={x}>{x}</option>)}{old&&<option value={rest.value}>{rest.value} (retired)</option>}</select>{note&&<small className="field-note" role="alert">{note}</small>}</label>}
// Loads a list for one case (documents, activity): cleared when the case changes, stale replies ignored,
// reloaded whenever `reload` changes (each live data reload) or reload() is called.
function useCaseList(url,reload){
 const [state,setState]=useState({url:null,items:null}); const [tick,setTick]=useState(0)
 useEffect(()=>{let live=true;api(url).then(r=>{if(live)setState(s=>({url,items:r.ok&&Array.isArray(r.data)?r.data:s.url===url?s.items??[]:[]}))});return ()=>{live=false}},[url,reload,tick])
 return [state.url===url?state.items:null,useCallback(()=>setTick(t=>t+1),[])]
}
// Supporting documents of one case: list, open, attach and remove (files open only for people allowed to see the case).
function CaseDocuments({caseId,canEdit,reload}){
 const toast=useToast(); const [docs,load]=useCaseList(caseApi(caseId,'/documents'),reload); const [busy,run]=useBusy()
 const add=e=>{const f=e.target.files[0];e.target.value='';if(!f)return;if(f.size>20*1024*1024)return toast('The file is larger than 20 MB','error');run(async()=>{const fd=new FormData();fd.append('file',f);const r=await api(caseApi(caseId,'/documents'),{method:'POST',body:fd});if(!r.ok)return toast(r.error,'error');toast(`${r.data?.name||'Document'} attached`);load()})}
 const remove=d=>run(async()=>{if(!confirm(`Remove "${d.name}" from this case?`))return;const r=await api(caseApi(caseId,`/documents/${encodeURIComponent(d.id)}`),{method:'DELETE'});if(!r.ok)return toast(r.error,'error');toast('Document removed');load()})
 const size=b=>b<1024*1024?`${Math.max(1,Math.round(b/1024))} KB`:`${(b/1024/1024).toFixed(1)} MB`
 return <section className="card documents" id="case-documents"><div className="card-head"><div><h3>Documents</h3><p>Supporting evidence for this case{docs?` · ${docs.length}`:''}</p></div></div>
  {docs===null?<p className="empty-note">Loading documents…</p>:docs.length?<ul className="doc-list">{docs.map(d=><li key={d.id}><Paperclip/><div><a href={d.url} target="_blank" rel="noreferrer">{d.name}</a><small>{size(d.size)} · added {ago(d.at)}</small></div><a className="btn small" href={d.url} target="_blank" rel="noreferrer"><Eye/>Open</a>{canEdit&&<button className="btn small" disabled={busy} onClick={()=>remove(d)} aria-label={`Remove ${d.name}`}><Trash2/></button>}</li>)}</ul>:<p className="empty-note">No documents attached yet.</p>}
  {canEdit&&<div className="doc-upload"><label className="attachment"><Paperclip/><div><b>{busy?'Working…':'Attach supporting evidence'}</b><span>PDF, Excel/CSV, Word or image · max 20 MB</span></div><input type="file" disabled={busy} accept=".pdf,.png,.jpg,.jpeg,.webp,.csv,.xls,.xlsx,.doc,.docx" onChange={add}/></label></div>}
 </section>
}

function Doctors({data,refresh}){const toast=useToast();const [open,setOpen]=useState(false);const blank={name:'',email:'',password:'',specialty:''};const [form,setForm]=useState(blank);const [busy,run]=useBusy();const add=()=>run(async()=>{const r=await postJson('/api/doctors',form);if(!r.ok)return toast(r.error,'error');toast(`${r.data.name} added`);setOpen(false);setForm(blank);await refresh()});const toggle=d=>run(async()=>{const status=d.status==='Active'?'Inactive':'Active';const r=await sendJson('PATCH',`/api/doctors/${encodeURIComponent(d.id)}`,{status});if(!r.ok)return toast(r.error,'error');toast(`${d.name} is now ${status.toLowerCase()}`);await refresh()});return <><PageHead eyebrow="TEAM MANAGEMENT" title="Doctors" desc="Live workload and progress of every doctor across all audit types." action={<button className="btn primary" onClick={()=>setOpen(true)}><Plus/>Add doctor</button>}/><div className="doctor-grid">{data.doctors.map(d=>{const mine=data.cases.filter(c=>c.doctorId===d.id);const byType=typesOf(data).map(t=>[t,mine.filter(c=>c.type===t)]).filter(([,l])=>l.length);return <article className="card doctor-card" key={d.id}><div className="doctor-top"><span className="avatar large">{d.initials}</span><div><h3>{d.name}</h3><p>{d.specialty}</p></div><button className="plain-badge" disabled={busy} title={d.status==='Active'?'Click to deactivate':'Click to activate'} onClick={()=>toggle(d)}><Badge>{d.status}</Badge></button></div><div className="doctor-score"><div><span>Assigned</span><b>{n(d.assigned)}</b></div><div><span>Done</span><b>{n(d.done)}</b></div><div><span>Pending</span><b>{n(d.pending)}</b></div><div><span>Overdue</span><b><Overdue value={d.overdue}/></b></div></div><div className="workload"><div><span>Progress</span><b>{pct(d.done,d.assigned)}%</b></div><div className="progress"><i style={{width:`${pct(d.done,d.assigned)}%`}}/></div><small>{n(d.done)} of {n(d.assigned)} done · {n(d.completed)} approved</small></div>{byType.length>0&&<ul className="type-split">{byType.map(([t,l])=>{const s=stats(l);return <li key={t}><span>{t}</span><b>{n(s.done)} / {n(s.cases)}</b></li>})}</ul>}<Link className="btn wide" to={`/audits?doctor=${d.id}`}>View cases <ArrowUpRight/></Link></article>})}</div>{open&&<SimpleModal title="Add doctor" close={()=>setOpen(false)} action={add} disabled={busy} actionLabel={busy?'Adding…':'Add doctor'}><div className="stack-form"><label><span>Full name *</span><input value={form.name} onChange={e=>setForm({...form,name:e.target.value})} placeholder="Dr. Full Name"/></label><label><span>Email (used to sign in) *</span><input type="email" autoComplete="off" value={form.email} onChange={e=>setForm({...form,email:e.target.value})} placeholder="name@hospital.org"/></label><label><span>Temporary password *</span><input type="text" autoComplete="new-password" value={form.password} onChange={e=>setForm({...form,password:e.target.value})} placeholder="At least 8 characters"/></label><label><span>Specialty</span><input value={form.specialty} onChange={e=>setForm({...form,specialty:e.target.value})} placeholder="Claims Review"/></label><p className="modal-note">Share the email and temporary password with the doctor so they can sign in.</p></div></SimpleModal>}</>}

// ---------- Analytics: speed and quality, all calculated from the cases ----------
const daysBetween=(a,b)=>(new Date(b)-new Date(a))/864e5
// Counted only while the case is Submitted or Completed (a returned audit is back with the doctor), as on the dashboard.
const wasSubmitted=c=>DONE.includes(c.status)&&Boolean(c.audit&&!c.audit.draft&&c.audit.submittedAt)
const FLAGGED=['Abuse','Fraud']
function quality(list){
 const submitted=list.filter(wasSubmitted)
 const times=submitted.filter(c=>c.assignedAt).map(c=>Math.max(0,daysBetween(c.assignedAt,c.audit.submittedAt)))
 const withDue=submitted.filter(c=>c.due); const onTime=withDue.filter(c=>localDay(c.audit.submittedAt)<=c.due).length
 const reviewed=list.filter(c=>c.status==='Completed'||c.status==='Returned'||(c.returns||0)>0); const returned=list.filter(c=>(c.returns||0)>0).length
 const findings={}; for(const c of submitted)if(c.audit.result)findings[c.audit.result]=(findings[c.audit.result]||0)+1
 const top=Object.entries(findings).sort((a,b)=>b[1]-a[1])[0]
 return {...stats(list),submitted:submitted.length,turnaround:times.length?times.reduce((a,b)=>a+b,0)/times.length:null,onTime:withDue.length?pct(onTime,withDue.length):null,returnRate:reviewed.length?pct(returned,reviewed.length):null,topFinding:top?top[0]:'—',findings,flagged:submitted.filter(c=>FLAGGED.includes(c.audit.result)).length,penalty:submitted.filter(c=>c.audit.decision==='Penalty').length,stgMissing:submitted.filter(c=>c.audit.stgDocuments==='No').length,oopCases:submitted.filter(c=>c.audit.outOfPocket==='Yes').length,outOfPocket:submitted.reduce((s,c)=>s+(c.audit.outOfPocket==='Yes'?Number(c.audit.outOfPocketAmount)||0:0),0)}
}
const fmtDays=v=>v==null||v<0?'—':`${v.toFixed(1)} days`
const fmtPct=v=>v==null||v<0?'—':`${v}%`

function Analytics({data,role}){
 const manager=role==='manager'
 const [filter,setFilter]=useState(NO_FILTER); const [doctor,setDoctor]=useState(''); const ts=useSort('submitted','desc'); const ds=useSort('submitted','desc')
 const cases=data.cases.filter(c=>inPeriod(c,filter)&&(!doctor||String(c.doctorId)===doctor)); const q=quality(cases)
 const monthly=lastMonths(6).map(x=>({m:x.m,Assigned:cases.filter(c=>localDay(c.assignedAt).startsWith(x.key)).length,Submitted:cases.filter(c=>wasSubmitted(c)&&localDay(c.audit.submittedAt).startsWith(x.key)).length}))
 // Empty values become -1 so they sort last; they are shown as "—".
 const row=(key,name,list)=>{const r=quality(list);return {key,name,...r,turnaround:r.turnaround??-1,onTime:r.onTime??-1,returnRate:r.returnRate??-1}}
 const typeRows=ts.apply(typesOf(data).filter(t=>!filter.type||t===filter.type).map(t=>row(t,t,cases.filter(c=>c.type===t))).filter(r=>r.cases))
 const doctorRows=ds.apply(data.doctors.map(d=>row(d.id,d.name,cases.filter(c=>c.doctorId===d.id))).filter(r=>r.cases))
 const findingRows=Object.entries(q.findings).sort((a,b)=>b[1]-a[1]); const maxFinding=Math.max(1,...findingRows.map(x=>x[1]))
 return <><PageHead eyebrow={manager?'AUDIT INTELLIGENCE':'MY PERFORMANCE'} title={manager?'Analytics':'My performance'} desc={manager?'Speed and quality by audit type and doctor, calculated live from the cases.':'Your speed and quality, calculated live from your cases.'}/>
  <div className="toolbar">{manager&&<select className="filter-select" aria-label="Doctor" value={doctor} onChange={e=>setDoctor(e.target.value)}><option value="">All doctors</option>{data.doctors.map(d=><option key={d.id} value={d.id}>{d.name}</option>)}</select>}<PeriodFilters value={filter} onChange={setFilter} years={yearsOf(data.cases.map(c=>c.date))} types={typesOf(data)}/></div>
  <div className="stats"><Stat label="Audits submitted" value={n(q.submitted)} sub={`${n(q.flagged)} abuse or fraud · ${money(q.outOfPocket)} out of pocket`} icon={ClipboardCheck}/><Stat label="Average turnaround" value={fmtDays(q.turnaround)} sub="From assignment to submission" icon={Clock3} tone="blue"/><Stat label="Submitted on time" value={fmtPct(q.onTime)} sub="On or before the due date" icon={CheckCircle2}/><Stat label="Return rate" value={fmtPct(q.returnRate)} sub="Reviewed audits sent back at least once" icon={RotateCcw} tone="amber"/></div>
  <div className="grid two"><section className="card chart-card"><div className="card-head"><div><h3>Assigned vs submitted</h3><p>Cases per month, last 6 months</p></div></div><div className="big-chart"><ResponsiveContainer><BarChart data={monthly}><CartesianGrid vertical={false} stroke="#edf0ee"/><XAxis dataKey="m" axisLine={false} tickLine={false}/><YAxis axisLine={false} tickLine={false} allowDecimals={false}/><Tooltip/><Legend/><Bar isAnimationActive={false} dataKey="Assigned" fill="#b9c5c2" radius={[6,6,0,0]}/><Bar isAnimationActive={false} dataKey="Submitted" fill="#1f7a3a" radius={[6,6,0,0]}/></BarChart></ResponsiveContainer></div></section>
  <section className="card"><div className="card-head"><div><h3>Audit remarks</h3><p>From submitted audits</p></div></div>{findingRows.length?<ul className="finding-bars">{findingRows.map(([name,value])=><li key={name}><div><span>{name}</span><b>{n(value)} · {pct(value,q.submitted)}%</b></div><div className="progress"><i style={{width:`${pct(value,maxFinding)}%`,background:REMARK_COLORS[name]}}/></div></li>)}</ul>:<p className="empty-note">No submitted audits in this selection.</p>}</section></div>
  <section className="card table-card section-block"><div className="card-head"><div><h3>By audit type</h3><p>Click a column to sort.</p></div></div><div className="table-scroll"><table><thead><tr><SortTh label="Audit type" k="name" s={ts}/><SortTh label="Cases" k="cases" s={ts}/><SortTh label="Submitted" k="submitted" s={ts}/><SortTh label="Avg turnaround" k="turnaround" s={ts}/><SortTh label="On time" k="onTime" s={ts}/><SortTh label="Return rate" k="returnRate" s={ts}/><SortTh label="Abuse / fraud" k="flagged" s={ts}/><SortTh label="Out of pocket" k="outOfPocket" s={ts}/></tr></thead><tbody>{typeRows.map(r=><tr key={r.key}><td><b>{r.name}</b></td><td>{n(r.cases)}</td><td>{n(r.submitted)}</td><td>{fmtDays(r.turnaround)}</td><td>{fmtPct(r.onTime)}</td><td>{fmtPct(r.returnRate)}</td><td>{n(r.flagged)}</td><td>{money(r.outOfPocket)}</td></tr>)}{!typeRows.length&&<tr><td colSpan={8} className="empty">No cases match these filters.</td></tr>}</tbody></table></div></section>
  {manager&&<section className="card table-card section-block"><div className="card-head"><div><h3>By doctor</h3><p>Compare speed, timeliness and quality.</p></div></div><div className="table-scroll"><table><thead><tr><SortTh label="Doctor" k="name" s={ds}/><SortTh label="Cases" k="cases" s={ds}/><SortTh label="Submitted" k="submitted" s={ds}/><SortTh label="Avg turnaround" k="turnaround" s={ds}/><SortTh label="On time" k="onTime" s={ds}/><SortTh label="Return rate" k="returnRate" s={ds}/><SortTh label="Pending" k="pending" s={ds}/><SortTh label="Overdue" k="overdue" s={ds}/></tr></thead><tbody>{doctorRows.map(r=><tr key={r.key}><td><Link className="row-link" to={`/audits?doctor=${r.key}`}>{r.name}</Link></td><td>{n(r.cases)}</td><td>{n(r.submitted)}</td><td>{fmtDays(r.turnaround)}</td><td>{fmtPct(r.onTime)}</td><td>{fmtPct(r.returnRate)}</td><td>{n(r.pending)}</td><td><Overdue value={r.overdue}/></td></tr>)}{!doctorRows.length&&<tr><td colSpan={8} className="empty">No cases match these filters.</td></tr>}</tbody></table></div></section>}
  <p className="definitions"><b>How these are calculated.</b> Turnaround: days from assignment to submission. On time: submitted on or before the due date. Return rate: share of reviewed audits that were returned at least once. Abuse / fraud: submitted audits whose audit remarks are Abuse or Fraud. Submitted: audits currently submitted or approved (returned audits are back with the doctor). Dates are in local time. Out of pocket: total out-of-pocket amount reported on submitted audits. Filters use the case date.</p>
 </>
}
function Reports(){const reports=[['All cases','Every case with type, doctor, due date and status',ClipboardCheck,'cases'],['Doctor performance','Assigned, done, pending and overdue per doctor',UserRoundCheck,'doctors'],['Assignments','Every split with due date and live progress',Shuffle,'assignments'],['Upload history','Every Excel upload and its audit type',History,'imports'],['Reassignment history','Every case movement between doctors',Users,'history']];return <><PageHead eyebrow="REPORTING" title="Reports" desc="Download live data as CSV."/><div className="report-grid">{reports.map(([t,d,I,type])=><article className="card report-card" key={t}><span><I/></span><div><h3>{t}</h3><p>{d}</p></div><a className="icon-btn" href={`/api/export/${type}`} download aria-label={`Download ${t}`}><Download/></a></article>)}</div></>}
function Notifications({data,refresh}){const toast=useToast();const read=async id=>{const r=await api(`/api/notifications/${encodeURIComponent(id)}/read`,{method:'PATCH'});if(!r.ok)return toast(r.error,'error');await refresh()};return <><PageHead eyebrow="UPDATES" title="Notifications" desc="Assignments, deadlines and audit activity meant for you."/><section className="card notification-list">{data.notifications.map(x=><div className={x.unread?'unread':''} key={x.id} onClick={()=>read(x.id)}><i/><div><b>{x.title}</b><p>{x.body}</p><small>{x.at?ago(x.at):x.time}</small></div>{x.unread&&<button className="btn small">Mark read</button>}</div>)}{!data.notifications.length&&<p className="empty-note">No notifications yet.</p>}</section></>}

function Assignments({data,refresh}){
 const toast=useToast();const [selected,setSelected]=useState([]);const [doctor,setDoctor]=useState('');const [due,setDue]=useState(defaultDue(data));const [reason,setReason]=useState('Manual assignment');const [filter,setFilter]=useState(NO_FILTER);const [owner,setOwner]=useState('');const [busy,run]=useBusy()
 const available=data.cases.filter(c=>!DONE.includes(c.status)&&inPeriod(c,filter)&&(!owner||(owner==='none'?c.doctorId==null:String(c.doctorId)===owner)))
 const {rows:visible,bar}=usePage(available,JSON.stringify([filter,owner]))
 const toggle=id=>setSelected(x=>x.includes(id)?x.filter(v=>v!==id):[...x,id])
 const assign=()=>run(async()=>{const r=await postJson('/api/assignments',{caseIds:selected,doctorId:doctor,due,reason});if(!r.ok)return toast(r.error,'error');toast(`${n(r.data?.count||0)} cases assigned to ${doctorName(data,Number(doctor))||doctorName(data,doctor)||'the doctor'}`);setSelected([]);await refresh()})
 const reset=fn=>v=>{fn(v);setSelected([])}
 return <><PageHead eyebrow="WORKLOAD MANAGEMENT" title="Assignments" desc="All splits with live progress, plus hand-picking single cases. To split many cases by count, open an audit type." action={<NavLink className="btn primary" to="/types"><Shuffle/>Split by count</NavLink>}/>
  <section className="card table-card section-block"><div className="card-head"><div><h3>All assignments</h3><p>Who received how many cases, when they are due, and how far they are.</p></div><a href="/api/export/assignments" download>Export <Download/></a></div><AssignmentTable data={data} assignments={data.assignments||[]} showDoctor showType/></section>
  <section className="card assignment-panel"><div className="card-head"><div><h3>Assign selected cases</h3><p>Pick individual open cases and give them to one doctor.</p></div></div><div className="assignment-controls four"><label><span>Assign to doctor</span><select value={doctor} onChange={e=>setDoctor(e.target.value)}><option value="">Select doctor</option>{data.doctors.filter(d=>d.status==='Active').map(d=><option value={d.id} key={d.id}>{d.name} · {d.pending} pending</option>)}</select></label><label><span>Due date</span><input type="date" value={due} min={today()} onChange={e=>setDue(e.target.value)}/></label><label><span>Reason</span><input value={reason} onChange={e=>setReason(e.target.value)}/></label><button className="btn primary" disabled={!selected.length||!doctor||!due||busy} onClick={assign}>{busy?'Assigning…':`Assign ${n(selected.length)} cases`}</button></div>
  <div className="card-controls"><select className="filter-select" aria-label="Current doctor" value={owner} onChange={e=>reset(setOwner)(e.target.value)}><option value="">Any current doctor</option><option value="none">Unassigned</option>{data.doctors.map(d=><option key={d.id} value={d.id}>{d.name}</option>)}</select><PeriodFilters value={filter} onChange={reset(setFilter)} years={yearsOf(data.cases.map(c=>c.date))} types={typesOf(data)}/></div>
  <div className="table-scroll"><table><thead><tr><th><input type="checkbox" aria-label="Select all shown" checked={visible.length>0&&visible.every(c=>selected.includes(c.id))} onChange={e=>setSelected(x=>e.target.checked?[...new Set([...x,...visible.map(c=>c.id)])]:x.filter(id=>!visible.some(c=>c.id===id)))}/></th><th>Case</th><th>Audit type</th><th>Case date</th><th>Hospital</th><th>Current doctor</th><th>Due</th><th>Status</th></tr></thead><tbody>{visible.map(c=><tr key={c.id}><td><input type="checkbox" aria-label={`Select ${c.id}`} checked={selected.includes(c.id)} onChange={()=>toggle(c.id)}/></td><td><b>{c.id}</b><small>{c.claim}</small></td><td>{c.type}</td><td>{fmtDate(c.date)}</td><td>{c.hospital}</td><td>{doctorName(data,c.doctorId)||<span className="muted">Unassigned</span>}</td><td>{fmtDate(c.due)}{isOverdue(c)&&<small className="bad">Overdue</small>}</td><td><Badge>{c.status}</Badge></td></tr>)}{!available.length&&<tr><td colSpan={8} className="empty">No open cases match these filters.</td></tr>}</tbody></table></div>{bar}</section>
 </>
}

function Masters({data,refresh}){const toast=useToast();const [value,setValue]=useState({});const [busy,run]=useBusy();const add=group=>run(async()=>{const v=value[group];const r=await postJson(`/api/masters/${encodeURIComponent(group)}`,{value:v});if(!r.ok)return toast(r.error,'error');toast(`${v} added`);setValue(x=>({...x,[group]:''}));await refresh()});const remove=(group,option)=>run(async()=>{const r=await api(`/api/masters/${encodeURIComponent(group)}/${encodeURIComponent(option)}`,{method:'DELETE'});if(!r.ok)return toast(r.error,'error');toast(`${option} removed. Audits that already use it keep it as a retired value.`);await refresh()});return <><PageHead eyebrow="CONFIGURATION" title="Master data" desc="Manage audit dropdown values without changing application code."/><div className="master-grid">{Object.entries(data.masterOptions||{}).map(([group,options])=><section className="card master-card" key={group}><h3>{MASTER_LABELS[group]||group.replace(/([A-Z])/g,' $1')}</h3><div>{options.map(option=><span className="option-chip" key={option}>{option}<button disabled={busy} onClick={()=>remove(group,option)} aria-label={`Remove ${option}`}><X/></button></span>)}</div><div className="add-option"><input value={value[group]||''} onChange={e=>setValue({...value,[group]:e.target.value})} placeholder="Add option" onKeyDown={e=>e.key==='Enter'&&add(group)}/><button className="btn" disabled={busy} onClick={()=>add(group)}><Plus/>Add</button></div></section>)}</div></>}

function AuditLogs({data}){return <><PageHead eyebrow="GOVERNANCE" title="Audit logs" desc="Chronological record of important activity across the platform." action={<a className="btn" href="/api/export/logs" download><Download/>Export</a>}/><section className="card table-card"><div className="table-scroll"><table><thead><tr><th>Date & time</th><th>Actor</th><th>Action</th><th>Details</th></tr></thead><tbody>{data.logs.map((x,i)=><tr key={i}><td>{x.time}</td><td><b>{x.actor}</b></td><td>{x.action}</td><td>{x.detail}</td></tr>)}</tbody></table></div></section></>}

// Edits stay in a local draft until saved, so live updates from other people never overwrite what is being typed.
function AppSettings({data,refresh}){const toast=useToast();const [draft,setForm]=useState(null);const [busy,run]=useBusy();const form=draft??(data.settings||{});const sla=String(form.defaultSla??7);const slaError=/^\d+$/.test(sla.trim())&&Number(sla)>=1&&Number(sla)<=365?'':'Default SLA must be a whole number of days from 1 to 365.';const save=()=>{if(slaError)return toast(slaError,'error');run(async()=>{const r=await sendJson('PATCH','/api/settings',{...form,defaultSla:Number(sla)});if(!r.ok)return toast(r.error||'Settings could not be saved','error');toast('Settings saved');await refresh();setForm(null)})};return <><PageHead eyebrow="ADMINISTRATION" title="Settings" desc="Organization defaults and platform configuration."/><section className="card settings-card"><div className="card-head"><div><h3>General settings</h3><p>Applied to newly created audit work.</p></div></div><div className="settings-form"><label><span>Organization name</span><input value={form.organization||''} onChange={e=>setForm({...form,organization:e.target.value})}/></label><label><span>Default SLA (days)</span><input type="number" min="1" max="365" step="1" inputMode="numeric" value={sla} aria-invalid={Boolean(slaError)} className={slaError?'invalid':''} onChange={e=>setForm({...form,defaultSla:e.target.value})}/>{slaError&&<small className="field-note">{slaError}</small>}</label><label><span>Timezone</span><select value={form.timezone||'Asia/Kolkata'} onChange={e=>setForm({...form,timezone:e.target.value})}><option>Asia/Kolkata</option><option>UTC</option><option>Asia/Dubai</option></select></label><label className="check-row"><input type="checkbox" checked={!!form.requireRemarks} onChange={e=>setForm({...form,requireRemarks:e.target.checked})}/><span>Require remarks for exceptions</span></label><label className="check-row"><input type="checkbox" checked={!!form.emailNotifications} onChange={e=>setForm({...form,emailNotifications:e.target.checked})}/><span>Enable email notifications</span></label><button className="btn primary" disabled={busy} onClick={save}><Save/>{busy?'Saving…':'Save settings'}</button></div><div className="storage-info"><Database/><div><b>File storage: {data.storageMode}</b><p>{data.storageMode==='cloudinary'?'Uploads are securely stored in Cloudinary.':'Cloudinary credentials are incomplete, so uploads are safely stored on this server.'}</p></div></div></section></>}

function SimpleModal({title,close,action,actionLabel,disabled=false,children}){return <Modal small title={title} close={close}>{children}<div className="modal-actions"><button className="btn" onClick={close}>Cancel</button><button className="btn primary" disabled={disabled} onClick={action}>{actionLabel}</button></div></Modal>}
function Login({onLogin,notice}){const [form,setForm]=useState({email:'manager@bsss.in',password:'Audit@123'});const [error,setError]=useState('');const [busy,run]=useBusy();const submit=e=>{e.preventDefault();run(async()=>{setError('');const r=await postJson('/api/auth/login',form);if(!r.ok)return setError(r.error);onLogin(r.data)})};return <div className="login-page"><section className="login-story"><div className="brand login-brand"><div><b>BSSS AuditFlow</b><span>Government of Bihar</span></div></div><div><div className="login-hero-logo"><img src={BSSS_LOGO} alt="Bihar Swasthya Suraksha Samiti logo"/></div><small>BIHAR SWASTHYA SURAKSHA SAMITI<span className="hindi">बिहार स्वास्थ्य सुरक्षा समिति</span></small><h1>Turn every audit into accountable action.</h1><p>Claim audit workspace for Ayushman Bharat PM-JAY and Mukhyamantri Jan Arogya Yojana in Bihar: case intake, clinical review, assignment, quality control and management reporting.</p></div><div className="trust"><ShieldCheck/><span><b>Traceable by design</b>Every action becomes part of the audit trail.</span></div></section><section className="login-panel"><form onSubmit={submit}><small>WELCOME BACK</small><h2>Sign in to BSSS AuditFlow</h2><p>Use your BSSS account to continue.</p>{notice&&!error&&<div className="login-error" role="alert">{notice}</div>}<label><span>Email address</span><input type="email" value={form.email} onChange={e=>setForm({...form,email:e.target.value})} required/></label><label><span>Password</span><input type="password" value={form.password} onChange={e=>setForm({...form,password:e.target.value})} required/></label>{error&&<div className="login-error">{error}</div>}<button className="btn primary" disabled={busy}>{busy?'Signing in…':'Sign in'}</button><div className="demo-accounts"><b>Demo accounts</b><button type="button" onClick={()=>setForm({email:'manager@bsss.in',password:'Audit@123'})}>Manager</button><button type="button" onClick={()=>setForm({email:'doctor@bsss.in',password:'Audit@123'})}>Doctor</button><span>Password: Audit@123</span></div></form></section></div>}
export default App
