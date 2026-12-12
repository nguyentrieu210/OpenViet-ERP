import { IconCalendar } from '@arco-design/web-react/icon';
import type { BusinessApp } from '../definition';

export const attendance: BusinessApp = {
  id: 'attendance', icon: IconCalendar, title: 'Chấm công và nghỉ phép',
  summary: 'Nhật ký chấm công và đơn xin nghỉ của nhân viên.',
  keywords: ['chấm công', 'nghỉ phép', 'attendance', 'leave'],
  documents: [{ app: 'hrm', name: 'AttendanceLog' }, { app: 'hrm', name: 'LeaveRequest' }],
};
