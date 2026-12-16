import assert from 'node:assert/strict';
import { surveyRequest } from './survey-expense-journey.mjs';

export const defaultApps = ['accounting', 'people', 'attendance', 'expenses', 'gis-expenses', 'digital-office'];
export const suiteApps = [...defaultApps, 'payroll', 'inventory', 'crm', 'purchasing', 'sales', 'manufacturing', 'assets'];

// All writes go through the installed modules' HTTP contracts on the same tenant
// as the GIS expense. Read the records again after a service restart.
export async function exerciseSuite(origin, { admin, requester, reviewer1, outsider, includeGis = true }) {
  const get = (path, identity = admin, status = 200) => surveyRequest(origin, path, { identity, status });
  const post = (path, body, identity, status) =>
    surveyRequest(origin, path, { method: 'POST', body, identity, status });
  const records = [];
  async function create(type, data, status = 201, identity = admin) {
    const path = '/api/docs/' + type;
    const doc = await post(path, { data }, identity, status);
    if (status === 201) records.push({ path: path + '/' + doc.id, data: doc.data });
    return doc;
  }
  const installed = suiteApps.filter(app => includeGis || app !== 'gis-expenses');
  assert.deepEqual((await get('/api/erp/apps')).sort(), installed.sort());
  const date = '2026-12-12';
  await create('erp_core/Branch', { branch_code: 'B1', branch_name: 'Trụ sở' });
  await create('erp_core/Department', { department_code: 'D1', department_name: 'Kỹ thuật', branch: 'B1' });
  await create('erp_core/JobTitle', { job_title_code: 'J1', job_title_name: 'Kỹ thuật viên' });
  await create('erp_core/Employee', {
    department: 'D1', job_title: 'J1',
    employee_code: 'E01', full_name: 'Nhân viên thử nghiệm', employment_type: 'full_time', active: true,
  });
  await create('hrm/AttendanceLog', { employee: 'E01', work_date: date, status: 'present' });
  await create('digital_office/IncomingDocument', {
    document_no: 'QA-12', subject: 'Kết quả khảo sát', sender: 'Tổ thử nghiệm', received_date: date,
  });
  const leave = { employee: 'E01', leave_type: 'annual', from_date: date, to_date: date, days: 1, reason: 'Việc riêng' };
  await create('hrm/LeaveRequest', { ...leave, days: 2 }, 422);
  const request = await create('hrm/LeaveRequest', leave);
  const requestPath = '/api/docs/hrm/LeaveRequest/' + request.id;
  await post(requestPath + '/submit', { expected_version: 1 }, reviewer1, 409);
  await post(requestPath + '/workflow', { expected_version: 1, action: 'request_approval' }, admin, 200);
  await post(requestPath + '/workflow', { expected_version: 2, action: 'approve' }, admin, 403);
  await post(requestPath + '/workflow', { expected_version: 2, action: 'approve' }, reviewer1, 200);
  await post(requestPath + '/cancel', { expected_version: 3 }, reviewer1, 409);
  const slip = 'payroll/PaySlip';
  const salary = { employee: 'E01', period: '2026-12-01', basis: 'Ngày', units: '22.5',
    rate: '300000', allowance: '500000', deduction: '200000' };
  await get('/api/docs/' + slip, requester, 403);
  await create(slip, salary, 403, requester);
  const pay = await create(slip, salary);
  assert.deepEqual([pay.data.base, pay.data.gross, pay.data.net], ['6750000', '7250000', '7050000']);
  await create(slip, salary, 409);
  await create(slip, { ...salary, period: '2027-01-01', deduction: '9000000' }, 422);
  await get('/api/docs/' + slip + '/' + pay.id, outsider, 404);
  const asset = await create('assets/FixedAsset', { code: 'TS1', asset_name: 'Máy khảo sát',
    acquired_on: date, cost: '9000000', depreciated: '1500000', status_asset: 'Đang dùng' });
  assert.equal(asset.data.book_value, '7500000');
  console.log('PASS employee links, attendance, office record, asset value and restricted payroll calculations');

  await create('inventory/Warehouse', { code: 'WH1', name_vi: 'Kho thử nghiệm', location: 'A' });
  await create('inventory/Item', { code: 'V1', description_vi: 'Vật tư', uom: 'kg', kind: 'Nguyên liệu' });
  await create('crm/Customer', { code: 'KH', customer_name: 'Khách hàng thử nghiệm' });
  await create('purchasing/Supplier', { code: 'NCC', supplier_name: 'Nhà cung cấp thử nghiệm', contact: 'A' });
  await create('assets/AssetTransfer', { asset: 'TS1', employee: 'E01', handover_date: date, location: 'Trụ sở' });
  await create('crm/Opportunity', { subject: 'Đơn vật tư', customer: 'KH', stage: 'Báo giá', estimate: '60000', next_contact: date });
  await create('crm/ContactLog', { customer: 'KH', channel: 'Email', contact_date: date, summary: 'Gửi báo giá' });
  const quote = await create('sales/Quotation', { customer: 'KH', item: 'V1', quantity: '1.2', unit_price: '50000', valid_until: date });
  assert.equal(quote.data.amount, '60000');
  const stock = { item: 'V1', warehouse: 'WH1' };
  const order = { ...stock, delivery_date: date, quantity: '1.2', unit_price: '50000' };
  const purchase = await create('purchasing/PurchaseOrder', { ...order, quantity: '2.7', supplier: 'NCC' });
  const sale = await create('sales/SalesOrder', { ...order, customer: 'KH' });
  assert.deepEqual([purchase.data.amount, sale.data.amount], ['135000', '60000']);
  for (const doc of [purchase, sale]) {
    const path = '/api/docs/' + doc.app + '/' + doc.doctype + '/' + doc.id + '/workflow';
    await post(path, { action: 'request_approval', expected_version: 1 }, admin, 200);
    const updated = await post(path, { action: 'approve', expected_version: 2 }, reviewer1, 200);
    assert(doc.doc_no && doc.doc_no === updated.doc_no);
  }
  await create('inventory/Item', { code: 'TP', description_vi: 'Thành phẩm', uom: 'kg', kind: 'Thành phẩm' });
  const bom = { product: 'TP', material: 'V1', consumption: '1.2' };
  await create('manufacturing/MaterialRequirement', { ...bom, material: 'TP' }, 422);
  await create('manufacturing/MaterialRequirement', bom);
  await create('manufacturing/MaterialRequirement', bom, 409);
  const work = await create('manufacturing/WorkOrder', { item: 'TP', warehouse: 'WH1', due_date: '2026-12-15', planned: '50' });
  const workPath = '/api/docs/manufacturing/WorkOrder/' + work.id + '/workflow';
  await post(workPath, { expected_version: 1, action: 'request_approval' }, admin, 200);
  const approved = await post(workPath, { expected_version: 2, action: 'approve' }, reviewer1, 200);
  assert(approved.doc_no);
  const output = { work_order: approved.doc_no, posting_date: date, output_qty: '49', reject_qty: '1' };
  await create('manufacturing/ProductionReceipt', { ...output, reject_qty: '-1' }, 422);
  await create('manufacturing/ProductionReceipt', output);
  console.log('PASS leave approval, handover, CRM, quotation, material requirements and production receipt');
  const balances = '/api/erp/inventory/balances';
  assert.deepEqual((await get(balances)).rows, []);
  for (const [direction, quantity, reference] of [
    ['Nhập', '2.7', purchase.doc_no], ['Xuất', '1.2', sale.doc_no], ['Nhập', '100', 'Draft'],
  ]) {
    const entry = await create('inventory/StockMovement', {
      ...stock, direction, quantity, reference, posting_date: date, unit_price: '50000',
    });
    if (reference === 'Draft') continue;
    const record = '/api/docs/inventory/StockMovement/' + entry.id;
    await post(record + '/submit', { expected_version: 1 }, reviewer1, 409);
    await post(record + '/workflow', { expected_version: 1, action: 'request_approval' }, admin, 200);
    const approve = { expected_version: 2, action: 'approve' };
    await post(record + '/workflow', approve, admin, 403);
    await post(record + '/workflow', approve, reviewer1, 200);
    await post(record + '/workflow', approve, reviewer1, 409);
  }
  const verifyStock = async () => {
    assert.deepEqual(await get(balances), { movements: 2, rows: [{ ...stock, quantity: '1.5' }] });
    assert.deepEqual((await get(balances, outsider)).rows, []);
  };
  await verifyStock();
  console.log('PASS linked CRM, orders and production, two approved movements, self-approval denied, draft excluded');
  return async () => {
    await verifyStock();
    for (const { path, data } of records) assert.deepEqual((await get(path)).data, data, path);
    console.log('PASS after restart, verified ' + records.length + ' ERP records and stock balance');
  };
}
