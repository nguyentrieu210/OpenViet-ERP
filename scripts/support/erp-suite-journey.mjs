import assert from 'node:assert/strict';
import { surveyRequest } from './survey-expense-journey.mjs';

export const defaultApps = ['accounting', 'people', 'attendance', 'expenses', 'gis-expenses', 'digital-office'];
export const suiteApps = [...defaultApps, 'payroll', 'inventory', 'crm', 'purchasing', 'sales', 'manufacturing', 'assets'];

// All writes go through the installed modules' HTTP contracts on the same tenant
// as the GIS expense. Read the records again after a service restart.
export async function exerciseSuite(origin, { admin, requester, reviewer1, outsider }) {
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
  assert.deepEqual((await get('/api/erp/apps')).sort(), [...suiteApps].sort());
  const date = '2026-12-12';
  await create('erp_core/Employee', {
    employee_code: 'E01', full_name: 'Nhân viên thử nghiệm', employment_type: 'full_time', active: true,
  });
  await create('hrm/AttendanceLog', { employee: 'E01', work_date: date, status: 'present' });
  await create('digital_office/IncomingDocument', {
    document_no: 'QA-12', subject: 'Kết quả khảo sát', sender: 'Tổ thử nghiệm', received_date: date,
  });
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
  const stock = { item: 'V1', warehouse: 'WH1' };
  const order = { ...stock, delivery_date: date, quantity: '1.2', unit_price: '50000' };
  const purchase = await create('purchasing/PurchaseOrder', { ...order, supplier: 'NCC' });
  const sale = await create('sales/SalesOrder', { ...order, customer: 'KH' });
  assert.deepEqual([purchase.data.amount, sale.data.amount], ['60000', '60000']);
  await create('manufacturing/WorkOrder', { ...stock, due_date: '2026-12-15', planned: '50' });
  const balances = '/api/erp/inventory/balances';
  assert.deepEqual((await get(balances)).rows, []);
  for (const [direction, quantity, reference] of [
    ['Nhập', '2.7', purchase.id], ['Xuất', '1.2', sale.id], ['Nhập', '100', 'Draft'],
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
