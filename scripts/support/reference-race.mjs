import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';

// Use a different company so the load test's day and quantity totals stay independent.
export async function references({send,ok,token,restart,baseline}){
 const company=randomUUID(), one=token('one',company),two=token('two',company);
 const emp='erp_core/Employee', log='hrm/AttendanceLog', asset='assets/FixedAsset';
 const create=async(kind,data,who=one)=>ok(await send(kind,{data},who));
 const person=employee_code=>({employee_code,full_name:'Thử mã',employment_type:'full_time',active:true,joined_date:'2026-01-01'});
 const path=v=>[v.app,v.doctype,v.id].join('/');
 const change=(v,fields,who=one)=>send(path(v),{expected_version:v.version,data:{...v.data,...fields}},who,randomUUID(),'PATCH');
 const read=async(v,who=one)=>ok(await send(path(v),undefined,who),200);
 const update=async(v,data,who=one)=>ok(await change(v,data,who),200);
 const day='2026-05-20';
 const punch=employee=>({employee,work_date:day,status:'present'});
 const cases=[];
 async function protect(v,fields,label){
  const row=await change(v,fields);
  ok(row,baseline?200:409);
  cases.push(label);
  if(!baseline){
   const after=await read(v);
   assert.equal(after.version,v.version);
   assert.deepEqual(after.data,v.data);
  }
 }
 const e=await update(await create(emp,person('PRE')),{employee_code:'LIVE'});
 await create(log,punch('LIVE'));
 await protect(e,{employee_code:'WRONG'},'employee code after attendance');
 const second=await create(emp,person('DATES'));
 await create(log,punch(second.doc_no));
 await protect(second,{joined_date:'2026-05-21'},'start after attendance by document no');
 const a=await create(asset,{code:'A01',asset_name:'Máy',acquired_on:'2026-04-01',cost:'90000',depreciated:'0',status_asset:'Đang dùng'});
 await create('assets/AssetTransfer',{asset:a.id,employee:e.id,handover_date:day,location:'Kho'});
 await protect(a,{acquired_on:'2026-05-21'},'acquisition after handover by UUID');
 const department=await create('erp_core/Department',{department_code:'LAB',department_name:'Thử'});
 const customer=await create('crm/Customer',{department:'LAB',code:'CLIENT',customer_name:'Khách'});
 await create('crm/Opportunity',{customer:customer.id,subject:'Mẫu',stage:'Báo giá',estimate:'1',next_contact:day});
 await protect(customer,{code:'OTHER'},'customer referenced by UUID');
 await protect(department,{department_code:'RENAME'},'generated department link');
 const currentCustomer=await read(customer);
 if(baseline){
   const broken=await change(currentCustomer,{customer_name:'Sửa tên'});
   ok(broken,422);
   assert(broken.data.errors.some(e=>e.field==='department' && e.code==='broken_link'));
   console.log('REPRO_005 renamed department blocks subsequent customer edit');
 }else{
   await update(currentCustomer,{customer_name:'Sửa tên'});
 }
 const warehouse=await create('inventory/Warehouse',{code:'W',name_vi:'Kho',location:'A'});
 const item=await create('inventory/Item',{code:'I',description_vi:'Hàng',uom:'kg',kind:'Thành phẩm'});
 const supplier=await create('purchasing/Supplier',{code:'S',supplier_name:'Nhà cung cấp',contact:'A'});
 await create('purchasing/PurchaseOrder',{item:'I',warehouse:'W',supplier:'S',quantity:'10',unit_price:'100',delivery_date:day});
 await protect(item,{code:'I2'},'item on order');
 await protect(warehouse,{code:'W2'},'warehouse on order');
 await protect(supplier,{code:'S2'},'supplier on order');
 console.log(baseline?'REPRO_005':'PROTECTED_032',cases.length,cases.join(', '));
 if(baseline)return;
 await update(e,{full_name:'Đã sửa',joined_date:day});
 await update(a,{acquired_on:day});
 const more=token('outside',randomUUID());
 const clone=await create(emp,person('LIVE'),more);
 await update(clone,{employee_code:'FREE'},more);
 ok(await send(path(e),undefined,more),404);
 ok(await send(emp,{data:person(e.id)},one),409);
 ok(await send(emp,{data:person(e.doc_no)},one),409);
 // Include a non-unique static Link with no pre-existing RelatedRule.
 const wins={link:0,rename:0};
 for(let i=0;i<20;i++){
  const code='C'+i;
  const c=await create('crm/Customer',{code,customer_name:'Khách'});
  const add=()=>send('crm/Opportunity',{data:{customer:code,subject:'Báo giá',stage:'Báo giá',estimate:'1',next_contact:day}},two);
  const edit=()=>change(c,{code:'N'+i});
  const [first,last]=await Promise.all(i%2?[add(),edit()]:[edit(),add()]);
  const [created,edited]=i%2?[first,last]:[last,first];
  const after=await read(c);
  if(created.status===201){
    ok(edited,409);assert.equal(after.data.code,code);wins.link++;
  }else{
    assert([409,422].includes(created.status),JSON.stringify(created));ok(edited,200);assert.equal(after.data.code,'N'+i);wins.rename++;
  }
 }
 console.log('RACE_OK',JSON.stringify(wins));
 const lone=await create(emp,person('KEEP'));
 await create('payroll/PaySlip',{employee:'KEEP',period:'2026-05-01',basis:'Ngày',units:'1',rate:'100',allowance:'0',deduction:'0'});
 await restart('people');
 await protect(lone,{employee_code:'HIDDEN'},'temporarily disabled payroll');
 assert.equal((await read(e)).data.full_name,'Đã sửa');
 assert.equal((await read(e)).data.employee_code,'LIVE');
 console.log('PASS persisted after restart with payroll hidden, company isolation, aliases and valid corrections');
 await restart();
}
