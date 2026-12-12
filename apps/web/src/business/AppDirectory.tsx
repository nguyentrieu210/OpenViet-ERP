import { useState } from 'react';
import { IconArrowRight, IconSearch } from '@arco-design/web-react/icon';
import { normalizeSearchText, panelIdForDocType, useWorkbench } from '@openviet-framework/workbench';
import { appUrl, ERP_WORKSPACES } from './catalog';
import './directory.css';

export function AppDirectory() {
  const { commands, metadata, health, principal, openSessionDialog, workspaces } = useWorkbench();
  const [query, setQuery] = useState('');
  const needle = normalizeSearchText(query);
  const matches = (value: string) => normalizeSearchText(value).includes(needle);
  const apps = ERP_WORKSPACES.filter(app => workspaces?.includes(app) &&
    matches([app.title, app.summary, ...(app.keywords ?? [])].join(' ')));
  // Preserve access to tenant-defined documents outside the built-in business apps.
  const other = metadata.getDocTypes().filter(doc => !doc.is_child &&
    !ERP_WORKSPACES.some(app => app.documents?.some(d => d.app === doc.app && d.name === doc.name)) &&
    matches(doc.label + ' ' + doc.name));

  return <div className="erp-directory">
    <div className="erp-catalog">
      <header>
        <h1>Ứng dụng ERP</h1>
        <label>
          <IconSearch aria-hidden="true" />
          <input type="search" aria-label="Tìm ứng dụng" placeholder="Tìm ứng dụng hoặc nghiệp vụ"
            value={query} onChange={event => setQuery(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Escape') setQuery('');
              if (event.key === 'Enter' && apps.length === 1 && !other.length) commands.execute('workspace:' + apps[0].id);
            }} />
        </label>
      </header>
      {health?.documents_enabled && !principal &&
        <button type="button" className="erp-signin" onClick={openSessionDialog}>Đăng nhập để làm việc với dữ liệu</button>}
      <nav aria-label="Ứng dụng ERP">
        {apps.map(({ id, icon: Icon, title, summary }) =>
          <a key={id} href={appUrl(id).href} aria-label={title} data-app={id}
            onClick={event => {
              if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              commands.execute('workspace:' + id);
            }}>
            <span aria-hidden="true"><Icon /></span><IconArrowRight aria-hidden="true" />
            <strong>{title}</strong>
            <p>{summary}</p>
          </a>)}
      </nav>
      {other.length > 0 && <section>
        <h2>Danh mục khác</h2>
        {other.map(doc => {
          const key = panelIdForDocType(doc.app, doc.name);
          return <button key={key} type="button" onClick={() => commands.execute(key)}>{doc.label}</button>;
        })}
      </section>}
      {!apps.length && !other.length && <p role="status">Không tìm thấy ứng dụng hoặc danh mục phù hợp.</p>}
    </div>
  </div>;
}
