import React from 'react';
import { IconBook, IconCalendar, IconCompass, IconFile, IconUserGroup } from '@arco-design/web-react/icon';
import { WorkbenchApp, type BusinessWorkspace } from '@openviet-framework/workbench';
import { AccountingPanel, AccountingProvider, AccountingToolbar } from './components/AccountingPanel';
import { SurveyCostsPanel } from './components/SurveyCostsPanel';
import { GisExpensePanel } from './components/GisExpensePanel';

export const ERP_WORKSPACES: BusinessWorkspace[] = [
  {
    id: 'accounting', icon: IconBook, title: 'Kế toán & Sổ cái',
    keywords: ['kế toán', 'ghi sổ', 'accounting', 'gl'],
    provider: AccountingProvider,
    toolbar: AccountingToolbar,
    panels: [
      { id: 'accounts', title: 'Hệ thống tài khoản', component: () => <AccountingPanel view="accounts" /> },
      { id: 'journals', title: 'Bút toán nhật ký', component: () => <AccountingPanel view="journals" />,
        placement: { relativeTo: 'accounts', direction: 'within' } },
      { id: 'trial-balance', title: 'Bảng cân đối phát sinh', component: () => <AccountingPanel view="trial-balance" />,
        placement: { relativeTo: 'accounts', direction: 'below', size: 295 } },
      { id: 'ledger', title: 'Sổ cái tài khoản', component: () => <AccountingPanel view="ledger" />,
        placement: { relativeTo: 'trial-balance', direction: 'within' } },
    ],
  },
  {
    id: 'people', icon: IconUserGroup, title: 'Nhân sự', keywords: ['nhân viên', 'phòng ban'],
    documents: [{ app: 'erp_core', name: 'Employee' }, { app: 'erp_core', name: 'Department' }],
  },
  {
    id: 'attendance', icon: IconCalendar, title: 'Chấm công và nghỉ phép',
    documents: [{ app: 'hrm', name: 'AttendanceLog' }, { app: 'hrm', name: 'LeaveRequest' }],
  },
  {
    id: 'expenses', icon: IconFile, title: 'Đề nghị thanh toán',
    documents: [{ app: 'erp_core', name: 'ExpenseClaim' }],
  },
  {
    id: 'gis-expenses', icon: IconCompass, title: 'Chi khảo sát GIS', keywords: ['khảo sát', 'liên kết dự án'],
    panels: [{ id: 'gis-expenses', title: 'Liên kết dự án', component: GisExpensePanel }],
  },
  {
    id: 'survey-costs', icon: IconCompass, title: 'Bản đồ chi phí',
    keywords: ['chi phí', 'phê duyệt', 'khảo sát', 'gis', 'bản đồ'],
    panels: [{ id: 'survey-costs', title: 'Chi phí khảo sát theo dự án', component: SurveyCostsPanel }],
  },
];

export function App() {
  return (
    <WorkbenchApp
      brandName="OpenViet ERP"
      brandSubtitle="Nghiệp vụ"
      overviewTitle="Tổng quan ERP"
      workspaces={ERP_WORKSPACES}
    />
  );
}
