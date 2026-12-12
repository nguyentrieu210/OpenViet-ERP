import { IconUserGroup } from '@arco-design/web-react/icon';
import type { BusinessApp } from '../definition';

export const people: BusinessApp = {
  id: 'people', icon: IconUserGroup, title: 'Nhân sự',
  summary: 'Hồ sơ nhân viên và danh mục phòng ban trong tổ chức.',
  keywords: ['nhân viên', 'phòng ban', 'hr'],
  documents: [{ app: 'erp_core', name: 'Employee' }, { app: 'erp_core', name: 'Department' }],
};
