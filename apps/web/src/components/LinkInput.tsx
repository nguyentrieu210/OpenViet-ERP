import React, { useEffect, useId, useState } from 'react';
import { useWorkbench } from '../WorkbenchContext';
import { panelIdForDocType } from '../registries';
import type { LinkOption, RegisteredDocType } from '../types';

interface LinkInputProps {
  id: string;
  name: string;
  value: string;
  targetDoc?: RegisteredDocType;
  targetName?: string;
  required: boolean;
  readOnly: boolean;
  hasError: boolean;
  describedBy?: string;
  compact?: boolean;
  onChange: (next: string) => void;
}

export function LinkInput({
  id,
  name,
  value,
  targetDoc,
  targetName,
  required,
  readOnly,
  hasError,
  describedBy,
  compact,
  onChange,
}: LinkInputProps) {
  const { commands, health, authToken, principal } = useWorkbench();
  const listId = useId();
  const [options, setOptions] = useState<LinkOption[]>([]);
  const [touched, setTouched] = useState(false);

  const canLookup = Boolean(
    targetDoc && health?.documents_enabled && authToken && principal && !readOnly
  );

  useEffect(() => {
    if (!canLookup || !targetDoc || !touched) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      const qs = new URLSearchParams({ limit: '20' });
      if (value.trim()) {
        qs.set('q', value.trim());
      }
      fetch(
        `/api/docs/${encodeURIComponent(targetDoc.app)}/${encodeURIComponent(targetDoc.name)}/lookup?${qs.toString()}`,
        {
          signal: controller.signal,
          headers: { Authorization: `Bearer ${authToken}` },
        }
      )
        .then((res) => (res.ok ? (res.json() as Promise<LinkOption[]>) : []))
        .then((items) => setOptions(items))
        .catch(() => {
          // Ignore abort / lookup failures silently.
        });
    }, 180);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [canLookup, targetDoc, authToken, value, touched]);

  return (
    <div className="link-control-row">
      <input
        id={id}
        name={name}
        type="text"
        list={canLookup ? listId : undefined}
        className={
          compact
            ? hasError
              ? 'control child-cell-control is-invalid'
              : 'control child-cell-control'
            : hasError
              ? 'control is-invalid'
              : 'control'
        }
        required={required}
        readOnly={readOnly}
        autoCorrect="off"
        autoCapitalize="none"
        spellCheck={false}
        aria-invalid={hasError || undefined}
        aria-describedby={describedBy}
        placeholder={`Mã ${targetName ?? targetDoc?.name ?? ''}`}
        value={value}
        onFocus={() => setTouched(true)}
        onChange={(ev) => {
          setTouched(true);
          onChange(ev.target.value);
        }}
      />
      {canLookup && (
        <datalist id={listId}>
          {options.map((opt) => (
            <option key={opt.id} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </datalist>
      )}
      {!compact && targetDoc && (
        <button
          type="button"
          className="link-jump-btn"
          onClick={() => commands.execute(panelIdForDocType(targetDoc.app, targetDoc.name))}
        >
          Mở {targetDoc.label}
        </button>
      )}
    </div>
  );
}
