import React, { useEffect, useMemo, useState } from 'react';
import { useWorkbench } from '@openviet-framework/workbench';
import { Alert, Button } from '@arco-design/web-react';
import './survey-costs.css';

type Project = {
  project_id: string; organization_id: string; label: string; open_url: string;
  longitude: number | null; latitude: number | null;
};
type Report = {
  project_id: string; company_code: string; currency: string; posted_claims: number;
  expense_debit: string; expense_credit: string; actual_cost_vnd: string;
};
type Point = Project & { longitude: number; latitude: number };
const fmt = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 0 });
function vnd(value: string) {
  if (!/^-?\d+(\.0+)?$/.test(value)) throw new Error('Số tiền chưa hợp lệ.');
  return fmt.format(BigInt(value.split('.')[0])) + ' ₫';
}
function mapped(p: Project): p is Point {
  return typeof p.longitude === 'number' && Math.abs(p.longitude) <= 180
    && typeof p.latitude === 'number' && Math.abs(p.latitude) <= 90;
}
function destination(p: Project) {
  try {
    const u = new URL(p.open_url);
    if (u.protocol === 'https:' && !u.username && !u.password && !u.search && !u.hash
      && u.pathname === '/app/organizations/' + p.organization_id + '/projects/' + p.project_id + '/map') return u.href;
  } catch { /* No navigation when the configured target is invalid. */ }
  return null;
}

// A georeferenced overview, without sending coordinates to an external tile service.
function CostMap({ projects, selected, select }: {
  projects: Project[]; selected: Project; select: (id: string) => void;
}) {
  const points = projects.filter(mapped);
  if (!points.length) return <p className="sc-empty">Chưa có tâm dự án được phép hiển thị. Báo cáo vẫn dùng được.</p>;
  const bounds = points.reduce((b,p) => ({
    west: Math.min(b.west,p.longitude), east: Math.max(b.east,p.longitude),
    south: Math.min(b.south,p.latitude), north: Math.max(b.north,p.latitude),
  }), {west:180,east:-180,south:90,north:-90});
  const lon = (bounds.west+bounds.east)/2, lat = (bounds.north+bounds.south)/2;
  const cosine = Math.max(.001,Math.cos(lat*Math.PI/180));
  const scale = Math.min(420 / Math.max(.008,(bounds.east-bounds.west)*cosine),
    180 / Math.max(.005,bounds.north-bounds.south));
  const ordered = [...points].sort((a,b) => Number(a === selected) - Number(b === selected));
  const coord = (n:number) => n.toLocaleString('vi-VN',{minimumFractionDigits:4, maximumFractionDigits:5})+'°';
  return <figure className="sc-map" aria-label="Bản đồ tâm dự án">
    <svg viewBox="0 0 560 280" aria-label="Kinh độ và vĩ độ WGS 84" role="group">
      {[90,185,280,375,470].map(x => {
        const at = lon+(x-280)/(scale*cosine);
        return <g key={x}><path d={'M'+x+' 18v220'} />
          {Math.abs(at)<=180 && <text x={x} y={262} textAnchor="middle">{coord(at)}</text>}</g>;
      })}
      {[36,82,128,174,220].map(y => {
        const at = lat+(128-y)/scale;
        return <g key={y}><path d={'M70 '+y+'h448'} />
          {Math.abs(at)<=90 && <text x={64} y={y+4} textAnchor="end">{coord(at)}</text>}</g>;
      })}
      <text x={530} y={28}>B</text><path className="sc-north" d="M534 32l-6 20 6-4 6 4Z"/>
      {ordered.map(p => {
        const active=p.project_id===selected.project_id;
        return <g key={p.project_id} role="button" aria-label={p.label} tabIndex={0}
          aria-pressed={active} onClick={()=>select(p.project_id)}
          onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();select(p.project_id);}}}
          transform={'translate('+(280+(p.longitude-lon)*scale*cosine)+' '+(128-(p.latitude-lat)*scale)+')'}>
          <title>{p.label}</title><circle r={active?16:12} className="sc-halo"/>
          <circle r={active?8:6} className="sc-dot"/>
        </g>;
      })}
    </svg>
    <figcaption>{mapped(selected)
      ? selected.label + ' · ' + coord(selected.longitude) + ' / ' + coord(selected.latitude)
      : 'Dự án đang chọn chưa có tâm được cấp quyền.'}</figcaption>
  </figure>;
}

async function get<T>(token:string,path:string,signal:AbortSignal):Promise<T> {
  const r=await fetch('/api/erp/survey-expenses'+(path.startsWith('?')?'':'/')+path,{signal,cache:'no-store',
    headers:{Authorization:'Bearer '+token},redirect:'error'});
  if (r.status===403||r.status===401) throw new Error('Bạn không có quyền xem báo cáo này.');
  if(!r.ok) throw new Error('Không tải được dữ liệu. Mã HTTP '+r.status+'.');
  return r.json();
}

const labels = { submit:'Trình duyệt',approve_level_one:'Duyệt cấp 1',approve_level_two:'Duyệt cấp 2 và ghi sổ' };
const states = { awaiting_survey:'Chờ nghiệm thu',draft:'Nháp',awaiting_level_one:'Chờ duyệt cấp 1',awaiting_level_two:'Chờ duyệt cấp 2',posted:'Đã ghi sổ' };
type Action = keyof typeof labels;
type Claim = {id:string;version:number;status:keyof typeof states;amount_vnd:string;allowed_actions:Action[]};
type Slice = {claims:Claim[];next_before?:string|null};
function Claims({token,projectId,company,changed}:{token:string;projectId:string;company:string;changed:()=>void}) {
  const [page,setPage]=useState<Slice|null>(null);
  const [before,cursor]=useState('');
  const [problem,fail]=useState('');
  const [busy,lock]=useState(false);
  const [tick,reload]=useState(0);
  useEffect(()=>{
    const c=new AbortController();
    const params=new URLSearchParams({company,project_id:projectId});
    if(before)params.set('before',before);
    setPage(null);
    get<Slice>(token,'?'+params.toString(),c.signal).then(s=>{
      if(c.signal.aborted)return;
      s.claims.forEach(claim=>vnd(claim.amount_vnd));
      setPage(s);
    }).catch(e=>{if(!c.signal.aborted)fail(e.message);});
    return ()=>c.abort();
  },[token,projectId,company,before,tick]);
  async function act(claim:Claim,action:Action){
    if(busy||!window.confirm(labels[action]+' · '+vnd(claim.amount_vnd)+' · '+claim.id+'?'))return;
    lock(true);fail('');
    try{
      const r=await fetch('/api/erp/survey-expenses/'+encodeURIComponent(claim.id)+'/actions',{
        method:'POST',redirect:'error',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
        body:JSON.stringify({action,expected_version:claim.version}),
      });
      if(!r.ok){
        fail(r.status===409?'Phiếu đã thay đổi. Kiểm tra trạng thái mới trước khi thao tác.':'Không thực hiện được thao tác. Mã HTTP '+r.status+'.');
        setPage(null);reload(n=>n+1);
      }else changed();
    }catch{fail('Chưa xác định kết quả. Tải lại báo cáo để đối chiếu trước khi thử lại.');setPage(null);}
    finally{lock(false);}
  }
  return <section className="sc-list">
    <h2>Phiếu của tôi trong dự án</h2>
    {problem&&<Alert type="error" content={problem}/>}
    {page?.claims.length===0&&<p>Không có phiếu trong phạm vi được xem.</p>}
    {page?.claims.map(c=><div key={c.id} className="sc-row">
      <span>{vnd(c.amount_vnd)}<small>{c.id}</small></span>
      <span>{states[c.status]??c.status}</span>
      {c.allowed_actions.filter(a=>Object.prototype.hasOwnProperty.call(labels,a)).map(a=>
        <Button disabled={busy} key={a} onClick={()=>void act(c,a)}>{labels[a]}</Button>)}
    </div>)}
    {before&&<Button disabled={busy} onClick={()=>cursor('')}>Trang đầu</Button>}
    {page?.next_before&&<Button disabled={busy} onClick={()=>cursor(page.next_before??'')}>Trang tiếp</Button>}
  </section>;
}

function Costs({ token }: {token:string}) {
  const [company,setCompany]=useState('OVF-VN');
  const [draft,setDraft]=useState(company);
  const [revision,refresh]=useState(0);
  const [projects,setProjects]=useState<Project[]|null>(null);
  const [id,select]=useState('');
  const [report,setReport]=useState<Report|null>(null);
  const [fault,fail]=useState('');
  const query=useMemo(()=>new URLSearchParams({company}).toString(),[company]);
  const selected=projects?.find(p=>p.project_id===id);
  useEffect(()=>{
    const ctrl=new AbortController();
    setProjects(null);setReport(null);fail('');
    get<{projects:Project[]}>(token,'projects?'+query,ctrl.signal).then(data=>{
      if(ctrl.signal.aborted) return;
      if(!Array.isArray(data.projects)) throw new Error('Danh mục dự án chưa hợp lệ.');
      setProjects(data.projects);
      select(current=>data.projects.some(p=>p.project_id===current)?current:data.projects[0]?.project_id??'');
    }).catch(e=>{if(!ctrl.signal.aborted)fail(e.message);});
    return ()=>ctrl.abort();
  },[token,query,revision]);
  useEffect(()=>{
    if(!selected)return;
    const ctrl=new AbortController();
    setReport(null);fail('');
    get<Report>(token,'report?'+query+'&project_id='+encodeURIComponent(selected.project_id),ctrl.signal).then(r=>{
      if(ctrl.signal.aborted) return;
      if(r.project_id!==selected.project_id||r.company_code!==company||r.currency!=='VND'
        ||!Number.isSafeInteger(r.posted_claims)||r.posted_claims<0) throw new Error('Báo cáo không khớp dự án và công ty.');
      [r.actual_cost_vnd,r.expense_debit,r.expense_credit].forEach(vnd);
      setReport(r);
    }).catch(e=>{if(!ctrl.signal.aborted){setReport(null);setProjects(null);fail(e.message);}});
    return ()=>ctrl.abort();
  },[selected,token,query,company]);
  const active=report&&report.project_id===id&&report.company_code===company?report:null;
  const href=selected&&destination(selected);
  return <section className="sc-body">
    <form className="sc-controls" onSubmit={e=>{
      e.preventDefault();
      if(!draft.trim())return;
      setProjects(null);setReport(null);setCompany(draft.trim());refresh(n=>n+1);
    }}>
      <label>Mã công ty<input required value={draft} maxLength={64} onChange={e=>setDraft(e.currentTarget.value)}/></label>
      <Button htmlType="submit" type="primary">Xem báo cáo</Button>
      {!!projects?.length && <label>Dự án khảo sát<select value={id} onChange={e=>select(e.currentTarget.value)}>
        {projects.map(p=><option key={p.project_id} value={p.project_id}>{p.label}</option>)}
      </select></label>}
    </form>
    {fault && <Alert type="error" content={fault}/>}
    {projects?.length===0 && <p className="sc-empty">Không có dự án được cấp quyền cho công ty này.</p>}
    {!fault&&!active&&projects?.length!==0&&<p role="status">Đang tải dữ liệu…</p>}
    {selected&&projects&&active&&<div className="sc-grid">
      <CostMap projects={projects} selected={selected} select={select}/>
      <div className="sc-totals" aria-live="polite">
        <p>Chi phí thực tế · {active.company_code}</p>
        <strong data-testid="survey-actual">{vnd(active.actual_cost_vnd)}</strong>
        <h2>{selected.label}</h2>
        <dl>
          <dt>Phiếu đã ghi sổ</dt><dd>{active.posted_claims}</dd>
          <dt>Phát sinh Nợ</dt><dd>{vnd(active.expense_debit)}</dd>
          <dt>Phát sinh Có</dt><dd>{vnd(active.expense_credit)}</dd>
        </dl>
        {href&&<a href={href} target="_blank" rel="noopener noreferrer">Mở dự án trên GIS ↗</a>}
      </div>
    </div>}
    {selected&&active&&<Claims key={company+id} token={token} projectId={id} company={company} changed={()=>{setProjects(null);setReport(null);refresh(n=>n+1);}}/>}
  </section>;
}

export function SurveyCostsPanel(){
  const {authToken,principal,openSessionDialog}=useWorkbench();
  return <div className="panel survey-costs">
    <header><h1 className="panel-h1">Bản đồ chi phí khảo sát</h1>
      <p className="panel-subtitle">Chọn tâm dự án để đối chiếu chi phí đã ghi sổ. Tọa độ là điểm đại diện được duyệt.</p>
    </header>
    {principal&&authToken?<Costs key={principal.tenant_id+'/'+principal.user_id} token={authToken}/>:
      <Button onClick={openSessionDialog}>Đăng nhập để xem báo cáo</Button>}
  </div>;
}
