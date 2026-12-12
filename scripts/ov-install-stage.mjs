import {createRequire} from "node:module";
import assert from "node:assert/strict";
const {chromium}=createRequire(process.env.RUNNER_TEMP+'/ov-accept/package.json')('playwright-core');
const [email,password,tenant]=process.env.OV_INSTALL_FIXTURE.trim().split('|');
const host='https://dev.openvietgis.cloud:',fw=host+'8443',erp=host+'2053',gis=host+'2083';
let phase='launch';
const pass=msg=>console.log('PASS '+msg);
const step=msg=>{phase=msg;console.log('Checking '+msg)};
const browser=await chromium.launch({channel:'chrome',headless:true});
try {
  const ctx=await browser.newContext({viewport:{width:1440,height:940},serviceWorkers:'block'});
  ctx.setDefaultTimeout(30000);
  const page=await ctx.newPage();
  const exact=name=>({name,exact:true});
  const card=id=>page.locator('[data-ovf-service="openviet_'+id+'"]');
  const button=(id,label)=>card(id).getByRole('button',{name:label});
  const ready=id=>card(id).getByRole('link');
  ctx.on('response',res=>{
    const u=new URL(res.url());
    if(['/api/marketplace/install','/api/marketplace/install/preview','/api/auth/me','/api/v1/me','/__ovf/setup','/auth/v1/oidc/token','/api/marketplace/service-apps/gis-setup'].includes(u.pathname))
      console.log(u.port,u.pathname,res.status());
  });
  ctx.on('pageerror',e=>console.log('Browser application error',e.name));
  step('Framework OIDC login');
  await page.goto(fw+'/login?next=%2Fmarketplace');
  await page.getByRole('button',exact('Tiếp tục đăng nhập')).click();
  await page.waitForURL(fw+'/auth/v1/**');
  await page.waitForLoadState('networkidle');
  const address=page.locator('input[type=email], input[name=email]').first(),passwordInput=page.locator('input[type=password]').first();
  await address.fill(email);
  if(!await passwordInput.isVisible())await address.press('Enter');
  await passwordInput.fill(password);
  const principal=page.waitForResponse(r=>r.url()===fw+'/api/auth/me',{timeout:40000});
  void principal.catch(()=>{});
  await passwordInput.press('Enter');
  const profile=await (await principal).json();
  assert.equal(profile.tenant_id,tenant);
  await page.waitForURL(fw+'/marketplace');
  await card('erp').waitFor();
  pass('Framework admin in staging tenant');
  if(process.env.LOGIN_ONLY==='1') {
    await browser.close();
    process.exit(0);
  }
  step('Workbench App Manager');
  await page.goto(fw+'/admin');
  await page.locator('#workbench-nav').getByRole('button',{name:/Quản trị nền tảng/}).click();
  await page.getByRole('tab',{name:/Ứng dụng & Nâng cấp/}).click();
  if(process.env.FRESH_SITE==='1'){
    await Promise.all(['erp','gis'].map(id=>button(id,/^Cài ứng dụng$/).waitFor()));
    pass('clean site exposes both installation actions');
  }
  const enable=async id=>{
    const install=button(id,/Cài ứng dụng|Bật ứng dụng/);
    await install.or(button(id,/Tắt ứng dụng/)).first().waitFor();
    if(await install.isVisible())await install.click();
    await button(id,/Tắt ứng dụng/).waitFor();
  };
  const disable=async id=>{
    page.once('dialog',d=>d.accept());
    await button(id,/Tắt ứng dụng/).click();
    await card(id).getByText('Đã dừng',{exact:true}).waitFor({timeout:75000});
  };
  step('ERP activation');
  await enable('erp');
  await ready('erp').waitFor({timeout:180000});
  assert.equal(await ready('erp').getAttribute('href'),erp);
  const [ep]=await Promise.all([ctx.waitForEvent('page'),ready('erp').click()]);
  await ep.waitForURL(erp+'/**',{waitUntil:'domcontentloaded'});
  step('ERP SSO');
  await ep.getByRole('banner').getByRole('button',exact('Đăng nhập')).click();
  const erpUser=ep.waitForResponse(r=>r.url()===erp+'/api/auth/me');
  void erpUser.catch(()=>{});
  await ep.getByRole('button',exact('Đăng nhập bằng SSO (OIDC)')).click();
  const me=await (await erpUser).json();
  assert.equal(me.tenant_id,tenant);
  assert.equal(me.user_id,profile.user_id);
  pass('installed ERP, reused login, same user and tenant');
  step('GIS activation');
  await enable('gis');
  const owner=button('gis',/Khởi tạo GIS/);
  await owner.or(ready('gis')).first().waitFor({timeout:220000});
  const fresh=await owner.isVisible();
  if(process.env.FRESH_SITE==='1')assert(fresh,'new GIS installation must require owner confirmation');
  if(fresh){
    step('GIS OIDC owner confirmation');
    await owner.click();
    await page.getByRole('button',exact('Xác nhận chủ sở hữu')).click();
    await page.waitForURL(gis+'/app**',{waitUntil:'domcontentloaded'});
  }
  step('launch both applications from the installed list');
  await page.goto(fw+'/apps');
  await ready('erp').waitFor();
  await ready('gis').waitFor({timeout:60000});
  assert.equal(await ready('gis').getAttribute('href'),gis);
  const [gp]=await Promise.all([ctx.waitForEvent('page'),ready('gis').click()]);
  await gp.waitForURL(gis+'/**',{waitUntil:'domcontentloaded'});
  assert.equal(new URL(gp.url()).origin,gis);
  step('validate the GIS tab session');
  if(!fresh){
    await gp.goto(gis+'/api/v1/auth/login/rauthy?return_to=%2Fapp',{waitUntil:'domcontentloaded'});
    await gp.waitForURL(gis+'/app**');
  }
  await gp.waitForFunction(async()=>{
    const res=await fetch('/api/v1/me',{cache:'no-store'});
    return res.ok && (await res.json()).identity_provider==='rauthy';
  },null,{polling:1500,timeout:30000});
  pass('GIS owner and authenticated GIS from launcher');
  step('disable GIS independently');
  await page.goto(fw+'/marketplace');
  await disable('gis');
  await ready('erp').waitFor();
  assert.equal(await ep.evaluate(async()=>(await fetch('/api/health',{cache:'no-store'})).status),200);
  await disable('erp');
  pass('stopped GIS without interrupting ERP, then stopped ERP');
} catch(e) {
  console.error('FAILED',phase,e.name,String(e.stack).match(/ov-install-stage.mjs:\d+:\d+/)?.[0]);
  for(const p of browser.contexts()[0]?.pages()||[]){
    const url=new URL(p.url());
    console.log('Page',url.origin,url.pathname.split('/').slice(0,4).join('/'));
    const labels=await p.locator('[data-ovf-service] p[role=status]').allTextContents().catch(()=>[]);
    console.log(labels.map(s=>s.slice(0,95)));
  }
  process.exitCode=1;
} finally {await browser.close()}
