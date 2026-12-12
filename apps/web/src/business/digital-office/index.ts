import { IconArchive } from '@arco-design/web-react/icon';
import type { BusinessApp } from '../definition';
import { InternalSignature } from './InternalSignature';

export const digitalOffice: BusinessApp = {
  id: 'digital-office', icon: IconArchive, title: 'Văn phòng số',
  summary: 'Văn bản đến, văn bản đi, giao việc và biên bản họp.',
  keywords: ['văn thư', 'công văn', 'công việc', 'trình duyệt', 'cuộc họp', 'office', 'ký nội bộ'],
  recordActions: InternalSignature,
  documents: [
    { app: 'digital_office', name: 'IncomingDocument' },
    { app: 'digital_office', name: 'OutgoingDocument' },
    { app: 'digital_office', name: 'OfficeTask' },
    { app: 'digital_office', name: 'MeetingMinute' },
  ],
};
