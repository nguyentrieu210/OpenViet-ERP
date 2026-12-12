import { IconFile } from '@arco-design/web-react/icon';
import type { BusinessApp } from '../definition';

export const expenses: BusinessApp = {
  id: 'expenses', icon: IconFile, title: 'Đề nghị thanh toán',
  summary: 'Lập phiếu chi phí, trình duyệt và theo dõi kết quả.',
  keywords: ['công tác phí', 'chi phí', 'expense', 'duyệt chi'],
  documents: [{ app: 'erp_core', name: 'ExpenseClaim' }],
};
