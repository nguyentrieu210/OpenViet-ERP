// Standalone ERP only. Both processes and identities are disposable.
import {journalRecovery} from './support/journal-recovery.mjs';
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {randomBytes,randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {setTimeout as delay} from 'node:timers/promises';
const {chromium,expect}=createRequire(import.meta.url)('@playwright/test');
const origin='http://127.0.0.1:5218', tenant=randomUUID();
const env={PATH:process.env.PATH,OVF_ENV:'development',OVF_BIND_ADDR:'127.0.0.1:8218',
 OVF_AUTH_SECRET:randomBytes(48).toString('hex'),ERP_APPS:'people,accounting,inventory',OVF_DEV_MEMORY_STORE:'1'};
const pg=process.argv.includes('--journal-pg');
if(pg){
 const db=new URL(process.env.ERP_TEST_DATABASE_URL);
 assert.equal(db.host,'127.0.0.1:5533');
 assert.equal(db.pathname,'/erptest');
 assert.equal(db.username,'ovf_app');
 assert.equal(db.protocol,'postgres:');
 assert(!db.search && !db.hash);
 delete env.OVF_DEV_MEMORY_STORE;
 env.DATABASE_URL=db.href;
 env.OVF_AUTO_MIGRATE='1';
 env.OVF_RATE_LIMIT_PER_MIN='900';
}
const token=(name,role)=>execFileSync(process.execPath,['scripts/mint-dev-jwt.mjs',tenant,name,role,'300'],{env,encoding:'utf8'}).trim();
const admin=token('owner','admin'),editor=token('tester','editor');
const server=spawn('target/debug/ovf-erp-server',[],{env,stdio:'ignore'});
const web=spawn(process.execPath,['scripts/serve-web-local.mjs',process.env.ERP_WEB_DIST||'apps/web/dist','5218','http://127.0.0.1:8218'],{stdio:'ignore'});
let browser;
try{
 for(let i=0;i<50;i++){
   await delay(200);
   assert.equal(server.exitCode,null);
   assert.equal(web.exitCode,null);
   const health=await fetch(origin+'/api/health',{redirect:'error',signal:AbortSignal.timeout(1200)}).catch(()=>null);
   if(health?.ok){
     assert.equal((await health.json()).storage_backend,pg?'postgres':'memory');
     break;
   }
   assert(i<49,'Local stack not ready');
 }
 async function api(path,method='GET',body,company='',actor=admin,status){
   const response=await fetch(origin+'/api/'+path,{method,redirect:'error',headers:{Authorization:'Bearer '+actor,
     'Content-Type':'application/json','Idempotency-Key':randomUUID(),...(company?{'X-OVF-Company':company}:{})},
     body:body&&JSON.stringify(body)});
   assert(status?response.status===status:response.ok,method+' '+path+' HTTP '+response.status);
   return response.json().catch(()=>null);
 }
 await api('admin/users','PUT',{user_id:'tester',display_name:'Người nhập',roles:['editor'],status:'active'});
 await api('accounting/companies','GET');
 await api('accounting/companies','POST',{code:'SUB',name:'Công ty con',parent:'OVF-VN',expected_version:null});
 const rights='erp/company-rights?user=tester';
 await api(rights,'PUT',{version:0,companies:{'OVF-VN':'accountant'},units:{}});
 const path='docs/inventory/Warehouse',company='OVF-VN';
 browser=await chromium.launch();
 if(pg){
   await journalRecovery({browser,expect,origin,admin,editor,api,company,rights});
 }else{
 const open=async actor=>{
   const page=await browser.newPage({viewport:{width:1440,height:900}});
   page.setDefaultTimeout(8000);
   await page.addInitScript(({actor,origin})=>{if(location.origin===origin)sessionStorage.setItem('ovf:session:token',actor);},{actor,origin});
   await page.goto(origin+'/?app=inventory');
   const show=()=>page.locator('#workbench-nav').getByText('Kho hàng',{exact:true}).first().click();
   await show();
   const create=()=>page.getByRole('button',{name:/Tạo mới/}).first().click();
   const form=page.locator('.doc-create-form:visible');
   return {page,create,show,form,field:name=>form.locator('[name="'+name+'"]')};
 };
 const a=await open(admin), attempts=[];
 const select=a.page.getByRole('combobox',{name:'Công ty',exact:true});
 await expect(select).toHaveValue(company);
 await a.page.route('**/api/'+path,async route=>{
   const req=route.request();
   if(req.method()!=='POST')return route.continue();
   attempts.push([req.headers()['x-ovf-company'],req.headers()['idempotency-key'],req.postData()]);
   const res=await route.fetch({maxRetries:0});
   assert.equal(res.status(),201);
   if(attempts.length===1)return route.abort('connectionreset');
   return route.fulfill({response:res});
 });
 await a.create();
 await a.field('code').fill('KT37');
 await a.field('name_vi').fill('Kho thử lại');
 await a.field('location').fill('Huế');
 const save=a.form.getByRole('button',{name:'Lưu bản nháp'});
 await save.click();
 await expect(a.form).toContainText('Chưa xác nhận');
 await a.page.keyboard.press('Escape');
 await expect(a.form).toHaveCount(0);
 await a.create();
 await expect(a.field('code')).toHaveValue('KT37');
 await expect(a.field('code')).not.toBeEditable();
 await save.click();
 await expect(a.form).toHaveCount(0);
 assert.equal(attempts.length,2);
 assert.equal(attempts[0][0],company);
 assert(attempts[0][1]);
 assert.deepEqual(attempts[0],attempts[1]);
 const list=await api(path,'GET',null,company);
 assert.equal(list.total,1);
 assert.equal(list.items[0].data.code,'KT37');
 console.log('PASS standalone restored modal, identical replay, one record');
 await a.create();
 await a.field('code').fill('DRAFT37');
 await a.page.keyboard.press('Escape');
 await expect(a.form).toHaveCount(0);
 a.page.on('dialog',d=>d.accept());
 await select.selectOption('SUB');
 await expect(select).toHaveValue('SUB');
 await a.show();
 await a.create();
 await expect(a.field('code')).toHaveValue('');
 assert.equal((await api(path,'GET',null,'SUB')).total,0);
 assert.equal(await a.page.evaluate(()=>[localStorage,sessionStorage].some(s=>JSON.stringify(s).includes('DRAFT37'))),false);
 console.log('PASS standalone company isolation and no draft in browser storage');
 const b=await open(editor);
 const item=path+'/'+list.items[0].id;
 await b.page.getByText('KT37',{exact:true}).first().click();
 const panel=b.page.locator('.document-panel[data-detail]:visible');
 await panel.locator('input[name="name_vi"]').fill('Sửa tạm');
 await b.page.route('**/api/'+item,async route=>{
   if(route.request().method()!=='PATCH')return route.continue();
   const result=await route.fetch({maxRetries:0});
   assert.equal(result.status(),200);
   return route.abort('connectionreset');
 });
 await panel.getByRole('button',{name:'Lưu',exact:true}).click();
 const compare=panel.getByRole('button',{name:'Đối chiếu',exact:true});
 await expect(compare).toBeVisible();
 await api(rights,'PUT',{version:1,companies:{},units:{}});
 const forbidden=b.page.waitForResponse(r=>r.url().endsWith('/api/'+item)&&r.request().method()==='GET'&&r.status()===403);
 await compare.click();
 await forbidden;
 await expect(panel).toContainText('HTTP 403');
 await api(item,'GET',null,company,editor,403);
 const record=await api(item,'GET',null,company);
 assert.equal(record.version,2);
 assert.equal(record.data.name_vi,'Sửa tạm');
 console.log('PASS live revocation on old tab HTTP 403, owner sees version 2, no repeated update');
 }
}finally{
 await browser?.close();
 web.kill();
 server.kill();
}
