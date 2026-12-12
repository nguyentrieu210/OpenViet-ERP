import { IconBook } from '@arco-design/web-react/icon';
import { AccountingPanel, AccountingProvider, AccountingToolbar } from './AccountingPanel';
import type { BusinessApp } from '../definition';

export const accounting: BusinessApp = {
  id: 'accounting', icon: IconBook, title: 'Kế toán & Sổ cái',
  summary: 'Hệ thống tài khoản, bút toán nhật ký, bảng cân đối phát sinh và sổ cái.',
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
};
