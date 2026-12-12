import {createRequire} from 'node:module';
import {randomBytes} from 'node:crypto';
import {spawn,execFileSync} from 'node:child_process';
import {createServer} from 'node:https';
import {request} from 'node:http';
import {once} from 'node:events';
import {join} from 'node:path';
import {readFile,writeFile,mkdir,copyFile} from 'node:fs/promises';
import {setTimeout as sleep} from 'node:timers/promises';
import assert from 'node:assert/strict';
import {prepare,load,reconcile} from '../.qa-framework/scripts/service-apps.mjs';
import {server} from '../.qa-framework/deploy/service-apps/gis-setup.mjs';
import {loginToWorkbench} from '../.qa-framework/e2e/helpers.mjs';
import {startRauthyProvider,rauthyIssuer as issuer} from './support/rauthy-provider.mjs';
assert.equal(process.env.GITHUB_ACTIONS,'true');
const {chromium,expect}=createRequire('/tmp/browser/package.json')('@playwright/test');
const directory=join(process.env.RUNNER_TEMP,'gis-uat'),root=join(directory,'site');
const tenant='11111111-1111-4111-8111-111111111111',gisOrigin='https://gis.openviet.test:19443',erpOrigin='https://erp.openviet.test';
const random=()=>randomBytes(32).toString('hex'),gisClientSecret=random();
const user={subject:'711111111111111111111111',email:'owner@openviet.test',password:'Aa1!'+random(),username:'owner',erpRole:'admin',tenant};
const read=async file=>JSON.parse(await readFile(file,'utf8'));
const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8',timeout:180000}).trim();
await mkdir(directory);
const openssl=(...args)=>execFileSync('openssl',args,{cwd:directory,stdio:'ignore'});
openssl('req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=QA CA','-keyout','ca.key','-out','ca.crt');
openssl('req','-new','-newkey','rsa:2048','-nodes','-subj','/CN=localhost','-keyout','tls.key','-out','tls.csr');
await writeFile(join(directory,'tls.ext'),'subjectAltName=DNS:localhost,DNS:gis.openviet.test,IP:127.0.0.1\nextendedKeyUsage=serverAuth\n');
openssl('x509','-req','-in','tls.csr','-CA','ca.crt','-CAkey','ca.key','-CAcreateserial','-days','1','-extfile','tls.ext','-out','tls.crt');
const blank='sha256:'+'1'.repeat(64),img=(name,digest)=>'ghcr.io/nguyentrieu210/openvietgis-'+name+'@sha256:'+digest;
const release={version:1,api:img('api','4a8be920a9b8e895b43627244696825b566a71761e50fc5c2077ea49a7bea54a'),
web:img('web','a444906e0e9cf1d431abb3f7d42b5efeba52a1340358d9befcb03403ed1d6ac2'),
postgres:img('postgres','5bf4ab5251e08e2d31112f2de02c9a9f6be75fe5861be07983b9779c96152644')};
for(const id of [release.web,release.api,release.postgres])docker('pull',id);
await prepare({oidc:{issuer,jwks:issuer+'oidc/certs',authorize:issuer+'oidc/authorize',token:issuer+'oidc/token'},
  releases:{openviet_gis:release,openviet_erp:{version:1,api:blank,postgres:blank,web:blank}},
  tenants:[{id:tenant,name:'QA GIS',openviet_gis:{client:'openvietgis',secret:gisClientSecret,port:29402,setupPort:29403,origin:gisOrigin},
    openviet_erp:{client:'openviet-erp',port:29401,origin:erpOrigin}}]},root);
const [,entry]=await load(root);
await copyFile(join(root,'public/bindings.json'),join(root,'bindings.json'));
// Only test-mode loopback GIS may use a private CA. Share a disposable network namespace.
const cfg=await read(entry.file),{api,web}=cfg.services;
api.ports=[...web.ports,'127.0.0.1:18443:18443'];delete web.ports;
api.volumes.push(join(directory,'ca.crt')+':/tmp/qa.crt:ro');
const env=api.environment,providers=JSON.parse(env.OPENVIETGIS_OIDC_PROVIDERS);
providers.rauthy.development_loopback_ca_file='/tmp/qa.crt';
Object.assign(env,{OPENVIETGIS_ENVIRONMENT:'test',OPENVIETGIS_BIND_ADDR:'127.0.0.1:8000',OPENVIETGIS_OIDC_PROVIDERS:JSON.stringify(providers)});
web.network_mode='service:api';
web.entrypoint=['/bin/sh','-ec'];
web.command=['sed -i s/api:8000/127.0.0.1:8000/ /etc/nginx/conf.d/default.conf; exec nginx -g "daemon off;"'];
await writeFile(entry.file,JSON.stringify(cfg));
const [site]=await read(join(root,'setup/sites.json'));
const prefix=join(root,'desired',entry.key);
const setup=server({...site,prefix}).listen(29403,'127.0.0.1');
const tls=createServer({key:await readFile(join(directory,'tls.key')),cert:await readFile(join(directory,'tls.crt'))},(req,res)=>{
  const upstream=request({host:'127.0.0.1',port:req.url==='/__ovf/setup'?29403:29402,method:req.method,path:req.url,headers:req.headers},r=>{
    res.writeHead(r.statusCode,r.headers);r.pipe(res);
  });
  upstream.on('error',()=>res.writeHead(502).end());req.pipe(upstream);
}).listen(19443,'127.0.0.1');
await once(tls,'listening');
const fwEnv={...process.env,OVF_SERVICE_APPS_DIR:root,OVF_AUTH_SECRET:random(),OVF_ENV:'development',OVF_DEV_MEMORY_STORE:'1',
  OVF_MARKETPLACE_DIR:join(root,'public/packages'),OVF_MARKETPLACE_TRUST_FILE:join(root,'public/publishers.json'),OVF_BIND_ADDR:'127.0.0.1:8080'};
const token=execFileSync('target/debug/ovf-cli',['mint-token',tenant,'owner','admin'],{env:fwEnv,encoding:'utf8'}).trim();
const fw=spawn('target/debug/ovf-server',[],{env:fwEnv,stdio:'inherit'});
const browser=await chromium.launch({args:['--host-resolver-rules=MAP gis.openviet.test 127.0.0.1']});
let idp;
try {
  const context=await browser.newContext({baseURL:'http://127.0.0.1:4173',ignoreHTTPSErrors:true,serviceWorkers:'block'});
  const page=await context.newPage();
  page.setDefaultTimeout(20000);
  page.on('response',res=>{const url=new URL(res.url());if(url.pathname.startsWith('/api/v1/')||url.pathname==='/__ovf/setup')console.log(res.status(),url.pathname)});
  await expect.poll(async()=>read(prefix).then(x=>x.enabled,()=>null),{timeout:15000}).toBe(false);
  await reconcile(entry);
  await loginToWorkbench(page,token);
  await page.goto('/marketplace');
  const card=page.locator('[data-ovf-service="openviet_gis"]');
  await card.getByRole('button',{name:'Cài ứng dụng'}).click();
  await expect.poll(async()=>(await read(prefix)).enabled,{timeout:15000}).toBe(true);
  await reconcile(entry);
  assert.equal((await read(join(root,'status',entry.key))).status,'setup');
  console.log('PASS browser install and GIS migrations');
  const apiContainer='ovsvc'+entry.scope+entry.key.replaceAll('-','')+'-api-1';
  idp=await startRauthyProvider({directory,gisOrigin,erpOrigin,gisClientSecret,identities:[user],apiContainer});
  for(let i=0;i<60;i++){
    const ok=await context.request.get(issuer+'.well-known/openid-configuration',{timeout:2000}).then(r=>r.ok(),()=>false);
    if(ok)break;
    if(i===59)throw Error('Rauthy unavailable');
    await sleep(1000);
  }
  await reconcile(entry);
  await page.getByRole('button',{name:'Kiểm tra dịch vụ'}).click();
  await card.getByRole('button',{name:'Khởi tạo GIS'}).click();
  await page.waitForURL('https://localhost:18443/**');
  await page.waitForLoadState('networkidle');
  const email=page.locator('input[type=email], input[name=email]').first(),pass=page.locator('input[type=password]').first();
  await email.fill(user.email);
  if(!(await pass.isVisible()))await email.press('Enter');
  await pass.fill(user.password);
  await pass.press('Enter');
  await page.getByRole('button',{name:'Xác nhận chủ sở hữu'}).click();
  await expect.poll(async()=>(await (await fetch('http://127.0.0.1:29402/api/v1/bootstrap/status')).json()).initialized,{timeout:15000}).toBe(true);
  await reconcile(entry);
  await page.goto('http://127.0.0.1:4173/apps');
  await expect(card.getByRole('link')).toHaveAttribute('href',gisOrigin);
  const [app]=await Promise.all([context.waitForEvent('page'),card.getByRole('link').click()]);
  await app.waitForLoadState('domcontentloaded');
  assert.equal(new URL(app.url()).origin,gisOrigin);
  await expect.poll(async()=>app.evaluate(async()=>(await fetch('/api/v1/me',{cache:'no-store'})).status).catch(()=>0),{timeout:15000}).toBe(200);
  console.log('PASS Rauthy login, owner bootstrap via GIS, launch with active GIS session');
  idp.stop();idp=null;
  await page.goto('http://127.0.0.1:4173/marketplace');
  page.once('dialog',d=>d.accept());
  await card.getByRole('button',{name:'Tắt ứng dụng'}).click();
  await expect.poll(async()=>(await read(prefix)).enabled,{timeout:15000}).toBe(false);
  await reconcile(entry);
  await assert.rejects(fetch('http://127.0.0.1:29402/api/v1/bootstrap/status'));
  console.log('PASS stopped GIS');
} finally {
  fw.kill();setup.close();tls.close();await browser.close();if(idp)idp.stop();
}
