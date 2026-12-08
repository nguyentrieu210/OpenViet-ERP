import React from 'react';
import { Button } from '@arco-design/web-react';
import { useWorkbench } from '../WorkbenchContext';
import type { FieldMetadata, RegisteredDocType, ValidationError } from '../types';
import { LinkInput } from './LinkInput';

export type ChildRowValues = Record<string, string | boolean>;

export function createDefaultChildRow(childDoc: RegisteredDocType): ChildRowValues {
  const row: ChildRowValues = {};
  for (const field of childDoc.fields) {
    if (field.field_type === 'boolean') {
      row[field.name] = typeof field.default === 'boolean' ? field.default : false;
    } else if (field.default !== undefined && field.default !== null) {
      row[field.name] = String(field.default);
    } else {
      row[field.name] = '';
    }
  }
  return row;
}

export function createSampleChildRow(childDoc: RegisteredDocType): ChildRowValues {
  const row = createDefaultChildRow(childDoc);
  for (const field of childDoc.fields) {
    switch (field.field_type) {
      case 'boolean':
        row[field.name] = typeof field.default === 'boolean' ? field.default : true;
        break;
      case 'integer':
        row[field.name] = field.default !== undefined ? String(field.default) : '1';
        break;
      case 'decimal':
        row[field.name] = field.scale && field.scale > 0 ? '250000.50' : '2500000';
        break;
      case 'date':
        row[field.name] = '2026-12-08';
        break;
      case 'select':
        row[field.name] = field.options?.[0] ?? '';
        break;
      case 'link':
        row[field.name] = `${(field.target_doctype ?? 'DOC').toUpperCase()}-001`;
        break;
      case 'textarea':
      case 'text':
        if (!row[field.name]) {
          row[field.name] = `${field.label} mẫu`;
        }
        break;
    }
  }
  return row;
}

export function childRowsToPayload(
  childDoc: RegisteredDocType,
  rows: ChildRowValues[]
): Record<string, unknown>[] {
  return rows.map((row) => {
    const out: Record<string, unknown> = {};
    for (const field of childDoc.fields) {
      const raw = row[field.name];
      if (field.field_type === 'boolean') {
        out[field.name] = Boolean(raw);
        continue;
      }
      const text = typeof raw === 'string' ? raw : '';
      if (text === '') continue;
      if (field.field_type === 'integer') {
        const trimmed = text.trim();
        if (/^[+-]?\d+$/.test(trimmed)) {
          const parsed = Number.parseInt(trimmed, 10);
          out[field.name] = Number.isSafeInteger(parsed) ? parsed : trimmed;
        } else {
          out[field.name] = text;
        }
        continue;
      }
      out[field.name] = text;
    }
    return out;
  });
}

interface ChildTableEditorProps {
  baseId: string;
  parentApp: string;
  field: FieldMetadata;
  childDoc: RegisteredDocType;
  rows: ChildRowValues[];
  locked: boolean;
  fieldErrorMap: Map<string, ValidationError[]>;
  onChange: (nextRows: ChildRowValues[], clearedPath?: string) => void;
}

export function ChildTableEditor({
  baseId,
  parentApp,
  field,
  childDoc,
  rows,
  locked,
  fieldErrorMap,
  onChange,
}: ChildTableEditorProps) {
  const { metadata } = useWorkbench();

  function updateCell(rowIndex: number, colName: string, nextValue: string | boolean) {
    const nextRows = rows.map((r, idx) => (idx === rowIndex ? { ...r, [colName]: nextValue } : r));
    onChange(nextRows, `${field.name}[${rowIndex}].${colName}`);
  }

  function addRow() {
    onChange([...rows, createDefaultChildRow(childDoc)], field.name);
  }

  function removeRow(rowIndex: number) {
    onChange(
      rows.filter((_, idx) => idx !== rowIndex),
      field.name
    );
  }

  return (
    <div className="child-table-wrap">
      <div className="schema-table-wrap">
        <table className="schema-table child-table">
          <caption>
            {field.label} ({childDoc.app}.{childDoc.name})
          </caption>
          <thead>
            <tr>
              <th scope="col" className="child-col-idx">
                #
              </th>
              {childDoc.fields.map((col) => (
                <th key={col.name} scope="col">
                  {col.label}
                  {col.required && (
                    <span className="required-mark" aria-hidden="true">
                      {' '}
                      *
                    </span>
                  )}
                </th>
              ))}
              {!locked && <th scope="col">Xóa</th>}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td
                  colSpan={childDoc.fields.length + (locked ? 1 : 2)}
                  className="table-empty-cell"
                >
                  Chưa có dòng chi tiết nào.
                </td>
              </tr>
            ) : (
              rows.map((row, rowIdx) => (
                <tr key={rowIdx}>
                  <td className="child-col-idx">{rowIdx + 1}</td>
                  {childDoc.fields.map((col) => {
                    const errPath = `${field.name}[${rowIdx}].${col.name}`;
                    const cellId = `${baseId}-field-${errPath}`;
                    const errs = fieldErrorMap.get(errPath) ?? [];
                    const hasErr = errs.length > 0;
                    const errId = hasErr ? `${cellId}-err` : undefined;
                    const val = row[col.name];
                    const cellLocked = locked || col.read_only;

                    return (
                      <td key={col.name}>
                        {col.field_type === 'boolean' ? (
                          <input
                            id={cellId}
                            type="checkbox"
                            aria-label={`${col.label} dòng ${rowIdx + 1}`}
                            checked={Boolean(val)}
                            disabled={cellLocked}
                            aria-invalid={hasErr || undefined}
                            aria-describedby={errId}
                            onChange={(ev) => updateCell(rowIdx, col.name, ev.target.checked)}
                          />
                        ) : col.field_type === 'select' ? (
                          <select
                            id={cellId}
                            aria-label={`${col.label} dòng ${rowIdx + 1}`}
                            className={
                              hasErr
                                ? 'control child-cell-control is-invalid'
                                : 'control child-cell-control'
                            }
                            disabled={cellLocked}
                            aria-invalid={hasErr || undefined}
                            aria-describedby={errId}
                            value={typeof val === 'string' ? val : ''}
                            onChange={(ev) => updateCell(rowIdx, col.name, ev.target.value)}
                          >
                            <option value="">-- Chọn --</option>
                            {(col.options ?? []).map((opt) => (
                              <option key={opt} value={opt}>
                                {opt}
                              </option>
                            ))}
                          </select>
                        ) : col.field_type === 'link' ? (
                          <LinkInput
                            id={cellId}
                            name={errPath}
                            value={typeof val === 'string' ? val : ''}
                            targetDoc={
                              col.target_doctype
                                ? metadata.resolveLinkTarget(parentApp, col.target_doctype)
                                : undefined
                            }
                            targetName={col.target_doctype}
                            required={col.required}
                            readOnly={cellLocked}
                            hasError={hasErr}
                            describedBy={errId}
                            compact
                            onChange={(next) => updateCell(rowIdx, col.name, next)}
                          />
                        ) : col.field_type === 'date' ? (
                          <input
                            id={cellId}
                            type="date"
                            aria-label={`${col.label} dòng ${rowIdx + 1}`}
                            className={
                              hasErr
                                ? 'control child-cell-control is-invalid'
                                : 'control child-cell-control'
                            }
                            readOnly={cellLocked}
                            aria-invalid={hasErr || undefined}
                            aria-describedby={errId}
                            value={typeof val === 'string' ? val : ''}
                            onChange={(ev) => updateCell(rowIdx, col.name, ev.target.value)}
                          />
                        ) : col.field_type === 'decimal' || col.field_type === 'integer' ? (
                          <input
                            id={cellId}
                            type="text"
                            inputMode={col.field_type === 'decimal' ? 'decimal' : 'numeric'}
                            aria-label={`${col.label} dòng ${rowIdx + 1}`}
                            className={
                              hasErr
                                ? 'control control-mono child-cell-control is-invalid'
                                : 'control control-mono child-cell-control'
                            }
                            readOnly={cellLocked}
                            autoCorrect="off"
                            spellCheck={false}
                            aria-invalid={hasErr || undefined}
                            aria-describedby={errId}
                            value={typeof val === 'string' ? val : ''}
                            onChange={(ev) => updateCell(rowIdx, col.name, ev.target.value)}
                          />
                        ) : (
                          <input
                            id={cellId}
                            type="text"
                            aria-label={`${col.label} dòng ${rowIdx + 1}`}
                            className={
                              hasErr
                                ? 'control child-cell-control is-invalid'
                                : 'control child-cell-control'
                            }
                            readOnly={cellLocked}
                            aria-invalid={hasErr || undefined}
                            aria-describedby={errId}
                            value={typeof val === 'string' ? val : ''}
                            onChange={(ev) => updateCell(rowIdx, col.name, ev.target.value)}
                          />
                        )}
                        {hasErr && (
                          <p id={errId} className="field-error">
                            {errs.map((e) => e.message).join('; ')}
                          </p>
                        )}
                      </td>
                    );
                  })}
                  {!locked && (
                    <td>
                      <button
                        type="button"
                        className="child-row-remove"
                        aria-label={`Xóa dòng ${rowIdx + 1}`}
                        onClick={() => removeRow(rowIdx)}
                      >
                        ×
                      </button>
                    </td>
                  )}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {!locked && (
        <div className="child-table-footer">
          <Button size="small" htmlType="button" onClick={addRow}>
            + Thêm dòng
          </Button>
        </div>
      )}
    </div>
  );
}
