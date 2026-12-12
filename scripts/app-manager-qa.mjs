import {execFileSync,spawn} from 'node:child_process';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {readFile,copyFile} from 'node:fs/promises';
import {setTimeout as sleep} from 'node:timers/promises';
import {join} from 'node:path';
import {prepare,load,reconcile} from '../.qa-framework/scripts/service-apps.mjs';
const root=join(process.env.RUNNER_TEMP,'erp-test');
const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8'}).trim();
const image=name=>docker('image','inspect',name,'--format','{{.Id}}');
const issuer='https://identity.example.test';
const placeholder='sha256:'+'1'.repeat(64);
const config={oidc:{issuer,jwks:issuer+'/jwks',authorize:issuer+'/authorize',token:issuer+'/token'},
  releases:{openviet_erp:{api:image('ovsvc-erp-api:qa'),web:image('ovsvc-erp-web:qa'),postgres:image('postgres:17'),version:1},
    openviet_gis:{api:placeholder,postgres:placeholder,web:placeholder,version:1}},
  tenants:[1,2].map(i=>({id:randomUUID(),name:'Sandbox '+i,
    openviet_erp:{client:'openviet-erp',port:29400+i,origin:'https://erp'+i+'.example.test'},
    openviet_gis:{client:'openvietgis',port:29410+i,setupPort:29420+i,origin:'https://gis'+i+'.example.test',secret:randomBytes(32).toString('hex')}}))};
await prepare(config,root);
const [a,b]=await load(root);
await copyFile(join(root,'public/bindings.json'),join(root,'bindings.json'));
const api='http://127.0.0.1:18487';
const env={...process.env,OVF_DEV_MEMORY_STORE:'1',OVF_ENV:'development',
  OVF_AUTH_SECRET:randomBytes(40).toString('hex'),OVF_BIND_ADDR:'127.0.0.1:18487',
  OVF_MARKETPLACE_DIR:join(root,'public/packages'),OVF_MARKETPLACE_TRUST_FILE:join(root,'public/publishers.json'),
  OVF_SERVICE_APPS_DIR:root};
const bin='.qa-framework/target/debug/';
const tokens=new Map([a,b].map((entry,i)=>[entry,execFileSync(bin+'ovf-cli',
  ['mint-token',config.tenants[i].id,'alice','admin'],{encoding:'utf8',env}).trim()]));
const server=spawn(bin+'ovf-server',[],{stdio:'inherit',env});
async function wait(check) {
  for(let attempt=0;attempt<80;attempt++){
    if(server.exitCode!==null)throw Error('Framework exited');
    if(await check())return;
    await sleep(200);
  }
  throw Error('Framework did not converge');
}
async function set(entry,enabled) {
  const headers={Authorization:'Bearer '+tokens.get(entry),'Content-Type':'application/json'};
  const result=await fetch(api+(enabled?'/api/marketplace/install':'/api/admin/apps/'+entry.id),{
    headers,method:enabled?'POST':'DELETE',body:enabled?JSON.stringify({app_id:entry.id,version:1,digest:entry.digest,accept_capabilities:['metadata']}):undefined});
  assert(result.ok,'Framework install/disable failed '+result.status);
  await wait(async()=>JSON.parse(await readFile(join(root,'desired',entry.key),'utf8')).enabled===enabled);
  try { await reconcile(entry); } catch(e) {
    for(const name of ['api','web','postgres']){
      const id='ovsvc'+entry.scope+entry.key.replaceAll('-','')+'-'+name+'-1';
      try{console.log(name,docker('inspect',id,'--format','{{.State.Status}} {{.State.ExitCode}}'));}catch{}
    }
    throw e;
  }
  const rows=await (await fetch(api+'/api/marketplace/service-apps',{headers})).json();
  const row=rows.find(item=>item.app_id===entry.id);
  assert.equal(row.enabled,enabled);
  assert.equal(row.status,enabled?'ready':'stopped');
  assert.equal(row.origin,enabled?config.tenants[entry===a?0:1].openviet_erp.origin:null);
  if(enabled) {
    const host='http://127.0.0.1:'+entry.port;
    const info=await (await fetch(host+'/api/health')).json();
    assert.equal(info.platform,'OpenVietERP');assert.equal(info.storage_backend,'postgres');
    assert.equal(info.auth_mode.includes('oidc'),true);
    assert.equal((await fetch(host+'/api/doctypes/hrm/LeaveRequest')).status,200);
    assert.equal((await fetch(host+'/api/accounting/accounts?company=qa')).status,401);
    console.log('PASS web, ERP API, PostgreSQL, HRM, unauthenticated accounting refused',entry.port);
  } else {
    await assert.rejects(fetch('http://127.0.0.1:'+entry.port+'/api/health'));
    console.log('PASS stopped',entry.port);
  }
}
try {
  await wait(async()=>readFile(join(root,'desired',b.key)).then(()=>true,()=>false));
  await set(a,true);await set(b,true);await set(a,false);
  assert.equal((await fetch('http://127.0.0.1:'+b.port+'/api/health')).status,200);
  await set(a,true);await set(b,false);await set(a,false);
} finally {server.kill();}
