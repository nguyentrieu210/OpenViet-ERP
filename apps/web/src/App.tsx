import React from 'react';
import { WorkbenchApp, type WorkbenchModuleExtension } from '@openviet-framework/workbench';
import { AccountingPanel } from './components/AccountingPanel';
import { GisExpensePanel } from './components/GisExpensePanel';

import { SurveyCostsPanel } from './components/SurveyCostsPanel';

const ERP_EXTENSIONS: WorkbenchModuleExtension[] = [
  {
    id: 'accounting',
    title: 'Kế toán & Sổ cái',
    commandTitle: 'Kế toán & Sổ cái',
    commandSubtitle: 'Quản lý tài khoản, ghi sổ và kiểm tra cân đối phát sinh.',
    commandGroup: 'Phân hệ chuyên sâu',
    keywords: ['accounting', 'ke toan', 'so cai', 'journal', 'trial balance', 'gl'],
    badge: 'GL',
    component: AccountingPanel,
  },
  {
    id: 'gis-expenses',
    title: 'Chi khảo sát GIS',
    commandTitle: 'Chi khảo sát GIS',
    commandSubtitle: 'Liên kết phiếu đề nghị thanh toán với dự án trên bản đồ.',
    commandGroup: 'Phân hệ chuyên sâu',
    keywords: ['gis', 'khảo sát', 'dự án', 'expense'],
    badge: 'GIS',
    component: GisExpensePanel,
  },
  {
    id: 'survey-costs',
    title: 'Bản đồ chi phí',
    commandTitle: 'Bản đồ chi phí khảo sát',
    commandSubtitle: 'Đối chiếu số tiền đã ghi sổ theo dự án và xử lý phiếu.',
    commandGroup: 'Phân hệ chuyên sâu',
    keywords: ['chi phí', 'khảo sát', 'phê duyệt', 'gis', 'bản đồ'],
    badge: 'VND',
    component: SurveyCostsPanel,
  },
];

export function App() {
  return (
    <WorkbenchApp
      brandName="OpenVietERP"
      brandSubtitle="ERP Suite · OpenViet-Framework 1.3.0"
      overviewTitle="Tổng quan ERP"
      overviewSubtitle="Bộ ứng dụng ERP doanh nghiệp (Kế toán & Sổ cái, Nhân sự HRM, Đề nghị thanh toán) xây dựng trên nền tảng OpenViet-Framework."
      extensions={ERP_EXTENSIONS}
    />
  );
}
