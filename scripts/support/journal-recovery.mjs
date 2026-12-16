import assert from 'node:assert/strict';

// Called only from the isolated erptest launcher with a random, disposable tenant.
export async function journalRecovery({browser,expect,origin,admin,editor,api,company,rights}){
 const root='accounting/journals';
 const at=id=>root+'/'+id+'?company='+company;
 const list=()=>api(root+'?company='+company);
 const balance=()=>api('accounting/reports/trial-balance?company='+company);
 const draft={company_code:company,posting_date:'2026-12-15',memo:'Bút toán cần đối chiếu',currency:'VND',
   lines:[{account_code:'642',debit:'74000',credit:'0'},{account_code:'111',credit:'74000',debit:'0'}]};
 for(const [code,account_type] of [['111','asset'],['642','expense']])
   await api('accounting/accounts','POST',{company_code:company,code,name:code,account_type,currency:'VND'},company);
 const je=await api(root,'POST',draft,company,editor,201);
 assert.equal((await api(at(je.id),'GET',null,company,editor)).id,je.id);
 await api(root+'/'+je.id+'?company=SUB','GET',null,'SUB',admin,404);
 await api(rights,'PUT',{version:1,companies:{},units:{}});
 await api(at(je.id),'GET',null,company,editor,403);
 console.log('JOURNAL_SCOPE_OK wrong company 404, revoked reader 403');
 const page=await browser.newPage({viewport:{width:1440,height:900}});
 page.setDefaultTimeout(9000);
 await page.addInitScript(({token,origin})=>{if(location.origin===origin)sessionStorage.setItem('ovf:session:token',token);},{token:admin,origin});
 await page.goto(origin+'/?app=accounting');
 const button=(name,scope=page)=>scope.getByRole('button',{name,exact:true});
 await button('Bút toán nhật ký',page.locator('#workbench-nav')).click();
 const table=page.getByRole('table',{name:/Danh sách bút toán nhật ký/});
 await table.getByText(draft.memo,{exact:true}).click();
 const detail=page.locator('.erp-entry-detail:visible');
 const writes=[],reads=[];
 let beforeSend=true;
 await page.route('**/api/accounting/journals/**',async route=>{
   const req=route.request();
   const path=new URL(req.url()).pathname;
   if(req.method()==='GET'){
     reads.push(path);
     return route.continue();
   }
   assert.equal(req.method(),'POST');
   writes.push(path);
   if(beforeSend){beforeSend=false;return route.abort('connectionreset');}
   const response=await route.fetch({maxRetries:0});
   assert.equal(response.status(),200);
   return route.abort('connectionreset');
 });
 const reconcile=button('Đối chiếu bút toán');
 await button('Ghi sổ',detail).click();
 await reconcile.click();
 await expect(reconcile).toHaveCount(0);
 assert.equal((await api(at(je.id))).status,'draft');
 assert.equal(writes.length,1);
 await button('Ghi sổ',detail).click();
 await expect(reconcile).toBeVisible();
 const posted=await api(at(je.id));
 assert.equal(posted.status,'posted');
 assert.equal(posted.version,2);
 assert.equal((await balance()).balanced,true);
 await reconcile.click();
 await expect(button('Đảo bút toán',detail)).toBeVisible();
 assert.equal(writes.length,2);
 assert.equal(reads.length,2);
 await button('Đảo bút toán',detail).click();
 const dialog=page.getByRole('dialog',{name:'Đảo bút toán'});
 await dialog.getByLabel('Ngày đảo').fill('2026-12-16');
 await dialog.getByLabel('Lý do đảo').fill('Đối chiếu gián đoạn');
 await dialog.getByRole('button',{name:/Xác nhận đảo sổ/}).click();
 await expect(reconcile).toBeVisible();
 const reversed=await api(at(je.id));
 assert.equal(reversed.status,'reversed');
 assert.equal(reversed.version,3);
 assert.deepEqual(reversed.lines,posted.lines);
 const offset=await api(at(reversed.reversed_by_id));
 assert.equal(offset.reverses_id,je.id);
 assert.equal(offset.status,'posted');
 assert.equal((await list()).length,2);
 // Both entries must disappear from the real PostgreSQL page, not just a UI filter.
 for(let i=0;i<101;i++)await api(root,'POST',{...draft,memo:'Dòng chờ '+i},company);
 const last=await list();
 assert.equal(last.length,100);
 assert(!last.some(row=>row.id===je.id || row.id===offset.id));
 await reconcile.click();
 await expect(reconcile).toHaveCount(0);
 assert.deepEqual(reads.slice(2),[je.id,offset.id].map(id=>'/api/'+root+'/'+id));
 assert.deepEqual(writes,['post','post','reverse'].map(a=>'/api/'+root+'/'+je.id+'/'+a));
 const report=await balance();
 assert.equal(report.balanced,true);
 assert.equal(report.rows.length,2);
 for(const line of report.rows){
   assert.match(line.total_debit,/^74000(?:\.0+)?$/);
   assert.match(line.total_credit,/^74000(?:\.0+)?$/);
   assert.match(line.net_balance,/^0(?:\.0+)?$/);
 }
 console.log('JOURNAL_RECONCILED PostgreSQL 101 later drafts, 4 reads, no automatic retry, posted once, reversed once, 2 balanced accounts');
}
