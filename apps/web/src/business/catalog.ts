import { accounting } from './accounting';
import { attendance } from './attendance';
import { digitalOffice } from './digital-office';
import { expenses } from './expenses';
import { gisExpenses } from './gis-expenses';
import { people } from './people';

export const ERP_WORKSPACES = [accounting, people, attendance, expenses, gisExpenses, digitalOffice];

export function appUrl(id?: string) {
  const url = new URL(window.location.href);
  if (id) url.searchParams.set('app', id);
  else url.searchParams.delete('app');
  return url;
}

export function currentApp() {
  const id = new URLSearchParams(window.location.search).get('app');
  return ERP_WORKSPACES.find(app => app.id === id);
}
