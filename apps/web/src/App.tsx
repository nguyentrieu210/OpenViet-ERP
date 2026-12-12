import React from 'react';
import { WorkbenchApp, type WorkbenchModuleExtension } from '@openviet-framework/workbench';
import { AccountingPanel } from './components/AccountingPanel';
import { GisExpensePanel } from './components/GisExpensePanel';

const ERP_EXTENSIONS: WorkbenchModuleExtension[] = [
  {
    id: 'accounting',
    title: 'Kế toán & Sổ cái',
    commandTitle: 'Kế toán & Sổ cái (SPEC 009/010)',
    commandSubtitle: 'Hệ thống tài khoản, bút toán kép, đảo sổ và bảng cân đối phát sinh',
    commandGroup: 'Phân hệ chuyên sâu',
    keywords: ['accounting', 'ke toan', 'so cai', 'journal', 'trial balance', 'gl'],
    badge: 'GL',
    component: AccountingPanel,
  },
  {
    id: 'gis-expenses',
    title: 'Chi khảo sát GIS',
    commandTitle: 'Chi khảo sát GIS',
    commandSubtitle: 'Gắn tham chiếu dự án OpenVietGIS cho phiếu đề nghị thanh toán',
    commandGroup: 'Phân hệ chuyên sâu',
    keywords: ['gis', 'khảo sát', 'dự án', 'expense'],
    badge: 'GIS',
    component: GisExpensePanel,
  },
];

export function App() {
  return (
    <WorkbenchApp
      brandName="OpenVietERP"
      brandSubtitle="ERP Suite · OpenViet-Framework v1.2.1"
      overviewTitle="OpenVietERP Workbench"
      overviewSubtitle="Bộ ứng dụng ERP doanh nghiệp (Kế toán & Sổ cái, Nhân sự HRM, Đề nghị thanh toán) xây dựng trên nền tảng OpenViet-Framework."
      extensions={ERP_EXTENSIONS}
    />
  );
}
