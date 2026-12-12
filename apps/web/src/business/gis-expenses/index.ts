import { IconCompass } from '@arco-design/web-react/icon';
import { GisExpensePanel } from './GisExpensePanel';
import type { BusinessApp } from '../definition';

export const gisExpenses: BusinessApp = {
  id: 'gis-expenses', icon: IconCompass, title: 'Chi khảo sát GIS',
  summary: 'Liên kết đề nghị thanh toán với dự án khảo sát trên bản đồ.',
  keywords: ['khảo sát', 'liên kết dự án'],
  panels: [{ id: 'gis-expenses', title: 'Liên kết dự án', component: GisExpensePanel }],
};
