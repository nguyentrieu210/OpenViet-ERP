import type { SerializedDockview } from 'dockview-react';

const LAYOUT_VERSION = 1;

interface PersistedLayoutEnvelope {
  version: number;
  savedAt: string;
  layout: SerializedDockview;
}

export function layoutStorageKey(workspaceId: string, userId: string): string {
  return `ovf:workbench:layout:v${LAYOUT_VERSION}:${workspaceId}:${userId}`;
}

export function loadPersistedLayout(
  workspaceId: string,
  userId: string,
  knownComponents: ReadonlySet<string>
): SerializedDockview | null {
  try {
    const raw = window.localStorage.getItem(layoutStorageKey(workspaceId, userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedLayoutEnvelope>;
    if (
      parsed.version !== LAYOUT_VERSION ||
      !parsed.layout ||
      typeof parsed.layout !== 'object' ||
      !parsed.layout.panels ||
      typeof parsed.layout.panels !== 'object'
    ) {
      return null;
    }
    const panels = Object.values(parsed.layout.panels);
    if (panels.length === 0) return null;
    for (const panel of panels) {
      if (!panel || typeof panel.contentComponent !== 'string') {
        return null;
      }
      if (!knownComponents.has(panel.contentComponent)) {
        return null;
      }
    }
    return parsed.layout;
  } catch {
    return null;
  }
}

export function savePersistedLayout(
  workspaceId: string,
  userId: string,
  layout: SerializedDockview
): void {
  try {
    const envelope: PersistedLayoutEnvelope = {
      version: LAYOUT_VERSION,
      savedAt: new Date().toISOString(),
      layout,
    };
    window.localStorage.setItem(layoutStorageKey(workspaceId, userId), JSON.stringify(envelope));
  } catch {
    // Ignore storage quota or restricted-mode errors gracefully.
  }
}

export function clearPersistedLayout(workspaceId: string, userId: string): void {
  try {
    window.localStorage.removeItem(layoutStorageKey(workspaceId, userId));
  } catch {
    // Ignore storage errors gracefully.
  }
}
