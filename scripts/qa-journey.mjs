// GitHub-only disposable integration stage. Never read production credentials.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createServer, request } from 'node:http';
import { createServer as tlsServer, get as tlsGet } from 'node:https';
import { resolve, join, extname, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { appendFileSync, chmodSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { startRauthyProvider, rauthyIssuer } from './support/rauthy-provider.mjs';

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
try{await identify();}catch(e){ console.log('Login failed',e.name,e.message.split('\n')[0].split('?')[0].slice(0,95));process.exitCode=1; }finally{await stop();}
