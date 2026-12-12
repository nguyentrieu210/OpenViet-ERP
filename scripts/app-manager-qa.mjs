import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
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
async function set(entry,enabled) {
  const renew=()=>writeFile(join(root,'desired',entry.key),JSON.stringify({issued_at:Math.floor(Date.now()/1000),enabled,digest:entry.digest}));
  await renew();const timer=setInterval(renew,5000);
  try { await reconcile(entry); } catch(e) {
    for(const name of ['api','web','postgres']){
      const id='ovsvc'+entry.key.replaceAll('-','')+'-'+name+'-1';
      try{console.log(name,docker('inspect',id,'--format','{{.State.Status}} {{.State.ExitCode}}'));}catch{}
    }
    throw e;
  } finally { clearInterval(timer); }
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
await set(a,true);await set(b,true);await set(a,false);
assert.equal((await fetch('http://127.0.0.1:'+b.port+'/api/health')).status,200);
await set(a,true);await set(b,false);await set(a,false);
