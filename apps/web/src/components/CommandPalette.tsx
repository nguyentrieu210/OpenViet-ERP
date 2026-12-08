import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { CommandRegistry, WorkbenchCommand } from '../registries';

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  commands: CommandRegistry;
}

export function CommandPalette({ open, onClose, commands }: CommandPaletteProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const titleId = useId();
  const listboxId = useId();

  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);

  const results = useMemo(() => commands.search(query), [commands, query]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query, open]);

  // Synchronize native modal <dialog> with open prop via showModal() / close()
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      setQuery('');
      setSelectedIndex(0);
      if (!dialog.open) {
        dialog.showModal();
      }
      inputRef.current?.focus();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);

  // Light-dismiss fallback for browsers without <dialog closedby="any">
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;

    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };

    let pressedOutside = false;
    const onPointerDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onPointerUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e)) {
        dialog.close();
      }
      pressedOutside = false;
    };

    dialog.addEventListener('pointerdown', onPointerDown);
    dialog.addEventListener('pointerup', onPointerUp);
    return () => {
      dialog.removeEventListener('pointerdown', onPointerDown);
      dialog.removeEventListener('pointerup', onPointerUp);
    };
  }, []);

  function runCommand(cmd: WorkbenchCommand) {
    dialogRef.current?.close();
    onClose();
    cmd.run();
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (results.length > 0) {
        setSelectedIndex((idx) => (idx + 1) % results.length);
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (results.length > 0) {
        setSelectedIndex((idx) => (idx - 1 + results.length) % results.length);
      }
    } else if (e.key === 'Enter') {
      const active = results[selectedIndex];
      if (active) {
        e.preventDefault();
        runCommand(active);
      }
    }
  }

  const activeOptionId =
    results[selectedIndex] ? `${listboxId}-opt-${selectedIndex}` : undefined;

  return (
    <dialog
      ref={dialogRef}
      className="command-dialog"
      aria-labelledby={titleId}
      onClose={() => {
        if (dialogRef.current) {
          dialogRef.current.returnValue = '';
        }
        onClose();
      }}
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      <div className="command-dialog-header">
        <h1 id={titleId} className="command-dialog-title">
          Bảng lệnh Workbench
        </h1>
        <button
          type="button"
          className="command-close-btn"
          onClick={() => dialogRef.current?.close()}
          aria-label="Đóng bảng lệnh"
        >
          Đóng (Esc)
        </button>
      </div>

      <search className="command-search-wrap">
        <label htmlFor={`${listboxId}-input`} className="visually-hidden">
          Tìm DocType hoặc lệnh Workbench
        </label>
        <input
          ref={inputRef}
          id={`${listboxId}-input`}
          type="search"
          className="command-search-input"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Nhập tên DocType, phân hệ hoặc lệnh..."
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
          role="combobox"
          aria-expanded="true"
          aria-controls={listboxId}
          aria-activedescendant={activeOptionId}
        />
      </search>

      <ul id={listboxId} role="listbox" aria-label="Danh sách lệnh" className="command-list">
        {results.length === 0 ? (
          <li className="command-empty">Không tìm thấy lệnh hoặc DocType phù hợp.</li>
        ) : (
          results.map((cmd, idx) => {
            const isSelected = idx === selectedIndex;
            return (
              <li
                key={cmd.id}
                id={`${listboxId}-opt-${idx}`}
                role="option"
                aria-selected={isSelected}
                className={isSelected ? 'command-item is-active' : 'command-item'}
                onMouseEnter={() => setSelectedIndex(idx)}
                onClick={() => runCommand(cmd)}
              >
                <div className="command-item-main">
                  <span className="command-item-title">{cmd.title}</span>
                  {cmd.subtitle && <span className="command-item-subtitle">{cmd.subtitle}</span>}
                </div>
                <span className="command-item-meta">
                  <span className="command-group-pill">{cmd.group}</span>
                  {cmd.shortcut && <kbd className="kbd">{cmd.shortcut}</kbd>}
                </span>
              </li>
            );
          })
        )}
      </ul>

      <div className="command-dialog-footer">
        <span>
          <kbd className="kbd">↑</kbd> <kbd className="kbd">↓</kbd> chọn ·{' '}
          <kbd className="kbd">Enter</kbd> mở · <kbd className="kbd">Esc</kbd> đóng
        </span>
        <span>{results.length} lệnh</span>
      </div>
    </dialog>
  );
}
