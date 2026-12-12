import { IconCompass } from '@arco-design/web-react/icon';
import { GisExpensePanel } from './GisExpensePanel';
import { SurveyCostsPanel } from './SurveyCostsPanel';
import type { BusinessApp } from '../definition';

export const gisExpenses: BusinessApp = {
  id: 'gis-expenses', icon: IconCompass, title: 'Chi khảo sát GIS',
  summary: 'Liên kết dự án, duyệt phiếu khảo sát và xem bản đồ chi phí đã ghi sổ.',
  keywords: ['khảo sát', 'liên kết dự án', 'bản đồ chi phí', 'phê duyệt'],
  panels: [
    { id: 'gis-expenses', title: 'Liên kết dự án', component: GisExpensePanel },
    { id: 'survey-costs', title: 'Bản đồ chi phí', component: SurveyCostsPanel,
      placement: { relativeTo: 'gis-expenses', direction: 'within' } },
  ],
};
