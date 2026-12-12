// GitHub-only disposable integration stage. Never read production credentials.
import { promisify } from 'node:util';
import assert from 'node:assert/strict';
import { spawn, execFile, execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createServer, request } from 'node:http';
import { createServer as tlsServer, get as tlsGet } from 'node:https';
import { resolve, join, extname, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { startRauthyProvider, rauthyIssuer } from './support/rauthy-provider.mjs';
import { registerSurveyExpense, settleSurveyExpense } from './support/survey-expense-journey.mjs';

assert.equal(process.env.GITHUB_ACTIONS,'true');
assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted');
assert.equal(process.env.OVG085_TEST_ISOLATED,'1');
assert.equal(process.env.COMPOSE_PROJECT_NAME,'openvietgis-survey-assignment-ci');
process.umask(0o077);
const scratch=mkdtempSync(join(process.env.RUNNER_TEMP,'ov-survey-'));
const tools=createRequire(join(process.env.RUNNER_TEMP,'survey-tools/package.json'));
const {chromium}=tools('playwright-core');
const root=process.cwd(), gis=resolve('.stage/gis'), fw=resolve('.stage/framework');
const host='127.0.0.1', erpOrigin='https://127.0.0.1:44174', frameworkOrigin='https://127.0.0.1:18448';
const gisOrigin='https://gis.openviet.test', tenant='11111111-1111-4111-8111-111111111111';
const outside='22222222-2222-4222-8222-222222222222';
const companyCode='OVF-VN', amountVnd='120000';
const secret=()=>randomBytes(32).toString('hex');
const forwardKey=secret(), inboundKey=secret(), dbKey=secret();
const identities=Object.entries({admin:'admin',requester:'editor',reviewer1:'approver',reviewer2:'approver',outsider:'admin'})
  .map(([username,erpRole])=>({username,erpRole,email:username+'@openviet.test',password:'R4!'+secret().slice(0,42),
    subject:secret().slice(0,24),tenant:username==='outsider'?outside:tenant}));
const tokens={}, workTokens={}, connections=[], processes=[];
let provider, browser, workerTimer, running=false, deliveryError, current, claim, last=0, done=false;
const witnessPath=join(scratch,'witness.json'), hook=join(scratch,'survey-hook.sh');
const summary=s=>{ console.log(s); appendFileSync(process.env.GITHUB_STEP_SUMMARY,s+'\n\n'); };
function step(n,s){assert.equal(n,last+1);last=n;summary('PASS '+n+' / 10 — '+s);}
function command(cmd,args,opts={}){return execFileSync(cmd,args,{stdio:['ignore','pipe','pipe'],timeout:90000,...opts});}
function tlsFixture(){
  const run=args=>command('openssl',args,{cwd:scratch});
  run(['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=OpenViet scoped CI CA','-keyout','ca.key','-out','ca.crt']);
  run(['req','-new','-newkey','rsa:2048','-nodes','-subj','/CN=localhost','-keyout','tls.key','-out','tls.csr']);
  writeFileSync(join(scratch,'tls.ext'),'subjectAltName=DNS:localhost,DNS:gis.openviet.test,IP:127.0.0.1\nextendedKeyUsage=serverAuth\n');
  run(['x509','-req','-in','tls.csr','-CA','ca.crt','-CAkey','ca.key','-CAcreateserial','-days','1','-extfile','tls.ext','-out','tls.crt']);
  const read=name=>readFileSync(join(scratch,name));
  return {key:read('tls.key'),cert:read('tls.crt'),ca:read('ca.crt')};
}
const tls=tlsFixture();
async function listen(server,port){
  connections.push(server);
  await once(port?server.listen(port,host):server.listen(join(scratch,'hook.sock')),'listening');
}
function oidcJson(path){
  return new Promise((ok,fail)=>{
    const req=tlsGet(rauthyIssuer+path,{ca:tls.ca,family:4,timeout:5000},res=>{
      let body='';res.setEncoding('utf8');res.on('data',chunk=>body+=chunk);
      res.on('end',()=>{try{assert.equal(res.statusCode,200);ok(JSON.parse(body));}catch(e){fail(e);}});
    });
    req.on('timeout',()=>req.destroy()); req.on('error',fail);
  });
}
async function poll(action,label,limit=70){
  for(let i=0;i<limit;i++){
    if(deliveryError) throw deliveryError;
    const result=await action(); if(result)return result;
    await delay(850);
  }
  throw Error('Timeout at '+label);
}
function proxy(port,web){
  const dist=resolve('apps/web/dist');
  return tlsServer(tls,(req,res)=>{
    const path=new URL(req.url,'https://localhost').pathname;
    if(!path.startsWith('/api/')){
      if(!web||!['GET','HEAD'].includes(req.method))return res.writeHead(404).end();
      const file=path==='/index.html'||path==='/'?join(dist,'index.html'):resolve(dist,'.'+path);
      if(!file.startsWith(dist+sep))return res.writeHead(404).end();
      try{const body=readFileSync(file);
        const type={'.html':'text/html','.css':'text/css','.js':'text/javascript','.svg':'image/svg+xml','.woff2':'font/woff2'};
        return res.writeHead(200,{'Content-Type':type[extname(file)]||'application/octet-stream','Cache-Control':'no-store'}).end(body);
      }catch{return res.writeHead(404).end();}
    }
    const up=request({host,port,method:req.method,path:req.url,headers:req.headers},r=>{
      res.writeHead(r.statusCode,r.headers);r.pipe(res);
    });
    up.on('error',()=>res.writeHead(502).end());req.pipe(up);
  });
}
async function login(id,client,context,fresh){
  const redirect=client==='openviet-framework'?frameworkOrigin+'/auth/callback':erpOrigin+'/';
  const verifier=secret(),state=secret(),challenge=createHash('sha256').update(verifier).digest('base64url');
  const params=new URLSearchParams({client_id:client,redirect_uri:redirect,response_type:'code',scope:'openid profile email ovf_tenant',
    state,nonce:secret(),code_challenge_method:'S256',code_challenge:challenge});
  const page=await context.newPage();
  const callback=page.waitForRequest(r=>r.url().startsWith(redirect+'?'),{timeout:45000});
  callback.catch(()=>{});
  await page.route(redirect+'?**',route=>route.fulfill({status:200,contentType:'text/html',body:'<p>OK</p>'}));
  await page.goto(rauthyIssuer+'oidc/authorize?'+params,{waitUntil:'domcontentloaded'});
  if(fresh){
    await page.waitForLoadState('networkidle',{timeout:13000}).catch(()=>{});
    assert.equal(new URL(page.url()).origin,new URL(rauthyIssuer).origin);
    const email=page.locator('input[type=email],input[name=email]').first();
    await email.fill(id.email);
    const password=page.locator('input[type=password]').first();
    if(!await password.isVisible())await email.press('Enter');
    await password.fill(id.password); await password.press('Enter');
  }
  const url=new URL((await callback).url());
  assert.equal(url.searchParams.get('state'),state);
  const code=url.searchParams.get('code');assert(code);
  const res=await context.request.post(rauthyIssuer+'oidc/token',{form:{
    grant_type:'authorization_code',client_id:client,redirect_uri:redirect,code,code_verifier:verifier
  },maxRedirects:0});
  assert.equal(res.status(),200);
  const token=(await res.json()).access_token;
  const claims=JSON.parse(Buffer.from(token.split('.')[1],'base64url'));
  assert.equal(claims.iss,rauthyIssuer);assert.equal(claims.sub,id.subject);
  assert.equal(claims.custom.tenant_id,id.tenant);assert([claims.aud].flat().includes(client));
  await page.close();
  return {token,subject:id.subject};
}

const contexts={};
async function identify(){
  const mask=process.umask(0o022); // Public files within a private 0700 scratch dir, read by UID 10001 in the container.
  try { provider=await startRauthyProvider({directory:scratch,erpOrigin,frameworkOrigin,gisOrigin,gisClientSecret:secret(),identities}); }finally{process.umask(mask);}
  const conf=await poll(()=>oidcJson('.well-known/openid-configuration').catch(()=>null),'Rauthy discovery',40).catch(e=>{provider.diagnose();throw e;});
  assert.equal(conf.issuer,rauthyIssuer);
  assert.equal(conf.jwks_uri,rauthyIssuer+'oidc/certs');
  await listen(createServer(async(req,res)=>{
    if(req.method!=='GET'||req.url!=='/jwks')return res.writeHead(404).end();
    try{res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(await oidcJson('oidc/certs')));}
    catch{res.writeHead(502).end();}
  }),44177);
  await listen(proxy(18091,false),18448);
  await listen(proxy(18092,true),44174);
  browser=await chromium.launch({channel:'chrome',headless:true});
  for(const id of identities){
    const ctx=await browser.newContext({ignoreHTTPSErrors:true,serviceWorkers:'block'});
    contexts[id.username]=ctx;
    await ctx.route('**/*',route=>[erpOrigin,frameworkOrigin,new URL(rauthyIssuer).origin].includes(new URL(route.request().url()).origin)
      ?route.continue():route.abort());
    console.log('Verifying login for synthetic role',id.username);
    tokens[id.username]=await login(id,'openviet-erp',ctx,true);
    if(['admin','requester','outsider'].includes(id.username)){
      workTokens[id.username]=await login(id,'openviet-framework',ctx,false);
    }
  }
  step(1,'Rauthy login with PKCE and separate ERP and Framework audiences');
}
async function stop(){
  clearInterval(workerTimer);
  for(const p of processes) if(p.exitCode===null) p.kill('SIGTERM');
  await browser?.close().catch(()=>{});
  for(const s of connections){s.close();s.closeAllConnections?.();}
  provider?.stop();
  rmSync(scratch,{recursive:true,force:true});
}

const api='http://127.0.0.1:18092', hub='http://127.0.0.1:18091';
const pgName='ov-pilot-'+process.env.GITHUB_RUN_ID;
const pgPwd=secret();
let postgres=false;
function sql(statement){
  return command('docker',['exec','-i',pgName,'psql','-U','postgres','-d','postgres','-XqAt','-v','ON_ERROR_STOP=1'],
    {input:statement,stdio:['pipe','pipe','pipe']}).toString().trim();
}
async function postgres17(){
  console.log('Starting separate PostgreSQL 17 databases');
  command('docker',['run','--detach','--name',pgName,'--publish','127.0.0.1:44172:5432',
    '-e','POSTGRES_PASSWORD','postgres:17'],{env:{...process.env,POSTGRES_PASSWORD:secret()}});
  postgres=true;
  await poll(()=>{try{command('docker',['exec',pgName,'pg_isready','-h','127.0.0.1','-U','postgres']);return sql('select 1')==='1';}catch{return false;}},'PostgreSQL readiness');
  for(const name of ['erp','hub']){
    sql('CREATE ROLE ovp_'+name+' LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD \''+pgPwd+'\';\nCREATE DATABASE pilot_'+name+' OWNER ovp_'+name+';');
  }
  assert.equal(sql("SELECT count(*) FROM pg_roles WHERE rolname IN ('ovp_erp','ovp_hub') AND NOT rolsuper AND NOT rolbypassrls"),'2');
}
function runService(name,cwd,file,port,aud,env) {
  const child=spawn(file,[],{cwd,stdio:['ignore','pipe','pipe'],env:{
    PATH:process.env.PATH, HOME:process.env.HOME,LANG:'C.UTF-8',
    DATABASE_URL:'postgres://ovp_'+name+':'+pgPwd+'@127.0.0.1:44172/pilot_'+name,
    OVF_BLOB_DIR:mkdtempSync(join(scratch,name+'-blobs-')),OVF_BIND_ADDR:host+':'+port,OVF_ENV:'production',OVF_AUTO_MIGRATE:'1',
    OVF_OIDC_ISSUER:rauthyIssuer,OVF_OIDC_AUDIENCE:aud,OVF_OIDC_CLIENT_ID:aud,
    OVF_OIDC_SCOPES:'openid profile email ovf_tenant',
    OVF_OIDC_JWKS_URL:'http://127.0.0.1:44177/jwks',
    OVF_OIDC_AUTHORIZE_URL:rauthyIssuer+'oidc/authorize',OVF_OIDC_TOKEN_URL:rauthyIssuer+'oidc/token',
    ...env,
  }});
  processes.push(child);
  child.stdout.resume();
  child.stderr.on('data',b=>{
    for(const l of b.toString().split('\n')){
      if(!/error|failed|missing|must|invalid|require|denied/i.test(l)||/passw|secret|token|cookie|postgres:|authorization|eyJ/.test(l))continue;
      console.log(name,l.slice(0,140).replace(/[a-f0-9]{24,}/gi,'[masked]'));
    }
  });
  return poll(async()=>{
    if(child.exitCode!==null)throw Error(name+' service exited '+child.exitCode);
    return fetch('http://127.0.0.1:'+port+'/api/health',{signal:AbortSignal.timeout(2000)}).then(r=>r.ok).catch(()=>false);
  },name+' service startup');
}
async function webRequest(origin,path,id,options={}){
  const {status=[200],body}=options;
  const r=await fetch(origin+path,{method:body?'PUT':'GET',headers:{
    Authorization:'Bearer '+id.token,...(body?{'Content-Type':'application/json'}:{})},
    body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(10000),redirect:'error'});
  if(!status.includes(r.status))throw Error(path.split('?')[0]+' status '+r.status);
  return r.ok?r.json():null;
}
async function startServices(w){
  const org=w.gis_organization_id, project=w.gis_project_id;
  const source={id:'gis-ci',tenant_id:tenant,source:'gis',source_tenant_id:org,signing_secret:inboundKey};
  const mapped={tenant_id:tenant,project:{label:'Khảo sát thử nghiệm',reference:{version:1,organization_id:org,project_id:project}}};
  await Promise.all([
    runService('hub',fw,join(fw,'target/debug/ovf-server'),18091,'openviet-framework',{
      OVF_ECOSYSTEM_SOURCES:JSON.stringify([source]),
      OVF_ECOSYSTEM_FORWARDING:JSON.stringify([{source_binding_id:'gis-ci',endpoint:api+'/api/erp/integrations/survey-events',signing_secret:forwardKey}]),
      OVF_OUTBOX_WORKER:'1'
    }),
    runService('erp',root,join(root,'target/debug/ovf-erp-server'),18092,'openviet-erp',{
      ERP_GIS_ORIGIN:gisOrigin,ERP_GIS_PROJECTS:JSON.stringify([mapped]),
      ERP_SURVEY_COMPLETION_HMAC_KEY:forwardKey,
      ERP_SURVEY_OVERVIEW_POINTS:JSON.stringify([{tenant_id:tenant,organization_id:org,project_id:project,longitude:w.coordinate.x,latitude:w.coordinate.y}])
    })
  ]);
  for(const [origin,set] of [[hub,workTokens],[api,tokens]]){
    for(const [k,id] of Object.entries(set)){
      const principal=await webRequest(origin,'/api/auth/me',id);
      assert.equal(principal.user_id,id.subject,'OIDC principal mismatch '+k+' at '+origin);
      assert.equal(principal.tenant_id,k==='outsider'?outside:tenant);
    }
  }
  await webRequest(api,'/api/auth/me',workTokens.admin,{status:[401,403]});
  await webRequest(hub,'/api/auth/me',tokens.admin,{status:[401,403]});
  await webRequest(hub,'/api/organizations',workTokens.requester);
  console.log('Both servers verified app-specific Rauthy subjects');
}
const relayVars={...process.env,OVG_GIS_STAGING_ENV:'qa',OVG_SURVEY_RELAY_BINDING:'gis-ci',
  OVG_GIS_RELAY_PASSWORD_FILE:join(scratch,'pg-pw')};
function scheduleRelay(){
  writeFileSync(relayVars.OVG_GIS_RELAY_PASSWORD_FILE,dbKey);
  writeFileSync(join(scratch,'signing-key'),inboundKey+'\n');
  command('bash',['tests/house-numbering/ecosystem-gis-relay-enroll.sh',witnessPath],{cwd:gis,env:relayVars});
  const dispatch=async()=>{
    if(running||deliveryError)return;
    running=true;
    try{
      const {stdout:r}=await promisify(execFile)(join(gis,'target/debug/ovg-ops'),['survey-assignment-relay'],{cwd:gis,env:{
        PATH:process.env.PATH,OPENVIETGIS_ENVIRONMENT:'qa',OVG_SURVEY_RELAY_COMPLETION_CANDIDATE:'1',
        OVG_SURVEY_RELAY_BINDING:'gis-ci',OVG_SURVEY_RELAY_FRAMEWORK_ORIGIN:frameworkOrigin,
        OVG_SURVEY_RELAY_SIGNING_KEY_FILE:join(scratch,'signing-key'),OVG_SURVEY_RELAY_CA_FILE:join(scratch,'ca.crt'),
        OVG_SURVEY_RELAY_DATABASE_URL:'postgres://gis_ecosystem_relay_ci:'+dbKey+'@127.0.0.1:54330/openvietgis_test'
      }});
      const receipt=JSON.parse(r);
      if(receipt.received)console.log('Forwarded GIS events',receipt.received);
    }catch(e){deliveryError=Error('GIS relay failed '+(e.code||e.name));}
    finally{running=false;}
  };
  workerTimer=setInterval(dispatch,1250);
}
const scope='/api/admin/ecosystem/sources/gis-ci';
const timeline=w=>'/api/work/ecosystem/gis-ci/'+w.gis_assignment_id+'/timeline';
async function visible(w,kind,id,rev){
  const found=await poll(async()=>{
    const rows=await webRequest(hub,'/api/work/ecosystem',workTokens.requester);
    return rows.find(r=>r.binding==='gis-ci'&&r.event.id===id);
  },kind+' personal inbox');
  assert.equal(found.event.source_tenant_id,w.gis_organization_id);
  assert.equal(found.event.resource_id,w.gis_assignment_id);
  assert.equal(found.event.resource_version,rev);
  assert.equal(found.event.kind,kind);
  const records=await webRequest(hub,timeline(w),workTokens.requester);
  assert.equal(records.filter(r=>r.event.id===id).length,1);
  await webRequest(hub,timeline(w),workTokens.outsider,{status:[404]});
  return records;
}

async function inspectMap(w,report) {
  const page=await contexts.admin.newPage();
  const errors=[];
  page.on('pageerror',e=>errors.push(e.name));
  page.on('response',r=>{if(r.status()>=400&&new URL(r.url()).pathname.includes('/survey-expenses'))
    console.log('Dashboard request failed',r.status(),new URL(r.url()).pathname);});
  await page.goto(erpOrigin+'/');
  await page.getByRole('banner').getByRole('button',{name:'Đăng nhập',exact:true}).click();
  const me=page.waitForResponse(r=>r.url()===erpOrigin+'/api/auth/me');
  me.catch(()=>{});
  await page.getByRole('dialog').getByRole('button',{name:'Đăng nhập bằng SSO (OIDC)',exact:true}).click();
  assert.equal((await me).status(),200);
  const menu=page.getByRole('navigation',{name:'Phân hệ và DocType'});
  await menu.getByRole('button',{name:'Chi khảo sát GIS',exact:true}).click();
  await menu.getByRole('button',{name:'Bản đồ chi phí',exact:true}).click();
  await page.getByRole('heading',{name:'Bản đồ chi phí khảo sát',exact:true}).waitFor();
  await page.getByTestId('survey-actual').waitFor({timeout:25000});
  assert.equal((await page.getByTestId('survey-actual').innerText()).replace(/[^\d]/g,''),amountVnd);
  assert.equal(report.actual_cost_vnd,amountVnd);
  const point=page.getByRole('button',{name:'Khảo sát thử nghiệm',exact:true});
  await point.click();
  const target=await page.getByRole('link',{name:/Mở dự án trên GIS/}).getAttribute('href');
  assert.equal(target,gisOrigin+'/app/organizations/'+w.gis_organization_id+'/projects/'+w.gis_project_id+'/map');
  const catalog=await webRequest(api,'/api/erp/survey-expenses/projects?company='+companyCode,tokens.admin);
  const p=catalog.projects.find(x=>x.project_id===w.gis_project_id);
  assert.equal(p.longitude,w.coordinate.x);assert.equal(p.latitude,w.coordinate.y);
  await page.getByText('Đã ghi sổ',{exact:true}).first().waitFor();
  await page.setViewportSize({width:390,height:844});
  await page.locator('.survey-costs').waitFor();
  assert(await page.locator('.survey-costs').evaluate(el=>el.scrollWidth<=el.clientWidth+2));
  assert.deepEqual(errors,[]);
  await page.close();
}
function verify(w){
  assert.equal(w.version,1);
  for(const id of [w.gis_organization_id,w.gis_project_id,w.gis_route_id,w.gis_building_id])
    assert.match(id,/^[0-9a-f-]{36}$/);
  assert.equal(w.coordinate.x,106.6);assert.equal(w.coordinate.y,10.7);
  if(current){
    for(const name of ['gis_project_id','gis_organization_id','gis_route_id','gis_building_id','coordinate','gis_assignment_id','assigned_event_id'])
      if(current[name]!==undefined) assert.deepEqual(w[name],current[name]);
  }
  current=w;
}
async function handlePhase(phase) {
  console.log('Observed stage',phase);
  const w=JSON.parse(readFileSync(witnessPath,'utf8'));verify(w);
  assert.equal(w.phase,phase);
  if(phase==='project-ready'){
    step(2,'GIS project, layer, route, building and map point created');
    await startServices(w);scheduleRelay();return;
  }
  if(phase==='survey-assigned'){
    assert(w.gis_assignment_id&&w.assigned_event_id);
    step(3,'Survey assignment recorded in GIS');
    const admin=workTokens.admin;
    await poll(async()=>{
      try{
        const r=await webRequest(hub,scope+'/workspace/'+w.gis_assignment_id,admin,
          {body:{assignee_user_id:workTokens.requester.subject,expected_revision:null},status:[200,201,404]});
        return r&&r.assignee_user_id===workTokens.requester.subject;
      }catch(e){throw e;}
    },'assignee binding');
    await visible(w,'survey_assigned',w.assigned_event_id,w.assigned_revision);
    step(4,'Verified private Framework work item, timeline and foreign tenant denial');
    claim=await registerSurveyExpense({erpOrigin:api,tokens,witness:w,companyCode,amountVnd});
    return;
  }
  assert.equal(phase,'survey-completed');
  assert(w.gis_survey_id&&w.completed_event_id&&w.completed_event_id!==w.assigned_event_id);
  step(5,'Field observation saved and reread from PostGIS using the surveyor session');
  const history=await visible(w,'survey_completed',w.completed_event_id,w.completed_revision);
  assert.equal(history.length,2);
  assert(history.some(row=>row.event.id===w.assigned_event_id));
  step(6,'GIS manager approved one survey and Framework recorded both distinct revisions');
  const sent=await poll(async()=>{
    const rows=await webRequest(hub,scope+'/deliveries?limit=50',workTokens.admin);
    return rows.find(row=>row.event_id===w.completed_event_id&&row.status==='delivered');
  },'ERP delivery receipt');
  assert(sent.attempts>0);
  const expense=await webRequest(api,'/api/erp/survey-expenses/'+claim.id,tokens.requester);
  assert.equal(expense.status,'draft');assert.equal(expense.completion_event_id,w.completed_event_id);
  step(7,'Authenticated completion activated a single mapped ERP expense');
  const s=await settleSurveyExpense({erpOrigin:api,tokens,witness:w,claimId:claim.id,companyCode,amountVnd});
  assert.equal(s.claim.status,'posted');
  step(8,'Two assigned reviewers approved in sequence, out-of-order and self-approval denied');
  assert(s.claim.journal_id);assert.equal(s.report.posted_claims,1);
  step(9,'One balanced journal after duplicate concurrent approvals, tenant isolation verified');
  await inspectMap(w,s.report);
  step(10,'Chrome verified posted VND 120000, project coordinates, GIS link and mobile layout');
  const trace={project:w.gis_project_id,assignment:w.gis_assignment_id,survey:w.gis_survey_id,
    assigned:w.assigned_event_id,completed:w.completed_event_id,expense:claim.id,journal:s.claim.journal_id};
  summary('Synthetic record trace '+JSON.stringify(trace));
}
async function drive(){
  let fault;
  await listen(createServer(async(req,res)=>{
    const phase=req.url.slice(1);
    try{
      assert.equal(req.method,'POST');await handlePhase(phase);res.writeHead(204).end();
    }catch(e){fault=e;res.writeHead(500).end();}
  }));
  writeFileSync(hook,'#!/bin/bash\nset -eu\ntest "$2" = "$OVG_GIS_STAGING_WITNESS"\ncurl --max-time 270 -fsS --unix-socket "$(dirname "$2")/hook.sock" -X POST "http://localhost/$1"\n',{mode:0o700});
  const child=spawn('bash',['tests/house-numbering/ecosystem-gis-stage.sh'],{
    cwd:gis,env:{...relayVars,OVG_GIS_STAGING_WITNESS:witnessPath,OVG_GIS_STAGING_HOOK:hook},stdio:['ignore','pipe','pipe']});
  processes.push(child);
  for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>{
    for(const line of chunk.toString().split('\n')){
      if(/FAILED|panicked|test result|test ecosystem_staging|^error:|^ERROR:|not found|failed to run/i.test(line)
        && !/token|password|secret|cookie|authorization|postgres:|eyJ/i.test(line))console.log(line.slice(0,180));
    }
  });
  const [exit]=await once(child,'exit');
  if(fault)throw fault;
  if(deliveryError)throw deliveryError;
  assert.equal(exit,0,'GIS isolated suite failed');
  assert.equal(last,10,'Missing stage evidence');
}
try {
  await postgres17();
  await identify();
  await drive();
  summary('All ten steps passed on a single synthetic project.');
} catch(e) {
  console.error('Stopped after step',last,e.name,e.message.split('\n')[0].split('?')[0].slice(0,140).replace(/[\w.-]{50,}/g,'[redacted]'));
  console.error((e.stack||'').split('\n').filter(l=>l.includes('scripts/')&&!l.includes('?')).slice(0,4).join('\n'));
  process.exitCode=1;
} finally {
  try{await stop();}finally{
    if(postgres) command('docker',['rm','-fv',pgName]);
  }
}
