// Run against a disposable loopback erptest database only. No GIS or external identity services.
import {references} from './support/reference-race.mjs';
import {exerciseSuite} from './support/erp-suite-journey.mjs';
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {randomBytes,randomUUID} from 'node:crypto';
import {setTimeout as wait} from 'node:timers/promises';
import {once} from 'node:events';
const url=new URL(process.env.ERP_TEST_DATABASE_URL);
assert.equal(url.hostname,'127.0.0.1');assert.equal(url.pathname,'/erptest');
assert(['postgres:','postgresql:'].includes(url.protocol));
const env={PATH:process.env.PATH,OVF_AUTH_SECRET:randomBytes(48).toString('hex'),OVF_ENV:'development',
 OVF_AUTO_MIGRATE:'1',OVF_BIND_ADDR:'127.0.0.1:8594',DATABASE_URL:url.href,OVF_RATE_LIMIT_PER_MIN:'900',
 ERP_APPS:'people,attendance,payroll,accounting,expenses,digital-office,inventory,purchasing,sales,crm,assets,manufacturing'};
const tid=randomUUID(),base='http://'+env.OVF_BIND_ADDR+'/api/';
const token=(id,t=tid,role='admin')=>execFileSync(process.execPath,['scripts/mint-dev-jwt.mjs',t,id,role,'400'],{env,encoding:'utf8'}).trim();
const maker=token('author'),checker=token('reviewer'),outsider=token('outsider',randomUUID()),editor=token('editor',tid,'editor');
let child;
async function start(){
 child=spawn(process.env.OVF_ERP_BIN||'target/debug/ovf-erp-server',[],{env,stdio:'inherit'});
 for(let i=0;i<120;i++){
  await wait(200);assert.equal(child.exitCode,null);
  if((await fetch(base+'health').catch(()=>null))?.ok)return;
 }
 throw Error('Timed out starting test database');
}
async function stop(){
 if(child?.exitCode===null && child.signalCode===null){const done=once(child,'exit');child.kill('SIGTERM');await done;}
}
async function send(path,body,auth=maker,key=randomUUID(),method=body?'POST':'GET'){
 const r=await fetch(base+'docs/'+path,{method,
 headers:{Authorization:'Bearer '+auth,'content-type':'application/json','Idempotency-Key':key},body:JSON.stringify(body)});
 const data=await r.json().catch(()=>null);
 return {status:r.status,data,path};
}
function ok(r,status=201){
 assert.equal(r.status,status,r.path+' '+r.status+' '+JSON.stringify(r.data)?.slice(0,280));return r.data;
}
const create=async(t,data)=>ok(await send(t,{data}));
const flow=(v,action,user,version)=>send([v.app,v.doctype,v.id,'workflow'].join('/'),{action,expected_version:version,comment:'Kiểm tra'},user);
const pending=async v=>ok(await flow(v,'request_approval',maker,1),200);
async function approve(v){await pending(v);return ok(await flow(v,'approve',checker,2),200);}
function race(rows,expected){assert.deepEqual(rows.map(r=>r.status).sort(),expected,JSON.stringify(rows.map(r=>[r.status,r.path,r.data?.message])));}
try{
 await start();
 const allApps=env.ERP_APPS;
 const baseline=process.argv.includes('--baseline032');
 const restart=async(apps=allApps)=>{await stop();env.ERP_APPS=apps;await start();};
 await references({send,ok,token,restart,baseline});
 if(!baseline){
 const sample=randomUUID();
 const verifySuite=await exerciseSuite(base,{
  includeGis:false,admin:{token:token('sample',sample)},reviewer1:{token:token('checker',sample,'approver')},
  requester:{token:token('editor',sample,'editor')},outsider:{token:outsider},
 });
 const e=await create('erp_core/Employee',{employee_code:'E1',full_name:'Thử',employment_type:'full_time',active:true,joined_date:'2026-01-01'});
 const day='2026-11-01',a='hrm/AttendanceLog',p='payroll/PaySlip';
 const aliases=['E1',e.id,e.doc_no];
 const times=await Promise.all(aliases.map(employee=>send(a,{data:{employee,work_date:day,status:'present'}})));
 race(times,[201,409,409]);
 const salary={period:day,basis:'Ngày',units:'2.5',rate:'100000',allowance:'1000',deduction:'0'};
 const slips=await Promise.all(aliases.map(employee=>send(p,{data:{employee,...salary}})));
 race(slips,[201,409,409]);
 const slip=slips.find(r=>r.status===201).data;assert.equal(slip.data.net,'251000');
 ok(await send(p+'/'+slip.id,undefined,outsider),404);ok(await send(p,undefined,editor),403);
 await approve(slip);ok(await flow(slip,'cancel',checker,3),200);
 await create(p,{employee:'E1',...salary});
 console.log('PASS employee code / UUID / document number · concurrent attendance and payroll, cancellation, role, tenant');
 const ex='erp_core/ExpenseClaim',key=randomUUID();
 const bill={requester:'E1',category:'travel',claim_date:day,currency:'VND',amount_vnd:'1',justification:'Mẫu',
 items:[{expense_type:'travel',description:'Xe',qty:2,amount_vnd:'4000'},{expense_type:'meals',description:'Ăn',qty:1,amount_vnd:'6000'}]};
 ok(await send(ex,{data:bill},maker,key),422);
 bill.amount_vnd='10000';
 const original=ok(await send(ex,{data:bill},maker,key));
 assert.equal(ok(await send(ex,{data:bill},maker,key)).id,original.id);
 console.log('PASS expense rejected, key reused after rejection, retried once without duplicate');
 const direct=(row,actor=maker)=>flow(row,'confirm_direct',actor,1);
 const expenseActions=ok(await send(ex+'/'+original.id+'/actions'),200);
 assert.deepEqual(expenseActions.map(a=>a.action),['confirm_direct']);
 const attempts=await Promise.all([direct(original),direct(original)]);
 race(attempts,[200,409]);
 const recorded=attempts.find(r=>r.status===200).data;
 assert.equal(recorded.status,'submitted');
 assert.equal(recorded.workflow_state,'confirmed');
 assert.equal(recorded.updated_by,'author');
 assert.equal(recorded.approval_chain??null,null);
 console.log('PASS direct expense confirms once under concurrent writes without a review');
 const wh='K1',item='P1';
 await create('inventory/Warehouse',{code:wh,name_vi:'Kho',location:'A'});
 await create('inventory/Item',{code:item,description_vi:'Hàng',uom:'kg',kind:'Thành phẩm'});
 await create('purchasing/Supplier',{code:'S1',supplier_name:'Thử',contact:'A'});
 const order={supplier:'S1',item,warehouse:wh,delivery_date:day,quantity:'10',unit_price:'100000'};
 const po=ok(await direct(await create('purchasing/PurchaseOrder',order)),200);
 assert.equal(po.workflow_state,'confirmed');
 const movement={direction:'Nhập',warehouse:wh,item,reference:po.doc_no,quantity:'6',unit_price:'100000',posting_date:day,lot_no:'L1',expiry_date:'2027-01-02'};
 const m='inventory/StockMovement';
 ok(await send(m,{data:{...movement,unit_price:'1'}}),422);
 const entries=await Promise.all([0,1].map(()=>create(m,movement)));
 await Promise.all(entries.map(pending));
 race(await Promise.all(entries.map(v=>flow(v,'approve',checker,2))),[200,409]);
 const other=await create(m,{...movement,quantity:'4',expiry_date:'2027-01-03'});
 await pending(other);ok(await flow(other,'approve',checker,2),409);
 const remaining=await create(m,{...movement,quantity:'4'});
 assert.equal(ok(await direct(remaining),200).workflow_state,'confirmed');
 ok(await flow(po,'cancel',checker,2),409);
 console.log('PASS concurrent receipts on purchase, quantity and lot expiry, protected cancellation');
 const work=await approve(await create('manufacturing/WorkOrder',{item,warehouse:wh,due_date:day,planned:'10'}));
 const out='manufacturing/ProductionReceipt';
 const receipts=await Promise.all([work.id,work.doc_no].map(work_order=>create(out,{work_order,posting_date:day,output_qty:'6',reject_qty:'0'})));
 await Promise.all(receipts.map(pending));
 const submitted=await Promise.all(receipts.map(r=>flow(r,'approve',checker,2)));
 race(submitted,[200,409]);ok(await flow(work,'cancel',checker,3),409);
 ok(await flow(submitted.find(s=>s.status===200).data,'cancel',checker,3),200);
 ok(await flow(work,'cancel',checker,3),200);
 console.log('PASS concurrent production, cancel output before parent');
 await stop();await start();
 await verifySuite();
 const result=ok(await send(a),200);assert.equal(result.total,1);
 assert.equal(ok(await send(ex+'/'+original.id),200).data.amount_vnd,'10000');
 assert.equal(ok(await send(ex+'/'+original.id),200).workflow_state,'confirmed');
 ok(await send(a,{data:{employee:e.id,work_date:day,status:'absent'}}),409);
 assert.equal(ok(await send(m),200).items.filter(v=>v.status==='submitted').length,2);
 console.log('PASS API restart on PostgreSQL and tenant-scoped readback');
 const due='2027-01-10',itemCode='P1';
 const customer=await create('crm/Customer',{code:'C1',customer_name:'Khách mẫu'});
 await create('crm/Customer',{code:'C2',customer_name:'Khách khác'});
 const crm='crm/Opportunity';
 ok(await send(crm,{data:{customer:'C1',subject:'Đơn mẫu',stage:'?',estimate:'1',next_contact:due}}),422);
 await create(crm,{customer:customer.id,subject:'Đơn mẫu',stage:'Báo giá',estimate:'10000',next_contact:due});
 const quote=await approve(await create('sales/Quotation',{item:itemCode,customer:'C1',quantity:'3',unit_price:'150000',valid_until:due}));
 const sale={customer:'C1',quotation:quote.doc_no,item:itemCode,warehouse:wh,delivery_date:day,quantity:'3',unit_price:'150000'};
 for(const change of [{customer:'C2'},{quantity:'4'},{unit_price:'149999'}])
  ok(await send('sales/SalesOrder',{data:{...sale,...change}}),422);
 const so=await approve(await create('sales/SalesOrder',sale));
 ok(await flow(quote,'cancel',checker,3),409);
 const issued={...movement,direction:'Xuất',reference:so.doc_no,unit_price:'150000',quantity:'2'};
 const outgoing=await Promise.all([0,1].map(()=>create(m,issued)));
 await Promise.all(outgoing.map(pending));
 race(await Promise.all(outgoing.map(v=>flow(v,'approve',checker,2))),[200,409]);
 await approve(await create(m,{...issued,quantity:'1'}));
 ok(await flow(so,'cancel',checker,3),409);
 const balance=await fetch(base+'erp/inventory/balances',{headers:{Authorization:'Bearer '+maker}});
 assert.equal(balance.status,200);assert.equal((await balance.json()).rows[0].quantity,'7');
 console.log('PASS CRM and quote matching, partial sale, concurrent issues, protected sources and closing quantity 7');
 const material=await create('inventory/Item',{code:'M1',description_vi:'Vật tư',uom:'kg',kind:'Nguyên liệu'});
 const bom='manufacturing/MaterialRequirement';
 await create(bom,{product:itemCode,material:'M1',consumption:'2'});
 ok(await send(bom,{data:{product:itemCode,material:material.id,consumption:'1'}}),409);
 const asset=await create('assets/FixedAsset',{code:'TS1',asset_name:'Máy',acquired_on:day,cost:'9000000',depreciated:'1500000',status_asset:'Thanh lý'});
 ok(await send('assets/AssetTransfer',{data:{asset:asset.id,employee:'E1',handover_date:day,location:'A'}}),422);
 console.log('PASS duplicate BOM aliases and disposed asset');
 if(process.argv.includes('--load')){
  const users=Array.from({length:100},(_,i)=>token('operator-'+i));
  const queue=users.map((auth,i)=>({auth,key:randomUUID(),body:{data:{employee:aliases[i%3],work_date:new Date(Date.UTC(2027,0,i+1)).toISOString().slice(0,10),status:'present'}}}));
  const timings=[];
  let ids=[];
  for(const stage of ['create','retry','read']){
   const start=performance.now();let active=0,peak=0;
   const completed=await Promise.all(queue.map(async({auth,key,body},i)=>{
    peak=Math.max(peak,++active);
    const t=performance.now();
    const record=stage==='read'?ok(await send(a+'/'+ids[i],undefined,auth),200):ok(await send(a,body,auth,key));
    active--;timings.push(performance.now()-t);
    assert.equal(record.data.work_date,body.data.work_date);
    if(ids.length)assert.equal(record.id,ids[i]);return record.id;
   }));
   ids=completed;assert.equal(new Set(ids).size,100);
   console.log('WAVE',stage,peak,Math.round(performance.now()-start),'ms');
  }
  assert.equal(ok(await send(a),200).total,101);
  timings.sort((x,y)=>x-y);
  console.log('LOAD_OK 100 dev users, 300 successful calls, 100 unique IDs, latencies ms',JSON.stringify({p50:Math.round(timings[149]),p95:Math.round(timings[284]),p99:Math.round(timings[296]),max:Math.round(timings.at(-1))}));
 }
 }
}finally{await stop();}
