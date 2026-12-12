import type { BusinessWorkspace } from '@openviet-framework/workbench';

export interface BusinessApp extends BusinessWorkspace {
  summary: string;
  icon: NonNullable<BusinessWorkspace['icon']>;
}
