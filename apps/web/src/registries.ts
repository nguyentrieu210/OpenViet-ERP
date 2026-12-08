import type { AppManifest, RegisteredDocType } from './types';

export function panelIdForDocType(app: string, name: string): string {
  return `doctype:${app}:${name}`;
}

export function normalizeSearchText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'd')
    .toLowerCase()
    .trim();
}

export class MetadataRegistry {
  private readonly appMap = new Map<string, AppManifest>();
  private readonly doctypeMap = new Map<string, RegisteredDocType>();

  constructor(apps: AppManifest[], doctypes: RegisteredDocType[]) {
    for (const app of apps) {
      this.appMap.set(app.id, app);
    }
    for (const doc of doctypes) {
      this.doctypeMap.set(panelIdForDocType(doc.app, doc.name), doc);
    }
  }

  getApps(): AppManifest[] {
    return Array.from(this.appMap.values());
  }

  getDocTypes(): RegisteredDocType[] {
    return Array.from(this.doctypeMap.values());
  }

  getDocType(app: string, name: string): RegisteredDocType | undefined {
    return this.doctypeMap.get(panelIdForDocType(app, name));
  }

  getDocTypesByApp(appId: string): RegisteredDocType[] {
    return this.getDocTypes().filter((d) => d.app === appId);
  }

  resolveLinkTarget(currentApp: string, target: string): RegisteredDocType | undefined {
    const dotIndex = target.indexOf('.');
    if (dotIndex > 0) {
      const targetApp = target.slice(0, dotIndex);
      const targetDoc = target.slice(dotIndex + 1);
      return this.getDocType(targetApp, targetDoc);
    }
    return this.getDocType(currentApp, target);
  }
}

export interface WorkbenchCommand {
  id: string;
  title: string;
  subtitle?: string;
  group: string;
  keywords: string[];
  shortcut?: string;
  run: () => void;
}

export class CommandRegistry {
  private readonly commands = new Map<string, WorkbenchCommand>();

  register(command: WorkbenchCommand): void {
    this.commands.set(command.id, command);
  }

  execute(id: string): boolean {
    const command = this.commands.get(id);
    if (!command) return false;
    command.run();
    return true;
  }

  list(): WorkbenchCommand[] {
    return Array.from(this.commands.values());
  }

  search(query: string): WorkbenchCommand[] {
    const needle = normalizeSearchText(query);
    if (!needle) return this.list();
    return this.list().filter((cmd) => {
      const haystack = normalizeSearchText(
        [cmd.title, cmd.subtitle ?? '', cmd.group, ...cmd.keywords].join(' ')
      );
      return haystack.includes(needle);
    });
  }
}
